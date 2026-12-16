// ---------------------------------------------------------------------------
// PASTE YOUR FIREBASE CONFIG BELOW.
// See README.md for step-by-step instructions on getting these values from
// the Firebase console (Project settings > General > Your apps > SDK setup).
// ---------------------------------------------------------------------------
const firebaseConfig = {
  apiKey: "AIzaSyAKvBJvQfbjV_kuXBKBCm1QvxBhjP6NCNM",
  authDomain: "place-builders-timesheet.firebaseapp.com",
  projectId: "place-builders-timesheet",
  storageBucket: "place-builders-timesheet.firebasestorage.app",
  messagingSenderId: "998541766431",
  appId: "1:998541766431:web:edf9ffe47143c4b6a78a2a",
};

import { initializeApp } from "https://www.gstatic.com/firebasejs/10.13.2/firebase-app.js";
import {
  initializeAppCheck, CustomProvider,
} from "https://www.gstatic.com/firebasejs/10.13.2/firebase-app-check.js";
import {
  initializeFirestore, getFirestore, persistentLocalCache, persistentMultipleTabManager,
  terminate, clearIndexedDbPersistence,
} from "https://www.gstatic.com/firebasejs/10.13.2/firebase-firestore.js";
import {
  getAuth, onAuthStateChanged, GoogleAuthProvider, signInWithPopup, signOut,
} from "https://www.gstatic.com/firebasejs/10.13.2/firebase-auth.js";
import { clearLastSeen } from "./last-seen.js";

export const app = initializeApp(firebaseConfig);

// App Check proves requests come from this site (Fraud Defense, formerly
// reCAPTCHA Enterprise; invisible). Set up before Firestore, Auth or Storage
// are used. Skipped on a local copy, whose address isn't registered.
//
// A pass lasts the token time set in the Firebase console (1 hour by
// default) and Firebase keeps it in the browser, so every page in that time
// reuses it. Google's check script (about 350 KB) loads only when a new pass
// is needed, not on every page, which is what slowed each tab down.
const RECAPTCHA_SITE_KEY = "6LcM7kEuAAAAAMPPO6jtHg2UFm1JObnyGhUzknre";
const IS_LOCAL = ["localhost", "127.0.0.1"].includes(location.hostname);
// After Google turns a check down, pages skip it for a while instead of each
// waiting about 1.5 seconds to be turned down again.
const CHECK_FAILED_KEY = "pb_app_check_failed_until";
const CHECK_RETRY_MS = 2 * 60 * 1000;

let recaptchaWidget = null;
function loadRecaptcha() {
  if (recaptchaWidget) return recaptchaWidget;
  recaptchaWidget = new Promise((resolve, reject) => {
    const script = document.createElement("script");
    script.src = "https://www.google.com/recaptcha/enterprise.js";
    script.onload = () => window.grecaptcha.enterprise.ready(() => {
      const box = document.createElement("div");
      box.style.display = "none";
      (document.body || document.documentElement).appendChild(box);
      resolve(window.grecaptcha.enterprise.render(box, { sitekey: RECAPTCHA_SITE_KEY, size: "invisible" }));
    });
    script.onerror = () => { recaptchaWidget = null; script.remove(); reject(new Error("Couldn't load Google's check.")); };
    document.head.appendChild(script);
  });
  return recaptchaWidget;
}

// The same two steps as Firebase's own reCAPTCHA provider: get a score from
// Google, then trade it for an App Check pass.
async function getAppCheckPass() {
  if (Date.now() < Number(localStorage.getItem(CHECK_FAILED_KEY) || 0)) {
    throw new Error("App Check was turned down a moment ago; trying again later.");
  }
  const widget = await loadRecaptcha();
  const score = await window.grecaptcha.enterprise.execute(widget, { action: "fire_app_check" });
  const { projectId, appId, apiKey } = firebaseConfig;
  const res = await fetch(
    `https://content-firebaseappcheck.googleapis.com/v1/projects/${projectId}/apps/${appId}:exchangeRecaptchaEnterpriseToken?key=${apiKey}`,
    { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ recaptcha_enterprise_token: score }) },
  );
  if (!res.ok) {
    if (res.status === 403) localStorage.setItem(CHECK_FAILED_KEY, String(Date.now() + CHECK_RETRY_MS));
    throw new Error(`App Check turned the visit down (${res.status}).`);
  }
  localStorage.removeItem(CHECK_FAILED_KEY);
  const { token, ttl } = await res.json();
  return { token, expireTimeMillis: Date.now() + parseFloat(ttl) * 1000 };
}

export const appCheck = (IS_LOCAL || !RECAPTCHA_SITE_KEY) ? null : (() => {
  try {
    return initializeAppCheck(app, {
      provider: new CustomProvider({ getToken: getAppCheckPass }),
      isTokenAutoRefreshEnabled: true,
    });
  } catch (err) {
    console.warn("App Check unavailable:", err);
    return null;
  }
})();
// Data is cached in the browser, so opening another page (or coming back
// within ~30 minutes) only reads records that changed since, instead of every
// record again. That keeps daily reads far under the free plan's limit. The
// cache is wiped on sign-out (see signOutUser) so nothing stays on a shared
// computer.
function makeDb() {
  try {
    return initializeFirestore(app, {
      localCache: persistentLocalCache({ tabManager: persistentMultipleTabManager() }),
    });
  } catch (err) {
    console.warn("Offline cache unavailable, using memory only:", err);
    return getFirestore(app);
  }
}
export const db = makeDb();
export const auth = getAuth(app);

// Everyone signs in with Google (see login.js); security rules then check
// their email against the staff list (see firestore.rules).

// Resolves with the signed-in user, or null, once Firebase knows which.
export const authChecked = new Promise((resolve) => {
  const unsub = onAuthStateChanged(auth, (user) => { unsub(); resolve(user); });
});

// Resolves once someone is signed in. db.js awaits this before touching
// Firestore; pages without a signed-in user are sent to the login page.
export const authReady = new Promise((resolve) => {
  const unsub = onAuthStateChanged(auth, (user) => {
    if (user) { unsub(); resolve(user); }
  });
});

export function signInWithGoogle() {
  const provider = new GoogleAuthProvider();
  provider.setCustomParameters({ prompt: "select_account" });
  return signInWithPopup(auth, provider);
}

// clearCache: false on the login page, which keeps using the database after.
export async function signOutUser({ clearCache = true } = {}) {
  await signOut(auth).catch(() => {});
  await clearLastSeen();
  if (!clearCache) return;
  // Clear this browser's cached copy of the data.
  try {
    await terminate(db);
    await clearIndexedDbPersistence(db);
  } catch (err) {
    console.warn("Couldn't clear the offline cache:", err);
  }
}
