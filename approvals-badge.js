// The count of hours waiting for your approval, on the Approvals tab in the
// nav (W16). Counts what the Approvals page's Waiting panel lists for you:
// unapproved, undeclined, uninvoiced hours on projects you manage (admins:
// also projects with no PM), and Pursuit hours only on payable Pursuits.
import { TimeEntries, Projects } from "./db.js";
import { isInternal } from "./rates.js";

let started = false;

export function mountApprovalsBadge(person) {
  const link = document.querySelector('nav a[href="approvals.html"]');
  if (!link || !person || started) return;
  started = true;
  let entries = [];
  let projects = [];
  const draw = () => {
    const mine = new Set(projects
      .filter((p) => p.pmPersonId === person.id || (person.isAdmin && !p.pmPersonId))
      .filter((p) => !isInternal(p) || p.payable)
      .map((p) => p.id));
    const paidOk = new Set(projects.filter(isInternal).map((p) => p.id));
    const n = entries.filter((e) => mine.has(e.projectId) && !e.approved && !e.declined && !e.invoiced
      && !(paidOk.has(e.projectId) && e.paid)).length;
    let badge = link.querySelector(".nav-count");
    if (!n) { badge?.remove(); link.removeAttribute("aria-label"); return; }
    if (!badge) {
      badge = document.createElement("span");
      badge.className = "nav-count";
      badge.setAttribute("aria-hidden", "true");
      link.append(badge);
    }
    badge.textContent = n > 99 ? "99+" : String(n);
    link.setAttribute("aria-label", `Approvals, ${n} waiting`);
  };
  Projects.listen((list) => { projects = list; draw(); });
  TimeEntries.listenWaiting((list) => { entries = list; draw(); });
}
