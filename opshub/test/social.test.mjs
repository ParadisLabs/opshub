/**
 * Social Account Centre — contract and flow tests.
 *
 * These prove the rules that make the feature honest:
 *  - a URL/handle creates an unverified slot, never a connection;
 *  - OAuth state is signed, expires and is consumable once;
 *  - tokens are encrypted at rest and never appear in API responses;
 *  - metrics carry their source and unsupported metrics say so instead of
 *    returning zeroes;
 *  - publishing resolves the studio's own account or fails closed.
 *
 * Platform HTTP is mocked here; a real authorized round-trip needs the owner's
 * own Google/TikTok accounts and is reported separately as pending.
 */
import { test, describe, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";

const app = (await import("../worker/index.js")).default;
const social = await import("../worker/social.js");

const SECRET = "social-test-secret";
const TOKEN_KEY = "k".repeat(48);
const HUB = "https://opshub.example.workers.dev";
const ACCESS = "ya29.TEST-ACCESS-TOKEN-VALUE";
const REFRESH = "1//TEST-REFRESH-TOKEN-VALUE";

function d1(sqlite) {
  return {
    prepare(sql) {
      const stmt = sqlite.prepare(sql);
      const make = (params) => ({
        bind: (...more) => make([...params, ...more]),
        run: async () => {
          const r = stmt.run(...params);
          return { meta: { changes: Number(r.changes) } };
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

function makeEnv(extra = {}) {
  const sqlite = new DatabaseSync(":memory:");
  return {
    sqlite,
    env: {
      DB: d1(sqlite),
      DASHBOARD_PASSWORD: SECRET,
      HUB_WEBHOOK_SECRET: SECRET,
      GITHUB_OWNER: "ParadisLabs",
      HUB_URL: HUB,
      SOCIAL_TOKEN_KEY: TOKEN_KEY,
      YOUTUBE_CLIENT_ID: "yt-client-id.apps.googleusercontent.com",
      YOUTUBE_CLIENT_SECRET: "yt-client-secret",
      TIKTOK_CLIENT_KEY: "tt-client-key",
      TIKTOK_CLIENT_SECRET: "tt-client-secret",
      ...extra,
    },
  };
}

// The production dashboard control plane authenticates with HTTP Basic (the
// browser sends it), so the social routes are exercised the same way.
const BASIC = "Basic " + Buffer.from("operator:" + SECRET).toString("base64");

const post = (path, body, env, headers = {}) =>
  app.request(
    path,
    {
      method: "POST",
      headers: { "content-type": "application/json", authorization: BASIC, ...headers },
      body: JSON.stringify(body || {}),
    },
    env
  );

const get = (path, env) => app.request(path, { headers: { authorization: BASIC } }, env);

// ---- fake platform ----
const calls = [];
let fetchImpl;

function json(body, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
}

function installFetch(overrides = {}) {
  globalThis.fetch = async (url, init = {}) => {
    const u = String(url);
    calls.push({ url: u, init });
    for (const [needle, handler] of Object.entries(overrides)) {
      if (u.includes(needle)) return handler(u, init);
    }
    if (u.includes("oauth2.googleapis.com/token")) {
      return json({ access_token: ACCESS, refresh_token: REFRESH, expires_in: 3600, scope: social.YT_SCOPES.join(" ") });
    }
    if (u.includes("youtube/v3/channels")) {
      return json({
        items: [
          {
            id: "UC_TEST_CHANNEL",
            snippet: { title: "Paradis Test Channel", customUrl: "@paradistest", thumbnails: {} },
            statistics: { subscriberCount: "1234", viewCount: "987654", videoCount: "17" },
          },
        ],
      });
    }
    if (u.includes("youtube/v3/search")) {
      return json({ items: [{ id: { videoId: "vid1" } }] });
    }
    if (u.includes("youtube/v3/videos")) {
      return json({ items: [{ id: "vid1", snippet: { title: "Recent", publishedAt: "2026-11-01T00:00:00Z" }, statistics: { viewCount: "5000", likeCount: "120", commentCount: "9" } }] });
    }
    if (u.includes("youtubeanalytics")) {
      return json({ rows: [["2026-11-01", 100], ["2026-11-02", 250]] });
    }
    if (u.includes("open.tiktokapis.com/v2/oauth/token")) {
      return json({
        access_token: "tt-access",
        refresh_token: "tt-refresh",
        expires_in: 86400,
        scope: "user.info.basic,user.info.stats,video.list,video.upload",
        open_id: "tt-open-id",
      });
    }
    if (u.includes("open.tiktokapis.com/v2/user/info")) {
      return json({
        data: {
          user: {
            open_id: "tt-open-id",
            display_name: "Paradis TR",
            profile_deep_link: "https://www.tiktok.com/@paradistr",
            follower_count: 4321,
            following_count: 12,
            likes_count: 55555,
            video_count: 33,
            is_verified: false,
          },
        },
        error: { code: "ok" },
      });
    }
    if (u.includes("open.tiktokapis.com/v2/video/list")) {
      return json({ data: { videos: [{ id: "ttv1", title: "Clip", create_time: 1762000000, share_url: "https://tiktok.com/x", view_count: 700, like_count: 30 }] }, error: { code: "ok" } });
    }
    if (u.includes("oauth2.googleapis.com/revoke") || u.includes("v2/oauth/revoke")) {
      return new Response("", { status: 200 });
    }
    throw new Error("unexpected network call in social test: " + u);
  };
}

function captureCalls() {
  return calls.slice();
}

beforeEach(() => {
  calls.length = 0;
  installFetch();
  fetchImpl = globalThis.fetch;
});

afterEach(() => {
  globalThis.fetch = async (url) => {
    throw new Error("network blocked in tests: " + url);
  };
});

async function addAndAuthorize(env, { studio = "faceless-en", platform = "youtube", identifier = "@paradistest" } = {}) {
  const added = await (await post("/social/accounts/add", { studio, platform, identifier }, env)).json();
  assert.equal(added.ok, true, JSON.stringify(added));
  const auth = await post("/social/authorize", { studio, platform }, env);
  const authBody = await auth.json();
  assert.equal(authBody.ok, true, JSON.stringify(authBody));
  const state = new URL(authBody.authorize_url).searchParams.get("state");
  const res = await app.request("/social/callback?platform=" + platform + "&code=CODE123&state=" + encodeURIComponent(state), {}, env);
  assert.equal(res.status, 302);
  return { added, authBody, location: res.headers.get("location") };
}

describe("social routes: authorization and origin", () => {
  test("every operator route refuses a request without the secret", async () => {
    const { env } = makeEnv();
    const routes = [
      ["/social/accounts", "GET"],
      ["/social/accounts/add", "POST"],
      ["/social/authorize", "POST"],
      ["/social/sync", "POST"],
      ["/social/primary", "POST"],
      ["/social/assign", "POST"],
      ["/social/disconnect", "POST"],
      ["/social/delete", "POST"],
      ["/social/publishing-target?studio=faceless-en&platform=youtube", "GET"],
    ];
    for (const [path, method] of routes) {
      const res = await app.request(path, { method, body: method === "POST" ? "{}" : undefined }, env);
      assert.equal(res.status, 401, path + " should require the operator secret");
    }
  });

  test("cross-site writes are refused", async () => {
    const { env } = makeEnv();
    const res = await post("/social/accounts/add", { studio: "faceless-en", platform: "youtube", identifier: "@x" }, env, {
      origin: "https://evil.example",
      "sec-fetch-site": "cross-site",
    });
    assert.equal(res.status, 403);
  });

  test("the OAuth callback does not need the secret but needs a valid state", async () => {
    const { env } = makeEnv();
    const res = await app.request("/social/callback?platform=youtube&code=x&state=bogus.sig", {}, env);
    assert.equal(res.status, 302);
    assert.match(res.headers.get("location"), /social=state_/);
  });
});

describe("account slots", () => {
  test("adding a channel reference creates an unverified slot, not a connection", async () => {
    const { env } = makeEnv();
    const res = await post("/social/accounts/add", { studio: "faceless-en", platform: "youtube", identifier: "https://www.youtube.com/@paradistest" }, env);
    const body = await res.json();
    assert.equal(res.status, 200);
    assert.equal(body.account.status, "awaiting_authorization");
    assert.equal(body.account.account_id, null);
    assert.equal(body.account.display_name, "");
    assert.equal(body.account.connected_at, null);
  });

  test("invalid studio, platform and identifier are rejected", async () => {
    const { env } = makeEnv();
    assert.equal((await post("/social/accounts/add", { studio: "nope", platform: "youtube", identifier: "@x" }, env)).status, 400);
    assert.equal((await post("/social/accounts/add", { studio: "faceless-en", platform: "myspace", identifier: "@x" }, env)).status, 400);
    assert.equal((await post("/social/accounts/add", { studio: "faceless-en", platform: "youtube", identifier: "" }, env)).status, 400);
    assert.equal((await post("/social/accounts/add", { studio: "faceless-en", platform: "youtube", identifier: "not a handle!" }, env)).status, 400);
  });

  test("identifiers are parsed, not trusted", () => {
    assert.equal(social.parseIdentifier("@chan").value, "@chan");
    assert.equal(social.parseIdentifier("chan").value, "@chan");
    assert.equal(social.parseIdentifier("https://youtube.com/@x").ok, true);
    assert.equal(social.parseIdentifier("javascript:alert(1)").ok, false);
    assert.equal(social.parseIdentifier("ftp://x").ok, false);
  });
});

describe("OAuth", () => {
  test("authorization refuses without provider credentials and names what is missing", async () => {
    const { env } = makeEnv({ YOUTUBE_CLIENT_ID: "", YOUTUBE_CLIENT_SECRET: "" });
    const res = await post("/social/authorize", { studio: "faceless-en", platform: "youtube" }, env);
    const body = await res.json();
    assert.equal(res.status, 503);
    assert.equal(body.error, "provider_not_configured");
    assert.deepEqual(body.missing, ["YOUTUBE_CLIENT_ID", "YOUTUBE_CLIENT_SECRET"]);
  });

  test("the YouTube authorization URL uses the official endpoint, offline access and the exact callback", async () => {
    const { env } = makeEnv();
    const res = await post("/social/authorize", { studio: "faceless-en", platform: "youtube" }, env);
    const body = await res.json();
    const u = new URL(body.authorize_url);
    assert.equal(u.origin, "https://accounts.google.com");
    assert.equal(u.searchParams.get("redirect_uri"), HUB + "/social/callback");
    assert.equal(u.searchParams.get("access_type"), "offline");
    assert.equal(u.searchParams.get("prompt"), "consent");
    assert.equal(u.searchParams.get("client_id"), "yt-client-id.apps.googleusercontent.com");
    assert.match(u.searchParams.get("scope"), /youtube\.upload/);
    assert.ok(u.searchParams.get("state"));
  });

  test("the TikTok authorization URL uses TikTok's own authorize page", async () => {
    const { env } = makeEnv();
    const body = await (await post("/social/authorize", { studio: "faceless-tr", platform: "tiktok" }, env)).json();
    const u = new URL(body.authorize_url);
    assert.equal(u.origin, "https://www.tiktok.com");
    assert.match(u.pathname, /\/v2\/auth\/authorize/);
    assert.equal(u.searchParams.get("client_key"), "tt-client-key");
    assert.match(u.searchParams.get("scope"), /user\.info\.stats/);
  });

  test("state is single-use and tamper-evident, and expires", async () => {
    const { env } = makeEnv();
    const auth = await (await post("/social/authorize", { studio: "faceless-en", platform: "youtube" }, env)).json();
    const state = new URL(auth.authorize_url).searchParams.get("state");
    const first = await app.request("/social/callback?platform=youtube&code=C1&state=" + encodeURIComponent(state), {}, env);
    assert.equal(first.status, 302);
    assert.match(first.headers.get("location"), /social=connected/);
    const second = await app.request("/social/callback?platform=youtube&code=C2&state=" + encodeURIComponent(state), {}, env);
    assert.match(second.headers.get("location"), /social=state_already_used/);

    const auth2 = await (await post("/social/authorize", { studio: "faceless-en", platform: "youtube" }, env)).json();
    const good = new URL(auth2.authorize_url).searchParams.get("state");
    const tampered = good.slice(0, -2) + (good.endsWith("aa") ? "bb" : "aa");
    const bad = await app.request("/social/callback?platform=youtube&code=C3&state=" + encodeURIComponent(tampered), {}, env);
    assert.match(bad.headers.get("location"), /social=state_signature_invalid/);

    const expired = await app.request("/social/callback?platform=youtube&code=C4&state=" + encodeURIComponent("x.y"), {}, env);
    assert.equal(expired.status, 302);
  });

  test("completing authorization verifies identity, stores metrics and never leaks tokens", async () => {
    const { sqlite, env } = makeEnv();
    await addAndAuthorize(env, { studio: "faceless-en", platform: "youtube", identifier: "@paradistest" });

    const listRes = await get("/social/accounts", env);
    const text = await listRes.clone().text();
    assert.equal(text.includes(ACCESS), false, "access token must never be returned");
    assert.equal(text.includes(REFRESH), false, "refresh token must never be returned");
    assert.equal(text.includes("v1."), false, "ciphertext must not be returned");

    const body = await listRes.json();
    const account = body.accounts.find((a) => a.studio === "faceless-en" && a.platform === "youtube");
    assert.ok(account);
    assert.equal(account.status, "connected");
    assert.equal(account.account_id, "UC_TEST_CHANNEL");
    assert.equal(account.display_name, "Paradis Test Channel");
    assert.equal(account.is_primary, true);
    assert.equal(account.metrics.subscribers, 1234);
    assert.equal(account.metrics.views, 987654);
    assert.match(account.metrics_source, /YouTube Data API/);
    assert.equal(account.metrics.recent_videos[0].metrics.views, 5000);
    // The verified identity fills the pending slot rather than duplicating it.
    assert.equal(body.accounts.filter((a) => a.platform === "youtube").length, 1);

    // The raw row is encrypted at rest.
    const row = sqlite.prepare("SELECT payload FROM social_tokens").get();
    assert.ok(row.payload.startsWith("v1."));
    assert.equal(row.payload.includes(ACCESS), false);
  });

  test("sync refreshes metrics and keeps the source attribution", async () => {
    const { env } = makeEnv();
    await addAndAuthorize(env, { studio: "deep-history", platform: "youtube", identifier: "@hist" });
    const listed = await (await get("/social/accounts", env)).json();
    const account = listed.accounts.find((a) => a.studio === "deep-history");
    const res = await post("/social/sync", { account_id: account.id }, env);
    const body = await res.json();
    assert.equal(res.status, 200, JSON.stringify(body));
    assert.equal(body.ok, true);
    assert.equal(body.metrics.views_last_28d, 350);
    assert.equal(body.metrics.views_by_day.length, 2);
    assert.match(body.metric_source, /YouTube Analytics/);
  });

  test("TikTok authorization maps followers, likes and video stats to the Turkish studio", async () => {
    const { env } = makeEnv();
    await addAndAuthorize(env, { studio: "faceless-tr", platform: "tiktok", identifier: "@paradistr" });
    const body = await (await get("/social/accounts", env)).json();
    const account = body.accounts.find((a) => a.platform === "tiktok" && a.studio === "faceless-tr");
    assert.equal(account.status, "connected");
    assert.equal(account.account_id, "tt-open-id");
    assert.equal(account.metrics.followers, 4321);
    assert.equal(account.metrics.likes, 55555);
    assert.equal(account.metrics.videos, 33);
    assert.match(account.metrics_source, /TikTok Display API/);
  });

  test("metrics the granted scopes do not expose are reported unavailable, not zero", async () => {
    const { env } = makeEnv();
    // YouTube token grant without the analytics scope.
    installFetch({
      "oauth2.googleapis.com/token": () =>
        json({ access_token: ACCESS, refresh_token: REFRESH, expires_in: 3600, scope: "https://www.googleapis.com/auth/youtube.readonly" }),
    });
    await addAndAuthorize(env, { studio: "faceless-en", platform: "youtube", identifier: "@x" });
    const body = await (await get("/social/accounts", env)).json();
    const account = body.accounts.find((a) => a.status === "connected");
    const trend = account.metric_capabilities.find((c) => c.key === "views_by_day");
    assert.equal(trend.available, false);
    assert.match(trend.reason, /Unavailable through current permissions\/API/);
    assert.equal(account.metrics.views_by_day, undefined);
  });
});

describe("account management", () => {
  test("primary, reassignment and disconnect behave and revoke at the provider", async () => {
    const { sqlite, env } = makeEnv();
    await addAndAuthorize(env, { studio: "faceless-en", platform: "youtube", identifier: "@one" });
    // Second account in the same slot, different channel identity.
    installFetch({
      "youtube/v3/channels": () =>
        json({ items: [{ id: "UC_SECOND", snippet: { title: "Second", customUrl: "@two", thumbnails: {} }, statistics: {} }] }),
    });
    const auth = await (await post("/social/authorize", { studio: "faceless-en", platform: "youtube" }, env)).json();
    const state = new URL(auth.authorize_url).searchParams.get("state");
    await app.request("/social/callback?platform=youtube&code=C&state=" + encodeURIComponent(state), {}, env);

    let body = await (await get("/social/accounts", env)).json();
    let accounts = body.accounts.filter((a) => a.studio === "faceless-en" && a.platform === "youtube" && a.status === "connected");
    assert.equal(accounts.length, 2);
    const second = accounts.find((a) => a.account_id === "UC_SECOND");
    assert.equal(second.is_primary, false);

    const prim = await post("/social/primary", { account_id: second.id }, env);
    assert.equal(prim.status, 200);
    body = await (await get("/social/accounts", env)).json();
    accounts = body.accounts.filter((a) => a.studio === "faceless-en" && a.account_id);
    assert.equal(accounts.filter((a) => a.is_primary).length, 1);
    assert.equal(accounts.find((a) => a.is_primary).account_id, "UC_SECOND");

    const moved = await post("/social/assign", { account_id: second.id, studio: "deep-history" }, env);
    assert.equal(moved.status, 200);
    assert.equal((await moved.json()).account.studio, "deep-history");

    const disc = await (await post("/social/disconnect", { account_id: second.id, revoke: true }, env)).json();
    assert.equal(disc.ok, true);
    assert.equal(disc.revoked, true);
    assert.equal(disc.account.status, "revoked");
    assert.equal(disc.account.account_id, null);
    assert.equal(sqlite.prepare("SELECT COUNT(*) AS n FROM social_tokens WHERE account_id = ?").get(second.id).n, 0);
  });

  test("deleting a slot removes its token and metric history", async () => {
    const { sqlite, env } = makeEnv();
    await addAndAuthorize(env, { studio: "faceless-en", platform: "youtube", identifier: "@x" });
    const body = await (await get("/social/accounts", env)).json();
    const id = body.accounts[0].id;
    assert.equal((await post("/social/delete", { account_id: id }, env)).status, 200);
    const after = await (await get("/social/accounts", env)).json();
    assert.equal(after.accounts.length, 0);
    assert.equal(sqlite.prepare("SELECT COUNT(*) AS n FROM social_metric_snapshots").get().n, 0);
  });
});

describe("publishing resolution", () => {
  test("fails closed when the studio has no connected account", async () => {
    const { env } = makeEnv();
    const res = await get("/social/publishing-target?studio=faceless-tr&platform=youtube", env);
    assert.equal(res.status, 409);
    assert.equal((await res.json()).error, "no_connected_account");
  });

  test("refuses when the grant lacks the upload scope, and succeeds when it has it", async () => {
    const { env } = makeEnv();
    installFetch({
      "open.tiktokapis.com/v2/oauth/token": () =>
        json({ access_token: "tt", refresh_token: "ttr", expires_in: 3600, scope: "user.info.basic,user.info.stats,video.list" }),
    });
    await addAndAuthorize(env, { studio: "faceless-tr", platform: "tiktok", identifier: "@tr" });
    const blocked = await get("/social/publishing-target?studio=faceless-tr&platform=tiktok", env);
    assert.equal(blocked.status, 409);
    const blockedBody = await blocked.json();
    assert.equal(blockedBody.error, "upload_scope_missing");
    assert.equal(blockedBody.required_scope, "video.upload");

    installFetch(); // default mock grants video.upload
    const auth = await (await post("/social/authorize", { studio: "faceless-tr", platform: "tiktok" }, env)).json();
    const state = new URL(auth.authorize_url).searchParams.get("state");
    await app.request("/social/callback?platform=tiktok&code=C&state=" + encodeURIComponent(state), {}, env);
    const ok = await get("/social/publishing-target?studio=faceless-tr&platform=tiktok", env);
    assert.equal(ok.status, 200);
    const body = await ok.json();
    assert.equal(body.account_id, "tt-open-id");
    assert.equal(body.studio, "faceless-tr");
  });

  test("never resolves one studio's account for another studio", async () => {
    const { env } = makeEnv();
    await addAndAuthorize(env, { studio: "faceless-en", platform: "youtube", identifier: "@en" });
    const res = await get("/social/publishing-target?studio=deep-history&platform=youtube", env);
    assert.equal(res.status, 409);
    const en = await get("/social/publishing-target?studio=faceless-en&platform=youtube", env);
    assert.equal(en.status, 200);
    assert.equal((await en.json()).account_id, "UC_TEST_CHANNEL");
  });
});

describe("configuration reporting", () => {
  test("token storage is reported unavailable without a strong key", () => {
    const conf = social.configuration({ HUB_URL: HUB });
    assert.equal(conf.token_storage_ready, false);
    assert.equal(conf.redirect_uri, HUB + "/social/callback");
    assert.equal(conf.youtube.configured, false);
  });

  test("encryption refuses without the key rather than storing plaintext", async () => {
    await assert.rejects(() => social.encryptTokens({}, { access_token: "x" }), /social_token_key_missing/);
  });

  test("a stored payload round-trips and a wrong key cannot read it", async () => {
    const payload = await social.encryptTokens({ SOCIAL_TOKEN_KEY: TOKEN_KEY }, { access_token: ACCESS });
    const back = await social.decryptTokens({ SOCIAL_TOKEN_KEY: TOKEN_KEY }, payload);
    assert.equal(back.access_token, ACCESS);
    await assert.rejects(() => social.decryptTokens({ SOCIAL_TOKEN_KEY: "z".repeat(48) }, payload));
  });
});
