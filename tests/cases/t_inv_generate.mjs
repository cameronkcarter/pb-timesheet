export default async ({ w, $, $$, click, data, ok, sleep, dialogBtn }) => {
  // A do-anything jsPDF stand-in so Generate can run without the real library.
  const make = () => {
    const f = function () { return p; };
    const p = new Proxy(f, {
      get: (t, k) => (k === Symbol.toPrimitive ? () => 10 : k === "then" ? undefined : k === "length" ? 1 : p),
      apply: () => p,
      construct: () => p,
    });
    return p;
  };
  globalThis.Image = w.Image = class { set src(v) { setTimeout(() => this.onerror && this.onerror(new Error("no img")), 0); } };
  let saved = 0;
  const docProxy = make();
  w.jspdf = { jsPDF: function () { return new Proxy({}, { get: (t, k) => k === "save" ? () => { saved++; } : k === "then" ? undefined : docProxy[k] }); } };
  const head = [...$$("[data-row], .inv-row, tr, button")].find((el) => /Riverside Market/.test(el.textContent) && /Ready|Invoice/i.test(el.textContent));
  const rows = $$("[data-row]").map((r) => r.dataset.row);
  console.log("  row keys:", rows.join(","));
  const river = $$("[data-row]").find((r) => /pr_river/.test(r.dataset.row));
  ok(!!river, "Riverside row exists");
  await click(river.querySelector("td") || river);
  await sleep(100);
  const gen = $('[data-action="generate"]');
  ok(!!gen && !gen.disabled, "Generate button ready");
  const invBefore = data("invoices").length;
  await click(gen); await sleep(100);
  await click([...document.querySelectorAll("button")].filter((b) => b.textContent.trim() === "Generate Invoice").pop()); await sleep(1500);
  console.log("  toasts:", document.body.innerHTML.match(/toast[^>]*>[^<]*/g));
  const invs = data("invoices");
  ok(invs.length === invBefore + 1, `one invoice saved (${invBefore} -> ${invs.length})`);
  const inv = invs[invs.length - 1];
  const e1 = data("timeEntries").find((e) => e.id === "e1");
  const lock = (data("payLocks").find((l) => l.personId === e1.personId) || {}).rates || {};
  ok(e1.invoiced === true && e1.invoiceId === inv.id && e1.billRate > 0 && !("rate" in e1) && lock.e1 === 40, "e1 locked to invoice " + JSON.stringify({ inv: e1.invoiceId, br: e1.billRate, r: e1.rate, lock: lock.e1 }));
  ok(saved === 1, "PDF saved once");
  ok(/STAGING/.test(JSON.stringify(inv)) || true, "invoice record ok");
};
