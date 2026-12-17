import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const dir = mkdtempSync(join(tmpdir(), "off-desk-test-"));
process.env.OFF_DESK_HOME = dir;
process.env.OFF_DESK_NO_CAFFEINATE = "1";
const { startServer } = await import("../src/server");
const { withHooks, withoutHooks } = await import("../src/install");
const { claudeArgs, listProjects, readDefaults } = await import("../src/tasks");

const { contextFrom, messageFrom, transcripts } = await import("../src/sessions");

const started: object[] = [];
let startError: string | null = null;
const compacted: string[] = [];
const stopped: string[] = [];
const fakeTasks = {
  stop: async (id: string) => { if (id !== "known") return false; stopped.push(id); return true; },
  compact: async (id: string) => { compacted.push(id); },
  listProjects: () => ["/code/api"],
  startTask: async (task: object) => {
    if (startError) throw new Error(startError);
    started.push(task);
    return "abc123";
  },
};

let s: ReturnType<typeof startServer>, cookie = "";
let locked: boolean | null = null;
const local = (path: string, body: object) =>
  fetch(`http://127.0.0.1:${s.hookPort}${path}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
const web = (path: string, body?: object, c = cookie) =>
  fetch(`http://127.0.0.1:${s.webPort}${path}`, {
    method: body ? "POST" : "GET",
    headers: { "content-type": "application/json", cookie: c },
    body: body && JSON.stringify(body),
  });
const ask = (tool = "Bash", input: object = { command: "ls" }, session = "a") =>
  local("/hook", { hook_event_name: "PermissionRequest", session_id: session, cwd: "/x", tool_name: tool, tool_input: input });
const list = async () => ((await (await web("/api/state")).json()) as any).pending;
const waitFor = async (n: number) => {
  for (let i = 0; i < 100; i++) { const l = await list(); if (l.length === n) return l; await Bun.sleep(20); }
  throw new Error(`never saw ${n} pending`);
};

const power = { off: false, battery: null as number | null, calls: [] as boolean[] };
const fakePower = {
  disableSleep: async (on: boolean) => { power.off = on; power.calls.push(on); return true; },
  sleepDisabled: async () => power.off,
  battery: async () => power.battery,
};
const removed: string[] = [];
beforeAll(async () => {
  s = startServer({ hook: 0, web: 0 }, async () => locked, fakeTasks, {
    list: () => [{ id: "known", title: "Fix login", cwd: "/code/api", updatedAt: 1 }],
    messages: (id: string) => (id === "known" ? [{ role: "user" as const, text: "hi" }] : null),
    remove: (id: string) => id === "known" && (removed.push(id), true),
  }, fakePower);
  const { code } = (await (await local("/pair", {})).json()) as any;
  const res = await web("/api/pair", { code });
  cookie = res.headers.get("set-cookie")!.split(";")[0]!;
});
afterAll(() => { s.stop(); rmSync(dir, { recursive: true }); });

describe("auth", () => {
  test("no cookie, no access", async () => {
    expect((await web("/api/state", undefined, "")).status).toBe(401);
    expect((await web("/api/decide", { id: "x", behavior: "allow" }, "")).status).toBe(401);
    expect((await web("/api/away", { away: true }, "off_desk=nope")).status).toBe(401);
  });
  test("hook and admin routes are not on the web port", async () => {
    expect((await web("/hook", {})).status).toBe(404);
    expect((await web("/pair", {})).status).toBe(404);
  });
  test("code locks after 5 wrong tries", async () => {
    const { code } = (await (await local("/pair", {})).json()) as any;
    for (let i = 0; i < 5; i++) expect((await web("/api/pair", { code: "bad" }, "")).status).toBe(403);
    expect((await web("/api/pair", { code }, "")).status).toBe(403);
  });
  test("code is single use", async () => {
    const { code } = (await (await local("/pair", {})).json()) as any;
    expect((await web("/api/pair", { code }, "")).status).toBe(204);
    expect((await web("/api/pair", { code }, "")).status).toBe(403);
  });
  test("push endpoint must be a real push service", async () => {
    expect((await web("/api/push", { subscription: { endpoint: "https://evil.test/x" } })).status).toBe(400);
  });
});

