import { db, authReady } from "./firebase-config.js";
import {
  collection,
  addDoc,
  setDoc,
  updateDoc,
  deleteDoc,
  doc,
  onSnapshot,
  query,
  where,
  orderBy,
  writeBatch,
  serverTimestamp,
  deleteField,
  getDocs,
} from "https://www.gstatic.com/firebasejs/10.13.2/firebase-firestore.js";
import { IS_STAGING, getSessionPersonId } from "./session.js";
import { setProjectColors, showLoadError } from "./util.js";
import { readLastSeen, saveLastSeen } from "./last-seen.js";
import {
  listenTest,
  addTest,
  updateTest,
  removeTest,
  markInvoicedTest,
  markPaidTest,
  approveTest,
  readTest,
} from "./sandbox.js";

// Until every collection on the page has loaded once, <body data-loading>
// keeps "nothing here yet" text hidden, so a page that's still loading
// doesn't look empty (M4).
let loadsPending = 0;
function startLoad() {
  loadsPending++;
  if (typeof document !== "undefined") document.body?.setAttribute("data-loading", "");
  let done = false;
  return () => {
    if (done) return;
    done = true;
    if (--loadsPending <= 0 && typeof document !== "undefined") document.body?.removeAttribute("data-loading");
  };
}

// Pages that show a whole collection share one listener for it, so a nav
// badge on that page reads from what the page already loaded (E1).
const whole = {}; // collection name -> { subs: Set, rows }

function listenCollection(name, callback, orderByField, constraints = []) {
  if (!constraints.length) {
    let w = whole[name];
    if (!w) {
      w = whole[name] = { subs: new Set(), rows: null };
      w.stop = listenQuery(name, (rows) => { w.rows = rows; w.subs.forEach((f) => f(rows)); }, orderByField, []);
    }
    const loaded = startLoad();
    const sub = (rows) => { callback(rows); loaded(); };
    w.subs.add(sub);
    if (w.rows) Promise.resolve().then(() => w.subs.has(sub) && sub(w.rows));
    return () => {
      w.subs.delete(sub);
      loaded();
      if (!w.subs.size && whole[name] === w) { delete whole[name]; w.stop(); }
    };
  }
  return listenQuery(name, callback, orderByField, constraints);
}

// Only the records a page shows: `match` is the same test as `constraints`,
// for staging (which keeps a local copy of everything) and for sharing a
// whole-collection listener this page already has. Firestore gets no
// orderBy here (with a filter it would need an index), so rows are sorted
// in the browser.
function listenWhere(name, callback, orderByField, constraints, match) {
  const sortRows = (rows) => (orderByField
    ? [...rows].sort((a, b) => (a[orderByField] < b[orderByField] ? -1 : a[orderByField] > b[orderByField] ? 1 : 0))
    : rows);
  if (IS_STAGING || whole[name]) {
    return listenCollection(name, (rows) => callback(rows.filter(match)), orderByField);
  }
  return listenQuery(name, (rows) => callback(sortRows(rows)), null, constraints);
}

function listenQuery(name, callback, orderByField, constraints = []) {
  const loaded = startLoad();
  if (IS_STAGING) return listenTest(name, (rows) => { callback(rows); loaded(); }, orderByField);
  let unsub = null;
  let cancelled = false;
  let live = false;
  // Whole collections show the data this browser last saw at once, until
  // the live copy arrives (last-seen.js). Saved per signed-in person.
  const person = typeof localStorage !== "undefined" ? localStorage.getItem("pb_session_person_id") : null;
  const keepKey = !constraints.length && person ? `${person}|${name}|${orderByField || ""}` : null;
  if (keepKey) {
    readLastSeen(keepKey).then((rows) => {
      if (rows && !live && !cancelled) callback(rows);
    });
  }
  authReady.then(() => {
    if (cancelled) return loaded();
    const ref = collection(db, name);
    const parts = [...constraints, ...(orderByField ? [orderBy(orderByField)] : [])];
    const q = parts.length ? query(ref, ...parts) : ref;
    unsub = onSnapshot(q, (snap) => {
      live = true;
      const rows = snap.docs.map((d) => ({ id: d.id, ...d.data() }));
      callback(rows);
      if (keepKey) saveLastSeen(keepKey, rows);
      loaded();
    }, (err) => {
      loaded();
      // A failed load shouldn't look like an empty page (W19).
      console.warn(`Couldn't load ${name}.`, err);
      showLoadError();
    });
  });
  return () => {
    cancelled = true;
    loaded();
    if (unsub) unsub();
  };
}

