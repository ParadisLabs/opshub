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
      GROQ_API_KEY: "sk-also-must-not-appear",
    };
    const res = await app.request("/dashboard", {}, env);
    assert.equal(res.status, 200);
    assert.match(res.headers.get("content-type") || "", /text\/html/);
    const html = await res.text();
    // Engine cards are rendered from the sanitized snapshot, so the page shell
    // must carry the stable structural markers instead of hardcoded studios.
    for (const marker of ["OpsHub Control", "clock", "weather", "estop", "telemetry",
                          "/dashboard/snapshot", "/dashboard/control", "/dashboard/action",
                          "Connections", "Complete your connections", "TradingView",
                          "Publishing workspace", "Business Flip", "emergency stop"]) {
      assert.ok(html.includes(marker), "missing marker: " + marker);
    }
    assert.ok(!html.includes("s3cret-value-must-not-appear"));
    assert.ok(!html.includes("sk-also-must-not-appear"));
  });

  test("dashboard performs no server-side fetches", async () => {
    const env = { DB: d1(new DatabaseSync(":memory:")), HUB_WEBHOOK_SECRET: "x" };
    const res = await app.request("/dashboard", {}, env);
    assert.equal(res.status, 200);
    await res.text();
  });

  test("snapshot returns six engines and never leaks secrets", async () => {
    const env = {
      DB: d1(new DatabaseSync(":memory:")),
      HUB_WEBHOOK_SECRET: "s3cret-value-must-not-appear",
      GROQ_API_KEY: "sk-also-must-not-appear",
    };
    const res = await app.request("/dashboard/snapshot", {}, env);
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.equal(body.ok, true);
    assert.equal(body.engines.length, 6);
    const ids = body.engines.map((e) => e.id).sort();
    assert.deepEqual(ids, ["benji", "deep-history", "flip", "icc", "trendscope", "true-crime"]);
    assert.equal(body.emergency_stop.on, false);
    assert.equal(body.publishing.enabled, false);
    assert.equal(body.settings.tz, "Europe/Nicosia");
    // fetch is blocked in this suite, so weather must fail honestly, not throw.
    assert.equal(body.weather.ok, false);
    assert.equal(typeof body.weather.error, "string");
    const text = JSON.stringify(body);
    assert.ok(!text.includes("s3cret-value-must-not-appear"));
    assert.ok(!text.includes("sk-also-must-not-appear"));
  });

  test("snapshot reports connection status and never claims a live feed", async () => {
    const env = {
      DB: d1(new DatabaseSync(":memory:")),
      HUB_WEBHOOK_SECRET: "s3cret-value-must-not-appear",
      GROQ_API_KEY: "sk-also-must-not-appear",
    };
    const body = await (await app.request("/dashboard/snapshot", {}, env)).json();
    assert.ok(body.connections && Array.isArray(body.connections.items));
    const github = body.connections.items.find((c) => c.id === "github");
    assert.equal(github.status, "api_key_required");
    assert.equal(body.trading.redacted, true);
    assert.equal(body.trading.feed, "none");
    assert.match(body.trading.price_note, /No live market feed/);
    assert.equal(body.publishing_items.publishing_enabled, false);
    const text = JSON.stringify(body);
    assert.ok(!text.includes("s3cret-value-must-not-appear"));
    assert.ok(!text.includes("sk-also-must-not-appear"));
  });

  test("the page never embeds the operator secret or a session cache of it", async () => {
    const env = { DB: d1(new DatabaseSync(":memory:")), HUB_WEBHOOK_SECRET: "only-in-header" };
    const html = await (await app.request("/dashboard", {}, env)).text();
    assert.ok(!html.includes("only-in-header"));
    assert.ok(!html.includes("localStorage.setItem(\"opshub:secret\""));
    assert.ok(html.includes("sessionStorage"), "the secret is session-scoped, not persistent");
  });

  test("snapshot load does not create or mutate productions", async () => {
    const sqlite = new DatabaseSync(":memory:");
    const env = { DB: d1(sqlite), HUB_WEBHOOK_SECRET: "x" };
    await (await app.request("/dashboard/snapshot", {}, env)).json();
    await (await app.request("/dashboard/snapshot", {}, env)).json();
    const n = sqlite.prepare("SELECT COUNT(*) AS n FROM productions").get().n;
    assert.equal(n, 0);
  });

  test("emergency stop requires the admin secret and is persisted", async () => {
    const sqlite = new DatabaseSync(":memory:");
    const env = { DB: d1(sqlite), HUB_WEBHOOK_SECRET: "admin-secret" };

    const denied = await app.request("/emergency-stop", {
      method: "POST", body: JSON.stringify({ on: true }),
      headers: { "content-type": "application/json" },
    }, env);
    assert.equal(denied.status, 401);
    assert.equal((await denied.json()).error, "bad secret");

    const ok = await app.request("/emergency-stop", {
      method: "POST", body: JSON.stringify({ on: true }),
      headers: { "content-type": "application/json", "x-ops-secret": "admin-secret" },
    }, env);
    assert.equal(ok.status, 200);
    assert.equal((await ok.json()).emergency_stop.on, true);

    const snap = await (await app.request("/dashboard/snapshot", {}, env)).json();
    assert.equal(snap.emergency_stop.on, true);
  });
});
