// Client Paid holds every paid invoice (no separate Staff Paid panel). Staff
// are paid person by person with checkboxes; Mark All in the Paid header
// does everyone. Date and project filters narrow the list (last 6 months by
// default); one still owing staff always shows.
export default async ({ $, $$, click, data, ok, sleep }) => {
  const inv = () => data("invoices").find((i) => i.id === "inv1") || {};
  const paidKeys = () => Object.keys(inv().staffPaidBy || {}).sort().join(",");
  const row = () => $('#paidBody [data-row="inv:inv1"]');
  const open = async () => { const r = row(); if (r && r.getAttribute("aria-expanded") !== "true") await click(r.querySelector("td")); await sleep(100); };
  const pick = async (sel, v) => { const s = $(sel); s.value = v; s.dispatchEvent(new s.ownerDocument.defaultView.Event("change", { bubbles: true })); await sleep(100); };
  ok(!$("#staffPaidCard") && !$("#staffPaidBody"), "no separate Staff Paid panel");
  ok(!!row(), "paid invoice under Client Paid");
  ok(/0\/2 staff paid/.test(row()?.textContent || ""), "status shows 0/2 before anyone is paid");
  const keys = () => $$("#paidBody tr[data-row]").map((r) => r.dataset.row).join(",");
  ok($("#paidYear").value === "6m", "last 6 months by default: " + $("#paidYear").value);
  ok(keys() === "inv:inv_cc_new,inv:inv1,inv:inv_cc_old,inv:inv_old_owed", "newest first; older one owing staff still shows: " + keys());
  ok([...$("#paidYear").options].map((o) => o.value).join(",") === "6m,12m,2026,2025,", "date options: " + [...$("#paidYear").options].map((o) => o.textContent).join(","));
  await pick("#paidYear", "");
  ok(keys().endsWith("inv:inv_old_done,inv:inv_old_owed"), "All shows the older paid one: " + keys());
  await pick("#paidYear", "6m");
  await open();
  const boxes = () => $$("#paidBody input.paid-check");
  ok(boxes().length === 2, "a Paid checkbox per person: " + boxes().length);
  ok($("#paidBody [data-action=\"paid-all\"]")?.textContent === "Mark All", "Mark All in the Paid header");
  ok(!$('#paidBody [data-action="notes"]') && !$('#paidBody [data-action="staff-paid"]'), "no notes, no Mark All Staff Paid button");
  await click(boxes()[0]); await sleep(300);
  ok(paidKeys().split(",").length === 1 && !inv().staffPaid, "one person paid, invoice not staff paid: " + paidKeys());
  ok(/1\/2 staff paid/.test(row()?.textContent || ""), "status shows 1/2");
  await open();
  await click('#paidBody [data-action="paid-all"]'); await sleep(300);
  ok(inv().staffPaid === true && paidKeys() === "p_admin,p_staff", "Mark All marks everyone: " + paidKeys());
  ok(!!row(), "still under Client Paid");
  ok(!$("#paidStaffUnpaid"), "no Staff unpaid filter");
  ok(/^Staff paid$/.test(row()?.querySelector(".pay-status")?.textContent.trim() || ""), "status reads Staff paid, no date");
  await pick("#paidProject", "pr_cache");
  ok(!row() && $$("#paidBody tr[data-row]").length === 2, "project filter");
  await pick("#paidProject", "");
  ok([...$("#paidYear").options].some((o) => o.value === "2026"), "year options");
  await pick("#paidYear", "2026");
  ok(!!row(), "year filter keeps 2026");
  await open();
  ok($('#paidBody [data-action="paid-all"]')?.textContent === "Unmark All", "reads Unmark All once everyone is paid");
  await click('#paidBody [data-action="paid-all"]'); await sleep(300);
  ok(!inv().staffPaid && paidKeys() === "", "Unmark All clears everyone: " + paidKeys());
};
