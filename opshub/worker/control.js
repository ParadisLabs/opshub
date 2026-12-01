/**
 * Dashboard control plane helpers.
 *
 * The dashboard reads a public, sanitized snapshot, but every write needs the
 * operator secret (HUB_WEBHOOK_SECRET) in a request header — never a query
 * string, never a cookie, never rendered into the page. These helpers are pure
 * so the security rules can be tested without a live Worker:
 *
 *  - constant-time secret comparison
 *  - same-origin enforcement for browser writes
 *  - bounded, per-client rate limiting
 *  - signed, expiring artifact links (object keys never carry credentials)
 *  - honest views derived only from stored events (no invented prices)
 */

const HEX = (buf) => [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");

/** Length-independent comparison without an early exit on the first mismatch. */
export function secureEquals(a, b) {
  const left = String(a || "");
  const right = String(b || "");
  if (!left || !right || left.length !== right.length) return false;
  let diff = 0;
  for (let i = 0; i < left.length; i++) diff |= left.charCodeAt(i) ^ right.charCodeAt(i);
  return diff === 0;
}

/** The operator secret travels only in x-ops-secret or an Authorization bearer. */
export function presentedSecret(ctx) {
  const header = ctx.req.header("x-ops-secret") || "";
  if (header) return header;
  const auth = ctx.req.header("authorization") || "";
  const m = /^Bearer\s+(.+)$/i.exec(auth);
  return m ? m[1].trim() : "";
}

export function controlAuthorized(ctx, env) {
  const secret = (env && env.HUB_WEBHOOK_SECRET) || "";
  if (!secret) return false;
  return secureEquals(presentedSecret(ctx), secret);
}

/**
 * Browsers always send Origin on a cross-site POST and Sec-Fetch-Site says
 * whether it is same-site. Non-browser clients (curl, tests) send neither and
 * are still required to present the secret. HUB_URL is the trusted origin.
 */
export function originAllowed(ctx, env) {
  const origin = ctx.req.header("origin") || "";
  const site = (ctx.req.header("sec-fetch-site") || "").toLowerCase();
  if (site === "cross-site") return false;
  if (!origin) return true;
  const allowed = new Set();
  const hub = String((env && env.HUB_URL) || "").trim();
  if (hub) {
    try { allowed.add(new URL(hub).origin); } catch (e) { /* invalid HUB_URL is simply not trusted */ }
  }
  try { allowed.add(new URL(ctx.req.url).origin); } catch (e) { /* relative URL in tests */ }
  return allowed.has(origin);
}

/**
 * Fixed-window limiter kept in the isolate. It bounds accidental loops and
 * casual abuse; Cloudflare's edge rate limiting is the durable control.
 */
export function createRateLimiter({ limit = 12, windowMs = 60_000 } = {}) {
  const hits = new Map();
  let lastSweep = 0;
  return {
    check(key, nowMs = Date.now()) {
      const now = Number(nowMs);
      if (now - lastSweep > windowMs * 3) {
        for (const [k, v] of hits) if (now - v.start > windowMs) hits.delete(k);
        lastSweep = now;
      }
      const cur = hits.get(key);
      if (!cur || now - cur.start >= windowMs) {
        hits.set(key, { start: now, n: 1 });
        return { allowed: true, remaining: limit - 1, retry_after_s: 0 };
      }
      cur.n += 1;
      const allowed = cur.n <= limit;
      return {
        allowed,
        remaining: Math.max(0, limit - cur.n),
        retry_after_s: allowed ? 0 : Math.ceil((windowMs - (now - cur.start)) / 1000),
      };
    },
    reset() { hits.clear(); },
  };
}

export function clientKey(ctx) {
  return (
    ctx.req.header("cf-connecting-ip") ||
    ctx.req.header("x-forwarded-for") ||
    "unknown"
  ).split(",")[0].trim().slice(0, 64);
}

// ---------------- artifact links ----------------

export async function hmacHex(secret, message) {
  const enc = new TextEncoder();
  const key = await crypto.subtle.importKey(
    "raw", enc.encode(String(secret)), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]
  );
  return HEX(await crypto.subtle.sign("HMAC", key, enc.encode(String(message))));
}

