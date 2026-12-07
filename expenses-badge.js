// The count of expenses waiting for your approval, on the Expenses tab in
// the nav, like the Approvals tab's count of hours (approvals-badge.js).
// Counts what the Expenses page offers you Approve on: unapproved,
// undeclined, uninvoiced, unpaid staff expenses on projects you manage
// (admins: projects with no PM), not the ones only tracked on unpaid
// Pursuits. Sub expenses don't need approval.
import { Expenses, Projects } from "./db.js";
import { isInternal } from "./rates.js";

let started = false;

export function mountExpensesBadge(person) {
  const link = document.querySelector('nav a[href="expenses.html"]');
  if (!link || !person || started) return;
  started = true;
  let expenses = [];
  let projects = [];
  const draw = () => {
    const mine = new Set(projects
      .filter((p) => (p.pmPersonId ? p.pmPersonId === person.id : !!person.isAdmin))
      .filter((p) => !isInternal(p) || p.payable)
      .map((p) => p.id));
    const n = expenses.filter((e) => mine.has(e.projectId) && e.kind !== "sub"
      && !e.approved && !e.declined && !e.invoiced && !e.paid).length;
    let badge = link.querySelector(".nav-count");
    if (!n) { badge?.remove(); link.removeAttribute("aria-label"); return; }
    if (!badge) {
      badge = document.createElement("span");
      badge.className = "nav-count";
      badge.setAttribute("aria-hidden", "true");
      link.append(badge);
    }
    badge.textContent = n > 99 ? "99+" : String(n);
    link.setAttribute("aria-label", `Expenses, ${n} waiting for your approval`);
  };
  // Only PMs and admins have any to approve, so only they listen.
  let listening = false;
  Projects.listen((list) => {
    projects = list;
    if (!listening && (person.isAdmin || list.some((p) => p.pmPersonId === person.id))) {
      listening = true;
      Expenses.listenWaiting((l) => { expenses = l; draw(); });
    }
    draw();
  });
}
