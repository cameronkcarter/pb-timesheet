// "Download receipts": one PDF of a project's receipts, built in the browser.
// A first page lists the expenses (date, person, category and description,
// amount, total, and "No receipt" where one's missing), then the receipts in
// the same order, each with a caption (date, category, amount, person).
//
// Two per page (the default) pairs receipt-sized pages on a letter sheet:
// tall ones side by side, wide ones top and bottom. Pages already about
// letter size (hotel folios, vendor invoices) get a sheet of their own, since
// at half size they'd be hard to read. One per page gives every receipt its
// own sheet.
import { esc, closeOnBackdropClick, projectShortName } from "./util.js";
import { loadPdfLib, getReceiptBlob } from "./receipts.js";
import { categoryInfo } from "./expenses.js";

const LETTER = [612, 792];   // points
const MARGIN = 36;
const CAPTION = 16;          // room for a caption above a receipt
const GAP = 18;              // between two receipts on a sheet
const FULL_PAGE = 540;       // a page whose shorter side is this big is "letter size"

const money = (n) => (Number(n) || 0).toLocaleString("en-US", { style: "currency", currency: "USD" });
const shortDate = (iso) => (iso ? new Date(iso + "T00:00:00").toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" }) : "");
// The built-in PDF font only has Latin characters; anything else becomes "?".
const plain = (s) => String(s ?? "").replace(/[‘’]/g, "'").replace(/[“”]/g, '"')
  .replace(/[–—]/g, "-").replace(/…/g, "...").replace(/[^\x20-\x7E -ÿ]/g, "?");

function fit(text, font, size, width) {
  text = plain(text);
  if (font.widthOfTextAtSize(text, size) <= width) return text;
  while (text.length > 1 && font.widthOfTextAtSize(text + "...", size) > width) text = text.slice(0, -1);
  return text + "...";
}

// expenses: in the order they should appear, each { ...expense, personName }.
// Returns { blob, missing } (missing: how many have no receipt or a file
// that couldn't be read).
export async function buildReceiptsPdf({ title, expenses, perPage = 2 }) {
  const { PDFDocument, StandardFonts, rgb } = await loadPdfLib();
  const out = await PDFDocument.create();
  out.setTitle(plain(title));
  const font = await out.embedFont(StandardFonts.Helvetica);
  const bold = await out.embedFont(StandardFonts.HelveticaBold);
  const ink = rgb(0.15, 0.12, 0.07);
  const muted = rgb(0.43, 0.41, 0.45);
  const line = rgb(0.85, 0.83, 0.86);

  // Fetch every receipt first, so the list can say which couldn't be read.
  const items = [];
  for (const e of expenses) {
    let src = null;
    // Mileage and the like need no receipt, so aren't flagged.
    const needs = !categoryInfo(e.category) || categoryInfo(e.category).receipt;
    let status = e.receipt || !needs ? "" : "No receipt";
    if (e.receipt) {
      try {
        const bytes = new Uint8Array(await (await getReceiptBlob(e.receipt.path)).arrayBuffer());
        src = await PDFDocument.load(bytes, { ignoreEncryption: true });
      } catch (err) {
        console.warn("Couldn't read a receipt.", err);
        status = "Receipt missing";
      }
    }
    items.push({ e, src, status });
  }

  // ---------- The list ----------
  const cols = [MARGIN, MARGIN + 78, MARGIN + 190, LETTER[0] - MARGIN];   // date, person, what, amount (right edge)
  let page = null;
  let y = 0;
  const newListPage = (first) => {
    page = out.addPage(LETTER);
    y = LETTER[1] - MARGIN;
    if (first) {
      page.drawText(fit(title, bold, 16, LETTER[0] - 2 * MARGIN), { x: MARGIN, y: y - 16, size: 16, font: bold, color: ink });
      y -= 40;
    }
    [["Date", cols[0]], ["Person", cols[1]], ["Expense", cols[2]]].forEach(([t, x]) => page.drawText(t, { x, y, size: 9, font: bold, color: muted }));
    page.drawText("Amount", { x: cols[3] - bold.widthOfTextAtSize("Amount", 9), y, size: 9, font: bold, color: muted });
    y -= 8;
    page.drawLine({ start: { x: MARGIN, y }, end: { x: LETTER[0] - MARGIN, y }, thickness: 0.75, color: line });
    y -= 16;
  };
  newListPage(true);
  let total = 0;
  let group = null;
  for (const { e, status } of items) {
    if (y < MARGIN + 40) newListPage(false);
    // Several invoices in one file: a heading over each one's expenses.
    if (e.groupLabel && e.groupLabel !== group) {
      group = e.groupLabel;
      if (y < MARGIN + 60) newListPage(false);
      page.drawText(fit(group, bold, 10, LETTER[0] - 2 * MARGIN), { x: cols[0], y: y - 2, size: 10, font: bold, color: rgb(0.38, 0.19, 0.42) });
      y -= 20;
    }
    total += Number(e.amount) || 0;
    const what = [e.category || "Expense", e.description].filter(Boolean).join(" - ");
    const amt = money(e.amount);
    page.drawText(plain(shortDate(e.date)), { x: cols[0], y, size: 10, font, color: ink });
    page.drawText(fit(e.personName || "Company", font, 10, cols[2] - cols[1] - 8), { x: cols[1], y, size: 10, font, color: ink });
    const whatWidth = cols[3] - cols[2] - 80 - (status ? 70 : 0);
    page.drawText(fit(what, font, 10, whatWidth), { x: cols[2], y, size: 10, font, color: ink });
    if (status) page.drawText(status, { x: cols[3] - 80 - 66, y, size: 9, font: bold, color: rgb(0.54, 0.31, 0.06) });
    page.drawText(amt, { x: cols[3] - font.widthOfTextAtSize(amt, 10), y, size: 10, font, color: ink });
    y -= 18;
  }
  y += 6;
  page.drawLine({ start: { x: MARGIN, y }, end: { x: LETTER[0] - MARGIN, y }, thickness: 0.75, color: line });
  y -= 16;
  const totalText = money(total);
  page.drawText("Total", { x: cols[2], y, size: 10, font: bold, color: ink });
  page.drawText(totalText, { x: cols[3] - bold.widthOfTextAtSize(totalText, 10), y, size: 10, font: bold, color: ink });

  // ---------- The receipts ----------
  // Every receipt page, with its caption.
  const slots = [];
  for (const { e, src } of items) {
    if (!src) continue;
    const embedded = await out.embedPdf(src, src.getPageIndices());
    const caption = [shortDate(e.date), e.category || "Expense", money(e.amount), e.personName || "Company"].join("  ·  ");
    embedded.forEach((p, i) => {
      const { width, height } = p;
      slots.push({
        p, width, height,
        caption: embedded.length > 1 ? `${caption}  (page ${i + 1} of ${embedded.length})` : caption,
        full: Math.min(width, height) >= FULL_PAGE,
      });
    });
  }

  const draw = (sheet, s, box) => {
    const cap = fit(s.caption, font, 9, box.w);
    sheet.drawText(cap, { x: box.x, y: box.y + box.h - 10, size: 9, font, color: muted });
    const room = { w: box.w, h: box.h - CAPTION };
    const scale = Math.min(room.w / s.width, room.h / s.height, 1.5);
    const w = s.width * scale;
    const h = s.height * scale;
    // Centered across, top-aligned under its caption.
    sheet.drawPage(s.p, { x: box.x + (room.w - w) / 2, y: box.y + room.h - h, width: w, height: h });
  };
  const inner = { x: MARGIN, y: MARGIN, w: LETTER[0] - 2 * MARGIN, h: LETTER[1] - 2 * MARGIN };

  for (let i = 0; i < slots.length; i++) {
    const s = slots[i];
    const sheet = out.addPage(LETTER);
    const next = slots[i + 1];
    if (perPage === 1 || s.full || !next || next.full) {
      draw(sheet, s, inner);
      continue;
    }
    // Two on a sheet: side by side if the first is tall, else top and bottom.
    if (s.height >= s.width) {
      const w = (inner.w - GAP) / 2;
      draw(sheet, s, { ...inner, w });
      draw(sheet, next, { ...inner, x: inner.x + w + GAP, w });
    } else {
      const h = (inner.h - GAP) / 2;
      draw(sheet, s, { ...inner, y: inner.y + h + GAP, h });
      draw(sheet, next, { ...inner, h });
    }
    i++;
  }

  const blob = new Blob([await out.save()], { type: "application/pdf" });
  return { blob, missing: items.filter((x) => x.status).length };
}

export function downloadBlob(blob, fileName) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = fileName.replace(/[\\/:*?"<>|]+/g, "-");
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 60000);
}

// The expenses that go in: project expenses (not subs, not declined), oldest
// first. which: { invoiceId } | { notInvoiced: true } | { otherInvoiced: true }
// | { from, to }.
export function pickExpenses(all, projectId, which, invoiceIds = null) {
  return all.filter((e) => e.projectId === projectId && e.kind !== "sub" && !e.declined)
    .filter((e) => (which.invoiceId ? e.invoiceId === which.invoiceId
      : which.notInvoiced ? !e.invoiced
        : which.otherInvoiced ? e.invoiced && !invoiceIds?.has(e.invoiceId)
          : (!which.from || e.date >= which.from) && (!which.to || e.date <= which.to)))
    .sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));
}

