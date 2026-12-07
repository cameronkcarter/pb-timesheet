// The Expenses tab: every expense in one place, for everyone. One project at
// a time (This project) or every project at once (All projects): your own
// expenses first, then everyone else's. Nothing here is secret: all staff see
// every project's expenses.
//
// Who can change what (firestore.rules has the real check):
//   - Owners edit their own expense until it's invoiced. Editing an approved
//     one sends it back to Waiting. Once it's invoiced only Paid by can
//     change (between themselves and the company), until they're paid back.
//   - A project's PM (admins, on a project with no PM) approves, declines,
//     unapproves and edits its expenses until they're invoiced, and changes
//     Paid by until the person is paid back.
//   - Admins invoice them and mark them paid on Invoices.
// Subconsultant invoices are listed for PMs and admins, marked "Sub".
import { People, Projects, Assignments, Expenses, Invoices, Settings } from "./db.js";
import { esc, formatCurrency, showToast, projectColor, markClass, sortProjects, entryDate, projectShortName } from "./util.js";
import { requireSession, wireLogout, applyAdminNavVisibility, renderNavUserName } from "./session.js";
import { createProjectPicker } from "./project-picker.js";
import { createExpenseEditor, expenseStatus, expenseStaffPaid, expenseClientPaid, trackedOnly, applyExpenseSettings, categoryInfo, ICONS } from "./expenses.js";
import { openReceiptsDialog } from "./receipts-pdf.js";
import { receiptsOn, buildReceipt, saveReceiptFile, deleteReceiptFile, openReceipt, ReceiptError } from "./receipts.js";
import { isInternal } from "./rates.js";
import { notifyEntries, unnotify } from "./notifications.js";

const me = requireSession();
wireLogout("logoutLink");

let people = [];
let projects = [];
let assignments = [];
let expenses = [];
let invoices = [];
const loaded = { people: false, projects: false, expenses: false };
let navDone = false;

// The page opens on ?project=<id>, else the project you last picked; ?scope=all
// (the Dashboard's "Expenses owed") opens on All projects.
const params = new URLSearchParams(location.search);
const stored = (key) => { try { return localStorage.getItem(key); } catch (_) { return null; } };
const store = (key, value) => { try { localStorage.setItem(key, value); } catch (_) { /* no storage */ } };
let selectedId = params.get("project") || stored("pb_expenses_project");
let scope = params.get("scope") === "all" || (!params.get("project") && stored("pb_expenses_scope") === "all") ? "all" : "project";

const FILTERS = [["waiting", "Waiting"], ["approved", "Approved"], ["invoiced", "Invoiced"], ["paid", "Paid"]];
const shown = new Set(["waiting", "approved", "invoiced"]); // Paid starts off
const openGroups = new Set(); // All projects: everyone else's projects opened
let declining = null; // the expense whose decline reason is being typed

const $ = (id) => document.getElementById(id);
const mineEl = $("expMine");
const othersEl = $("expOthers");

// ---------- Who and what ----------
const person = () => people.find((p) => p.id === me);
const isAdmin = () => !!person()?.isAdmin;
const projectOf = (id) => projects.find((p) => p.id === id);
const nameOf = (id) => people.find((p) => p.id === id)?.name || "—";
const ownerOf = (e) => e.personId || e.createdByPersonId;
// Yours: paid by you, or one you added that the company paid for.
const isMine = (e) => e.kind !== "sub" && (e.personId === me || (!e.personId && e.createdByPersonId === me));

// Only a project's PM approves and edits its expenses; on a project with no
// PM, admins do.
function manages(projectId) {
  const project = projectOf(projectId);
  if (!project) return false;
  return project.pmPersonId ? project.pmPersonId === me : isAdmin();
}

// Where an expense is: declined, waiting, approved, invoiced or paid.
// Company-paid expenses are paid once the client pays (nobody is owed);
// tracked ones on unpaid Pursuits stay approved.
function stageOf(e) {
  if (e.declined) return "declined";
  if (e.kind === "sub") return e.subPaid || expenseClientPaid(e, invoices) ? "paid" : e.invoiced ? "invoiced" : "approved";
  const project = projectOf(e.projectId);
  if (isInternal(project)) {
    if (e.paid) return "paid";
    if (!project.payable) return "approved";
  }
  if (expenseStaffPaid(e, invoices)) return "paid";
  if (!e.personId && expenseClientPaid(e, invoices)) return "paid";
  if (e.invoiced) return "invoiced";
  if (e.approved) return "approved";
  return "waiting";
}

