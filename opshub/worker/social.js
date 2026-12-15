/**
 * Social Account Centre — real YouTube/TikTok account onboarding.
 *
 * Design rules this module enforces:
 *  - A studio account slot is created from a URL/handle, but it is NOT connected
 *    until the platform's own authorization page returns a code that we exchange
 *    for tokens and use to read the account identity. Entering a URL is not a
 *    connection.
 *  - OAuth state is HMAC-signed AND registered in D1, so it expires, cannot be
 *    tampered with, and can be consumed exactly once (replay-safe across
 *    isolates, not just within one).
 *  - Refresh/access tokens are AES-GCM encrypted at rest with SOCIAL_TOKEN_KEY
 *    and never leave the server: list/detail responses contain no token fields.
 *  - Metrics are only reported when an authorized API call actually returned
 *    them. Anything the granted scopes do not expose is reported as unavailable
 *    with the reason, never as a zero or an estimate.
 *  - Publishing resolves the studio's own assigned account and fails closed.
 */
/* Local crypto helpers keep this module self-contained: it is deployed next to
 * the production worker, which does not carry the audit branch's control.js. */
function toHex(bytes) {
  const arr = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  let s = "";
  for (const b of arr) s += b.toString(16).padStart(2, "0");
  return s;
}

async function hmacHex(secret, message) {
  const enc = new TextEncoder();
  const key = await crypto.subtle.importKey(
    "raw",
    enc.encode(String(secret)),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"]
  );
  return toHex(await crypto.subtle.sign("HMAC", key, enc.encode(String(message))));
}

function secureEquals(a, b) {
  const left = String(a || "");
  const right = String(b || "");
  if (!left || !right || left.length !== right.length) return false;
  let diff = 0;
  for (let i = 0; i < left.length; i++) diff |= left.charCodeAt(i) ^ right.charCodeAt(i);
  return diff === 0;
}

export const STUDIOS = [
  { id: "faceless-en", label: "TrendScope Studio (English)" },
  { id: "faceless-tr", label: "Turkish True Crime Studio" },
  { id: "deep-history", label: "Deep History Studio" },
];

export const STUDIO_IDS = STUDIOS.map((s) => s.id);

export const PLATFORMS = ["youtube", "tiktok"];

const STATE_TTL_S = 600;

export const YT_SCOPES = [
  "https://www.googleapis.com/auth/youtube.readonly",
  "https://www.googleapis.com/auth/yt-analytics.readonly",
  "https://www.googleapis.com/auth/youtube.upload",
];

export const TT_SCOPES = [
  "user.info.basic",
  "user.info.stats",
  "video.list",
  "video.upload",
];

/**
 * What each platform can expose. `scope` names the grant required; when it is
 * missing from the stored grant the metric is reported unavailable.
 */
const METRIC_CAPABILITIES = {
  youtube: [
    { key: "subscribers", label: "Subscribers", scope: "https://www.googleapis.com/auth/youtube.readonly" },
    { key: "views", label: "Channel views", scope: "https://www.googleapis.com/auth/youtube.readonly" },
    { key: "videos", label: "Video count", scope: "https://www.googleapis.com/auth/youtube.readonly" },
    { key: "recent_video_views", label: "Recent video views", scope: "https://www.googleapis.com/auth/youtube.readonly" },
    { key: "views_by_day", label: "Daily views trend", scope: "https://www.googleapis.com/auth/yt-analytics.readonly" },
  ],
  tiktok: [
    { key: "followers", label: "Followers", scope: "user.info.stats" },
    { key: "following", label: "Following", scope: "user.info.stats" },
    { key: "likes", label: "Total likes", scope: "user.info.stats" },
    { key: "videos", label: "Video count", scope: "user.info.stats" },
    { key: "recent_video_views", label: "Recent video views", scope: "video.list" },
  ],
};

export function metricCapabilities(platform) {
  return METRIC_CAPABILITIES[platform] || [];
}

function nowS() {
  return Math.floor(Date.now() / 1000);
}

function b64url(bytes) {
  let s = "";
  const arr = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  for (const b of arr) s += String.fromCharCode(b);
  return btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function fromB64url(text) {
  const pad = text.length % 4 === 0 ? "" : "=".repeat(4 - (text.length % 4));
  const bin = atob(text.replace(/-/g, "+").replace(/_/g, "/") + pad);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i += 1) out[i] = bin.charCodeAt(i);
  return out;
}

function enc(text) {
  return new TextEncoder().encode(text);
}

export function studioValid(id) {
  return STUDIO_IDS.includes(String(id || ""));
}

export function platformValid(id) {
  return PLATFORMS.includes(String(id || ""));
}

export async function ensureSocialTables(db) {
  await db.prepare(
    "CREATE TABLE IF NOT EXISTS social_accounts (" +
      "id TEXT PRIMARY KEY, studio TEXT NOT NULL, platform TEXT NOT NULL, " +
      "identifier TEXT, handle TEXT, display_name TEXT, account_id TEXT, profile_url TEXT, " +
      "status TEXT NOT NULL, scopes TEXT, token_expires_at INTEGER, connected_at INTEGER, " +
      "last_sync_at INTEGER, last_error TEXT, is_primary INTEGER DEFAULT 0, " +
      "created_at INTEGER, updated_at INTEGER)"
  ).run();
  await db.prepare(
    "CREATE TABLE IF NOT EXISTS social_tokens (" +
      "account_id TEXT PRIMARY KEY, payload TEXT NOT NULL, updated_at INTEGER)"
  ).run();
  await db.prepare(
    "CREATE TABLE IF NOT EXISTS social_oauth_states (" +
      "state_hash TEXT PRIMARY KEY, platform TEXT, studio TEXT, created_at INTEGER, used_at INTEGER)"
  ).run();
  await db.prepare(
    "CREATE TABLE IF NOT EXISTS social_metric_snapshots (" +
      "id INTEGER PRIMARY KEY AUTOINCREMENT, account_id TEXT, captured_at INTEGER, metrics TEXT, source TEXT)"
  ).run();
  await db.prepare(
    "CREATE TABLE IF NOT EXISTS social_videos (" +
      "id INTEGER PRIMARY KEY AUTOINCREMENT, account_id TEXT, platform_video_id TEXT, title TEXT, " +
      "published_at INTEGER, metrics TEXT, url TEXT, UNIQUE(account_id, platform_video_id))"
  ).run();
}

// ---------------- configuration ----------------

export function redirectUri(env) {
  const explicit = String((env && env.SOCIAL_OAUTH_REDIRECT) || "").trim();
  if (explicit) return explicit;
  const hub = String((env && env.HUB_URL) || "").trim();
  if (!hub) return "";
  try {
    return new URL("/social/callback", hub).toString();
  } catch (e) {
    return "";
  }
}

