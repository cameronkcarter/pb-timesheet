import { People, Projects, Tasks, Assignments, TimeEntries } from "./db.js";
import {
  todayISO, toISODate, getWeekStart, monthKey, showToast, fmtHrs, confirmDialog, dateRange, entryDate, monthDay,
  firstOfMonth, addMonths, addDays, formatMonthLabel, projectColor, markClass, projectShortName, sortProjects, esc,
  hoursBarHtml, hoursScale, saveWith, QUEUED_MESSAGE, showFieldErrors, clearFieldErrors,
} from "./util.js";
import { notify } from "./notifications.js";
import { requireSession, wireLogout, applyAdminNavVisibility, renderNavUserName } from "./session.js";
import { createProjectPicker } from "./project-picker.js";
import { assignedHours, isInternal, autoApproves } from "./rates.js";

// Three cards: a calendar of your hours (two weeks, or the whole month), the
// selected day (its entries and a form to log more), and your entries for
// the month by project and task. A day entry's Edit opens it in the Log
// hours form; in the list, click hours or a note to change it in place.

const selectedPersonId = requireSession();

let people = [];
let projects = [];
let tasks = [];
let assignments = [];
let timeEntries = [];
let selectedProjectId = null;
let selectedTaskId = null;
let projectPicked = false; // until you pick one, the first (newest) project is selected
let navChecked = false;
let isDirty = false;
let selectedDay = todayISO();
let calAnchor = selectedDay; // a day in the week or month the calendar shows
let calMode = "weeks";       // last week and this one, or "month"
let showOtherTasks = false;  // tasks on the project you're not assigned to
let addingTask = false;      // the "+ Add Task" box on internal projects
let listKind = "projects";   // the list shows client projects or Pursuits
let listMonth = null;        // month the list shows, if moved with its arrows; else the calendar's
let listEdit = null;          // { id, field: "hours" | "note" | "task" } being changed in the list
let formEditId = null;        // day entry loaded into the Log hours form by its Edit button
try { if (localStorage.getItem("pb_timesheet_cal") === "month") calMode = "month"; } catch (_) { /* no storage */ }
try { if (localStorage.getItem("pb_timesheet_list") === "pursuits") listKind = "pursuits"; } catch (_) { /* no storage */ }
// timesheet.html?day=YYYY-MM-DD opens that day (e.g. "Fix" on a declined entry).
const linkedDay = new URLSearchParams(location.search).get("day");
if (/^\d{4}-\d{2}-\d{2}$/.test(linkedDay || "")) {
  selectedDay = linkedDay;
  calAnchor = linkedDay;
}

const calendarEl = document.getElementById("calendar");
const calLabel = document.getElementById("calLabel");
const calModeEl = document.getElementById("calMode");
const calTodayBtn = document.getElementById("calToday");

const dayCard = document.getElementById("dayCard");
const dayHeading = document.getElementById("dayHeading");
const dayEntries = document.getElementById("dayEntries");
const projectPickerEl = document.getElementById("projectPicker");
const projectCardsEmpty = document.getElementById("projectCardsEmpty");
const projectSelectedEl = document.getElementById("projectSelected");
const noAssignmentsEmpty = document.getElementById("noAssignmentsEmpty");
const entryForm = document.getElementById("entryForm");
const taskRowsEl = document.getElementById("taskRows");
const entryHours = document.getElementById("entryHours");
const entryNote = document.getElementById("entryNote");
const existingHint = document.getElementById("existingHint");
const submitEntry = document.getElementById("submitEntry");

const listTitle = document.getElementById("listTitle");
const listNextBtn = document.getElementById("listNext");
const listView = document.getElementById("listView");

const sumHrs = (entries) => entries.reduce((s, e) => s + Number(e.hours || 0), 0);
const byTaskName = (a, b) => a.name.localeCompare(b.name, undefined, { numeric: true });
const projectName = (id) => projects.find((p) => p.id === id)?.name || "—";

function dayLabel(iso, opts = { weekday: "long", month: "short", day: "numeric", year: "numeric" }) {
  return new Date(iso + "T00:00:00").toLocaleDateString("en-US", opts);
}

wireLogout("logoutLink");

if (selectedPersonId) {
  People.listen((data) => {
    people = data;
    if (!navChecked) {
      navChecked = true;
      const me = people.find((p) => p.id === selectedPersonId);
      applyAdminNavVisibility(me, projects);
      renderNavUserName(me);
    }
    renderLogForm();
  });
  Projects.listen((data) => { projects = data; applyAdminNavVisibility(people.find((p) => p.id === selectedPersonId), projects); renderAll(); });
  Tasks.listen((data) => { tasks = data; renderAll(); });
  Assignments.listen((data) => { assignments = data; renderLogForm(); });
  // Only your own hours: this page shows nothing else (E1).
  TimeEntries.listenFor(selectedPersonId, (data) => { timeEntries = data; renderAll(); });
}

function renderAll() {
  renderCalendar();
  renderDay();
  renderLogForm();
  renderList();
}

window.addEventListener("beforeunload", (e) => {
  if (!isDirty) return;
  e.preventDefault();
  e.returnValue = "";
});

function myEntries() {
  return timeEntries.filter((e) => e.personId === selectedPersonId);
}

function myEntriesOn(iso) {
  return myEntries().filter((e) => e.date === iso);
}

// The same pills as the Expenses tab. Hours on a Pursuit that isn't paid
// need no approval, so they have none.
function statusPill(e) {
  const project = projects.find((p) => p.id === e.projectId);
  if (isInternal(project) && !project.payable) return "";
  const [label, cls] = e.paid ? ["Paid", "paid"]
    : e.invoiced ? ["Invoiced", "invoiced"]
    : e.approved ? ["Approved", "paid"]
    : e.declined ? ["Declined", "unsynced"]
    : ["Waiting", "pending"];
  return `<span class="pay-status ${cls}">${label}</span>`;
}