const invoiceLabel = (inv) => `Invoice ${inv.invoiceNumber || ""}`.trim();
const invoiceDate = (inv) => (inv.date ? shortDate(String(inv.date).slice(0, 10)) : "");

// The download groups for a project: each of its invoices that has expenses
// (oldest first, after any invoiced expenses whose invoice is gone), then
// the ones not invoiced yet. Each: { key, label, date, list, receipts, total }.
export function receiptGroups(project, invoices, expenses) {
  const mine = invoices.filter((i) => i.projectId === project.id && !i.void)
    .sort((a, b) => ((a.date || "") < (b.date || "") ? -1 : (a.date || "") > (b.date || "") ? 1 : 0));
  const ids = new Set(mine.map((i) => i.id));
  const make = (key, label, date, list) => ({
    key, label, date, list,
    receipts: list.filter((e) => e.receipt).length,
    // Receipts expected: mileage and the like need none.
    needed: list.filter((e) => e.receipt || !categoryInfo(e.category) || categoryInfo(e.category).receipt).length,
    total: list.reduce((t, e) => t + (Number(e.amount) || 0), 0),
  });
  const groups = [make("other", "Earlier invoices", "", pickExpenses(expenses, project.id, { otherInvoiced: true }, ids)),
    ...mine.map((inv) => make(`inv:${inv.id}`, invoiceLabel(inv), invoiceDate(inv), pickExpenses(expenses, project.id, { invoiceId: inv.id })))];
  groups.push(make("open", "Not invoiced", "", pickExpenses(expenses, project.id, { notInvoiced: true })));
  return groups.filter((g) => g.list.length);
}

