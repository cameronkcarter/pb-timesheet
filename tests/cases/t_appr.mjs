export default async ({ w, $, $$, click, data, ok, sleep }) => {
  const btnText = (t) => $$("button").filter((b) => b.textContent.trim() === t).pop();
  // Badge on the nav: Blake is PM of pr_street (e4, e5, e6 waiting) and admin of pr_empty.
  await sleep(200);
  const badge = $('nav a[href="approvals.html"] .nav-count');
  ok(badge && badge.textContent === "3", "nav count: " + (badge && badge.textContent));
  // Open the Main Street group if closed.
  const appr = $$("[data-action=approve-project]");
  console.log("  approve-project buttons:", appr.map((b) => b.dataset.id + " " + b.textContent).join(" | "));
  // Decline needs a reason. Open a person's row first.
  const rowKey = $$("tr[data-key]")[0];
  if (rowKey) await click(rowKey.querySelector("td"));
  const dec = $$("[data-action=decline-entry]")[0];
  ok(!!dec, "decline button present");
  if (dec) {
    const id = dec.dataset.id;
    await click(dec);
    await click(btnText("Decline") || $("[data-action=confirm-decline]"));
    await click($("[data-action=confirm-decline]"));
    ok($(".appr-reason")?.getAttribute("aria-invalid") === "true", "empty reason marked");
    ok(!data("timeEntries").find((e) => e.id === id).declined, "not declined without a reason");
    $(".appr-reason").value = "Wrong task";
    await click($("[data-action=confirm-decline]")); await sleep(100);
    const e = data("timeEntries").find((x) => x.id === id);
    ok(e.declined && e.declineReason === "Wrong task", "declined with reason");
  }
  // Approve All on Main Street: e6 (40 hrs, Ana) is way over assigned, so it asks.
  const all = $$("[data-action=approve-person]").find((b) => /^pr_street\|/.test(b.dataset.key) && /p_staff/.test(b.dataset.key));
  ok(!!all, "Approve all on Ana's Main Street hours");
  if (all) {
    await click(all); await sleep(50);
    ok(/over assigned hours/.test(document.body.textContent), "asks when hours are over assigned");
    await click(btnText("Approve All") === all ? $$(".dialog-overlay button").pop() : $$(".dialog-overlay button").pop());
    await sleep(150);
    const main = data("timeEntries").filter((e) => e.projectId === "pr_street" && e.personId === "p_staff" && !e.declined);
    ok(main.every((e) => e.approved), "all Main Street hours approved");
    const undo = $$("#toast button, .toast button").find((b) => /Undo/.test(b.textContent));
    ok(!!undo, "toast has Undo");
    if (undo) { await click(undo); await sleep(150); }
    ok(data("timeEntries").filter((e) => e.projectId === "pr_street" && e.personId === "p_staff" && !e.declined).every((e) => !e.approved), "Undo puts them back");
  }
};
