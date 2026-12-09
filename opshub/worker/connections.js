/**
 * Connections Centre: persistent, verifiable provider connections.
 *
 * Security rules enforced here:
 *  - OAuth state is 256-bit random, single-use, provider-bound and expires in
 *    10 minutes. A replayed, expired, unknown or mismatched state is refused
 *    before the authorization code is looked at.
 *  - PKCE (S256) is used for every provider that supports it, and the nonce is
 *    checked against the returned id_token for providers that issue one.
 *  - Access/refresh tokens are AES-GCM encrypted at rest and never returned by
 *    any dashboard endpoint, log line or redirect.
 *  - Secret-mode providers keep their credential in the Worker secret store;
 *    OpsHub stores only the verification result.
 *  - Disconnect revokes at the provider when the API supports it, then removes
 *    the local row. A local row never survives a completed disconnect.
 */

import { keyStatus, openJson, sealJson } from "./connection-crypto.js";
import { connectionReadiness } from "./lifecycle.js";
import {
  PROVIDERS,
  STATE_TTL_S,
  describeProvider,
  missingEnv,
  providerById,
  pkceChallenge,
} from "./providers.js";

const nowSec = () => Math.floor(Date.now() / 1000);
const STATE_BYTES = 32;
const VERIFY_STALE_S = 30 * 86400;
const AUTH_FAILURE = /reject|unauthor|invalid|forbidden|401|403|expired|revoked|credential|token/i;

/**
 * One truthful health label for every card. A configured key, an open docs URL
 * or a stored token is never enough: only a successful live provider call is
 * "healthy", and that label goes stale after 30 days.
 */
function healthFor(provider, row, { state, missing, encryption, now }) {
  if (missing.length) {
    return { status: "missing_credentials", reason: `Add ${missing.join(", ")} to the Worker secrets.` };
  }
  if (provider.unavailable) return { status: "unavailable", reason: provider.unavailable };
  if (provider.mode === "oauth" && !encryption.configured) {
    return { status: "unavailable", reason: encryption.reason };
  }
  const lastVerified = row && row.last_verified_at ? Number(row.last_verified_at) : 0;
  const errorText = row ? String(row.last_error || "") : "";
  if (row && row.status === "reauth_required") {
    return { status: "auth_failure", reason: errorText || "the provider rejected the stored grant" };
  }
  if (row && row.status === "error") {
    return {
      status: AUTH_FAILURE.test(errorText) ? "auth_failure" : "unavailable",
      reason: errorText || "the last live verification failed",
    };
  }
  if (row && row.status === "verified") {
    if (!lastVerified) return { status: "degraded", reason: "verified state has no verification time" };
    const age = Math.max(0, now - lastVerified);
    if (age > VERIFY_STALE_S) {
      return {
        status: "degraded",
        reason: `the last live verification was ${Math.floor(age / 86400)} days ago; verify again`,
      };
    }
    return { status: "healthy", reason: "a live provider call succeeded" };
  }
  if (row && row.token_ct) {
    return { status: "degraded", reason: "authorized, but no live provider call has verified it yet" };
  }
  if (provider.mode === "oauth") {
    return { status: "degraded", reason: "app credentials are set; no account is authorized yet" };
  }
  return { status: "degraded", reason: "credentials are configured; no live verification has succeeded" };
}

