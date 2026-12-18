import fs from "node:fs";
import path from "node:path";
// An end date set by hand on the next invoice is saved on the project, so it
// stays after a reload; "Use <date>" goes back to the default; making the
// invoice clears it.
export default async ({ w, $, $$, click, type, data, ok, sleep }) => {
  // jsdom has no CSS.escape; the page uses it to find hint boxes by id.
  if (!w.CSS) w.CSS = globalThis.CSS = { escape: (s) => String(s).replace(/[^\w-]/g, "\\$&") };
  // The real PDF libraries, so Download PDF can build the invoice (as in t_inv_generate).
  const copy = process.env.COPY;
  const load = (f) => new Function("globalThis", "self", "window", fs.readFileSync(path.join(copy, "vendor", f), "utf8"))(w, w, w);
  load("jspdf-4.2.1.umd.min.js");
  load("jspdf-autotable-5.0.9.min.js");
  globalThis.Image = w.Image = class { set src(v) { setTimeout(() => this.onerror && this.onerror(new Error("no img")), 0); } };
  w.URL.createObjectURL = globalThis.URL.createObjectURL = () => "blob:x";
  const realClick = w.HTMLAnchorElement.prototype.click;
  w.HTMLAnchorElement.prototype.click = function () { if (!this.download) realClick.call(this); };
  const river = () => data("projects").find((p) => p.id === "pr_river") || {};
  const row = $$("[data-row]").find((r) => /pr_river/.test(r.dataset.row));
  ok(!!row, "Riverside row exists");
  await click(row.querySelector("td") || row);
  await sleep(100);
  ok(!$('[data-action="period-default-end"]'), "no way-back link while the end date is the default");

  await type('input[data-field="to"]', "2030-06-30");
  await sleep(1000);
  ok(river().nextInvoiceTo === "2030-06-30", "end date saved on the project: " + river().nextInvoiceTo);
  ok(!river().nextInvoiceFrom, "start date not saved (it's the default)");
  ok(!!$('[data-action="period-default-end"]'), "way-back link shows");
  ok($('input[data-field="to"]').value === "2030-06-30", "end date field keeps it");

  await click('[data-action="period-default-end"]');
  await sleep(300);
  ok(!river().nextInvoiceTo, "way back clears the saved end date: " + river().nextInvoiceTo);
  ok($('input[data-field="to"]').value !== "2030-06-30", "end date back to the default: " + $('input[data-field="to"]').value);
  ok(!$('[data-action="period-default-end"]'), "way-back link gone");

  await type('input[data-field="to"]', "2030-06-30");
  await sleep(1000);
  ok(river().nextInvoiceTo === "2030-06-30", "saved again");
  const before = data("invoices").length;
  w.HTMLAnchorElement.prototype.click = function () { if (this.download) w.__dl = (w.__dl || 0) + 1; };
  await click('[data-action="download"]');
  for (let i = 0; i < 40 && !w.__dl; i++) await sleep(250);
  await sleep(200);
  await click('[data-action="mark-sent"]'); await sleep(100);
  await click([...document.querySelectorAll("button")].filter((b) => b.textContent.trim() === "Mark Sent").pop());
  for (let i = 0; i < 40 && data("invoices").length === before; i++) await sleep(250);
  await sleep(300);
  ok(data("invoices").length === before + 1, "invoice made");
  ok(!river().nextInvoiceTo && !river().nextInvoiceFrom, "saved dates cleared with the invoice: " + JSON.stringify([river().nextInvoiceFrom, river().nextInvoiceTo]));
};
