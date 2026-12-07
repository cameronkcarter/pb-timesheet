// "Download receipts": one PDF of a project's receipts, built in the browser.
// The first page (or pages) is a summary styled like the invoice PDF: the
// logo, a purple header, the project's details, then a table of the
// expenses (date, person, category, description, paid by, receipt, amount),
// a heading and subtotal per invoice, and the total. Then the receipts in the
// same order, each with a caption (date, category, amount, person).
//
// Two per page (the default) pairs receipt-sized pages on a letter sheet:
// tall ones side by side, wide ones top and bottom. Pages already about
// letter size (hotel folios, vendor invoices) get a sheet of their own, since
// at half size they'd be hard to read. One per page gives every receipt its
// own sheet.
import { esc, closeOnBackdropClick, projectShortName } from "./util.js";
import { loadPdfLib, getReceiptBlob, ReceiptError } from "./receipts.js";
import { categoryInfo, expenseQtyText } from "./expenses.js";

const LETTER = [612, 792];   // points
const MARGIN = 36;
const CAPTION = 16;          // room for a caption above a receipt
const GAP = 18;              // between two receipts on a sheet
const FULL_PAGE = 540;       // a page whose shorter side is this big is "letter size"
const PURPLE = [92, 38, 112];        // same as the invoice PDF
const PURPLE_TINT = [240, 232, 245];
const AMBER = [138, 79, 16];
const GRAY = [110, 104, 120];

const money = (n) => (Number(n) || 0).toLocaleString("en-US", { style: "currency", currency: "USD" });
const shortDate = (iso) => (iso ? new Date(iso + "T00:00:00").toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" }) : "");
const mdy = (iso) => { if (!iso) return ""; const d = new Date(iso + "T00:00:00"); return `${d.getMonth() + 1}/${d.getDate()}/${String(d.getFullYear()).slice(2)}`; };
// The built-in PDF font only has Latin characters; anything else becomes "?".
const plain = (s) => String(s ?? "").replace(/[‘’]/g, "'").replace(/[“”]/g, '"')
  .replace(/[–—]/g, "-").replace(/…/g, "...").replace(/[^\x20-\x7E -ÿ]/g, "?");

function fit(text, font, size, width) {
  text = plain(text);
  if (font.widthOfTextAtSize(text, size) <= width) return text;
  while (text.length > 1 && font.widthOfTextAtSize(text + "...", size) > width) text = text.slice(0, -1);
  return text + "...";
}

// jsPDF and its table plugin (the invoice PDF's tools), loaded on first use.
const JSPDF = "https://cdnjs.cloudflare.com/ajax/libs/jspdf/2.5.1/jspdf.umd.min.js";
const AUTOTABLE = "https://cdnjs.cloudflare.com/ajax/libs/jspdf-autotable/3.8.2/jspdf.plugin.autotable.min.js";
let jspdfPromise = null;
const addScript = (src) => new Promise((resolve, reject) => {
  const el = document.createElement("script");
  el.src = src;
  el.onload = resolve;
  el.onerror = () => reject(new Error("Couldn't load " + src));
  document.head.append(el);
});
function loadJsPdf() {
  if (window.jspdf?.jsPDF?.API?.autoTable) return Promise.resolve(window.jspdf.jsPDF);
  jspdfPromise = jspdfPromise || (async () => {
    if (!window.jspdf?.jsPDF) await addScript(JSPDF);
    if (!window.jspdf.jsPDF.API.autoTable) await addScript(AUTOTABLE);
    return window.jspdf.jsPDF;
  })().catch((e) => { jspdfPromise = null; throw e; });
  return jspdfPromise;
}

// The logo, shrunk to print size as a JPEG on white (as on the invoice PDF).
let logoPromise = null;
function loadLogo() {
  logoPromise = logoPromise || new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => {
      const canvas = document.createElement("canvas");
      canvas.width = canvas.height = 300;
      const ctx = canvas.getContext("2d");
      ctx.fillStyle = "#fff";
      ctx.fillRect(0, 0, 300, 300);
      ctx.drawImage(img, 0, 0, 300, 300);
      resolve(canvas.toDataURL("image/jpeg", 0.9));
    };
    img.onerror = reject;
    img.src = "Place%20Builder%20Logo.png";
  });
  return logoPromise;
}

