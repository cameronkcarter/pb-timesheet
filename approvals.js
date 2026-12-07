// Approvals (the Approvals tab, for project managers and admins): hours on
// the projects you manage — or, for admins, on projects with no project
// manager yet ("All Projects" shows every project). Expenses are approved on
// the Expenses tab. Three panels:
//   pending  — hours waiting (Decline, No charge, Approve)
//   approved — hours approved but not invoiced yet (Unapprove)
//   internal — hours on Pursuits (internal projects), which don't need
//              approval, by task so each one's hours add up. Hours on a
//              payable Pursuit do: they're in pending/approved (until
//              paid) like client hours, never billed.
// Each project is a heading with its own table. In the table, a row per
// person (per task when internal) with their totals and Approve, then their
// entries under it with Task (Person when internal) as a column. Click a
// person's row to fold their entries away. Declined entries go back to the person's Timesheet (with the
// reason) and return once they edit them. Invoiced hours aren't shown — void
// the invoice to change them.
//
// "No charge" marks an entry as paid but not charged to the client (see
// isBillable in rates.js). Clicking an entry's hours or note changes it in
// place; "Change task" moves it to another task on the same project.
import { TimeEntries } from "./db.js";
import { esc, personHtml, avatarHtml, fmtHrs, showToast, confirmDialog, showFieldErrors, projectColor, markClass, sortProjects, formatCurrency, entryDate } from "./util.js";
import { assignedHours, isInternal, isBillable, billRateOf } from "./rates.js";
import { notifyEntries, unnotify } from "./notifications.js";

const sumHours = (entries) => entries.reduce((s, e) => s + Number(e.hours || 0), 0);

// Admins and anyone who manages a project see Approvals.
export function canApprove(me, projects) {
  return !!me && (me.isAdmin || projects.some((p) => p.pmPersonId === me.id));
}

const PANELS = {
  pending: { empty: "Nothing waiting for approval." },
  approved: { empty: "No approved hours waiting to be invoiced." },
  internal: { empty: "No internal hours yet." },
};