// The popup edits it until it's invoiced (or paid, on a Pursuit): the owner
// or the project's PM.
const canEdit = (e) => !e.invoiced && !e.reimbursed && !e.paid && (manages(e.projectId) || isMine(e));

// Receipts (Staff > Features → Receipt uploads). Missing: the category needs
// one and there isn't one. Owners and the PM add one until it's invoiced,
// admins any time.
let receiptsEnabled = false;
const missingReceipt = (e) => receiptsEnabled && e.kind === "project" && !e.receipt && !e.declined
  && !!categoryInfo(e.category)?.receipt && !trackedOnly(e, projects);
const canAddReceipt = (e) => e.kind === "project" && (isAdmin()
  || (!e.invoiced && !e.reimbursed && !e.paid && (manages(e.projectId) || isMine(e))));
// Yours that need you: declined, or missing a receipt you can still add.
const needsYou = (e) => isMine(e) && (stageOf(e) === "declined"
  || (missingReceipt(e) && ["waiting", "approved"].includes(stageOf(e))));

// Paid by: "anyone" (the PM), "owner" (yours once it's invoiced: you or the
// company; before that it's in the popup) or null.
function payerMode(e) {
  if (e.kind === "sub" || expenseStaffPaid(e, invoices) || trackedOnly(e, projects)) return null;
  if (manages(e.projectId)) return "anyone";
  // Switching to Company hands it to whoever added it, so only they can.
  if (isMine(e) && e.invoiced && e.createdByPersonId === me) return "owner";
  return null;
}

// Projects you can add an expense to: billable ones you're on or manage,
// and open Pursuits (as on the Timesheet).
const expenseProjects = () => sortProjects(projects.filter((p) => (isInternal(p) ? !p.closed
  : assignments.some((a) => a.projectId === p.id && a.personId === me) || p.pmPersonId === me)));

// The picker's chips: projects you're on or manage, and any with your
// expenses still open.
function myProjects() {
  const on = new Set(assignments.filter((a) => a.personId === me).map((a) => a.projectId));
  const open = new Set(expenses.filter((e) => isMine(e) && stageOf(e) !== "paid").map((e) => e.projectId));
  return sortProjects(projects.filter((p) => open.has(p.id)
    || (!p.closed && (p.pmPersonId === me || (!isInternal(p) && on.has(p.id))))));
}

// ---------- Picker ----------
const picker = createProjectPicker({
  root: $("projectPicker"),
  getData: () => ({ projects, mine: myProjects(), selectedId: scope === "project" ? selectedId : null }),
  onPick: (id) => {
    selectedId = id;
    scope = "project";
    store("pb_expenses_project", id);
    store("pb_expenses_scope", scope);
    declining = null;
    render();
  },
  action: `<div class="segmented segmented-small exp-scope" role="radiogroup" aria-label="Projects">
      <button type="button" role="radio" data-scope="project">This project</button>
      <button type="button" role="radio" data-scope="all">All projects</button>
    </div>
    <button type="button" class="small" id="addExpenseBtn">+ Add Expense</button>`,
});
const scopeEl = document.querySelector(".exp-scope");

scopeEl.addEventListener("click", (e) => {
  const btn = e.target.closest("[data-scope]");
  if (!btn || btn.dataset.scope === scope) return;
  scope = btn.dataset.scope;
  store("pb_expenses_scope", scope);
  declining = null;
  render();
  scopeEl.querySelector(`[data-scope="${scope}"]`)?.focus();
});
// Arrows move between the two (a radio group).
scopeEl.addEventListener("keydown", (e) => {
  if (!["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown"].includes(e.key)) return;
  e.preventDefault();
  scopeEl.querySelector(`[data-scope="${scope === "all" ? "project" : "all"}"]`).click();
});

// ---------- Popup ----------
let pickAnyPayer = false; // the PM picks anyone for Paid by; others Me or Company
const editor = createExpenseEditor({
  getData: () => ({ people, projects }),
  sessionPersonId: me,
  projectChoices: expenseProjects,
  canPickPayer: () => pickAnyPayer,
  manages,
});

