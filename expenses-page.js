// The Expenses tab: a project's expenses, for everyone, in three tables:
// Not invoiced (declined, waiting and approved), Invoiced, and Paid (closed
// until opened), each with a total row. Nothing here is secret: all staff
// see every project's expenses.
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
import { esc, personHtml, formatCurrency, showToast, showFieldErrors, sortProjects, entryDate, monthDay, projectColor, projectShortName } from "./util.js";
import { requireSession, wireLogout, applyAdminNavVisibility, renderNavUserName } from "./session.js";
import { createProjectPicker } from "./project-picker.js";
import { createExpenseEditor, expenseStatus, expenseStaffPaid, expenseClientPaid, trackedOnly, applyExpenseSettings, categoryInfo, categoryIcon, expenseLabel, ICONS } from "./expenses.js";
import { openReceiptsDialog } from "./receipts-pdf.js";
import { openReceiptPreview } from "./receipt-preview.js";
import { receiptsOn, buildReceipt, saveReceiptFile, deleteReceiptFile, getReceiptBlob, ReceiptError, ACCEPT, receiptCount, receiptNames } from "./receipts.js";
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

// The page opens on ?project=<id>, else the project you last picked.
const params = new URLSearchParams(location.search);
const stored = (key) => { try { return localStorage.getItem(key); } catch (_) { return null; } };
const store = (key, value) => { try { localStorage.setItem(key, value); } catch (_) { /* no storage */ } };
let selectedId = params.get("project") || stored("pb_expenses_project");

let showPaid = false; // the Paid table starts closed
let declining = null; // the expense whose decline reason is being typed

const $ = (id) => document.getElementById(id);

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
// Projects and Pursuits apart, each with its own chips and dropdown.
const PINNED_PURSUITS = ["RFPs", "Business Development", "Education"];
const pursuitOrder = (list) => {
  const rank = (p) => { const i = PINNED_PURSUITS.indexOf(p.name); return i === -1 ? 99 : i; };
  return [...list].sort((a, b) => rank(a) - rank(b) || a.name.localeCompare(b.name, undefined, { numeric: true }));
};
function pickerGroups() {
  const mine = myProjects();
  const selected = projectOf(selectedId);
  const withSelected = (list, keep) => (selected && keep(selected) && !list.some((p) => p.id === selected.id) ? [...list, selected] : list);
  const isPursuit = (p) => isInternal(p);
  const isClient = (p) => !isInternal(p);
  return [
    { label: "Your Projects", list: withSelected(mine.filter(isClient), isClient), more: projects.filter(isClient), moreLabel: "All projects" },
    { label: "Your Pursuits", list: pursuitOrder(withSelected([...new Set([...mine.filter(isPursuit), ...projects.filter((p) => isPursuit(p) && !p.closed)])], isPursuit)), more: projects.filter(isPursuit), moreLabel: "All Pursuits", cls: "pursuit-chips" },
  ];
}
const picker = createProjectPicker({
  root: $("projectPicker"),
  getData: () => ({ projects, mine: myProjects(), selectedId, groups: pickerGroups() }),
  placeholder: "Find a project or Pursuit",
  noun: "projects or Pursuits",
  onPick: (id) => {
    selectedId = id;
    store("pb_expenses_project", id);
    declining = null;
    showPaid = false;
    render();
  },
});

// ---------- Popup ----------
let pickAnyPayer = false; // the PM picks anyone for Paid by; others Me or Company
const editor = createExpenseEditor({
  getData: () => ({ people, projects }),
  sessionPersonId: me,
  projectChoices: expenseProjects,
  canPickPayer: () => pickAnyPayer,
  manages,
  onUnapprove: (exp) => unapprove(exp),
});

// The project's receipts as one PDF: its PM, and admins.
const canDownload = (project) => !!project && receiptsEnabled && (isAdmin() || project.pmPersonId === me);
$("downloadReceiptsBtn").addEventListener("click", () => {
  const project = projectOf(selectedId);
  if (canDownload(project)) openReceiptsDialog({ project, invoices, expenses, people, onDone: showToast });
});

$("addExpenseBtn").addEventListener("click", () => {
  pickAnyPayer = false;
  const onList = expenseProjects().some((p) => p.id === selectedId);
  editor.open(null, { kind: "project", projectId: onList ? selectedId : null });
});

