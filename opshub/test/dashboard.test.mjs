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
                          "Business Flip", "Studio launchpad", "Run synthetic video test", "Connections Centre", "renderConnections", "connectionCard", "connectionAction", "Approve next stage", "Publishing desk", "Queue publish request", "Actual upload disabled", "No platform upload", "Sync saved deals", "Emergency stop", "Resume manual controls", "Recent operations", "Operational safeguards"]) {
      assert.ok(html.includes(marker), "missing marker: " + marker);
    }
    assert.ok(!html.includes("s3cret-value-must-not-appear"));
    assert.ok(!html.includes("sk-also-must-not-appear"));
    assert.ok(html.includes("requestJson"), "dashboard actions should use the bounded JSON request helper");
    assert.ok(html.includes("REQUEST_TIMEOUT_MS"), "dashboard requests should have a bounded timeout");
    assert.match(html, /REQUEST_TIMEOUT_MS=(\d+)/, "the request timeout must be a real number");
    assert.ok(html.includes('||"Europe/Nicosia"'), "local clock should render before telemetry is available");
    assert.ok(html.includes('clock();load();setInterval(load,30000)'), "clock should initialize independently of the dashboard API");
    assert.ok(html.includes("function showOfflineState()"), "first-load API failures should populate honest offline states");
    assert.ok(html.includes("if(!snapshot)showOfflineState()"), "offline placeholders should appear only before first successful telemetry");
    assert.ok(html.includes("dashboard-error"), "dashboard should surface refresh failures without clearing the last good snapshot");
    assert.ok(!html.includes("First visit: importing saved Business Flip deals"), "page load must not mutate operational state");
    assert.ok(!html.includes("flipAutoSyncAttempted"), "saved-deal sync must remain an explicit operator action");
    for (const view of ["overview", "projects", "jobs", "icc", "flip", "publishing", "connections", "settings", "social"]) {
      assert.ok(html.includes('data-view-target="' + view + '"'), "missing navigation view: " + view);
      assert.ok(html.includes('data-view="' + view + '"'), "missing view panel: " + view);
    }
    for (const marker of ["function showView(name)", "Cancel workflow", "Retry failed jobs", "Run ICC shadow scan", "dashboard/icc/run", "dashboard/workflows/", "e.controls_enabled&&e.run_id"]) {
      assert.ok(html.includes(marker), "missing navigation or operator control marker: " + marker);
    }
    assert.ok(html.includes("function renderIccStatus(engines)"), "Trading & ICC view should report actual ICC workflow telemetry");
    for (const marker of ['data-engine="market"', 'data-engine="icc"', 'data-engine="trades"', 'data-engine="news"', 'data-engines="market,news"', 'secondaryEngines=new Set(__engines)', '__allowed.add("icc")', 'if(__has("news")||__has("market"))__allowed.add("overview")', 'var __banner=byId("secondary-banner");if(__banner)__banner.querySelector("span").textContent=', '__account.href="/user?account=1"', 'data-write-engine="icc"', 'data-write-engine="trades"', 'data-write-engine="business_flip"', 'data-write-engine="news"', 'function secondaryCanWrite(engine)', 'if(secondaryCanWrite("business_flip"))', 'function loadPanelsForActor(d)', 'if(has("infrastructure"))', 'if(has("market"))', 'if(has("news"))loadNotifications();', 'if(has("icc"))', 'if(has("trades"))loadPaperTrades();', 'if(has("business_flip"))loadDiscovery();']) {
      assert.ok(html.includes(marker), "missing secondary engine mapping or panel isolation: " + marker);
    }
    assert.ok(html.includes("not a live quote"), "Trading & ICC view must not imply live market data or execution");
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
    const headers = { authorization: "Basic b3BlcmF0b3I6ZGFzaGJvYXJkLXRlc3QtcGFzc3dvcmQ=" };
    // First request creates the D1 tables.
    const warm = await app.request("/dashboard/data", { headers }, env);
    assert.equal(warm.status, 200);
    sqlite.prepare("INSERT INTO events (event_id, type, payload, received_at) VALUES (?,?,?,?)")
      .run("flip-test-found", "flip.deal_found", JSON.stringify({
        event_id: "flip-test-found", type: "flip.deal_found", source: "flip",
        deal_id: "test-deal", title: "Test PS5", asking: 300, est_spread: 100,
        occurred_at: 100,
      }), 100);
    sqlite.prepare("INSERT INTO events (event_id, type, payload, received_at) VALUES (?,?,?,?)")
      .run("flip-test-contacted", "flip.status_changed", JSON.stringify({
        event_id: "flip-test-contacted", type: "flip.status_changed", source: "flip",
        deal_id: "test-deal", title: "Test PS5", status: "contacted",
        occurred_at: 101,
      }), 101);
    const res = await app.request("/dashboard/data", { headers }, env);
    assert.equal(res.status, 200);
    const data = await res.json();
    for (const key of ["location", "engines", "engines_degraded", "engines_source", "tasks", "productions", "deals", "reminders", "publishing", "safety"]) {
      assert.ok(Object.prototype.hasOwnProperty.call(data, key), "missing snapshot section: " + key);
    }
    assert.equal(data.safety.live_trading_enabled, false);
    assert.equal(data.safety.publishing_enabled, false);
    assert.equal(data.publishing.enabled, false);
    assert.equal(data.publishing.ready, false);
    assert.equal(data.publishing.providers.youtube, false);
    assert.equal(data.engines.length, 6, "all six existing project engines should be listed");
    assert.equal(data.deals.length, 1);
    assert.equal(data.deals[0].status, "contacted");
    assert.equal(data.deals[0].asking, 300);
  });

  test("dashboard workflow telemetry is fetched concurrently in bounded batches", async () => {
    const sqlite = new DatabaseSync(":memory:");
    const env = {
      DB: d1(sqlite), DASHBOARD_PASSWORD: "dashboard-test-password",
      HUB_GITHUB_TOKEN: "test-github-token", GITHUB_OWNER: "ParadisLabs",
    };
    const headers = { authorization: "Basic b3BlcmF0b3I6ZGFzaGJvYXJkLXRlc3QtcGFzc3dvcmQ=" };
    const previousFetch = globalThis.fetch;
    let active = 0;
    let maximumActive = 0;
    globalThis.fetch = async (url) => {
      const target = String(url);
      if (target.includes("/orgs/ParadisLabs/repos")) {
        return new Response(JSON.stringify(Array.from({ length: 12 }, (_, i) => ({
          name: "extra-project-" + i,
        }))), { status: 200, headers: { "content-type": "application/json" } });
      }
      if (target.includes("/actions/runs?per_page=1")) {
        active += 1;
        maximumActive = Math.max(maximumActive, active);
        await new Promise((resolve) => setTimeout(resolve, 5));
        active -= 1;
        return new Response(JSON.stringify({ workflow_runs: [] }), {
          status: 200, headers: { "content-type": "application/json" },
        });
      }
      if (target.includes("api.open-meteo.com")) {
        return new Response(JSON.stringify({
          current: { temperature_2m: 20, weather_code: 1, wind_speed_10m: 5 },
          daily: {
            temperature_2m_max: [22, 23], temperature_2m_min: [15, 14],
            precipitation_probability_max: [5, 5], weather_code: [1, 2],
          },
        }), { status: 200, headers: { "content-type": "application/json" } });
      }
      throw new Error("unexpected network target: " + target);
    };
    try {
      const res = await app.request("/dashboard/data", { headers }, env);
      assert.equal(res.status, 200);
      const data = await res.json();
      assert.equal(data.engines.length, 18, "all organization projects and monitored repos should be included");
      assert.ok(maximumActive > 1, "workflow checks should not be serial");
      assert.ok(maximumActive <= 8, "workflow checks should respect the concurrency bound");
    } finally {
      globalThis.fetch = previousFetch;
    }
  });

  test("engine health labels stale workflow signals and separates provider/output/approval scope", async () => {
    const sqlite = new DatabaseSync(":memory:");
    const env = {
      DB: d1(sqlite), DASHBOARD_PASSWORD: "dashboard-test-password",
      HUB_GITHUB_TOKEN: "test-github-token", GITHUB_OWNER: "ParadisLabs",
    };
    const headers = { authorization: "Basic b3BlcmF0b3I6ZGFzaGJvYXJkLXRlc3QtcGFzc3dvcmQ=" };
    const previousFetch = globalThis.fetch;
    const nowIso = new Date().toISOString();
    const oldIso = new Date(Date.now() - 72 * 3600 * 1000).toISOString();
    try {
      globalThis.fetch = async (url) => {
        const target = String(url);
        if (target.includes("/orgs/ParadisLabs/repos")) {
          return new Response(JSON.stringify([{ name: "trendscope-studio" }, { name: "turkish-true-crime-studio" }]), { status: 200, headers: { "content-type": "application/json" } });
        }
        if (target.includes("/repos/ParadisLabs/trendscope-studio/actions/runs")) {
          return new Response(JSON.stringify({ workflow_runs: [{ name: "Phase 3", status: "completed", conclusion: "success", id: 1, event: "push", head_branch: "main", updated_at: nowIso, html_url: "https://github.com/ParadisLabs/trendscope-studio/actions/runs/1" }] }), { status: 200, headers: { "content-type": "application/json" } });
        }
        if (target.includes("/repos/ParadisLabs/turkish-true-crime-studio/actions/runs")) {
          return new Response(JSON.stringify({ workflow_runs: [{ name: "Phase 3", status: "completed", conclusion: "success", id: 2, event: "push", head_branch: "main", updated_at: oldIso, html_url: "https://github.com/ParadisLabs/turkish-true-crime-studio/actions/runs/2" }] }), { status: 200, headers: { "content-type": "application/json" } });
        }
        if (target.includes("/actions/runs?per_page=1")) {
          return new Response(JSON.stringify({ workflow_runs: [] }), { status: 200, headers: { "content-type": "application/json" } });
        }
        throw new Error("unexpected network target: " + target);
      };
      const res = await app.request("/dashboard/data", { headers }, env);
      assert.equal(res.status, 200);
      const data = await res.json();
      const fresh = data.engines.find((e) => e.repo === "trendscope-studio");
      const stale = data.engines.find((e) => e.repo === "turkish-true-crime-studio");
      assert.equal(fresh.signal_kind, "github_workflow");
      assert.equal(fresh.workflow_stale, false);
      assert.equal(fresh.state, "completed");
      assert.equal(fresh.result, "success");
      assert.equal(fresh.provider_health, "unverified");
      assert.equal(fresh.output_health, "see_productions");
      assert.equal(fresh.approval_health, "see_productions");
      assert.equal(stale.signal_kind, "github_workflow");
      assert.equal(stale.workflow_stale, true);
      assert.equal(stale.workflow_result, "success");
      assert.equal(stale.state, "unknown");
      assert.equal(stale.result, "stale", "a 72-hour-old success must not be shown as current");
      assert.ok(stale.workflow_age_s >= 71 * 3600);
      assert.equal(data.engines_stale_after_s, 48 * 3600);
    } finally {
      globalThis.fetch = previousFetch;
    }
  });

  test("publish request queue is approval-gated, idempotent and never uploads", async () => {
    const sqlite = new DatabaseSync(":memory:");
    const db = d1(sqlite);
    const env = { DB: db, DASHBOARD_PASSWORD: "dashboard-test-password" };
    const headers = {
      authorization: "Basic b3BlcmF0b3I6ZGFzaGJvYXJkLXRlc3QtcGFzc3dvcmQ=",
      "content-type": "application/json",
    };
    const warm = await app.request("/dashboard/data", { headers }, env);
    assert.equal(warm.status, 200);
    const qa = JSON.stringify({ verdict: "pass", synthetic: false, publishable: true, blocking_failures: [] });
    sqlite.prepare("INSERT INTO productions (job_id, studio, topic, status, stage, progress, detail, output, qa, approved_at, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)")
      .run("episode-approved", "trendscope", "AI agents", "approved", "approval", 100, "approved",
        "https://github.com/ParadisLabs/trendscope-studio/actions/runs/123", qa, 100, 100, 100);
    const body = JSON.stringify({
      job_id: "episode-approved", platform: "youtube",
      channel_key: "youtube-primary", visibility: "private",
    });
    const first = await app.request("/dashboard/publish-request", { method: "POST", headers, body }, env);
    assert.equal(first.status, 202);
    const result = await first.json();
    assert.equal(result.upload_attempted, false);
    assert.equal(result.duplicate, false);
    assert.equal(result.request.status, "needs_user_action");
    assert.match(result.message, /No upload or external dispatch/);
    assert.equal(sqlite.prepare("SELECT COUNT(*) AS n FROM platform_posts").get().n, 1);
    assert.equal(sqlite.prepare("SELECT COUNT(*) AS n FROM jobs WHERE kind = 'publish_request'").get().n, 1);

    const duplicate = await app.request("/dashboard/publish-request", { method: "POST", headers, body }, env);
    assert.equal(duplicate.status, 200);
    assert.equal((await duplicate.json()).duplicate, true);
    assert.equal(sqlite.prepare("SELECT COUNT(*) AS n FROM platform_posts").get().n, 1);

    const snapshot = await app.request("/dashboard/data", { headers }, env);
    const data = await snapshot.json();
    assert.equal(data.publishing.enabled, false);
    assert.equal(data.publishing.requests.length, 1);
    assert.equal(data.publishing.requests[0].status, "needs_user_action");
  });

  test("publish request rejects unapproved and synthetic productions", async () => {
    const sqlite = new DatabaseSync(":memory:");
    const db = d1(sqlite);
    const env = { DB: db, DASHBOARD_PASSWORD: "dashboard-test-password" };
    const headers = {
      authorization: "Basic b3BlcmF0b3I6ZGFzaGJvYXJkLXRlc3QtcGFzc3dvcmQ=",
      "content-type": "application/json",
    };
    await app.request("/dashboard/data", { headers }, env);
    const output = "https://github.com/ParadisLabs/trendscope-studio/actions/runs/123";
    const insert = (id, status, approvedAt, qa) => sqlite.prepare(
      "INSERT INTO productions (job_id, studio, topic, status, stage, progress, detail, output, qa, approved_at, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)"
    ).run(id, "trendscope", id, status, "approval", 100, "test", output, JSON.stringify(qa), approvedAt, 100, 100);
    insert("episode-pending", "awaiting_approval", null,
      { verdict: "pass", synthetic: false, publishable: true, blocking_failures: [] });
    insert("episode-synthetic", "approved", 100,
      { verdict: "pass", synthetic: true, publishable: false, blocking_failures: [] });
    sqlite.prepare("INSERT INTO productions (job_id, studio, topic, status, stage, progress, detail, output, qa, approved_at, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)")
      .run("episode-wrong-repo", "trendscope", "AI agents", "approved", "approval", 100, "approved",
        "https://github.com/example/other/actions/runs/123",
        JSON.stringify({ verdict: "pass", synthetic: false, publishable: true, blocking_failures: [] }), 100, 100, 100);
    for (const id of ["episode-pending", "episode-synthetic", "episode-wrong-repo"]) {
      const res = await app.request("/dashboard/publish-request", {
        method: "POST", headers,
        body: JSON.stringify({ job_id: id, platform: "youtube", channel_key: "youtube-primary", visibility: "private" }),
      }, env);
      assert.equal(res.status, 409);
    }
    assert.equal(sqlite.prepare("SELECT COUNT(*) AS n FROM platform_posts").get().n, 0);
  });

  test("publish request respects the global emergency stop", async () => {
    const sqlite = new DatabaseSync(":memory:");
    const db = d1(sqlite);
    const env = { DB: db, DASHBOARD_PASSWORD: "dashboard-test-password" };
    const headers = {
      authorization: "Basic b3BlcmF0b3I6ZGFzaGJvYXJkLXRlc3QtcGFzc3dvcmQ=",
      "content-type": "application/json",
    };
    await app.request("/dashboard/data", { headers }, env);
    sqlite.prepare("INSERT INTO productions (job_id, studio, topic, status, stage, progress, detail, output, qa, approved_at, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)")
      .run("episode-approved", "trendscope", "AI agents", "approved", "approval", 100, "approved",
        "https://github.com/ParadisLabs/trendscope-studio/actions/runs/123",
        JSON.stringify({ verdict: "pass", synthetic: false, publishable: true, blocking_failures: [] }), 100, 100, 100);
    const stopped = await app.request("/dashboard/stop", { method: "POST", headers }, env);
    assert.equal(stopped.status, 200);
    const res = await app.request("/dashboard/publish-request", {
      method: "POST", headers,
      body: JSON.stringify({ job_id: "episode-approved", platform: "youtube", channel_key: "youtube-primary", visibility: "private" }),
    }, env);
    assert.equal(res.status, 423);
    assert.equal(sqlite.prepare("SELECT COUNT(*) AS n FROM platform_posts").get().n, 0);
  });

  test("publish request enforces private YouTube and inbox-only TikTok visibility", async () => {
    const sqlite = new DatabaseSync(":memory:");
    const db = d1(sqlite);
    const env = { DB: db, DASHBOARD_PASSWORD: "dashboard-test-password" };
    const headers = {
      authorization: "Basic b3BlcmF0b3I6ZGFzaGJvYXJkLXRlc3QtcGFzc3dvcmQ=",
      "content-type": "application/json",
    };
    await app.request("/dashboard/data", { headers }, env);
    sqlite.prepare("INSERT INTO productions (job_id, studio, topic, status, stage, progress, detail, output, qa, approved_at, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)")
      .run("episode-approved", "trendscope", "AI agents", "approved", "approval", 100, "approved",
        "https://github.com/ParadisLabs/trendscope-studio/actions/runs/123",
        JSON.stringify({ verdict: "pass", synthetic: false, publishable: true, blocking_failures: [] }), 100, 100, 100);
    const invalid = await app.request("/dashboard/publish-request", {
      method: "POST", headers,
      body: JSON.stringify({ job_id: "episode-approved", platform: "youtube", channel_key: "youtube-primary", visibility: "public" }),
    }, env);
    assert.equal(invalid.status, 400);
    const tiktokDirect = await app.request("/dashboard/publish-request", {
      method: "POST", headers,
      body: JSON.stringify({ job_id: "episode-approved", platform: "tiktok", channel_key: "tiktok-primary", visibility: "public" }),
    }, env);
    assert.equal(tiktokDirect.status, 400);
    const inbox = await app.request("/dashboard/publish-request", {
      method: "POST", headers,
      body: JSON.stringify({ job_id: "episode-approved", platform: "tiktok", channel_key: "tiktok-primary", visibility: "inbox" }),
    }, env);
    assert.equal(inbox.status, 202);
    assert.equal((await inbox.json()).request.visibility, "inbox");
  });

  test("Flip sync imports canonical saved deals without dispatching marketplace discovery", async () => {
    const sqlite = new DatabaseSync(":memory:");
    const env = {
      DB: d1(sqlite), DASHBOARD_PASSWORD: "dashboard-test-password",
    };
    const headers = { authorization: "Basic b3BlcmF0b3I6ZGFzaGJvYXJkLXRlc3QtcGFzc3dvcmQ=" };
    const state = { deals: {
      "deal-a": { title: "PS5", asking: 300, status: "found", watch: "ps5", opened_ts: 100 },
      "deal-b": { title: "MacBook", asking: 250, status: "contacted", watch: "mac", opened_ts: 101 },
    } };
    const previousFetch = globalThis.fetch;
    let calls = 0;
    globalThis.fetch = async (url, options) => {
      calls += 1;
      assert.match(String(url), /raw\.githubusercontent\.com\/ParadisLabs\/flip-broker\/main\/data\/state\.json/);
      return new Response(JSON.stringify(state), { status: 200, headers: { "content-type": "application/json" } });
    };
    try {
      const first = await app.request("/dashboard/sync/flip", { method: "POST", headers }, env);
      assert.equal(first.status, 200);
      const result = await first.json();
      assert.equal(result.total, 2);
      assert.equal(result.inserted, 3);
      const rows = sqlite.prepare("SELECT type, payload FROM events ORDER BY received_at").all();
      assert.equal(rows.length, 3);
      assert.ok(rows.some((row) => row.type === "flip.deal_found"));
      assert.ok(rows.some((row) => row.type === "flip.status_changed"));
      const second = await app.request("/dashboard/sync/flip", { method: "POST", headers }, env);
      assert.equal(second.status, 200);
      assert.equal((await second.json()).inserted, 0, "repeat sync must be idempotent");
      assert.equal(calls, 2);
    } finally {
      globalThis.fetch = previousFetch;
    }
  });

  test("authenticated studio launch dispatches a synthetic video job and records it", async () => {
    const sqlite = new DatabaseSync(":memory:");
    const db = d1(sqlite);
    const env = {
      DB: db, DASHBOARD_PASSWORD: "dashboard-test-password",
      HUB_GITHUB_TOKEN: "test-github-token",
    };
    const headers = {
      authorization: "Basic b3BlcmF0b3I6ZGFzaGJvYXJkLXRlc3QtcGFzc3dvcmQ=",
      "content-type": "application/json",
    };
    const previousFetch = globalThis.fetch;
    let dispatch = null;
    globalThis.fetch = async (url, options) => {
      dispatch = { url: String(url), body: JSON.parse(options.body) };
      return new Response(null, { status: 204 });
    };
    try {
      const res = await app.request("/dashboard/produce", {
        method: "POST", headers,
        body: JSON.stringify({ studio: "trendscope", topic: "Synthetic command-centre test" }),
      }, env);
      assert.equal(res.status, 202);
      const data = await res.json();
      assert.equal(data.ok, true);
      assert.equal(dispatch.body.event_type, "opshub.synthetic_test");
      assert.equal(dispatch.body.client_payload.synthetic, true);
      assert.equal(dispatch.body.client_payload.approval_required, true);
      const row = sqlite.prepare("SELECT studio, topic, status, qa FROM productions WHERE job_id = ?").get(data.job_id);
      assert.equal(row.studio, "trendscope");
      assert.equal(row.topic, "Synthetic command-centre test");
      assert.equal(row.status, "dispatched");
      assert.equal(JSON.parse(row.qa).publishable, false);
    } finally {
      globalThis.fetch = previousFetch;
    }
  });

  test("studio launch is blocked by the global emergency stop", async () => {
    const sqlite = new DatabaseSync(":memory:");
    const db = d1(sqlite);
    const env = {
      DB: db, DASHBOARD_PASSWORD: "dashboard-test-password",
      HUB_GITHUB_TOKEN: "test-github-token",
    };
    const headers = {
      authorization: "Basic b3BlcmF0b3I6ZGFzaGJvYXJkLXRlc3QtcGFzc3dvcmQ=",
      "content-type": "application/json",
    };
    await app.request("/dashboard/stop", { method: "POST", headers }, env);
    const res = await app.request("/dashboard/produce", {
      method: "POST", headers,
      body: JSON.stringify({ studio: "deep-history", topic: "Must not dispatch" }),
    }, env);
    assert.equal(res.status, 423);
  });

  test("Deep History launch uses its dedicated synthetic smoke workflow", async () => {
    const sqlite = new DatabaseSync(":memory:");
    const env = {
      DB: d1(sqlite), DASHBOARD_PASSWORD: "dashboard-test-password",
      HUB_GITHUB_TOKEN: "test-github-token",
    };
    const headers = {
      authorization: "Basic b3BlcmF0b3I6ZGFzaGJvYXJkLXRlc3QtcGFzc3dvcmQ=",
      "content-type": "application/json",
    };
    const previousFetch = globalThis.fetch;
    let dispatch = null;
    globalThis.fetch = async (url, options) => {
      dispatch = { url: String(url), body: JSON.parse(options.body) };
      return new Response(null, { status: 204 });
    };
    try {
      const res = await app.request("/dashboard/produce", {
        method: "POST", headers,
        body: JSON.stringify({ studio: "deep-history", topic: "Synthetic history QA" }),
      }, env);
      assert.equal(res.status, 202);
      const data = await res.json();
      assert.equal(data.workflow_event, "opshub.synthetic_smoke");
      assert.equal(data.workflow_event, dispatch.body.event_type);
      assert.equal(dispatch.body.event_type, "opshub.synthetic_smoke");
      assert.equal(dispatch.body.client_payload.synthetic, true);
      assert.equal(dispatch.body.client_payload.studio, "deep-history");
    } finally {
      globalThis.fetch = previousFetch;
    }
  });

  test("dashboard approval reviews synthetic test output without publishing and approves passing editorial QA", async () => {
    const sqlite = new DatabaseSync(":memory:");
    const env = { DB: d1(sqlite), DASHBOARD_PASSWORD: "dashboard-test-password" };
    const headers = {
      authorization: "Basic b3BlcmF0b3I6ZGFzaGJvYXJkLXRlc3QtcGFzc3dvcmQ=",
    };
    const warm = await app.request("/dashboard/data", { headers }, env);
    assert.equal(warm.status, 200);
    const now = Math.floor(Date.now() / 1000);
    sqlite.prepare("INSERT INTO productions (job_id,studio,topic,status,stage,progress,detail,output,qa,approved_at,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)")
      .run("synthetic-1","trendscope","Synthetic fixture","awaiting_approval","approval",100,"fixture","",
        JSON.stringify({verdict:"pass",synthetic:true,publishable:false,blocking_failures:[]}),null,now,now);
    sqlite.prepare("INSERT INTO productions (job_id,studio,topic,status,stage,progress,detail,output,qa,approved_at,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)")
      .run("editorial-1","trendscope","Verified editorial video","awaiting_approval","approval",100,"real QA","https://github.com/ParadisLabs/trendscope-studio/actions/runs/123",
        JSON.stringify({verdict:"pass",synthetic:false,publishable:true,blocking_failures:[]}),null,now,now);

    const reviewed = await app.request("/dashboard/jobs/synthetic-1/approve", {method:"POST",headers}, env);
    assert.equal(reviewed.status, 200);
    const reviewedBody = await reviewed.json();
    assert.equal(reviewedBody.status, "approved");
    assert.equal(reviewedBody.synthetic, true);
    assert.equal(reviewedBody.publishing_enabled, false);
    assert.match(reviewedBody.message, /never be published/i);
    const approved = await app.request("/dashboard/jobs/editorial-1/approve", {method:"POST",headers}, env);
    assert.equal(approved.status, 200);
    const body = await approved.json();
    assert.equal(body.status, "approved");
    assert.equal(body.publishing_enabled, false);
    const row = sqlite.prepare("SELECT status FROM productions WHERE job_id = ?").get("editorial-1");
    assert.equal(row.status, "approved");
  });

  test("dashboard can approve or dismiss a pending ICC signal for paper tracking only", async () => {
    const sqlite = new DatabaseSync(":memory:");
    const env = { DB: d1(sqlite), DASHBOARD_PASSWORD: "dashboard-test-password" };
    const headers = {
      authorization: "Basic b3BlcmF0b3I6ZGFzaGJvYXJkLXRlc3QtcGFzc3dvcmQ=",
    };
    const warm = await app.request("/dashboard/data", { headers }, env);
    assert.equal(warm.status, 200);
    const now = Math.floor(Date.now() / 1000);
    sqlite.prepare("INSERT INTO icc_signals (signal_id,symbol,direction,timeframe,entry,sl,tp,tp_r,tier,quality,momentum,session,regime,status,reason,source,source_ts,created_at,updated_at,revision) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)")
      .run("BTC|1|50000|1","BTC",1,"15m",50000,49000,52000,2,"A",80,60,"ny",1,"pending","","icc-engine",now,now,now,1);
    const approved = await app.request("/dashboard/signals/" + encodeURIComponent("BTC|1|50000|1") + "/decision", {
      method: "POST", headers: { ...headers, "content-type": "application/json" }, body: JSON.stringify({ decision: "approve" }),
    }, env);
    assert.equal(approved.status, 200);
    const body = await approved.json();
    assert.equal(body.status, "opened");
    assert.match(body.message, /no live order/i);
    const row = sqlite.prepare("SELECT status FROM icc_signals WHERE signal_id = ?").get("BTC|1|50000|1");
    assert.equal(row.status, "opened");
    const again = await app.request("/dashboard/signals/" + encodeURIComponent("BTC|1|50000|1") + "/decision", {
      method: "POST", headers: { ...headers, "content-type": "application/json" }, body: JSON.stringify({ decision: "dismiss" }),
    }, env);
    assert.equal(again.status, 409);
  });

  test("health reports cron authentication readiness without exposing the secret", async () => {
    const headers = {
      authorization: "Basic b3BlcmF0b3I6ZGFzaGJvYXJkLXRlc3QtcGFzc3dvcmQ=",
    };
    const secret = "cron-secret-must-not-leak";
    const configured = await app.request("/health", { headers }, {
      DB: d1(new DatabaseSync(":memory:")),
      DASHBOARD_PASSWORD: "dashboard-test-password",
      HUB_CRON_SECRET: secret,
    });
    assert.equal(configured.status, 200);
    const configuredBody = await configured.json();
    assert.equal(configuredBody.cron_auth_configured, true);
    assert.ok(!JSON.stringify(configuredBody).includes(secret));

    const missing = await app.request("/health", { headers }, {
      DB: d1(new DatabaseSync(":memory:")),
      DASHBOARD_PASSWORD: "dashboard-test-password",
    });
    assert.equal(missing.status, 200);
    const missingBody = await missing.json();
    assert.equal(missingBody.cron_auth_configured, false);
  });

  test("API readiness reports credential presence without exposing secret values", async () => {
    const env = {
      DASHBOARD_PASSWORD: "dashboard-test-password",
      GROQ_API_KEY: "groq-secret-never-return-this",
      HUB_WEBHOOK_SECRET: "hub-secret-never-return-this",
      YOUTUBE_CLIENT_ID: "youtube-client-id",
    };
    const headers = { authorization: "Basic b3BlcmF0b3I6ZGFzaGJvYXJkLXRlc3QtcGFzc3dvcmQ=" };
    const res = await app.request("/api-readiness", { headers }, env);
    assert.equal(res.status, 200);
    const data = await res.json();
    assert.equal(data.verified, false);
    assert.deepEqual(data.operational, []);
    const byName = Object.fromEntries(data.providers.map((p) => [p.name, p]));
    assert.equal(byName.groq.state, "configured");
    // Gemini is consumed by the Worker's AI gateway and Pixabay by the media
    // library gateway, so both belong here; studio-only providers still do not.
    assert.equal(byName.gemini.state, "not_configured");
    assert.deepEqual(byName.gemini.missing_env, ["GEMINI_API_KEY"]);
    assert.equal(byName.pixabay.state, "not_configured");
    assert.deepEqual(byName.pixabay.missing_env, ["PIXABAY_API"]);
    assert.equal(byName["cloudflare-ai"], undefined, "cloudflare-ai must not be reported as an OpsHub Worker integration");
    assert.equal(byName.youtube.state, "not_configured");
    assert.ok(byName.youtube.missing_env.includes("YOUTUBE_CLIENT_SECRET"));
    assert.equal(byName.postiz.state, "not_configured");
    assert.ok(!JSON.stringify(data).includes("groq-secret-never-return-this"));
    assert.ok(!JSON.stringify(data).includes("hub-secret-never-return-this"));
    assert.ok(!JSON.stringify(data).includes("CLOUDFLARE_API_TOKEN"));
    assert.ok(!JSON.stringify(data).includes("PIXABAY_API_KEY"));
  });

  test("dashboard performs no server-side fetches", async () => {
    const env = { DB: d1(new DatabaseSync(":memory:")), HUB_WEBHOOK_SECRET: "x", DASHBOARD_PASSWORD: "dashboard-test-password" };
    const res = await app.request("/dashboard", { headers: { authorization: "Basic b3BlcmF0b3I6ZGFzaGJvYXJkLXRlc3QtcGFzc3dvcmQ=" } }, env);
    assert.equal(res.status, 200);
    await res.text();
  });
  test("dashboard can cancel an active workflow only after verifying repository ownership", async () => {
    const sqlite = new DatabaseSync(":memory:");
    const env = { DB: d1(sqlite), DASHBOARD_PASSWORD: "dashboard-test-password", HUB_GITHUB_TOKEN: "test-github-token" };
    const headers = { authorization: "Basic b3BlcmF0b3I6ZGFzaGJvYXJkLXRlc3QtcGFzc3dvcmQ=" };
    const previousFetch = globalThis.fetch;
    const calls = [];
    globalThis.fetch = async (url, options = {}) => {
      const target = String(url);
      calls.push({ target, method: options.method || "GET" });
      if (target.endsWith("/actions/runs/123")) {
        return new Response(JSON.stringify({ status: "in_progress", repository: { full_name: "ParadisLabs/trendscope-studio" } }), {
          status: 200, headers: { "content-type": "application/json" },
        });
      }
      if (target.endsWith("/actions/runs/123/cancel")) return new Response("", { status: 202 });
      throw new Error("unexpected GitHub request: " + target);
    };
    try {
      const response = await app.request("/dashboard/workflows/trendscope-studio/123/cancel", { method: "POST", headers }, env);
      assert.equal(response.status, 202);
      const data = await response.json();
      assert.equal(data.ok, true);
      assert.ok(calls.some((call) => call.method === "POST" && call.target.endsWith("/actions/runs/123/cancel")));
    } finally {
      globalThis.fetch = previousFetch;
    }
  });


  test("workflow controls reject repositories outside the configured project set", async () => {
    const env = {
      DB: d1(new DatabaseSync(":memory:")),
      DASHBOARD_PASSWORD: "dashboard-test-password",
      HUB_GITHUB_TOKEN: "test-github-token",
    };
    const headers = { authorization: "Basic b3BlcmF0b3I6ZGFzaGJvYXJkLXRlc3QtcGFzc3dvcmQ=" };
    const response = await app.request("/dashboard/workflows/unrelated-repository/123/cancel", { method: "POST", headers }, env);
    assert.equal(response.status, 404);
    assert.match((await response.json()).error, /configured ParadisLabs projects/);
  });

  test("global stop blocks workflow retries before contacting GitHub", async () => {
    const env = {
      DB: d1(new DatabaseSync(":memory:")),
      DASHBOARD_PASSWORD: "dashboard-test-password",
      HUB_GITHUB_TOKEN: "test-github-token",
    };
    const headers = { authorization: "Basic b3BlcmF0b3I6ZGFzaGJvYXJkLXRlc3QtcGFzc3dvcmQ=" };
    const stopped = await app.request("/dashboard/stop", { method: "POST", headers }, env);
    assert.equal(stopped.status, 200);
    const previousFetch = globalThis.fetch;
    let calls = 0;
    globalThis.fetch = async () => { calls++; throw new Error("GitHub must not be called while global stop is active"); };
    try {
      const response = await app.request("/dashboard/workflows/trendscope-studio/123/retry", { method: "POST", headers }, env);
      assert.equal(response.status, 423);
      assert.equal(calls, 0);
    } finally {
      globalThis.fetch = previousFetch;
    }
  });

  test("workflow retry re-runs failed jobs only after verifying ownership and failure state", async () => {
    const env = {
      DB: d1(new DatabaseSync(":memory:")),
      DASHBOARD_PASSWORD: "dashboard-test-password",
      HUB_GITHUB_TOKEN: "test-github-token",
    };
    const headers = { authorization: "Basic b3BlcmF0b3I6ZGFzaGJvYXJkLXRlc3QtcGFzc3dvcmQ=" };
    const previousFetch = globalThis.fetch;
    const calls = [];
    globalThis.fetch = async (url, options = {}) => {
      const target = String(url);
      calls.push({ target, method: options.method || "GET" });
      if (target.endsWith("/actions/runs/321")) {
        return new Response(JSON.stringify({
          status: "completed",
          conclusion: "failure",
          repository: { full_name: "ParadisLabs/trendscope-studio" },
        }), { status: 200, headers: { "content-type": "application/json" } });
      }
      if (target.endsWith("/actions/runs/321/rerun-failed-jobs") && options.method === "POST") {
        return new Response("", { status: 201 });
      }
      throw new Error("unexpected GitHub request: " + target);
    };
    try {
      const response = await app.request("/dashboard/workflows/trendscope-studio/321/retry", { method: "POST", headers }, env);
      assert.equal(response.status, 202);
      assert.equal((await response.json()).ok, true);
      assert.equal(calls.length, 2);
      assert.equal(calls[0].method, "GET");
      assert.equal(calls[1].method, "POST");
      assert.ok(calls[1].target.endsWith("/rerun-failed-jobs"));
    } finally {
      globalThis.fetch = previousFetch;
    }
  });


  test("ICC dashboard action dispatches a shadow-only repository event", async () => {
    const env = {
      DB: d1(new DatabaseSync(":memory:")),
      DASHBOARD_PASSWORD: "dashboard-test-password",
      HUB_GITHUB_TOKEN: "test-github-token",
    };
    const headers = { authorization: "Basic b3BlcmF0b3I6ZGFzaGJvYXJkLXRlc3QtcGFzc3dvcmQ=" };
    const previousFetch = globalThis.fetch;
    let request = null;
    globalThis.fetch = async (url, options = {}) => {
      request = { url: String(url), method: options.method, body: JSON.parse(options.body) };
      return new Response(null, { status: 204 });
    };
    try {
      const response = await app.request("/dashboard/icc/run", { method: "POST", headers }, env);
      assert.equal(response.status, 202);
      assert.equal((await response.json()).ok, true);
      assert.match(request.url, /repos\/ParadisLabs\/icc-engine\/dispatches$/);
      assert.equal(request.method, "POST");
      assert.equal(request.body.event_type, "icc.run");
      assert.equal(request.body.client_payload.mode, "shadow");
      assert.equal(request.body.client_payload.live_trading_enabled, false);
      assert.equal(request.body.client_payload.approval_required, true);
    } finally {
      globalThis.fetch = previousFetch;
    }
  });

  test("ICC dashboard dispatch is blocked by global stop", async () => {
    const env = {
      DB: d1(new DatabaseSync(":memory:")),
      DASHBOARD_PASSWORD: "dashboard-test-password",
      HUB_GITHUB_TOKEN: "test-github-token",
    };
    const headers = { authorization: "Basic b3BlcmF0b3I6ZGFzaGJvYXJkLXRlc3QtcGFzc3dvcmQ=" };
    const stopped = await app.request("/dashboard/stop", { method: "POST", headers }, env);
    assert.equal(stopped.status, 200);
    const previousFetch = globalThis.fetch;
    let calls = 0;
    globalThis.fetch = async () => { calls++; throw new Error("ICC dispatch must not run while stopped"); };
    try {
      const response = await app.request("/dashboard/icc/run", { method: "POST", headers }, env);
      assert.equal(response.status, 423);
      assert.equal(calls, 0);
    } finally {
      globalThis.fetch = previousFetch;
    }
  });

});