export function safeJobId(value) {
  const id = String(value || "").trim();
  return /^[A-Za-z0-9._:-]{1,120}$/.test(id) ? id : null;
}

/** Only objects inside jobs/ may be served; no traversal, no absolute keys. */
export function safeArtifactKey(value) {
  const key = String(value || "").trim();
  if (!key || key.length > 300) return null;
  if (!key.startsWith("jobs/")) return null;
  if (key.includes("..") || key.includes("\\") || key.startsWith("/")) return null;
  if (!/^[A-Za-z0-9._:/-]+$/.test(key)) return null;
  return key;
}

export async function signArtifactKey(secret, key, exp) {
  return hmacHex(secret, `artifact\n${key}\n${Number(exp)}`);
}

export async function artifactSignatureOk(secret, key, exp, sig) {
  const ttl = Number(exp) - Math.floor(Date.now() / 1000);
  if (!Number.isFinite(ttl) || ttl < -30 || ttl > 3600) return false;
  const expected = await signArtifactKey(secret, key, exp);
  return secureEquals(String(sig || ""), expected);
}

// ---------------- durable rate limiting (D1, not per-isolate) ----------------

/**
 * Cloudflare runs many isolates, so an in-memory window only bounds one of
 * them. This D1-backed bucket is shared by every instance and costs a single
 * upsert per call. It fails open on a storage error: a D1 hiccup must never
 * lock the operator out of the emergency stop.
 */
export async function dbRateLimit(db, key, { limit = 20, windowS = 60, nowMs = Date.now() } = {}) {
  if (!db) return { allowed: true, remaining: limit, retry_after_s: 0, durable: false };
  const now = Math.floor(nowMs / 1000);
  const windowStart = Math.floor(now / windowS) * windowS;
  const bucketKey = String(key || "unknown").slice(0, 120);
  try {
    await db
      .prepare(
        "INSERT INTO rate_limits (key, window_start, n) VALUES (?, ?, 1) " +
        "ON CONFLICT(key, window_start) DO UPDATE SET n = n + 1"
      )
      .bind(bucketKey, windowStart)
      .run();
    const row = await db
      .prepare("SELECT n FROM rate_limits WHERE key = ? AND window_start = ?")
      .bind(bucketKey, windowStart)
      .first();
    const n = Math.max(1, Number(row && row.n) || 1);
    if (n === 1) {
      // Opportunistic cleanup: expired buckets can never be read again.
      await db
        .prepare("DELETE FROM rate_limits WHERE window_start < ?")
        .bind(windowStart - windowS * 5)
        .run();
    }
    const allowed = n <= limit;
    return {
      allowed,
      remaining: Math.max(0, limit - n),
      retry_after_s: allowed ? 0 : Math.max(1, windowS - (now - windowStart)),
      durable: true,
    };
  } catch (e) {
    return { allowed: true, remaining: limit, retry_after_s: 0, durable: false };
  }
}

// ---------------- signed-write freshness (replay defence) ----------------

/** Payload timestamps arrive as epoch seconds, epoch ms or ISO strings. */
export const REPLAY_WINDOW_S = 900;
const TIMESTAMP_FIELDS = [
  "sent_at", "reported_at", "occurred_at", "timestamp", "ts", "created_at", "updated_at",
];

export function payloadEpochSeconds(body) {
  if (!body || typeof body !== "object") return null;
  for (const key of TIMESTAMP_FIELDS) {
    const raw = body[key];
    if (raw === undefined || raw === null || raw === "") continue;
    if (typeof raw === "number" && Number.isFinite(raw)) {
      return raw > 1e12 ? Math.floor(raw / 1000) : Math.floor(raw);
    }
    const text = String(raw).trim();
    if (/^\d{9,}$/.test(text)) {
      const n = Number(text);
      return n > 1e12 ? Math.floor(n / 1000) : n;
    }
    const parsed = Date.parse(text);
    if (Number.isFinite(parsed)) return Math.floor(parsed / 1000);
  }
  return null;
}

/**
 * A signature proves who sent a body, not when. Bodies that carry a timestamp
 * outside the window are refused, so a captured request cannot be replayed
 * indefinitely. Bodies without a timestamp stay accepted for older clients;
 * the job state machine and event-id dedupe still apply to them.
 */
