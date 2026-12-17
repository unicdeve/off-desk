// Adds and removes our hooks in a Claude Code settings.json without touching anything else in it.
import { copyFileSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";

const events = ["PermissionRequest", "PostToolUse", "PostToolUseFailure", "Stop", "UserPromptSubmit", "SessionEnd"];
const marker = "# off-desk-hook";

function command(url: string, maxTime: number) {
  return `curl -sf --max-time ${maxTime} -H 'content-type: application/json' --data-binary @- ${url}/hook || true ${marker}`;
}

// For hooks that wait on us. Claude Code stops waiting once you answer on the Mac, and kills the shell. Curl would
// outlive it, holding the connection open and leaving the card in the app, so curl is stopped along with its shell,
// including when the shell is killed outright and can't run a trap.
function waitingCommand(url: string, maxTime: number) {
  return [
    `in=$(cat);`,
    `printf '%s' "$in" | curl -sf --max-time ${maxTime} -H 'content-type: application/json' --data-binary @- ${url}/hook & c=$!;`,
    `trap 'kill $c 2>/dev/null; exit 0' TERM INT HUP;`,
    `(while kill -0 $$ 2>/dev/null && kill -0 $c 2>/dev/null; do sleep 1; done; kill $c 2>/dev/null) >/dev/null 2>&1 &`,
    `wait $c; true ${marker}`,
  ].join(" ");
}

// Runs in the background (asyncRewake). Exiting with code 2 wakes the session and gives Claude our output.
// Only for interactive sessions: in `claude -p` it would keep the process alive until the timeout.
function replyCommand(url: string, maxTime: number) {
  return [
    `case "$CLAUDE_CODE_ENTRYPOINT" in cli|claude-vscode) ;; *) exit 0 ;; esac;`,
    `out=$(curl -sf --max-time ${maxTime} -H 'content-type: application/json' --data-binary @- ${url}/finished);`,
    `if [ -n "$out" ]; then printf '%s' "$out" >&2; exit 2; fi;`,
    `exit 0 ${marker}`,
  ].join(" ");
}

function strip(settings: any) {
  for (const [event, groups] of Object.entries<any>(settings.hooks ?? {})) {
    if (!Array.isArray(groups)) continue;
    const kept = groups
      .map((g: any) => ({ ...g, hooks: (g.hooks ?? []).filter((h: any) => !String(h.command ?? "").includes(marker)) }))
      .filter((g: any) => g.hooks.length > 0);
    if (kept.length) settings.hooks[event] = kept;
    else delete settings.hooks[event];
  }
  if (settings.hooks && Object.keys(settings.hooks).length === 0) delete settings.hooks;
  return settings;
}

export function withHooks(settings: any, url: string) {
  const out = strip(structuredClone(settings));
  out.hooks ??= {};
  for (const event of events) {
    const waits = event === "PermissionRequest";
    (out.hooks[event] ??= []).push({
      matcher: "*",
      hooks: [{ type: "command", command: waits ? waitingCommand(url, 14390) : command(url, 3), timeout: waits ? 14400 : 5 }],
    });
  }
  out.hooks.Stop.push({
    hooks: [{ type: "command", command: replyCommand(url, 14390), asyncRewake: true, timeout: 14400 }],
  });
  return out;
}

export function withoutHooks(settings: any) {
  return strip(structuredClone(settings));
}

export function updateSettings(path: string, change: (s: any) => any) {
  mkdirSync(dirname(path), { recursive: true });
  let settings = {};
  if (existsSync(path)) {
    settings = JSON.parse(readFileSync(path, "utf8")); // throws on invalid JSON, before we write anything
    copyFileSync(path, `${path}.off-desk-backup`);
  }
  writeFileSync(`${path}.tmp`, JSON.stringify(change(settings), null, 2) + "\n");
  renameSync(`${path}.tmp`, path);
}
