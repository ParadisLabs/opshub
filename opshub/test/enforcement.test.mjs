/**
 * Operator-intent enforcement, durable rate limits and signed-write freshness.
 *
 * These regressions cover the paths that must not depend on the page being
 * open: Telegram commands, the scheduler sweep and the signed HTTP contract all
 * have to honour the same persisted intent as the dashboard.
 */
import { test, describe, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { DatabaseSync } from "node:sqlite";

import { takeLimit } from "../worker/rate-limit.js";
import { checkSignedWrite, SIGNED_WRITE_TTL_S } from "../worker/signed-write.js";
import { projectConnectionReadiness } from "../worker/lifecycle.js";
import { PROVIDER_CONSUMERS, providerById } from "../worker/providers.js";

const AUTH = "Basic b3BlcmF0b3I6ZGFzaGJvYXJkLXRlc3QtcGFzc3dvcmQ=";
const HEADERS = { authorization: AUTH, "content-type": "application/json" };
const WEBHOOK_SECRET = "webhook-test-secret";
const CRON_SECRET = "cron-test-secret";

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

function sign(raw, secret) {
  return "sha256=" + createHmac("sha256", secret).update(raw).digest("hex");
}

function json(body, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
}

let calls = [];
async function stubFetch(url, init = {}) {
  const target = String(url);
  calls.push({ url: target, method: (init && init.method) || "GET" });
  if (target.includes("api.telegram.org")) return json({ ok: true, result: {} });
  if (target.includes("api.github.com") && target.includes("/actions/runs")) return json({ workflow_runs: [] });
  if (target.includes("api.github.com") && target.includes("/dispatches")) return new Response(null, { status: 204 });
  if (target.includes("api.open-meteo.com")) {
    return json({ timezone: "Europe/Nicosia", current: { time: "2026-12-02T10:00", temperature_2m: 19.4, weather_code: 1 } });
  }
  if (target.includes("api.github.com")) return json({ login: "tester" });
  throw new Error("unexpected network call in test: " + target);
}

const realFetch = globalThis.fetch;
globalThis.fetch = stubFetch;
const { default: app } = await import("../worker/index.js");

function freshEnv() {
  const sqlite = new DatabaseSync(":memory:");
  return {
    sqlite,
    env: {
      DB: d1(sqlite),
      DASHBOARD_PASSWORD: "dashboard-test-password",
      HUB_GITHUB_TOKEN: "test-github-token",
      HUB_WEBHOOK_SECRET: WEBHOOK_SECRET,
      HUB_CRON_SECRET: CRON_SECRET,
      TELEGRAM_WEBHOOK_SECRET: "tg-secret",
      TELEGRAM_BOT_TOKEN: "123:abc",
      TELEGRAM_CHAT_ID: "4242",
    },
  };
}

async function setIntent(env, projectId, action) {
  const res = await app.request(
    `/dashboard/lifecycle/${projectId}`,
    { method: "POST", headers: HEADERS, body: JSON.stringify({ action }) },
    env,
  );
  assert.equal(res.status, 200);
  return res.json();
}

async function telegram(env, text) {
  return app.request(
    "/telegram",
    {
      method: "POST",
      headers: { "content-type": "application/json", "x-telegram-bot-api-secret-token": "tg-secret" },
      body: JSON.stringify({ message: { chat: { id: 4242 }, text } }),
    },
    env,
  );
}

describe("telegram dispatch honours per-project intent", () => {
  beforeEach(() => { calls = []; });

  test("a paused studio is refused and nothing is dispatched", async () => {
    const { env } = freshEnv();
    await setIntent(env, "trendscope-studio", "pause");
    const res = await telegram(env, "/run trendscope");
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.match(String(body.reply), /blocked/i);
    assert.match(String(body.reply), /paused/i);
    assert.equal(calls.filter((c) => c.url.includes("trendscope-studio/dispatches")).length, 0);
  });

  test("resuming the project allows the dispatch again", async () => {
    const { env } = freshEnv();
    await setIntent(env, "trendscope-studio", "pause");
    await setIntent(env, "trendscope-studio", "resume");
    const res = await telegram(env, "/run trendscope");
    const body = await res.json();
    assert.doesNotMatch(String(body.reply), /blocked/i);
    assert.equal(calls.filter((c) => c.url.includes("trendscope-studio/dispatches")).length, 1);
  });

  test("/sync flip respects the Flip project intent", async () => {
    const { env } = freshEnv();
    await setIntent(env, "flip-broker", "stop");
    const res = await telegram(env, "/sync flip");
    const body = await res.json();
    assert.match(String(body.reply), /blocked/i);
    assert.equal(calls.filter((c) => c.url.includes("flip-broker/dispatches")).length, 0);
  });
});

describe("scheduler sweep honours per-project intent", () => {
  beforeEach(() => { calls = []; });

  test("a paused icc-engine is not self-healed by the cron", async () => {
    const { env } = freshEnv();
    await setIntent(env, "icc-engine", "pause");
    calls = [];
    const raw = "{}";
    const res = await app.request(
      "/sweep",
      { method: "POST", headers: { "content-type": "application/json", "x-hub-cron-signature": sign(raw, CRON_SECRET) }, body: raw },
      env,
    );
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.equal(body.icc, "project_paused");
    assert.equal(calls.filter((c) => c.url.includes("icc-engine/dispatches")).length, 0);
  });
});

describe("global stop blocks every dispatch path", () => {
  beforeEach(() => { calls = []; });

  test("dashboard dispatch routes refuse with 423 and no GitHub call", async () => {
    const { env } = freshEnv();
    const stop = await app.request("/dashboard/stop", { method: "POST", headers: HEADERS }, env);
    assert.equal(stop.status, 200);
    const routes = [
      ["/dashboard/produce", { studio: "trendscope", topic: "blocked" }],
      ["/dashboard/series/series-missing/episodes", { topic: "blocked" }],
      ["/dashboard/icc/run", {}],
      ["/dashboard/sync/flip", {}],
      ["/dashboard/deals/search", {}],
      ["/dashboard/deals/deal-1/status", { status: "contacted" }],
      ["/dashboard/workflows/trendscope-studio/123/retry", {}],
      ["/debug-dispatch", { repo: "trendscope-studio" }],
    ];
    for (const [path, body] of routes) {
      const res = await app.request(path, {
        method: "POST", headers: HEADERS, body: JSON.stringify(body),
      }, env);
      assert.equal(res.status, 423, path + " must be blocked by global stop");
      const payload = await res.json();
      assert.match(String(payload.error), /global stop/i, path + " should name global stop");
    }
    assert.equal(calls.filter((c) => c.url.includes("/dispatches")).length, 0,
      "no dashboard route may dispatch while globally stopped");
  });

  test("signed dispatch and legacy emit refuse while globally stopped", async () => {
    const { sqlite, env } = freshEnv();
    await app.request("/dashboard/stop", { method: "POST", headers: HEADERS }, env);
    const dispatchRaw = JSON.stringify({ studio: "trendscope", job_id: "stop-job-1", topic: "blocked" });
    const dispatchRes = await app.request(
      "/dispatch",
      { method: "POST", headers: { "content-type": "application/json", "x-hub-signature-256": sign(dispatchRaw, WEBHOOK_SECRET) }, body: dispatchRaw },
      env,
    );
    assert.equal(dispatchRes.status, 423, "signed /dispatch must honour global stop");
    assert.match(String((await dispatchRes.json()).error), /global stop/i);

    const emitRaw = JSON.stringify({ repo: "trendscope-studio", client_payload: { job_id: "stop-job-2" } });
    const emitRes = await app.request(
      "/emit",
      { method: "POST", headers: { "content-type": "application/json", "x-hub-signature-256": sign(emitRaw, WEBHOOK_SECRET) }, body: emitRaw },
      env,
    );
    assert.equal(emitRes.status, 200);
    assert.equal((await emitRes.json()).dispatch, "blocked_global_stop");
    assert.equal(calls.filter((c) => c.url.includes("/dispatches")).length, 0);
    const jobs = sqlite.prepare("SELECT COUNT(*) AS n FROM productions WHERE job_id = 'stop-job-1'").get();
    assert.equal(jobs.n, 0, "blocked signed dispatch must not create a production");
  });

  test("Telegram commands and scheduler sweep refuse while globally stopped", async () => {
    const { env } = freshEnv();
    await app.request("/dashboard/stop", { method: "POST", headers: HEADERS }, env);
    const run = await telegram(env, "/run trendscope");
    const runBody = await run.json();
    assert.match(String(runBody.reply), /global stop/i);
    const sync = await telegram(env, "/sync flip");
    assert.match(String((await sync.json()).reply), /global stop/i);

    const raw = "{}";
    const sweep = await app.request(
      "/sweep",
      { method: "POST", headers: { "content-type": "application/json", "x-hub-cron-signature": sign(raw, CRON_SECRET) }, body: raw },
      env,
    );
    assert.equal(sweep.status, 200);
    const body = await sweep.json();
    assert.equal(body.global_stop, true);
    assert.equal(body.icc, "global_stop");
    assert.equal(calls.filter((c) => c.url.includes("/dispatches")).length, 0,
      "Telegram and scheduler may not dispatch while globally stopped");
  });

  test("resume unlocks manual dispatch again", async () => {
    const { env } = freshEnv();
    await app.request("/dashboard/stop", { method: "POST", headers: HEADERS }, env);
    const resume = await app.request("/dashboard/resume", { method: "POST", headers: HEADERS }, env);
    assert.equal(resume.status, 200);
    const res = await app.request(
      "/dashboard/produce",
      { method: "POST", headers: HEADERS, body: JSON.stringify({ studio: "trendscope", topic: "unlocked" }) },
      env,
    );
    assert.equal(res.status, 202);
    assert.equal(calls.filter((c) => c.url.includes("trendscope-studio/dispatches")).length, 1);
  });
});

describe("signed-write freshness", () => {
  const verifySignature = async (rawBody, header, secret) => {
    const expected = sign(rawBody, secret);
    if (!header || header.length !== expected.length) return false;
    let diff = 0;
    for (let i = 0; i < header.length; i++) diff |= header.charCodeAt(i) ^ expected.charCodeAt(i);
    return diff === 0;
  };

  test("a timestamped signature is accepted inside the window", async () => {
    const now = 1_700_000_000;
    const out = await checkSignedWrite({
      verifySignature, raw: "{\"a\":1}", signature: sign(`${now}.{"a":1}`, WEBHOOK_SECRET),
      timestamp: String(now), secret: WEBHOOK_SECRET, nowS: now,
    });
    assert.equal(out.ok, true);
    assert.equal(out.fresh, true);
  });

  test("a replayed request outside the window is refused", async () => {
    const now = 1_700_000_000;
    const out = await checkSignedWrite({
      verifySignature, raw: "{\"a\":1}", signature: sign(`${now}.{"a":1}`, WEBHOOK_SECRET),
      timestamp: String(now), secret: WEBHOOK_SECRET, nowS: now + SIGNED_WRITE_TTL_S + 1,
    });
    assert.equal(out.ok, false);
    assert.match(out.error, /stale/i);
  });

  test("a signature over the body only is not accepted when a timestamp is claimed", async () => {
    const now = 1_700_000_000;
    const out = await checkSignedWrite({
      verifySignature, raw: "{\"a\":1}", signature: sign("{\"a\":1}", WEBHOOK_SECRET),
      timestamp: String(now), secret: WEBHOOK_SECRET, nowS: now,
    });
    assert.equal(out.ok, false);
  });

  test("legacy body-only signatures still work and are marked not fresh", async () => {
    const out = await checkSignedWrite({
      verifySignature, raw: "{\"a\":1}", signature: sign("{\"a\":1}", WEBHOOK_SECRET),
      secret: WEBHOOK_SECRET,
    });
    assert.equal(out.ok, true);
    assert.equal(out.fresh, false);
  });
});

describe("ingest route uses the timestamped window", () => {
  beforeEach(() => { calls = []; });

  test("fresh signed event is stored once; a stale replay is refused", async () => {
    const { env } = freshEnv();
    const raw = JSON.stringify({ event_id: "e-1", type: "studio.ready", repo: "trendscope-studio" });
    const now = Math.floor(Date.now() / 1000);

    const fresh = await app.request(
      "/ingest",
      {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-hub-timestamp": String(now),
          "x-hub-signature-256": sign(`${now}.${raw}`, WEBHOOK_SECRET),
        },
        body: raw,
      },
      env,
    );
    assert.equal(fresh.status, 200);
    assert.equal((await fresh.json()).stored, true);

    const staleTs = now - SIGNED_WRITE_TTL_S - 60;
    const stale = await app.request(
      "/ingest",
      {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-hub-timestamp": String(staleTs),
          "x-hub-signature-256": sign(`${staleTs}.${raw}`, WEBHOOK_SECRET),
        },
        body: raw,
      },
      env,
    );
    assert.equal(stale.status, 401);
    assert.match((await stale.json()).error, /stale/i);
  });
});