// ---------- Drawing ----------
const pill = (e) => {
  const [status, cls] = expenseStatus(e, invoices, projectOf(e.projectId));
  let label = { "Pending approval": "Waiting", "Staff paid": "Paid", "Not paid back": "Tracked" }[status] || (/^Paid /.test(status) ? "Paid" : status);
  let c = cls;
  if (label === "Client paid" && stageOf(e) === "paid") { label = "Paid"; c = "paid"; }
  // On an invoice: the pill names it (Inv #12, Paid #12); hover for the date.
  const inv = e.invoiceId && invoices.find((i) => i.id === e.invoiceId);
  let tip = "";
  if (inv && inv.invoiceNumber && e.kind !== "sub") {
    // Numbers are often the invoice date (2026-11-30, 2026-11-30-2): show 11/30.
    const m = String(inv.invoiceNumber).match(/^\d{4}-(\d{2})-(\d{2})(-\d+)?$/);
    const num = m ? `${Number(m[1])}/${Number(m[2])}${m[3] || ""}` : `#${inv.invoiceNumber}`;
    // A long custom number stays in the hover so the pill never gets cut.
    if (num.length <= 7) {
      if (label === "Invoiced") label = `Inv ${num}`;
      else if (label === "Paid") label = `Paid ${num}`;
    }
    const d = inv.date ? new Date(String(inv.date).slice(0, 10) + "T00:00:00").toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" }) : "";
    tip = [`Invoice ${inv.invoiceNumber}`, d, status === "Invoiced" ? "" : status].filter(Boolean).join(" · ");
  }
  return `<span class="pay-status ${c}"${tip ? ` title="${esc(tip)}"` : ""}>${esc(label)}</span>`;
};

// Paid by shows first names, with a last initial when two active people
// share one ("Chris W."); the full name shows on hover.
function shortNameOf(id) {
  const name = nameOf(id);
  const [first, ...rest] = String(name).split(/\s+/);
  const twin = people.some((p) => p.id !== id && !p.inactive && String(p.name).split(/\s+/)[0] === first);
  return twin && rest.length ? `${first} ${rest[rest.length - 1][0]}.` : first;
}

function payerHtml(e) {
  const mode = payerMode(e);
  const text = e.kind === "sub" ? "—" : !e.personId ? "Company" : shortNameOf(e.personId);
  if (!mode) return e.personId && e.kind !== "sub" ? `<span title="${esc(nameOf(e.personId))}">${esc(text)}</span>` : esc(text);
  const choices = mode === "owner"
    ? [[me, nameOf(me)], ["", "Company"]]
    : [["", "Company"], ...people.filter((p) => !p.inactive || p.id === e.personId)
      .sort((a, b) => a.name.localeCompare(b.name)).map((p) => [p.id, p.name])];
  const full = e.personId ? nameOf(e.personId) : "Company";
  return `<select class="exp-payer" data-id="${e.id}" aria-label="Paid by" title="${esc(full)}">${choices.map(([v, t]) =>
    `<option value="${esc(v)}" title="${esc(t)}" ${v === (e.personId || "") ? "selected" : ""}>${esc(v ? shortNameOf(v) : t)}</option>`).join("")}</select>`;
}

// Waiting: Decline | Approve. Approved: Unapprove. Only the project's PM.
function actionsHtml(e) {
  if (!manages(e.projectId) || e.kind === "sub" || e.invoiced || e.declined || e.paid || trackedOnly(e, projects)) return "";
  const id = `data-id="${e.id}"`;
  // Approved: the pill itself; hover (or focus) reads Unapprove, click undoes.
  if (e.approved) return `<button type="button" class="pay-status paid exp-pill-unapprove" data-action="unapprove" ${id} aria-label="Approved. Unapprove" title="Unapprove"><span class="on">Approved</span><span class="off" aria-hidden="true">Unapprove</span></button>`;
  return `<span class="appr-split"><button type="button" class="split-decline" data-action="decline" ${id}>Decline</button><button type="button" class="split-approve" data-action="approve" ${id}>Approve</button></span>`;
}

// Status, centered: the pill; for the PM, Decline | Approve in place of
// Waiting, and an Approved pill that unapproves.
function stateHtml(e) {
  const acts = actionsHtml(e);
  if (acts) return acts;
  return `<div class="exp-status">${pill(e)}</div>`;
}

