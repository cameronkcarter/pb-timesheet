// Receipts: one PDF per expense. Photos (JPG, PNG, and iPhone HEIC photos)
// become a PDF in the browser before they're saved, so every stored receipt
// is a PDF.
//
// Where files live: receipts/{projectId}/{ownerPersonId}/{expenseId}-{uploadId}.pdf
// (owner = whoever added the expense). A file never changes once saved:
// replacing one saves a new file, points the expense at it, then deletes the
// old one. The expense keeps { path, fileName, pages, size, uploadedAt,
// uploadedByPersonId } in its receipt field.
//
// Staging keeps receipts in this browser (IndexedDB), like the rest of its
// data, so nothing is uploaded. The live site uses Firebase Storage, read
// through the signed-in SDK (no public links).
//
// Staff > Features → "Receipt uploads" turns this on (settings "app" →
// features.receiptUploads). Off, the popup keeps the "I saved the receipt"
// box. Staging has it on unless it's switched off there.
import { IS_STAGING } from "./session.js";

// pdf-lib 1.17.1 (MIT), kept in the repo so receipts don't depend on a CDN.
const PDF_LIB = "./vendor/pdf-lib-1.17.1.esm.min.js";
// heic2any 0.0.4 (MIT), for iPhone photos in browsers that can't read
// them (Safari can). Loaded only when one is picked.
const HEIC2ANY = "./vendor/heic2any-0.0.4.min.js";
const STORAGE_SDK = "https://www.gstatic.com/firebasejs/10.13.2/firebase-storage.js";

export const MAX_BYTES = 5 * 1024 * 1024;
export const MAX_PAGES = 10;
const PHOTO_EDGE = 2000;      // px on the long side
const PHOTO_QUALITY = 0.75;   // JPEG

export const receiptsOn = (settings = {}) => {
  const on = settings.features?.receiptUploads;
  return on === undefined ? IS_STAGING : on === true;
};

let pdfLib = null;
export function loadPdfLib() {
  pdfLib = pdfLib || import(PDF_LIB);
  return pdfLib;
}

// A receipt problem the person can fix; its message is shown as is.
export class ReceiptError extends Error {}
export const ALLOWED = "PDF, JPG, PNG or iPhone (HEIC) photos";
// For file pickers.
export const ACCEPT = "application/pdf,image/jpeg,image/png,image/heic,image/heif,.pdf,.jpg,.jpeg,.png,.heic,.heif";

const isPdf = (f) => f.type === "application/pdf" || /\.pdf$/i.test(f.name);
const isPhoto = (f) => ["image/jpeg", "image/png"].includes(f.type) || /\.(jpe?g|png)$/i.test(f.name);
const isHeic = (f) => /image\/hei[cf]/.test(f.type) || /\.hei[cf]$/i.test(f.name);

let heicLib = null;
function loadHeic2any() {
  heicLib = heicLib || new Promise((resolve, reject) => {
    if (window.heic2any) return resolve(window.heic2any);
    const script = document.createElement("script");
    script.src = HEIC2ANY;
    script.onload = () => (window.heic2any ? resolve(window.heic2any) : reject(new Error("heic2any missing")));
    script.onerror = () => reject(new Error("heic2any didn't load"));
    document.head.append(script);
  });
  heicLib.catch(() => { heicLib = null; });
  return heicLib;
}

// A photo the browser can draw. iPhone photos are read by the browser where
// it can (Safari), else turned into a JPG first.
async function readPhoto(file) {
  const bitmap = await createImageBitmap(file).catch(() => null);
  if (bitmap || !isHeic(file)) return bitmap;
  try {
    const heic2any = await loadHeic2any();
    let jpg = await heic2any({ blob: file, toType: "image/jpeg", quality: 0.9 });
    if (Array.isArray(jpg)) jpg = jpg[0];
    return await createImageBitmap(jpg);
  } catch (err) {
    console.warn("Couldn't convert the iPhone photo.", err);
    return null;
  }
}