describe("durable rate limits", () => {
  test("counts per key and refuses after the limit", async () => {
    const sqlite = new DatabaseSync(":memory:");
    const db = d1(sqlite);
    const now = 1_700_000_000;
    const results = [];
    for (let i = 0; i < 4; i++) {
      results.push(await takeLimit(db, { key: "k", limit: 3, windowS: 60, nowS: now }));
    }
    assert.deepEqual(results.map((r) => r.allowed), [true, true, true, false]);
    assert.equal(results[3].durable, true);
    assert.equal(results[3].retry_after_s, 60 - (1_700_000_000 % 60));
    // A different key has its own window.
    const other = await takeLimit(db, { key: "other", limit: 3, windowS: 60, nowS: now });
    assert.equal(other.allowed, true);
    // The next window starts clean.
    const next = await takeLimit(db, { key: "k", limit: 3, windowS: 60, nowS: now + 60 });
    assert.equal(next.allowed, true);
  });

  test("produce refuses the eleventh request in a minute", async () => {
    const { env } = freshEnv();
    let statuses = [];
    // Pin the clock so the loop cannot cross a 60-second window boundary.
    const realNow = Date.now;
    Date.now = () => 1_800_000_000_000;
    try {
      for (let i = 0; i < 11; i++) {
        const res = await app.request(
          "/dashboard/produce",
          { method: "POST", headers: HEADERS, body: JSON.stringify({ studio: "trendscope", topic: "topic " + i }) },
          env,
        );
        statuses.push(res.status);
      }
    } finally {
      Date.now = realNow;
    }
    assert.deepEqual(statuses.slice(0, 10).every((s) => s === 200 || s === 202), true);
    assert.equal(statuses[10], 429);
  });
});