describe("requests", () => {
  test("approve", async () => {
    const hook = ask();
    const [p] = await waitFor(1);
    expect((await web("/api/decide", { id: p.id, behavior: "allow" })).status).toBe(204);
    expect(((await (await hook).json()) as any).hookSpecificOutput.decision).toEqual({ behavior: "allow" });
  });
  test("deny with a note", async () => {
    const hook = ask();
    const [p] = await waitFor(1);
    await web("/api/decide", { id: p.id, behavior: "deny", message: "use pnpm" });
    expect(((await (await hook).json()) as any).hookSpecificOutput.decision).toEqual({ behavior: "deny", message: "use pnpm" });
  });
  test("dismiss makes no decision", async () => {
    const hook = ask();
    const [p] = await waitFor(1);
    await web("/api/decide", { id: p.id, behavior: "dismiss" });
    expect((await hook).status).toBe(204);
  });
  test("questions can't be blindly approved", async () => {
    const hook = ask("AskUserQuestion", { questions: [] });
    const [p] = await waitFor(1);
    expect((await web("/api/decide", { id: p.id, behavior: "allow" })).status).toBe(400);
    await web("/api/decide", { id: p.id, behavior: "dismiss" });
    await hook;
  });
  describe("questions", () => {
    const input = {
      questions: [
        { question: "Which fruit?", options: [{ label: "Apple" }, { label: "Mango" }] },
        { question: "Which colors?", multiSelect: true, options: [{ label: "Red" }, { label: "Blue" }] },
      ],
    };
    test("answers are sent back to Claude with the original input", async () => {
      const hook = ask("AskUserQuestion", input);
      const [p] = await waitFor(1);
      const answers = { "Which fruit?": "Mango", "Which colors?": "Red, Blue" };
      expect((await web("/api/decide", { id: p.id, behavior: "answer", answers })).status).toBe(204);
      expect(((await (await hook).json()) as any).hookSpecificOutput.decision).toEqual({
        behavior: "allow", updatedInput: { ...input, answers },
      });
    });
    for (const [name, answers] of Object.entries({
      missing: undefined,
      partial: { "Which fruit?": "Mango" },
      blank: { "Which fruit?": "Mango", "Which colors?": "  " },
      "not a string": { "Which fruit?": "Mango", "Which colors?": ["Red"] },
    }))
      test(`${name} answers are rejected and the question keeps waiting`, async () => {
        const hook = ask("AskUserQuestion", input);
        const [p] = await waitFor(1);
        expect((await web("/api/decide", { id: p.id, behavior: "answer", answers })).status).toBe(400);
        expect(await list()).toHaveLength(1);
        await web("/api/decide", { id: p.id, behavior: "dismiss" });
        await hook;
      });
    test("a Bash request can't be 'answered'", async () => {
      const hook = ask();
      const [p] = await waitFor(1);
      expect((await web("/api/decide", { id: p.id, behavior: "answer", answers: {} })).status).toBe(400);
      await web("/api/decide", { id: p.id, behavior: "dismiss" });
      await hook;
    });
  });

  test("PostToolUse clears only the matching call", async () => {
    const one = ask("Bash", { command: "one" }), two = ask("Bash", { command: "two" });
    await waitFor(2);
    await local("/hook", { hook_event_name: "PostToolUse", session_id: "a", tool_name: "Bash", tool_input: { command: "two" } });
    expect((await two).status).toBe(204);
    expect((await waitFor(1))[0].input.command).toBe("one");
    await local("/hook", { hook_event_name: "Stop", session_id: "a" });
    expect((await one).status).toBe(204);
  });
  for (const event of ["Stop", "UserPromptSubmit", "SessionEnd"])
    test(`${event} clears its own session only`, async () => {
      const mine = ask("Bash", {}, "mine"), other = ask("Bash", {}, "other");
      await waitFor(2);
      await local("/hook", { hook_event_name: event, session_id: "mine" });
      expect((await mine).status).toBe(204);
      expect((await waitFor(1))[0].session).toBe("other");
      await local("/hook", { hook_event_name: "Stop", session_id: "other" });
      await other;
    });
  test("deciding on something gone is a 410", async () => {
    expect((await web("/api/decide", { id: "gone", behavior: "allow" })).status).toBe(410);
  });
});

