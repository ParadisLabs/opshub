/**
 * Command-centre gateway regression suite: dashboard wiring, AI provider
 * fallback/live verification, Web Research provenance, Business Flip decisions
 * and the shared publishing-request record.
 *
 * Network is always stubbed; no provider is contacted from tests.
 */
import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";

const app = (await import("../worker/index.js")).default;
const { verifyProviders, complete } = await import("../worker/ai.js");
const { runResearch, stripHtml, pageTitle } = await import("../worker/research.js");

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
const JSON_HEADERS = { ...AUTH, "content-type": "application/json" };

function stubFetch(handler) {
  const previous = globalThis.fetch;
  globalThis.fetch = handler;
  return () => { globalThis.fetch = previous; };
}

describe("dashboard control wiring", () => {
  test("every static control with an id has a handler attached", async () => {
    const res = await app.request("/dashboard", { headers: AUTH }, {
      DB: d1(new DatabaseSync(":memory:")), DASHBOARD_PASSWORD: "dashboard-test-password",
    });
    const html = await res.text();
    const ids = [...html.matchAll(/<button[^>]*\bid="([a-z0-9-]+)"/g)].map((m) => m[1]);
    // The upload trigger is intentionally inert: publishing is disabled.
    const inert = new Set(["publish-trigger"]);
    const missing = ids.filter((id) => !inert.has(id) && !html.includes('byId("' + id + '").addEventListener'));
    assert.deepEqual(missing, [], "button(s) rendered without a click handler: " + missing.join(", "));
    for (const id of ["schedule-create", "research-run"]) {
      assert.ok(ids.includes(id), "dashboard should render " + id);
      assert.ok(html.includes('byId("' + id + '").addEventListener'), id + " must be wired");
    }
    assert.ok(html.includes("function createSchedule()"), "the create handler must exist in the page");
    assert.ok(html.includes("function syncScheduleFields()"), "recurrence fields should stay consistent");
  });

  test("the schedules and research views are real, navigable panels", async () => {
    const res = await app.request("/dashboard", { headers: AUTH }, {
      DB: d1(new DatabaseSync(":memory:")), DASHBOARD_PASSWORD: "dashboard-test-password",
    });
    const html = await res.text();
    for (const view of ["schedules", "research"]) {
      assert.ok(html.includes('data-view-target="' + view + '"'), "missing nav tab: " + view);
      assert.ok(html.includes('data-view="' + view + '"'), "missing panel: " + view);
    }
    assert.ok(html.includes("Web Research Centre"));
    assert.ok(html.includes("No CAPTCHA, paywall, login or rate limit is bypassed"));
  });
});