// A photo shrunk to PHOTO_EDGE as JPEG bytes, with its size.
async function shrinkPhoto(file) {
  const bitmap = await readPhoto(file);
  if (!bitmap) throw new ReceiptError(`Couldn't read ${file.name}. Receipts can be ${ALLOWED}.`);
  const scale = Math.min(1, PHOTO_EDGE / Math.max(bitmap.width, bitmap.height));
  const w = Math.round(bitmap.width * scale);
  const h = Math.round(bitmap.height * scale);
  const canvas = document.createElement("canvas");
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext("2d");
  ctx.fillStyle = "#fff";   // PNGs with see-through parts
  ctx.fillRect(0, 0, w, h);
  ctx.drawImage(bitmap, 0, 0, w, h);
  bitmap.close?.();
  const blob = await new Promise((resolve) => canvas.toBlob(resolve, "image/jpeg", PHOTO_QUALITY));
  return { bytes: new Uint8Array(await blob.arrayBuffer()), w, h };
}

// Files picked or dropped → { blob, fileName, pages, size, files, fileNames }: one PDF, photos
// one per page, PDFs' pages in order. Throws ReceiptError for anything the
// person needs to fix.
export async function buildReceipt(files) {
  files = [...files];
  if (!files.length) throw new ReceiptError("Pick a receipt.");
  const bad = files.find((f) => !isPdf(f) && !isPhoto(f) && !isHeic(f));
  if (bad) throw new ReceiptError(`${bad.name} can't be a receipt. Receipts can be ${ALLOWED}.`);

  const { PDFDocument } = await loadPdfLib().catch(() => {
    throw new ReceiptError("Couldn't load the PDF tools. Check your connection and try again.");
  });
  let blob;
  let pages;
  if (files.length === 1 && isPdf(files[0])) {
    // A single PDF is kept as it is.
    const bytes = new Uint8Array(await files[0].arrayBuffer());
    const doc = await PDFDocument.load(bytes, { ignoreEncryption: true }).catch(() => null);
    if (!doc) throw new ReceiptError(`Couldn't open ${files[0].name}. Is it a PDF?`);
    pages = doc.getPageCount();
    blob = new Blob([bytes], { type: "application/pdf" });
  } else {
    const out = await PDFDocument.create();
    for (const f of files) {
      if (isPdf(f)) {
        const src = await PDFDocument.load(new Uint8Array(await f.arrayBuffer()), { ignoreEncryption: true }).catch(() => null);
        if (!src) throw new ReceiptError(`Couldn't open ${f.name}. Is it a PDF?`);
        const copied = await out.copyPages(src, src.getPageIndices());
        copied.forEach((p) => out.addPage(p));
      } else {
        const { bytes, w, h } = await shrinkPhoto(f);
        const img = await out.embedJpg(bytes);
        // 72 points an inch; a 2000 px photo prints at about 10 inches.
        const s = Math.min(1, 792 / Math.max(w, h)) || 1;
        const page = out.addPage([w * s, h * s]);
        page.drawImage(img, { x: 0, y: 0, width: w * s, height: h * s });
      }
      if (out.getPageCount() > MAX_PAGES) break;
    }
    pages = out.getPageCount();
    if (pages <= MAX_PAGES) blob = new Blob([await out.save()], { type: "application/pdf" });
  }
  if (pages > MAX_PAGES) throw new ReceiptError(`A receipt can have ${MAX_PAGES} pages at most.`);
  if (blob.size > MAX_BYTES) throw new ReceiptError(`That's ${(blob.size / 1048576).toFixed(1)} MB. A receipt can be 5 MB at most.`);
  const base = files[0].name.replace(/\.[^.]+$/, "") || "Receipt";
  return { blob, fileName: `${base}.pdf`, pages, size: blob.size, files: files.length, fileNames: files.map((f) => f.name) };
}

// ---------- Where the files are kept ----------

