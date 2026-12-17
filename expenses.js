// Project expenses and subconsultant invoices: shared helpers and the
// add/edit popup (used on the Dashboard, Timesheet and Projects tab). Markup is
// created here so every page gets the same popup.
import { Expenses, Settings } from "./db.js";
import { showToast, closeOnBackdropClick, esc, formatCurrency, todayISO, confirmDialog, projectShortName, projectColor, markClass, avatarHtml } from "./util.js";
import { notifyEntries } from "./notifications.js";
import { isInternal } from "./rates.js";
import { receiptsOn, buildReceipt, ReceiptError, ACCEPT, ALLOWED, saveReceiptFile, deleteReceiptFile, openReceipt, receiptNames } from "./receipts.js";

// An expense on an unpaid Pursuit: tracked only, never paid back.
export const trackedOnly = (e, projects) => {
  const p = projects.find((x) => x.id === e.projectId);
  return isInternal(p) && !p.payable;
};

// Expense categories are set by admins (Staff > Default Expense Rates, saved as
// settings/app.expenseCategories). Each is { name, group, unit, rate, receipt }:
//   group   — what the client sees on invoices (e.g. Mileage and Meals both
//             show as "Travel"). Blank: the category's own name.
//   unit    — "mile", "night"…: entered as a quantity × rate (rate is the
//             default, editable per expense; a project can override it in
//             project.expenseRates). Blank: entered as an amount.
//   receipt — prompt to save the receipt in the project folder.
// Expenses store the category's name (and unit), so renaming or removing a
// category never changes past expenses.
export const DEFAULT_CATEGORIES = [
  { name: "Mileage", group: "Travel", unit: "mile", rate: 0.7, receipt: false },
  { name: "Transit", group: "Travel", unit: "", rate: null, receipt: true },
  { name: "Lodging", group: "Travel", unit: "night", rate: 150, receipt: true },
  { name: "Meals", group: "Travel", unit: "", rate: null, receipt: true },
  { name: "Materials", group: "", unit: "", rate: null, receipt: true },
  { name: "Other", group: "", unit: "", rate: null, receipt: true },
];

let categories = DEFAULT_CATEGORIES;

export function applyExpenseSettings(settings) {
  const list = (settings.expenseCategories || []).filter((c) => c && c.name);
  categories = list.length ? list : DEFAULT_CATEGORIES;
}

export const expenseCategories = () => categories;
export const categoryInfo = (name) => categories.find((c) => c.name === name) || null;
const unitOf = (name) => categoryInfo(name)?.unit || "";

// The invoice group a category shows as ("Travel"), or its own name if it
// isn't in one. Categories saved before groups existed use the default
// list's group.
export function categoryGroup(name) {
  const info = categoryInfo(name);
  const group = info && "group" in info ? info.group : DEFAULT_CATEGORIES.find((c) => c.name === name)?.group;
  return group || name || "Other";
}

// A category's rate on a project: the project's own rate if set, else the default.
export function categoryRate(name, project) {
  const own = project?.expenseRates?.[name];
  return own != null && own !== "" ? Number(own) : categoryInfo(name)?.rate ?? null;
}

// "mile" → "miles" (for 0 or more than 1).
export const plural = (unit, n = 2) => (unit && Number(n) !== 1 && !unit.endsWith("s") ? `${unit}s` : unit);

// "42 miles × $0.70", or "" for amount-only expenses.
export function expenseQtyText(e) {
  if (e.quantity == null || e.rate == null) return "";
  const unit = e.unit || unitOf(e.category);
  return `${Math.round(Number(e.quantity) * 100) / 100}${unit ? " " + plural(unit, e.quantity) : ""} × ${formatCurrency(e.rate)}`;
}

// What an expense is, in a few words: "Mileage · Site visit".
export function expenseLabel(e, project) {
  if (e.kind === "sub") {
    const sub = (project?.subconsultants || []).find((s) => s.id === e.subId);
    return [sub ? sub.name : "Subconsultant", e.description].filter(Boolean).join(" · ");
  }
  return [e.category, e.description].filter(Boolean).join(" · ");
}

// An expense is paid like hours: once the client pays the invoice it's on
// (marked paid on Invoices), it shows "Client paid". `reimbursed` is from
// before that, when expenses were marked reimbursed one by one.
export const expenseClientPaid = (e, invoices = []) =>
  !!e.reimbursed || !!e.paid || (!!e.invoiceId && !!invoices.find((i) => i.id === e.invoiceId)?.paid);

// Paid back to the person: the invoice it's on was marked Staff Paid (the
// step after the client pays), or it was paid directly (Pursuits, or the old
// one-by-one `reimbursed`).
export function expenseStaffPaid(e, invoices = []) {
  if (e.reimbursed) return true;
  if (!e.invoiceId) return !!e.paid;
  const inv = invoices.find((i) => i.id === e.invoiceId);
  if (!inv) return !!e.paid;
  return !!inv.paid && staffPaidFor(inv, e.personId);
}

// Staff paid for an invoice, person by person (staffPaidBy: { personId:
// date }), or everyone at once (staffPaid, set once all are paid, and how
// older invoices were marked).
export function staffPaidFor(inv, personId) {
  if (!inv) return false;
  return !!inv.staffPaid || !!(personId && inv.staffPaidBy && inv.staffPaidBy[personId]);
}
export function staffPaidDateFor(inv, personId) {
  if (!inv) return null;
  return (personId && inv.staffPaidBy && inv.staffPaidBy[personId]) || (inv.staffPaid ? inv.staffPaidDate || null : null);
}