function randomToken(bytes) {
  let out = "";
  const buf = crypto.getRandomValues(new Uint8Array(bytes));
  for (const b of buf) out += String.fromCharCode(b);
  return btoa(out).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function safeJson(text) {
  try { return JSON.parse(text || "{}") || {}; } catch (e) { return {}; }
}

function parseList(text) {
  const value = safeJson(text);
  return Array.isArray(value) ? value.filter((v) => typeof v === "string") : [];
}

function publicCard(provider, row, env, origin) {
  const missing = missingEnv(provider, env);
  const encryption = keyStatus(env);
  const info = describeProvider(provider);
  const granted = row ? parseList(row.grants) : [];
  let state = "not_configured";
  let reason = "";

  if (missing.length) {
    state = "not_configured";
    reason = `Add ${missing.join(", ")} to the Worker secrets.`;
  } else if (provider.mode === "oauth" && !encryption.configured) {
    state = "blocked";
    reason = encryption.reason;
  } else if (row && row.status === "verified") {
    state = "verified";
  } else if (row && row.status === "reauth_required") {
    state = "reauth_required";
    reason = row.last_error || "the provider rejected the stored grant";
  } else if (row && row.status === "error") {
    state = "error";
    reason = row.last_error || "the last verification failed";
  } else if (row && row.token_ct) {
    state = "authorized";
    reason = row.last_error || "authorized, not verified yet";
  } else if (provider.mode === "oauth") {
    state = "available";
  } else {
    state = "ready";
  }

  const expiresAt = row && row.expires_at ? Number(row.expires_at) : null;
  const health = healthFor(provider, row, { state, missing, encryption, now: nowSec() });
  return {
    ...info,
    state,
    reason,
    health_status: health.status,
    health_reason: health.reason,
    health_checked_at:
      row && row.last_verified_at ? Number(row.last_verified_at)
        : row && row.updated_at ? Number(row.updated_at)
        : null,
    missing_env: missing,
    configured: missing.length === 0,
    account: row ? row.account || "" : "",
    granted_scopes: granted,
    granted_permissions: row ? parseList(row.permissions) : [],
    last_verified_at: row && row.last_verified_at ? Number(row.last_verified_at) : null,
    last_error: row ? String(row.last_error || "").slice(0, 300) : "",
    expires_at: expiresAt,
    expires_in_s: expiresAt ? Math.max(0, expiresAt - nowSec()) : null,
    callback_url:
      provider.mode === "oauth"
        ? `${String(env.HUB_PUBLIC_URL || origin || "").replace(/\/+$/, "")}/dashboard/connections/${provider.id}/callback`
        : "",
    can_connect: provider.mode === "oauth" && missing.length === 0 && encryption.configured,
    can_verify: missing.length === 0,
    can_disconnect: Boolean(row),
    connect_hint:
      provider.mode === "oauth"
        ? "Authorize once in the provider consent screen; OpsHub stores an encrypted refresh token."
        : provider.mode === "public"
          ? "Keyless provider: there is no credential to configure. Verify performs one live request."
          : `This provider uses a server-side secret. Add ${(provider.env || []).join(", ")} in Cloudflare → Workers → Settings → Variables and Secrets; the value is never entered in this dashboard.`,
    requirements: [
      ...(provider.setup || []),
      ...(missing.length ? [`Missing Worker secrets: ${missing.join(", ")}`] : []),
      ...(provider.blocked ? [`Limitation: ${provider.blocked}`] : []),
    ],
  };
}

export function createConnections(deps = {}) {
  const fetchImpl = deps.fetch || ((...args) => fetch(...args));
  const clock = deps.now || nowSec;

  const ready = new WeakMap();
  async function ensure(db) {
    if (ready.has(db)) return ready.get(db);
    const run = createTables(db).catch((e) => {
      ready.delete(db);
      throw e;
    });
    ready.set(db, run);
    return run;
  }

  async function createTables(db) {
    await db.prepare(
      "CREATE TABLE IF NOT EXISTS connections (provider TEXT PRIMARY KEY, mode TEXT, status TEXT, account TEXT, scopes TEXT, grants TEXT, permissions TEXT, token_ct TEXT, refresh_ct TEXT, expires_at INTEGER, last_verified_at INTEGER, last_error TEXT, metadata TEXT, created_at INTEGER, updated_at INTEGER)",
    ).run();
    await db.prepare(
      "CREATE TABLE IF NOT EXISTS connection_states (state TEXT PRIMARY KEY, provider TEXT NOT NULL, verifier TEXT, nonce TEXT, redirect_uri TEXT, created_at INTEGER, expires_at INTEGER, used INTEGER DEFAULT 0)",
    ).run();
    await db.prepare(
      "CREATE TABLE IF NOT EXISTS connection_events (id INTEGER PRIMARY KEY AUTOINCREMENT, provider TEXT, action TEXT, detail TEXT, created_at INTEGER)",
    ).run();
    await db.prepare("CREATE INDEX IF NOT EXISTS idx_connection_states_provider ON connection_states(provider)").run();
  }

  async function audit(db, provider, action, detail) {
    try {
      await db.prepare(
        "INSERT INTO connection_events (provider, action, detail, created_at) VALUES (?,?,?,?)",
      ).bind(provider, action, String(detail || "").slice(0, 300), clock()).run();
    } catch (e) { /* audit is best-effort, never blocks the flow */ }
  }

  async function getRow(db, provider) {
    return db.prepare("SELECT * FROM connections WHERE provider = ?").bind(provider).first();
  }

  async function saveRow(db, provider, patch) {
    const current = await getRow(db, provider);
    const now = clock();
    if (!current) {
      await db.prepare(
        "INSERT INTO connections (provider, mode, status, account, scopes, grants, permissions, token_ct, refresh_ct, expires_at, last_verified_at, last_error, metadata, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)",
      ).bind(
        provider,
        patch.mode || "oauth",
        patch.status || "connected",
        patch.account || "",
        JSON.stringify(patch.scopes || []),
        JSON.stringify(patch.grants || []),
        JSON.stringify(patch.permissions || []),
        patch.token_ct || null,
        patch.refresh_ct || null,
        patch.expires_at || null,
        patch.last_verified_at || null,
        patch.last_error || "",
        JSON.stringify(patch.metadata || {}),
        now,
        now,
      ).run();
      return;
    }
    await db.prepare(
      "UPDATE connections SET mode=?, status=?, account=?, scopes=?, grants=?, permissions=?, token_ct=?, refresh_ct=?, expires_at=?, last_verified_at=?, last_error=?, metadata=?, updated_at=? WHERE provider=?",
    ).bind(
      patch.mode || current.mode,
      patch.status || current.status,
      patch.account === undefined ? current.account : patch.account,
      JSON.stringify(patch.scopes === undefined ? parseList(current.scopes) : patch.scopes),
      JSON.stringify(patch.grants === undefined ? parseList(current.grants) : patch.grants),
      JSON.stringify(patch.permissions === undefined ? parseList(current.permissions) : patch.permissions),
      patch.token_ct === undefined ? current.token_ct : patch.token_ct,
      patch.refresh_ct === undefined ? current.refresh_ct : patch.refresh_ct,
      patch.expires_at === undefined ? current.expires_at : patch.expires_at,
      patch.last_verified_at === undefined ? current.last_verified_at : patch.last_verified_at,
      patch.last_error === undefined ? current.last_error : patch.last_error,
      JSON.stringify(patch.metadata === undefined ? safeJson(current.metadata) : patch.metadata),
      clock(),
      provider,
    ).run();
  }

  /** Read-only state for the dashboard. No token material leaves this module. */
  async function list(env, opts = {}) {
    const encryption = keyStatus(env);
    const cards = [];
    const db = env.DB;
    for (const provider of PROVIDERS) {
      let row = null;
      if (db) {
        try {
          await ensure(db);
          row = await getRow(db, provider.id);
        } catch (e) { row = null; }
      }
      cards.push(publicCard(provider, row, env, opts.origin));
    }
    // A connection only counts for a project when its live verification
    // succeeded. `projects` is what the command centre uses to say which engine
    // is missing what, instead of assuming a configured key is a working one.
    const verifiedIds = cards.filter((c) => c.state === "verified").map((c) => c.id);
    const projects = connectionReadiness(verifiedIds);
    return {
      generated_at: clock(),
      encryption: { configured: encryption.configured, reason: encryption.reason },
      providers: cards,
      projects,
      summary: {
        verified: verifiedIds,
        authorized: cards.filter((c) => ["authorized", "connected"].includes(c.state)).map((c) => c.id),
        blocked: cards.filter((c) => ["blocked", "reauth_required", "error"].includes(c.state)).map((c) => c.id),
        not_configured: cards.filter((c) => c.state === "not_configured").map((c) => c.id),
        ready: cards.filter((c) => ["available", "ready"].includes(c.state)).map((c) => c.id),
        projects_ready: projects.filter((p) => p.ready).map((p) => p.id),
        projects_incomplete: projects.filter((p) => !p.ready).map((p) => p.id),
        health: {
          healthy: cards.filter((c) => c.health_status === "healthy").map((c) => c.id),
          degraded: cards.filter((c) => c.health_status === "degraded").map((c) => c.id),
          missing_credentials: cards.filter((c) => c.health_status === "missing_credentials").map((c) => c.id),
          auth_failure: cards.filter((c) => c.health_status === "auth_failure").map((c) => c.id),
          unavailable: cards.filter((c) => c.health_status === "unavailable").map((c) => c.id),
        },
      },
    };
  }

  function callbackUrl(env, providerId, requestUrl) {
    const base = String(env.HUB_PUBLIC_URL || "").replace(/\/+$/, "");
    const origin = base || new URL(requestUrl).origin;
    return `${origin}/dashboard/connections/${providerId}/callback`;
  }

  /** Begin an OAuth grant. Returns the provider URL or an explicit refusal. */
  async function start({ env, providerId, requestUrl }) {
    const provider = providerById(providerId);
    if (!provider) return { status: 404, error: "unknown provider" };
    if (provider.mode !== "oauth") {
      return {
        status: 409,
        error: "this provider uses a server-side secret and cannot be authorized from the browser",
        missing_env: missingEnv(provider, env),
        setup: provider.setup,
      };
    }
    const missing = missingEnv(provider, env);
    if (missing.length) {
      return { status: 409, error: `provider app credentials are missing: ${missing.join(", ")}`, missing_env: missing };
    }
    const encryption = keyStatus(env);
    if (!encryption.configured) return { status: 409, error: encryption.reason };
    if (!env.DB) return { status: 503, error: "connection store is unavailable" };

    await ensure(env.DB);
    const state = randomToken(STATE_BYTES);
    const nonce = provider.nonce ? randomToken(24) : "";
    const verifier = provider.pkce ? randomToken(48) : "";
    const challenge = verifier ? await pkceChallenge(verifier) : "";
    const redirectUri = callbackUrl(env, providerId, requestUrl);
    const created = clock();
    await env.DB.prepare(
      "INSERT INTO connection_states (state, provider, verifier, nonce, redirect_uri, created_at, expires_at, used) VALUES (?,?,?,?,?,?,?,0)",
    ).bind(state, providerId, verifier, nonce, redirectUri, created, created + STATE_TTL_S).run();

    const clientId = provider.env[0] === "GOOGLE_CLIENT_ID" ? env.GOOGLE_CLIENT_ID
      : provider.env[0] === "TIKTOK_CLIENT_KEY" ? env.TIKTOK_CLIENT_KEY
      : env.META_APP_ID;
    const url = await provider.buildAuthorize({ clientId, redirectUri, state, nonce, challenge });
    return { status: 302, redirect: url };
  }

  /**
   * Validate a state row and consume it. Single use is enforced by a
   * conditional UPDATE, so two concurrent callbacks cannot both win.
   */
  async function takeState(db, { state, providerId }) {
    if (!state || String(state).length < 20) return { error: "missing or malformed OAuth state" };
    const row = await db.prepare("SELECT * FROM connection_states WHERE state = ?").bind(String(state)).first();
    if (!row) return { error: "unknown OAuth state" };
    if (row.provider !== providerId) return { error: "OAuth state belongs to a different provider" };
    if (Number(row.used) === 1) return { error: "OAuth state was already used (replay refused)" };
    if (Number(row.expires_at) <= clock()) return { error: "OAuth state expired; start the connection again" };
    const info = await db.prepare(
      "UPDATE connection_states SET used = 1 WHERE state = ? AND used = 0 AND expires_at > ?",
    ).bind(String(state), clock()).run();
    if (Number(info.meta && info.meta.changes) !== 1) return { error: "OAuth state was already consumed" };
    return { row };
  }

  async function storeTokens(env, provider, tokens, grants) {
    const tokenCt = await sealJson(env, provider.id, tokens);
    const refreshCt = tokens.refresh_token ? await sealJson(env, provider.id, { refresh_token: tokens.refresh_token }) : null;
    return { tokenCt, refreshCt };
  }

  async function readTokens(env, provider, row) {
    if (!row || !row.token_ct) return { error: "no stored grant" };
    try {
      const tokens = await openJson(env, provider.id, row.token_ct);
      return { tokens };
    } catch (e) {
      return { error: "stored grant could not be decrypted (was CONNECTIONS_ENCRYPTION_KEY rotated?)" };
    }
  }

  async function readRefreshToken(env, provider, row) {
    if (!row || !row.refresh_ct) return "";
    try {
      const sealed = await openJson(env, provider.id, row.refresh_ct);
      return String(sealed.refresh_token || "");
    } catch (e) {
      return "";
    }
  }

  async function finish({ env, providerId, query, requestUrl }) {
    const provider = providerById(providerId);
    if (!provider || provider.mode !== "oauth") return { status: 404, error: "unknown OAuth provider" };
    if (!env.DB) return { status: 503, error: "connection store is unavailable" };
    await ensure(env.DB);

    const state = String(query.state || "");
    const taken = await takeState(env.DB, { state, providerId });
    if (taken.error) return { status: 400, error: taken.error };

    if (query.error) {
      return { status: 400, error: `provider returned ${query.error}${query.error_description ? ": " + query.error_description : ""}` };
    }
    const code = String(query.code || "");
    if (!code) return { status: 400, error: "provider redirect did not include an authorization code" };

    const redirectUri = taken.row.redirect_uri || callbackUrl(env, providerId, requestUrl);
    const exchanged = await provider.exchange({
      env,
      code,
      redirectUri,
      verifier: taken.row.verifier || "",
      fetch: fetchImpl,
    });
    if (exchanged.error) {
      await audit(env.DB, providerId, "connect_failed", exchanged.error);
      return { status: 502, error: exchanged.error };
    }
    const tokens = exchanged.tokens;

    if (provider.nonce) {
      const claims = tokens.id_token ? decodeIdToken(tokens.id_token) : null;
      if (!claims) {
        await audit(env.DB, providerId, "connect_failed", "nonce could not be verified (no id_token)");
        return { status: 400, error: "provider did not return an id_token, so the nonce could not be verified" };
      }
      if (String(claims.nonce || "") !== String(taken.row.nonce || "")) {
        await audit(env.DB, providerId, "connect_failed", "nonce mismatch");
        return { status: 400, error: "nonce mismatch: the authorization response was not for this request" };
      }
    }

    const encrypted = await storeTokens(env, provider, tokens, tokens.scope ? tokens.scope.split(/[\s,]+/) : provider.scopes);
    let verified = { ok: false, error: "not verified yet" };
    try {
      verified = await provider.verify({ env, tokens, fetch: fetchImpl });
    } catch (e) {
      verified = { ok: false, error: "verification failed: " + (e && e.message ? e.message : "unknown error") };
    }

    await saveRow(env.DB, providerId, {
      mode: "oauth",
      status: verified.ok ? "verified" : "authorized",
      account: verified.ok ? verified.account || "" : "",
      scopes: provider.scopes,
      grants: tokens.scope ? tokens.scope.split(/[\s,]+/) : provider.scopes,
      permissions: provider.permissions,
      token_ct: encrypted.tokenCt,
      refresh_ct: encrypted.refreshCt,
      expires_at: tokens.expires_at,
      last_verified_at: verified.ok ? clock() : null,
      last_error: verified.ok ? "" : verified.error || "",
      metadata: { scope: tokens.scope || "", token_type: tokens.token_type || "Bearer" },
    });
    await audit(env.DB, providerId, "connect", verified.ok ? "authorized and verified" : "authorized, verification pending");
    return {
      status: 303,
      result: verified.ok ? "connected" : "authorized",
      account: verified.account || "",
      message: verified.ok
        ? `${provider.name} authorized and verified as ${verified.account || "account"}.`
        : `${provider.name} authorized, but verification failed: ${verified.error || "unknown error"}`,
    };
  }

  function decodeIdToken(token) {
    try {
      const part = String(token).split(".")[1];
      if (!part) return null;
      const padded = part.replace(/-/g, "+").replace(/_/g, "/") + "===".slice((part.length + 3) % 4);
      return JSON.parse(atob(padded));
    } catch (e) {
      return null;
    }
  }

  /** Refresh an expiring access token. Returns { tokens } or { error, invalid }. */
  async function refreshIfNeeded(env, provider, row) {
    const read = await readTokens(env, provider, row);
    if (read.error) return { error: read.error, invalid: true };
    const tokens = read.tokens;
    // Row expiry is authoritative when present: it is what /dashboard shows and
    // what an operator finds when a grant is about to lapse.
    const soonest = [Number(tokens.expires_at) || 0, Number(row.expires_at) || 0]
      .filter((v) => v > 0)
      .sort((a, b) => a - b)[0] || 0;
    const expiring = soonest > 0 && soonest - 60 <= clock();
    if (!expiring || !provider.refresh) return { tokens };
    const refreshToken = await readRefreshToken(env, provider, row);
    if (!refreshToken) return { tokens };
    const refreshed = await provider.refresh({ env, tokens, refreshToken, fetch: fetchImpl });
    if (refreshed.error) return { error: refreshed.error, invalid: refreshed.invalid === true };
    const next = { ...refreshed.tokens, refresh_token: refreshed.tokens.refresh_token || refreshToken };
    const encrypted = await storeTokens(env, provider, next);
    await saveRow(env.DB, provider.id, {
      token_ct: encrypted.tokenCt,
      refresh_ct: encrypted.refreshCt || row.refresh_ct,
      expires_at: next.expires_at,
    });
    return { tokens: next, refreshed: true };
  }

  /** Run a real provider call and persist the outcome. */
  async function verify({ env, providerId }) {
    const provider = providerById(providerId);
    if (!provider) return { status: 404, error: "unknown provider" };
    if (!env.DB) return { status: 503, error: "connection store is unavailable" };
    const missing = missingEnv(provider, env);
    if (missing.length) {
      return { status: 409, error: `missing Worker secrets: ${missing.join(", ")}`, missing_env: missing };
    }
    await ensure(env.DB);
    const row = await getRow(env.DB, providerId);

    let tokens = null;
    if (provider.mode === "oauth") {
      if (!row || !row.token_ct) return { status: 409, error: "not connected yet; authorize the provider first" };
      const fresh = await refreshIfNeeded(env, provider, row);
      if (fresh.error) {
        const status = fresh.invalid ? "reauth_required" : "error";
        await saveRow(env.DB, providerId, { status, last_error: fresh.error });
        await audit(env.DB, providerId, "verify_failed", fresh.error);
        return { status: 409, error: fresh.error, state: status, reauth_required: fresh.invalid === true };
      }
      tokens = fresh.tokens;
    }

    let result;
    try {
      result = await provider.verify({ env, tokens, fetch: fetchImpl });
    } catch (e) {
      result = { ok: false, error: "verification failed: " + (e && e.message ? e.message : "unknown error") };
    }

    if (result.ok) {
      await saveRow(env.DB, providerId, {
        mode: provider.mode,
        status: "verified",
        account: result.account || (row && row.account) || "",
        scopes: (row && parseList(row.scopes).length ? parseList(row.scopes) : provider.scopes),
        last_verified_at: clock(),
        last_error: "",
      });
      await audit(env.DB, providerId, "verify", "ok: " + (result.account || "account"));
      return {
        status: 200,
        state: "verified",
        provider: providerId,
        account: result.account || "",
        detail: result.detail || "provider accepted the credential",
        verified_at: clock(),
        missing_env: [],
      };
    }

    // Credentials are present here (missing secrets returned 409 above), so a
    // failed live call is an auth or availability fault, never "not configured".
    const failedStatus = "error";
    await saveRow(env.DB, providerId, {
      mode: provider.mode,
      status: failedStatus,
      last_error: result.error || "verification failed",
    });
    await audit(env.DB, providerId, "verify_failed", result.error || "verification failed");
    return {
      status: 409,
      state: failedStatus,
      provider: providerId,
      error: result.error || "provider rejected the credential",
      missing_env: missing,
    };
  }

  /** Revoke where possible, then always remove the stored grant. */
  async function disconnect({ env, providerId }) {
    const provider = providerById(providerId);
    if (!provider) return { status: 404, error: "unknown provider" };
    if (!env.DB) return { status: 503, error: "connection store is unavailable" };
    await ensure(env.DB);
    const row = await getRow(env.DB, providerId);
    if (!row) return { status: 404, error: "no stored connection for this provider" };

    let revoked = false;
    let detail = "no stored grant to revoke";
    if (provider.mode === "oauth" && row.token_ct && provider.revoke) {
      const read = await readTokens(env, provider, row);
      if (!read.error) {
        try {
          const res = await provider.revoke({ env, tokens: read.tokens, fetch: fetchImpl });
          revoked = res.ok === true;
          detail = res.detail || (revoked ? "revoked at provider" : "provider revoke failed");
        } catch (e) {
          detail = "provider revoke failed (" + (e && e.message ? e.message : "network error") + ")";
        }
      } else {
        detail = read.error;
      }
    }
    if (provider.mode === "secret") {
      detail = `local verification cleared; remove ${(provider.env || []).join(", ")} in Cloudflare to revoke the credential itself`;
    }

    await env.DB.prepare("DELETE FROM connections WHERE provider = ?").bind(providerId).run();
    await audit(env.DB, providerId, "disconnect", detail);
    return {
      status: 200,
      state: "disconnected",
      provider: providerId,
      revoked,
      detail,
      message: revoked
        ? `${provider.name} revoked at the provider and removed locally.`
        : `${provider.name} removed locally. ${detail}.`,
    };
  }

  return { ensure, list, start, finish, verify, disconnect, refreshIfNeeded, callbackUrl, opProviders: PROVIDERS };
}

export const connections = createConnections();
