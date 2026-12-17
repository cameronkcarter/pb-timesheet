import { People, Projects, Tasks, Assignments, TimeEntries, DueDates, Invoices, Expenses } from "./db.js";
import {
  formatCurrency, formatDate, showToast,
  todayISO, toISODate, addDays, daysBetween, projectColor, fmtHrs, closeOnBackdropClick, budgetBarHtml, sortProjects, subtaskActionsHtml, esc, confirmDialog,
  projectShortName, hoursBarHtml, hoursScale,
  compactHeader, avatarHtml, personHtml, formState, closeUnlessChanged,
} from "./util.js";
import { requireSession, wireLogout, enforceAdmin, applyAdminNavVisibility, renderNavUserName } from "./session.js";
import { createItemEditor, isSubtask, setItemCompleted, deleteItem } from "./subtasks.js";
import {
  billedAmount, assignedHours, assignmentRate, isInternal, taskBudgetUse,
} from "./rates.js";
import { createProjectEditor } from "./project-editor.js";
import { createProjectPicker, isArchived } from "./project-picker.js";
import { notify, notifyEntries } from "./notifications.js";
import { createExpenseEditor, expenseStatus, expenseQtyText, countsToward } from "./expenses.js";
import { createSetupPanel } from "./setup-panel.js";

const sessionPersonId = requireSession();

let people = [];
let projects = [];
let tasks = [];
let assignments = [];
let timeEntries = [];
let dueDates = [];
let invoices = [];
let expenses = [];
let navChecked = false;
// ?project=<id> (e.g. from a Message Board post) opens that project;
// otherwise the first (newest) is selected until you pick one.
const urlParams = new URLSearchParams(location.search);
let selectedProjectId = urlParams.get("project");
// Pursuits (internal projects) have their own tab.
const clientProjects = () => projects.filter((p) => !isInternal(p));
const activeClientProjects = () => clientProjects().filter((p) => !isArchived(p));
let projectPicked = !!selectedProjectId;
// Admins: Edit Project Info swaps the panels below the picker for the
// project's setup; + New Project fills it in blank (?new=1). The page
// always opens on Tasks & Budgets.
let editing = false;
let creating = urlParams.has("new");
let expandedTaskId = null;
let showCompleted = false; // completed subtasks and past events are hidden unless shown

const projectCardsEmpty = document.getElementById("projectCardsEmpty");
const projectDetail = document.getElementById("projectDetail");

const projectHead = document.getElementById("projectHead");
const projectHeadName = document.getElementById("projectHeadName");
const projectHeadMeta = document.getElementById("projectHeadMeta");
const projectStats = document.getElementById("projectStats");
const budgetHeading = document.getElementById("budgetHeading");
const budgetTbody = document.querySelector("#budgetTable tbody");
const budgetEmpty = document.getElementById("budgetEmpty");
const barLegend = document.getElementById("barLegend");
const editProjectBtn = document.getElementById("editProjectBtn");
const editInfoBtn = document.getElementById("editInfoBtn");
const setupForm = document.getElementById("setupForm");
const editTimelineBtn = document.getElementById("editTimelineBtn");

const ganttChart = document.getElementById("ganttChart");
const ganttEmpty = document.getElementById("ganttEmpty");
const schedList = document.getElementById("schedList");

const timelineModal = document.getElementById("timelineModal");
const timelineModalRows = document.getElementById("timelineModalRows");

wireLogout("logoutLink");

function currentPerson() {
  return people.find((p) => p.id === sessionPersonId);
}

function isAdmin() {
  const me = currentPerson();
  return !!(me && me.isAdmin);
}

// Admins edit every project; a PM edits everything on their own.
function canEditProject(project) {
  return !!project && (isAdmin() || (!!project.pmPersonId && project.pmPersonId === sessionPersonId));
}

function canManage(dueDateRecord) {
  const me = currentPerson();
  if (!me) return false;
  return me.isAdmin || dueDateRecord.createdByPersonId === sessionPersonId;
}

// Assignees can complete their own subtasks; creators and admins can too, and edit.
function canComplete(d) {
  return canManage(d) || (d.personIds || []).includes(sessionPersonId);
}

// Subtasks and events on this project by date, so overdue ones come first.
// Completed subtasks and past events only with "Show completed", at the end.
function scheduleItems() {
  const today = todayISO();
  const done = (d) => (isSubtask(d) ? !!d.completed : d.dueDate < today);
  return dueDates
    .filter((d) => d.projectId === selectedProjectId && d.dueDate && (showCompleted || !done(d)))
    .sort((a, b) => (done(a) - done(b)) || (a.dueDate < b.dueDate ? -1 : 1));
}

// Under the timeline: one row per subtask or event (Due | Name | Task |
// People | Edit ✓ ×), each once however many people share it.
function renderSchedule() {
  if (!selectedProjectId) return;
  const items = scheduleItems();
  const today = todayISO();
  // "Nov 6", with the year when it isn't this year ("Jun 10 '27").
  const short = (iso) => {
    const d = new Date(String(iso).slice(0, 10) + "T00:00:00");
    const label = d.toLocaleDateString("en-US", { month: "short", day: "numeric" });
    return iso.slice(0, 4) === today.slice(0, 4) ? label : `${label} ’${iso.slice(2, 4)}`;
  };
  toggleCompletedBtn.textContent = showCompleted ? "Hide completed" : "Show completed";
  if (!items.length) {
    schedList.innerHTML = `<div class="empty">${showCompleted ? "No subtasks or events yet." : "Nothing coming up."}</div>`;
    return;
  }
  schedList.innerHTML = `<div class="sched-row sched-head"><div>Due</div><div>Subtask</div><div>Task</div><div>People</div><div></div></div>
    ${items.map((d) => {
      const sub = isSubtask(d);
      const done = sub ? d.completed : d.dueDate < today;
      const task = tasks.find((t) => t.id === d.taskId);
      const who = (d.personIds || []).map((pid) => people.find((p) => p.id === pid)?.name).filter(Boolean).join(", ");
      return `<div class="sched-row sched-item ${sub ? "" : "sched-event"} ${done ? "done" : ""}" data-item-id="${d.id}" data-task-id="${d.taskId || ""}">
        <div class="sched-due ${!done && d.dueDate < today ? "overdue" : ""}">${short(d.dueDate)}</div>
        <div class="sched-name"><span>${esc(d.title)}</span></div>
        <div class="sched-task">${task ? esc(task.name) : sub ? "Whole project" : ""}</div>
        <div class="sched-who">${esc(who)}</div>
        <div class="tp-sub-actions">${subtaskActionsHtml(d, { canComplete: sub && canComplete(d), canManage: canManage(d) })}</div>
      </div>`;
    }).join("")}`;
}

// Point at rows in the list (a task's "2 due" chip, a dot on the chart).
function flashScheduleRows(selector) {
  const rows = [...schedList.querySelectorAll(selector)];
  if (!rows.length) return false;
  rows[0].scrollIntoView({ behavior: "smooth", block: "center" });
  rows.forEach((r) => { r.classList.remove("flash"); void r.offsetWidth; r.classList.add("flash"); });
  return true;
}

if (sessionPersonId) {
  People.listen((data) => {
    people = data;
    if (!navChecked) {
      navChecked = true;
      // Admins only: budgets and pay aren't for all staff.
      if (!enforceAdmin(currentPerson())) return;
      applyAdminNavVisibility(currentPerson(), projects);
      renderNavUserName(currentPerson());
    }
    renderAll();
  });
  Projects.listen((data) => { projects = data; applyAdminNavVisibility(currentPerson(), projects); renderAll(); openPendingSheet(); });
  Tasks.listen((data) => { tasks = data; renderAll(); });
  Assignments.listen((data) => { assignments = data; renderAll(); });
  TimeEntries.listen((data) => { timeEntries = data; renderBudget(); });
  DueDates.listen((data) => { dueDates = data; renderBudget(); renderGantt(); renderSchedule(); });
  Invoices.listen((data) => { invoices = data; renderBudget(); });
  Expenses.listen((data) => { expenses = data; renderBudget(); });
}