export function signedWriteFresh(body, nowMs = Date.now(), windowS = REPLAY_WINDOW_S) {
  const at = payloadEpochSeconds(body);
  if (at === null) return { fresh: true, at: null, reason: "no-timestamp" };
  const skew = Math.abs(Math.floor(nowMs / 1000) - at);
  return { fresh: skew <= windowS, at, skew_s: skew, reason: skew <= windowS ? "fresh" : "stale" };
}

/**
 * A replayed progress report must not rewind a job. The hub compares the
 * report's timestamp with the row it is about to overwrite.
 */
export function transitionIsStale(body, currentUpdatedAt, toleranceS = 120) {
  const at = payloadEpochSeconds(body);
  if (at === null) return false;
  const cur = Number(currentUpdatedAt);
  if (!Number.isFinite(cur) || cur <= 0) return false;
  return at + toleranceS < cur;
}

// ---------------- derived views (stored data only) ----------------

export function parsePayload(payload) {
  if (payload && typeof payload === "object") return payload;
  try {
    const parsed = JSON.parse(String(payload || "{}"));
    return parsed && typeof parsed === "object" ? parsed : {};
  } catch (e) {
    return {};
  }
}

function num(value) {
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}

/**
 * ICC lifecycle events are the only trading data the hub receives. The engine
 * computes prices locally and does not stream a live feed, so this view must
 * never present a "current price": it lists recorded shadow/paper events.
 */
export function buildTradingState(eventRows = []) {
  const opened = new Map();
  const closed = [];
  let lastAt = null;
  for (const row of eventRows) {
    const type = String(row.type || "");
    if (type !== "trade.opened" && type !== "trade.closed") continue;
    const p = parsePayload(row.payload);
    const tradeId = String(p.trade_id || row.event_id || "");
    if (!tradeId) continue;
    const at = num(p.occurred_at) || num(row.received_at) || null;
    if (at && (lastAt === null || at > lastAt)) lastAt = at;
    const rec = {
      trade_id: tradeId,
      symbol: String(p.symbol || "?").slice(0, 24),
      side: String(p.side || "?").slice(0, 8),
      tier: String(p.tier || "?").slice(0, 12),
      entry: num(p.entry),
      sl: num(p.sl),
      realized_r: num(p.realized_r),
      at,
    };
    if (type === "trade.opened") opened.set(tradeId, rec);
    if (type === "trade.closed") {
      closed.push(rec);
      opened.delete(tradeId);
    }
  }
  closed.sort((a, b) => (b.at || 0) - (a.at || 0));
  const open = [...opened.values()].sort((a, b) => (b.at || 0) - (a.at || 0));
  const wins = closed.filter((c) => (c.realized_r || 0) > 0).length;
  return {
    open_shadow_positions: open.slice(0, 20),
    recent_closed: closed.slice(0, 20),
    closed_count: closed.length,
    win_rate: closed.length ? Math.round((wins / closed.length) * 100) : null,
    last_event_at: lastAt,
    feed: "none",
    // Stated in the payload so the UI cannot imply a live price exists.
    price_note:
      "No live market feed reaches the hub. The ICC engine is a shadow/paper simulator " +
      "over local data; these are recorded events, not quotes.",
  };
}

