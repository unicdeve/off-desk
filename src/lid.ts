// Keeps the Mac awake with the lid closed. `caffeinate` can't do this: closing the lid sleeps the Mac regardless.
// The only switch that does is `pmset disablesleep`, which needs root. So `off-desk lid on` installs a sudoers rule
// that allows exactly those two commands without a password, and nothing else.
import { existsSync } from "node:fs";
import { userInfo } from "node:os";

const pmset = "/usr/bin/pmset";
export const sudoersPath = "/etc/sudoers.d/off-desk";
/** Below this, on battery, we let the Mac sleep rather than flatten it in a bag. */
export const lowBattery = 20;

export const sudoersRule = (user: string) =>
  `${user} ALL=(root) NOPASSWD: ${pmset} -a disablesleep 0, ${pmset} -a disablesleep 1\n`;

export const lidReady = () => existsSync(sudoersPath);

export type Power = {
  /** Turns lid-closed sleep prevention on or off. Resolves to whether it worked. */
  disableSleep(on: boolean): Promise<boolean>;
  /** Whether sleep is currently disabled, so a stale setting left by a crash can be undone. */
  sleepDisabled(): Promise<boolean>;
  /** Battery percentage while running on battery, otherwise null. */
  battery(): Promise<number | null>;
};

async function run(cmd: string[]) {
  const p = Bun.spawn(cmd, { stdout: "pipe", stderr: "ignore" });
  const out = await new Response(p.stdout).text();
  return { ok: (await p.exited) === 0, out };
}

export function parseBattery(out: string): number | null {
  if (!/discharging/i.test(out)) return null;
  const m = out.match(/(\d+)%/);
  return m ? Number(m[1]) : null;
}

export const realPower: Power = {
  async disableSleep(on) {
    if (!lidReady()) return false;
    return (await run(["/usr/bin/sudo", "-n", pmset, "-a", "disablesleep", on ? "1" : "0"])).ok;
  },
  async sleepDisabled() {
    return /SleepDisabled\s+1/.test((await run([pmset, "-g"])).out);
  },
  async battery() {
    return parseBattery((await run([pmset, "-g", "batt"])).out);
  },
};

// If the server dies while sleep is disabled, nothing else would turn it back on. This outlives it just long enough
// to put things back, like `caffeinate -w` does for the idle assertion.
export function spawnWatchdog(pid: number) {
  const child = Bun.spawn(
    ["/bin/sh", "-c", `while kill -0 ${pid} 2>/dev/null; do sleep 2; done; /usr/bin/sudo -n ${pmset} -a disablesleep 0`],
    { stdin: "ignore", stdout: "ignore", stderr: "ignore" },
  );
  child.unref();
  return child;
}

export const currentUser = () => userInfo().username;
