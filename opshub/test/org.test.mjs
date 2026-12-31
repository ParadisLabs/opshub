/**
 * Organization operations: ICC Decision Desk, studio grants and deliverables,
 * team queue, activity and operator reporting. Real Worker + in-memory D1 and
 * a fake R2 binding. GitHub dispatch is mocked; no external network is used.
 */
import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { createHash, createHmac } from "node:crypto";

const dispatched = [];
globalThis.fetch = async (url, opts) => {
  const u = String(url);
  if (u.startsWith("https://api.github.com/repos/ParadisLabs/") && u.endsWith("/dispatches")) {
    dispatched.push({ url: u, body: JSON.parse(opts.body || "{}") });
    return new Response(null, { status: 204 });
  }
  throw new Error("network blocked in tests: " + u);
};

const app = (await import("../worker/index.js")).default;
const { ensureSignalTables } = await import("../worker/signals.js");
const { ensureOutcomeTables } = await import("../worker/signal_outcomes.js");
const { ensureOrgTables } = await import("../worker/org.js");

const PASSWORD = "dashboard-test-password";
const AUTH = "Basic " + Buffer.from("operator:" + PASSWORD).toString("base64");
const SECRET = "org-test-webhook-secret";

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

class FakeR2 {
  constructor() { this.map = new Map(); }
  async put(key, bytes, opts = {}) {
    this.map.set(key, { bytes: new Uint8Array(bytes), httpMetadata: opts.httpMetadata || {}, customMetadata: opts.customMetadata || {} });
  }
  async get(key) {
    const item = this.map.get(key);
    if (!item) return null;
    return {
      arrayBuffer: async () => item.bytes.buffer.slice(item.bytes.byteOffset, item.bytes.byteOffset + item.bytes.byteLength),
      httpMetadata: item.httpMetadata, customMetadata: item.customMetadata,
    };
  }
  async list({ prefix = "" } = {}) {
    const objects = [...this.map.entries()].filter(([k]) => k.startsWith(prefix)).map(([key, v]) => ({
      key, size: v.bytes.byteLength, uploaded: new Date(), httpMetadata: v.httpMetadata,
    }));
    return { objects, truncated: false };
  }
  async delete(key) { this.map.delete(key); }
}

async function setup() {
  const sqlite = new DatabaseSync(":memory:");
  const r2 = new FakeR2();
  const env = {
    DB: d1(sqlite), DASHBOARD_PASSWORD: PASSWORD, HUB_WEBHOOK_SECRET: SECRET,
    HUB_GITHUB_TOKEN: "test-token", FILES: r2,
  };
  await ensureSignalTables(env.DB);
  await ensureOutcomeTables(env.DB);
  await ensureOrgTables(env.DB);
  return { sqlite, env, r2 };
}

async function owner(env, path, { method = "GET", body } = {}) {
  const headers = { authorization: AUTH };
  if (body !== undefined) headers["content-type"] = "application/json";
  return app.request(path, { method, headers, body: body !== undefined ? JSON.stringify(body) : undefined }, env);
}

async function createOperator(env, username, grants, extra = {}) {
  const res = await owner(env, "/dashboard/users", {
    method: "POST",
    body: {
      display_name: username, username, passcode: "InitialPass123",
      permissions: [{ engine_id: "icc", access_level: "read_only" }],
      grants, org_role: extra.org_role || "collaborator", ...extra,
    },
  });
  const data = await res.json();
  assert.equal(res.status, 201, "create " + username + ": " + JSON.stringify(data));
  return { id: data.user.id, username, passcode: "InitialPass123" };
}

async function loginCookie(env, username, passcode = "InitialPass123") {
  const res = await app.request("/user/login", {
    method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ username, passcode }),
  }, env);
  assert.equal(res.status, 200, "login " + username);
  return (res.headers.get("set-cookie") || "").split(";")[0];
}

async function as(env, cookie, path, { method = "GET", body } = {}) {
  const headers = { cookie };
  if (body !== undefined) headers["content-type"] = "application/json";
  return app.request(path, { method, headers, body: body !== undefined ? JSON.stringify(body) : undefined }, env);
}

const NOW = Math.floor(Date.now() / 1000);
const T0 = NOW - 3 * 3600;

function addSignal(sqlite, over = {}) {
  const s = {
    signal_id: "s1", symbol: "BTC", direction: 1, timeframe: "15m", entry: 100, sl: 95, tp: 110, tp_r: 2,
    tier: "A", quality: 80, momentum: 75, session: "LONDON", regime: 1, status: "pending",
    reason: "test setup", created_at: T0, updated_at: T0, revision: 1, ...over,
  };
  sqlite.prepare(
    `INSERT INTO icc_signals (signal_id, symbol, direction, timeframe, entry, sl, tp, tp_r, tier, quality, momentum,
       session, regime, status, reason, created_at, updated_at, revision) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`
  ).run(s.signal_id, s.symbol, s.direction, s.timeframe, s.entry, s.sl, s.tp, s.tp_r, s.tier, s.quality, s.momentum,
    s.session, s.regime, s.status, s.reason, s.created_at, s.updated_at, s.revision);
  return s;
}

function addEngineResult(sqlite, signalId, r, at = T0) {
  sqlite.prepare(
    "INSERT INTO icc_engine_results (signal_id, r_multiple, exit_price, closed_at, reason, source, created_at) VALUES (?,?,?,?,?,?,?)"
  ).run(signalId, r, 100, at, "managed close", "icc-engine", at);
}