// Projects you're on: assigned to a task, or its project manager.
// Everything else is under "All projects".
function myProjects() {
  const assignedProjectIds = new Set(
    assignments.filter((a) => a.personId === sessionPersonId).map((a) => a.projectId)
  );
  return sortProjects(activeClientProjects().filter((p) =>
    assignedProjectIds.has(p.id) || p.pmPersonId === sessionPersonId));
}

function renderAll() {
  renderProjectCards();
  renderBudget();
  renderGantt();
  renderSchedule();
  renderMode();
}

// ---------- Project picker ----------
// One card: search and your projects as chips (see project-picker.js) on a
// tinted band, then the open project (name, client, PM, a few numbers,
// Edit Project Info).
const picker = createProjectPicker({
  root: document.getElementById("projectPicker"),
  getData: () => ({
    projects: activeClientProjects(), mine: myProjects(), selectedId: creating ? null : selectedProjectId,
    archived: clientProjects().filter(isArchived),
  }),
  onPick: (id) => pickProject(id),
  action: '<button type="button" id="openAddProject" class="small" hidden>+ Project</button>',
});

// ---------- Edit Project Info (admins) ----------
const setupPanel = createSetupPanel({
  getData: () => ({ people, projects, tasks, assignments, dueDates, timeEntries, invoices, expenses }),
  onCreated: (id) => {
    creating = false;
    editing = false;
    selectedProjectId = id;
    projectPicked = true;
    // Next: its tasks, budgets, dates and who's on them, in one table.
    openSheetFor = id;
    updateUrl();
    renderAll();
    openPendingSheet();
  },
  onRemoved: () => {
    editing = false;
    projectPicked = false;
    selectedProjectId = null;
    updateUrl();
    renderAll();
  },
  onCancelNew: () => {
    creating = false;
    updateUrl();
    renderAll();
  },
  onSaved: () => renderAll(),
});

// The setup table opens once the new project has loaded.
let openSheetFor = null;
function openPendingSheet() {
  const p = openSheetFor && projects.find((x) => x.id === openSheetFor);
  if (!p) return;
  openSheetFor = null;
  if (canEditProject(p)) projectEditor.open(p);
}

function updateUrl() {
  const q = creating ? "?new=1"
    : selectedProjectId ? `?project=${selectedProjectId}` : "";
  history.replaceState(null, "", location.pathname + q);
}

// Unsaved setup changes: ask before leaving them.
async function okToLeaveSetup() {
  if (!(editing || creating) || !setupPanel.isDirty()) return true;
  return confirmDialog("Your changes haven't been saved.", { title: "Discard changes?", confirmText: "Discard" });
}

// Tasks & Budgets and Timeline, or the project's setup in their place.
function renderMode() {
  const me = currentPerson();
  const canEdit = canEditProject(projects.find((p) => p.id === selectedProjectId));
  if (me && !me.isAdmin) creating = false;
  if (me && !canEdit && !creating) editing = false;
  const inSetup = creating ? isAdmin() : canEdit && editing;
  editInfoBtn.hidden = !canEdit || creating || !selectedProjectId || !clientProjects().length;
  editInfoBtn.textContent = editing ? "← Back to Tasks & Budgets" : "Edit Project Info";
  editInfoBtn.classList.toggle("secondary", !editing);
  editInfoBtn.classList.toggle("back-btn", editing);
  projectHead.classList.toggle("editing-info", editing);
  setupForm.hidden = !inSetup;
  if (clientProjects().length || creating) projectDetail.style.display = inSetup ? "none" : "block";
  if (creating) {
    projectHead.hidden = false;
    projectCardsEmpty.style.display = "none";
    projectHead.style.setProperty("--c", "var(--accent)");
    projectHeadName.textContent = "New Project";
    projectHeadMeta.textContent = "Fill in the details below, then Create Project.";
    projectStats.innerHTML = "";
    document.querySelectorAll(".panel-project-tag").forEach((tag) => { tag.textContent = ""; });
  }
  if (inSetup) setupPanel.show(creating ? null : selectedProjectId);
}

editInfoBtn.addEventListener("click", async () => {
  if (editing && !(await okToLeaveSetup())) return;
  finishEditing();
  editing = !editing;
  setupPanel.reset();
  updateUrl();
  renderMode();
  window.scrollTo({ top: 0 });
});

document.getElementById("openAddProject").addEventListener("click", async () => {
  if (creating || !(await okToLeaveSetup())) return;
  finishEditing();
  creating = true;
  setupPanel.reset();
  updateUrl();
  renderAll();
});

window.addEventListener("beforeunload", (e) => {
  if ((editing || creating) && setupPanel.isDirty()) e.preventDefault();
});

function renderProjectCards() {
  document.getElementById("openAddProject").hidden = !isAdmin();
  // A link to a Pursuit (e.g. from the Message Board) opens it there.
  const linked = projects.find((p) => p.id === selectedProjectId);
  if (projectPicked && linked && isInternal(linked)) {
    location.replace(`pursuits.html?project=${linked.id}`);
    return;
  }
  const clients = clientProjects();
  if (clients.length === 0) {
    picker.render();
    projectHead.hidden = true;
    projectCardsEmpty.style.display = "block";
    projectDetail.style.display = "none";
    return;
  }
  projectHead.hidden = false;
  projectCardsEmpty.style.display = "none";
  projectDetail.style.display = "block";

  const mine = myProjects();
  if (!projectPicked || !clients.some((p) => p.id === selectedProjectId)) {
    selectedProjectId = (mine[0] || sortProjects(activeClientProjects())[0] || sortProjects(clients)[0]).id;
  }
  picker.render();
}

async function pickProject(id) {
  if (id === selectedProjectId && !creating) return;
  if (!(await okToLeaveSetup())) {
    picker.render();
    return;
  }
  creating = false;
  setupPanel.reset();
  selectedProjectId = id;
  projectPicked = true;
  updateUrl();
  finishEditing();
  expandedTaskId = null;
  addingTaskId = null;
  renderAll();
}


// The open project's numbers: budget used, hours logged and hours waiting
// for approval (billable); hours and open tasks (internal).
function renderProjectStats(project) {
  const internal = isInternal(project);
  const entries = timeEntries.filter((e) => e.projectId === project.id && !e.declined);
  const hours = loggedHours(entries);
  const stat = (value, label) => `<div><b>${value}</b>${label}</div>`;
  if (internal) {
    const open = tasks.filter((t) => t.projectId === project.id && !t.closed).length;
    const peopleCount = new Set(entries.map((e) => e.personId)).size;
    projectStats.innerHTML = `<div class="project-stat-row">${stat(`${fmtHrs(hours)} hrs`, "logged")}${stat(open, open === 1 ? "open task" : "open tasks")}${stat(peopleCount, peopleCount === 1 ? "person" : "people")}</div>`;
    return;
  }
  // Same as the Budget table's Total row: tasks and expenses, without
  // declined hours (W20).
  const budget = tasks.filter((t) => t.projectId === project.id).reduce((s, t) => s + Number(t.budget || 0), 0)
    + Number(project.expenseBudget || 0)
    + (project.subconsultants || []).reduce((s, sub) => s + Number(sub.budget || 0), 0);
  const spent = billedAmount(entries, ctx())
    + expenses.filter((e) => e.projectId === project.id && countsToward(e)).reduce((s, e) => s + Number(e.amount || 0), 0);
  const pct = budget > 0 ? Math.round((spent / budget) * 100) : null;
  const waitingHrs = loggedHours(entries.filter((e) => !e.approved && !e.declined && !e.invoiced));
  projectStats.innerHTML = `<div class="project-stat-row">
      ${pct != null ? stat(`<span class="${pct > 100 ? "hours-over" : ""}">${pct}%</span>`, "budget used") : ""}
      ${stat(`${fmtHrs(hours)} hrs`, "logged")}
      ${stat(`${fmtHrs(waitingHrs)} hrs`, "waiting approval")}
    </div>
    ${pct != null ? `<div class="project-stat-bar"><i style="width:${Math.min(100, pct)}%;"></i></div>` : ""}`;
}

// ---------- Budget ----------
// Budgets are spent at each person's bill rate (see rates.js). Bars show
// invoiced (dark), logged but not invoiced, and assigned but not logged yet.
const ctx = () => ({ projects, people });