async function add(name, data) {
  if (IS_STAGING) return addTest(name, { ...data, createdAt: new Date().toISOString() });
  await authReady;
  return addDoc(collection(db, name), { ...data, createdAt: serverTimestamp() });
}

async function update(name, id, data) {
  if (IS_STAGING) return updateTest(name, id, data);
  await authReady;
  return updateDoc(doc(db, name, id), data);
}

// Deletes several records in one batched write, so it all happens or none of
// it does. items: [[collectionName, id], ...]
export async function removeMany(items) {
  if (IS_STAGING) { for (const [name, id] of items) await removeTest(name, id); return; }
  await authReady;
  for (let i = 0; i < items.length; i += 450) {
    const batch = writeBatch(db);
    items.slice(i, i + 450).forEach(([name, id]) => batch.delete(doc(db, name, id)));
    await batch.commit();
  }
}

async function remove(name, id) {
  if (IS_STAGING) return removeTest(name, id);
  await authReady;
  return deleteDoc(doc(db, name, id));
}

// Pay rates are admin-only (S2). They live in payRates/{personId}
// ({ personId, rate, history: [{ from, rate }] }), apart from People, which
// every staff member reads; staff read only their own. The pay rate each hour
// was paid at is locked in payLocks/{personId} ({ personId, rates:
// { entryId: rate } }), admins only, not on the entry, which everyone reads.
// payRates: { entryId: { personId, rate } }.
function payLockGroups(payRates = {}) {
  const byPerson = {};
  Object.entries(payRates).forEach(([id, x]) => {
    if (!x || x.rate == null || !x.personId) return;
    (byPerson[x.personId] ||= {})[id] = Number(x.rate);
  });
  return byPerson;
}
function addPayLocks(batch, payRates) {
  Object.entries(payLockGroups(payRates)).forEach(([personId, rates]) => {
    batch.set(doc(db, "payLocks", personId), { personId, rates }, { merge: true });
  });
}
async function addPayLocksTest(payRates) {
  const have = await readTest("payLocks");
  for (const [personId, rates] of Object.entries(payLockGroups(payRates))) {
    const old = have.find((x) => x.id === personId);
    await updateTest("payLocks", personId, { personId, rates: { ...(old?.rates || {}), ...rates } });
  }
}

// billRates: { entryId: rate } and payRates (above) lock in the rates each
// hour was billed and paid at (see rates.js).
async function markInvoiced(ids, invoiceId, billRates = {}, payRates = {}) {
  if (IS_STAGING) { await addPayLocksTest(payRates); return markInvoicedTest(ids, invoiceId, billRates); }
  await authReady;
  const batch = writeBatch(db);
  const invoicedDate = new Date().toISOString();
  ids.forEach((id) => {
    batch.update(doc(db, "timeEntries", id), { invoiced: true, invoicedDate, invoiceId, billRate: billRates[id] ?? null });
  });
  addPayLocks(batch, payRates);
  await batch.commit();
}

// payRates (above, optional) locks in the pay rate — for Pursuit hours,
// which are paid without ever being invoiced.
async function markPaid(ids, payRates = {}) {
  if (IS_STAGING) { await addPayLocksTest(payRates); return markPaidTest(ids); }
  await authReady;
  const batch = writeBatch(db);
  const paidDate = new Date().toISOString();
  ids.forEach((id) => {
    batch.update(doc(db, "timeEntries", id), { paid: true, paidDate });
  });
  addPayLocks(batch, payRates);
  await batch.commit();
}

