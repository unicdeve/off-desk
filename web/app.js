const $ = (id) => document.getElementById(id);
const post = (path, body) => fetch(path, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
const cards = new Map();
let state = null;

function el(tag, props = {}, ...children) {
  const node = Object.assign(document.createElement(tag), props);
  node.append(...children);
  return node;
}

function describe(p) {
  const i = p.input;
  if (p.tool === "Bash") return i.command + (i.description ? "\n\n# " + i.description : "");
  if (p.tool === "Edit") return `${i.file_path}\n\n--- remove\n${i.old_string}\n\n+++ add\n${i.new_string}`;
  if (p.tool === "Write") return `${i.file_path}\n\n${i.content}`;
  if (p.tool === "ExitPlanMode" && i.plan) return i.plan;
  if (p.tool === "AskUserQuestion" && Array.isArray(i.questions))
    return i.questions.map((q) => q.question + "\n" + (q.options || []).map((o) => "  - " + o.label).join("\n")).join("\n\n");
  return JSON.stringify(i, null, 2);
}

function card(p) {
  const note = el("textarea", { rows: 2, placeholder: "Tell Claude what to do instead (optional)" });
  const decide = async (behavior) => {
    $("error").textContent = "";
    try {
      const res = await post("/api/decide", { id: p.id, behavior, message: note.value });
      if (!res.ok) $("error").textContent = await res.text();
    } catch {
      $("error").textContent = "Can't reach your Mac. Nothing was sent.";
    }
    refresh();
  };
  const question = p.tool === "AskUserQuestion";
  const row = el("div", { className: "row" },
    el("button", { className: "deny", textContent: "Deny", onclick: () => decide("deny") }));
  if (!question) row.append(el("button", { className: "allow", textContent: "Approve", onclick: () => decide("allow") }));
  const time = new Date(p.createdAt).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
  return el("div", { className: "card" },
    el("div", { className: "meta", textContent: `${p.cwd.split("/").pop()} · ${time}`, title: p.cwd }),
    el("div", { className: "tool", textContent: question ? "Claude has a question (answer it on your Mac)" : `Claude wants to use ${p.tool}` }),
    el("pre", { textContent: describe(p) }),
    note, row,
    el("button", { className: "quiet", textContent: "Dismiss, I'll handle it on the Mac", onclick: () => decide("dismiss") }));
}

function render() {
  $("pair").hidden = !!state;
  $("mode").hidden = !state;
  $("push").hidden = !state || state.push || !("PushManager" in window);
  $("empty").hidden = !state || state.pending.length > 0;
  $("test").hidden = !state || !state.push;
  $("warning").hidden = !state || state.away;
  if (state && !state.away) $("warning").textContent = "You're at your desk, so you won't be notified. " +
    (state.autoAway ? "Lock your Mac or tap At desk to switch to Away." : "Tap At desk to switch to Away.");
  if (state) {
    $("mode").textContent = state.away ? "Away" : "At desk";
    $("mode").classList.toggle("on", state.away);
  }
  // Keyed update, so a half-typed note survives polling.
  const ids = new Set((state?.pending ?? []).map((p) => p.id));
  for (const [id, node] of cards) if (!ids.has(id)) { node.remove(); cards.delete(id); }
  for (const p of state?.pending ?? []) if (!cards.has(p.id)) {
    const node = card(p);
    cards.set(p.id, node);
    $("list").append(node);
  }
}

let offline = false;
async function refresh() {
  try {
    const res = await fetch("/api/state");
    if (res.status === 401) state = null;
    else if (res.ok) state = await res.json();
    else throw new Error();
    if (offline) { offline = false; $("error").textContent = ""; }
    render();
  } catch {
    offline = true;
    $("error").textContent = "Can't reach your Mac. Is Tailscale on, and the Mac awake?";
  }
}

$("pair").onsubmit = async (e) => {
  e.preventDefault();
  const name = /iPhone/.test(navigator.userAgent) ? "iPhone" : /iPad/.test(navigator.userAgent) ? "iPad" : "Browser";
  const res = await post("/api/pair", { code: $("code").value.replace(/\D/g, ""), name });
  $("error").textContent = res.ok ? "" : await res.text();
  refresh();
};

$("mode").onclick = async () => {
  await post("/api/away", { away: !state.away });
  refresh();
};

$("push").onclick = async () => {
  try {
    if ((await Notification.requestPermission()) !== "granted") throw new Error("Notifications are blocked for this app.");
    const reg = await navigator.serviceWorker.ready;
    const key = Uint8Array.from(atob(state.vapidKey.replace(/-/g, "+").replace(/_/g, "/")), (c) => c.charCodeAt(0));
    const subscription = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: key });
    const res = await post("/api/push", { subscription });
    if (!res.ok) throw new Error(await res.text());
    $("error").textContent = "";
  } catch (e) {
    $("error").textContent = e.message;
  }
  refresh();
};

$("test").onclick = async () => {
  $("test").disabled = true;
  $("result").textContent = "Sending...";
  try {
    const res = await post("/api/test-push", {});
    $("result").textContent = res.ok ? "Sent. It should arrive in a few seconds." : await res.text();
  } catch {
    $("result").textContent = "Can't reach your Mac. Nothing was sent.";
  }
  $("test").disabled = false;
};

if ("serviceWorker" in navigator) navigator.serviceWorker.register("/sw.js");
refresh();
setInterval(() => { if (!document.hidden) refresh(); }, 2000);
document.addEventListener("visibilitychange", () => { if (!document.hidden) refresh(); });