// Whole dollars ("$43,500"): budgets are planning numbers, so the table
// skips cents. Invoices and the PDF keep them.
const dollars = (n) => Math.round(n || 0).toLocaleString("en-US", { style: "currency", currency: "USD", maximumFractionDigits: 0 });
// Invoiced and Logged show "—" for nothing, so real amounts stand out.
const spentAmount = (n) => (Math.abs(n) < 0.5 ? '<span class="zero">—</span>' : dollars(n));

// A row's money cells: Budget, Spent split into Invoiced and Logged, the
// bar, Remaining. "Logged" is what's logged but not invoiced yet, so
// Invoiced + Logged is everything spent (the bar's two darker parts).
function moneyCells({ budget, spent, committed = spent, invoiced = 0, overAssigned = 0 }, extra = "") {
  const remaining = budget - spent;
  return `<td class="c-sep num">${dollars(budget)}</td>
    <td class="c-sep g-spent num">${spentAmount(invoiced)}</td><td class="g-spent num">${spentAmount(spent - invoiced)}</td>
    <td class="c-sep progressCell">${budgetBarHtml(spent, committed, budget, false, invoiced, overAssigned)}</td>
    <td class="c-sep num ${remaining < 0 ? "hours-over-strong" : ""}">${dollars(remaining)}</td>${extra}`;
}

function invoicedOnTask(taskId) {
  return billedAmount(timeEntries.filter((e) => e.taskId === taskId && e.invoiced), ctx());
}

// Closed tasks (internal projects, e.g. a finished proposal) sort last.
function selectedProjectTasks() {
  return tasks.filter((t) => t.projectId === selectedProjectId)
    .sort((a, b) => (!!a.closed - !!b.closed) || a.name.localeCompare(b.name, undefined, { numeric: true }));
}

function loggedHours(entries) {
  return entries.reduce((s, e) => s + Number(e.hours || 0), 0);
}

// Last row: budget nobody has yet, or how far over it is.
function unassignedRowHtml(use) {
  if (use.budget <= 0) return "";
  const over = use.unassigned < -0.005;
  return `<div class="tp-row tp-unassigned">
      <div class="tp-name">Unassigned</div>
      <div class="${over ? "hours-over-strong" : "tp-open-amt"}">${over ? `Assigned hours are ${formatCurrency(-use.unassigned)} over budget` : `${formatCurrency(use.unassigned)} of the budget`}</div>
      <div></div>
    </div>`;
}

function renderBudget() {
  if (!selectedProjectId || creating) return;
  // Don't wipe an hours box someone is in the middle of editing.
  if ((budgetTbody.contains(document.activeElement) && document.activeElement.matches(".assignHours, .tp-step"))
      || Object.keys(saveTimers).length) {
    renderDeferred = true;
    return;
  }
  renderDeferred = false;

  const project = projects.find((p) => p.id === selectedProjectId);
  if (!project) return;
  const internal = isInternal(project);
  const projectTasks = selectedProjectTasks();
  const thead = document.querySelector("#budgetTable thead");
  const cols = 6;

  const pm = people.find((x) => x.id === project.pmPersonId);
  // The selected project: name, then client / internal and its PM, with
  // a link to its Setup (admins) beside them.
  projectHead.style.setProperty("--c", projectColor(project.id));
  // The same project, tagged on the panels below, so it's clear they're its.
  document.querySelectorAll(".panel-project-tag").forEach((tag) => {
    tag.style.setProperty("--c", projectColor(project.id));
    tag.textContent = projectShortName(project);
    tag.title = project.name;
  });
  renderProjectStats(project);
  projectHeadName.textContent = project.name;
  projectHeadMeta.textContent = [
    isArchived(project) ? "Archived" : "",
    project.client || (internal ? "Internal" : ""),
    project.client && internal ? "Internal" : "",
    pm ? `PM: ${pm.name}` : "",
  ].filter(Boolean).join(" · ");
  budgetHeading.textContent = internal ? "Tasks" : "Tasks & Budgets";
  editProjectBtn.style.display = canEditProject(project) ? "" : "none";
  barLegend.style.display = internal ? "none" : "";

  // Column widths (the Spent heading row would otherwise set them).
  document.getElementById("budgetColgroup").innerHTML = internal ? ""
    : '<col /><col class="w-money" /><col class="w-money" /><col class="w-money" /><col class="w-bar" /><col class="w-money" />';
  const key = (cls, label) => `<span class="th-key"><i class="${cls}"></i>${label}</span>`;
  thead.innerHTML = internal
    ? `<tr><th class="internal-task-col">Task</th><th colspan="${cols - 1}">Hours logged</th></tr>`
    : `<tr class="budget-groups"><th></th><th></th><th colspan="2" class="c-sep g-spent">Spent</th><th></th><th></th></tr>
      <tr><th>Task</th><th class="c-money c-sep num">Budget</th>
        <th class="c-money c-sep g-spent num">${key("invoiced", "Invoiced")}</th><th class="c-money g-spent num">${key("spent", "Logged")}</th>
        <th class="c-bar c-sep">Progress</th><th class="c-money c-sep num">Remaining</th></tr>`;

  // No tasks yet: say so, but still show the expense rows below.
  budgetEmpty.style.display = projectTasks.length ? "none" : "block";

  const totals = { budget: 0, spent: 0, committed: 0, invoiced: 0, unassigned: 0, overAssigned: 0 };
  const rows = projectTasks.map((t, i) => {
    const expanded = t.id === expandedTaskId;
    let cells;
    if (internal) {
      const taskEntries = timeEntries.filter((e) => e.taskId === t.id);
      cells = `<td colspan="${cols - 1}">${fmtHrs(loggedHours(taskEntries))} hrs</td>`;
    } else {
      const use = taskBudgetUse(t, { projects, people, assignments, timeEntries });
      const invoiced = invoicedOnTask(t.id);
      totals.budget += use.budget;
      totals.spent += use.spent;
      totals.committed += use.committed;
      totals.invoiced += invoiced;
      totals.unassigned += use.unassigned;
      totals.overAssigned += use.overAssigned;
      cells = moneyCells({ budget: use.budget, spent: use.spent, committed: use.committed, invoiced, overAssigned: use.overAssigned });
    }
    const open = dueDates.filter((d) => d.taskId === t.id && isSubtask(d) && !d.completed);
    const overdue = open.some((d) => d.dueDate < todayISO());
    const dueChip = open.length ? `<button type="button" class="due-chip ${overdue ? "overdue" : ""}" data-jump-task="${t.id}" title="Show this task's subtasks">${open.length} due</button>` : "";
    const closedPill = t.closed ? '<span class="pill">Closed</span>' : "";
    const mainRow = `<tr class="task-row ${internal && i % 2 === 1 ? "stripe" : ""} ${expanded ? "expanded" : ""} ${t.closed ? "task-closed" : ""}" data-task-row="${t.id}"><td><div class="task-cell" title="${esc(t.name)}"><span class="task-chevron" aria-hidden="true">&#9656;</span><span class="task-name">${esc(t.name)}</span>${closedPill}${dueChip}</div></td>${cells}</tr>`;
    if (!expanded) return mainRow;
    return mainRow + `<tr class="task-detail" data-task-id="${t.id}"><td colspan="${cols}" class="accordion-cell">${internal ? internalTaskHtml(t) : taskHoursHtml(t)}</td></tr>`;
  }).join("");

  budgetTbody.innerHTML = rows + (internal ? "" : expenseRowsHtml(project, totals, cols));

  fitBarNumbers(budgetTbody);

  // Someone was just added: put the cursor in their hours box.
  if (focusPersonId) {
    const input = budgetTbody.querySelector(`.tp-row[data-person-id="${focusPersonId}"] .assignHours`);
    if (input) {
      focusPersonId = null;
      input.focus();
      input.select();
    }
  }
}