describe("AI provider gateway", () => {
  const geminiOk = () => new Response(JSON.stringify({
    candidates: [{ content: { parts: [{ text: "OK" }] } }],
    usageMetadata: { totalTokenCount: 9 },
  }), { status: 200, headers: { "content-type": "application/json" } });

  test("gemini answers first when both providers are configured", async () => {
    const restore = stubFetch(async (url) => {
      assert.match(String(url), /generativelanguage\.googleapis\.com/);
      return geminiOk();
    });
    try {
      const result = await complete({ GEMINI_API_KEY: "g-key", GROQ_API_KEY: "q-key" }, {
        messages: [{ role: "user", content: "hello" }], maxTokens: 10,
      });
      assert.equal(result.ok, true);
      assert.equal(result.provider, "gemini");
      assert.equal(result.model, "gemini-flash-lite-latest");
      assert.equal(result.text, "OK");
      assert.equal(result.fallback_used, false);
    } finally { restore(); }
  });

  test("a failing primary provider falls back automatically", async () => {
    const seen = [];
    const restore = stubFetch(async (url) => {
      const target = String(url);
      seen.push(target);
      if (target.includes("generativelanguage")) {
        return new Response(JSON.stringify({ error: { message: "API key not valid" } }), { status: 401 });
      }
      assert.match(target, /api\.groq\.com/);
      return new Response(JSON.stringify({ choices: [{ message: { content: "fallback answer" } }] }), {
        status: 200, headers: { "content-type": "application/json", "x-ratelimit-remaining-requests": "42" },
      });
    });
    try {
      const result = await complete({ GEMINI_API_KEY: "g-key", GROQ_API_KEY: "q-key" }, {
        messages: [{ role: "user", content: "hello" }],
      });
      assert.equal(result.ok, true);
      assert.equal(result.provider, "groq");
      assert.equal(result.text, "fallback answer");
      assert.equal(result.fallback_used, true);
      assert.ok(seen.some((u) => u.includes("groq")));
    } finally { restore(); }
  });

  test("malformed provider responses fail closed instead of returning invented text", async () => {
    const restore = stubFetch(async (url) => {
      const target = String(url);
      if (target.includes("generativelanguage")) {
        // 200 with a body that has no candidates and no text.
        return new Response(JSON.stringify({ candidates: [] }), { status: 200, headers: { "content-type": "application/json" } });
      }
      assert.match(target, /api\.groq\.com/);
      return new Response("not json at all", { status: 200, headers: { "content-type": "text/plain" } });
    });
    try {
      const result = await complete({ GEMINI_API_KEY: "g-key", GROQ_API_KEY: "q-key" }, {
        messages: [{ role: "user", content: "hello" }], maxTokens: 10,
      });
      assert.equal(result.ok, false);
      assert.equal(result.text, undefined, "no text may be fabricated from a malformed response");
      assert.equal(result.attempts.length, 2, "both configured providers should be attempted exactly once");
      assert.match(String(result.error), /failed/i);
    } finally { restore(); }
  });

  test("verifyProviders records real outcomes and never returns key material", async () => {
    const sqlite = new DatabaseSync(":memory:");
    const db = d1(sqlite);
    const restore = stubFetch(async (url) => {
      if (String(url).includes("generativelanguage")) {
        return new Response(JSON.stringify({ error: { message: "quota exceeded for key g-key" } }), { status: 429 });
      }
      return new Response(JSON.stringify({ choices: [{ message: { content: "OK" } }] }), { status: 200 });
    });
    try {
      const result = await verifyProviders({ GEMINI_API_KEY: "g-key", GROQ_API_KEY: "q-key" }, db);
      assert.equal(result.verified, true);
      assert.deepEqual(result.operational, ["groq"]);
      assert.equal(result.degraded, true);
      const gemini = result.providers.find((p) => p.provider === "gemini");
      assert.equal(gemini.status, "failed");
      assert.equal(gemini.attempts[0].status, 429);
      assert.ok(!JSON.stringify(result).includes("g-key"), "provider key must be scrubbed from errors");
      const health = sqlite.prepare("SELECT provider, status, successes, failures FROM ai_provider_health ORDER BY provider").all();
      assert.equal(health.length, 2);
      assert.equal(health.find((row) => row.provider === "groq").successes, 1);
      assert.equal(health.find((row) => row.provider === "gemini").failures, 1);
      // The shape of the stored value is reported, the value never is. Gemini
      // key formats vary, so only Groq asserts a prefix.
      assert.equal(gemini.key_format, null);
      const groq = result.providers.find((p) => p.provider === "groq");
      assert.deepEqual(groq.key_format, { expected_prefix: "gsk_", matches: false });
    } finally { restore(); }
  });

  test("an unconfigured provider is reported, never guessed", async () => {
    const result = await verifyProviders({}, d1(new DatabaseSync(":memory:")));
    assert.equal(result.verified, false);
    for (const provider of result.providers) {
      assert.equal(provider.status, "not_configured");
      assert.ok(provider.missing_env);
    }
  });

  test("the authenticated verification route is gated and does not leak secrets", async () => {
    const env = { DB: d1(new DatabaseSync(":memory:")), DASHBOARD_PASSWORD: "dashboard-test-password", GROQ_API_KEY: "super-secret-groq" };
    const unauth = await app.request("/dashboard/ai/verify", { method: "POST" }, env);
    assert.equal(unauth.status, 401);
    const restore = stubFetch(async () => new Response(JSON.stringify({ choices: [{ message: { content: "OK" } }] }), { status: 200 }));
    try {
      const res = await app.request("/dashboard/ai/verify", { method: "POST", headers: AUTH }, env);
      assert.equal(res.status, 200);
      const body = await res.json();
      assert.deepEqual(body.operational, ["groq"]);
      assert.equal(body.secrets_exposed, false);
      assert.ok(!JSON.stringify(body).includes("super-secret-groq"));
      assert.deepEqual(body.providers.find((p) => p.provider === "groq").key_format, { expected_prefix: "gsk_", matches: false });
    } finally { restore(); }
  });
});

