// Runs every test: each page loads for an admin, a PM and a staff member, then
// the behavior tests in cases.txt, then the live-site query checks.
// Firebase is swapped for stubs that read tests/fixtures; nothing touches
// Firestore. Exits non-zero on any failure, which stops the deploy.
//   cd tests && npm ci && node run-all.mjs
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const site = path.resolve(here, "..");
const SDK = "https://www.gstatic.com/firebasejs/10.13.2/firebase-";

// A copy of the site with Firebase imports pointed at the stubs.
function makeCopy(stubDirs) {
  const dest = fs.mkdtempSync(path.join(os.tmpdir(), "pb-test-"));
  for (const f of fs.readdirSync(site)) {
    if (/\.(js|html|css)$/.test(f)) fs.copyFileSync(path.join(site, f), path.join(dest, f));
  }
  for (const dir of stubDirs) {
    for (const f of fs.readdirSync(dir)) fs.copyFileSync(path.join(dir, f), path.join(dest, f));
  }
  for (const f of fs.readdirSync(dest).filter((x) => x.endsWith(".js"))) {
    const p = path.join(dest, f);
    const s = fs.readFileSync(p, "utf8");
    const t = s.replaceAll(SDK + "firestore.js", "./firestore.js").replaceAll(SDK + "app.js", "./app.js")
      .replaceAll(SDK + "auth.js", "./auth.js").replaceAll(SDK + "storage.js", "./storage.js").replaceAll(SDK + "app-check.js", "./app-check.js");
    if (t !== s) fs.writeFileSync(p, t);
  }
  // The PDF libraries (jsPDF, pdf-lib), so invoice PDFs are really built.
  fs.symlinkSync(path.join(site, "vendor"), path.join(dest, "vendor"));
  fs.writeFileSync(path.join(dest, "package.json"), '{"type":"module"}');
  return dest;
}

const results = [];
function run(label, copy, page, me, test, fixture, env = {}) {
  const args = [path.join(here, "run.mjs"), copy, page, me, path.join(here, "cases", test + ".mjs")];
  if (fixture) args.push(path.join(here, "fixtures", fixture));
  const r = spawnSync(process.execPath, args, {
    env: { ...process.env, COPY: copy, ...env, NODE_PATH: path.join(here, "node_modules") },
    encoding: "utf8", timeout: 60000,
  });
  const out = (r.stdout || "") + (r.stderr || "");
  const pass = r.status === 0 && /PASS\s*$/.test(r.stdout || "");
  results.push({ label, pass, out });
  console.log(`${pass ? "PASS" : "FAIL"} ${label}`);
  if (!pass) console.log(out.split("\n").filter((l) => /FAIL|ERRORS|Error|threw/.test(l)).slice(0, 15).join("\n"));
}

const staging = makeCopy([path.join(here, "stubs")]);
const pages = ["index.html", "dashboard.html", "timesheet.html", "projects.html", "approvals.html",
  "invoice.html", "staff.html", "pursuits.html", "expenses.html", "analytics.html"];
for (const page of pages) {
  for (const me of ["p_admin", "p_pm", "p_staff"]) run(`${page} as ${me}`, staging, page, me, "t_load");
}
for (const line of fs.readFileSync(path.join(here, "cases.txt"), "utf8").split("\n")) {
  if (!line.trim() || line.startsWith("#")) continue;
  const [test, page, me, fixture] = line.trim().split(/\s+/);
  run(`${test} on ${page} as ${me}`, staging, page, me, test, fixture);
}
const live = makeCopy([path.join(here, "stubs"), path.join(here, "stubs-live")]);
for (const page of ["timesheet.html", "dashboard.html", "expenses.html"]) {
  run(`live queries on ${page}`, live, page, "p_admin", "t_live_queries", null, { LIVE: "1" });
}

const failed = results.filter((r) => !r.pass);
console.log(`\n${results.length - failed.length} of ${results.length} passed`);
process.exit(failed.length ? 1 : 0);
