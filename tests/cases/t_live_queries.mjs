// On the live site each page asks Firestore only for what it shows (E1).
export default async ({ ok, document, sleep }) => {
  await sleep(300);
  ok(document.body.textContent.length > 100, "page rendered");
  const q = [...new Set(globalThis.__QUERIES)];
  const page = document.location.pathname.split("/").pop();
  if (page === "timesheet.html") {
    ok(q.includes('timeEntries where personId=="p_admin"'), "Timesheet loads only your hours: " + q.join(" | "));
    ok(!q.includes("timeEntries"), "Timesheet doesn't load everyone's hours");
    ok(q.includes("timeEntries where approved==false"), "Approvals badge loads only waiting hours");
  }
  if (page === "dashboard.html") {
    ok(q.filter((x) => x.startsWith("timeEntries")).length === 1, "Dashboard and its badge share one hours listener: " + q.join(" | "));
  }
  if (page === "expenses.html") {
    ok(!q.includes("timeEntries"), "Expenses page doesn't load everyone's hours");
  }
};