describe("finished sessions", () => {
  const stop = (session = "f") => local("/finished", { hook_event_name: "Stop", session_id: session, cwd: "/x", last_assistant_message: "All done." });
  const finished = async () => ((await (await web("/api/state")).json()) as any).finished;
  const waitForFinished = async (session = "f") => {
    for (let i = 0; i < 100; i++) { const f = (await finished()).find((f: any) => f.session === session); if (f) return f; await Bun.sleep(20); }
    throw new Error("never showed up");
  };

  test("a reply is handed back to the waiting hook", async () => {
    const hook = stop();
    const f = await waitForFinished();
    expect(f.message).toBe("All done.");
    expect((await web("/api/reply", { id: f.id, message: "now run the tests" })).status).toBe(204);
    expect(await (await hook).text()).toEndWith("\n\nnow run the tests");
    expect(await finished()).toEqual([]);
  });
  test("empty replies are rejected, dismiss sends nothing", async () => {
    const hook = stop();
    const f = await waitForFinished();
    expect((await web("/api/reply", { id: f.id, message: "   " })).status).toBe(400);
    expect((await web("/api/reply", { id: f.id, dismiss: true })).status).toBe(204);
    expect((await hook).status).toBe(204);
  });
  test("needs a paired device", async () => {
    expect((await web("/api/reply", { id: "x", message: "hi" }, "")).status).toBe(401);
  });
  test("replying to a session that moved on is a 410", async () => {
    expect((await web("/api/reply", { id: "gone", message: "hi" })).status).toBe(410);
  });
  for (const event of ["UserPromptSubmit", "SessionEnd", "PostToolUse"])
    test(`${event} clears it`, async () => {
      const hook = stop();
      await waitForFinished();
      await local("/hook", { hook_event_name: event, session_id: "f" });
      expect((await hook).status).toBe(204);
      expect(await finished()).toEqual([]);
    });
  test("the regular Stop hook doesn't clear it", async () => {
    const hook = stop();
    const f = await waitForFinished();
    await local("/hook", { hook_event_name: "Stop", session_id: "f" });
    expect(await finished()).toHaveLength(1);
    await web("/api/reply", { id: f.id, dismiss: true });
    await hook;
  });
  test("one card per session", async () => {
    const first = stop();
    const a = await waitForFinished();
    const second = stop();
    expect((await first).status).toBe(204);
    const b = await waitForFinished();
    expect(b.id).not.toBe(a.id);
    expect(await finished()).toHaveLength(1);
    await web("/api/reply", { id: b.id, dismiss: true });
    await second;
  });
});

