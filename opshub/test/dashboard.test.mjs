/** Dashboard route: serves HTML, no secrets, no network. */
import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";

globalThis.fetch = async (url) => {
  throw new Error("network blocked in tests: " + url);
};

const app = (await import("../worker/index.js")).default;

function d1(sqlite) {
  return {
    prepare(sql) {
      const stmt = sqlite.prepare(sql);
      const make = (params) => ({
        bind: (...more) => make([...params, ...more]),
        run: async () => ({ meta: { changes: Number(stmt.run(...params).changes) } }),
        first: async () => {
          const row = stmt.get(...params);
          return row === undefined ? null : row;
        },
        all: async () => ({ results: stmt.all(...params) }),
      });
      return make([]);
    },
  };
}

describe("dashboard", () => {
  test("serves an HTML control surface with no secret values", async () => {
    const env = {
      DB: d1(new DatabaseSync(":memory:")),
      HUB_WEBHOOK_SECRET: "s3cret-value-must-not-appear",
      DASHBOARD_PASSWORD: "dashboard-test-password",
      GROQ_API_KEY: "sk-also-must-not-appear",
    };
    const res = await app.request("/dashboard", { headers: { authorization: "Basic b3BlcmF0b3I6ZGFzaGJvYXJkLXRlc3QtcGFzc3dvcmQ=" } }, env);
    assert.equal(res.status, 200);
    assert.match(res.headers.get("content-type") || "", /text\/html/);
    assert.match(res.headers.get("content-security-policy") || "", /frame-ancestors 'none'/);
    assert.equal(res.headers.get("x-content-type-options"), "nosniff");
    assert.equal(res.headers.get("referrer-policy"), "no-referrer");
    assert.equal(res.headers.get("cache-control"), "no-store");
    const html = await res.text();
    for (const marker of ["Live Command Centre", "Weather", "System pulse", "Engine health",
                          "Business Flip", "Sync saved deals", "Emergency stop", "Resume manual controls", "Recent operations", "Operational safeguards"]) {
      assert.ok(html.includes(marker), "missing marker: " + marker);
    }
    assert.ok(!html.includes("s3cret-value-must-not-appear"));
    assert.ok(!html.includes("sk-also-must-not-appear"));
  });


  test("fails closed when dashboard password is missing or invalid", async () => {
    const db = d1(new DatabaseSync(":memory:"));
    const missing = await app.request("/dashboard", {}, { DB: db });
    assert.equal(missing.status, 503);
    const invalid = await app.request("/dashboard", {
      headers: { authorization: "Basic d3Jvbmc6cGFzcw==" },
    }, { DB: db, DASHBOARD_PASSWORD: "dashboard-test-password" });
    assert.equal(invalid.status, 401);
    assert.match(invalid.headers.get("www-authenticate") || "", /Basic/);
  });

  test("authenticated dashboard snapshot returns live operational sections", async () => {
    const sqlite = new DatabaseSync(":memory:");
    const db = d1(sqlite);
    const env = { DB: db, DASHBOARD_PASSWORD: "dashboard-test-password" };
    const headers = { authorization: "Basic b3BlcmF0b3I6ZGFzaGJvYXJkLXRlc3QtcGFzc3dvcmQ=" };
    // First request creates the D1 tables.
    const warm = await app.request("/dashboard/data", { headers }, env);
    assert.equal(warm.status, 200);
    sqlite.prepare("INSERT INTO events (event_id, type, payload, received_at) VALUES (?,?,?,?)")
      .run("flip-test-found", "flip.deal_found", JSON.stringify({
        event_id: "flip-test-found", type: "flip.deal_found", source: "flip",
        deal_id: "test-deal", title: "Test PS5", asking: 300, est_spread: 100,
        occurred_at: 100,
      }), 100);
    sqlite.prepare("INSERT INTO events (event_id, type, payload, received_at) VALUES (?,?,?,?)")
      .run("flip-test-contacted", "flip.status_changed", JSON.stringify({
        event_id: "flip-test-contacted", type: "flip.status_changed", source: "flip",
        deal_id: "test-deal", title: "Test PS5", status: "contacted",
        occurred_at: 101,
      }), 101);
    const res = await app.request("/dashboard/data", { headers }, env);
    assert.equal(res.status, 200);
    const data = await res.json();
    for (const key of ["location", "weather", "engines", "tasks", "productions", "deals", "reminders", "safety"]) {
      assert.ok(Object.prototype.hasOwnProperty.call(data, key), "missing snapshot section: " + key);
    }
    assert.equal(data.safety.live_trading_enabled, false);
    assert.equal(data.safety.publishing_enabled, false);
    assert.equal(data.engines.length, 6, "all six existing project engines should be listed");
    assert.equal(data.deals.length, 1);
    assert.equal(data.deals[0].status, "contacted");
    assert.equal(data.deals[0].asking, 300);
  });

  test("dashboard performs no server-side fetches", async () => {
    const env = { DB: d1(new DatabaseSync(":memory:")), HUB_WEBHOOK_SECRET: "x", DASHBOARD_PASSWORD: "dashboard-test-password" };
    const res = await app.request("/dashboard", { headers: { authorization: "Basic b3BlcmF0b3I6ZGFzaGJvYXJkLXRlc3QtcGFzc3dvcmQ=" } }, env);
    assert.equal(res.status, 200);
    await res.text();
  });
});