// ---------- Calendar ----------
// Last week and this one (or the whole month), Sunday to Saturday with
// weekends narrow. Each day shows its total hours and a thin bar split by
// project (hover a piece for the project).
const WEEKDAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

// "Oct 18 – 31, 2026" for the days from start up to (not including) end.
function rangeLabel(start, end) {
  const last = addDays(end, -1);
  const fmt = (d, opts) => d.toLocaleDateString("en-US", opts);
  if (start.getFullYear() !== last.getFullYear()) {
    const full = { month: "short", day: "numeric", year: "numeric" };
    return `${fmt(start, full)} – ${fmt(last, full)}`;
  }
  const lastText = start.getMonth() === last.getMonth() ? last.getDate() : fmt(last, { month: "short", day: "numeric" });
  return `${fmt(start, { month: "short", day: "numeric" })} – ${lastText}, ${last.getFullYear()}`;
}

function projectBarHtml(entries) {
  const hours = {};
  entries.forEach((e) => { hours[e.projectId] = (hours[e.projectId] || 0) + Number(e.hours || 0); });
  return `<span class="cal-bar">${Object.keys(hours)
    .sort((a, b) => projectName(a).localeCompare(projectName(b)))
    .map((pid) => `<span class="${markClass(pid)}" style="flex:${hours[pid]}; --c:${projectColor(pid)}; background:var(--c);" title="${esc(projectName(pid))} — ${fmtHrs(hours[pid])} hrs"></span>`)
    .join("")}</span>`;
}

function renderCalendar() {
  if (!selectedPersonId) return;
  const byDate = {};
  myEntries().forEach((e) => { (byDate[e.date] = byDate[e.date] || []).push(e); });
  const today = todayISO();
  const anchor = new Date(calAnchor + "T00:00:00");
  let start;
  let end;
  if (calMode === "weeks") {
    start = addDays(getWeekStart(calAnchor), -7);
    end = addDays(start, 14);
    calLabel.textContent = rangeLabel(start, end);
  } else {
    const first = firstOfMonth(anchor);
    start = getWeekStart(toISODate(first));
    end = addDays(getWeekStart(toISODate(addDays(addMonths(first, 1), -1))), 7);
    calLabel.textContent = formatMonthLabel(first);
  }
  calModeEl.querySelectorAll("button").forEach((b) => {
    b.classList.toggle("on", b.dataset.value === calMode);
    b.setAttribute("aria-checked", b.dataset.value === calMode);
  });
  calTodayBtn.hidden = today >= toISODate(start) && today < toISODate(end) && selectedDay === today;

  const month = monthKey(anchor);
  const cells = WEEKDAYS.map((d) => `<div class="cal-weekday">${d}</div>`);
  for (let d = start; d < end; d = addDays(d, 1)) {
    const iso = toISODate(d);
    const entries = byDate[iso] || [];
    const total = sumHrs(entries);
    const declined = entries.some((e) => e.declined && !e.approved);
    const out = calMode === "month" && !iso.startsWith(month);
    const classes = ["cal-day", out ? "out" : "", iso === today ? "today" : "", iso === selectedDay ? "selected" : ""].join(" ");
    cells.push(`<button type="button" class="${classes}" data-date="${iso}">
      <span class="cal-date">${d.getDate()}${declined ? '<i class="cal-declined" title="Declined hours"></i>' : ""}</span>
      ${total ? `<span class="cal-hrs">${fmtHrs(total)}<small> hrs</small></span>${projectBarHtml(entries)}` : ""}
    </button>`);
  }
  calendarEl.className = `cal-grid ${calMode}`;
  calendarEl.innerHTML = cells.join("");
}

// Picking a day in the calendar leaves it where it is; anywhere else (Jump
// to today, a link) also brings that day into view.
function selectDay(iso, { moveCalendar = true } = {}) {
  if (formEditId && iso !== selectedDay) resetForm();
  selectedDay = iso;
  if (moveCalendar) {
    calAnchor = iso;
    listMonth = null;
  }
  renderAll();
}

function setCalMode(mode) {
  // Into two weeks: the selected day's, if it's in the month shown.
  if (mode === "weeks" && selectedDay.startsWith(monthKey(new Date(calAnchor + "T00:00:00")))) calAnchor = selectedDay;
  calMode = mode;
  listMonth = null;
  try { localStorage.setItem("pb_timesheet_cal", mode); } catch (_) { /* no storage */ }
  renderCalendar();
  renderList();
}

function shiftCalendar(n) {
  const anchor = new Date(calAnchor + "T00:00:00");
  calAnchor = toISODate(calMode === "weeks" ? addDays(anchor, 7 * n) : addMonths(anchor, n));
  listMonth = null;
  renderCalendar();
  renderList();
}

calendarEl.addEventListener("click", (e) => {
  const day = e.target.closest(".cal-day");
  if (day) selectDay(day.dataset.date, { moveCalendar: false });
});
calModeEl.addEventListener("click", (e) => {
  const btn = e.target.closest("button[data-value]");
  if (btn && btn.dataset.value !== calMode) setCalMode(btn.dataset.value);
});
document.getElementById("calPrev").addEventListener("click", () => shiftCalendar(-1));
document.getElementById("calNext").addEventListener("click", () => shiftCalendar(1));
calTodayBtn.addEventListener("click", () => selectDay(todayISO()));

