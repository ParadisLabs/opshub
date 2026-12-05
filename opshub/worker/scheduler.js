/**
 * OpsHub scheduler.
 *
 * Persists operator schedules in D1 and decides, in the operator's timezone,
 * when each one is next due. Nothing here starts work on page load: schedules
 * are only claimed by the signed cron sweep (or an explicit operator "run now").
 *
 * Guarantees:
 *  - recurrence is computed on the local wall clock (Europe/Nicosia by default),
 *    so a daily 08:00 stays 08:00 across a DST change;
 *  - every occurrence is claimed through a UNIQUE idempotency key, so a repeated
 *    or overlapping sweep cannot dispatch the same occurrence twice;
 *  - a slot missed by more than MISS_GRACE_S is recorded as missed, never
 *    silently fired hours late;
 *  - the sweep advances next_run_at even when a run is blocked or fails, so a
 *    blocked project cannot wedge the scheduler in a retry loop.
 */

export const SCHEDULE_TZ_DEFAULT = "Europe/Nicosia";
export const MISS_GRACE_S = 15 * 60;
export const RUN_RETENTION_S = 90 * 24 * 3600;
export const SCHEDULE_ACTIONS = ["studio_production", "icc_run", "project_dispatch"];
export const RECURRENCES = ["once", "daily", "weekdays", "weekly"];
const TIME_RE = /^([01]\d|2[0-3]):([0-5]\d)$/;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const MAX_NAME = 80;
const MAX_TOPIC = 300;
const MAX_PAYLOAD = 2048;

export const nowSec = () => Math.floor(Date.now() / 1000);

/** Local wall-clock parts for an instant in a zone. */
export function zonedParts(epochSec, tz) {
  const d = new Date(Number(epochSec) * 1000);
  const p = new Intl.DateTimeFormat("en-GB", {
    timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit",
    hour: "2-digit", minute: "2-digit", hourCycle: "h23",
  }).formatToParts(d).reduce((a, x) => ((a[x.type] = x.value), a), {});
  return {
    y: Number(p.year), mo: Number(p.month), d: Number(p.day),
    h: Number(p.hour) % 24, mi: Number(p.minute),
  };
}

/**
 * Convert a local wall-clock time in tz to an epoch second.
 * The offset is resolved by iteration; a time that does not exist because of a
 * spring-forward gap is moved to the first real instant after the gap, and an
 * ambiguous fall-back time resolves to the first of the two instants.
 */
export function localToEpoch(y, mo, d, h, mi, tz) {
  const want = Date.UTC(y, mo - 1, d, h, mi, 0);
  let guess = want;
  for (let i = 0; i < 4; i++) {
    const p = zonedParts(Math.floor(guess / 1000), tz);
    const got = Date.UTC(p.y, p.mo - 1, p.d, p.h, p.mi, 0);
    const diff = want - got;
    if (diff === 0) return Math.floor(guess / 1000);
    guess += diff;
  }
  // Spring-forward gap: no instant has this wall clock. Walk forward to the
  // first instant whose local time is at or after the requested time.
  let cursor = Math.floor(guess / 1000) + 3600;
  for (let i = 0; i < 6; i++) {
    const p = zonedParts(cursor, tz);
    if (p.h * 60 + p.mi >= h * 60 + mi) return cursor;
    cursor += 3600;
  }
  return Math.floor(guess / 1000);
}

function isoWeekday(parts) {
  const js = new Date(Date.UTC(parts.y, parts.mo - 1, parts.d)).getUTCDay();
  return js === 0 ? 7 : js;
}

function addLocalDays(epochSec, tz, days) {
  const p = zonedParts(epochSec, tz);
  const utc = new Date(Date.UTC(p.y, p.mo - 1, p.d + days, p.h, p.mi, 0));
  return {
    y: utc.getUTCFullYear(), mo: utc.getUTCMonth() + 1, d: utc.getUTCDate(),
  };
}

function weekdaySet(schedule) {
  if (schedule.recurrence === "daily" || schedule.recurrence === "once") return null;
  if (schedule.recurrence === "weekdays") return new Set([1, 2, 3, 4, 5]);
  const raw = String(schedule.weekdays || "")
    .split(",").map((s) => Number(s.trim())).filter((n) => n >= 1 && n <= 7);
  return raw.length ? new Set(raw) : new Set([1, 2, 3, 4, 5]);
}