async function approve(ids) {
  if (IS_STAGING) return approveTest(ids);
  await authReady;
  const batch = writeBatch(db);
  const approvedDate = new Date().toISOString();
  ids.forEach((id) => {
    batch.update(doc(db, "timeEntries", id), { approved: true, approvedDate });
  });
  await batch.commit();
}

// Undo for approve: back to Waiting for Approval, in one write.
async function unapprove(ids) {
  if (IS_STAGING) { for (const id of ids) await updateTest("timeEntries", id, { approved: false, approvedDate: null }); return; }
  await authReady;
  for (let i = 0; i < ids.length; i += 450) {
    const batch = writeBatch(db);
    ids.slice(i, i + 450).forEach((id) => batch.update(doc(db, "timeEntries", id), { approved: false, approvedDate: null }));
    await batch.commit();
  }
}

// People documents look like:
// { name, email (Google sign-in), rate (pay $/hr), billRate ($/hr charged to clients), isAdmin,
//   inactive (deactivated: can't sign in, hidden from pickers, kept on
//   past records) }
// People come back with their pay rate merged in (rate, and rate in each
// rateHistory step) where this person may see it: admins see everyone's,
// staff their own. Saving splits the pay rate back out to payRates.
export function mergePay(people, pay, locks) {
  const payBy = new Map(pay.map((p) => [p.personId || p.id, p]));
  const lockBy = new Map(locks.map((l) => [l.personId || l.id, l.rates || {}]));
  return people.map((person) => {
    const out = { ...person };
    const p = payBy.get(person.id);
    if (p) {
      out.rate = p.rate;
      const payHist = Array.isArray(p.history) ? p.history : [];
      const billHist = Array.isArray(person.rateHistory) ? person.rateHistory : [];
      if (payHist.length || billHist.length) {
        const on = (list, from, key, fallback) => {
          let v = fallback;
          list.forEach((h) => { if ((h.from || "") <= from) v = h[key]; });
          return v;
        };
        const froms = [...new Set([...payHist, ...billHist].map((h) => h.from || ""))].sort();
        out.rateHistory = froms.map((from) => ({
          from,
          rate: payHist.length ? on(payHist, from, "rate", p.rate) : p.rate,
          billRate: billHist.length ? on(billHist, from, "billRate", person.billRate ?? null) : person.billRate ?? null,
        }));
      }
    }
    if (lockBy.has(person.id)) out.payLocks = lockBy.get(person.id);
    return out;
  });
}

function listenPeople(cb) {
  let people = null;
  let pay = [];
  let locks = [];
  let payFor;
  let paySubs = [];
  const emit = () => { if (people) cb(mergePay(people, pay, locks)); };
  const watchPay = () => {
    const me = people.find((p) => p.id === getSessionPersonId());
    const key = me ? (me.isAdmin ? "all" : me.id) : null;
    if (key === payFor) return;
    payFor = key;
    paySubs.forEach((u) => u());
    paySubs = [];
    pay = [];
    locks = [];
    if (!key) return;
    const mine = (rows) => (key === "all" ? rows : rows.filter((r) => (r.personId || r.id) === key));
    paySubs.push(listenCollection("payRates", (rows) => { pay = mine(rows); emit(); }, null,
      key === "all" ? [] : [where("personId", "==", key)]));
    if (key === "all") paySubs.push(listenCollection("payLocks", (rows) => { locks = rows; emit(); }));
  };
  const unsub = listenCollection("people", (rows) => { people = rows; watchPay(); emit(); }, "name");
  return () => { unsub(); paySubs.forEach((u) => u()); };
}

// Splits a save into the People part (bill rates) and the payRates part.
function splitPay(data) {
  const { rate, rateHistory, ...rest } = data;
  const person = { ...rest };
  let pay = null;
  if (rate !== undefined || rateHistory !== undefined) {
    pay = {};
    if (rate !== undefined) pay.rate = Number(rate || 0);
    if (Array.isArray(rateHistory)) {
      pay.history = rateHistory.map((h) => ({ from: h.from || "", rate: Number(h.rate || 0) }));
      person.rateHistory = rateHistory.map((h) => ({ from: h.from || "", billRate: h.billRate ?? null }));
    }
  }
  return { person, pay };
}
async function savePay(id, pay) {
  if (!pay) return;
  if (IS_STAGING) return updateTest("payRates", id, { personId: id, ...pay });
  await authReady;
  return setDoc(doc(db, "payRates", id), { personId: id, ...pay }, { merge: true });
}

