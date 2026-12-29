import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";

globalThis.fetch = async (url) => { throw new Error("network blocked in tests: " + url); };

const app = (await import("../worker/index.js")).default;
const { DatabaseSync: _ } = { DatabaseSync };

function d1(sqlite) {
  return {
    prepare(sql) {
      const stmt = sqlite.prepare(sql);
      const make = (params) => ({
        bind: (...more) => make([...params, ...more]),
        run: async () => ({ meta: { changes: Number(stmt.run(...params).changes) } }),
        first: async () => { const row = stmt.get(...params); return row === undefined ? null : row; },
        all: async () => ({ results: stmt.all(...params) }),
      });
      return make([]);
    },
  };
}

const PASSWORD = "dashboard-test-password";
const AUTH = "Basic " + Buffer.from("operator:" + PASSWORD).toString("base64");

function seeded() {
  const sqlite = new DatabaseSync(":memory:");
  const env = {
    DB: d1(sqlite),
    DASHBOARD_PASSWORD: PASSWORD,
    HUB_WEBHOOK_SECRET: "webhook-secret-must-not-appear",
    TELEGRAM_BOT_TOKEN: "telegram-secret-must-not-appear",
    TELEGRAM_CHAT_ID: "5150",
  };
  return { sqlite, env };
}

async function createUser(env) {
  const res = await app.request("/dashboard/users", {
    method: "POST",
    headers: { authorization: AUTH, "content-type": "application/json" },
    body: JSON.stringify({ display_name: "Alice", username: "alice", passcode: "InitialPass123", permissions: [{ engine_id: "icc", access_level: "read_only" }] }),
  }, env);
  return res;
}

async function loginCookie(env) {
  const res = await app.request("/user/login", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ username: "alice", passcode: "InitialPass123" }),
  }, env);
  const raw = res.headers.get("set-cookie") || "";
  return raw.split(";")[0];
}

describe("owner access and re-authentication", () => {
  test("missing credentials are rejected on protected routes", async () => {
    const { env } = seeded();
    const res = await app.request("/dashboard/data", { method: "GET" }, env);
    assert.equal(res.status, 401);
  });

  test("invalid Basic credentials are rejected", async () => {
    const { env } = seeded();
    const bad = "Basic " + Buffer.from("operator:wrong").toString("base64");
    const res = await app.request("/dashboard/data", { method: "GET", headers: { authorization: bad } }, env);
    assert.equal(res.status, 401);
  });

  test("owner with valid Basic auth accesses protected APIs", async () => {
    const { env } = seeded();
    const res = await app.request("/dashboard/data", { method: "GET", headers: { authorization: AUTH } }, env);
    assert.equal(res.status, 200);
    const r2 = await app.request("/dashboard", { method: "GET", headers: { authorization: AUTH } }, env);
    assert.equal(r2.status, 200);
  });

  test("secondary sign-in page keeps established sessions in the personal workspace", async () => {
    const { env } = seeded();
    const page = await app.request("/user", { method: "GET" }, env);
    assert.equal(page.status, 200);
    const html = await page.text();
    assert.match(html, /x-opshub-user-session/);
    assert.match(html, /Your dashboard/);
    assert.doesNotMatch(html, /location\.replace\("\/dashboard"\)/);
  });

  test("secondary user receives the shared dashboard shell but remains denied owner-only APIs", async () => {
    const { env } = seeded();
    await createUser(env);
    const cookie = await loginCookie(env);
    const shell = await app.request("/dashboard", { method: "GET", headers: { cookie } }, env);
    assert.equal(shell.status, 200);
    const html = await shell.text();
    assert.match(html, /Live Command Centre/);
    assert.match(html, /You are viewing only your approved engines/);
    const res = await app.request("/dashboard/users", { method: "GET", headers: { cookie } }, env);
    assert.equal(res.status, 403);
    const body = await res.json();
    assert.equal(body.error, "owner access is required for this route");
  });

  test("permitted secondary engine access works", async () => {
    const { env } = seeded();
    await createUser(env);
    const cookie = await loginCookie(env);
    const res = await app.request("/dashboard/data", { method: "GET", headers: { cookie } }, env);
    assert.equal(res.status, 200);
    const res2 = await app.request("/dashboard/signals", { method: "GET", headers: { cookie } }, env);
    assert.equal(res2.status, 200);
  });

  test("secondary dashboard explicitly keeps its session when the browser also sends cached owner Basic auth", async () => {
    const { env } = seeded();
    await createUser(env);
    const cookie = await loginCookie(env);
    const res = await app.request("/dashboard/data", {
      method: "GET",
      headers: { authorization: AUTH, cookie, "x-opshub-user-session": "1" },
    }, env);
    assert.equal(res.status, 200);
    const data = await res.json();
    assert.equal(data.access.actor.type, "user");
    assert.equal(data.access.actor.username, "alice");
    assert.deepEqual((data.access.permissions || []).map((p) => p.engine_id), ["icc"]);
    assert.equal(res.headers.get("set-cookie"), null);
  });

  test("secondary-session marker without a valid secondary cookie never falls back to owner Basic auth", async () => {
    const { env } = seeded();
    const res = await app.request("/dashboard/data", {
      method: "GET",
      headers: { authorization: AUTH, "x-opshub-user-session": "1" },
    }, env);
    assert.equal(res.status, 401);
  });

  test("owner re-authenticates after a secondary session: Basic auth wins and cookie is cleared", async () => {
    const { env } = seeded();
    await createUser(env);
    const cookie = await loginCookie(env);
    // Owner sends both Basic auth and the secondary cookie.
    const res = await app.request("/dashboard/data", {
      method: "GET",
      headers: { authorization: AUTH, cookie },
    }, env);
    assert.equal(res.status, 200);
    const setCookie = res.headers.get("set-cookie") || "";
    assert.match(setCookie, /Max-Age=0/);
    // The secondary session is now revoked: cookie alone fails.
    const after = await app.request("/dashboard/data", { method: "GET", headers: { cookie } }, env);
    assert.equal(after.status, 401);
  });

  test("expired secondary session fails closed", async () => {
    const { sqlite, env } = seeded();
    await createUser(env);
    const cookie = await loginCookie(env);
    sqlite.prepare("UPDATE user_sessions SET expires_at = 1").run();
    const res = await app.request("/dashboard/data", { method: "GET", headers: { cookie } }, env);
    assert.equal(res.status, 401);
  });

  test("revoked secondary session fails closed", async () => {
    const { env } = seeded();
    await createUser(env);
    const cookie = await loginCookie(env);
    await app.request("/user/logout", { method: "POST", headers: { cookie, "content-type": "application/json" }, body: JSON.stringify({}) }, env);
    const res = await app.request("/dashboard/data", { method: "GET", headers: { cookie } }, env);
    assert.equal(res.status, 401);
  });
});
