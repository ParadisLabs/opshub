/**
 * Durable operator notification feed.
 *
 * One ledger, derived from records OpsHub already persists: failed jobs,
 * blocked/failed productions, productions awaiting editorial approval, pending
 * ICC signals, closed ICC paper plans, saved/closed Business Flip deals, broken
 * provider connections, failing AI providers and the global stop. Nothing is
 * invented here — a notification exists only when a stored row proves it.
 *
 * Every notification carries the dashboard workspace it belongs to, so the
 * feed links straight into the existing workspaces instead of a generic page.
 *
 * The feed is append-only by dedup key. Marking an item read only changes
 * `read_at`, so a later sync can never resurrect a dismissed item or reset it.
 */

const nowSec = () => Math.floor(Date.now() / 1000);

/** Existing dashboard views a notification can open. */
export const WORKSPACES = {
  overview: "Overview",
  projects: "Projects",
  research: "Research",
  icc: "Markets · ICC",
  flip: "Deals · Business Flip",
  connections: "Connections",
  jobs: "Activity · Operations",
  settings: "Settings",
  "studio-en": "TrendScope workspace",
  "studio-tr": "True Crime workspace",
  "studio-dh": "Deep History workspace",
};

/** The six operating workspaces counted and linked on the Overview feed. */
export const FEED_WORKSPACES = [
  "overview",
  "jobs",
  "studio-en",
  "studio-tr",
  "studio-dh",
  "icc",
  "flip",
  "connections",
];

const STUDIO_WORKSPACE = {
  trendscope: "studio-en",
  "trendscope-studio": "studio-en",
  "faceless-studio": "studio-en",
  english: "studio-en",
  "true-crime": "studio-tr",
  "turkish-true-crime-studio": "studio-tr",
  "faceless-turkce-studio": "studio-tr",
  turkce: "studio-tr",
  "deep-history": "studio-dh",
  "deep-history-studio": "studio-dh",
};

export function workspaceForStudio(studio) {
  return STUDIO_WORKSPACE[String(studio || "").trim().toLowerCase()] || "jobs";
}

export function notificationLink(workspace) {
  const key = Object.prototype.hasOwnProperty.call(WORKSPACES, workspace) ? workspace : "overview";
  return `/dashboard#${key}`;
}

export const NOTIFICATION_DDL = [
  `CREATE TABLE IF NOT EXISTS notifications (
     id TEXT PRIMARY KEY,
     dedup_key TEXT NOT NULL UNIQUE,
     type TEXT NOT NULL,
     severity TEXT NOT NULL DEFAULT 'info',
     source TEXT NOT NULL,
     title TEXT NOT NULL,
     detail TEXT,
     ref TEXT,
     link TEXT,
     workspace TEXT NOT NULL DEFAULT 'overview',
     action_required INTEGER NOT NULL DEFAULT 0,
     created_at INTEGER NOT NULL,
     read_at INTEGER
   )`,
  `CREATE INDEX IF NOT EXISTS idx_notifications_created ON notifications(created_at DESC)`,
  `CREATE INDEX IF NOT EXISTS idx_notifications_unread ON notifications(read_at)`,
];

const POST_MIGRATION_DDL = [
  `CREATE INDEX IF NOT EXISTS idx_notifications_workspace ON notifications(workspace, read_at)`,
];

/**
 * Migrations for tables created before workspace routing existed. They are
 * applied in order and are safe to run again.
 */
export const NOTIFICATION_MIGRATIONS = [
  {
    id: "0001_notification_workspace",
    column: "workspace",
    sql: "ALTER TABLE notifications ADD COLUMN workspace TEXT NOT NULL DEFAULT 'overview'",
  },
];

async function columnNames(db, table) {
  try {
    const rows = await db.prepare(`PRAGMA table_info(${table})`).all();
    return new Set((rows.results || []).map((row) => String(row.name)));
  } catch (_) {
    return new Set();
  }
}

export async function ensureNotificationTables(db) {
  for (const sql of NOTIFICATION_DDL) await db.prepare(sql).run();
  const columns = await columnNames(db, "notifications");
  for (const migration of NOTIFICATION_MIGRATIONS) {
    if (columns.has(migration.column)) continue;
    try {
      await db.prepare(migration.sql).run();
      columns.add(migration.column);
    } catch (e) {
      // A concurrent sync may have added it first; re-check before failing.
      const again = await columnNames(db, "notifications");
      if (!again.has(migration.column)) throw e;
      columns.add(migration.column);
    }
  }
  for (const sql of POST_MIGRATION_DDL) await db.prepare(sql).run();
}

function safeJson(text) {
  try { return JSON.parse(text || "{}"); } catch (_) { return {}; }
}

