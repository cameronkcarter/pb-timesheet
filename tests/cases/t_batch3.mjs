export default async ({ w, $, $$, click, ok, sleep }) => {
  const util = await import(process.env.COPY + "/util.js");
  util.showToast("Error: Missing or insufficient permissions.");
  await sleep(50);
  const t = $(".toast.toast-error");
  ok(!!t, "error toast shows");
  ok(t && t.getAttribute("role") === "alert", "error toast is an alert");
  ok(t && !/insufficient/.test(t.textContent), "error text is plain: " + (t && t.textContent));
  const x = t && t.querySelector(".toast-close");
  ok(!!x, "error toast has a close button");
  await sleep(6000);
  ok(!!$(".toast.toast-error"), "error toast stays");
  if (x) await click(x);
  await sleep(400);
  ok(!document.getElementById("toast").classList.contains("show"), "close dismisses it");
  util.showToast("Saved.");
  await sleep(50);
  const s = [...$$(".toast")].pop();
  ok(s && s.getAttribute("role") === "status" && !s.classList.contains("toast-error"), "plain toast is a status");
  // Invoice rows open from the keyboard.
  const row = $$("[data-row]").find((r) => /pr_river/.test(r.dataset.row));
  ok(!!row && row.getAttribute("tabindex") === "0", "invoice row is focusable");
  if (row) {
    const before = row.getAttribute("aria-expanded");
    row.dispatchEvent(new w.KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    await sleep(150);
    const after = $$("[data-row]").find((r) => /pr_river/.test(r.dataset.row));
    ok(after && after.getAttribute("aria-expanded") !== before, `Enter toggles the row (${before} -> ${after && after.getAttribute("aria-expanded")})`);
  }
};