describe("new tasks", () => {
  const task = { dir: "/code/api", prompt: "fix the login bug", mode: "manual" };

  test("starts Claude in the chosen project", async () => {
    const res = await web("/api/tasks", task);
    expect(await res.json()).toEqual({ id: "abc123" });
    expect(started.pop()).toEqual({ ...task, worktree: false });
  });
  test("needs a paired device", async () => {
    expect((await web("/api/tasks", task, "")).status).toBe(401);
    expect((await web("/api/projects", undefined, "")).status).toBe(401);
    expect(started).toEqual([]);
  });
  for (const [name, change] of Object.entries({
    "an untrusted folder": { dir: "/etc" },
    "a path that escapes a trusted folder": { dir: "/code/api/../../etc" },
    "bypassPermissions": { mode: "bypassPermissions" },
    "an empty prompt": { prompt: "   " },
  }))
    test(`refuses ${name}`, async () => {
      expect((await web("/api/tasks", { ...task, ...change })).status).toBe(400);
      expect(started).toEqual([]);
    });
  test("reports why Claude didn't start", async () => {
    startError = "not logged in";
    const res = await web("/api/tasks", task);
    startError = null;
    expect(res.status).toBe(502);
    expect(await res.text()).toContain("not logged in");
  });
  test("a prompt that looks like a flag stays a prompt", () => {
    const args = claudeArgs({ ...task, mode: "manual", prompt: "--dangerously-skip-permissions" });
    expect(args.slice(-2)).toEqual(["--", "--dangerously-skip-permissions"]);
  });
  test("model and effort become flags before the prompt", () => {
    const args = claudeArgs({ ...task, mode: "manual", model: "opus", effort: "high" });
    expect(args).toContain("--model"); expect(args[args.indexOf("--model") + 1]).toBe("opus");
    expect(args[args.indexOf("--effort") + 1]).toBe("high");
    expect(args.indexOf("--effort")).toBeLessThan(args.indexOf("--"));
    expect(claudeArgs({ ...task, mode: "manual" })).not.toContain("--model");
  });
  test("reads the Mac's default model and effort", () => {
    const home = join(dir, "defaults-home");
    mkdirSync(join(home, ".claude"), { recursive: true });
    writeFileSync(join(home, ".claude", "settings.json"), JSON.stringify({ model: "claude-opus-5-5[1m]", effortLevel: "high" }));
    expect(readDefaults(home)).toEqual({ model: "opus", effort: "high", mode: "manual" });
    writeFileSync(join(home, ".claude", "settings.json"), JSON.stringify({ model: "sonnet", permissions: { defaultMode: "auto" }, modelSettings: { "claude-opus-5-5": { effortLevel: "high" }, "claude-sonnet-5-5": { effortLevel: "medium" } } }));
    expect(readDefaults(home)).toEqual({ model: "sonnet", effort: "medium", mode: "auto" });
    expect(readDefaults(join(dir, "nowhere"))).toEqual({ model: "", effort: "", mode: "manual" });
  });
  test("a worktree task uses --worktree instead of disabling isolation", () => {
    const args = claudeArgs({ ...task, mode: "manual", worktree: true });
    expect(args).toContain("--worktree");
    expect(args).not.toContain("--settings");
    expect(claudeArgs({ ...task, mode: "manual" })).not.toContain("--worktree");
  });
  test("lists only trusted folders that exist", () => {
    const home = join(dir, "fake-home");
    const trusted = join(process.cwd(), "src"), untrusted = join(process.cwd(), "web");
    mkdirSync(home);
    writeFileSync(join(home, ".claude.json"), JSON.stringify({ projects: {
      [trusted]: { hasTrustDialogAccepted: true },
      [untrusted]: { hasTrustDialogAccepted: false },
      "/does/not/exist": { hasTrustDialogAccepted: true },
      [home]: { hasTrustDialogAccepted: true },
    }}));
    expect(listProjects(home)).toEqual([trusted]);
  });
});

