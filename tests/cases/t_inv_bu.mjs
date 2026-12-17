// invoice.html?bu: asks first, then puts BU- in front of Cache County
// invoices dated before Nov 13, 2026, and leaves the rest alone.
export default async ({ $$, data, ok, sleep, dialogBtn }) => {
  await sleep(300);
  const text = $$(".dialog-card").map((d) => d.textContent).join(" ");
  ok(/1042 → BU-1042/.test(text) && !/2026-11-13 →/.test(text), "dialog lists only the old invoice: " + text.slice(0, 160));
  await dialogBtn("Add BU-");
  await sleep(300);
  const num = (id) => data("invoices").find((i) => i.id === id)?.invoiceNumber;
  ok(num("inv_cc_old") === "BU-1042", "old Cache County invoice renumbered: " + num("inv_cc_old"));
  ok(num("inv_cc_new") === "2026-11-13", "Nov 13 invoice unchanged");
  ok(num("inv1") === "2401-01", "other projects unchanged");
};