function addOutcome(sqlite, signalId, state, r = null) {
  sqlite.prepare(
    `INSERT INTO icc_signal_outcomes (signal_id, state, execution_mode, r_multiple, rule_version, evaluated_at)
     VALUES (?,?,?,?,?,?)`
  ).run(signalId, state, "hypothetical", r, "icc-outcome-v1", NOW);
}

function seedAnalytics(sqlite) {
  addSignal(sqlite, { signal_id: "s1" });
  addSignal(sqlite, { signal_id: "s2", status: "closed", created_at: T0 - 1000, updated_at: T0 - 1000 });
  addEngineResult(sqlite, "s2", 2);
  addSignal(sqlite, { signal_id: "s3", status: "closed", created_at: T0 - 2000, updated_at: T0 - 2000 });
  addEngineResult(sqlite, "s3", -1);
  addSignal(sqlite, { signal_id: "s5", status: "closed", created_at: T0 - 3000, updated_at: T0 - 3000 });
  addOutcome(sqlite, "s5", "expired");
  addSignal(sqlite, { signal_id: "s4", symbol: "ETH", direction: -1, timeframe: "60m", entry: 2000, sl: 2100, tp: 1800, tp_r: 2, created_at: T0 + 100, updated_at: T0 + 100 });
  for (const [id, mins] of [["s8", 200], ["s9", 300], ["s10", 400], ["s11", 500]]) {
    addSignal(sqlite, { signal_id: id, symbol: "ETH", direction: -1, timeframe: "60m", entry: 2000 + mins, sl: 2100 + mins, tp: 1800 + mins, created_at: T0 + mins, updated_at: T0 + mins });
  }
}

async function createOpp(env, signalId, userIds, extra = {}) {
  const res = await owner(env, "/dashboard/org/opportunities", {
    method: "POST",
    body: { signal_id: signalId, user_ids: userIds, expires_at: Date.now() / 1000 + 3600, ...extra },
  });
  const data = await res.json();
  return { res, data };
}

async function upload(env, key, bytes, type = "application/octet-stream") {
  const buf = Buffer.from(bytes);
  const hash = createHash("sha256").update(buf).digest("hex");
  const sig = "sha256=" + createHmac("sha256", SECRET).update(`POST\n${key}\n${hash}`).digest("hex");
  const path = "/files/" + key.split("/").map(encodeURIComponent).join("/");
  return app.request(path, { method: "POST", headers: { "content-type": type, "x-hub-signature-256": sig }, body: buf }, env);
}

async function signedJobStatus(env, jobId, payload) {
  const raw = JSON.stringify(payload);
  const sig = "sha256=" + createHmac("sha256", SECRET).update(raw).digest("hex");
  return app.request(`/jobs/${jobId}/status`, {
    method: "POST", headers: { "content-type": "application/json", "x-hub-signature-256": sig }, body: raw,
  }, env);
}

describe("org permissions and ICC analytics", () => {
  test("granular grants are stored, returned by /user/api/me and apply immediately", async () => {
    const { env } = await setup();
    const op = await createOperator(env, "analyst", ["icc.view_analytics"], { org_role: "trading_operator" });
    const cookie = await loginCookie(env, op.username);
    const me = await (await as(env, cookie, "/user/api/me")).json();
    assert.equal(me.org_role, "trading_operator");
    assert.deepEqual(me.grants, ["icc.view_analytics"]);
    const denied = await as(env, cookie, "/dashboard/org/opportunities");
    assert.equal(denied.status, 403);
    const patched = await owner(env, "/dashboard/users/" + op.id, { method: "PATCH", body: { grants: ["icc.view_opportunities"] } });
    assert.equal(patched.status, 200);
    const now = await (await as(env, cookie, "/dashboard/org/opportunities")).json();
    assert.equal(Array.isArray(now.opportunities), true);
    const analytics = await as(env, cookie, "/dashboard/org/analytics");
    assert.equal(analytics.status, 403);
    const bad = await owner(env, "/dashboard/users/" + op.id, { method: "PATCH", body: { grants: ["icc.not_real"] } });
    assert.equal(bad.status, 400);
    // Role and grants are audited by the owner routes; check the audit action.
    const audit = await (await owner(env, "/dashboard/users/audit")).json();
    assert.ok(audit.entries.some((e) => e.action === "user.grants_updated"));
    assert.ok(audit.entries.some((e) => e.action === "user.created" && e.details.org_role === "trading_operator"));
  });

  test("historical analytics reuses existing signal outcome rules with counts", async () => {
    const { sqlite, env } = await setup();
    seedAnalytics(sqlite);
    const analyst = await createOperator(env, "analyst2", ["icc.view_analytics"]);
    const cookie = await loginCookie(env, analyst.username);
    const res = await as(env, cookie, "/dashboard/org/analytics");
    assert.equal(res.status, 200);
    const data = await res.json();
    assert.equal(data.total_signals, 9);
    assert.equal(data.summary.evaluated, 2);
    assert.equal(data.summary.wins, 1);
    assert.equal(data.summary.losses, 1);
    assert.equal(data.summary.win_rate, 0.5);
    assert.equal(data.populations.engine_managed, 2);
    assert.equal(data.populations.merged, false);
    assert.ok(data.rules.source_files.some((f) => f.includes("summariseSignalQuality")));
    assert.ok(Array.isArray(data.breakdown.momentum));
    assert.ok(data.breakdown.momentum.some((b) => b.bucket === "75+" && b.evaluated >= 2));
  });
});

