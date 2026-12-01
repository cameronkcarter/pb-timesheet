// Two rates apply to every hour logged, both set per person on the Staff tab:
//   Pay rate  (person.rate)     — what the person earns.
//   Bill rate (person.billRate) — what the client is charged for that
//               person's hours, and what project budgets are spent at.
// Hours not invoiced yet ALWAYS use the person's current rates, so changing
// a rate on the Staff tab changes every uninvoiced hour everywhere. Invoicing
// locks both onto each entry (entry.rate, entry.billRate), so later changes
// never rewrite past invoices or pay. (entry.rate is also stamped when hours
// are logged, but that's only a record; it's ignored until invoiced.)
// Bill rate falls back to the pay rate if a person has no bill rate set. A
// project can bill someone at a different rate (project.billRates, set in
// Setup: { personId: rate }).
//
// Projects either bill at each person's bill rate, or are internal (the
// Pursuits tab; project.internal: never billed, only hours are tracked).
// Internal hours are unpaid unless the Pursuit is payable (project.payable):
// those are paid at the person's pay rate once the project's PM approves
// them. On billable projects, single entries can be marked not billed (see
// isBillable).
//
// Assignments are hours per person per task (assignment.hours).

// Firm's standard bill rate, pre-filled when adding a person on the Staff tab.
export const DEFAULT_BILL_RATE = 150;

function findProject(projectId, projects) {
  return projects.find((p) => p.id === projectId);
}

function findPerson(personId, people) {
  return people.find((p) => p.id === personId);
}

export function isInternal(project) {
  return !!(project && project.internal);
}

// A payable Pursuit: its hours are paid at pay rate, after its PM approves.
export const isPayablePursuit = (project) => isInternal(project) && !!project.payable;

// Pursuit hours that skip approval: every Pursuit but payable ones.
export function autoApproves(project) {
  return isInternal(project) && !project.payable;
}

export function personPayRate(person) {
  return person ? Number(person.rate || 0) : 0;
}

export function personBillRate(person) {
  if (!person) return 0;
  return person.billRate != null && person.billRate !== "" ? Number(person.billRate) : Number(person.rate || 0);
}

// A person's bill rate on a project: the project's own rate for them if set,
// else their usual one.
export function projectBillRate(project, person) {
  const own = person && project?.billRates?.[person.id];
  return own != null && own !== "" ? Number(own) : personBillRate(person);
}

// Locked once invoiced (or paid); until then, the person's current pay rate.
export function payRateOf(entry, { projects, people }) {
  const project = findProject(entry.projectId, projects);
  if (isInternal(project) && !project.payable) return 0;
  const locked = (entry.invoiced || entry.paid) && entry.rate != null;
  return locked ? Number(entry.rate) : personPayRate(findPerson(entry.personId, people));
}

// Hours a PM marked "No charge" (entry.billable === false): still paid, never
// charged to the client, and they don't spend the task's budget. Entries
// without the field are billable.
export const isBillable = (entry) => entry.billable !== false;

export function billRateOf(entry, { projects, people }) {
  const project = findProject(entry.projectId, projects);
  if (isInternal(project) || !isBillable(entry)) return 0;
  // Invoiced hours keep the rate they were billed at. Hours invoiced before
  // bill rates existed were billed at the person's pay rate.
  if (entry.invoiced) return entry.billRate != null ? Number(entry.billRate) : payRateOf(entry, { projects, people });
  return projectBillRate(project, findPerson(entry.personId, people));
}

// What an hour of this person's time costs the project's budget.
export function assignmentRate(project, person) {
  if (isInternal(project)) return 0;
  return projectBillRate(project, person);
}

// (ctx is unused now but kept so callers don't need to change.)
export function assignedHours(assignment, _ctx) {
  return Number(assignment.hours || 0);
}

export function billedAmount(entries, ctx) {
  return entries.reduce((s, e) => s + Number(e.hours || 0) * billRateOf(e, ctx), 0);
}

export function paidAmount(entries, ctx) {
  return entries.reduce((s, e) => s + Number(e.hours || 0) * payRateOf(e, ctx), 0);
}

// How much of a task's budget is used up and spoken for:
//   spent      — hours logged so far, at their bill rates
//   committed  — spent, plus each person's assigned hours not yet logged (at
//                their rate). Logging past an assignment just adds to spent,
//                so a task can never look over budget and have budget left.
//   unassigned — budget not yet spent or handed out (negative = over)
//   overHours, overAssigned — hours logged past each person's assignment (all
//                of a person's hours if they have none), and what they bill.
//                That's allowed; it's part of spent, shown in its own color.
// hoursOverride ({ assignmentId: hours }) lets callers preview unsaved edits.
export function taskBudgetUse(task, { projects, people, assignments, timeEntries }, hoursOverride = {}) {
  const project = findProject(task.projectId, projects);
  const ctx = { projects, people };
  const entries = timeEntries.filter((e) => e.taskId === task.id);
  const spent = billedAmount(entries, ctx);
  let outstanding = 0;
  assignments.filter((a) => a.taskId === task.id).forEach((a) => {
    const hours = a.id in hoursOverride ? hoursOverride[a.id] : assignedHours(a, ctx);
    const logged = entries.filter((e) => e.personId === a.personId).reduce((s, e) => s + Number(e.hours || 0), 0);
    outstanding += Math.max(0, hours - logged) * assignmentRate(project, findPerson(a.personId, people));
  });
  const assignedTo = {};
  assignments.filter((a) => a.taskId === task.id).forEach((a) => {
    const hours = a.id in hoursOverride ? hoursOverride[a.id] : assignedHours(a, ctx);
    assignedTo[a.personId] = (assignedTo[a.personId] || 0) + hours;
  });
  let overHours = 0;
  let overAssigned = 0;
  [...new Set(entries.map((e) => e.personId))].forEach((pid) => {
    const mine = entries.filter((e) => e.personId === pid);
    const logged = mine.reduce((s, e) => s + Number(e.hours || 0), 0);
    const over = logged - (assignedTo[pid] || 0);
    if (over < 0.005 || logged <= 0) return;
    overHours += over;
    overAssigned += billedAmount(mine, ctx) * (over / logged); // at their own rates
  });
  const budget = Number(task.budget || 0);
  return { budget, spent, committed: spent + outstanding, unassigned: budget - spent - outstanding, overHours, overAssigned };
}