// The summary pages, as PDF bytes. items: [{ e, status }] in order, each e
// with personName, paidBy and (when several invoices) groupLabel.
async function summaryPdf({ project, what, items }) {
  const jsPDF = await loadJsPdf();
  const doc = new jsPDF({ unit: "mm", format: "letter" });
  const W = doc.internal.pageSize.getWidth();
  const mx = 14;
  const rx = W - mx;

  doc.setFont("helvetica", "bold");
  doc.setFontSize(22);
  doc.setTextColor(...PURPLE);
  doc.text("EXPENSE RECEIPTS", mx, 24);
  try {
    doc.addImage(await loadLogo(), "JPEG", rx - 26, 6, 26, 26, "pb-logo");
  } catch (_) { /* the logo is a nice-to-have */ }

  // Details, under a purple bar as on the invoice.
  let y = 36;
  doc.setFillColor(...PURPLE);
  doc.rect(mx, y, rx - mx, 5, "F");
  doc.setFontSize(8.5);
  doc.setTextColor(255, 255, 255);
  doc.text("DETAILS", mx + 2, y + 3.6);
  y += 10;
  const total = items.reduce((t, { e }) => t + (Number(e.amount) || 0), 0);
  const needed = items.filter((x) => x.status !== "N/A").length;
  const attached = items.filter((x) => x.status === "Attached").length;
  const details = [
    ["Project", project.name + (project.projectNumber ? ` (#${project.projectNumber})` : "")],
    project.client ? ["Client", project.client] : null,
    ["Includes", what],
    ["Expenses", String(items.length)],
    ["Receipts", `${attached} of ${needed} attached`],
    ["Total", money(total)],
    ["Downloaded", shortDate(new Date().toISOString().slice(0, 10))],
  ].filter(Boolean);
  doc.setFontSize(9);
  const labelW = Math.max(...details.map(([l]) => doc.getTextWidth(l))) + 4;
  doc.setTextColor(0, 0, 0);
  details.forEach(([label, value]) => {
    doc.setFont("helvetica", "bold");
    doc.text(label, mx, y);
    doc.setFont("helvetica", "normal");
    const lines = doc.splitTextToSize(plain(value), rx - mx - labelW);
    doc.text(lines, mx + labelW, y);
    y += 5 * lines.length;
  });
  y += 3;

  // The table: a heading row and subtotal per invoice when there are several.
  const body = [];
  const kind = [];           // "group" | "row" | "total", per body row
  const status = [];         // receipt status per row (for its color)
  const sections = [];
  items.forEach((it) => {
    const last = sections[sections.length - 1];
    if (last && last.label === (it.e.groupLabel || "")) last.items.push(it);
    else sections.push({ label: it.e.groupLabel || "", items: [it] });
  });
  sections.forEach((sec) => {
    if (sec.label) {
      const sub = sec.items.reduce((t, { e }) => t + (Number(e.amount) || 0), 0);
      body.push([{ content: plain(sec.label), colSpan: 6 }, money(sub)]);
      kind.push("group");
      status.push("");
    }
    sec.items.forEach(({ e, status: st }) => {
      const qty = expenseQtyText(e);
      body.push([
        mdy(e.date),
        plain(e.personName),
        plain(e.category || "Expense"),
        plain([e.description, qty ? `(${qty})` : ""].filter(Boolean).join(" ")) || "-",
        plain(e.paidBy),
        st,
        money(e.amount),
      ]);
      kind.push("row");
      status.push(st);
    });
  });
  body.push([{ content: "Total", colSpan: 6 }, money(total)]);
  kind.push("total");
  status.push("");

  doc.autoTable({
    startY: y,
    theme: "grid",
    margin: { left: mx, right: mx },
    head: [["Date", "Person", "Category", "Description", "Paid by", "Receipt", "Amount"]],
    body,
    styles: { font: "helvetica", fontSize: 8, cellPadding: { top: 1.4, right: 2, bottom: 1.4, left: 2 }, lineColor: [200, 192, 206], lineWidth: 0.1, textColor: [0, 0, 0], valign: "top" },
    headStyles: { fillColor: PURPLE, textColor: 255, fontStyle: "bold", fontSize: 8 },
    alternateRowStyles: { fillColor: [250, 248, 251] },
    columnStyles: {
      0: { cellWidth: 16 },
      1: { cellWidth: 28 },
      2: { cellWidth: 22 },
      3: { cellWidth: "auto" },
      4: { cellWidth: 26 },
      5: { cellWidth: 17 },
      6: { cellWidth: 22, halign: "right" },
    },
    didParseCell: (hd) => {
      if (hd.section !== "body") return;
      const k = kind[hd.row.index];
      if (k === "group") {
        hd.cell.styles.fontStyle = "bold";
        hd.cell.styles.fillColor = PURPLE_TINT;
        hd.cell.styles.textColor = PURPLE;
      } else if (k === "total") {
        hd.cell.styles.fontStyle = "bold";
        hd.cell.styles.fillColor = [236, 232, 240];
      } else if (hd.column.index === 5) {
        const st = status[hd.row.index];
        if (st === "Missing" || st === "Can't open") { hd.cell.styles.textColor = AMBER; hd.cell.styles.fontStyle = "bold"; }
        if (st === "N/A") hd.cell.styles.textColor = GRAY;
      }
      if (k !== "row" && hd.column.index === 6) hd.cell.styles.halign = "right";
    },
  });
  // Page numbers, bottom right.
  const n = doc.internal.getNumberOfPages();
  for (let i = 1; i <= n; i++) {
    doc.setPage(i);
    doc.setFont("helvetica", "normal");
    doc.setFontSize(8);
    doc.setTextColor(...GRAY);
    doc.text(plain(`${project.name} - Expense Receipts`), mx, doc.internal.pageSize.getHeight() - 8);
    if (n > 1) doc.text(`${i} of ${n}`, rx, doc.internal.pageSize.getHeight() - 8, { align: "right" });
  }
  return doc.output("arraybuffer");
}