describe("ICC Decision Desk", () => {
  test("opportunity creation maps stored signal fields and shows traceable historical evidence", async () => {
    const { sqlite, env } = await setup();
    seedAnalytics(sqlite);
    const opA = await createOperator(env, "opa", ["icc.view_opportunities", "icc.decide_take", "icc.decide_skip", "icc.record_execution"]);
    const opB = await createOperator(env, "opb", ["icc.view_opportunities", "icc.decide_take", "icc.decide_skip"]);
    const opC = await createOperator(env, "opc", ["icc.view_opportunities"]);
    const { res, data } = await createOpp(env, "s1", [opA.id, opB.id]);
    assert.equal(res.status, 201);
    const o = data.opportunity;
    assert.equal(o.symbol, "BTC");
    assert.equal(o.side, "BUY");
    assert.equal(o.entry, 100);
    assert.equal(o.sl, 95);
    assert.equal(o.tp, 110);
    assert.equal(o.momentum, 75);
    assert.equal(o.quality, 80);
    assert.equal(o.status, "open");
    assert.deepEqual(o.assigned_operators.sort(), ["opa", "opb"]);
    const ev = o.historical_evidence.primary;
    assert.equal(ev.cohort, "BTC BUY 15m");
    assert.equal(ev.observations, 3);
    assert.equal(ev.resolved, 2);
    assert.equal(ev.wins, 1);
    assert.equal(ev.losses, 1);
    assert.equal(ev.pending, 0);
    assert.equal(ev.expired_or_invalidated, 1);
    assert.equal(ev.win_rate, 0.5);
    assert.match(ev.note, /provisional/i);
    assert.equal(ev.recent_30d.resolved, 2);
    // duplicate opportunity for the same active signal is refused
    const dup = await createOpp(env, "s1", [opA.id]);
    assert.equal(dup.res.status, 409);
  });

  test("multiple operators: take, skip, duplicate/conflict protection and assignment isolation", async () => {
    const { sqlite, env } = await setup();
    seedAnalytics(sqlite);
    const opA = await createOperator(env, "opa", ["icc.view_opportunities", "icc.decide_take", "icc.decide_skip", "icc.record_execution"]);
    const opB = await createOperator(env, "opb", ["icc.view_opportunities", "icc.decide_take", "icc.decide_skip"]);
    const opC = await createOperator(env, "opc", ["icc.view_opportunities"]);
    const { data } = await createOpp(env, "s1", [opA.id, opB.id]);
    const id = data.opportunity.opportunity_id;
    const ca = await loginCookie(env, "opa");
    const cb = await loginCookie(env, "opb");
    const cc = await loginCookie(env, "opc");
    // C is not assigned: no listing, direct read refused, decision refused.
    const listC = await (await as(env, cc, "/dashboard/org/opportunities")).json();
    assert.equal(listC.opportunities.length, 0);
    assert.equal((await as(env, cc, "/dashboard/org/opportunities/" + id)).status, 403);
    assert.equal((await as(env, cc, "/dashboard/org/opportunities/" + id + "/decision", { method: "POST", body: { decision: "TAKE" } })).status, 403);
    // A and B see it.
    assert.equal((await as(env, cb, "/dashboard/org/opportunities")).status, 200);
    assert.equal((await (await as(env, cb, "/dashboard/org/opportunities")).json()).opportunities.length, 1);
    // Upper/lower case accepted; TAKE by A.
    const take = await as(env, ca, "/dashboard/org/opportunities/" + id + "/decision", { method: "POST", body: { decision: "take", comment: "Setup looks clean" } });
    assert.equal(take.status, 201);
    const takeBody = await take.json();
    assert.equal(takeBody.opportunity_status, "accepted");
    assert.equal(takeBody.opportunity.accepted_by[0].operator_username, "opa");
    assert.equal(takeBody.opportunity.my_decision.decision, "TAKE");
    // Duplicate TAKE by same operator is refused.
    const again = await as(env, ca, "/dashboard/org/opportunities/" + id + "/decision", { method: "POST", body: { decision: "TAKE" } });
    assert.equal(again.status, 409);
    // Other operator cannot conflict after acceptance.
    const conflict = await as(env, cb, "/dashboard/org/opportunities/" + id + "/decision", { method: "POST", body: { decision: "SKIP" } });
    assert.equal(conflict.status, 409);
    const dbCount = sqlite.prepare("SELECT COUNT(*) AS n FROM icc_opportunity_decisions").get().n;
    assert.equal(dbCount, 1);
    // Second opportunity: D decides SKIP only (all assigned skipped -> skipped).
    const opD = await createOperator(env, "opd", ["icc.view_opportunities", "icc.decide_skip"]);
    const cd = await loginCookie(env, "opd");
    const opp2 = (await createOpp(env, "s4", [opD.id])).data.opportunity.opportunity_id;
    const skip = await as(env, cd, "/dashboard/org/opportunities/" + opp2 + "/decision", { method: "POST", body: { decision: "SKIP", reason: "Too volatile" } });
    assert.equal(skip.status, 201);
    assert.equal((await skip.json()).opportunity_status, "skipped");
    // D has no icc.decide_take grant: a TAKE attempt is refused for permission,
    // not treated as a duplicate decision.
    const skipAgain = await as(env, cd, "/dashboard/org/opportunities/" + opp2 + "/decision", { method: "POST", body: { decision: "TAKE" } });
    assert.equal(skipAgain.status, 403);
    const dupSkip = await as(env, cd, "/dashboard/org/opportunities/" + opp2 + "/decision", { method: "POST", body: { decision: "SKIP" } });
    assert.equal(dupSkip.status, 409);
    // Owner sees everything and can distinguish accepted from skipped.
    const ownerList = await (await owner(env, "/dashboard/org/opportunities")).json();
    const mine1 = ownerList.opportunities.find((x) => x.opportunity_id === id);
    const mine2 = ownerList.opportunities.find((x) => x.opportunity_id === opp2);
    assert.equal(mine1.status, "accepted");
    assert.equal(mine2.status, "skipped");
    assert.equal(mine2.skipped_by[0].reason, "Too volatile");
  });

  test("execution records are separate from decisions, expired opportunities refuse decisions, cancellation is owner-only", async () => {
    const { sqlite, env } = await setup();
    seedAnalytics(sqlite);
    const op = await createOperator(env, "execop", ["icc.view_opportunities", "icc.decide_take", "icc.record_execution"]);
    const noExec = await createOperator(env, "noexec", ["icc.view_opportunities", "icc.decide_take"]);
    const c1 = await loginCookie(env, "execop");
    const c2 = await loginCookie(env, "noexec");
    const id = (await createOpp(env, "s1", [op.id])).data.opportunity.opportunity_id;
    // Execution before acceptance is refused.
    assert.equal((await as(env, c1, "/dashboard/org/opportunities/" + id + "/executions", { method: "POST", body: { entry_price: 100 } })).status, 409);
    await as(env, c1, "/dashboard/org/opportunities/" + id + "/decision", { method: "POST", body: { decision: "TAKE" } });
    const ex = await as(env, c1, "/dashboard/org/opportunities/" + id + "/executions", { method: "POST", body: { entry_price: 100.5, exit_price: 108, outcome_r: 1.5, broker: "paper", ticket: "T-1", comment: "manual fill" } });
    assert.equal(ex.status, 201);
    const exBody = await ex.json();
    assert.equal(exBody.opportunity.status, "accepted");
    assert.equal(exBody.opportunity.decisions.length, 1);
    assert.equal(exBody.opportunity.executions.length, 1);
    assert.equal(exBody.opportunity.executed, true);
    assert.equal(sqlite.prepare("SELECT COUNT(*) AS n FROM icc_executions").get().n, 1);
    // Operator without record_execution cannot record.
    const id2 = (await createOpp(env, "s4", [noExec.id])).data.opportunity.opportunity_id;
    await as(env, c2, "/dashboard/org/opportunities/" + id2 + "/decision", { method: "POST", body: { decision: "TAKE" } });
    assert.equal((await as(env, c2, "/dashboard/org/opportunities/" + id2 + "/executions", { method: "POST", body: { entry_price: 2000 } })).status, 403);
    // Expiry: a short deadline that has passed.
    const id3 = (await createOpp(env, "s8", [op.id], { expires_at: Date.now() / 1000 + 60 })).data.opportunity.opportunity_id;
    sqlite.prepare("UPDATE icc_opportunities SET expires_at = ? WHERE opportunity_id = ?").run(NOW - 10, id3);
    const list = await (await as(env, c1, "/dashboard/org/opportunities")).json();
    assert.equal(list.opportunities.find((o) => o.opportunity_id === id3).status, "expired");
    assert.equal((await as(env, c1, "/dashboard/org/opportunities/" + id3 + "/decision", { method: "POST", body: { decision: "TAKE" } })).status, 409);
    // Cancel is owner-only.
    const id4 = (await createOpp(env, "s9", [op.id])).data.opportunity.opportunity_id;
    assert.equal((await as(env, c1, "/dashboard/org/opportunities/" + id4 + "/cancel", { method: "POST", body: { reason: "no" } })).status, 403);
    const cancelled = await owner(env, "/dashboard/org/opportunities/" + id4 + "/cancel", { method: "POST", body: { reason: "Owner withdrew it" } });
    assert.equal(cancelled.status, 200);
    const cbody = await cancelled.json();
    assert.equal(cbody.opportunity.status, "cancelled");
    assert.equal((await as(env, c1, "/dashboard/org/opportunities/" + id4 + "/decision", { method: "POST", body: { decision: "TAKE" } })).status, 409);
  });

  test("manage grants allow delegation; finish controls and unavailable endpoints stay closed", async () => {
    const { sqlite, env } = await setup();
    seedAnalytics(sqlite);
    const mgr = await createOperator(env, "manager", ["icc.manage_opportunities", "icc.manage_assignments"]);
    const worker = await createOperator(env, "worker", ["icc.view_opportunities"]);
    const plain = await createOperator(env, "plain", []);
    const cm = await loginCookie(env, "manager");
    const cp = await loginCookie(env, "plain");
    const created = await as(env, cm, "/dashboard/org/opportunities", { method: "POST", body: { signal_id: "s1", user_ids: [worker.id] } });
    assert.equal(created.status, 201);
    const id = (await created.json()).opportunity.opportunity_id;
    const assigned = await as(env, cm, "/dashboard/org/opportunities/" + id + "/assign", { method: "POST", body: { user_ids: [worker.id], replace: true } });
    assert.equal(assigned.status, 200);
    assert.equal((await as(env, cm, "/dashboard/org/opportunities/" + id + "/cancel", { method: "POST", body: {} })).status, 403);
    // No grants at all: all organization endpoints denied.
    for (const path of ["/dashboard/org/analytics", "/dashboard/org/opportunities", "/dashboard/org/queue", "/dashboard/org/deliverables"]) {
      assert.equal((await as(env, cp, path)).status, 403, path + " must be denied");
    }
    assert.equal((await as(env, cp, "/dashboard/org/team")).status, 403);
    assert.equal((await as(env, cp, "/dashboard/org/performance")).status, 403);
    assert.equal((await as(env, cp, "/dashboard/org/tasks", { method: "POST", body: { title: "x", assigned_to: worker.id } })).status, 403);
  });
});

