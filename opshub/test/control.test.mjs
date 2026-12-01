/**
 * Dashboard control plane — authorization and action tests.
 *
 * Every control the page shows must have a real action, and every action must
 * fail closed. These tests pin: header-only secret, same-origin refusal, the
 * emergency stop blocking dispatch, QA rules on approval, and signed artifact
 * links that carry no secret.
 */

import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";

const networkCalls = [];
globalThis.fetch = async (url) => {
  networkCalls.push(String(url));
  throw new Error("network blocked in tests: " + url);
};

const app = (await import("../worker/index.js")).default;
const {
  secureEquals,
  createRateLimiter,
  safeArtifactKey,
  safeJobId,
  signArtifactKey,
  artifactSignatureOk,
  buildTradingState,
  buildPublishingQueue,
  redact,
} = await import("../worker/control.js");

const SECRET = "control-test-secret";
const TOKEN = "fake-token";

function d1(sqlite) {
  return {
    prepare(sql) {
      const stmt = sqlite.prepare(sql);
      const make = (params) => ({
        bind: (...more) => make([...params, ...more]),
        run: async () => {
          const r = stmt.run(...params);
          return { meta: { changes: Number(r.changes) } };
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
  return {
    sqlite,
    env: {
      DB: d1(sqlite),
      HUB_WEBHOOK_SECRET: SECRET,
      GITHUB_OWNER: "ParadisLabs",
      OPSHUB_GITHUB_TOKEN: TOKEN,
      ...extra,
    },
  };
}

const post = (path, body, env, headers = {}) =>
  app.request(path, {
    method: "POST",
    headers: { "content-type": "application/json", ...headers },
    body: JSON.stringify(body),
  }, env);

const action = (body, env, headers = {}) =>
  post("/dashboard/action", body, env, { "x-ops-secret": SECRET, ...headers });

async function seedProduction(env, row) {
  await app.request("/dashboard/snapshot", {}, env); // creates tables
  const full = {
    job_id: "job-1",
    studio: "trendscope",
    topic: "test topic",
    status: "awaiting_approval",
    stage: "approval",
    progress: 100,
    detail: "",
    output: "",
    qa: JSON.stringify({ verdict: "pass" }),
    approved_at: null,
    created_at: 1,
    updated_at: 1,
    ...row,
  };
  env.DB.prepare(
    "INSERT INTO productions (job_id, studio, topic, status, stage, progress, detail, output, qa, approved_at, created_at, updated_at) " +
    "VALUES (?,?,?,?,?,?,?,?,?,?,?,?)"
  ).bind(
    full.job_id, full.studio, full.topic, full.status, full.stage, full.progress,
    full.detail, full.output, full.qa, full.approved_at, full.created_at, full.updated_at
  ).run();
}

describe("control authorization", () => {
  test("a write without the secret is rejected", async () => {
    const { env } = makeEnv();
    const res = await post("/dashboard/action", { action: "estop", on: true }, env);
    assert.equal(res.status, 401);
  });

  test("a wrong secret is rejected even in the query string", async () => {
    const { env } = makeEnv();
    const res = await app.request("/dashboard/action?secret=" + encodeURIComponent("nope"), {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ action: "estop", on: true }),
    }, env);
    assert.equal(res.status, 401);
  });

  test("a cross-site browser write is refused", async () => {
    const { env } = makeEnv();
    const res = await action({ action: "estop", on: true }, env, {
      origin: "https://evil.example",
      "sec-fetch-site": "cross-site",
    });
    assert.equal(res.status, 403);
  });

  test("the same-origin browser write is accepted", async () => {
    const { env } = makeEnv();
    const res = await action({ action: "estop", on: false }, env, { origin: "http://localhost" });
    assert.equal(res.status, 200);
  });

  test("the control view needs the secret", async () => {
    const { env } = makeEnv();
    assert.equal((await app.request("/dashboard/control", {}, env)).status, 401);
    const ok = await app.request("/dashboard/control", { headers: { "x-ops-secret": SECRET } }, env);
    assert.equal(ok.status, 200);
    const body = await ok.json();
    assert.equal(body.ok, true);
    assert.ok(Array.isArray(body.connections.items));
  });

  test("misconfiguration fails closed with 503", async () => {
    const sqlite = new DatabaseSync(":memory:");
    const env = { DB: d1(sqlite) };
    const res = await post("/dashboard/action", { action: "estop", on: true }, env);
    assert.equal(res.status, 503);
  });
});

describe("control actions", () => {
  test("unknown action is rejected", async () => {
    const { env } = makeEnv();
    const res = await action({ action: "publish_everything" }, env);
    assert.equal(res.status, 400);
  });

  test("emergency stop blocks dispatch and writes one ledger row", async () => {
    const { env, sqlite } = makeEnv();
    const on = await action({ action: "estop", on: true }, env);
    assert.equal(on.status, 200);
    const res = await action({ action: "dispatch", target: "trendscope" }, env);
    assert.equal(res.status, 409);
    assert.match((await res.json()).error, /emergency stop/);
    const rows = sqlite.prepare("SELECT COUNT(*) AS n FROM jobs WHERE kind = 'emergency_stop'").get();
    assert.equal(rows.n, 1);
  });

  test("dispatch needs a GitHub token, then reports a real failure honestly", async () => {
    const missing = makeEnv({ OPSHUB_GITHUB_TOKEN: "" });
    const noToken = await action({ action: "dispatch", target: "trendscope" }, missing.env);
    assert.equal(noToken.status, 503);

    const { env, sqlite } = makeEnv();
    networkCalls.length = 0;
    const res = await action({ action: "dispatch", target: "trendscope", topic: "t" }, env);
    assert.equal(res.status, 502);
    const body = await res.json();
    assert.equal(body.status, "dispatch_failed");
    assert.equal(body.ok, false);
    // The production row exists because the hub tried, and the failure is not
    // reported as a dispatch success.
    const row = sqlite.prepare("SELECT status FROM productions WHERE job_id = ?").get(body.job_id);
    assert.equal(row.status, "dispatched");
    assert.ok(networkCalls.some((u) => u.includes("/dispatches")));
  });

  test("an unknown target never dispatches", async () => {
    const { env } = makeEnv();
    const res = await action({ action: "dispatch", target: "benji" }, env);
    assert.equal(res.status, 409);
  });

  test("approval honours the QA gate", async () => {
    const { env } = makeEnv();
    await seedProduction(env, { job_id: "pass-1", qa: JSON.stringify({ verdict: "pass" }) });
    await seedProduction(env, { job_id: "fail-1", qa: JSON.stringify({ verdict: "fail" }) });
    await seedProduction(env, { job_id: "synthetic-1", qa: JSON.stringify({ verdict: "pass", synthetic: true }) });
    await seedProduction(env, { job_id: "blocked-1", qa: JSON.stringify({ verdict: "pass", blocking_failures: ["x"] }) });

    const ok = await action({ action: "approve", job_id: "pass-1" }, env);
    assert.equal(ok.status, 200);
    const approved = await ok.json();
    assert.equal(approved.job.status, "approved");
    assert.equal(approved.publishing_enabled, false);

    for (const id of ["fail-1", "synthetic-1", "blocked-1"]) {
      const res = await action({ action: "approve", job_id: id }, env);
      assert.equal(res.status, 409, "approval must refuse " + id);
    }
  });

  test("reject cancels and cancelled is final", async () => {
    const { env, sqlite } = makeEnv();
    await seedProduction(env, { job_id: "rej-1" });
    const res = await action({ action: "reject", job_id: "rej-1" }, env);
    assert.equal(res.status, 200);
    assert.equal((await res.json()).job.status, "cancelled");
    const retry = await action({ action: "retry", job_id: "rej-1" }, env);
    assert.equal(retry.status, 409);
    const count = sqlite.prepare("SELECT COUNT(*) AS n FROM jobs WHERE kind = 'dashboard_action'").get();
    assert.equal(count.n, 1);
  });

  test("retry moves a failed job back to accepted", async () => {
    const { env } = makeEnv();
    await seedProduction(env, { job_id: "retry-1", status: "failed", stage: "rendering", progress: 40 });
    const res = await action({ action: "retry", job_id: "retry-1" }, env);
    assert.equal(res.status, 200);
    const job = (await res.json()).job;
    assert.equal(job.status, "accepted");
    assert.equal(job.stage, "research");
    assert.equal(Number(job.progress), 0);
  });

  test("cancelling a complete job is refused", async () => {
    const { env } = makeEnv();
    await seedProduction(env, { job_id: "done-1", status: "complete" });
    assert.equal((await action({ action: "cancel", job_id: "done-1" }, env)).status, 409);
  });

  test("a malformed job id cannot reach the database", async () => {
    const { env } = makeEnv();
    const res = await action({ action: "cancel", job_id: "../../etc/passwd" }, env);
    assert.equal(res.status, 400);
  });

  test("/connections reports the same registry from Telegram", async () => {
    const { env } = makeEnv();
    const res = await app.request("/_telegram?echo=1", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ message: { chat: { id: 9 }, text: "/connections" } }),
    }, env);
    const body = await res.json();
    assert.match(body.reply, /Connections:/);
    assert.match(body.reply, /GitHub/);
    assert.match(body.reply, /API_KEY_REQUIRED|api_key_required|Needs you/);
    assert.ok(!body.reply.includes(SECRET));
  });

  test("starting and clearing the stop is recorded once per transition", async () => {
    const { env, sqlite } = makeEnv();
    await action({ action: "estop", on: true }, env);
    await action({ action: "estop", on: false }, env);
    const rows = sqlite.prepare("SELECT status FROM jobs WHERE kind = 'emergency_stop' ORDER BY created_at").all();
    assert.equal(rows.length, 2);
    assert.equal(rows[0].status, "stopped");
    assert.equal(rows[1].status, "cleared");
  });
});

