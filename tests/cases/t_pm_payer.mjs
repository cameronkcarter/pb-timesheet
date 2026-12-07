// Casey (PM of Riverside) picks anyone for Paid by: on a row, and on a new expense.
export default async ({ $, $$, click, type, data, ok, sleep }) => {
  const chip = $('[data-project-card="pr_river"]');
  if (chip) await click(chip);
  const sel = $('select.exp-payer[data-id="x1"]');
  ok(!!sel, "PM gets a Paid by picker on the row");
  if (sel) {
    ok([...sel.options].some((o) => o.value === "p_staff"), "picker lists other staff");
    sel.value = "p_staff";
    sel.dispatchEvent(new Event("change", { bubbles: true }));
    await sleep(100);
    ok(data("expenses").find((e) => e.id === "x1").personId === "p_staff", "PM changed who paid");
  }

  await click("#addExpenseBtn");
  const paid = $("#expensePaidBy");
  ok([...paid.options].some((o) => o.value === "p_staff"), "new expense on his project: pick anyone");
  paid.value = "p_staff";
  paid.dispatchEvent(new Event("change", { bubbles: true }));
  const q = $("#expenseQuantity"); if (q && !q.closest("[hidden]")) await type(q, "42"); else await type("#expenseAmount", "42");
  await type("#expenseDescription", "PM payer test");
  const tick = $("#expenseReceiptDone");
  if (tick && tick.offsetParent !== null && !tick.closest("[hidden]")) { tick.checked = true; tick.dispatchEvent(new Event("change", { bubbles: true })); }
  await click("#expenseSave");
  await sleep(150);
  const added = data("expenses").find((e) => e.description === "PM payer test");
  ok(!!added && added.personId === "p_staff", "saved with Ana as payer: " + JSON.stringify(added && added.personId));
};
