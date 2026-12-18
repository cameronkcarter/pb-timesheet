import { People, Projects, Tasks, TimeEntries, Invoices, Expenses, Settings } from "./db.js";
import { requireSession, wireLogout, enforceAdmin, renderNavUserName, IS_STAGING } from "./session.js";
import {
  formatCurrency, showToast, fmtHrs, confirmDialog,
  lastDayOfMonth, formatShortMDY, toISODate, sortProjects, esc, projectColor, projectShortName, personHtml,
} from "./util.js";
import { sheetSyncEnabled } from "./sheets.js";
import { createSheetSync } from "./sheet-sync.js";
import { billRateOf, payRateOf, paidAmount, isBillable } from "./rates.js";
import { expenseLabel, expenseQtyText, createExpenseEditor, categoryGroup, ICONS, staffPaidFor, staffPaidDateFor } from "./expenses.js";
import { notifyEntries } from "./notifications.js";
import { receiptsOn } from "./receipts.js";
import { failedText, prepareInvoiceReceipts, finishInvoicePdf, downloadBlob, needsReceipt } from "./receipts-pdf.js";

const sessionPersonId = requireSession();

// Static firm details for the "Please Send Payment To" block and contact
// disclaimer on generated invoices. Edit here if these ever change.
const FIRM = {
  name: "Place Builders LLC",
  address1: "1059 Blair St",
  address2: "Salt Lake City, Utah 84111",
  contactName: "Kirby Snideman",
  contactPhone: "(801) 745-7476",
  contactEmail: "kirby@place.builders",
};
const PURPLE = [92, 38, 112];

let people = [];
let projects = [];
let tasks = [];
let timeEntries = [];
let invoices = [];
let invoicesLoaded = false;
let isAdminHere = false;
let expenses = [];
let adminCheckDone = false;
let receiptsEnabled = false;   // Staff > Features → Receipt uploads

const invoiceBody = document.getElementById("invoiceBody");
const nextBody = document.getElementById("nextBody");
const pastBody = document.getElementById("pastBody");
const subBody = document.getElementById("subBody");
const paidYearSel = document.getElementById("paidYear");
const paidProjectSel = document.getElementById("paidProject");
const paidBody = document.getElementById("paidBody");
const voidCard = document.getElementById("voidCard");
const voidBody = document.getElementById("voidBody");
const toggleVoidBtn = document.getElementById("toggleVoid");

wireLogout("logoutLink");

if (sessionPersonId) {
  People.listen((d) => {
    people = d;
    if (!adminCheckDone) {
      adminCheckDone = true;
      const me = people.find((p) => p.id === sessionPersonId);
      if (!enforceAdmin(me)) return;
      isAdminHere = true;
      renderNavUserName(me);
    }
    render();
    renameBuNumbers();
  });
  Projects.listen((d) => { projects = d; render(); renameBuNumbers(); });
  Tasks.listen((d) => { tasks = d; render(); });
  TimeEntries.listen((d) => { timeEntries = d; render(); });
  Invoices.listen((d) => { invoices = d; invoicesLoaded = true; render(); renameBuNumbers(); });
  Expenses.listen((d) => { expenses = d; render(); });
  Settings.listen((s) => { receiptsEnabled = receiptsOn(s); render(); });
}

// Invoices charge each person's bill rate; hours already invoiced keep the
// rate they were billed at (see rates.js).
function entryRate(e) {
  return billRateOf(e, { projects, people });
}

// Default invoice number: today's date (e.g. 2026-10-14), made unique across
// all invoices by adding -2, -3… when the date is already taken.
function nextInvoiceNumber() {
  const base = toISODate(new Date());
  const used = new Set(invoices.map((i) => i.invoiceNumber));
  if (!used.has(base)) return base;
  let n = 2;
  while (used.has(`${base}-${n}`)) n += 1;
  return `${base}-${n}`;
}

// ---------- Invoices tables ----------
// "Ready to invoice": a row per billable project for approved hours not invoiced
// yet (its next invoice). "Sent invoices": ones marked sent, newest first,
// paid ones hidden unless asked for. Clicking a row shows each person's
// hours (with their notes). The next invoice's # and billing period can be
// edited until it's marked sent; after that they're locked. Start and end
// dates that differ from the default are also saved on the project
// (nextInvoiceFrom / nextInvoiceTo), so they stay across reloads and devices
// until that invoice is marked sent.
const drafts = {};        // projectId -> { number, from, to } typed over
let openRow = null;       // "next:<projectId>" or "inv:<invoiceId>"
let openNotes = null;     // personId whose notes show in the open row
// Client Paid filters. when: "6m" or "12m" (recent months), a year, or ""
// (all). Invoices that still owe staff show whatever the dates.
const paidFilter = { when: "6m", project: "" };
let showVoid = false;
let renderDeferred = false;

// Internal projects (e.g. Proposals & Pursuits) are never invoiced.
function billableProjects() {
  return sortProjects(projects.filter((p) => !p.internal));
}

function periodLabelFor(from, to) {
  const a = new Date(from + "T00:00:00");
  const b = new Date(to + "T00:00:00");
  const month = (d) => d.toLocaleDateString("en-US", { month: "long" });
  if (a.getFullYear() !== b.getFullYear()) return `${month(a)} ${a.getFullYear()} – ${month(b)} ${b.getFullYear()}`;
  if (a.getMonth() !== b.getMonth()) return `${month(a)} – ${month(b)} ${b.getFullYear()}`;
  return `${month(a)} ${a.getFullYear()}`;
}

function groupByPerson(entries) {
  const byPerson = {};
  entries.forEach((e) => {
    const rate = entryRate(e);
    const hours = Number(e.hours || 0);
    if (!byPerson[e.personId]) byPerson[e.personId] = { hours: 0, total: 0, rate };
    byPerson[e.personId].hours += hours;
    byPerson[e.personId].total += hours * rate;
    byPerson[e.personId].rate = rate; // display the most recent entry's rate
  });
  return Object.entries(byPerson).map(([personId, agg]) => {
    const person = people.find((p) => p.id === personId);
    return { personId, name: person ? person.name : "—", hours: agg.hours, rate: agg.rate, total: agg.total };
  });
}

const sumHours = (entries) => entries.reduce((s, e) => s + Number(e.hours || 0), 0);
const shortDate = (iso) => new Date(String(iso).slice(0, 10) + "T00:00:00")
  .toLocaleDateString("en-US", { month: "short", day: "numeric" });

// Next invoice per project: its approved, uninvoiced hours and expenses
// dated within the billing period (start and end date, both included).
// Approved hours marked "No charge" (unbilled) aren't charged, but are
// closed out with the invoice (billed at $0) so they're paid along with
// everyone else's. Anything dated outside the period waits for a later
// invoice.
const dayOf = (e) => String(e.date || "").slice(0, 10);

// Default billing period: from the earliest uninvoiced hour or expense to the
// last day of last month. When everything open is newer than that, the
// period runs to the end of the month of the newest item instead.
function defaultPeriod(dates) {
  const from = dates[0];
  const today = new Date();
  const lastMonthEnd = toISODate(new Date(today.getFullYear(), today.getMonth(), 0));
  const newest = new Date(dates[dates.length - 1] + "T00:00:00");
  return { from, to: from <= lastMonthEnd ? lastMonthEnd : toISODate(lastDayOfMonth(newest)) };
}

function nextRows() {
  return billableProjects().map((project) => {
    const open = timeEntries.filter((e) => e.projectId === project.id && !e.invoiced && !e.declined);
    const allEntries = open.filter((e) => e.approved && isBillable(e));
    const allUnbilled = open.filter((e) => e.approved && !isBillable(e));
    const allPending = open.filter((e) => !e.approved);
    const openExp = expenses.filter((e) => e.projectId === project.id && !e.invoiced && !e.declined);
    const allExps = openExp.filter((e) => e.approved);
    const allPendingExps = openExp.filter((e) => !e.approved);
    // Unbilled hours alone wait for the project's next real invoice.
    if (!allEntries.length && !allPending.length && !openExp.length) return null;
    const dates = [...allEntries, ...allUnbilled, ...allPending, ...openExp].map(dayOf).filter(Boolean).sort();
    const def = defaultPeriod(dates);
    const draft = drafts[project.id] || {};
    const from = draft.from ?? project.nextInvoiceFrom ?? def.from;
    const to = draft.to ?? project.nextInvoiceTo ?? def.to;
    const validPeriod = Boolean(from && to && from <= to);
    const within = (list) => (validPeriod ? list.filter((e) => dayOf(e) >= from && dayOf(e) <= to) : []);
    const entries = within(allEntries);
    const exps = within(allExps);
    return {
      key: `next:${project.id}`, kind: "next", project, entries, exps,
      unbilled: within(allUnbilled), pending: within(allPending), pendingExps: within(allPendingExps),
      from, to, validPeriod, earliest: def.from, defaultTo: def.to,
      number: draft.number ?? nextInvoiceNumber(),
      defaultNumber: nextInvoiceNumber(),
      label: validPeriod ? periodLabelFor(from, to) : "",
      amount: groupByPerson(entries).reduce((s, r) => s + r.total, 0) + sumAmount(exps),
    };
  }).filter(Boolean);
}

const sumAmount = (list) => list.reduce((t, e) => t + Number(e.amount || 0), 0);

// Lines for an invoice's Expenses table: each project expense, then each
// subconsultant invoice. [{ group, category, detail, description, quantity,
// rate, amount }] — category and detail are the two halves of description.
function expenseRowsFor(project, exps) {
  const byDate = (a, b) => (a.date < b.date ? -1 : 1);
  const projectLines = exps.filter((e) => e.kind !== "sub").sort(byDate).map((e) => ({
    id: e.id, kind: "project", group: categoryGroup(e.category), date: e.date, label: expenseLabel(e, project), qtyText: expenseQtyText(e),
    personId: e.personId || null,
    category: e.category || "", detail: e.description || "",
    description: expenseLabel(e, project),
    quantity: e.quantity == null ? null : Number(e.quantity),
    rate: e.rate == null ? null : Number(e.rate),
    amount: Number(e.amount || 0),
  }));
  const subLines = exps.filter((e) => e.kind === "sub").sort(byDate).map((e) => ({
    id: e.id, kind: "sub", group: "Subconsultants", date: e.date, label: expenseLabel(e, project), qtyText: "",
    category: "Subconsultant", detail: expenseLabel(e, project),
    description: `Subconsultant: ${expenseLabel(e, project)}`, quantity: null, rate: null,
    amount: Number(e.amount || 0),
  }));
  return [...projectLines, ...subLines];
}

// What the client sees for an expense line on page 1 of the PDF: its group
// ("Travel"). Lines saved before groups existed are worked out from their
// description ("Mileage · Site visit").
function expenseGroupOf(r) {
  if (r.group) return r.group;
  if (r.kind === "sub" || String(r.description || "").startsWith("Subconsultant:")) return "Subconsultants";
  return categoryGroup(String(r.description || "").split(" · ")[0]);
}

// Expense amounts by group, in the order each group first appears.
function expenseGroupsOf(rows) {
  const groups = new Map();
  rows.forEach((r) => groups.set(expenseGroupOf(r), (groups.get(expenseGroupOf(r)) || 0) + Number(r.amount || 0)));
  return [...groups].map(([group, amount]) => ({ group, amount }));
}

// An expense line's category ("Materials", or "Subconsultant") and the rest
// of its description. Lines saved before the two were kept apart are split
// from their description ("Materials · Boards").
const isSubLine = (r) => (r.kind || (String(r.description || "").startsWith("Subconsultant:") ? "sub" : "project")) === "sub";
function expenseParts(r) {
  if (r.category != null) return { category: r.category, detail: r.detail || "" };
  const text = String(r.label || r.description || "").replace(/^Subconsultant: /, "");
  if (isSubLine(r)) return { category: "Subconsultant", detail: text };
  const [category, ...rest] = text.split(" · ");
  return { category, detail: rest.join(" · ") };
}