// ---------- The selected day's entries ----------
// The same table look as Your Entries: Project, Task, Hours, Note, Status,
// then the pencil (loads the entry into the Log hours form below, see
// startFormEdit) and x. Invoiced entries show a lock instead.

const isLocked = (e) => e.invoiced || e.paid;
const declineNote = (e) => (e.declined && !e.approved && e.declineReason ? `<div class="declined-note">${esc(e.declineReason)}</div>` : "");
const LOCK_ICON = '<svg viewBox="0 0 24 24" width="16" height="16" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><rect x="5" y="11" width="14" height="9" rx="2"/><path d="M8 11V8a4 4 0 0 1 8 0v3"/></svg>';
const PENCIL_ICON = '<svg viewBox="0 0 24 24" width="16" height="16" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M4 20h4L19 9l-4-4L4 16z"/><path d="M13.5 6.5l4 4"/></svg>';
function renderDay() {
  if (!selectedPersonId) return;
  const entries = myEntriesOn(selectedDay);
  dayHeading.innerHTML = `${esc(dayLabel(selectedDay))}${entries.length ? ` <span class="day-total">— ${fmtHrs(sumHrs(entries))} hrs logged</span>` : ""}`;
  if (entries.length === 0) {
    dayEntries.innerHTML = `<div class="empty day-empty">Nothing logged this day yet.</div>`;
    return;
  }
  const showStatus = entries.some((e) => statusPill(e));
  dayEntries.innerHTML = `<div class="pay-scroll"><table class="appr-table exp-table ts-entries ts-day-table">
      <colgroup><col class="c-proj" /><col class="c-task" /><col class="c-hrs" /><col />${showStatus ? '<col class="c-state" />' : ""}<col class="c-edit" /></colgroup>
      <thead><tr><th>Project</th><th>Task</th><th class="num">Hours</th><th>Note</th>${showStatus ? '<th class="exp-state">Status</th>' : ""}<th class="exp-edit"><span class="sr-only">Edit</span></th></tr></thead>
      <tbody>${entries.map((e) => dayRowHtml(e, showStatus)).join("")}</tbody>
    </table></div>`;
}

function dayRowHtml(e, showStatus) {
  const project = projects.find((p) => p.id === e.projectId);
  const task = tasks.find((t) => t.id === e.taskId);
  const actions = isLocked(e)
    ? `<span class="exp-row-lock" title="Locked: on an invoice">${LOCK_ICON}<span class="sr-only">Locked</span></span>`
    : `<div class="ts-day-btns">
        <button type="button" class="exp-row-edit" data-action="form-edit" title="Edit in Log hours" aria-label="Edit entry">${PENCIL_ICON}</button>
        <button type="button" class="ts-del" data-action="delete-entry" title="Delete entry" aria-label="Delete entry">&times;</button>
      </div>`;
  return `<tr class="appr-entry ${formEditId === e.id ? "in-form" : ""}" data-entry-id="${e.id}">
    <td class="ts-day-proj" title="${esc(project?.name || "")}"><span class="pay-dot ${markClass(e.projectId)}" style="--c:${projectColor(e.projectId)};"></span>${project ? esc(projectShortName(project)) : "—"}</td>
    <td class="ts-task">${task ? esc(task.name) : "—"}</td>
    <td class="num">${fmtHrs(Number(e.hours || 0))}</td>
    <td class="appr-entry-note ${e.note ? "" : "appr-muted"}">${e.note ? esc(e.note) : "No note"}${declineNote(e)}</td>
    ${showStatus ? `<td class="exp-state">${statusPill(e)}</td>` : ""}
    <td class="exp-edit">${actions}</td>
  </tr>`;
}

// Saving any change resubmits the entry for approval (Pursuits auto-approve,
// except payable ones, which their PM approves) and clears a decline.
function approvalFields(projectId, taskId) {
  return {
    ...(autoApproves(projects.find((p) => p.id === projectId))
      ? { approved: true, approvedDate: new Date().toISOString() }
      : { approved: false, approvedDate: null }),
    declined: false, declineReason: null,
  };
}

// Hours you have on a day, not counting one entry (the one being changed).
function otherHoursOn(iso, exceptId) {
  return sumHrs(myEntriesOn(iso).filter((e) => e.id !== exceptId));
}

// Delete after a confirm, with Undo (which adds it back; an approved entry
// comes back sent for approval again).
async function deleteEntry(entry) {
  if (!(await confirmDialog("", { title: "Delete this entry?", confirmText: "Delete", danger: true }))) return;
  const { id, createdAt, ...data } = entry;
  if (data.approved && !autoApproves(projects.find((p) => p.id === data.projectId))) {
    Object.assign(data, { approved: false, approvedDate: null });
  }
  try {
    await TimeEntries.remove(id);
    if (formEditId === id) clearForm();
    showToast("Entry deleted.", {
      action: "Undo",
      onAction: () => TimeEntries.add(data).catch((err) => showToast("Error: " + err.message)),
    });
  } catch (err) {
    showToast("Error: " + err.message);
  }
}

dayEntries.addEventListener("click", (e) => {
  const btn = e.target.closest("[data-action]");
  const row = btn?.closest("tr[data-entry-id]");
  if (!row) return;
  const entry = timeEntries.find((x) => x.id === row.dataset.entryId);
  if (!entry) return;
  if (btn.dataset.action === "form-edit") {
    if (formEditId === entry.id) clearForm();
    else startFormEdit(entry);
  }
  if (btn.dataset.action === "delete-entry") deleteEntry(entry);
});