// ---------- Expenses in the Budget table ----------
// Under the tasks: Tasks subtotal, Project expenses, one row per
// subconsultant, Expenses subtotal and the grand Total. Expense rows open to
// list what was recorded, with "+ Expense" / "+ Sub Expense".
function expenseRowsHtml(project, taskTotals, cols) {
  const list = expenses.filter((e) => e.projectId === project.id && countsToward(e));
  const sum = (arr) => arr.reduce((t, e) => t + Number(e.amount || 0), 0);

  const groups = [
    { key: "exp:project", name: "Project expenses", budget: Number(project.expenseBudget || 0), items: list.filter((e) => e.kind !== "sub") },
    ...(project.subconsultants || []).map((sub) => ({
      key: `exp:sub:${sub.id}`, name: sub.name, sub, budget: Number(sub.budget || 0),
      items: list.filter((e) => e.kind === "sub" && e.subId === sub.id),
    })),
  ];
  const exp = { budget: 0, spent: 0, invoiced: 0 };
  // Expense and sub rows: one warm tint, so they read as their own section.
  const groupRows = groups.map((g, i) => {
    const spent = sum(g.items);
    const invoiced = sum(g.items.filter((e) => e.invoiced));
    exp.budget += g.budget;
    exp.spent += spent;
    exp.invoiced += invoiced;
    const expanded = expandedTaskId === g.key;
    const row = `<tr class="task-row expense-row ${expanded ? "expanded" : ""}" data-task-row="${g.key}">
      <td><div class="task-cell" title="${esc(g.name)}"><span class="task-chevron" aria-hidden="true">&#9656;</span><span class="task-name">${g.sub ? `<span class="row-kind">Sub</span>` : ""}${esc(g.name)}</span></div></td>
      ${moneyCells({ budget: g.budget, spent, invoiced })}</tr>`;
    return expanded ? row + `<tr><td colspan="${cols}" class="accordion-cell">${expenseListHtml(g)}</td></tr>` : row;
  }).join("");

  return `<tr class="budget-subtotal-row"><td>Tasks subtotal</td>${moneyCells(taskTotals)}</tr>
    ${groupRows}
    <tr class="budget-subtotal-row"><td>Expenses subtotal</td>${moneyCells(exp)}</tr>
    <tr class="budget-total-row"><td>Total</td>${moneyCells({
      budget: taskTotals.budget + exp.budget,
      spent: taskTotals.spent + exp.spent,
      committed: taskTotals.committed + exp.spent,
      invoiced: taskTotals.invoiced + exp.invoiced,
      overAssigned: taskTotals.overAssigned,
    })}</tr>`;
}

// Only a project's PM approves and edits its hours and expenses. On a project
// with no PM, admins do.
function manages(projectId) {
  const project = projects.find((p) => p.id === projectId);
  if (!project) return false;
  return project.pmPersonId ? project.pmPersonId === sessionPersonId : isAdmin();
}

function expenseListHtml(g) {
  const project = projects.find((p) => p.id === selectedProjectId);
  const items = [...g.items, ...expenses.filter((e) => e.declined && e.projectId === project.id &&
    (g.sub ? e.subId === g.sub.id : e.kind !== "sub"))]
    .sort((a, b) => (a.date < b.date ? 1 : -1));
  const canRecordSub = manages(project.id);
  // A closed project takes no new expenses.
  const addBtn = project.closed ? "" : g.sub
    ? (canRecordSub ? `<button class="link-btn" data-action="add-expense" data-kind="sub" data-sub-id="${g.sub.id}">+ Sub Expense</button>` : "")
    : `<button class="link-btn" data-action="add-expense" data-kind="project">+ Expense</button>`;
  // Expenses are edited, approved and declined on the Expenses tab.
  const openLink = `<a class="exp-open-link" href="expenses.html?project=${encodeURIComponent(project.id)}">Open in Expenses</a>`;
  if (!items.length) return `<div class="empty" style="padding:2px 0 6px;">No expenses yet.</div>${addBtn}`;
  const shortDate = (iso) => new Date(iso + "T00:00:00").toLocaleDateString("en-US", { month: "short", day: "numeric" });
  // Laid out like subtasks: a header, then the rows in a tinted band. Project
  // expenses: Description | Type | Date | Paid by | Amount (quantity × rate
  // under it) | Status; the description gets the spare room.
  const kind = g.sub ? "tp-exp-sub" : "";
  return `<div class="tp-exp ${kind}">
    <div class="tp-exp-row tp-head"><div>Description</div>${g.sub ? "" : "<div>Type</div>"}<div>Date</div>${g.sub ? "" : "<div>Paid by</div>"}<div>Amount</div><div>Status</div><div></div></div>
    <div class="tp-subs">${items.map((e) => {
      const [status, cls] = expenseStatus(e, invoices);
      const payer = people.find((p) => p.id === e.personId);
      const qty = g.sub ? "" : expenseQtyText(e);
      return `<div class="tp-exp-row tp-sub">
        <div class="tp-sub-name"><span>${esc(e.description || "—")}</span>${e.declined && e.declineReason ? `<div class="declined-note">${esc(e.declineReason)}</div>` : ""}</div>
        ${g.sub ? "" : `<div class="tp-exp-type">${esc(e.category || "—")}</div>`}
        <div class="tp-due">${shortDate(e.date)}</div>
        ${g.sub ? "" : `<div>${payer ? esc(payer.name) : "Company"}</div>`}
        <div class="tp-num"><strong>${formatCurrency(e.amount)}</strong>${qty ? `<div class="tp-exp-qty">${qty}</div>` : ""}</div>
        <div><span class="pay-status ${cls}">${status}</span></div>
        <div class="tp-sub-actions"></div>
      </div>`;
    }).join("")}</div>
  </div>${addBtn}${openLink}`;
}

const expenseEditor = createExpenseEditor({
  getData: () => ({ people, projects }),
  sessionPersonId,
  projectChoices: () => projects.filter((p) => p.id === selectedProjectId && !p.closed),
  canPickPayer: () => manages(selectedProjectId),
  manages,
});

async function handleExpenseAction(btn) {
  const { action } = btn.dataset;
  if (action === "add-expense") {
    expenseEditor.open(null, { kind: btn.dataset.kind, projectId: selectedProjectId, subId: btn.dataset.subId });
  }
}

// Internal tasks (e.g. a proposal): who has logged hours on it, and a way to
// close it. Anyone can close one so it drops off the Timesheet's task list;
// its hours stay.
function internalTaskHtml(task) {
  const taskEntries = timeEntries.filter((e) => e.taskId === task.id);
  const closeBar = `<div class="task-close-bar"><span class="appr-muted">${task.closed ? "Closed — hidden from the Timesheet." : "Done with this one?"}</span>
      <button class="link-btn" data-action="${task.closed ? "reopen-task" : "close-task"}" data-task-id="${task.id}">${task.closed ? "Reopen task" : "Close task"}</button></div>`;
  const rows = [...new Set(taskEntries.map((e) => e.personId))]
    .map((pid) => ({
      personId: pid,
      name: people.find((p) => p.id === pid)?.name || "—",
      logged: loggedHours(taskEntries.filter((e) => e.personId === pid)),
    })).sort((a, b) => a.name.localeCompare(b.name));
  if (!rows.length) return `${closeBar}<div class="empty">No hours on this task yet.</div>`;
  return `${closeBar}<div class="tp-list tp-internal">
    <div class="tp-row tp-head"><div>Person</div><div>Logged</div></div>
    ${rows.map((r) => `<div class="tp-row tp-person"><div class="tp-name">${personHtml(r.personId, r.name, people, "sm")}</div><div class="tp-num">${fmtHrs(r.logged)} hrs</div></div>`).join("")}
  </div>`;
}

// ---------- Assigned hours (admins and the project's PM) ----------
// Each person's hours box saves itself a moment after typing; "+ Staff"
// adds people. The bars and Unassigned update as you type.
let addingTaskId = null;    // task whose "Add Staff" chips are showing
let focusPersonId = null;   // just added: focus their hours box once it appears
let justAdded = [];         // people added since "+ Staff" was opened
let renderDeferred = false; // skip re-rendering while someone is editing hours
const saveTimers = {};      // assignmentId -> pending auto-save
const SAVE_DELAY_MS = 800;

// The project's PM sets who's on a task and their hours (admins when it has
// no PM).
function canEditHours(projectId) {
  return manages(projectId);
}