function descHtml(e) {
  const project = projectOf(e.projectId);
  // Category (with its icon) on its own line, the description under it.
  const what = e.kind === "sub"
    ? `<span class="exp-sub-tag">Sub</span> ${esc((project?.subconsultants || []).find((s) => s.id === e.subId)?.name || "Subconsultant")}`
    : esc(e.category || "Expense");
  const icon = e.kind === "sub" ? ICONS.sub : categoryIcon(e.category);
  const text = `<span class="exp-cat-line"><span class="exp-cat-icon">${icon}</span>${what}</span>`
    + (e.description ? `<span class="exp-desc-line">${esc(e.description)}</span>` : "");
  const reason = e.declined && e.declineReason ? `<div class="exp-reason">“${esc(e.declineReason)}”</div>` : "";
  return `<div class="exp-desc">${text}</div>${reason}`;
}

// At the end of each row: a pencil that opens the whole expense (amount,
// date, description, receipt, delete) while it can change, a lock once it's
// on an invoice or paid.
function editHtml(e) {
  if (canEdit(e)) {
    return `<button type="button" class="exp-row-edit" data-action="edit" data-id="${e.id}" title="Edit expense" aria-label="Edit expense">${ICONS.pencil}</button>`;
  }
  const locked = e.invoiced || e.reimbursed || e.paid || stageOf(e) === "paid";
  return locked ? `<span class="exp-row-lock" title="Locked: on an invoice">${ICONS.lock}<span class="sr-only">Locked</span></span>`
    : `<span class="exp-row-lock exp-row-blank" aria-hidden="true"></span>`;
}

function receiptCell(e) {
  if (e.receipt) {
    // + (on hover) adds more files to the end of the same receipt PDF.
    const more = canAddReceipt(e)
      ? `<button type="button" class="exp-rcpt-more" data-action="add-more-receipt" data-id="${e.id}" title="Add more to this receipt" aria-label="Add more to this receipt">+</button>` : "";
    // Several files: a count on the icon, every file name on hover.
    const n = receiptCount(e.receipt);
    const names = receiptNames(e.receipt);
    const count = n > 1 ? `<span class="exp-rcpt-count" aria-hidden="true">${n}</span>` : "";
    const unit = Number(e.receipt.files) ? "files" : "pages";
    const title = names.length > 1 ? names.join("\n") : n > 1 ? `${names[0]} (${n} ${unit})` : names[0];
    return `<td class="exp-rcpt"><span class="exp-rcpt-has"><button type="button" class="exp-rcpt-btn" data-action="open-receipt" data-id="${e.id}" title="${esc(title)}" aria-label="${n > 1 ? `Open receipt (${n} ${unit})` : "Open receipt"}">${ICONS.receipt}${count}</button>${more}</span></td>`;
  }
  // Mileage: no receipt needed.
  if (e.kind === "project" && categoryInfo(e.category) && !categoryInfo(e.category).receipt) {
    return `<td class="exp-rcpt"><span class="exp-rcpt-na">N/A</span></td>`;
  }
  if (!missingReceipt(e)) return `<td class="exp-rcpt"></td>`;
  // Missing: the warning is the button to add one, for those who can.
  if (canAddReceipt(e)) {
    return `<td class="exp-rcpt"><button type="button" class="exp-rcpt-missing" data-action="add-receipt" data-id="${e.id}" title="Missing receipt: add one">${ICONS.warn}<span>Add</span></button></td>`;
  }
  return `<td class="exp-rcpt"><span class="exp-rcpt-warn" title="Missing receipt">${ICONS.warn}<span class="sr-only">Missing receipt</span></span></td>`;
}

// A person: their initials circle (same color on every page), then the name.
const personTag = (id) => personHtml(id, nameOf(id), people);

function rowHtml(e) {
  const who = e.kind === "sub" ? "—" : personTag(ownerOf(e));
  const lead = `<td class="appr-date" title="${esc(entryDate(e.date))}">${monthDay(e.date)}</td><td class="appr-who">${who}</td>`;
  if (declining === e.id) {
    return `<tr class="appr-entry editing" data-id="${e.id}">${lead}
      <td colspan="${receiptsEnabled ? 4 : 3}"><input type="text" class="appr-reason" placeholder="Reason" aria-label="Reason for declining" /></td>
      <td class="exp-state" colspan="2"><div class="appr-btns">
        <button type="button" class="small secondary" data-action="cancel-decline">Cancel</button>
        <button type="button" class="small danger" data-action="confirm-decline" data-id="${e.id}">Decline</button>
      </div></td></tr>`;
  }
  return `<tr class="appr-entry ${stageOf(e) === "paid" ? "appr-exp-paid" : ""}" data-id="${e.id}">${lead}
    <td class="num">${formatCurrency(Number(e.amount || 0))}</td>
    ${receiptsEnabled ? receiptCell(e) : ""}
    <td>${payerHtml(e)}</td>
    <td class="appr-entry-note">${descHtml(e)}</td>
    <td class="exp-state">${stateHtml(e)}</td>
    <td class="exp-edit">${editHtml(e)}</td></tr>`;
}

