// Slide-in sheets (.modal-overlay) behave like the confirm dialog (H4):
// focus moves into the sheet when it opens, Tab stays inside it, Escape
// closes it (through its own × button, so a sheet that asks about unsaved
// changes still asks), and focus goes back where it was when it closes.
// Pages keep opening and closing sheets the way they do now (style.display);
// this watches for that. Loaded once from util.js.

const opened = new Map(); // overlay -> element focused before it opened
// Pages focus a field as they open a sheet, before this sees it open, so
// remember the last thing focused outside any sheet.
let lastOutside = null;

const isOpen = (el) => !!el.style.display && el.style.display !== "none" && !el.hidden;
const focusables = (root) => [...root.querySelectorAll(
  'button:not([disabled]), [href], input:not([disabled]):not([type="hidden"]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])',
)].filter((el) => !el.closest("[hidden]"));
const topSheet = () => [...opened.keys()].pop();

function onOpen(overlay) {
  const active = document.activeElement;
  opened.set(overlay, active && !active.closest?.(".modal-overlay") ? active : lastOutside);
  const sheet = overlay.querySelector(".modal") || overlay;
  sheet.setAttribute("aria-modal", "true");
  // Pages usually focus a field themselves; if not, focus the sheet.
  setTimeout(() => {
    if (!overlay.contains(document.activeElement)) {
      if (!sheet.hasAttribute("tabindex")) sheet.setAttribute("tabindex", "-1");
      sheet.focus();
    }
  }, 0);
}

function onClose(overlay) {
  const back = opened.get(overlay);
  opened.delete(overlay);
  if (back && document.contains(back) && !topSheet()) back.focus?.();
}

function check(overlay) {
  const was = opened.has(overlay);
  const now = isOpen(overlay);
  if (now && !was) onOpen(overlay);
  if (!now && was) onClose(overlay);
}

if (typeof document !== "undefined" && typeof MutationObserver !== "undefined" && !window.__sheetFocus) {
  window.__sheetFocus = true;
  new MutationObserver((records) => {
    records.forEach((r) => {
      if (r.type === "attributes" && r.target.classList?.contains("modal-overlay")) check(r.target);
      if (r.type === "childList") {
        r.addedNodes.forEach((n) => { if (n.classList?.contains("modal-overlay")) check(n); });
        r.removedNodes.forEach((n) => { if (opened.has(n)) onClose(n); });
      }
    });
  }).observe(document.documentElement, { attributes: true, attributeFilter: ["style", "hidden"], subtree: true, childList: true });

  document.addEventListener("focusin", (e) => {
    if (!e.target.closest?.(".modal-overlay, .dialog-overlay")) lastOutside = e.target;
  });
  // A click on a button doesn't always focus it (Safari), so count clicks too.
  document.addEventListener("mousedown", (e) => {
    const el = e.target.closest?.("button, a, [tabindex]");
    if (el && !el.closest(".modal-overlay, .dialog-overlay")) lastOutside = el;
  }, true);

  document.addEventListener("keydown", (e) => {
    const overlay = topSheet();
    if (!overlay || e.defaultPrevented) return;
    // A confirm dialog over the sheet handles its own keys.
    if (document.querySelector(".dialog-overlay")) return;
    if (e.key === "Escape") {
      const close = overlay.querySelector(".sheet-close");
      if (close) { e.preventDefault(); close.click(); }
      return;
    }
    if (e.key !== "Tab") return;
    const list = focusables(overlay);
    if (!list.length) return;
    const first = list[0];
    const last = list[list.length - 1];
    if (!overlay.contains(document.activeElement)) { e.preventDefault(); first.focus(); return; }
    if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); }
    else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
  });
}