$("addExpenseBtn").addEventListener("click", () => {
  pickAnyPayer = false;
  const onList = scope === "project" && expenseProjects().some((p) => p.id === selectedId);
  editor.open(null, { kind: "project", projectId: onList ? selectedId : null });
});

// ---------- Drawing ----------
const pill = (e) => {
  const [status, cls] = expenseStatus(e, invoices, projectOf(e.projectId));
  let label = { "Pending approval": "Waiting", "Staff paid": "Paid", "Not paid back": "Tracked" }[status] || (/^Paid /.test(status) ? "Paid" : status);
  let c = cls;
  if (label === "Client paid" && stageOf(e) === "paid") { label = "Paid"; c = "paid"; }
  return `<span class="pay-status ${c}">${esc(label)}</span>`;
};

function payerHtml(e) {
  const mode = payerMode(e);
  const text = e.kind === "sub" ? "—" : !e.personId ? "Company" : e.personId === me ? "Me" : nameOf(e.personId);
  if (!mode) return esc(text);
  const choices = mode === "owner"
    ? [[me, "Me"], ["", "Company"]]
    : [["", "Company"], ...people.filter((p) => !p.inactive || p.id === e.personId)
      .sort((a, b) => a.name.localeCompare(b.name)).map((p) => [p.id, p.name])];
  return `<select class="exp-payer" data-id="${e.id}" aria-label="Paid by">${choices.map(([v, t]) =>
    `<option value="${esc(v)}" ${v === (e.personId || "") ? "selected" : ""}>${esc(t)}</option>`).join("")}</select>`;
}

// Waiting: Decline | Approve. Approved: Unapprove. Only the project's PM.
function actionsHtml(e) {
  if (!manages(e.projectId) || e.kind === "sub" || e.invoiced || e.declined || e.paid || trackedOnly(e, projects)) return "";
  const id = `data-id="${e.id}"`;
  if (e.approved) return `<button type="button" class="appr-unapprove" data-action="unapprove" ${id}>Unapprove</button>`;
  return `<span class="appr-split"><button type="button" class="split-decline" data-action="decline" ${id}>Decline</button><button type="button" class="split-approve" data-action="approve" ${id}>Approve</button></span>`;
}

function descHtml(e) {
  const project = projectOf(e.projectId);
  const what = e.kind === "sub"
    ? `<span class="exp-sub-tag">Sub</span> ${esc((project?.subconsultants || []).find((s) => s.id === e.subId)?.name || "Subconsultant")}`
    : esc(e.category || "Expense");
  const text = `<span class="appr-exp-cat">${what}</span>${e.description ? ` · ${esc(e.description)}` : ""}`;
  const reason = e.declined && e.declineReason ? `<div class="exp-reason">“${esc(e.declineReason)}”</div>` : "";
  return (canEdit(e) ? `<button type="button" class="appr-exp-desc" data-action="edit" data-id="${e.id}">${text}</button>` : text) + reason;
}

const projectCell = (e) => {
  const p = projectOf(e.projectId);
  return `<td class="exp-proj"><span class="pay-dot ${p ? markClass(p.id) : ""}" style="--c:${p ? projectColor(p.id) : "#c9c2cf"};"></span>${p ? esc(projectShortName(p)) : "—"}</td>`;
};

function receiptCell(e) {
  if (e.receipt) {
    return `<td class="exp-rcpt"><button type="button" class="exp-rcpt-btn" data-action="open-receipt" data-id="${e.id}" title="${esc(e.receipt.fileName || "Receipt")}" aria-label="Open receipt">${ICONS.receipt}</button></td>`;
  }
  if (!missingReceipt(e)) return `<td class="exp-rcpt"></td>`;
  const add = canAddReceipt(e) ? ` <button type="button" class="link-btn exp-rcpt-add" data-action="add-receipt" data-id="${e.id}">Add receipt</button>` : "";
  return `<td class="exp-rcpt"><span class="exp-rcpt-warn" title="Missing receipt">${ICONS.warn}<span class="sr-only">Missing receipt</span></span>${add}</td>`;
}