// Staff expenses on an invoice (or the next one): paid back to whoever paid
// them, along with their hours. Sub expenses are paid to the sub instead.
function staffExpsOf(row) {
  return (row.kind === "next" ? row.exps : expenses.filter((e) => e.invoiceId === row.inv.id))
    .filter((e) => e.kind !== "sub" && e.personId);
}

// An invoice's expense lines, with who paid each one: from the expenses
// themselves when they're still on record, else the lines saved with it.
function invoiceExpenseRows(row) {
  const linked = expenses.filter((e) => e.invoiceId === row.inv.id);
  return linked.length ? expenseRowsFor(row.project, linked) : (row.inv.expenseRows || []);
}

// Who paid an expense line: the staff member (paid back with their hours),
// the company (personId null: not paid back), or the sub. Lines saved before
// this was kept have no personId at all and show a dash. A person shows
// with their name circle, as in the hours table above; the company with the
// building icon from the expense popup.
function paidByOf(r) {
  if (isSubLine(r)) return '<span class="appr-muted">Sub</span>';
  if (r.personId === null) return `<span class="pb-person sm"><span class="pb-avatar pb-company" aria-hidden="true">${ICONS.building}</span><span class="pb-person-name">Company</span></span>`;
  const p = r.personId && people.find((x) => x.id === r.personId);
  return p ? personHtml(p.id, p.name, people, "sm") : '<span class="appr-muted">—</span>';
}

// "80 miles × $0.76" for mileage and the like; "" otherwise.
const qtyOf = (r) => r.qtyText || (r.quantity != null && r.rate != null ? `${fmtHrs(r.quantity)} × ${formatCurrency(r.rate)}` : "");

// An expense line that needs a receipt and has none (with receipt uploads
// on). Lines saved before they kept their expense's id can't be checked.
function receiptMissing(r) {
  if (!receiptsEnabled || !r.id) return false;
  const e = expenses.find((x) => x.id === r.id);
  return !!e && !e.receipt && needsReceipt(e);
}

// Expenses on an invoice: project expenses, then subconsultant invoices.
// Miles and rate follow the description, on the same line. A missing
// receipt is marked on its line and links to the Expenses tab.
function expenseTableHtml(rows, projectId) {
  if (!rows.length) return "";
  const missing = (r) => receiptMissing(r)
    ? `<a class="inv-rcpt-missing" href="expenses.html?project=${encodeURIComponent(projectId)}" title="Add the receipt on the Expenses tab">${ICONS.warn}<span>No receipt</span></a>` : "";
  const ordered = [...rows.filter((r) => !isSubLine(r)), ...rows.filter(isSubLine)];
  const total = rows.reduce((t, r) => t + Number(r.amount || 0), 0);
  return `<table class="inv-people inv-expenses">
    <thead><tr><th class="c-date">Date</th><th class="c-cat">Category</th><th>Description</th><th class="c-paidby">Paid By</th><th class="num">Amount</th></tr></thead>
    <tbody>
      ${ordered.map((r) => `<tr>
        <td>${r.date ? shortDate(r.date) : ""}</td>
        <td>${esc(expenseParts(r).category)}</td>
        <td><div class="inv-exp-desc"><span>${esc(expenseParts(r).detail) || (qtyOf(r) ? "" : '<span class="appr-muted">—</span>')}${qtyOf(r) ? ` <span class="inv-exp-qty">${esc(qtyOf(r))}</span>` : ""}</span>${missing(r)}</div></td>
        <td>${paidByOf(r)}</td>
        <td class="num">${formatCurrency(r.amount)}</td>
      </tr>`).join("")}
      <tr class="inv-exp-total"><td colspan="4">Expenses Total</td><td class="num">${formatCurrency(total)}</td></tr>
    </tbody>
  </table>`;
}

// The Work Summary page: what each person did, grouped by task.
// [{ task, hours, items: [{ date, name, hours, note }] }]
function workRowsFor(project, entries) {
  const byTask = new Map();
  entries.forEach((e) => {
    if (!byTask.has(e.taskId)) byTask.set(e.taskId, []);
    byTask.get(e.taskId).push(e);
  });
  return [...byTask].map(([taskId, list]) => ({
    task: tasks.find((t) => t.id === taskId)?.name || "Task",
    hours: sumHours(list),
    items: list.sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0)).map((e) => ({
      date: e.date,
      name: people.find((p) => p.id === e.personId)?.name || "—",
      hours: Number(e.hours || 0),
      note: e.note || "",
    })),
  })).sort((a, b) => a.task.localeCompare(b.task, undefined, { numeric: true }));
}

// Newest first everywhere (by invoice date, then invoice #).
function invoiceRows() {
  return [...invoices]
    .sort((a, b) => String(b.date || "").localeCompare(String(a.date || ""))
      || String(b.invoiceNumber || "").localeCompare(String(a.invoiceNumber || ""), undefined, { numeric: true }))
    .map((inv) => {
      const linked = timeEntries.filter((e) => e.invoiceId === inv.id);
      const entries = linked.filter(isBillable);
      return {
        key: `inv:${inv.id}`, kind: "inv", inv, entries, unbilled: linked.filter((e) => !isBillable(e)),
        project: projects.find((p) => p.id === inv.projectId),
        number: inv.invoiceNumber,
        label: inv.periodLabel || "",
        amount: Number(inv.total || 0),
        hours: entries.length ? sumHours(entries) : (inv.laborRows || []).reduce((s, r) => s + Number(r.hours || 0), 0),
      };
    });
}

function statusHtml(row) {
  if (row.kind === "next") {
    if (!row.validPeriod) return '<span class="pay-status pending">Check dates</span>';
    if (row.entries.length || row.exps.length) return '<span class="pay-status ready">Ready to invoice</span>';
    return row.pending.length || row.pendingExps.length
      ? '<span class="pay-status pending">Waiting on approval</span>'
      : '<span class="pay-status pending">Nothing in period</span>';
  }
  const inv = row.inv;
  if (inv.void) return '<span class="pay-status void">Void</span>';
  // Client paid (staff still owed) is amber; staff paid is green. Dates on hover.
  const st = staffPaidState(row);
  const when = [inv.paidDate && `Client paid ${shortDate(inv.paidDate)}`,
    inv.staffPaid && inv.staffPaidDate && `Staff paid ${shortDate(inv.staffPaidDate)}`].filter(Boolean).join(" · ");
  const tip = when ? ` title="${esc(when)}"` : "";
  return (!inv.paid
    ? '<span class="pay-status invoiced">Outstanding</span>'
    : inv.staffPaid
      ? `<span class="pay-status paid"${tip}>Staff paid</span>`
      : `<span class="pay-status owed"${tip}>${st.paid}/${st.ids.length} staff paid</span>`) +
    (sheetSyncEnabled() && !inv.sheetSynced ? ' <span class="pay-status unsynced" title="Not yet logged in the Google Sheet — Sync is on Admin">Not in sheet</span>' : "");
}

// Each person's hours, then what the client is billed (rate, amount) and
// what the person is paid (rate, amount) under their own shaded headings,
// a Total row, and what's left for overhead (billed minus hours pay). Each
// person's notes on request.
// A person's pay Amount is everything they get for this invoice: their hours
// (no-charge hours too) plus expenses paid back to them, noted under it.
// So the Total matches the invoice's Staff Pay.
// unbilled: "No charge" hours on the invoice (paid, not billed).
// staffExps: staff expenses on the invoice (paid back to whoever paid them).
// Everyone on an invoice: hours, no-charge hours or expenses paid back.
function personRows(entries, fallbackRows, unbilled = [], staffExps = []) {
  const rows = entries.length ? groupByPerson(entries) : [...(fallbackRows || [])];
  // People with only no-charge hours or only expenses still get a row.
  [...unbilled, ...staffExps].forEach((e) => {
    if (rows.some((r) => r.personId === e.personId)) return;
    rows.push({ personId: e.personId, name: people.find((p) => p.id === e.personId)?.name || "—", hours: 0, rate: null, total: 0 });
  });
  return rows.sort((a, b) => String(a.name).localeCompare(String(b.name)));
}

// Who's paid on an invoice: ids of everyone on it, how many are paid.
function staffPaidState(row) {
  const ids = personRows(row.entries, row.inv.laborRows, row.unbilled, staffExpsOf(row))
    .map((r) => r.personId).filter(Boolean);
  return { ids, paid: ids.filter((id) => staffPaidFor(row.inv, id)).length };
}

