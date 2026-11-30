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
                          "Business Flip", "Recent operations", "Operational safeguards"]) {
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
    await app.request("/dashboard/data", {
      headers: { authorization: "Basic b3BlcmF0b3I6ZGFzaGJvYXJkLXRlc3QtcGFzc3dvcmQ=" },
    }, env).then(async (res) => {
      assert.equal(res.status, 200);
      const data = await res.json();
      for (const key of ["location", "weather", "engines", "tasks", "productions", "deals", "reminders", "safety"]) {
        assert.ok(Object.prototype.hasOwnProperty.call(data, key), "missing snapshot section: " + key);
      }
      assert.equal(data.safety.live_trading_enabled, false);
      assert.equal(data.safety.publishing_enabled, false);
    });
  });

  test("dashboard performs no server-side fetches", async () => {
    const env = { DB: d1(new DatabaseSync(":memory:")), HUB_WEBHOOK_SECRET: "x", DASHBOARD_PASSWORD: "dashboard-test-password" };
    const res = await app.request("/dashboard", { headers: { authorization: "Basic b3BlcmF0b3I6ZGFzaGJvYXJkLXRlc3QtcGFzc3dvcmQ=" } }, env);
    assert.equal(res.status, 200);
    await res.text();
  });
});