/** Next instant at or after fromSec that the schedule should run, or null. */
export function nextRunAt(schedule, fromSec) {
  const tz = schedule.timezone || SCHEDULE_TZ_DEFAULT;
  const m = TIME_RE.exec(String(schedule.local_time || ""));
  if (!m) return null;
  const h = Number(m[1]);
  const mi = Number(m[2]);
  if (schedule.recurrence === "once") {
    const dm = DATE_RE.exec(String(schedule.run_date || ""));
    if (!dm) return null;
    const [y, mo, d] = dm[0].split("-").map(Number);
    const at = localToEpoch(y, mo, d, h, mi, tz);
    return at > fromSec ? at : null;
  }
  const allowed = weekdaySet(schedule);
  for (let i = 0; i <= 14; i++) {
    const day = addLocalDays(fromSec, tz, i);
    if (allowed && !allowed.has(isoWeekday(day))) continue;
    const at = localToEpoch(day.y, day.mo, day.d, h, mi, tz);
    if (at > fromSec) return at;
  }
  return null;
}

export function scheduleSummary(schedule) {
  const tz = schedule.timezone || SCHEDULE_TZ_DEFAULT;
  const when = schedule.recurrence === "once"
    ? `${schedule.run_date} ${schedule.local_time}`
    : schedule.recurrence === "daily"
      ? `daily at ${schedule.local_time}`
      : schedule.recurrence === "weekdays"
        ? `weekdays at ${schedule.local_time}`
        : `weekly at ${schedule.local_time}`;
  return `${when} ${tz}`;
}

export async function ensureScheduleTables(db) {
  await db.prepare(
    "CREATE TABLE IF NOT EXISTS schedules (" +
      "id TEXT PRIMARY KEY, name TEXT NOT NULL, project TEXT NOT NULL, action TEXT NOT NULL, " +
      "payload TEXT NOT NULL DEFAULT '{}', timezone TEXT NOT NULL DEFAULT 'Europe/Nicosia', " +
      "local_time TEXT NOT NULL, recurrence TEXT NOT NULL, weekdays TEXT, run_date TEXT, " +
      "paused INTEGER NOT NULL DEFAULT 0, next_run_at INTEGER, last_run_at INTEGER, " +
      "last_status TEXT, last_detail TEXT, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL)"
  ).run();
  await db.prepare(
    "CREATE TABLE IF NOT EXISTS schedule_runs (" +
      "id INTEGER PRIMARY KEY AUTOINCREMENT, schedule_id TEXT NOT NULL, scheduled_for INTEGER NOT NULL, " +
      "status TEXT NOT NULL, detail TEXT, job_id TEXT, idempotency_key TEXT NOT NULL UNIQUE, " +
      "created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL)"
  ).run();
  await db.prepare("CREATE INDEX IF NOT EXISTS idx_schedules_due ON schedules(paused, next_run_at)").run();
  await db.prepare("CREATE INDEX IF NOT EXISTS idx_schedule_runs_schedule ON schedule_runs(schedule_id, scheduled_for)").run();
}

function tzValid(tz) {
  try {
    new Intl.DateTimeFormat("en-GB", { timeZone: tz });
    return true;
  } catch (e) {
    return false;
  }
}

/**
 * Validate an operator-supplied schedule. The project/action pair is restricted
 * to actions that are actually implemented, so a schedule can never record an
 * intent the hub cannot honestly execute.
 */
