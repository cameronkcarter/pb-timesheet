// The setup table: a row per task, a column per person's assigned hours,
// one set of date and budget rules, and it opens right after Create Project.
export default async ({ $, $$, click, type, sleep, data, ok, document }) => {
  await sleep(300);
  const card = $('[data-project-card="pr_river"]');
  if (card) await click(card);
  await sleep(100);
  await click("#editProjectBtn");
  const modal = document.getElementById("projectModal");
  ok(modal.style.display === "flex", "Edit Tasks & Budgets opens");
  const head = [...$("#modalTaskHead").querySelectorAll(".col-person")].map((s) => s.textContent);
  ok(head.join(",") === "Ana,Blake", "a column per person on the project: " + head.join(","));
  const row = (id) => $(`.modal-task-row[data-task-id="${id}"]`);
  const cell = (id, pid) => row(id).querySelector(`.assign-hrs[data-person-id="${pid}"]`);
  ok(cell("t_river1", "p_admin").value === "40" && cell("t_river2", "p_staff").value === "", "cells show assigned hours, blank when not on the task");

  // Add a column.
  const sel = $("#modalAddStaff");
  sel.value = "p_pm";
  sel.dispatchEvent(new Event("change", { bubbles: true }));
  await sleep();
  ok(!!cell("t_river1", "p_pm"), "+ Add Staff adds a column");

  // Rules: end before start, then a budget under what's invoiced.
  await type(row("t_river1").querySelector(".modalTaskEnd"), "2026-09-01");
  await click("#modalSaveProject");
  ok(!$("#modalTaskError").hidden && /end date is before/.test($("#modalTaskError").textContent), "end before start is stopped");
  ok(modal.style.display === "flex", "still open");
  await type(row("t_river1").querySelector(".modalTaskEnd"), "2027-01-31");
  await type(row("t_river2").querySelector(".modalTaskBudget"), "100");
  await click("#modalSaveProject");
  ok(/already invoiced/.test($("#modalTaskError").textContent), "budget under the invoiced amount is stopped: " + $("#modalTaskError").textContent);
  await type(row("t_river2").querySelector(".modalTaskBudget"), "5000");

  await type(cell("t_river1", "p_pm"), "12");
  await type(cell("t_river2", "p_staff"), "5");
  await type(cell("t_river1", "p_staff"), "");
  await click("#modalSaveProject");
  await sleep(300);
  const a = data("assignments");
  ok(a.find((x) => x.taskId === "t_river1" && x.personId === "p_pm")?.hours === 12, "new person's hours saved");
  ok(a.find((x) => x.taskId === "t_river2" && x.personId === "p_staff")?.hours === 5, "added to a task");
  ok(a.find((x) => x.taskId === "t_river1" && x.personId === "p_staff")?.hours === 0, "blank keeps someone with hours logged, at 0");
  ok(data("notifications").some((n) => n.personId === "p_pm"), "the new person is told");
  ok(modal.style.display === "none", "closes on save");

  // Create Project opens the table for the new project.
  await click("#openAddProject");
  await sleep(100);
  await type("#setupName", "Grid Test Project");
  const typeBtn = $$("[data-type]").find((b) => b.dataset.type === "rates");
  if (typeBtn) await click(typeBtn);
  await click("#setupSave");
  await sleep(400);
  ok(data("projects").some((p) => p.name === "Grid Test Project"), "project created");
  ok(modal.style.display === "flex" && /Grid Test Project/.test($("#projectModalName").textContent), "the setup table opens right after Create Project");
};
