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
  menu: "M4 7h16M4 12h16M4 17h10",
  chevron: "M9 6l6 6-6 6",
  more: "M12 5h.01M12 12h.01M12 19h.01",
  compose: "M12 20h9M16.5 3.5a2.1 2.1 0 013 3L7 19l-4 1 1-4z",
};
function icon(name) {
  const ns = "http://www.w3.org/2000/svg";
  const svg = document.createElementNS(ns, "svg");
  for (const [k, v] of Object.entries({ viewBox: "0 0 24 24", fill: "none", stroke: "currentColor", "stroke-width": name === "more" ? "3" : "2", "stroke-linecap": "round", "stroke-linejoin": "round", "aria-hidden": "true" })) svg.setAttribute(k, v);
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
      return [`Edit ${file}`, el("pre", { className: "file" }, el("span", { className: "path", textContent: i.file_path }), ...lines(i.old_string, "del", "-"), ...lines(i.new_string, "add", "+"))];
    }
    case "Write": return [`Write ${file}`, el("pre", { className: "file" }, el("span", { className: "path", textContent: i.file_path }), el("span", { className: "plain", textContent: String(i.content ?? "") }))];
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
  node = shell(question ? "question" : "permission", question ? "Question" : "Needs approval", p,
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
    actions.append(el("button", { type: "button", className: "primary", textContent: "Allow", onclick: () => decide("allow", {}, "Approved") }));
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

const route = () => decodeURIComponent(location.hash.match(/^#s\/(.+)$/)?.[1] ?? "") || null;
const drafts = new Map();
let messages = { id: null, list: null, key: "" };
let shown = null; // the session currently on screen
const sent = new Map(); // session id -> { text, finId }: a reply we sent that the transcript may not show yet
let startedId = null; // short id of a task we just started, until its session shows up

const drawer = (open) => document.body.classList.toggle("drawer", open);
function go(id) {
  drawer(false);
  const hash = id ? "#s/" + encodeURIComponent(id) : "";
  if (location.hash === hash) return render();
  location.hash = hash;
}

const sections = [["needs", "Needs you"], ["finished", "Finished"], ["working", "Working"], ["idle", "Recent"], ["archived", "Archived"]];
let archivedOpen = false; // the Archived section starts collapsed
const groupOf = (s) => (s.archived ? "archived" : s.status);
const labels = { needs: "Waiting for you", finished: "Ready for a reply", working: "Working" };

function item(s, active, menu = false) {
  const sub = [baseName(s.cwd), labels[s.status] ?? ago(s.updatedAt)].join(" · ");
  const b = el("button", { type: "button", className: "item" + (active ? " active" : ""), onclick: () => go(s.id) },
    el("span", { className: "dot" }), el("span", { className: "text" }, el("b", { textContent: s.title }), el("small", { textContent: sub })));
  b.dataset.status = s.status;
  if (!menu) return b;
  const more = el("button", { type: "button", className: "icon", ariaLabel: "Actions for " + s.title, onclick: () => openActions(more, s.id) });
  more.append(icon("more"));
  return el("div", { className: "row" }, b, more);
}

// A tappable card for the Home screen's "waiting for you" list.
function waitCard(s) {
  const kind = s.status === "needs" ? "needs" : "finished";
  const meta = el("span", { className: "meta", title: s.cwd });
  meta.dataset.project = baseName(s.cwd); // the shared loop in render() keeps the text fresh
  meta.dataset.at = s.updatedAt;
  meta.textContent = `${meta.dataset.project} · ${ago(s.updatedAt)}`;
  const top = el("div", { className: "top" }, el("span", { className: "chip " + kind, textContent: kind === "needs" ? "Needs you" : "Finished" }), meta, icon("chevron"));
  return el("button", { type: "button", className: "wait", onclick: () => go(s.id) }, top, el("b", { textContent: s.title }));
}

// Only touch the DOM when the content changed, so a tap isn't lost to a re-render.
function fill(node, key, build) {
  if (node.dataset.key === key) return;
  node.dataset.key = key;
  node.replaceChildren(...build());
}

async function loadMessages(id) {
  try {
    const res = await fetch("/api/messages?session=" + encodeURIComponent(id));
    const list = res.ok ? await res.json() : res.status === 404 ? [] : null;
    if (list && route() === id) messages = { id, list, key: JSON.stringify(list) };
  } catch {}
  render();
}

function render() {
  if (!loaded) return;
  $("pair").hidden = !!state;
  $("app").hidden = !state;
  if (!state) return drawer(false);

  const sessions = state.sessions ?? [];
  if (startedId) {
    const s = sessions.find((s) => s.id.startsWith(startedId));
    if (s) { startedId = null; if (!route()) return go(s.id); }
  }
  const id = route();
  const session = sessions.find((s) => s.id === id);

  $("mode").setAttribute("aria-checked", state.away);
  $("status-title").textContent = state.away ? "Away" : "At your desk";
  $("status-detail").textContent = state.away
    ? (state.push ? "You'll be notified" : "Your Mac will stay awake") + (state.lid ? ", even with the lid closed" : "")
    : (state.autoAway ? "Notifies when your Mac is locked" : "Notifications are paused");
  $("push-banner").hidden = state.push || !("PushManager" in window);
  $("test").hidden = !state.push;
  $("offline").hidden = !offline;

  const elsewhere = new Set(state.pending.filter((p) => p.session !== id).map((p) => p.session)).size;
  $("badge").hidden = !elsewhere;
  $("badge").textContent = elsewhere;

  const listKey = JSON.stringify([id, archivedOpen, sessions.map((s) => [s.id, s.title, s.status, s.archived, ago(s.updatedAt)])]);
  fill($("sessions"), listKey, () => sections.flatMap(([status, label]) => {
    const group = sessions.filter((s) => groupOf(s) === status);
    if (!group.length) return [];
    if (status !== "archived") return [el("h2", { textContent: label }), ...group.map((s) => item(s, s.id === id, true))];
    const toggle = el("button", { type: "button", className: "fold", ariaExpanded: String(archivedOpen), onclick: () => { archivedOpen = !archivedOpen; render(); } },
      icon("chevron"), el("span", { textContent: `${label} (${group.length})` }));
    return [toggle, ...(archivedOpen ? group.map((s) => item(s, s.id === id, true)) : [])];
  }));

  $("more").hidden = !session;
  $("home").hidden = !!id;
  $("session").hidden = $("composer").hidden = !id;
  $("title").querySelector("b").textContent = id ? (session?.title ?? "Session") : "off-desk";
  $("title").querySelector("small").textContent = id ? baseName(session?.cwd) : "";
  $("away").hidden = !!id;
  $("away").classList.toggle("on", !!state.away);
  $("away").textContent = state.away ? "Away" : "At desk";

  if (shown !== id) {
    if (shown) drafts.set(shown, $("input").value);
    shown = id;
    $("input").value = drafts.get(id) ?? "";
    messages = { id, list: null, key: "" };
    $("messages").dataset.key = "";
    if (id) loadMessages(id);
  }

  if (!id) {
    const waiting = sessions.filter((s) => s.status === "needs" || s.status === "finished");
    fill($("waiting"), listKey, () => waiting.length ? [el("h2", { textContent: `Waiting for you · ${waiting.length}` }), ...waiting.map(waitCard)] : []);
  }

  // Keyed, so half-typed reasons and selected answers survive polling and switching sessions.
  const ids = new Set(state.pending.map((p) => p.id));
  for (const [key, node] of cards) if (!ids.has(key)) { node.remove(); cards.delete(key); }
  let added = false;
  for (const p of state.pending) {
    if (!cards.has(p.id)) {
      const node = requestCard(p);
      cards.set(p.id, node);
      $("list").append(node);
      added = p.session === id;
    }
    cards.get(p.id).hidden = p.session !== id;
  }
  for (const meta of document.querySelectorAll(".meta")) {
    const text = `${meta.dataset.project} · ${ago(Number(meta.dataset.at))}`;
    if (meta.textContent !== text) meta.textContent = text;
  }

  if (!id) return;
  const fin = (state.finished ?? []).find((f) => f.session === id);
  const scroller = $("scroll");
  const atBottom = scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight < 80;
  const list = [...(messages.list ?? [])];
  // The transcript can lag a moment behind the hook that told us Claude finished.
  if (fin?.message && messages.list && !list.findLast((m) => m.role === "assistant")?.text.includes(fin.message.trim())) list.push({ role: "assistant", text: fin.message });
  // Show our own reply at once, and keep a working indicator until Claude finishes again.
  const out = sent.get(id);
  if (out && fin && fin.id !== out.finId) sent.delete(id);
  const mine = sent.get(id);
  if (mine && messages.list && !messages.list.some((m) => m.role === "user" && m.text.trim() === mine.text.trim())) list.push({ role: "user", text: mine.text });
  const thinking = !!mine || (!fin && session?.status === "working");
  const key = id + messages.key + (fin?.id ?? "") + (messages.list === null) + (mine?.text ?? "") + thinking;
  const first = !$("messages").dataset.key;
  const changed = $("messages").dataset.key !== key;
  fill($("messages"), key, () => {
    if (messages.list === null) return [el("p", { className: "note", textContent: "Loading..." })];
    if (!list.length) return [el("p", { className: "note", textContent: "No messages yet." })];
    const nodes = list.map((m) => {
      if (m.role === "user") return el("div", { className: "msg user", textContent: m.text });
      const node = markdown(m.text);
      node.classList.add("msg", "assistant");
      return node;
    });
    if (thinking) nodes.push(el("div", { className: "typing", role: "status", ariaLabel: "Claude is working" }, el("i"), el("i"), el("i")));
    return nodes;
  });
  if ((changed && (atBottom || first)) || added) scroller.scrollTop = scroller.scrollHeight;

  const ctx = session?.context;
  $("context").hidden = !ctx;
  if (ctx) {
    const pct = Math.min(100, Math.round((ctx.tokens / ctx.limit) * 100));
    const k = (n) => (n >= 1e6 ? (n / 1e6).toFixed(1) + "M" : Math.round(n / 1e3) + "k");
    $("context-text").textContent = `Context ${pct}% · ${k(ctx.tokens)} / ${k(ctx.limit)}`;
    $("context").querySelector("i").style.width = pct + "%";
    $("context").classList.toggle("high", pct >= 80);
    $("compact").disabled = session.status !== "idle" || $("compact").dataset.busy === "1";
    $("compact").title = session.status === "idle" ? "" : "Available once Claude is idle";
  }

  const needs = state.pending.some((p) => p.session === id);
  $("reply").hidden = $("done").hidden = !fin;
  $("hint").hidden = !!fin;
  $("hint").textContent = needs ? "Claude is waiting for your answer above."
    : session?.status === "working" ? "Claude is working. You can reply when it finishes."
    : "Replies are off for this session. It may be open on your Mac, or Claude isn't waiting for one. Continue it there, or start a new task.";
  // Only an idle session can be released. If it isn't running in the background, the server says so.
  $("release").hidden = !!fin || needs || session?.status === "working" || !session;
  $("send").disabled = !$("input").value.trim() || $("send").dataset.busy === "1";
}

async function refresh() {
  try {
    const res = await fetch("/api/state");
    if (res.status === 401) state = null;
    else if (res.ok) state = await res.json();
    else throw new Error();
    offline = false;
    loaded = true;
    if (state && route()) loadMessages(route());
  } catch {
    offline = true;
    if (!loaded) { loaded = true; state = { away: false, push: true, autoAway: true, pending: [], finished: [], sessions: [] }; }
  }
  render();
}

$("menu").prepend(icon("menu"));
$("more").append(icon("more"));
$("close").append(icon("close"));
$("new").prepend(icon("compose"));
$("send").append(icon("send"));
$("start").append(icon("send"));

$("menu").onclick = () => drawer(true);
$("close").onclick = $("scrim").onclick = () => drawer(false);
$("new").onclick = () => go(null);
addEventListener("hashchange", () => { render(); if (!route()) loadProjects(); });
addEventListener("keydown", (e) => { if (e.key === "Escape") drawer(false); });

async function archive(s) {
  if (await send("/api/archive", { id: s.id, archived: !s.archived }, s.archived ? "Restored" : "Archived") && !s.archived && route() === s.id) go(null);
}
async function remove(s) {
  if (!confirm(`Delete "${s.title}"? This removes the conversation from your Mac and can't be undone.`)) return;
  if (await send("/api/delete", { id: s.id }, "Deleted") && route() === s.id) go(null);
}
function openActions(anchor, id) {
  const s = state.sessions.find((s) => s.id === id);
  if (!s) return;
  const menu = $("actions");
  const choose = (fn) => () => { menu.hidePopover(); fn(s); };
  menu.replaceChildren(
    el("button", { type: "button", role: "menuitem", textContent: s.archived ? "Restore" : "Archive", onclick: choose(archive) }),
    el("button", { type: "button", role: "menuitem", className: "danger", textContent: "Delete", onclick: choose(remove) }),
  );
  menu.showPopover();
  const a = anchor.getBoundingClientRect();
  const m = menu.getBoundingClientRect();
  menu.style.top = Math.min(a.bottom + 4, innerHeight - m.height - 8) + "px";
  menu.style.left = Math.max(8, Math.min(a.right - m.width, innerWidth - m.width - 8)) + "px";
}
$("compact").onclick = async () => {
  const id = route();
  $("compact").dataset.busy = "1";
  $("compact").disabled = true;
  $("compact").textContent = "Compacting...";
  await send("/api/compact", { id }, "Conversation compacted");
  $("compact").dataset.busy = "";
  $("compact").textContent = "Compact";
  render();
};
$("release").onclick = async () => {
  $("release").disabled = true;
  await send("/api/stop", { id: route() }, "Closed. You can open it on your Mac now.");
  $("release").disabled = false;
  render();
};
$("more").onclick = () => openActions($("more"), route());

$("input").oninput = () => { $("send").disabled = !$("input").value.trim(); };
async function reply(body, success) {
  const id = route();
  const fin = state.finished.find((f) => f.session === id);
  if (!fin) return;
  $("send").dataset.busy = "1";
  $("send").disabled = $("done").disabled = true;
  const text = body.message;
  if (text) { sent.set(id, { text, finId: fin.id }); render(); }
  if (await send("/api/reply", { id: fin.id, ...body }, success) && text) {
    drafts.delete(id);
    if (route() === id) $("input").value = "";
  }
  else if (text) sent.delete(id); // not delivered: don't pretend it was
  $("send").dataset.busy = "";
  $("done").disabled = false;
  render();
}
$("send").onclick = () => reply({ message: $("input").value }, "Sent to Claude");
$("done").onclick = () => reply({ dismiss: true });

$("pair").onsubmit = async (e) => {
  e.preventDefault();
  const name = /iPhone/.test(navigator.userAgent) ? "iPhone" : /iPad/.test(navigator.userAgent) ? "iPad" : "Browser";
  if (await send("/api/pair", { code: $("code").value.replace(/\D/g, ""), name })) loadProjects();
};

function syncTheme() {
  const pref = localStorage.getItem("theme") || "system";
  for (const b of $("theme").children) b.setAttribute("aria-pressed", String(b.dataset.theme === pref));
}
$("theme").onclick = (e) => {
  const choice = e.target.closest("button")?.dataset.theme;
  if (!choice) return;
  localStorage.setItem("theme", choice);
  syncTheme();
  window.applyTheme?.(); // defined by /theme.js
};
syncTheme();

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
  $("test").disabled = false;
};

const syncStart = () => { $("start").disabled = !$("prompt").value.trim() || !$("dir").value; };
$("prompt").oninput = syncStart;

async function loadProjects() {
  try {
    const res = await fetch("/api/projects");
    if (!res.ok) return;
    const dirs = await res.json();
    const names = dirs.map(baseName);
    const current = $("dir").value || localStorage.getItem("dir");
    $("dir").replaceChildren(...dirs.map((dir, i) => el("option", {
      value: dir,
      // Two projects can share a folder name. Show the parent too when they do.
      textContent: names.indexOf(names[i]) === names.lastIndexOf(names[i]) ? names[i] : dir.split("/").slice(-2).join("/"),
    })));
    if (dirs.includes(current)) $("dir").value = current;
  } catch {}
  syncStart();
}

// Start on whatever model and effort Claude Code is set to on the Mac.
fetch("/api/defaults").then((r) => r.ok ? r.json() : null).then((d) => {
  if (d) { $("permission").value = d.mode; $("model").value = d.model; $("effort").value = d.effort; }
}).catch(() => {});

$("task").onsubmit = async (e) => {
  e.preventDefault();
  if ($("start").disabled) return;
  $("start").disabled = true;
  $("start").dataset.busy = "1";
  const dir = $("dir").value;
  try {
    const res = await post("/api/tasks", { dir, prompt: $("prompt").value, mode: $("permission").value, worktree: $("worktree").checked, model: $("model").value, effort: $("effort").value });
    if (!res.ok) throw new Error(await res.text());
    const { id } = await res.json();
    localStorage.setItem("dir", dir);
    $("prompt").value = "";
    startedId = id;
    toast(`Started in ${baseName(dir)}. On your Mac: claude attach ${id}`, { duration: 7000 });
  } catch (err) {
    // A network failure doesn't tell us whether the task started, so don't invite a blind retry.
    toast(err instanceof TypeError ? "Lost the connection to your Mac. The task may have started: check before sending it again." : err.message, { error: true });
  }
  $("start").dataset.busy = "";
  syncStart();
};

if ("serviceWorker" in navigator) navigator.serviceWorker.register("/sw.js");
refresh().then(() => { if (state) loadProjects(); });
setInterval(() => { if (!document.hidden) refresh(); }, 2000);
document.addEventListener("visibilitychange", () => { if (!document.hidden) refresh(); });