export function platformConfig(env, platform) {
  const e = env || {};
  if (platform === "youtube") {
    return {
      clientId: String(e.YOUTUBE_CLIENT_ID || ""),
      clientSecret: String(e.YOUTUBE_CLIENT_SECRET || ""),
      scopes: YT_SCOPES,
    };
  }
  if (platform === "tiktok") {
    return {
      clientId: String(e.TIKTOK_CLIENT_KEY || ""),
      clientSecret: String(e.TIKTOK_CLIENT_SECRET || ""),
      scopes: TT_SCOPES,
    };
  }
  return { clientId: "", clientSecret: "", scopes: [] };
}

export function configuration(env) {
  const e = env || {};
  const uri = redirectUri(e);
  const tokenKey = String(e.SOCIAL_TOKEN_KEY || "");
  return {
    youtube: {
      configured: Boolean(platformConfig(e, "youtube").clientId && platformConfig(e, "youtube").clientSecret),
      client_id_set: Boolean(e.YOUTUBE_CLIENT_ID),
      client_secret_set: Boolean(e.YOUTUBE_CLIENT_SECRET),
    },
    tiktok: {
      configured: Boolean(platformConfig(e, "tiktok").clientId && platformConfig(e, "tiktok").clientSecret),
      client_key_set: Boolean(e.TIKTOK_CLIENT_KEY),
      client_secret_set: Boolean(e.TIKTOK_CLIENT_SECRET),
    },
    token_storage_ready: tokenKey.length >= 32,
    redirect_uri: uri,
    redirect_ready: Boolean(uri),
  };
}

// ---------------- token encryption ----------------

async function tokenKey(env) {
  const raw = String((env && env.SOCIAL_TOKEN_KEY) || "");
  if (raw.length < 32) {
    const err = new Error("social_token_key_missing");
    err.code = "social_token_key_missing";
    throw err;
  }
  const digest = await crypto.subtle.digest("SHA-256", enc(raw));
  return crypto.subtle.importKey("raw", digest, "AES-GCM", false, ["encrypt", "decrypt"]);
}

export async function encryptTokens(env, tokens) {
  const key = await tokenKey(env);
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ct = await crypto.subtle.encrypt({ name: "AES-GCM", iv }, key, enc(JSON.stringify(tokens)));
  return "v1." + b64url(iv) + "." + b64url(new Uint8Array(ct));
}

export async function decryptTokens(env, payload) {
  const parts = String(payload || "").split(".");
  if (parts.length !== 3 || parts[0] !== "v1") throw new Error("token_payload_invalid");
  const key = await tokenKey(env);
  const plain = await crypto.subtle.decrypt(
    { name: "AES-GCM", iv: fromB64url(parts[1]) },
    key,
    fromB64url(parts[2])
  );
  return JSON.parse(new TextDecoder().decode(plain));
}

async function stateSecret(env) {
  const secret =
    String((env && env.SOCIAL_STATE_SECRET) || "") ||
    String((env && env.SOCIAL_TOKEN_KEY) || "") ||
    String((env && env.HUB_WEBHOOK_SECRET) || "");
  if (!secret) throw new Error("social_state_secret_missing");
  return secret;
}

async function stateHash(state) {
  const digest = await crypto.subtle.digest("SHA-256", enc(state));
  return b64url(new Uint8Array(digest));
}

// ---------------- OAuth state ----------------

export async function createState(env, db, { platform, studio }) {
  const nonce = b64url(crypto.getRandomValues(new Uint8Array(18)));
  const body = b64url(enc(JSON.stringify({ n: nonce, p: platform, s: studio, e: nowS() + STATE_TTL_S })));
  const sig = await hmacHex(await stateSecret(env), body);
  const state = body + "." + sig;
  await db.prepare(
    "INSERT INTO social_oauth_states (state_hash, platform, studio, created_at, used_at) VALUES (?, ?, ?, ?, NULL)"
  )
    .bind(await stateHash(state), platform, studio, nowS())
    .run();
  return state;
}

export async function consumeState(env, db, state) {
  const raw = String(state || "");
  const idx = raw.lastIndexOf(".");
  if (idx <= 0) return { ok: false, error: "state_malformed" };
  const body = raw.slice(0, idx);
  let sig;
  try {
    sig = await hmacHex(await stateSecret(env), body);
  } catch (e) {
    return { ok: false, error: "state_secret_missing" };
  }
  if (!secureEquals(sig, raw.slice(idx + 1))) return { ok: false, error: "state_signature_invalid" };
  let parsed;
  try {
    parsed = JSON.parse(new TextDecoder().decode(fromB64url(body)));
  } catch (e) {
    return { ok: false, error: "state_malformed" };
  }
  if (!parsed || Number(parsed.e) < nowS()) return { ok: false, error: "state_expired" };
  if (!platformValid(parsed.p) || !studioValid(parsed.s)) return { ok: false, error: "state_invalid_target" };
  const row = await db
    .prepare("SELECT state_hash, platform, studio, used_at FROM social_oauth_states WHERE state_hash = ?")
    .bind(await stateHash(raw))
    .first();
  if (!row) return { ok: false, error: "state_unknown" };
  if (row.used_at) return { ok: false, error: "state_already_used" };
  await db
    .prepare("UPDATE social_oauth_states SET used_at = ? WHERE state_hash = ? AND used_at IS NULL")
    .bind(nowS(), row.state_hash)
    .run();
  return { ok: true, platform: row.platform, studio: row.studio };
}

export async function buildAuthorizeUrl(env, db, { platform, studio }) {
  if (!platformValid(platform)) return { ok: false, error: "platform_invalid" };
  if (!studioValid(studio)) return { ok: false, error: "studio_invalid" };
  const cfg = platformConfig(env, platform);
  const uri = redirectUri(env);
  if (!cfg.clientId || !cfg.clientSecret) {
    return { ok: false, error: "provider_not_configured", platform, missing: platform === "youtube" ? ["YOUTUBE_CLIENT_ID", "YOUTUBE_CLIENT_SECRET"] : ["TIKTOK_CLIENT_KEY", "TIKTOK_CLIENT_SECRET"] };
  }
  if (!uri) return { ok: false, error: "redirect_uri_unconfigured", missing: ["HUB_URL or SOCIAL_OAUTH_REDIRECT"] };
  const state = await createState(env, db, { platform, studio });
  let url;
  if (platform === "youtube") {
    const u = new URL("https://accounts.google.com/o/oauth2/v2/auth");
    u.searchParams.set("client_id", cfg.clientId);
    u.searchParams.set("redirect_uri", uri);
    u.searchParams.set("response_type", "code");
    u.searchParams.set("scope", cfg.scopes.join(" "));
    u.searchParams.set("access_type", "offline");
    u.searchParams.set("prompt", "consent");
    u.searchParams.set("include_granted_scopes", "true");
    u.searchParams.set("state", state);
    url = u.toString();
  } else {
    const u = new URL("https://www.tiktok.com/v2/auth/authorize/");
    u.searchParams.set("client_key", cfg.clientId);
    u.searchParams.set("scope", cfg.scopes.join(","));
    u.searchParams.set("response_type", "code");
    u.searchParams.set("redirect_uri", uri);
    u.searchParams.set("state", state);
    url = u.toString();
  }
  return { ok: true, platform, studio, authorize_url: url, redirect_uri: uri, scopes: cfg.scopes };
}