const colCount = () => 7 + (receiptsEnabled ? 1 : 0);

// One table, with a total row (declined ones don't count).
function tableHtml(list) {
  const counted = list.filter((e) => !e.declined);
  // Room for Decline / Approve only where a row has them.
  const actions = list.some((e) => declining === e.id || (actionsHtml(e) && !e.approved));
  return `<div class="pay-scroll"><table class="appr-table appr-exp-table exp-table${actions ? " has-actions" : ""}">
    <colgroup><col class="c-date" /><col class="c-who" /><col class="c-amt" />${receiptsEnabled ? '<col class="c-rcpt" />' : ""}<col class="c-payer" /><col /><col class="c-state" /><col class="c-edit" /></colgroup>
    <thead><tr><th>Date</th><th>Person</th><th class="num">Amount</th>${receiptsEnabled ? '<th class="exp-rcpt">Receipt</th>' : ""}<th>Paid by</th><th>Description</th><th class="exp-state">Status</th><th class="exp-edit"><span class="sr-only">Edit</span></th></tr></thead>
    <tbody>${list.map(rowHtml).join("")}</tbody>
    <tfoot><tr class="exp-total-row"><td colspan="2">Total</td>
      <td class="num">${formatCurrency(sum(counted))}</td><td colspan="${colCount() - 3}"></td></tr></tfoot>
  </table></div>`;
}

const sum = (list) => list.reduce((t, e) => t + Number(e.amount || 0), 0);
const newestFirst = (a, b) => (a.date < b.date ? 1 : a.date > b.date ? -1 : 0);
// Not invoiced: declined, then waiting, then approved, newest first within
// each, so the Status column reads top down.
const OPEN_ORDER = { declined: 0, waiting: 1, approved: 2 };
const openOrder = (a, b) => (OPEN_ORDER[stageOf(a)] - OPEN_ORDER[stageOf(b)]) || newestFirst(a, b);

// Subconsultant invoices: PMs and admins only.
const listed = (e) => e.kind !== "sub" || isAdmin() || manages(e.projectId);

const section = (id) => $(id);
function renderTables(all, project) {
  const open = all.filter((e) => ["declined", "waiting", "approved"].includes(stageOf(e))).sort(openOrder);
  const invoicedList = all.filter((e) => stageOf(e) === "invoiced").sort(newestFirst);
  const paid = all.filter((e) => stageOf(e) === "paid").sort(newestFirst);

  // Not invoiced: always shown, with Approve all for the project's PM.
  const openEl = section("expOpen");
  const waiting = open.filter((e) => stageOf(e) === "waiting" && e.kind !== "sub");
  openEl.querySelector(".exp-head-actions").innerHTML = project && manages(project.id) && waiting.length
    ? `<button type="button" class="small btn-approve-project" data-action="approve-all" data-id="${project.id}">Approve All (${waiting.length})</button>` : "";
  openEl.querySelector(".exp-body").innerHTML = open.length ? tableHtml(open)
    : `<div class="empty">${all.length ? "Nothing waiting to be invoiced." : "No expenses on this project yet."}</div>`;

  const invEl = section("expInvoiced");
  invEl.hidden = !invoicedList.length;
  invEl.querySelector(".exp-body").innerHTML = invoicedList.length ? tableHtml(invoicedList) : "";

  // Paid: closed until opened, with its count and total in the header.
  const paidEl = section("expPaid");
  paidEl.hidden = !paid.length;
  const toggle = paidEl.querySelector("[data-action=toggle-paid]");
  toggle.setAttribute("aria-expanded", String(showPaid));
  toggle.querySelector(".chev").classList.toggle("up", showPaid);
  toggle.querySelector(".exp-group-meta").textContent = `${paid.length} · ${formatCurrency(sum(paid))}`;
  paidEl.querySelector(".exp-body").innerHTML = showPaid && paid.length ? tableHtml(paid) : "";
}

