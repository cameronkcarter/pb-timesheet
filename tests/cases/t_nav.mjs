// The tab bar is built once (nav.js): every tab, the right one active, the
// Manage tabs shown to an admin, Sign Out and the name slot in place.
export default async ({ $, $$, ok, w }) => {
  const page = w.location.pathname.split("/").pop();
  const hrefs = $$("nav a").map((a) => a.getAttribute("href"));
  ok(["dashboard.html", "timesheet.html", "expenses.html", "projects.html", "pursuits.html", "approvals.html", "invoice.html", "staff.html", "analytics.html"].every((h) => hrefs.includes(h)), "every tab is there");
  ok(!hrefs.includes("admin.html"), "no link to the old admin.html");
  const active = $$("nav a.active").map((a) => a.getAttribute("href"));
  ok(active.length === 1 && active[0] === page, "only " + page + " is active: " + active);
  ok(!$('nav a[href="analytics.html"]').hidden && !$(".nav-manage").hidden, "admin sees Analytics");
  const sep = $(".nav-manage .nav-sep");
  ok(!!sep && !sep.hidden && sep.previousElementSibling?.getAttribute("href") === "pursuits.html" && sep.nextElementSibling?.getAttribute("href") === "approvals.html", "a line between Pursuits and Approvals");
  ok(!!$("#navUserName") && $("#navUserName").textContent.length > 0, "name shown");
  ok(!!$("#logoutLink"), "Sign Out there");
};
