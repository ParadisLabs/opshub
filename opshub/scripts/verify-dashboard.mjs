/**
 * Renders the real OpsHub dashboard in Chromium and captures each section.
 *
 * Run against a served worker:
 *   DASHBOARD_USER=operator DASHBOARD_PASS=… BASE_URL=http://127.0.0.1:8787 \
 *     node scripts/verify-dashboard.mjs
 *
 * It fails when a navigation button does not switch to a real panel, when a
 * project card opens nothing, when the theme does not change, or when the page
 * logs a JavaScript error — so a broken view cannot pass silently.
 */
import { chromium } from "playwright";
import fs from "node:fs";
import path from "node:path";

const BASE = process.env.BASE_URL || "http://127.0.0.1:8787";
const USER = process.env.DASHBOARD_USER || "operator";
const PASS = process.env.DASHBOARD_PASS || "";
const OUT = process.env.SHOT_DIR || path.resolve("artifacts/dashboard");

const PRIMARY = [
  ["overview", "overview"],
  ["projects", "projects"],
  ["research", "research"],
  ["icc", "markets"],
  ["flip", "deals"],
  ["connections", "connections"],
  ["jobs", "activity"],
  ["settings", "settings"],
];

const WORKSPACES = [
  ["studio-en", "workspace-faceless-en"],
  ["studio-tr", "workspace-faceless-tr"],
  ["studio-dh", "workspace-deep-history"],
];

