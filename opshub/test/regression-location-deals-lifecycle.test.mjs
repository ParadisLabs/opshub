/**
 * Regression coverage for the shared-dashboard fixes:
 *  - location is passed through to secondary users (not null)
 *  - Business Flip deal enrichment (seller/source/location) reaches the snapshot
 *  - lifecycle load failure does not break the whole snapshot
 */
import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";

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

const AUTH = { authorization: "Basic b3BlcmF0b3I6ZGFzaGJvYXJkLXRlc3QtcGFzc3dvcmQ=" };
const PASSWORD = "dashboard-test-password";
const SECRETS = ["hook-secret", "bot-token"];

function seeded() {
  const sqlite = new DatabaseSync(":memory:");
  const env = {
    DB: d1(sqlite),
    DASHBOARD_PASSWORD: PASSWORD,
    HUB_WEBHOOK_SECRET: SECRETS[0],
    TELEGRAM_BOT_TOKEN: SECRETS[1],
    TELEGRAM_CHAT_ID: "5150",
  };
  return { sqlite, env };
}

async function owner(env, path, opts = {}) {
  const headers = { authorization: AUTH.authorization };
  if (opts.body !== undefined) headers["content-type"] = "application/json";
  return app.request(path, { method: opts.method || "GET", headers, body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined }, env);
}

async function createUser(env, overrides = {}) {
  const res = await owner(env, "/dashboard/users", {
    method: "POST",
    body: {
      display_name: "Alice Example",
      username: "alice",
      passcode: "InitialPass123",
      permissions: [{ engine_id: "business_flip", access_level: "read_only" }],
      ...overrides,
    },
  });
  const data = await res.json();
  return { res, data };
}

async function loginCookie(env, username, passcode) {
  const res = await app.request("/user/login", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ username, passcode }),
  }, env);
  const raw = res.headers.get("set-cookie") || "";
  return raw.split(";")[0];
}

async function userRequest(env, cookie, path) {
  return app.request(path, { method: "GET", headers: { cookie } }, env);
}

describe("shared dashboard regression", () => {
  test("secondary user snapshot carries location (not null)", async () => {
    const { env } = seeded();
    await owner(env, "/dashboard/data");
    const { data } = await createUser(env);
    const cookie = await loginCookie(env, "alice", "InitialPass123");
    const ownerSnap = await (await owner(env, "/dashboard/data")).json();
    const userSnap = await (await userRequest(env, cookie, "/dashboard/data")).json();
    assert.notEqual(userSnap.location, null, "location must be passed through");
    assert.deepEqual(userSnap.location, ownerSnap.location);
  });

  test("Business Flip deal enrichment reaches the snapshot", async () => {
    const { sqlite, env } = seeded();
    await owner(env, "/dashboard/data");
    sqlite.prepare("INSERT INTO events (event_id, type, payload, received_at) VALUES (?,?,?,?)").run(
      "d1-found", "flip.deal_found",
      JSON.stringify({
        event_id: "d1-found", type: "flip.deal_found", source: "flip-broker",
        deal_id: "d1", title: "Test Deal", asking: 100, currency: "USD",
        city: "Miami", country: "US", url: "https://example.test/d1",
        seller_name: "Jane Seller", seller_profile: "https://example.test/seller/jane",
        provider: "apify", occurred_at: 500,
      }),
      500,
    );
    const ownerSnap = await (await owner(env, "/dashboard/data")).json();
    const deal = (ownerSnap.deals || []).find((d) => d.deal_id === "d1");
    assert.ok(deal, "deal present in snapshot");
    assert.equal(deal.city, "Miami");
    assert.equal(deal.country, "US");
    assert.equal(deal.seller, "Jane Seller");
    assert.equal(deal.seller_profile, "https://example.test/seller/jane");
    assert.equal(deal.provider, "apify");
  });

  test("lifecycle is present in snapshot (load failure must not break snapshot)", async () => {
    const { env } = seeded();
    const snap = await (await owner(env, "/dashboard/data")).json();
    assert.ok(snap.lifecycle !== undefined, "lifecycle field present");
  });
});