export function validateSchedule(input, projects) {
  const body = input && typeof input === "object" ? input : {};
  const name = String(body.name || "").trim().slice(0, MAX_NAME);
  if (!name) return { ok: false, error: "A schedule name is required" };
  const project = String(body.project || "").trim();
  if (!projects || !Object.prototype.hasOwnProperty.call(projects, project)) {
    return { ok: false, error: "Unknown project" };
  }
  const spec = projects[project];
  const action = String(body.action || "").trim();
  if (!spec.actions.includes(action)) {
    return { ok: false, error: "Project " + project + " supports: " + spec.actions.join(", ") };
  }
  const tz = String(body.timezone || SCHEDULE_TZ_DEFAULT).trim();
  if (!tzValid(tz)) return { ok: false, error: "Unknown timezone" };
  const localTime = String(body.local_time || "").trim();
  if (!TIME_RE.test(localTime)) return { ok: false, error: "Time must be HH:MM (24-hour)" };
  const recurrence = String(body.recurrence || "daily").trim();
  if (!RECURRENCES.includes(recurrence)) return { ok: false, error: "Unknown recurrence" };
  let weekdays = null;
  let runDate = null;
  if (recurrence === "weekly") {
    const days = (Array.isArray(body.weekdays) ? body.weekdays : String(body.weekdays || "").split(","))
      .map((v) => Number(String(v).trim()))
      .filter((n) => Number.isInteger(n) && n >= 1 && n <= 7);
    if (!days.length) return { ok: false, error: "Choose at least one weekday (1=Mon … 7=Sun)" };
    weekdays = [...new Set(days)].sort((a, b) => a - b).join(",");
  }
  if (recurrence === "once") {
    runDate = String(body.run_date || "").trim();
    if (!DATE_RE.test(runDate)) return { ok: false, error: "A one-time schedule needs run_date YYYY-MM-DD" };
    const [y, mo, d] = runDate.split("-").map(Number);
    if (!Number.isInteger(y) || !Number.isInteger(mo) || !Number.isInteger(d)) {
      return { ok: false, error: "Invalid run date" };
    }
  }
  const payload = body.payload && typeof body.payload === "object" ? body.payload : {};
  const payloadJson = JSON.stringify(payload);
  if (payloadJson.length > MAX_PAYLOAD) return { ok: false, error: "Schedule payload is too large" };
  const topic = String(payload.topic || "").trim().slice(0, MAX_TOPIC);
  if (action === "studio_production" && !topic) {
    return { ok: false, error: "A studio production schedule needs a topic" };
  }
  const cleanPayload = action === "studio_production"
    ? { topic, intent: String(payload.intent || "test_render").slice(0, 40) }
    : {};
  const draft = {
    name, project, action,
    payload: JSON.stringify(cleanPayload),
    timezone: tz, local_time: localTime, recurrence,
    weekdays, run_date: runDate,
  };
  const next = nextRunAt(draft, nowSec());
  if (next === null) return { ok: false, error: "That schedule has no future occurrence" };
  return { ok: true, value: { ...draft, next_run_at: next } };
}

function newId() {
  return "sch_" + Date.now().toString(36) + "_" + Math.random().toString(36).slice(2, 8);
}

function parseRow(row) {
  if (!row) return null;
  let payload = {};
  try { payload = JSON.parse(row.payload || "{}"); } catch (e) { payload = {}; }
  return {
    id: row.id, name: row.name, project: row.project, action: row.action, payload,
    timezone: row.timezone, local_time: row.local_time, recurrence: row.recurrence,
    weekdays: row.weekdays || null, run_date: row.run_date || null,
    paused: Number(row.paused) === 1, next_run_at: row.next_run_at == null ? null : Number(row.next_run_at),
    last_run_at: row.last_run_at == null ? null : Number(row.last_run_at),
    last_status: row.last_status || null, last_detail: row.last_detail || null,
    created_at: Number(row.created_at), updated_at: Number(row.updated_at),
    summary: scheduleSummary(row),
  };
}

export async function getSchedule(db, id) {
  const row = await db.prepare("SELECT * FROM schedules WHERE id = ?").bind(String(id)).first();
  return parseRow(row);
}

export async function createSchedule(db, draft, now = nowSec(), createdBy = "operator") {
  const id = newId();
  const payload = typeof draft.payload === "string" ? draft.payload : JSON.stringify(draft.payload || {});
  await db.prepare(
    "INSERT INTO schedules (id, name, project, action, payload, timezone, local_time, recurrence, weekdays, run_date, paused, next_run_at, created_at, updated_at) " +
      "VALUES (?,?,?,?,?,?,?,?,?,?,0,?,?,?)"
  ).bind(
    id, draft.name, draft.project, draft.action, payload, draft.timezone || SCHEDULE_TZ_DEFAULT,
    draft.local_time, draft.recurrence, draft.weekdays || null, draft.run_date || null,
    draft.next_run_at, now, now
  ).run();
  await db.prepare(
    "INSERT INTO schedule_runs (schedule_id, scheduled_for, status, detail, idempotency_key, created_at, updated_at) " +
      "VALUES (?,?,?,?,?,?,?)"
  ).bind(id, now, "created", "Schedule created by " + String(createdBy).slice(0, 80), id + ":created:" + now, now, now).run();
  return getSchedule(db, id);
}