// One row per person on the task (or with hours on it): name, hours bar,
// remaining hours. Editors type remaining hours (saves itself as assigned =
// logged + remaining), and can add and remove people; then the budget nobody
// has yet.
function taskHoursHtml(task) {
  const canEdit = canEditHours(task.projectId);
  const taskAssignments = assignments.filter((a) => a.taskId === task.id);
  // Declined hours don't count (same as the budget math).
  const taskEntries = timeEntries.filter((e) => e.taskId === task.id && !e.declined);
  const rows = [...new Set([...taskAssignments.map((a) => a.personId), ...taskEntries.map((e) => e.personId)])]
    .map((pid) => {
      const a = taskAssignments.find((x) => x.personId === pid);
      return {
        personId: pid,
        name: people.find((p) => p.id === pid)?.name || "—",
        a,
        assigned: a ? assignedHours(a) : 0,
        logged: loggedHours(taskEntries.filter((e) => e.personId === pid)),
      };
    }).sort((x, y) => x.name.localeCompare(y.name));
  const scale = hoursScale(rows);
  const mode = boxMode();
  const remainingCell = (r) => {
    if (!r.a) return `<span class="tp-dim">—</span>`;
    const value = mode === "assigned" ? Math.round(r.assigned * 100) / 100 : remainingHours(r.assigned, r.logged);
    const out = mode === "remaining" && value <= 0 && r.logged > 0 ? " tp-out" : "";
    if (!canEdit) return `<span class="${out.trim()}">${fmtHrs(value)}</span>`;
    const noLess = r.assigned <= r.logged ? " disabled" : "";
    return `<button type="button" class="tp-step" data-action="hours-step" data-dir="-1"${noLess} title="1 hour less" aria-label="1 hour less for ${esc(r.name)}">&minus;</button><input type="number" class="assignHours${out}" data-id="${r.a.id}"${mode === "assigned" ? ' min="0"' : ""} step="0.5" value="${value}" aria-label="${mode === "assigned" ? "Assigned" : "Remaining"} hours for ${esc(r.name)}" title="Click to edit" /><button type="button" class="tp-step" data-action="hours-step" data-dir="1" title="1 hour more" aria-label="1 hour more for ${esc(r.name)}">+</button><span class="saved-tick"></span>`;
  };
  return `<div class="tp-list tp-hours${mode === "assigned" ? " tp-mode-assigned" : ""}" style="--tick:${axisTickPct(scale)}">
    ${rows.length ? `<div class="tp-row tp-head"><div>Person</div><div>${barsTitleHtml(mode)}</div><div class="tp-assigned">${boxSwitchHtml(mode)}</div></div>` : ""}
    ${rows.map((r) => `<div class="tp-row tp-person" data-person-id="${r.personId}" ${r.a ? `data-assignment-id="${r.a.id}"` : ""} data-assigned="${r.assigned}" data-logged="${r.logged}">
      <div class="tp-name">${personHtml(r.personId, r.name, people, "sm")}${canEdit && r.a ? `<button class="icon-btn tp-remove" data-action="remove-assignment" data-id="${r.a.id}" title="Remove from task" aria-label="Remove ${esc(r.name)} from task">&times;</button>` : ""}</div>
      <div class="tp-hours-cell">${taskBarHtml(r.assigned, r.logged, scale, mode === "assigned")}</div>
      <div class="tp-assigned">${remainingCell(r)}</div>
    </div>`).join("") || `<div class="empty" style="padding:4px 0;">No one is assigned to this task yet.</div>`}
    ${rows.length ? `<div class="tp-row tp-axis-row"><div></div><div class="tp-axis">${axisHtml(scale)}</div><div></div></div>` : ""}
    ${unassignedRowHtml(taskBudgetUse(task, { projects, people, assignments, timeEntries }))}
    ${canEdit ? addPersonHtml(task) : ""}
  </div>`;
}

function addPersonHtml(task) {
  const assignedIds = assignments.filter((a) => a.taskId === task.id).map((a) => a.personId);
  const available = people.filter((p) => !p.inactive && !assignedIds.includes(p.id))
    .sort((a, b) => a.name.localeCompare(b.name));
  if (available.length === 0) {
    // Everyone's on it: just Done, if they were being added.
    return addingTaskId === task.id ? `<div class="person-picker"><span class="appr-muted">Everyone's on this task.</span>
      <button type="button" class="link-btn" data-action="cancel-add">Done</button></div>` : "";
  }
  if (addingTaskId !== task.id) {
    return `<button class="link-btn" data-action="open-add" data-task-id="${task.id}">+ Staff</button>`;
  }
  // Tap people to add them (0 hrs each); Done puts the cursor in the first
  // one's hours box.
  const project = projects.find((pr) => pr.id === task.projectId);
  return `<div class="person-picker">
    <div class="person-chips">${available.map((p) => `<button type="button" class="person-chip" data-action="add-assignment"
        data-person-id="${p.id}" data-task-id="${task.id}" data-project-id="${task.projectId}"
        title="Bills ${formatCurrency(assignmentRate(project, p))}/hr">
        ${avatarHtml(p.id, p.name, people, "person-chip-avatar")}<span>${esc(p.name)}</span>
      </button>`).join("")}</div>
    <button type="button" class="link-btn" data-action="cancel-add">Done</button>
  </div>`;
}

// Redraw a task's bars and Unassigned from the hours boxes as they're being
// edited (before the save lands).
function liveUpdateTask(detailRow) {
  if (!detailRow) return;
  const task = tasks.find((t) => t.id === detailRow.dataset.taskId);
  const override = {};
  const showLeft = boxMode() === "assigned";
  const rows = [...detailRow.querySelectorAll(".tp-row.tp-person")].map((row) => {
    const input = row.querySelector(".assignHours");
    const logged = Number(row.dataset.logged || 0);
    let assigned = Number(row.dataset.assigned || 0);
    if (input) {
      const typed = typedAssigned(input, logged);
      if (typed != null) assigned = typed;
      override[row.dataset.assignmentId] = assigned;
      input.classList.toggle("tp-out", !showLeft && remainingHours(assigned, logged) <= 0 && logged > 0);
      const less = row.querySelector('.tp-step[data-dir="-1"]');
      if (less) less.disabled = assigned <= logged;
    }
    return { row, assigned, logged };
  });
  const scale = hoursScale(rows);
  rows.forEach((r) => { r.row.querySelector(".tp-hours-cell").innerHTML = taskBarHtml(r.assigned, r.logged, scale, showLeft); });
  const list = detailRow.querySelector(".tp-hours");
  if (list) list.style.setProperty("--tick", axisTickPct(scale));
  const axis = detailRow.querySelector(".tp-axis-row .tp-axis");
  if (axis) axis.innerHTML = axisHtml(scale);
  fitBarNumbers(detailRow);
  const use = taskBudgetUse(task, { projects, people, assignments, timeEntries }, override);
  const open = detailRow.querySelector(".tp-unassigned");
  if (open) open.outerHTML = unassignedRowHtml(use);
  const mainRow = budgetTbody.querySelector(`tr.task-row[data-task-row="${task.id}"]`);
  if (!mainRow) return;
  const progressCell = mainRow.querySelector(".progressCell");
  if (progressCell) progressCell.innerHTML = budgetBarHtml(use.spent, use.committed, use.budget, false, invoicedOnTask(task.id), use.overAssigned);
}

// ---------- Hours bars ----------
// Every number sits just past the end of its part of the bar: logged hours
// right after the orange part, then after the whole bar "+N" (over) and the
// assigned total (Remaining mode) or hours left in bold (Assigned mode).
// Light lines every few hours, with the scale under the bars.
// Gridline spacing: the smallest round step that gives 8 lines or fewer.
function axisStep(scale) {
  return [1, 2, 5, 10, 20, 25, 50, 100, 200, 250, 500, 1000].find((n) => scale / n <= 8) || Math.ceil(scale / 8);
}
const axisTickPct = (scale) => `${(axisStep(scale) / scale) * 100}%`;

function axisHtml(scale) {
  const step = axisStep(scale);
  const ticks = [];
  for (let h = 0; h <= scale + 0.001; h += step) ticks.push(h);
  return ticks.map((h, i) => `<span class="tp-tick${i === 0 ? " first" : ""}" style="left:${(h / scale) * 100}%">${fmtHrs(h)}</span>`).join("");
}

