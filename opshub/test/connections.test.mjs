/** Connections Centre: OAuth security, encrypted storage, refresh, verify, revoke. */
import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";

import { openJson, sealJson } from "../worker/connection-crypto.js";
import { PROVIDERS, pkceChallenge, providerById } from "../worker/providers.js";

const AUTH = "Basic b3BlcmF0b3I6ZGFzaGJvYXJkLXRlc3QtcGFzc3dvcmQ=";
const HEADERS = { authorization: AUTH, "content-type": "application/json" };
const KEY = btoa(String.fromCharCode(...new Uint8Array(32).fill(7)));

function d1(sqlite) {
  return {
    prepare(sql) {
      const stmt = sqlite.prepare(sql);
      const make = (params) => ({
        bind: (...more) => make([...params, ...more]),
        run: async () => {
          const info = stmt.run(...params);
          return { meta: { changes: Number(info.changes), last_row_id: Number(info.lastInsertRowid) } };
        },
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

const { default: app } = await import("../worker/index.js");

function envFor(sqlite, extra = {}) {
  return {
    DB: d1(sqlite),
    DASHBOARD_PASSWORD: "dashboard-test-password",
    CONNECTIONS_ENCRYPTION_KEY: KEY,
    GOOGLE_CLIENT_ID: "cid.apps.googleusercontent.com",
    GOOGLE_CLIENT_SECRET: "google-client-secret",
    HUB_PUBLIC_URL: "https://hub.example",
    ...extra,
  };
}

function json(body, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
}

function b64url(value) {
  return Buffer.from(JSON.stringify(value)).toString("base64url");
}

async function withFetch(stub, fn) {
  const real = globalThis.fetch;
  globalThis.fetch = stub;
  try {
    return await fn();
  } finally {
    globalThis.fetch = real;
  }
}

async function start(env, id = "google-youtube") {
  const res = await app.request(`/dashboard/connections/${id}/start`, { headers: HEADERS }, env);
  return res;
}

function redirectParams(res) {
  return new URL(res.headers.get("location") || "/", "https://hub.example").searchParams;
}

function stateRow(sqlite, state) {
  return sqlite.prepare("SELECT * FROM connection_states WHERE state = ?").get(state);
}

function googleRoutes({ nonce, onToken } = {}) {
  return async (url, init) => {
    const target = String(url);
    if (target.includes("oauth2.googleapis.com/token")) {
      if (onToken) onToken(init);
      const body = String(init.body || "");
      if (body.includes("grant_type=refresh_token")) {
        return json({ access_token: "at-refreshed", expires_in: 3600, token_type: "Bearer" });
      }
      return json({
        access_token: "at-live-token",
        refresh_token: "rt-live-token",
        expires_in: 3600,
        token_type: "Bearer",
        id_token: `header.${b64url({ nonce, sub: "google-sub-1", email: "operator@example.com" })}.signature`,
        scope: "openid email https://www.googleapis.com/auth/youtube.readonly https://www.googleapis.com/auth/youtube.upload",
      });
    }
    if (target.includes("openidconnect.googleapis.com")) {
      return json({ email: "operator@example.com", scope: "openid email" });
    }
    if (target.includes("youtube/v3/channels")) {
      return json({ items: [{ id: "chan-1", snippet: { title: "ParadisLabs Channel" } }] });
    }
    if (target.includes("oauth2.googleapis.com/revoke")) {
      return json({});
    }
    throw new Error("unexpected fetch: " + target);
  };
}

async function connectGoogle(env, sqlite) {
  const started = await start(env);
  assert.equal(started.status, 302);
  const authorize = new URL(started.headers.get("location"));
  const state = authorize.searchParams.get("state");
  const row = stateRow(sqlite, state);
  assert.ok(row, "state row should be persisted");
  const res = await withFetch(
    googleRoutes({ nonce: row.nonce }),
    () => app.request(`/dashboard/connections/google-youtube/callback?state=${encodeURIComponent(state)}&code=auth-code-1`, { headers: HEADERS }, env),
  );
  return { res, state, row, authorize };
}

describe("provider registry", () => {
  test("covers every provider the operator asked for", () => {
    const required = [
      "google-youtube", "tiktok", "meta", "postiz", "render", "github-actions",
      "groq", "gemini", "telegram", "oanda", "business-flip", "rwanda-hosting",
    ];
    for (const id of required) {
      assert.ok(providerById(id), "missing provider: " + id);
    }
    for (const provider of PROVIDERS) {
      assert.ok(provider.name && provider.summary, provider.id + " needs a name and summary");
      assert.ok(Array.isArray(provider.capabilities) && provider.capabilities.length, provider.id + " needs capabilities");
      assert.ok(Array.isArray(provider.permissions) && provider.permissions.length, provider.id + " needs declared permissions");
      assert.ok(Array.isArray(provider.setup) && provider.setup.length, provider.id + " needs setup steps");
      assert.ok(provider.docs && /^https:/.test(provider.docs), provider.id + " needs an https setup link");
    }
  });

  test("OANDA is explicitly read-only and never declares an order capability", () => {
    const oanda = providerById("oanda");
    const text = JSON.stringify({ p: oanda.permissions, c: oanda.capabilities }).toLowerCase();
    assert.ok(text.includes("read"));
    assert.ok(!text.includes("order placement"));
    assert.ok(!text.includes("execute trade"));
  });

  test("secret-only providers are marked as secret, never OAuth", () => {
    for (const id of ["postiz", "render", "github-actions", "groq", "gemini", "telegram", "oanda", "business-flip", "rwanda-hosting"]) {
      assert.equal(providerById(id).mode, "secret", id + " must not pretend to have an OAuth flow");
    }
    for (const id of ["google-youtube", "tiktok", "meta"]) {
      assert.equal(providerById(id).mode, "oauth");
    }
  });
});

describe("credential encryption", () => {
  test("seals with AES-GCM and refuses a different provider's ciphertext", async () => {
    const env = { CONNECTIONS_ENCRYPTION_KEY: KEY };
    const sealed = await sealJson(env, "google-youtube", { access_token: "at-secret-value" });
    assert.match(sealed, /^v1\./);
    assert.ok(!sealed.includes("at-secret-value"), "ciphertext must not embed the token");
    const opened = await openJson(env, "google-youtube", sealed);
    assert.equal(opened.access_token, "at-secret-value");
    await assert.rejects(() => openJson(env, "tiktok", sealed), "provider-bound associated data must fail");
  });

  test("refuses to operate without a valid 32-byte key", async () => {
    await assert.rejects(() => sealJson({}, "google-youtube", { a: 1 }));
    await assert.rejects(() => sealJson({ CONNECTIONS_ENCRYPTION_KEY: "short" }, "google-youtube", { a: 1 }));
    await assert.rejects(() => sealJson({ CONNECTIONS_ENCRYPTION_KEY: KEY }, "google-youtube", { a: 1 })
      .then((sealed) => openJson({ CONNECTIONS_ENCRYPTION_KEY: btoa(String.fromCharCode(...new Uint8Array(32).fill(9))) }, "google-youtube", sealed)));
  });
});

describe("connections listing", () => {
  test("requires the operator credential", async () => {
    const env = envFor(new DatabaseSync(":memory:"));
    const res = await app.request("/dashboard/connections", {}, env);
    assert.equal(res.status, 401);
  });

  test("reports setup requirements and encryption state per provider", async () => {
    const env = envFor(new DatabaseSync(":memory:"));
    const res = await app.request("/dashboard/connections", { headers: HEADERS }, env);
    assert.equal(res.status, 200);
    const data = await res.json();
    assert.equal(data.encryption.configured, true);
    const youtube = data.providers.find((p) => p.id === "google-youtube");
    assert.equal(youtube.state, "available");
    assert.equal(youtube.can_connect, true);
    const groq = data.providers.find((p) => p.id === "groq");
    assert.equal(groq.state, "not_configured");
    assert.deepEqual(groq.missing_env, ["GROQ_API_KEY"]);
    for (const card of data.providers) {
      assert.ok("capabilities" in card && "permissions" in card && "last_verified_at" in card);
      assert.ok("missing_env" in card && "requirements" in card && "connect_hint" in card);
    }
  });

  test("blocks OAuth without an encryption key rather than storing plaintext", async () => {
    const env = envFor(new DatabaseSync(":memory:"), { CONNECTIONS_ENCRYPTION_KEY: "" });
    const res = await app.request("/dashboard/connections", { headers: HEADERS }, env);
    const data = await res.json();
    assert.equal(data.encryption.configured, false);
    const youtube = data.providers.find((p) => p.id === "google-youtube");
    assert.equal(youtube.state, "blocked");
    assert.match(youtube.reason, /CONNECTIONS_ENCRYPTION_KEY/);
    const startRes = await start(env);
    assert.equal(startRes.status, 409);
  });
});

describe("OAuth authorization", () => {
  test("generates a single-use state, PKCE challenge and nonce", async () => {
    const sqlite = new DatabaseSync(":memory:");
    const env = envFor(sqlite);
    const res = await start(env);
    assert.equal(res.status, 302);
    const url = new URL(res.headers.get("location"));
    assert.equal(url.origin, "https://accounts.google.com");
    const state = url.searchParams.get("state");
    const challenge = url.searchParams.get("code_challenge");
    assert.ok(state.length >= 40, "state must be high entropy");
    assert.equal(url.searchParams.get("code_challenge_method"), "S256");
    assert.equal(url.searchParams.get("nonce"), stateRow(sqlite, state).nonce);
    assert.equal(url.searchParams.get("redirect_uri"), "https://hub.example/dashboard/connections/google-youtube/callback");
    const row = stateRow(sqlite, state);
    assert.ok(row.verifier.length >= 40);
    assert.equal(await pkceChallenge(row.verifier), challenge);
    assert.ok(row.expires_at > row.created_at);
    assert.equal(row.used, 0);
  });

  test("refuses to start when the provider app credentials are missing", async () => {
    const env = envFor(new DatabaseSync(":memory:"), { GOOGLE_CLIENT_SECRET: "" });
    const res = await start(env);
    assert.equal(res.status, 409);
    const data = await res.json();
    assert.deepEqual(data.missing_env, ["GOOGLE_CLIENT_SECRET"]);
    assert.equal(data.error, "provider app credentials are missing: GOOGLE_CLIENT_SECRET");
  });

  test("refuses browser authorization for secret-mode providers", async () => {
    const env = envFor(new DatabaseSync(":memory:"));
    const res = await start(env, "groq");
    assert.equal(res.status, 409);
    assert.match(await res.text(), /server-side secret/);
  });

  test("completes the grant, verifies it and never exposes token material", async () => {
    const sqlite = new DatabaseSync(":memory:");
    const env = envFor(sqlite);
    const { res, state } = await connectGoogle(env, sqlite);
    assert.equal(res.status, 303);
    const location = res.headers.get("location") || "";
    assert.match(location, /^\/dashboard\?/);
    assert.match(location, /result=connected/);
    assert.ok(!location.includes("at-live-token") && !location.includes("rt-live-token"));
    assert.ok(!location.includes("auth-code-1"));

    const row = sqlite.prepare("SELECT * FROM connections WHERE provider = ?").get("google-youtube");
    assert.equal(row.status, "verified");
    assert.equal(row.account, "ParadisLabs Channel");
    assert.match(row.token_ct, /^v1\./);
    assert.match(row.refresh_ct, /^v1\./);
    const dump = JSON.stringify(sqlite.prepare("SELECT * FROM connections").all());
    assert.ok(!dump.includes("at-live-token"));
    assert.ok(!dump.includes("rt-live-token"));
    assert.equal(stateRow(sqlite, state).used, 1);

    const listed = await app.request("/dashboard/connections", { headers: HEADERS }, env);
    const text = await listed.text();
    assert.ok(!text.includes("at-live-token") && !text.includes("rt-live-token"));
    const data = JSON.parse(text);
    const youtube = data.providers.find((p) => p.id === "google-youtube");
    assert.equal(youtube.state, "verified");
    assert.equal(youtube.account, "ParadisLabs Channel");
    assert.ok(youtube.granted_scopes.includes("https://www.googleapis.com/auth/youtube.upload"));
  });

  test("refuses a replayed state", async () => {
    const sqlite = new DatabaseSync(":memory:");
    const env = envFor(sqlite);
    const { state } = await connectGoogle(env, sqlite);
    const replay = await withFetch(
      googleRoutes({ nonce: "whatever" }),
      () => app.request(`/dashboard/connections/google-youtube/callback?state=${encodeURIComponent(state)}&code=auth-code-2`, { headers: HEADERS }, env),
    );
    assert.equal(replay.status, 303);
    const params = redirectParams(replay);
    assert.equal(params.get("result"), "error");
    assert.match(params.get("message"), /already used|already consumed/);
  });

  test("refuses a state presented to a different provider", async () => {
    const sqlite = new DatabaseSync(":memory:");
    const env = envFor(sqlite, { TIKTOK_CLIENT_KEY: "tk", TIKTOK_CLIENT_SECRET: "tks" });
    const started = await start(env);
    const state = new URL(started.headers.get("location")).searchParams.get("state");
    const res = await app.request(
      `/dashboard/connections/tiktok/callback?state=${encodeURIComponent(state)}&code=abc`,
      { headers: HEADERS },
      env,
    );
    assert.match(redirectParams(res).get("message"), /different provider/);
    assert.equal(stateRow(sqlite, state).used, 0, "a mismatched callback must not consume the state");
  });

  test("refuses an expired state", async () => {
    const sqlite = new DatabaseSync(":memory:");
    const env = envFor(sqlite);
    const stale = "s".repeat(48);
    sqlite.prepare(
      "CREATE TABLE connection_states (state TEXT PRIMARY KEY, provider TEXT NOT NULL, verifier TEXT, nonce TEXT, redirect_uri TEXT, created_at INTEGER, expires_at INTEGER, used INTEGER DEFAULT 0)",
    ).run();
    sqlite.prepare(
      "INSERT INTO connection_states (state, provider, verifier, nonce, redirect_uri, created_at, expires_at, used) VALUES (?,?,?,?,?,?,?,0)",
    ).run(stale, "google-youtube", "v", "n", "https://hub.example/cb", 1, 2);
    const res = await app.request(
      `/dashboard/connections/google-youtube/callback?state=${stale}&code=x`,
      { headers: HEADERS },
      env,
    );
    assert.match(redirectParams(res).get("message"), /expired/);
  });

  test("refuses when the id_token nonce does not match the request", async () => {
    const sqlite = new DatabaseSync(":memory:");
    const env = envFor(sqlite);
    const started = await start(env);
    const state = new URL(started.headers.get("location")).searchParams.get("state");
    const res = await withFetch(
      googleRoutes({ nonce: "attacker-nonce" }),
      () => app.request(`/dashboard/connections/google-youtube/callback?state=${encodeURIComponent(state)}&code=c`, { headers: HEADERS }, env),
    );
    assert.match(redirectParams(res).get("message"), /nonce mismatch/);
    assert.equal(sqlite.prepare("SELECT COUNT(*) AS n FROM connections").get().n, 0);
  });
});

describe("connection health truthfulness", () => {
  async function cards(env) {
    const res = await app.request("/dashboard/connections", { headers: HEADERS }, env);
    assert.equal(res.status, 200);
    return res.json();
  }
  const card = (data, id) => data.providers.find((p) => p.id === id);

  test("marks a missing secret as missing credentials, not a connection", async () => {
    const data = await cards(envFor(new DatabaseSync(":memory:")));
    const groq = card(data, "groq");
    assert.equal(groq.health_status, "missing_credentials");
    assert.match(groq.health_reason, /GROQ_API_KEY/);
    assert.notEqual(groq.state, "verified");
  });

  test("keeps a configured but unverified provider degraded", async () => {
    const data = await cards(envFor(new DatabaseSync(":memory:"), { TELEGRAM_BOT_TOKEN: "bot-token-value" }));
    const telegram = card(data, "telegram");
    assert.equal(telegram.state, "ready");
    assert.equal(telegram.health_status, "degraded");
    assert.match(telegram.health_reason, /no live verification/i);
  });

  test("marks an app with no authorized account degraded, not connected", async () => {
    const data = await cards(envFor(new DatabaseSync(":memory:")));
    const youtube = card(data, "google-youtube");
    assert.equal(youtube.state, "available");
    assert.equal(youtube.health_status, "degraded");
    assert.notEqual(youtube.health_status, "healthy");
  });

  test("marks a keyless endpoint degraded until a live request succeeds", async () => {
    const data = await cards(envFor(new DatabaseSync(":memory:")));
    assert.equal(card(data, "open-meteo").health_status, "degraded");
  });

  test("is healthy only after a real live call, and goes stale later", async () => {
    const sqlite = new DatabaseSync(":memory:");
    const env = envFor(sqlite, { TELEGRAM_BOT_TOKEN: "bot-token-value" });
    await withFetch(
      async () => json({ ok: true, result: { username: "opshub_bot", id: 1 } }),
      () => app.request("/dashboard/connections/telegram/verify", { method: "POST", headers: HEADERS }, env),
    );
    let data = await cards(env);
    assert.equal(card(data, "telegram").health_status, "healthy");
    assert.equal(card(data, "telegram").state, "verified");

    const old = Math.floor(Date.now() / 1000) - 31 * 86400;
    sqlite.prepare("UPDATE connections SET last_verified_at = ? WHERE provider = 'telegram'").run(old);
    data = await cards(env);
    const telegram = card(data, "telegram");
    assert.equal(telegram.health_status, "degraded");
    assert.match(telegram.health_reason, /verify again/);
  });

  test("reports an authentication failure instead of missing credentials", async () => {
    const sqlite = new DatabaseSync(":memory:");
    const env = envFor(sqlite, { TELEGRAM_BOT_TOKEN: "bot-token-value" });
    const res = await withFetch(
      async () => json({ ok: false, description: "Unauthorized" }, 401),
      () => app.request("/dashboard/connections/telegram/verify", { method: "POST", headers: HEADERS }, env),
    );
    assert.equal(res.status, 409);
    const data = await cards(env);
    const telegram = card(data, "telegram");
    assert.equal(telegram.state, "error");
    assert.equal(telegram.health_status, "auth_failure");
    assert.match(telegram.health_reason, /Unauthorized/);
  });

  test("marks a provider with no backing service unavailable", async () => {
    const data = await cards(envFor(new DatabaseSync(":memory:"), { RENDER_API_KEY: "render-key-value" }));
    const rwanda = card(data, "rwanda-hosting");
    assert.equal(rwanda.health_status, "unavailable");
    assert.match(rwanda.health_reason, /repository/i);
    assert.ok(!JSON.stringify(data).includes("render-key-value"));
  });

  test("publishes one health label per provider and consistent summary counts", async () => {
    const data = await cards(envFor(new DatabaseSync(":memory:"), { TELEGRAM_BOT_TOKEN: "bot-token-value" }));
    const allowed = new Set(["healthy", "degraded", "missing_credentials", "auth_failure", "unavailable"]);
    for (const provider of data.providers) {
      assert.ok(allowed.has(provider.health_status), provider.id + " has no truthful health label");
      assert.ok(provider.health_reason.length > 0, provider.id + " must explain its health");
    }
    const health = data.summary.health;
    const total = Object.values(health).reduce((n, list) => n + list.length, 0);
    assert.equal(total, data.providers.length, "every provider appears in exactly one health bucket");
  });
});

describe("verification, refresh and disconnect", () => {
  test("verifies with a live provider call and records the timestamp", async () => {
    const sqlite = new DatabaseSync(":memory:");
    const env = envFor(sqlite);
    await connectGoogle(env, sqlite);
    sqlite.prepare("UPDATE connections SET last_verified_at = NULL WHERE provider = ?").run("google-youtube");
    const res = await withFetch(
      googleRoutes({ nonce: "unused" }),
      () => app.request("/dashboard/connections/google-youtube/verify", { method: "POST", headers: HEADERS }, env),
    );
    assert.equal(res.status, 200);
    const data = await res.json();
    assert.equal(data.state, "verified");
    assert.equal(data.account, "ParadisLabs Channel");
    const row = sqlite.prepare("SELECT * FROM connections WHERE provider = ?").get("google-youtube");
    assert.ok(row.last_verified_at > 0);
  });

  test("reports a provider rejection honestly and keeps it out of verified", async () => {
    const sqlite = new DatabaseSync(":memory:");
    const env = envFor(sqlite);
    await connectGoogle(env, sqlite);
    sqlite.prepare("UPDATE connections SET last_verified_at = NULL WHERE provider = ?").run("google-youtube");
    const res = await withFetch(
      async () => json({ error: { code: 401, message: "invalid credentials" } }, 401),
      () => app.request("/dashboard/connections/google-youtube/verify", { method: "POST", headers: HEADERS }, env),
    );
    assert.equal(res.status, 409);
    const data = await res.json();
    assert.equal(data.state, "error");
    const row = sqlite.prepare("SELECT * FROM connections WHERE provider = ?").get("google-youtube");
    assert.equal(row.status, "error");
    assert.equal(row.last_verified_at, null);
  });

  test("refreshes an expiring token before verifying", async () => {
    const sqlite = new DatabaseSync(":memory:");
    const env = envFor(sqlite);
    await connectGoogle(env, sqlite);
    const before = sqlite.prepare("SELECT token_ct, expires_at FROM connections WHERE provider = ?").get("google-youtube");
    sqlite.prepare("UPDATE connections SET expires_at = ? WHERE provider = ?").run(1, "google-youtube");
    let sawRefresh = false;
    const res = await withFetch(
      googleRoutes({ onToken: (init) => { if (String(init.body).includes("grant_type=refresh_token")) sawRefresh = true; } }),
      () => app.request("/dashboard/connections/google-youtube/verify", { method: "POST", headers: HEADERS }, env),
    );
    assert.equal(res.status, 200);
    assert.equal(sawRefresh, true, "an expiring token must be refreshed server-side");
    const after = sqlite.prepare("SELECT token_ct, expires_at FROM connections WHERE provider = ?").get("google-youtube");
    assert.notEqual(after.token_ct, before.token_ct);
    assert.ok(after.expires_at > Math.floor(Date.now() / 1000));
  });

  test("revokes at the provider and deletes the local grant", async () => {
    const sqlite = new DatabaseSync(":memory:");
    const env = envFor(sqlite);
    await connectGoogle(env, sqlite);
    let revoked = false;
    const res = await withFetch(
      async (url) => {
        if (String(url).includes("/revoke")) { revoked = true; return json({}); }
        throw new Error("unexpected fetch");
      },
      () => app.request("/dashboard/connections/google-youtube/disconnect", { method: "POST", headers: HEADERS }, env),
    );
    assert.equal(res.status, 200);
    const data = await res.json();
    assert.equal(data.revoked, true);
    assert.equal(revoked, true);
    assert.equal(sqlite.prepare("SELECT COUNT(*) AS n FROM connections").get().n, 0);
  });

  test("still deletes locally when the provider revoke fails", async () => {
    const sqlite = new DatabaseSync(":memory:");
    const env = envFor(sqlite);
    await connectGoogle(env, sqlite);
    const res = await withFetch(
      async () => { throw new TypeError("revoke endpoint down"); },
      () => app.request("/dashboard/connections/google-youtube/disconnect", { method: "POST", headers: HEADERS }, env),
    );
    assert.equal(res.status, 200);
    const data = await res.json();
    assert.equal(data.revoked, false);
    assert.match(data.detail, /revoke/);
    assert.match(data.message, /removed locally/);
    assert.equal(sqlite.prepare("SELECT COUNT(*) AS n FROM connections").get().n, 0);
  });

  test("verifies a secret-mode provider with a real API call", async () => {
    const sqlite = new DatabaseSync(":memory:");
    const env = envFor(sqlite, { TELEGRAM_BOT_TOKEN: "bot-token-value" });
    const ok = await withFetch(
      async () => json({ ok: true, result: { username: "opshub_bot", id: 1 } }),
      () => app.request("/dashboard/connections/telegram/verify", { method: "POST", headers: HEADERS }, env),
    );
    assert.equal(ok.status, 200);
    const data = await ok.json();
    assert.equal(data.state, "verified");
    assert.equal(data.account, "@opshub_bot");

    const bad = await withFetch(
      async () => json({ ok: false, description: "Unauthorized" }, 401),
      () => app.request("/dashboard/connections/telegram/verify", { method: "POST", headers: HEADERS }, env),
    );
    assert.equal(bad.status, 409);
    const listed = await app.request("/dashboard/connections", { headers: HEADERS }, env);
    const text = await listed.text();
    assert.ok(!text.includes("bot-token-value"));
  });

  test("refuses verification for a provider with missing secrets", async () => {
    const env = envFor(new DatabaseSync(":memory:"));
    const res = await app.request("/dashboard/connections/groq/verify", { method: "POST", headers: HEADERS }, env);
    assert.equal(res.status, 409);
    const data = await res.json();
    assert.deepEqual(data.missing_env, ["GROQ_API_KEY"]);
  });

  test("blocks cross-origin mutation requests", async () => {
    const sqlite = new DatabaseSync(":memory:");
    const env = envFor(sqlite);
    await connectGoogle(env, sqlite);
    const res = await app.request("/dashboard/connections/google-youtube/disconnect", {
      method: "POST",
      headers: { ...HEADERS, origin: "https://evil.example" },
    }, env);
    assert.equal(res.status, 403);
    assert.equal(sqlite.prepare("SELECT COUNT(*) AS n FROM connections").get().n, 1);
  });
});