// Staging: one IndexedDB store, path → Blob.
const idb = (() => {
  let opening = null;
  const open = () => (opening = opening || new Promise((resolve, reject) => {
    const req = indexedDB.open("pb_staging_receipts", 1);
    req.onupgradeneeded = () => req.result.createObjectStore("files");
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  }));
  const run = async (mode, fn) => {
    const db = await open();
    return new Promise((resolve, reject) => {
      const tx = db.transaction("files", mode);
      const req = fn(tx.objectStore("files"));
      tx.oncomplete = () => resolve(req?.result);
      tx.onerror = () => reject(tx.error);
    });
  };
  return {
    put: (path, blob) => run("readwrite", (s) => s.put(blob, path)),
    get: (path) => run("readonly", (s) => s.get(path)),
    remove: (path) => run("readwrite", (s) => s.delete(path)),
  };
})();

// Live: Firebase Storage, through the SDK so every read goes through the rules.
let storage = null;
async function live() {
  if (!storage) {
    storage = (async () => {
      const [{ app, authReady }, sdk] = await Promise.all([import("./firebase-config.js"), import(STORAGE_SDK)]);
      await authReady;
      return { sdk, bucket: sdk.getStorage(app) };
    })();
  }
  return storage;
}

async function putFile(path, blob) {
  if (IS_STAGING) return idb.put(path, blob);
  const { sdk, bucket } = await live();
  // Names never repeat and files never change, so browsers can keep a copy.
  await sdk.uploadBytes(sdk.ref(bucket, path), blob, { contentType: "application/pdf", cacheControl: "private, max-age=31536000" });
}

export async function getReceiptBlob(path) {
  if (IS_STAGING) {
    // Receipts added on staging stay in this browser; ones added on the live
    // site are read from live storage (reading only).
    const blob = await idb.get(path);
    if (blob) return blob;
    try {
      const { sdk, bucket } = await live();
      return await sdk.getBlob(sdk.ref(bucket, path));
    } catch (err) {
      console.warn(err);
      throw new ReceiptError("This receipt isn't in this browser. Staging keeps receipts on the computer they were added on.");
    }
  }
  const { sdk, bucket } = await live();
  return sdk.getBlob(sdk.ref(bucket, path));
}

// Deleting never throws: a leftover file shouldn't undo the change it follows.
export async function deleteReceiptFile(path) {
  if (!path) return;
  try {
    if (IS_STAGING) await idb.remove(path);
    else {
      const { sdk, bucket } = await live();
      await sdk.deleteObject(sdk.ref(bucket, path));
    }
  } catch (err) {
    console.warn("Couldn't delete an old receipt file.", err);
  }
}

const uploadId = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 6);

// Saves a built receipt for an expense and returns the expense's receipt field.
export async function saveReceiptFile(expense, built, byPersonId) {
  const owner = expense.createdByPersonId || expense.personId || byPersonId;
  const path = `receipts/${expense.projectId}/${owner}/${expense.id}-${uploadId()}.pdf`;
  await putFile(path, built.blob);
  return {
    path, fileName: built.fileName, pages: built.pages, size: built.size, files: built.files || 1,
    fileNames: (built.fileNames || [built.fileName]).slice(0, 30).map((n) => String(n).slice(0, 120)),
    uploadedAt: new Date().toISOString(), uploadedByPersonId: byPersonId,
  };
}

// How many files make up a receipt. Older receipts didn't keep a count, so
// they go by their pages.
export const receiptCount = (r) => Number(r?.files) || Number(r?.pages) || 1;
// The names of the files it was made from (older receipts: the one name).
export const receiptNames = (r) => (Array.isArray(r?.fileNames) && r.fileNames.length ? r.fileNames : [r?.fileName || "Receipt"]);

// Opens a receipt in a new tab. The tab is opened first, so pop-up blockers
// let it through, then pointed at the file.
export async function openReceipt(receipt) {
  const tab = window.open("", "_blank");
  try {
    const blob = await getReceiptBlob(receipt.path);
    const url = URL.createObjectURL(blob);
    if (tab) tab.location.href = url;
    else window.open(url, "_blank");
    setTimeout(() => URL.revokeObjectURL(url), 60000);
  } catch (err) {
    tab?.close();
    throw err;
  }
}