// ---------- Log hours for the selected day ----------
// Projects you can log to: the ones you're assigned on, plus every open
// Pursuit (internal project), which is open to everyone.
function myProjects() {
  const ids = new Set(assignments.filter((a) => a.personId === selectedPersonId).map((a) => a.projectId));
  return sortProjects(projects.filter((p) => !p.closed && (ids.has(p.id) || isInternal(p))));
}
const PINNED_PURSUITS = ["RFPs", "Business Development", "Education"];
function pursuitOrder(list) {
  const rank = (p) => { const i = PINNED_PURSUITS.indexOf(p.name); return i === -1 ? 99 : i; };
  return [...list].sort((a, b) => rank(a) - rank(b) || a.name.localeCompare(b.name, undefined, { numeric: true }));
}

function selectedProjectIsInternal() {
  return isInternal(projects.find((p) => p.id === selectedProjectId));
}

// Every open task on the project. On billable projects your assigned tasks
// come first; the rest ("other tasks") can still be logged to — assignments
// are the plan, not a gate — and your PM sees those hours flagged. Closed
// tasks (e.g. finished proposals) are hidden unless the entry being edited
// is on one.
function myTaskOptions() {
  const editTaskId = formEditId && timeEntries.find((e) => e.id === formEditId)?.taskId;
  const open = tasks.filter((t) => t.projectId === selectedProjectId && (!t.closed || t.id === editTaskId)).sort(byTaskName);
  if (selectedProjectIsInternal()) {
    return open.map((task) => ({ assignment: null, task, internal: true }));
  }
  return open
    .map((task) => ({ task, assignment: assignments.find((a) => a.personId === selectedPersonId && a.taskId === task.id) || null }))
    .sort((a, b) => (!a.assignment - !b.assignment) || byTaskName(a.task, b.task));
}

// Loads a day entry into the Log hours form (Update Entry). Its Edit again,
// Escape or picking another day puts the form back.
function startFormEdit(entry) {
  if (listEdit) { listEdit = null; renderList(true); }
  formEditId = entry.id;
  projectPicked = true;
  selectedProjectId = entry.projectId;
  selectedTaskId = entry.taskId;
  showOtherTasks = false;
  addingTask = false;
  entryHours.value = entry.hours;
  entryNote.value = entry.note || "";
  isDirty = false; // only once something's changed
  renderLogForm();
  renderDay();
  // Bring the day (its entries, then Log hours with the entry in it) to the
  // top of the window, making room below it when the page is too short.
  const top = dayCard.getBoundingClientRect().top + window.scrollY - 12;
  document.body.style.minHeight = `${top + window.innerHeight}px`;
  window.scrollTo({ top, behavior: "smooth" });
  entryHours.focus({ preventScroll: true });
}

function renderLogForm() {
  if (!selectedPersonId) return;
  const mine = myProjects();
  if (mine.length === 0) {
    projectPickerEl.hidden = true;
    projectSelectedEl.hidden = true;
    projectCardsEmpty.style.display = "block";
    noAssignmentsEmpty.style.display = "none";
    entryForm.style.display = "none";
    return;
  }
  projectCardsEmpty.style.display = "none";
  if (selectedProjectId && !mine.some((p) => p.id === selectedProjectId)) selectedProjectId = null;
  if (!projectPicked || !selectedProjectId) selectedProjectId = mine[0].id;

  // Search and your projects as chips (short names), the same picker as
  // Projects and Setup, then the picked one's full name, client and PM.
  projectPickerEl.hidden = false;
  picker.render();
  const picked = mine.find((p) => p.id === selectedProjectId);
  const pm = picked && people.find((x) => x.id === picked.pmPersonId);
  projectSelectedEl.hidden = !picked;
  if (picked) {
    projectSelectedEl.style.setProperty("--c", projectColor(picked.id));
    projectSelectedEl.classList.toggle("is-pursuit", isInternal(picked));
    projectSelectedEl.innerHTML = isInternal(picked)
      ? `<div class="name">${esc(picked.name)}</div>
        <div class="meta">Pursuit · ${picked.payable ? `<span class="pay-tag">Payable</span>${pm ? ` · PM: ${esc(pm.name)}` : ""}` : '<span class="unpaid-tag">Unpaid</span>'}</div>`
      : `<div class="name">${esc(picked.name)}</div>
      <div class="meta">${esc([picked.client, pm ? `PM: ${pm.name}` : ""].filter(Boolean).join(" · "))}</div>`;
  }

  const options = myTaskOptions();
  if (options.length === 0 && !selectedProjectIsInternal()) {
    noAssignmentsEmpty.style.display = "block";
    entryForm.style.display = "none";
    return;
  }
  noAssignmentsEmpty.style.display = "none";
  entryForm.style.display = "block";
  // No task is picked automatically; the person chooses one each time.
  if (selectedTaskId && !options.some((c) => c.task.id === selectedTaskId)) selectedTaskId = null;
  renderTaskRows(options);
  renderExistingHint();
}

// Hours this person has logged on a task, optionally leaving out one entry
// (the one being replaced when re-logging the same day).
function loggedOnTask(taskId, exceptEntryId = null) {
  return sumHrs(myEntries().filter((e) => e.taskId === taskId && e.id !== exceptEntryId));
}