describe("Web Research Gateway", () => {
  test("strips markup and reads the page title", () => {
    const html = "<html><head><title>Solar &amp; Wind</title><style>p{}</style></head><body><script>x()</script><p>Hello   world</p></body></html>";
    assert.equal(pageTitle(html, "fallback"), "Solar & Wind");
    assert.equal(stripHtml(html), "Solar & Wind Hello world");
  });

  test("stores each source with provenance and refuses private targets", async () => {
    const sqlite = new DatabaseSync(":memory:");
    const db = d1(sqlite);
    const env = { DB: db, DASHBOARD_PASSWORD: "dashboard-test-password" };
    await app.request("/dashboard/data", { headers: AUTH }, env);
    const restore = stubFetch(async (url) => {
      assert.match(String(url), /^https:\/\/en\.wikipedia\.org\/wiki\//);
      return new Response("<html><head><title>Cyprus</title></head><body><p>Cyprus is an island in the eastern Mediterranean.</p></body></html>", {
        status: 200, headers: { "content-type": "text/html" },
      });
    });
    try {
      const res = await app.request("/dashboard/research", {
        method: "POST", headers: JSON_HEADERS,
        body: JSON.stringify({ query: "Cyprus electricity prices", project: "icc", urls: ["http://localhost/admin", "https://en.wikipedia.org/wiki/Cyprus"] }),
      }, env);
      assert.equal(res.status, 202);
      const body = await res.json();
      assert.equal(body.ok, true);
      assert.equal(body.sources.length, 1, "only the public https source is fetched");
      assert.equal(body.sources[0].title, "Cyprus");
      const stored = sqlite.prepare("SELECT url, title, retrieved_at, content_hash FROM research_sources").all();
      assert.equal(stored.length, 1);
      assert.match(stored[0].content_hash, /^[a-f0-9]{64}$/);
      assert.ok(stored[0].retrieved_at > 0);
      const job = sqlite.prepare("SELECT project, status, source_count FROM research_jobs").get();
      assert.equal(job.project, "icc");
      assert.equal(job.status, "complete");
      assert.equal(job.source_count, 1);

      const listed = await app.request("/dashboard/research?project=icc", { headers: AUTH }, env);
      assert.equal(listed.status, 200);
      const data = await listed.json();
      assert.equal(data.jobs.length, 1);
      assert.equal(data.jobs[0].sources.length, 1);
      assert.equal(data.browser.configured, false);
      assert.equal(data.browser.status, "not_configured");
    } finally { restore(); }
  });

  test("a research run that finds nothing is recorded as failed, not as a result", async () => {
    const sqlite = new DatabaseSync(":memory:");
    const db = d1(sqlite);
    await app.request("/dashboard/data", { headers: AUTH }, { DB: db, DASHBOARD_PASSWORD: "dashboard-test-password" });
    const restore = stubFetch(async () => { throw new Error("network down"); });
    try {
      const result = await runResearch({}, db, { query: "anything", project: "opshub", urls: ["https://example.com/a"] });
      assert.equal(result.ok, false, "a failed fetch must never be reported as a researched result");
      assert.equal(result.status, "failed");
      assert.equal(result.sources.length, 0);
      assert.match(result.errors[0].error, /network down/);
      const job = sqlite.prepare("SELECT status, error, source_count FROM research_jobs").get();
      assert.equal(job.status, "failed");
      assert.equal(job.source_count, 0);
      assert.match(job.error, /network down/);
    } finally { restore(); }
  });
});

describe("Business Flip decisions", () => {
  async function seeded() {
    const sqlite = new DatabaseSync(":memory:");
    const env = { DB: d1(sqlite), DASHBOARD_PASSWORD: "dashboard-test-password" };
    await app.request("/dashboard/data", { headers: AUTH }, env);
    sqlite.prepare("INSERT INTO events (event_id, type, payload, received_at) VALUES (?,?,?,?)").run(
      "flip-1", "flip.deal_found",
      JSON.stringify({ deal_id: "deal-1", title: "PS5", asking: 300, est_spread: 90, occurred_at: 100 }), 100,
    );
    return { sqlite, env };
  }

  test("TAKE and SKIP persist, appear in the snapshot and can be undone", async () => {
    const { sqlite, env } = await seeded();
    const take = await app.request("/dashboard/deals/deal-1/decision", {
      method: "POST", headers: JSON_HEADERS, body: JSON.stringify({ decision: "take" }),
    }, env);
    assert.equal(take.status, 200);
    const body = await take.json();
    assert.equal(body.decision, "take");
    assert.match(body.message, /no purchase, payment, seller contact or repost/i);
    assert.equal(sqlite.prepare("SELECT decision FROM deal_decisions WHERE deal_id = ?").get("deal-1").decision, "take");

    let snapshot = await (await app.request("/dashboard/data", { headers: AUTH }, env)).json();
    assert.equal(snapshot.deals[0].decision, "take");
    assert.ok(snapshot.deals[0].decided_at > 0);

    const skip = await app.request("/dashboard/deals/deal-1/decision", {
      method: "POST", headers: JSON_HEADERS, body: JSON.stringify({ decision: "skip", note: "overpriced" }),
    }, env);
    assert.equal((await skip.json()).decision, "skip");
    snapshot = await (await app.request("/dashboard/data", { headers: AUTH }, env)).json();
    assert.equal(snapshot.deals[0].decision, "skip");
    assert.equal(snapshot.deals[0].decision_note, "overpriced");
    // A skipped deal leaves the open pipeline but keeps its record.
    assert.equal(snapshot.deals[0].skipped, true);
    assert.equal(snapshot.deals_skipped, 1);
    const actives = await (await app.request("/dashboard/deals?state=active", { headers: AUTH }, env)).json();
    assert.equal(actives.total, 0, "a skipped deal is not in the active queue");
    assert.equal(actives.summary.skipped, 1);
    const lost = await (await app.request("/dashboard/deals?state=lost", { headers: AUTH }, env)).json();
    assert.equal(lost.total, 1, "the skipped deal is still readable in history");
    assert.equal(lost.deals[0].decision, "skip");

    const clear = await app.request("/dashboard/deals/deal-1/decision", {
      method: "POST", headers: JSON_HEADERS, body: JSON.stringify({ decision: "clear" }),
    }, env);
    assert.equal((await clear.json()).decision, null);
    snapshot = await (await app.request("/dashboard/data", { headers: AUTH }, env)).json();
    assert.equal(snapshot.deals[0].decision, null);
    assert.equal(sqlite.prepare("SELECT COUNT(*) AS n FROM deal_decisions").get().n, 0);
  });

  test("an invalid decision is rejected without writing", async () => {
    const { sqlite, env } = await seeded();
    const res = await app.request("/dashboard/deals/deal-1/decision", {
      method: "POST", headers: JSON_HEADERS, body: JSON.stringify({ decision: "buy" }),
    }, env);
    assert.equal(res.status, 400);
    assert.equal(sqlite.prepare("SELECT COUNT(*) AS n FROM deal_decisions").get().n, 0);
  });

  test("the decision route requires dashboard authentication", async () => {
    const { env } = await seeded();
    const res = await app.request("/dashboard/deals/deal-1/decision", {
      method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ decision: "take" }),
    }, env);
    assert.equal(res.status, 401);
  });
});