export const People = {
  listen: listenPeople,
  async add(data) {
    const { person, pay } = splitPay(data);
    const ref = await add("people", person);
    await savePay(ref.id, pay);
    return ref;
  },
  async update(id, data) {
    const { person, pay } = splitPay(data);
    // An old pay rate still on the person comes off when it's saved apart.
    if (pay) person.rate = IS_STAGING ? undefined : deleteField();
    await update("people", id, person);
    await savePay(id, pay);
  },
  remove: (id) => remove("people", id),
};

// One time, by an admin: moves pay rates off People and time entries into
// payRates and payLocks (S2). Safe to run again; does nothing once done.
// Returns how many records it changed.
export async function movePayRates() {
  const readAll = async (name) => {
    if (IS_STAGING) return readTest(name);
    await authReady;
    const snap = await getDocs(collection(db, name));
    return snap.docs.map((d) => ({ id: d.id, ...d.data() }));
  };
  const [people, entries, payDocs] = await Promise.all([readAll("people"), readAll("timeEntries"), readAll("payRates")]);
  const hasPay = new Set(payDocs.map((p) => p.personId || p.id));
  const oldPeople = people.filter((p) => "rate" in p || (p.rateHistory || []).some((h) => "rate" in h));
  const oldEntries = entries.filter((e) => "rate" in e);
  if (!oldPeople.length && !oldEntries.length) return 0;
  const drop = IS_STAGING ? undefined : deleteField();
  const ops = [];
  oldPeople.forEach((p) => {
    const history = Array.isArray(p.rateHistory) ? p.rateHistory : null;
    // A pay rate already saved apart is newer; keep it.
    if (!hasPay.has(p.id)) {
      ops.push(["set", "payRates", p.id, {
        personId: p.id, rate: Number(p.rate || 0),
        ...(history ? { history: history.map((h) => ({ from: h.from || "", rate: Number(h.rate || 0) })) } : {}),
      }]);
    }
    ops.push(["update", "people", p.id, {
      rate: drop,
      // Bills that fell back to the pay rate keep the same amount.
      ...(history ? { rateHistory: history.map((h) => ({ from: h.from || "", billRate: h.billRate ?? Number(h.rate || 0) })) } : {}),
      ...(p.billRate == null ? { billRate: Number(p.rate || 0) } : {}),
    }]);
  });
  const locks = {};
  oldEntries.forEach((e) => {
    if ((e.invoiced || e.paid) && e.rate != null && e.personId) locks[e.id] = { personId: e.personId, rate: e.rate };
    ops.push(["update", "timeEntries", e.id, {
      rate: drop,
      ...(e.invoiced && e.billRate == null && e.rate != null ? { billRate: Number(e.rate) } : {}),
    }]);
  });
  if (IS_STAGING) {
    await addPayLocksTest(locks);
    for (const [kind, name, id, data] of ops) await updateTest(name, id, data);
    return ops.length;
  }
  // Locks first, so no paid hour is ever without its locked rate.
  const lockBatch = writeBatch(db);
  addPayLocks(lockBatch, locks);
  await lockBatch.commit();
  for (let i = 0; i < ops.length; i += 450) {
    const batch = writeBatch(db);
    ops.slice(i, i + 450).forEach(([kind, name, id, data]) => {
      if (kind === "set") batch.set(doc(db, name, id), data, { merge: true });
      else batch.update(doc(db, name, id), data);
    });
    await batch.commit();
  }
  return ops.length;
}

