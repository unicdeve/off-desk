const $ = (id) => document.getElementById(id);
const post = (path, body) => fetch(path, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
const cards = new Map();
let state = null; // null: not paired
let loaded = false;
let offline = false;

function el(tag, props = {}, ...children) {
  const node = Object.assign(document.createElement(tag), props);
  node.append(...children);
  return node;
}

const icons = {
  close: "M6 6l12 12M18 6L6 18",
  send: "M12 19V5M6 11l6-6 6 6",
  settings: "M4 7h10M18 7h2M4 17h2M10 17h10M16 4.5v5M8 14.5v5",
};
function icon(name) {
  const ns = "http://www.w3.org/2000/svg";
  const svg = document.createElementNS(ns, "svg");
  for (const [k, v] of Object.entries({ viewBox: "0 0 24 24", fill: "none", stroke: "currentColor", "stroke-width": "2", "stroke-linecap": "round", "stroke-linejoin": "round", "aria-hidden": "true" })) svg.setAttribute(k, v);
  const path = document.createElementNS(ns, "path");
  path.setAttribute("d", icons[name]);
  svg.append(path);
  return svg;
}

let toastTimer;
function toast(message, { error = false, duration = error ? 6000 : 2500 } = {}) {
  const t = $("toast");
  clearTimeout(toastTimer);
  if (t.matches(":popover-open")) t.hidePopover();
  t.textContent = message;
  t.classList.toggle("error", error);
  t.showPopover(); // top layer, so it's visible over an open sheet too
  toastTimer = setTimeout(() => t.hidePopover(), duration);
}

// Returns true if the Mac accepted it. Tells the user if it didn't.
async function send(path, body, success) {
  try {
    const res = await post(path, body);
    if (!res.ok) { toast(await res.text(), { error: true }); return false; }
    if (success) toast(success);
    return true;
  } catch {
    toast("Can't reach your Mac. Nothing was sent.", { error: true });
    return false;
  } finally {
    refresh();
  }
}

// Just enough markdown for Claude's messages. Builds DOM nodes, never parses HTML.
function inline(text) {
  return text.split(/(`[^`\n]+`|\*\*[^*\n]+\*\*)/).map((part) => {
    if (/^`[^`]+`$/.test(part)) return el("code", { textContent: part.slice(1, -1) });
    if (/^\*\*[^*]+\*\*$/.test(part)) return el("strong", { textContent: part.slice(2, -2) });
    return part;
  });
}
function markdown(source) {
  const root = el("div", { className: "message" });
  source.split(/^```.*$/m).forEach((chunk, i) => {
    if (i % 2) return root.append(el("pre", { textContent: chunk.replace(/^\n|\n$/g, "") }));
    for (const block of chunk.split(/\n\s*\n/)) {
      let list = null, p = null;
      for (const line of block.split("\n")) {
        if (!line.trim()) continue;
        const item = line.match(/^\s*(?:[-*]|\d+\.)\s+(.*)/);
        const heading = line.match(/^#{1,6}\s+(.*)/);
        if (item) {
          if (!list) root.append((list = el("ul")));
          list.append(el("li", {}, ...inline(item[1])));
          p = null;
        } else if (heading) {
          root.append(el("p", { className: "h" }, ...inline(heading[1])));
          list = p = null;
        } else {
          if (p) p.append(el("br"));
          else root.append((p = el("p")));
          p.append(...inline(line));
          list = null;
        }
      }
    }
  });
  return root;
}

const baseName = (path) => String(path || "").split("/").pop();

function ago(ts) {
  const min = Math.floor((Date.now() - ts) / 60000);
  if (min < 1) return "just now";
  if (min < 60) return `${min}m ago`;
  return `${Math.floor(min / 60)}h ago`;
}

function shell(kind, label, item, dismiss) {
  const x = el("button", { type: "button", className: "icon", ariaLabel: "Dismiss", onclick: dismiss }, icon("close"));
  const meta = el("span", { className: "meta", title: item.cwd });
  meta.dataset.project = baseName(item.cwd);
  meta.dataset.at = item.createdAt;
  return el("div", { className: `card ${kind}` },
    el("div", { className: "top" }, el("span", { className: "chip", textContent: label }), meta, x));
}

function lock(node, locked) {
  for (const b of node.querySelectorAll("button")) {
    if (locked) { b.dataset.was = b.disabled ? "1" : ""; b.disabled = true; }
    else b.disabled = b.dataset.was === "1";
  }
}

function describe(p) {
  const i = p.input;
  const file = baseName(i.file_path);
  switch (p.tool) {
    case "Bash": return [i.description || "Run a command", el("pre", { textContent: i.command })];
    case "Edit": {
      const lines = (text, cls, sign) => String(text ?? "").split("\n").map((l) => el("span", { className: cls, textContent: `${sign} ${l}` }));
      return [`Edit ${file}`, el("pre", {}, el("span", { className: "path", textContent: i.file_path }), ...lines(i.old_string, "del", "-"), ...lines(i.new_string, "add", "+"))];
    }
    case "Write": return [`Write ${file}`, el("pre", {}, el("span", { className: "path", textContent: i.file_path }), String(i.content ?? ""))];
    case "ExitPlanMode": if (i.plan) return ["Start working on this plan?", markdown(i.plan)];
  }
  return [`Use ${p.tool}`, el("pre", { textContent: JSON.stringify(i, null, 2) })];
}

// Builds the options for each question. answers() returns null until every question has one.
function questionForm(questions, onChange) {
  const fields = questions.map((q) => {
    const selected = new Set();
    const other = el("input", { type: "text", placeholder: "Something else..." });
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
    const legend = el("legend", { textContent: q.question });
    if (q.multiSelect) legend.append(el("small", { textContent: "  Pick any" }));
    const node = el("fieldset", {}, legend, ...buttons.map(([, b]) => b), other);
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

function requestCard(p) {
  const question = p.tool === "AskUserQuestion";
  let node;
  const decide = async (behavior, extra, success) => {
    lock(node, true);
    if (!(await send("/api/decide", { id: p.id, behavior, ...extra }, success))) lock(node, false);
  };
  node = shell(question ? "question" : "permission", question ? "Question" : "Permission", p,
    () => decide("dismiss", {}, "Dismissed. It's still waiting on your Mac."));

  const actions = el("div", { className: "row" });
  const note = el("textarea", { rows: 2, placeholder: "Tell Claude why, or what to do instead (optional)" });
  const confirm = el("div", { hidden: true },
    el("div", { className: "reason" }, note),
    el("div", { className: "row" },
      el("button", { type: "button", textContent: "Cancel", onclick: () => { confirm.hidden = true; actions.hidden = false; } }),
      el("button", { type: "button", className: "danger solid", textContent: "Deny", onclick: () => decide("deny", { message: note.value }, "Denied") })));
  actions.append(el("button", { type: "button", className: "danger", textContent: "Deny",
    onclick: () => { actions.hidden = true; confirm.hidden = false; note.focus(); } }));

  if (!question) {
    const [title, body] = describe(p);
    node.append(el("div", { className: "title", textContent: title }), body);
    actions.append(el("button", { type: "button", className: "primary", textContent: "Approve", onclick: () => decide("allow", {}, "Approved") }));
  } else if (Array.isArray(p.input.questions) && p.input.questions.length) {
    const answer = el("button", { type: "button", className: "primary", textContent: "Send answer", disabled: true });
    const form = questionForm(p.input.questions, () => { answer.disabled = !form.answers(); });
    answer.onclick = () => { const answers = form.answers(); if (answers) decide("answer", { answers }, "Answer sent"); };
    node.append(...form.nodes);
    actions.append(answer);
  } else {
    node.append(el("div", { className: "title", textContent: "Claude has a question. Answer it on your Mac." }));
  }
  node.append(actions, confirm);
  return node;
}

function finishedCard(f) {
  let node;
  const reply = async (body, success) => {
    lock(node, true);
    if (!(await send("/api/reply", { id: f.id, ...body }, success))) lock(node, false);
  };
  node = shell("finished", "Finished", f, () => reply({ dismiss: true }));
  const input = el("textarea", { rows: 1, placeholder: "Reply to Claude...", ariaLabel: "Reply to Claude" });
  const button = el("button", { type: "button", className: "primary", ariaLabel: "Send", disabled: true }, icon("send"));
  input.oninput = () => { button.disabled = !input.value.trim(); };
  button.onclick = () => reply({ message: input.value }, "Sent to Claude");
  const body = markdown(f.message || "Claude is ready for your next message.");
  body.style.marginTop = "10px";
  node.append(body, el("div", { className: "reply" }, input, button));
  return node;
}

function render() {
  if (!loaded) return;
  $("pair").hidden = !!state;
  $("app").hidden = !state;
  if (!state) return;

  $("mode").setAttribute("aria-checked", state.away);
  $("status-title").textContent = state.away ? "Away" : "At your desk";
  $("status-detail").textContent = state.away
    ? (state.push ? "You'll be notified when Claude needs you" : "Your Mac will stay awake")
    : (state.autoAway ? "Notifications start when you lock your Mac" : "Notifications are paused");
  $("push-banner").hidden = state.push || !("PushManager" in window);
  $("test").disabled = !state.push;
  $("settings-hint").textContent = state.push ? "" : "Turn on notifications for this device first.";
  $("offline").hidden = !offline;

  const pending = state.pending, finished = state.finished ?? [];
  $("needs").hidden = !pending.length;
  $("done").hidden = !finished.length;
  $("empty").hidden = pending.length + finished.length > 0;

  // Keyed update, so half-typed replies and selections survive polling.
  const ids = new Set([...pending, ...finished].map((x) => x.id));
  for (const [id, node] of cards) if (!ids.has(id)) { node.remove(); cards.delete(id); }
  for (const p of pending) if (!cards.has(p.id)) {
    const node = requestCard(p);
    cards.set(p.id, node);
    $("list").append(node);
  }
  for (const f of finished) if (!cards.has(f.id)) {
    const node = finishedCard(f);
    cards.set(f.id, node);
    $("finished").prepend(node);
  }
  for (const meta of document.querySelectorAll(".meta")) {
    const text = `${meta.dataset.project} · ${ago(Number(meta.dataset.at))}`;
    if (meta.textContent !== text) meta.textContent = text;
  }
}

async function refresh() {
  try {
    const res = await fetch("/api/state");
    if (res.status === 401) state = null;
    else if (res.ok) state = await res.json();
    else throw new Error();
    offline = false;
    loaded = true;
  } catch {
    offline = true;
    if (!loaded) { loaded = true; state = { away: false, push: true, autoAway: true, pending: [], finished: [] }; }
  }
  render();
}

$("open-settings").append(icon("settings"));
$("open-settings").onclick = () => $("settings").showModal();
for (const b of document.querySelectorAll("[data-close]")) {
  b.append(icon("close"));
  b.onclick = () => b.closest("dialog").close();
}
for (const d of document.querySelectorAll("dialog")) d.addEventListener("click", (e) => {
  // A tap on the backdrop lands on the dialog itself, outside its box.
  const r = d.getBoundingClientRect();
  if (e.target === d && (e.clientY < r.top || e.clientX < r.left || e.clientX > r.right)) d.close();
});

$("pair").onsubmit = (e) => {
  e.preventDefault();
  const name = /iPhone/.test(navigator.userAgent) ? "iPhone" : /iPad/.test(navigator.userAgent) ? "iPad" : "Browser";
  send("/api/pair", { code: $("code").value.replace(/\D/g, ""), name });
};

$("mode").onclick = async () => {
  $("mode").disabled = true;
  await send("/api/away", { away: !state.away });
  $("mode").disabled = false;
};

$("push").onclick = async () => {
  try {
    if ((await Notification.requestPermission()) !== "granted") throw new Error("Notifications are blocked for this app.");
    const reg = await navigator.serviceWorker.ready;
    const key = Uint8Array.from(atob(state.vapidKey.replace(/-/g, "+").replace(/_/g, "/")), (c) => c.charCodeAt(0));
    const subscription = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: key });
    await send("/api/push", { subscription }, "Notifications are on");
  } catch (e) {
    toast(e.message, { error: true });
  }
};

$("test").onclick = async () => {
  $("test").disabled = true;
  await send("/api/test-push", {}, "Sent. It should arrive in a few seconds.");
  render();
};

const syncStart = () => { $("start").disabled = !$("prompt").value.trim() || !$("dir").value; };
$("prompt").oninput = syncStart;

$("new").onclick = async () => {
  try {
    const res = await fetch("/api/projects");
    if (!res.ok) throw new Error();
    const dirs = await res.json();
    if (!dirs.length) return toast("No trusted projects found. Open a project in Claude Code on your Mac first.", { error: true });
    const names = dirs.map(baseName);
    const current = $("dir").value || localStorage.getItem("dir");
    $("dir").replaceChildren(...dirs.map((dir, i) => el("option", {
      value: dir,
      // Two projects can share a folder name. Show the parent too when they do.
      textContent: names.indexOf(names[i]) === names.lastIndexOf(names[i]) ? names[i] : dir.split("/").slice(-2).join("/"),
    })));
    if (dirs.includes(current)) $("dir").value = current;
  } catch {
    return toast("Can't reach your Mac.", { error: true });
  }
  syncStart();
  $("task-sheet").showModal();
};

$("task").onsubmit = async (e) => {
  e.preventDefault();
  if ($("start").disabled) return;
  $("start").disabled = true;
  $("start").textContent = "Starting...";
  const dir = $("dir").value;
  try {
    const res = await post("/api/tasks", { dir, prompt: $("prompt").value, mode: $("permission").value });
    if (!res.ok) throw new Error(await res.text());
    const { id } = await res.json();
    localStorage.setItem("dir", dir);
    $("prompt").value = "";
    $("task-sheet").close();
    toast(`Started in ${baseName(dir)}. On your Mac: claude attach ${id}`, { duration: 7000 });
  } catch (err) {
    // A network failure doesn't tell us whether the task started, so don't invite a blind retry.
    toast(err instanceof TypeError ? "Lost the connection to your Mac. The task may have started: check before sending it again." : err.message, { error: true });
  }
  $("start").textContent = "Start task";
  syncStart();
};

if ("serviceWorker" in navigator) navigator.serviceWorker.register("/sw.js");
refresh();
setInterval(() => { if (!document.hidden) refresh(); }, 2000);
document.addEventListener("visibilitychange", () => { if (!document.hidden) refresh(); });
