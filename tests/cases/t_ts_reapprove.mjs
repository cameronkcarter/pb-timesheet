export default async ({ w, $, $$, click, type, data, ok, sleep, dialogBtn }) => {
  await click("#listPrev");
  const row = () => $('#listView tr[data-entry-id="e1"]') || $('tr[data-entry-id="e1"]');
  ok(!!row(), "e1 shows in November list");
  await click(row().querySelector('[data-edit="hours"]'));
  const inp = row().querySelector("input.appr-inline");
  ok(!!inp, "hours input open");
  inp.value = "5";
  inp.dispatchEvent(new w.FocusEvent("focusout", { bubbles: true }));
  await sleep(100);
  ok(/Change approved hours/.test(document.body.textContent), "confirm asks before changing approved hours");
  const before = data("notifications").length;
  await dialogBtn("Change Hours"); await sleep(150);
  const e1 = data("timeEntries").find((e) => e.id === "e1");
  ok(e1.hours === 5 && e1.approved === false, `e1 now 5 hrs, unapproved (${e1.hours}, ${e1.approved})`);
  const n = data("notifications");
  ok(n.length === before + 1 && n[n.length - 1].personId === "p_pm", "PM Casey notified: " + JSON.stringify(n[n.length - 1] || {}));
  // Cancel path on a still-approved entry? e1 is now unapproved, so a second edit shouldn't ask.
  await click(row().querySelector('[data-edit="hours"]'));
  const inp2 = row().querySelector("input.appr-inline");
  inp2.value = "6";
  inp2.dispatchEvent(new w.FocusEvent("focusout", { bubbles: true }));
  await sleep(150);
  ok(data("timeEntries").find((e) => e.id === "e1").hours === 6, "unapproved entry saves without asking");
  ok(data("notifications").length === before + 1, "no second PM notice for an unapproved edit");
};