// Builds and downloads; returns a message for a toast. Either one invoice
// (the Invoices tab), which (a pickExpenses filter), or groups (from
// receiptGroups, downloaded together in that order).
export async function downloadReceipts({ project, invoice = null, which = null, groups = null, expenses, people, perPage = 2 }) {
  const nameOf = (id) => people.find((p) => p.id === id)?.name || "";
  let list;
  let what;
  if (groups) {
    const many = groups.length > 1;
    list = groups.flatMap((g) => g.list.map((e) => ({ ...e, groupLabel: many ? [g.label, g.date].filter(Boolean).join(" - ") : "" })));
    what = !many ? groups[0]?.label : groups.length <= 3 ? groups.map((g) => g.label.replace(/^Invoice /, "")).join(", ") : `${groups.length} groups`;
    if (many && groups.length <= 3 && groups.some((g) => g.key.startsWith("inv:"))) what = `Invoices ${what}`;
  } else {
    list = pickExpenses(expenses, project.id, invoice ? { invoiceId: invoice.id } : which);
    what = invoice ? invoiceLabel(invoice)
      : which.notInvoiced ? "Not invoiced"
        : [which.from, which.to].filter(Boolean).join(" to ") || "All";
  }
  list = list.map((e) => ({ ...e, personName: e.personId ? nameOf(e.personId) : "Company" }));
  if (!list.length) return { ok: false, message: "No expenses in that set." };
  const { blob, missing } = await buildReceiptsPdf({ title: `${project.name} - Receipts - ${what}`, expenses: list, perPage });
  downloadBlob(blob, `${projectShortName(project)} - Receipts - ${what}.pdf`);
  return { ok: true, message: missing ? `Downloaded. ${missing} without a receipt ${missing === 1 ? "is" : "are"} listed on the first page.` : "Downloaded." };
}

