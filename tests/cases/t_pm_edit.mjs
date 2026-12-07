// Casey is PM of Riverside (not an admin): he edits Riverside's info, tasks and dates,
// but not Main Street's (Blake's).
export default async ({ $, $$, click, type, data, ok, sleep }) => {
  await click('[data-project-card="pr_river"]');
  ok(!$("#editInfoBtn").hidden, "PM sees Edit Project Info on Riverside");
  ok($("#editProjectBtn").style.display !== "none", "PM sees Tasks & Budgets edit on Riverside");
  ok($("#editTimelineBtn").style.display !== "none", "PM sees timeline edit on Riverside");
  ok($("#openAddProject").hidden, "PM can't add a project");

  await click("#editInfoBtn");
  ok(!$("#setupForm").hidden, "setup form opens for PM");
  await type("#setupClient", "Riverside City (PM edit)");
  await click("#setupSave");
  await sleep(80);
  ok(data("projects").find((p) => p.id === "pr_river").client === "Riverside City (PM edit)", "PM saved project info");
  ok(!$("#setupRemove").hidden, "PM sees Archive/Delete");
  await click("#editInfoBtn");

  await click("#editProjectBtn");
  const before = data("tasks").filter((t) => t.projectId === "pr_river").length;
  await click("#modalAddTaskRow");
  const rows = $$("#modalTaskRows .modal-task-row");
  const last = rows[rows.length - 1];
  await type(last.querySelector(".modalTaskName"), "PM added task");
  await type(last.querySelector(".modalTaskBudget"), "1200");
  await click("#modalSaveProject");
  await sleep(150);
  const after = data("tasks").filter((t) => t.projectId === "pr_river");
  ok(after.length === before + 1 && after.some((t) => /PM added task/.test(t.name) && t.budget === 1200), "PM added a task with a budget");

  await click('[data-action="all-projects"]').catch(() => {});
  const main = $('[data-project-card="pr_street"]');
  if (main) {
    await click(main);
    ok($("#editInfoBtn").hidden, "no Edit Project Info on someone else's project");
    ok($("#editProjectBtn").style.display === "none", "no Tasks & Budgets edit on someone else's project");
  }
};
