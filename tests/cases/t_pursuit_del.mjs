export default async ({ $, click, ok }) => {
  await click('[data-action="edit-pursuit"]');
  ok(process.env.EXPECT === "hidden" ? $("#pursuitRemove").hidden : !$("#pursuitRemove").hidden, "Delete Pursuit " + process.env.EXPECT);
};