// One card per task (click to pick it): your hours on it as a bar with
// logged / left under it (one scale for the project, like the Dashboard and
// Projects tab), then the hours you're assigned.
function taskRowHtml(c, scale) {
  const active = c.task.id === selectedTaskId;
  const logged = loggedOnTask(c.task.id);
  const assigned = c.assignment ? assignedHours(c.assignment, { projects, people }) : 0;
  let hours;
  if (c.internal) hours = `<div class="hb-label"><b>${fmtHrs(logged)} hrs logged</b></div>`;
  else if (!c.assignment) hours = `<div class="hb-label">Not assigned${logged ? ` · <b>${fmtHrs(logged)} hrs logged</b>` : ""}</div>`;
  else hours = hoursBarHtml(assigned, logged, scale);
  return `<button type="button" class="ts-task ${active ? "on" : ""} ${!c.internal && !c.assignment ? "unassigned" : ""}"
      data-task-id="${c.task.id}" role="radio" aria-checked="${active}">
    <span class="ts-task-name">${esc(c.task.name)}</span>
    <span class="ts-task-bar">${hours}</span>
    <span class="ts-task-hrs">${c.assignment ? `${fmtHrs(assigned)} hrs` : ""}</span>
  </button>`;
}

function renderTaskRows(options) {
  const mine = options.filter((c) => c.internal || c.assignment);
  const others = options.filter((c) => !c.internal && !c.assignment);
  // Other tasks show when asked for, when you have none assigned here, or
  // when one of them is picked.
  const othersOpen = showOtherTasks || !mine.length || others.some((c) => c.task.id === selectedTaskId);
  const shown = [...mine, ...(othersOpen ? others : [])];
  const scale = hoursScale(shown.map((c) => ({
    assigned: c.assignment ? assignedHours(c.assignment, { projects, people }) : 0,
    logged: c.assignment ? loggedOnTask(c.task.id) : 0,
  })));
  const internal = selectedProjectIsInternal();
  const rows = [`<div class="ts-task-head"><span>Task — click to log hours</span><span>Your hours</span><span>${internal ? "" : "Assigned"}</span></div>`,
    ...shown.map((c) => taskRowHtml(c, scale))];
  if (others.length && mine.length) {
    rows.push(`<button type="button" class="ts-task-more" data-action="other-tasks">
      ${othersOpen ? "Hide other tasks" : `+ ${others.length} other task${others.length === 1 ? "" : "s"}`}</button>`);
  }
  // Internal projects (e.g. Proposals & Pursuits): anyone can add a task,
  // like one per proposal, and close it from the Projects tab when done.
  if (internal) {
    rows.push(addingTask
      ? `<div class="ts-task-new">
          <input type="text" id="newTaskName" placeholder="New task name" autocomplete="off" />
          <button type="button" class="link-btn" data-action="cancel-new-task">Cancel</button>
          <button type="button" class="small" data-action="save-new-task">Add</button>
        </div>`
      : `<button type="button" class="ts-task-more" data-action="new-task">+ Add Task</button>`);
  }
  taskRowsEl.innerHTML = rows.join("");
  if (addingTask) taskRowsEl.querySelector("#newTaskName")?.focus();
}

async function saveNewTask() {
  const input = taskRowsEl.querySelector("#newTaskName");
  const name = input ? input.value.trim() : "";
  if (!name) return showToast("Give the task a name.");
  if (tasks.some((t) => t.projectId === selectedProjectId && !t.closed && t.name.toLowerCase() === name.toLowerCase())) {
    return showToast("There's already a task with that name.");
  }
  try {
    const ref = await Tasks.add({
      projectId: selectedProjectId, name, budget: 0, startDate: null, endDate: null,
      closed: false, createdByPersonId: selectedPersonId,
    });
    addingTask = false;
    selectedTaskId = ref.id;
    renderLogForm();
    showToast("Task added.");
  } catch (err) {
    showToast("Error: " + err.message);
  }
}

// Notes under the form: going past the hours assigned on this task
// (allowed — it's flagged for your PM). Logging a task that already has
// hours that day adds a separate entry.
function renderExistingHint() {
  const notes = [];
  submitEntry.textContent = formEditId ? "Update Entry" : "Log Hours";
  submitEntry.disabled = false;
  if (selectedTaskId) {
    const option = myTaskOptions().find((c) => c.task.id === selectedTaskId);
    const hours = Number(entryHours.value) || 0;
    const already = myEntriesOn(selectedDay).filter((e) => e.taskId === selectedTaskId && e.id !== formEditId);
    if (already.length && !formEditId) {
      notes.push(`You already have ${fmtHrs(sumHrs(already))} hrs on this task this day. This adds a separate entry`);
    }
    if (hours > 0 && otherHoursOn(selectedDay, formEditId) + hours > 24) {
      notes.push("That's more than 24 hours for this day");
    }
    const assigned = option?.assignment ? assignedHours(option.assignment, { projects, people }) : 0;
    if (option?.assignment && assigned > 0 && hours > 0) {
      const after = loggedOnTask(selectedTaskId, formEditId) + hours;
      if (after - assigned > 0.005) {
        notes.push(`${fmtHrs(after - assigned)} hrs past your ${fmtHrs(assigned)} assigned — that's OK, your PM will see it`);
      }
    } else if (option && !option.internal && !option.assignment) {
      notes.push("Not one of your assigned tasks — that's OK, your PM will see it");
    } else if (option?.assignment && assigned <= 0 && hours > 0) {
      notes.push("No hours assigned on this task yet — that's OK, your PM will see it");
    }
  }
  existingHint.className = notes.length ? "entry-status warn" : "entry-status";
  existingHint.innerHTML = notes.length
    ? `<span class="entry-status-icon" aria-hidden="true">&#9888;</span>${notes.map(esc).join(" &middot; ")}`
    : "";
}

// Only projects you can log to (myProjects) are offered or searched.
const picker = createProjectPicker({
  root: projectPickerEl,
  getData: () => {
    const mine = myProjects();
    return {
      projects: mine, mine, selectedId: selectedProjectId,
      groups: [
        { label: "Your Projects", list: mine.filter((p) => !isInternal(p)) },
        { label: "Your Pursuits", list: pursuitOrder(mine.filter(isInternal)), cls: "pursuit-chips" },
      ],
    };
  },
  onPick: (id) => pickLogProject(id),
  placeholder: "Find a project or Pursuit",
  noun: "projects or Pursuits",
});