function rowHtml(e, cols) {
  const lead = `<td class="appr-date">${entryDate(e.date)}</td>${cols.who ? `<td class="appr-who">${esc(nameOf(ownerOf(e)))}</td>` : ""}${cols.project ? projectCell(e) : ""}`;
  if (declining === e.id) {
    return `<tr class="appr-entry editing" data-id="${e.id}">${lead}
      <td colspan="${receiptsEnabled ? 4 : 3}"><input type="text" class="appr-reason" placeholder="Reason (optional)" aria-label="Reason for declining" /></td>
      <td class="num appr-actions"><div class="appr-btns">
        <button type="button" class="small secondary" data-action="cancel-decline">Cancel</button>
        <button type="button" class="small danger" data-action="confirm-decline" data-id="${e.id}">Decline</button>
      </div></td></tr>`;
  }
  return `<tr class="appr-entry ${stageOf(e) === "paid" ? "appr-exp-paid" : ""}" data-id="${e.id}">${lead}
    <td class="appr-entry-note">${descHtml(e)}</td>
    <td class="num">${formatCurrency(Number(e.amount || 0))}</td>
    ${receiptsEnabled ? receiptCell(e) : ""}
    <td>${payerHtml(e)}</td>
    <td class="num appr-actions"><div class="appr-btns">${actionsHtml(e)}${pill(e)}</div></td></tr>`;
}

const colCount = (cols) => 5 + (cols.who ? 1 : 0) + (cols.project ? 1 : 0) + (receiptsEnabled ? 1 : 0);

// groups: [{ head (a header row, optional), list, open }]
function tableHtml(groups, cols) {
  return `<div class="pay-scroll"><table class="appr-table appr-exp-table exp-table">
    <colgroup><col class="c-date" />${cols.who ? '<col class="c-who" />' : ""}${cols.project ? '<col class="c-proj" />' : ""}<col /><col class="c-amt" />${receiptsEnabled ? '<col class="c-rcpt" />' : ""}<col class="c-payer" /><col class="c-state" /></colgroup>
    <thead><tr><th>Date</th>${cols.who ? "<th>Person</th>" : ""}${cols.project ? "<th>Project</th>" : ""}<th>Description</th><th class="num">Amount</th>${receiptsEnabled ? "<th>Receipt</th>" : ""}<th>Paid by</th><th class="num">Status</th></tr></thead>
    ${groups.map((g) => `<tbody>${g.head || ""}${g.open === false ? "" : g.list.map((e) => rowHtml(e, cols)).join("")}</tbody>`).join("")}
  </table></div>`;
}

const sum = (list) => list.reduce((t, e) => t + Number(e.amount || 0), 0);
const STAGES = [["declined", "Needs you"], ["waiting", "Waiting"], ["approved", "Approved"], ["invoiced", "Invoiced"], ["paid", "Paid back"]];

// What's in view: this project, or every project.
const inScope = (e) => scope === "all" || e.projectId === selectedId;
// Subconsultant invoices: PMs and admins only.
const listed = (e) => e.kind !== "sub" || isAdmin() || manages(e.projectId);
// The filter chips; your declined ones always show (they need you).
const passes = (e) => {
  if (needsYou(e)) return true;
  const s = stageOf(e);
  if (s === "declined") return isMine(e) || shown.has("waiting");
  return shown.has(s);
};
const newestFirst = (a, b) => (a.date < b.date ? 1 : a.date > b.date ? -1 : 0);

function renderSummary(all) {
  const counted = all.filter((e) => !e.declined && e.kind !== "sub");
  const waiting = counted.filter((e) => stageOf(e) === "waiting");
  const owed = counted.filter((e) => e.personId && stageOf(e) !== "paid" && !trackedOnly(e, projects));
  const missing = counted.filter(missingReceipt).length;
  const stat = (label, value, extra = "") => `<div class="exp-stat ${extra}"><span>${label}</span><strong>${value}</strong></div>`;
  $("expSummary").innerHTML = stat("Total", formatCurrency(sum(counted)))
    + stat("Waiting", `${waiting.length} · ${formatCurrency(sum(waiting))}`)
    + stat("Owed back to staff", formatCurrency(sum(owed)))
    + (missing ? stat("Missing receipts", missing, "warn") : "");
}

