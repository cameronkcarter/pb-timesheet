// The last data each page showed, kept in this browser, so the next page
// can show it at once instead of blank space. Each page is a fresh load,
// and Firebase checks the sign-in with Google before it hands over any
// data, which can take a few seconds. The live data replaces this copy as
// soon as it arrives. Cleared on sign-out (see signOutUser).
const DB_NAME = "pb-last-seen";
const STORE = "rows";
let opening = null;

function open() {
  if (typeof indexedDB === "undefined") return Promise.resolve(null);
  if (!opening) {
    opening = new Promise((resolve) => {
      try {
        const req = indexedDB.open(DB_NAME, 1);
        req.onupgradeneeded = () => req.result.createObjectStore(STORE);
        req.onsuccess = () => resolve(req.result);
        req.onerror = req.onblocked = () => resolve(null);
      } catch {
        resolve(null);
      }
    });
  }
  return opening;
}

export async function readLastSeen(key) {
  const db = await open();
  if (!db) return null;
  return new Promise((resolve) => {
    try {
      const req = db.transaction(STORE).objectStore(STORE).get(key);
      req.onsuccess = () => resolve(Array.isArray(req.result) ? req.result : null);
      req.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
}

// Saved right away the first time (the next page may open any moment),
// then at most once a second while live changes keep coming.
const waiting = new Map();
const saved = new Set();
let timer = null;

export function saveLastSeen(key, rows) {
  waiting.set(key, rows);
  if (!saved.has(key)) { saved.add(key); flush(); return; }
  clearTimeout(timer);
  timer = setTimeout(flush, 1000);
}

async function flush() {
  if (!waiting.size) return;
  const items = [...waiting];
  waiting.clear();
  const db = await open();
  if (!db) return;
  try {
    const store = db.transaction(STORE, "readwrite").objectStore(STORE);
    items.forEach(([key, rows]) => {
      try { store.put(rows, key); } catch { /* a row that can't be copied: skip */ }
    });
  } catch (err) {
    console.warn("Couldn't keep a copy of this page's data.", err);
  }
}

if (typeof document !== "undefined") {
  document.addEventListener("visibilitychange", () => { if (document.hidden) flush(); });
}

export async function clearLastSeen() {
  waiting.clear();
  clearTimeout(timer);
  if (typeof indexedDB === "undefined") return;
  const db = await opening;
  db?.close();
  opening = null;
  await new Promise((resolve) => {
    try {
      const req = indexedDB.deleteDatabase(DB_NAME);
      req.onsuccess = req.onerror = req.onblocked = () => resolve();
    } catch {
      resolve();
    }
  });
}