describe("probes and artifacts", () => {
  test("the D1 probe is real and network-free", async () => {
    const { env } = makeEnv();
    const res = await post("/dashboard/test-connection", { id: "d1" }, env, { "x-ops-secret": SECRET });
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.equal(body.result.ok, true);
  });

  test("a provider without a probe cannot be tested", async () => {
    const { env } = makeEnv();
    const res = await post("/dashboard/test-connection", { id: "youtube" }, env, { "x-ops-secret": SECRET });
    assert.equal(res.status, 400);
  });

  test("artifact links are signed, expiring, and scoped", async () => {
    const key = "jobs/job-1/final.mp4";
    const exp = Math.floor(Date.now() / 1000) + 600;
    const sig = await signArtifactKey(SECRET, key, exp);
    assert.equal(await artifactSignatureOk(SECRET, key, exp, sig), true);
    assert.equal(await artifactSignatureOk(SECRET, "jobs/job-2/final.mp4", exp, sig), false);
    assert.equal(await artifactSignatureOk("other-secret", key, exp, sig), false);
    const stale = Math.floor(Date.now() / 1000) + 7200;
    assert.equal(await artifactSignatureOk(SECRET, key, stale, await signArtifactKey(SECRET, key, stale)), false);
  });

  test("artifact keys cannot escape jobs/", () => {
    assert.equal(safeArtifactKey("jobs/a/b.mp4"), "jobs/a/b.mp4");
    for (const bad of ["", "/etc/passwd", "jobs/../secret", "jobs/a b", "other/a.mp4", null]) {
      assert.equal(safeArtifactKey(bad), null, "accepted unsafe key: " + bad);
    }
    assert.equal(safeJobId("job-1"), "job-1");
    assert.equal(safeJobId("a/b"), null);
  });

  test("artifact listing requires the secret and a valid job", async () => {
    const { env } = makeEnv();
    const unauth = await app.request("/dashboard/artifacts?job_id=job-1", {}, env);
    assert.equal(unauth.status, 401);
    const bad = await app.request("/dashboard/artifacts?job_id=..%2Fx", { headers: { "x-ops-secret": SECRET } }, env);
    assert.equal(bad.status, 400);
  });
});