// mode: "notes" (Ready to Invoice: each person's notes), "paid" (client
// paid: a Paid checkbox per person), or "" (nothing extra).
function peopleHtml(rowKey, entries, fallbackRows, { unbilled = [], staffExps = [], mode = "", inv = null } = {}) {
  const rows = personRows(entries, fallbackRows, unbilled, staffExps);
  if (!rows.length) return '<div class="empty">No hours.</div>';
  const paidCol = mode === "paid";
  const ctx = { projects, people };
  const known = entries.length > 0 || unbilled.length > 0;
  const mine = (list, personId) => list.filter((e) => e.personId === personId);
  const sumExp = (list) => list.reduce((s, e) => s + Number(e.amount || 0), 0);
  const totalHoursPay = known ? paidAmount([...entries, ...unbilled], ctx) : null;
  const totalExp = sumExp(staffExps);
  const totalBilled = rows.reduce((s, r) => s + r.total, 0);
  const totalHours = rows.reduce((s, r) => s + r.hours, 0);
  const dash = '<span class="appr-muted">—</span>';
  // "$739.97*" when it includes expenses; the * hangs outside the number so
  // amounts still line up, and a footnote under the table explains it.
  const payCell = (hoursPay, exp) => (hoursPay == null && !exp ? "—"
    : `${formatCurrency((hoursPay || 0) + exp)}${exp ? '<span class="inv-ast" aria-hidden="true">*</span>' : ""}`);
  // A person's Paid checkbox; the date they were marked shows on hover.
  const paidCell = (personId, name) => {
    if (!personId) return '<td class="g-pay"></td>';
    const on = staffPaidFor(inv, personId);
    const date = on && staffPaidDateFor(inv, personId);
    return `<td class="g-pay g-paid"><input type="checkbox" class="paid-check" data-person="${esc(personId)}" ${on ? "checked" : ""}
      aria-label="${esc(name)} paid" ${date ? `title="Paid ${esc(shortDate(date))}"` : ""} /></td>`;
  };
  // The Paid header's Mark All marks everyone on the invoice paid (Unmark All
  // once they are). Left out when only one person is on it.
  const allPaidTh = (list) => {
    const ids = list.map((r) => r.personId).filter(Boolean);
    if (ids.length < 2) return '<th class="g-pay g-paid"></th>';
    const all = ids.every((id) => staffPaidFor(inv, id));
    return `<th class="g-pay g-paid"><button type="button" class="paid-all-btn" data-action="paid-all" data-all="${all ? 1 : 0}">${all ? "Unmark All" : "Mark All"}</button></th>`;
  };
  return `<table class="inv-people inv-labor ${paidCol ? "has-paid" : ""}">
    <colgroup><col /><col class="c-hours" /><col class="c-rate" /><col class="c-amt" /><col class="c-rate" /><col class="c-amt" /><col class="c-notes" /></colgroup>
    <thead>
      <tr class="inv-col-groups"><th></th><th></th><th colspan="2" class="g-bill">Billed to Client</th><th colspan="${paidCol ? 3 : 2}" class="g-pay">Staff Pay</th>${paidCol ? "" : "<th></th>"}</tr>
      <tr><th>Person</th><th class="num">Hours</th><th class="num g-bill">Rate</th><th class="num g-bill">Amount</th><th class="num g-pay">Rate</th><th class="num g-pay">Amount</th>${paidCol ? allPaidTh(rows) : "<th></th>"}</tr>
    </thead>
    <tbody>${rows.map((r) => {
      const notes = entries.filter((e) => e.personId === r.personId && e.note)
        .sort((a, b) => (a.date < b.date ? -1 : 1));
      const open = openNotes === r.personId;
      const billedPay = known && r.hours ? paidAmount(mine(entries, r.personId), ctx) : null;
      const hoursPay = known ? paidAmount([...mine(entries, r.personId), ...mine(unbilled, r.personId)], ctx) : null;
      const exp = sumExp(mine(staffExps, r.personId));
      return `<tr>
        <td>${personHtml(r.personId, r.name, people, "sm")}</td>
        <td class="num">${r.hours ? fmtHrs(r.hours) : dash}</td>
        <td class="num g-bill">${r.rate == null || !r.hours ? dash : formatCurrency(r.rate)}</td>
        <td class="num g-bill">${r.hours ? formatCurrency(r.total) : dash}</td>
        <td class="num g-pay">${billedPay == null ? dash : formatCurrency(billedPay / r.hours)}</td>
        <td class="num g-pay">${payCell(hoursPay, exp)}</td>
        ${paidCol ? paidCell(r.personId, r.name)
          : `<td class="num">${mode === "notes" && notes.length ? `<button type="button" class="link-btn" data-action="notes" data-person="${r.personId}">Notes (${notes.length}) <span class="chev ${open ? "up" : ""}">&#9662;</span></button>` : ""}</td>`}
      </tr>
      ${mode === "notes" && open && notes.length ? `<tr class="inv-notes"><td colspan="7">${notes.map((e) =>
        `<div><span>${shortDate(e.date)} · ${fmtHrs(Number(e.hours))} hrs</span>${esc(e.note)}</div>`).join("")}</td></tr>` : ""}`;
    }).join("")}
    <tr class="inv-people-total">
      <td>Total</td><td class="num">${fmtHrs(totalHours)}</td><td class="g-bill"></td>
      <td class="num g-bill">${formatCurrency(totalBilled)}</td><td class="g-pay"></td>
      <td class="num g-pay">${payCell(totalHoursPay, totalExp)}</td><td class="${paidCol ? "g-pay g-paid" : ""}"></td>
    </tr>
    ${totalHoursPay != null ? `<tr class="inv-overhead">
      <td colspan="3" title="Amount billed for hours minus staff pay for hours (expenses are passed through)">Left for Overhead</td>
      <td class="num">${formatCurrency(totalBilled - totalHoursPay)}</td><td colspan="3"></td>
    </tr>` : ""}
    ${totalExp ? `<tr class="inv-footnote"><td colspan="7">* Includes ${formatCurrency(totalExp)} in expenses, listed below.</td></tr>` : ""}</tbody>
  </table>`;
}

// "Also closes out 3 hrs not billed (Ann, Ben) · $240 pay" — hours a PM
// marked "No charge" that ride along with the invoice at $0.
function unbilledNoteHtml(unbilled, lead) {
  if (!unbilled || !unbilled.length) return "";
  const names = [...new Set(unbilled.map((e) => people.find((p) => p.id === e.personId)?.name).filter(Boolean))];
  return `<div class="inv-note inv-unbilled">${lead} ${fmtHrs(sumHours(unbilled))} hrs no charge (${esc(names.join(", "))})
    · ${formatCurrency(paidAmount(unbilled, { projects, people }))} pay, not charged to the client</div>`;
}

// The next invoice's # and billing period. The start and end dates pick
// which hours and expenses go on it; the text is how the period reads on the
// PDF ("November 2026"), always made from the dates so it matches what's billed.
function fieldsHtml(row) {
  const id = esc(row.project.id);
  return `<div class="inv-fields">
    <div class="inv-field">
      <label>Invoice #<input type="text" data-field="number" value="${esc(row.number)}" aria-describedby="invNumHint-${id}" /></label>
      <div class="inv-field-hint" id="invNumHint-${id}">${numberHintHtml(row)}</div>
    </div>
    <div class="inv-field">
      <label>Start date<input type="date" data-field="from" value="${esc(row.from || "")}" required aria-describedby="invStartHint-${id} invPeriodErr-${id}" /></label>
      <div class="inv-field-hint" id="invStartHint-${id}">${startHintHtml(row)}</div>
    </div>
    <div class="inv-field">
      <label>End date<input type="date" data-field="to" value="${esc(row.to || "")}" required aria-describedby="invEndHint-${id} invPeriodErr-${id}" /></label>
      <div class="inv-field-hint" id="invEndHint-${id}">${endHintHtml(row)}</div>
    </div>
    <div class="inv-field inv-field-locked">
      <span class="inv-field-lbl">Billing period on PDF</span>
      <span class="inv-field-val" id="invPdfPeriod-${id}">${row.label ? esc(row.label) : "—"}</span>
    </div>
  </div>
  <div class="inv-period-error" id="invPeriodErr-${id}" role="alert">${periodErrorText(row)}</div>`;
}

// Under the invoice # and start date, only when something's off: a number
// already used on another invoice, or a start date that leaves out older
// uninvoiced hours. Each has a button back to the default.
const WARN = '<span class="inv-warn-icon" aria-hidden="true">&#9888;</span>';
function numberHintHtml(row) {
  const num = row.number.trim();
  if (!num || num === row.defaultNumber || !invoices.some((i) => i.invoiceNumber === num)) return "";
  return `${WARN} Already used on another invoice.
    <button type="button" class="link-btn" data-action="number-default">Use ${esc(row.defaultNumber)}</button>`;
}

function startHintHtml(row) {
  if (!row.from || row.from <= row.earliest) return "";
  return `${WARN} Leaves out uninvoiced hours from ${esc(shortDate(row.earliest))}.
    <button type="button" class="link-btn" data-action="period-earliest">Start ${esc(shortDate(row.earliest))}</button>`;
}

// An end date set by hand stays until the invoice is made; this goes back
// to the usual one (the end of last month).
function endHintHtml(row) {
  if (!row.to || row.to === row.defaultTo) return "";
  return `<button type="button" class="link-btn" data-action="period-default-end">Use ${esc(shortDate(row.defaultTo))}</button>`;
}

// Saves a project's start or end date for its next invoice, a moment after
// it's typed or picked (or when the field is left). A date that matches the
// default is cleared instead, so the default can move on with the calendar.
const dateSaves = {};     // "projectId:field" -> timer
const SAVED_FIELD = { from: "nextInvoiceFrom", to: "nextInvoiceTo" };
function saveDate(projectId, field, { now = false } = {}) {
  const key = `${projectId}:${field}`;
  clearTimeout(dateSaves[key]);
  dateSaves[key] = setTimeout(async () => {
    delete dateSaves[key];
    const row = nextRows().find((r) => r.project.id === projectId);
    if (!row) return;
    const value = field === "from" ? row.from : row.to;
    if (!/^\d{4}-\d{2}-\d{2}$/.test(value || "") || value < "2000") return;
    const def = field === "from" ? row.earliest : row.defaultTo;
    const keep = value === def ? null : value;
    if ((row.project[SAVED_FIELD[field]] || null) === keep) return;
    try {
      await Projects.update(projectId, { [SAVED_FIELD[field]]: keep });
    } catch (err) {
      showToast("Couldn't save the date: " + err.message);
    }
  }, now ? 0 : 700);
}

// Back to a default date: forget what was typed and what was saved.
function resetDate(row, field) {
  const { [field]: _typed, ...rest } = drafts[row.project.id] || {};
  drafts[row.project.id] = rest;
  clearTimeout(dateSaves[`${row.project.id}:${field}`]);
  if (row.project[SAVED_FIELD[field]]) {
    Projects.update(row.project.id, { [SAVED_FIELD[field]]: null })
      .catch((err) => showToast("Couldn't save the date: " + err.message));
  }
}

function periodErrorText(row) {
  if (!row.from || !row.to) return "Pick a start date and an end date.";
  if (!row.validPeriod) return "The end date can't be before the start date.";
  return "";
}

// Subconsultants on the project with no sub expense added since its last
// invoice — a reminder before billing the client. Nothing goes on the
// client's invoice for them.
function missingSubsHtml(row) {
  const recorded = new Set([...row.exps, ...row.pendingExps].filter((e) => e.kind === "sub").map((e) => e.subId));
  const missing = (row.project.subconsultants || []).filter((sub) => sub.name && !recorded.has(sub.id));
  if (!missing.length) return "";
  return `<div class="inv-subs-missing">${missing.map((sub) => `<div>
      <span>No expense from <strong>${esc(sub.name)}</strong> added this period.</span>
      <button type="button" class="link-btn" data-action="record-sub" data-sub="${esc(sub.id)}">+ Sub Expense</button>
    </div>`).join("")}</div>`;
}

function detailHtml(row) {
  if (row.kind === "next") {
    const waiting = [
      row.pending.length ? `${fmtHrs(sumHours(row.pending))} hrs` : "",
      row.pendingExps.length ? `${formatCurrency(sumAmount(row.pendingExps))} in expenses` : "",
    ].filter(Boolean).join(" and ");
    const canCreate = row.entries.length || row.exps.length;
    return `${fieldsHtml(row)}
      ${row.entries.length || row.unbilled.length || staffExpsOf(row).length
        ? peopleHtml(row.key, row.entries, null, { unbilled: row.unbilled, staffExps: staffExpsOf(row), mode: "notes" }) : ""}
      ${unbilledNoteHtml(row.unbilled, "Also closes out")}
      ${expenseTableHtml(expenseRowsFor(row.project, row.exps), row.project.id)}
      ${missingSubsHtml(row)}
      <div class="inv-actions">
        ${waiting ? `<a class="entry-status warn inv-warn" href="approvals.html"><span class="entry-status-icon" aria-hidden="true">&#9888;</span>${waiting} awaiting approval won't be included &middot; <u>See approvals</u></a>` : ""}
        <span class="inv-sent-hint" id="invSentHint-${esc(row.project.id)}">${sentHintHtml(row)}</span>
        <button type="button" class="secondary" data-action="download" ${canCreate ? "" : "disabled"}>Download PDF</button>
        <span class="inv-sent-wrap" title="${esc(canCreate ? sentTip(row) : "")}"><button type="button" data-action="mark-sent" ${canCreate && downloadCurrent(row) ? "" : "disabled"}>Mark Invoice Sent</button></span>
      </div>`;
  }
  const inv = row.inv;
  const canPdf = !inv.historical && inv.taskRows && inv.laborRows;
  if (inv.void) {
    return `<div class="inv-note">${esc(inv.periodLabel || "")} &middot; Voided${inv.voidedDate ? " " + shortDate(inv.voidedDate) : ""} — its hours and expenses went back to Ready to Invoice.</div>
      ${expenseTableHtml(invoiceExpenseRows(row), row.project.id)}
      <div class="inv-actions">${canPdf ? '<button type="button" class="secondary" data-action="pdf">View PDF</button>' : ""}</div>`;
  }
  // Paid: client paid us, then staff are paid for it, person by person
  // (Paid checkboxes; Mark All in the Paid header does everyone).
  // Going back a step (Void, Undo) sits on the left; the next step on the right.
  const st = staffPaidState(row);
  const anyPaid = inv.staffPaid || st.paid > 0;
  const back = !inv.paid
    ? '<button type="button" class="btn-void" data-action="void">Void Invoice</button>'
    : anyPaid ? ""
      : '<button type="button" class="btn-undo" data-action="mark-unpaid">Undo Client Paid</button>';
  const next = !inv.paid ? '<button type="button" data-action="mark-paid">Mark Client Paid</button>' : "";
  const steps = inv.paid ? [
    `Client paid${inv.paidDate ? " " + shortDate(inv.paidDate) : ""}`,
    inv.staffPaid ? `Staff paid${inv.staffPaidDate ? " " + shortDate(inv.staffPaidDate) : ""}`
      : st.paid ? `${st.paid} of ${st.ids.length} staff paid` : "Staff not paid yet",
  ] : [];
  const note = [inv.periodLabel ? esc(inv.periodLabel) : "", ...steps].filter(Boolean).join(" &middot; ");
  return `${note ? `<div class="inv-note">${note}</div>` : ""}
    ${peopleHtml(row.key, row.entries, inv.laborRows, { unbilled: row.unbilled, staffExps: staffExpsOf(row), mode: inv.paid ? "paid" : "", inv })}
    ${unbilledNoteHtml(row.unbilled, "Closed out")}
    ${expenseTableHtml(invoiceExpenseRows(row), row.project.id)}
    <div class="inv-actions">
      ${back}
      ${canPdf ? '<button type="button" class="secondary" data-action="pdf">View PDF</button>' : ""}
      ${next}
    </div>`;
}

function render(force = false) {
  // Don't redraw under someone typing in an invoice # or billing period.
  if (!force && invoiceBody.contains(document.activeElement) && document.activeElement.matches("input:not([type=checkbox])")) {
    renderDeferred = true;
    return;
  }
  renderDeferred = false;

  renderSubInvoices();
  const next = nextRows();
  const past = invoiceRows();
  // 2 Sent (waiting on the client) → 3 Client Paid (staff paid person by person).
  const sent = past.filter((r) => !r.inv.void && !r.inv.paid);
  const voided = past.filter((r) => r.inv.void);
  const paidAll = past.filter((r) => !r.inv.void && r.inv.paid);
  renderPaidFilters(paidAll);
  const paid = paidAll.filter((r) => (inWhen(r) || staffOwed(r))
    && (!paidFilter.project || r.inv.projectId === paidFilter.project));
  voidCard.hidden = !voided.length;
  toggleVoidBtn.textContent = showVoid ? "Hide" : `Show (${voided.length})`;

  const money = (v) => (v == null ? "—" : formatCurrency(v));

  // Ready to Invoice: no date or # yet. Review opens the project.
  nextBody.innerHTML = next.length ? gridTable(next.map((row) => {
    const open = openRow === row.key;
    // Projects with only unapproved hours show those hours, and no amounts yet.
    const waiting = !row.entries.length && !row.exps.length;
    return {
      cls: `inv-row next ${open ? "open" : ""}`, key: row.key, open, detail: open ? detailHtml(row) : "",
      cells: [blank(), blank(), projectCell(row),
        !row.entries.length && !row.pending.length ? blank("num") : num(fmtHrs(sumHours(waiting ? row.pending : row.entries))),
        waiting ? blank("num") : num(`<strong>${formatCurrency(row.amount)}</strong>`),
        waiting ? blank("num") : num(money(staffPayOf(row))),
        num(statusHtml(row)),
        chevCell(open)],
    };
  }), totalCells(next.filter((r) => r.entries.length || r.exps.length).map((r) => ({ hours: sumHours(r.entries), amount: r.amount, pay: staffPayOf(r) }))))
    : '<div class="empty">Nothing to invoice.</div>';

  pastBody.innerHTML = sent.length ? invTable(sent)
    : `<div class="empty">${past.length ? "Nothing outstanding." : "No invoices yet."}</div>`;

  paidBody.innerHTML = paid.length ? invTable(paid)
    : `<div class="empty">${paidAll.length ? "None match." : "None yet."}</div>`;

  voidBody.innerHTML = showVoid && voided.length ? invTable(voided, false) : "";
}

// ---------- Shared table grid ----------
// Every panel uses the same eight columns at the same widths, so Date,
// Invoice #, Project, Hours, Amount, Staff Pay, Status and the action button
// line up all the way down the page. Projects use their short names.
const GRID = `<colgroup><col class="g-date" /><col class="g-num" /><col class="g-proj" /><col class="g-hrs" /><col class="g-amt" /><col class="g-pay" /><col class="g-status" /><col class="g-chev" /></colgroup>`;
const GRID_HEAD = `<thead><tr><th>Date</th><th>Invoice #</th><th>Project</th><th class="num">Hours</th><th class="num">Amount</th><th class="num">Staff Pay</th><th class="num">Status</th><th></th></tr></thead>`;
// Rows open with this arrow; the buttons (Mark Invoice Sent, Mark Paid…) are inside,
// so nothing gets clicked by accident.
const chevCell = (open) => `<td class="num"><span class="chev ${open ? "up" : ""}">&#9662;</span></td>`;
const blank = (cls = "") => `<td class="blank ${cls}">—</td>`;
const num = (html) => `<td class="num">${html}</td>`;
function projectCell(row, extra = "") {
  const name = row.project ? row.project.name : (row.inv && row.inv.projectName) || "Project";
  const short = row.project ? projectShortName(row.project) : name;
  return `<td class="proj" title="${esc(name)}"><span class="pay-dot" style="--c:${row.project ? projectColor(row.project.id) : "var(--grey-light)"};"></span>${esc(short)}${extra}</td>`;
}
// Total row from [{ hours, amount, pay }]; Hours/Staff Pay left blank when
// none of the rows have them.
function totalCells(items) {
  if (!items.length) return "";
  const sum = (k) => items.reduce((s, i) => s + (i[k] || 0), 0);
  const has = (k) => items.some((i) => i[k] != null);
  return `<td colspan="3">Total</td>
    <td class="num">${has("hours") ? fmtHrs(sum("hours")) : ""}</td>
    <td class="num">${formatCurrency(sum("amount"))}</td>
    <td class="num">${has("pay") ? formatCurrency(sum("pay")) : ""}</td><td colspan="2"></td>`;
}

// rows: [{ cls, key, open, cells: [8 <td>s], detail }]
function gridTable(rows, total = "") {
  return `<div class="pay-scroll"><table class="pay-table inv-table inv-grid">${GRID}${GRID_HEAD}
    <tbody>${rows.map((r) => `<tr class="${r.cls}" ${r.key ? `data-row="${esc(r.key)}" tabindex="0" aria-expanded="${openRow === r.key}"` : ""}>${r.cells.join("")}</tr>
      ${r.detail ? `<tr class="inv-detail"><td colspan="8">${r.detail}</td></tr>` : ""}`).join("")}
    ${total ? `<tr class="inv-total-row">${total}</tr>` : ""}</tbody>
  </table></div>`;
}

// Sent, Client Paid, Staff Paid and Void.
function invTable(rows, withTotal = true) {
  return gridTable(rows.map((row) => {
    const open = openRow === row.key;
    return {
      cls: `inv-row ${open ? "open" : ""} ${row.inv.void ? "void-row" : ""}`, key: row.key, open,
      detail: open ? detailHtml(row) : "",
      cells: [`<td>${shortDate(row.inv.date)}</td>`, `<td>${esc(row.inv.invoiceNumber)}</td>`, projectCell(row),
        num(fmtHrs(row.hours)),
        num(`<strong>${formatCurrency(row.amount)}</strong>`),
        num(staffPayOf(row) == null ? "—" : formatCurrency(staffPayOf(row))),
        num(statusHtml(row)),
        chevCell(open)],
    };
  }), withTotal ? totalCells(rows.map((r) => ({ hours: r.hours, amount: r.amount, pay: staffPayOf(r) }))) : "");
}

// What staff are paid for an invoice (or the next one): everyone's hours on
// it (no-charge hours too) plus staff expenses paid back with it. null for old
// imported invoices with no hours on record.
function staffPayOf(row) {
  const linked = [...row.entries, ...row.unbilled];
  const exps = staffExpsOf(row);
  if (!linked.length && !exps.length) return null;
  return paidAmount(linked, { projects, people }) + exps.reduce((s, e) => s + Number(e.amount || 0), 0);
}

// ---------- Subconsultant expenses ----------
// Sub expenses (bills received from subconsultants): added here (or on the Projects
// tab), then billed to the client on that project's next invoice, then paid to
// the sub. Same grid as the invoices: the sub and description sit under the
// project; Hours and Staff Pay don't apply.
function renderSubInvoices() {
  const subs = expenses.filter((e) => e.kind === "sub").sort((a, b) => (a.date < b.date ? 1 : -1));
  if (!subs.length) {
    subBody.innerHTML = '<div class="empty">None yet.</div>';
    return;
  }
  subBody.innerHTML = gridTable(subs.map((e) => {
    const project = projects.find((p) => p.id === e.projectId);
    const sub = (project?.subconsultants || []).find((x) => x.id === e.subId);
    const inv = e.invoiceId && invoices.find((i) => i.id === e.invoiceId);
    // Same colors as the invoice steps.
    const status = e.subPaid
      ? `<span class="pay-status paid">Sub paid${e.subPaidDate ? " " + shortDate(e.subPaidDate) : ""}</span>`
      : inv && inv.paid
        ? '<span class="pay-status due">Client paid</span>'
        : e.invoiced
          ? '<span class="pay-status invoiced">Outstanding</span>'
          : '<span class="pay-status ready">Not invoiced</span>';
    const what = [sub ? sub.name : "", e.description].filter(Boolean).map(esc).join(" · ");
    const key = `sub:${e.id}`;
    const open = openRow === key;
    // Undo on the left, next step on the right (like the invoices).
    const detail = `<div class="inv-actions">
        ${e.subPaid ? `<button type="button" class="btn-undo" data-action="sub-unpaid" data-id="${e.id}">Undo Sub Paid</button>` : ""}
        ${e.invoiced ? "" : `<button type="button" class="secondary" data-action="edit-sub" data-id="${e.id}">Edit</button>`}
        ${e.subPaid ? "" : `<button type="button" data-action="sub-paid" data-id="${e.id}">Mark Sub Paid</button>`}
      </div>`;
    return {
      cls: `inv-row inv-subrow ${open ? "open" : ""}`, key, open, detail: open ? detail : "",
      cells: [`<td>${shortDate(e.date)}</td>`, inv ? `<td>${esc(inv.invoiceNumber)}</td>` : blank(),
        projectCell({ project, inv: { projectName: "Project" } }, what ? `<span class="inv-sub-what">${what}</span>` : ""),
        "<td></td>", num(`<strong>${formatCurrency(e.amount)}</strong>`), "<td></td>",
        num(status),
        chevCell(open)],
    };
  }), totalCells(subs.map((e) => ({ amount: Number(e.amount || 0) }))));
}

const subEditor = createExpenseEditor({
  getData: () => ({ people, projects }),
  sessionPersonId,
  projectChoices: () => billableProjects().filter((p) => !p.closed && (p.subconsultants || []).length),
  canPickPayer: () => false,
});

document.getElementById("recordSubInvoice").addEventListener("click", () => {
  if (!billableProjects().some((p) => (p.subconsultants || []).length)) {
    return showToast("Add subconsultants to a project first (Projects → Edit Tasks & Budgets).");
  }
  subEditor.open(null, { kind: "sub" });
});

subBody.addEventListener("click", async (e) => {
  const btn = e.target.closest("[data-action]");
  if (!btn) return;
  const rec = expenses.find((x) => x.id === btn.dataset.id);
  if (!rec) return;
  if (btn.dataset.action === "edit-sub") return subEditor.open(rec);
  const paying = btn.dataset.action === "sub-paid";
  if (!paying && !(await confirmDialog("It goes back to owed to the subconsultant.", { title: "Mark as not paid yet?", confirmText: "Undo paid" }))) return;
  try {
    await Expenses.update(rec.id, { subPaid: paying, subPaidDate: paying ? new Date().toISOString() : null });
    showToast(paying ? "Marked paid to sub." : "Marked not paid.");
  } catch (err) {
    showToast("Error: " + err.message);
  }
});

function currentRow() {
  return [...nextRows(), ...invoiceRows()].find((r) => r.key === openRow);
}

invoiceBody.addEventListener("focusout", (e) => {
  const [openKind, openId] = (openRow || "").split(":");
  if (e.target.type === "date" && openKind === "next" && SAVED_FIELD[e.target.dataset.field]) {
    saveDate(openId, e.target.dataset.field, { now: true });
  }
  // Tabbing from a date to another field redraws now, so the tables match the
  // dates, and keeps focus on the field Tab moved to.
  const nextField = e.relatedTarget?.dataset?.field;
  if (e.target.type === "date" && nextField && invoiceBody.contains(e.relatedTarget)) {
    setTimeout(() => {
      render(true);
      invoiceBody.querySelector(`input[data-field="${nextField}"]`)?.focus();
    }, 0);
    return;
  }
  setTimeout(() => { if (renderDeferred && !invoiceBody.contains(document.activeElement)) render(); }, 0);
});

invoiceBody.addEventListener("input", (e) => {
  const field = e.target.dataset.field;
  if (!field || !openRow) return;
  const [kind, id] = openRow.split(":");
  if (kind !== "next") return;
  drafts[id] = { ...(drafts[id] || {}), [field]: e.target.value };
  const row = currentRow();
  if (!row) return;
  syncSentButton(row);
  if (field === "number") {
    const numHint = invoiceBody.querySelector(`#invNumHint-${CSS.escape(id)}`);
    if (numHint) numHint.innerHTML = numberHintHtml(row);
    return;
  }
  // While a date is being typed, update the start date's hint, any date
  // error and the PDF text right away; the tables redraw when the field is left.
  saveDate(id, field);
  const hint = invoiceBody.querySelector(`#invStartHint-${CSS.escape(id)}`);
  if (hint) hint.innerHTML = startHintHtml(row);
  const endHint = invoiceBody.querySelector(`#invEndHint-${CSS.escape(id)}`);
  if (endHint) endHint.innerHTML = endHintHtml(row);
  const err = invoiceBody.querySelector(".inv-period-error");
  if (err) err.textContent = periodErrorText(row);
  const pdfPeriod = invoiceBody.querySelector(`#invPdfPeriod-${CSS.escape(id)}`);
  if (pdfPeriod) pdfPeriod.textContent = row.label || "—";
});

// A date picked from the calendar redraws the invoice at once. A date being
// typed waits until the field is left (Enter, Tab or a click elsewhere), so
// the redraw doesn't jump the cursor back to the month.
let lastDateKey = 0;
invoiceBody.addEventListener("change", (e) => {
  if (e.target.matches("input.paid-check")) {
    const row = currentRow();
    if (row && row.inv) togglePersonPaid(row, e.target.dataset.person);
    return;
  }
  const field = e.target.dataset.field;
  if (e.target.type !== "date" || !field || Date.now() - lastDateKey < 1000) return;
  render(true);
  invoiceBody.querySelector(`input[data-field="${field}"]`)?.focus();
});

invoiceBody.addEventListener("keydown", (e) => {
  if (e.target.type === "date") lastDateKey = Date.now();
  if (e.key === "Enter" && e.target.dataset.field) e.target.blur();
  // Rows open from the keyboard too (W26).
  if ((e.key === "Enter" || e.key === " ") && e.target.matches("tr.inv-row[data-row]")) {
    e.preventDefault();
    const key = e.target.dataset.row;
    openRow = openRow === key ? null : key;
    openNotes = null;
    render();
    [...invoiceBody.querySelectorAll("tr[data-row]")].find((t) => t.dataset.row === key)?.focus();
  }
});

invoiceBody.addEventListener("click", async (e) => {
  const btn = e.target.closest("button[data-action]");
  if (!btn) {
    const tr = e.target.closest("tr.inv-row");
    if (tr) {
      openRow = openRow === tr.dataset.row ? null : tr.dataset.row;
      openNotes = null;
      render();
    }
    return;
  }
  const row = currentRow();
  const action = btn.dataset.action;
  if (action === "notes") {
    openNotes = openNotes === btn.dataset.person ? null : btn.dataset.person;
    render();
    return;
  }
  // A row's own Mark Client Paid / Mark Staff Paid button (works without
  // opening the row).
  if (action === "mark-paid" && btn.dataset.id) {
    const inv = invoices.find((i) => i.id === btn.dataset.id);
    if (!inv) return;
    return markPaid(inv);
  }
  if (!row) return;
  if (action === "download") return downloadInvoice(row);
  if (action === "mark-sent") return markSent(row);
  // Back to the default start date or invoice #; focus goes to that field.
  if (action === "period-earliest" || action === "period-default-end" || action === "number-default") {
    const field = { "period-earliest": "from", "period-default-end": "to", "number-default": "number" }[action];
    resetDate(row, field);
    render(true);
    invoiceBody.querySelector(`input[data-field="${field}"]`)?.focus();
    return;
  }
  if (action === "record-sub") return subEditor.open(null, { kind: "sub", projectId: row.project.id, subId: btn.dataset.sub });
  if (action === "pdf") return viewPdf(row.inv, btn);
  if (action === "paid-all") return btn.dataset.all === "1" ? markStaffUnpaid(row.inv) : markStaffPaid(row.inv);
  if (action === "mark-paid") return markPaid(row.inv);
  if (action === "mark-unpaid") return markUnpaid(row.inv);
  if (action === "void") return voidInvoice(row.inv);
});

// Client Paid filters: year and project.
function monthsAgo(n) {
  const d = new Date();
  d.setMonth(d.getMonth() - n);
  return toISODate(d);
}

function inWhen(r) {
  const date = String(r.inv.date || "");
  const w = paidFilter.when;
  if (!w) return true;
  if (w === "6m" || w === "12m") return date >= monthsAgo(parseInt(w, 10));
  return date.startsWith(w);
}

function staffOwed(r) {
  if (r.inv.staffPaid) return false;
  const st = staffPaidState(r);
  return st.paid < st.ids.length;
}

function renderPaidFilters(rows) {
  const years = [...new Set(rows.map((r) => String(r.inv.date || "").slice(0, 4)).filter(Boolean))].sort().reverse();
  const projs = [...new Map(rows.filter((r) => r.project).map((r) => [r.project.id, r.project])).values()];
  if (/^\d{4}$/.test(paidFilter.when) && !years.includes(paidFilter.when)) paidFilter.when = "6m";
  if (paidFilter.project && !projs.some((p) => p.id === paidFilter.project)) paidFilter.project = "";
  const opts = [["6m", "Last 6 months"], ["12m", "Last 12 months"], ...years.map((y) => [y, y]), ["", "All"]];
  paidYearSel.innerHTML = opts.map(([v, label]) =>
    `<option value="${v}" ${v === paidFilter.when ? "selected" : ""}>${label}</option>`).join("");
  paidProjectSel.innerHTML = `<option value="">All projects</option>${sortProjects(projs).map((p) =>
    `<option value="${esc(p.id)}" ${p.id === paidFilter.project ? "selected" : ""}>${esc(projectShortName(p))}</option>`).join("")}`;
}
paidYearSel.addEventListener("change", () => { paidFilter.when = paidYearSel.value; openRow = null; render(true); });
paidProjectSel.addEventListener("change", () => { paidFilter.project = paidProjectSel.value; openRow = null; render(true); });

toggleVoidBtn.addEventListener("click", () => {
  showVoid = !showVoid;
  render();
});

// ---------- Shared invoice math ----------
function computeInvoiceData(project, entries, exps = []) {
  const projectTasks = tasks.filter((t) => t.projectId === project.id);
  const allEntriesForProject = timeEntries.filter((e) => e.projectId === project.id);

  const taskRows = projectTasks.map((t) => {
    const budget = Number(t.budget || 0);
    const billed = allEntriesForProject
      .filter((e) => e.taskId === t.id && e.invoiced)
      .reduce((s, e) => s + Number(e.hours || 0) * entryRate(e), 0);
    const current = entries
      .filter((e) => e.taskId === t.id)
      .reduce((s, e) => s + Number(e.hours || 0) * entryRate(e), 0);
    const pct = budget > 0 ? Math.round(((billed + current) / budget) * 100) : 0;
    const remaining = budget - billed - current;
    return { name: t.name, budget, billed, current, pct, remaining };
  });

  const feeTotal = taskRows.reduce((s, r) => s + r.budget, 0);
  const billedTotal = taskRows.reduce((s, r) => s + r.billed, 0);
  const currentTotal = taskRows.reduce((s, r) => s + r.current, 0);
  const remainingTotal = taskRows.reduce((s, r) => s + r.remaining, 0);
  const pctTotal = feeTotal > 0 ? Math.round(((billedTotal + currentTotal) / feeTotal) * 100) : 0;

  const laborRows = groupByPerson(entries);
  const laborTotal = laborRows.reduce((s, r) => s + r.total, 0);

  // Expenses: project expenses budget + subconsultant budgets.
  const expBudget = Number(project.expenseBudget || 0) +
    (project.subconsultants || []).reduce((t, sub) => t + Number(sub.budget || 0), 0);
  const expBilled = sumAmount(expenses.filter((e) => e.projectId === project.id && e.invoiced));
  const expCurrent = sumAmount(exps);
  const expenseSummary = {
    budget: expBudget, billed: expBilled, current: expCurrent,
    remaining: expBudget - expBilled - expCurrent,
    pct: expBudget > 0 ? Math.round(((expBilled + expCurrent) / expBudget) * 100) : 0,
  };
  const expenseRows = expenseRowsFor(project, exps);

  return {
    taskRows, feeTotal, billedTotal, currentTotal, remainingTotal, pctTotal, laborRows, laborTotal,
    expenseSummary, expenseRows, expenseTotal: expCurrent, workRows: workRowsFor(project, entries),
  };
}

// ---------- PDF generation ----------
// The logo, shrunk to print size (about 1 inch) as a compressed JPEG on
// white. Embedding the full-size PNG made every invoice tens of megabytes.
let logoPromise = null;
function loadLogo() {
  if (!logoPromise) {
    logoPromise = new Promise((resolve, reject) => {
      const img = new Image();
      img.onload = () => {
        const size = 300;
        const canvas = document.createElement("canvas");
        canvas.width = size;
        canvas.height = size;
        const ctx = canvas.getContext("2d");
        ctx.fillStyle = "#fff";
        ctx.fillRect(0, 0, size, size);
        ctx.drawImage(img, 0, 0, size, size);
        resolve(canvas.toDataURL("image/jpeg", 0.9));
      };
      img.onerror = reject;
      img.src = "Place%20Builder%20Logo.png";
    });
  }
  return logoPromise;
}

// The PDF's built-in font can't draw some characters (en/em dashes, curly
// quotes, emoji…); swap in plain ones.
function pdfText(text) {
  return String(text || "")
    .replace(/[–—]/g, "-").replace(/[‘’]/g, "'").replace(/[“”]/g, '"').replace(/…/g, "...")
    .replace(/[^\x20-\x7E\xA0-\xFF\n]/g, "");
}

// The top of a summary page (Work Summary, Expense Summary): its title, the
// logo, and the project, period and invoice # under it.
async function summaryHead(doc, title, data, { marginX, rightX }) {
  doc.addPage();
  doc.setFont(undefined, "bold");
  doc.setFontSize(22);
  doc.setTextColor(...PURPLE);
  doc.text(title, marginX, 24);
  try {
    const logoData = await loadLogo();
    doc.addImage(logoData, "JPEG", rightX - 26, 6, 26, 26, "pb-logo");
  } catch (err) {
    // logo is a nice-to-have
  }
  doc.setFont(undefined, "normal");
  doc.setFontSize(9);
  doc.setTextColor(80, 80, 80);
  doc.text(pdfText(`${data.project.name}  |  ${data.periodLabel}  |  Invoice #${data.invoiceNumber}`), marginX, 31);
}

// Part 2, the Work Summary: what was done, grouped by task — each entry's
// date, person, hours and note.
async function addWorkSummaryPage(doc, data, { marginX, rightX, tableStyles, headStyles }) {
  await summaryHead(doc, "WORK SUMMARY", data, { marginX, rightX });
  const body = [];
  const groupRows = new Set();
  data.workRows.forEach((g) => {
    groupRows.add(body.length);
    body.push([{ content: pdfText(`${g.task}  (${(Math.round(g.hours * 100) / 100).toFixed(2)} hrs)`), colSpan: 4 }]);
    g.items.forEach((it) => body.push([
      formatShortMDY(new Date(it.date + "T00:00:00")),
      pdfText(it.name),
      it.hours.toFixed(2),
      pdfText(it.note) || "-",
    ]));
  });

  doc.autoTable({
    startY: 38,
    theme: "grid",
    head: [["Date", "Staff", "Hours", "Work Performed"]],
    body,
    styles: { ...tableStyles, valign: "top" },
    headStyles,
    columnStyles: {
      0: { cellWidth: 20 },
      1: { cellWidth: 32 },
      2: { cellWidth: 14, halign: "right" },
      3: { cellWidth: "auto" },
    },
    didParseCell: (hd) => {
      if (hd.section === "body" && groupRows.has(hd.row.index)) {
        hd.cell.styles.fontStyle = "bold";
        hd.cell.styles.fillColor = [240, 232, 245];
      }
    },
  });
}

// Part 3, the Expense Summary: every expense on the invoice, project
// expenses then subconsultants, and a total. With receipts
// (data.receiptSheetOf), a Receipt column gives the page each receipt is on;
// "N/A" where none is needed; the receipts follow these pages. Returns where those page numbers go,
// since the page count isn't known until the whole invoice is drawn:
// [{ page, x, y, w, h, sheet }], sheet = the receipt sheet (0 = the first).
async function addExpenseSummaryPage(doc, data, { marginX, rightX, tableStyles, headStyles }) {
  const rows = data.expenseRows || [];
  await summaryHead(doc, "EXPENSE SUMMARY", data, { marginX, rightX });
  const sheetOf = data.receiptSheetOf;
  const ordered = [...rows.filter((r) => !isSubLine(r)), ...rows.filter(isSubLine)];
  const body = ordered.map((r) => {
    const detail = expenseParts(r).detail;
    const qty = qtyOf(r);
    const line = [
      r.date ? formatShortMDY(new Date(String(r.date).slice(0, 10) + "T00:00:00")) : "",
      pdfText(expenseParts(r).category),
      pdfText(qty ? [detail, `(${qty})`].filter(Boolean).join(" ") : detail) || "-",
      formatCurrency(r.amount),
    ];
    // No receipt: "N/A" where none is needed (mileage, subs); blank where one
    // is missing (the Invoices page flags those, not the client's copy).
    if (sheetOf) line.push(sheetOf(r) == null && !data.receiptNeeded(r) ? "N/A" : "");
    return line;
  });
  const totalRow = body.length;
  const total = rows.reduce((t, r) => t + Number(r.amount || 0), 0);
  body.push(sheetOf ? [{ content: "Expense Total", colSpan: 3 }, formatCurrency(total), ""] : [{ content: "Expense Total", colSpan: 3 }, formatCurrency(total)]);
  const marks = [];
  const amountCol = 3;
  doc.autoTable({
    startY: 38,
    theme: "grid",
    head: [["Date", "Category", "Description", "Amount", ...(sheetOf ? ["Receipt"] : [])]],
    body,
    styles: { ...tableStyles, valign: "top" },
    headStyles,
    columnStyles: {
      0: { cellWidth: 20 },
      1: { cellWidth: 30 },
      2: { cellWidth: "auto" },
      3: { cellWidth: 24, halign: "right" },
      4: { cellWidth: 18, halign: "center" },
    },
    didParseCell: (hd) => {
      if (hd.section === "head" && hd.column.index === amountCol) hd.cell.styles.halign = "right";
      if (hd.section === "body" && hd.row.index === totalRow) {
        hd.cell.styles.fontStyle = "bold";
        hd.cell.styles.fillColor = [246, 246, 248];
      }
    },
    didDrawCell: (hd) => {
      if (!sheetOf || hd.section !== "body" || hd.column.index !== 4 || hd.row.index >= totalRow) return;
      const sheet = sheetOf(ordered[hd.row.index]);
      if (sheet == null) return;
      const { x, y, width: w, height: h } = hd.cell;
      marks.push({ page: doc.internal.getCurrentPageInfo().pageNumber, x, y, w, h, sheet });
    },
  });
  return marks;
}

async function buildPdf(data) {
  const { jsPDF } = window.jspdf;
  // US letter, the same as the receipt pages that follow.
  const doc = new jsPDF({ format: "letter" });
  const pageWidth = doc.internal.pageSize.getWidth();
  const pageHeight = doc.internal.pageSize.getHeight();
  const marginX = 14;
  const rightX = pageWidth - marginX;
  // Page 1's tables have set column widths; the first column takes what's left.
  const firstCol = (rest) => rightX - marginX - rest - 0.25;   // autoTable keeps a hair more margin than 14 mm

  doc.setFont(undefined, "bold");
  doc.setFontSize(26);
  doc.setTextColor(...PURPLE);
  doc.text("INVOICE", marginX, 24);

  if (IS_STAGING) {
    doc.setFontSize(10);
    doc.setTextColor(200, 40, 40);
    doc.text("STAGING TEST - not a real invoice", marginX, 31);
  }

  try {
    const logoData = await loadLogo();
    doc.addImage(logoData, "JPEG", rightX - 26, 6, 26, 26, "pb-logo");
  } catch (err) {
    // logo is a nice-to-have; continue without it if it fails to load
  }

  const tableStyles = {
    fontSize: 8,
    cellPadding: { top: 1, right: 2, bottom: 1, left: 2 },
    lineColor: [0, 0, 0],
    lineWidth: 0.1,
    textColor: [0, 0, 0],
  };
  const headStyles = { fillColor: PURPLE, textColor: 255, fontStyle: "bold", fontSize: 8 };

  let y = 36;
  doc.setFillColor(...PURPLE);
  doc.rect(marginX, y, rightX - marginX, 5, "F");
  doc.setFontSize(8.5);
  doc.setFont(undefined, "bold");
  doc.setTextColor(255, 255, 255);
  doc.text("BILL TO", marginX + 2, y + 3.6);
  doc.text("DETAILS", marginX + 100, y + 3.6);

  y += 11;
  doc.setTextColor(0, 0, 0);
  doc.setFont(undefined, "normal");
  doc.setFontSize(9);
  const billLines = [
    data.project.billToName, data.project.billToTitle, data.project.billToCompany,
    data.project.billToAddress1, data.project.billToAddress2, data.project.billToEmail,
  ].filter(Boolean).map(pdfText);
  billLines.forEach((line, i) => doc.text(line, marginX, y + i * 5));

  const detailsLabelX = marginX + 100;
  const details = [
    ["Inv. #", data.invoiceNumber],
    ["Date", formatShortMDY(data.invoiceDate)],
    ["Due", formatShortMDY(data.dueDate)],
    ["Project", data.project.name],
    // The PDF's built-in font can't draw en/em dashes, so use plain hyphens.
    ["Period", data.periodLabel.replace(/[–—]/g, "-")],
  ];
  if (data.project.projectNumber) {
    details.push(["Project #", data.project.projectNumber]);
  }
  doc.setFont(undefined, "bold");
  const maxLabelWidth = Math.max(...details.map(([label]) => doc.getTextWidth(label)));
  const detailsValueX = detailsLabelX + maxLabelWidth + 3;
  details.forEach(([label, value], i) => {
    doc.setFont(undefined, "bold");
    doc.text(label, detailsLabelX, y + i * 5);
    doc.setFont(undefined, "normal");
    doc.text(String(value), detailsValueX, y + i * 5);
  });

  y += Math.max(billLines.length, details.length) * 5 + 6;

  const summaryBody = data.taskRows.map((r) => [
    r.name,
    formatCurrency(r.budget),
    r.billed ? formatCurrency(r.billed) : "",
    r.current ? formatCurrency(r.current) : "",
    r.budget > 0 ? `${r.pct}%` : "",
    formatCurrency(r.remaining),
  ]);
  const feeTotalRowIndex = summaryBody.length;
  summaryBody.push(["Fee Total", formatCurrency(data.feeTotal), formatCurrency(data.billedTotal), formatCurrency(data.currentTotal), `${data.pctTotal}%`, formatCurrency(data.remainingTotal)]);
  const exp = data.expenseSummary || { budget: 0, billed: 0, current: data.expenseTotal || 0, remaining: 0, pct: 0 };
  const money = (v) => (v ? formatCurrency(v) : "");
  summaryBody.push(["Expense Total", money(exp.budget), money(exp.billed), money(exp.current), exp.budget > 0 ? `${exp.pct}%` : "", money(exp.remaining)]);
  const projectTotalRowIndex = summaryBody.length;
  const projBudget = data.feeTotal + exp.budget;
  const projBilled = data.billedTotal + exp.billed;
  const projCurrent = data.currentTotal + exp.current;
  const projPct = projBudget > 0 ? Math.round(((projBilled + projCurrent) / projBudget) * 100) : 0;
  summaryBody.push(["Project Total", formatCurrency(projBudget), formatCurrency(projBilled), formatCurrency(projCurrent), `${projPct}%`, formatCurrency(projBudget - projBilled - projCurrent)]);

  const summaryLastCol = 5;
  doc.autoTable({
    startY: y,
    theme: "grid",
    head: [["Project Summary", "Budget", "Previously Billed", "Current Invoice", "% Complete", "Remaining"]],
    body: summaryBody,
    styles: tableStyles,
    headStyles,
    columnStyles: {
      0: { cellWidth: firstCol(23 + 27 + 27 + 20 + 23) },
      1: { cellWidth: 23, halign: "right" },
      2: { cellWidth: 27, halign: "right" },
      3: { cellWidth: 27, halign: "right" },
      4: { cellWidth: 20, halign: "right" },
      5: { cellWidth: 23, halign: "right" },
    },
    didParseCell: (hd) => {
      if (hd.section !== "body") return;
      if (hd.column.index === 3) {
        hd.cell.styles.fillColor = [247, 240, 250];
      }
      if (hd.row.index === feeTotalRowIndex || hd.row.index === projectTotalRowIndex) {
        hd.cell.styles.fontStyle = "bold";
        hd.cell.styles.fillColor = [246, 246, 248];
      }
      if (hd.row.index === projectTotalRowIndex && hd.column.index === 3) {
        hd.cell.styles.fillColor = [225, 225, 230];
      }
    },
    didDrawCell: (hd) => {
      if (hd.section === "body" && hd.column.index === summaryLastCol &&
          (hd.row.index === feeTotalRowIndex || hd.row.index === projectTotalRowIndex)) {
        doc.setDrawColor(0, 0, 0);
        doc.setLineWidth(0.5);
        doc.line(marginX, hd.cell.y, rightX, hd.cell.y);
      }
    },
  });

  y = doc.lastAutoTable.finalY + 8;

  // Labor: one total (who worked and when is on the Work Summary page).
  doc.autoTable({
    startY: y,
    theme: "grid",
    head: [["Labor", "Total"]],
    body: [["Labor Total", formatCurrency(data.laborTotal)]],
    styles: tableStyles,
    headStyles,
    columnStyles: {
      0: { cellWidth: firstCol(24) },
      1: { cellWidth: 24, halign: "right" },
    },
    didParseCell: (hd) => {
      if (hd.section === "body") {
        hd.cell.styles.fontStyle = "bold";
        hd.cell.styles.fillColor = [246, 246, 248];
      }
    },
  });

  y = doc.lastAutoTable.finalY + 8;

  const expenseTotal = data.expenseTotal || 0;
  // Expenses: one line per group ("Travel"); the details are on the Work Summary page.
  const expenseLines = expenseGroupsOf(data.expenseRows || []).map((g) => [pdfText(g.group), formatCurrency(g.amount)]);
  const expenseTotalRowIndex = expenseLines.length || 1;
  doc.autoTable({
    startY: y,
    theme: "grid",
    head: [["Expenses (Category)", "Total"]],
    body: [
      ...(expenseLines.length ? expenseLines : [["", ""]]),
      ["Expense Total", expenseTotal ? formatCurrency(expenseTotal) : "-"],
    ],
    styles: tableStyles,
    headStyles,
    columnStyles: {
      0: { cellWidth: firstCol(24) },
      1: { cellWidth: 24, halign: "right" },
    },
    didParseCell: (hd) => {
      if (hd.section === "body" && hd.row.index === expenseTotalRowIndex) {
        hd.cell.styles.fontStyle = "bold";
        hd.cell.styles.fillColor = [246, 246, 248];
      }
    },
    didDrawCell: (hd) => {
      if (hd.section === "body" && hd.column.index === 1 && hd.row.index === expenseTotalRowIndex) {
        doc.setDrawColor(0, 0, 0);
        doc.setLineWidth(0.5);
        doc.line(marginX, hd.cell.y, rightX, hd.cell.y);
      }
    },
  });

  y = doc.lastAutoTable.finalY + 10;

  doc.setFillColor(...PURPLE);
  doc.rect(marginX, y, rightX - marginX, 7, "F");
  doc.setTextColor(255, 255, 255);
  doc.setFont(undefined, "bold");
  doc.setFontSize(11);
  doc.text("AMOUNT DUE", marginX + 2, y + 5);
  doc.text(formatCurrency(data.laborTotal + expenseTotal), rightX - 2, y + 5, { align: "right" });

  y += 16;
  doc.setTextColor(0, 0, 0);
  doc.setFontSize(9);
  doc.setFont(undefined, "bold");
  doc.text("Please Send Payment To:", marginX, y);
  doc.setFont(undefined, "normal");
  doc.text(FIRM.name, marginX, y + 4.3);
  doc.text(FIRM.address1, marginX, y + 8.6);
  doc.text(FIRM.address2, marginX, y + 12.9);

  const disclaimerY = pageHeight - 30;
  doc.setFontSize(9);
  doc.setTextColor(80, 80, 80);
  doc.text("If you have any questions about this invoice, please contact", pageWidth / 2, disclaimerY, { align: "center" });
  doc.setFont(undefined, "bold");
  doc.setTextColor(0, 0, 0);
  doc.text(`${FIRM.contactName} at ${FIRM.contactPhone} or ${FIRM.contactEmail}`, pageWidth / 2, disclaimerY + 5, { align: "center" });

  const parts = { marginX, rightX, tableStyles, headStyles };
  if (data.workRows && data.workRows.length) await addWorkSummaryPage(doc, data, parts);
  const marks = data.expenseRows && data.expenseRows.length ? await addExpenseSummaryPage(doc, data, parts) : [];
  // Each receipt's page: after this file's own pages come the receipt sheets.
  const own = doc.internal.getNumberOfPages();
  doc.setFont(undefined, "normal");
  doc.setFontSize(8);
  doc.setTextColor(0, 0, 0);
  marks.forEach((m) => {
    doc.setPage(m.page);
    // Top-aligned with the row's other text (cell padding: 1 mm).
    doc.text(`p. ${own + 1 + m.sheet}`, m.x + m.w / 2, m.y + 1, { align: "center", baseline: "top" });
  });

  const periodKey = `${data.invoiceDate.getFullYear()}.${String(data.invoiceDate.getMonth() + 1).padStart(2, "0")}`;
  return { doc, filename: `${IS_STAGING ? "STAGING_" : ""}Place Builders Invoice_${data.project.name}_${periodKey}.pdf` };
}

// Receipts read while this page is open, by file, so a second View PDF
// doesn't download them again.
const fetchedReceipts = new Map();
const BIG_PDF = 20 * 1024 * 1024;   // past this, too big for most email

// The whole invoice PDF: the invoice, the Work Summary, the Expense Summary,
// then the receipts, with page numbers. exps: the invoice's expense records
// (where the receipts come from). Returns { blob, filename, failed }.
async function invoicePdf(data, exps) {
  const withReceipts = receiptsEnabled && exps.length > 0;
  const prep = await prepareInvoiceReceipts(withReceipts ? exps : [], fetchedReceipts);
  // Lines saved before they kept their expense's id are matched by date,
  // amount and kind.
  const rows = data.expenseRows || [];
  const idOf = new Map();
  const used = new Set();
  rows.forEach((r) => {
    const e = r.id ? exps.find((x) => x.id === r.id)
      : exps.find((x) => !used.has(x.id) && x.date === r.date && Math.abs(Number(x.amount || 0) - Number(r.amount || 0)) < 0.005 && (x.kind === "sub") === isSubLine(r));
    if (e) { used.add(e.id); idOf.set(r, e.id); }
  });
  const receiptSheetOf = withReceipts ? (r) => prep.pageOf.get(idOf.get(r)) ?? null : null;
  const receiptNeeded = (r) => {
    const e = exps.find((x) => x.id === idOf.get(r));
    return needsReceipt(e || { category: expenseParts(r).category, kind: isSubLine(r) ? "sub" : "" });
  };
  const { doc, filename } = await buildPdf({ ...data, receiptSheetOf, receiptNeeded });
  const blob = await finishInvoicePdf(prep, doc.output("arraybuffer"), {
    title: filename.replace(/\.pdf$/, ""),
    footer: pdfText(`Invoice #${data.invoiceNumber}  -  ${data.project.name}`),
  });
  return { blob, filename, failed: prep.failed };
}

// After building: a notice only when something's off.
function pdfNotice({ blob, failed }) {
  if (failed.length) showToast(`${failedText(failed)} The PDF leaves ${failed.length === 1 ? "it" : "them"} out.`, { sticky: true });
  else if (blob.size > BIG_PDF) showToast(`This PDF is ${Math.round(blob.size / 1024 / 1024)} MB, which may be too big to email.`, { sticky: true });
}

// Shows a past invoice's PDF in a popup on the page (View PDF), with
// Download and Close.
function showPdfPreview(blob, filename, { title, note }) {
  const url = URL.createObjectURL(blob);
  const overlay = document.createElement("div");
  overlay.className = "pdf-preview";
  overlay.innerHTML = `<div class="pdf-preview-box" role="dialog" aria-label="${esc(title)}">
      <div class="pdf-preview-head">
        <strong>${esc(title)}</strong><span>${esc(note)}</span>
        <button type="button" class="secondary small" data-pdf="download">Download</button>
        <button type="button" class="small" data-pdf="close">Close</button>
      </div>
      <iframe src="${url}" title="${esc(title)}"></iframe>
    </div>`;
  const close = () => {
    overlay.remove();
    URL.revokeObjectURL(url);
    document.removeEventListener("keydown", onKey);
  };
  const onKey = (e) => { if (e.key === "Escape") close(); };
  overlay.addEventListener("click", (e) => {
    const action = e.target.closest("[data-pdf]")?.dataset.pdf;
    if (action === "download") downloadBlob(blob, filename);
    if (action === "close" || e.target === overlay) close();
  });
  document.addEventListener("keydown", onKey);
  document.body.appendChild(overlay);
}

// Download PDF: builds the invoice and downloads it; nothing is saved.
// Mark Invoice Sent: saves it (under Awaiting Payment) and locks its hours
// and expenses. It works only once the PDF has been downloaded, and only
// while nothing on it (number, dates, hours, expenses) has changed since,
// so what's saved is what was sent. The invoice date is the download's.
// Kept in this page only, by project: a reload means downloading again.
const downloaded = {};

// Everything the PDF shows, as one string, to spot any change.
function invoiceSig(row) {
  const { project, entries, exps } = row;
  return JSON.stringify({
    project: project.id, number: row.number.trim() || nextInvoiceNumber(), from: row.from, to: row.to,
    computed: computeInvoiceData(project, entries, exps),
    ids: [...entries, ...row.unbilled].map((e) => e.id).sort(),
    receipts: exps.map((e) => [e.id, e.receipt || null]),
  });
}

function downloadCurrent(row) {
  const d = downloaded[row.project.id];
  return !!d && row.validPeriod && d.sig === invoiceSig(row);
}

function sentHintHtml(row) {
  return downloaded[row.project.id] && !downloadCurrent(row)
    ? `${WARN} Invoice changed since last download` : "";
}

// Hover text on a greyed-out Mark Invoice Sent.
function sentTip(row) {
  if (downloadCurrent(row)) return "";
  return downloaded[row.project.id] ? "Invoice changed since last download" : "Download PDF first";
}

// While a field is typed (no redraw yet).
function syncSentButton(row) {
  const btn = invoiceBody.querySelector('[data-action="mark-sent"]');
  const can = row.entries.length || row.exps.length;
  if (btn) btn.disabled = !can || !downloadCurrent(row);
  if (btn?.parentElement) btn.parentElement.title = can ? sentTip(row) : "";
  const hint = invoiceBody.querySelector(`#invSentHint-${CSS.escape(row.project.id)}`);
  if (hint) hint.innerHTML = sentHintHtml(row);
}

let generating = false; // one at a time, so a double click can't make two

async function downloadInvoice(row) {
  const { project, entries, exps } = row;
  if (!project || (entries.length === 0 && exps.length === 0) || !row.validPeriod || generating) return;
  generating = true;
  const buttons = [...invoiceBody.querySelectorAll(".inv-actions button")];
  buttons.forEach((x) => { x.disabled = true; });
  try {
    const invoiceNumber = row.number.trim() || nextInvoiceNumber();
    const computed = computeInvoiceData(project, entries, exps);
    const invoiceDate = new Date();
    const built = await invoicePdf({
      project, invoiceNumber, invoiceDate, dueDate: lastDayOfMonth(invoiceDate),
      periodLabel: periodLabelFor(row.from, row.to), ...computed,
    }, exps);
    downloadBlob(built.blob, built.filename);
    downloaded[project.id] = { sig: invoiceSig(row), date: invoiceDate.toISOString() };
    pdfNotice(built);
  } catch (err) {
    showToast("Error: " + err.message);
  } finally {
    generating = false;
    render(true);
  }
}

async function markSent(row) {
  const { project, entries, exps } = row;
  if (!project || (entries.length === 0 && exps.length === 0) || generating) return;
  if (!downloadCurrent(row)) {
    showToast(downloaded[project.id] ? "Invoice changed since last download. Download the PDF again." : "Download the PDF first.");
    return syncSentButton(row);
  }
  const invoiceNumber = row.number.trim() || nextInvoiceNumber();
  if (invoices.some((i) => i.invoiceNumber === invoiceNumber) &&
    !(await confirmDialog(`Invoice # ${invoiceNumber} has already been used.`, { title: "Use this number again?", confirmText: "Use it anyway" }))) return;
  const what = [
    entries.length ? `${fmtHrs(sumHours(entries))} hrs` : "",
    exps.length ? `${formatCurrency(sumAmount(exps))} in expenses` : "",
  ].filter(Boolean).join(" and ");
  if (!(await confirmDialog(
    `Its ${what} will be locked and can't be edited. To change anything later, void the invoice.`,
    { title: `Mark invoice ${invoiceNumber} sent?`, confirmText: "Mark Sent" },
  ))) return;
  // Something may have changed while the box was open.
  if (!downloadCurrent(row)) { showToast("Invoice changed since last download. Download the PDF again."); return render(true); }
  generating = true;
  try {
    const invoiceDate = new Date(downloaded[project.id].date);
    if (await saveInvoice(row, {
      invoiceNumber, invoiceDate, dueDate: lastDayOfMonth(invoiceDate),
      periodLabel: periodLabelFor(row.from, row.to), computed: computeInvoiceData(project, entries, exps),
    })) {
      delete downloaded[project.id];
    }
  } finally {
    generating = false;
  }
}

// Saves a new invoice and marks its hours and expenses invoiced.
// True when it worked.
async function saveInvoice(row, { invoiceNumber, invoiceDate, dueDate, periodLabel, computed }) {
  const { project, entries, exps } = row;
  try {
    const closing = [...entries, ...row.unbilled];
    // Lock in today's rates: what was billed, and what each person is paid.
    const billRates = Object.fromEntries(closing.map((e) => [e.id, entryRate(e)]));
    const payRates = Object.fromEntries(closing.map((e) => [e.id, { personId: e.personId, rate: payRateOf(e, { projects, people }) }]));
    const ref = await Invoices.create({
      projectId: project.id,
      projectName: project.name,
      invoiceNumber,
      date: toISODate(invoiceDate),
      dueDate: toISODate(dueDate),
      periodLabel,
      periodStart: row.from,
      periodEnd: row.to,
      taskRows: computed.taskRows,
      laborRows: computed.laborRows,
      feeTotal: computed.feeTotal,
      billedTotal: computed.billedTotal,
      currentTotal: computed.currentTotal,
      remainingTotal: computed.remainingTotal,
      pctTotal: computed.pctTotal,
      laborTotal: computed.laborTotal,
      expenseRows: computed.expenseRows,
      expenseSummary: computed.expenseSummary,
      expenseTotal: computed.expenseTotal,
      total: Math.round((computed.laborTotal + computed.expenseTotal) * 100) / 100,
      sheetSynced: false,
    }, {
      entryIds: closing.map((e) => e.id), billRates, payRates, expenseIds: exps.map((e) => e.id),
      // Dates set for this invoice are done with once it's made.
      clearPeriodOf: project.nextInvoiceFrom || project.nextInvoiceTo ? project.id : null,
    });
    notifyEntries([...closing, ...exps.map((e) => ({ ...e, isExpense: true }))], { by: sessionPersonId, data: { people, projects }, verb: "invoiced" });
    delete drafts[project.id];
    ["from", "to"].forEach((f) => clearTimeout(dateSaves[`${project.id}:${f}`]));
    openRow = `inv:${ref.id}`;
    showToast("Invoice marked sent.");
    sheet.sync();
    render();
    return true;
  } catch (err) {
    showToast("Error: " + err.message);
    return false;
  }
}

// A past invoice's PDF, rebuilt from what was saved when it was made, with
// the receipts on file now.
async function viewPdf(inv, btn) {
  const project = projects.find((p) => p.id === inv.projectId) || { name: inv.projectName || "Project" };
  const label = btn?.textContent;
  if (btn) { btn.disabled = true; btn.textContent = "Building…"; }
  try {
    const built = await invoicePdf({
      project,
      invoiceNumber: inv.invoiceNumber,
      invoiceDate: new Date(inv.date + "T00:00:00"),
      dueDate: new Date((inv.dueDate || inv.date) + "T00:00:00"),
      periodLabel: inv.periodLabel || "",
      taskRows: inv.taskRows,
      feeTotal: inv.feeTotal,
      billedTotal: inv.billedTotal,
      currentTotal: inv.currentTotal,
      remainingTotal: inv.remainingTotal,
      pctTotal: inv.pctTotal,
      laborRows: inv.laborRows,
      laborTotal: inv.laborTotal ?? inv.total,
      expenseRows: inv.expenseRows || [],
      expenseSummary: inv.expenseSummary,
      expenseTotal: inv.expenseTotal || 0,
      workRows: workRowsFor(project, timeEntries.filter((e) => e.invoiceId === inv.id && isBillable(e))),
    }, expenses.filter((e) => e.invoiceId === inv.id));
    showPdfPreview(built.blob, built.filename, { title: `Invoice ${inv.invoiceNumber}`, note: inv.void ? "Void" : "" });
    pdfNotice(built);
  } catch (err) {
    showToast("Error: " + err.message);
  } finally {
    if (btn) { btn.disabled = false; btn.textContent = label; }
  }
}

// Voiding keeps the invoice (marked Void, number not reused) but sends its
// hours, expenses and sub expenses back to Ready to Invoice.
async function voidInvoice(inv) {
  if (!(await confirmDialog(
    "Its hours and expenses go back to Ready to Invoice, unchanged, so you can fix anything and make a new one. This invoice stays in the list, marked Void.",
    { title: `Void invoice ${inv.invoiceNumber}?`, confirmText: "Void Invoice" },
  ))) return;
  try {
    const entries = timeEntries.filter((e) => e.invoiceId === inv.id);
    const exps = expenses.filter((e) => e.invoiceId === inv.id);
    await Promise.all([
      ...entries.map((e) => TimeEntries.update(e.id, { invoiced: false, invoicedDate: null, invoiceId: null, billRate: null })),
      ...exps.map((e) => Expenses.update(e.id, { invoiced: false, invoicedDate: null, invoiceId: null })),
    ]);
    await Invoices.update(inv.id, { void: true, voidedDate: new Date().toISOString(), sheetSynced: false });
    showToast(`Invoice ${inv.invoiceNumber} voided.`);
    sheet.sync();
  } catch (err) {
    showToast("Error: " + err.message);
  }
}

async function markUnpaid(inv) {
  if (!(await confirmDialog("This invoice and its hours go back to outstanding.", { title: "Undo client paid?", confirmText: "Undo Client Paid" }))) return;
  try {
    const linked = timeEntries.filter((entry) => entry.invoiceId === inv.id);
    await Promise.all(linked.map((entry) => TimeEntries.update(entry.id, { paid: false, paidDate: null })));
    await Invoices.update(inv.id, { paid: false, paidDate: null, sheetSynced: false });
    showToast("Back to outstanding.");
    sheet.sync();
  } catch (err) {
    showToast("Error: " + err.message);
  }
}

async function markPaid(inv) {
  if (!(await confirmDialog("Its hours will show as client-paid.", { title: "Client paid this invoice?", confirmText: "Mark Client Paid" }))) return;
  try {
    const linkedEntries = timeEntries.filter((entry) => entry.invoiceId === inv.id);
    await TimeEntries.markPaid(linkedEntries.map((entry) => entry.id));
    await Invoices.update(inv.id, { paid: true, paidDate: new Date().toISOString(), sheetSynced: false });
    showToast("Marked client paid. It's under Client Paid until staff are paid.");
    sheet.sync();
  } catch (err) {
    showToast("Error: " + err.message);
  }
}

// The step after the client pays: staff paid for this invoice's hours and
// expenses, person by person (staffPaidBy: { personId: date }). Once all are
// paid, staffPaid is set and the invoice moves to Staff Paid; unmarking anyone
// moves it back. Staff see it on their Dashboard. Easy to undo, so no confirm.
const staffPaidFields = (inv) => ({
  staffPaidBy: { ...(inv.staffPaidBy || {}) }, staffPaid: !!inv.staffPaid, staffPaidDate: inv.staffPaidDate || null,
});

async function saveStaffPaid(inv, fields, message) {
  const before = staffPaidFields(inv);
  try {
    await Invoices.update(inv.id, fields);
    showToast(message, { action: "Undo", onAction: () => Invoices.update(inv.id, before).catch((err) => showToast("Error: " + err.message)) });
  } catch (err) {
    showToast("Error: " + err.message);
  }
}

// Paid dates for everyone marked paid; older invoices marked all at once
// count as everyone paid on that date.
function paidMap(inv, ids) {
  const map = { ...(inv.staffPaidBy || {}) };
  if (inv.staffPaid) ids.forEach((id) => { if (!map[id]) map[id] = inv.staffPaidDate || new Date().toISOString(); });
  return map;
}

function rowFor(inv) {
  return invoiceRows().find((r) => r.inv.id === inv.id);
}

async function togglePersonPaid(row, personId) {
  const inv = row.inv;
  const { ids } = staffPaidState(row);
  if (!ids.includes(personId)) return;
  const map = paidMap(inv, ids);
  const name = people.find((p) => p.id === personId)?.name || "Staff";
  const now = new Date().toISOString();
  if (map[personId]) delete map[personId];
  else map[personId] = now;
  const all = ids.every((id) => map[id]);
  const fields = { staffPaidBy: map, staffPaid: all, staffPaidDate: all ? (inv.staffPaid ? inv.staffPaidDate || now : now) : null };
  const message = map[personId]
    ? (all ? `Staff paid for invoice ${inv.invoiceNumber}.` : `${name} marked paid.`)
    : `${name} marked unpaid.`;
  return saveStaffPaid(inv, fields, message);
}

async function markStaffPaid(inv) {
  const row = rowFor(inv);
  const ids = row ? staffPaidState(row).ids : [];
  const now = new Date().toISOString();
  const map = paidMap(inv, ids);
  ids.forEach((id) => { if (!map[id]) map[id] = now; });
  return saveStaffPaid(inv, { staffPaidBy: map, staffPaid: true, staffPaidDate: now }, `Staff paid for invoice ${inv.invoiceNumber}.`);
}

async function markStaffUnpaid(inv) {
  return saveStaffPaid(inv, { staffPaidBy: {}, staffPaid: false, staffPaidDate: null }, "Back to staff not paid.");
}

// ---------- One time: BU- on old Cache County invoices ----------
// Cache County invoices from before the Nov 13, 2026 invoice came over from
// Bike Utah; their numbers get "BU-" in front so they stand apart. Runs on
// its own the first time an admin opens this page. Remove once it has run.
const BU_BEFORE = "2026-11-13";
let buRunning = false;
async function renameBuNumbers() {
  if (buRunning || !isAdminHere || !invoicesLoaded || !projects.length) return;
  const nameOf = (inv) => projects.find((p) => p.id === inv.projectId)?.name || inv.projectName || "";
  const old = invoices.filter((i) => /cache county/i.test(nameOf(i)) && String(i.date || "") < BU_BEFORE
    && i.invoiceNumber && !/^BU-/i.test(i.invoiceNumber));
  if (!old.length) return;
  buRunning = true;
  try {
    await Invoices.updateMany(old.map((i) => [i.id, { invoiceNumber: `BU-${i.invoiceNumber}` }]));
  } catch (err) {
    console.warn("BU- renumbering:", err.message);
  }
  buRunning = false;
}

// ---------- Google Sheet ----------
// Synced automatically after creating, marking paid or voiding; status and
// a manual Sync are on Admin.
const sheet = createSheetSync({
  getData: () => ({ invoices, timeEntries, tasks, people, projects }),
  onChange: () => render(),
});
