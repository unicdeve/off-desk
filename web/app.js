const $ = (id) => document.getElementById(id);
const post = (path, body) => fetch(path, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
const cards = new Map();

function finishedCard(f) {
  const input = el("textarea", { rows: 3, placeholder: "Reply to Claude..." });
  const send = el("button", { className: "allow", textContent: "Send", disabled: true });
  input.oninput = () => { send.disabled = !input.value.trim(); };
  const submit = async (body) => {
    $("error").textContent = "";
    send.disabled = true;
    try {
      const res = await post("/api/reply", { id: f.id, ...body });
      if (!res.ok) { $("error").textContent = await res.text(); send.disabled = !input.value.trim(); }
    } catch {
      $("error").textContent = "Can't reach your Mac. Nothing was sent.";
      send.disabled = !input.value.trim();
    }
    refresh();
  };
  send.onclick = () => submit({ message: input.value });
  const time = new Date(f.createdAt).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
  return el("div", { className: "card" },
    el("div", { className: "meta", textContent: `${f.cwd.split("/").pop()} · ${time}`, title: f.cwd }),
    el("div", { className: "tool", textContent: "Claude finished" }),
    ...(f.message ? [el("pre", { className: "message", textContent: f.message })] : []),
    input, el("div", { className: "row" }, send),
    el("button", { className: "quiet", textContent: "Dismiss", onclick: () => submit({ dismiss: true }) }));
}
let state = null;
let composing = false;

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
  return JSON.stringify(i, null, 2);
}

// Builds the options for each question. answers() returns null until every question has one.
function questionForm(questions, onChange) {
  const fields = questions.map((q) => {
    const selected = new Set();
    const other = el("input", { type: "text", placeholder: "Other..." });
    const buttons = (q.options || []).map((o) => {
      const b = el("button", { type: "button", className: "option" }, el("span", { textContent: o.label }));
      if (o.description && o.description !== o.label) b.append(el("small", { textContent: o.description }));
      if (o.preview) b.append(el("code", { textContent: o.preview }));
      b.onclick = () => {
        if (q.multiSelect) selected.has(o.label) ? selected.delete(o.label) : selected.add(o.label);
        else { selected.clear(); selected.add(o.label); other.value = ""; }
        sync();
      };
      return [o.label, b];
    });
    function sync() {
      for (const [label, b] of buttons) {
        b.classList.toggle("selected", selected.has(label));
        b.setAttribute("aria-pressed", selected.has(label));
      }
      onChange();
    }
    other.oninput = () => {
      if (!q.multiSelect && other.value.trim()) selected.clear();
      sync();
    };
    const node = el("fieldset", {},
      el("legend", { textContent: q.question + (q.multiSelect ? " (pick any)" : "") }),
      ...buttons.map(([, b]) => b), other);
    const value = () => [...selected, other.value.trim()].filter(Boolean).join(", ");
    return { q, node, value };
  });
  return {
    nodes: fields.map((f) => f.node),
    answers() {
      if (fields.some((f) => !f.value())) return null;
      return Object.fromEntries(fields.map((f) => [f.q.question, f.value()]));
    },
  };
}

function card(p) {
  const note = el("textarea", { rows: 2, placeholder: "Tell Claude what to do instead (optional)" });
  const decide = async (behavior, extra = {}) => {
    $("error").textContent = "";
    try {
      const res = await post("/api/decide", { id: p.id, behavior, message: note.value, ...extra });
      if (!res.ok) $("error").textContent = await res.text();
    } catch {
      $("error").textContent = "Can't reach your Mac. Nothing was sent.";
    }
    refresh();
  };
  const question = p.tool === "AskUserQuestion";
  const row = el("div", { className: "row" },
    el("button", { className: "deny", textContent: "Deny", onclick: () => decide("deny") }));
  let body = [el("pre", { textContent: describe(p) })];
  if (!question) row.append(el("button", { className: "allow", textContent: "Approve", onclick: () => decide("allow") }));
  else if (Array.isArray(p.input.questions) && p.input.questions.length) {
    const send = el("button", { className: "allow", textContent: "Send answer", disabled: true });
    const form = questionForm(p.input.questions, () => { send.disabled = !form.answers(); });
    send.onclick = () => { const answers = form.answers(); if (answers) decide("answer", { answers }); };
    body = form.nodes;
    row.append(send);
    note.placeholder = "Denying? Tell Claude why (optional)";
  }
  const time = new Date(p.createdAt).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
  return el("div", { className: "card" },
    el("div", { className: "meta", textContent: `${p.cwd.split("/").pop()} · ${time}`, title: p.cwd }),
    el("div", { className: "tool", textContent: question ? "Claude has a question" : `Claude wants to use ${p.tool}` }),
    ...body,
    note, row,
    el("button", { className: "quiet", textContent: "Dismiss, I'll handle it on the Mac", onclick: () => decide("dismiss") }));
}

