// The tab bar across the top of every signed-in page, built once here
// instead of copied into each page's HTML. Each page has an empty <nav>;
// session.js imports this first, so the tabs are in place before any page
// code looks for them. Everything after the first line (Projects, Pursuits,
// a second line, then Approvals through Analytics) starts hidden;
// applyAdminNavVisibility (session.js) shows it to admins (Approvals to
// project managers too).
const TABS = [
  ["dashboard.html", "Dashboard"],
  ["timesheet.html", "Timesheet"],
  ["expenses.html", "Expenses"],
];
const MANAGE = [
  ["projects.html", "Projects", "admin"],
  ["pursuits.html", "Pursuits", "admin"],
  ["approvals.html", "Approvals", "mgr"],
  ["invoice.html", "Invoices", "admin"],
  ["staff.html", "Staff", "admin"],
  ["analytics.html", "Analytics", "admin"],
];

function buildNav() {
  const nav = document.querySelector("nav");
  if (!nav || nav.children.length) return;
  const page = window.location.pathname.split("/").pop() || "index.html";
  const active = (href) => (href === page ? ' class="active" aria-current="page"' : "");
  const tab = ([href, label]) => `<a href="${href}"${active(href)}>${label}</a>`;
  nav.innerHTML = `
  <a href="dashboard.html" id="navBrandLink" class="brand"><img src="brand/wordmark-white.png" alt="Place Builders" /></a>
  ${TABS.map(tab).join("\n  ")}
  <span class="nav-sep" aria-hidden="true" data-nav="mgr" hidden></span>
  <div class="nav-manage" data-nav="mgr" hidden>
    ${MANAGE.map(([href, label, who]) => `${href === "approvals.html" ? '<span class="nav-sep" aria-hidden="true" data-nav="admin" hidden></span>\n    ' : ""}<a href="${href}"${active(href)} data-nav="${who}" hidden>${label}</a>`).join("\n    ")}
  </div>
  <span class="nav-spacer"></span>
  <span id="navUserName" class="nav-user-name"></span>
  <a href="#" id="logoutLink">Sign Out</a>`;
}

buildNav();