function taskBarHtml(assigned, logged, scale, showLeft = false) {
  const done = Math.min(logged, assigned);
  const left = Math.max(0, assigned - logged);
  const over = Math.max(0, logged - assigned);
  const total = done + left + over;
  if (!total) return `<div class="hb-wrap" title="No hours"></div>`;
  const pct = (n) => `${(n / total) * 100}%`;
  const title = `${fmtHrs(logged)} of ${fmtHrs(assigned)} hrs logged${over ? `, ${fmtHrs(over)} over` : ""}`;
  const loggedLab = `<span class="hb-lab hb-lab-logged">${fmtHrs(logged)}</span>`;
  const after = [
    over ? loggedLab : "",
    over ? `<span class="hb-lab hb-lab-over${showLeft ? " hb-lab-bold" : ""}">+${fmtHrs(over)}</span>` : "",
    showLeft && !over && assigned > 0 ? `<span class="hb-lab hb-lab-left hb-lab-bold">${fmtHrs(left)}</span>` : "",
    !showLeft && assigned > 0 ? `<span class="hb-lab hb-lab-total">${fmtHrs(assigned)}</span>` : "",
  ].join("");
  return `<div class="hb-wrap" title="${title}"><div class="hb-bar" style="width:${(total / scale) * 100}%;">
      <span class="hb-logged" style="width:${pct(done)};"></span><span class="hb-left" style="width:${pct(left)};"></span><span class="hb-over" style="width:${pct(over)};"></span>
    </div>${over ? "" : `<span class="hb-at" style="left:${(done / scale) * 100}%;">${loggedLab}</span>`}<span class="hb-after">${after}</span></div>`;
}

// When the logged number runs past the end of the bar, the numbers after the
// bar move over to clear it. Then the room kept after the bars is sized to
// what the longest bars' numbers need, so the bars get the rest.
function fitBarNumbers(root) {
  const clear = (wraps) => wraps.forEach((wrap) => {
    const bar = wrap.querySelector(".hb-bar");
    const at = wrap.querySelector(".hb-at");
    const after = wrap.querySelector(".hb-after");
    if (!bar || !at || !after) return;
    after.style.marginLeft = "";
    const past = at.offsetLeft + at.offsetWidth - (bar.offsetLeft + bar.offsetWidth);
    if (past > 0) after.style.marginLeft = `${past}px`;
  });
  root.querySelectorAll(".tp-hours").forEach((list) => {
    const wraps = [...list.querySelectorAll(".hb-wrap")];
    clear(wraps);
    const cell = wraps[0]?.parentElement;
    const width = cell ? cell.clientWidth : 0;
    if (!width) return;
    let room = 8;
    wraps.forEach((wrap) => {
      const bar = wrap.querySelector(".hb-bar");
      if (!bar || !wrap.offsetWidth) return;
      const share = bar.offsetWidth / wrap.offsetWidth;
      const after = wrap.querySelector(".hb-after");
      const at = wrap.querySelector(".hb-at");
      let need = after && after.offsetWidth ? after.offsetWidth + 6 + (parseFloat(after.style.marginLeft) || 0) : 0;
      if (at) need = Math.max(need, at.offsetLeft + at.offsetWidth - bar.offsetWidth);
      if (share > 0 && need > 0) room = Math.max(room, width - (width - need) / share);
    });
    list.style.setProperty("--lab-room", `${Math.ceil(room + 4)}px`);
    clear(wraps);
  });
}
let fitFrame = 0;
window.addEventListener("resize", () => {
  cancelAnimationFrame(fitFrame);
  fitFrame = requestAnimationFrame(() => fitBarNumbers(budgetTbody));
});

function barsTitleHtml(mode) {
  return `<span class="tp-title-logged">Logged</span> / <span class="tp-title-left">${mode === "assigned" ? "Remaining Hours" : "Assigned Hours"}</span>`;
}

// The hours box shows Assigned (default) or Remaining; its column header
// switches it, and this browser remembers the choice.
const BOX_MODE_KEY = "pb_hours_box";
const boxMode = () => (localStorage.getItem(BOX_MODE_KEY) === "remaining" ? "remaining" : "assigned");

function boxSwitchHtml(mode) {
  const other = mode === "assigned" ? "Remaining" : "Assigned";
  const name = mode === "assigned" ? "Assigned" : "Remaining";
  return `<button type="button" class="tp-box-switch" data-action="hours-box" title="Show ${other} Hours" aria-label="${name} hours, switch to ${other} hours">${name} Hours <span aria-hidden="true">&#8644;</span></button>`;
}

// Hours left: assigned minus logged, below 0 when someone is over.
function remainingHours(assigned, logged) {
  return Math.round((assigned - logged) * 100) / 100;
}

// Assigned hours from a remaining-hours box: logged + typed. Someone over
// shows below 0 (like -4); leaving that as it is keeps their assigned hours,
// and a number below 0 is only allowed when it adds hours (-4 to -3).
// null when the box is empty or not an allowed number.
function typedAssigned(input, logged) {
  const value = Number(input.value);
  if (input.value === "" || isNaN(value)) return null;
  if (boxMode() === "assigned") return value < 0 ? null : value;
  const assignment = assignments.find((a) => a.id === input.dataset.id);
  const current = assignment ? assignedHours(assignment) : 0;
  if (value === remainingHours(current, logged)) return current;
  if (value < 0 && value < remainingHours(current, logged)) return null;
  return Math.round((logged + value) * 100) / 100;
}

// The - and + buttons: one hour less or more assigned. Less stops at the
// hours already logged (Remaining 0).
function stepHours(btn) {
  const input = btn.parentElement.querySelector(".assignHours");
  if (!input) return;
  const logged = rowLogged(input);
  const assignment = assignments.find((a) => a.id === input.dataset.id);
  let current = typedAssigned(input, logged);
  if (current == null) current = assignment ? assignedHours(assignment) : 0;
  const dir = Number(btn.dataset.dir);
  if (dir < 0 && current <= logged) return;
  let next = Math.round((current + dir) * 100) / 100;
  if (dir < 0) next = Math.max(logged, next);
  input.value = boxMode() === "assigned" ? next : remainingHours(next, logged);
  liveUpdateTask(input.closest("tr.task-detail"));
  scheduleSave(input);
}

function rowLogged(input) {
  return Number(input.closest(".tp-row")?.dataset.logged || 0);
}

function scheduleSave(input) {
  clearTimeout(saveTimers[input.dataset.id]);
  saveTimers[input.dataset.id] = setTimeout(() => saveHours(input), SAVE_DELAY_MS);
}

async function saveHours(input) {
  clearTimeout(saveTimers[input.dataset.id]);
  delete saveTimers[input.dataset.id];
  const assignment = assignments.find((a) => a.id === input.dataset.id);
  if (!assignment) return;
  const hours = typedAssigned(input, rowLogged(input));
  if (hours == null) return; // fixed on blur
  if (assignment.hours != null && Math.abs(Number(assignment.hours) - hours) < 0.001) return;
  try {
    await Assignments.update(assignment.id, { hours });
    const tick = input.parentElement.querySelector(".saved-tick");
    if (tick) {
      tick.textContent = "Saved";
      tick.classList.add("show");
      setTimeout(() => tick.classList.remove("show"), 1200);
    }
  } catch (err) {
    showToast("Error: " + err.message);
  }
  if (renderDeferred) setTimeout(() => { if (renderDeferred) renderBudget(); }, 0);
}

// Finish any hours edit in progress (saving it) before the table redraws.
function finishEditing() {
  const el = document.activeElement;
  if (budgetTbody.contains(el) && el.matches(".assignHours")) {
    if (saveTimers[el.dataset.id]) saveHours(el);
    el.blur();
  }
}

budgetTbody.addEventListener("input", (e) => {
  if (!e.target.classList.contains("assignHours")) return;
  liveUpdateTask(e.target.closest("tr.task-detail"));
  scheduleSave(e.target);
});

budgetTbody.addEventListener("keydown", (e) => {
  if (e.key !== "Enter") return;
  if (e.target.classList.contains("assignHours")) e.target.blur();
});

budgetTbody.addEventListener("focusout", (e) => {
  if (e.target.classList.contains("assignHours")) {
    // Leaving the box saves right away; an invalid entry snaps back.
    const assignment = assignments.find((a) => a.id === e.target.dataset.id);
    if (assignment && typedAssigned(e.target, rowLogged(e.target)) == null) {
      const assigned = assignedHours(assignment);
      e.target.value = boxMode() === "assigned" ? Math.round(assigned * 100) / 100 : remainingHours(assigned, rowLogged(e.target));
      liveUpdateTask(e.target.closest("tr.task-detail"));
    }
    if (saveTimers[e.target.dataset.id]) saveHours(e.target);
  }
  // Catch up on any re-render skipped while editing.
  setTimeout(() => { if (renderDeferred) renderBudget(); }, 0);
});