// ---------- The dialog (Expenses tab) ----------
// A table of the project's invoices (and Not invoiced), each with its
// expense count, receipts and total. Tick one or more to download together.
const MARKUP = `
<div id="rcptDlModal" class="modal-overlay" style="display:none;">
  <div class="modal sheet-modal rcpt-dl-modal" role="dialog" aria-modal="true" aria-labelledby="rcptDlTitle">
    <div class="sheet-head">
      <div><h2 id="rcptDlTitle">Download receipts</h2><div class="sheet-sub" id="rcptDlProject"></div></div>
      <button type="button" class="icon-btn sheet-close" id="rcptDlClose" aria-label="Close">&times;</button>
    </div>
    <div class="sheet-body">
      <table class="rcpt-dl-table">
        <thead><tr>
          <th class="rcpt-dl-check"><input type="checkbox" id="rcptDlAll" aria-label="Select all" /></th>
          <th>Invoice</th><th>Date</th><th class="num">Expenses</th><th class="num">Receipts</th><th class="num">Total</th>
        </tr></thead>
        <tbody id="rcptDlRows"></tbody>
        <tfoot><tr class="rcpt-dl-sum">
          <td></td><td colspan="2" id="rcptDlSumLabel"></td><td class="num" id="rcptDlSumCount"></td><td class="num" id="rcptDlSumRcpt"></td><td class="num" id="rcptDlSumTotal"></td>
        </tr></tfoot>
      </table>
      <div class="field">
        <div class="rcpt-dl-label" id="rcptDlLayoutLabel">Layout</div>
        <div class="segmented" role="radiogroup" aria-labelledby="rcptDlLayoutLabel" id="rcptDlLayout">
          <button type="button" role="radio" data-per="2">2 per page</button>
          <button type="button" role="radio" data-per="1">1 per page</button>
        </div>
      </div>
      <div class="field-error" id="rcptDlError" role="alert" hidden></div>
    </div>
    <div class="sheet-foot">
      <button type="button" class="secondary" id="rcptDlCancel">Cancel</button>
      <button type="button" id="rcptDlGo">Download</button>
    </div>
  </div>
</div>`;

// "4", or "3 of 4" in amber when some are missing.
const receiptsText = (g) => (g.receipts >= g.needed ? String(g.receipts)
  : `<span class="rcpt-dl-missing" title="${g.needed - g.receipts} missing">${g.receipts} of ${g.needed}</span>`);