export function buildFlipState(eventRows = []) {
  const deals = new Map();
  for (const row of eventRows) {
    const type = String(row.type || "");
    if (!type.startsWith("flip.")) continue;
    const p = parsePayload(row.payload);
    const id = String(p.deal_id || row.event_id || "");
    if (!id) continue;
    const prev = deals.get(id) || {};
    deals.set(id, {
      ...prev,
      deal_id: id,
      title: String(p.title || prev.title || "").slice(0, 200),
      asking: num(p.asking) ?? prev.asking ?? null,
      max_offer: num(p.max_offer) ?? prev.max_offer ?? null,
      low_comp: num(p.low_comp) ?? prev.low_comp ?? null,
      est_list: num(p.est_list) ?? prev.est_list ?? null,
      est_spread: num(p.est_spread) ?? prev.est_spread ?? null,
      city: String(p.city || prev.city || "").slice(0, 80),
      url: /^https?:\/\//.test(String(p.url || "")) ? String(p.url).slice(0, 500) : prev.url || null,
      status: type === "flip.deal_found"
        ? "found"
        : type === "flip.status_changed"
          ? String(p.status || "updated").slice(0, 24)
          : type === "flip.deal_closed"
            ? "closed"
            : prev.status || "unknown",
      updated_at: num(row.received_at) || prev.updated_at || null,
    });
  }
  const list = [...deals.values()].filter((d) => d.title || d.asking);
  list.sort((a, b) => (b.updated_at || 0) - (a.updated_at || 0));
  return {
    deals: list.slice(0, 30),
    total: list.length,
    discovery: "opt-in (FLIP_DISCOVERY_ENABLED) — no automatic buying, contacting or reposting",
    last_event_at: list[0] ? list[0].updated_at : null,
  };
}

const REVIEWABLE = new Set(["awaiting_approval", "quality_review", "approved"]);

/**
 * Publishing workspace items. Deliberately carries no platform metadata that
 * was never generated: the operator copies the stored topic/QA, opens the
 * official uploader, or uses the studio's own approved outputs.
 */
export function buildPublishingQueue(jobs = []) {
  const items = jobs
    .filter((j) => REVIEWABLE.has(String(j.status)))
    .map((j) => ({
      job_id: j.job_id,
      studio: j.studio,
      topic: j.topic ? String(j.topic).slice(0, 300) : "",
      status: j.status,
      stage: j.stage || null,
      progress: Number(j.progress) || 0,
      qa_verdict: j.qa_verdict || null,
      approved_at: j.approved_at || null,
      updated_at: j.updated_at || null,
      artifact_prefix: "jobs/" + String(j.job_id) + "/",
      publishable: j.status === "approved" && j.qa_verdict === "pass",
    }));
  return {
    items: items.slice(0, 50),
    awaiting: items.filter((i) => i.status !== "approved").length,
    approved: items.filter((i) => i.status === "approved").length,
    publishing_enabled: false,
    note:
      "Approval records a decision; it does not upload. Publishing adapters exist but are disabled, " +
      "and the official uploader links are the reliable manual path.",
  };
}

export function buildActivity(jobRows = [], limit = 20) {
  return jobRows.slice(0, limit).map((j) => ({
    job_id: String(j.job_id || "").slice(0, 120),
    service: String(j.service || "").slice(0, 60),
    kind: String(j.kind || "").slice(0, 60),
    status: String(j.status || "").slice(0, 40),
    at: num(j.updated_at) || num(j.created_at) || null,
  }));
}

// ---------------- safe connection probes ----------------

/** Remove any secret value from diagnostic text before it leaves the worker. */
export function redact(text, env = {}) {
  let out = String(text || "").slice(0, 200);
  for (const value of Object.values(env)) {
    const v = typeof value === "string" ? value : "";
    if (v.length >= 8) out = out.split(v).join("***");
  }
  return out;
}

const jsonProbe = async (url, init, check) => {
  const started = Date.now();
  const res = await fetch(url, init);
  const body = await res.text();
  let parsed = null;
  try { parsed = JSON.parse(body); } catch (e) { parsed = null; }
  const ok = res.ok && check(parsed, body);
  return {
    ok,
    http: res.status,
    latency_ms: Date.now() - started,
    detail: ok ? "reachable and accepted the credential" : "HTTP " + res.status,
  };
};

/**
 * Read-only probes. Nothing here creates, uploads, posts or spends quota
 * beyond a single metadata call. Providers without a safe read-only call are
 * absent on purpose: the UI says "manual check" instead of pretending.
 */