// Staff documents are the Google sign-in list, one per active person with an
// email: id = lowercase email, { personId, isAdmin }. Admin keeps them in
// sync with People (see staff.js); security rules use them to decide who can
// read and write what (see firestore.rules).
export const Staff = {
  listen: (cb) => listenCollection("staff", cb),
  async set(email, data) {
    if (IS_STAGING) return;
    await authReady;
    return setDoc(doc(db, "staff", email), data);
  },
  async remove(email) {
    if (IS_STAGING) return;
    await authReady;
    return deleteDoc(doc(db, "staff", email));
  },
};

export const normEmail = (e) => String(e || "").trim().toLowerCase();

// App-wide settings, one document ("app"):
// { lastSheetSync, lastBackup, lastBackupBy } (ISO times; person id)
export const Settings = {
  listen: (cb) => listenCollection("settings", (docs) => cb(docs.find((d) => d.id === "app") || {})),
  async set(data) {
    if (IS_STAGING) return updateTest("settings", "app", data);
    await authReady;
    return setDoc(doc(db, "settings", "app"), data, { merge: true });
  },
};

// Project documents look like:
// { name, client, projectNumber, billToName, billToTitle, billToCompany, billToAddress1,
//   billToAddress2, pmPersonId (project manager: approves its hours),
//   internal (a Pursuit: never billed; see rates.js), payable (Pursuits:
//   hours paid at pay rate after PM approval), closed (Pursuits), createdByPersonId,
//   color, shortName (optional; see projectColor / projectShortName in util.js) }
export const Projects = {
  listen: (cb) => listenCollection("projects", (list) => { setProjectColors(list); cb(list); }, "name"),
  add: (data) => add("projects", data),
  update: (id, data) => update("projects", id, data),
  remove: (id) => remove("projects", id),
};

// Task documents look like: { projectId, name, budget ($), startDate, endDate,
//   closed, createdByPersonId }
export const Tasks = {
  listen: (cb) => listenCollection("tasks", cb, "name"),
  add: (data) => add("tasks", data),
  update: (id, data) => update("tasks", id, data),
  remove: (id) => remove("tasks", id),
};

// Assignment documents look like: { personId, taskId, projectId, hours }
export const Assignments = {
  listen: (cb) => listenCollection("assignments", cb),
  add: (data) => add("assignments", data),
  update: (id, data) => update("assignments", id, data),
  remove: (id) => remove("assignments", id),
};

// TimeEntry documents look like:
// { personId, taskId, projectId, date, hours, note, rate (pay, locked when
//   logged), billRate (locked when invoiced), approved, approvedDate,
//   invoiced, invoicedDate, invoiceId, paid, paidDate }
export const TimeEntries = {
  listen: (cb) => listenCollection("timeEntries", cb, "date"),
  // One person's hours (the Timesheet page).
  listenFor: (personId, cb) => listenWhere("timeEntries", cb, "date",
    [where("personId", "==", personId)], (e) => e.personId === personId),
  // Hours not yet approved (the Approvals badge in the nav).
  listenWaiting: (cb) => listenWhere("timeEntries", cb, "date",
    [where("approved", "==", false)], (e) => e.approved === false),
  // No pay rate on the entry: everyone reads entries (see People above).
  add: ({ rate: _rate, ...data }) => add("timeEntries", {
    note: null,
    approved: false, approvedDate: null,
    invoiced: false, invoicedDate: null, invoiceId: null, paid: false, paidDate: null, ...data,
  }),
  update: (id, data) => update("timeEntries", id, data),
  remove: (id) => remove("timeEntries", id),
  markInvoiced,
  markPaid,
  approve,
  unapprove,
};