describe("responsive layout", () => {
  test("keeps desktop, tablet and mobile breakpoints with wrapping connection controls", async () => {
    const res = await app.request("/dashboard", {
      headers: { authorization: "Basic b3BlcmF0b3I6ZGFzaGJvYXJkLXRlc3QtcGFzc3dvcmQ=" },
    }, { DB: d1(new DatabaseSync(":memory:")), DASHBOARD_PASSWORD: "dashboard-test-password" });
    const html = await res.text();
    for (const marker of [
      "@media(max-width:950px)",
      "@media(max-width:560px)",
      ".engine-grid{grid-template-columns:repeat(auto-fit,minmax(220px,1fr))}",
      ".deal-meta{display:flex;gap:8px;flex-wrap:wrap",
      ".view-nav{display:flex;gap:8px;overflow-x:auto",
      ".control-row{align-items:stretch}",
    ]) {
      assert.ok(html.includes(marker), "missing responsive rule: " + marker);
    }
    assert.ok(html.includes('class="grid engine-grid" id="connections"'), "connection cards share the responsive engine grid");
    assert.ok(html.includes("min-width:0"), "grid children must be allowed to shrink");
    assert.ok(!html.includes("width:1200px"), "no fixed pixel layout that would overflow a phone");
  });
});

describe("emitted dashboard script", () => {
  test("parses in the browser and keeps its URL patterns intact", async () => {
    const res = await app.request("/dashboard", {
      headers: { authorization: "Basic b3BlcmF0b3I6ZGFzaGJvYXJkLXRlc3QtcGFzc3dvcmQ=" },
    }, { DB: d1(new DatabaseSync(":memory:")), DASHBOARD_PASSWORD: "dashboard-test-password" });
    const html = await res.text();
    const script = html.slice(html.indexOf("<script>") + 8, html.lastIndexOf("</script>"));
    // A parse error here stops the whole dashboard before its first fetch,
    // which is exactly the "Connecting / Waiting for telemetry" freeze.
    assert.doesNotThrow(() => new Function(script), "the inline dashboard script must parse");
    const match = script.match(/new RegExp\("(\^https:[^"]*github[^"]*)"\)/);
    assert.ok(match, "the artifact URL pattern should be emitted as a string");
    const pattern = new RegExp(JSON.parse('"' + match[1] + '"'));
    assert.ok(pattern.test("https://github.com/ParadisLabs/opshub/actions/runs/123"));
    assert.ok(!pattern.test("https://github.com/ParadisLabs/opshub/pull/1"));
  });
});