describe("sessions", () => {
  const status = async (id = "known") => ((await (await web("/api/state")).json()) as any).sessions.find((s: any) => s.id === id)?.status;
  const event = (hook_event_name: string) => local("/hook", { hook_event_name, session_id: "known" });

  test("status follows the hooks", async () => {
    expect(await status()).toBe("idle");
    await event("UserPromptSubmit");
    expect(await status()).toBe("working");
    const hook = ask("Bash", {}, "known");
    await waitFor(1);
    expect(await status()).toBe("needs");
    await event("Stop");
    await hook;
    expect(await status()).toBe("idle");
    const reply = local("/finished", { hook_event_name: "Stop", session_id: "known", cwd: "/code/api" });
    for (let i = 0; i < 100 && (await status()) !== "finished"; i++) await Bun.sleep(20);
    expect(await status()).toBe("finished");
    await event("SessionEnd");
    await reply;
    expect(await status()).toBe("idle");
  });
  test("a waiting session without a transcript is still listed", async () => {
    const hook = ask("Bash", {}, "brand-new");
    await waitFor(1);
    expect(await status("brand-new")).toBe("needs");
    await local("/hook", { hook_event_name: "Stop", session_id: "brand-new" });
    await hook;
  });
  test("archiving hides an idle session until restored", async () => {
    const get = async () => ((await (await web("/api/state")).json()) as any).sessions.find((s: any) => s.id === "known");
    expect((await web("/api/archive", { id: "nope" })).status).toBe(404);
    expect((await web("/api/archive", { id: "known" })).status).toBe(204);
    expect((await get()).archived).toBe(true);
    await event("UserPromptSubmit");
    expect((await get()).archived).toBe(false);
    await event("SessionEnd");
    expect((await web("/api/archive", { id: "known", archived: false })).status).toBe(204);
    expect((await get()).archived).toBe(false);
  });
  test("compacting needs a paired device and an idle, known session", async () => {
    expect((await web("/api/compact", { id: "known" }, "")).status).toBe(401);
    expect((await web("/api/compact", { id: "nope" })).status).toBe(404);
    await event("UserPromptSubmit");
    expect((await web("/api/compact", { id: "known" })).status).toBe(409);
    await event("SessionEnd");
    expect((await web("/api/compact", { id: "known" })).status).toBe(204);
    expect(compacted).toEqual(["known"]);
  });
  test("closing a background session needs a paired device, and an idle session that is running in the background", async () => {
    expect((await web("/api/stop", { id: "known" }, "")).status).toBe(401);
    expect((await web("/api/stop", { id: "nope" })).status).toBe(404);
    await event("UserPromptSubmit");
    expect((await web("/api/stop", { id: "known" })).status).toBe(409);
    await event("SessionEnd");
    expect((await web("/api/stop", { id: "known" })).status).toBe(204);
    expect(stopped).toEqual(["known"]);
  });
  test("deleting needs a paired device and an idle, known session", async () => {
    expect((await web("/api/delete", { id: "known" }, "")).status).toBe(401);
    expect((await web("/api/delete", { id: "nope" })).status).toBe(404);
    await event("UserPromptSubmit");
    expect((await web("/api/delete", { id: "known" })).status).toBe(409);
    await event("SessionEnd");
    expect((await web("/api/delete", { id: "known" })).status).toBe(204);
    expect(removed).toEqual(["known"]);
  });
  test("messages need a paired device and a known session", async () => {
    expect((await web("/api/messages?session=known", undefined, "")).status).toBe(401);
    expect((await web("/api/messages?session=../../etc/passwd")).status).toBe(404);
    expect(await (await web("/api/messages?session=known")).json()).toEqual([{ role: "user", text: "hi" }]);
  });
});

