/** Per-project lifecycle intent, persistence and stale-job recovery. */
import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";

import {
  PROJECTS,
  STALE_AFTER_S,
  buildLifecycle,
  intentBlock,
  jobIsStale,
  lifecycleSummary,
  normalizeIntent,
  projectForRepo,
  projectForStudio,
} from "../worker/lifecycle.js";

const AUTH = "Basic b3BlcmF0b3I6ZGFzaGJvYXJkLXRlc3QtcGFzc3dvcmQ=";
const HEADERS = { authorization: AUTH, "content-type": "application/json" };

function d1(sqlite) {
  return {
    prepare(sql) {
      const stmt = sqlite.prepare(sql);
      const make = (params) => ({
        bind: (...more) => make([...params, ...more]),
        run: async () => {
          const info = stmt.run(...params);
          return { meta: { changes: Number(info.changes), last_row_id: Number(info.lastInsertRowid) } };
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

globalThis.fetch = async (url) => {
  throw new Error("network blocked in tests: " + url);
};
const { default: app } = await import("../worker/index.js");

async function freshEnv() {
  const sqlite = new DatabaseSync(":memory:");
  const env = {
    DB: d1(sqlite),
    DASHBOARD_PASSWORD: "dashboard-test-password",
    HUB_GITHUB_TOKEN: "test-github-token",
    GITHUB_OWNER: "ParadisLabs",
  };
  const warm = await app.request("/dashboard/data", { headers: { authorization: AUTH } }, env);
  assert.equal(warm.status, 200);
  return { sqlite, env };
}

describe("lifecycle registry", () => {
  test("covers every dispatchable project and maps studios", () => {
    for (const repo of ["opshub", "trendscope-studio", "turkish-true-crime-studio",
      "deep-history-studio", "icc-engine", "flip-broker", "rwanda-crypto-access-platform"]) {
      assert.ok(projectForRepo(repo), "missing project for " + repo);
    }
    assert.equal(projectForStudio("trendscope").id, "trendscope-studio");
    assert.equal(projectForStudio("true-crime").id, "turkish-true-crime-studio");
    assert.equal(projectForStudio("deep-history").id, "deep-history-studio");
    assert.equal(PROJECTS.length, 7);
  });

  test("intent defaults to running and blocks only paused/stopped", () => {
    assert.equal(normalizeIntent(null).state, "running");
    assert.equal(normalizeIntent("not json").state, "running");
    assert.equal(intentBlock({ state: "running" }), null);
    assert.match(intentBlock({ state: "paused" }), /paused/);
    assert.match(intentBlock({ state: "stopped" }), /stopped/);
  });

  test("stale detection needs an active status and an old update", () => {
    const now = 10_000_000;
    assert.equal(jobIsStale({ status: "running", updated_at: now - STALE_AFTER_S - 1 }, now), true);
    assert.equal(jobIsStale({ status: "running", updated_at: now - 60 }, now), false);
    assert.equal(jobIsStale({ status: "complete", updated_at: now - STALE_AFTER_S - 1 }, now), false);
    assert.equal(jobIsStale({ status: "running", updated_at: 0 }, now), false);
    assert.equal(jobIsStale({ status: "awaiting_approval", updated_at: now - STALE_AFTER_S - 1 }, now), false);
    assert.equal(jobIsStale({ status: "quality_review", updated_at: now - STALE_AFTER_S - 1 }, now), false);
  });

  test("buildLifecycle separates stale rows from active work", () => {
    const now = 10_000_000;
    const view = buildLifecycle({
      intents: { "icc-engine": { state: "paused", changed_at: 5 } },
      jobs: [
        { job_id: "a", service: "icc-engine", status: "running", updated_at: now - 10 },
        { job_id: "b", service: "icc-engine", status: "running", updated_at: now - STALE_AFTER_S - 5 },
        { job_id: "c", service: "flip-broker", status: "failed", updated_at: now - 10 },
      ],
      productions: [
        { job_id: "p1", studio: "trendscope", status: "quality_review", updated_at: now - 10 },
      ],
      nowS: now,
    });
    const icc = view.projects.find((p) => p.id === "icc-engine");
    assert.equal(icc.state, "paused");
    assert.equal(icc.blocked, true);
    assert.equal(icc.active_jobs, 1);
    assert.deepEqual(icc.stale_jobs.map((j) => j.job_id), ["b"]);
    const studio = view.projects.find((p) => p.id === "trendscope-studio");
    assert.equal(studio.active_jobs, 1);
    const summary = lifecycleSummary(view);
    assert.equal(summary.total, 7);
    assert.equal(summary.stale, 1);
    assert.equal(summary.states.paused, 1);
    assert.equal(summary.failed, 1);
  });
});

describe("lifecycle routes", () => {
  test("require dashboard authentication and fail closed without a password", async () => {
    const unconfigured = await app.request("/dashboard/lifecycle", {}, { DB: d1(new DatabaseSync(":memory:")) });
    assert.equal(unconfigured.status, 503);
    const anonymous = await app.request("/dashboard/lifecycle", {},
      { DB: d1(new DatabaseSync(":memory:")), DASHBOARD_PASSWORD: "dashboard-test-password" });
    assert.equal(anonymous.status, 401);
    const anonymousPost = await app.request("/dashboard/lifecycle/icc-engine", {
      method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ action: "stop" }),
    }, { DB: d1(new DatabaseSync(":memory:")), DASHBOARD_PASSWORD: "dashboard-test-password" });
    assert.equal(anonymousPost.status, 401);
  });

  test("a GET reports intent and never mutates operational state", async () => {
    const { sqlite, env } = await freshEnv();
    const before = sqlite.prepare("SELECT COUNT(*) AS n FROM jobs").get().n;
    const res = await app.request("/dashboard/lifecycle", { headers: { authorization: AUTH } }, env);
    assert.equal(res.status, 200);
    const data = await res.json();
    assert.equal(data.projects.length, 7);
    assert.equal(data.summary.states.running, 7);
    assert.equal(data.summary.stale, 0);
    for (const project of data.projects) {
      assert.equal(project.state, "running");
      assert.equal(project.blocked, false);
      assert.ok(Array.isArray(project.actions));
    }
    assert.equal(sqlite.prepare("SELECT COUNT(*) AS n FROM jobs").get().n, before);
  });

  test("rejects unknown projects and actions", async () => {
    const { env } = await freshEnv();
    const unknown = await app.request("/dashboard/lifecycle/nope", {
      method: "POST", headers: HEADERS, body: JSON.stringify({ action: "pause" }),
    }, env);
    assert.equal(unknown.status, 404);
    const bad = await app.request("/dashboard/lifecycle/icc-engine", {
      method: "POST", headers: HEADERS, body: JSON.stringify({ action: "explode" }),
    }, env);
    assert.equal(bad.status, 400);
  });

  test("pause persists and blocks dispatches for that project only", async () => {
    const { sqlite, env } = await freshEnv();
    const paused = await app.request("/dashboard/lifecycle/icc-engine", {
      method: "POST", headers: HEADERS, body: JSON.stringify({ action: "pause", reason: "maintenance" }),
    }, env);
    assert.equal(paused.status, 200);
    const result = await paused.json();
    assert.equal(result.state, "paused");
    assert.equal(result.previous, "running");

    // Intent survives a new request cycle because it lives in D1.
    const after = await (await app.request("/dashboard/lifecycle", { headers: { authorization: AUTH } }, env)).json();
    const icc = after.projects.find((p) => p.id === "icc-engine");
    assert.equal(icc.state, "paused");
    assert.equal(icc.intent.reason, "maintenance");
    assert.equal(after.summary.blocked, 1);

    const audit = sqlite.prepare("SELECT status, detail FROM jobs WHERE kind = 'lifecycle'").all();
    assert.equal(audit.length, 1);
    assert.equal(audit[0].status, "paused");

    // A paused studio refuses new work; a different studio is still allowed.
    const blocked = await app.request("/dashboard/produce", {
      method: "POST", headers: HEADERS, body: JSON.stringify({ studio: "trendscope", topic: "x" }),
    }, { ...env, DB: env.DB });
    assert.notEqual(blocked.status, 423, "pausing ICC must not block the English studio");
  });

  test("stopped studio blocks produce and resume restores it without starting work", async () => {
    const { env } = await freshEnv();
    const stop = await app.request("/dashboard/lifecycle/trendscope-studio", {
      method: "POST", headers: HEADERS, body: JSON.stringify({ action: "stop" }),
    }, env);
    assert.equal(stop.status, 200);
    assert.equal((await stop.json()).state, "stopped");

    const blocked = await app.request("/dashboard/produce", {
      method: "POST", headers: HEADERS, body: JSON.stringify({ studio: "trendscope", topic: "How tides work" }),
    }, env);
    assert.equal(blocked.status, 423);
    const payload = await blocked.json();
    assert.equal(payload.project, "trendscope-studio");
    assert.equal(payload.state, "stopped");

    const resume = await app.request("/dashboard/lifecycle/trendscope-studio", {
      method: "POST", headers: HEADERS, body: JSON.stringify({ action: "resume" }),
    }, env);
    assert.equal(resume.status, 200);
    const resumed = await resume.json();
    assert.equal(resumed.state, "running");
    assert.match(resumed.message, /nothing was started automatically/);
  });

  test("recover closes only stale rows and leaves fresh work alone", async () => {
    const { sqlite, env } = await freshEnv();
    const now = Math.floor(Date.now() / 1000);
    sqlite.prepare("INSERT INTO jobs (job_id, service, kind, status, detail, url, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?)")
      .run("stale-run", "icc-engine", "scan", "running", "old", "", now - 40000, now - 40000);
    sqlite.prepare("INSERT INTO jobs (job_id, service, kind, status, detail, url, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?)")
      .run("fresh-run", "icc-engine", "scan", "running", "new", "", now, now);
    sqlite.prepare("INSERT INTO productions (job_id, studio, topic, status, stage, progress, detail, output, qa, approved_at, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)")
      .run("stale-production", "trendscope", "old episode", "running", "rendering", 40, "", "", "{}", null, now - 40000, now - 40000);

    const view = await (await app.request("/dashboard/lifecycle", { headers: { authorization: AUTH } }, env)).json();
    const icc = view.projects.find((p) => p.id === "icc-engine");
    assert.deepEqual(icc.stale_jobs.map((j) => j.job_id), ["stale-run"]);
    assert.equal(icc.active_jobs, 1);
    const studioRow = view.projects.find((p) => p.id === "trendscope-studio");
    assert.deepEqual(studioRow.stale_jobs.map((j) => j.job_id), ["stale-production"]);
    assert.equal(view.summary.stale, 2);

    const recovered = await app.request("/dashboard/lifecycle/icc-engine/recover", {
      method: "POST", headers: { authorization: AUTH },
    }, env);
    assert.equal(recovered.status, 200);
    assert.equal((await recovered.json()).recovered, 1);
    assert.equal(sqlite.prepare("SELECT status FROM jobs WHERE job_id = 'stale-run'").get().status, "failed");
    assert.equal(sqlite.prepare("SELECT status FROM jobs WHERE job_id = 'fresh-run'").get().status, "running");
    // The other project's stale row is untouched.
    assert.equal(sqlite.prepare("SELECT status FROM productions WHERE job_id = 'stale-production'").get().status, "running");

    const again = await (await app.request("/dashboard/lifecycle", { headers: { authorization: AUTH } }, env)).json();
    assert.equal(again.projects.find((p) => p.id === "icc-engine").stale_jobs.length, 0);
    assert.equal(again.summary.stale, 1);
  });

  test("recover is a no-op when nothing is stale", async () => {
    const { env } = await freshEnv();
    const res = await app.request("/dashboard/lifecycle/deep-history-studio/recover", {
      method: "POST", headers: { authorization: AUTH },
    }, env);
    assert.equal(res.status, 200);
    assert.equal((await res.json()).recovered, 0);
  });

  test("recover never fails a completed production waiting for approval", async () => {
    const { sqlite, env } = await freshEnv();
    const now = Math.floor(Date.now() / 1000);
    sqlite.prepare("INSERT INTO productions (job_id, studio, topic, status, stage, progress, detail, output, qa, approved_at, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)")
      .run("ep-awaiting", "deep-history", "old episode", "awaiting_approval", "approval", 100, "qa pass", "run", "{\"verdict\":\"pass\"}", null, now - 40000, now - 40000);
    const view = await (await app.request("/dashboard/lifecycle", { headers: { authorization: AUTH } }, env)).json();
    const studio = view.projects.find((p) => p.id === "deep-history-studio");
    assert.equal(studio.active_jobs, 1);
    assert.deepEqual(studio.stale_jobs, []);
    const recovered = await app.request("/dashboard/lifecycle/deep-history-studio/recover", {
      method: "POST", headers: { authorization: AUTH },
    }, env);
    assert.equal(recovered.status, 200);
    assert.equal((await recovered.json()).recovered, 0);
    assert.equal(sqlite.prepare("SELECT status FROM productions WHERE job_id = 'ep-awaiting'").get().status, "awaiting_approval");
  });

  test("dashboard ships lifecycle controls and hides nothing behind page load", async () => {
    const { env } = await freshEnv();
    const res = await app.request("/dashboard", { headers: { authorization: AUTH } }, env);
    assert.equal(res.status, 200);
    const html = await res.text();
    for (const marker of [
      "Project lifecycle", "lifecycle-summary", "function lifecycleAction(",
      "function recoverStale(", "function renderLifecycle(", "loadLifecycle()",
      "Nothing is started, paused or retried because this page loaded.",
    ]) {
      assert.ok(html.includes(marker), "missing marker: " + marker);
    }
    assert.ok(!html.includes("${"), "dashboard must not leak template interpolation");
  });
});