function normaliseWorkspace(value) {
  return Object.prototype.hasOwnProperty.call(WORKSPACES, String(value || ""))
    ? String(value)
    : "overview";
}

export async function upsertNotification(db, n, opts = {}) {
  if (!db || !n || !n.dedup_key || !n.type || !n.title) {
    return { stored: false, reason: "dedup_key, type and title are required" };
  }
  const id = String(n.id || crypto.randomUUID());
  const workspace = normaliseWorkspace(n.workspace);
  const link = String(n.link || notificationLink(workspace)).slice(0, 300);
  // A sync passes the feed it already read. A row whose workspace and link are
  // unchanged needs no statement at all, so a poll costs one read, not one
  // write per stored notification.
  const known = opts.known;
  const key = String(n.dedup_key).slice(0, 300);
  if (known && known.has(key)) {
    const hit = known.get(key);
    if (hit && hit.workspace === workspace && hit.link === link) return { stored: false, id: hit.id || id };
  }
  const res = await db.prepare(
    "INSERT OR IGNORE INTO notifications (id, dedup_key, type, severity, source, title, detail, ref, link, workspace, action_required, created_at, read_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,NULL)"
  ).bind(
    id,
    key,
    String(n.type).slice(0, 80),
    String(n.severity || "info").slice(0, 20),
    String(n.source || "hub").slice(0, 80),
    String(n.title).slice(0, 300),
    String(n.detail || "").slice(0, 1000),
    String(n.ref || "").slice(0, 200),
    link,
    workspace,
    n.action_required ? 1 : 0,
    Number(n.created_at) || nowSec(),
  ).run();
  const stored = (res.meta && (res.meta.changes ?? 0)) > 0;
  if (!stored) {
    // A row created before routing existed keeps its read state but gains the
    // correct workspace and link.
    await db.prepare(
      "UPDATE notifications SET workspace = ?, link = ? WHERE dedup_key = ? AND (workspace <> ? OR link <> ?)"
    ).bind(workspace, link, key, workspace, link).run();
  }
  if (known) known.set(key, { workspace, link, id });
  return { stored, id };
}

const FAILED_JOB_STATES = ["failed", "dispatch_failed", "failure", "timed_out", "error"];
const PENDING_STATES = ["awaiting_approval", "quality_review", "blocked"];

/**
 * Derive notifications from persisted rows. Idempotent: re-running it creates
 * nothing new for records already represented, and it never edits read state.
 */
