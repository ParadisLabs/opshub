/**
 * Security regressions for the operator surface (offline, hermetic network).
 *
 * Each test pins a defect that was fixed rather than a behaviour that merely
 * happens to exist:
 *  - admin secrets in query strings (leaked via logs, history, Referer)
 *  - a GET that created database tables
 *  - per-isolate rate limiting (one isolate out of many)
 *  - signed bodies replayed later, or replaying an older progress report
 *  - the failure watcher accepting ?token=
 */
import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { createHmac } from "node:crypto";

globalThis.fetch = async (url) => {
  throw new Error("network blocked in tests: " + url);
};

const app = (await import("../worker/index.js")).default;
const control = await import("../worker/control.js");

const SECRET = "security-test-secret";

function d1(sqlite) {
  return {
    prepare(sql) {
      const stmt = sqlite.prepare(sql);
      const make = (params) => ({
        bind: (...more) => make([...params, ...more]),
        run: async () => {
          const r = stmt.run(...params);
          return { meta: { changes: Number(r.changes), last_row_id: Number(r.lastInsertRowid) } };
        },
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

function makeEnv(extra = {}) {
  const sqlite = new DatabaseSync(":memory:");
  return { sqlite, env: { DB: d1(sqlite), HUB_WEBHOOK_SECRET: SECRET, ...extra } };
}

const sign = (raw, secret = SECRET) =>
  "sha256=" + createHmac("sha256", secret).update(raw).digest("hex");

const now = () => Math.floor(Date.now() / 1000);

async function signedPost(path, payload, env, headers = {}) {
  const raw = JSON.stringify(payload);
  return app.request(path, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "x-hub-signature-256": sign(raw),
      ...headers,
    },
    body: raw,
  }, env);
}

describe("admin auth is header-only", () => {
  test("a correct secret in the query string is still refused", async () => {
    const { env } = makeEnv();
    const res = await app.request(`/init-db?secret=${encodeURIComponent(SECRET)}`, {
      method: "POST",
    }, env);
    assert.equal(res.status, 401);
  });

  test("the same secret in x-ops-secret is accepted", async () => {
    const { env } = makeEnv();
    const res = await app.request("/init-db", {
      method: "POST",
      headers: { "x-ops-secret": SECRET },
    }, env);
    assert.equal(res.status, 200);
    assert.deepEqual(await res.json(), { status: "ok" });
  });

  test("an Authorization bearer token also works for scripts", async () => {
    const { env } = makeEnv();
    const res = await app.request("/settings", {
      headers: { authorization: "Bearer " + SECRET },
    }, env);
    assert.equal(res.status, 200);
  });

  test("legacy admin GET routes no longer accept ?secret=", async () => {
    const { env } = makeEnv();
    for (const path of ["/settings", "/tg-webhook-info", "/report"]) {
      const res = await app.request(`${path}?secret=${encodeURIComponent(SECRET)}`, {}, env);
      assert.notEqual(res.status, 200, path + " must not succeed with a query secret");
    }
  });
});

describe("database initialisation is explicit and POST-only", () => {
  test("GET /init-db returns 405 with an Allow header and creates nothing", async () => {
    const { env, sqlite } = makeEnv();
    const res = await app.request("/init-db", {}, env);
    assert.equal(res.status, 405);
    assert.equal(res.headers.get("allow"), "POST");
    const tables = sqlite
      .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'productions'")
      .all();
    assert.deepEqual(tables, []);
  });

  test("POST /init-db without the secret does not create tables", async () => {
    const { env, sqlite } = makeEnv();
    const res = await app.request("/init-db", { method: "POST" }, env);
    assert.equal(res.status, 401);
    const tables = sqlite
      .prepare("SELECT name FROM sqlite_master WHERE type = 'table'")
      .all();
    assert.deepEqual(tables, []);
  });
});

describe("owner registration", () => {
  test("changing the owner needs the header secret, not a body field", async () => {
    const { env } = makeEnv();
    const first = await app.request("/set-owner", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ chat_id: "111" }),
    }, env);
    assert.equal(first.status, 200);

    const viaBody = await app.request("/set-owner", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ chat_id: "222", secret: SECRET }),
    }, env);
    assert.equal(viaBody.status, 403, "a secret in the JSON body must not authorise a change");

    const viaHeader = await app.request("/set-owner", {
      method: "POST",
      headers: { "content-type": "application/json", "x-ops-secret": SECRET },
      body: JSON.stringify({ chat_id: "222" }),
    }, env);
    assert.equal(viaHeader.status, 200);
  });
});

