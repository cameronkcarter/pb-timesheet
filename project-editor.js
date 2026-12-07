// Edit Tasks & Budgets (admins and the project's PM, on the Projects tab; it
// opens on its own right after Create Project): one table with a row per task
// (budget, start, end) and a column per person for their assigned hours, plus
// the expenses budget and subconsultants. Markup lives in
// projects.html (#projectModal). A project's details are in Setup, which also
// adds and removes projects (removeProject below).
import { Projects, Tasks, Assignments, TimeEntries, DueDates, Expenses, removeMany } from "./db.js";
import { formatCurrency, showToast, closeOnBackdropClick, esc, alertDialog, confirmDialog, formState, closeUnlessChanged, projectShortName } from "./util.js";
import { billedAmount } from "./rates.js";
import { notify } from "./notifications.js";
import { getSessionPersonId } from "./session.js";
import { sheetSyncEnabled, buildBudgets, postToSheet } from "./sheets.js";

// Keep the Google Sheet's Task Budgets tab current. Best-effort: if it
// fails, the next invoice sync rewrites budgets anyway.
export function syncBudgetsToSheet({ tasks, projects }) {
  if (!sheetSyncEnabled()) return;
  postToSheet({ budgets: buildBudgets({ tasks, projects }) })
    .catch((err) => console.warn("Sheet budget sync failed:", err));
}

// A project with anything logged, spent or invoiced on it is archived, not
// deleted (hasHistory): it leaves the everyday lists and keeps everything.
// Only a project with none of that can be deleted, with its tasks,
// assignments and subtasks, in one batched write.
export function hasHistory(projectId, { timeEntries, expenses, invoices }) {
  return timeEntries.some((e) => e.projectId === projectId)
    || expenses.some((e) => e.projectId === projectId)
    || invoices.some((i) => i.projectId === projectId);
}

export async function archiveProject(project, archive = true) {
  if (archive && !(await confirmDialog("It leaves the Timesheet, Dashboard and project lists. Its hours, expenses and invoices are kept.",
    { title: `Archive "${project.name}"?`, confirmText: "Archive Project" }))) return false;
  try {
    await Projects.update(project.id, { closed: archive });
    showToast(archive ? `"${project.name}" archived.` : `"${project.name}" restored.`, {
      action: "Undo",
      onAction: () => Projects.update(project.id, { closed: !archive }).catch((err) => showToast("Error: " + err.message)),
    });
    return true;
  } catch (err) {
    showToast("Error: " + err.message);
    return false;
  }
}

export async function removeProject(projectId, { projects, tasks, assignments, dueDates, timeEntries, invoices, expenses }) {
  const project = projects.find((p) => p.id === projectId);
  if (!project) return false;
  if (hasHistory(projectId, { timeEntries, expenses, invoices })) return archiveProject(project);
  const projectTasks = tasks.filter((t) => t.projectId === projectId);
  const projectAssignments = assignments.filter((a) => a.projectId === projectId);
  const projectDueDates = dueDates.filter((d) => d.projectId === projectId);
  const counts = [
    [projectTasks.length, "task"], [projectDueDates.length, "subtask/event"],
  ].filter(([n]) => n > 0).map(([n, label]) => `${n} ${label}${n === 1 ? "" : "s"}`);
  const detail = counts.length ? `This also deletes its ${counts.join(" and ")}. ` : "";
  if (!(await confirmDialog(`${detail}This can't be undone.`, { title: `Delete "${project.name}"?`, confirmText: "Delete Project", danger: true }))) return false;

  try {
    await removeMany([
      ...projectDueDates.map((d) => ["dueDates", d.id]),
      ...projectAssignments.map((a) => ["assignments", a.id]),
      ...projectTasks.map((t) => ["tasks", t.id]),
      ["projects", projectId],
    ]);
    showToast(`"${project.name}" deleted.`);
    syncBudgetsToSheet({ tasks: tasks.filter((t) => t.projectId !== projectId), projects: projects.filter((p) => p.id !== projectId) });
    return true;
  } catch (err) {
    showToast("Error: " + err.message);
    return false;
  }
}