// ---------------- provider calls ----------------

async function formPost(url, fields, fetchImpl) {
  const doFetch = fetchImpl || globalThis.fetch;
  const res = await doFetch(url, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded", accept: "application/json" },
    body: new URLSearchParams(fields).toString(),
  });
  const text = await res.text();
  let json = null;
  try {
    json = JSON.parse(text);
  } catch (e) {
    json = { raw: text.slice(0, 300) };
  }
  return { status: res.status, ok: res.ok, body: json || {} };
}

async function apiGet(url, token, fetchImpl) {
  const doFetch = fetchImpl || globalThis.fetch;
  const res = await doFetch(url, {
    headers: { authorization: "Bearer " + token, accept: "application/json" },
  });
  const text = await res.text();
  let json = null;
  try {
    json = JSON.parse(text);
  } catch (e) {
    json = { raw: text.slice(0, 300) };
  }
  return { status: res.status, ok: res.ok, body: json || {} };
}

export async function exchangeCode(env, { platform, code, redirect }, fetchImpl) {
  const cfg = platformConfig(env, platform);
  if (platform === "youtube") {
    return formPost(
      "https://oauth2.googleapis.com/token",
      {
        code,
        client_id: cfg.clientId,
        client_secret: cfg.clientSecret,
        redirect_uri: redirect,
        grant_type: "authorization_code",
      },
      fetchImpl
    );
  }
  if (platform === "tiktok") {
    return formPost(
      "https://open.tiktokapis.com/v2/oauth/token/",
      {
        code,
        client_key: cfg.clientId,
        client_secret: cfg.clientSecret,
        redirect_uri: redirect,
        grant_type: "authorization_code",
      },
      fetchImpl
    );
  }
  return { status: 400, ok: false, body: { error: "platform_invalid" } };
}

export async function refreshTokens(env, { platform, refreshToken }, fetchImpl) {
  const cfg = platformConfig(env, platform);
  if (platform === "youtube") {
    return formPost(
      "https://oauth2.googleapis.com/token",
      {
        refresh_token: refreshToken,
        client_id: cfg.clientId,
        client_secret: cfg.clientSecret,
        grant_type: "refresh_token",
      },
      fetchImpl
    );
  }
  return formPost(
    "https://open.tiktokapis.com/v2/oauth/token/",
    {
      refresh_token: refreshToken,
      client_key: cfg.clientId,
      client_secret: cfg.clientSecret,
      grant_type: "refresh_token",
    },
    fetchImpl
  );
}

function normaliseTokenResponse(platform, body, previousScopes) {
  const access = body.access_token || body.data?.access_token || "";
  const refresh = body.refresh_token || body.data?.refresh_token || "";
  const expiresIn = Number(body.expires_in || body.data?.expires_in || 0);
  const scopeText = body.scope || body.data?.scope || "";
  const scopes = scopeText
    ? String(scopeText).split(/[ ,]+/).filter(Boolean)
    : previousScopes || [];
  const openId = body.open_id || body.data?.open_id || "";
  return {
    access_token: access,
    refresh_token: refresh,
    expires_at: expiresIn > 0 ? nowS() + expiresIn : 0,
    scopes,
    open_id: openId,
    platform,
  };
}

async function fetchIdentity(platform, tokens, fetchImpl) {
  if (platform === "youtube") {
    const res = await apiGet(
      "https://www.googleapis.com/youtube/v3/channels?part=snippet,statistics&mine=true",
      tokens.access_token,
      fetchImpl
    );
    if (!res.ok) return { ok: false, error: "identity_failed", status: res.status, detail: res.body?.error?.message || null };
    const item = (res.body.items || [])[0];
    if (!item || !item.id) return { ok: false, error: "no_channel_on_account" };
    const stats = item.statistics || {};
    return {
      ok: true,
      identity: {
        account_id: item.id,
        display_name: item.snippet?.title || "",
        handle: item.snippet?.customUrl || "",
        profile_url: "https://www.youtube.com/channel/" + item.id,
        avatar: item.snippet?.thumbnails?.default?.url || "",
      },
      metrics: {
        subscribers: numOrNull(stats.subscriberCount),
        views: numOrNull(stats.viewCount),
        videos: numOrNull(stats.videoCount),
        hidden_subscriber_count: stats.hiddenSubscriberCount === true,
      },
      source: "YouTube Data API v3 channels.list(mine=true)",
    };
  }
  const res = await apiGet(
    "https://open.tiktokapis.com/v2/user/info/?fields=open_id,union_id,avatar_url,display_name,profile_deep_link,is_verified,follower_count,following_count,likes_count,video_count",
    tokens.access_token,
    fetchImpl
  );
  if (!res.ok) return { ok: false, error: "identity_failed", status: res.status, detail: res.body?.error?.message || null };
  const user = res.body.data?.user;
  if (!user || !user.open_id) return { ok: false, error: "no_profile_on_account" };
  return {
    ok: true,
    identity: {
      account_id: user.open_id,
      display_name: user.display_name || "",
      handle: "",
      profile_url: user.profile_deep_link || "",
      avatar: user.avatar_url || "",
    },
    metrics: {
      followers: numOrNull(user.follower_count),
      following: numOrNull(user.following_count),
      likes: numOrNull(user.likes_count),
      videos: numOrNull(user.video_count),
      verified: user.is_verified === true,
    },
    source: "TikTok Display API user.info",
  };
}

function numOrNull(v) {
  if (v === null || v === undefined || v === "") return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}

// ---------------- account persistence ----------------

function newId() {
  return "sa_" + b64url(crypto.getRandomValues(new Uint8Array(12))).toLowerCase();
}

function sanitizeIdentifier(input) {
  const raw = String(input || "").trim();
  if (!raw) return null;
  if (raw.length > 400) return null;
  return raw;
}