function pickLogProject(id) {
  if (id === selectedProjectId) return;
  selectedProjectId = id;
  projectPicked = true;
  selectedTaskId = null;
  showOtherTasks = false;
  addingTask = false;
  renderLogForm();
}

taskRowsEl.addEventListener("click", (e) => {
  const action = e.target.closest("[data-action]")?.dataset.action;
  if (action === "other-tasks") showOtherTasks = !showOtherTasks;
  if (action === "new-task") addingTask = true;
  if (action === "cancel-new-task") addingTask = false;
  if (action === "save-new-task") return saveNewTask();
  if (!action) {
    const row = e.target.closest("[data-task-id]");
    if (!row) return;
    selectedTaskId = row.dataset.taskId;
  }
  renderTaskRows(myTaskOptions());
  renderExistingHint();
  if (!action) entryHours.focus();
});

taskRowsEl.addEventListener("keydown", (e) => {
  if (e.target.id !== "newTaskName") return;
  if (e.key === "Enter") saveNewTask();
  if (e.key === "Escape") { addingTask = false; renderTaskRows(myTaskOptions()); }
});

[entryHours, entryNote].forEach((el) => {
  el.addEventListener("input", () => {
    isDirty = entryHours.value.trim() !== "" || entryNote.value.trim() !== "";
    renderExistingHint();
  });
  el.addEventListener("keydown", (e) => {
    if (e.key === "Enter") submitEntry.click();
    if (e.key === "Escape" && formEditId) clearForm();
  });
});

function resetForm() {
  entryHours.value = "";
  entryNote.value = "";
  isDirty = false;
  selectedTaskId = null;
  formEditId = null;
  document.body.style.minHeight = "";
}

function clearForm() {
  resetForm();
  renderLogForm();
  renderDay();
}

// Changing an approved entry sends it back to its PM, so ask first, and let
// the PM know once it's saved. Pursuit hours that approve themselves don't ask.
const needsReapproval = (entry) => entry && entry.approved && !autoApproves(projects.find((p) => p.id === entry.projectId));

async function confirmReapproval(entry) {
  if (!needsReapproval(entry)) return true;
  return confirmDialog("Your PM will need to approve it again.", { title: "Change approved hours?", confirmText: "Change Hours" });
}

function tellPm(entry) {
  if (!needsReapproval(entry)) return;
  const project = projects.find((p) => p.id === entry.projectId);
  const me = people.find((p) => p.id === selectedPersonId);
  if (!project?.pmPersonId || project.pmPersonId === selectedPersonId) return;
  notify({
    to: project.pmPersonId, by: selectedPersonId, projectId: project.id,
    text: `${me?.name || "Someone"} changed approved hours on ${projectShortName(project)} (${monthDay(entry.date)}). It needs your approval again.`,
    link: "approvals.html",
  });
}

const entryErrors = document.createElement("div");
entryErrors.className = "entry-errors";
existingHint.before(entryErrors);

submitEntry.addEventListener("click", async () => {
  const projectId = selectedProjectId;
  const taskId = selectedTaskId;
  const date = selectedDay;
  const hours = Number(entryHours.value);
  const note = entryNote.value.trim();

  clearFieldErrors(entryForm);
  entryErrors.innerHTML = "";
  if (!projectId || !taskId) return showToast("Choose a task first.");
  const errors = [];
  if (!hours || hours <= 0) errors.push([entryHours, "Enter hours worked."]);
  else if (otherHoursOn(date, formEditId) + hours > 24) errors.push([entryHours, "That's more than 24 hours for this day."]);
  if (!note) errors.push([entryNote, "Add a note describing what you worked on."]);
  if (showFieldErrors(errors, { into: entryErrors })) return;

  const editing = formEditId && timeEntries.find((e) => e.id === formEditId);
  if (editing && !(await confirmReapproval(editing))) return;
  try {
    let undo = null;
    let message;
    const out = await saveWith(submitEntry, async () => {
      if (editing) {
        // Can move the entry to another task or project on the same day. Undo
        // puts the old values back (an approved entry stays sent for approval
        // again).
        const before = {
          projectId: editing.projectId, taskId: editing.taskId, hours: Number(editing.hours || 0), note: editing.note || "",
          declined: !!editing.declined, declineReason: editing.declineReason || null,
        };
        await TimeEntries.update(editing.id, { projectId, taskId, hours, note, ...approvalFields(projectId, taskId) });
        tellPm(editing);
        message = "Entry updated.";
        undo = () => TimeEntries.update(editing.id, before);
      } else {
        // A task that already has hours this day gets a second entry.
        const ref = await TimeEntries.add({
          personId: selectedPersonId, projectId, taskId, date, hours, note, ...approvalFields(projectId, taskId),
        });
        message = "Hours logged.";
        if (ref?.id) undo = () => TimeEntries.remove(ref.id);
      }
    });
    clearForm();
    if (out.queued) return showToast(QUEUED_MESSAGE);
    showToast(message, undo ? { action: "Undo", onAction: () => undo().catch((err) => showToast("Error: " + err.message)) } : {});
  } catch (err) {
    showToast("Error: " + err.message);
  }
});

