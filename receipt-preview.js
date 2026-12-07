// Receipt preview: a popup that shows a receipt PDF in the page, with what
// it's for in the header, Open in new tab, Download, and arrows (or the
// left/right keys) to step through the other receipts in the same table.
import { closeOnBackdropClick } from "./util.js";
import { getReceiptBlob, ReceiptError } from "./receipts.js";

const MARKUP = `
<div id="rcptPrevModal" class="modal-overlay" style="display:none;">
  <div class="modal sheet-modal rcpt-prev-modal" role="dialog" aria-modal="true" aria-labelledby="rcptPrevTitle">
    <div class="sheet-head">
      <div class="rcpt-prev-head">
        <h2 id="rcptPrevTitle"></h2>
        <div class="sheet-sub" id="rcptPrevSub"></div>
      </div>
      <div class="rcpt-prev-tools">
        <span class="rcpt-prev-count" id="rcptPrevCount"></span>
        <button type="button" class="icon-btn rcpt-prev-step" id="rcptPrevBack" aria-label="Previous receipt" title="Previous (left arrow)">&#8249;</button>
        <button type="button" class="icon-btn rcpt-prev-step" id="rcptPrevNext" aria-label="Next receipt" title="Next (right arrow)">&#8250;</button>
        <button type="button" class="icon-btn sheet-close" id="rcptPrevClose" aria-label="Close">&times;</button>
      </div>
    </div>
    <div class="rcpt-prev-body">
      <iframe id="rcptPrevFrame" title="Receipt"></iframe>
      <div class="rcpt-prev-msg" id="rcptPrevMsg" hidden></div>
    </div>
    <div class="sheet-foot">
      <button type="button" class="secondary" id="rcptPrevOpen">Open in New Tab</button>
      <button type="button" class="secondary" id="rcptPrevDownload">Download</button>
    </div>
  </div>
</div>`;

let ui = null;

function build() {
  document.body.insertAdjacentHTML("beforeend", MARKUP);
  const $ = (id) => document.getElementById(id);
  ui = { $, modal: $("rcptPrevModal"), items: [], index: 0, url: null, opener: null, token: 0 };
  const close = () => {
    ui.modal.style.display = "none";
    $("rcptPrevFrame").src = "about:blank";
    if (ui.url) URL.revokeObjectURL(ui.url);
    ui.url = null;
    ui.opener?.focus?.();
  };
  $("rcptPrevClose").addEventListener("click", close);
  closeOnBackdropClick(ui.modal, close);
  const step = (d) => {
    if (ui.items.length < 2) return;
    show((ui.index + d + ui.items.length) % ui.items.length);
  };
  $("rcptPrevBack").addEventListener("click", () => step(-1));
  $("rcptPrevNext").addEventListener("click", () => step(1));
  ui.modal.addEventListener("keydown", (e) => {
    if (e.key === "Escape") { e.preventDefault(); close(); }
    if (e.key === "ArrowLeft") { e.preventDefault(); step(-1); }
    if (e.key === "ArrowRight") { e.preventDefault(); step(1); }
  });
  $("rcptPrevOpen").addEventListener("click", () => { if (ui.url) window.open(ui.url, "_blank"); });
  $("rcptPrevDownload").addEventListener("click", () => {
    if (!ui.url) return;
    const a = document.createElement("a");
    a.href = ui.url;
    a.download = ui.items[ui.index].fileName.replace(/[\\/:*?"<>|]+/g, "-");
    document.body.append(a);
    a.click();
    a.remove();
  });
}

async function show(i) {
  const { $ } = ui;
  ui.index = i;
  const it = ui.items[i];
  const token = ++ui.token;
  $("rcptPrevTitle").textContent = it.title;
  $("rcptPrevSub").textContent = it.sub || "";
  $("rcptPrevCount").textContent = ui.items.length > 1 ? `${i + 1} of ${ui.items.length}` : "";
  $("rcptPrevBack").hidden = $("rcptPrevNext").hidden = ui.items.length < 2;
  const frame = $("rcptPrevFrame");
  frame.title = it.title || "Receipt";
  const msg = $("rcptPrevMsg");
  msg.hidden = true;
  frame.hidden = false;
  frame.src = "about:blank";
  if (ui.url) URL.revokeObjectURL(ui.url);
  ui.url = null;
  $("rcptPrevOpen").disabled = $("rcptPrevDownload").disabled = true;
  try {
    const blob = it.blob || await getReceiptBlob(it.receipt.path);
    if (token !== ui.token) return;   // stepped on while it loaded
    ui.url = URL.createObjectURL(blob);
    frame.src = ui.url;
    $("rcptPrevOpen").disabled = $("rcptPrevDownload").disabled = false;
  } catch (err) {
    if (token !== ui.token) return;
    frame.hidden = true;
    msg.textContent = err instanceof ReceiptError ? err.message : "Couldn't load the receipt. Check your connection and try again.";
    msg.hidden = false;
  }
}

// items: [{ receipt or blob, title, sub, fileName }]; index: the one to show first.
export function openReceiptPreview(items, index = 0) {
  if (!ui) build();
  ui.items = items;
  ui.opener = document.activeElement;
  ui.modal.style.display = "flex";
  show(index);
  ui.$("rcptPrevClose").focus();
}


// One ready-made PDF (the receipts PDFs), in the same popup as the invoice
// PDF: the PDF filling the page, with Download and Close.
export function openPdfPreview({ title, sub = "", blob, fileName }) {
  const url = URL.createObjectURL(blob);
  const opener = document.activeElement;
  const overlay = document.createElement("div");
  overlay.className = "pdf-preview";
  overlay.innerHTML = `<div class="pdf-preview-box" role="dialog" aria-modal="true">
      <div class="pdf-preview-head">
        <strong></strong><span></span>
        <button type="button" class="secondary small" data-pdf="download">Download</button>
        <button type="button" class="small" data-pdf="close">Close</button>
      </div>
      <iframe></iframe>
    </div>`;
  overlay.querySelector(".pdf-preview-box").setAttribute("aria-label", title);
  overlay.querySelector("strong").textContent = title;
  overlay.querySelector(".pdf-preview-head span").textContent = sub;
  const frame = overlay.querySelector("iframe");
  frame.title = title;
  frame.src = url;
  const close = () => {
    overlay.remove();
    URL.revokeObjectURL(url);
    document.removeEventListener("keydown", onKey);
    opener?.focus?.();
  };
  const onKey = (e) => { if (e.key === "Escape") close(); };
  overlay.addEventListener("click", (e) => {
    const action = e.target.closest("[data-pdf]")?.dataset.pdf;
    if (action === "download") {
      const a = document.createElement("a");
      a.href = url;
      a.download = fileName.replace(/[\\/:*?"<>|]+/g, "-");
      document.body.append(a);
      a.click();
      a.remove();
    }
    if (action === "close" || e.target === overlay) close();
  });
  document.addEventListener("keydown", onKey);
  document.body.appendChild(overlay);
  overlay.querySelector('[data-pdf="download"]').focus();
}
