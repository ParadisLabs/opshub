/**
 * Organization operations for OpsHub.
 *
 * Extends the existing multi-user dashboard with:
 *  - ICC Decision Desk: opportunities mapped from stored signals, per-operator
 *    TAKE/SKIP decisions, separate execution records and owner review.
 *  - Studio operations: granular per-studio grants, shared job visibility,
 *    R2 deliverable registration, authenticated download and delivery review.
 *  - Team operations: work queue, append-only activity feed and operator
 *    reporting derived from real records.
 *
 * Historical ICC evidence reuses the existing signal outcome rules and
 * summary helpers in signals.js / signal_outcomes.js. No new ranking formula
 * is invented here.
 */

import {
  GRANULAR_PERMISSIONS,
  GRANT_IDS,
  ORG_STUDIOS,
  ORG_ROLES,
  ensureUserTables,
  listUsers,
  listGrantIds,
} from "./users.js";
import { listSignals, summariseSignals, summariseSignalQuality } from "./signals.js";
import { listOutcomes, listTrades, summarisePerformance, OUTCOME_RULES } from "./signal_outcomes.js";
import { canonStudio, STUDIO_REPO, getProduction } from "./productions.js";

const nowSec = () => Math.floor(Date.now() / 1000);
const uid = (prefix) => prefix + "_" + crypto.randomUUID().replace(/-/g, "").slice(0, 20);
const cleanText = (v, max = 500) => String(v == null ? "" : v).replace(/\s+/g, " ").trim().slice(0, max);
const numOrNull = (v) => {
  if (v === null || v === undefined || v === "") return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
};
const round4 = (v) => (Number.isFinite(v) ? Math.round(v * 10000) / 10000 : null);