function renderFilters(all) {
  $("expFilters").innerHTML = FILTERS.map(([key, label]) => {
    const n = all.filter((e) => stageOf(e) === key || (key === "waiting" && stageOf(e) === "declined")).length;
    return `<button type="button" class="exp-filter ${shown.has(key) ? "on" : ""}" data-filter="${key}" aria-pressed="${shown.has(key)}">${label} <span class="exp-filter-n">${n}</span></button>`;
  }).join("");
}

function renderMine(all, project) {
  const list = all.filter((e) => isMine(e) && passes(e));
  const cols = { project: scope === "all" };
  mineEl.querySelector(".exp-title").textContent = project ? `Yours on ${projectShortName(project)}` : "Yours";
  if (!list.length) {
    mineEl.querySelector(".exp-body").innerHTML = `<div class="empty">${all.some(isMine) ? "None with these filters." : "No expenses from you yet."}</div>`;
    return;
  }
  const groups = STAGES.map(([key, label]) => {
    const rows = list.filter((e) => (needsYou(e) ? "declined" : stageOf(e)) === key).sort(newestFirst);
    return rows.length ? { list: rows, head: `<tr class="appr-group exp-stage-${key}"><td colspan="${colCount(cols)}">${label} <span class="exp-count">${rows.length}</span></td></tr>` } : null;
  }).filter(Boolean);
  mineEl.querySelector(".exp-body").innerHTML = tableHtml(groups, cols);
}

function renderOthers(all, project) {
  const list = all.filter((e) => !isMine(e) && listed(e) && passes(e)).sort(newestFirst);
  const title = othersEl.querySelector(".exp-title");
  const actions = othersEl.querySelector(".exp-head-actions");
  const body = othersEl.querySelector(".exp-body");
  title.textContent = project ? `Everyone else on ${projectShortName(project)}` : "Everyone else";
  // Approve every waiting expense on the project, yours included.
  const waitingOn = (projectId) => all.filter((e) => e.projectId === projectId && stageOf(e) === "waiting" && e.kind !== "sub");
  const approveAll = (projectId) => {
    const n = manages(projectId) ? waitingOn(projectId).length : 0;
    return n ? `<button type="button" class="small btn-approve-project" data-action="approve-all" data-id="${projectId}">Approve all waiting (${n})</button>` : "";
  };
  // The project's receipts as one PDF: its PM, and admins.
  const download = project && receiptsEnabled && (isAdmin() || project.pmPersonId === me)
    ? '<button type="button" class="small secondary" data-action="download-receipts">Download receipts</button>' : "";
  actions.innerHTML = project ? download + approveAll(project.id) : "";
  if (!list.length) {
    body.innerHTML = `<div class="empty">${all.some((e) => !isMine(e) && listed(e)) ? "None with these filters." : "No expenses from anyone else yet."}</div>`;
    return;
  }
  const cols = { who: true };
  if (project) {
    body.innerHTML = tableHtml([{ list }], cols);
    return;
  }
  // All projects: one group per project, closed until opened.
  const byProject = new Map();
  list.forEach((e) => {
    if (!byProject.has(e.projectId)) byProject.set(e.projectId, []);
    byProject.get(e.projectId).push(e);
  });
  const order = sortProjects(projects).map((p) => p.id);
  const groups = [...byProject].sort((a, b) => order.indexOf(a[0]) - order.indexOf(b[0])).map(([projectId, rows]) => {
    const p = projectOf(projectId);
    const open = openGroups.has(projectId);
    const waiting = rows.filter((e) => stageOf(e) === "waiting").length;
    const meta = [`${rows.length} ${rows.length === 1 ? "expense" : "expenses"}`, formatCurrency(sum(rows)), waiting ? `${waiting} waiting` : ""].filter(Boolean).join(" · ");
    return {
      open,
      list: rows,
      head: `<tr class="appr-group exp-proj-group"><td colspan="${colCount(cols) - 1}">
          <button type="button" class="exp-group-toggle" data-action="toggle-group" data-id="${projectId}" aria-expanded="${open}">
            <span class="chev ${open ? "up" : ""}" aria-hidden="true">&#9662;</span>
            <span class="pay-dot ${p ? markClass(p.id) : ""}" style="--c:${p ? projectColor(p.id) : "#c9c2cf"};"></span>${p ? esc(p.name) : "—"}
            <span class="exp-group-meta">${meta}</span></button></td>
          <td class="num">${approveAll(projectId)}</td></tr>`,
    };
  });
  body.innerHTML = tableHtml(groups, cols);
}

