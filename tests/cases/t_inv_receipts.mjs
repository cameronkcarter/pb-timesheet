import fs from "node:fs";
import path from "node:path";
// Preview PDF with receipts: the Expense Summary's Receipt column points to
// the receipt pages that follow, and a missing receipt is named on the page.
export default async ({ w, $, $$, click, ok, sleep }) => {
  const copy = process.env.COPY;
  const load = (f) => new Function("globalThis", "self", "window", fs.readFileSync(path.join(copy, "vendor", f), "utf8"))(w, w, w);
  load("jspdf-4.2.1.umd.min.js");
  load("jspdf-autotable-5.0.9.min.js");
  globalThis.Image = w.Image = class { set src(v) { setTimeout(() => this.onerror && this.onerror(new Error("no img")), 0); } };
  const { PDFDocument, StandardFonts } = await import(path.join(copy, "vendor", "pdf-lib-1.17.1.esm.min.js"));
  // Two receipts: a small one (a till slip) and a full letter page (a hotel folio).
  const receipt = async (size, text) => {
    const d = await PDFDocument.create();
    const pg = d.addPage(size);
    pg.drawText(text, { x: 20, y: size[1] - 40, size: 14, font: await d.embedFont(StandardFonts.Helvetica) });
    return new Blob([await d.save()], { type: "application/pdf" });
  };
  const files = {
    "receipts/pr_river/p_pm/x2-abc.pdf": await receipt([226, 400], "LUNCH $42.50"),
    "receipts/pr_river/p_pm/x3-abc.pdf": await receipt([612, 792], "HOTEL FOLIO $180.00"),
  };
  // The staging receipt store (IndexedDB), reading only.
  globalThis.indexedDB = w.indexedDB = {
    open: () => {
      const req = {};
      setTimeout(() => {
        req.result = {
          transaction: () => {
            const tx = { objectStore: () => ({ get: (p) => { const r = { result: files[p] }; setTimeout(() => tx.oncomplete?.(), 0); return r; } }) };
            return tx;
          },
        };
        req.onsuccess?.();
      }, 0);
      return req;
    },
  };
  const blobs = [];
  w.URL.createObjectURL = globalThis.URL.createObjectURL = (b) => { blobs.push(b); return "blob:x"; };

  const river = $$("[data-row]").find((r) => /pr_river/.test(r.dataset.row));
  await click(river.querySelector("td") || river);
  await sleep(100);
  // Only Materials is marked: Meals and Lodging have receipts, mileage needs none.
  const marks = $$(".inv-rcpt-missing");
  const markedRow = marks[0]?.closest("tr")?.textContent || "";
  ok(marks.length === 1 && /Materials/.test(markedRow) && /expenses\.html\?project=pr_river/.test(marks[0].getAttribute("href")),
    `missing receipt marked on its line (${marks.length}: ${markedRow.replace(/\s+/g, " ").trim()})`);
  // Paid By: name circles for people, plain Company for the company.
  const payCells = $$(".inv-expenses tbody tr:not(.inv-exp-total)").map((tr) => tr.children[3]);
  const people = payCells.filter((td) => td.querySelector(".pb-avatar:not(.pb-company)")).length;
  const company = payCells.filter((td) => td.querySelector(".pb-company svg") && td.textContent.trim() === "Company").length;
  ok(people >= 1 && company === 1 && people + company === payCells.length, `Paid By shows name circles (${people}) and the company icon (${company}) of ${payCells.length}`);
  w.HTMLAnchorElement.prototype.click = function () {};
  await click('[data-action="download"]');
  for (let i = 0; i < 40 && !blobs.some((b) => b?.type === "application/pdf"); i++) await sleep(250);
  const pdf = blobs.filter((b) => b && b.type === "application/pdf").pop();
  ok(!!pdf, "a PDF was made");
  if (!pdf) return;
  const doc = await PDFDocument.load(new Uint8Array(await pdf.arrayBuffer()));
  console.log("  pages:", doc.getPageCount());
  ok(doc.getPageCount() === 5, "invoice, Work Summary, Expense Summary, then two receipt sheets: " + doc.getPageCount());
  fs.writeFileSync("/tmp/inv-rcpt.pdf", new Uint8Array(await pdf.arrayBuffer()));
  // An expense with no receipt says N/A in the Receipt column.
  const raw = Buffer.from(await pdf.arrayBuffer()).toString("latin1");
  ok(!raw.includes("(Missing)") && raw.includes("(N/A)"), "Receipt column: N/A for mileage, blank for the missing Materials receipt");

  // The Expenses tab's own receipts download still builds (summary + sheets).
  const rp = await import(path.join(copy, "receipts-pdf.js"));
  const fix = globalThis.__FIX;
  const project = fix.projects.find((p) => p.id === "pr_river");
  const res = await rp.receiptsPdfFor({ project, which: { notInvoiced: true }, expenses: fix.expenses, people: fix.people });
  ok(res.ok, "Expenses tab receipts PDF builds: " + (res.message || ""));
  if (res.ok) {
    const d2 = await PDFDocument.load(new Uint8Array(await res.blob.arrayBuffer()));
    ok(d2.getPageCount() === 3 && res.missing === 1, `summary and two receipt sheets, one missing (${d2.getPageCount()} pages, ${res.missing} missing)`);
  }
};