describe("studio operations and shared deliverables", () => {
  test("unpermitted trigger is refused, permitted trigger creates a real job record and stays behind existing guards", async () => {
    const { sqlite, env } = await setup();
    dispatched.length = 0;
    const viewer = await createOperator(env, "viewer", ["studio.trendscope.view"]);
    const engineer = await createOperator(env, "engineer", ["studio.deep-history.trigger", "studio.deep-history.view", "studio.deep-history.download", "studio.deep-history.deliver", "studio.deep-history.review", "studio.deep-history.monitor"]);
    const cv = await loginCookie(env, "viewer");
    const ce = await loginCookie(env, "engineer");
    assert.equal((await as(env, cv, "/dashboard/produce", { method: "POST", body: { studio: "trendscope", topic: "x" } })).status, 403);
    assert.equal((await as(env, ce, "/dashboard/produce", { method: "POST", body: { studio: "trendscope", topic: "x" } })).status, 403);
    assert.equal(dispatched.length, 0);
    const trig = await as(env, ce, "/dashboard/produce", { method: "POST", body: { studio: "deep-history", topic: "Roman test doc" } });
    assert.equal(trig.status, 202);
    const trigBody = await trig.json();
    const jobId = trigBody.job_id;
    assert.ok(jobId);
    assert.equal(dispatched.length, 1);
    assert.match(dispatched[0].url, /deep-history-studio\/dispatches$/);
    assert.equal(dispatched[0].body.client_payload.job_id, jobId);
    assert.equal(dispatched[0].body.client_payload.publishing_enabled, false);
    const meta = sqlite.prepare("SELECT * FROM studio_jobs WHERE job_id = ?").get(jobId);
    assert.equal(meta.studio, "deep-history");
    assert.equal(meta.triggered_by_username, "engineer");
    assert.equal(meta.triggered_by_user_id, engineer.id);
    assert.equal(meta.status, "dispatched");
    assert.equal(sqlite.prepare("SELECT COUNT(*) AS n FROM productions WHERE job_id = ?").get(jobId).n, 1);
    assert.ok(sqlite.prepare("SELECT COUNT(*) AS n FROM org_activity WHERE action = 'studio.production_triggered' AND resource_id = ?").get(jobId).n >= 1);
    assert.ok(sqlite.prepare("SELECT COUNT(*) AS n FROM user_notifications WHERE user_id = 'owner'").get().n >= 1);
    assert.ok(sqlite.prepare("SELECT COUNT(*) AS n FROM user_notifications WHERE user_id = ?").get(engineer.id).n >= 1);
    // Job visibility: engineer sees it; trendscope-only viewer does not.
    const ejobs = await (await as(env, ce, "/dashboard/org/studios/jobs")).json();
    assert.equal(ejobs.jobs.length, 1);
    assert.equal(ejobs.jobs[0].job_id, jobId);
    const vjobs = await (await as(env, cv, "/dashboard/org/studios/jobs")).json();
    assert.equal(vjobs.jobs.length, 0);
    // Global stop still blocks an authorized trigger.
    await owner(env, "/dashboard/stop", { method: "POST", body: {} });
    const blocked = await as(env, ce, "/dashboard/produce", { method: "POST", body: { studio: "deep-history", topic: "Blocked" } });
    assert.equal(blocked.status, 423);
    await owner(env, "/dashboard/resume", { method: "POST", body: {} });
  });

  test("deliverable checksums verify stored bytes, flag tampering and invalidate on re-upload", async () => {
    const { sqlite, env, r2 } = await setup();
    dispatched.length = 0;
    const trig = await owner(env, "/dashboard/produce", { method: "POST", body: { studio: "deep-history", topic: "Checksum job" } });
    assert.equal(trig.status, 202);
    const jobId = (await trig.json()).job_id;
    const key = `jobs/${jobId}/video/final.mp4`;
    const original = Buffer.from("verified-video-bytes");
    const digest = createHash("sha256").update(original).digest("hex");
    assert.equal((await upload(env, key, original, "video/mp4")).status, 200);
    const row = sqlite.prepare("SELECT * FROM deliverables WHERE r2_key = ?").get(key);
    assert.equal(row.sha256, digest, "upload hook must store the upload digest");
    assert.equal(row.verify_status, "unverified");
    const verified = await owner(env, `/dashboard/org/deliverables/${row.id}/verify`, { method: "POST", body: {} });
    assert.equal(verified.status, 200);
    const verifiedBody = await verified.json();
    assert.equal(verifiedBody.verified, true);
    assert.equal(verifiedBody.sha256, digest);
    assert.equal(verifiedBody.deliverable.verify_status, "verified");
    assert.ok(verifiedBody.deliverable.verified_at);
    assert.ok(sqlite.prepare("SELECT COUNT(*) AS n FROM org_activity WHERE action = 'deliverable.verified' AND resource_id = ?").get(row.id).n >= 1);

    // Tampering with the stored bytes must fail verification and stay recorded.
    const stored = r2.map.get(key);
    const altered = new TextEncoder().encode("tampered-video-bytes");
    stored.bytes = altered;
    const mismatch = await owner(env, `/dashboard/org/deliverables/${row.id}/verify`, { method: "POST", body: {} });
    assert.equal(mismatch.status, 409);
    const mismatchBody = await mismatch.json();
    assert.equal(mismatchBody.verified, false);
    assert.equal(mismatchBody.status, "mismatch");
    assert.equal(sqlite.prepare("SELECT verify_status FROM deliverables WHERE id = ?").get(row.id).verify_status, "mismatch");
    assert.equal(sqlite.prepare("SELECT verified_at FROM deliverables WHERE id = ?").get(row.id).verified_at, null);

    // Re-uploading the same key resets verification, and the original bytes verify again.
    assert.equal((await upload(env, key, original, "video/mp4")).status, 200);
    assert.equal(sqlite.prepare("SELECT verify_status FROM deliverables WHERE id = ?").get(row.id).verify_status, "unverified");
    assert.equal(sqlite.prepare("SELECT verified_at FROM deliverables WHERE id = ?").get(row.id).verified_at, null);
    const again = await owner(env, `/dashboard/org/deliverables/${row.id}/verify`, { method: "POST", body: {} });
    assert.equal(again.status, 200);
    assert.equal((await again.json()).verified, true);

    // A missing object is reported as missing, not verified.
    await r2.delete(key);
    const missing = await owner(env, `/dashboard/org/deliverables/${row.id}/verify`, { method: "POST", body: {} });
    assert.equal(missing.status, 404);
    assert.equal((await missing.json()).status, "missing");
  });

  test("artifacts register automatically, stay private, download under permission and delivery is tracked separately", async () => {
    const { sqlite, env, r2 } = await setup();
    dispatched.length = 0;
    const engineer = await createOperator(env, "studioop", ["studio.deep-history.trigger", "studio.deep-history.view", "studio.deep-history.download", "studio.deep-history.deliver", "studio.deep-history.review", "studio.deep-history.monitor"]);
    const reader = await createOperator(env, "studio-reader", ["studio.deep-history.view"]);
    const other = await createOperator(env, "other-viewer", ["studio.trendscope.view"]);
    const ce = await loginCookie(env, "studioop");
    const cr = await loginCookie(env, "studio-reader");
    const co = await loginCookie(env, "other-viewer");
    const trig = await as(env, ce, "/dashboard/produce", { method: "POST", body: { studio: "deep-history", topic: "Artifact job" } });
    assert.equal(trig.status, 202);
    const jobId = (await trig.json()).job_id;

    for (const [key, body, type] of [
      [`jobs/${jobId}/video/final.mp4`, "fake-mp4-bytes", "video/mp4"],
      [`jobs/${jobId}/subtitles/final.srt`, "1\n00:00:00,000 --> 00:00:01,000\nHello\n", "application/x-subrip"],
      [`jobs/${jobId}/thumbnail/thumb.png`, "fake-png", "image/png"],
      [`jobs/${jobId}/manifest/package.json`, JSON.stringify({ job_id: jobId }), "application/json"],
    ]) {
      const up = await upload(env, key, body, type);
      assert.equal(up.status, 200, "upload " + key);
    }
    const rows = sqlite.prepare("SELECT * FROM deliverables WHERE job_id = ? ORDER BY artifact_type").all(jobId);
    assert.equal(rows.length, 4);
    const types = rows.map((r) => r.artifact_type).sort();
    assert.deepEqual(types, ["mp4", "package", "srt", "thumbnail"]);
    const mp4Row = rows.find((r) => r.artifact_type === "mp4");
    assert.equal(mp4Row.r2_key, `jobs/${jobId}/video/final.mp4`);
    assert.equal(mp4Row.sha256, createHash("sha256").update("fake-mp4-bytes").digest("hex"));
    assert.equal(rows.every((r) => r.studio === "deep-history" && r.status === "ready"), true);
    assert.equal((await as(env, cr, `/dashboard/org/deliverables/${mp4Row.id}/verify`, { method: "POST", body: {} })).status, 403, "view-only reader cannot verify downloads");
    assert.equal((await as(env, co, `/dashboard/org/deliverables/${mp4Row.id}/verify`, { method: "POST", body: {} })).status, 403, "other studio cannot verify");

    // Completed status propagates to the studio job row.
    const st = await signedJobStatus(env, jobId, { schema_version: "1.0", job_id: jobId, studio: "deep-history", status: "complete", stage: "done", progress: 100, detail: "done", qa: { verdict: "pass", synthetic: true, publishable: false } });
    assert.equal(st.status, 200);
    assert.equal(sqlite.prepare("SELECT status FROM productions WHERE job_id = ?").get(jobId).status, "complete");
    assert.equal(sqlite.prepare("SELECT status FROM studio_jobs WHERE job_id = ?").get(jobId).status, "complete");

    // Visibility and access control.
    const ownerList = await (await owner(env, "/dashboard/org/deliverables")).json();
    assert.equal(ownerList.deliverables.length, 4);
    const readerList = await (await as(env, cr, "/dashboard/org/deliverables")).json();
    assert.equal(readerList.deliverables.length, 4);
    const otherList = await (await as(env, co, "/dashboard/org/deliverables")).json();
    assert.equal(otherList.deliverables.length, 0);
    const mp4 = rows.find((r) => r.artifact_type === "mp4");
    assert.equal((await as(env, cr, "/dashboard/org/deliverables")).status, 200);
    assert.equal((await as(env, cr, `/dashboard/org/deliverables/${mp4.id}/file`)).status, 403, "view without download grant is refused");
    assert.equal((await as(env, co, `/dashboard/org/deliverables/${mp4.id}/file`)).status, 403, "other studio cannot read");
    const file = await as(env, ce, `/dashboard/org/deliverables/${mp4.id}/file`);
    assert.equal(file.status, 200);
    assert.equal(await file.text(), "fake-mp4-bytes");
    assert.match(file.headers.get("content-disposition") || "", /attachment/);
    assert.equal(file.headers.get("cache-control"), "private, no-store");
    assert.ok(sqlite.prepare("SELECT COUNT(*) AS n FROM org_activity WHERE action = 'deliverable.downloaded' AND actor_user_id = ?").get(engineer.id).n >= 1);
    // No public route exists without an authenticated actor.
    assert.equal((await app.request(`/dashboard/org/deliverables/${mp4.id}/file`, {}, env)).status, 401);

    // Delivery workflow permissions and state.
    assert.equal((await as(env, cr, `/dashboard/org/deliverables/${mp4.id}/delivery`, { method: "POST", body: { action: "mark_delivered", destination: "Archive" } })).status, 403);
    const pkg = rows.find((r) => r.artifact_type === "package");
    const confirm = await as(env, ce, `/dashboard/org/deliverables/${pkg.id}/delivery`, { method: "POST", body: { action: "confirm_upload", comment: "uploaded" } });
    assert.equal(confirm.status, 200);
    assert.equal((await confirm.json()).status, "upload_confirmed");
    const delivered = await as(env, ce, `/dashboard/org/deliverables/${mp4.id}/delivery`, { method: "POST", body: { action: "mark_delivered", destination: "Client folder", platform: "archive", comment: "sent" } });
    assert.equal(delivered.status, 200);
    const dbody = await delivered.json();
    assert.equal(dbody.status, "delivered");
    assert.equal(dbody.deliverable.delivery_destination, "Client folder");
    assert.equal(dbody.deliverable.delivery_records.some((r) => r.action === "mark_delivered" && r.platform === "archive"), true);
    // Reject requires a comment.
    assert.equal((await owner(env, `/dashboard/org/deliverables/${mp4.id}/delivery`, { method: "POST", body: { action: "reject" } })).status, 400);
    // Reader cannot approve; reviewer can; approval is final for confirm_upload.
    assert.equal((await as(env, cr, `/dashboard/org/deliverables/${mp4.id}/delivery`, { method: "POST", body: { action: "approve" } })).status, 403);
    const approve = await as(env, ce, `/dashboard/org/deliverables/${mp4.id}/delivery`, { method: "POST", body: { action: "approve", comment: "looks good" } });
    assert.equal(approve.status, 200);
    assert.equal((await approve.json()).status, "approved");
    assert.equal((await as(env, ce, `/dashboard/org/deliverables/${pkg.id}/delivery`, { method: "POST", body: { action: "reject", comment: "bad" } })).status, 200);
    assert.equal(sqlite.prepare("SELECT COUNT(*) AS n FROM org_activity WHERE action = 'deliverable.approve'").get().n, 1);
    // Publishing remains disabled; approval never starts a publish job.
    assert.equal(dispatched.length, 1, "approval must not dispatch a publish workflow");

    // R2 sync finds objects uploaded outside the hook.
    await r2.put(`jobs/${jobId}/audio/narration.mp3`, new TextEncoder().encode("audio-bytes"), { httpMetadata: { contentType: "audio/mpeg" } });
    const sync = await owner(env, "/dashboard/org/deliverables/sync", { method: "POST", body: {} });
    assert.equal(sync.status, 200);
    const syncBody = await sync.json();
    assert.equal(syncBody.registered, 1);
    assert.equal(sqlite.prepare("SELECT COUNT(*) AS n FROM deliverables WHERE job_id = ?").get(jobId).n, 5);
    // Failed job handling is visible.
    const failed = await signedJobStatus(env, jobId, { schema_version: "1.0", job_id: jobId, studio: "deep-history", status: "failed", stage: "rendering", progress: 40, detail: "render failed" });
    assert.equal(failed.status, 200);
    const jobs = await (await as(env, ce, "/dashboard/org/studios/jobs")).json();
    assert.equal(jobs.jobs.find((j) => j.job_id === jobId).status, "failed");
    assert.ok(sqlite.prepare("SELECT COUNT(*) AS n FROM org_activity WHERE action = 'studio.job_failed'").get().n >= 1);
  });
});