// expenses: in the order they should appear, each { ...expense, personName,
// paidBy, groupLabel? }. Returns { blob, missing } (missing: how many need a
// receipt and have none, or have a file that couldn't be read).
// Why a receipt couldn't be read, in a few words.
export function receiptReadReason(err) {
  const code = String(err?.code || "");
  if (code.endsWith("unauthorized") || code.endsWith("unauthenticated")) return "not allowed to read it";
  if (code.endsWith("object-not-found")) return "the file is gone";
  if (code.endsWith("retry-limit-exceeded") || code.endsWith("canceled")) return "the download didn't finish";
  if (err instanceof ReceiptError && /isn't in this browser/.test(err.message)) return "its file isn't stored on staging";
  return "couldn't download it";
}

// "Dec 3, Meals, $45.00 (Sam Staff)", naming an expense in a message.
export const expenseName = (e) => `${shortDate(e.date)}, ${plain(e.category || "Expense")}, ${money(e.amount)}${e.personName && e.personName !== "-" ? ` (${e.personName})` : ""}`;

// Reads one receipt: { ok, blob, pages, reason }.
export async function readReceipt(receipt) {
  try {
    const blob = await getReceiptBlob(receipt.path);
    const { PDFDocument } = await loadPdfLib();
    const doc = await PDFDocument.load(new Uint8Array(await blob.arrayBuffer()), { ignoreEncryption: true }).catch(() => null);
    if (!doc) return { ok: false, reason: "the file isn't a readable PDF" };
    return { ok: true, blob, pages: doc.getPageCount() };
  } catch (err) {
    console.warn("Couldn't read a receipt.", err);
    return { ok: false, reason: receiptReadReason(err) };
  }
}

// fetched: optional Map of receipt path → readReceipt result (from the
// preview), so files aren't downloaded twice.
export async function buildReceiptsPdf({ title, project, what, expenses, perPage = 2, fetched = null }) {
  const { PDFDocument, StandardFonts, rgb } = await loadPdfLib();
  const out = await PDFDocument.create();
  out.setTitle(plain(title));
  const font = await out.embedFont(StandardFonts.Helvetica);
  const muted = rgb(0.43, 0.41, 0.45);

  // Fetch every receipt first, so the summary can say which couldn't be read.
  const items = [];
  for (const e of expenses) {
    let src = null;
    // Mileage and the like need no receipt.
    const needs = !categoryInfo(e.category) || categoryInfo(e.category).receipt;
    let status = e.receipt ? "Attached" : needs ? "Missing" : "N/A";
    let reason = "";
    if (e.receipt) {
      const got = fetched?.get(e.receipt.path)?.ok ? fetched.get(e.receipt.path) : await readReceipt(e.receipt);
      if (got.ok) src = await PDFDocument.load(new Uint8Array(await got.blob.arrayBuffer()), { ignoreEncryption: true }).catch(() => null);
      if (!src) { status = "Can't open"; reason = got.reason || "the file isn't a readable PDF"; }
    }
    items.push({ e, src, status, reason });
  }

  // ---------- The summary ----------
  const summary = await PDFDocument.load(await summaryPdf({ project, what, items }));
  (await out.copyPages(summary, summary.getPageIndices())).forEach((pg) => out.addPage(pg));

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
  return {
    blob,
    missing: items.filter((x) => x.status === "Missing").length,
    failed: items.filter((x) => x.status === "Can't open").map(({ e, reason }) => ({ e, reason })),
    attached: items.filter((x) => x.src).length,
  };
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

// "Couldn't open 2 receipts: Dec 3, Meals, $45.00 (Sam) (not allowed to read it); …"
export function failedText(failed) {
  const n = failed.length;
  const list = failed.slice(0, 4).map(({ e, reason }) => `${expenseName(e)}: ${reason}`).join("; ");
  return `Couldn't open ${n === 1 ? "1 receipt" : `${n} receipts`}: ${list}${n > 4 ? `; and ${n - 4} more` : ""}.`;
}

// Builds and downloads; returns a message for a toast. Either one invoice
// (the Invoices tab), which (a pickExpenses filter), or groups (from
// receiptGroups, downloaded together in that order).
export async function downloadReceipts(opts) {
  const res = await receiptsPdfFor(opts);
  if (!res.ok) return res;
  downloadBlob(res.blob, res.fileName);
  if (res.failed.length) return { ok: true, error: true, message: `Downloaded, but it's missing some. ${failedText(res.failed)}` };
  return { ok: true, message: res.missing ? `Downloaded. ${res.missing} without a receipt ${res.missing === 1 ? "is" : "are"} listed on the first page.` : "Downloaded." };
}

// The expenses that go in, in order, each with personName and paidBy (and
// groupLabel when several groups), and what the set is called.
export function receiptsList({ project, invoice = null, which = null, groups = null, expenses, people }) {

  const nameOf = (id) => people.find((p) => p.id === id)?.name || "";
  let list;
  let what;
  if (groups) {
    const many = groups.length > 1;
    list = groups.flatMap((g) => g.list.map((e) => ({ ...e, groupLabel: many ? [g.label, g.date].filter(Boolean).join("  -  ") : "" })));
    what = !many ? groups[0]?.label : groups.length <= 3 ? groups.map((g) => g.label.replace(/^Invoice /, "")).join(", ") : `${groups.length} groups`;
    if (many && groups.length <= 3 && groups.some((g) => g.key.startsWith("inv:"))) what = `Invoices ${what}`;
  } else {
    list = pickExpenses(expenses, project.id, invoice ? { invoiceId: invoice.id } : which);
    what = invoice ? invoiceLabel(invoice)
      : which.notInvoiced ? "Not invoiced"
        : [which.from, which.to].filter(Boolean).join(" to ") || "All";
  }
  // Person: who it's for (paid it, or added it when the company paid).
  list = list.map((e) => ({
    ...e,
    personName: nameOf(e.personId || e.createdByPersonId) || "-",
    paidBy: e.personId ? nameOf(e.personId) || "-" : "Company",
  }));
  // The summary spells out which: "Invoice 12 (Nov 30, 2026), Not invoiced".
  const long = groups
    ? groups.map((g) => (g.date ? `${g.label} (${g.date})` : g.label)).join(", ")
    : invoice ? [invoiceLabel(invoice), invoiceDate(invoice) && `(${invoiceDate(invoice)})`].filter(Boolean).join(" ")
      : what;
  return { list, what, long };
}

// Builds the receipts PDF without saving it: { ok, blob, fileName, title,
// what, count, missing, failed }. Not ok (with a message) when there's no
// receipt to put in it, so it never comes out empty without saying why.
export async function receiptsPdfFor({ perPage = 2, fetched = null, ...opts }) {
  const { project } = opts;
  const { list, what, long } = receiptsList(opts);
  if (!list.length) return { ok: false, message: "No expenses in that set." };
  if (!list.some((e) => e.receipt)) return { ok: false, message: "None of these expenses has a receipt yet." };
  const title = `${project.name} - Expense Receipts - ${what}`;
  const { blob, missing, failed, attached } = await buildReceiptsPdf({ title, project, what: long, expenses: list, perPage, fetched });
  if (!attached) return { ok: false, error: true, message: failedText(failed) };
  return { ok: true, blob, fileName: `${projectShortName(project)} - Expense Receipts - ${what}.pdf`, title, what: long, count: list.length, missing, failed };
}

// ---------- The dialog (Expenses tab) ----------
// Step 1: a table of the project's invoices (and Not invoiced), each with its
// expense count, receipts and total. Tick one or more, pick a layout.
// Step 2 (Preview): every expense that goes in, in order, with its receipt
// checked (downloaded and opened) before anything is built, then Download.
const MARKUP = `
<div id="rcptDlModal" class="modal-overlay" style="display:none;">
  <div class="modal sheet-modal rcpt-dl-modal" role="dialog" aria-modal="true" aria-labelledby="rcptDlTitle">
    <div class="sheet-head">
      <div><h2 id="rcptDlTitle">Download receipts</h2><div class="sheet-sub" id="rcptDlProject"></div></div>
      <button type="button" class="icon-btn sheet-close" id="rcptDlClose" aria-label="Close">&times;</button>
    </div>
    <div class="sheet-body">
      <div id="rcptDlPick">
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
      </div>
      <div id="rcptDlPreview" hidden>
        <table class="rcpt-dl-table rcpt-dl-list">
          <thead><tr><th>Date</th><th>Person</th><th>Expense</th><th class="num">Amount</th><th class="rcpt-dl-st">Receipt</th></tr></thead>
          <tbody id="rcptDlItems"></tbody>
          <tfoot><tr class="rcpt-dl-sum"><td colspan="3" id="rcptDlItemsLabel"></td><td class="num" id="rcptDlItemsTotal"></td><td class="rcpt-dl-st" id="rcptDlItemsRcpt"></td></tr></tfoot>
        </table>
      </div>
      <div class="field-error" id="rcptDlError" role="alert" hidden></div>
    </div>
    <div class="sheet-foot">
      <button type="button" class="secondary" id="rcptDlCancel">Cancel</button>
      <button type="button" id="rcptDlGo">Preview</button>
    </div>
  </div>
</div>`;

// "4", or "3 of 4" in amber when some are missing.
const receiptsText = (g) => (g.receipts >= g.needed ? String(g.receipts)
  : `<span class="rcpt-dl-missing" title="${g.needed - g.receipts} missing">${g.receipts} of ${g.needed}</span>`);

const plural = (n, one, many = one + "s") => `${n} ${n === 1 ? one : many}`;
const needsReceipt = (e) => !categoryInfo(e.category) || !!categoryInfo(e.category).receipt;

// A receipt's cell in the preview, from its check (undefined: still checking).
function receiptCellHtml(e, got) {
  if (!e.receipt) return needsReceipt(e) ? '<span class="rcpt-dl-missing">Missing</span>' : '<span class="rcpt-dl-na">Not needed</span>';
  if (!got) return '<span class="rcpt-dl-na">Checking…</span>';
  if (!got.ok) return `<span class="rcpt-dl-bad" title="${esc(got.reason)}">Can't open</span>`;
  const files = Number(e.receipt.files) || 1;   // older receipts: shown by pages alone
  return `<span class="rcpt-dl-ok">${files > 1 ? `${files} files · ` : ""}${plural(got.pages, "page")}</span>`;
}

let dlg = null;
export function openReceiptsDialog({ project, invoices, expenses, people, onDone }) {
  if (!dlg) {
    document.body.insertAdjacentHTML("beforeend", MARKUP);
    const $ = (id) => document.getElementById(id);
    dlg = { $, modal: $("rcptDlModal"), per: 2, ctx: null, opener: null, groups: [], step: 1, run: 0, fetched: null, list: [] };
    const close = () => { dlg.run++; dlg.modal.style.display = "none"; dlg.opener?.focus?.(); };
    dlg.close = close;
    $("rcptDlClose").addEventListener("click", close);
    $("rcptDlCancel").addEventListener("click", () => (dlg.step === 2 ? showStep(1) : close()));
    closeOnBackdropClick(dlg.modal, close);
    dlg.modal.addEventListener("keydown", (e) => { if (e.key === "Escape") { e.preventDefault(); close(); } });
    const boxFor = (key) => [...$("rcptDlRows").querySelectorAll("input[data-key]")].find((b) => b.dataset.key === key);
    dlg.boxFor = boxFor;
    const picked = () => dlg.groups.filter((g) => boxFor(g.key)?.checked);
    const showError = (text) => { $("rcptDlError").textContent = text; $("rcptDlError").hidden = !text; };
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
      showError("");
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

    // ---- Step 2: the preview ----
    const drawItems = () => {
      const { list, fetched } = dlg;
      let label = null;
      const rows = [];
      list.forEach((e) => {
        if (e.groupLabel && e.groupLabel !== label) {
          label = e.groupLabel;
          rows.push(`<tr class="rcpt-dl-group"><td colspan="5">${esc(label)}</td></tr>`);
        }
        const desc = [e.category || "Expense", e.description].filter(Boolean).join(": ");
        rows.push(`<tr>
          <td class="rcpt-dl-date">${esc(mdy(e.date))}</td>
          <td>${esc(e.personName)}</td>
          <td class="rcpt-dl-desc">${esc(desc)}</td>
          <td class="num">${money(e.amount)}</td>
          <td class="rcpt-dl-st">${receiptCellHtml(e, e.receipt && fetched.get(e.receipt.path))}</td>
        </tr>`);
      });
      $("rcptDlItems").innerHTML = rows.join("");
      const withRcpt = list.filter((e) => e.receipt);
      const checked = withRcpt.filter((e) => fetched.has(e.receipt.path));
      const good = withRcpt.filter((e) => fetched.get(e.receipt.path)?.ok);
      const failed = withRcpt.filter((e) => fetched.get(e.receipt.path)?.ok === false);
      const needed = list.filter((e) => e.receipt || needsReceipt(e)).length;
      const pages = good.reduce((t, e) => t + fetched.get(e.receipt.path).pages, 0);
      const done = checked.length === withRcpt.length;
      $("rcptDlItemsLabel").textContent = plural(list.length, "expense");
      $("rcptDlItemsTotal").textContent = money(list.reduce((t, e) => t + (Number(e.amount) || 0), 0));
      $("rcptDlItemsRcpt").innerHTML = !done ? "Checking…"
        : good.length >= needed ? `${plural(good.length, "receipt")} · ${plural(pages, "page")}`
          : `<span class="rcpt-dl-missing">${good.length} of ${needed} receipts</span>`;
      const go = $("rcptDlGo");
      if (!withRcpt.length) {
        showError("None of these expenses has a receipt yet.");
        go.disabled = true;
      } else if (!done) {
        go.disabled = true;
      } else if (!good.length) {
        showError(failedText(failed.map((e) => ({ e, reason: fetched.get(e.receipt.path).reason }))));
        go.disabled = true;
      } else {
        showError(failed.length ? `${failedText(failed.map((e) => ({ e, reason: fetched.get(e.receipt.path).reason })))} Download leaves ${failed.length === 1 ? "it" : "them"} out.` : "");
        go.disabled = false;
      }
    };
    const preview = async () => {
      const { project: p, expenses: all, people: ppl } = dlg.ctx;
      const groups = picked();
      if (!groups.length) return;
      const { list, long } = receiptsList({ project: p, groups, expenses: all, people: ppl });
      const run = ++dlg.run;
      dlg.list = list;
      dlg.groupsPicked = groups;
      dlg.fetched = dlg.fetched || new Map();
      $("rcptDlProject").textContent = `${p.name} · ${long} · ${dlg.per} per page`;
      showStep(2);
      drawItems();
      // Download and open each receipt now, a few at a time, so the preview
      // shows any that can't be read before anything is built.
      const todo = [...new Set(list.filter((e) => e.receipt && !dlg.fetched.get(e.receipt.path)?.ok).map((e) => e.receipt.path))];
      todo.forEach((path) => dlg.fetched.delete(path));
      drawItems();
      const byPath = new Map(list.filter((e) => e.receipt).map((e) => [e.receipt.path, e.receipt]));
      let next = 0;
      const worker = async () => {
        while (next < todo.length && run === dlg.run) {
          const path = todo[next++];
          const got = await readReceipt(byPath.get(path));
          if (run !== dlg.run) return;
          dlg.fetched.set(path, got);
          drawItems();
        }
      };
      await Promise.all([worker(), worker(), worker()]);
    };
    const download = async () => {
      const { project: p, expenses: all, people: ppl, onDone: done } = dlg.ctx;
      const go = $("rcptDlGo");
      go.disabled = true;
      go.textContent = "Building…";
      try {
        const res = await downloadReceipts({ project: p, groups: dlg.groupsPicked, expenses: all, people: ppl, perPage: dlg.per, fetched: dlg.fetched });
        if (!res.ok) { showError(res.message); return; }
        close();
        done?.(res.message, res.error ? { sticky: true } : undefined);
      } catch (e) {
        console.warn(e);
        showError("Couldn't build the PDF. Check your connection and try again.");
      } finally {
        go.textContent = "Download";
        if (dlg.step === 2) go.disabled = false;
      }
    };
    $("rcptDlGo").addEventListener("click", () => {
      if (dlg.step === 1) preview();
      else download();
    });
    const showStep = (n) => {
      dlg.step = n;
      if (n === 1) {
        dlg.run++;
        $("rcptDlProject").textContent = dlg.ctx.project.name;
      }
      $("rcptDlPick").hidden = n !== 1;
      $("rcptDlPreview").hidden = n !== 2;
      dlg.modal.querySelector(".rcpt-dl-modal").classList.toggle("wide", n === 2);
      $("rcptDlCancel").textContent = n === 2 ? "Back" : "Cancel";
      $("rcptDlGo").textContent = n === 2 ? "Download" : "Preview";
      showError("");
      if (n === 1) sum();
    };
    dlg.showStep = showStep;
  }
  const { $ } = dlg;
  dlg.ctx = { project, invoices, expenses, people, onDone };
  dlg.opener = document.activeElement;
  dlg.fetched = new Map();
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
  // Start with the newest invoice that has receipts ticked, else Not
  // invoiced if it has some, else the newest invoice.
  const first = shown.find((g) => g.key !== "open" && g.receipts) || shown.find((g) => g.receipts)
    || shown.find((g) => g.key !== "open") || shown[0];
  if (first) dlg.boxFor(first.key).checked = true;
  dlg.setPer(2);
  dlg.showStep(1);
  dlg.modal.style.display = "flex";
  ($("rcptDlRows").querySelector("input") || $("rcptDlCancel")).focus();
}