describe("derived views", () => {
  test("trading state pairs opens with closes and never invents a price", () => {
    const rows = [
      { type: "trade.opened", payload: JSON.stringify({ trade_id: "XAU|1|100", symbol: "XAUUSD", side: "BUY", tier: "take", entry: 2400, occurred_at: 100 }), received_at: 101 },
      { type: "trade.opened", payload: JSON.stringify({ trade_id: "XAU|-1|200", symbol: "XAUUSD", side: "SELL", tier: "core", entry: 2410, occurred_at: 200 }), received_at: 201 },
      { type: "trade.closed", payload: JSON.stringify({ trade_id: "XAU|1|100", symbol: "XAUUSD", side: "BUY", realized_r: 1.5, occurred_at: 300 }), received_at: 301 },
    ];
    const t = buildTradingState(rows);
    assert.equal(t.closed_count, 1);
    assert.equal(t.open_shadow_positions.length, 1);
    assert.equal(t.open_shadow_positions[0].side, "SELL");
    assert.equal(t.win_rate, 100);
    assert.equal(t.feed, "none");
    assert.equal(t.last_event_at, 300);
    assert.match(t.price_note, /No live market feed/);
  });

  test("a corrupt payload is skipped instead of crashing", () => {
    const t = buildTradingState([{ type: "trade.opened", payload: "{not json", received_at: 1 }]);
    assert.deepEqual(t.open_shadow_positions, []);
  });

  test("publishing queue only carries reviewable jobs and stays disabled", () => {
    const q = buildPublishingQueue([
      { job_id: "a", studio: "trendscope", status: "awaiting_approval", qa_verdict: "pass" },
      { job_id: "b", studio: "trendscope", status: "approved", qa_verdict: "pass" },
      { job_id: "c", studio: "trendscope", status: "running" },
    ]);
    assert.equal(q.items.length, 2);
    assert.equal(q.awaiting, 1);
    assert.equal(q.approved, 1);
    assert.equal(q.publishing_enabled, false);
    const b = q.items.find((i) => i.job_id === "b");
    assert.equal(b.publishable, true);
    assert.equal(b.artifact_prefix, "jobs/b/");
  });

  test("redaction removes secret values from diagnostics", () => {
    const env = { GROQ_API_KEY: "sk-very-secret-value" };
    const out = redact("request failed for sk-very-secret-value (401)", env);
    assert.ok(!out.includes("sk-very-secret-value"));
    assert.match(out, /\*\*\*/);
  });
});

describe("primitives", () => {
  test("secureEquals is constant-time shaped and rejects empties", () => {
    assert.equal(secureEquals("abc", "abc"), true);
    assert.equal(secureEquals("abc", "abd"), false);
    assert.equal(secureEquals("abc", "abcd"), false);
    assert.equal(secureEquals("", ""), false);
    assert.equal(secureEquals(null, null), false);
  });

  test("the limiter allows up to the limit then reports a retry", () => {
    const limiter = createRateLimiter({ limit: 3, windowMs: 1000 });
    for (let i = 0; i < 3; i++) assert.equal(limiter.check("ip", 0).allowed, true);
    const blocked = limiter.check("ip", 10);
    assert.equal(blocked.allowed, false);
    assert.ok(blocked.retry_after_s > 0);
    assert.equal(limiter.check("other", 10).allowed, true);
    assert.equal(limiter.check("ip", 2000).allowed, true);
  });
});
