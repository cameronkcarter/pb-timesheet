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
} from "https://www.gstatic.com/firebasejs/10.13.2/firebase-firestore.js";
import { IS_STAGING } from "./session.js";
import { setProjectColors, showLoadError } from "./util.js";
import {
  listenTest,
  addTest,
  updateTest,
  removeTest,
  markInvoicedTest,
  markPaidTest,
  approveTest,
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

function listenCollection(name, callback, orderByField) {
  const loaded = startLoad();
  if (IS_STAGING) return listenTest(name, (rows) => { callback(rows); loaded(); }, orderByField);
  let unsub = null;
  let cancelled = false;
  authReady.then(() => {
    if (cancelled) return loaded();
    const ref = collection(db, name);
    const q = orderByField ? query(ref, orderBy(orderByField)) : ref;
    unsub = onSnapshot(q, (snap) => {
      callback(snap.docs.map((d) => ({ id: d.id, ...d.data() })));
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

// billRates / payRates: { entryId: rate } — locks in the rates each hour was
// billed and paid at (see rates.js).
async function markInvoiced(ids, invoiceId, billRates = {}, payRates = {}) {
  if (IS_STAGING) return markInvoicedTest(ids, invoiceId, billRates, payRates);
  await authReady;
  const batch = writeBatch(db);
  const invoicedDate = new Date().toISOString();
  ids.forEach((id) => {
    batch.update(doc(db, "timeEntries", id), {
      invoiced: true, invoicedDate, invoiceId, billRate: billRates[id] ?? null,
      ...(payRates[id] != null ? { rate: payRates[id] } : {}),
    });
  });
  await batch.commit();
}

// payRates ({ entryId: rate }, optional) locks in the pay rate — for Pursuit
// hours, which are paid without ever being invoiced.
async function markPaid(ids, payRates = {}) {
  if (IS_STAGING) return markPaidTest(ids, payRates);
  await authReady;
  const batch = writeBatch(db);
  const paidDate = new Date().toISOString();
  ids.forEach((id) => {
    batch.update(doc(db, "timeEntries", id), { paid: true, paidDate, ...(payRates[id] != null ? { rate: payRates[id] } : {}) });
  });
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
export const People = {
  listen: (cb) => listenCollection("people", cb, "name"),
  add: (data) => add("people", data),
  update: (id, data) => update("people", id, data),
  remove: (id) => remove("people", id),
};

// Staff documents are the Google sign-in list, one per active person with an
// email: id = lowercase email, { personId, isAdmin }. Admin keeps them in
// sync with People (see admin.js); security rules use them to decide who can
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
  add: (data) => add("timeEntries", {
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
async function createInvoice(data, { entryIds = [], billRates = {}, payRates = {}, expenseIds = [] } = {}) {
  const invoice = { paid: false, paidDate: null, ...data };
  if (IS_STAGING) {
    const ref = await addTest("invoices", { ...invoice, createdAt: new Date().toISOString() });
    if (entryIds.length) await markInvoicedTest(entryIds, ref.id, billRates, payRates);
    const invoicedDate = new Date().toISOString();
    for (const id of expenseIds) await updateTest("expenses", id, { invoiced: true, invoicedDate, invoiceId: ref.id });
    return ref;
  }
  await authReady;
  const ref = doc(collection(db, "invoices"));
  const invoicedDate = new Date().toISOString();
  const ops = [
    ...entryIds.map((id) => (b) => b.update(doc(db, "timeEntries", id), {
      invoiced: true, invoicedDate, invoiceId: ref.id, billRate: billRates[id] ?? null,
      ...(payRates[id] != null ? { rate: payRates[id] } : {}),
    })),
    ...expenseIds.map((id) => (b) => b.update(doc(db, "expenses", id), { invoiced: true, invoicedDate, invoiceId: ref.id })),
  ];
  // A batch holds up to 500 writes. Almost every invoice fits in one; a huge
  // one saves its first part with the invoice, then the rest.
  for (let i = 0; i === 0 || i < ops.length; i += 450) {
    const batch = writeBatch(db);
    if (i === 0) batch.set(ref, { ...invoice, createdAt: serverTimestamp() });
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
  remove: (id) => remove("invoices", id),
};
