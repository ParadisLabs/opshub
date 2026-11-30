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
                          "Business Flip", "Studio launchpad", "Run synthetic test", "Generate real episode", "First visit: importing saved Business Flip deals", "Approve next stage", "Publishing desk", "Publish approved video", "Sync saved deals", "Emergency stop", "Resume manual controls", "Recent operations", "Operational safeguards"]) {
      assert.ok(html.includes(marker), "missing marker: " + marker);
    }
    assert.ok(!html.includes("s3cret-value-must-not-appear"));
    assert.ok(!html.includes("sk-also-must-not-appear"));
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
    const now = Math.floor(Date.now() / 1000);
    sqlite.prepare("INSERT INTO productions (job_id,studio,topic,status,stage,progress,detail,output,qa,approved_at,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)")
      .run("video-job-1","deep-history","Silk Road","awaiting_approval","approval",100,"QA passed",
        "/dashboard/artifacts/video-job-1/video/deep_history_vertical.mp4",
        JSON.stringify({
          verdict:"pass",synthetic:false,publishable:true,weighted_score:92,narration_mode:"edge-tts",
          durable_uploads:{enabled:true,verified:true,uploaded:[{key:"jobs/video-job-1/video/deep_history_vertical.mp4"}],errors:[]},
          video_outputs:[{label:"Vertical short",url:"/dashboard/artifacts/video-job-1/video/deep_history_vertical.mp4",width:1080,height:1920,duration:42}],
          blocking_failures:[],workflow_run_url:"https://github.com/ParadisLabs/deep-history-studio/actions/runs/123",
        }),null,now,now);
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
    for (const key of ["location", "weather", "engines", "tasks", "productions", "deals", "reminders", "publishing", "safety"]) {
      assert.ok(Object.prototype.hasOwnProperty.call(data, key), "missing snapshot section: " + key);
    }
    assert.equal(data.safety.live_trading_enabled, false);
    assert.equal(data.safety.publishing_enabled, false);
    assert.equal(data.publishing.enabled, false);
    assert.equal(data.publishing.ready, false);
    assert.equal(data.publishing.providers.youtube, false);
    assert.equal(data.engines.length, 6, "all six existing project engines should be listed");
    assert.equal(data.productions.length, 1);
    assert.equal(data.productions[0].qa.video_outputs[0].url, "/dashboard/artifacts/video-job-1/video/deep_history_vertical.mp4");
    assert.equal(data.productions[0].qa.durable_uploads.verified, true);
    assert.equal(data.productions[0].qa.weighted_score, 92);
    assert.equal(data.deals.length, 1);
    assert.equal(data.deals[0].status, "contacted");
    assert.equal(data.deals[0].asking, 300);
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
      assert.match(String(url), /raw\.githubusercontent\.com\/ParadisLabs\/business-flip-\/main\/data\/state\.json/);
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

  test("authenticated real production launch dispatches a publish-gated live job", async () => {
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
        body: JSON.stringify({ studio: "trendscope", topic: "Evidence-based real production", mode: "production" }),
      }, env);
      assert.equal(res.status, 202);
      const data = await res.json();
      assert.equal(dispatch.body.event_type, "opshub.phase3_produce");
      assert.equal(dispatch.body.client_payload.synthetic, false);
      assert.equal(dispatch.body.client_payload.production_mode, "production");
      assert.equal(dispatch.body.client_payload.approval_required, true);
      assert.equal(dispatch.body.client_payload.publishing_enabled, false);
      const row = sqlite.prepare("SELECT status, qa FROM productions WHERE job_id = ?").get(data.job_id);
      assert.equal(row.status, "dispatched");
      assert.equal(JSON.parse(row.qa).synthetic, false);
      assert.equal(JSON.parse(row.qa).publishable, false);
    } finally {
      globalThis.fetch = previousFetch;
    }
  });

  test("authenticated artifact preview serves only the operator-protected R2 object", async () => {
    const bytes = new TextEncoder().encode("video-bytes");
    const env = {
      DB: d1(new DatabaseSync(":memory:")),
      DASHBOARD_PASSWORD: "dashboard-test-password",
      FILES: {
        async get(key) {
          assert.equal(key, "jobs/job-123/video/preview.mp4");
          return { size: bytes.length, arrayBuffer: async () => bytes.buffer };
        },
      },
    };
    const auth = { authorization: "Basic b3BlcmF0b3I6ZGFzaGJvYXJkLXRlc3QtcGFzc3dvcmQ=" };
    const denied = await app.request("/dashboard/artifacts/job-123/video/preview.mp4", {}, env);
    assert.equal(denied.status, 401);
    const res = await app.request("/dashboard/artifacts/job-123/video/preview.mp4", { headers: auth }, env);
    assert.equal(res.status, 200);
    assert.equal(res.headers.get("content-type"), "video/mp4");
    assert.equal(res.headers.get("x-content-type-options"), "nosniff");
    assert.equal(new TextDecoder().decode(await res.arrayBuffer()), "video-bytes");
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
      assert.equal(dispatch.body.event_type, "opshub.synthetic_smoke");
      assert.equal(dispatch.body.client_payload.synthetic, true);
      assert.equal(dispatch.body.client_payload.studio, "deep-history");
    } finally {
      globalThis.fetch = previousFetch;
    }
  });

  test("dashboard approval rejects synthetic output and approves only passing editorial QA", async () => {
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
      .run("editorial-1","trendscope","Verified editorial video","awaiting_approval","approval",100,"real QA","https://github.com/ParadisLabs/faceless-studio/actions/runs/123",
        JSON.stringify({verdict:"pass",synthetic:false,publishable:true,blocking_failures:[]}),null,now,now);

    const blocked = await app.request("/dashboard/jobs/synthetic-1/approve", {method:"POST",headers}, env);
    assert.equal(blocked.status, 409);
    const approved = await app.request("/dashboard/jobs/editorial-1/approve", {method:"POST",headers}, env);
    assert.equal(approved.status, 200);
    const body = await approved.json();
    assert.equal(body.status, "approved");
    assert.equal(body.publishing_enabled, false);
    const row = sqlite.prepare("SELECT status FROM productions WHERE job_id = ?").get("editorial-1");
    assert.equal(row.status, "approved");
  });

  test("dashboard performs no server-side fetches", async () => {
    const env = { DB: d1(new DatabaseSync(":memory:")), HUB_WEBHOOK_SECRET: "x", DASHBOARD_PASSWORD: "dashboard-test-password" };
    const res = await app.request("/dashboard", { headers: { authorization: "Basic b3BlcmF0b3I6ZGFzaGJvYXJkLXRlc3QtcGFzc3dvcmQ=" } }, env);
    assert.equal(res.status, 200);
    await res.text();
  });
});