async function sha256HexBytes(bytes) {
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

const STUDIO_IDS = ORG_STUDIOS.map((s) => s.id);
const STUDIO_LABEL = Object.fromEntries(ORG_STUDIOS.map((s) => [s.id, s.label]));

export const ORG_DDL = [
  `CREATE TABLE IF NOT EXISTS user_grants (
     id TEXT PRIMARY KEY, user_id TEXT NOT NULL, permission TEXT NOT NULL,
     created_at INTEGER NOT NULL, UNIQUE (user_id, permission)
   )`,
  `CREATE INDEX IF NOT EXISTS idx_user_grants_user ON user_grants(user_id)`,
  `CREATE TABLE IF NOT EXISTS user_profiles (
     user_id TEXT PRIMARY KEY, org_role TEXT NOT NULL DEFAULT 'collaborator', updated_at INTEGER NOT NULL
   )`,
  `CREATE TABLE IF NOT EXISTS icc_opportunities (
     opportunity_id TEXT PRIMARY KEY,
     signal_id TEXT NOT NULL,
     symbol TEXT NOT NULL,
     direction INTEGER NOT NULL,
     timeframe TEXT,
     entry REAL, sl REAL, tp REAL, tp_r REAL,
     momentum REAL, quality REAL, tier TEXT, session TEXT, regime INTEGER,
     signal_reason TEXT,
     signal_created_at INTEGER,
     expires_at INTEGER NOT NULL,
     status TEXT NOT NULL DEFAULT 'open',
     created_by TEXT,
     created_by_username TEXT,
     created_at INTEGER NOT NULL,
     updated_at INTEGER NOT NULL,
     cancelled_at INTEGER,
     cancelled_by TEXT,
     cancel_reason TEXT
   )`,
  `CREATE INDEX IF NOT EXISTS idx_icc_opp_signal ON icc_opportunities(signal_id)`,
  `CREATE INDEX IF NOT EXISTS idx_icc_opp_status ON icc_opportunities(status, expires_at)`,
  `CREATE TABLE IF NOT EXISTS icc_opportunity_assignments (
     id TEXT PRIMARY KEY, opportunity_id TEXT NOT NULL, user_id TEXT NOT NULL,
     username TEXT NOT NULL, assigned_by TEXT, created_at INTEGER NOT NULL,
     UNIQUE (opportunity_id, user_id)
   )`,
  `CREATE INDEX IF NOT EXISTS idx_icc_opp_assign_user ON icc_opportunity_assignments(user_id)`,
  `CREATE TABLE IF NOT EXISTS icc_opportunity_decisions (
     id TEXT PRIMARY KEY, opportunity_id TEXT NOT NULL, user_id TEXT NOT NULL,
     operator_username TEXT NOT NULL, decision TEXT NOT NULL CHECK (decision IN ('TAKE','SKIP')),
     comment TEXT, reason TEXT, created_at INTEGER NOT NULL,
     UNIQUE (opportunity_id, user_id)
   )`,
  `CREATE INDEX IF NOT EXISTS idx_icc_opp_dec_opp ON icc_opportunity_decisions(opportunity_id)`,
  `CREATE TABLE IF NOT EXISTS icc_executions (
     id TEXT PRIMARY KEY, opportunity_id TEXT NOT NULL, signal_id TEXT, user_id TEXT,
     operator_username TEXT NOT NULL, executed_at INTEGER NOT NULL,
     entry_price REAL, exit_price REAL, volume REAL, ticket TEXT, broker TEXT,
     outcome_r REAL, comment TEXT, recorded_by TEXT NOT NULL, created_at INTEGER NOT NULL
   )`,
  `CREATE INDEX IF NOT EXISTS idx_icc_exec_opp ON icc_executions(opportunity_id)`,
  `CREATE TABLE IF NOT EXISTS studio_jobs (
     job_id TEXT PRIMARY KEY, studio TEXT NOT NULL, title TEXT NOT NULL DEFAULT '',
     topic TEXT NOT NULL DEFAULT '', repo TEXT, owner TEXT NOT NULL DEFAULT 'owner',
     assigned_users TEXT NOT NULL DEFAULT '[]', triggered_by_user_id TEXT,
     triggered_by_username TEXT, status TEXT NOT NULL DEFAULT 'dispatched',
     created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL
   )`,
  `CREATE INDEX IF NOT EXISTS idx_studio_jobs_studio ON studio_jobs(studio, updated_at)`,
  `CREATE TABLE IF NOT EXISTS deliverables (
     id TEXT PRIMARY KEY, studio TEXT NOT NULL, job_id TEXT NOT NULL,
     output_title TEXT NOT NULL DEFAULT '', artifact_type TEXT NOT NULL,
     r2_key TEXT NOT NULL UNIQUE, filename TEXT NOT NULL DEFAULT '',
     content_type TEXT, size INTEGER, owner TEXT NOT NULL DEFAULT 'owner',
     assigned_users TEXT NOT NULL DEFAULT '[]', status TEXT NOT NULL DEFAULT 'ready',
     qa_status TEXT NOT NULL DEFAULT 'unknown', receipt TEXT NOT NULL DEFAULT '{}',
     sha256 TEXT, verified_at INTEGER, verify_status TEXT NOT NULL DEFAULT 'unverified',
     verify_detail TEXT, delivery_destination TEXT, delivery_platform TEXT,
     created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL
   )`,
  `CREATE INDEX IF NOT EXISTS idx_deliverables_job ON deliverables(job_id)`,
  `CREATE INDEX IF NOT EXISTS idx_deliverables_studio ON deliverables(studio)`,
  `CREATE TABLE IF NOT EXISTS delivery_records (
     id TEXT PRIMARY KEY, deliverable_id TEXT NOT NULL, job_id TEXT,
     actor_user_id TEXT, actor_username TEXT, action TEXT NOT NULL,
     destination TEXT, platform TEXT, comment TEXT, created_at INTEGER NOT NULL
   )`,
  `CREATE INDEX IF NOT EXISTS idx_delivery_records_del ON delivery_records(deliverable_id)`,
  `CREATE TABLE IF NOT EXISTS team_tasks (
     id TEXT PRIMARY KEY, title TEXT NOT NULL, kind TEXT NOT NULL DEFAULT 'general',
     ref_id TEXT, assigned_to TEXT, assigned_to_username TEXT, assigned_by TEXT,
     status TEXT NOT NULL DEFAULT 'open', note TEXT, due_at INTEGER,
     created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL
   )`,
  `CREATE INDEX IF NOT EXISTS idx_team_tasks_user ON team_tasks(assigned_to, status)`,
  `CREATE TABLE IF NOT EXISTS org_activity (
     id INTEGER PRIMARY KEY AUTOINCREMENT, actor_user_id TEXT, actor_username TEXT,
     action TEXT NOT NULL, resource_type TEXT, resource_id TEXT,
     details TEXT NOT NULL DEFAULT '{}', created_at INTEGER NOT NULL
   )`,
  `CREATE INDEX IF NOT EXISTS idx_org_activity_created ON org_activity(created_at)`,
  `CREATE TABLE IF NOT EXISTS user_notifications (
     id TEXT PRIMARY KEY, user_id TEXT NOT NULL, kind TEXT NOT NULL DEFAULT 'info',
     title TEXT NOT NULL, body TEXT NOT NULL DEFAULT '', ref_type TEXT, ref_id TEXT,
     read_at INTEGER, created_at INTEGER NOT NULL
   )`,
  `CREATE INDEX IF NOT EXISTS idx_user_notifications_user ON user_notifications(user_id, created_at)`,
  // Existing production table, repeated with IF NOT EXISTS so organization
  // routes also work on a fresh local database used by tests.
  `CREATE TABLE IF NOT EXISTS productions (
     job_id TEXT PRIMARY KEY, studio TEXT NOT NULL, topic TEXT, status TEXT NOT NULL,
     stage TEXT, progress INTEGER DEFAULT 0, detail TEXT, output TEXT, qa TEXT,
     approved_at INTEGER, created_at INTEGER, updated_at INTEGER
   )`,
];

// Initialise schema once per database binding in this isolate. Cloudflare
// Workers limit API requests per invocation; repeating ~35 DDL statements on
// every organization request would leave too little budget for real work.
const ORG_MIGRATIONS = [
  { table: "deliverables", column: "sha256", sql: "ALTER TABLE deliverables ADD COLUMN sha256 TEXT" },
  { table: "deliverables", column: "verified_at", sql: "ALTER TABLE deliverables ADD COLUMN verified_at INTEGER" },
  { table: "deliverables", column: "verify_status", sql: "ALTER TABLE deliverables ADD COLUMN verify_status TEXT NOT NULL DEFAULT 'unverified'" },
  { table: "deliverables", column: "verify_detail", sql: "ALTER TABLE deliverables ADD COLUMN verify_detail TEXT" },
];

async function orgColumnNames(db, table) {
  try {
    const rows = await db.prepare(`PRAGMA table_info(${table})`).all();
    return new Set((rows.results || []).map((row) => String(row.name)));
  } catch (_) {
    return new Set();
  }
}

const orgReady = new WeakSet();
export async function ensureOrgTables(db) {
  if (orgReady.has(db)) return;
  await ensureUserTables(db);
  for (const sql of ORG_DDL) await db.prepare(sql).run();
  // Existing production tables predate deliverable checksum verification.
  for (const migration of ORG_MIGRATIONS) {
    const columns = await orgColumnNames(db, migration.table);
    if (columns.has(migration.column)) continue;
    try {
      await db.prepare(migration.sql).run();
    } catch (e) {
      const again = await orgColumnNames(db, migration.table);
      if (!again.has(migration.column)) throw e;
    }
  }
  orgReady.add(db);
}

// ---------------------------------------------------------------------------
// Actor helpers and grants
// ---------------------------------------------------------------------------

function actorOf(ctx) {
  return typeof ctx.get === "function" ? ctx.get("actor") : null;
}

export function isOwner(actor) {
  return !!actor && actor.type === "owner";
}

export function hasGrant(actor, permission) {
  if (!actor) return false;
  if (isOwner(actor)) return true;
  return Array.isArray(actor.grants) && actor.grants.includes(permission);
}

export function hasAnyGrant(actor, permissions) {
  if (!actor) return false;
  if (isOwner(actor)) return true;
  return permissions.some((p) => hasGrant(actor, p));
}

export function studioGrant(studio, action) {
  return `studio.${studio}.${action}`;
}

export function canViewStudio(actor, studio) {
  if (isOwner(actor)) return true;
  return ["view", "history", "monitor", "download", "trigger", "deliver", "review"]
    .some((a) => hasGrant(actor, studioGrant(studio, a)));
}

function forbid(ctx, error = "permission denied", reason = null) {
  return ctx.json({ error, ...(reason ? { reason } : {}) }, 403);
}

function ownerOnly(ctx, actor) {
  if (isOwner(actor)) return null;
  return forbid(ctx, "owner access is required for this action", "owner_only");
}

function actorLabel(actor) {
  return (actor && actor.username) || "unknown";
}

// ---------------------------------------------------------------------------
// Activity and notifications (append-only)
// ---------------------------------------------------------------------------

export async function recordActivity(db, actor, action, resourceType = null, resourceId = null, details = {}) {
  try {
    await db.prepare(
      "INSERT INTO org_activity (actor_user_id, actor_username, action, resource_type, resource_id, details, created_at) VALUES (?,?,?,?,?,?,?)"
    ).bind(
      actor && actor.id ? String(actor.id) : null,
      actorLabel(actor),
      String(action).slice(0, 80),
      resourceType || null,
      resourceId != null ? String(resourceId).slice(0, 120) : null,
      JSON.stringify(details || {}).slice(0, 2000),
      nowSec(),
    ).run();
  } catch (e) { /* activity must not break the main action */ }
}

export async function notifyUser(db, userId, { kind = "info", title, body = "", refType = null, refId = null } = {}) {
  if (!userId) return;
  try {
    await db.prepare(
      "INSERT INTO user_notifications (id, user_id, kind, title, body, ref_type, ref_id, created_at) VALUES (?,?,?,?,?,?,?,?)"
    ).bind(uid("ntf"), String(userId), String(kind), cleanText(title, 160), cleanText(body, 500), refType, refId != null ? String(refId) : null, nowSec()).run();
  } catch (e) { /* notification is best effort */ }
}

async function notifyMany(db, userIds, payload) {
  for (const id of new Set((userIds || []).filter(Boolean).map(String))) await notifyUser(db, id, payload);
}

export async function listActivity(db, limit = 200) {
  await ensureOrgTables(db);
  const rows = await db.prepare(
    "SELECT id, actor_user_id, actor_username, action, resource_type, resource_id, details, created_at FROM org_activity ORDER BY id DESC LIMIT ?"
  ).bind(Math.max(1, Math.min(1000, Number(limit) || 200))).all();
  return (rows.results || []).map((r) => {
    let details = {};
    try { details = JSON.parse(r.details || "{}"); } catch (_) { details = {}; }
    return { ...r, details };
  });
}

export async function listNotifications(db, userId, limit = 50) {
  await ensureOrgTables(db);
  const rows = await db.prepare(
    "SELECT id, user_id, kind, title, body, ref_type, ref_id, read_at, created_at FROM user_notifications WHERE user_id = ? ORDER BY created_at DESC, rowid DESC LIMIT ?"
  ).bind(String(userId), Math.max(1, Math.min(200, Number(limit) || 50))).all();
  return rows.results || [];
}

// ---------------------------------------------------------------------------
// ICC historical intelligence — reuse existing signal outcome helpers
// ---------------------------------------------------------------------------

/**
 * Resolve one stored signal row to the same win/loss result that
 * summariseSignals() uses:
 *  - engine managed result first (icc_engine_results.r_multiple)
 *  - otherwise a terminal candle outcome (target_reached / stop_reached / closed)
 *  - expired / invalidated / pending are NOT wins or losses.
 */
export function signalResult(row) {
  if (!row) return { resolved: false, pending: false, r: null, source: null };
  const engineR = row.engine_r !== null && row.engine_r !== undefined ? Number(row.engine_r) : null;
  const outcomeState = String(row.outcome_state || "");
  if (engineR !== null && Number.isFinite(engineR)) {
    return { resolved: true, pending: false, r: engineR, source: "engine" };
  }
  if (["expired", "invalidated"].includes(outcomeState)) {
    return { resolved: false, pending: false, r: null, source: outcomeState, expired_or_invalidated: true };
  }
  if (["target_reached", "stop_reached", "closed"].includes(outcomeState)) {
    let r = row.outcome_r !== null && row.outcome_r !== undefined ? Number(row.outcome_r) : null;
    if (r === null || !Number.isFinite(r)) r = outcomeState === "target_reached" ? 1 : outcomeState === "stop_reached" ? -1 : null;
    if (r !== null) return { resolved: true, pending: false, r, source: "outcome" };
  }
  return { resolved: false, pending: true, r: null, source: outcomeState || "pending" };
}

function summariseCohort(rows, opts = {}) {
  const now = opts.now || nowSec();
  const list = rows || [];
  let wins = 0, losses = 0, flat = 0, resolved = 0, pending = 0, expired = 0;
  const rValues = [];
  for (const row of list) {
    const res = signalResult(row);
    if (res.resolved) {
      resolved += 1;
      rValues.push(res.r);
      if (res.r > 0) wins += 1; else if (res.r < 0) losses += 1; else flat += 1;
    } else if (res.expired_or_invalidated) expired += 1;
    else pending += 1;
  }
  const recentCutoff = now - 30 * 86400;
  const recentRows = list.filter((r) => Number(r.created_at || 0) >= recentCutoff);
  const recent = opts.noRecent ? null : summariseCohort(recentRows, { now, noRecent: true });
  const totalR = rValues.reduce((a, b) => a + b, 0);
  return {
    observations: list.length,
    resolved,
    pending,
    expired_or_invalidated: expired,
    wins,
    losses,
    flat,
    win_rate: resolved ? round4(wins / resolved) : null,
    avg_r: resolved ? round4(totalR / resolved) : null,
    total_r: round4(totalR),
    adequate: resolved >= 30,
    provisional: resolved > 0 && resolved < 30,
    note: resolved === 0
      ? `No resolved observation yet (${pending} pending, ${expired} expired/invalidated).`
      : resolved < 10
        ? `Based on ${resolved} resolved observation(s). Treat this rate as provisional.`
        : resolved < 30
          ? `${resolved} resolved observations. Sample is still small.`
          : `${resolved} resolved observations.`,
    recent_30d: opts.noRecent ? undefined : {
      observations: recentRows.length,
      resolved: recent.resolved,
      wins: recent.wins,
      losses: recent.losses,
      win_rate: recent.win_rate,
      avg_r: recent.avg_r,
      note: recent.resolved ? undefined : "No resolved signal in the last 30 days.",
    },
  };
}

/**
 * Historical performance of signals comparable to one signal. Uses the same
 * measured results as summariseSignals and filters stored signal rows:
 *  1. same symbol + direction + timeframe (excluding the signal itself)
 *  2. same symbol + direction
 *  3. all signals
 * The first cohort is the primary evidence; broader cohorts are shown when
 * the primary sample is small. Observation counts are always included.
 */
export async function comparableEvidence(db, signal) {
  const rows = await listSignals(db, { limit: 200 });
  const others = rows.filter((r) => String(r.signal_id) !== String(signal.signal_id));
  const tf = String(signal.timeframe || "");
  const primaryRows = others.filter((r) => r.symbol === signal.symbol
    && Number(r.direction) === Number(signal.direction)
    && (!tf || String(r.timeframe || "") === tf));
  const symbolRows = others.filter((r) => r.symbol === signal.symbol && Number(r.direction) === Number(signal.direction));
  const all = others;
  const primary = summariseCohort(primaryRows);
  return {
    rule: "Resolved outcomes only: engine managed result first, else terminal candle outcome. Pending and expired/invalidated are counted separately, never as wins or losses.",
    primary: { cohort: `${signal.symbol} ${Number(signal.direction) === 1 ? "BUY" : "SELL"}${tf ? " " + tf : ""}`, ...primary },
    broader: primary.resolved < 10 ? { cohort: `${signal.symbol} ${Number(signal.direction) === 1 ? "BUY" : "SELL"}`, ...summariseCohort(symbolRows) } : null,
    all: { cohort: "all stored signals", ...summariseCohort(all) },
  };
}

export async function iccAnalytics(db) {
  await ensureOrgTables(db);
  const rows = await listSignals(db, { limit: 200 });
  const summary = summariseSignals(rows);
  const hypothetical = await listOutcomes(db, { mode: "hypothetical", limit: 1000 });
  const paper = await listTrades(db, { mode: "paper", limit: 1000 });
  const broker = await listTrades(db, { mode: "broker", limit: 1000 });
  const perf = summarisePerformance(hypothetical, { groupBy: "symbol" });
  const recent = rows.slice(0, 30).map((r) => {
    const res = signalResult(r);
    return {
      signal_id: r.signal_id, symbol: r.symbol, side: r.side, direction: r.direction,
      timeframe: r.timeframe, entry: r.entry, sl: r.sl, tp: r.tp_price ?? r.tp, tp_r: r.tp_r,
      momentum: r.momentum, quality: r.quality, tier: r.tier, session: r.session, regime: r.regime,
      status: r.status, created_at: r.created_at, outcome_state: r.outcome_state || null,
      result: res.resolved ? res.r : null, result_source: res.source, resolved: res.resolved,
    };
  });
  return {
    generated_at: nowSec(),
    total_signals: rows.length,
    summary: {
      total: summary.total, pending: summary.pending, opened: summary.opened, closed: summary.closed,
      rejected: summary.rejected, dismissed: summary.dismissed, today: summary.today,
      wins: summary.wins, losses: summary.losses, evaluated: summary.evaluated,
      win_rate: summary.win_rate, instruments: summary.instruments,
    },
    breakdown: summary.breakdown,
    outcome_buckets: perf.buckets,
    populations: {
      engine_managed: rows.filter((r) => r.engine_r !== null && r.engine_r !== undefined).length,
      hypothetical: hypothetical.length,
      paper: paper.length,
      broker: broker.length,
      merged: false,
    },
    recent_signals: recent,
    rules: {
      version: OUTCOME_RULES.version,
      min_samples: OUTCOME_RULES.minSamplesForStats,
      momentum_bands: ["below 25", "25-49", "50-74", "75+"],
      quality_bands: ["below 50", "50-59", "60-69", "70-79", "80+"],
      grouping: ["tier", "quality", "momentum", "session", "symbol"],
      source_files: ["opshub/worker/signals.js: summariseSignalQuality/summariseSignals", "opshub/worker/signal_outcomes.js: summarisePerformance"],
    },
    note: "Win/loss buckets reuse the existing summariseSignalQuality and summarisePerformance calculations. Small samples are marked provisional and are never shown as a headline win rate.",
  };
}

// ---------------------------------------------------------------------------
// ICC Decision Desk
// ---------------------------------------------------------------------------

const OPEN_STATUSES = ["open", "accepted"];

async function expireOpportunities(db) {
  const now = nowSec();
  const due = await db.prepare(
    "SELECT opportunity_id FROM icc_opportunities WHERE status = 'open' AND expires_at <= ?"
  ).bind(now).all();
  const ids = (due.results || []).map((r) => r.opportunity_id);
  for (const id of ids) {
    const changed = await db.prepare(
      "UPDATE icc_opportunities SET status = 'expired', updated_at = ? WHERE opportunity_id = ? AND status = 'open'"
    ).bind(now, id).run();
    if (changed.meta && Number(changed.meta.changes) > 0) {
      await recordActivity(db, { id: "system", username: "system" }, "opportunity.expired", "opportunity", id, {});
    }
  }
  return ids;
}

async function resolveUserRefs(db, body) {
  const refs = Array.isArray(body.user_ids) ? body.user_ids
    : Array.isArray(body.usernames) ? body.usernames
    : Array.isArray(body.assignees) ? body.assignees
    : Array.isArray(body.assigned_users) ? body.assigned_users
    : [];
  const out = [];
  const seen = new Set();
  for (const ref of refs) {
    const value = String(ref || "").trim();
    if (!value) continue;
    const row = await db.prepare(
      "SELECT id, username, display_name, status, role FROM users WHERE id = ? OR username = ? COLLATE NOCASE"
    ).bind(value, value).first();
    if (!row) return { error: `unknown user: ${value}` };
    if (row.role !== "user" || row.status !== "active") return { error: `user is not an active secondary user: ${row.username}` };
    if (!seen.has(row.id)) { seen.add(row.id); out.push(row); }
  }
  return { users: out };
}

async function loadOpportunity(db, id) {
  const row = await db.prepare("SELECT * FROM icc_opportunities WHERE opportunity_id = ?").bind(id).first();
  return row || null;
}

async function hydrateOpportunity(db, row, actor) {
  const assignments = (await db.prepare(
    "SELECT user_id, username, assigned_by, created_at FROM icc_opportunity_assignments WHERE opportunity_id = ? ORDER BY created_at ASC"
  ).bind(row.opportunity_id).all()).results || [];
  const decisions = (await db.prepare(
    "SELECT user_id, operator_username, decision, comment, reason, created_at FROM icc_opportunity_decisions WHERE opportunity_id = ? ORDER BY created_at ASC"
  ).bind(row.opportunity_id).all()).results || [];
  const executions = (await db.prepare(
    "SELECT id, user_id, operator_username, executed_at, entry_price, exit_price, volume, ticket, broker, outcome_r, comment, recorded_by, created_at FROM icc_executions WHERE opportunity_id = ? ORDER BY executed_at ASC"
  ).bind(row.opportunity_id).all()).results || [];
  const signalRow = await db.prepare(
    "SELECT signal_id, symbol, direction, timeframe, entry, sl, tp, tp_r, tier, quality, momentum, session, regime, status, reason, created_at, updated_at FROM icc_signals WHERE signal_id = ?"
  ).bind(row.signal_id).first();
  let evidence = null;
  try {
    evidence = await comparableEvidence(db, signalRow || { signal_id: row.signal_id, symbol: row.symbol, direction: row.direction, timeframe: row.timeframe });
  } catch (e) { evidence = null; }
  let myDecision = null;
  if (actor && actor.type === "user") myDecision = decisions.find((d) => d.user_id === actor.id) || null;
  const acceptedBy = decisions.filter((d) => d.decision === "TAKE");
  const skippedBy = decisions.filter((d) => d.decision === "SKIP");
  return {
    opportunity_id: row.opportunity_id,
    signal_id: row.signal_id,
    symbol: row.symbol,
    direction: row.direction,
    side: Number(row.direction) === 1 ? "BUY" : "SELL",
    timeframe: row.timeframe,
    entry: row.entry, sl: row.sl, tp: row.tp, tp_r: row.tp_r,
    momentum: row.momentum, quality: row.quality, tier: row.tier, session: row.session, regime: row.regime,
    signal_reason: row.signal_reason,
    signal_created_at: row.signal_created_at,
    expires_at: row.expires_at,
    status: row.status,
    created_at: row.created_at,
    updated_at: row.updated_at,
    cancelled_at: row.cancelled_at || null,
    cancel_reason: row.cancel_reason || null,
    assignments,
    assigned_operators: assignments.map((a) => a.username),
    decisions,
    accepted_by: acceptedBy,
    skipped_by: skippedBy,
    my_decision: myDecision,
    pending_operators: assignments.filter((a) => !decisions.some((d) => d.user_id === a.user_id)).map((a) => a.username),
    executions,
    executed: executions.length > 0,
    historical_evidence: evidence,
    signal_status: signalRow ? signalRow.status : null,
    note: "TAKE accepts the opportunity. It is not an execution record and never places a broker order.",
  };
}

async function listOpportunityRows(db, actor, opts = {}) {
  await expireOpportunities(db);
  const ownerView = isOwner(actor) || hasGrant(actor, "icc.manage_opportunities");
  let rows;
  if (ownerView) {
    rows = (await db.prepare("SELECT * FROM icc_opportunities ORDER BY created_at DESC LIMIT ?")
      .bind(Math.min(Math.max(Number(opts.limit) || 100, 1), 300)).all()).results || [];
  } else {
    rows = (await db.prepare(
      `SELECT o.* FROM icc_opportunities o
       JOIN icc_opportunity_assignments a ON a.opportunity_id = o.opportunity_id
       WHERE a.user_id = ? ORDER BY o.created_at DESC LIMIT ?`
    ).bind(actor.id, Math.min(Math.max(Number(opts.limit) || 100, 1), 300)).all()).results || [];
  }
  if (opts.status) rows = rows.filter((r) => String(r.status) === String(opts.status));
  if (opts.mine && actor && actor.type === "user") {
    // decisions filter applied below after hydration
  }
  const out = [];
  for (const row of rows) out.push(await hydrateOpportunity(db, row, actor));
  return out;
}

// ---------------------------------------------------------------------------
// Studio jobs and deliverables
// ---------------------------------------------------------------------------

function artifactTypeFromKey(key, filename) {
  const name = String(filename || "").toLowerCase();
  const parts = String(key || "").split("/");
  const kind = String(parts[2] || "").toLowerCase();
  if (name === "package.json" || kind === "manifest" || name.endsWith("package.json")) return "package";
  if (name.endsWith(".mp4") || kind === "video") return "mp4";
  if (name.endsWith(".srt") || kind === "subtitles") return "srt";
  if (/\.(png|jpe?g|webp)$/.test(name) || kind === "thumbnail") return "thumbnail";
  if (/\.(mp3|wav|m4a|aac|ogg)$/.test(name) || kind === "audio") return "audio";
  if (/receipt|qa/i.test(name)) return "receipt";
  return kind || "artifact";
}

function contentTypeForArtifact(type, fallback) {
  if (fallback && fallback !== "application/octet-stream") return fallback;
  return ({
    mp4: "video/mp4", srt: "application/x-subrip", package: "application/json",
    thumbnail: "image/png", audio: "audio/mpeg", receipt: "application/json",
  })[type] || "application/octet-stream";
}

function qaStatusOf(qa) {
  if (!qa || typeof qa !== "object") return "unknown";
  if (qa.verdict) return String(qa.verdict);
  if (qa.synthetic === true) return "synthetic";
  return "unknown";
}

async function assignedUsersForJob(db, jobId) {
  await ensureOrgTables(db);
  const row = await db.prepare("SELECT assigned_users FROM studio_jobs WHERE job_id = ?").bind(jobId).first();
  if (!row) return [];
  try { return JSON.parse(row.assigned_users || "[]"); } catch (_) { return []; }
}

async function registerDeliverable(db, { studio, jobId, title, key, filename, content_type, size, qa, assigned_users, sha256 }) {
  const existing = await db.prepare("SELECT id FROM deliverables WHERE r2_key = ?").bind(key).first();
  const digest = sha256 ? String(sha256).toLowerCase() : null;
  const now = nowSec();
  if (existing) {
    // A re-upload of the same key must invalidate any earlier verification.
    await db.prepare(
      `UPDATE deliverables SET size = ?, content_type = COALESCE(?, content_type), sha256 = ?,
         verify_status = 'unverified', verified_at = NULL, verify_detail = NULL, updated_at = ?
       WHERE id = ?`
    ).bind(Number(size) || null, content_type || null, digest, now, existing.id).run();
    return { created: false, id: existing.id };
  }
  const id = uid("dlv");
  const type = artifactTypeFromKey(key, filename);
  const qaStatus = qaStatusOf(qa);
  await db.prepare(
    `INSERT INTO deliverables (id, studio, job_id, output_title, artifact_type, r2_key, filename, content_type, size,
       owner, assigned_users, status, qa_status, receipt, sha256, created_at, updated_at)
     VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`
  ).bind(
    id, studio, jobId, cleanText(title, 200), type, key, cleanText(filename, 200),
    contentTypeForArtifact(type, content_type), Number(size) || null, "owner",
    JSON.stringify(assigned_users || []), "ready", qaStatus,
    JSON.stringify({ qa: qa || {}, studio, job_id: jobId, artifact_type: type }).slice(0, 4000),
    digest, now, now,
  ).run();
  return { created: true, id };
}

/**
 * File upload hook: called after a signed studio upload lands in R2 under
 * jobs/<job_id>/<kind>/<filename>. Registers the artifact in D1 when the job
 * exists, so deliverables appear without manual action.
 */
export async function onArtifactStored(env, key, meta = {}) {
  if (!env || !env.DB) return null;
  const parts = String(key || "").split("/");
  if (parts[0] !== "jobs" || parts.length < 4) return null;
  const jobId = parts[1];
  try {
    await ensureOrgTables(env.DB);
    const job = await getProduction(env.DB, jobId);
    if (!job) return null;
    const studio = canonStudio(job.studio) || job.studio;
    const assigned = await assignedUsersForJob(env.DB, jobId);
    const filename = parts[parts.length - 1];
    const result = await registerDeliverable(env.DB, {
      studio, jobId, title: job.topic || job.job_id, key, filename,
      content_type: meta.contentType, size: meta.size, qa: job.qa, assigned_users: assigned,
      sha256: meta.sha256 || null,
    });
    await dbUpsertStudioJob(env.DB, {
      job_id: jobId, studio, title: job.topic || jobId, topic: job.topic || "",
      repo: STUDIO_REPO[studio] || null, status: job.status,
      triggered_by_username: "studio", assigned_users: assigned,
    });
    return result;
  } catch (e) {
    return null;
  }
}

async function dbUpsertStudioJob(db, info) {
  await ensureOrgTables(db);
  const now = nowSec();
  const existing = await db.prepare("SELECT job_id FROM studio_jobs WHERE job_id = ?").bind(info.job_id).first();
  if (!existing) {
    await db.prepare(
      `INSERT INTO studio_jobs (job_id, studio, title, topic, repo, owner, assigned_users,
         triggered_by_user_id, triggered_by_username, status, created_at, updated_at)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`
    ).bind(
      info.job_id, info.studio, cleanText(info.title || info.topic || info.job_id, 200),
      cleanText(info.topic || "", 300), info.repo || STUDIO_REPO[info.studio] || null, "owner",
      JSON.stringify(info.assigned_users || []), info.triggered_by_user_id || null,
      info.triggered_by_username || null, info.status || "dispatched",
      Number(info.created_at) || now, now,
    ).run();
  } else {
    await db.prepare(
      "UPDATE studio_jobs SET title = COALESCE(NULLIF(?, ''), title), topic = COALESCE(NULLIF(?, ''), topic), status = COALESCE(?, status), updated_at = ? WHERE job_id = ?"
    ).bind(cleanText(info.title || "", 200), cleanText(info.topic || "", 300), info.status || null, now, info.job_id).run();
  }
}

export async function registerStudioJob(db, info) {
  await dbUpsertStudioJob(db, info);
}

/**
 * Production update hook. Syncs the studio job row and lists R2 objects under
 * jobs/<job_id>/ to register deliverables. Never marks a job complete unless
 * the production row already says so.
 */
async function insertDeliverablesBulk(db, items) {
  if (!items.length) return 0;
  let inserted = 0;
  const now = nowSec();
  // Six rows per statement keeps bound parameters well below D1 limits.
  for (let i = 0; i < items.length; i += 6) {
    const chunk = items.slice(i, i + 6);
    const values = [];
    const binds = [];
    for (const it of chunk) {
      const type = artifactTypeFromKey(it.key, it.filename);
      values.push("(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)");
      binds.push(
        uid("dlv"), it.studio, it.jobId, cleanText(it.title, 200), type, it.key, cleanText(it.filename, 200),
        contentTypeForArtifact(type, it.content_type), Number(it.size) || null, "owner",
        JSON.stringify(it.assigned_users || []), "ready", qaStatusOf(it.qa),
        JSON.stringify({ qa: it.qa || {}, studio: it.studio, job_id: it.jobId, artifact_type: type }).slice(0, 4000),
        now, now,
      );
    }
    const res = await db.prepare(
      `INSERT OR IGNORE INTO deliverables (id, studio, job_id, output_title, artifact_type, r2_key, filename, content_type, size,
         owner, assigned_users, status, qa_status, receipt, created_at, updated_at) VALUES ${values.join(",")}`
    ).bind(...binds).run();
    inserted += Number((res.meta && res.meta.changes) || 0);
  }
  return inserted;
}

export async function onProductionUpdated(env, job) {
  if (!env || !env.DB || !job) return null;
  try {
    await ensureOrgTables(env.DB);
    const studio = canonStudio(job.studio) || job.studio;
    const existingAssigned = await assignedUsersForJob(env.DB, job.job_id);
    const existingMeta = await env.DB.prepare("SELECT triggered_by_user_id, triggered_by_username FROM studio_jobs WHERE job_id = ?").bind(job.job_id).first();
    await dbUpsertStudioJob(env.DB, {
      job_id: job.job_id, studio, title: job.topic || job.job_id, topic: job.topic || "",
      repo: STUDIO_REPO[studio] || null, status: job.status,
      triggered_by_user_id: existingMeta ? existingMeta.triggered_by_user_id : null,
      triggered_by_username: existingMeta ? existingMeta.triggered_by_username : "studio",
      assigned_users: existingAssigned,
    });
    let registered = 0;
    if (env.FILES && typeof env.FILES.list === "function") {
      try {
        const listed = await env.FILES.list({ prefix: `jobs/${job.job_id}/`, limit: 200 });
        const items = (listed.objects || []).map((obj) => ({
          studio, jobId: job.job_id, title: job.topic || job.job_id, key: obj.key,
          filename: String(obj.key).split("/").pop(),
          content_type: (obj.httpMetadata && obj.httpMetadata.contentType) || null,
          size: obj.size, qa: job.qa, assigned_users: existingAssigned,
        }));
        registered = await insertDeliverablesBulk(env.DB, items);
      } catch (e) { /* storage listing is best-effort */ }
    }
    // Notify the owner and assigned operators on terminal/failed states.
    if (["complete", "awaiting_approval", "quality_review", "failed", "approved", "cancelled"].includes(String(job.status))) {
      const actor = { id: "system", username: "studio" };
      await recordActivity(env.DB, actor, `studio.job_${job.status}`, "production", job.job_id, { studio, title: job.topic || job.job_id, deliverables: registered });
      await notifyMany(env.DB, ["owner", ...existingAssigned], {
        kind: job.status === "failed" ? "bad" : "good",
        title: `Studio job ${job.status}: ${cleanText(job.topic || job.job_id, 80)}`,
        body: `${STUDIO_LABEL[studio] || studio} · ${registered} new artifact(s) registered`,
        refType: "production", refId: job.job_id,
      });
    }
    return { registered };
  } catch (e) {
    return null;
  }
}

export async function syncDeliverablesFromStorage(env, opts = {}) {
  if (!env || !env.DB) return { ok: false, error: "No DB" };
  await ensureOrgTables(env.DB);
  if (!env.FILES || typeof env.FILES.list !== "function") return { ok: true, scanned: 0, registered: 0, note: "FILES binding is not configured" };
  // Bounded per call so one Worker invocation stays below the Cloudflare
  // subrequest limit. The caller can pass next_cursor to continue.
  const pageLimit = Math.min(Math.max(Number(opts.limit) || 60, 1), 200);
  const listing = await env.FILES.list({ prefix: "jobs/", cursor: opts.cursor || undefined, limit: pageLimit });
  const objects = listing.objects || [];
  const jobs = (await env.DB.prepare("SELECT job_id, studio, topic, qa, status FROM productions").all()).results || [];
  const jobById = new Map(jobs.map((j) => [String(j.job_id), j]));
  const studioMeta = (await env.DB.prepare("SELECT job_id, assigned_users FROM studio_jobs").all()).results || [];
  const assignedByJob = new Map(studioMeta.map((m) => [String(m.job_id), parseAssigned(m.assigned_users)]));
  const items = [];
  for (const obj of objects) {
    const parts = String(obj.key).split("/");
    if (parts.length < 4) continue;
    const jobId = parts[1];
    const job = jobById.get(jobId);
    if (!job) continue;
    const studio = canonStudio(job.studio) || job.studio;
    let qa = {};
    try { qa = JSON.parse(job.qa || "{}"); } catch (_) { qa = {}; }
    items.push({
      studio, jobId, title: job.topic || jobId, key: obj.key, filename: parts[parts.length - 1],
      content_type: (obj.httpMetadata && obj.httpMetadata.contentType) || null,
      size: obj.size, qa, assigned_users: assignedByJob.get(jobId) || [],
    });
  }
  const registered = await insertDeliverablesBulk(env.DB, items);
  return {
    ok: true, scanned: objects.length, matched_jobs: items.length, registered,
    truncated: Boolean(listing.truncated), next_cursor: listing.truncated ? listing.cursor : null,
    note: listing.truncated ? "More objects remain. Run sync again with next_cursor to continue." : undefined,
  };
}

function deliverableVisibleToActor(actor, row) {
  if (isOwner(actor)) return true;
  if (!actor || actor.type !== "user") return false;
  if (canViewStudio(actor, row.studio)) return true;
  try {
    const assigned = JSON.parse(row.assigned_users || "[]");
    return assigned.includes(actor.id) || assigned.includes(actor.username);
  } catch (_) { return false; }
}

function parseAssigned(raw) {
  try { const a = JSON.parse(raw || "[]"); return Array.isArray(a) ? a : []; } catch (_) { return []; }
}

async function hydrateDeliverable(db, row) {
  const records = (await db.prepare(
    "SELECT actor_user_id, actor_username, action, destination, platform, comment, created_at FROM delivery_records WHERE deliverable_id = ? ORDER BY created_at ASC, rowid ASC LIMIT 100"
  ).bind(row.id).all()).results || [];
  return {
    ...row,
    assigned_users: parseAssigned(row.assigned_users),
    receipt: (() => { try { return JSON.parse(row.receipt || "{}"); } catch (_) { return {}; } })(),
    delivery_records: records,
    verified: row.verify_status === "verified" && Boolean(row.verified_at),
    download_url: `/dashboard/org/deliverables/${encodeURIComponent(row.id)}/file?disposition=inline`,
    file_url: `/dashboard/org/deliverables/${encodeURIComponent(row.id)}/file`,
    note: "Private R2 object. Access requires an authenticated session with the right studio permission.",
  };
}

function canDeliver(actor, studio) {
  return isOwner(actor) || hasGrant(actor, studioGrant(studio, "deliver"));
}
function canReview(actor, studio) {
  return isOwner(actor) || hasGrant(actor, studioGrant(studio, "review"));
}
function canDownload(actor, studio) {
  return isOwner(actor) || hasGrant(actor, studioGrant(studio, "download"));
}

// ---------------------------------------------------------------------------
// Queue and performance
// ---------------------------------------------------------------------------

async function buildQueue(db, actor) {
  await ensureOrgTables(db);
  await expireOpportunities(db);
  const ownerView = isOwner(actor);
  const opps = await listOpportunityRows(db, actor, { limit: 100 });
  const pendingDecisions = opps.filter((o) => o.status === "open" && !o.my_decision);
  const tasks = ownerView
    ? (await db.prepare("SELECT * FROM team_tasks ORDER BY created_at DESC LIMIT 100").all()).results || []
    : (await db.prepare("SELECT * FROM team_tasks WHERE assigned_to = ? OR assigned_to = ? ORDER BY created_at DESC LIMIT 100").bind(actor.id, actor.username).all()).results || [];
  const jobs = await listStudioJobs(db, actor, { limit: 50 });
  const deliverables = await listDeliverables(db, actor, { limit: 100 });
  const awaitingReview = deliverables.filter((d) => d.status === "ready" || d.status === "upload_confirmed" || d.status === "delivered");
  const failedJobs = jobs.filter((j) => ["failed", "blocked", "cancelled"].includes(String(j.status)));
  const completed = jobs.filter((j) => String(j.status) === "complete");
  const notifications = actor && actor.type === "user" ? await listNotifications(db, actor.id, 30) : await listNotifications(db, "owner", 30);
  return {
    generated_at: nowSec(),
    role: ownerView ? "owner" : (actor.org_role || "collaborator"),
    assigned_opportunities: opps,
    pending_decisions: pendingDecisions,
    studio_jobs: jobs,
    running_jobs: jobs.filter((j) => ["dispatched", "accepted", "running", "quality_review", "awaiting_approval"].includes(String(j.status))),
    completed_productions: completed,
    deliverables: deliverables,
    deliverables_awaiting_review: awaitingReview,
    tasks,
    failed_or_rejected: [...failedJobs, ...tasks.filter((t) => ["rejected", "failed"].includes(String(t.status)))],
    notifications,
  };
}

async function listStudioJobs(db, actor, opts = {}) {
  await ensureOrgTables(db);
  const limit = Math.min(Math.max(Number(opts.limit) || 50, 1), 200);
  const prodRows = (await db.prepare(
    "SELECT job_id, studio, topic, status, stage, progress, detail, output, qa, approved_at, created_at, updated_at FROM productions ORDER BY updated_at DESC LIMIT ?"
  ).bind(Math.min(limit * 2, 300)).all()).results || [];
  const metaRows = (await db.prepare("SELECT * FROM studio_jobs ORDER BY updated_at DESC LIMIT ?").bind(limit * 2).all()).results || [];
  const metaByJob = new Map(metaRows.map((m) => [m.job_id, m]));
  const extra = metaRows.filter((m) => !prodRows.some((p) => p.job_id === m.job_id));
  const combined = [];
  for (const p of prodRows) {
    const studio = canonStudio(p.studio) || p.studio;
    const meta = metaByJob.get(p.job_id);
    if (actor && actor.type === "user" && !canViewStudio(actor, studio)) {
      const assigned = meta ? parseAssigned(meta.assigned_users) : [];
      if (!assigned.includes(actor.id) && !assigned.includes(actor.username)) continue;
    }
    let qa = {};
    try { qa = JSON.parse(p.qa || "{}"); } catch (_) { qa = {}; }
    const { qa: _q, ...safe } = p;
    combined.push({
      ...safe, studio, qa,
      assigned_users: meta ? parseAssigned(meta.assigned_users) : [],
      triggered_by_username: meta ? meta.triggered_by_username : null,
      studio_label: STUDIO_LABEL[studio] || studio,
    });
  }
  for (const m of extra) {
    if (actor && actor.type === "user" && !canViewStudio(actor, m.studio)) {
      const assigned = parseAssigned(m.assigned_users);
      if (!assigned.includes(actor.id) && !assigned.includes(actor.username)) continue;
    }
    combined.push({ ...m, assigned_users: parseAssigned(m.assigned_users), studio_label: STUDIO_LABEL[m.studio] || m.studio });
  }
  combined.sort((a, b) => Number(b.updated_at || 0) - Number(a.updated_at || 0));
  const jobs = combined.slice(0, limit);
  // Attach deliverables per job.
  for (const job of jobs) {
    const rows = await db.prepare("SELECT * FROM deliverables WHERE job_id = ? ORDER BY created_at ASC").bind(job.job_id).all();
    job.deliverables = (rows.results || []).map((d) => ({
      id: d.id, artifact_type: d.artifact_type, filename: d.filename, status: d.status, size: d.size,
      download_url: `/dashboard/org/deliverables/${encodeURIComponent(d.id)}/file`,
    }));
  }
  return jobs;
}

async function listDeliverables(db, actor, opts = {}) {
  await ensureOrgTables(db);
  const limit = Math.min(Math.max(Number(opts.limit) || 100, 1), 500);
  const where = [];
  const binds = [];
  if (opts.studio) { where.push("studio = ?"); binds.push(String(opts.studio)); }
  if (opts.jobId) { where.push("job_id = ?"); binds.push(String(opts.jobId)); }
  if (opts.artifactType) { where.push("artifact_type = ?"); binds.push(String(opts.artifactType)); }
  if (opts.artifactTypes && opts.artifactTypes.length) {
    where.push("artifact_type IN (" + opts.artifactTypes.map(() => "?").join(",") + ")");
    for (const t of opts.artifactTypes) binds.push(String(t));
  }
  if (opts.since) { where.push("created_at >= ?"); binds.push(Number(opts.since) || 0); }
  let sql = "SELECT * FROM deliverables";
  if (where.length) sql += " WHERE " + where.join(" AND ");
  sql += " ORDER BY created_at DESC, rowid DESC LIMIT ?";
  binds.push(limit);
  const rows = (await db.prepare(sql).bind(...binds).all()).results || [];
  const out = [];
  for (const row of rows) {
    if (!deliverableVisibleToActor(actor, row)) continue;
    out.push(await hydrateDeliverable(db, row));
  }
  return out;
}

async function operatorPerformance(db) {
  await ensureOrgTables(db);
  const users = (await listUsers(db)).filter((u) => u.status === "active");
  const signalRows = await listSignals(db, { limit: 200 });
  const signalById = new Map(signalRows.map((r) => [r.signal_id, r]));
  const opps = (await db.prepare("SELECT * FROM icc_opportunities").all()).results || [];
  const oppById = new Map(opps.map((o) => [o.opportunity_id, o]));
  const assignments = (await db.prepare("SELECT * FROM icc_opportunity_assignments").all()).results || [];
  const decisions = (await db.prepare("SELECT * FROM icc_opportunity_decisions").all()).results || [];
  const executions = (await db.prepare("SELECT * FROM icc_executions").all()).results || [];
  const jobsMeta = (await db.prepare("SELECT * FROM studio_jobs").all()).results || [];
  const prodRows = (await db.prepare("SELECT * FROM productions").all()).results || [];
  const prodById = new Map(prodRows.map((p) => [p.job_id, p]));
  const records = (await db.prepare("SELECT * FROM delivery_records").all()).results || [];

  const trading = [];
  const studio = [];
  for (const user of users) {
    const myAssignments = assignments.filter((a) => a.user_id === user.id);
    const myOppIds = new Set(myAssignments.map((a) => a.opportunity_id));
    const myDecisions = decisions.filter((d) => d.user_id === user.id);
    const myTakes = myDecisions.filter((d) => d.decision === "TAKE");
    const mySkips = myDecisions.filter((d) => d.decision === "SKIP");
    const myExecs = executions.filter((e) => e.user_id === user.id);
    let resolvedTaken = 0, wins = 0, losses = 0, pendingTaken = 0;
    for (const decision of myTakes) {
      const opp = oppById.get(decision.opportunity_id);
      if (!opp) continue;
      const sig = signalById.get(opp.signal_id);
      const res = signalResult(sig);
      if (res.resolved) { resolvedTaken += 1; if (res.r > 0) wins += 1; else if (res.r < 0) losses += 1; }
      else pendingTaken += 1;
    }
    const execResolved = myExecs.filter((e) => e.outcome_r !== null && e.outcome_r !== undefined && Number.isFinite(Number(e.outcome_r)));
    const execWins = execResolved.filter((e) => Number(e.outcome_r) > 0).length;
    const triggerActions = (await db.prepare(
      "SELECT COUNT(*) AS n FROM org_activity WHERE actor_user_id = ? AND action = 'studio.production_triggered'"
    ).bind(user.id).first()) || { n: 0 };
    const myJobs = jobsMeta.filter((j) => j.triggered_by_user_id === user.id);
    const jobStatuses = myJobs.map((j) => {
      const p = prodById.get(j.job_id);
      return p ? String(p.status) : String(j.status);
    });
    const successful = jobStatuses.filter((s) => ["complete", "approved"].includes(s)).length;
    const failed = jobStatuses.filter((s) => ["failed", "blocked", "cancelled"].includes(s)).length;
    const completionSeconds = myJobs.map((j) => {
      const p = prodById.get(j.job_id);
      if (!p || !["complete", "approved"].includes(String(p.status))) return null;
      const d = Number(p.updated_at) - Number(p.created_at);
      return d >= 0 ? d : null;
    }).filter((v) => v !== null);
    const avgCompletion = completionSeconds.length
      ? Math.round(completionSeconds.reduce((a, b) => a + b, 0) / completionSeconds.length) : null;
    const delivered = records.filter((r) => (r.actor_user_id === user.id || r.actor_username === user.username) && r.action === "mark_delivered").length;
    const approved = records.filter((r) => (r.actor_user_id === user.id || r.actor_username === user.username) && r.action === "approve").length;
    const totalResolved = resolvedTaken + execResolved.length;
    const totalWins = wins + execWins;
    trading.push({
      user_id: user.id, username: user.username, display_name: user.display_name, org_role: user.org_role,
      opportunities_assigned: myOppIds.size,
      take_decisions: myTakes.length,
      skip_decisions: mySkips.length,
      decisions: myDecisions.length,
      executions_recorded: myExecs.length,
      resolved_signal_outcomes: resolvedTaken,
      pending_taken_outcomes: pendingTaken,
      execution_outcomes_recorded: execResolved.length,
      resolved_outcomes: totalResolved,
      wins: totalWins,
      losses: totalResolved - totalWins,
      decision_accuracy: totalResolved ? round4(totalWins / totalResolved) : null,
      note: totalResolved ? `Accuracy uses ${totalResolved} resolved outcome(s) linked to TAKE decisions or recorded executions.` : "No resolved outcome linked to this operator yet.",
    });
    studio.push({
      user_id: user.id, username: user.username, display_name: user.display_name, org_role: user.org_role,
      productions_triggered: myJobs.length,
      successful_jobs: successful,
      failed_jobs: failed,
      outputs_delivered: delivered,
      outputs_approved: approved,
      average_completion_seconds: avgCompletion,
      jobs_in_progress: jobStatuses.filter((s) => ["dispatched", "accepted", "running", "quality_review", "awaiting_approval"].includes(s)).length,
      note: "Counts describe operator activity and job results. They are not a measure of content quality or profitability.",
    });
  }
  return {
    generated_at: nowSec(),
    trading_operators: trading,
    studio_operators: studio,
    note: "Operator activity is not profitability. Decision accuracy uses only resolved outcomes linked to the operator's TAKE decisions or recorded executions, with sample counts shown.",
  };
}

// ---------------------------------------------------------------------------
// Routes
// ---------------------------------------------------------------------------

export function registerOrgRoutes(app, deps = {}) {
  const { dispatchGitHubDetailed, recordJob } = deps;

  async function readBody(ctx) {
    try {
      const body = await ctx.req.json();
      return body && typeof body === "object" ? body : {};
    } catch (_) { return {}; }
  }

  // ---- ICC analytics -------------------------------------------------------
  app.get("/dashboard/org/analytics", async (ctx) => {
    const actor = actorOf(ctx);
    if (!hasGrant(actor, "icc.view_analytics")) return forbid(ctx, "icc.view_analytics permission is required");
    if (!ctx.env.DB) return ctx.json({ error: "No DB" }, 500);
    try {
      await ensureOrgTables(ctx.env.DB);
      const data = await iccAnalytics(ctx.env.DB);
      return ctx.json({ ...data, viewer: { username: actor.username, access: "analytics" } }, 200, { "cache-control": "no-store" });
    } catch (e) {
      return ctx.json({ error: "analytics read failed: " + String(e).slice(0, 160) }, 500);
    }
  });

  // ---- ICC opportunities ---------------------------------------------------
  app.get("/dashboard/org/opportunities", async (ctx) => {
    const actor = actorOf(ctx);
    if (!hasAnyGrant(actor, ["icc.view_opportunities", "icc.decide_take", "icc.decide_skip", "icc.manage_opportunities", "icc.manage_assignments"])) {
      return forbid(ctx, "icc.view_opportunities permission is required");
    }
    if (!ctx.env.DB) return ctx.json({ error: "No DB" }, 500);
    try {
      await ensureOrgTables(ctx.env.DB);
      const rows = await listOpportunityRows(ctx.env.DB, actor, {
        status: ctx.req.query("status") || undefined,
        limit: Number(ctx.req.query("limit")) || 100,
      });
      return ctx.json({
        generated_at: nowSec(),
        opportunities: rows,
        note: "Only assigned opportunities are visible to operators. TAKE/SKIP is a decision record; it does not execute a trade.",
      }, 200, { "cache-control": "no-store" });
    } catch (e) {
      return ctx.json({ error: "opportunity read failed: " + String(e).slice(0, 160) }, 500);
    }
  });

  app.get("/dashboard/org/opportunities/:id", async (ctx) => {
    const actor = actorOf(ctx);
    if (!ctx.env.DB) return ctx.json({ error: "No DB" }, 500);
    try {
      await ensureOrgTables(ctx.env.DB);
      await expireOpportunities(ctx.env.DB);
      const row = await loadOpportunity(ctx.env.DB, ctx.req.param("id"));
      if (!row) return ctx.json({ error: "opportunity not found" }, 404);
      if (!isOwner(actor)) {
        const assign = await ctx.env.DB.prepare("SELECT 1 AS ok FROM icc_opportunity_assignments WHERE opportunity_id = ? AND user_id = ?").bind(row.opportunity_id, actor.id).first();
        if (!assign) return forbid(ctx, "this opportunity is not assigned to you");
        if (!hasAnyGrant(actor, ["icc.view_opportunities", "icc.decide_take", "icc.decide_skip"])) return forbid(ctx, "icc.view_opportunities permission is required");
      }
      return ctx.json({ opportunity: await hydrateOpportunity(ctx.env.DB, row, actor) }, 200, { "cache-control": "no-store" });
    } catch (e) {
      return ctx.json({ error: "opportunity read failed: " + String(e).slice(0, 160) }, 500);
    }
  });

  app.post("/dashboard/org/opportunities", async (ctx) => {
    const actor = actorOf(ctx);
    if (!hasGrant(actor, "icc.manage_opportunities")) return forbid(ctx, "icc.manage_opportunities permission is required");
    if (!ctx.env.DB) return ctx.json({ error: "No DB" }, 500);
    try {
      await ensureOrgTables(ctx.env.DB);
      const body = await readBody(ctx);
      const signalId = cleanText(body.signal_id, 120);
      if (!signalId) return ctx.json({ error: "signal_id is required" }, 400);
      const sig = await ctx.env.DB.prepare(
        "SELECT signal_id, symbol, direction, timeframe, entry, sl, tp, tp_r, tier, quality, momentum, session, regime, status, reason, created_at FROM icc_signals WHERE signal_id = ?"
      ).bind(signalId).first();
      if (!sig) return ctx.json({ error: "Unknown signal" }, 404);
      const existing = await ctx.env.DB.prepare(
        "SELECT opportunity_id, status FROM icc_opportunities WHERE signal_id = ? AND status IN ('open','accepted','skipped') ORDER BY created_at DESC LIMIT 1"
      ).bind(signalId).first();
      if (existing) return ctx.json({ error: "This signal already has an opportunity", opportunity_id: existing.opportunity_id, status: existing.status }, 409);
      const now = nowSec();
      let expiresAt = body.expires_at != null ? Number(body.expires_at) : now + 24 * 3600;
      if (!Number.isFinite(expiresAt)) return ctx.json({ error: "expires_at must be a Unix timestamp in seconds" }, 400);
      if (expiresAt > 1e12) expiresAt = Math.floor(expiresAt / 1000);
      if (expiresAt <= now) return ctx.json({ error: "expires_at must be in the future" }, 400);
      const assignRefs = await resolveUserRefs(ctx.env.DB, body);
      if (assignRefs.error) return ctx.json({ error: assignRefs.error }, 400);
      const id = uid("opp");
      const risk = Math.abs(Number(sig.entry) - Number(sig.sl));
      const tpPrice = sig.tp != null ? Number(sig.tp)
        : (sig.tp_r != null && Number.isFinite(risk) ? Number((Number(sig.entry) + Number(sig.direction) * risk * Number(sig.tp_r)).toFixed(8)) : null);
      await ctx.env.DB.prepare(
        `INSERT INTO icc_opportunities (opportunity_id, signal_id, symbol, direction, timeframe, entry, sl, tp, tp_r,
           momentum, quality, tier, session, regime, signal_reason, signal_created_at, expires_at, status,
           created_by, created_by_username, created_at, updated_at)
         VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`
      ).bind(
        id, sig.signal_id, sig.symbol, sig.direction, sig.timeframe, sig.entry, sig.sl, tpPrice, sig.tp_r,
        sig.momentum, sig.quality, sig.tier, sig.session, sig.regime, sig.reason,
        Number(sig.created_at) || now, expiresAt, "open", actor.id, actorLabel(actor), now, now,
      ).run();
      for (const u of assignRefs.users) {
        await ctx.env.DB.prepare(
          "INSERT INTO icc_opportunity_assignments (id, opportunity_id, user_id, username, assigned_by, created_at) VALUES (?,?,?,?,?,?)"
        ).bind(uid("asg"), id, u.id, u.username, actorLabel(actor), now).run();
      }
      await recordActivity(ctx.env.DB, actor, "opportunity.created", "opportunity", id, {
        signal_id: signalId, symbol: sig.symbol, side: Number(sig.direction) === 1 ? "BUY" : "SELL",
        assigned: assignRefs.users.map((u) => u.username), expires_at: expiresAt,
      });
      await notifyMany(ctx.env.DB, ["owner", ...assignRefs.users.map((u) => u.id)], {
        kind: "warn", title: `New trade opportunity: ${sig.symbol} ${Number(sig.direction) === 1 ? "BUY" : "SELL"}`,
        body: `Entry ${sig.entry} · SL ${sig.sl} · TP ${tpPrice ?? "n/a"} · expires ${new Date(expiresAt * 1000).toISOString()}`,
        refType: "opportunity", refId: id,
      });
      const row = await loadOpportunity(ctx.env.DB, id);
      return ctx.json({ ok: true, opportunity: await hydrateOpportunity(ctx.env.DB, row, actor) }, 201, { "cache-control": "no-store" });
    } catch (e) {
      return ctx.json({ error: "opportunity create failed: " + String(e).slice(0, 160) }, 500);
    }
  });

  app.post("/dashboard/org/opportunities/:id/assign", async (ctx) => {
    const actor = actorOf(ctx);
    if (!hasGrant(actor, "icc.manage_assignments")) return forbid(ctx, "icc.manage_assignments permission is required");
    if (!ctx.env.DB) return ctx.json({ error: "No DB" }, 500);
    try {
      await ensureOrgTables(ctx.env.DB);
      const id = ctx.req.param("id");
      const row = await loadOpportunity(ctx.env.DB, id);
      if (!row) return ctx.json({ error: "opportunity not found" }, 404);
      if (!OPEN_STATUSES.includes(row.status)) return ctx.json({ error: `cannot change assignments while ${row.status}` }, 409);
      const body = await readBody(ctx);
      const refs = await resolveUserRefs(ctx.env.DB, body);
      if (refs.error) return ctx.json({ error: refs.error }, 400);
      if (!refs.users.length) return ctx.json({ error: "at least one active operator is required" }, 400);
      const now = nowSec();
      if (body.replace !== false) {
        await ctx.env.DB.prepare("DELETE FROM icc_opportunity_assignments WHERE opportunity_id = ?").bind(id).run();
      }
      for (const u of refs.users) {
        await ctx.env.DB.prepare(
          "INSERT INTO icc_opportunity_assignments (id, opportunity_id, user_id, username, assigned_by, created_at) VALUES (?,?,?,?,?,?) ON CONFLICT(opportunity_id, user_id) DO NOTHING"
        ).bind(uid("asg"), id, u.id, u.username, actorLabel(actor), now).run();
      }
      await ctx.env.DB.prepare("UPDATE icc_opportunities SET updated_at = ? WHERE opportunity_id = ?").bind(now, id).run();
      const usernames = refs.users.map((u) => u.username);
      await recordActivity(ctx.env.DB, actor, "opportunity.assigned", "opportunity", id, { operators: usernames, replace: body.replace !== false });
      await notifyMany(ctx.env.DB, refs.users.map((u) => u.id), {
        kind: "info", title: `Opportunity assigned: ${row.symbol}`, body: `You are assigned to trade opportunity ${id}.`, refType: "opportunity", refId: id,
      });
      return ctx.json({ ok: true, opportunity: await hydrateOpportunity(ctx.env.DB, await loadOpportunity(ctx.env.DB, id), actor) });
    } catch (e) {
      return ctx.json({ error: "assignment failed: " + String(e).slice(0, 160) }, 500);
    }
  });

  app.post("/dashboard/org/opportunities/:id/decision", async (ctx) => {
    const actor = actorOf(ctx);
    if (!ctx.env.DB) return ctx.json({ error: "No DB" }, 500);
    if (!actor || actor.type !== "user") return forbid(ctx, "an operator session is required to decide on an opportunity", "operator_only");
    try {
      await ensureOrgTables(ctx.env.DB);
      await expireOpportunities(ctx.env.DB);
      const body = await readBody(ctx);
      const decision = String(body.decision || "").trim().toUpperCase();
      if (!["TAKE", "SKIP"].includes(decision)) return ctx.json({ error: "decision must be TAKE or SKIP" }, 400);
      const needed = decision === "TAKE" ? "icc.decide_take" : "icc.decide_skip";
      if (!hasGrant(actor, needed)) return forbid(ctx, `${needed} permission is required`);
      const id = ctx.req.param("id");
      const row = await loadOpportunity(ctx.env.DB, id);
      if (!row) return ctx.json({ error: "opportunity not found" }, 404);
      const assignment = await ctx.env.DB.prepare("SELECT 1 AS ok FROM icc_opportunity_assignments WHERE opportunity_id = ? AND user_id = ?").bind(id, actor.id).first();
      if (!assignment) return forbid(ctx, "this opportunity is not assigned to you");
      const existing = await ctx.env.DB.prepare("SELECT decision FROM icc_opportunity_decisions WHERE opportunity_id = ? AND user_id = ?").bind(id, actor.id).first();
      if (existing) return ctx.json({ error: `you already recorded ${existing.decision} for this opportunity`, decision: existing.decision }, 409);
      if (row.status === "expired" || Number(row.expires_at) <= nowSec()) return ctx.json({ error: "opportunity has expired" }, 409);
      if (row.status !== "open") return ctx.json({ error: `opportunity is ${row.status}; no decision is allowed` }, 409);
      const now = nowSec();
      const comment = cleanText(body.comment || "", 500) || null;
      const reason = cleanText(body.reason || "", 500) || null;
      const insert = await ctx.env.DB.prepare(
        "INSERT INTO icc_opportunity_decisions (id, opportunity_id, user_id, operator_username, decision, comment, reason, created_at) VALUES (?,?,?,?,?,?,?,?)"
      ).bind(uid("dec"), id, actor.id, actor.username, decision, comment, reason, now).run();
      if (insert.meta && Number(insert.meta.changes) === 0) return ctx.json({ error: "decision already recorded" }, 409);
      let nextStatus = "open";
      if (decision === "TAKE") {
        nextStatus = "accepted";
      } else {
        const counts = await ctx.env.DB.prepare(
          `SELECT (SELECT COUNT(*) FROM icc_opportunity_assignments WHERE opportunity_id = ?) AS assigned,
                  (SELECT COUNT(*) FROM icc_opportunity_decisions WHERE opportunity_id = ? AND decision = 'SKIP') AS skipped`
        ).bind(id, id).first();
        if (counts && Number(counts.skipped) >= Number(counts.assigned)) nextStatus = "skipped";
      }
      if (nextStatus !== "open") {
        await ctx.env.DB.prepare("UPDATE icc_opportunities SET status = ?, updated_at = ? WHERE opportunity_id = ? AND status = 'open'").bind(nextStatus, now, id).run();
      } else {
        await ctx.env.DB.prepare("UPDATE icc_opportunities SET updated_at = ? WHERE opportunity_id = ?").bind(now, id).run();
      }
      await recordActivity(ctx.env.DB, actor, `opportunity.${decision.toLowerCase()}`, "opportunity", id, {
        symbol: row.symbol, comment: comment || undefined, reason: reason || undefined, opportunity_status: nextStatus,
      });
      await notifyMany(ctx.env.DB, ["owner"], {
        kind: decision === "TAKE" ? "good" : "warn",
        title: `Trade ${decision}: ${row.symbol} by @${actor.username}`,
        body: comment || reason || `Opportunity ${id} is now ${nextStatus}.`,
        refType: "opportunity", refId: id,
      });
      return ctx.json({
        ok: true, decision, opportunity_id: id, opportunity_status: nextStatus,
        opportunity: await hydrateOpportunity(ctx.env.DB, await loadOpportunity(ctx.env.DB, id), actor),
        note: "Decision recorded. No live order was placed. Execution is recorded separately.",
      }, 201, { "cache-control": "no-store" });
    } catch (e) {
      if (/UNIQUE/i.test(String(e && e.message))) return ctx.json({ error: "decision already recorded" }, 409);
      return ctx.json({ error: "decision failed: " + String(e).slice(0, 160) }, 500);
    }
  });

  app.post("/dashboard/org/opportunities/:id/executions", async (ctx) => {
    const actor = actorOf(ctx);
    if (!hasGrant(actor, "icc.record_execution")) return forbid(ctx, "icc.record_execution permission is required");
    if (!ctx.env.DB) return ctx.json({ error: "No DB" }, 500);
    try {
      await ensureOrgTables(ctx.env.DB);
      const id = ctx.req.param("id");
      const row = await loadOpportunity(ctx.env.DB, id);
      if (!row) return ctx.json({ error: "opportunity not found" }, 404);
      if (row.status !== "accepted") return ctx.json({ error: "execution can only be recorded for an accepted opportunity" }, 409);
      if (!isOwner(actor)) {
        const mine = await ctx.env.DB.prepare("SELECT decision FROM icc_opportunity_decisions WHERE opportunity_id = ? AND user_id = ? AND decision = 'TAKE'").bind(id, actor.id).first();
        if (!mine) return forbid(ctx, "only an operator who accepted this opportunity can record its execution");
      }
      const body = await readBody(ctx);
      const executedAt = body.executed_at != null ? Number(body.executed_at) : nowSec();
      const ts = Number.isFinite(executedAt) ? (executedAt > 1e12 ? Math.floor(executedAt / 1000) : Math.floor(executedAt)) : nowSec();
      const execId = uid("exe");
      const now = nowSec();
      await ctx.env.DB.prepare(
        `INSERT INTO icc_executions (id, opportunity_id, signal_id, user_id, operator_username, executed_at,
           entry_price, exit_price, volume, ticket, broker, outcome_r, comment, recorded_by, created_at)
         VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`
      ).bind(
        execId, id, row.signal_id, actor.id, actor.username, ts,
        numOrNull(body.entry_price), numOrNull(body.exit_price), numOrNull(body.volume),
        cleanText(body.ticket || "", 80) || null, cleanText(body.broker || "", 80) || null,
        numOrNull(body.outcome_r), cleanText(body.comment || "", 500) || null, actorLabel(actor), now,
      ).run();
      await recordActivity(ctx.env.DB, actor, "opportunity.execution_recorded", "opportunity", id, {
        execution_id: execId, symbol: row.symbol, broker: body.broker || null, ticket: body.ticket || null,
      });
      await notifyMany(ctx.env.DB, ["owner"], {
        kind: "info", title: `Execution recorded: ${row.symbol}`, body: `Recorded by @${actor.username}. This is an execution record, not an order sent by OpsHub.`,
        refType: "opportunity", refId: id,
      });
      return ctx.json({
        ok: true, execution_id: execId,
        opportunity: await hydrateOpportunity(ctx.env.DB, await loadOpportunity(ctx.env.DB, id), actor),
        note: "Execution record saved separately from the decision. OpsHub did not send a broker order.",
      }, 201, { "cache-control": "no-store" });
    } catch (e) {
      return ctx.json({ error: "execution record failed: " + String(e).slice(0, 160) }, 500);
    }
  });

  app.post("/dashboard/org/opportunities/:id/cancel", async (ctx) => {
    const actor = actorOf(ctx);
    const denied = ownerOnly(ctx, actor);
    if (denied) return denied;
    if (!ctx.env.DB) return ctx.json({ error: "No DB" }, 500);
    try {
      await ensureOrgTables(ctx.env.DB);
      const id = ctx.req.param("id");
      const row = await loadOpportunity(ctx.env.DB, id);
      if (!row) return ctx.json({ error: "opportunity not found" }, 404);
      if (["cancelled", "expired"].includes(row.status)) return ctx.json({ error: `opportunity is already ${row.status}` }, 409);
      const body = await readBody(ctx);
      const now = nowSec();
      await ctx.env.DB.prepare(
        "UPDATE icc_opportunities SET status = 'cancelled', cancelled_at = ?, cancelled_by = ?, cancel_reason = ?, updated_at = ? WHERE opportunity_id = ?"
      ).bind(now, actorLabel(actor), cleanText(body.reason || "", 500) || null, now, id).run();
      await recordActivity(ctx.env.DB, actor, "opportunity.cancelled", "opportunity", id, { symbol: row.symbol, reason: cleanText(body.reason || "", 200) || undefined });
      const assign = (await ctx.env.DB.prepare("SELECT user_id FROM icc_opportunity_assignments WHERE opportunity_id = ?").bind(id).all()).results || [];
      await notifyMany(ctx.env.DB, assign.map((a) => a.user_id), {
        kind: "bad", title: `Opportunity cancelled: ${row.symbol}`, body: cleanText(body.reason || "", 200) || "The owner cancelled this opportunity.", refType: "opportunity", refId: id,
      });
      return ctx.json({ ok: true, opportunity: await hydrateOpportunity(ctx.env.DB, await loadOpportunity(ctx.env.DB, id), actor) });
    } catch (e) {
      return ctx.json({ error: "cancel failed: " + String(e).slice(0, 160) }, 500);
    }
  });

  // ---- Studio jobs and deliverables ---------------------------------------
  app.get("/dashboard/org/studios/jobs", async (ctx) => {
    const actor = actorOf(ctx);
    if (!ctx.env.DB) return ctx.json({ error: "No DB" }, 500);
    try {
      await ensureOrgTables(ctx.env.DB);
      const jobs = await listStudioJobs(ctx.env.DB, actor, { limit: Number(ctx.req.query("limit")) || 50 });
      return ctx.json({ jobs, generated_at: nowSec() }, 200, { "cache-control": "no-store" });
    } catch (e) {
      return ctx.json({ error: "studio jobs read failed: " + String(e).slice(0, 160) }, 500);
    }
  });

  app.get("/dashboard/org/deliverables", async (ctx) => {
    const actor = actorOf(ctx);
    if (!isOwner(actor) && !ORG_STUDIOS.some((s) => canViewStudio(actor, s.id))) {
      return forbid(ctx, "no studio visibility permission");
    }
    if (!ctx.env.DB) return ctx.json({ error: "No DB" }, 500);
    try {
      await ensureOrgTables(ctx.env.DB);
      const videosOnly = ["1", "true", "yes"].includes(String(ctx.req.query("videos") || "").toLowerCase());
      const deliverableOpts = {
        limit: Number(ctx.req.query("limit")) || 100,
        studio: ctx.req.query("studio") || null,
        jobId: ctx.req.query("job_id") || null,
        artifactType: ctx.req.query("artifact_type") || null,
        artifactTypes: videosOnly ? ["mp4", "video", "video_landscape"] : null,
      };
      const deliverables = await listDeliverables(ctx.env.DB, actor, deliverableOpts);
      return ctx.json({ deliverables, total: deliverables.length, generated_at: nowSec() }, 200, { "cache-control": "no-store" });
    } catch (e) {
      return ctx.json({ error: "deliverables read failed: " + String(e).slice(0, 160) }, 500);
    }
  });

  app.post("/dashboard/org/deliverables/sync", async (ctx) => {
    const actor = actorOf(ctx);
    if (!isOwner(actor) && !ORG_STUDIOS.some((s) => hasGrant(actor, studioGrant(s.id, "monitor")))) {
      return forbid(ctx, "owner or studio.monitor permission is required");
    }
    if (!ctx.env.DB) return ctx.json({ error: "No DB" }, 500);
    try {
      await ensureOrgTables(ctx.env.DB);
      const body = await readBody(ctx);
      const result = await syncDeliverablesFromStorage(ctx.env, { limit: body.limit, cursor: body.cursor });
      await recordActivity(ctx.env.DB, actor, "deliverables.synced", "deliverable", null, { scanned: result.scanned, registered: result.registered });
      return ctx.json(result, 200, { "cache-control": "no-store" });
    } catch (e) {
      return ctx.json({ error: "deliverables sync failed: " + String(e).slice(0, 160) }, 500);
    }
  });

  app.get("/dashboard/org/deliverables/:id", async (ctx) => {
    const actor = actorOf(ctx);
    if (!ctx.env.DB) return ctx.json({ error: "No DB" }, 500);
    try {
      await ensureOrgTables(ctx.env.DB);
      const row = await ctx.env.DB.prepare("SELECT * FROM deliverables WHERE id = ?").bind(ctx.req.param("id")).first();
      if (!row) return ctx.json({ error: "deliverable not found" }, 404);
      if (!deliverableVisibleToActor(actor, row)) return forbid(ctx, "this deliverable is not visible to you");
      return ctx.json({ deliverable: await hydrateDeliverable(ctx.env.DB, row) }, 200, { "cache-control": "no-store" });
    } catch (e) {
      return ctx.json({ error: "deliverable read failed: " + String(e).slice(0, 160) }, 500);
    }
  });

  app.get("/dashboard/org/deliverables/:id/file", async (ctx) => {
    const actor = actorOf(ctx);
    if (!ctx.env.DB) return ctx.json({ error: "No DB" }, 500);
    try {
      await ensureOrgTables(ctx.env.DB);
      const row = await ctx.env.DB.prepare("SELECT * FROM deliverables WHERE id = ?").bind(ctx.req.param("id")).first();
      if (!row) return ctx.json({ error: "deliverable not found" }, 404);
      if (!deliverableVisibleToActor(actor, row)) return forbid(ctx, "this deliverable is not visible to you");
      if (!canDownload(actor, row.studio)) return forbid(ctx, `${studioGrant(row.studio, "download")} permission is required`);
      if (!ctx.env.FILES || typeof ctx.env.FILES.get !== "function") return ctx.json({ error: "FILES binding not configured" }, 503);
      const obj = await ctx.env.FILES.get(row.r2_key);
      if (!obj) return ctx.json({ error: "object not found" }, 404);
      const bytes = new Uint8Array(await obj.arrayBuffer());
      const inline = ctx.req.query("disposition") === "inline";
      const safeName = String(row.filename || "artifact").replace(/[^A-Za-z0-9._-]+/g, "_");
      const now = nowSec();
      await ctx.env.DB.prepare(
        "INSERT INTO delivery_records (id, deliverable_id, job_id, actor_user_id, actor_username, action, comment, created_at) VALUES (?,?,?,?,?,?,?,?)"
      ).bind(uid("dlr"), row.id, row.job_id, actor.id || "owner", actorLabel(actor), "download", ctx.req.query("preview") === "1" ? "preview" : null, now).run();
      await recordActivity(ctx.env.DB, actor, "deliverable.downloaded", "deliverable", row.id, { job_id: row.job_id, studio: row.studio, filename: row.filename });
      const headers = {
        "content-type": row.content_type || (obj.httpMetadata && obj.httpMetadata.contentType) || "application/octet-stream",
        "content-length": String(bytes.byteLength),
        "content-disposition": `${inline ? "inline" : "attachment"}; filename="${safeName}"`,
        "cache-control": "private, no-store",
        "x-content-type-options": "nosniff",
        "x-deliverable-id": row.id,
        "x-job-id": row.job_id,
      };
      return new Response(bytes, { status: 200, headers });
    } catch (e) {
      return ctx.json({ error: "deliverable read failed: " + String(e).slice(0, 160) }, 500);
    }
  });

  // Read the stored object back and compare its digest with the upload digest
  // (or the R2 custom metadata written by the signed upload route). A mismatch
  // is stored as a durable verification failure, never silently accepted.
  app.post("/dashboard/org/deliverables/:id/verify", async (ctx) => {
    const actor = actorOf(ctx);
    if (!ctx.env.DB) return ctx.json({ error: "No DB" }, 500);
    try {
      await ensureOrgTables(ctx.env.DB);
      const id = ctx.req.param("id");
      const row = await ctx.env.DB.prepare("SELECT * FROM deliverables WHERE id = ?").bind(id).first();
      if (!row) return ctx.json({ error: "deliverable not found" }, 404);
      if (!deliverableVisibleToActor(actor, row)) return forbid(ctx, "this deliverable is not visible to you");
      if (!canDownload(actor, row.studio)) return forbid(ctx, `${studioGrant(row.studio, "download")} permission is required`);
      if (!ctx.env.FILES || typeof ctx.env.FILES.get !== "function") return ctx.json({ error: "FILES binding not configured" }, 503);
      const now = nowSec();
      const saveStatus = async (status, detail, digest) => {
        await ctx.env.DB.prepare(
          `UPDATE deliverables SET verify_status = ?, verify_detail = ?, verified_at = ?,
             sha256 = COALESCE(?, sha256), updated_at = ? WHERE id = ?`
        ).bind(status, detail, status === "verified" ? now : null, digest || null, now, id).run();
      };
      const obj = await ctx.env.FILES.get(row.r2_key);
      if (!obj) {
        await saveStatus("missing", "R2 object not found", null);
        return ctx.json({ ok: false, verified: false, status: "missing", error: "object not found" }, 404);
      }
      const bytes = new Uint8Array(await obj.arrayBuffer());
      const actual = await sha256HexBytes(bytes);
      const recorded = String(row.sha256 || "").toLowerCase();
      const metadata = String((obj.customMetadata && obj.customMetadata.sha256) || "").toLowerCase();
      const expected = recorded || metadata;
      if (!expected) {
        await saveStatus("unverifiable", "no upload digest recorded", actual);
        return ctx.json({ ok: false, verified: false, status: "unverifiable", error: "no upload digest recorded for this object" }, 409);
      }
      if (actual !== expected) {
        const detail = `expected ${expected.slice(0, 16)}… actual ${actual.slice(0, 16)}…`;
        await saveStatus("mismatch", detail, null);
        await recordActivity(ctx.env.DB, actor, "deliverable.verify_failed", "deliverable", id, {
          job_id: row.job_id, studio: row.studio, filename: row.filename, expected, actual,
        });
        const fresh = await ctx.env.DB.prepare("SELECT * FROM deliverables WHERE id = ?").bind(id).first();
        return ctx.json({ ok: false, verified: false, status: "mismatch", expected_sha256: expected, actual_sha256: actual, deliverable: await hydrateDeliverable(ctx.env.DB, fresh) }, 409);
      }
      await saveStatus("verified", null, actual);
      await recordActivity(ctx.env.DB, actor, "deliverable.verified", "deliverable", id, {
        job_id: row.job_id, studio: row.studio, filename: row.filename, sha256: actual, bytes: bytes.byteLength,
      });
      const fresh = await ctx.env.DB.prepare("SELECT * FROM deliverables WHERE id = ?").bind(id).first();
      return ctx.json({ ok: true, verified: true, status: "verified", sha256: actual, bytes: bytes.byteLength, deliverable: await hydrateDeliverable(ctx.env.DB, fresh) }, 200, { "cache-control": "no-store" });
    } catch (e) {
      return ctx.json({ error: "deliverable verification failed: " + String(e).slice(0, 160) }, 500);
    }
  });

  app.post("/dashboard/org/deliverables/:id/delivery", async (ctx) => {
    const actor = actorOf(ctx);
    if (!ctx.env.DB) return ctx.json({ error: "No DB" }, 500);
    try {
      await ensureOrgTables(ctx.env.DB);
      const id = ctx.req.param("id");
      const row = await ctx.env.DB.prepare("SELECT * FROM deliverables WHERE id = ?").bind(id).first();
      if (!row) return ctx.json({ error: "deliverable not found" }, 404);
      if (!deliverableVisibleToActor(actor, row)) return forbid(ctx, "this deliverable is not visible to you");
      const body = await readBody(ctx);
      const action = String(body.action || "").trim().toLowerCase();
      if (!["confirm_upload", "mark_delivered", "comment", "approve", "reject"].includes(action)) {
        return ctx.json({ error: "action must be confirm_upload, mark_delivered, comment, approve or reject" }, 400);
      }
      if (["approve", "reject"].includes(action)) {
        if (!canReview(actor, row.studio)) return forbid(ctx, `owner or ${studioGrant(row.studio, "review")} permission is required`);
      } else if (!canDeliver(actor, row.studio)) {
        return forbid(ctx, `owner or ${studioGrant(row.studio, "deliver")} permission is required`);
      }
      const destination = cleanText(body.destination || "", 200) || null;
      const platform = cleanText(body.platform || "", 80) || null;
      const comment = cleanText(body.comment || "", 500) || null;
      if (action === "reject" && !comment) return ctx.json({ error: "a rejection reason is required" }, 400);
      if (action === "mark_delivered" && !destination && !platform && !comment) {
        return ctx.json({ error: "destination, platform or comment is required" }, 400);
      }
      if (row.status === "approved" && ["reject", "confirm_upload"].includes(action)) {
        return ctx.json({ error: "approved deliverables are final; record a comment instead" }, 409);
      }
      const now = nowSec();
      const nextStatus = action === "confirm_upload" ? "upload_confirmed"
        : action === "mark_delivered" ? "delivered"
        : action === "approve" ? "approved"
        : action === "reject" ? "rejected"
        : row.status;
      await ctx.env.DB.prepare(
        "UPDATE deliverables SET status = ?, delivery_destination = COALESCE(?, delivery_destination), delivery_platform = COALESCE(?, delivery_platform), updated_at = ? WHERE id = ?"
      ).bind(nextStatus, destination, platform, now, id).run();
      await ctx.env.DB.prepare(
        "INSERT INTO delivery_records (id, deliverable_id, job_id, actor_user_id, actor_username, action, destination, platform, comment, created_at) VALUES (?,?,?,?,?,?,?,?,?,?)"
      ).bind(uid("dlr"), id, row.job_id, actor.id || "owner", actorLabel(actor), action, destination, platform, comment, now).run();
      await recordActivity(ctx.env.DB, actor, `deliverable.${action}`, "deliverable", id, { job_id: row.job_id, studio: row.studio, filename: row.filename, destination, platform, comment });
      const audience = ["owner"];
      const assigned = parseAssigned(row.assigned_users);
      audience.push(...assigned);
      if (action === "approve") {
        await notifyMany(ctx.env.DB, audience, {
          kind: "good", title: `Output approved: ${row.output_title || row.job_id}`, body: `${row.filename} approved by @${actorLabel(actor)}. Publishing remains disabled.`,
          refType: "deliverable", refId: id,
        });
      } else if (action === "reject") {
        await notifyMany(ctx.env.DB, audience, {
          kind: "bad", title: `Output rejected: ${row.output_title || row.job_id}`, body: comment || "The owner rejected this output.", refType: "deliverable", refId: id,
        });
      }
      return ctx.json({ ok: true, action, status: nextStatus, deliverable: await hydrateDeliverable(ctx.env.DB, await ctx.env.DB.prepare("SELECT * FROM deliverables WHERE id = ?").bind(id).first()) }, 200, { "cache-control": "no-store" });
    } catch (e) {
      return ctx.json({ error: "delivery update failed: " + String(e).slice(0, 160) }, 500);
    }
  });

  // ---- Team operations -----------------------------------------------------
  app.get("/dashboard/org/queue", async (ctx) => {
    const actor = actorOf(ctx);
    if (!isOwner(actor) && !(Array.isArray(actor && actor.grants) && actor.grants.length > 0)) {
      return forbid(ctx, "no organization permission is assigned to this account");
    }
    if (!ctx.env.DB) return ctx.json({ error: "No DB" }, 500);
    try {
      const queue = await buildQueue(ctx.env.DB, actor);
      return ctx.json(queue, 200, { "cache-control": "no-store" });
    } catch (e) {
      return ctx.json({ error: "queue read failed: " + String(e).slice(0, 160) }, 500);
    }
  });

  app.get("/dashboard/org/team", async (ctx) => {
    const actor = actorOf(ctx);
    const denied = ownerOnly(ctx, actor);
    if (denied) return denied;
    if (!ctx.env.DB) return ctx.json({ error: "No DB" }, 500);
    try {
      await ensureOrgTables(ctx.env.DB);
      await expireOpportunities(ctx.env.DB);
      const queue = await buildQueue(ctx.env.DB, actor);
      const opportunities = await listOpportunityRows(ctx.env.DB, actor, { limit: 200 });
      const users = await listUsers(ctx.env.DB);
      const jobs = await listStudioJobs(ctx.env.DB, actor, { limit: 100 });
      const deliverables = await listDeliverables(ctx.env.DB, actor, { limit: 200 });
      const activity = await listActivity(ctx.env.DB, 200);
      const performance = await operatorPerformance(ctx.env.DB);
      const tasks = (await ctx.env.DB.prepare("SELECT * FROM team_tasks ORDER BY created_at DESC LIMIT 200").all()).results || [];
      const notifications = await listNotifications(ctx.env.DB, "owner", 50);
      const audit = (await ctx.env.DB.prepare("SELECT id, actor_user_id, target_user_id, action, details, created_at FROM access_audit_log ORDER BY created_at DESC, rowid DESC LIMIT 100").all()).results || [];
      return ctx.json({
        generated_at: nowSec(), queue, opportunities, users, jobs, deliverables, activity,
        performance, tasks, notifications, audit,
        permission_catalog: GRANULAR_PERMISSIONS, org_roles: ORG_ROLES,
        note: "Owner view. Publishing stays disabled; accepting an opportunity is not an executed trade.",
      }, 200, { "cache-control": "no-store" });
    } catch (e) {
      return ctx.json({ error: "team read failed: " + String(e).slice(0, 160) }, 500);
    }
  });

  app.get("/dashboard/org/activity", async (ctx) => {
    const actor = actorOf(ctx);
    const denied = ownerOnly(ctx, actor);
    if (denied) return denied;
    if (!ctx.env.DB) return ctx.json({ error: "No DB" }, 500);
    try {
      return ctx.json({ activity: await listActivity(ctx.env.DB, Number(ctx.req.query("limit")) || 200) }, 200, { "cache-control": "no-store" });
    } catch (e) {
      return ctx.json({ error: "activity read failed: " + String(e).slice(0, 160) }, 500);
    }
  });

  app.get("/dashboard/org/notifications", async (ctx) => {
    const actor = actorOf(ctx);
    if (!ctx.env.DB) return ctx.json({ error: "No DB" }, 500);
    try {
      const target = isOwner(actor) ? "owner" : actor.id;
      return ctx.json({ notifications: await listNotifications(ctx.env.DB, target, Number(ctx.req.query("limit")) || 50) }, 200, { "cache-control": "no-store" });
    } catch (e) {
      return ctx.json({ error: "notifications read failed: " + String(e).slice(0, 160) }, 500);
    }
  });

  app.get("/dashboard/org/users", async (ctx) => {
    const actor = actorOf(ctx);
    if (!isOwner(actor) && !hasGrant(actor, "icc.manage_assignments")) return forbid(ctx, "owner or icc.manage_assignments permission is required");
    if (!ctx.env.DB) return ctx.json({ error: "No DB" }, 500);
    try {
      await ensureOrgTables(ctx.env.DB);
      const users = await listUsers(ctx.env.DB);
      return ctx.json({ users: users.map((u) => ({ id: u.id, username: u.username, display_name: u.display_name, status: u.status, org_role: u.org_role, grants: u.grants })) }, 200, { "cache-control": "no-store" });
    } catch (e) {
      return ctx.json({ error: "user read failed: " + String(e).slice(0, 160) }, 500);
    }
  });

  app.post("/dashboard/org/tasks", async (ctx) => {
    const actor = actorOf(ctx);
    const denied = ownerOnly(ctx, actor);
    if (denied) return denied;
    if (!ctx.env.DB) return ctx.json({ error: "No DB" }, 500);
    try {
      await ensureOrgTables(ctx.env.DB);
      const body = await readBody(ctx);
      const title = cleanText(body.title, 200);
      if (!title) return ctx.json({ error: "title is required" }, 400);
      const ref = await resolveUserRefs(ctx.env.DB, { user_ids: [body.assigned_to || body.username] });
      if (ref.error) return ctx.json({ error: ref.error }, 400);
      if (!ref.users.length) return ctx.json({ error: "assigned_to is required" }, 400);
      const id = uid("tsk");
      const now = nowSec();
      const kind = ["trade", "studio", "deliverable", "review", "general"].includes(String(body.kind)) ? String(body.kind) : "general";
      const dueAt = numOrNull(body.due_at);
      await ctx.env.DB.prepare(
        "INSERT INTO team_tasks (id, title, kind, ref_id, assigned_to, assigned_to_username, assigned_by, status, note, due_at, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)"
      ).bind(id, title, kind, cleanText(body.ref_id || "", 120) || null, ref.users[0].id, ref.users[0].username, actorLabel(actor), "open", cleanText(body.note || "", 500) || null, dueAt, now, now).run();
      await recordActivity(ctx.env.DB, actor, "task.assigned", "task", id, { title, assigned_to: ref.users[0].username, kind, ref_id: body.ref_id || null });
      await notifyUser(ctx.env.DB, ref.users[0].id, { kind: "warn", title: `New task: ${title}`, body: cleanText(body.note || "", 200) || "Assigned by the owner.", refType: "task", refId: id });
      return ctx.json({ ok: true, task: await ctx.env.DB.prepare("SELECT * FROM team_tasks WHERE id = ?").bind(id).first() }, 201, { "cache-control": "no-store" });
    } catch (e) {
      return ctx.json({ error: "task create failed: " + String(e).slice(0, 160) }, 500);
    }
  });

  app.post("/dashboard/org/tasks/:id/status", async (ctx) => {
    const actor = actorOf(ctx);
    if (!ctx.env.DB) return ctx.json({ error: "No DB" }, 500);
    try {
      await ensureOrgTables(ctx.env.DB);
      const id = ctx.req.param("id");
      const task = await ctx.env.DB.prepare("SELECT * FROM team_tasks WHERE id = ?").bind(id).first();
      if (!task) return ctx.json({ error: "task not found" }, 404);
      if (!isOwner(actor) && task.assigned_to !== actor.id) return forbid(ctx, "only the owner or the assigned operator can change this task");
      const body = await readBody(ctx);
      const status = String(body.status || "").trim().toLowerCase();
      if (!["open", "in_progress", "done", "rejected", "failed"].includes(status)) return ctx.json({ error: "invalid task status" }, 400);
      const now = nowSec();
      await ctx.env.DB.prepare("UPDATE team_tasks SET status = ?, note = COALESCE(?, note), updated_at = ? WHERE id = ?").bind(status, cleanText(body.note || "", 500) || null, now, id).run();
      await recordActivity(ctx.env.DB, actor, "task.status_changed", "task", id, { status, title: task.title });
      return ctx.json({ ok: true, task: await ctx.env.DB.prepare("SELECT * FROM team_tasks WHERE id = ?").bind(id).first() });
    } catch (e) {
      return ctx.json({ error: "task update failed: " + String(e).slice(0, 160) }, 500);
    }
  });

  app.get("/dashboard/org/performance", async (ctx) => {
    const actor = actorOf(ctx);
    const denied = ownerOnly(ctx, actor);
    if (denied) return denied;
    if (!ctx.env.DB) return ctx.json({ error: "No DB" }, 500);
    try {
      return ctx.json(await operatorPerformance(ctx.env.DB), 200, { "cache-control": "no-store" });
    } catch (e) {
      return ctx.json({ error: "performance read failed: " + String(e).slice(0, 160) }, 500);
    }
  });
}

export { STUDIO_IDS, STUDIO_LABEL, GRANULAR_PERMISSIONS, GRANT_IDS, ORG_STUDIOS, ORG_ROLES };
