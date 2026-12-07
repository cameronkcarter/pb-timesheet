// The tab bar across the top of every signed-in page, built once here
// instead of copied into each page's HTML. Each page has an empty <nav>;
// session.js imports this first, so the tabs are in place before any page
// code looks for them. The Manage tabs start hidden; applyAdminNavVisibility
// (session.js) shows them to project managers and admins.
const TABS = [
  ["dashboard.html", "Dashboard"],
  ["timesheet.html", "Timesheet"],
  ["expenses.html", "Expenses"],
  "sep",
  ["projects.html", "Projects"],
  ["pursuits.html", "Pursuits"],
];
const MANAGE = [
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
  ${TABS.map((t) => (t === "sep" ? '<span class="nav-sep" aria-hidden="true"></span>' : tab(t))).join("\n  ")}
  <div class="nav-manage" data-nav="mgr" hidden>
    ${MANAGE.map(([href, label, who]) => `<a href="${href}"${active(href)} data-nav="${who}" hidden>${label}</a>`).join("\n    ")}
  </div>
  <span class="nav-spacer"></span>
  <span id="navUserName" class="nav-user-name"></span>
  <a href="#" id="logoutLink">Sign Out</a>`;
}

buildNav();