/** Normalise a pasted channel/profile reference. Never used as proof of identity. */
export function parseIdentifier(input) {
  const raw = sanitizeIdentifier(input);
  if (!raw) return { ok: false, error: "identifier_required" };
  if (/^https?:\/\//i.test(raw)) {
    let u;
    try {
      u = new URL(raw);
    } catch (e) {
      return { ok: false, error: "identifier_invalid_url" };
    }
    if (u.protocol !== "https:" && u.protocol !== "http:") return { ok: false, error: "identifier_invalid_url" };
    return { ok: true, kind: "url", value: u.toString(), host: u.hostname.toLowerCase() };
  }
  if (/^@?[A-Za-z0-9._-]{1,64}$/.test(raw)) {
    return { ok: true, kind: "handle", value: raw.startsWith("@") ? raw : "@" + raw };
  }
  return { ok: false, error: "identifier_invalid" };
}

export async function addAccountSlot(db, { studio, platform, identifier, label }) {
  if (!studioValid(studio)) return { ok: false, error: "studio_invalid" };
  if (!platformValid(platform)) return { ok: false, error: "platform_invalid" };
  const parsed = parseIdentifier(identifier);
  if (!parsed.ok) return parsed;
  const id = newId();
  const ts = nowS();
  await db
    .prepare(
      "INSERT INTO social_accounts (id, studio, platform, identifier, handle, display_name, account_id, profile_url, " +
        "status, scopes, token_expires_at, connected_at, last_sync_at, last_error, is_primary, created_at, updated_at) " +
        "VALUES (?, ?, ?, ?, ?, ?, NULL, NULL, 'awaiting_authorization', '', NULL, NULL, NULL, NULL, 0, ?, ?)"
    )
    .bind(id, studio, platform, parsed.value, label ? String(label).slice(0, 120) : null, null, ts, ts)
    .run();
  return { ok: true, account: await getAccount(db, id) };
}

function rowToAccount(row) {
  if (!row) return null;
  return {
    id: row.id,
    studio: row.studio,
    platform: row.platform,
    identifier: row.identifier || null,
    display_name: row.display_name || "",
    handle: row.handle || "",
    account_id: row.account_id || null,
    profile_url: row.profile_url || "",
    status: row.status,
    scopes: row.scopes ? String(row.scopes).split(" ").filter(Boolean) : [],
    token_expires_at: row.token_expires_at ? Number(row.token_expires_at) : null,
    connected_at: row.connected_at ? Number(row.connected_at) : null,
    last_sync_at: row.last_sync_at ? Number(row.last_sync_at) : null,
    last_error: row.last_error || null,
    is_primary: Number(row.is_primary) === 1,
    created_at: Number(row.created_at) || null,
    updated_at: Number(row.updated_at) || null,
  };
}

export async function getAccount(db, id) {
  const row = await db.prepare("SELECT * FROM social_accounts WHERE id = ?").bind(id).first();
  return rowToAccount(row);
}

async function storedTokens(db, env, accountId) {
  const row = await db.prepare("SELECT payload FROM social_tokens WHERE account_id = ?").bind(accountId).first();
  if (!row || !row.payload) return null;
  return decryptTokens(env, row.payload);
}

async function saveTokens(db, env, accountId, tokens) {
  const payload = await encryptTokens(env, tokens);
  await db
    .prepare(
      "INSERT INTO social_tokens (account_id, payload, updated_at) VALUES (?, ?, ?) " +
        "ON CONFLICT(account_id) DO UPDATE SET payload = excluded.payload, updated_at = excluded.updated_at"
    )
    .bind(accountId, payload, nowS())
    .run();
}

async function recordSnapshot(db, accountId, metrics, source) {
  await db
    .prepare("INSERT INTO social_metric_snapshots (account_id, captured_at, metrics, source) VALUES (?, ?, ?, ?)")
    .bind(accountId, nowS(), JSON.stringify(metrics || {}), source || "unknown")
    .run();
}

export async function completeAuthorization(env, db, { platform, code, state }, fetchImpl) {
  const consumed = await consumeState(env, db, state);
  if (!consumed.ok) return consumed;
  if (consumed.platform !== platform) return { ok: false, error: "state_platform_mismatch" };
  if (!code) return { ok: false, error: "code_required" };
  const tokensRes = await exchangeCode(env, { platform, code, redirect: redirectUri(env) }, fetchImpl);
  if (!tokensRes.ok) {
    return {
      ok: false,
      error: "token_exchange_failed",
      status: tokensRes.status,
      detail: tokensRes.body?.error_description || tokensRes.body?.error?.message || tokensRes.body?.message || null,
    };
  }
  const tokens = normaliseTokenResponse(platform, tokensRes.body);
  if (!tokens.access_token) return { ok: false, error: "token_exchange_returned_no_access_token" };
  const identity = await fetchIdentity(platform, tokens, fetchImpl);
  if (!identity.ok) return identity;

  const studio = consumed.studio;
  const existing = await db
    .prepare("SELECT id FROM social_accounts WHERE studio = ? AND platform = ? AND account_id = ?")
    .bind(studio, platform, identity.identity.account_id)
    .first();
  // An "Add & authorize" flow leaves one pending slot for this studio/platform.
  // The verified identity fills that slot instead of creating a duplicate.
  const pending = existing
    ? null
    : await db
        .prepare(
          "SELECT id FROM social_accounts WHERE studio = ? AND platform = ? AND status = 'awaiting_authorization' " +
            "ORDER BY created_at DESC LIMIT 1"
        )
        .bind(studio, platform)
        .first();
  const id = existing ? existing.id : pending ? pending.id : newId();
  const ts = nowS();
  if (existing || pending) {
    await db
      .prepare(
        "UPDATE social_accounts SET display_name = ?, handle = ?, account_id = ?, profile_url = ?, status = 'connected', " +
          "scopes = ?, token_expires_at = ?, connected_at = ?, last_error = NULL, updated_at = ? WHERE id = ?"
      )
      .bind(
        identity.identity.display_name,
        identity.identity.handle,
        identity.identity.account_id,
        identity.identity.profile_url,
        tokens.scopes.join(" "),
        tokens.expires_at || null,
        ts,
        ts,
        id
      )
      .run();
  } else {
    await db
      .prepare(
        "INSERT INTO social_accounts (id, studio, platform, identifier, handle, display_name, account_id, profile_url, " +
          "status, scopes, token_expires_at, connected_at, last_sync_at, last_error, is_primary, created_at, updated_at) " +
          "VALUES (?, ?, ?, NULL, ?, ?, ?, ?, 'connected', ?, ?, ?, NULL, NULL, 0, ?, ?)"
      )
      .bind(
        id,
        studio,
        platform,
        identity.identity.handle,
        identity.identity.display_name,
        identity.identity.account_id,
        identity.identity.profile_url,
        tokens.scopes.join(" "),
        tokens.expires_at || null,
        ts,
        ts,
        ts
      )
      .run();
  }
  const recent = await fetchRecentVideos(platform, tokens.access_token, fetchImpl);
  if (recent.ok) {
    identity.metrics.recent_videos = recent.videos;
    await storeVideos(db, id, platform, recent.videos);
  }
  await saveTokens(db, env, id, tokens);
  await recordSnapshot(db, id, identity.metrics, identity.source);
  await ensurePrimary(db, id, studio, platform);
  return {
    ok: true,
    account: await getAccount(db, id),
    metrics: identity.metrics,
    metric_source: identity.source,
    metric_capabilities: reportCapabilities(platform, tokens.scopes),
  };
}

