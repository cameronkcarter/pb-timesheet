// The PM types remaining hours on a task; the app saves assigned = logged +
// remaining. Riverside Task 1: Blake 40 assigned, 4 logged; Ana 20, 3 logged.
export default async ({ $, $$, click, type, data, ok, sleep }) => {
  await click('[data-project-card="pr_river"]');
  await click('tr.task-row[data-task-row="t_river1"] .task-cell');
  const box = (pid) => $(`.tp-row[data-person-id="${pid}"] .assignHours`);
  // Assigned Hours is the default until someone switches.
  ok($(".tp-head .tp-box-switch").textContent.trim() === "Assigned Hours ⇄", "Assigned Hours by default");
  ok(box("p_admin") && box("p_admin").value === "40", "default box shows assigned 40");
  await click('[data-action="hours-box"]');
  ok(localStorage.getItem("pb_hours_box") === "remaining", "switch to Remaining remembered");
  ok(box("p_admin") && box("p_admin").value === "36", "box shows remaining (40 - 4 = 36)");
  ok(/4 of 40 hrs logged/.test($('.tp-row[data-person-id="p_admin"] .hb-wrap').title), "bar hover shows logged of assigned");
  ok($('.tp-row[data-person-id="p_admin"] .hb-lab-logged').textContent === "4", "logged hours number after the orange part");
  ok($('.tp-row[data-person-id="p_admin"] .hb-lab-total').textContent === "40", "assigned total after the bar");
  ok(!$(".tp-hours .hb-label"), "no text line under the bars");
  ok(!$(".tp-person .tp-unit"), "no hrs on each row");
  // + and -: one hour more or less (Blake 40 assigned, 4 logged, 36 left).
  const step = (pid, dir) => click(`.tp-row[data-person-id="${pid}"] .tp-step[data-dir="${dir}"]`);
  await step("p_admin", "1");
  ok(box("p_admin").value === "37", "+ shows 37 left");
  await sleep(1000);
  ok(data("assignments").find((a) => a.id === "a1").hours === 41, "+ saves 41 assigned");
  await step("p_admin", "-1");
  await step("p_admin", "-1");
  await sleep(1000);
  ok(data("assignments").find((a) => a.id === "a1").hours === 39, "- twice saves 39");
  await type(box("p_admin"), "36");
  await sleep(1000);
  ok($('.tp-row[data-person-id="p_admin"] .tp-name [data-action="remove-assignment"]'), "remove x sits next to the name");
  ok([...$$(".tp-axis-row .tp-tick")].map((t) => t.textContent).join(",") === "0,5,10,15,20,25,30,35,40", "hour marks every 5 up to 40");
  ok($(".tp-head .tp-box-switch").textContent.trim() === "Remaining Hours ⇄", "column is Remaining Hours, with the switch arrows");
  ok($(".tp-head > div:nth-child(2)").textContent === "Logged / Assigned Hours", "bars header");

  await type(box("p_staff"), "25");
  await sleep(1000);
  const a2 = data("assignments").find((a) => a.id === "a2");
  ok(a2.hours === 28, "typing 25 remaining saves 28 assigned (3 logged + 25), got " + a2.hours);

  await type(box("p_staff"), "0");
  await sleep(1000);
  ok(data("assignments").find((a) => a.id === "a2").hours === 3, "typing 0 sets assigned to logged");
  ok(box("p_staff").classList.contains("tp-out"), "0 remaining with hours logged shows as out");
  ok($('.tp-row[data-person-id="p_staff"] .tp-step[data-dir="-1"]').disabled, "- is off at 0 left");
  // Typing below 0 isn't allowed: it snaps back and nothing saves.
  await type(box("p_staff"), "-2");
  box("p_staff").dispatchEvent(new Event("focusout", { bubbles: true }));
  await sleep(1000);
  ok(data("assignments").find((a) => a.id === "a2").hours === 3, "typing -2 saves nothing");
  ok(box("p_staff").value === "0", "typing -2 snaps back to 0");

  // The column header switches the box to Assigned (remembered); the striped
  // part then shows what's left.
  await click('[data-action="hours-box"]');
  ok($(".tp-head .tp-box-switch").textContent.trim() === "Assigned Hours ⇄", "header switched to Assigned");
  ok($(".tp-head > div:nth-child(2)").textContent === "Logged / Remaining Hours", "bars header in Assigned mode");
  ok($(".tp-hours.tp-mode-assigned"), "Assigned mode styling on (bold Remaining Hours, plain assigned box)");
  ok(box("p_admin").value === "40", "box shows assigned 40");
  await type(box("p_admin"), "50");
  await sleep(1000);
  ok(data("assignments").find((a) => a.id === "a1").hours === 50, "typing 50 in Assigned saves 50");
  ok([...$$('.tp-row[data-person-id="p_admin"] .hb-lab')].map((n) => n.textContent).join(",") === "4,46", "46 left shows after the bar");
  ok($('.tp-row[data-person-id="p_admin"] .hb-lab-left').classList.contains("hb-lab-bold"), "hours left in bold");
  // Ana down to 2 assigned (3 logged): back in Remaining she shows -1 in red.
  await type(box("p_staff"), "2");
  await sleep(1000);
  ok(localStorage.getItem("pb_hours_box") === "assigned", "choice remembered");
  await click('[data-action="hours-box"]');
  ok(box("p_admin").value === "46", "back to Remaining: 46");
  ok(box("p_staff").value === "-1" && box("p_staff").classList.contains("tp-out"), "over by 1 shows -1 in red");
  box("p_staff").dispatchEvent(new Event("focusout", { bubbles: true }));
  await sleep(1000);
  ok(data("assignments").find((a) => a.id === "a2").hours === 2, "leaving -1 keeps 2 assigned");
  await click('.tp-row[data-person-id="p_staff"] .tp-step[data-dir="1"]');
  ok(box("p_staff").value === "0", "+ from -1 shows 0");
  await sleep(1000);
  ok(data("assignments").find((a) => a.id === "a2").hours === 3, "+ from -1 saves 3");

  // Main Street (not Casey's): Ana logged 46 of 30. Plain text, 0 left, over on the bar.
  await click('[data-action="all-projects"]').catch(() => {});
  const main = $('[data-project-card="pr_street"]');
  if (main) {
    await click(main);
    await click('tr.task-row[data-task-row="t_street1"] .task-cell');
    const row = $('.tp-row[data-person-id="p_staff"]');
    ok(row && !row.querySelector(".assignHours"), "no box on someone else's project");
    ok(row && !row.querySelector('[data-action="remove-assignment"]'), "no remove x on someone else's project");
    ok(row && row.querySelector(".tp-assigned").textContent.trim() === "-16", "over: remaining shows -16");
    ok(row && row.querySelector(".tp-assigned .tp-out"), "over: -16 in red");
    ok(row && [...row.querySelectorAll(".hb-lab")].map((n) => n.textContent).join(",") === "46,+16,30", "over: 46, +16 and 30 after the bar");
  }
};
