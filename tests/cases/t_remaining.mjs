// The PM types remaining hours on a task; the app saves assigned = logged +
// remaining. Riverside Task 1: Blake 40 assigned, 4 logged; Ana 20, 3 logged.
export default async ({ $, $$, click, type, data, ok, sleep }) => {
  await click('[data-project-card="pr_river"]');
  await click('tr.task-row[data-task-row="t_river1"] .task-cell');
  const box = (pid) => $(`.tp-row[data-person-id="${pid}"] .assignHours`);
  ok(box("p_admin") && box("p_admin").value === "36", "box shows remaining (40 - 4 = 36)");
  ok(/4 of 40 hrs logged/.test($('.tp-row[data-person-id="p_admin"] .hb-wrap').title), "bar hover shows logged of assigned");
  ok($('.tp-row[data-person-id="p_admin"] .hb-num').textContent === "4", "logged hours number on the bar");
  ok(!$(".tp-hours .hb-label"), "no text line under the bars");
  ok([...$$(".tp-axis-row .tp-tick")].map((t) => t.textContent).join(",") === "0,5,10,15,20,25,30,35,40", "hour marks every 5 up to 40");
  ok($(".tp-head .tp-box-switch").textContent === "Remaining", "column is Remaining");
  ok($(".tp-head > div:nth-child(2)").textContent === "Logged / Assigned Hours", "bars header");

  await type(box("p_staff"), "25");
  await sleep(1000);
  const a2 = data("assignments").find((a) => a.id === "a2");
  ok(a2.hours === 28, "typing 25 remaining saves 28 assigned (3 logged + 25), got " + a2.hours);

  await type(box("p_staff"), "0");
  await sleep(1000);
  ok(data("assignments").find((a) => a.id === "a2").hours === 3, "typing 0 sets assigned to logged");
  ok(box("p_staff").classList.contains("tp-out"), "0 remaining with hours logged shows as out");

  // The column header switches the box to Assigned (remembered); the striped
  // part then shows what's left.
  await click('[data-action="hours-box"]');
  ok($(".tp-head .tp-box-switch").textContent === "Assigned", "header switched to Assigned");
  ok($(".tp-head > div:nth-child(2)").textContent === "Logged / Remaining", "bars header in Assigned mode");
  ok(box("p_admin").value === "40", "box shows assigned 40");
  await type(box("p_admin"), "50");
  await sleep(1000);
  ok(data("assignments").find((a) => a.id === "a1").hours === 50, "typing 50 in Assigned saves 50");
  ok([...$$('.tp-row[data-person-id="p_admin"] .hb-num')].map((n) => n.textContent).join(",") === "4,46", "striped part shows 46 left");
  ok(localStorage.getItem("pb_hours_box") === "assigned", "choice remembered");
  await click('[data-action="hours-box"]');
  ok(box("p_admin").value === "46", "back to Remaining: 46");

  // Main Street (not Casey's): Ana logged 46 of 30. Plain text, 0 left, over on the bar.
  await click('[data-action="all-projects"]').catch(() => {});
  const main = $('[data-project-card="pr_street"]');
  if (main) {
    await click(main);
    await click('tr.task-row[data-task-row="t_street1"] .task-cell');
    const row = $('.tp-row[data-person-id="p_staff"]');
    ok(row && !row.querySelector(".assignHours"), "no box on someone else's project");
    ok(row && /^0\s*hrs$/.test(row.querySelector(".tp-assigned").textContent.trim()), "over: remaining shows 0");
    ok(row && [...row.querySelectorAll(".hb-num")].map((n) => n.textContent).join(",") === "46,+16", "over shows +16 on the bar");
  }
};