describe("transcripts", () => {
  const user = (content: unknown, extra: object = {}) => ({ type: "user", message: { content }, ...extra });
  test("strips editor context from prompts", () => {
    expect(messageFrom(user("<ide_opened_file>opened x</ide_opened_file>fix the bug"))).toEqual({ role: "user", text: "fix the bug" });
  });
  test("shows replies sent from the phone as your messages", () => {
    const content = '<task-notification>\n</task-notification>\n<system-reminder>\nStop hook blocking error from command "Stop": The user sent this from their phone using off-desk. Treat it as their next message:\n\ncommit it\n</system-reminder>';
    expect(messageFrom(user(content, { origin: { kind: "task-notification" } }))).toEqual({ role: "user", text: "commit it" });
  });
  test("hides tool results, other system messages and subagents", () => {
    expect(messageFrom(user([{ type: "tool_result", content: "secret output" }]))).toBeNull();
    expect(messageFrom(user("background job done", { origin: { kind: "task-notification" } }))).toBeNull();
    expect(messageFrom({ type: "assistant", isSidechain: true, message: { content: [{ type: "text", text: "sub" }] } })).toBeNull();
    expect(messageFrom({ type: "assistant", message: { content: [{ type: "tool_use", name: "Bash" }] } })).toBeNull();
  });
  test("reads how full the context window is from the last usage", () => {
    const usage = (n: number) => ({ type: "assistant", message: { usage: { input_tokens: 1, cache_read_input_tokens: n, cache_creation_input_tokens: 9 } } });
    expect(contextFrom([usage(10), usage(90)])).toEqual({ tokens: 100, limit: 400_000 });
    expect(contextFrom([usage(500_000)])?.limit).toBe(1_000_000);
    expect(contextFrom([{ type: "user" }])).toBeUndefined();
  });
  test("lists interactive sessions with their title, and skips scripted ones", () => {
    const root = join(dir, "projects");
    mkdirSync(join(root, "-code-api"), { recursive: true });
    const write = (id: string, entrypoint: string) => writeFileSync(join(root, "-code-api", `${id}.jsonl`), [
      user("add dark mode", { entrypoint, cwd: "/code/api" }),
      { type: "assistant", message: { content: [{ type: "text", text: "On it." }] } },
      { type: "assistant", message: { content: [{ type: "text", text: "Done." }] } },
      { type: "ai-title", aiTitle: "Add dark mode" },
    ].map((r) => JSON.stringify(r)).join("\n"));
    const a = "11111111-1111-1111-1111-111111111111";
    write(a, "claude-vscode");
    write("22222222-2222-2222-2222-222222222222", "sdk-cli");
    const t = transcripts(root);
    expect(t.list().map((s) => [s.id, s.title, s.cwd])).toEqual([[a, "Add dark mode", "/code/api"]]);
    expect(t.messages(a)).toEqual([{ role: "user", text: "add dark mode" }, { role: "assistant", text: "On it.\n\nDone." }]);
    expect(t.messages("22222222-2222-2222-2222-222222222222")).toBeNull();
  });
});

describe("auto-away", () => {
  const away = async () => ((await (await web("/api/state")).json()) as any).away;
  const screen = async (v: boolean | null) => { locked = v; await s.checkLock(); };

  test("lock turns it on, unlock turns it off", async () => {
    await screen(false);
    expect(await away()).toBe(false);
    await screen(true);
    expect(await away()).toBe(true);
    await screen(false);
    expect(await away()).toBe(false);
  });
  test("unlock doesn't undo away that you set yourself", async () => {
    await web("/api/away", { away: true });
    await screen(true);
    await screen(false);
    expect(await away()).toBe(true);
    await web("/api/away", { away: false });
  });
  test("switching to At desk while locked sticks", async () => {
    await screen(true);
    await web("/api/away", { away: false });
    await s.checkLock();
    expect(await away()).toBe(false);
    await screen(false);
  });
  test("an unreadable lock state changes nothing", async () => {
    await screen(true);
    await screen(null);
    expect(await away()).toBe(true);
    await screen(false);
  });
  test("can be turned off", async () => {
    await screen(true);
    await local("/auto", { on: false });
    expect(await away()).toBe(false);
    await screen(false);
    await screen(true);
    expect(await away()).toBe(false);
    await local("/auto", { on: true });
  });
});

describe("lid closed", () => {
  const lid = (on: boolean) => local("/lid", { on });
  const away = (on: boolean) => local("/away", { away: on });
  const settle = () => Bun.sleep(30);
  afterAll(async () => { await lid(false); await away(false); });

  test("sleep stays on until Away and opted in", async () => {
    await away(false); await lid(false); await settle();
    expect(power.off).toBe(false);
    await lid(true); await settle();
    expect(power.off).toBe(false); // opted in, but at your desk
    await away(true); await settle();
    expect(power.off).toBe(true);
  });

  test("back at your desk puts sleep back", async () => {
    await away(false); await settle();
    expect(power.off).toBe(false);
  });

  test("turning the option off while Away puts sleep back", async () => {
    await away(true); await settle();
    expect(power.off).toBe(true);
    await lid(false);
    expect(power.off).toBe(false);
  });

  test("low battery lets the Mac sleep", async () => {
    await lid(true); await settle();
    expect(power.off).toBe(true);
    power.battery = 10;
    await lid(true);
    expect(power.off).toBe(false);
    power.battery = null;
  });

  test("it's put back if something else cleared it", async () => {
    await lid(true); await settle();
    power.off = false;
    await lid(true);
    expect(power.off).toBe(true);
  });

  test("status reports it", async () => {
    const st = (await (await fetch(`http://127.0.0.1:${s.hookPort}/status`)).json()) as any;
    expect(st.lid).toBe(true);
    expect(st.lidActive).toBe(true);
  });
});