// ---------- Your entries ----------
// The month the calendar shows (or one picked with the arrows), for client
// projects or Pursuits: a table per project, laid out like the Expenses
// tables (Date | Task | Hours | Notes | Status) under the project's name,
// newest first, with a total.
// Click an entry's task, hours or note to change it in place (Enter or
// clicking away saves, Escape cancels); x deletes. A change sends the entry
// for approval again. Invoiced and paid entries are locked.
const listAnchor = () => listMonth || firstOfMonth(new Date(calAnchor + "T00:00:00"));
const listKindEl = document.getElementById("listKind");
const inListKind = (e) => {
  const internal = isInternal(projects.find((p) => p.id === e.projectId));
  return listKind === "pursuits" ? internal : !internal;
};
// Tasks an entry can move to: the project's open tasks (and its own).
const taskChoices = (e) => tasks
  .filter((t) => t.projectId === e.projectId && (!t.closed || t.id === e.taskId))
  .sort(byTaskName);

function listEntryHtml(e, showStatus) {
  const field = listEdit && listEdit.id === e.id ? listEdit.field : null;
  const can = !isLocked(e);
  const hours = fmtHrs(Number(e.hours || 0));
  const taskText = esc(tasks.find((t) => t.id === e.taskId)?.name || "—");
  const noteText = e.note ? esc(e.note) : "No note";
  const choices = can ? taskChoices(e) : [];
  const taskCell = field === "task"
    ? `<td><select class="appr-inline" aria-label="Task">${choices.map((t) =>
        `<option value="${t.id}" ${t.id === e.taskId ? "selected" : ""}>${esc(t.name)}</option>`).join("")}</select></td>`
    : choices.length > 1
      ? `<td class="ts-task appr-editable" data-edit="task" title="Change task">${taskText}</td>`
      : `<td class="ts-task">${taskText}</td>`;
  const hoursCell = !can
    ? `<td class="num">${hours}</td>`
    : field === "hours"
      ? `<td class="num"><input type="number" class="appr-inline appr-inline-hours" min="0" step="0.25" value="${Number(e.hours || 0)}" aria-label="Hours" /></td>`
      : `<td class="num appr-editable" data-edit="hours" title="Change hours">${hours}</td>`;
  const noteCell = !can
    ? `<td class="appr-entry-note ${e.note ? "" : "appr-muted"}">${noteText}${declineNote(e)}</td>`
    : field === "note"
      ? `<td><textarea class="appr-inline appr-inline-note" rows="1" placeholder="What did you work on?" aria-label="Note">${esc(e.note || "")}</textarea>${declineNote(e)}</td>`
      : `<td class="appr-entry-note appr-editable ${e.note ? "" : "appr-muted"}" data-edit="note" title="Change note">${noteText}${declineNote(e)}</td>`;
  const edit = can
    ? '<button type="button" class="ts-del" data-action="delete-entry" title="Delete entry" aria-label="Delete entry">&times;</button>'
    : `<span class="exp-row-lock" title="Locked: on an invoice">${LOCK_ICON}<span class="sr-only">Locked</span></span>`;
  return `<tr class="appr-entry ${field ? "editing" : ""}" data-entry-id="${e.id}">
    <td class="appr-date"><button type="button" class="ts-day" data-action="go-day" title="${esc(entryDate(e.date))}: open this day">${monthDay(e.date)}</button></td>
    ${taskCell}${hoursCell}${noteCell}
    ${showStatus ? `<td class="exp-state">${statusPill(e)}</td>` : ""}
    <td class="exp-edit">${edit}</td>
  </tr>`;
}

function renderList(force = false) {
  if (!selectedPersonId) return;
  // Don't redraw under someone typing in an entry.
  if (!force && listEdit && listView.contains(document.activeElement) && document.activeElement.matches("input, select, textarea")) return;
  const anchor = listAnchor();
  // No going past this month.
  listNextBtn.disabled = monthKey(anchor) >= monthKey(new Date(todayISO() + "T00:00:00"));
  listKindEl.querySelectorAll("button").forEach((b) => {
    b.classList.toggle("on", b.dataset.value === listKind);
    b.setAttribute("aria-checked", b.dataset.value === listKind);
  });
  const month = myEntries().filter((e) => e.date.startsWith(monthKey(anchor)) && inListKind(e));
  listTitle.textContent = `— ${formatMonthLabel(anchor)}${month.length ? ` · ${fmtHrs(sumHrs(month))} hrs` : ""}`;
  if (!month.length) {
    listView.innerHTML = `<div class="empty">No ${listKind === "pursuits" ? "Pursuit" : "project"} hours in ${esc(formatMonthLabel(anchor))}.</div>`;
    return;
  }
  const showStatus = month.some((e) => statusPill(e));
  const order = sortProjects(projects).map((p) => p.id);
  const projectIds = [...new Set(month.map((e) => e.projectId))].sort((a, b) => order.indexOf(a) - order.indexOf(b));
  const newestFirst = (a, b) => (a.date < b.date ? 1 : a.date > b.date ? -1 : byTaskName(
    { name: tasks.find((t) => t.id === a.taskId)?.name || "" }, { name: tasks.find((t) => t.id === b.taskId)?.name || "" }));

  listView.innerHTML = projectIds.map((pid) => {
    const project = projects.find((p) => p.id === pid);
    const pEntries = month.filter((e) => e.projectId === pid).sort(newestFirst);
    return `<div class="ts-proj">
      <div class="ts-proj-head">
        <h3><span class="pay-dot ${markClass(pid)}" style="--c:${projectColor(pid)};"></span>${project ? esc(project.name) : "—"}</h3>
        <span class="ts-proj-hrs">${fmtHrs(sumHrs(pEntries))} hrs</span>
      </div>
      <div class="pay-scroll"><table class="appr-table exp-table ts-entries">
        <colgroup><col class="c-date" /><col class="c-task" /><col class="c-hrs" /><col />${showStatus ? '<col class="c-state" />' : ""}<col class="c-edit" /></colgroup>
        <thead><tr><th>Date</th><th>Task</th><th class="num">Hours</th><th>Notes</th>${showStatus ? '<th class="exp-state">Status</th>' : ""}<th class="exp-edit"><span class="sr-only">Delete</span></th></tr></thead>
        <tbody>${pEntries.map((e) => listEntryHtml(e, showStatus)).join("")}</tbody>
        <tfoot><tr class="exp-total-row"><td colspan="2">Total</td><td class="num">${fmtHrs(sumHrs(pEntries))}</td><td colspan="${showStatus ? 3 : 2}"></td></tr></tfoot>
      </table></div>
    </div>`;
  }).join("");
}

