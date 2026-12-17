import { createHash, randomBytes, randomInt, randomUUID } from "node:crypto";
import { basename, join } from "node:path";
import * as webpush from "web-push";
import { isScreenLocked } from "./lock";
import { transcripts } from "./sessions";
import { compactSession, listProjects, readDefaults, stopBackground, modes, models, efforts, startTask, type Mode } from "./tasks";
import { lowBattery, lidReady, realPower, spawnWatchdog, type Power } from "./lid";
import { hookPort, loadState, saveState, webPort, type Device } from "./config";

type HookEvent = {
  hook_event_name: string;
  session_id: string;
  cwd: string;
  tool_name?: string;
  tool_input?: unknown;
  last_assistant_message?: string;
};

/** A session where Claude finished its turn, with a hook waiting in the background for a reply. */
type Finished = {
  id: string;
  session: string;
  cwd: string;
  message: string;
  createdAt: number;
  finish: (reply?: string) => void;
};

type Question = { question: string };

function questionsIn(input: unknown): Question[] {
  const qs = (input as { questions?: unknown } | null)?.questions;
  return Array.isArray(qs) ? qs.filter((q): q is Question => typeof q?.question === "string") : [];
}

/** One non-empty answer per question, and nothing else. Null if that's not what we got. */
function validAnswers(input: unknown, raw: unknown): Record<string, string> | null {
  const questions = questionsIn(input);
  if (!questions.length || typeof raw !== "object" || raw === null) return null;
  const entries: [string, string][] = [];
  for (const { question } of questions) {
    const value = Object.hasOwn(raw, question) ? (raw as Record<string, unknown>)[question] : null;
    if (typeof value !== "string" || !value.trim()) return null;
    entries.push([question, value.trim()]);
  }
  return Object.fromEntries(entries);
}

type Pending = {
  id: string;
  session: string;
  cwd: string;
  tool: string;
  input: unknown;
  createdAt: number;
  finish: (decision?: object) => void;
};

