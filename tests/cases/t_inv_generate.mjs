import fs from "node:fs";
import path from "node:path";
// Download PDF builds the real invoice PDF (jsPDF + pdf-lib from vendor/): the
// invoice, the Work Summary and the Expense Summary, letter size, with page
// numbers. Mark Invoice Sent waits for that download, goes stale if the
// invoice # changes, then saves the invoice without downloading again.
export default async ({ w, $, $$, click, data, ok, sleep }) => {
  if (!w.CSS) w.CSS = globalThis.CSS = { escape: (s) => String(s).replace(/[^\w-]/g, "\\$&") };
  const copy = process.env.COPY;
  const load = (f) => new Function("globalThis", "self", "window", fs.readFileSync(path.join(copy, "vendor", f), "utf8"))(w, w, w);
  load("jspdf-4.2.1.umd.min.js");
  load("jspdf-autotable-5.0.9.min.js");
  globalThis.Image = w.Image = class { set src(v) { setTimeout(() => this.onerror && this.onerror(new Error("no img")), 0); } };
  const blobs = [];
  w.URL.createObjectURL = globalThis.URL.createObjectURL = (b) => { blobs.push(b); return "blob:x"; };
  let downloads = 0;
  const names = [];
  const realClick = w.HTMLAnchorElement.prototype.click;
  w.HTMLAnchorElement.prototype.click = function () { if (this.download) { downloads++; names.push(this.download); } else realClick.call(this); };

  const river = $$("[data-row]").find((r) => /pr_river/.test(r.dataset.row));
  ok(!!river, "Riverside row exists");
  await click(river.querySelector("td") || river);
  await sleep(100);
  ok(!/Quantity/.test($(".inv-expenses thead")?.textContent || ""), "no Quantity column on the invoice table");
  ok(/40 miles/.test($(".inv-expenses .inv-exp-qty")?.textContent || ""), "miles follow the description: " + $(".inv-expenses .inv-exp-qty")?.textContent);
  ok(!$('[data-action="receipts"]'), "no View Receipts button");
  ok(!$('[data-action="generate"]') && !$('[data-action="preview"]'), "no Generate or Preview buttons");
  const sent = () => $('[data-action="mark-sent"]');
  ok(!!sent() && sent().disabled && /Mark Invoice Sent/.test(sent().textContent), "Mark Invoice Sent waits for a download");
  ok(sent().parentElement.title === "Download PDF first", "hover says to download first: " + sent().parentElement.title);
  const dl = $('[data-action="download"]');
  ok(!!dl && !dl.disabled && dl.textContent.trim() === "Download PDF", "Download PDF button ready");
  const invBefore = data("invoices").length;
  await click(dl);
  for (let i = 0; i < 40 && !downloads; i++) await sleep(250);
  await sleep(200);
  ok(downloads === 1 && data("invoices").length === invBefore, "download saves nothing: " + downloads);
  ok(!/PREVIEW/.test(names[0] || "") && /Place Builders Invoice/.test(names[0] || ""), "file is the real invoice: " + names[0]);
  ok(!sent().disabled, "Mark Invoice Sent ready after the download");
  // Changing the invoice # makes the download stale.
  const num = $('input[data-field="number"]');
  const orig = num.value;
  num.value = orig + "X"; num.dispatchEvent(new w.Event("input", { bubbles: true }));
  await sleep(50);
  ok(sent().disabled && /Invoice changed since last download/.test($(".inv-sent-hint")?.textContent || ""), "number change needs a new download");
  ok(sent().parentElement.title === "Invoice changed since last download", "hover says it changed: " + sent().parentElement.title);
  num.value = orig; num.dispatchEvent(new w.Event("input", { bubbles: true }));
  await sleep(50);
  ok(!sent().disabled, "back to the downloaded number: ready again");
  num.blur && num.blur();
  await click(sent()); await sleep(100);
  await click([...document.querySelectorAll("button")].filter((b) => b.textContent.trim() === "Mark Sent").pop());
  for (let i = 0; i < 40 && data("invoices").length === invBefore; i++) await sleep(250);
  await sleep(500);
  const invs = data("invoices");
  ok(invs.length === invBefore + 1, `one invoice saved (${invBefore} -> ${invs.length})`);
  const inv = invs[invs.length - 1];
  const e1 = data("timeEntries").find((e) => e.id === "e1");
  const lock = (data("payLocks").find((l) => l.personId === e1.personId) || {}).rates || {};
  ok(e1.invoiced === true && e1.invoiceId === inv.id && e1.billRate > 0 && !("rate" in e1) && lock.e1 === 40, "e1 locked to invoice " + JSON.stringify({ inv: e1.invoiceId, br: e1.billRate, r: e1.rate, lock: lock.e1 }));
  ok(downloads === 1, "no second download on Mark Sent: " + downloads);
  ok((inv.expenseRows || []).every((r) => r.id), "expense lines keep their expense's id");
  const pdf = blobs.filter((b) => b && b.type === "application/pdf").pop();
  ok(!!pdf, "a PDF was made");
  if (pdf) {
    const { PDFDocument } = await import(path.join(copy, "vendor", "pdf-lib-1.17.1.esm.min.js"));
    const doc = await PDFDocument.load(new Uint8Array(await pdf.arrayBuffer()));
    const pages = doc.getPages();
    console.log("  pages:", pages.length, pages.map((p) => p.getSize()).map((s) => `${Math.round(s.width)}x${Math.round(s.height)}`).join(" "));
    ok(pages.length === 3, "invoice, Work Summary and Expense Summary: " + pages.length + " pages");
    ok(pages.every((p) => Math.round(p.getWidth()) === 612 && Math.round(p.getHeight()) === 792), "every page is letter size");
    fs.writeFileSync("/tmp/inv-test.pdf", new Uint8Array(await pdf.arrayBuffer()));
  }
};