let dlg = null;
export function openReceiptsDialog({ project, invoices, expenses, people, onDone }) {
  if (!dlg) {
    document.body.insertAdjacentHTML("beforeend", MARKUP);
    const $ = (id) => document.getElementById(id);
    dlg = { $, modal: $("rcptDlModal"), per: 2, ctx: null, opener: null, groups: [] };
    const close = () => { dlg.modal.style.display = "none"; dlg.opener?.focus?.(); };
    dlg.close = close;
    $("rcptDlClose").addEventListener("click", close);
    $("rcptDlCancel").addEventListener("click", close);
    closeOnBackdropClick(dlg.modal, close);
    dlg.modal.addEventListener("keydown", (e) => { if (e.key === "Escape") { e.preventDefault(); close(); } });
    const boxFor = (key) => [...$("rcptDlRows").querySelectorAll("input[data-key]")].find((b) => b.dataset.key === key);
    dlg.boxFor = boxFor;
    const picked = () => dlg.groups.filter((g) => boxFor(g.key)?.checked);
    // The footer row sums what's ticked.
    const sum = () => {
      const sel = picked();
      const boxes = [...$("rcptDlRows").querySelectorAll("input[type=checkbox]")];
      $("rcptDlRows").querySelectorAll("tr").forEach((tr) => tr.classList.toggle("on", !!tr.querySelector("input")?.checked));
      const all = $("rcptDlAll");
      all.checked = sel.length > 0 && sel.length === boxes.length;
      all.indeterminate = sel.length > 0 && sel.length < boxes.length;
      const n = sel.reduce((t, g) => t + g.list.length, 0);
      const r = sel.reduce((t, g) => t + g.receipts, 0);
      $("rcptDlSumLabel").textContent = sel.length ? `${sel.length} selected` : "None selected";
      $("rcptDlSumCount").textContent = sel.length ? n : "";
      $("rcptDlSumRcpt").innerHTML = sel.length ? receiptsText({ receipts: r, needed: sel.reduce((t, g) => t + g.needed, 0) }) : "";
      $("rcptDlSumTotal").textContent = sel.length ? money(sel.reduce((t, g) => t + g.total, 0)) : "";
      $("rcptDlGo").disabled = !sel.length;
      $("rcptDlError").hidden = true;
    };
    dlg.sum = sum;
    $("rcptDlRows").addEventListener("change", sum);
    // Clicking anywhere on a row ticks it.
    $("rcptDlRows").addEventListener("click", (e) => {
      if (e.target.closest("input, label")) return;
      const box = e.target.closest("tr")?.querySelector("input");
      if (box) { box.checked = !box.checked; sum(); }
    });
    $("rcptDlAll").addEventListener("change", () => {
      const on = $("rcptDlAll").checked;
      $("rcptDlRows").querySelectorAll("input[type=checkbox]").forEach((b) => { b.checked = on; });
      sum();
    });
    const layout = $("rcptDlLayout");
    const setPer = (n) => {
      dlg.per = n;
      layout.querySelectorAll("button").forEach((b) => {
        const on = Number(b.dataset.per) === n;
        b.classList.toggle("on", on);
        b.setAttribute("aria-checked", String(on));
        b.tabIndex = on ? 0 : -1;
      });
    };
    dlg.setPer = setPer;
    layout.addEventListener("click", (e) => { const b = e.target.closest("[data-per]"); if (b) setPer(Number(b.dataset.per)); });
    layout.addEventListener("keydown", (e) => {
      if (!["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown"].includes(e.key)) return;
      e.preventDefault();
      setPer(dlg.per === 2 ? 1 : 2);
      layout.querySelector(`[data-per="${dlg.per}"]`).focus();
    });
    $("rcptDlGo").addEventListener("click", async () => {
      const { project: p, expenses: all, people: ppl, onDone: done } = dlg.ctx;
      const groups = picked();
      const err = $("rcptDlError");
      err.hidden = true;
      if (!groups.length) return;
      const go = $("rcptDlGo");
      go.disabled = true;
      go.textContent = "Building…";
      try {
        const res = await downloadReceipts({ project: p, groups, expenses: all, people: ppl, perPage: dlg.per });
        if (!res.ok) { err.textContent = res.message; err.hidden = false; return; }
        close();
        done?.(res.message);
      } catch (e) {
        console.warn(e);
        err.textContent = "Couldn't build the PDF. Check your connection and try again.";
        err.hidden = false;
      } finally {
        go.disabled = false;
        go.textContent = "Download";
      }
    });
  }
  const { $ } = dlg;
  dlg.ctx = { project, invoices, expenses, people, onDone };
  dlg.opener = document.activeElement;
  $("rcptDlProject").textContent = project.name;
  // Newest first in the table; downloaded oldest first.
  dlg.groups = receiptGroups(project, invoices, expenses);
  const shown = [...dlg.groups].reverse();
  const open = shown.findIndex((g) => g.key === "open");
  if (open > 0) shown.unshift(...shown.splice(open, 1));
  $("rcptDlRows").innerHTML = shown.length ? shown.map((g, i) => {
    const id = `rcptDlRow${i}`;
    return `<tr>
      <td class="rcpt-dl-check"><input type="checkbox" id="${id}" data-key="${esc(g.key)}" /></td>
      <td><label for="${id}">${esc(g.label)}</label></td>
      <td>${esc(g.date)}</td>
      <td class="num">${g.list.length}</td>
      <td class="num">${receiptsText(g)}</td>
      <td class="num">${money(g.total)}</td>
    </tr>`;
  }).join("") : '<tr><td colspan="6" class="rcpt-dl-empty">No expenses on this project yet.</td></tr>';
  // Start with the newest invoice ticked (or Not invoiced, if that's all).
  const first = shown.find((g) => g.key !== "open") || shown[0];
  if (first) dlg.boxFor(first.key).checked = true;
  dlg.sum();
  dlg.setPer(2);
  dlg.modal.style.display = "flex";
  ($("rcptDlRows").querySelector("input") || $("rcptDlCancel")).focus();
}