describe("connection readiness is consumed by projects", () => {
  test("every declared consumer is a registered project id", () => {
    const ids = new Set(["opshub", "trendscope-studio", "turkish-true-crime-studio", "deep-history-studio",
      "icc-engine", "flip-broker", "rwanda-crypto-access-platform"]);
    for (const [provider, consumers] of Object.entries(PROVIDER_CONSUMERS)) {
      assert.ok(providerById(provider), "unknown provider in consumer map: " + provider);
      assert.ok(consumers.length > 0, "no consumer for " + provider);
      for (const consumer of consumers) assert.ok(ids.has(consumer), `${provider} lists unknown project ${consumer}`);
    }
  });

  test("a studio is only ready when its required and any-of providers are verified", () => {
    const none = projectConnectionReadiness("trendscope-studio", []);
    assert.equal(none.ready, false);
    assert.deepEqual(none.required_missing, ["github-actions"]);
    assert.deepEqual(none.any_of_missing, [["groq", "gemini"]]);

    const partial = projectConnectionReadiness("trendscope-studio", ["github-actions", "groq"]);
    assert.equal(partial.ready, true);
    assert.equal(partial.publishing_ready, false);

    const publish = projectConnectionReadiness("trendscope-studio", [
      "github-actions", "gemini", "google-youtube", "tiktok", "meta", "postiz",
    ]);
    assert.equal(publish.publishing_ready, true);
  });

  test("the connections endpoint reports per-project gaps and consumers", async () => {
    const { env } = freshEnv();
    const res = await app.request("/dashboard/connections", { headers: { authorization: AUTH } }, env);
    assert.equal(res.status, 200);
    const body = await res.json();
    const ids = body.providers.map((p) => p.id);
    assert.ok(ids.includes("cloudflare"));
    assert.ok(ids.includes("open-meteo"));
    const youtube = body.providers.find((p) => p.id === "google-youtube");
    assert.deepEqual(youtube.consumers, PROVIDER_CONSUMERS["google-youtube"]);
    const studio = body.projects.find((p) => p.id === "trendscope-studio");
    assert.equal(studio.ready, false);
    assert.ok(studio.required_missing.includes("github-actions"));
    assert.ok(body.summary.projects_incomplete.includes("trendscope-studio"));
  });

  test("keyless Open-Meteo needs no secret and verifies with a live call", async () => {
    const { env } = freshEnv();
    const before = await app.request("/dashboard/connections", { headers: { authorization: AUTH } }, env);
    const beforeBody = await before.json();
    const card = beforeBody.providers.find((p) => p.id === "open-meteo");
    assert.equal(card.mode, "public");
    assert.equal(card.keyless, true);
    assert.equal(card.can_connect, false);
    assert.equal(card.can_verify, true);
    assert.deepEqual(card.missing_env, []);

    const res = await app.request(
      "/dashboard/connections/open-meteo/verify",
      { method: "POST", headers: { authorization: AUTH } },
      env,
    );
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.equal(body.state, "verified");
  });
});

describe("signed dispatch reports unverified capabilities", () => {
  test("dispatch succeeds but names the missing providers", async () => {
    const { env } = freshEnv();
    const raw = JSON.stringify({ studio: "trendscope", job_id: "job-cap-1", topic: "t" });
    const res = await app.request(
      "/dispatch",
      { method: "POST", headers: { "content-type": "application/json", "x-hub-signature-256": sign(raw, WEBHOOK_SECRET) }, body: raw },
      env,
    );
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.equal(body.status, "dispatched");
    assert.ok(Array.isArray(body.warnings));
    assert.match(body.warnings.join(" "), /unverified providers/i);
    assert.equal(body.capabilities.ready, false);
  });
});

process.on("exit", () => { globalThis.fetch = realFetch; });
