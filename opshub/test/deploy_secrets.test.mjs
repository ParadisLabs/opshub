import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { fileURLToPath } from "node:url";

const workflowPath = fileURLToPath(new URL("../../.github/workflows/deploy.yml", import.meta.url));
const workflow = readFileSync(workflowPath, "utf8");

test("optional Apify token is forwarded to the OpsHub Worker", () => {
  assert.match(workflow, /APIFY_TOKEN:\s*\$\{\{\s*secrets\.APIFY_TOKEN\s*\}\}/);
  assert.match(workflow, /"HUB_GITHUB_TOKEN",\s*"APIFY_TOKEN"/);
});

test("Apify remains optional and is not a deployment preflight requirement", () => {
  const requiredLoop = workflow.match(/for name in([\s\S]*?)do/);
  assert.ok(requiredLoop, "required-secret preflight loop exists");
  assert.doesNotMatch(requiredLoop[1], /APIFY_TOKEN/);
});

test("production acceptance probes Business Flip and ICC read routes without paid discovery", () => {
  assert.match(workflow, /\$base\/dashboard\/deals\/discovery/);
  assert.match(workflow, /\$base\/dashboard\/signals\?limit=1/);
  assert.match(workflow, /\$base\/dashboard\/icc\/paper-trades\?limit=1/);
  assert.match(workflow, /\$base\/dashboard\/icc\/candles\?symbol=XAUUSD/);
  assert.equal(workflow.split("\n").some(line => line.includes("curl") && line.includes("/dashboard/deals/search")), false);
});

test("production deployment runs real Chromium UI smoke checks", () => {
  const dashboardPath = fileURLToPath(new URL("../scripts/verify-dashboard.mjs", import.meta.url));
  const dashboard = readFileSync(dashboardPath, "utf8");
  assert.match(workflow, /npm install --no-save playwright/);
  assert.match(workflow, /node scripts\/verify-dashboard\.mjs/);
  assert.match(dashboard, /business-flip-search-form/);
  assert.match(dashboard, /icc-signal-opens-chart-and-tracking-controls/);
  assert.match(dashboard, /icc-paper-tracking-data/);
});
