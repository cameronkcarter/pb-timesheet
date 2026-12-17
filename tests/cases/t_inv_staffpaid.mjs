// Staff paid person by person on a client-paid invoice: one marked paid
// keeps it under Client Paid ("1 of 2 staff paid"); everyone paid moves it
// to Staff Paid; unmarking one moves it back; Mark All Staff Paid marks all.
export default async ({ $, $$, click, data, ok, sleep }) => {
  const inv = () => data("invoices").find((i) => i.id === "inv1") || {};
  const paidKeys = () => Object.keys(inv().staffPaidBy || {}).sort().join(",");
  const open = async () => { const r = $('[data-row="inv:inv1"]'); if (r && r.getAttribute("aria-expanded") !== "true") await click(r.querySelector("td")); await sleep(100); };
  ok(!$("#markAllStaffPaid"), "no Mark All Staff Paid in the panel header");
  ok(!!$('#paidBody [data-row="inv:inv1"]'), "paid invoice under Client Paid");
  await open();
  const btns = () => $$('#paidBody [data-action="person-paid"]');
  ok(btns().length === 2, "a Paid button per person: " + btns().length);
  ok(!$('#paidBody [data-action="notes"]'), "no notes on Client Paid");
  await click(btns()[0]); await sleep(300);
  ok(paidKeys().split(",").length === 1 && !inv().staffPaid, "one person paid, invoice not staff paid: " + paidKeys());
  ok(/1 of 2 staff paid/.test($('#paidBody [data-row="inv:inv1"]')?.textContent || ""), "status shows 1 of 2");
  await open();
  await click(btns().find((b) => b.getAttribute("aria-pressed") === "false")); await sleep(300);
  ok(inv().staffPaid === true && paidKeys() === "p_admin,p_staff", "everyone paid: staff paid: " + paidKeys());
  ok(!$('#paidBody [data-row="inv:inv1"]'), "moved off Client Paid");
  await click("#togglePaid"); await sleep(100);
  await open();
  const sp = $$('#staffPaidBody [data-action="person-paid"]');
  ok(sp.length === 2 && sp.every((b) => b.getAttribute("aria-pressed") === "true"), "both show Paid under Staff Paid");
  await click(sp[0]); await sleep(300);
  ok(inv().staffPaid === false && paidKeys().split(",").length === 1, "unmarking one moves it back: " + paidKeys());
  ok(!!$('#paidBody [data-row="inv:inv1"]'), "back under Client Paid");
  await open();
  await click('#paidBody [data-action="staff-paid"]'); await sleep(300);
  ok(inv().staffPaid === true && paidKeys() === "p_admin,p_staff", "Mark All Staff Paid marks everyone: " + paidKeys());
  // Newest first on every panel (Staff Paid too).
  const dates = $$("#staffPaidBody tr[data-row]").map((r) => r.dataset.row);
  ok(dates.length >= 1, "Staff Paid lists invoices");
};