export function createProjectEditor({ getData, onSaved }) {
  const $ = (id) => document.getElementById(id);
  const projectModal = $("projectModal");
  const modalTaskRows = $("modalTaskRows");
  const modalTaskHead = $("modalTaskHead");
  const modalTaskTotal = $("modalTaskTotal");
  const expenseFields = $("modalExpenseFields");
  const expenseBudget = $("modalExpenseBudget");
  const subRows = $("modalSubRows");
  const subTotal = $("modalSubTotal");

  let editing = null; // the project
  let pendingTaskDeletions = new Set();
  let columns = [];    // personIds with an assigned-hours column
  const taskGrid = $("modalTaskGrid");
  const addStaff = $("modalAddStaff");
  const gridError = $("modalTaskError");
  const internal = () => !!editing?.internal;

  // Numbered tasks ("Task 1: …"): on by default for client projects, off for
  // internal ones (e.g. RFPs), until it's set by hand. The "Task N:" prefix
  // is in front of each name and added to the name when saved. Each number
  // can be changed, to skip ones that aren't ours (a sub on tasks 1, 3, 4, 5):
  // a new row takes the next number, and changing one moves the rows after
  // it up so the numbers stay in order. Removing a row leaves the gap.
  const numberTasksBox = $("modalNumberTasks");
  const TASK_NUM_RE = /^Task\s*(\d+)\s*[:.\-–]?\s*/i;
  const stripTaskNumber = (name) => name.replace(TASK_NUM_RE, "");
  const taskNumberOf = (name) => Number((name || "").match(TASK_NUM_RE)?.[1]) || null;
  const numInputs = () => [...modalTaskRows.querySelectorAll(".task-num-input")];
  function setNumbered(on) {
    numberTasksBox.checked = on;
    modalTaskRows.classList.toggle("numbered", on);
    fillTaskNumbers();
  }
  // Blank numbers (new rows) take the one after the row above.
  function fillTaskNumbers() {
    let prev = 0;
    for (const input of numInputs()) {
      if (!(Number(input.value) > 0)) input.value = prev + 1;
      prev = Number(input.value);
    }
  }
  // After a number changes, rows below that would be out of order move up.
  function cascadeTaskNumbers(from) {
    const inputs = numInputs();
    let prev = Number(from.value) || 1;
    from.value = prev;
    for (const input of inputs.slice(inputs.indexOf(from) + 1)) {
      if (Number(input.value) <= prev) input.value = prev + 1;
      prev = Number(input.value);
    }
  }
  numberTasksBox.addEventListener("change", () => setNumbered(numberTasksBox.checked));

  function updateTaskTotal() {
    const rows = [...modalTaskRows.querySelectorAll(".modal-task-row")];
    if (internal()) {
      modalTaskTotal.textContent = rows.length ? `${rows.length} ${rows.length === 1 ? "task" : "tasks"}` : "";
      return;
    }
    const total = rows.reduce((s, r) => s + (Number(r.querySelector(".modalTaskBudget").value) || 0), 0);
    modalTaskTotal.textContent = `${formatCurrency(total)} total budget`;
  }

  function taskRowHtml(taskId, name, budget, startDate, endDate) {
    return `<div class="modal-task-row task-edit-grid" data-task-id="${taskId || ""}">
      <div class="task-name-cell"><label class="task-num">Task <input type="number" class="task-num-input" min="1" step="1"
        value="${taskNumberOf(name) || ""}" aria-label="Task number" />:</label><input type="text" class="modalTaskName" placeholder="Task name" value="${esc(stripTaskNumber(name || ""))}" /></div>
      <div class="money-input col-budget"><span>$</span><input type="number" class="modalTaskBudget" placeholder="0" min="0" step="0.01" value="${budget || ""}" /></div>
      <input type="date" class="modalTaskStart" value="${startDate || ""}" title="Start (optional)" />
      <input type="date" class="modalTaskEnd" value="${endDate || ""}" title="End (optional)" />
      ${columns.map((pid) => hoursCellHtml(taskId, pid)).join("")}
      <button type="button" class="icon-btn removeTaskRow" title="Remove task" aria-label="Remove task">&times;</button>
    </div>`;
  }

  // ---- Assigned hours: a column per person ----
  const personName = (pid) => getData().people.find((p) => p.id === pid)?.name || "";
  const assignmentFor = (taskId, pid) => taskId && getData().assignments.find((a) => a.taskId === taskId && a.personId === pid);
  function hoursCellHtml(taskId, pid) {
    const a = assignmentFor(taskId, pid);
    const value = a ? Math.round(Number(a.hours || 0) * 100) / 100 : "";
    return `<input type="number" class="assign-hrs" data-person-id="${pid}" min="0" step="0.5" value="${value}"
      aria-label="${esc(personName(pid))}, assigned hours" />`;
  }
  function renderGridShape() {
    const n = internal() ? 0 : columns.length;
    const base = internal() ? ["minmax(200px, 1fr)", "128px", "128px"] : ["minmax(200px, 1fr)", "100px", "128px", "128px"];
    taskGrid.style.setProperty("--task-cols", [...base, ...columns.slice(0, n).map(() => "64px"), "30px"].join(" "));
    projectModal.querySelector(".sheet-modal").classList.toggle("sheet-wide", n > 0);
    modalTaskHead.innerHTML = `<span>Task</span><span class="col-budget">Budget</span><span>Start</span><span>End</span>${
      columns.slice(0, n).map((pid) => `<span class="col-person" title="${esc(personName(pid))}">${esc(personName(pid).split(" ")[0])}</span>`).join("")}<span></span>`;
    const { people } = getData();
    const left = internal() ? [] : people.filter((p) => !p.inactive && !columns.includes(p.id))
      .sort((a, b) => a.name.localeCompare(b.name));
    addStaff.hidden = !left.length;
    addStaff.innerHTML = `<option value="">+ Add Staff</option>${left.map((p) => `<option value="${p.id}">${esc(p.name)}</option>`).join("")}`;
  }
  addStaff.addEventListener("change", () => {
    const pid = addStaff.value;
    if (!pid || columns.includes(pid)) return;
    columns.push(pid);
    for (const row of modalTaskRows.querySelectorAll(".modal-task-row")) {
      row.querySelector(".removeTaskRow").insertAdjacentHTML("beforebegin", hoursCellHtml(row.dataset.taskId, pid));
    }
    renderGridShape();
    modalTaskRows.querySelector(`.assign-hrs[data-person-id="${pid}"]`)?.focus();
  });

  function subRowHtml(sub = {}) {
    return `<div class="sub-row" data-sub-id="${sub.id || ""}">
      <input type="text" class="subName" placeholder="Subconsultant name" value="${esc(sub.name || "")}" />
      <div class="money-input"><span>$</span><input type="number" class="subBudget" placeholder="Budget" min="0" step="0.01" value="${sub.budget || ""}" /></div>
      <button type="button" class="icon-btn removeSubRow" title="Remove subconsultant" aria-label="Remove">&times;</button>
    </div>`;
  }

  function updateSubTotal() {
    const total = [...subRows.querySelectorAll(".subBudget")].reduce((t, i) => t + (Number(i.value) || 0), 0);
    subTotal.textContent = total ? `${formatCurrency(total)} total` : "";
  }

  function open(project) {
    const { tasks } = getData();
    editing = project;
    pendingTaskDeletions = new Set();
    const { people, assignments } = getData();
    const onProject = new Set(assignments.filter((a) => a.projectId === project.id).map((a) => a.personId));
    // A new project starts with its PM's column.
    if (!onProject.size && project.pmPersonId) onProject.add(project.pmPersonId);
    columns = internal() ? [] : people.filter((p) => onProject.has(p.id))
      .sort((a, b) => a.name.localeCompare(b.name)).map((p) => p.id);
    clearErrors();
    $("projectModalName").textContent = project.name;
    const projectTasks = tasks.filter((t) => t.projectId === project.id)
      .sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }));
    modalTaskRows.innerHTML = projectTasks.length
      ? projectTasks.map((t) => taskRowHtml(t.id, t.name, t.budget, t.startDate, t.endDate)).join("")
      : taskRowHtml();
    modalTaskRows.classList.toggle("internal", internal());
    modalTaskHead.classList.toggle("internal", internal());
    renderGridShape();
    expenseFields.style.display = internal() ? "none" : "";
    expenseBudget.value = project.expenseBudget || "";
    subRows.innerHTML = (project.subconsultants || []).map(subRowHtml).join("");
    updateSubTotal();
    setNumbered(project.numberTasks !== undefined ? project.numberTasks : !internal());
    updateTaskTotal();
    projectModal.style.display = "flex";
    openedState = formState(projectModal);
  }

  let openedState = "";
  function close() {
    projectModal.style.display = "none";
    openedState = "";
  }
  // Cancel, × or the backdrop: ask first if something was changed.
  const tryClose = () => closeUnlessChanged(projectModal, openedState, close, "Your changes to the tasks and budgets");

  $("modalAddSubRow").addEventListener("click", () => {
    subRows.insertAdjacentHTML("beforeend", subRowHtml());
    subRows.lastElementChild.querySelector(".subName").focus();
  });
  subRows.addEventListener("input", (e) => { if (e.target.classList.contains("subBudget")) updateSubTotal(); });
  subRows.addEventListener("click", (e) => {
    const btn = e.target.closest(".removeSubRow");
    if (!btn) return;
    const row = btn.closest(".sub-row");
    const id = row.dataset.subId;
    // Recorded invoices from a subconsultant are part of the invoice history.
    if (id && (getData().expenses || []).some((x) => x.subId === id)) {
      alertDialog("This subconsultant already has invoices recorded.", "Can't remove");
      return;
    }
    row.remove();
    updateSubTotal();
  });

  $("modalAddTaskRow").addEventListener("click", () => {
    modalTaskRows.insertAdjacentHTML("beforeend", taskRowHtml());
    fillTaskNumbers();
    modalTaskRows.lastElementChild.querySelector(".modalTaskName").focus();
    updateTaskTotal();
  });
  modalTaskRows.addEventListener("input", (e) => {
    if (e.target.classList.contains("modalTaskBudget")) updateTaskTotal();
  });
  modalTaskRows.addEventListener("change", (e) => {
    if (e.target.classList.contains("task-num-input")) cascadeTaskNumbers(e.target);
  });
  modalTaskRows.addEventListener("click", async (e) => {
    const btn = e.target.closest(".removeTaskRow");
    if (!btn) return;
    const { assignments, dueDates, timeEntries } = getData();
    const row = btn.closest(".modal-task-row");
    const taskId = row.dataset.taskId;
    if (taskId) {
      // Hours logged on a task are part of the timesheet/invoice history.
      if (timeEntries.some((e) => e.taskId === taskId)) {
        alertDialog("It has hours logged; removing it would break the timesheet and invoice history.", "Can't remove this task");
        return;
      }
      const linked = assignments.filter((a) => a.taskId === taskId).length + dueDates.filter((d) => d.taskId === taskId).length;
      if (linked && !(await confirmDialog(`Its ${linked} assignment${linked === 1 ? "" : "s"} and subtask${linked === 1 ? "" : "s"} will be removed too when you save.`, { title: "Remove this task?", confirmText: "Remove", danger: true }))) return;
      pendingTaskDeletions.add(taskId);
    }
    row.remove();
    updateTaskTotal();
  });
  $("modalCancelProject").addEventListener("click", tryClose);
  $("modalCloseProject").addEventListener("click", tryClose);
  closeOnBackdropClick(projectModal, tryClose);

  function clearErrors() {
    gridError.hidden = true;
    gridError.textContent = "";
    modalTaskRows.querySelectorAll("[aria-invalid]").forEach((el) => el.removeAttribute("aria-invalid"));
  }
  modalTaskRows.addEventListener("input", (e) => {
    if (e.target.getAttribute("aria-invalid")) clearErrors();
  });
  // One rule set for every task: end not before start, no negative hours,
  // and a budget no lower than what's already been invoiced on the task.
  function firstProblem() {
    const { timeEntries, projects, people } = getData();
    for (const row of modalTaskRows.querySelectorAll(".modal-task-row")) {
      const bare = row.querySelector(".modalTaskName").value.trim();
      if (!bare) continue;
      const name = numberTasksBox.checked ? `Task ${row.querySelector(".task-num-input").value}: ${bare}` : bare;
      const start = row.querySelector(".modalTaskStart");
      const end = row.querySelector(".modalTaskEnd");
      if (start.value && end.value && end.value < start.value) return { els: [start, end], text: `${name}: the end date is before the start date.` };
      const bad = [...row.querySelectorAll(".assign-hrs")].find((i) => i.value !== "" && !(Number(i.value) >= 0));
      if (bad) return { els: [bad], text: `${name}: assigned hours can't be negative.` };
      const taskId = row.dataset.taskId;
      if (!internal() && taskId) {
        const budget = row.querySelector(".modalTaskBudget");
        const invoiced = billedAmount(timeEntries.filter((e) => e.taskId === taskId && e.invoiced), { projects, people });
        if ((Number(budget.value) || 0) + 0.005 < invoiced) {
          return { els: [budget], text: `${name}: ${formatCurrency(invoiced)} is already invoiced, so the budget can't be less.` };
        }
      }
    }
    return null;
  }

  // Assigned hours: a number adds or changes the person on the task; a blank
  // takes them off (kept at 0 hours if they've logged time on it).
  async function saveHours(row, taskId, added) {
    const { assignments, timeEntries } = getData();
    for (const input of row.querySelectorAll(".assign-hrs")) {
      const pid = input.dataset.personId;
      const a = assignments.find((x) => x.taskId === taskId && x.personId === pid);
      const blank = input.value.trim() === "";
      const hours = blank ? 0 : Number(input.value);
      if (!a) {
        if (blank) continue;
        await Assignments.add({ projectId: editing.id, taskId, personId: pid, hours });
        added.add(pid);
      } else if (blank && !timeEntries.some((e) => e.taskId === taskId && e.personId === pid)) {
        await Assignments.remove(a.id);
      } else if (Math.abs(Number(a.hours || 0) - hours) > 0.001) {
        await Assignments.update(a.id, { hours });
      }
    }
  }

  $("modalSaveProject").addEventListener("click", async () => {
    const { assignments, dueDates } = getData();
    const projectId = editing.id;
    clearErrors();
    const problem = firstProblem();
    if (problem) {
      problem.els.forEach((el) => el.setAttribute("aria-invalid", "true"));
      gridError.textContent = problem.text;
      gridError.hidden = false;
      problem.els[0].focus();
      return;
    }
    const added = new Set();
    try {
      await Projects.update(projectId, {
        numberTasks: numberTasksBox.checked,
        expenseBudget: internal() ? 0 : Number(expenseBudget.value) || 0,
        subconsultants: internal() ? [] : [...subRows.querySelectorAll(".sub-row")]
          .map((row) => ({
            id: row.dataset.subId || `sub_${Math.random().toString(36).slice(2, 10)}`,
            name: row.querySelector(".subName").value.trim(),
            budget: Number(row.querySelector(".subBudget").value) || 0,
          }))
          .filter((sub) => sub.name),
      });

      const numbered = numberTasksBox.checked;
      if (numbered) fillTaskNumbers();
      for (const row of modalTaskRows.querySelectorAll(".modal-task-row")) {
        const taskId = row.dataset.taskId;
        const bareName = stripTaskNumber(row.querySelector(".modalTaskName").value.trim());
        const num = Number(row.querySelector(".task-num-input").value);
        const taskName = bareName && numbered ? `Task ${num}: ${bareName}` : bareName;
        const taskBudget = internal() ? 0 : Number(row.querySelector(".modalTaskBudget").value) || 0;
        const startDate = row.querySelector(".modalTaskStart").value || null;
        const endDate = row.querySelector(".modalTaskEnd").value || null;
        if (!taskName) continue;
        let id = taskId;
        if (taskId) {
          await Tasks.update(taskId, { name: taskName, budget: taskBudget, startDate, endDate });
        } else {
          id = (await Tasks.add({ projectId, name: taskName, budget: taskBudget, startDate, endDate }))?.id;
        }
        if (id) await saveHours(row, id, added);
      }

      for (const taskId of pendingTaskDeletions) {
        for (const a of assignments.filter((x) => x.taskId === taskId)) await Assignments.remove(a.id);
        for (const d of dueDates.filter((x) => x.taskId === taskId)) await DueDates.remove(d.id);
        await Tasks.remove(taskId);
      }

      const me = getSessionPersonId();
      const myName = getData().people.find((p) => p.id === me)?.name || "Someone";
      for (const pid of added) {
        if (pid === me) continue;
        notify({ to: pid, by: me, projectId, link: "timesheet.html", text: `${myName} added you to ${projectShortName(editing)}` });
      }
      close();
      showToast("Tasks & budgets saved.");
      onSaved(projectId);
      syncBudgetsToSheet(getData());
    } catch (err) {
      showToast("Error: " + err.message);
    }
  });

  return { open };
}
