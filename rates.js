// Two rates apply to every hour logged, both set per person on the Staff tab:
//   Pay rate  (person.rate)     — what the person earns.
//   Bill rate (person.billRate) — what the client is charged for that
//               person's hours, and what project budgets are spent at.
// Rate changes are never retroactive. Each change is kept with the day it
// starts (person.rateHistory: [{ from: "YYYY-MM-DD", rate, billRate }],
// oldest first; the first one's from is "" for "always before"), and an hour
// uses the rates in effect on the day it was worked. person.rate and
// person.billRate are the newest rates. Invoicing locks both in (the bill
// rate on the entry, entry.billRate; the pay rate in payLocks, which only
// admins read), so nothing later rewrites past invoices or pay.
// Pay rates are admin-only: db.js merges them onto people for admins, and
// each person's own for them (see People in db.js).
// Bill rate falls back to the pay rate if a person has no bill rate set
// (only older records; the Staff form requires one, and moving pay rates
// out fills it in). A project can bill
// someone at a different rate (project.billRates, set in Setup:
// { personId: rate }).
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

// Pursuit hours that skip approval: every Pursuit but payable ones.
export function autoApproves(project) {
  return isInternal(project) && !project.payable;
}

// The rates in effect for a person on a day (YYYY-MM-DD); with no day, or no
// history, their newest rates.
export function ratesOn(person, date = null) {
  if (!person) return { rate: 0, billRate: null };
  const history = Array.isArray(person.rateHistory) ? person.rateHistory : [];
  if (!date || !history.length) return { rate: person.rate, billRate: person.billRate };
  let pick = history[0];
  history.forEach((h) => { if ((h.from || "") <= date) pick = h; });
  return { rate: pick.rate, billRate: pick.billRate };
}

export function personPayRate(person, date = null) {
  return person ? Number(ratesOn(person, date).rate || 0) : 0;
}

export function personBillRate(person, date = null) {
  if (!person) return 0;
  const { rate, billRate } = ratesOn(person, date);
  return billRate != null && billRate !== "" ? Number(billRate) : Number(rate || 0);
}

// The history to save when a person's rates change, starting on `from`.
// Changes dated on or after `from` are replaced by this one.
export function withRateChange(person, { rate, billRate }, from) {
  const history = Array.isArray(person?.rateHistory) && person.rateHistory.length
    ? person.rateHistory
    : [{ from: "", rate: Number(person?.rate || 0), billRate: person?.billRate ?? null }];
  const kept = history.filter((h) => (h.from || "") < from);
  const next = [...(kept.length ? kept : [{ ...history[0], from: "" }]), { from, rate, billRate }];
  return next.sort((a, b) => (a.from || "").localeCompare(b.from || ""));
}

// A person's bill rate on a project: the project's own rate for them if set,
// else their usual one.
export function projectBillRate(project, person, date = null) {
  const own = person && project?.billRates?.[person.id];
  return own != null && own !== "" ? Number(own) : personBillRate(person, date);
}

// Locked once invoiced (or paid); until then, the pay rate in effect on the
// day it was worked.
export function payRateOf(entry, { projects, people }) {
  const project = findProject(entry.projectId, projects);
  if (isInternal(project) && !project.payable) return 0;
  const person = findPerson(entry.personId, people);
  const locked = lockedPayRate(entry, person);
  return locked != null ? locked : personPayRate(person, entry.date);
}

// The pay rate an invoiced or paid hour was locked at (admins only; kept in
// payLocks, merged onto the person by db.js), or null. entry.rate is where
// older hours kept it.
export function lockedPayRate(entry, person) {
  if (!entry.invoiced && !entry.paid) return null;
  const r = person?.payLocks?.[entry.id] ?? entry.rate;
  return r != null ? Number(r) : null;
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
  return projectBillRate(project, findPerson(entry.personId, people), entry.date);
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
  // Declined hours don't count as spent (same as Approvals and Analytics).
  const entries = timeEntries.filter((e) => e.taskId === task.id && !e.declined);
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