// The open project, under the picker (as on Projects): name, client and
// PM, its expense numbers, and + Add Expense / Download Receipts.
// Expense budget: Project expenses plus each subconsultant's budget, from
// Projects > Tasks & Budgets; spent counts everything but declined.
function renderHead(project) {
  const head = $("projectHead");
  head.hidden = !project;
  if (!project) return;
  head.style.setProperty("--c", projectColor(project.id));
  $("projectHeadName").textContent = project.name;
  const pm = people.find((p) => p.id === project.pmPersonId);
  $("projectHeadMeta").textContent = [
    project.client || (isInternal(project) ? "Internal" : ""),
    project.client && isInternal(project) ? "Internal" : "",
    pm ? `PM: ${pm.name}` : "",
  ].filter(Boolean).join(" · ");
  $("downloadReceiptsBtn").hidden = !canDownload(project);
  if (!loaded.expenses) { $("projectStats").innerHTML = ""; return; }
  const list = expenses.filter((e) => e.projectId === project.id && !e.declined);
  const budget = Number(project.expenseBudget || 0)
    + (project.subconsultants || []).reduce((t, s) => t + Number(s.budget || 0), 0);
  const spent = sum(list);
  const waiting = sum(list.filter((e) => stageOf(e) === "waiting"));
  // Always shown, $0 budget included: spending over it reads as "$10 over"
  // with a full bar in the over color.
  const over = spent - budget;
  const pct = budget > 0 ? Math.round((spent / budget) * 100) : spent > 0 ? null : 0;
  const stat = (value, label) => `<div><b>${value}</b>${label}</div>`;
  const first = over > 0
    ? stat(`<span class="hours-over">${formatCurrency(over)} over</span>`, "expense budget")
    : stat(`${pct}%`, "expense budget used");
  const width = over > 0 ? 100 : budget > 0 ? Math.min(100, pct) : 0;
  $("projectStats").innerHTML = `<div class="project-stat-row">
      ${first}
      ${stat(formatCurrency(spent), `of ${formatCurrency(budget)}`)}
      ${stat(formatCurrency(waiting), "waiting approval")}
    </div>
    <div class="project-stat-bar${over > 0 ? " over" : ""}"><i style="width:${width}%;"></i></div>`;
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
  picker.render();
  renderHead(projectOf(selectedId));
  if (!loaded.expenses) return;
  // Don't redraw under someone typing a decline reason.
  if (declining && document.activeElement?.matches(".appr-reason")) return;
  $("expLoading").hidden = true;
  $("expPage").hidden = false;
  const project = projectOf(selectedId);
  const all = expenses.filter((e) => e.projectId === selectedId && listed(e));
  renderTables(all, project);
  // The open project, tagged beside each panel's title (as on Projects).
  document.querySelectorAll(".panel-project-tag").forEach((tag) => {
    tag.style.setProperty("--c", project ? projectColor(project.id) : "");
    tag.textContent = project ? projectShortName(project) : "";
    tag.title = project?.name || "";
  });
}

// ---------- Actions ----------
const findExpense = (id) => expenses.find((x) => x.id === id);
const tagged = (list) => list.map((e) => ({ ...e, isExpense: true }));