describe("published request owner message", () => {
  async function seeded() {
    const sqlite = new DatabaseSync(":memory:");
    const env = { DB: d1(sqlite), DASHBOARD_PASSWORD: "dashboard-test-password" };
    await app.request("/dashboard/data", { headers: AUTH }, env);
    sqlite.prepare("INSERT INTO productions (job_id, studio, topic, status, stage, progress, detail, output, qa, approved_at, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)")
      .run("episode-1", "trendscope", "AI agents", "approved", "approval", 100, "approved",
        "https://github.com/ParadisLabs/trendscope-studio/actions/runs/123",
        JSON.stringify({ verdict: "pass", synthetic: false, publishable: true, blocking_failures: [] }), 100, 100, 100);
    const created = await app.request("/dashboard/publish-request", {
      method: "POST", headers: JSON_HEADERS,
      body: JSON.stringify({
        job_id: "episode-1", platform: "youtube", channel_key: "youtube-primary",
        visibility: "private", caption: "Draft caption from Telegram",
      }),
    }, env);
    assert.equal(created.status, 202);
    return { sqlite, env, id: (await created.json()).request.id };
  }

  test("the caption is stored on the request and is editable before approval", async () => {
    const { env, id } = await seeded();
    const saved = await app.request("/dashboard/publish-requests/" + id, {
      method: "POST", headers: JSON_HEADERS,
      body: JSON.stringify({ op: "save_message", owner_message: "Final owner message" }),
    }, env);
    assert.equal(saved.status, 200);
    const body = await saved.json();
    assert.equal(body.request.owner_message, "Final owner message");
    assert.match(body.message, /Publishing stays disabled/);

    const snapshot = await (await app.request("/dashboard/data", { headers: AUTH }, env)).json();
    assert.equal(snapshot.publishing.requests[0].owner_message, "Final owner message");
    assert.equal(snapshot.publishing.enabled, false);
  });

  test("approve records the operator and timestamp but never uploads", async () => {
    const { sqlite, env, id } = await seeded();
    const res = await app.request("/dashboard/publish-requests/" + id + "/approve", {
      method: "POST", headers: JSON_HEADERS, body: JSON.stringify({ op: "approve" }),
    }, env);
    assert.equal(res.status, 404, "no separate approve route exists; decisions use the request route");
    const decided = await app.request("/dashboard/publish-requests/" + id, {
      method: "POST", headers: JSON_HEADERS, body: JSON.stringify({ op: "approve" }),
    }, env);
    assert.equal(decided.status, 200);
    const body = await decided.json();
    assert.equal(body.status, "approved");
    assert.equal(body.upload_attempted, false);
    const row = sqlite.prepare("SELECT status, decided_by, decided_at, external_post_id FROM platform_posts WHERE id = ?").get(id);
    assert.equal(row.status, "approved");
    assert.equal(row.decided_by, "operator");
    assert.ok(row.decided_at > 0);
    assert.equal(row.external_post_id, null, "nothing may be uploaded");

    const again = await app.request("/dashboard/publish-requests/" + id, {
      method: "POST", headers: JSON_HEADERS, body: JSON.stringify({ op: "save_message", owner_message: "too late" }),
    }, env);
    assert.equal(again.status, 409, "an approved request can no longer be edited");
  });

  test("the global stop blocks publish decisions", async () => {
    const { env, id } = await seeded();
    await app.request("/dashboard/stop", { method: "POST", headers: AUTH }, env);
    const res = await app.request("/dashboard/publish-requests/" + id, {
      method: "POST", headers: JSON_HEADERS, body: JSON.stringify({ op: "approve" }),
    }, env);
    assert.equal(res.status, 423);
  });
});

