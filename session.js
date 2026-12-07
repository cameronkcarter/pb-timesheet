import "./nav.js";
import { authChecked, signOutUser, db } from "./firebase-config.js";
import { doc, getDoc, updateDoc } from "https://www.gstatic.com/firebasejs/10.13.2/firebase-firestore.js";

const KEY = "pb_session_person_id";

// The staging copy of the site (…/pb-timesheet-staging/) previews changes
// before they go live. It runs on a copy of the real data, kept in this tab
// only (sandbox.js), so nothing done there is saved.
export const IS_STAGING = window.location.pathname.includes("-staging/");

function clearStagingData() {
  Object.keys(sessionStorage).forEach((k) => {
    if (k.startsWith("pb_staging_")) sessionStorage.removeItem(k);
  });
}

export function getSessionPersonId() {
  return localStorage.getItem(KEY);
}

export function setSessionPersonId(id) {
  clearStagingData();
  localStorage.setItem(KEY, id);
}

// Wires up the element(s) that log out (the "Log Out" link).
export function wireLogout(...ids) {
  ids.forEach((id) => {
    const el = document.getElementById(id);
    if (!el) return;
    el.addEventListener("click", async (e) => {
      e.preventDefault();
      clearSession();
      await signOutUser();
      window.location.href = "index.html";
    });
  });
}

export function clearSession() {
  localStorage.removeItem(KEY);
  clearStagingData();
}

function renderStagingBanner() {
  if (!IS_STAGING || document.getElementById("stagingBanner")) return;
  const banner = document.createElement("div");
  banner.id = "stagingBanner";
  banner.className = "staging-banner";
  banner.textContent = "STAGING — previewing changes. Nothing you do here is saved.";
  document.body.insertBefore(banner, document.body.firstChild);
}

// The staff list entry for a Google user: { personId, isAdmin }, or null if
// they aren't on it.
export async function staffEntryFor(user) {
  if (!user || !user.email) return null;
  const snap = await getDoc(doc(db, "staff", user.email.toLowerCase()));
  return snap.exists() ? snap.data() : null;
}

// Call at the top of any page that requires someone to be logged in.
// Redirects to the login page and returns null if no one is logged in.
// Sessions also need a Google sign-in that's on the staff list; if that
// lapses or belongs to someone else, the page goes back to login.
export function requireSession() {
  const id = getSessionPersonId();
  if (!id) {
    window.location.href = "index.html";
    return null;
  }
  renderStagingBanner();
  // Staging still needs a real sign-in (its copy of the data comes from it).
  authChecked.then(async (user) => {
    const entry = user ? await staffEntryFor(user).catch(() => null) : null;
    if (!entry || entry.personId !== id) {
      clearSession();
      await signOutUser();
      window.location.href = "index.html";
      return;
    }
    if (!IS_STAGING) recordActive(user, entry);
  });
  return id;
}

// Usage (Analytics): stamps the time on the person's staff record, at most
// every 15 minutes. Google keeps people signed in, so this is "last active"
// (last opened the app), not just the last time they typed a password.
const ACTIVE_EVERY_MS = 15 * 60 * 1000;
function recordActive(user, entry) {
  const last = Date.parse(entry.lastSeenAt || "") || 0;
  if (Date.now() - last < ACTIVE_EVERY_MS) return;
  updateDoc(doc(db, "staff", user.email.toLowerCase()), { lastSeenAt: new Date().toISOString() })
    .catch((err) => console.warn("Couldn't record activity.", err.code || err));
}

// Call once a person record has loaded, on pages restricted to admins
// (Invoices, Setup, Staff, Analytics). Redirects away and returns
// false if they aren't one.
export function enforceAdmin(person) {
  if (!person || !person.isAdmin) {
    window.location.href = "dashboard.html";
    return false;
  }
  applyAdminNavVisibility(person);
  return true;
}

// Call whenever people or projects load, on every page with the nav. Links
// in the Manage group start hidden (nav.js): Approvals (and the group) shows for admins and
// project managers (data-nav="mgr"), the rest for admins (data-nav="admin").
export function applyAdminNavVisibility(person, projects = []) {
  if (!person) return;
  const admin = !!person.isAdmin;
  const mgr = admin || projects.some((p) => p.pmPersonId === person.id);
  document.querySelectorAll("nav [data-nav]").forEach((el) => {
    el.hidden = !(el.dataset.nav === "admin" ? admin : mgr);
  });
}

// Call once a person record has loaded, on any page with a nav bar, to show
// who's currently logged in.
export function renderNavUserName(person) {
  const el = document.getElementById("navUserName");
  if (!el) return;
  if (!person) { el.textContent = ""; return; }
  el.textContent = person.name;
  // Loaded here (not imported above) since notifications.js uses this file.
  import("./notifications.js").then((m) => m.mountBell(person)).catch((err) => console.warn(err));
  import("./approvals-badge.js").then((m) => m.mountApprovalsBadge(person)).catch((err) => console.warn(err));
  import("./expenses-badge.js").then((m) => m.mountExpensesBadge(person)).catch((err) => console.warn(err));
  if (person.isAdmin) movePayRatesOnce();
}

// The first time an admin opens the app after pay rates became admin-only,
// move them off People and time entries (see movePayRates in db.js).
function movePayRatesOnce() {
  const PAY_MOVED = IS_STAGING ? "pb_staging_pay_moved" : "pb_pay_rates_moved_v1";
  const store = IS_STAGING ? sessionStorage : localStorage;
  if (store.getItem(PAY_MOVED)) return;
  store.setItem(PAY_MOVED, "running");
  import("./db.js")
    .then((m) => m.movePayRates())
    .then(() => store.setItem(PAY_MOVED, "done"))
    .catch((err) => { store.removeItem(PAY_MOVED); console.warn("Couldn't move pay rates.", err); });
}