export function startServer(
  ports = { hook: hookPort, web: webPort },
  readLock = isScreenLocked,
  tasks: { listProjects: typeof listProjects; startTask: typeof startTask; compact?: typeof compactSession; stop?: typeof stopBackground } = { listProjects, startTask, compact: compactSession, stop: stopBackground },
  sessions = transcripts(),
  power: Power = realPower,
) {
  const state = loadState();
  const pending = new Map<string, Pending>();
  const finished = new Map<string, Finished>();
  // Sessions where Claude is in the middle of a turn, going by the hooks we've seen.
  const working = new Map<string, number>();
  const compacting = new Set<string>();
  let pairing: { code: string; expires: number; attempts: number } | null = null;
  let caffeinate: ReturnType<typeof Bun.spawn> | null = null;

  // Lid-closed sleep prevention, on while Away and opted in with `off-desk lid on`.
  let sleepOff = false;
  let watchdog: ReturnType<typeof Bun.spawn> | null = null;
  let syncing = Promise.resolve();
  const syncSleep = () => (syncing = syncing.then(applySleep, applySleep));
  async function applySleep() {
    let want = state.away && state.lidAwake === true;
    if (want) {
      const pct = await power.battery();
      if (pct !== null && pct < lowBattery) want = false;
    }
    if (want && sleepOff && !(await power.sleepDisabled())) sleepOff = false; // something put it back, e.g. an old watchdog
    if (want === sleepOff) {
      // A crash can leave sleep disabled behind us. Undo it, but only when we've never set it.
      if (!want && !watchdog && (await power.sleepDisabled())) await power.disableSleep(false);
      return;
    }
    if (want) watchdog ??= spawnWatchdog(process.pid);
    if (await power.disableSleep(want)) {
      sleepOff = want;
      if (!want) { watchdog?.kill(); watchdog = null; }
    } else if (want) console.error("couldn't keep the Mac awake with the lid closed. Run `off-desk lid on` again.");
  }

  const hash = (s: string) => createHash("sha256").update(s).digest("hex");

  function syncCaffeinate() {
    if (process.env.OFF_DESK_NO_CAFFEINATE) return;
    if (state.away && !caffeinate) {
      // -w: exits by itself if this server dies
      caffeinate = Bun.spawn(["/usr/bin/caffeinate", "-i", "-s", "-w", String(process.pid)]);
    } else if (!state.away && caffeinate) {
      caffeinate.kill();
      caffeinate = null;
    }
  }

  function send(d: Device, payload: { title: string; body: string }) {
    return webpush
      .sendNotification(d.push!, JSON.stringify(payload), {
        TTL: 3600,
        urgency: "high",
        timeout: 10_000,
        vapidDetails: { subject: "https://github.com/web-push-libs/web-push", ...state.vapid },
      })
      .catch((e) => {
        console.error(`push to ${d.name} failed:`, e.statusCode ?? e.message, e.body ?? "");
        if (e.statusCode === 404 || e.statusCode === 410) {
          delete d.push;
          saveState(state);
        }
        throw e;
      });
  }

  function broadcast(payload: { title: string; body: string }) {
    for (const d of state.devices) if (d.push) send(d, payload).catch(() => {});
  }

  function notify(p: Pending) {
    const input = p.input as Record<string, unknown> | null;
    const question = p.tool === "AskUserQuestion" ? questionsIn(input)[0]?.question : undefined;
    const detail = String(input?.command ?? input?.file_path ?? input?.url ?? "");
    broadcast({
      title: `${basename(p.cwd)}: ${question ? "Claude has a question" : p.tool}`,
      body: (question ?? detail).slice(0, 180) || "Claude is waiting for you",
    });
  }

  function setAway(away: boolean, fromLock = false) {
    const was = state.away;
    state.away = away;
    state.awayFromLock = away && fromLock;
    saveState(state);
    syncCaffeinate();
    void syncSleep();
    // Something may have got stuck before you remembered to flip the switch.
    if (away && !was) pending.forEach(notify);
  }

  // Acts only when the lock state changes, so a manual choice sticks until the next lock or unlock.
  let lastLocked: boolean | null = null;
  const autoAwayOn = () => state.autoAway !== false;
  async function checkLock() {
    if (!autoAwayOn()) return;
    const locked = await readLock();
    if (locked === null || locked === lastLocked || !autoAwayOn()) return;
    lastLocked = locked;
    if (locked && !state.away) setAway(true, true);
    else if (!locked && state.awayFromLock) setAway(false);
  }

  function setLid(on: boolean) {
    state.lidAwake = on;
    saveState(state);
    return syncSleep();
  }

  function setAutoAway(on: boolean) {
    state.autoAway = on;
    lastLocked = null;
    if (!on && state.awayFromLock) setAway(false);
    else saveState(state);
  }

  function clear(match: (p: Pending) => boolean, firstOnly = false) {
    for (const p of pending.values()) {
      if (!match(p)) continue;
      p.finish();
      if (firstOnly) return;
    }
  }

  function clearFinished(session: string) {
    for (const f of finished.values()) if (f.session === session) f.finish();
  }

  // Held open until you reply from your phone, or the session moves on without you.
  // A reply is returned as plain text, which the hook hands to Claude Code to wake the session.
  function waitForReply(ev: HookEvent, signal: AbortSignal) {
    working.delete(ev.session_id);
    clearFinished(ev.session_id);
    return new Promise<Response>((resolve) => {
      const id = randomUUID();
      const f: Finished = {
        id,
        session: ev.session_id,
        cwd: ev.cwd,
        message: ev.last_assistant_message ?? "",
        createdAt: Date.now(),
        finish(reply) {
          if (!finished.delete(id)) return;
          resolve(
            reply
              ? new Response(`The user sent this from their phone using off-desk. Treat it as their next message:\n\n${reply}`)
              : new Response(null, { status: 204 }),
          );
        },
      };
      finished.set(id, f);
      signal.addEventListener("abort", () => f.finish());
      if (state.away) {
        broadcast({ title: `${basename(f.cwd)}: Claude finished`, body: f.message.slice(0, 180) || "Ready for your next message" });
      }
    });
  }

  function handleHook(ev: HookEvent, signal: AbortSignal): Response | Promise<Response> {
    const same = (p: Pending) => p.session === ev.session_id;
    switch (ev.hook_event_name) {
      case "PermissionRequest":
        clearFinished(ev.session_id);
        return new Promise<Response>((resolve) => {
          const id = randomUUID();
          const p: Pending = {
            id,
            session: ev.session_id,
            cwd: ev.cwd,
            tool: ev.tool_name ?? "unknown",
            input: ev.tool_input ?? {},
            createdAt: Date.now(),
            finish(decision) {
              if (!pending.delete(id)) return;
              resolve(
                decision
                  ? Response.json({ hookSpecificOutput: { hookEventName: "PermissionRequest", decision } })
                  : new Response(null, { status: 204 }),
              );
            },
          };
          pending.set(id, p);
          signal.addEventListener("abort", () => p.finish());
          if (state.away) notify(p);
        });
      case "PostToolUse":
      case "PostToolUseFailure": {
        clearFinished(ev.session_id);
        working.set(ev.session_id, Date.now());
        // PermissionRequest has no tool_use_id, so match on the call itself.
        const input = JSON.stringify(ev.tool_input ?? {});
        clear(
          (p) => same(p) && p.tool === ev.tool_name && (p.tool === "AskUserQuestion" || JSON.stringify(p.input) === input),
          true,
        );
        break;
      }
      case "Stop":
        clear(same);
        working.delete(ev.session_id);
        break;
      case "UserPromptSubmit":
        clear(same);
        clearFinished(ev.session_id);
        working.set(ev.session_id, Date.now());
        break;
      case "SessionEnd":
        clear(same);
        clearFinished(ev.session_id);
        working.delete(ev.session_id);
        break;
    }
    return new Response(null, { status: 204 });
  }

  function sessionList() {
    const needs = new Set([...pending.values()].map((p) => p.session));
    const done = new Set([...finished.values()].map((f) => f.session));
    const status = (id: string) =>
      needs.has(id) ? "needs" : done.has(id) ? "finished" : Date.now() - (working.get(id) ?? 0) < 30 * 60_000 ? "working" : "idle";
    const archived = new Set(state.archived);
    // Archiving only hides a session while it's idle, so a request that needs you is never buried.
    const list = sessions.list().map((s) => ({ ...s, status: status(s.id), archived: archived.has(s.id) && status(s.id) === "idle" }));
    // Something can be waiting on you before its transcript is readable. It still needs a place in the list.
    for (const x of [...pending.values(), ...finished.values()]) {
      if (list.some((s) => s.id === x.session)) continue;
      list.unshift({ id: x.session, title: basename(x.cwd), cwd: x.cwd, updatedAt: x.createdAt, status: status(x.session), archived: false });
    }
    return list;
  }

  const json = async (req: Request): Promise<any> => {
    if (!req.headers.get("content-type")?.startsWith("application/json")) return null;
    return req.json().catch(() => null);
  };

  // Local only. Hooks and the CLI talk to this port. It is never given to Tailscale.
  const hookServer = Bun.serve({
    hostname: "127.0.0.1",
    port: ports.hook,
    idleTimeout: 0,
    async fetch(req) {
      const host = new URL(req.url).hostname;
      if (host !== "127.0.0.1" && host !== "localhost") return new Response("bad host", { status: 403 });
      const path = new URL(req.url).pathname;
      if (path === "/status") {
        return Response.json({
          away: state.away,
          autoAway: state.autoAway !== false,
          lid: state.lidAwake === true,
          lidReady: lidReady(),
          lidActive: sleepOff,
          pending: pending.size,
          devices: state.devices.map(({ id, name, push }) => ({ id, name, push: !!push })),
        });
      }
      if (req.method !== "POST") return new Response("not found", { status: 404 });
      const body = await json(req);
      if (!body) return new Response("expected json", { status: 400 });
      switch (path) {
        case "/hook":
          return handleHook(body, req.signal);
        case "/finished":
          return waitForReply(body, req.signal);
        case "/away":
          setAway(body.away === true);
          return Response.json({ away: state.away });
        case "/lid":
          await setLid(body.on === true);
          return Response.json({ lid: state.lidAwake === true, active: sleepOff });
        case "/auto":
          setAutoAway(body.on === true);
          return Response.json({ autoAway: state.autoAway });
        case "/pair":
          pairing = { code: String(randomInt(1e8)).padStart(8, "0"), expires: Date.now() + 600_000, attempts: 0 };
          return Response.json({ code: pairing.code });
        case "/unpair":
          state.devices = [];
          pairing = null;
          saveState(state);
          return Response.json({ ok: true });
      }
      return new Response("not found", { status: 404 });
    },
  });

  const webDir = join(import.meta.dir, "..", "web");
  const assets: Record<string, string> = {
    "/": "index.html",
    "/app.js": "app.js",
    "/theme.js": "theme.js",
    "/sw.js": "sw.js",
    "/manifest.webmanifest": "manifest.webmanifest",
    "/icon.png": "icon.png",
  };

  function deviceFor(req: Request): Device | undefined {
    const token = new Bun.CookieMap(req.headers.get("cookie") ?? "").get("off_desk");
    if (!token) return;
    const h = hash(token);
    return state.devices.find((d) => d.tokenHash === h);
  }

  // Exposed to your tailnet through `tailscale serve`. Everything under /api needs a paired device.
  const webServer = Bun.serve({
    hostname: "127.0.0.1",
    port: ports.web,
    idleTimeout: 60, // starting a task can take longer than Bun's 10s default
    async fetch(req) {
      const path = new URL(req.url).pathname;
      if (req.method === "GET" && Object.hasOwn(assets, path)) {
        return new Response(Bun.file(join(webDir, assets[path]!)), {
          headers: {
            "cache-control": "no-cache",
            "content-security-policy": "default-src 'self'; style-src 'self' 'unsafe-inline'; frame-ancestors 'none'",
          },
        });
      }
      if (!path.startsWith("/api/")) return new Response("not found", { status: 404 });

      if (path === "/api/pair" && req.method === "POST") {
        const body = await json(req);
        if (!pairing || Date.now() > pairing.expires || ++pairing.attempts > 5) {
          pairing = null;
          return new Response("No active code. Run `off-desk pair` on your Mac.", { status: 403 });
        }
        if (hash(String(body?.code ?? "")) !== hash(pairing.code)) return new Response("Wrong code.", { status: 403 });
        pairing = null;
        const token = randomBytes(32).toString("base64url");
        state.devices.push({ id: randomUUID(), name: String(body.name ?? "device").slice(0, 60), tokenHash: hash(token), createdAt: Date.now() });
        saveState(state);
        return new Response(null, {
          status: 204,
          headers: { "set-cookie": `off_desk=${token}; HttpOnly; Secure; SameSite=Strict; Path=/; Max-Age=34560000` },
        });
      }

      const device = deviceFor(req);
      if (!device) return new Response("not paired", { status: 401 });

      if (path === "/api/state" && req.method === "GET") {
        return Response.json({
          away: state.away,
          autoAway: state.autoAway !== false,
          lid: state.lidAwake === true,
          vapidKey: state.vapid.publicKey,
          push: !!device.push,
          pending: [...pending.values()].map(({ finish, ...p }) => p),
          finished: [...finished.values()].map(({ finish, ...f }) => f),
          sessions: sessionList(),
        });
      }
      if (path === "/api/projects" && req.method === "GET") return Response.json(tasks.listProjects());
      if (path === "/api/defaults" && req.method === "GET") return Response.json(readDefaults());
      if (path === "/api/messages" && req.method === "GET") {
        const messages = sessions.messages(new URL(req.url).searchParams.get("session") ?? "");
        return messages ? Response.json(messages) : new Response("no such session", { status: 404 });
      }
      if (req.method !== "POST") return new Response("not found", { status: 404 });
      const body = await json(req);
      if (!body) return new Response("expected json", { status: 400 });
      switch (path) {
        case "/api/tasks": {
          const prompt = typeof body.prompt === "string" ? body.prompt.trim() : "";
          if (!prompt) return new Response("Describe the task first.", { status: 400 });
          if (!modes.includes(body.mode)) return new Response("Unknown permission mode.", { status: 400 });
          const model = body.model || undefined, effort = body.effort || undefined;
          if (model !== undefined && !(models as readonly string[]).includes(model)) return new Response("Unknown model.", { status: 400 });
          if (effort !== undefined && !(efforts as readonly string[]).includes(effort)) return new Response("Unknown effort level.", { status: 400 });
          if (!tasks.listProjects().includes(body.dir)) return new Response("That folder isn't one you've trusted in Claude Code.", { status: 400 });
          try {
            const id = await tasks.startTask({ dir: body.dir, prompt, mode: body.mode as Mode, worktree: body.worktree === true, model, effort });
            return Response.json({ id });
          } catch (e: any) {
            console.error("could not start task:", e.message);
            return new Response(`Couldn't start Claude: ${e.message}`, { status: 502 });
          }
        }
        case "/api/away":
          setAway(body.away === true);
          return Response.json({ away: state.away });
        case "/api/archive": {
          if (typeof body.id !== "string" || !sessions.list().some((s) => s.id === body.id)) return new Response("No such session.", { status: 404 });
          const rest = (state.archived ?? []).filter((id) => id !== body.id);
          state.archived = body.archived === false ? rest : [...rest, body.id];
          saveState(state);
          return new Response(null, { status: 204 });
        }
        case "/api/delete": {
          const id = body.id;
          if (typeof id !== "string") return new Response("No such session.", { status: 404 });
          const busy = [...pending.values()].some((p) => p.session === id) || [...finished.values()].some((f) => f.session === id) ||
            Date.now() - (working.get(id) ?? 0) < 30 * 60_000;
          if (busy) return new Response("Claude is still using this session. Try again when it's idle.", { status: 409 });
          if (!sessions.remove(id)) return new Response("No such session.", { status: 404 });
          if (state.archived?.includes(id)) {
            state.archived = state.archived.filter((x) => x !== id);
            saveState(state);
          }
          return new Response(null, { status: 204 });
        }
        case "/api/compact": {
          const session = typeof body.id === "string" ? sessions.list().find((s) => s.id === body.id) : undefined;
          if (!session) return new Response("No such session.", { status: 404 });
          const busy = [...pending.values()].some((p) => p.session === session.id) || [...finished.values()].some((f) => f.session === session.id) ||
            Date.now() - (working.get(session.id) ?? 0) < 30 * 60_000;
          if (busy) return new Response("Claude is still using this session. Compact it once it's idle.", { status: 409 });
          if (compacting.has(session.id)) return new Response("Already compacting.", { status: 409 });
          compacting.add(session.id);
          try {
            await tasks.compact?.(session.id, session.cwd);
          } catch (e: any) {
            console.error("could not compact:", e.message);
            return new Response(`Couldn't compact: ${e.message}`, { status: 502 });
          } finally {
            compacting.delete(session.id);
          }
          return new Response(null, { status: 204 });
        }
        case "/api/stop": {
          const id = body.id;
          if (typeof id !== "string") return new Response("No such session.", { status: 404 });
          if ([...pending.values()].some((p) => p.session === id)) return new Response("Claude is waiting on you. Answer it first.", { status: 409 });
          if (Date.now() - (working.get(id) ?? 0) < 30 * 60_000) return new Response("Claude is still working. Try again when it's idle.", { status: 409 });
          try {
            if (!(await tasks.stop?.(id))) return new Response("This session isn't running in the background.", { status: 404 });
          } catch (e: any) {
            console.error("could not stop:", e.message);
            return new Response(`Couldn't close it: ${e.message}`, { status: 502 });
          }
          clearFinished(id);
          return new Response(null, { status: 204 });
        }
        case "/api/decide": {
          const p = pending.get(body.id);
          if (!p) return new Response("This request is no longer waiting.", { status: 410 });
          if (body.behavior === "allow") {
            if (p.tool === "AskUserQuestion") return new Response("Pick an answer first.", { status: 400 });
            p.finish({ behavior: "allow" });
          } else if (body.behavior === "answer") {
            const answers = p.tool === "AskUserQuestion" ? validAnswers(p.input, body.answers) : null;
            if (!answers) return new Response("Every question needs an answer.", { status: 400 });
            p.finish({ behavior: "allow", updatedInput: { ...(p.input as object), answers } });
          } else if (body.behavior === "deny") {
            const note = String(body.message ?? "").trim();
            p.finish({ behavior: "deny", message: note || "The user denied this from their phone." });
          } else if (body.behavior === "dismiss") {
            p.finish();
          } else return new Response("bad behavior", { status: 400 });
          return new Response(null, { status: 204 });
        }
        case "/api/reply": {
          const f = finished.get(body.id);
          if (!f) return new Response("That session has moved on. Nothing was sent.", { status: 410 });
          if (body.dismiss === true) f.finish();
          else {
            const message = typeof body.message === "string" ? body.message.trim() : "";
            if (!message) return new Response("Write a message first.", { status: 400 });
            f.finish(message);
          }
          return new Response(null, { status: 204 });
        }
        case "/api/test-push": {
          if (!device.push) return new Response("Notifications aren't turned on for this device.", { status: 400 });
          try {
            await send(device, { title: "off-desk test", body: "If you can see this, notifications work." });
          } catch (e: any) {
            return new Response(`Couldn't send it (${e.statusCode ?? e.message}). Details are in ~/.off-desk/server.log`, { status: 502 });
          }
          return new Response(null, { status: 204 });
        }
        case "/api/push": {
          let url: URL;
          try {
            url = new URL(body.subscription?.endpoint);
          } catch {
            return new Response("bad subscription", { status: 400 });
          }
          const allowed = [".push.apple.com", ".googleapis.com", ".push.services.mozilla.com"];
          if (url.protocol !== "https:" || !allowed.some((s) => url.hostname.endsWith(s))) {
            return new Response("unknown push service", { status: 400 });
          }
          device.push = body.subscription;
          saveState(state);
          return new Response(null, { status: 204 });
        }
      }
      return new Response("not found", { status: 404 });
    },
  });

  syncCaffeinate();
  void syncSleep();
  void checkLock();
  const lockTimer = setInterval(checkLock, 2000);
  const batteryTimer = setInterval(syncSleep, 60_000);

  return {
    checkLock,
    hookPort: hookServer.port!,
    webPort: webServer.port!,
    stop() {
      clearInterval(lockTimer);
      clearInterval(batteryTimer);
      clear(() => true);
      finished.forEach((f) => f.finish());
      caffeinate?.kill();
      if (sleepOff) void power.disableSleep(false);
      watchdog?.kill();
      hookServer.stop(true);
      webServer.stop(true);
    },
  };
}