async function handleAssignAction(btn) {
  const { action, id } = btn.dataset;
  finishEditing();
  if (action === "open-add") {
    addingTaskId = btn.dataset.taskId;
    justAdded = [];
    renderBudget();
  }
  if (action === "cancel-add") {
    // Done: start on the first new person's hours.
    addingTaskId = null;
    focusPersonId = justAdded[0] || null;
    justAdded = [];
    renderBudget();
  }
  if (action === "remove-assignment") {
    const a = assignments.find((x) => x.id === id);
    const name = a ? people.find((p) => p.id === a.personId)?.name : null;
    if (!(await confirmDialog("", { title: `Remove ${name || "this person"} from this task?`, confirmText: "Remove", danger: true }))) return;
    try { await Assignments.remove(id); } catch (err) { showToast("Error: " + err.message); }
  }
  if (action === "add-assignment") {
    const { personId, taskId, projectId } = btn.dataset;
    if (assignments.some((x) => x.taskId === taskId && x.personId === personId)) return;
    // The chips stay open so several people can be added in a row.
    justAdded.push(personId);
    try {
      await Assignments.add({ projectId, taskId, personId, hours: 0 });
      const task = tasks.find((t) => t.id === taskId);
      const project = projects.find((p) => p.id === projectId);
      notify({
        to: personId, by: sessionPersonId, projectId, link: "timesheet.html",
        text: `${currentPerson()?.name || "Someone"} added you to ${task?.name || "a task"} on ${project ? projectShortName(project) : "a project"}`,
      });
    } catch (err) {
      justAdded = justAdded.filter((x) => x !== personId);
      showToast("Error: " + err.message);
    }
  }
}

budgetTbody.addEventListener("click", async (e) => {
  const chip = e.target.closest("[data-jump-task]");
  if (chip) {
    flashScheduleRows(`.sched-item[data-task-id="${chip.dataset.jumpTask}"]`);
    return;
  }
  const btn = e.target.closest("button[data-action]");
  if (btn) {
    if (btn.dataset.action === "hours-step") {
      stepHours(btn);
    } else if (btn.dataset.action === "hours-box") {
      finishEditing();
      localStorage.setItem(BOX_MODE_KEY, boxMode() === "assigned" ? "remaining" : "assigned");
      renderBudget();
    } else if (["open-add", "cancel-add", "remove-assignment", "add-assignment"].includes(btn.dataset.action)) {
      await handleAssignAction(btn);
    } else if (btn.dataset.action === "add-expense") {
      await handleExpenseAction(btn);
    } else if (["close-task", "reopen-task"].includes(btn.dataset.action)) {
      const closed = btn.dataset.action === "close-task";
      try {
        await Tasks.update(btn.dataset.taskId, { closed });
        showToast(closed ? "Task closed. Its hours are kept." : "Task reopened.");
      } catch (err) {
        showToast("Error: " + err.message);
      }
    } else {
      await handleItemAction(btn);
    }
    return;
  }
  const row = e.target.closest("tr.task-row");
  if (!row) return;
  finishEditing();
  const taskId = row.dataset.taskRow;
  expandedTaskId = expandedTaskId === taskId ? null : taskId;
  addingTaskId = null;
  renderBudget();
});

// ---------- Admin tools: edit tasks & budgets ----------
const projectEditor = createProjectEditor({
  getData: () => ({ people, projects, tasks, assignments, dueDates, timeEntries, invoices, expenses }),
  onSaved: () => renderAll(),
});

editProjectBtn.addEventListener("click", () => projectEditor.open(projects.find((p) => p.id === selectedProjectId)));
editTimelineBtn.addEventListener("click", () => openTimelineModal(selectedProjectId));

// ---------- Timeline for the selected project ----------
// The whole project fitted to the card's width, no scrolling.
const GANTT_LABEL_W = { wide: 212, narrow: 116 }; // label column + gap, as in style.css

function monthStart(iso, add = 0) {
  const d = new Date(iso + "T00:00:00");
  return toISODate(new Date(d.getFullYear(), d.getMonth() + add, 1));
}

function renderGantt() {
  const project = projects.find((p) => p.id === selectedProjectId);
  editTimelineBtn.style.display = canEditProject(project) ? "" : "none";
  if (!project) {
    ganttChart.innerHTML = "";
    return;
  }

  // Same order as Tasks & Budget.
  const projectTasks = selectedProjectTasks();
  const scheduledTasks = projectTasks.filter((t) => t.startDate && t.endDate);
  const projectDueDates = dueDates.filter((d) => d.dueDate && d.projectId === project.id);

  if (scheduledTasks.length === 0 && projectDueDates.length === 0) {
    ganttChart.innerHTML = "";
    ganttEmpty.style.display = "block";
    ganttEmpty.innerHTML = canEditProject(project)
      ? `No task dates yet. <a href="#" data-edit-timeline="${project.id}">Set task dates</a>`
      : "No task dates yet.";
    return;
  }
  ganttEmpty.style.display = "none";

  const today = todayISO();
  const dates = [...scheduledTasks.flatMap((t) => [t.startDate, t.endDate]), ...projectDueDates.map((d) => d.dueDate), today].sort();
  const rangeStart = toISODate(addDays(dates[0] + "T00:00:00", -4));
  const rangeEnd = toISODate(addDays(dates[dates.length - 1] + "T00:00:00", 10));
  const width = ganttChart.clientWidth || 800;
  const trackW = width - (width < 520 ? GANTT_LABEL_W.narrow : GANTT_LABEL_W.wide);
  const totalDays = Math.max(1, daysBetween(rangeStart, rangeEnd));
  const pct = (iso) => (daysBetween(rangeStart, iso) / totalDays) * 100;

  // A line every month; labels every month, or every 2/3/6/12 when they'd
  // crowd. The first label and each January carry the year.
  const monthPx = (trackW * 30.4) / totalDays;
  const every = [1, 2, 3, 6, 12].find((n) => n * monthPx >= 56) || 12;
  const ticks = [];
  for (let m = monthStart(rangeStart, rangeStart.endsWith("-01") ? 0 : 1); m < rangeEnd; m = monthStart(m, 1)) {
    const d = new Date(m + "T00:00:00");
    let label = "";
    if (d.getMonth() % every === 0) {
      label = d.toLocaleDateString("en-US", { month: "short" });
      if (d.getMonth() === 0 || !ticks.some((t) => t.label)) label += " \u2019" + String(d.getFullYear()).slice(2);
    }
    ticks.push({ x: pct(m), label });
  }

  const dotHtml = (d) => {
    const sub = isSubtask(d);
    const hollow = sub ? d.completed : d.dueDate < today;
    return `<button type="button" class="gantt-dot ${sub ? "gantt-dot-assignment" : "gantt-dot-event"} ${hollow ? "gantt-dot-hollow" : ""}"
      style="left:${pct(d.dueDate)}%;" data-dot-id="${d.id}" title="${esc(d.title)} · ${formatDate(d.dueDate)}" aria-label="${esc(d.title)}"></button>`;
  };
  const barHtml = (t) => {
    if (!t.startDate || !t.endDate) return "";
    const left = pct(t.startDate);
    return `<div class="gantt-bar" style="left:${left}%; width:max(4px, ${pct(t.endDate) - left}%);"
      title="${esc(t.name)} · ${formatDate(t.startDate)} – ${formatDate(t.endDate)}"></div>`;
  };

  const row = (label, track, cls = "") => `<div class="gantt-row ${cls}"><div class="gantt-label-col">${label}</div><div class="gantt-track">${track}</div></div>`;
  const projectLabel = canEditProject(project)
    ? `<span class="gantt-project-clickable" data-edit-timeline="${project.id}" title="Edit task dates">Whole project</span>`
    : "Whole project";
  const projectDots = projectDueDates.filter((d) => !d.taskId).map(dotHtml).join("");

  ganttChart.innerHTML = `<div class="gantt-inner">
    <div class="gantt-grid">
      ${ticks.map((t) => `<div class="gantt-month-line" style="left:${t.x}%;"></div>`).join("")}
      <div class="gantt-today-line" style="left:${pct(today)}%;"><span>Today</span></div>
    </div>
    ${row("", ticks.map((t) => (t.label ? `<div class="gantt-tick" style="left:${t.x}%;">${t.label}</div>` : "")).join(""), "gantt-header-row")}
    ${projectDots ? row(projectLabel, projectDots, "gantt-project-row") : ""}
    ${projectTasks.map((t) => row(`<span title="${esc(t.name)}">${esc(t.name)}</span>`, barHtml(t) + projectDueDates.filter((d) => d.taskId === t.id).map(dotHtml).join(""))).join("")}
  </div>`;
}