describe("GitHub dispatch payload limits", () => {
  async function launched(handler) {
    const sqlite = new DatabaseSync(":memory:");
    const env = {
      DB: d1(sqlite), DASHBOARD_PASSWORD: "dashboard-test-password",
      HUB_GITHUB_TOKEN: "test-github-token",
    };
    const restore = stubFetch(handler);
    try {
      const res = await app.request("/dashboard/produce", {
        method: "POST", headers: JSON_HEADERS,
        body: JSON.stringify({ studio: "trendscope", topic: "Payload limit check" }),
      }, env);
      return res;
    } finally { restore(); }
  }

  test("a studio launch sends at most ten top-level payload properties", async () => {
    let sent = null;
    const res = await launched(async (url, options) => {
      sent = JSON.parse(options.body);
      return new Response(null, { status: 204 });
    });
    assert.equal(res.status, 202);
    const payload = sent.client_payload;
    const keys = Object.keys(payload);
    assert.ok(keys.length <= 10, "GitHub rejects more than 10 properties; sent " + keys.length);
    // The studio workflow gates on these, so they must never be nested away.
    assert.equal(payload.synthetic, true);
    assert.equal(payload.approval_required, true);
    assert.equal(payload.publishing_enabled, false);
    assert.equal(payload.studio, "trendscope");
    assert.equal(payload.meta.format, "short");
    assert.equal(payload.meta.production_mode, "test");
  });

  test("a rejected dispatch surfaces GitHub's reason instead of a bare status", async () => {
    const res = await launched(async () => new Response(JSON.stringify({
      message: "Invalid request.\n\nNo more than 10 properties are allowed; 13 were supplied.",
    }), { status: 422, headers: { "content-type": "application/json" } }));
    assert.equal(res.status, 502);
    const body = await res.json();
    assert.match(String(body.detail || ""), /No more than 10 properties/);
  });

  test("a scheduled studio run respects the same payload limit", async () => {
    const sqlite = new DatabaseSync(":memory:");
    const env = {
      DB: d1(sqlite), DASHBOARD_PASSWORD: "dashboard-test-password",
      HUB_GITHUB_TOKEN: "test-github-token",
    };
    await app.request("/dashboard/data", { headers: AUTH }, env);
    const created = await app.request("/dashboard/schedules", {
      method: "POST", headers: JSON_HEADERS,
      body: JSON.stringify({
        name: "payload limit schedule", project: "trendscope", action: "studio_production",
        local_time: "09:30", recurrence: "daily", weekdays: [], run_date: null,
        payload: { topic: "Scheduled payload check", intent: "test_render" },
        timezone: "Europe/Nicosia",
      }),
    }, env);
    assert.equal(created.status, 201);
    const id = (await created.json()).schedule.id;
    let sent = null;
    const restore = stubFetch(async (url, options) => {
      sent = JSON.parse(options.body);
      return new Response(null, { status: 204 });
    });
    try {
      const ran = await app.request("/dashboard/schedules/" + id + "/run", { method: "POST", headers: AUTH }, env);
      assert.equal(ran.status, 202);
      const payload = sent.client_payload;
      assert.ok(Object.keys(payload).length <= 10, "scheduled dispatch exceeded the GitHub property limit");
      assert.equal(payload.synthetic, true);
      assert.equal(payload.approval_required, true);
      assert.ok(payload.schedule_id || payload.meta.schedule_id, "schedule id should still travel with the dispatch");
    } finally { restore(); }
  });
});