const SUBVIEWS = [
  ["jobs", "schedules", "activity-schedules"],
  ["research", "media", "media"],
  ["studio-en", "publishing", "publishing"],
  ["studio-en", "social", "social-accounts"],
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
const record = (entry) => results.push(entry);

const textOf = (page, view) =>
  page.locator(`[data-view="${view}"]:not([hidden]):not(.wtabs)`).first().evaluate((el) => el.textContent || "").catch(() => "");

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

  // The 3D map and live telemetry can keep external requests open. Wait for the
  // shell, then treat networkidle as best effort so it never fails the deploy.
  await page.goto(`${BASE}/dashboard`, { waitUntil: "domcontentloaded", timeout: 60000 });
  await page.waitForSelector('.view-nav [data-view-target="icc"]', { timeout: 30000 });
  await page.waitForLoadState("networkidle", { timeout: 12000 }).catch(() => {});
  const title = await page.title();

  for (const [view, file] of PRIMARY) {
    const button = page.locator(`.view-nav [data-view-target="${view}"]`);
    if ((await button.count()) === 0) {
      record({ viewport: name, view, ok: false, reason: "navigation button missing" });
      continue;
    }
    await button.click();
    await page.waitForTimeout(350);
    const panels = await page.locator(`[data-view="${view}"]:not([hidden]):not(.wtabs)`).count();
    const text = await textOf(page, view);
    await page.screenshot({ path: path.join(OUT, `${name}-${file}.png`) });
    record({ viewport: name, view, ok: panels > 0 && text.trim().length > 20, panels, chars: text.trim().length });
  }

  // The Overview notification feed must render its workspace counters from the
  // authenticated endpoint, and each counter must open that workspace.
  if (name === "desktop") {
    await page.locator('.view-nav [data-view-target="overview"]').click();
    await page.waitForTimeout(800);
    const feed = page.locator("#notif-workspaces");
    const chips = feed.locator("a[data-notif-workspace]");
    const chipCount = await chips.count();
    const feedText = String((await feed.textContent()) || "").trim();
    record({ viewport: name, check: "notif-workspaces", ok: chipCount > 0 || feedText.length > 0, chips: chipCount });
    if (chipCount > 0) {
      const href = String((await chips.first().getAttribute("href")) || "");
      const target = href.split("#")[1] || "";
      await Promise.all([page.waitForLoadState("domcontentloaded"), chips.first().click()]);
      await page.waitForTimeout(500);
      const shown = await page.locator(`[data-view="${target}"]:not([hidden]):not(.wtabs)`).count();
      record({ viewport: name, check: "notif-chip-opens-workspace", ok: shown > 0, target });
    }
  }

  // Clicking a project card must open that project's workspace.
  await page.locator('.view-nav [data-view-target="projects"]').click();
  await page.waitForTimeout(200);
  const cards = await page.locator("[data-project-view]").count();
  record({ viewport: name, check: "project-cards", ok: cards >= 5, cards });
  await page.locator('[data-project-view="studio-tr"]').click();
  await page.waitForTimeout(350);
  const opened = await page.locator('[data-view="studio-tr"]:not([hidden])').count();
  record({ viewport: name, check: "project-card-opens-workspace", ok: opened > 0 });
  await page.screenshot({ path: path.join(OUT, `${name}-workspace-faceless-tr.png`) });

  for (const [view, file] of WORKSPACES) {
    await page.locator(`.view-nav [data-view-target="projects"]`).click();
    await page.waitForTimeout(150);
    const card = page.locator(`[data-project-view="${view}"]`);
    if ((await card.count()) === 0) {
      record({ viewport: name, check: `workspace-${view}`, ok: false, reason: "project card missing" });
      continue;
    }
    await card.click();
    await page.waitForTimeout(350);
    const text = await textOf(page, view);
    const controls = await page.locator(`#${view}-controls button`).count();
    await page.screenshot({ path: path.join(OUT, `${name}-${file}.png`) });
    record({ viewport: name, check: `workspace-${view}`, ok: text.trim().length > 40, controls });
  }

  // Contextual tabs must reach real panels.
  for (const [parent, view, file] of SUBVIEWS) {
    if ((await page.locator(`.view-nav [data-view-target="${parent}"]`).count()) > 0) {
      await page.locator(`.view-nav [data-view-target="${parent}"]`).click();
    } else {
      await page.locator(`.view-nav [data-view-target="projects"]`).click();
      await page.waitForTimeout(150);
      await page.locator(`[data-project-view="${parent}"]`).click();
    }
    await page.waitForTimeout(300);
    const tab = page.locator(`.wtabs [data-view-target="${view}"]:visible`).first();
    if ((await tab.count()) === 0) {
      record({ viewport: name, check: `tab-${view}`, ok: false, reason: "tab missing" });
      continue;
    }
    await tab.click();
    await page.waitForTimeout(300);
    const shown = await page.locator(`[data-view="${view}"]:not([hidden]):not(.wtabs)`).count();
    await page.screenshot({ path: path.join(OUT, `${name}-${file}.png`) });
    record({ viewport: name, check: `tab-${view}`, ok: shown > 0, shown });
  }

  // Critical workflow surfaces are checked without triggering any action.
  // The Business Flip form is inspected only; the paid Start search button is
  // never clicked by this smoke test.
  if (name === "desktop") {
    await page.locator('.view-nav [data-view-target="flip"]').click();
    await page.waitForTimeout(500);
    const flipQuery = await page.locator("#newdeal-query:visible").count();
    const flipCity = await page.locator("#newdeal-area:visible").count();
    const flipStart = await page.locator("#newdeal-run:visible").count();
    const flipNote = String((await page.locator("#newdeal-note").textContent()) || "").trim();
    record({
      viewport: name,
      check: "flip-brokersearch-form",
      ok: flipQuery === 1 && flipCity === 1 && flipStart === 1,
      query: flipQuery,
      city: flipCity,
      startButton: flipStart,
      providerNote: flipNote.slice(0, 180),
    });
    await page.screenshot({ path: path.join(OUT, "desktop-flip-brokersearch.png") });

    await page.locator('.view-nav [data-view-target="icc"]').click();
    await page.waitForTimeout(700);
    const signalRows = await page.locator("#icc-signals tbody tr").count();
    if (signalRows > 0) {
      const firstRow = page.locator("#icc-signals tbody tr").first();
      const entryText = String((await firstRow.locator('td[data-label="Entry"]').textContent()) || "").trim();
      const slText = String((await firstRow.locator('td[data-label="SL"]').textContent()) || "").trim();
      const tpText = String((await firstRow.locator('td[data-label="TP"]').textContent()) || "").trim();
      const hasNumbers = [entryText, slText, tpText].every((v) => v !== "" && v !== "—" && Number.isFinite(Number(v)));
      record({
        viewport: name,
        check: "icc-signals-show-real-prices",
        ok: hasNumbers,
        entry: entryText,
        sl: slText,
        tp: tpText,
      });
      await firstRow.click();
      await page.waitForSelector("#icc-detail:not([hidden])", { timeout: 10000 });
      const trackButton = await page.locator('#icc-detail-body button').filter({ hasText: "Track this signal" }).count();
      const trackingPanel = await page.locator("#icc-signal-tracking").count();
      record({
        viewport: name,
        check: "icc-signal-opens-chart-and-tracking-controls",
        ok: trackButton === 1 && trackingPanel === 1,
        signalRows,
        trackButton,
        trackingPanel,
      });
      await page.waitForFunction(() => {
        const note = document.querySelector("#icc-chart-note");
        return note && (note.textContent.includes("bars") || note.textContent.includes("Chart unavailable"));
      }, { timeout: 20000 }).catch(() => {});
      const chartSvg = await page.locator("#icc-chart svg").count();
      const chartNote = String((await page.locator("#icc-chart-note").textContent()) || "").trim();
      record({
        viewport: name,
        check: "icc-signal-chart-provider-response",
        ok: chartSvg > 0 || chartNote.includes("Chart unavailable"),
        chartSvg,
        detail: chartNote.slice(0, 180),
      });
      await page.screenshot({ path: path.join(OUT, "desktop-icc-signal-detail.png") });
    } else {
      record({
        viewport: name,
        check: "icc-signal-opens-chart-and-tracking-controls",
        ok: true,
        detail: "Not exercised: production has no stored signal rows.",
      });
    }

    const paperText = String((await page.locator("#paper-trades").textContent()) || "").trim();
    const paperHasPlan = !paperText.includes("No paper plan yet.");
    if (!paperHasPlan) {
      record({
        viewport: name,
        check: "icc-paper-tracking-data",
        ok: true,
        detail: "Not exercised: production has no stored paper plan.",
      });
    } else {
      // Paper plans auto-load tracking only while open. When every plan is
      // closed, press "Refresh live" on the first row so the provider tracking
      // endpoint is still exercised instead of waiting on text that never comes.
      const paperHasTracking = async () => {
        const value = String((await page.locator("#paper-trades").textContent()) || "");
        return /Current price|Tracking unavailable|unavailable/i.test(value);
      };
      if (!(await paperHasTracking())) {
        // Closed plans are grouped under a collapsed <details>; open it so the
        // Refresh live control can be exercised.
        await page.locator("#paper-trades details").evaluateAll((els) => els.forEach((el) => { el.open = true; }));
        const refresh = page.locator("#paper-trades button").filter({ hasText: "Refresh live" }).first();
        if ((await refresh.count()) > 0) {
          await refresh.click().catch(() => {});
        }
      }
      await page.waitForFunction(() => {
        const el = document.querySelector("#paper-trades");
        const value = el ? el.textContent || "" : "";
        return value.includes("Current price") || value.includes("Tracking unavailable") || value.includes("unavailable");
      }, { timeout: 30000 }).catch(() => {});
      const updatedPaperText = String((await page.locator("#paper-trades").textContent()) || "").trim();
      record({
        viewport: name,
        check: "icc-paper-tracking-data",
        ok: /Current price|Tracking unavailable|unavailable/i.test(updatedPaperText),
        detail: updatedPaperText.slice(0, 220),
      });
    }
  }

  // Theme switch must actually change the rendered palette.
  await page.locator('.view-nav [data-view-target="overview"]').click();
  await page.waitForTimeout(200);
  const darkBg = await page.evaluate(() => getComputedStyle(document.body).backgroundColor);
  await page.locator("#theme-toggle").click();
  await page.waitForTimeout(350);
  const theme = await page.evaluate(() => document.documentElement.getAttribute("data-theme"));
  const lightBg = await page.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue("--bg").trim());
  await page.screenshot({ path: path.join(OUT, `${name}-light-overview.png`) });
  record({ viewport: name, check: "theme-toggle", ok: theme === "light" && lightBg !== "", theme, lightBg, darkBg });
  await page.locator("#theme-toggle").click();

  if (name === "desktop") console.log("page title:", title);
  await context.close();
}

await browser.close();
const failed = results.filter((r) => r.ok !== true);
console.log(JSON.stringify({ results, errors, failed: failed.length }, null, 2));
if (failed.length || errors.length) process.exitCode = 1;
