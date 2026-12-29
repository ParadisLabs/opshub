import { test } from "node:test";
import assert from "node:assert/strict";
import { scopedEngineHtml } from "../worker/scoped_engine.js";
import { userDashboardHtml } from "../worker/user_dashboard.js";

test("secondary engine pages render functional workspaces instead of raw JSON dumps", () => {
  const views = [
    ["market", ["Economic calendar", "Market headlines", "Market news", "loadMarket"]],
    ["news", ["News feed", "Notifications", "loadNews"]],
    ["trades", ["Paper trade ledger", "Trade history", "loadTrades"]],
    ["business_flip", ["Business Flip", "Saved deals", "loadFlip"]],
    ["osint", ["OSINT View", "Investigations", "loadOsint"]],
    ["infrastructure", ["Project lifecycle", "Production analytics", "Schedules", "loadInfrastructure"]],
    ["faceless_studio", ["Studio operations", "Recent production jobs", "loadStudios"]],
  ];
  for (const [view, markers] of views) {
    const html = scopedEngineHtml(view, "3.9.3");
    for (const marker of markers) assert.ok(html.includes(marker), view + " missing " + marker);
    assert.ok(!html.includes('JSON.stringify(d,null,2)'), view + " must not dump raw JSON");
  }
});

test("secondary ICC workspace retains charting and permission-gated shadow scan", () => {
  const html = scopedEngineHtml("icc", "3.9.3");
  assert.ok(html.includes("icc-chart"));
  assert.ok(html.includes("Run shadow scan"));
  assert.ok(html.includes('/dashboard/icc/run'));
  assert.ok(html.includes("canWriteEngine(state.me,[\"icc\"])"));
  assert.ok(html.includes("engine-nav"), "permitted workspaces should be reachable from engine navigation");
});

test("secondary dashboard opens a real workspace by default and keeps an explicit overview", () => {
  const html = userDashboardHtml("3.9.3");
  assert.ok(html.includes('new URLSearchParams(location.search).get("overview")==="1"'));
  assert.ok(html.includes('location.replace("/user/engine/"+encodeURIComponent(first.engine_id))'));
  assert.ok(html.includes('/user/engine/'));
});