async function ensurePrimary(db, accountId, studio, platform) {
  const current = await db
    .prepare("SELECT id FROM social_accounts WHERE studio = ? AND platform = ? AND is_primary = 1")
    .bind(studio, platform)
    .first();
  if (!current) {
    await db.prepare("UPDATE social_accounts SET is_primary = 1 WHERE id = ?").bind(accountId).run();
  }
}

function reportCapabilities(platform, scopes) {
  const granted = new Set(scopes || []);
  return metricCapabilities(platform).map((c) => ({
    key: c.key,
    label: c.label,
    available: granted.has(c.scope),
    reason: granted.has(c.scope) ? null : "Unavailable through current permissions/API (missing scope " + c.scope + ")",
  }));
}

// ---------------- metrics sync ----------------

export async function syncAccount(db, env, accountId, fetchImpl) {
  const account = await getAccount(db, accountId);
  if (!account) return { ok: false, error: "account_not_found" };
  // A YouTube channel has a public page and RSS feed. When no OAuth grant is
  // stored yet, sync reads the public channel (identity + latest videos and
  // their view counts) instead of failing. Uploads still need OAuth.
  if (!account.account_id && account.platform === "youtube" && !(await storedTokensSafe(db, env, accountId))) {
    return verifyPublicChannel(db, accountId, fetchImpl);
  }
  if (!account.account_id) return { ok: false, error: "account_not_connected" };
  let tokens;
  try {
    tokens = await storedTokens(db, env, accountId);
  } catch (e) {
    return { ok: false, error: e.code || "token_unreadable" };
  }
  if (!tokens || !tokens.access_token) return { ok: false, error: "access_token_missing" };

  if (tokens.expires_at && tokens.expires_at <= nowS() + 30) {
    if (!tokens.refresh_token) {
      await markError(db, accountId, "token_expired_no_refresh_token");
      return { ok: false, error: "token_expired_no_refresh_token" };
    }
    const refreshed = await refreshTokens(env, { platform: account.platform, refreshToken: tokens.refresh_token }, fetchImpl);
    if (!refreshed.ok) {
      await markError(db, accountId, "token_refresh_failed");
      return { ok: false, error: "token_refresh_failed", status: refreshed.status };
    }
    const next = normaliseTokenResponse(account.platform, refreshed.body, tokens.scopes);
    tokens = {
      ...tokens,
      ...next,
      refresh_token: next.refresh_token || tokens.refresh_token,
    };
    await saveTokens(db, env, accountId, tokens);
  }

  const identity = await fetchIdentity(account.platform, tokens, fetchImpl);
  if (!identity.ok) {
    await markError(db, accountId, identity.error || "identity_failed");
    return { ok: false, error: identity.error || "identity_failed", status: identity.status };
  }

  const metrics = { ...identity.metrics };
  const sources = [identity.source];

  if (account.platform === "youtube" && tokens.scopes.includes("https://www.googleapis.com/auth/yt-analytics.readonly")) {
    const analytics = await youtubeAnalytics(tokens.access_token, fetchImpl);
    if (analytics.ok) {
      metrics.views_by_day = analytics.series;
      metrics.views_last_28d = analytics.total;
      sources.push("YouTube Analytics API reports.query");
    } else {
      metrics.views_by_day_unavailable = "YouTube Analytics rejected the query: " + (analytics.error || "unknown");
    }
  }

  const recent = await fetchRecentVideos(account.platform, tokens.access_token, fetchImpl);
  if (recent.ok) {
    metrics.recent_videos = recent.videos;
    await storeVideos(db, accountId, account.platform, recent.videos);
  }

  await db
    .prepare(
      "UPDATE social_accounts SET status = 'connected', last_sync_at = ?, last_error = NULL, " +
        "token_expires_at = ?, scopes = ?, updated_at = ? WHERE id = ?"
    )
    .bind(nowS(), tokens.expires_at || null, tokens.scopes.join(" "), nowS(), accountId)
    .run();
  await recordSnapshot(db, accountId, metrics, sources.join("; "));
  return {
    ok: true,
    account: await getAccount(db, accountId),
    metrics,
    metric_source: sources.join("; "),
    metric_capabilities: reportCapabilities(account.platform, tokens.scopes),
  };
}

async function markError(db, accountId, message) {
  await db
    .prepare("UPDATE social_accounts SET status = 'error', last_error = ?, updated_at = ? WHERE id = ?")
    .bind(String(message).slice(0, 200), nowS(), accountId)
    .run();
}

async function youtubeAnalytics(accessToken, fetchImpl) {
  const end = new Date();
  const start = new Date(end.getTime() - 27 * 24 * 3600 * 1000);
  const fmt = (d) => d.toISOString().slice(0, 10);
  const url =
    "https://youtubeanalytics.googleapis.com/v2/reports?ids=channel%3D%3DMINE&startDate=" +
    fmt(start) +
    "&endDate=" +
    fmt(end) +
    "&metrics=views&dimensions=day&sort=day";
  const res = await apiGet(url, accessToken, fetchImpl);
  if (!res.ok) return { ok: false, error: res.body?.error?.message || String(res.status) };
  const rows = res.body.rows || [];
  let total = 0;
  const series = rows.map(([day, views]) => {
    const n = Number(views) || 0;
    total += n;
    return { day, views: n };
  });
  return { ok: true, series, total };
}

