// Pay rates move off People and entries; amounts stay the same; staff see only their own.
export default async ({ data, ok, sleep }) => {
  await sleep(400);
  const R = await import(process.env.COPY + "/rates.js");
  const D = await import(process.env.COPY + "/db.js");
  const fx = JSON.parse((await import("node:fs")).readFileSync(new URL("../fixtures/fixture_pay.json", import.meta.url), "utf8"));
  const before = { projects: fx.projects, people: fx.people };
  const people = data("people"), entries = data("timeEntries"), pay = data("payRates"), locks = data("payLocks");
  ok(people.every((p) => !("rate" in p) && (p.rateHistory || []).every((h) => !("rate" in h))), "no pay rate on People");
  ok(entries.every((e) => !("rate" in e)), "no pay rate on entries");
  ok(pay.length === people.length, `a pay record for everyone (${pay.length}/${people.length})`);
  const pat = people.find((p) => p.id === "p_pm");
  ok(pat.billRate === 60, "missing bill rate filled with the pay rate " + pat.billRate);
  const merged = D.mergePay(people, pay, locks);
  const after = { projects: data("projects"), people: merged };
  for (const e of fx.timeEntries) {
    const now = entries.find((x) => x.id === e.id);
    ok(R.payRateOf(now, after) === R.payRateOf(e, before), `${e.id} pay same (${R.payRateOf(e, before)} -> ${R.payRateOf(now, after)})`);
    ok(R.billRateOf(now, after) === R.billRateOf(e, before), `${e.id} bill same (${R.billRateOf(e, before)} -> ${R.billRateOf(now, after)})`);
  }
  // Staff (not admin) see their own pay only, and bill rates still work.
  const asAlly = D.mergePay(people, pay.filter((p) => p.personId === "p_staff"), []);
  ok(asAlly.find((p) => p.id === "p_staff").rate === 30, "Ana sees her own rate");
  ok(asAlly.find((p) => p.id === "p_pm").rate === undefined, "Ana can't see Casey's");
  const allyCtx = { projects: data("projects"), people: asAlly };
  const old = entries.find((x) => x.id === "e_old");
  ok(R.billRateOf(old, allyCtx) === 35, "old invoiced hour still bills at 35 for staff " + R.billRateOf(old, allyCtx));
  const ec = entries.find((x) => x.id === "e_pat");
  ok(R.billRateOf(ec, allyCtx) === 55, "Casey's Nov hour bills at 55 for staff too " + R.billRateOf(ec, allyCtx));
  // Running it again does nothing.
  ok((await D.movePayRates()) === 0, "second run changes nothing");
};
