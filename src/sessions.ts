// Reads Claude Code's transcripts, so the app can list sessions and show their conversations.
import { closeSync, fstatSync, openSync, readdirSync, readSync, rmSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

export type Context = { tokens: number; limit: number };
export type Session = { id: string; title: string; cwd: string; updatedAt: number; context?: Context };
export type Message = { role: "user" | "assistant"; text: string };

const interactive = new Set(["cli", "claude-vscode"]);
const phoneMarker = "The user sent this from their phone using off-desk. Treat it as their next message:";

function readRows(path: string, bytes: number, from: "start" | "end"): any[] {
  const fd = openSync(path, "r");
  try {
    const size = fstatSync(fd).size;
    const length = Math.min(size, bytes);
    const buf = Buffer.alloc(length);
    readSync(fd, buf, 0, length, from === "end" ? size - length : 0);
    // A partial first or last line fails to parse and is skipped.
    return buf.toString("utf8").split("\n").flatMap((line) => {
      try {
        return line ? [JSON.parse(line)] : [];
      } catch {
        return [];
      }
    });
  } finally {
    closeSync(fd);
  }
}

function textOf(row: any): string {
  const content = row.message?.content;
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content.filter((b) => b?.type === "text").map((b) => b.text).join("\n\n");
}

/** What a person would recognise as a message in the conversation, or null. */
export function messageFrom(row: any): Message | null {
  if (row.isSidechain || row.isMeta || row.isCompactSummary) return null;
  if (row.type === "assistant") {
    const text = textOf(row).trim();
    return text ? { role: "assistant", text } : null;
  }
  if (row.type !== "user") return null;
  let text = textOf(row);
  if (row.origin?.kind === "task-notification") {
    // Of the messages the system injects, only replies sent through off-desk are from the user.
    const at = text.indexOf(phoneMarker);
    if (at < 0 || !text.includes("Stop hook blocking error")) return null;
    text = text.slice(at + phoneMarker.length).replace(/<\/system-reminder>\s*$/, "");
  } else {
    text = text
      .replace(/<(system-reminder|ide_opened_file|ide_selection)>[\s\S]*?<\/\1>/g, "")
      .trim();
    if (/^(<(command-|local-command|task-notification|bash-)|\[Request interrupted)/.test(text)) return null;
  }
  text = text.trim();
  return text ? { role: "user", text } : null;
}

/** How much of the context window the latest turn filled, going by the last reported usage. */
export function contextFrom(rows: any[]): Context | undefined {
  const usage = rows.findLast((r) => r.type === "assistant" && !r.isSidechain && r.message?.usage)?.message.usage;
  if (!usage) return undefined;
  const tokens = (usage.input_tokens ?? 0) + (usage.cache_read_input_tokens ?? 0) + (usage.cache_creation_input_tokens ?? 0);
  if (!tokens) return undefined;
  // Claude settings cap the working window at 400k, though the model's own is 1M. Past 400k, show the full 1M.
  return { tokens, limit: tokens > 400_000 ? 1_000_000 : 400_000 };
}

function describe(path: string, id: string, updatedAt: number): Session | null {
  const head = readRows(path, 512 * 1024, "start");
  const first = head.find((r) => r.type === "user" && r.entrypoint);
  if (!first || !interactive.has(first.entrypoint) || !first.cwd) return null;
  const named = (rows: any[]) =>
    rows.findLast((r) => r.type === "custom-title" && r.customTitle)?.customTitle ??
    rows.findLast((r) => r.type === "ai-title" && r.aiTitle)?.aiTitle;
  const tail = readRows(path, 256 * 1024, "end");
  let title = named(tail) ?? named(head);
  if (!title) {
    for (const row of head) {
      const m = messageFrom(row);
      if (m?.role === "user") { title = m.text; break; }
    }
  }
  if (!title) return null;
  return { id, title: String(title).replace(/\s+/g, " ").slice(0, 120), cwd: first.cwd, updatedAt, context: contextFrom(tail) };
}

export function transcripts(root = join(homedir(), ".claude", "projects"), limit = 40) {
  const cache = new Map<string, { key: string; session: Session | null }>();
  let paths = new Map<string, string>();
  let listed: Session[] = [];
  let listedAt = 0;

  function list(): Session[] {
    if (Date.now() - listedAt < 3000) return listed;
    const files: { id: string; path: string; mtime: number; size: number }[] = [];
    let dirs: string[] = [];
    try {
      dirs = readdirSync(root);
    } catch {}
    for (const dir of dirs) {
      let names: string[] = [];
      try {
        names = readdirSync(join(root, dir));
      } catch {
        continue;
      }
      for (const name of names) {
        const id = name.match(/^([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\.jsonl$/)?.[1];
        if (!id) continue;
        try {
          const s = statSync(join(root, dir, name));
          files.push({ id, path: join(root, dir, name), mtime: s.mtimeMs, size: s.size });
        } catch {}
      }
    }
    files.sort((a, b) => b.mtime - a.mtime);
    const found: Session[] = [];
    const foundPaths = new Map<string, string>();
    for (const f of files) {
      if (found.length >= limit) break;
      const key = `${f.mtime}:${f.size}`;
      let hit = cache.get(f.path);
      if (hit?.key !== key) {
        let session: Session | null = null;
        try {
          session = describe(f.path, f.id, f.mtime);
        } catch {}
        cache.set(f.path, (hit = { key, session }));
      }
      if (!hit.session) continue;
      found.push(hit.session);
      foundPaths.set(f.id, f.path);
    }
    listed = found;
    paths = foundPaths;
    listedAt = Date.now();
    return listed;
  }

  /** The recent conversation in a listed session, or null if there's no such session. */
  function messages(id: string): Message[] | null {
    list();
    const path = paths.get(id);
    if (!path) return null;
    const out: Message[] = [];
    for (const row of readRows(path, 2 * 1024 * 1024, "end")) {
      const m = messageFrom(row);
      if (!m) continue;
      const last = out.at(-1);
      if (m.role === "assistant" && last?.role === "assistant") last.text += "\n\n" + m.text;
      else out.push(m);
    }
    return out.slice(-80);
  }

  /** Deletes a listed session's transcript (and its side files). False if there's no such session. */
  function remove(id: string): boolean {
    list();
    const path = paths.get(id);
    if (!path) return false;
    rmSync(path, { force: true });
    rmSync(path.replace(/\.jsonl$/, ""), { recursive: true, force: true });
    cache.delete(path);
    listedAt = 0;
    return true;
  }

  return { list, messages, remove };
}