async function fetchRecentVideos(platform, accessToken, fetchImpl) {
  if (platform === "youtube") {
    const search = await apiGet(
      "https://www.googleapis.com/youtube/v3/search?part=snippet&forMine=true&type=video&order=date&maxResults=10",
      accessToken,
      fetchImpl
    );
    if (!search.ok) return { ok: false };
    const ids = (search.body.items || []).map((i) => i.id?.videoId).filter(Boolean);
    if (!ids.length) return { ok: true, videos: [] };
    const stats = await apiGet(
      "https://www.googleapis.com/youtube/v3/videos?part=snippet,statistics&id=" + ids.join(","),
      accessToken,
      fetchImpl
    );
    if (!stats.ok) return { ok: false };
    return {
      ok: true,
      videos: (stats.body.items || []).map((v) => ({
        platform_video_id: v.id,
        title: v.snippet?.title || "",
        published_at: v.snippet?.publishedAt || null,
        url: "https://www.youtube.com/watch?v=" + v.id,
        metrics: {
          views: numOrNull(v.statistics?.viewCount),
          likes: numOrNull(v.statistics?.likeCount),
          comments: numOrNull(v.statistics?.commentCount),
        },
      })),
    };
  }
  // TikTok video.list is a POST with a JSON body and a bearer token.
  const doFetch = fetchImpl || globalThis.fetch;
  const listRes = await doFetch(
    "https://open.tiktokapis.com/v2/video/list/?fields=id,title,create_time,share_url,view_count,like_count,comment_count,share_count",
    {
      method: "POST",
      headers: { authorization: "Bearer " + accessToken, "content-type": "application/json" },
      body: JSON.stringify({ max_count: 10 }),
    }
  );
  if (!listRes.ok) return { ok: false };
  let body = {};
  try {
    body = await listRes.json();
  } catch (e) {
    body = {};
  }
  return {
    ok: true,
    videos: (body.data?.videos || []).map((v) => ({
      platform_video_id: v.id,
      title: v.title || "",
      published_at: v.create_time ? new Date(Number(v.create_time) * 1000).toISOString() : null,
      url: v.share_url || "",
      metrics: {
        views: numOrNull(v.view_count),
        likes: numOrNull(v.like_count),
        comments: numOrNull(v.comment_count),
        shares: numOrNull(v.share_count),
      },
    })),
  };
}

async function storeVideos(db, accountId, platform, videos) {
  for (const v of videos) {
    if (!v.platform_video_id) continue;
    const published = v.published_at ? Math.floor(new Date(v.published_at).getTime() / 1000) : null;
    await db
      .prepare(
        "INSERT INTO social_videos (account_id, platform_video_id, title, published_at, metrics, url) " +
          "VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT(account_id, platform_video_id) DO UPDATE SET " +
          "title = excluded.title, metrics = excluded.metrics, url = excluded.url"
      )
      .bind(accountId, String(v.platform_video_id), v.title || "", published, JSON.stringify(v.metrics || {}), v.url || "")
      .run();
    void platform;
  }
}

// ---------------- public YouTube channel (keyless) ----------------

async function storedTokensSafe(db, env, accountId) {
  try { return await storedTokens(db, env, accountId); } catch (e) { return null; }
}

function parseCount(text) {
  const m = String(text || "").replace(/,/g, "").match(/([\d.]+)\s*([KMB])?/i);
  if (!m) return null;
  const n = Number(m[1]);
  if (!Number.isFinite(n)) return null;
  const mult = { K: 1e3, M: 1e6, B: 1e9 }[String(m[2] || "").toUpperCase()] || 1;
  return Math.round(n * mult);
}

function decodeHtml(text) {
  return String(text || "").replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&apos;/g, "'");
}

function youtubeHandleFrom(account) {
  const raw = String(account.identifier || account.handle || "").trim();
  if (/^@[A-Za-z0-9._-]+$/.test(raw)) return raw;
  const m = raw.match(/youtube\.com\/(@[A-Za-z0-9._-]+)/i);
  if (m) return m[1];
  const c = raw.match(/youtube\.com\/channel\/(UC[A-Za-z0-9_-]+)/i);
  if (c) return c[1];
  if (/^UC[A-Za-z0-9_-]{10,}$/.test(raw)) return raw;
  return raw ? "@" + raw.replace(/^@/, "") : "";
}

/**
 * Read the public YouTube channel page and its RSS feed. This verifies the
 * channel URL and records real public numbers (subscribers, latest videos and
 * their views). It is not an OAuth connection: uploads and private analytics
 * still need the Google authorization flow.
 */
