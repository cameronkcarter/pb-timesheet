// Edit Tasks & Budgets: task names, budgets and dates only (no assigned
// hours), one set of date and budget rules, and it opens right after
// Create Project.
export default async ({ $, $$, click, type, sleep, data, ok, document }) => {
  await sleep(300);
  const card = $('[data-project-card="pr_river"]');
  if (card) await click(card);
  await sleep(100);
  await click("#editProjectBtn");
  const modal = document.getElementById("projectModal");
  ok(modal.style.display === "flex", "Edit Tasks & Budgets opens");
  ok(!$(".assign-hrs") && !$("#modalAddStaff"), "no assigned-hours columns in the popup");
  const row = (id) => $(`.modal-task-row[data-task-id="${id}"]`);

  // Rules: end before start, a negative budget, a budget under what's invoiced.
  await type(row("t_river1").querySelector(".modalTaskEnd"), "2026-09-01");
  await click("#modalSaveProject");
  ok(!$("#modalTaskError").hidden && /end date is before/.test($("#modalTaskError").textContent), "end before start is stopped");
  ok(modal.style.display === "flex", "still open");
  await type(row("t_river1").querySelector(".modalTaskEnd"), "2027-01-31");
  await type(row("t_river1").querySelector(".modalTaskBudget"), "-5");
  await click("#modalSaveProject");
  ok(/can't be negative/.test($("#modalTaskError").textContent), "negative budget is stopped");
  await type(row("t_river1").querySelector(".modalTaskBudget"), "20000");
  await type(row("t_river2").querySelector(".modalTaskBudget"), "100");
  await click("#modalSaveProject");
  ok(/already invoiced/.test($("#modalTaskError").textContent), "budget under the invoiced amount is stopped: " + $("#modalTaskError").textContent);
  await type(row("t_river2").querySelector(".modalTaskBudget"), "5000");
  const before = JSON.stringify(data("assignments"));
  await click("#modalSaveProject");
  await sleep(300);
  ok(data("tasks").find((t) => t.id === "t_river2")?.budget === 5000, "budget saved");
  ok(JSON.stringify(data("assignments")) === before, "assignments untouched");
  ok(modal.style.display === "none", "closes on save");

  // Create Project opens the popup for the new project.
  await click("#openAddProject");
  await sleep(100);
  await type("#setupName", "Grid Test Project");
  const typeBtn = $$("[data-type]").find((b) => b.dataset.type === "rates");
  if (typeBtn) await click(typeBtn);
  await click("#setupSave");
  await sleep(400);
  ok(data("projects").some((p) => p.name === "Grid Test Project"), "project created");
  ok(modal.style.display === "flex" && /Grid Test Project/.test($("#projectModalName").textContent), "Edit Tasks & Budgets opens right after Create Project");
};
