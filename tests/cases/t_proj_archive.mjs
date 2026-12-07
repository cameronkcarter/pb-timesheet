export default async ({ $, $$, click, data, ok, sleep, document }) => {
  const dialog = async (yes) => { await sleep(30); const b = $(`.dialog-overlay [data-answer="${yes ? "yes" : "no"}"]`); if (!b) throw new Error("no dialog"); const t = $(".dialog-overlay").textContent; await click(b); return t; };
  // Riverside has hours -> Archive
  await click('[data-project-card="pr_river"]');
  await click("#editInfoBtn");
  ok($("#setupRemove").textContent === "Archive Project", "Riverside shows Archive Project: " + $("#setupRemove").textContent);
  click("#setupRemove");
  const t = await dialog(true);
  ok(/kept/.test(t), "archive dialog says everything is kept");
  await sleep(100);
  ok(data("projects").find((p) => p.id === "pr_river").closed === true, "Riverside archived (closed)");
  ok(data("timeEntries").filter((e) => e.projectId === "pr_river").length === 3, "Riverside hours kept");
  ok($("#setupRemove").textContent === "Restore Project", "button now Restore: " + $("#setupRemove").textContent);
  ok(!$$('.project-chips [data-project-card="pr_river"]').length || $('.project-chips [data-project-card="pr_river"]').classList.contains("on"), "Riverside not a chip unless selected");
  ok(/Archived/.test($("#projectHeadMeta")?.textContent || ""), "header says Archived");
  // Show archived in dropdown
  const more = $('[data-action="all-projects"]');
  if (more) { await click(more); const sa = $('[data-action="show-archived"]'); ok(!!sa && /archived \(1\)/.test(sa.textContent), "Show archived (1)"); if (sa) { await click(sa); ok(!!$('.other-project.archived[data-project-card="pr_river"]'), "archived listed"); } }
  // restore
  click("#setupRemove"); await sleep(100);
  ok(!data("projects").find((p) => p.id === "pr_river").closed, "Riverside restored");
  // Empty project -> Delete
  await click('[data-action="all-projects"]').catch(() => {});
  const emptyBtn = $('[data-project-card="pr_empty"]');
  await click(emptyBtn);
  if ($("#editInfoBtn").textContent.includes("Edit")) await click("#editInfoBtn");
  ok($("#setupRemove").textContent === "Delete Project", "empty shows Delete Project: " + $("#setupRemove").textContent);
  click("#setupRemove");
  await sleep(30);
  ok(document.activeElement?.dataset.answer === "no", "danger dialog starts on Cancel");
  await dialog(true); await sleep(100);
  ok(!data("projects").some((p) => p.id === "pr_empty"), "empty project deleted");
};