async function approve(list, message) {
  try {
    await Expenses.approve(list.map((e) => e.id));
    const sent = notifyEntries(tagged(list), { by: me, data: { people, projects }, verb: "approved" });
    showToast(message, {
      action: "Undo",
      onAction: async () => {
        try {
          await Promise.all(list.map((e) => Expenses.update(e.id, { approved: false, approvedDate: null })));
          unnotify(await sent);
        } catch (err) {
          showToast("Couldn't undo. Check your connection and try again.");
        }
      },
    });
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
  const btn = ev.target.closest("button[data-action]");
  if (!btn) return;
  const { action, id } = btn.dataset;
  if (action === "open-receipt") {
    // The other receipts in the same table, in row order, for the arrows.
    const table = btn.closest("table") || $("expPage");
    const list = [...table.querySelectorAll("button[data-action=open-receipt]")]
      .map((b) => expenses.find((x) => x.id === b.dataset.id))
      .filter((x) => x?.receipt);
    const at = Math.max(0, list.findIndex((x) => x.id === id));
    if (!list.length) return;
    openReceiptPreview(list.map((x) => ({
      receipt: x.receipt,
      title: expenseLabel(x, projectOf(x.projectId)) || "Receipt",
      sub: [monthDay(x.date), nameOf(x.personId || x.createdByPersonId), formatCurrency(Number(x.amount || 0))].filter((v) => v && v !== "—").join(" · "),
      fileName: x.receipt.fileName || "Receipt.pdf",
    })), at);
    return;
  }
  if (action === "add-receipt" || action === "add-more-receipt") {
    receiptFor = id;
    receiptMore = action === "add-more-receipt";
    receiptInput.click();
    return;
  }
  if (action === "toggle-paid") {
    showPaid = !showPaid;
    render();
    $("expPaid").querySelector("[data-action=toggle-paid]").focus();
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
    const reasonEl = btn.closest("tr").querySelector(".appr-reason");
    const reason = reasonEl.value.trim();
    if (!reason) {
      showFieldErrors([[reasonEl, "Add a reason so they know what to fix."]]);
      return reasonEl.focus();
    }
    try {
      await Expenses.update(exp.id, { declined: true, declineReason: reason, approved: false, approvedDate: null });
      declining = null;
      render();
      showToast("Declined. It's back with them to fix.");
      notifyEntries(tagged([exp]), { by: me, data: { people, projects }, verb: "declined", after: `: “${reason}”` });
    } catch (err) {
      showToast("Couldn't decline. Check your connection and try again.");
    }
    return;
  }
  if (action === "unapprove") unapprove(exp);
});

async function unapprove(exp) {
  try {
    await Expenses.update(exp.id, { approved: false, approvedDate: null });
    showToast("Moved back to Waiting.");
    notifyEntries(tagged([exp]), { by: me, data: { people, projects }, verb: "moved", after: " back to pending" });
  } catch (err) {
    showToast("Couldn't unapprove. Check your connection and try again.");
  }
}

$("expPage").addEventListener("change", (ev) => {
  if (ev.target.matches("select.exp-payer")) changePayer(ev.target.dataset.id, ev.target.value || null);
});

$("expPage").addEventListener("keydown", (ev) => {
  if (!ev.target.matches(".appr-reason")) return;
  if (ev.key === "Escape") { declining = null; render(); }
  if (ev.key === "Enter") ev.target.closest("tr").querySelector('[data-action="confirm-decline"]')?.click();
});

// "Add" (receipt) on a row: saves it straight away. "+" beside a receipt adds
// the new files to the end of it (one PDF, so the 10 page and 5 MB limits
// count the whole thing). Adding a receipt keeps an approved expense approved.
let receiptFor = null;
let receiptMore = false;
const receiptInput = document.createElement("input");
receiptInput.type = "file";
receiptInput.accept = ACCEPT;
receiptInput.multiple = true;
receiptInput.hidden = true;
document.body.append(receiptInput);
receiptInput.addEventListener("change", async () => {
  const files = [...receiptInput.files];
  receiptInput.value = "";
  const exp = expenses.find((x) => x.id === receiptFor);
  const more = receiptMore && !!exp?.receipt;
  receiptFor = null;
  receiptMore = false;
  if (!exp || !files.length || !canAddReceipt(exp)) return;
  showToast("Saving the receipt…");
  let saved = null;
  try {
    const oldPath = more ? exp.receipt.path : null;
    const added = files.map((f) => f.name);
    if (more) {
      const blob = await getReceiptBlob(oldPath);
      files.unshift(new File([blob], exp.receipt.fileName || "Receipt.pdf", { type: "application/pdf" }));
    }
    const built = await buildReceipt(files);
    // How many files make up the receipt (older receipts count as one).
    if (more) {
      built.files = receiptCount(exp.receipt) + added.length;
      built.fileNames = [...receiptNames(exp.receipt), ...added];
    }
    saved = await saveReceiptFile(exp, built, me);
    await Expenses.update(exp.id, { receipt: saved });
    if (oldPath && oldPath !== saved.path) deleteReceiptFile(oldPath);
    showToast(more ? `Added to the receipt (${saved.pages} page${saved.pages === 1 ? "" : "s"}).` : "Receipt added.");
  } catch (err) {
    if (saved) deleteReceiptFile(saved.path);
    // Errors stay until dismissed, so there's time to read them.
    showToast(err instanceof ReceiptError ? err.message : "Couldn't save the receipt. Check your connection and try again.", { sticky: true });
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