export async function listSchedules(db) {
  const rows = await db.prepare("SELECT * FROM schedules ORDER BY (next_run_at IS NULL), next_run_at ASC, created_at DESC LIMIT 200").all();
  const runs = await db.prepare(
    "SELECT id, schedule_id, scheduled_for, status, detail, job_id, created_at FROM schedule_runs ORDER BY id DESC LIMIT 400"
  ).all();
  const byId = new Map();
  for (const r of runs.results || []) {
    if (!byId.has(r.schedule_id)) byId.set(r.schedule_id, []);
    byId.get(r.schedule_id).push(r);
  }
  const schedules = (rows.results || []).map((row) => {
    const s = parseRow(row);
    s.runs = (byId.get(s.id) || []).slice(0, 8);
    return s;
  });
  const active = schedules.filter((s) => !s.paused);
  return {
    generated_at: nowSec(),
    timezone_default: SCHEDULE_TZ_DEFAULT,
    summary: {
      total: schedules.length,
      active: active.length,
      paused: schedules.length - active.length,
      failing: schedules.filter((s) => s.last_status === "failed").length,
      next_at: active.reduce((min, s) => (s.next_run_at && (min === null || s.next_run_at < min) ? s.next_run_at : min), null),
    },
    schedules,
  };
}

export async function updateSchedule(db, id, patch, now = nowSec()) {
  const current = await getSchedule(db, id);
  if (!current) return { ok: false, status: 404, error: "Schedule not found" };
  if (patch && patch.op === "pause") {
    await db.prepare("UPDATE schedules SET paused = 1, updated_at = ? WHERE id = ?").bind(now, id).run();
    return { ok: true, schedule: await getSchedule(db, id) };
  }
  if (patch && patch.op === "resume") {
    const next = nextRunAt(current, now);
    if (next === null) return { ok: false, status: 409, error: "This one-time schedule has no future occurrence; create a new one" };
    await db.prepare("UPDATE schedules SET paused = 0, next_run_at = ?, updated_at = ? WHERE id = ?").bind(next, now, id).run();
    return { ok: true, schedule: await getSchedule(db, id) };
  }
  return { ok: false, status: 400, error: "Unsupported schedule operation" };
}

export async function deleteSchedule(db, id) {
  const current = await getSchedule(db, id);
  if (!current) return { ok: false, status: 404, error: "Schedule not found" };
  await db.prepare("DELETE FROM schedules WHERE id = ?").bind(id).run();
  return { ok: true, deleted: id };
}

/**
 * Claim and execute every schedule that is due now.
 *
 * `execute(schedule, occurrence)` must return {ok, job_id?, detail?} and is
 * responsible for the real dispatch. `blocked(schedule)` returns a reason when
 * the global stop or a project intent forbids new dispatches.
 */
