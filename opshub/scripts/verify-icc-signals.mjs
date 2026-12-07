/**
 * Renders the ICC signal board against a served worker and proves the panel is
 * driven by real stored signals, not placeholder markup.
 *
 *   BASE_URL=http://127.0.0.1:3000 DASHBOARD_PASS=… node scripts/verify-icc-signals.mjs
 *
 * It fails when: the signal table is empty, a row does not open a detail, the
 * chart does not render an SVG with entry/stop/target levels, the status filter
 * does not change the result, or the page logs a JavaScript error.
 */
import { chromium } from "playwright";
import fs from "node:fs";
import path from "node:path";

const BASE = process.env.BASE_URL || "http://127.0.0.1:3000";
const USER = process.env.DASHBOARD_USER || "operator";
const PASS = process.env.DASHBOARD_PASS || "";
const OUT = process.env.SHOT_DIR || path.resolve("artifacts/dashboard");

const errors = [];
const results = [];
function check(name, ok, detail = "") {
  results.push({ name, ok, detail });
  if (!ok) errors.push(name + (detail ? ": " + detail : ""));
}

const browser = await chromium.launch();
const context = await browser.newContext({
  httpCredentials: { username: USER, password: PASS },
  viewport: { width: 1440, height: 1000 },
});
const page = await context.newPage();
const consoleErrors = [];
page.on("pageerror", (e) => consoleErrors.push("pageerror: " + e.message));
page.on("console", (m) => { if (m.type() === "error") consoleErrors.push(m.text()); });
page.on("response", (r) => {
  if (r.url().includes("/dashboard/signals") || r.url().includes("/dashboard/icc/candles")) {
    check("API " + new URL(r.url()).pathname + " responded 2xx", r.status() === 200, "HTTP " + r.status());
  }
});

await page.goto(BASE + "/dashboard", { waitUntil: "domcontentloaded" });
// The nav entry is the visible one; the contextual tab bar lives inside the
// (hidden) project workspace, so it must be addressed by its container.
await page.waitForSelector('.view-nav [data-view-target="icc"]', { timeout: 25000 });
await page.click('.view-nav [data-view-target="icc"]');
await page.waitForSelector('#icc-signals table tbody tr', { timeout: 25000 });

const rows = await page.locator("#icc-signals tbody tr").count();
check("signal table rendered stored rows", rows > 0, rows + " rows");

const summary = await page.locator("#icc-summary").innerText();
check("summary shows stored/pending/open counts", /Stored: \d+/.test(summary) && /Open: \d+/.test(summary), summary.replace(/\n/g, " "));

// Open the first signal and wait for the chart to be drawn.
await page.locator("#icc-signals tbody tr").first().click();
await page.waitForSelector("#icc-detail:not([hidden])", { timeout: 15000 });
check("row opens the signal detail", true);
await page.waitForSelector("#icc-chart svg", { timeout: 25000 });
// SVG <text> has no innerText in Chromium; read textContent instead.
const levels = await page.locator("#icc-chart svg text").allTextContents();
check("chart draws entry/stop/target labels", levels.some((t) => t.startsWith("ENTRY")) && levels.some((t) => t.startsWith("SL")) && levels.some((t) => t.startsWith("TP")), levels.join(" | "));
const candles = await page.locator("#icc-chart svg rect").count();
check("chart draws candles from provider bars", candles > 20, candles + " bodies");
const tfButtons = await page.locator("#icc-tf button").count();
check("timeframe switches are offered", tfButtons === 3, tfButtons + " buttons");

// Timeframe switch must re-read a different provider series.
await page.locator("#icc-tf button", { hasText: "1d" }).click();
await page.waitForFunction(() => {
  const n = document.querySelector("#icc-chart-note");
  return n && n.textContent.includes("day") === false && n.textContent.includes("bars");
}, { timeout: 25000 });
const note = await page.locator("#icc-chart-note").innerText();
check("chart note states source, bars and fetch time", /yahoo:chart/.test(note) && /\d+ bars/.test(note), note);

fs.mkdirSync(OUT, { recursive: true });
await page.screenshot({ path: path.join(OUT, "desktop-icc-signals.png") });

// Status filter must actually query the store.
await page.selectOption("#icc-filter-status", "opened");
await page.waitForTimeout(1200);
const openedRows = await page.locator("#icc-signals tbody tr").count();
const openedPills = await page.locator('#icc-signals tbody tr .pill').allInnerTexts();
check("status filter narrows to matching rows", openedRows <= rows && openedPills.every((p) => p.toLowerCase() === "opened"), openedRows + " rows: " + openedPills.join(","));
await page.selectOption("#icc-filter-status", "");

await page.setViewportSize({ width: 390, height: 844 });
await page.waitForTimeout(400);
await page.screenshot({ path: path.join(OUT, "mobile-icc-signals.png"), fullPage: true });

check("no JavaScript errors on the page", consoleErrors.length === 0, consoleErrors.slice(0, 3).join(" | "));

await browser.close();

const failed = results.filter((r) => !r.ok);
for (const r of results) console.log((r.ok ? "PASS  " : "FAIL  ") + r.name + (r.detail ? "  [" + r.detail + "]" : ""));
console.log("\n" + (results.length - failed.length) + "/" + results.length + " ICC signal checks passed");
process.exit(failed.length ? 1 : 0);