window.addEventListener("resize", renderGantt);

ganttEmpty.addEventListener("click", (e) => {
  const link = e.target.closest("[data-edit-timeline]");
  if (!link) return;
  e.preventDefault();
  openTimelineModal(link.dataset.editTimeline);
});

// A dot points at its row in the list below (showing completed ones if
// it's one of those).
ganttChart.addEventListener("click", (e) => {
  const projectLabel = e.target.closest("[data-edit-timeline]");
  if (projectLabel) {
    openTimelineModal(projectLabel.dataset.editTimeline);
    return;
  }
  const dot = e.target.closest(".gantt-dot");
  if (!dot) return;
  const selector = `.sched-item[data-item-id="${dot.dataset.dotId}"]`;
  if (!flashScheduleRows(selector) && !showCompleted) {
    showCompleted = true;
    renderSchedule();
    flashScheduleRows(selector);
  }
});

// Hovering a row in the list lights up its dot.
schedList.addEventListener("mouseover", (e) => {
  const item = e.target.closest(".sched-item");
  ganttChart.querySelectorAll(".gantt-dot.hot").forEach((el) => el.classList.remove("hot"));
  if (item) ganttChart.querySelector(`.gantt-dot[data-dot-id="${item.dataset.itemId}"]`)?.classList.add("hot");
});
schedList.addEventListener("mouseleave", () => {
  ganttChart.querySelectorAll(".gantt-dot.hot").forEach((el) => el.classList.remove("hot"));
});

schedList.addEventListener("click", async (e) => {
  const btn = e.target.closest("button[data-action]");
  if (btn) await handleItemAction(btn);
});

async function handleItemAction(btn) {
  const { action, id } = btn.dataset;
  if (action === "quick-assign") {
    itemEditor.open(null, { mode: "subtask", projectId: selectedProjectId, personId: btn.dataset.personId || null, taskId: btn.dataset.taskId || null });
    return;
  }
  if (action === "complete-duedate") return setItemCompleted(id, true);
  if (action === "reopen-duedate") return setItemCompleted(id, false);
  await handleDueDateAction(action, id);
}

async function handleDueDateAction(action, id) {
  const d = dueDates.find((dd) => dd.id === id);
  if (!d || !canManage(d)) return;
  if (action === "edit-duedate") itemEditor.open(d);
  if (action === "delete-duedate") await deleteItem(d);
}

// ---------- Subtask / event editor (shared with the Dashboard) ----------
const itemEditor = createItemEditor({
  getData: () => ({ people, tasks, projects, assignments }),
  sessionPersonId,
  // Your projects, plus the open one if it is one of the others.
  projectChoices: () => {
    const mine = myProjects();
    const open = projects.find((p) => p.id === selectedProjectId);
    return open && !mine.includes(open) ? [...mine, open] : mine;
  },
  canManage,
});

document.getElementById("openAddEvent").addEventListener("click", () =>
  itemEditor.open(null, { mode: "event", projectId: selectedProjectId }));
document.getElementById("openAddSubtask").addEventListener("click", () =>
  itemEditor.open(null, { mode: "subtask", projectId: selectedProjectId }));

const toggleCompletedBtn = document.getElementById("toggleCompletedBtn");
toggleCompletedBtn.addEventListener("click", () => {
  showCompleted = !showCompleted;
  renderSchedule();
});

// ---------- Timeline (task dates) edit modal ----------
// One row per task, in the same order as Tasks & Budget.
function openTimelineModal(projectId) {
  const project = projects.find((p) => p.id === projectId);
  const projectTasks = tasks.filter((t) => t.projectId === projectId)
    .sort((a, b) => (!!a.closed - !!b.closed) || a.name.localeCompare(b.name, undefined, { numeric: true }));

  document.getElementById("timelineModalName").textContent = project ? project.name : "";
  timelineModalRows.innerHTML = projectTasks.length ? `
    <div class="tl-table">
      <div class="tl-head"><span>Task</span><span>Start</span><span>End</span><span class="tl-len">Length</span></div>
      ${projectTasks.map((t) => `
        <div class="tl-row" data-task-id="${t.id}">
          <span class="tl-name" title="${esc(t.name)}">${esc(t.name)}</span>
          <input type="date" class="timelineStart" aria-label="Start" value="${t.startDate || ""}" />
          <input type="date" class="timelineEnd" aria-label="End" value="${t.endDate || ""}" />
          <span class="tl-len"></span>
        </div>`).join("")}
    </div>` : `<div class="empty">This project has no tasks yet.</div>`;
  timelineModalRows.querySelectorAll(".tl-row").forEach(updateTimelineRow);
  updateTimelineSave();

  timelineModal.style.display = "flex";
  timelineOpened = formState(timelineModal);
}
let timelineOpened = "";

// Length in days or weeks; an end before its start turns the row red.
function updateTimelineRow(row) {
  const start = row.querySelector(".timelineStart").value;
  const end = row.querySelector(".timelineEnd").value;
  const days = start && end ? daysBetween(start, end) + 1 : null;
  row.classList.toggle("tl-bad", days !== null && days < 1);
  row.querySelector(".tl-len").textContent = days === null ? "" : days < 1 ? "End is before start"
    : days < 14 ? `${days} day${days === 1 ? "" : "s"}` : `${Math.round(days / 7)} wk`;
}

function updateTimelineSave() {
  document.getElementById("modalSaveTimeline").disabled = !!timelineModalRows.querySelector(".tl-bad");
}

timelineModalRows.addEventListener("input", (e) => {
  const row = e.target.closest(".tl-row");
  if (!row) return;
  updateTimelineRow(row);
  updateTimelineSave();
});

function closeTimelineModal() {
  timelineModal.style.display = "none";
  timelineOpened = "";
}
// Cancel, × or the backdrop: ask first if a date was changed.
const tryCloseTimeline = () => closeUnlessChanged(timelineModal, timelineOpened, closeTimelineModal, "Your date changes");

document.getElementById("modalCancelTimeline").addEventListener("click", tryCloseTimeline);
document.getElementById("modalCloseTimeline").addEventListener("click", tryCloseTimeline);
closeOnBackdropClick(timelineModal, tryCloseTimeline);

document.getElementById("modalSaveTimeline").addEventListener("click", async () => {
  const rows = [...timelineModalRows.querySelectorAll("[data-task-id]")];
  if (timelineModalRows.querySelector(".tl-bad")) return;
  try {
    for (const row of rows) {
      const taskId = row.dataset.taskId;
      const startDate = row.querySelector(".timelineStart").value || null;
      const endDate = row.querySelector(".timelineEnd").value || null;
      const task = tasks.find((t) => t.id === taskId);
      if (task && (task.startDate !== startDate || task.endDate !== endDate)) {
        await Tasks.update(taskId, { startDate, endDate });
      }
    }
    showToast("Timeline updated.");
    closeTimelineModal();
  } catch (err) {
    showToast("Error: " + err.message);
  }
});

// A slim copy of the project header stays at the top while scrolling.
compactHeader({
  head: projectHead,
  build: () => projectHead.hidden || !projectHeadName.textContent ? null : {
    color: projectHead.style.getPropertyValue("--c"),
    name: projectHeadName.textContent,
    stats: [...projectStats.querySelectorAll(".project-stat-row > div")].map((d) => d.innerHTML),
    edit: editInfoBtn.hidden ? "" : editInfoBtn.textContent,
  },
  onEdit: () => { editInfoBtn.click(); window.scrollTo({ top: 0, behavior: "smooth" }); },
});
