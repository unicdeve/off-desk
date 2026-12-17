// Starts new Claude Code sessions in the background, in folders the user has already trusted.
import { existsSync, readFileSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

export const modes = ["manual", "acceptEdits", "auto"] as const;
export type Mode = (typeof modes)[number];
export const models = ["fable", "opus", "sonnet", "haiku"] as const;
export const efforts = ["low", "medium", "high", "xhigh", "max"] as const;
export type Task = { dir: string; prompt: string; mode: Mode; worktree?: boolean; model?: string; effort?: string };

export function listProjects(home = homedir()): string[] {
  let projects: Record<string, { hasTrustDialogAccepted?: boolean }>;
  try {
    projects = JSON.parse(readFileSync(join(home, ".claude.json"), "utf8")).projects ?? {};
  } catch {
    return [];
  }
  const lastUsed = (dir: string) => {
    try {
      return statSync(join(home, ".claude", "projects", dir.replace(/[^a-zA-Z0-9]/g, "-"))).mtimeMs;
    } catch {
      return 0;
    }
  };
  return Object.entries(projects)
    .filter(([dir, p]) => p?.hasTrustDialogAccepted && dir !== "/" && dir !== home)
    .map(([dir]) => dir)
    .filter((dir) => !dir.includes("/.claude/worktrees/") && !/^(\/private)?\/(tmp|var)\//.test(dir))
    .filter((dir) => existsSync(dir) && statSync(dir).isDirectory())
    .map((dir) => [dir, lastUsed(dir)] as const)
    .sort((a, b) => b[1] - a[1])
    .map(([dir]) => dir);
}

/** The model and effort set in Claude Code on this Mac, mapped onto the options the phone offers. */
export function readDefaults(home = homedir()): { model: string; effort: string; mode: string } {
  let s: any = {};
  try { s = JSON.parse(readFileSync(join(home, ".claude", "settings.json"), "utf8")); } catch {}
  const model = models.find((m) => typeof s.model === "string" && s.model.toLowerCase().includes(m)) ?? "";
  // Effort is stored per model, under the model's full name. Several versions can match; the newest is listed last.
  const perModel = Object.entries(s.modelSettings ?? {}).filter(([name]) => model && name.toLowerCase().includes(model)).map(([, v]: any) => v?.effortLevel);
  const wanted = s.effortLevel ?? s.effort ?? perModel.at(-1);
  const effort = (efforts as readonly string[]).find((e) => e === wanted) ?? "";
  // Claude Code calls the "ask me first" mode "default". Modes the phone doesn't offer fall back to asking first.
  const dm = s.permissions?.defaultMode;
  const mode = (modes as readonly string[]).includes(dm) ? dm : "manual";
  return { model, effort, mode };
}

export function claudeArgs({ prompt, mode, worktree, model, effort }: Task, extra: string[] = []): string[] {
  return [
    "--bg",
    // Unless asked for a worktree, edit the folder itself. A background session would otherwise get its own worktree.
    ...(worktree ? ["--worktree"] : ["--settings", JSON.stringify({ worktree: { bgIsolation: "none" } })]),
    "--permission-mode", mode,
    ...(model ? ["--model", model] : []),
    ...(effort ? ["--effort", effort] : []),
    ...extra,
    // Everything after this is the prompt, even if it looks like a flag.
    "--", prompt,
  ];
}

/** Resolves to the background session's id. */
export async function startTask(task: Task, extra: string[] = []): Promise<string> {
  const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith("CLAUDE") && !k.startsWith("OFF_DESK")));
  const shell = process.env.SHELL || "/bin/zsh";
  // A login, interactive shell, so Claude gets the same PATH as in your terminal. launchd's is bare.
  const proc = Bun.spawn([shell, "-l", "-i", "-c", 'exec claude "$@"', "off-desk", ...claudeArgs(task, extra)], {
    cwd: task.dir,
    env,
    stdin: "ignore",
    stdout: "pipe",
    stderr: "pipe",
    timeout: 45_000,
  });
  const [stdout, stderr, code] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text(), proc.exited]);
  const id = stdout.match(/backgrounded · ([0-9a-f]+)/)?.[1];
  if (code !== 0 || !id) throw new Error((stderr.trim() || stdout.trim() || `claude exited with code ${code}`).slice(-400));
  return id;
}

/** Compacts an idle session's conversation by resuming it headlessly with /compact. */
export async function compactSession(id: string, dir: string): Promise<void> {
  const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith("CLAUDE") && !k.startsWith("OFF_DESK")));
  const shell = process.env.SHELL || "/bin/zsh";
  const proc = Bun.spawn([shell, "-l", "-i", "-c", 'exec claude -p --resume "$1" "/compact"', "off-desk", id], {
    cwd: dir, env, stdin: "ignore", stdout: "pipe", stderr: "pipe", timeout: 180_000,
  });
  const [stdout, stderr, code] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text(), proc.exited]);
  if (code !== 0) throw new Error((stderr.trim() || stdout.trim() || `claude exited with code ${code}`).slice(-400));
}

function login(args: string[], cwd?: string) {
  const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith("CLAUDE") && !k.startsWith("OFF_DESK")));
  const shell = process.env.SHELL || "/bin/zsh";
  return Bun.spawn([shell, "-l", "-i", "-c", 'exec claude "$@"', "off-desk", ...args], { cwd, env, stdin: "ignore", stdout: "pipe", stderr: "pipe", timeout: 30_000 });
}

/** Stops the background process holding a session, so it can be opened elsewhere. The conversation is kept. */
export async function stopBackground(sessionId: string): Promise<boolean> {
  const list = login(["agents", "--json"]);
  const [out] = await Promise.all([new Response(list.stdout).text(), new Response(list.stderr).text(), list.exited]);
  let found: { id?: string } | undefined;
  try {
    found = JSON.parse(out.slice(out.indexOf("["))).find((a: any) => a.kind === "background" && a.sessionId === sessionId);
  } catch {}
  if (!found?.id) return false;
  const stop = login(["stop", found.id]);
  const [stdout, stderr, code] = await Promise.all([new Response(stop.stdout).text(), new Response(stop.stderr).text(), stop.exited]);
  if (code !== 0) throw new Error((stderr.trim() || stdout.trim() || `claude exited with code ${code}`).slice(-400));
  return true;
}