// Click hours or a note (or Change task) to change just that.
function startListEdit(id, field) {
  listEdit = { id, field };
  renderList(true);
  const el = listView.querySelector(".appr-inline");
  if (!el) return;
  el.focus();
  if (el.tagName === "SELECT") {
    try { el.showPicker(); } catch (_) { /* not supported: it's focused */ }
  } else if (el.tagName === "TEXTAREA") {
    fitListNote(el);
    el.setSelectionRange(el.value.length, el.value.length);
  } else {
    el.select();
  }
}

function fitListNote(el) {
  el.style.height = "auto";
  el.style.height = `${el.scrollHeight + 2}px`;
}

function cancelListEdit() {
  listEdit = null;
  renderList(true);
}

// Saves the field being changed, if it did, with Undo. The entry goes back
// for approval (see approvalFields).
async function commitListEdit(el) {
  if (!listEdit) return;
  const { id, field } = listEdit;
  listEdit = null;
  const entry = timeEntries.find((x) => x.id === id);
  if (!entry || isLocked(entry)) return renderList(true);
  let key = field;
  let value = el.value;
  let message;
  if (field === "hours") {
    value = Number(value);
    if (value === Number(entry.hours || 0)) return renderList(true);
    if (!(value > 0)) { renderList(true); return showToast("Enter hours worked."); }
    if (otherHoursOn(entry.date, entry.id) + value > 24) { renderList(true); return showToast("That's more than 24 hours for this day — check the hours."); }
    message = `Hours ${fmtHrs(Number(entry.hours || 0))} → ${fmtHrs(value)}.`;
  } else if (field === "note") {
    value = value.trim();
    if (value === (entry.note || "")) return renderList(true);
    if (!value) { renderList(true); return showToast("Add a note describing what you worked on."); }
    message = "Note saved.";
  } else {
    key = "taskId";
    if (value === entry.taskId) return renderList(true);
    message = `Moved to ${tasks.find((t) => t.id === value)?.name || "that task"}.`;
  }
  const before = {
    [key]: key === "note" ? entry.note || "" : key === "hours" ? Number(entry.hours || 0) : entry[key],
    approved: !!entry.approved, approvedDate: entry.approvedDate || null,
    declined: !!entry.declined, declineReason: entry.declineReason || null,
  };
  renderList(true);
  if (!(await confirmReapproval(entry))) return;
  try {
    await TimeEntries.update(id, { [key]: value, ...approvalFields(entry.projectId, key === "taskId" ? value : entry.taskId) });
    tellPm(entry);
    showToast(message, {
      action: "Undo",
      onAction: () => TimeEntries.update(id, before).catch((err) => showToast("Error: " + err.message)),
    });
  } catch (err) {
    showToast("Error: " + err.message);
  }
}

listView.addEventListener("click", (e) => {
  const row = e.target.closest("tr[data-entry-id]");
  if (!row) return;
  const entry = timeEntries.find((x) => x.id === row.dataset.entryId);
  if (!entry) return;
  const btn = e.target.closest("[data-action]");
  if (btn?.dataset.action === "go-day") {
    selectDay(entry.date);
    return dayCard.scrollIntoView({ behavior: "smooth", block: "start" });
  }
  if (btn?.dataset.action === "delete-entry") return deleteEntry(entry);
  const cell = e.target.closest("[data-edit]");
  if (cell && !(listEdit && listEdit.id === entry.id && listEdit.field === cell.dataset.edit)) startListEdit(entry.id, cell.dataset.edit);
});
// Enter saves (a note doesn't take new lines); Escape cancels.
listView.addEventListener("keydown", (e) => {
  if (!e.target.matches(".appr-inline")) return;
  if (e.key === "Enter") {
    e.preventDefault();
    e.target.blur();
  }
  if (e.key === "Escape") {
    e.preventDefault();
    cancelListEdit();
  }
});
listView.addEventListener("focusout", (e) => {
  if (e.target.matches(".appr-inline") && listEdit) commitListEdit(e.target);
});
listView.addEventListener("change", (e) => {
  if (e.target.matches("select.appr-inline")) e.target.blur();
});
listView.addEventListener("input", (e) => {
  if (e.target.matches("textarea.appr-inline")) fitListNote(e.target);
});

listKindEl.addEventListener("click", (e) => {
  const btn = e.target.closest("button[data-value]");
  if (!btn || btn.dataset.value === listKind) return;
  listKind = btn.dataset.value;
  listEdit = null;
  try { localStorage.setItem("pb_timesheet_list", listKind); } catch (_) { /* no storage */ }
  renderList(true);
});

function shiftList(n) {
  listMonth = addMonths(listAnchor(), n);
  listEdit = null;
  renderList(true);
}
document.getElementById("listPrev").addEventListener("click", () => shiftList(-1));
listNextBtn.addEventListener("click", () => shiftList(1));