// Expense documents: project expenses (kind "project": category, description,
// quantity x rate, paid by personId for reimbursement) and subconsultant
// invoices (kind "sub": subId, description, amount). Approved like hours, then
// invoiced, and paid back with the person's pay once the client pays (see
// expenseClientPaid; `reimbursed` is from before that).
// On Pursuits there's no invoice: on an unpaid Pursuit an expense is only
// tracked (approved when added, never paid back); on a payable one its PM
// approves it and an admin marks it paid with the hours (paid, paidDate).
// { projectId, kind, personId, subId, category, description, date, quantity,
//   rate, unit (e.g. "mile"; blank for amounts), amount, approved,
//   approvedDate, declined, declineReason, invoiced,
//   invoiceId, invoicedDate, reimbursed, reimbursedDate, createdByPersonId,
//   subPaid, subPaidDate (subconsultant invoices: we've paid the sub) }
export const Expenses = {
  listen: (cb) => listenCollection("expenses", cb, "date"),
  // Expenses not yet approved (the Expenses badge in the nav).
  listenWaiting: (cb) => listenWhere("expenses", cb, "date",
    [where("approved", "==", false)], (e) => e.approved === false),
  add: (data) => add("expenses", {
    personId: null, subId: null, category: null, quantity: null, rate: null,
    approved: false, approvedDate: null, declined: false, declineReason: null,
    invoiced: false, invoiceId: null, invoicedDate: null, reimbursed: false, reimbursedDate: null,
    ...data,
  }),
  update: (id, data) => update("expenses", id, data),
  remove: (id) => remove("expenses", id),
  approve: (ids) => {
    const approvedDate = new Date().toISOString();
    return Promise.all(ids.map((id) => update("expenses", id, { approved: true, approvedDate })));
  },
  markInvoiced: (ids, invoiceId) => {
    const invoicedDate = new Date().toISOString();
    return Promise.all(ids.map((id) => update("expenses", id, { invoiced: true, invoicedDate, invoiceId })));
  },
  markPaid: (ids) => {
    const paidDate = new Date().toISOString();
    return Promise.all(ids.map((id) => update("expenses", id, { paid: true, paidDate })));
  },
};

// DueDate documents are subtasks (personIds non-empty) or timeline events:
// { projectId, taskId, personIds: [], title, dueDate, createdByPersonId,
//   completed, completedDate }
export const DueDates = {
  listen: (cb) => listenCollection("dueDates", cb, "dueDate"),
  add: (data) => add("dueDates", { taskId: null, completed: false, completedDate: null, ...data }),
  update: (id, data) => update("dueDates", id, data),
  remove: (id) => remove("dueDates", id),
};

// Message Board posts:
// { authorPersonId, toPersonId (null = everyone), projectId (optional), text,
//   postedAt, editedAt (ISO), thumbsBy: [personIds], dismissedBy: [personIds] }
// A post to one person is private to them and its author (see
// firestore.rules), so posts are read with three queries — to everyone, to
// me, by me — rather than the whole collection. onError(err) if they can't be
// read at all (e.g. the rules aren't deployed yet).
export const Messages = {
  listen(myPersonId, cb, onError = () => {}) {
    const mine = (m) => !m.toPersonId || m.toPersonId === myPersonId || m.authorPersonId === myPersonId;
    if (IS_STAGING) return listenTest("messages", (list) => cb(list.filter(mine)));
    const parts = [[], [], []];
    const unsubs = [];
    let cancelled = false;
    authReady.then(() => {
      if (cancelled) return;
      const ref = collection(db, "messages");
      [
        query(ref, where("toPersonId", "==", null)),
        query(ref, where("toPersonId", "==", myPersonId)),
        query(ref, where("authorPersonId", "==", myPersonId)),
      ].forEach((q, i) => {
        unsubs.push(onSnapshot(q, (snap) => {
          parts[i] = snap.docs.map((d) => ({ id: d.id, ...d.data() }));
          const byId = new Map(parts.flat().map((m) => [m.id, m]));
          cb([...byId.values()]);
        }, onError));
      });
    });
    return () => {
      cancelled = true;
      unsubs.forEach((u) => u());
    };
  },
  add: (data) => add("messages", { toPersonId: null, projectId: null, thumbsBy: [], dismissedBy: [], editedAt: null, ...data }),
  update: (id, data) => update("messages", id, data),
  remove: (id) => remove("messages", id),
};

