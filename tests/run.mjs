// One page load plus one test in jsdom, with Firebase swapped for stubs that
// read a fixture. Run every test with: node tests/run-all.mjs
// usage: node run.mjs <copy> <page.html[?query]> <me> <test.mjs> [fixture.json]
import { JSDOM } from "jsdom";
import fs from "fs";
import path from "path";
import { pathToFileURL } from "url";
const [copy, pageArg, me, testFile, fixFile = new URL("./fixtures/fixture.json", import.meta.url).pathname] = process.argv.slice(2);
const [page, query = ""] = pageArg.split("?");
let html = fs.readFileSync(path.join(copy, page), "utf8");
const mod = (html.match(/<script type="module" src="([^"]+)"/) || [])[1];
html = html.replace(/<script[^>]*src="[^"]*"[^>]*><\/script>/g, "");
const errors = [];
const dom = new JSDOM(html, { url: `https://x.github.io/${process.env.LIVE ? "pb-timesheet" : "pb-timesheet-staging"}/${page}${query ? "?" + query : ""}`, pretendToBeVisual: true });
const w = dom.window;
w.HTMLElement.prototype.scrollIntoView = function () {};
w.HTMLElement.prototype.showPopover = function () {}; w.HTMLElement.prototype.hidePopover = function () {};
w.HTMLDialogElement && (w.HTMLDialogElement.prototype.showModal = function () { this.open = true; }, w.HTMLDialogElement.prototype.close = function () { this.open = false; });
w.matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {}, addListener() {} });
w.ResizeObserver = class { observe() {} unobserve() {} disconnect() {} };
w.IntersectionObserver = class { observe() {} unobserve() {} disconnect() {} };
w.scrollTo = () => {};
w.URL.createObjectURL = () => "blob:x"; w.URL.revokeObjectURL = () => {};
for (const k of Object.getOwnPropertyNames(w)) { if (!(k in globalThis)) { try { globalThis[k] = w[k]; } catch {} } }
Object.assign(globalThis, { window: w, document: w.document, location: w.location, sessionStorage: w.sessionStorage, localStorage: w.localStorage, HTMLElement: w.HTMLElement, Element: w.Element, Node: w.Node, Event: w.Event, KeyboardEvent: w.KeyboardEvent, MouseEvent: w.MouseEvent, CustomEvent: w.CustomEvent, getComputedStyle: w.getComputedStyle, requestAnimationFrame: (f) => setTimeout(f, 0), cancelAnimationFrame: clearTimeout, FocusEvent: w.FocusEvent, InputEvent: w.InputEvent });
try { Object.defineProperty(globalThis, "navigator", { value: w.navigator, configurable: true }); } catch {}
globalThis.__FIX = JSON.parse(fs.readFileSync(fixFile, "utf8"));
globalThis.__ME = me;
w.localStorage.setItem("pb_session_person_id", me);
const origErr = console.error;
console.error = (...a) => { errors.push(a.map(String).join(" ")); origErr(...a); };
w.addEventListener("error", (e) => errors.push("window error: " + (e.error?.stack || e.message)));
process.on("unhandledRejection", (e) => errors.push("unhandled: " + (e?.stack || e)));
const sleep = (ms = 50) => new Promise((r) => setTimeout(r, ms));
const $ = (s) => w.document.querySelector(s);
const $$ = (s) => [...w.document.querySelectorAll(s)];
const click = async (el) => { if (typeof el === "string") { const s = el; el = $(s); if (!el) throw new Error("no el " + s); } el.dispatchEvent(new w.MouseEvent("click", { bubbles: true })); await sleep(); };
const type = async (el, v) => { if (typeof el === "string") el = $(el); el.value = v; el.dispatchEvent(new w.Event("input", { bubbles: true })); el.dispatchEvent(new w.Event("change", { bubbles: true })); await sleep(); };
const data = (name) => JSON.parse(w.sessionStorage.getItem(`pb_staging_data_${name}`) || "[]");
const toasts = () => $$(".toast, #toast, [role=status]").map((t) => t.textContent.trim()).filter(Boolean);
const dialogBtn = async (text) => { const b = $$(".dialog button, dialog button, .modal button, button").find((x) => x.textContent.trim() === text && x.offsetParent !== undefined); if (!b) throw new Error("no dialog button " + text + " in " + $$("button").map(b=>b.textContent.trim()).filter(Boolean).slice(-8).join("|")); await click(b); };
const ok = (c, m) => { if (!c) { errors.push("FAIL: " + m); console.log("  FAIL", m); } else console.log("  ok", m); };
await import(pathToFileURL(path.join(copy, mod)).href);
await sleep(400);
const t = await import(pathToFileURL(path.resolve(testFile)).href);
try { await t.default({ w, document: w.document, $, $$, click, type, sleep, data, toasts, dialogBtn, ok }); }
catch (e) { errors.push("test threw: " + (e.stack || e)); }
await sleep(100);
const real = errors.filter((e) => !/Staging: couldn't copy|Not implemented/.test(e));
console.log(real.length ? "ERRORS:\n" + real.join("\n") : "PASS");
process.exit(real.length ? 1 : 0);
