// Ana (staff, no projects managed) sees no Manage tabs.
export default async ({ $, ok }) => {
  ok($(".nav-manage").hidden && $('nav a[href="analytics.html"]').hidden, "staff don't see Manage tabs");
  ok($('nav a[href="projects.html"]').classList.contains("active"), "Projects active");
};
