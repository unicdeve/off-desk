// Adds and removes our hooks in a Claude Code settings.json without touching anything else in it.
import { copyFileSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";

const events = ["PermissionRequest", "PostToolUse", "PostToolUseFailure", "Stop", "UserPromptSubmit", "SessionEnd"];
const marker = "# off-desk-hook";

function command(url: string, maxTime: number) {
  return `curl -sf --max-time ${maxTime} -H 'content-type: application/json' --data-binary @- ${url}/hook || true ${marker}`;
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
      hooks: [{ type: "command", command: command(url, waits ? 14390 : 3), timeout: waits ? 14400 : 5 }],
    });
  }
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
