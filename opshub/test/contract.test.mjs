/**
 * Cross-repository contract tests.
 *
 * The fixtures below are the exact payloads the studios build:
 *   - jobs:   faceless-studio/job_report.py, deep-history-studio/job_report.py
 *   - events: each studio's hub.py `emit()` (schema_version 1, stable event_id)
 *
 * Pinning both ends of the wire here means a change to either side that would
 * silently break the ecosystem fails a test instead of failing in production.
 * Network is blocked; every call hits the real Hono worker over in-memory D1.
 */

import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { createHmac } from "node:crypto";

globalThis.fetch = async (url) => {
  throw new Error("network blocked in tests: " + url);
};

const app = (await import("../worker/index.js")).default;
const SECRET = "contract-secret";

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

function makeEnv() {
  const sqlite = new DatabaseSync(":memory:");
  return {
    sqlite,
    env: {
      DB: d1(sqlite),
      HUB_WEBHOOK_SECRET: SECRET,
      GITHUB_OWNER: "ParadisLabs",
      TELEGRAM_BOT_TOKEN: "",
    },
  };
}

const sign = (raw) => "sha256=" + createHmac("sha256", SECRET).update(raw).digest("hex");

const signedPost = (path, obj, env) => {
  const raw = JSON.stringify(obj);
  return app.request(path, {
    method: "POST",
    headers: { "content-type": "application/json", "x-hub-signature-256": sign(raw) },
    body: raw,
  }, env);
};

/** Byte-for-byte the payload of job_report.report() in the two studios. */
function jobStatusFixture(studio, overrides = {}) {
  return {
    schema_version: "1.0",
    job_id: "job-contract-1",
    studio,
    status: "running",
    stage: "research",
    progress: 5,
    detail: "pipeline starting",
    output: "",
    qa: {},
    reported_at: Math.floor(Date.now() / 1000),
    ...overrides,
  };
}

/** Byte-for-byte the envelope of hub.emit() in the studios. */
function eventFixture(overrides = {}) {
  return {
    schema_version: 1,
    type: "content.episode_ready",
    source: "studio",
    series_id: "life-at-every-level",
    channel_name: "faceless-studio",
    occurred_at: Math.floor(Date.now() / 1000),
    episode_number: 3,
    event_id: "studio-life-at-every-level-episode_ready-ep3",
    title: "Episode 3",
    ...overrides,
  };
}

async function createJob(env, studio = "trendscope") {
  const res = await signedPost("/jobs", {
    schema_version: "1.0", job_id: "job-contract-1", studio,
    status: "dispatched", stage: "research",
  }, env);
  assert.equal(res.status, 200);
  return res.json();
}

