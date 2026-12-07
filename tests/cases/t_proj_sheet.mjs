export default async ({ w, $, $$, click, type, ok, sleep }) => {
  const m = $("#projectModal");
  await click("#editProjectBtn"); await sleep(50);
  ok(m.style.display === "flex", "Tasks and budgets sheet open");
  await click("#modalCloseProject"); await sleep(50);
  ok(m.style.display === "none", "closes at once when unchanged");
  await click("#editProjectBtn"); await sleep(50);
  const b = m.querySelector(".modalTaskBudget");
  await type(b, "123");
  await click("#modalCancelProject"); await sleep(50);
  ok(/Discard changes/.test(document.body.textContent) && m.style.display === "flex", "asks when a budget changed");
  // Escape on the dialog cancels it; sheet stays.
  document.activeElement.dispatchEvent(new w.KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
  await sleep(50);
  ok(!document.querySelector(".dialog-overlay") && m.style.display === "flex", "Escape on the dialog keeps the sheet open");
};
