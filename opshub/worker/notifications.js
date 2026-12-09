/**
 * Durable operator notification feed.
 *
 * One ledger, derived from records OpsHub already persists: failed jobs,
 * blocked/failed productions, productions awaiting editorial approval, broken
 * provider connections, failing AI providers and the global stop. Nothing is
 * invented here — a notification exists only when a stored row proves it.
 *
 * The feed is append-only by dedup key. Marking an item read only changes
 * `read_at`, so a later sync can never resurrect a dismissed item or reset it.
 */

const nowSec = () => Math.floor(Date.now() / 1000);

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
     action_required INTEGER NOT NULL DEFAULT 0,
     created_at INTEGER NOT NULL,
     read_at INTEGER
   )`,
  `CREATE INDEX IF NOT EXISTS idx_notifications_created ON notifications(created_at DESC)`,
  `CREATE INDEX IF NOT EXISTS idx_notifications_unread ON notifications(read_at)`,
];

export async function ensureNotificationTables(db) {
  for (const sql of NOTIFICATION_DDL) await db.prepare(sql).run();
}

function safeJson(text) {
  try { return JSON.parse(text || "{}"); } catch (_) { return {}; }
}

export async function upsertNotification(db, n) {
  if (!db || !n || !n.dedup_key || !n.type || !n.title) {
    return { stored: false, reason: "dedup_key, type and title are required" };
  }
  const id = String(n.id || crypto.randomUUID());
  const res = await db.prepare(
    "INSERT OR IGNORE INTO notifications (id, dedup_key, type, severity, source, title, detail, ref, link, action_required, created_at, read_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,NULL)"
  ).bind(
    id,
    String(n.dedup_key).slice(0, 300),
    String(n.type).slice(0, 80),
    String(n.severity || "info").slice(0, 20),
    String(n.source || "hub").slice(0, 80),
    String(n.title).slice(0, 300),
    String(n.detail || "").slice(0, 1000),
    String(n.ref || "").slice(0, 200),
    String(n.link || "").slice(0, 300),
    n.action_required ? 1 : 0,
    Number(n.created_at) || nowSec(),
  ).run();
  return { stored: (res.meta && (res.meta.changes ?? 0)) > 0, id };
}

const FAILED_JOB_STATES = ["failed", "dispatch_failed", "failure", "timed_out", "error"];
const PENDING_STATES = ["awaiting_approval", "quality_review", "blocked"];

/**
 * Derive notifications from persisted rows. Idempotent: re-running it creates
 * nothing new for records already represented.
 */
export async function syncNotifications(db) {
  await ensureNotificationTables(db);
  const created = { jobs: 0, productions: 0, connections: 0, ai: 0, safety: 0 };
  const errors = [];

  try {
    const rows = await db.prepare(
      "SELECT job_id, service, kind, status, detail, url, updated_at FROM jobs WHERE status IN ('failed','dispatch_failed','failure','timed_out','error') ORDER BY updated_at DESC LIMIT 40"
    ).all();
    for (const row of rows.results || []) {
      const r = await upsertNotification(db, {
        dedup_key: `job:${row.job_id}:${row.status}`,
        type: "job.failed",
        severity: "error",
        source: row.service || "hub",
        title: `Job failed: ${row.kind || "job"} (${row.service || "hub"})`,
        detail: String(row.detail || "").slice(0, 500),
        ref: row.job_id,
        link: "/dashboard#jobs",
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
      const r = await upsertNotification(db, {
        dedup_key: `production:${row.job_id}:${row.status}`,
        type: pending ? "production.awaiting_approval" : "production.failed",
        severity: pending ? "warning" : "error",
        source: row.studio || "studio",
        title: pending
          ? `${row.studio || "Studio"} episode needs review: ${row.topic || row.job_id}`
          : `${row.studio || "Studio"} production failed: ${row.topic || row.job_id}`,
        detail: String(row.detail || "").slice(0, 500),
        ref: row.job_id,
        link: "/dashboard#jobs",
        action_required: true,
        created_at: Number(row.updated_at) || nowSec(),
      });
      if (r.stored) created.productions += 1;
    }
  } catch (e) { errors.push("productions: " + String(e).slice(0, 120)); }

  try {
    const rows = await db.prepare(
      "SELECT provider, status, last_error, updated_at FROM connections WHERE status IN ('error','failed','expired','invalid') ORDER BY updated_at DESC LIMIT 20"
    ).all();
    for (const row of rows.results || []) {
      const r = await upsertNotification(db, {
        dedup_key: `connection:${row.provider}:${row.status}`,
        type: "connection.unhealthy",
        severity: "error",
        source: row.provider || "connection",
        title: `Connection needs attention: ${row.provider}`,
        detail: String(row.last_error || row.status || "").slice(0, 500),
        ref: row.provider,
        link: "/dashboard#connections",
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
      const r = await upsertNotification(db, {
        dedup_key: `ai:${row.provider}:${row.checked_at}`,
        type: "provider.unhealthy",
        severity: "warning",
        source: row.provider || "ai",
        title: `AI provider degraded: ${row.provider}`,
        detail: String(row.last_error || row.status || "").slice(0, 500),
        ref: row.provider,
        link: "/dashboard#overview",
        action_required: false,
        created_at: Number(row.checked_at) || nowSec(),
      });
      if (r.stored) created.ai += 1;
    }
  } catch (e) { errors.push("ai: " + String(e).slice(0, 120)); }

  try {
    const row = await db.prepare("SELECT v FROM kv WHERE k = 'global_stop'").first();
    if (row && (row.v === "true" || row.v === "1")) {
      const r = await upsertNotification(db, {
        dedup_key: "safety:global_stop",
        type: "safety.global_stop",
        severity: "error",
        source: "safety",
        title: "Global emergency stop is engaged",
        detail: "New dispatches are blocked. Resume manual controls when the condition is cleared.",
        link: "/dashboard#settings",
        action_required: true,
        created_at: nowSec(),
      });
      if (r.stored) created.safety += 1;
    }
  } catch (e) { errors.push("safety: " + String(e).slice(0, 120)); }

  return { created, errors };
}

export function publicNotification(row) {
  return {
    id: row.id,
    type: row.type,
    severity: row.severity,
    source: row.source,
    title: row.title,
    detail: row.detail || "",
    ref: row.ref || "",
    link: row.link || "",
    action_required: row.action_required === 1 || row.action_required === true,
    created_at: row.created_at,
    read: row.read_at != null,
    read_at: row.read_at || null,
  };
}

export async function listNotifications(db, { unreadOnly = false, limit = 50 } = {}) {
  await ensureNotificationTables(db);
  const capped = Math.max(1, Math.min(200, Number(limit) || 50));
  const sql = unreadOnly
    ? "SELECT * FROM notifications WHERE read_at IS NULL ORDER BY created_at DESC, rowid DESC LIMIT ?"
    : "SELECT * FROM notifications ORDER BY created_at DESC, rowid DESC LIMIT ?";
  const rows = await db.prepare(sql).bind(capped).all();
  const unread = await db.prepare("SELECT COUNT(*) AS n FROM notifications WHERE read_at IS NULL").first();
  return {
    notifications: (rows.results || []).map(publicNotification),
    unread: Number((unread && unread.n) || 0),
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
