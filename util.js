// Sheets: Escape, focus kept inside, focus returned (see sheet-focus.js).
import "./sheet-focus.js";

// Escape text for safe use inside HTML (names, notes, etc.).
export function esc(str) {
  return String(str ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

export function formatCurrency(n) {
  return (n || 0).toLocaleString("en-US", { style: "currency", currency: "USD" });
}

export function formatDate(dateStr) {
  if (!dateStr) return "";
  const d = new Date(dateStr + "T00:00:00");
  return d.toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" });
}

// Local date, not UTC — otherwise after ~6pm Mountain "today" becomes tomorrow.
export function todayISO() {
  return toISODate(new Date());
}

// Project colors: the one an admin picked in Edit project (project.color),
// or else a stable one from the project id (same color on every page).
// db.js passes every projects update to setProjectColors, so pages keep
// calling projectColor(id).
const PROJECT_COLORS = [
  "#2f6db5", "#2e8b57", "#c0632a", "#8e44ad", "#b8860b",
  "#c0392b", "#16808a", "#6d4c41", "#d14d8a", "#4a5d23",
];
// Swatches offered in Edit project / Edit Pursuit, by color family (dark to
// light within each): reds, oranges, golds, greens, teals, blues, purples,
// pinks, then browns and gray.
export const PROJECT_COLOR_CHOICES = [
  "#8a2235", "#c0392b", "#e05a4f",
  "#c0632a", "#e08a3c",
  "#b8860b", "#d4a017",
  "#4a5d23", "#7a9a3a", "#2e8b57", "#3fa66b",
  "#16808a", "#2a8a8a", "#2bb0b8",
  "#1f3f73", "#2f6db5", "#4a5fa8", "#5b8fd6",
  "#6e3073", "#8e44ad", "#a974c9",
  "#d14d8a", "#ef7fb1",
  "#6d4c41", "#9b6b4f", "#6f6874",
];

// Pursuits are marked with a diamond (projects with a dot), so a Pursuit can
// share a color with a project and still look different. Every page that
// shows a color dot adds markClass(projectId) to it.
const chosenColors = new Map();
const pursuitIds = new Set();
export function setProjectColors(projects) {
  chosenColors.clear();
  pursuitIds.clear();
  projects.forEach((p) => {
    if (p.color) chosenColors.set(p.id, p.color);
    if (p.internal) pursuitIds.add(p.id);
  });
}
export const markClass = (projectId) => (pursuitIds.has(projectId) ? "mark-pursuit" : "");

// Short name for chips: the one set in Edit project, or the name's first
// words up to about 16 characters.
export function projectShortName(project) {
  if (!project) return "";
  if (project.shortName) return project.shortName;
  const words = String(project.name || "").split(/\s+/);
  let out = words[0] || "";
  for (const w of words.slice(1)) {
    if ((out + " " + w).length > 16) break;
    out += " " + w;
  }
  return out;
}

export function projectColor(projectId) {
  if (chosenColors.has(projectId)) return chosenColors.get(projectId);
  let hash = 0;
  for (const ch of String(projectId || "")) hash = (hash * 31 + ch.charCodeAt(0)) | 0;
  return PROJECT_COLORS[Math.abs(hash) % PROJECT_COLORS.length];
}

export function toISODate(date) {
  const d = new Date(date);
  d.setMinutes(d.getMinutes() - d.getTimezoneOffset());
  return d.toISOString().slice(0, 10);
}

// Sunday-start week containing the given date.
export function getWeekStart(dateStr) {
  const d = new Date(dateStr + "T00:00:00");
  d.setDate(d.getDate() - d.getDay());
  return d;
}

export function addDays(date, n) {
  const d = new Date(date);
  d.setDate(d.getDate() + n);
  return d;
}

// Whole days between two "YYYY-MM-DD" strings (can be negative).
export function daysBetween(startStr, endStr) {
  const start = new Date(startStr + "T00:00:00");
  const end = new Date(endStr + "T00:00:00");
  return Math.round((end - start) / 86400000);
}

// Human-readable countdown/overdue label for a due date.
export function dueLabel(dateStr) {
  if (!dateStr) return "";
  const today = new Date(todayISO() + "T00:00:00");
  const due = new Date(dateStr + "T00:00:00");
  const days = Math.round((due - today) / 86400000);
  if (days === 0) return "Due today";
  if (days === 1) return "Due tomorrow";
  if (days > 1) return `Due in ${days} days`;
  if (days === -1) return "1 day overdue";
  return `${-days} days overdue`;
}

export function firstOfMonth(date) {
  return new Date(date.getFullYear(), date.getMonth(), 1);
}

export function addMonths(date, n) {
  return new Date(date.getFullYear(), date.getMonth() + n, 1);
}

export function lastDayOfMonth(date) {
  return new Date(date.getFullYear(), date.getMonth() + 1, 0);
}

export function monthKey(date) {
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}`;
}

export function formatMonthLabel(date) {
  return date.toLocaleDateString("en-US", { month: "long", year: "numeric" });
}

// Compact M/D/YY format matching the invoice template (e.g. "8/1/26").
export function formatShortMDY(date) {
  return `${date.getMonth() + 1}/${date.getDate()}/${String(date.getFullYear()).slice(2)}`;
}

let toastTimer;
// A subtask's buttons at the right of its row: Edit, then ✓ to mark it
// complete (↺ to reopen a completed one), then × to delete.
export function subtaskActionsHtml(d, { canComplete = true, canManage = false } = {}) {
  const btn = (action, title, symbol, cls = "") => `<button type="button" class="icon-btn sub-act ${cls}" data-action="${action}" data-id="${d.id}" title="${title}" aria-label="${title}">${symbol}</button>`;
  return [
    canManage && !d.completed ? `<button type="button" class="link-btn" data-action="edit-duedate" data-id="${d.id}">Edit</button>` : "",
    canComplete ? (d.completed ? btn("reopen-duedate", "Reopen", "&#8634;") : btn("complete-duedate", "Mark complete", "&#10003;", "sub-act-done")) : "",
    canManage ? btn("delete-duedate", "Delete", "&times;") : "",
  ].join("");
}

// showToast("Marked complete.", { action: "Undo", onAction }) adds a button.
// Every toast has an x to close it and stays about 8 seconds (the timer
// pauses while the mouse is over it). Errors ("Error…", "Couldn't…",
// "Can't…", or sticky: true) stay until closed, so there's time to read them.
const TOAST_MS = 8000;
const isErrorText = (m) => /^(error\b|couldn't|can't|you can't)/i.test(String(m || "").trim());
let toastLeft = 0;      // ms left on the timer while paused
let toastEndsAt = 0;
let toastHover = false;
function startToastTimer(el, ms) {
  clearTimeout(toastTimer);
  toastEndsAt = Date.now() + ms;
  toastTimer = setTimeout(() => el.classList.remove("show"), ms);
}
export function showToast(message, { action, onAction, sticky = false } = {}) {
  const el = document.getElementById("toast");
  if (!el) return;
  clearTimeout(toastTimer);
  const stays = sticky || isErrorText(message);
  el.textContent = "";
  const text = document.createElement("span");
  text.className = "toast-text";
  text.textContent = message;
  el.append(text);
  if (action) {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "toast-action";
    btn.textContent = action;
    btn.addEventListener("click", () => {
      clearTimeout(toastTimer);
      el.classList.remove("show");
      onAction();
    });
    el.append(btn);
  }
  const close = document.createElement("button");
  close.type = "button";
  close.className = "toast-close";
  close.setAttribute("aria-label", "Close");
  close.title = "Close";
  close.innerHTML = "&times;";
  close.addEventListener("click", () => { clearTimeout(toastTimer); el.classList.remove("show"); });
  el.append(close);
  el.classList.add("has-action", "show");
  el.classList.toggle("toast-error", stays);
  el.dataset.stays = stays ? "1" : "";
  if (!el.dataset.hoverWired) {
    el.dataset.hoverWired = "1";
    el.addEventListener("mouseenter", () => {
      toastHover = true;
      if (el.dataset.stays) return;
      toastLeft = Math.max(1500, toastEndsAt - Date.now());
      clearTimeout(toastTimer);
    });
    el.addEventListener("mouseleave", () => {
      toastHover = false;
      if (el.dataset.stays || !el.classList.contains("show")) return;
      startToastTimer(el, toastLeft || TOAST_MS);
    });
  }
  if (stays) return;
  if (toastHover) { toastLeft = TOAST_MS; return; }
  startToastTimer(el, TOAST_MS);
}

// Project order everywhere: client projects newest first (most recently
// added at the top), then internal projects (e.g. Proposals & Pursuits).
function createdMillis(p) {
  const c = p && p.createdAt;
  if (!c) return 0;
  if (typeof c.toMillis === "function") return c.toMillis();
  if (typeof c.seconds === "number") return c.seconds * 1000;
  const t = Date.parse(c);
  return isNaN(t) ? 0 : t;
}

export function sortProjects(list) {
  return [...list].sort((a, b) =>
    (!!a.internal - !!b.internal) || (createdMillis(b) - createdMillis(a)) || String(a.name).localeCompare(String(b.name)));
}

export function fmtHrs(n) {
  return (Math.round(n * 100) / 100).toLocaleString("en-US", { maximumFractionDigits: 2 });
}

// A person's hours as a bar as long as the larger of assigned and logged:
// dark for logged, light for what's remaining, red for hours logged past what
// was assigned, with a label under it. Bars drawn with the same scale (the
// longest in a list, see hoursScale) compare by length.
export function hoursBarHtml(assigned, logged, scale) {
  const done = Math.min(logged, assigned);
  const left = Math.max(0, assigned - logged);
  const over = Math.max(0, logged - assigned);
  const total = done + left + over;
  const pct = (n) => `${total ? (n / total) * 100 : 0}%`;
  const label = total === 0 ? `<span class="hb-none">No hours assigned</span>`
    : `${fmtHrs(logged)} hrs logged · ${over ? `<span class="hb-over-txt">${fmtHrs(over)} over</span>` : `<b>${fmtHrs(left)} remaining</b>`}`;
  return `<div class="hb-bar" style="width:${(total / scale) * 100}%;">
      <span class="hb-logged" style="width:${pct(done)};"></span><span class="hb-left" style="width:${pct(left)};"></span><span class="hb-over" style="width:${pct(over)};"></span>
    </div><div class="hb-label">${label}</div>`;
}

// The scale for a list of { assigned, logged }: its longest bar.
export const hoursScale = (rows) => Math.max(1, ...rows.map((r) => Math.max(r.assigned, r.logged)));

// "Tue, Oct 14" for a time entry's date.
export const entryDate = (iso) => new Date(iso + "T00:00:00")
  .toLocaleDateString("en-US", { weekday: "short", month: "short", day: "numeric" });

// "Oct 14", "Oct 14 – 16" or "Sep 30 – Oct 2" for a set of entries.
export function dateRange(entries) {
  const dates = entries.map((e) => e.date).sort();
  const fmt = (iso, opts) => new Date(iso + "T00:00:00").toLocaleDateString("en-US", opts);
  const a = dates[0];
  const b = dates[dates.length - 1];
  if (a === b) return fmt(a, { month: "short", day: "numeric" });
  return a.slice(0, 7) === b.slice(0, 7)
    ? `${fmt(a, { month: "short", day: "numeric" })} – ${fmt(b, { day: "numeric" })}`
    : `${fmt(a, { month: "short", day: "numeric" })} – ${fmt(b, { month: "short", day: "numeric" })}`;
}

// Close a modal when its dark backdrop is clicked — but only if the click
// both started and ended on the backdrop. Otherwise dragging to select text
// in a field and releasing outside the dialog would close it.
// What a form holds right now (fields, ticks, picked buttons and how many
// rows), to tell whether anything changed since it opened (W18).
export function formState(root) {
  const fields = [...root.querySelectorAll("input, select, textarea")]
    .map((el) => (el.type === "checkbox" || el.type === "radio" ? el.checked : el.value));
  const picked = [...root.querySelectorAll('[aria-pressed="true"], [aria-checked="true"], [aria-selected="true"], .on, .selected')]
    .map((el) => el.dataset.value || el.dataset.color || el.textContent.trim());
  return JSON.stringify([fields, picked]);
}

// Close a sheet, asking first when something in it changed since `opened`
// (a formState from when it opened). Resolves true when it closed.
export async function closeUnlessChanged(root, opened, close, what = "Your changes") {
  if (opened && formState(root) !== opened
    && !(await confirmDialog(`${what} will be lost.`, { title: "Discard changes?", confirmText: "Discard", danger: true }))) return false;
  close();
  return true;
}

export function closeOnBackdropClick(overlay, close) {
  let downOnBackdrop = false;
  overlay.addEventListener("mousedown", (e) => { downOnBackdrop = e.target === overlay; });
  overlay.addEventListener("click", (e) => {
    if (downOnBackdrop && e.target === overlay) close();
    downOnBackdrop = false;
  });
}

// Task budget bar: spent (solid) over committed — spent plus assigned hours
// not yet logged — (lighter), both as a share of the budget. The light part
// turns red if assignments push the task past its budget.
// Three layers: invoiced (darkest), logged/spent, and assigned-but-not-yet-
// logged (lightest), each as a share of the budget.
// overAssigned: the part of spent logged past people's assigned hours. The
// bar reads left to right: Invoiced, Logged, Assigned (not logged yet), then
// Over Assigned at the end in its own color. If the bar runs past the budget,
// Over Assigned still shows at the right end, over the assigned stripes.
export function budgetBarHtml(spent, committed, budget, large = false, invoiced = 0, overAssigned = 0) {
  const pct = (v) => (budget > 0 ? Math.min(100, (v / budget) * 100) : (v > 0 ? 100 : 0));
  const spentOver = spent - budget > 0.005;
  const committedOver = committed - budget > 0.005;
  const over = Math.min(Math.max(0, overAssigned), spent);
  const end = pct(committed);
  const overW = over > 0.005 ? Math.min(pct(over), end) : 0;
  const loggedW = Math.min(pct(spent - over), end - overW);
  const title = `Invoiced ${formatCurrency(invoiced)} · Logged ${formatCurrency(spent)}${over > 0.005 ? ` (Over Assigned ${formatCurrency(over)})` : ""} · Logged + assigned ${formatCurrency(committed)} · Budget ${formatCurrency(budget)}`;
  return `<div class="progress-bar budget-progress ${large ? "large" : ""}" title="${title}">
    <div class="fill assigned ${committedOver ? "over" : ""}" style="width:${end}%"></div>
    <div class="fill spent ${spentOver ? "over" : ""}" style="width:${loggedW}%"></div>
    ${invoiced > 0.005 ? `<div class="fill invoiced" style="width:${Math.min(pct(invoiced), loggedW)}%"></div>` : ""}
    ${overW > 0 ? `<div class="fill over-assigned" style="left:${end - overW}%;width:${overW}%"></div>` : ""}
  </div>`;
}

// One assignment / subtask (a dated to-do for a person, e.g. "Draft memo —
// due Oct 20"), shown under the task it belongs to. Open items get a
// "Mark complete" button; completed ones show a check and "Reopen".
export function dueItemHtml(d, { canComplete = false, canEdit = false, canDelete = false, who = "" } = {}) {
  const today = todayISO();
  const overdue = !d.completed && d.dueDate < today;
  const soon = !d.completed && !overdue && daysBetween(today, d.dueDate) <= 3;
  const short = (iso) => {
    const dt = new Date(iso + "T00:00:00");
    return dt.toLocaleDateString("en-US", { month: "short", day: "numeric",
      ...(dt.getFullYear() !== new Date().getFullYear() ? { year: "numeric" } : {}) });
  };
  const days = daysBetween(today, d.dueDate);
  const rel = days === 0 ? "today" : days === 1 ? "tomorrow" : days > 1 ? `in ${days} days`
    : days === -1 ? "1 day overdue" : `${-days} days overdue`;
  const when = d.completed
    ? `Done${d.completedDate ? " " + short(String(d.completedDate).slice(0, 10)) : ""}`
    : `${short(d.dueDate)} &middot; ${rel}`;
  const action = !canComplete ? ""
    : d.completed
      ? `<button type="button" class="small secondary due-btn" data-action="reopen-duedate" data-id="${d.id}">Reopen</button>`
      : `<button type="button" class="small due-btn due-complete" data-action="complete-duedate" data-id="${d.id}">Mark complete</button>`;
  return `<div class="due-item ${d.completed ? "done" : ""} ${overdue ? "overdue" : ""} ${soon ? "soon" : ""}">
    <span class="due-mark" aria-hidden="true">${d.completed ? "&#10003;" : ""}</span>
    <span class="due-title" title="${esc(d.title)}">${esc(d.title)}${who ? ` <span class="due-who">${esc(who)}</span>` : ""}</span>
    <span class="due-when">${when}</span>
    ${canEdit && !d.completed ? `<button type="button" class="link-btn due-edit" data-action="edit-duedate" data-id="${d.id}">Edit</button>` : ""}
    ${action}
    ${canDelete ? `<button type="button" class="icon-btn due-delete" data-action="delete-duedate" data-id="${d.id}" title="Delete" aria-label="Delete">&times;</button>` : ""}
  </div>`;
}

// Branded stand-ins for the browser's alert() and confirm(): a small card
// centered over the page. Paragraphs in the message are split on blank
// lines. Both resolve once answered — confirmDialog to true (OK) or false
// (Cancel, Escape, or a click outside).
//   if (!(await confirmDialog("Delete this?", { confirmText: "Delete", danger: true }))) return;
export function showDialog({ title = "", message = "", confirmText = "OK", cancelText = null, danger = false } = {}) {
  return new Promise((resolve) => {
    const overlay = document.createElement("div");
    overlay.className = "dialog-overlay";
    const text = String(message || "").trim();
    const paragraphs = text ? text.split(/\n\s*\n/).map((p) => `<p>${esc(p).replace(/\n/g, "<br>")}</p>`).join("") : "";
    overlay.innerHTML = `<div class="dialog-card" role="alertdialog" aria-modal="true" ${title ? 'aria-labelledby="dialogTitle"' : ""} aria-describedby="dialogBody">
      ${title ? `<h2 id="dialogTitle">${esc(title)}</h2>` : ""}
      <div id="dialogBody" class="dialog-body">${paragraphs}</div>
      <div class="dialog-actions">
        ${cancelText ? `<button type="button" class="secondary" data-answer="no">${esc(cancelText)}</button>` : ""}
        <button type="button" class="${danger ? "danger" : ""}" data-answer="yes">${esc(confirmText)}</button>
      </div>
    </div>`;
    const lastFocus = document.activeElement;
    const done = (answer) => {
      document.removeEventListener("keydown", onKey, true);
      overlay.remove();
      if (lastFocus && lastFocus.focus) lastFocus.focus();
      resolve(answer);
    };
    // Enter presses whichever button has focus (so Enter on Cancel cancels);
    // Tab stays inside the dialog.
    const onKey = (e) => {
      if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); done(false); }
      if (e.key === "Enter") {
        e.preventDefault(); e.stopPropagation();
        const btn = document.activeElement?.closest?.("[data-answer]");
        if (btn && overlay.contains(btn)) done(btn.dataset.answer === "yes");
      }
      if (e.key === "Tab") {
        const btns = [...overlay.querySelectorAll("button")];
        const i = btns.indexOf(document.activeElement);
        e.preventDefault();
        btns[(i + (e.shiftKey ? -1 : 1) + btns.length) % btns.length].focus();
      }
    };
    overlay.addEventListener("click", (e) => {
      const btn = e.target.closest("[data-answer]");
      if (btn) done(btn.dataset.answer === "yes");
      else if (e.target === overlay) done(false);
    });
    document.addEventListener("keydown", onKey, true);
    document.body.appendChild(overlay);
    // A destructive choice starts on Cancel, so Enter alone can't do it.
    (danger && overlay.querySelector('[data-answer="no"]') || overlay.querySelector('[data-answer="yes"]')).focus();
  });
}

export const alertDialog = (message, title = "") => showDialog({ title, message });

export const confirmDialog = (message, { title = "", confirmText = "OK", danger = false } = {}) =>
  showDialog({ title, message, confirmText, cancelText: "Cancel", danger });

// Projects and Pursuits: once the page header scrolls out of view, a slim
// copy (name, a few numbers, Edit) slides in pinned to the top, so you
// always know what you're looking at. The page doesn't move; the bar floats
// over it. Not on phones (no room).
//   head  — the full header; the bar refreshes whenever it changes
//   build — () => ({ color, name, tag, stats: [html], edit }) from the page
//   onEdit — what the bar's Edit button does
export function compactHeader({ head, build, onEdit }) {
  const bar = document.createElement("div");
  bar.className = "compact-head";
  bar.hidden = true;
  document.body.appendChild(bar);
  const fill = () => {
    const d = build();
    if (!d) { bar.innerHTML = ""; return; }
    bar.style.setProperty("--c", d.color);
    bar.innerHTML = `<div class="compact-head-name">${esc(d.name)}</div>${d.tag || ""}
      <div class="compact-head-stats">${d.stats.map((s) => `<span>${s}</span>`).join("")}</div>
      ${d.edit ? `<button type="button" class="small secondary">${esc(d.edit)}</button>` : ""}`;
  };
  const place = () => {
    const r = head.getBoundingClientRect();
    const show = !head.hidden && r.height > 0 && r.bottom < 0;
    if (show) {
      const box = head.parentElement.getBoundingClientRect();
      bar.style.left = `${box.left}px`;
      bar.style.width = `${box.width}px`;
      if (bar.hidden) fill();
    }
    bar.hidden = !show;
  };
  new MutationObserver(() => { if (!bar.hidden) fill(); }).observe(head, { subtree: true, childList: true, characterData: true, attributes: true });
  bar.addEventListener("click", (e) => { if (e.target.closest("button")) onEdit(); });
  window.addEventListener("scroll", place, { passive: true });
  window.addEventListener("resize", place);
}

// ---------- People: initials circles ----------
// Each person gets an initials circle in their own color, the same on every
// page. Colors go round the active staff list in name order, so everyone on
// it has their own (up to 12 people); anyone else falls back to their id.
const AVATAR_TINTS = 12;
export const initialsOf = (name) => String(name ?? "").split(/\s+/).filter(Boolean).map((w) => w[0]).join("").slice(0, 2).toUpperCase();
export function avatarTint(id, people = []) {
  const order = people.filter((p) => !p.inactive).sort((a, b) => String(a.name).localeCompare(String(b.name)));
  const i = order.findIndex((p) => p.id === id);
  if (i >= 0) return i % AVATAR_TINTS;
  let h = 0;
  for (const ch of String(id ?? "")) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
  return h % AVATAR_TINTS;
}
// Just the circle. cls adds classes (e.g. "sm", or a page's own avatar class).
export function avatarHtml(id, name, people, cls = "") {
  return `<span class="pb-avatar t${avatarTint(id, people)}${cls ? ` ${cls}` : ""}" aria-hidden="true">${esc(initialsOf(name))}</span>`;
}
// The circle, then the name.
export function personHtml(id, name, people, cls = "") {
  return `<span class="pb-person${cls ? ` ${cls}` : ""}">${avatarHtml(id, name, people)}<span class="pb-person-name">${esc(name)}</span></span>`;
}

// ---------- Saving and errors ----------
// Runs a save with its button showing "Saving…" (and disabled, so a second
// click can't save twice). Writes made offline are kept in this browser and
// sent once it's back online, but Firestore doesn't confirm them until then,
// so after a few seconds without an answer the save counts as queued.
// Resolves to { result } or { queued: true }; a save that fails throws.
export async function saveWith(btn, work, { savingText = "Saving…", waitMs = 8000 } = {}) {
  const label = btn?.textContent;
  if (btn) { btn.disabled = true; btn.textContent = savingText; }
  try {
    const wait = typeof navigator !== "undefined" && navigator.onLine === false ? 300 : waitMs;
    let timer;
    const timeout = new Promise((resolve) => { timer = setTimeout(() => resolve(QUEUED), wait); });
    const out = await Promise.race([Promise.resolve().then(work).then((result) => ({ result })), timeout]);
    clearTimeout(timer);
    return out;
  } finally {
    if (btn) { btn.disabled = false; btn.textContent = label; }
  }
}
const QUEUED = { queued: true };
export const QUEUED_MESSAGE = "Saved. It'll sync when you're back online.";

// Marks fields that need fixing, all at once, each with its message right
// under it (or, with `into`, listed in that element, for fields side by side
// on one line). errors: [[input, message], ...]. Typing in a field clears its
// mark. Returns true when there were errors (focusing the first).
export function showFieldErrors(errors, { into = null } = {}) {
  errors.forEach(([el, message]) => {
    if (!el) return;
    clearFieldError(el);
    el.setAttribute("aria-invalid", "true");
    const msg = document.createElement("div");
    msg.className = "field-error";
    msg.id = `${el.id || "f" + Math.random().toString(36).slice(2, 8)}-error`;
    msg.textContent = message;
    el.setAttribute("aria-describedby", msg.id);
    if (into) into.append(msg);
    else (el.closest(".money-input, .field-wrap") || el).after(msg);
    const clear = () => { clearFieldError(el); el.removeEventListener("input", clear); el.removeEventListener("change", clear); };
    el.addEventListener("input", clear);
    el.addEventListener("change", clear);
  });
  errors.find(([el]) => el)?.[0].focus();
  return errors.length > 0;
}

export function clearFieldError(el) {
  if (!el) return;
  el.removeAttribute("aria-invalid");
  const id = el.getAttribute("aria-describedby");
  if (id && id.endsWith("-error")) {
    document.getElementById(id)?.remove();
    el.removeAttribute("aria-describedby");
  }
}

export function clearFieldErrors(root) {
  root?.querySelectorAll("[aria-invalid]").forEach(clearFieldError);
}

// A bar across the top when data can't be loaded, so a failed load doesn't
// look like an empty page. Retry reloads the page.
export function showLoadError() {
  if (typeof document === "undefined" || document.getElementById("loadError")) return;
  const bar = document.createElement("div");
  bar.id = "loadError";
  bar.className = "load-error";
  bar.setAttribute("role", "alert");
  bar.innerHTML = `<span>Can't load the latest data.</span> <button type="button" class="link-btn">Retry</button>`;
  bar.querySelector("button").addEventListener("click", () => window.location.reload());
  document.body.insertBefore(bar, document.body.firstChild);
}