describe("contract: studio status updates reach the hub", () => {
  for (const studio of ["trendscope", "deep-history", "true-crime"]) {
    test(`${studio} can create and advance its own job`, async () => {
      const { env } = makeEnv();
      const created = await createJob(env, studio);
      assert.equal(created.created, true);
      assert.equal(created.job.studio, studio);

      const res = await signedPost("/jobs/job-contract-1/status",
        jobStatusFixture(studio, { status: "running", stage: "research", progress: 5 }), env);
      assert.equal(res.status, 200);
      const body = await res.json();
      assert.equal(body.job.status, "running");
      assert.equal(body.job.progress, 5);
    });
  }

  test("duplicate creation is idempotent, not a second job", async () => {
    const { env } = makeEnv();
    await createJob(env);
    const again = await createJob(env);
    assert.equal(again.created, false);
    assert.equal(again.status, "duplicate");
  });

  test("a replayed status update does not duplicate the ledger", async () => {
    const { env, sqlite } = makeEnv();
    await createJob(env);
    const update = jobStatusFixture("trendscope", { status: "running", stage: "assets", progress: 40 });
    await signedPost("/jobs/job-contract-1/status", update, env);
    await signedPost("/jobs/job-contract-1/status", update, env);
    const n = sqlite.prepare("SELECT COUNT(*) AS n FROM jobs WHERE kind = 'production_status'").get().n;
    assert.equal(n, 1);
  });

  test("a status update for an unknown job is refused", async () => {
    const { env } = makeEnv();
    await createJob(env);
    const res = await signedPost("/jobs/nope/status", jobStatusFixture("trendscope"), env);
    assert.equal(res.status, 404);
  });

  test("contract drift is rejected: unknown stage and unknown status", async () => {
    const { env } = makeEnv();
    await createJob(env);
    const stage = await signedPost("/jobs/job-contract-1/status",
      jobStatusFixture("trendscope", { stage: "teleporting" }), env);
    assert.equal(stage.status, 400);
    const status = await signedPost("/jobs/job-contract-1/status",
      jobStatusFixture("trendscope", { status: "vibing" }), env);
    assert.equal(status.status, 400);
  });

  test("an unsigned or wrongly signed studio call is refused", async () => {
    const { env } = makeEnv();
    await createJob(env);
    const raw = JSON.stringify(jobStatusFixture("trendscope"));
    const unsigned = await app.request("/jobs/job-contract-1/status", {
      method: "POST", headers: { "content-type": "application/json" }, body: raw,
    }, env);
    assert.equal(unsigned.status, 401);
    const forged = await app.request("/jobs/job-contract-1/status", {
      method: "POST",
      headers: { "content-type": "application/json", "x-hub-signature-256": sign(raw + "x") },
      body: raw,
    }, env);
    assert.equal(forged.status, 401);
  });

  test("cancel stays final even if the studio keeps reporting", async () => {
    const { env } = makeEnv();
    await createJob(env);
    await signedPost("/jobs/job-contract-1/cancel", { reason: "operator" }, env);
    const res = await signedPost("/jobs/job-contract-1/status",
      jobStatusFixture("trendscope", { status: "running" }), env);
    assert.equal(res.status, 409);
  });

  test("a passing QA report is carried through unchanged", async () => {
    const { env } = makeEnv();
    await createJob(env);
    const qa = { verdict: "pass", blocking_failures: [], synthetic: false, publishable: true };
    const res = await signedPost("/jobs/job-contract-1/status",
      jobStatusFixture("trendscope", { status: "quality_review", stage: "qa", progress: 90, qa }), env);
    const body = await res.json();
    assert.deepEqual(body.job.qa, qa);
  });
});

describe("contract: studio content events reach the hub", () => {
  test("the real hub.py envelope is accepted and stored once", async () => {
    const { env, sqlite } = makeEnv();
    const first = await signedPost("/ingest", eventFixture(), env);
    assert.equal(first.status, 200);
    const replay = await signedPost("/ingest", eventFixture(), env);

    const rows = sqlite.prepare("SELECT COUNT(*) AS n FROM events").get().n;
    assert.equal(rows, 1, "a replayed event_id must not be stored twice");
    assert.equal((await replay.json()).stored, false);
  });

  test("a re-signed but replayed event is still idempotent (event_id is the key)", async () => {
    const { env, sqlite } = makeEnv();
    await signedPost("/ingest", eventFixture(), env);
    await new Promise((r) => setTimeout(r, 5));
    await signedPost("/ingest", eventFixture({ occurred_at: Math.floor(Date.now() / 1000) }), env);
    assert.equal(sqlite.prepare("SELECT COUNT(*) AS n FROM events").get().n, 1);
  });

  test("a forged studio event is refused before it reaches the database", async () => {
    const { env, sqlite } = makeEnv();
    const raw = JSON.stringify(eventFixture());
    const res = await app.request("/ingest", {
      method: "POST",
      headers: { "content-type": "application/json", "x-hub-signature-256": "sha256=deadbeef" },
      body: raw,
    }, env);
    assert.equal(res.status, 401);
    // A refused event must leave no trace: the ledger holds only the one
    // legitimate event that follows it.
    await signedPost("/ingest", eventFixture({ event_id: "legit-1" }), env);
    const rows = sqlite.prepare("SELECT event_id FROM events").all();
    assert.deepEqual(rows.map((r) => r.event_id), ["legit-1"]);
  });

  test("every studio channel can report independently", async () => {
    const { env, sqlite } = makeEnv();
    const channels = [
      ["faceless-studio", "studio-a-ep1"],
      ["faceless-turkce-studio", "studio-b-ep1"],
      ["deep-history-studio", "studio-c-ep1"],
    ];
    for (const [channel, event_id] of channels) {
      const res = await signedPost("/ingest",
        eventFixture({ channel_name: channel, event_id }), env);
      assert.equal(res.status, 200);
    }
    assert.equal(sqlite.prepare("SELECT COUNT(*) AS n FROM events").get().n, 3);
  });
});