function render() {
  $("pair").hidden = !!state;
  $("new").hidden = !state || composing;
  $("task").hidden = !state || !composing;
  $("mode").hidden = !state;
  $("push").hidden = !state || state.push || !("PushManager" in window);
  const finished = state?.finished ?? [];
  $("empty").hidden = !state || composing || state.pending.length + finished.length > 0;
  $("test").hidden = !state || !state.push;
  $("warning").hidden = !state || state.away;
  if (state && !state.away) $("warning").textContent = "You're at your desk, so you won't be notified. " +
    (state.autoAway ? "Lock your Mac or tap At desk to switch to Away." : "Tap At desk to switch to Away.");
  if (state) {
    $("mode").textContent = state.away ? "Away" : "At desk";
    $("mode").classList.toggle("on", state.away);
  }
  // Keyed update, so a half-typed note survives polling.
  const ids = new Set([...(state?.pending ?? []), ...finished].map((p) => p.id));
  for (const [id, node] of cards) if (!ids.has(id)) { node.remove(); cards.delete(id); }
  for (const p of state?.pending ?? []) if (!cards.has(p.id)) {
    const node = card(p);
    cards.set(p.id, node);
    $("list").append(node);
  }
  for (const f of finished) if (!cards.has(f.id)) {
    const node = finishedCard(f);
    cards.set(f.id, node);
    $("finished").append(node);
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

const baseName = (dir) => dir.split("/").pop();
const syncStart = () => { $("start").disabled = !$("prompt").value.trim() || !$("dir").value; };
$("prompt").oninput = syncStart;

$("new").onclick = async () => {
  $("error").textContent = $("notice").textContent = "";
  try {
    const res = await fetch("/api/projects");
    if (!res.ok) throw new Error();
    const dirs = await res.json();
    if (!dirs.length) { $("error").textContent = "No trusted projects found. Open a project in Claude Code on your Mac first."; return; }
    const names = dirs.map(baseName);
    $("dir").replaceChildren(...dirs.map((dir, i) => el("option", {
      value: dir,
      // Two projects can share a folder name. Show the parent too when they do.
      textContent: names.indexOf(names[i]) === names.lastIndexOf(names[i]) ? names[i] : dir.split("/").slice(-2).join("/"),
    })));
    const last = localStorage.getItem("dir");
    if (dirs.includes(last)) $("dir").value = last;
  } catch {
    $("error").textContent = "Can't reach your Mac.";
    return;
  }
  composing = true;
  syncStart();
  render();
};

$("cancel").onclick = () => { composing = false; $("error").textContent = ""; render(); };

$("task").onsubmit = async (e) => {
  e.preventDefault();
  if ($("start").disabled) return;
  $("start").disabled = true;
  $("error").textContent = "";
  $("notice").textContent = "Starting...";
  const dir = $("dir").value;
  try {
    const res = await post("/api/tasks", { dir, prompt: $("prompt").value, mode: $("permission").value });
    if (!res.ok) throw new Error(await res.text());
    const { id } = await res.json();
    localStorage.setItem("dir", dir);
    $("prompt").value = "";
    composing = false;
    $("notice").textContent = `Started in ${baseName(dir)}. It'll show up here when Claude needs you or finishes. On your Mac: claude attach ${id}`;
  } catch (err) {
    $("notice").textContent = "";
    // A network failure doesn't tell us whether the task started, so don't invite a blind retry.
    $("error").textContent = err instanceof TypeError ? "Lost the connection to your Mac. The task may have started: check before sending it again." : err.message;
  }
  syncStart();
  render();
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