function render() {
  if (!loaded.people || !loaded.projects) return;
  const meRec = person();
  applyAdminNavVisibility(meRec, projects);
  if (!navDone && meRec) {
    navDone = true;
    renderNavUserName(meRec);
  }
  if (!projectOf(selectedId)) selectedId = (myProjects()[0] || sortProjects(projects)[0])?.id || null;
  if (!selectedId) scope = "all";
  scopeEl.querySelectorAll("[data-scope]").forEach((b) => {
    const on = b.dataset.scope === scope;
    b.classList.toggle("on", on);
    b.setAttribute("aria-checked", String(on));
    b.tabIndex = on ? 0 : -1;
  });
  $("projectPicker").classList.toggle("exp-all", scope === "all");
  picker.render();
  if (!loaded.expenses) return;
  // Don't redraw under someone typing a decline reason.
  if (declining && document.activeElement?.matches(".appr-reason")) return;
  $("expLoading").hidden = true;
  $("expPage").hidden = false;
  const project = scope === "project" ? projectOf(selectedId) : null;
  const all = expenses.filter((e) => inScope(e) && listed(e));
  renderSummary(all);
  renderFilters(all);
  renderMine(all, project);
  renderOthers(all, project);
}

// ---------- Actions ----------
const findExpense = (id) => expenses.find((x) => x.id === id);
const tagged = (list) => list.map((e) => ({ ...e, isExpense: true }));

async function approve(list, message) {
  try {
    await Expenses.approve(list.map((e) => e.id));
    showToast(message);
    notifyEntries(tagged(list), { by: me, data: { people, projects }, verb: "approved" });
  } catch (err) {
    showToast("Couldn't approve. Check your connection and try again.");
  }
}

// Paid by: who's paid back (null: the company, e.g. a company card). The
// person who loses or gains the payback hears about it. Undo puts it back.
async function changePayer(id, personId) {
  const exp = findExpense(id);
  const mode = exp && payerMode(exp);
  if (!mode || (exp.personId || null) === personId) return;
  if (mode === "owner" && personId && personId !== me) return;
  const before = exp.personId || null;
  const amount = formatCurrency(Number(exp.amount || 0));
  const tell = (to, after) => (to && to !== me
    ? notifyEntries([{ ...exp, isExpense: true, personId: to }], { by: me, data: { people, projects }, verb: "marked", what: `your ${amount} expense`, after })
    : Promise.resolve([]));
  try {
    await Expenses.update(id, { personId });
    const sent = Promise.all([
      tell(before, " as paid by the company, so it won't be paid back"),
      tell(personId, " as paid by you, to be paid back"),
    ]).then((lists) => lists.flat());
    showToast(personId ? `Paid by ${personId === me ? "you" : nameOf(personId)}.` : `Paid by Company.${before && before !== me ? ` ${nameOf(before)} won't be paid back for it.` : ""}`, {
      action: "Undo",
      onAction: () => {
        sent.then(unnotify);
        Expenses.update(id, { personId: before }).catch(() => showToast("Couldn't undo. Try again."));
      },
    });
  } catch (err) {
    render();
    showToast("Couldn't change Paid by. Check your connection and try again.");
  }
}