describe("team operations, activity, reporting and immediate revocation", () => {
  test("task assignment, queue isolation, performance reporting and activity feed", async () => {
    const { sqlite, env } = await setup();
    dispatched.length = 0;
    seedAnalytics(sqlite);
    const opA = await createOperator(env, "perfop", ["icc.view_opportunities", "icc.decide_take", "icc.record_execution", "studio.deep-history.trigger", "studio.deep-history.view", "studio.deep-history.history", "studio.deep-history.download"], { org_role: "trading_operator" });
    const opB = await createOperator(env, "otherperf", ["icc.view_opportunities"], { org_role: "viewer" });
    const ca = await loginCookie(env, "perfop");
    const cb = await loginCookie(env, "otherperf");
    const id = (await createOpp(env, "s1", [opA.id])).data.opportunity.opportunity_id;
    await as(env, ca, "/dashboard/org/opportunities/" + id + "/decision", { method: "POST", body: { decision: "TAKE" } });
    await as(env, ca, "/dashboard/org/opportunities/" + id + "/executions", { method: "POST", body: { entry_price: 100, outcome_r: 1.5 } });
    // Trigger a studio job and mark it complete via the signed contract.
    const trig = await as(env, ca, "/dashboard/produce", { method: "POST", body: { studio: "deep-history", topic: "Perf job" } });
    assert.equal(trig.status, 202);
    const jobId = (await trig.json()).job_id;
    await signedJobStatus(env, jobId, { schema_version: "1.0", job_id: jobId, studio: "deep-history", status: "complete", stage: "done", progress: 100, detail: "done", qa: { verdict: "pass" } });
    // Owner assigns a task; only assignee can see/update it.
    const taskRes = await owner(env, "/dashboard/org/tasks", { method: "POST", body: { title: "Review packaging", kind: "review", assigned_to: opA.id, note: "Check QA receipt" } });
    assert.equal(taskRes.status, 201);
    const taskId = (await taskRes.json()).task.id;
    const qa = await (await as(env, ca, "/dashboard/org/queue")).json();
    assert.equal(qa.tasks.some((t) => t.id === taskId), true);
    assert.equal(qa.assigned_opportunities.some((o) => o.opportunity_id === id), true);
    const qb = await (await as(env, cb, "/dashboard/org/queue")).json();
    assert.equal(qb.tasks.some((t) => t.id === taskId), false);
    assert.equal((await as(env, cb, `/dashboard/org/tasks/${taskId}/status`, { method: "POST", body: { status: "done" } })).status, 403);
    assert.equal((await as(env, ca, `/dashboard/org/tasks/${taskId}/status`, { method: "POST", body: { status: "done" } })).status, 200);
    // Non-owner cannot read team or performance.
    assert.equal((await as(env, ca, "/dashboard/org/team")).status, 403);
    assert.equal((await as(env, ca, "/dashboard/org/performance")).status, 403);
    const team = await (await owner(env, "/dashboard/org/team")).json();
    assert.equal(team.opportunities.length, 1);
    assert.ok(team.deliverables !== undefined);
    assert.ok(team.activity.some((a) => a.action === "opportunity.created"));
    assert.ok(team.activity.some((a) => a.action === "opportunity.take" && a.actor_username === "perfop"));
    assert.ok(team.activity.some((a) => a.action === "opportunity.execution_recorded"));
    assert.ok(team.activity.some((a) => a.action === "studio.production_triggered" && a.actor_username === "perfop"));
    assert.ok(team.activity.some((a) => a.action === "task.assigned"));
    const t = team.performance.trading_operators.find((x) => x.username === "perfop");
    assert.equal(t.opportunities_assigned, 1);
    assert.equal(t.take_decisions, 1);
    assert.equal(t.executions_recorded, 1);
    assert.equal(t.resolved_outcomes, 1);
    assert.equal(t.wins, 1);
    assert.equal(t.decision_accuracy, 1);
    assert.match(t.note, /resolved/);
    const s = team.performance.studio_operators.find((x) => x.username === "perfop");
    assert.equal(s.productions_triggered, 1);
    assert.equal(s.successful_jobs, 1);
    assert.ok(s.average_completion_seconds !== null);
    assert.match(team.performance.note, /not profitability/i);
    // Operator performance is not exposed to other operators.
    const queueB = await (await as(env, cb, "/dashboard/org/queue")).json();
    assert.equal(queueB.assigned_opportunities.length, 0);
    // Immediate grant revocation: the current session stays valid for reading
    // itself but every removed operation is refused on the next request.
    const revoke = await owner(env, "/dashboard/users/" + opA.id, { method: "PATCH", body: { grants: [] } });
    assert.equal(revoke.status, 200);
    assert.equal((await as(env, ca, "/dashboard/org/opportunities")).status, 403);
    assert.equal((await as(env, ca, "/dashboard/org/queue")).status, 403);
    const me = await (await as(env, ca, "/user/api/me")).json();
    assert.deepEqual(me.grants, []);
    // Deactivation ends the session immediately.
    await owner(env, "/dashboard/users/" + opA.id + "/status", { method: "POST", body: { status: "disabled" } });
    assert.equal((await as(env, ca, "/user/api/me")).status, 401);
  });

  test("owner pages are owner-only, responsive and contain no owner data", async () => {
    const { env } = await setup();
    const op = await createOperator(env, "pageop", ["icc.view_opportunities"]);
    const c = await loginCookie(env, "pageop");
    for (const path of ["/dashboard/decision-desk", "/dashboard/team-operations"]) {
      const res = await owner(env, path);
      assert.equal(res.status, 200, path);
      const html = await res.text();
      assert.match(html, /name="viewport"/);
      assert.match(html, /@media\(max-width:560px\)/);
      assert.ok(!html.includes(PASSWORD));
      assert.equal((await as(env, c, path)).status, 403, "secondary user must not get " + path);
    }
    const userPage = await app.request("/user", {}, env);
    assert.equal(userPage.status, 200);
    const uhtml = await userPage.text();
    assert.match(uhtml, /Assigned trade opportunities/);
    assert.match(uhtml, /Your work queue/);
    assert.match(uhtml, /name="viewport"/);
    assert.match(uhtml, /@media\(max-width:560px\)/);
  });
});
