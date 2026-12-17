// Ana (staff, no projects managed) sees no Manage tabs, and no Projects or
// Pursuits (admins only).
export default async ({ $, ok }) => {
  ok($(".nav-manage").hidden && $('nav a[href="analytics.html"]').hidden, "staff don't see Manage tabs");
  ok($('nav a[href="projects.html"]').hidden && $('nav a[href="pursuits.html"]').hidden, "staff don't see Projects or Pursuits");
  ok($('nav a[href="timesheet.html"]').classList.contains("active"), "Timesheet active");
};