$("expPage").addEventListener("click", async (ev) => {
  const filter = ev.target.closest("[data-filter]");
  if (filter) {
    const key = filter.dataset.filter;
    if (shown.has(key)) shown.delete(key);
    else shown.add(key);
    render();
    $("expFilters").querySelector(`[data-filter="${key}"]`)?.focus();
    return;
  }
  const btn = ev.target.closest("button[data-action]");
  if (!btn) return;
  const { action, id } = btn.dataset;
  if (action === "open-receipt") {
    const exp = expenses.find((x) => x.id === id);
    if (!exp?.receipt) return;
    try { await openReceipt(exp.receipt); } catch (err) {
      showToast(err instanceof ReceiptError ? err.message : "Couldn't open the receipt. Try again.");
    }
    return;
  }
  if (action === "download-receipts") {
    const project = projectOf(selectedId);
    if (project) openReceiptsDialog({ project, invoices, expenses, people, onDone: showToast });
    return;
  }
  if (action === "add-receipt") {
    receiptFor = id;
    receiptInput.click();
    return;
  }
  if (action === "toggle-group") {
    if (openGroups.has(id)) openGroups.delete(id);
    else openGroups.add(id);
    render();
    othersEl.querySelector(`[data-action="toggle-group"][data-id="${id}"]`)?.focus();
    return;
  }
  if (action === "cancel-decline") {
    declining = null;
    render();
    return;
  }
  if (action === "approve-all") {
    if (!manages(id)) return;
    const list = expenses.filter((e) => e.projectId === id && e.kind !== "sub" && stageOf(e) === "waiting");
    if (list.length) approve(list, list.length === 1 ? "Expense approved." : `${list.length} expenses approved.`);
    return;
  }
  const exp = findExpense(id);
  if (!exp) return;
  if (action === "edit") {
    if (!canEdit(exp)) return;
    pickAnyPayer = manages(exp.projectId);
    editor.open(exp);
    return;
  }
  if (!manages(exp.projectId)) return;
  if (action === "approve") return approve([exp], "Approved.");
  if (action === "decline") {
    declining = exp.id;
    render();
    $("expPage").querySelector(".appr-reason")?.focus();
    return;
  }
  if (action === "confirm-decline") {
    const reason = btn.closest("tr").querySelector(".appr-reason").value.trim();
    try {
      await Expenses.update(exp.id, { declined: true, declineReason: reason || null, approved: false, approvedDate: null });
      declining = null;
      render();
      showToast("Declined. It's back with them to fix.");
      notifyEntries(tagged([exp]), { by: me, data: { people, projects }, verb: "declined", after: reason ? `: “${reason}”` : "" });
    } catch (err) {
      showToast("Couldn't decline. Check your connection and try again.");
    }
    return;
  }
  if (action === "unapprove") {
    try {
      await Expenses.update(exp.id, { approved: false, approvedDate: null });
      showToast("Moved back to Waiting.");
      notifyEntries(tagged([exp]), { by: me, data: { people, projects }, verb: "moved", after: " back to pending" });
    } catch (err) {
      showToast("Couldn't unapprove. Check your connection and try again.");
    }
  }
});

$("expPage").addEventListener("change", (ev) => {
  if (ev.target.matches("select.exp-payer")) changePayer(ev.target.dataset.id, ev.target.value || null);
});

$("expPage").addEventListener("keydown", (ev) => {
  if (!ev.target.matches(".appr-reason")) return;
  if (ev.key === "Escape") { declining = null; render(); }
  if (ev.key === "Enter") ev.target.closest("tr").querySelector('[data-action="confirm-decline"]')?.click();
});

// "Add receipt" on a row: saves it straight away. Adding a receipt keeps an
// approved expense approved.
let receiptFor = null;
const receiptInput = document.createElement("input");
receiptInput.type = "file";
receiptInput.accept = "application/pdf,image/jpeg,image/png,.pdf,.jpg,.jpeg,.png";
receiptInput.multiple = true;
receiptInput.hidden = true;
document.body.append(receiptInput);
receiptInput.addEventListener("change", async () => {
  const files = [...receiptInput.files];
  receiptInput.value = "";
  const exp = expenses.find((x) => x.id === receiptFor);
  receiptFor = null;
  if (!exp || !files.length || !canAddReceipt(exp)) return;
  showToast("Saving the receipt…");
  let saved = null;
  try {
    saved = await saveReceiptFile(exp, await buildReceipt(files), me);
    await Expenses.update(exp.id, { receipt: saved });
    showToast("Receipt added.");
  } catch (err) {
    if (saved) deleteReceiptFile(saved.path);
    showToast(err instanceof ReceiptError ? err.message : "Couldn't save the receipt. Check your connection and try again.");
  }
});

if (me) {
  Settings.listen((s) => { applyExpenseSettings(s); receiptsEnabled = receiptsOn(s); render(); });
  People.listen((d) => { people = d; loaded.people = true; render(); });
  Projects.listen((d) => { projects = d; loaded.projects = true; render(); });
  Assignments.listen((d) => { assignments = d; render(); });
  Expenses.listen((d) => { expenses = d; loaded.expenses = true; render(); });
  Invoices.listen((d) => { invoices = d; render(); });
}