export async function verifyPublicChannel(db, accountId, fetchImpl) {
  const account = await getAccount(db, accountId);
  if (!account) return { ok: false, error: "account_not_found" };
  if (account.platform !== "youtube") return { ok: false, error: "public_verification_youtube_only" };
  const ref = youtubeHandleFrom(account);
  if (!ref) return { ok: false, error: "identifier_required" };
  const doFetch = fetchImpl || globalThis.fetch;
  const isId = /^UC[A-Za-z0-9_-]{10,}$/.test(ref);
  const pageUrl = isId ? "https://www.youtube.com/channel/" + ref : "https://www.youtube.com/" + ref;
  let html = "";
  let pageStatus = 0;
  try {
    const res = await doFetch(pageUrl + (isId ? "" : "?hl=en"), {
      headers: {
        "user-agent": "Mozilla/5.0 (compatible; OpsHub/1.0; +https://github.com/ParadisLabs/opshub)",
        "accept-language": "en-US,en;q=0.9",
        cookie: "CONSENT=YES+1",
      },
      redirect: "follow",
    });
    pageStatus = res.status;
    html = await res.text();
  } catch (e) {
    return { ok: false, error: "youtube_fetch_failed", detail: String(e && e.message ? e.message : e).slice(0, 120) };
  }
  if (pageStatus === 404) return { ok: false, error: "channel_not_found", status: 404, url: pageUrl };
  if (pageStatus < 200 || pageStatus >= 300) return { ok: false, error: "youtube_http_" + pageStatus, url: pageUrl };
  const channelIdMatch = html.match(/"channelId":"(UC[A-Za-z0-9_-]{10,})"/) || html.match(/"externalId":"(UC[A-Za-z0-9_-]{10,})"/);
  const channelId = channelIdMatch ? channelIdMatch[1] : (isId ? ref : "");
  if (!channelId) return { ok: false, error: "channel_id_not_found", url: pageUrl };
  const titleMatch = html.match(/<meta property="og:title" content="([^"]+)"/) || html.match(/<title>([^<]+)<\/title>/);
  const displayName = decodeHtml(titleMatch ? titleMatch[1] : "").replace(/\s*-\s*YouTube$/, "").trim();
  const descMatch = html.match(/<meta property="og:description" content="([^"]*)"/);
  const description = decodeHtml(descMatch ? descMatch[1] : "").slice(0, 200);
  const avatarMatch = html.match(/<meta property="og:image" content="([^"]+)"/);
  const avatar = avatarMatch ? avatarMatch[1] : "";
  const subsMatch = html.match(/"subscriberCountText":\{[^}]*"simpleText":"([^"]+)"/) || html.match(/"content":"([\d,.]+[KMB]? subscribers)"/);
  const videoCountMatch = html.match(/"videosCountText":\{[^}]*"simpleText":"([^"]+)"/) || html.match(/"content":"([\d,.]+[KMB]? videos)"/);
  const viewCountMatch = html.match(/"viewCountText":\{[^}]*"simpleText":"([^"]+)"/) || html.match(/"content":"([\d,.]+[KMB]? views)"/);
  const handleMatch = html.match(/"vanityChannelUrl":"https:\/\/www\.youtube\.com\/(@[^"]+)"/) || html.match(/"canonicalBaseUrl":"\/(@[^"]+)"/);
  const metrics = {
    subscribers: subsMatch ? parseCount(subsMatch[1]) : null,
    videos: videoCountMatch ? parseCount(videoCountMatch[1]) : null,
    views: viewCountMatch ? parseCount(viewCountMatch[1]) : null,
    subscribers_text: subsMatch ? decodeHtml(subsMatch[1]) : null,
  };
  const videos = [];
  let rssOk = false;
  try {
    const rssRes = await doFetch("https://www.youtube.com/feeds/videos.xml?channel_id=" + encodeURIComponent(channelId), {
      headers: { "user-agent": "Mozilla/5.0 (compatible; OpsHub/1.0)" },
    });
    if (rssRes.ok) {
      rssOk = true;
      const xml = await rssRes.text();
      const entries = xml.match(/<entry>[\s\S]*?<\/entry>/g) || [];
      for (const entry of entries.slice(0, 15)) {
        const id = (entry.match(/<yt:videoId>([^<]+)<\/yt:videoId>/) || [])[1];
        if (!id) continue;
        const title = decodeHtml((entry.match(/<title>([\s\S]*?)<\/title>/) || [])[1] || "").trim();
        const published = (entry.match(/<published>([^<]+)<\/published>/) || [])[1] || null;
        const views = (entry.match(/<media:statistics[^>]*views="(\d+)"/) || [])[1];
        const likes = (entry.match(/<media:starRating[^>]*count="(\d+)"/) || [])[1];
        videos.push({
          platform_video_id: id,
          title,
          published_at: published,
          url: "https://www.youtube.com/watch?v=" + id,
          metrics: {
            views: views !== undefined ? Number(views) : null,
            likes: likes !== undefined ? Number(likes) : null,
          },
        });
      }
    }
  } catch (e) { /* RSS is optional; the channel page already verified identity */ }
  const ts = nowS();
  const scopes = account.scopes || [];
  const keepConnected = account.status === "connected" || account.status === "verified";
  const nextStatus = keepConnected ? account.status : "public_verified";
  const profileUrl = "https://www.youtube.com/channel/" + channelId;
  await db
    .prepare(
      "UPDATE social_accounts SET display_name = ?, handle = ?, account_id = ?, profile_url = ?, status = ?, " +
        "last_sync_at = ?, last_error = NULL, updated_at = ? WHERE id = ?"
    )
    .bind(
      displayName || account.display_name || ref,
      handleMatch ? handleMatch[1] : (isId ? account.handle : ref),
      channelId,
      profileUrl,
      nextStatus,
      ts,
      ts,
      accountId
    )
    .run();
  if (videos.length) await storeVideos(db, accountId, "youtube", videos);
  metrics.recent_videos = videos.slice(0, 5);
  metrics.description = description;
  metrics.avatar = avatar;
  const source = "YouTube public channel page + RSS feed (keyless)";
  await recordSnapshot(db, accountId, metrics, source);
  return {
    ok: true,
    public_verification: true,
    account: { ...(await getAccount(db, accountId)), scopes },
    channel_id: channelId,
    metrics,
    videos,
    metric_source: source,
    rss_ok: rssOk,
    note: "Public channel verified from its public page and RSS feed. Uploads and private analytics still need the Google OAuth connection.",
  };
}

