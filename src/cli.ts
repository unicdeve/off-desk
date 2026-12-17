#!/usr/bin/env bun
import { existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import qrcode from "qrcode-terminal";
import { home, hookUrl, loadState, webPort } from "./config";
import { currentUser, lidReady, sudoersPath, sudoersRule } from "./lid";
import { updateSettings, withHooks, withoutHooks } from "./install";
import { startServer } from "./server";

const settingsPath = join(homedir(), ".claude", "settings.json");
const label = "com.off-desk.server";
const plistPath = join(homedir(), "Library", "LaunchAgents", `${label}.plist`);
const domain = `gui/${process.getuid!()}`;

async function call(path: string, body?: object) {
  const res = await fetch(hookUrl + path, body && {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  }).catch(() => null);
  if (!res?.ok) {
    console.error("off-desk isn't running. Run `off-desk install`, or `off-desk start` to run it in this terminal.");
    process.exit(1);
  }
  return res.json() as Promise<any>;
}

function tailscaleUrl(): string | null {
  const bin = Bun.which("tailscale") ?? "/Applications/Tailscale.app/Contents/MacOS/Tailscale";
  if (!existsSync(bin)) return null;
  try {
    const out = Bun.spawnSync([bin, "status", "--json"]);
    const name = JSON.parse(out.stdout.toString()).Self?.DNSName?.replace(/\.$/, "");
    return name ? `https://${name}` : null;
  } catch {
    return null;
  }
}

const xml = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

const commands: Record<string, () => unknown> = {
  start() {
    startServer();
    console.log(`off-desk running. Web app on http://localhost:${webPort}`);
  },

  install() {
    loadState();
    const cli = join(import.meta.dir, "cli.ts");
    const log = xml(join(home, "server.log"));
    mkdirSync(dirname(plistPath), { recursive: true });
    writeFileSync(plistPath, `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
  <key>Label</key><string>${label}</string>
  <key>ProgramArguments</key><array>
    <string>${xml(process.execPath)}</string><string>${xml(cli)}</string><string>start</string>
  </array>
  <key>RunAtLoad</key><true/>
  <key>KeepAlive</key><true/>
  <key>AbandonProcessGroup</key><true/>
  <key>StandardOutPath</key><string>${log}</string>
  <key>StandardErrorPath</key><string>${log}</string>
</dict></plist>
`);
    Bun.spawnSync(["launchctl", "bootout", `${domain}/${label}`]);
    // bootout returns before launchd has finished stopping the old service, so bootstrap can fail at first.
    let res = Bun.spawnSync(["launchctl", "bootstrap", domain, plistPath]);
    for (let i = 0; res.exitCode !== 0 && i < 10; i++) {
      Bun.sleepSync(500);
      res = Bun.spawnSync(["launchctl", "bootstrap", domain, plistPath]);
    }
    if (res.exitCode !== 0) {
      console.error(`Could not start the background service:\n${res.stderr}\nWait a few seconds and run install again.`);
      process.exit(1);
    }
    updateSettings(settingsPath, (s) => withHooks(s, hookUrl));
    console.log(`Installed.
  - Background service started (starts again at login, logs in ${home}/server.log)
  - Hooks added to ${settingsPath} (previous version saved as settings.json.off-desk-backup)

Next:
  1. tailscale serve --bg ${webPort}
  2. off-desk pair
New Claude Code sessions will use off-desk. Restart any that are already open.`);
  },

  uninstall() {
    if (existsSync(settingsPath)) updateSettings(settingsPath, withoutHooks);
    if (lidReady()) Bun.spawnSync(["/usr/bin/sudo", "/bin/rm", "-f", sudoersPath], { stdio: ["inherit", "inherit", "inherit"] });
    Bun.spawnSync(["launchctl", "bootout", `${domain}/${label}`]);
    rmSync(plistPath, { force: true });
    console.log(`Removed the hooks and the background service. Paired devices and keys are still in ${home}.`);
  },

  async pair() {
    const { code } = await call("/pair", {});
    const url = tailscaleUrl();
    if (url) {
      qrcode.generate(url, { small: true });
      console.log(`
On your iPhone (with Tailscale on):
  1. Scan the QR code, or open ${url} in Safari
  2. Share -> Add to Home Screen
  3. Open off-desk from the Home Screen and enter the code`);
    } else {
      console.log(`Tailscale not detected. You can still pair this Mac's browser at http://localhost:${webPort}`);
    }
    console.log(`\n  Code: ${code.slice(0, 4)} ${code.slice(4)}   (valid for 10 minutes, one use)`);
  },

  async unpair() {
    await call("/unpair", {});
    console.log("All devices unpaired.");
  },

  async away() {
    await call("/away", { away: true });
    console.log("Away. You'll get a notification when Claude needs you, and your Mac won't idle-sleep.");
  },

  async back() {
    await call("/away", { away: false });
    console.log("Welcome back. Notifications off.");
  },

  async auto() {
    const arg = process.argv[3];
    if (arg !== "on" && arg !== "off") {
      console.error("Usage: off-desk auto on|off");
      process.exit(1);
    }
    await call("/auto", { on: arg === "on" });
    console.log(arg === "on" ? "Away mode will turn on when you lock your Mac." : "Auto-away is off. Use `off-desk away` and `off-desk back`.");
  },

  async lid() {
    const arg = process.argv[3];
    if (arg !== "on" && arg !== "off") {
      console.error("Usage: off-desk lid on|off");
      process.exit(1);
    }
    if (arg === "on") {
      if (!lidReady()) {
        // Allows this user to run exactly two commands as root, without a password. Checked before it's installed.
        const tmp = join(home, "sudoers.tmp");
        writeFileSync(tmp, sudoersRule(currentUser()), { mode: 0o600 });
        console.log(`This needs your password once, to allow \`pmset -a disablesleep 0|1\` without one (${sudoersPath}).`);
        const ok = Bun.spawnSync(["/usr/bin/sudo", "/bin/sh", "-c",
          `/usr/sbin/visudo -cf "$1" >/dev/null && /usr/bin/install -m 440 -o root -g wheel "$1" ${sudoersPath}`, "sh", tmp],
          { stdio: ["inherit", "inherit", "inherit"] }).exitCode === 0;
        rmSync(tmp, { force: true });
        if (!ok) { console.error("Not enabled."); process.exit(1); }
      }
      await call("/lid", { on: true });
      console.log("On. While Away, your Mac stays awake with the lid closed. Under 20% battery it sleeps as usual.");
      console.log("Keep it somewhere it can breathe: a closed, running laptop in a bag gets hot.");
    } else {
      await call("/lid", { on: false });
      if (lidReady()) Bun.spawnSync(["/usr/bin/sudo", "/bin/rm", "-f", sudoersPath], { stdio: ["inherit", "inherit", "inherit"] });
      console.log("Off. Closing the lid sleeps the Mac again.");
    }
  },

  async status() {
    const s = await call("/status");
    console.log(`Mode:    ${s.away ? "away" : "at desk"}\nAuto:    ${s.autoAway ? "away when locked" : "off"}\nLid:     ${
      !s.lid ? "sleeps when closed" : s.lidActive ? "awake when closed (active)" : s.lidReady ? "awake when closed (while away)" : "needs `off-desk lid on`"}\nWaiting: ${s.pending}\nDevices: ${
      s.devices.map((d: any) => `${d.name}${d.push ? "" : " (notifications off)"}`).join(", ") || "none"}`);
  },
};

const run = commands[process.argv[2] ?? ""];
if (!run) {
  console.log(`off-desk <command>
  install    run in the background and hook into Claude Code
  pair       connect your phone
  away       notify my phone when Claude needs me, keep the Mac awake
  back       stop notifying
  auto       on|off: turn away mode on when the Mac is locked
  lid        on|off: keep the Mac awake with the lid closed while away
  status     show mode, waiting requests, devices
  unpair     sign out every device
  uninstall  remove the hooks and the background service
  start      run the server in this terminal`);
  process.exit(process.argv[2] ? 1 : 0);
}
await run();