export function createApprovals({ getData, sessionPersonId }) {
  const panels = Object.fromEntries(Object.keys(PANELS).map((v) => [v, document.querySelector(`.appr-panel[data-view="${v}"]`)]));
  const scope = document.getElementById("approvalScope");
  let showAll = false; // "All Projects" instead of just the ones you manage
  // The panel being drawn or clicked in. Set before each render or click, so
  // the helpers below work on that panel.
  let view = "pending";
  const panelOpen = { pending: true, approved: true, internal: false };
  // Folded person (or task) rows, by "<projectId>|<personId or taskId>".
  const folded = { pending: new Set(), approved: new Set(), internal: new Set() };
  let editing = null; // { id, field: "task" | "hours" | "note" } or { id, mode: "decline" }

  const me = () => getData().people.find((p) => p.id === sessionPersonId);
  const isAdmin = () => !!me()?.isAdmin;
  // Only a project's PM approves and edits its hours. On a
  // project with no PM, admins do. Other projects are view only.
  function manages(projectId) {
    const project = getData().projects.find((p) => p.id === projectId);
    if (!project) return false;
    return project.pmPersonId ? project.pmPersonId === sessionPersonId : isAdmin();
  }
  const byTask = () => view === "internal";

  // Projects whose hours a panel lists.
  function myProjectIds(v = view) {
    const { projects } = getData();
    const all = showAll && isAdmin();
    return new Set(projects
      .filter((p) => v !== "internal" || isInternal(p))
      .filter((p) => all || p.pmPersonId === sessionPersonId || (isAdmin() && !p.pmPersonId))
      .map((p) => p.id));
  }

  // Hours for a panel, in date order.
  function itemsFor(v) {
    const ids = myProjectIds(v);
    const { timeEntries } = getData();
    if (v === "internal") return timeEntries.filter((e) => ids.has(e.projectId)).sort((a, b) => (a.date < b.date ? -1 : 1));
    const { projects } = getData();
    const internalIds = new Set(projects.filter(isInternal).map((p) => p.id));
    // Pursuit hours only on payable Pursuits, until they're paid.
    const payableIds = new Set(projects.filter((p) => isInternal(p) && p.payable).map((p) => p.id));
    const counts = (e) => ids.has(e.projectId) && !e.declined
      && (!internalIds.has(e.projectId) || (payableIds.has(e.projectId) && !e.paid));
    const approved = v === "approved";
    return timeEntries.filter((e) => !!e.approved === approved && !e.invoiced && counts(e))
      .sort((a, b) => (a.date < b.date ? -1 : 1));
  }
  const panelItems = () => itemsFor(view);

  // What the client is billed: hours at the person's bill rate on the project
  // ("No charge" hours at $0). Internal hours aren't.
  // Pursuit hours have no bill rate (null: shown blank).
  const rateOf = (e) => (isInternal(getData().projects.find((p) => p.id === e.projectId)) ? null : billRateOf(e, getData()));
  const billedOf = (e) => Number(e.hours || 0) * (rateOf(e) || 0);
  const billedSum = (items) => items.reduce((t, e) => t + billedOf(e), 0);
  const money = () => !byTask(); // Billed column (the rate sits under the person)
  const hasActions = () => view !== "internal";
  const cols = () => 4 + (money() ? 1 : 0) + (hasActions() ? 1 : 0);

  // When this person has logged more on the task than assigned (including
  // tasks they weren't assigned to at all), why, for the hover note; else "".
  // Declined hours don't count.
  function overNote(personId, taskId) {
    const { assignments, timeEntries } = getData();
    const assignment = assignments.find((a) => a.taskId === taskId && a.personId === personId);
    const assigned = assignment ? assignedHours(assignment) : 0;
    const logged = sumHours(timeEntries.filter((e) => e.taskId === taskId && e.personId === personId && !e.declined));
    if (logged - assigned <= 0.005) return "";
    return assignment
      ? `Over assigned hours: ${fmtHrs(logged)} hrs logged on this task, ${fmtHrs(assigned)} assigned`
      : `Not assigned to this task: ${fmtHrs(logged)} hrs logged on it`;
  }
  const isOver = (personId, taskId) => !!overNote(personId, taskId);

  // [{ project, hours, entries, rows: [{ key, name, hours, entries }] }]
  // Rows are people, or tasks in the Internal panel.
  function groups() {
    const { projects, people, tasks } = getData();
    const rowOf = (e) => (byTask() ? e.taskId : e.personId);
    const byProject = new Map();
    panelItems().forEach((e) => {
      if (!byProject.has(e.projectId)) byProject.set(e.projectId, new Map());
      const rows = byProject.get(e.projectId);
      if (!rows.has(rowOf(e))) rows.set(rowOf(e), []);
      rows.get(rowOf(e)).push(e);
    });
    const order = sortProjects(projects).map((p) => p.id);
    return [...byProject].map(([projectId, byRow]) => {
      const rows = [...byRow].map(([id, entries]) => {
        const task = byTask() && tasks.find((t) => t.id === id);
        return {
          key: `${projectId}|${id}`,
          id,
          name: byTask() ? (task ? task.name : "—") : people.find((p) => p.id === id)?.name || "—",
          closed: !!(task && task.closed),
          hours: sumHours(entries),
          entries,
        };
      }).sort((x, y) => (x.closed - y.closed) || x.name.localeCompare(y.name, undefined, { numeric: true }));
      const entries = rows.flatMap((r) => r.entries);
      return { project: projects.find((p) => p.id === projectId), projectId, hours: sumHours(entries), entries, rows };
    }).sort((x, y) => order.indexOf(x.projectId) - order.indexOf(y.projectId));
  }

  const billedCell = (amount, extra = "", tip = "") => (money() ? `<td class="num appr-billed"${tip ? ` title="${esc(tip)}"` : ""}>${formatCurrency(amount)}${extra}</td>` : "");
  // Month and day only ("Nov 24"): the weekday made the date column too narrow.
  const monthDay = (iso) => new Date(iso + "T00:00:00").toLocaleDateString("en-US", { month: "short", day: "numeric" });

  // A person: their circle, name, and their rate on a line under it.
  const whoHtml = (id, name, sub) => (sub
    ? `<span class="pb-person appr-person">${avatarHtml(id, name, getData().people)}<span class="appr-person-text"><span class="pb-person-name">${esc(name)}</span><span class="appr-person-rate">${esc(sub)}</span></span></span>`
    : personHtml(id, name, getData().people));

  function entryRowHtml(e, i) {
    const { tasks, people } = getData();
    const stripe = i % 2 ? "stripe" : "";
    const lead = `<td class="appr-date" title="${esc(entryDate(e.date))}">${monthDay(e.date)}</td>`;
    const mode = editing && editing.id === e.id ? editing.mode : null;
    const field = editing && editing.id === e.id ? editing.field : null;
    const taskName = tasks.find((t) => t.id === e.taskId)?.name || "—";
    if (mode === "decline") {
      return `<tr class="appr-entry editing ${stripe}">${lead}<td class="appr-task">${esc(taskName)}</td>
        <td class="num">${fmtHrs(Number(e.hours))}</td>${billedCell(billedOf(e))}
        <td><input type="text" class="appr-reason" placeholder="Reason" aria-label="Reason for declining" /></td>
        <td class="num appr-actions">
          <button type="button" class="small secondary" data-action="cancel-entry">Cancel</button>
          <button type="button" class="small danger" data-action="confirm-decline" data-id="${e.id}">Decline</button>
        </td></tr>`;
    }
    // Hours and note: click one to change it in place. It saves when you
    // press Enter or click away. "Change task" picks another task.
    const over = byTask() ? "" : overNote(e.personId, e.taskId);
    const can = manages(e.projectId);
    let secondCell;
    if (byTask()) {
      secondCell = `<td class="appr-task">${personHtml(e.personId, people.find((p) => p.id === e.personId)?.name || "—", people, "sm")}</td>`;
    } else {
      const choices = can ? tasks.filter((t) => t.projectId === e.projectId && (!t.closed || t.id === e.taskId))
        .sort((x, y) => x.name.localeCompare(y.name, undefined, { numeric: true })) : [];
      secondCell = field === "task"
        ? `<td><select class="appr-inline" aria-label="Task">${choices.map((t) =>
            `<option value="${t.id}" ${t.id === e.taskId ? "selected" : ""}>${esc(t.name)}</option>`).join("")}</select></td>`
        : choices.length > 1
          ? `<td class="appr-task appr-editable" data-edit="task" title="Change task">${esc(taskName)}</td>`
          : `<td class="appr-task">${esc(taskName)}</td>`;
    }
    const hoursCell = !can
      ? `<td class="num ${over ? "appr-over" : ""}" ${over ? `title="${esc(over)}"` : ""}>${fmtHrs(Number(e.hours))}</td>`
      : field === "hours"
        ? `<td class="num"><input type="number" class="appr-inline appr-inline-hours" min="0" step="0.25" value="${Number(e.hours)}" aria-label="Hours" /></td>`
        : `<td class="num appr-editable ${over ? "appr-over" : ""}" data-edit="hours" title="${over ? esc(over) : "Change hours"}">${fmtHrs(Number(e.hours))}</td>`;
    const noteCell = !can
      ? `<td class="appr-entry-note ${e.note ? "" : "appr-muted"}">${e.note ? esc(e.note) : "No note"}</td>`
      : field === "note"
        ? `<td><textarea class="appr-inline appr-inline-note" rows="1" placeholder="Note" aria-label="Note">${esc(e.note || "")}</textarea></td>`
        : `<td class="appr-entry-note appr-editable ${e.note ? "" : "appr-muted"}" data-edit="note" title="Change note">${e.note ? esc(e.note) : "No note"}</td>`;
    const pursuit = isInternal(getData().projects.find((p) => p.id === e.projectId));
    const rate = isBillable(e) ? rateOf(e) : null;
    // One line: the amount. Waiting: hovering it swaps in "No charge"
    // (approve, bill the client $0, still paid). Why it's $0 (No charge,
    // Paid Pursuit) is in its hover text.
    const noChargeBtn = view === "pending" && can && !pursuit
      ? `<button type="button" class="link-btn appr-nocharge" data-action="nocharge-entry" data-id="${e.id}" title="Approve, but don't bill the client (still paid)">No charge</button>` : "";
    const tip = pursuit ? "Paid Pursuit: not billed" : !isBillable(e) ? "No charge to the client"
      : rate != null ? `${fmtHrs(Number(e.hours))} hrs × ${formatCurrency(rate)}/hr` : "";
    const billed = money()
      ? `<td class="num appr-billed ${noChargeBtn ? "appr-nc-cell" : ""}"${tip ? ` title="${esc(tip)}"` : ""}><span class="appr-amt">${formatCurrency(billedOf(e))}</span>${noChargeBtn}</td>`
      : "";
    return `<tr class="appr-entry ${stripe} ${field ? "editing" : ""}" data-id="${e.id}">${lead}${secondCell}${hoursCell}${billed}${noteCell}
      ${hasActions() ? `<td class="num appr-actions">${actionsHtml(e)}</td>` : ""}</tr>`;
  }

  // An entry's actions. Waiting: Decline | Approve (No charge, which
  // approves it but doesn't bill the client, is under Billed on hover).
  // Approved: a "No charge" tag when it applies, and Unapprove. Internal
  // hours have none.
  function actionsHtml(e) {
    const id = `data-id="${e.id}"`;
    if (view === "internal") return "";
    if (view === "approved") {
      const tag = !isBillable(e) ? '<span class="nc-tag">No charge</span>' : "";
      if (!manages(e.projectId)) return tag ? `<div class="appr-btns">${tag}</div>` : "";
      return `<div class="appr-btns">${tag}<button type="button" class="appr-unapprove" data-action="unapprove-entry" ${id}>Unapprove</button></div>`;
    }
    if (!manages(e.projectId)) return "";
    // No charge is in the Billed cell, on hover.
    return `<div class="appr-btns"><span class="appr-split"><button type="button" class="split-decline" data-action="decline-entry" ${id}>Decline</button><button type="button" class="split-approve" data-action="approve-entry" ${id}>Approve</button></span></div>`;
  }

  // A row's entries: by task then date (by person then date when internal).
  function rowEntries(r) {
    const { tasks, people } = getData();
    const label = (e) => (byTask() ? people.find((p) => p.id === e.personId)?.name : tasks.find((t) => t.id === e.taskId)?.name) || "";
    return [...r.entries].sort((a, b) => label(a).localeCompare(label(b), undefined, { numeric: true }) || (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));
  }

  // One project: a heading (its hours and billed), then a table
  // with a row per person and their entries under it.
  function projectHtml(g) {
    const fold = folded[view];
    const head = `<div class="ts-proj-head appr-proj-head">
        <h3><span class="pay-dot ${g.project ? markClass(g.project.id) : ""}" style="--c:${g.project ? projectColor(g.project.id) : "var(--grey-light)"};"></span>${g.project ? esc(g.project.name) : "—"}</h3>
        <div class="appr-proj-side">
          <span class="ts-proj-hrs">${fmtHrs(g.hours)} hrs${money() ? ` · ${formatCurrency(billedSum(g.entries))}` : ""}</span>
        </div>
      </div>`;
    const rows = g.rows.map((r) => {
      const open = !fold.has(r.key);
      const over = !byTask() && r.entries.some((e) => isOver(e.personId, e.taskId));
      const unbilled = sumHours(r.entries.filter((e) => !isBillable(e)));
      const people = byTask() ? new Set(r.entries.map((e) => e.personId)).size : 0;
      const rates = [...new Set(r.entries.filter((e) => isBillable(e)).map(rateOf).filter((x) => x != null))];
      const detail = [
        `${r.entries.length} ${r.entries.length === 1 ? "entry" : "entries"}`,
        people > 1 ? `${people} people` : "",
        unbilled ? `${fmtHrs(unbilled)} hrs no charge` : "",
      ].filter(Boolean).join(" · ");
      const who = byTask() ? `<span class="appr-task-head">${esc(r.name)}</span>`
        : whoHtml(r.id, r.name, money() ? (rates.length === 1 ? `${formatCurrency(rates[0])}/hr` : rates.length > 1 ? "Rates vary" : "") : "");
      return `<tr class="appr-row ${open ? "open" : ""} ${r.closed ? "appr-closed" : ""}" data-key="${esc(r.key)}" title="${open ? "Hide" : "Show"} entries">
          <td colspan="2" class="appr-who"><span class="chev ${open ? "up" : ""}" aria-hidden="true">&#9662;</span>${who}${r.closed ? ' <span class="pill">Closed</span>' : ""}</td>
          <td class="num ${over ? "appr-over" : ""}" ${over ? 'title="More than their assigned hours on a task (or none were assigned)"' : ""}>${fmtHrs(r.hours)}</td>
          ${billedCell(billedSum(r.entries))}
          <td class="appr-muted">${detail}</td>
          ${hasActions() ? `<td class="num appr-actions">${view === "pending" && manages(g.projectId) ? `<button type="button" class="small btn-approve-project" data-action="approve-person" data-key="${esc(r.key)}">Approve all (${r.entries.length})</button>` : ""}</td>` : ""}
        </tr>
        ${open ? rowEntries(r).map(entryRowHtml).join("") : ""}`;
    }).join("");
    return `<div class="appr-proj">${head}<div class="pay-scroll"><table class="appr-table exp-table appr-hours-table ${money() ? "" : "appr-no-money"} ${hasActions() ? "" : "appr-no-actions"}">
      <colgroup><col class="c-date" /><col class="c-task" /><col class="c-hours" />${money() ? '<col class="c-billed" />' : ""}<col />${hasActions() ? `<col class="c-actions ${view}" />` : ""}</colgroup>
      <thead><tr><th>Date</th><th>${byTask() ? "Person" : "Task"}</th><th class="num">Hours</th>${money() ? '<th class="num">Billed</th>' : ""}<th>Notes</th>${hasActions() ? '<th class="appr-actions"><span class="sr-only">Actions</span></th>' : ""}</tr></thead>
      <tbody>${rows}</tbody>
      <tfoot><tr class="exp-total-row">
        <td colspan="2">Total</td>
        <td class="num">${fmtHrs(g.hours)}</td>
        ${money() ? `<td class="num">${formatCurrency(billedSum(g.entries))}</td>` : ""}
        <td></td>${hasActions() ? "<td></td>" : ""}
      </tr></tfoot>
    </table></div></div>`;
  }

  function tableHtml() {
    const gs = groups();
    if (gs.length === 0) return `<div class="empty">${PANELS[view].empty}</div>`;
    return `<div class="appr-projects">${gs.map(projectHtml).join("")}</div>`;
  }

  // A panel's heading line: what's in it, e.g. "6 hrs · $870.00 · 2 people".
  function metaText() {
    const items = panelItems();
    if (!items.length) return "";
    const people = new Set(items.map((e) => e.personId)).size;
    return [
      `${fmtHrs(sumHours(items))} hrs`,
      money() ? formatCurrency(billedSum(items)) : "",
      `${people} ${people === 1 ? "person" : "people"}`,
    ].filter(Boolean).join(" · ");
  }

  function render() {
    // Don't redraw under someone typing in an entry being edited.
    if (editing && document.activeElement?.closest(".appr-panel") && document.activeElement.matches("input, select, textarea")) return;
    scope.hidden = !isAdmin();
    // Internal hours only for admins and managers of an internal project.
    panels.internal.hidden = !isAdmin() && !getData().projects.some((p) => isInternal(p) && p.pmPersonId === sessionPersonId);
    Object.entries(panels).forEach(([v, el]) => {
      if (el.hidden) return;
      view = v;
      el.classList.toggle("open", panelOpen[v]);
      el.querySelector(".appr-panel-toggle").setAttribute("aria-expanded", String(panelOpen[v]));
      el.querySelector(".appr-panel-meta").textContent = metaText();
      el.querySelector(".appr-panel-body").innerHTML = panelOpen[v] ? tableHtml() : "";
    });
  }

  // Approves hours in one write, with Undo. Approving several at once asks
  // first when any are over the person's assigned hours.
  async function approveItems(items, message) {
    const flagged = items.length > 1 ? items.filter((e) => isOver(e.personId, e.taskId)) : [];
    if (flagged.length && !(await confirmDialog(
      `${fmtHrs(sumHours(flagged))} hrs ${flagged.length === 1 ? "is" : "are"} over assigned hours.`,
      { title: `Approve all ${fmtHrs(sumHours(items))} hrs?`, confirmText: "Approve All" },
    ))) return;
    const ids = items.map((e) => e.id);
    try {
      await TimeEntries.approve(ids);
      const sent = notifyEntries(items, { by: sessionPersonId, data: getData(), verb: "approved" });
      showToast(message, {
        action: "Undo",
        onAction: async () => {
          try {
            await TimeEntries.unapprove(ids);
            unnotify(await sent);
          } catch (err) {
            showToast("Error: " + err.message);
          }
        },
      });
    } catch (err) {
      showToast("Error: " + err.message);
    }
  }

  // Click hours or a note (or Change task) to edit just that.
  function startEdit(panel, id, field) {
    editing = { id, field };
    render();
    const el = panel.querySelector(".appr-inline");
    if (!el) return;
    el.focus();
    if (el.tagName === "SELECT") {
      try { el.showPicker(); } catch (_) { /* not supported: it's focused */ }
    } else if (el.tagName === "TEXTAREA") {
      fitNote(el);
      el.setSelectionRange(el.value.length, el.value.length);
    } else {
      el.select();
    }
  }

  function fitNote(el) {
    el.style.height = "auto";
    el.style.height = `${el.scrollHeight + 2}px`;
  }

  // Saves the field being edited if it changed, with Undo.
  async function commitInline(el) {
    if (!editing || !editing.field) return;
    const { id, field } = editing;
    editing = null;
    const entry = getData().timeEntries.find((x) => x.id === id);
    let key = field;
    let value = el.value;
    let message;
    if (!entry) return render();
    if (field === "hours") {
      value = Number(value);
      if (value === Number(entry.hours)) return render();
      if (!(value > 0) || value > 24) {
        render();
        return showToast("Enter hours between 0 and 24.");
      }
      message = `Hours ${fmtHrs(Number(entry.hours))} → ${fmtHrs(value)}.`;
    } else if (field === "note") {
      value = value.trim();
      if (value === (entry.note || "")) return render();
      message = "Note saved.";
    } else {
      key = "taskId";
      if (value === entry.taskId) return render();
      // One entry per person, task and day (the Timesheet relies on it).
      if (getData().timeEntries.some((x) =>
        x.id !== entry.id && x.personId === entry.personId && x.taskId === value && x.date === entry.date)) {
        render();
        return showToast("They already have hours on that task that day. Edit that entry instead.");
      }
      message = `Moved to ${getData().tasks.find((t) => t.id === value)?.name || "that task"}.`;
    }
    const before = { [key]: key === "note" ? entry.note || "" : entry[key] };
    render();
    try {
      await TimeEntries.update(id, { [key]: value });
      const sent = notifyEntries([entry], {
        by: sessionPersonId, data: getData(), verb: "edited",
        what: field === "hours" ? "your hours" : field === "note" ? "your note" : `your ${fmtHrs(Number(entry.hours || 0))} hrs`,
        after: field === "hours" ? `: ${fmtHrs(Number(entry.hours))} → ${fmtHrs(value)}`
          : field === "note" ? "" : `: moved to ${getData().tasks.find((t) => t.id === value)?.name || "another task"}`,
      });
      showToast(message, {
        action: "Undo",
        onAction: () => {
          sent.then(unnotify);
          TimeEntries.update(id, before).catch((err) => showToast("Error: " + err.message));
        },
      });
    } catch (err) {
      showToast("Error: " + err.message);
    }
  }

  const itemOf = (id) => getData().timeEntries.find((x) => x.id === id);
  // The project a button acts on.
  function actionProjectId(btn) {
    const { action, id, key } = btn.dataset;
    if (action === "approve-person") return key.split("|")[0];
    return itemOf(id)?.projectId;
  }

  async function onClick(e, panel) {
    view = panel.dataset.view;
    if (e.target.closest(".appr-panel-toggle")) {
      panelOpen[view] = !panelOpen[view];
      editing = null;
      render();
      return;
    }
    const btn = e.target.closest("button[data-action]");
    const cell = e.target.closest("td[data-edit], [data-edit-btn]");
    if (cell) {
      if (!manages(itemOf(cell.closest("tr").dataset.id)?.projectId)) return;
      startEdit(panel, cell.closest("tr").dataset.id, cell.dataset.edit || cell.dataset.editBtn);
      return;
    }
    if (!btn) {
      const row = e.target.closest("tr.appr-row");
      if (row) {
        const fold = folded[view];
        if (fold.has(row.dataset.key)) fold.delete(row.dataset.key); else fold.add(row.dataset.key);
        editing = null;
        render();
      }
      return;
    }
    const { action } = btn.dataset;
    if (action !== "cancel-entry" && !manages(actionProjectId(btn))) return;
    if (action === "decline-entry") {
      editing = { id: btn.dataset.id, mode: "decline" };
      render();
      panel.querySelector(".appr-entry.editing input")?.focus();
      return;
    }
    if (action === "cancel-entry") {
      editing = null;
      render();
      return;
    }
    // Approve one entry, billed or not.
    if (action === "nocharge-entry" || (action === "approve-entry" && getData().timeEntries.some((x) => x.id === btn.dataset.id && !isBillable(x)))) {
      const billable = action === "approve-entry";
      try {
        await TimeEntries.update(btn.dataset.id, { approved: true, approvedDate: new Date().toISOString(), billable });
        showToast(billable ? "Approved." : "Approved, no charge to the client.");
        notifyEntries([getData().timeEntries.find((x) => x.id === btn.dataset.id)], { by: sessionPersonId, data: getData(), verb: "approved" });
      } catch (err) {
        showToast("Error: " + err.message);
      }
      return;
    }
    if (action === "confirm-decline") {
      const reasonEl = btn.closest("tr").querySelector(".appr-reason");
      const reason = reasonEl.value.trim();
      if (!reason) {
        showFieldErrors([[reasonEl, "Add a reason so they know what to fix."]]);
        return reasonEl.focus();
      }
      try {
        const item = panelItems().find((x) => x.id === btn.dataset.id);
        await TimeEntries.update(btn.dataset.id, { declined: true, declineReason: reason });
        editing = null;
        render();
        showToast("Declined — sent back to their Timesheet.");
        notifyEntries([item], { by: sessionPersonId, data: getData(), verb: "declined", after: `: “${reason}”` });
      } catch (err) {
        showToast("Error: " + err.message);
      }
      return;
    }
    if (action === "unapprove-entry") {
      const item = panelItems().find((x) => x.id === btn.dataset.id);
      if (!item) return;
      try {
        // Hours go back to billed, to be decided again.
        await TimeEntries.update(item.id, { approved: false, approvedDate: null, billable: true });
        showToast("Moved back to Waiting for Approval.");
        notifyEntries([item], { by: sessionPersonId, data: getData(), verb: "moved", after: " back to pending" });
      } catch (err) {
        showToast("Error: " + err.message);
      }
      return;
    }
    if (action === "approve-entry") {
      const item = panelItems().find((x) => x.id === btn.dataset.id);
      if (item) return approveItems([item], "Approved.");
    }
    const gs = groups();
    if (action === "approve-person") {
      const r = gs.flatMap((g) => g.rows).find((x) => x.key === btn.dataset.key);
      if (r) return approveItems(r.entries, `${r.name}'s hours approved.`);
    }
  }

  Object.values(panels).forEach((panel) => {
    panel.addEventListener("click", (e) => onClick(e, panel));
    panel.addEventListener("keydown", (e) => {
      if (e.target.matches(".appr-inline")) {
        if (e.key === "Escape") { editing = null; render(); }
        // Enter saves (the note wraps onto more lines by itself).
        if (e.key === "Enter") {
          e.preventDefault();
          commitInline(e.target);
        }
        return;
      }
      if (!e.target.matches(".appr-entry input")) return;
      if (e.key === "Escape") { editing = null; render(); }
      if (e.key === "Enter") e.target.closest("tr").querySelector('[data-action="confirm-decline"]')?.click();
    });
    // Picking a task, or leaving hours / note, saves.
    panel.addEventListener("change", (e) => {
      if (e.target.matches("select.appr-inline")) commitInline(e.target);
    });
    panel.addEventListener("input", (e) => { if (e.target.matches("textarea.appr-inline")) fitNote(e.target); });
    panel.addEventListener("focusout", (e) => { if (e.target.matches(".appr-inline")) commitInline(e.target); });
  });

  scope.addEventListener("click", (e) => {
    const btn = e.target.closest("button[data-value]");
    if (!btn) return;
    showAll = btn.dataset.value === "all";
    scope.querySelectorAll("button").forEach((b) => b.classList.toggle("on", b === btn));
    Object.values(folded).forEach((f) => f.clear());
    render();
  });

  return { render };
}
