/**
 * Renders the real OpsHub dashboard in Chromium and captures each section.
 *
 * Run against a served worker:
 *   DASHBOARD_USER=operator DASHBOARD_PASS=… BASE_URL=http://127.0.0.1:8787 \
 *     node scripts/verify-dashboard.mjs
 *
 * It fails when a navigation button does not switch to a real panel or when the
 * page logs a JavaScript error, so a broken view cannot pass silently.
 */
import { chromium } from "playwright";
import fs from "node:fs";
import path from "node:path";

const BASE = process.env.BASE_URL || "http://127.0.0.1:8787";
const USER = process.env.DASHBOARD_USER || "operator";
const PASS = process.env.DASHBOARD_PASS || "";
const OUT = process.env.SHOT_DIR || path.resolve("artifacts/dashboard");

const VIEWS = [
  ["overview", "overview"],
  ["studio-en", "studio-english"],
  ["studio-tr", "studio-turkce"],
  ["studio-dh", "studio-deep-history"],
  ["social", "social-accounts"],
  ["connections", "connections"],
  ["trading", "trading-icc"],
  ["flip", "business-flip"],
  ["media", "media"],
];

const VIEWPORTS = [
  ["desktop", { width: 1440, height: 900 }],
  ["tablet", { width: 834, height: 1112 }],
  ["mobile", { width: 390, height: 844 }],
];

fs.mkdirSync(OUT, { recursive: true });

const browser = await chromium.launch({ args: ["--no-sandbox"] });
const results = [];
const errors = [];

for (const [name, viewport] of VIEWPORTS) {
  const context = await browser.newContext({
    viewport,
    httpCredentials: PASS ? { username: USER, password: PASS } : undefined,
  });
  const page = await context.newPage();
  page.on("console", (m) => {
    if (m.type() === "error") errors.push(`${name}: ${m.text()}`);
  });
  page.on("pageerror", (e) => errors.push(`${name}: pageerror ${e.message}`));

  await page.goto(`${BASE}/dashboard`, { waitUntil: "networkidle" });
  const signedIn = !page.url().includes("401");
  const title = await page.title();

  for (const [view, file] of VIEWS) {
    const button = page.locator(`[data-view-target="${view}"]`);
    if ((await button.count()) === 0) {
      results.push({ viewport: name, view, ok: false, reason: "navigation button missing" });
      continue;
    }
    await button.click();
    await page.waitForTimeout(400);
    const panels = await page.locator(`[data-view="${view}"]:not([hidden])`).count();
    const visibleText = await page
      .locator(`[data-view="${view}"]:not([hidden])`)
      .first()
      .evaluate((el) => el.textContent || "")
      .catch(() => "");
    const shot = path.join(OUT, `${name}-${file}.png`);
    await page.screenshot({ path: shot, fullPage: false });
    results.push({
      viewport: name,
      view,
      ok: panels > 0 && visibleText.trim().length > 20,
      panels,
      selected: await button.getAttribute("aria-selected"),
      textChars: visibleText.trim().length,
      shot,
    });
  }

  // The social section must show the studio slots the API actually returned.
  await page.locator('[data-view-target="social"]').click();
  await page.waitForTimeout(600);
  const socialPanel = page.locator('[data-view="social"]').first();
  const bodyText = await socialPanel.evaluate((el) => el.textContent || "");
  results.push({
    viewport: name,
    check: "social-panel",
    ok: /Faceless Studio|Faceless Türkçe|Deep History/.test(bodyText) && /YouTube/.test(bodyText),
    awaiting: /AWAITING AUTHORIZATION/.test(bodyText),
    slideNote: /SOCIAL_TOKEN_KEY|app credentials missing/.test(bodyText),
  });
  await context.close();
  if (name === "desktop") console.log("page title:", title, "signed in:", signedIn);
}

await browser.close();
const failed = results.filter((r) => r.ok === false || r.ok === undefined);
console.log(JSON.stringify({ results, errors, failed: failed.length }, null, 2));
if (failed.length || errors.length) process.exitCode = 1;