describe("failure watcher", () => {
  test("?token= no longer authorises a live run and only diagnoses", async () => {
    const { env } = makeEnv();
    const res = await app.request(`/failure-watch?token=${encodeURIComponent(SECRET)}`, {
      method: "POST",
    }, env);
    assert.equal(res.status, 200);
    assert.equal((await res.json()).authorized, false);
  });
});

describe("durable rate limiting", () => {
  test("dbRateLimit counts across calls and reports a retry window", async () => {
    const { env } = makeEnv();
    await app.request("/init-db", { method: "POST", headers: { "x-ops-secret": SECRET } }, env);
    const key = "test:" + Math.random().toString(36).slice(2);
    const results = [];
    for (let i = 0; i < 4; i++) {
      results.push(await control.dbRateLimit(env.DB, key, { limit: 3, windowS: 60, nowMs: Date.now() }));
    }
    assert.deepEqual(results.map((r) => r.allowed), [true, true, true, false]);
    assert.ok(results[3].retry_after_s > 0);
    assert.equal(results[0].durable, true);
  });

  test("the bucket is shared, so a second isolate sees the same count", async () => {
    const { env } = makeEnv();
    await app.request("/init-db", { method: "POST", headers: { "x-ops-secret": SECRET } }, env);
    const key = "shared:" + Math.random().toString(36).slice(2);
    await control.dbRateLimit(env.DB, key, { limit: 1, windowS: 60 });
    const second = await control.dbRateLimit(env.DB, key, { limit: 1, windowS: 60 });
    assert.equal(second.allowed, false);
  });

  test("the limiter fails open when storage is unavailable", async () => {
    const result = await control.dbRateLimit(null, "k", { limit: 1, windowS: 60 });
    assert.equal(result.allowed, true);
    assert.equal(result.durable, false);
  });
});

describe("signed-write freshness", () => {
  test("payloadEpochSeconds understands epoch seconds, ms and ISO", () => {
    assert.equal(control.payloadEpochSeconds({ reported_at: 1700000000 }), 1700000000);
    assert.equal(control.payloadEpochSeconds({ timestamp: 1700000000123 }), 1700000000);
    assert.equal(
      control.payloadEpochSeconds({ sent_at: "2023-11-14T22:13:20Z" }),
      1700000000
    );
    assert.equal(control.payloadEpochSeconds({ topic: "no timestamp" }), null);
  });

  test("fresh bodies pass and old bodies are refused", () => {
    assert.equal(control.signedWriteFresh({ reported_at: now() }).fresh, true);
    assert.equal(
      control.signedWriteFresh({ reported_at: now() - 4 * 3600 }).reason,
      "stale"
    );
  });

  test("a stale signed status report is rejected before it touches the database", async () => {
    const { env, sqlite } = makeEnv();
    await app.request("/init-db", { method: "POST", headers: { "x-ops-secret": SECRET } }, env);
    await signedPost("/jobs", { job_id: "sec-1", studio: "trendscope" }, env);

    const stale = await signedPost("/jobs/sec-1/status", {
      status: "running", stage: "rendering", progress: 90,
      reported_at: now() - 7200,
    }, env);
    assert.equal(stale.status, 400);
    assert.match((await stale.json()).error, /stale/);

    const row = sqlite.prepare("SELECT progress FROM productions WHERE job_id = 'sec-1'").get();
    assert.equal(row.progress, 0, "a rejected report must not change the job");
  });

  test("an older report cannot rewind a job that already moved on", async () => {
    const { env, sqlite } = makeEnv();
    await app.request("/init-db", { method: "POST", headers: { "x-ops-secret": SECRET } }, env);
    await signedPost("/jobs", { job_id: "sec-2", studio: "trendscope" }, env);

    sqlite.prepare("UPDATE productions SET progress = 80, updated_at = ? WHERE job_id = 'sec-2'")
      .run(now());

    const rewind = await signedPost("/jobs/sec-2/status", {
      status: "running", stage: "assets", progress: 10,
      reported_at: now() - 600,
    }, env);
    assert.equal(rewind.status, 409);
    assert.match((await rewind.json()).error, /stale/);
    assert.equal(
      sqlite.prepare("SELECT progress FROM productions WHERE job_id = 'sec-2'").get().progress,
      80
    );
  });

  test("a current report still advances the job", async () => {
    const { env } = makeEnv();
    await app.request("/init-db", { method: "POST", headers: { "x-ops-secret": SECRET } }, env);
    await signedPost("/jobs", { job_id: "sec-3", studio: "trendscope" }, env);
    const res = await signedPost("/jobs/sec-3/status", {
      status: "running", stage: "rendering", progress: 60, reported_at: now(),
    }, env);
    assert.equal(res.status, 200);
    assert.equal((await res.json()).job.progress, 60);
  });
});