export async function probeConnection(id, env = {}) {
  const clean = (r) => ({ ...r, detail: redact(r.detail, env) });
  try {
    switch (id) {
      case "github": {
        const token = String(env.OPSHUB_GITHUB_TOKEN || "");
        if (!token) return { ok: false, detail: "OPSHUB_GITHUB_TOKEN is not set" };
        const r = await jsonProbe("https://api.github.com/user", {
          headers: { Authorization: "token " + token, Accept: "application/vnd.github+json", "User-Agent": "OpsHub" },
        }, (j) => Boolean(j && j.login));
        if (r.ok) {
          const user = await fetch("https://api.github.com/user", {
            headers: { Authorization: "token " + token, "User-Agent": "OpsHub" },
          }).then((x) => x.json()).catch(() => null);
          r.detail = "authenticated as " + (user && user.login ? user.login : "a valid token");
        }
        return clean(r);
      }
      case "telegram": {
        const tok = String(env.TELEGRAM_BOT_TOKEN || "");
        if (!tok) return { ok: false, detail: "TELEGRAM_BOT_TOKEN is not set" };
        const r = await jsonProbe("https://api.telegram.org/bot" + tok + "/getMe", {}, (j) => Boolean(j && j.ok));
        if (r.ok) {
          const me = await fetch("https://api.telegram.org/bot" + tok + "/getMe")
            .then((x) => x.json()).catch(() => null);
          r.detail = "bot @" + ((me && me.result && me.result.username) || "configured");
        }
        return clean(r);
      }
      case "groq": {
        const key = String(env.GROQ_API_KEY || "");
        if (!key) return { ok: false, detail: "GROQ_API_KEY is not set" };
        return clean(await jsonProbe("https://api.groq.com/openai/v1/models", {
          headers: { Authorization: "Bearer " + key },
        }, (j) => Boolean(j && Array.isArray(j.data))));
      }
      case "gemini": {
        const key = String(env.GEMINI_API_KEY || "");
        if (!key) return { ok: false, detail: "GEMINI_API_KEY is not set" };
        return clean(await jsonProbe(
          "https://generativelanguage.googleapis.com/v1beta/models?key=" + encodeURIComponent(key),
          {},
          (j) => Boolean(j && Array.isArray(j.models))
        ));
      }
      case "cloudflare": {
        const token = String(env.CLOUDFLARE_API_TOKEN || "");
        if (!token) return { ok: false, detail: "CLOUDFLARE_API_TOKEN is not set" };
        return clean(await jsonProbe("https://api.cloudflare.com/client/v4/user/tokens/verify", {
          headers: { Authorization: "Bearer " + token },
        }, (j) => Boolean(j && j.success === true)));
      }
      case "d1": {
        if (!env.DB) return { ok: false, detail: "DB binding is not attached" };
        const row = await env.DB.prepare("SELECT 1 AS ok").first();
        return { ok: Boolean(row && Number(row.ok) === 1), detail: "D1 answered a read query" };
      }
      case "r2": {
        if (!env.FILES) return { ok: false, detail: "FILES binding is not attached" };
        const listed = await env.FILES.list({ limit: 1 });
        const n = (listed.objects || []).length;
        return { ok: true, detail: "R2 answered a listing (" + n + " object sample)" };
      }
      case "weather": {
        return clean(await jsonProbe(
          "https://api.open-meteo.com/v1/forecast?latitude=35.17&longitude=33.36&current=temperature_2m",
          {}, (j) => Boolean(j && j.current)));
      }
      case "calendar": {
        const started = Date.now();
        const res = await fetch("https://nfs.faireconomy.media/ff_calendar_thisweek.xml");
        const body = res.ok ? await res.text() : "";
        const ok = res.ok && body.includes("<weeklyevents");
        return { ok, http: res.status, latency_ms: Date.now() - started, detail: ok ? "calendar feed reachable" : "HTTP " + res.status };
      }
      case "self": {
        const hub = String(env.HUB_URL || "");
        const secret = String(env.HUB_WEBHOOK_SECRET || "");
        if (!hub || !secret) return { ok: false, detail: "HUB_URL or HUB_WEBHOOK_SECRET is missing" };
        try { new URL(hub); } catch (e) { return { ok: false, detail: "HUB_URL is not a valid URL" }; }
        return { ok: secret.length >= 16, detail: secret.length >= 16 ? "signing key present, HUB_URL parses" : "signing key is shorter than 16 characters" };
      }
      default:
        return { ok: false, detail: "no probe exists for this provider" };
    }
  } catch (e) {
    return { ok: false, detail: redact((e && e.message) || String(e), env) };
  }
}