// project (optional): Pursuit expenses have no invoice or client.
export function expenseStatus(e, invoices = [], project = null) {
  if (isInternal(project)) {
    if (!project.payable && !e.paid) return ["Not paid back", "unsynced"];
    if (e.paid) return [e.paidDate ? `Paid ${new Date(e.paidDate).toLocaleDateString("en-US", { month: "short", day: "numeric" })}` : "Paid", "paid"];
  }
  if (e.kind !== "sub" && expenseStaffPaid(e, invoices)) return ["Staff paid", "paid"];
  if (expenseClientPaid(e, invoices)) return ["Client paid", e.kind === "sub" ? "paid" : "due"];
  if (e.invoiced) return ["Invoiced", "invoiced"];
  if (e.approved) return ["Approved", "paid"];
  if (e.declined) return ["Declined", "unsynced"];
  return ["Pending approval", "pending"];
}

// Expenses that count against a project's budgets (everything but declined).
export const countsToward = (e) => !e.declined;

const ICON = (d) => `<svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">${d}</svg>`;
export const ICONS = {
  car: ICON('<path d="M4 15l1.5-4.6A2 2 0 0 1 7.4 9h9.2a2 2 0 0 1 1.9 1.4L20 15"/><rect x="3" y="15" width="18" height="4" rx="1.5"/><path d="M7 19v1.5M17 19v1.5"/>'),
  bus: ICON('<rect x="5" y="3" width="14" height="14" rx="2"/><path d="M5 11h14M8 17v3M16 17v3"/><path d="M8.5 14h.01M15.5 14h.01"/>'),
  bed: ICON('<path d="M3 18V7M3 14h18v4M21 14a3 3 0 0 0-3-3h-7v3"/><circle cx="7" cy="11" r="1.6"/>'),
  meal: ICON('<path d="M7 3v18M5 3v5a2 2 0 0 0 4 0V3M17 21V3c-2 1-3 4-3 8h3"/>'),
  box: ICON('<path d="M3 7.5l9-4 9 4v9l-9 4-9-4z"/><path d="M3 7.5l9 4 9-4M12 11.5v9"/>'),
  receipt: ICON('<path d="M6 3h12v18l-3-2-3 2-3-2-3 2z"/><path d="M9 8h6M9 12h6"/>'),
  calendar: ICON('<rect x="4" y="5" width="16" height="15" rx="2"/><path d="M4 10h16M9 3v4M15 3v4"/>'),
  person: ICON('<circle cx="12" cy="8" r="3.5"/><path d="M5 20c1-4 4-6 7-6s6 2 7 6"/>'),
  building: ICON('<path d="M4 21V5.5L13 3v18M13 9h7v12"/><path d="M2.5 21h19M7.5 8h2M7.5 12h2M7.5 16h2M16 13h1.5M16 17h1.5"/>'),
  chevron: ICON('<path d="M7 10l5 5 5-5"/>'),
  sub: ICON('<rect x="4" y="7" width="16" height="13" rx="2"/><path d="M9 7V5h6v2"/>'),
  warn: ICON('<path d="M12 3l9.5 17h-19z"/><path d="M12 10v4.5M12 17.5h.01"/>'),
  pencil: ICON('<path d="M4 20h4L19 9l-4-4L4 16z"/><path d="M13.5 6.5l4 4"/>'),
  lock: ICON('<rect x="5" y="11" width="14" height="9" rx="2"/><path d="M8 11V8a4 4 0 0 1 8 0v3"/>'),
};

// A category's icon, from its name; categories added in Staff get a receipt.
export function categoryIcon(name) {
  const n = String(name || "").toLowerCase();
  if (/mile|car|drive|gas|fuel/.test(n)) return ICONS.car;
  if (/transit|bus|train|fare|parking|flight|air|taxi|uber|lyft/.test(n)) return ICONS.bus;
  if (/lodg|hotel|night|stay/.test(n)) return ICONS.bed;
  if (/meal|food|per diem|lunch|dinner/.test(n)) return ICONS.meal;
  if (/material|suppl|print|equip/.test(n)) return ICONS.box;
  return ICONS.receipt;
}

// "Today", "Yesterday", "Dec 1" (with the year if it isn't this one).
function dateChipText(iso) {
  if (!iso) return "Pick a date";
  const today = todayISO();
  if (iso === today) return "Today";
  const d = new Date(iso + "T00:00:00");
  const y = new Date(today + "T00:00:00");
  y.setDate(y.getDate() - 1);
  if (d.getTime() === y.getTime()) return "Yesterday";
  return d.toLocaleDateString("en-US", {
    month: "short", day: "numeric",
    year: d.getFullYear() === new Date().getFullYear() ? undefined : "numeric",
  });
}