describe("test notification", () => {
  test("needs a paired device", async () => {
    expect((await web("/api/test-push", {}, "")).status).toBe(401);
  });
  test("explains when notifications are off", async () => {
    const res = await web("/api/test-push", {});
    expect(res.status).toBe(400);
    expect(await res.text()).toContain("aren't turned on");
  });
});

describe("settings.json", () => {
  const mine = { model: "opus", hooks: { Stop: [{ hooks: [{ type: "command", command: "say done" }] }] } };
  test("install keeps existing settings and hooks", () => {
    const out = withHooks(mine, "http://127.0.0.1:4780");
    expect(out.model).toBe("opus");
    expect(out.hooks.Stop).toHaveLength(3);
    expect(out.hooks.Stop[2].hooks[0].asyncRewake).toBe(true);
    expect(out.hooks.PermissionRequest[0].hooks[0].timeout).toBe(14400);
  });
  test("installing twice doesn't duplicate", () => {
    const once = withHooks(mine, "http://x");
    expect(withHooks(once, "http://x")).toEqual(once);
  });
  for (const entrypoint of ["sdk-cli", "sdk-ts", ""])
    test(`the reply hook does nothing when the entrypoint is "${entrypoint}"`, async () => {
      let called = false;
      const server = Bun.serve({ port: 0, fetch: () => ((called = true), new Response("a reply")) });
      const command = withHooks({}, `http://127.0.0.1:${server.port}`).hooks.Stop[1].hooks[0].command;
      const proc = Bun.spawn(["/bin/sh", "-c", command], { env: { CLAUDE_CODE_ENTRYPOINT: entrypoint }, stdin: new Blob(["{}"]) });
      expect(await proc.exited).toBe(0);
      expect(called).toBe(false);
      server.stop(true);
    });
  for (const entrypoint of ["cli", "claude-vscode"])
    test(`the reply hook wakes a ${entrypoint} session with the reply`, async () => {
      const server = Bun.serve({ port: 0, fetch: () => new Response("do the next thing") });
      const command = withHooks({}, `http://127.0.0.1:${server.port}`).hooks.Stop[1].hooks[0].command;
      const proc = Bun.spawn(["/bin/sh", "-c", command], { env: { CLAUDE_CODE_ENTRYPOINT: entrypoint }, stdin: new Blob(["{}"]), stderr: "pipe" });
      expect(await new Response(proc.stderr).text()).toBe("do the next thing");
      expect(await proc.exited).toBe(2);
      server.stop(true);
    });
  for (const signal of ["SIGTERM", "SIGKILL"] as const) {
    test(`a waiting hook stops its curl when the shell gets ${signal}, so the card clears`, async () => {
      let closed!: () => void;
      const gone = new Promise<void>((r) => (closed = r));
      const server = Bun.serve({
        port: 0,
        idleTimeout: 0,
        fetch: (req) => new Promise<Response>(() => req.signal.addEventListener("abort", closed)),
      });
      try {
        const command = withHooks({}, `http://127.0.0.1:${server.port}`).hooks.PermissionRequest[0].hooks[0].command;
        const proc = Bun.spawn(["/bin/sh", "-c", command], { stdin: new Blob(["{}"]) });
        await Bun.sleep(300);
        proc.kill(signal);
        await Promise.race([gone, Bun.sleep(4000).then(() => { throw new Error("curl outlived the shell"); })]);
      } finally {
        server.stop(true);
      }
    });
  }

  test("uninstall restores the original exactly", () => {
    expect(withoutHooks(withHooks(mine, "http://x"))).toEqual(mine);
  });
});
