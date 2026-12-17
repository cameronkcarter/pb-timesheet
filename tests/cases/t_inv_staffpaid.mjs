// Client Paid holds every paid invoice (no separate Staff Paid panel). Staff
// are paid person by person with checkboxes; the Paid header box does
// everyone. Year, project and "Staff unpaid" filters narrow the list.
export default async ({ $, $$, click, data, ok, sleep }) => {
  const inv = () => data("invoices").find((i) => i.id === "inv1") || {};
  const paidKeys = () => Object.keys(inv().staffPaidBy || {}).sort().join(",");
  const row = () => $('#paidBody [data-row="inv:inv1"]');
  const open = async () => { const r = row(); if (r && r.getAttribute("aria-expanded") !== "true") await click(r.querySelector("td")); await sleep(100); };
  const pick = async (sel, v) => { const s = $(sel); s.value = v; s.dispatchEvent(new s.ownerDocument.defaultView.Event("change", { bubbles: true })); await sleep(100); };
  ok(!$("#staffPaidCard") && !$("#staffPaidBody"), "no separate Staff Paid panel");
  ok(!!row(), "paid invoice under Client Paid");
  const keys = $$("#paidBody tr[data-row]").map((r) => r.dataset.row);
  ok(keys.join(",") === "inv:inv_cc_new,inv:inv1,inv:inv_cc_old", "newest first: " + keys.join(","));
  await open();
  const boxes = () => $$("#paidBody input.paid-check");
  ok(boxes().length === 2, "a Paid checkbox per person: " + boxes().length);
  ok(!!$("#paidBody input.paid-all"), "a Paid header box");
  ok(!$('#paidBody [data-action="notes"]') && !$('#paidBody [data-action="staff-paid"]'), "no notes, no Mark All Staff Paid button");
  await click(boxes()[0]); await sleep(300);
  ok(paidKeys().split(",").length === 1 && !inv().staffPaid, "one person paid, invoice not staff paid: " + paidKeys());
  ok(/1 of 2 staff paid/.test(row()?.textContent || ""), "status shows 1 of 2");
  await open();
  ok($("#paidBody input.paid-all").indeterminate === true, "header box shows some paid");
  await click("#paidBody input.paid-all"); await sleep(300);
  ok(inv().staffPaid === true && paidKeys() === "p_admin,p_staff", "header box marks everyone: " + paidKeys());
  ok(!!row(), "still under Client Paid");
  await click("#paidStaffUnpaid"); await sleep(100);
  ok(!row() && !!$('#paidBody [data-row="inv:inv_cc_new"]'), "Staff unpaid hides fully paid invoices");
  await click("#paidStaffUnpaid"); await sleep(100);
  await pick("#paidProject", "pr_cache");
  ok(!row() && $$("#paidBody tr[data-row]").length === 2, "project filter");
  await pick("#paidProject", "");
  ok([...$("#paidYear").options].some((o) => o.value === "2026"), "year options");
  await pick("#paidYear", "2026");
  ok(!!row(), "year filter keeps 2026");
  await open();
  await click("#paidBody input.paid-all"); await sleep(300);
  ok(!inv().staffPaid && paidKeys() === "", "clearing the header box unmarks everyone: " + paidKeys());
};