export async function syncNotifications(db) {
  await ensureNotificationTables(db);
  const created = { jobs: 0, productions: 0, icc: 0, flip: 0, connections: 0, ai: 0, safety: 0 };
  const errors = [];
  // One read of the current feed replaces a write attempt per derived row.
  const known = new Map();
  const upsert = (n) => upsertNotification(db, n, { known });
  try {
    const existing = await db.prepare("SELECT id, dedup_key, workspace, link FROM notifications").all();
    for (const row of existing.results || []) {
      known.set(String(row.dedup_key), { id: row.id, workspace: row.workspace, link: row.link });
    }
  } catch (e) { errors.push("known: " + String(e).slice(0, 120)); }

  try {
    const rows = await db.prepare(
      "SELECT job_id, service, kind, status, detail, url, updated_at FROM jobs WHERE status IN ('failed','dispatch_failed','failure','timed_out','error') ORDER BY updated_at DESC LIMIT 40"
    ).all();
    for (const row of rows.results || []) {
      const r = await upsert({
        dedup_key: `job:${row.job_id}:${row.status}`,
        type: "job.failed",
        severity: "error",
        source: row.service || "hub",
        title: `Job failed: ${row.kind || "job"} (${row.service || "hub"})`,
        detail: String(row.detail || "").slice(0, 500),
        ref: row.job_id,
        workspace: "jobs",
        action_required: true,
        created_at: Number(row.updated_at) || nowSec(),
      });
      if (r.stored) created.jobs += 1;
    }
  } catch (e) { errors.push("jobs: " + String(e).slice(0, 120)); }

  try {
    const rows = await db.prepare(
      "SELECT job_id, studio, topic, status, detail, updated_at FROM productions WHERE status IN ('failed','blocked','awaiting_approval','quality_review') ORDER BY updated_at DESC LIMIT 40"
    ).all();
    for (const row of rows.results || []) {
      const pending = PENDING_STATES.includes(String(row.status));
      const workspace = workspaceForStudio(row.studio);
      const r = await upsert({
        dedup_key: `production:${row.job_id}:${row.status}`,
        type: pending ? "production.awaiting_approval" : "production.failed",
        severity: pending ? "warning" : "error",
        source: row.studio || "studio",
        title: pending
          ? `${row.studio || "Studio"} episode needs review: ${row.topic || row.job_id}`
          : `${row.studio || "Studio"} production failed: ${row.topic || row.job_id}`,
        detail: String(row.detail || "").slice(0, 500),
        ref: row.job_id,
        workspace,
        action_required: true,
        created_at: Number(row.updated_at) || nowSec(),
      });
      if (r.stored) created.productions += 1;
    }
  } catch (e) { errors.push("productions: " + String(e).slice(0, 120)); }

  try {
    const rows = await db.prepare(
      "SELECT signal_id, symbol, direction, timeframe, status, tier, quality, revision, created_at, updated_at FROM icc_signals WHERE status = 'pending' ORDER BY updated_at DESC LIMIT 40"
    ).all();
    for (const row of rows.results || []) {
      const side = Number(row.direction) >= 0 ? "long" : "short";
      const r = await upsert({
        dedup_key: `icc:signal:${row.signal_id}:${row.revision || 1}`,
        type: "icc.signal_pending",
        severity: "info",
        source: "icc-engine",
        title: `ICC signal needs review: ${row.symbol} ${side.toUpperCase()}`,
        detail: `${row.timeframe || "—"} · ${row.tier || "unrated"} tier${row.quality != null ? " · quality " + row.quality : ""}. Shadow/paper only; no order is sent.`,
        ref: row.signal_id,
        workspace: "icc",
        action_required: true,
        created_at: Number(row.created_at) || Number(row.updated_at) || nowSec(),
      });
      if (r.stored) created.icc += 1;
    }
  } catch (e) { errors.push("icc_signals: " + String(e).slice(0, 120)); }

  try {
    const rows = await db.prepare(
      "SELECT id, signal_id, symbol, direction, status, created_at, updated_at FROM icc_paper_trades WHERE status = 'closed' ORDER BY updated_at DESC LIMIT 20"
    ).all();
    for (const row of rows.results || []) {
      const r = await upsert({
        dedup_key: `icc:paper:${row.id}:closed`,
        type: "icc.paper_closed",
        severity: "info",
        source: "icc-engine",
        title: `Paper plan closed: ${row.symbol} ${String(row.direction || "").toUpperCase()}`,
        detail: "The managed paper plan reached a terminal state. The original signal and outcome are unchanged.",
        ref: row.id,
        workspace: "icc",
        action_required: false,
        created_at: Number(row.updated_at) || Number(row.created_at) || nowSec(),
      });
      if (r.stored) created.icc += 1;
    }
  } catch (e) { errors.push("icc_paper_trades: " + String(e).slice(0, 120)); }

  try {
    const rows = await db.prepare(
      "SELECT event_id, type, payload, received_at FROM events WHERE type IN ('flip.deal_found','flip.deal_closed') ORDER BY received_at DESC, rowid DESC LIMIT 60"
    ).all();
    for (const row of rows.results || []) {
      const event = safeJson(row.payload);
      const dealId = String(event.deal_id || "");
      if (!dealId) continue;
      const closed = String(row.type) === "flip.deal_closed";
      const title = event.title || dealId;
      const price = event.asking == null ? "" : ` · asking ${event.currency || ""} ${event.asking}`.trimEnd();
      const r = await upsert({
        dedup_key: `flip:${closed ? "closed" : "found"}:${dealId}`,
        type: closed ? "flip.deal_closed" : "flip.deal_found",
        severity: closed ? "info" : "info",
        source: "business-flip",
        title: closed
          ? `Deal closed: ${title}${event.status ? " (" + event.status + ")" : ""}`
          : `Saved deal found: ${title}`,
        detail: `${[event.city, event.country].filter(Boolean).join(", ")}${price}${closed ? "" : ". Discovery is operator-triggered; no seller contact is made."}`,
        ref: dealId,
        workspace: "flip",
        action_required: false,
        created_at: Number(event.occurred_at) || Number(row.received_at) || nowSec(),
      });
      if (r.stored) created.flip += 1;
    }
  } catch (e) { errors.push("flip: " + String(e).slice(0, 120)); }

  try {
    const rows = await db.prepare(
      "SELECT provider, status, last_error, updated_at FROM connections WHERE status IN ('error','failed','expired','invalid') ORDER BY updated_at DESC LIMIT 20"
    ).all();
    for (const row of rows.results || []) {
      const r = await upsert({
        dedup_key: `connection:${row.provider}:${row.status}`,
        type: "connection.unhealthy",
        severity: "error",
        source: row.provider || "connection",
        title: `Connection needs attention: ${row.provider}`,
        detail: String(row.last_error || row.status || "").slice(0, 500),
        ref: row.provider,
        workspace: "connections",
        action_required: true,
        created_at: Number(row.updated_at) || nowSec(),
      });
      if (r.stored) created.connections += 1;
    }
  } catch (e) { errors.push("connections: " + String(e).slice(0, 120)); }

  try {
    const rows = await db.prepare(
      "SELECT provider, status, model, last_error, checked_at FROM ai_provider_health WHERE status IN ('error','failed','unavailable') OR (last_error IS NOT NULL AND last_error <> '') ORDER BY checked_at DESC LIMIT 10"
    ).all();
    for (const row of rows.results || []) {
      const r = await upsert({
        dedup_key: `ai:${row.provider}:${row.checked_at}`,
        type: "provider.unhealthy",
        severity: "warning",
        source: row.provider || "ai",
        title: `AI provider degraded: ${row.provider}`,
        detail: String(row.last_error || row.status || "").slice(0, 500),
        ref: row.provider,
        workspace: "overview",
        action_required: false,
        created_at: Number(row.checked_at) || nowSec(),
      });
      if (r.stored) created.ai += 1;
    }
  } catch (e) { errors.push("ai: " + String(e).slice(0, 120)); }

  try {
    const row = await db.prepare("SELECT v FROM kv WHERE k = 'global_stop'").first();
    if (row && (row.v === "true" || row.v === "1")) {
      const r = await upsert({
        dedup_key: "safety:global_stop",
        type: "safety.global_stop",
        severity: "error",
        source: "safety",
        title: "Global emergency stop is engaged",
        detail: "New dispatches are blocked. Resume manual controls when the condition is cleared.",
        workspace: "settings",
        action_required: true,
        created_at: nowSec(),
      });
      if (r.stored) created.safety += 1;
    }
  } catch (e) { errors.push("safety: " + String(e).slice(0, 120)); }

  return { created, errors };
}

