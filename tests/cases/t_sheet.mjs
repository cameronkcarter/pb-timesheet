export default async ({ w, $, $$, click, type, ok, sleep }) => {
  const modal = $("#personModal");
  const edit = $$("[data-action=edit-person]")[0];
  edit.focus();
  await click(edit); await sleep(50);
  ok(modal.style.display === "flex", "sheet open");
  ok(modal.querySelector(".modal").getAttribute("aria-modal") === "true", "aria-modal set");
  // Escape with nothing changed closes it and focus goes back to Edit.
  document.activeElement.dispatchEvent(new w.KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
  await sleep(50);
  ok(modal.style.display === "none", "Escape closes an unchanged sheet");
  ok(document.activeElement === edit, "focus back on Edit");
  // Change the name, then ×: asks first.
  await click(edit); await sleep(50);
  await type("#modalPersonName", "Someone Else");
  await click("#modalClosePerson"); await sleep(50);
  ok(/Discard changes/.test(document.body.textContent), "asks before losing edits");
  ok(modal.style.display === "flex", "still open while asking");
  const keep = $$(".dialog-overlay button").find((b) => /Cancel/.test(b.textContent));
  await click(keep); await sleep(50);
  ok(modal.style.display === "flex" && $("#modalPersonName").value === "Someone Else", "Cancel keeps the edits");
  await click("#modalCancelPerson"); await sleep(50);
  await click($$(".dialog-overlay button").find((b) => /Discard/.test(b.textContent))); await sleep(50);
  ok(modal.style.display === "none", "Discard closes");
  // Tab stays inside.
  await click(edit); await sleep(50);
  const inside = [...modal.querySelectorAll("button:not([disabled]), input:not([disabled]), select")].filter((el) => !el.closest("[hidden]"));
  inside[inside.length - 1].focus();
  const ev = new w.KeyboardEvent("keydown", { key: "Tab", bubbles: true, cancelable: true });
  document.activeElement.dispatchEvent(ev);
  ok(ev.defaultPrevented && modal.contains(document.activeElement), "Tab wraps inside the sheet");
};