const MARKUP = `
<div id="expenseModal" class="modal-overlay" style="display:none;">
  <div class="modal sheet-modal sheet-small item-sheet exp-sheet" role="dialog" aria-modal="true" aria-labelledby="expenseHeading">
    <div class="sheet-head">
      <h2 id="expenseHeading">Add Expense</h2>
      <button type="button" id="expenseClose" class="icon-btn sheet-close" aria-label="Close">&times;</button>
    </div>
    <div class="sheet-body">
      <section class="exp-section" id="expenseCategorySection">
        <div class="exp-label" id="expenseCategoryLabel">Category</div>
        <div id="expenseCategory" class="exp-cats" role="radiogroup" aria-labelledby="expenseCategoryLabel"></div>
      </section>

      <section class="exp-section">
        <div class="exp-section exp-amount-row" id="expenseAmountRow">
          <div class="exp-label" id="expenseAmountLabel">Amount</div>
          <div class="exp-amount">
            <span class="exp-currency" aria-hidden="true">$</span>
            <input type="number" id="expenseAmount" inputmode="decimal" min="0" step="0.01" placeholder="0.00" aria-labelledby="expenseAmountLabel" />
          </div>
        </div>
        <div class="exp-miles exp-amount-row" id="expenseQuantityRow">
          <div class="exp-section">
            <div class="exp-label" id="expenseQuantityLabel">Miles</div>
            <input type="number" id="expenseQuantity" class="exp-qty" inputmode="decimal" min="0" step="any" placeholder="0" aria-labelledby="expenseQuantityLabel" />
          </div>
          <div class="exp-section">
            <div class="exp-label">Rate</div>
            <div class="exp-rate" id="expenseRateText"></div>
          </div>
          <div class="exp-section exp-total-cell">
            <div class="exp-label">Amount</div>
            <strong class="exp-total" id="expenseCost" aria-live="polite"></strong>
          </div>
        </div>
        <div class="field-error" id="expenseAmountError" role="alert" hidden></div>
      </section>

      <section class="exp-section">
        <div class="exp-label" id="expenseDescriptionLabel">Description</div>
        <input type="text" id="expenseDescription" class="exp-what" placeholder="What for?" aria-labelledby="expenseDescriptionLabel" autocomplete="off" />
        <div class="field-error" id="expenseDescriptionError" role="alert" hidden></div>
      </section>

      <div class="exp-fields">
        <div class="exp-section" id="expenseSubField">
          <div class="exp-label" id="expenseSubLabel">Subconsultant</div>
          <label class="exp-chip">${ICONS.sub}<span id="expenseSubText"></span>
            <select id="expenseSub" aria-labelledby="expenseSubLabel"></select></label>
        </div>
        <div class="exp-section">
          <div class="exp-label" id="expenseProjectLabel">Project</div>
          <label class="exp-chip exp-chip-project" id="expenseProjectChip"><i aria-hidden="true"></i><span id="expenseProjectText"></span>
            <select id="expenseProject" aria-labelledby="expenseProjectLabel"></select></label>
        </div>
        <div class="exp-section">
          <div class="exp-label" id="expenseDateLabel">Date</div>
          <label class="exp-chip" id="expenseDateChip">${ICONS.calendar}<span id="expenseDateText"></span>
            <input type="date" id="expenseDate" aria-labelledby="expenseDateLabel" /></label>
        </div>
      </div>
      <div class="field-error" id="expenseChipsError" role="alert" hidden></div>

      <section class="exp-section" id="expensePaidByRow">
        <div class="exp-label" id="expensePaidByLabel">Paid by</div>
        <div class="exp-cats exp-payers" id="expensePayers" role="group" aria-labelledby="expensePaidByLabel"></div>
        <select id="expensePaidBy" hidden aria-hidden="true" tabindex="-1"></select>
      </section>

      <div class="exp-notices" id="expenseNotices">
        <div class="exp-note" id="expenseNote" hidden></div>
        <div class="entry-status warn exp-receipt" id="expenseReceipt" hidden>
          ${ICONS.warn}
          <label><input type="checkbox" id="expenseReceiptDone" /> <span id="expenseReceiptText"></span></label>
        </div>
        <div class="exp-receipt-box" id="expenseReceiptBox" hidden>
          <span class="exp-receipt-icon" aria-hidden="true">${ICONS.receipt}</span>
          <span class="exp-receipt-warn" id="expenseReceiptWarn" title="This category needs a receipt" hidden>${ICONS.warn}<span class="sr-only">Needs a receipt</span></span>
          <span class="exp-receipt-name" id="expenseReceiptName"></span>
          <button type="button" class="link-btn" id="expenseReceiptOpen" hidden>Open</button>
          <button type="button" class="link-btn" id="expenseReceiptPick">+ Receipt</button>
          <button type="button" class="link-btn" id="expenseReceiptRemove" hidden>Remove</button>
          <input type="file" id="expenseReceiptInput" accept="${ACCEPT}" multiple hidden />
        </div>
        <div class="field-error exp-receipt-error" id="expenseReceiptError" role="alert" hidden><span id="expenseReceiptErrorText"></span><button type="button" class="icon-btn" id="expenseReceiptErrorClose" title="Dismiss" aria-label="Dismiss">&times;</button></div>
      </div>
    </div>
    <div class="sheet-foot">
      <button type="button" id="expenseDelete" class="link-btn item-delete" style="display:none;">Delete</button>
      <button type="button" id="expenseUnapprove" class="link-btn exp-unapprove-link" hidden>Unapprove</button>
      <button type="button" id="expenseCancel" class="secondary">Cancel</button>
      <button type="button" id="expenseSave">Add Expense</button>
    </div>
  </div>
</div>`;

// getData() → { people, projects }. canPickPayer: admins/PMs can record an
// expense paid by someone else (or the company); staff record their own, paid
// by them or by the company.
let editorCount = 0;

