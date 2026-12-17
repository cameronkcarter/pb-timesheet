// The first time an admin opens Invoices, BU- goes in front of Cache County
// invoices dated before Nov 13, 2026, with no box to press; the rest stay.
export default async ({ $$, data, ok, sleep }) => {
  await sleep(500);
  ok(!$$(".dialog-card").length, "no box asks first");
  const num = (id) => data("invoices").find((i) => i.id === id)?.invoiceNumber;
  ok(num("inv_cc_old") === "BU-1042", "old Cache County invoice renumbered: " + num("inv_cc_old"));
  ok(num("inv_cc_new") === "2026-11-13", "Nov 13 invoice unchanged");
  ok(num("inv1") === "2401-01", "other projects unchanged");
};