export async function runDue(db, now, hooks) {
  const result = { due: 0, ran: 0, completed: 0, failed: 0, blocked: 0, missed: 0, details: [] };
  const rows = await db.prepare(
    "SELECT * FROM schedules WHERE paused = 0 AND next_run_at IS NOT NULL AND next_run_at <= ? ORDER BY next_run_at ASC LIMIT 20"
  ).bind(now).all();
  for (const row of rows.results || []) {
    const schedule = parseRow(row);
    const scheduledFor = schedule.next_run_at;
    result.due += 1;
    const key = schedule.id + ":" + scheduledFor;
    const claim = await db.prepare(
      "INSERT OR IGNORE INTO schedule_runs (schedule_id, scheduled_for, status, idempotency_key, created_at, updated_at) VALUES (?,?,?,?,?,?)"
    ).bind(schedule.id, scheduledFor, "claimed", key, now, now).run();
    const claimed = Number((claim.meta && claim.meta.changes) || 0) > 0;
    if (!claimed) continue; // another sweep already handled this occurrence
    // Resolve the row id by its unique key rather than relying on a driver
    // specific last_row_id, so the status update is never skipped.
    const runRow = await db.prepare("SELECT id FROM schedule_runs WHERE idempotency_key = ?").bind(key).first();
    const runId = runRow ? runRow.id : null;

    let status = "failed";
    let detail = "";
    let jobId = null;
    const late = now - scheduledFor;
    if (late > MISS_GRACE_S) {
      status = "missed";
      detail = "The scheduler did not run within " + Math.round(MISS_GRACE_S / 60) + " minutes; the occurrence was not dispatched late.";
      result.missed += 1;
    } else {
      let reason = null;
      try {
        reason = hooks && hooks.blocked ? await hooks.blocked(schedule) : null;
      } catch (e) {
        reason = "blocked check failed: " + String((e && e.message) || e).slice(0, 120);
      }
      if (reason) {
        status = "blocked";
        detail = String(reason).slice(0, 500);
        result.blocked += 1;
      } else {
        let out;
        try {
          out = await hooks.execute(schedule, { scheduled_for: scheduledFor, run_id: runId });
        } catch (e) {
          out = { ok: false, detail: String((e && e.message) || e).slice(0, 500) };
        }
        if (out && out.ok) {
          status = "completed";
          jobId = out.job_id || null;
          detail = String(out.detail || "Dispatched").slice(0, 500);
          result.completed += 1;
        } else {
          status = "failed";
          detail = String((out && out.detail) || "Dispatch failed").slice(0, 500);
          result.failed += 1;
        }
        result.ran += 1;
      }
    }

    if (runId) {
      await db.prepare("UPDATE schedule_runs SET status = ?, detail = ?, job_id = ?, updated_at = ? WHERE id = ?")
        .bind(status, detail, jobId, now, runId).run();
    }
    let next = null;
    if (schedule.recurrence !== "once") {
      next = nextRunAt(schedule, Math.max(now, scheduledFor));
    }
    await db.prepare(
      "UPDATE schedules SET next_run_at = ?, last_run_at = ?, last_status = ?, last_detail = ?, updated_at = ? WHERE id = ?"
    ).bind(next, status === "missed" ? null : now, status, detail, now, schedule.id).run();
    result.details.push({ id: schedule.id, status, detail, job_id: jobId });
  }
  try {
    await db.prepare("DELETE FROM schedule_runs WHERE created_at < ?").bind(now - RUN_RETENTION_S).run();
  } catch (e) { /* pruning is best-effort */ }
  return result;
}

/** Explicit operator "run now": executes immediately, independent of next_run_at. */
export async function runNow(db, id, hooks, now = nowSec()) {
  const schedule = await getSchedule(db, id);
  if (!schedule) return { ok: false, status: 404, error: "Schedule not found" };
  if (schedule.paused) return { ok: false, status: 409, error: "Resume the schedule before running it" };
  const reason = hooks && hooks.blocked ? await hooks.blocked(schedule) : null;
  if (reason) return { ok: false, status: 423, error: String(reason) };
  const key = id + ":manual:" + now;
  const claim = await db.prepare(
    "INSERT OR IGNORE INTO schedule_runs (schedule_id, scheduled_for, status, idempotency_key, created_at, updated_at) VALUES (?,?,?,?,?,?)"
  ).bind(id, now, "manual", key, now, now).run();
  const runRow = await db.prepare("SELECT id FROM schedule_runs WHERE idempotency_key = ?").bind(key).first();
  const runId = runRow ? runRow.id : null;
  let out;
  try {
    out = await hooks.execute(schedule, { scheduled_for: now, run_id: runId, manual: true });
  } catch (e) {
    out = { ok: false, detail: String((e && e.message) || e).slice(0, 500) };
  }
  const status = out && out.ok ? "completed" : "failed";
  const detail = String((out && out.detail) || (out && out.ok ? "Dispatched" : "Dispatch failed")).slice(0, 500);
  if (runId) {
    await db.prepare("UPDATE schedule_runs SET status = ?, detail = ?, job_id = ?, updated_at = ? WHERE id = ?")
      .bind(status, detail, (out && out.job_id) || null, now, runId).run();
  }
  await db.prepare("UPDATE schedules SET last_run_at = ?, last_status = ?, last_detail = ?, updated_at = ? WHERE id = ?")
    .bind(now, status, detail, now, id).run();
  return {
    ok: Boolean(out && out.ok), status: out && out.ok ? 202 : 502,
    job_id: (out && out.job_id) || null, detail, error: out && out.ok ? undefined : detail,
  };
}