// manages(projectId): the PM's own edits keep an expense approved; anyone
// else's edit sends an approved expense back for approval.
// onUnapprove(record): when given, the PM sees Unapprove on an approved,
// not-invoiced expense.
export function createExpenseEditor({ getData, sessionPersonId, projectChoices, canPickPayer, manages = () => false, onUnapprove = null }) {
  // A page can have more than one popup (e.g. Dashboard + its Approvals), so
  // each one's element IDs get their own prefix.
  const pre = editorCount++ ? `e${editorCount}-` : "";
  document.body.insertAdjacentHTML("beforeend", MARKUP.replace(/(id|for|aria-labelledby)="/g, `$1="${pre}`));
  const $ = (id) => document.getElementById(pre + id);
  const modal = $("expenseModal");
  const sheet = modal.querySelector(".modal");
  const heading = $("expenseHeading");
  const subField = $("expenseSub");
  const description = $("expenseDescription");
  const projectSelect = $("expenseProject");
  const categoryEl = $("expenseCategory");
  const date = $("expenseDate");
  const quantity = $("expenseQuantity");
  const rateText = $("expenseRateText");
  const receiptDone = $("expenseReceiptDone");
  const note = $("expenseNote");
  const amount = $("expenseAmount");
  const paidBy = $("expensePaidBy");
  const cost = $("expenseCost");
  const quantityLabel = $("expenseQuantityLabel");
  const deleteBtn = $("expenseDelete");
  const unapproveBtn = $("expenseUnapprove");
  const saveBtn = $("expenseSave");
  const receipt = $("expenseReceipt");
  const errors = {
    amount: $("expenseAmountError"),
    description: $("expenseDescriptionError"),
    chips: $("expenseChipsError"),
    receipt: $("expenseReceiptError"),
  };

  let receiptsEnabled = false;
  Settings.listen((s) => {
    applyExpenseSettings(s);
    receiptsEnabled = receiptsOn(s);
    if (modal.style.display !== "none" && kind === "project") { renderCategories(); applyCategory(); updateReceipt(); }
  });

  let editing = null;
  let kind = "project";
  let category = "";
  let opener = null;   // focus goes back here on close
  let snapshot = "";   // field values when opened, to spot unsaved edits
  let fieldsAtOpen = "";  // the same without the receipt (adding one keeps approval)
  // The receipt: the saved one, a new one picked (not saved until Save), or
  // the saved one removed.
  let savedReceipt = null;
  let newReceipt = null;
  let receiptRemoved = false;
  let readingReceipt = false;
  const currentReceipt = () => newReceipt || (receiptRemoved ? null : savedReceipt);
  const receiptBox = $("expenseReceiptBox");
  const receiptInput = $("expenseReceiptInput");
  const receiptPick = $("expenseReceiptPick");

  // The category's settings; an expense whose category was since removed
  // keeps working as it was entered.
  function info(name) {
    const found = categoryInfo(name);
    if (found || !editing || editing.category !== name) return found;
    return { name, unit: editing.unit || (editing.quantity != null ? "unit" : ""), rate: editing.rate, receipt: false };
  }

  function categoryNames() {
    const names = expenseCategories().map((c) => c.name);
    if (editing?.category && !names.includes(editing.category)) names.push(editing.category);
    return names;
  }

  // Categories as icon chips (a radio group: arrows move, Tab leaves).
  function renderCategories() {
    categoryEl.innerHTML = categoryNames().map((n) => {
      const on = n === category;
      return `<button type="button" class="exp-cat ${on ? "on" : ""}" role="radio" aria-checked="${on}" tabindex="${on ? 0 : -1}" data-name="${esc(n)}">${categoryIcon(n)}<span>${esc(n)}</span></button>`;
    }).join("");
  }

  function pickCategory(name, focus = false) {
    if (name === category) return;
    // 100 miles isn't 100 nights: a different unit starts empty.
    if ((info(name)?.unit || "") !== (info(category)?.unit || "")) quantity.value = "";
    category = name;
    renderCategories();
    if (focus) categoryEl.querySelector(".exp-cat.on")?.focus();
    applyCategory();
    updateReceipt();
  }

  function show(id, on) { $(id).style.display = on ? "" : "none"; }

  const currentProject = () => getData().projects.find((p) => p.id === projectSelect.value);
  const rateFor = (name) => (categoryInfo(name) ? categoryRate(name, currentProject()) : info(name)?.rate);
  // The rate is set by admins (Staff, or the project's own rates) and isn't
  // changed here. An expense being edited keeps the rate it was entered at.
  const currentRate = () => {
    if (editing && editing.category === category && editing.rate != null) return Number(editing.rate);
    const r = Number(rateFor(category));
    return r > 0 ? r : null;
  };

  // Who's paid back for it. The project's PM (admins when it has none)
  // picks anyone or the company; others pick themselves or the company (a
  // company card: not paid back).
  const pickAnyPayer = () => (kind === "project" && projectSelect.value ? manages(projectSelect.value) : canPickPayer());
  function fillPayers(value, record) {
    const { people } = getData();
    if (pickAnyPayer()) {
      const active = people.filter((p) => !p.inactive || (record && p.id === record.personId))
        .sort((a, b) => a.name.localeCompare(b.name));
      paidBy.innerHTML = '<option value="">Company</option>' +
        active.map((p) => `<option value="${p.id}">${esc(p.name)}</option>`).join("");
    } else {
      paidBy.innerHTML = `<option value="${esc(sessionPersonId)}">Me</option><option value="">Company</option>`;
    }
    paidBy.value = value;
    if (paidBy.selectedIndex < 0) paidBy.value = "";
    if (paidBy.value) shownPayer = paidBy.value;
  }

  // Paid by as two cards, like the categories: a person and the Company.
  // The person card shows who's paid back (you, or the expense's owner).
  // PMs (admins when no PM) can pick anyone from the person card's list.
  let shownPayer = sessionPersonId;
  const payersEl = $("expensePayers");
  function renderPayers() {
    const { people } = getData();
    const personOn = !!paidBy.value;
    const options = [...paidBy.options].filter((o) => o.value);
    if (!options.some((o) => o.value === shownPayer)) shownPayer = options[0]?.value || sessionPersonId;
    const name = people.find((p) => p.id === shownPayer)?.name || "Me";
    const face = `${avatarHtml(shownPayer, name, people, "sm")}<span>${esc(name)}</span>`;
    const person = pickAnyPayer()
      ? `<label class="exp-cat exp-payer-pick ${personOn ? "on" : ""}" title="Pick who paid">${face}${ICONS.chevron}
          <select class="exp-payer-select" aria-label="Paid by a person">
            <option value="" disabled hidden>Pick a person</option>
            ${options.map((o) => `<option value="${esc(o.value)}">${esc(o.textContent)}</option>`).join("")}
          </select></label>`
      : `<button type="button" class="exp-cat ${personOn ? "on" : ""}" data-payer="${esc(shownPayer)}" aria-pressed="${personOn}">${face}</button>`;
    payersEl.innerHTML = person +
      `<button type="button" class="exp-cat ${personOn ? "" : "on"}" data-payer="" aria-pressed="${!personOn}">${ICONS.building}<span>Company</span></button>`;
    const pick = payersEl.querySelector(".exp-payer-select");
    if (pick) pick.value = personOn ? paidBy.value : "";
  }
  function setPayer(value) {
    if (paidBy.value === value) return;
    paidBy.value = value;
    if (value) shownPayer = value;
    updateChips();
  }
  payersEl.addEventListener("click", (e) => {
    const btn = e.target.closest("button[data-payer]");
    if (btn) { setPayer(btn.dataset.payer); payersEl.querySelector(`button[data-payer="${btn.dataset.payer}"]`)?.focus(); }
  });
  payersEl.addEventListener("change", (e) => {
    if (e.target.matches(".exp-payer-select")) { setPayer(e.target.value); payersEl.querySelector(".exp-payer-select")?.focus(); }
  });

  function fillSubs(projectId, selected) {
    const project = getData().projects.find((p) => p.id === projectId);
    const subs = project?.subconsultants || [];
    subField.innerHTML = subs.map((s) => `<option value="${s.id}">${esc(s.name)}</option>`).join("")
      || '<option value="">Add subconsultants in Edit tasks &amp; budgets</option>';
    if (selected) subField.value = selected;
    updateChips();
  }

  // The chips show what's picked; each has its own select or date box.
  function updateChips() {
    const project = currentProject();
    const projectChip = $("expenseProjectChip");
    projectChip.querySelector("i").className = project ? markClass(project.id) : "";
    projectChip.style.setProperty("--c", project ? projectColor(project.id) : "transparent");
    $("expenseProjectText").textContent = project ? projectShortName(project) : "Choose a project";
    projectChip.classList.toggle("empty", !project);
    $("expenseDateText").textContent = dateChipText(date.value);
    $("expenseSubText").textContent = subField.selectedOptions[0]?.textContent || "";
    renderPayers();
  }

  // Categories with a unit: quantity × the set rate (miles, nights…). Others: an amount.
  function applyCategory() {
    if (kind !== "project") return;
    const unit = info(category)?.unit;
    show("expenseQuantityRow", !!unit);
    show("expenseAmountRow", !unit);
    if (unit) {
      const units = plural(unit);
      quantityLabel.textContent = units.charAt(0).toUpperCase() + units.slice(1);
      const r = currentRate();
      rateText.textContent = r ? `${formatCurrency(r)} per ${unit}` : "Not set";
    }
    clearError("amount");
    updateCost();
  }

  // Receipt categories: a warning, ticked once the receipt is in the project
  // folder. Unpaid Pursuits: a note that it's only tracked.
  function needsReceipt() {
    const project = currentProject();
    return kind === "project" && !!project && !!info(category)?.receipt && !(isInternal(project) && !project.payable);
  }
  function updateReceipt() {
    const project = currentProject();
    const tracked = kind === "project" && !!project && isInternal(project) && !project.payable;
    note.hidden = !tracked;
    note.textContent = tracked ? "Unpaid Pursuit: this is tracked, not paid back." : "";
    const uploads = receiptsEnabled && kind === "project";
    const on = needsReceipt() && !uploads;
    receipt.hidden = !on;
    if (on) $("expenseReceiptText").textContent = `I saved the receipt in the ${projectShortName(project)} project folder.`;
    else if (!uploads) clearError("receipt");
    renderReceiptBox();
  }

  // Receipt uploads: the file's name and Open, Replace and Remove. A warning
  // icon (no text) when the category needs a receipt and there isn't one.
  // Hidden for categories that need none (Mileage).
  function renderReceiptBox() {
    const r = currentReceipt();
    // Mileage needs no receipt: no box unless one's already there.
    const uploads = receiptsEnabled && kind === "project" && (needsReceipt() || !!r || readingReceipt);
    receiptBox.hidden = !uploads;
    if (!uploads) return;
    $("expenseReceiptName").textContent = readingReceipt ? "Reading…"
      : r ? `${receiptNames(r).join(", ")} · ${r.pages} page${r.pages === 1 ? "" : "s"}` : "";
    $("expenseReceiptOpen").hidden = !r || readingReceipt;
    $("expenseReceiptRemove").hidden = !r || readingReceipt;
    receiptPick.hidden = readingReceipt;
    receiptPick.textContent = r ? "Replace" : "+ Receipt";
    const warn = !r && !readingReceipt && needsReceipt();
    $("expenseReceiptWarn").hidden = !warn;
    receiptBox.classList.toggle("warn", warn);
  }

  async function takeReceiptFiles(files) {
    if (!files || !files.length || readingReceipt) return;
    clearError("receipt");
    readingReceipt = true;
    renderReceiptBox();
    try {
      newReceipt = await buildReceipt(files);
    } catch (err) {
      setError("receipt", err instanceof ReceiptError ? err.message : `Couldn't read that file. Receipts can be ${ALLOWED}.`);
      if (!(err instanceof ReceiptError)) console.warn(err);
    } finally {
      readingReceipt = false;
      renderReceiptBox();
    }
  }

  function updateCost() {
    if (kind !== "project" || !info(category)?.unit) { cost.textContent = ""; return; }
    cost.textContent = formatCurrency((Number(quantity.value) || 0) * (currentRate() || 0));
  }

  // The receipt's error stays until it's dismissed (or a new file is picked).
  const errorText = (key) => (key === "receipt" ? $("expenseReceiptErrorText") : errors[key]);
  function setError(key, text) {
    errorText(key).textContent = text;
    errors[key].hidden = false;
  }
  function clearError(key) {
    errors[key].hidden = true;
    errorText(key).textContent = "";
  }
  const clearErrors = () => Object.keys(errors).forEach(clearError);

  // Money always shows cents: 12 → 12.00 (once you leave the box).
  const money2 = (v) => (v === "" || v == null || !Number.isFinite(Number(v)) ? "" : Number(v).toFixed(2));
  const amountInput = () => (kind === "project" && info(category)?.unit ? quantity : amount);
  const fieldValues = () => JSON.stringify([kind, category, amount.value, quantity.value, description.value, projectSelect.value, date.value, paidBy.value, subField.value]);
  const values = () => fieldValues() + (newReceipt ? `|new ${newReceipt.size}` : receiptRemoved ? "|removed" : "");

  // open(record) to edit; open(null, { kind, projectId, subId, date }) to add.
  function open(record, preset = {}) {
    const { people } = getData();
    editing = record;
    opener = document.activeElement;
    kind = record ? record.kind : preset.kind || "project";
    const projectId = record ? record.projectId : preset.projectId;
    heading.textContent = record ? `Edit ${kind === "sub" ? "Sub Expense" : "Expense"}` : `Add ${kind === "sub" ? "Sub Expense" : "Expense"}`;

    const choices = projectChoices();
    // An expense being edited keeps its project, even one you can't add to.
    const own = record && getData().projects.find((p) => p.id === record.projectId);
    if (own && !choices.some((p) => p.id === own.id)) choices.push(own);
    projectSelect.innerHTML = choices.map((p) => `<option value="${p.id}">${esc(p.name)}</option>`).join("");
    projectSelect.value = projectId || (choices[0] && choices[0].id) || "";
    projectSelect.disabled = !!record;
    $("expenseProjectChip").classList.toggle("locked", !!record);

    show("expenseCategorySection", kind === "project");
    show("expenseNotices", kind === "project");
    show("expenseSubField", kind === "sub");
    show("expenseQuantityRow", false);
    show("expenseAmountRow", true);
    show("expensePaidByRow", kind === "project");
    if (kind === "sub") fillSubs(projectSelect.value, record ? record.subId : preset.subId);

    shownPayer = (record && (record.personId || record.createdByPersonId)) || sessionPersonId;
    fillPayers(record ? record.personId || "" : "", record);

    description.value = record ? record.description || "" : "";
    description.placeholder = kind === "sub" ? "Invoice # or note" : "What for?";
    category = record?.category || expenseCategories()[0].name;
    if (kind === "project") renderCategories();
    date.value = record ? record.date : preset.date || todayISO();
    quantity.value = record?.quantity ?? "";
    receiptDone.checked = !!record;
    savedReceipt = record?.receipt || null;
    newReceipt = null;
    receiptRemoved = false;
    readingReceipt = false;
    amount.value = record && (kind === "sub" || record.quantity == null) ? money2(record.amount) : "";
    applyCategory();
    clearErrors();
    updateCost();
    updateReceipt();
    updateChips();
    deleteBtn.style.display = record ? "" : "none";
    unapproveBtn.hidden = !(onUnapprove && record && record.approved && !record.invoiced && !record.declined && record.kind !== "sub" && manages(record.projectId));
    saveBtn.textContent = record ? "Save Changes" : kind === "sub" ? "Add Sub Expense" : "Add Expense";
    saveBtn.disabled = false;
    modal.style.display = "flex";
    snapshot = values();
    fieldsAtOpen = fieldValues();
    amountInput().focus();
  }

  function close() {
    modal.style.display = "none";
    if (opener && opener.isConnected && opener.focus) opener.focus();
  }

  // Cancel, ×, Escape or the backdrop: ask first if something was changed.
  async function tryClose() {
    if (values() !== snapshot && !(await confirmDialog("Your changes to this expense will be lost.", { title: "Discard changes?", confirmText: "Discard", danger: true }))) return;
    close();
  }

  categoryEl.addEventListener("click", (e) => {
    const btn = e.target.closest(".exp-cat");
    if (btn) pickCategory(btn.dataset.name, true);
  });
  categoryEl.addEventListener("keydown", (e) => {
    const step = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 }[e.key];
    if (!step) return;
    e.preventDefault();
    const names = categoryNames();
    const i = names.indexOf(category);
    pickCategory(names[(i + step + names.length) % names.length], true);
  });

  projectSelect.addEventListener("change", () => {
    if (kind === "sub") fillSubs(projectSelect.value);
    else { applyCategory(); fillPayers(paidBy.value, editing); }
    clearError("chips");
    updateReceipt();
    updateChips();
  });
  subField.addEventListener("change", updateChips);
  paidBy.addEventListener("change", updateChips);
  date.addEventListener("input", () => { clearError("chips"); updateChips(); });
  date.addEventListener("change", updateChips);
  // The date chip opens the calendar wherever it's clicked.
  $("expenseDateChip").addEventListener("click", (e) => {
    e.preventDefault();
    try { date.showPicker(); } catch (_) { date.focus(); }
  });
  date.addEventListener("keydown", (e) => {
    if (e.key !== "Enter" && e.key !== " ") return;
    e.preventDefault();
    try { date.showPicker(); } catch (_) { /* typing still works */ }
  });
  description.addEventListener("input", () => { clearError("description"); updateReceipt(); });
  [amount, quantity].forEach((el) => el.addEventListener("input", () => { clearError("amount"); updateCost(); }));
  receiptDone.addEventListener("change", () => clearError("receipt"));
  receiptPick.addEventListener("click", () => receiptInput.click());
  $("expenseReceiptErrorClose").addEventListener("click", () => clearError("receipt"));
  receiptInput.addEventListener("change", () => { takeReceiptFiles(receiptInput.files); receiptInput.value = ""; });
  $("expenseReceiptRemove").addEventListener("click", () => {
    newReceipt = null;
    receiptRemoved = !!savedReceipt;
    clearError("receipt");
    renderReceiptBox();
    receiptPick.focus();
  });
  $("expenseReceiptOpen").addEventListener("click", async () => {
    if (newReceipt) {
      const url = URL.createObjectURL(newReceipt.blob);
      window.open(url, "_blank");
      setTimeout(() => URL.revokeObjectURL(url), 60000);
      return;
    }
    try { await openReceipt(savedReceipt); } catch (err) {
      setError("receipt", err instanceof ReceiptError ? err.message : "Couldn't open the receipt. Try again.");
    }
  });
  // Drop a file anywhere on the popup.
  sheet.addEventListener("dragover", (e) => {
    if (receiptBox.hidden || !e.dataTransfer?.types?.includes("Files")) return;
    e.preventDefault();
    receiptBox.classList.add("drop");
  });
  sheet.addEventListener("dragleave", (e) => { if (!sheet.contains(e.relatedTarget)) receiptBox.classList.remove("drop"); });
  sheet.addEventListener("drop", (e) => {
    receiptBox.classList.remove("drop");
    if (receiptBox.hidden || !e.dataTransfer?.files?.length) return;
    e.preventDefault();
    takeReceiptFiles(e.dataTransfer.files);
  });
  amount.addEventListener("blur", () => { amount.value = money2(amount.value); });
  // Enter saves from any typed field.
  [amount, quantity, description].forEach((el) => el.addEventListener("keydown", (e) => {
    if (e.key !== "Enter") return;
    e.preventDefault();
    saveBtn.click();
  }));

  $("expenseClose").addEventListener("click", tryClose);
  $("expenseCancel").addEventListener("click", tryClose);
  closeOnBackdropClick(modal, tryClose);
  // Escape closes; Tab stays inside the popup.
  modal.addEventListener("keydown", (e) => {
    if (modal.style.display === "none") return;
    if (e.key === "Escape") { e.preventDefault(); tryClose(); return; }
    if (e.key !== "Tab") return;
    const items = [...sheet.querySelectorAll("button, input, select")]
      .filter((el) => !el.disabled && el.tabIndex >= 0 && el.offsetParent !== null);
    if (!items.length) return;
    const first = items[0];
    const last = items[items.length - 1];
    if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); }
    else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
  });

  unapproveBtn.addEventListener("click", async () => {
    if (!editing) return;
    const rec = editing;
    close();
    await onUnapprove(rec);
  });

  deleteBtn.addEventListener("click", async () => {
    if (!editing || !(await confirmDialog("This can't be undone.", { title: "Delete this expense?", confirmText: "Delete", danger: true }))) return;
    try {
      await Expenses.remove(editing.id);
      deleteReceiptFile(editing.receipt?.path);
      close();
      showToast("Deleted.");
    } catch (err) {
      showToast("Couldn't delete. Try again.");
    }
  });

  saveBtn.addEventListener("click", async () => {
    const projectId = projectSelect.value;
    const desc = description.value.trim();
    clearErrors();
    const missing = [];
    if (!projectId) missing.push("a project");
    if (!date.value) missing.push("a date");
    // A closed project or Pursuit takes no new expenses (a stale page might offer one).
    if (!editing && getData().projects.find((p) => p.id === projectId)?.closed) {
      setError("chips", "This project is closed, so it can't take new expenses.");
      return;
    }
    let data = null;
    let firstBad = null;
    const bad = (key, text, el) => { setError(key, text); firstBad = firstBad || el; };
    if (kind === "sub") {
      const total = Number(amount.value);
      if (!(total > 0)) bad("amount", "Enter the amount.", amount);
      if (!subField.value) missing.push("a subconsultant (add one in Edit tasks & budgets)");
      if (!(total > 0) || missing.length) {
        if (missing.length) bad("chips", `Choose ${missing.join(" and ")}.`, projectSelect);
        firstBad?.focus();
        return;
      }
      // Subconsultant invoices are recorded by admins/PMs, so they're approved.
      data = { kind, projectId, subId: subField.value, description: desc, date: date.value, amount: total };
      if (!editing) Object.assign(data, { approved: true, approvedDate: new Date().toISOString() });
    } else {
      const unit = info(category)?.unit || "";
      let money = null;
      if (unit) {
        const q = Number(quantity.value);
        const r = currentRate();
        if (!(q > 0)) bad("amount", `Enter the ${plural(unit)}.`, quantity);
        else if (!r) bad("amount", `No rate is set per ${unit}. Ask an admin to add one.`, quantity);
        else money = { quantity: q, rate: r, unit, amount: Math.round(q * r * 100) / 100 };
      } else {
        const total = Number(amount.value);
        if (!(total > 0)) bad("amount", "Enter the amount.", amount);
        else money = { quantity: null, rate: null, unit: null, amount: Math.round(total * 100) / 100 };
      }
      if (!desc) bad("description", "Say what it was for.", description);
      if (missing.length) bad("chips", `Choose ${missing.join(" and ")}.`, projectId ? date : projectSelect);
      // With receipt uploads a missing receipt only warns (on the row, after).
      const receiptOk = !needsReceipt() || receiptDone.checked || receiptsEnabled;
      if (!receiptOk) bad("receipt", "Save the receipt, then tick this.", receiptDone);
      if (!money || !desc || missing.length || !receiptOk) { firstBad?.focus(); return; }
      data = {
        kind, projectId, category, description: desc, date: date.value, ...money,
        personId: pickAnyPayer() || !paidBy.value ? paidBy.value || null : sessionPersonId,
      };
      // Editing a declined expense resubmits it, and editing an approved one
      // sends it back for approval (unless the project's PM made the change).
      if (editing && editing.declined) Object.assign(data, { declined: false, declineReason: null });
      // Adding or swapping only the receipt keeps it approved.
      if (editing && editing.approved && !trackedOnly(editing, getData().projects) && !manages(editing.projectId)
        && fieldValues() !== fieldsAtOpen) {
        Object.assign(data, { approved: false, approvedDate: null });
      }
      // Unpaid Pursuits: nothing to approve, it's only tracked.
      if (!editing && trackedOnly(data, getData().projects)) Object.assign(data, { approved: true, approvedDate: new Date().toISOString() });
    }
    const sentBack = !!(editing && editing.approved && data.approved === false);
    if (readingReceipt) { setError("receipt", "Still reading the receipt. Try again in a moment."); return; }
    const label = saveBtn.textContent;
    saveBtn.disabled = true;
    saveBtn.textContent = "Saving…";
    const receiptChange = receiptsEnabled && kind === "project" && (newReceipt || receiptRemoved);
    const oldPath = savedReceipt?.path || null;
    let receiptFailed = false;
    let uploaded = null;   // a new file saved for this expense
    try {
      if (editing) {
        // The file is saved first, so the expense and its receipt change together.
        if (receiptChange) {
          uploaded = newReceipt ? await saveReceiptFile({ ...editing, ...data }, newReceipt, sessionPersonId) : null;
          data.receipt = uploaded;
        }
        await Expenses.update(editing.id, data);
      } else {
        const ref = await Expenses.add({ ...data, createdByPersonId: sessionPersonId });
        // A new expense needs its id before its receipt can be saved.
        if (receiptChange && newReceipt && ref?.id) {
          try {
            uploaded = await saveReceiptFile({ ...data, id: ref.id, createdByPersonId: sessionPersonId }, newReceipt, sessionPersonId);
            await Expenses.update(ref.id, { receipt: uploaded });
          } catch (err) {
            console.warn("Couldn't save the receipt.", err);
            if (uploaded) deleteReceiptFile(uploaded.path);
            receiptFailed = true;
          }
        }
      }
      if (editing && receiptChange && oldPath && oldPath !== uploaded?.path) deleteReceiptFile(oldPath);
      if (editing) notifyEntries([{ ...editing, ...data, isExpense: true }], { by: sessionPersonId, data: getData(), verb: "edited" });
      close();
      showToast(receiptFailed ? "Expense added, but the receipt didn't save. Add it again from the expense."
        : !editing ? (kind === "sub" ? "Sub expense added." : "Expense added.")
        : sentBack ? "Expense updated and sent back for approval." : "Expense updated.");
    } catch (err) {
      // The expense didn't change, so a file saved for it isn't needed.
      if (editing && uploaded) deleteReceiptFile(uploaded.path);
      setError("chips", "Couldn't save. Check your connection and try again.");
    } finally {
      saveBtn.disabled = false;
      saveBtn.textContent = label;
    }
  });

  return { open };
}