// Notifications (see notifications.js):
// { personId (to), byPersonId, projectId, text, link, at (ISO), read }
// Each person reads only their own (see firestore.rules). onError(err) if
// they can't be read at all (e.g. the rules aren't deployed yet).
export const Notifications = {
  listen(personId, cb, onError = () => {}) {
    if (IS_STAGING) return listenTest("notifications", (list) => cb(list.filter((n) => n.personId === personId)));
    let unsub = null;
    let cancelled = false;
    authReady.then(() => {
      if (cancelled) return;
      unsub = onSnapshot(query(collection(db, "notifications"), where("personId", "==", personId)),
        (snap) => cb(snap.docs.map((d) => ({ id: d.id, ...d.data() }))), onError);
    });
    return () => {
      cancelled = true;
      if (unsub) unsub();
    };
  },
  add: (data) => add("notifications", data),
  update: (id, data) => update("notifications", id, data),
  remove: (id) => remove("notifications", id),
};

// Invoice documents look like:
// { projectId, projectName, invoiceNumber, date, dueDate, periodLabel,
//   periodStart, periodEnd, taskRows, laborRows, feeTotal, billedTotal,
//   currentTotal, remainingTotal, pctTotal, total, paid, paidDate,
//   sheetSynced (logged in the Google Sheet) }
// Saves a new invoice and marks its hours and expenses invoiced in one
// batched write, so a dropped connection can't leave the invoice saved with
// its hours still waiting (and billed twice). Returns { id }.
// clearPeriodOf: a project whose saved next-invoice dates come off with it.
async function createInvoice(data, { entryIds = [], billRates = {}, payRates = {}, expenseIds = [], clearPeriodOf = null } = {}) {
  const noPeriod = { nextInvoiceFrom: null, nextInvoiceTo: null };
  const invoice = { paid: false, paidDate: null, ...data };
  if (IS_STAGING) {
    const ref = await addTest("invoices", { ...invoice, createdAt: new Date().toISOString() });
    await addPayLocksTest(payRates);
    if (entryIds.length) await markInvoicedTest(entryIds, ref.id, billRates);
    const invoicedDate = new Date().toISOString();
    for (const id of expenseIds) await updateTest("expenses", id, { invoiced: true, invoicedDate, invoiceId: ref.id });
    if (clearPeriodOf) await updateTest("projects", clearPeriodOf, noPeriod);
    return ref;
  }
  await authReady;
  const ref = doc(collection(db, "invoices"));
  const invoicedDate = new Date().toISOString();
  const ops = [
    ...entryIds.map((id) => (b) => b.update(doc(db, "timeEntries", id), {
      invoiced: true, invoicedDate, invoiceId: ref.id, billRate: billRates[id] ?? null,
    })),
    ...expenseIds.map((id) => (b) => b.update(doc(db, "expenses", id), { invoiced: true, invoicedDate, invoiceId: ref.id })),
  ];
  // A batch holds up to 500 writes. Almost every invoice fits in one; a huge
  // one saves its first part with the invoice, then the rest.
  for (let i = 0; i === 0 || i < ops.length; i += 450) {
    const batch = writeBatch(db);
    if (i === 0) {
      batch.set(ref, { ...invoice, createdAt: serverTimestamp() });
      addPayLocks(batch, payRates);
      if (clearPeriodOf) batch.update(doc(db, "projects", clearPeriodOf), noPeriod);
    }
    ops.slice(i, i + 450).forEach((op) => op(batch));
    await batch.commit();
  }
  return { id: ref.id };
}

export const Invoices = {
  listen: (cb) => listenCollection("invoices", cb, "date"),
  add: (data) => add("invoices", { paid: false, paidDate: null, ...data }),
  create: createInvoice,
  update: (id, data) => update("invoices", id, data),
  // Several invoices changed together in one batched write: [[id, data], ...]
  updateMany: async (changes) => {
    if (IS_STAGING) { for (const [id, data] of changes) await updateTest("invoices", id, data); return; }
    await authReady;
    const batch = writeBatch(db);
    changes.forEach(([id, data]) => batch.update(doc(db, "invoices", id), data));
    await batch.commit();
  },
  remove: (id) => remove("invoices", id),
};
