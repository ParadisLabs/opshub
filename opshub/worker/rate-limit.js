/**
 * Durable rate limiting for write paths.
 *
 * A per-isolate Map forgets everything on the next cold start, so these limits
 * are counted in D1 with a fixed window per key. One statement does the
 * increment, so two concurrent requests cannot both read a stale count.
 *
 * The limiter is deliberately fail-open with a visible `durable:false`: a
 * rate-limit bookkeeping error must not take a signed integration offline. The
 * caller decides whether that degradation is acceptable and reports it.
 */

export const DEFAULT_WINDOW_S = 60;

export function rateLimitKey(scope, ...parts) {
  return [scope, ...parts]
    .map((part) => String(part == null ? "" : part).trim().toLowerCase().slice(0, 120) || "-")
    .join(":");
}

/**
 * Count one hit for a key.
 * @returns {Promise<{allowed:boolean,durable:boolean,used:number,limit:number,remaining:number,retry_after_s:number,error?:string}>}
 */
export async function takeLimit(db, { key, limit, windowS = DEFAULT_WINDOW_S, nowS } = {}) {
  const max = Math.max(1, Number(limit) || 1);
  const width = Math.max(1, Number(windowS) || DEFAULT_WINDOW_S);
  if (!db || !key) {
    return { allowed: true, durable: false, used: 0, limit: max, remaining: max, retry_after_s: 0 };
  }
  const now = Number(nowS) || Math.floor(Date.now() / 1000);
  const windowStart = now - (now % width);
  try {
    await db
      .prepare(
        "CREATE TABLE IF NOT EXISTS rate_limits (key TEXT NOT NULL, window_start INTEGER NOT NULL, count INTEGER NOT NULL DEFAULT 0, PRIMARY KEY (key, window_start))",
      )
      .run();
    await db
      .prepare(
        "INSERT INTO rate_limits (key, window_start, count) VALUES (?,?,1) ON CONFLICT(key, window_start) DO UPDATE SET count = count + 1",
      )
      .bind(key, windowStart)
      .run();
    const row = await db
      .prepare("SELECT count FROM rate_limits WHERE key = ? AND window_start = ?")
      .bind(key, windowStart)
      .first();
    const used = Math.max(0, Number(row && row.count) || 0);
    // Opportunistic retention: one window of history is all this table needs.
    if (Math.random() < 0.02) {
      try {
        await db.prepare("DELETE FROM rate_limits WHERE window_start < ?").bind(now - width * 2).run();
      } catch (e) { /* retention is best-effort */ }
    }
    return {
      allowed: used <= max,
      durable: true,
      used,
      limit: max,
      remaining: Math.max(0, max - used),
      retry_after_s: Math.max(1, windowStart + width - now),
    };
  } catch (e) {
    return {
      allowed: true,
      durable: false,
      used: 0,
      limit: max,
      remaining: max,
      retry_after_s: 0,
      error: String((e && e.message) || e).slice(0, 160),
    };
  }
}

/** JSON body for a refused request, with standard Retry-After semantics. */
export function rateLimitBody(result, scope) {
  return {
    error: "rate limit exceeded for " + String(scope || "this route"),
    limit: result.limit,
    retry_after_s: result.retry_after_s,
  };
}