export function publicNotification(row) {
  const workspace = normaliseWorkspace(row.workspace);
  return {
    id: row.id,
    type: row.type,
    severity: row.severity,
    source: row.source,
    title: row.title,
    detail: row.detail || "",
    ref: row.ref || "",
    workspace,
    workspace_label: WORKSPACES[workspace],
    link: row.link || notificationLink(workspace),
    action_required: row.action_required === 1 || row.action_required === true,
    created_at: row.created_at,
    read: row.read_at != null,
    read_at: row.read_at || null,
  };
}

async function unreadByWorkspace(db) {
  const counts = Object.fromEntries(FEED_WORKSPACES.map((key) => [key, 0]));
  const rows = await db.prepare(
    "SELECT workspace, COUNT(*) AS n FROM notifications WHERE read_at IS NULL GROUP BY workspace"
  ).all();
  for (const row of rows.results || []) {
    const key = normaliseWorkspace(row.workspace);
    counts[key] = (counts[key] || 0) + Number(row.n || 0);
  }
  const total = await db.prepare("SELECT COUNT(*) AS n FROM notifications WHERE read_at IS NULL").first();
  return { counts, total: Number((total && total.n) || 0) };
}

export async function listNotifications(db, { unreadOnly = false, workspace = "", limit = 50 } = {}) {
  await ensureNotificationTables(db);
  const capped = Math.max(1, Math.min(200, Number(limit) || 50));
  const wanted = workspace && Object.prototype.hasOwnProperty.call(WORKSPACES, workspace) ? workspace : "";
  const clauses = [];
  const params = [];
  if (unreadOnly) clauses.push("read_at IS NULL");
  if (wanted) { clauses.push("workspace = ?"); params.push(wanted); }
  const where = clauses.length ? ` WHERE ${clauses.join(" AND ")}` : "";
  const rows = await db.prepare(
    `SELECT * FROM notifications${where} ORDER BY created_at DESC, rowid DESC LIMIT ?`
  ).bind(...params, capped).all();
  const counts = await unreadByWorkspace(db);
  return {
    notifications: (rows.results || []).map(publicNotification),
    unread: counts.total,
    unread_by_workspace: counts.counts,
    workspace: wanted,
  };
}

export async function markNotificationRead(db, id) {
  await ensureNotificationTables(db);
  const now = nowSec();
  const res = await db.prepare("UPDATE notifications SET read_at = ? WHERE id = ? AND read_at IS NULL")
    .bind(now, String(id)).run();
  const changed = (res.meta && (res.meta.changes ?? 0)) > 0;
  const row = await db.prepare("SELECT * FROM notifications WHERE id = ?").bind(String(id)).first();
  if (!row) return { found: false };
  return { found: true, changed, notification: publicNotification(row) };
}

export async function markAllNotificationsRead(db) {
  await ensureNotificationTables(db);
  const now = nowSec();
  const res = await db.prepare("UPDATE notifications SET read_at = ? WHERE read_at IS NULL").bind(now).run();
  return { changed: Number((res.meta && (res.meta.changes ?? 0)) || 0) };
}

export function notificationSnapshot(rows) {
  return (rows || []).map(publicNotification);
}

export { safeJson, FAILED_JOB_STATES, PENDING_STATES };