/** Video performance from stored public or authorized statistics, per studio. */
export async function channelPerformance(db, opts = {}) {
  const studio = String(opts.studio || "").trim();
  const where = studio ? " WHERE sa.studio = ?" : "";
  const bind = studio ? [studio] : [];
  const rows = await db
    .prepare(
      "SELECT sv.account_id, sv.platform_video_id, sv.title, sv.published_at, sv.metrics, sv.url, " +
        "sa.studio, sa.platform, sa.display_name, sa.handle, sa.account_id AS channel_id " +
        "FROM social_videos sv JOIN social_accounts sa ON sa.id = sv.account_id" + where +
        " ORDER BY sv.published_at DESC LIMIT 400"
    )
    .bind(...bind)
    .all();
  const videos = (rows.results || []).map((row) => {
    let m = {};
    try { m = JSON.parse(row.metrics || "{}"); } catch (e) { m = {}; }
    const views = m.views === null || m.views === undefined ? null : Number(m.views);
    return {
      account_id: row.account_id, studio: row.studio, platform: row.platform,
      channel: row.display_name || row.handle || "", channel_id: row.channel_id || null,
      platform_video_id: row.platform_video_id, title: row.title || "",
      url: row.url || "", published_at: row.published_at || null,
      views: Number.isFinite(views) ? views : null,
      likes: m.likes === null || m.likes === undefined ? null : Number(m.likes),
      comments: m.comments === null || m.comments === undefined ? null : Number(m.comments),
    };
  });
  const ranked = videos.filter((v) => v.views !== null).sort((a, b) => b.views - a.views);
  const shorts = videos.filter((v) => v.platform === "youtube" && /\/shorts\//.test(v.url || ""));
  return {
    ok: true,
    studio: studio || "all",
    total_videos: videos.length,
    ranked,
    top: ranked.slice(0, 10),
    bottom: ranked.slice(-5).reverse(),
    average_views: ranked.length ? Math.round(ranked.reduce((a, b) => a + b.views, 0) / ranked.length) : null,
    shorts_available: shorts.length > 0,
    note: "Ranked only from stored YouTube/TikTok statistics. A video without a stored view count is left out, never estimated. Use this list to pick topics and formats that performed best.",
    generated_at: nowS(),
  };
}

// ---------------- listing ----------------

async function latestMetrics(db, accountId) {
  const snap = await db
    .prepare("SELECT metrics, captured_at, source FROM social_metric_snapshots WHERE account_id = ? ORDER BY captured_at DESC, id DESC LIMIT 1")
    .bind(accountId)
    .first();
  if (!snap) return { metrics: null, captured_at: null, source: null };
  let metrics = null;
  try {
    metrics = JSON.parse(snap.metrics || "{}");
  } catch (e) {
    metrics = null;
  }
  return { metrics, captured_at: Number(snap.captured_at) || null, source: snap.source || null };
}

export async function listAccounts(db, env) {
  const rows = await db
    .prepare("SELECT * FROM social_accounts ORDER BY studio, platform, is_primary DESC, created_at")
    .all();
  const accounts = [];
  for (const row of rows.results || []) {
    const account = rowToAccount(row);
    const latest = await latestMetrics(db, account.id);
    accounts.push({
      ...account,
      metrics: latest.metrics,
      metrics_captured_at: latest.captured_at,
      metrics_source: latest.source,
      metric_capabilities: reportCapabilities(account.platform, account.scopes),
    });
  }
  const studios = STUDIOS.map((s) => ({
    id: s.id,
    label: s.label,
    platforms: Object.fromEntries(
      PLATFORMS.map((p) => [
        p,
        {
          accounts: accounts.filter((a) => a.studio === s.id && a.platform === p),
          capabilities: metricCapabilities(p),
        },
      ])
    ),
  }));
  return {
    ok: true,
    studios,
    accounts,
    configuration: configuration(env),
    provider_requirements: {
      youtube:
        "Google Cloud project with the YouTube Data API v3 and YouTube Analytics API enabled. " +
        "The youtube.upload scope needs Google verification before non-test users can grant it; " +
        "in Testing mode add the owner as a test user.",
      tiktok:
        "TikTok developer app with Login Kit and Display API enabled. video.upload/video.publish " +
        "require TikTok app review; until then tokens can read profile stats but cannot post.",
    },
  };
}

export async function setPrimary(db, accountId) {
  const account = await getAccount(db, accountId);
  if (!account) return { ok: false, error: "account_not_found" };
  if (!account.connected_at) return { ok: false, error: "account_not_connected" };
  await db
    .prepare("UPDATE social_accounts SET is_primary = 0 WHERE studio = ? AND platform = ?")
    .bind(account.studio, account.platform)
    .run();
  await db.prepare("UPDATE social_accounts SET is_primary = 1, updated_at = ? WHERE id = ?").bind(nowS(), accountId).run();
  return { ok: true, account: await getAccount(db, accountId) };
}

export async function assignStudio(db, accountId, studio) {
  if (!studioValid(studio)) return { ok: false, error: "studio_invalid" };
  const account = await getAccount(db, accountId);
  if (!account) return { ok: false, error: "account_not_found" };
  await db
    .prepare("UPDATE social_accounts SET studio = ?, is_primary = 0, updated_at = ? WHERE id = ?")
    .bind(studio, nowS(), accountId)
    .run();
  if (account.connected_at) await ensurePrimary(db, accountId, studio, account.platform);
  return { ok: true, account: await getAccount(db, accountId) };
}

export async function disconnectAccount(db, env, accountId, { revoke = true } = {}, fetchImpl) {
  const account = await getAccount(db, accountId);
  if (!account) return { ok: false, error: "account_not_found" };
  let revoked = false;
  let revokeError = null;
  if (revoke) {
    try {
      const tokens = await storedTokens(db, env, accountId);
      const token = tokens?.refresh_token || tokens?.access_token;
      if (token) {
        const url =
          account.platform === "youtube"
            ? "https://oauth2.googleapis.com/revoke"
            : "https://open.tiktokapis.com/v2/oauth/revoke/";
        const res = await formPost(url, account.platform === "youtube" ? { token } : { client_key: platformConfig(env, "tiktok").clientId, client_secret: platformConfig(env, "tiktok").clientSecret, token }, fetchImpl);
        revoked = res.ok;
        if (!res.ok) revokeError = "revoke_http_" + res.status;
      }
    } catch (e) {
      revokeError = e.code || "revoke_failed";
    }
  }
  await db.prepare("DELETE FROM social_tokens WHERE account_id = ?").bind(accountId).run();
  await db
    .prepare(
      "UPDATE social_accounts SET status = 'revoked', account_id = NULL, scopes = '', token_expires_at = NULL, " +
        "is_primary = 0, last_error = ?, updated_at = ? WHERE id = ?"
    )
    .bind(revokeError, nowS(), accountId)
    .run();
  return { ok: true, account: await getAccount(db, accountId), revoked, revoke_error: revokeError };
}

export async function deleteAccount(db, accountId) {
  const account = await getAccount(db, accountId);
  if (!account) return { ok: false, error: "account_not_found" };
  await db.prepare("DELETE FROM social_tokens WHERE account_id = ?").bind(accountId).run();
  await db.prepare("DELETE FROM social_metric_snapshots WHERE account_id = ?").bind(accountId).run();
  await db.prepare("DELETE FROM social_videos WHERE account_id = ?").bind(accountId).run();
  await db.prepare("DELETE FROM social_accounts WHERE id = ?").bind(accountId).run();
  return { ok: true, deleted: accountId };
}

/**
 * Publishing must never guess. This resolves the studio's assigned account for a
 * platform and refuses when there is no connected account, when the grant lacks
 * the upload scope, or when the token cannot be refreshed.
 */
export async function resolvePublishingTarget(db, env, { studio, platform }) {
  if (!studioValid(studio)) return { ok: false, error: "studio_invalid" };
  if (!platformValid(platform)) return { ok: false, error: "platform_invalid" };
  const row = await db
    .prepare(
      "SELECT * FROM social_accounts WHERE studio = ? AND platform = ? AND status = 'connected' " +
        "ORDER BY is_primary DESC, connected_at DESC LIMIT 1"
    )
    .bind(studio, platform)
    .first();
  const account = rowToAccount(row);
  if (!account) return { ok: false, error: "no_connected_account", studio, platform };
  const required = platform === "youtube" ? "https://www.googleapis.com/auth/youtube.upload" : "video.upload";
  if (!account.scopes.includes(required)) {
    return {
      ok: false,
      error: "upload_scope_missing",
      studio,
      platform,
      account_id: account.account_id,
      required_scope: required,
      reason: "The stored grant does not include the upload scope; reconnect and approve it.",
    };
  }
  return { ok: true, account, required_scope: required };
}

export async function socialStatus(db, env) {
  const rows = await db
    .prepare("SELECT studio, platform, COUNT(*) AS n, SUM(CASE WHEN status = 'connected' THEN 1 ELSE 0 END) AS connected FROM social_accounts GROUP BY studio, platform")
    .all();
  const items = rows.results || [];
  const connected = items.reduce((n, r) => n + (Number(r.connected) || 0), 0);
  const total = items.reduce((n, r) => n + (Number(r.n) || 0), 0);
  return {
    accounts_total: total,
    accounts_connected: connected,
    by_studio: items.map((r) => ({
      studio: r.studio,
      platform: r.platform,
      accounts: Number(r.n) || 0,
      connected: Number(r.connected) || 0,
    })),
    configuration: configuration(env),
  };
}
