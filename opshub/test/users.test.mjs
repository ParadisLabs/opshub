/**
 * Multi-user dashboard access: owner user management, secondary sign-in,
 * server-side engine permissions, sessions, revocation, preview and audit.
 *
 * Everything runs against the real worker and an in-memory D1 adapter. No
 * external request leaves this process.
 */
import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";

globalThis.fetch = async (url) => {
  throw new Error("network blocked in tests: " + url);
};

const app = (await import("../worker/index.js")).default;
const { scopedEngineIdsFor, scopedEngineHtml } = await import("../worker/scoped_engine.js");

function d1(sqlite) {
  return {
    prepare(sql) {
      const stmt = sqlite.prepare(sql);
      const make = (params) => ({
        bind: (...more) => make([...params, ...more]),
        run: async () => ({ meta: { changes: Number(stmt.run(...params).changes) } }),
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

const PASSWORD = "dashboard-test-password";
const AUTH = "Basic " + Buffer.from("operator:" + PASSWORD).toString("base64");
const SECRETS = ["webhook-secret-must-not-appear", "telegram-secret-must-not-appear"];

function seeded() {
  const sqlite = new DatabaseSync(":memory:");
  const env = {
    DB: d1(sqlite),
    DASHBOARD_PASSWORD: PASSWORD,
    HUB_WEBHOOK_SECRET: SECRETS[0],
    TELEGRAM_BOT_TOKEN: SECRETS[1],
    TELEGRAM_CHAT_ID: "5150",
  };
  return { sqlite, env };
}

async function owner(env, path, { method = "GET", body } = {}) {
  const headers = { authorization: AUTH };
  if (body !== undefined) headers["content-type"] = "application/json";
  return app.request(path, { method, headers, body: body !== undefined ? JSON.stringify(body) : undefined }, env);
}

async function createUser(env, overrides = {}) {
  const res = await owner(env, "/dashboard/users", {
    method: "POST",
    body: {
      display_name: "Alice Example",
      username: "alice",
      passcode: "InitialPass123",
      permissions: [{ engine_id: "icc", access_level: "read_only" }],
      ...overrides,
    },
  });
  let data = {};
  try { data = await res.clone().json(); } catch (_) { data = {}; }
  return { res, data };
}

async function login(env, username, passcode) {
  return app.request("/user/login", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ username, passcode }),
  }, env);
}

function cookieFrom(res) {
  const raw = res.headers.get("set-cookie") || "";
  return raw.split(";")[0];
}

async function userRequest(env, cookie, path, { method = "GET", body, headers = {} } = {}) {
  const merged = { cookie, ...headers };
  if (body !== undefined) merged["content-type"] = "application/json";
  return app.request(path, { method, headers: merged, body: body !== undefined ? JSON.stringify(body) : undefined }, env);
}

async function loginCookie(env, username, passcode) {
  const res = await login(env, username, passcode);
  assert.equal(res.status, 200, "login should succeed");
  return cookieFrom(res);
}

function auditActions(sqlite) {
  return sqlite.prepare("SELECT action FROM access_audit_log ORDER BY created_at, rowid").all().map((r) => r.action);
}

describe("owner user management", () => {
  test("owner creates a user with a hashed passcode, read-only engines and a dashboard link", async () => {
    const { sqlite, env } = seeded();
    const { res, data } = await createUser(env);
    assert.equal(res.status, 201);
    assert.equal(data.ok, true);
    assert.equal(data.user.username, "alice");
    assert.equal(data.user.display_name, "Alice Example");
    assert.equal(data.user.role, "user");
    assert.equal(data.user.status, "active");
    assert.equal(data.user.must_change_password, true);
    assert.equal(data.user.enabled_engines, 1);
    assert.deepEqual(data.user.permissions, [{ engine_id: "icc", engine_label: "ICC Engine", access_level: "read_only" }]);
    assert.equal(data.temporary_passcode, "InitialPass123");
    assert.match(data.dashboard_url, /\/user\/alice$/);
    const row = sqlite.prepare("SELECT * FROM users WHERE username = 'alice'").get();
    assert.ok(row.password_hash.startsWith("pbkdf2_sha256$"));
    assert.ok(!row.password_hash.includes("InitialPass123"));
    assert.equal(row.role, "user");
    const perm = sqlite.prepare("SELECT * FROM user_permissions WHERE user_id = ?").get(row.id);
    assert.equal(perm.engine_id, "icc");
    assert.equal(perm.access_level, "read_only");
    assert.equal(perm.enabled, 1);
    assert.ok(auditActions(sqlite).includes("user.created"));
    assert.ok(!JSON.stringify(data).includes("password_hash"));
  });

  test("generates a temporary passcode when none is supplied and defaults engines to read-only", async () => {
    const { sqlite, env } = seeded();
    const { res, data } = await createUser(env, {
      display_name: "Bob Builder",
      username: "bob",
      passcode: "",
      permissions: [{ engine_id: "business_flip" }],
    });
    assert.equal(res.status, 201);
    assert.equal(data.generated, true);
    assert.ok(data.temporary_passcode.length >= 12);
    assert.equal(data.user.permissions[0].access_level, "read_only");
    const row = sqlite.prepare("SELECT password_hash FROM users WHERE username = 'bob'").get();
    assert.ok(row.password_hash.startsWith("pbkdf2_sha256$"));
  });

  test("rejects duplicate usernames and invalid input", async () => {
    const { env } = seeded();
    assert.equal((await createUser(env)).res.status, 201);
    const dup = await createUser(env, { display_name: "Other Alice" });
    assert.equal(dup.res.status, 409);
    assert.match(dup.data.error, /already exists/);
    const dupCase = await createUser(env, { username: "ALICE", display_name: "Caps Alice" });
    assert.equal(dupCase.res.status, 409);
    assert.equal((await createUser(env, { username: "a", display_name: "Short" })).res.status, 400);
    assert.equal((await createUser(env, { username: "bad name", display_name: "Space" })).res.status, 400);
    assert.equal((await createUser(env, { username: "carol", display_name: "" })).res.status, 400);
    assert.equal((await createUser(env, { username: "carol", display_name: "Carol", passcode: "short" })).res.status, 400);
    assert.equal((await createUser(env, { username: "carol", display_name: "Carol", permissions: [{ engine_id: "made_up", access_level: "read_only" }] })).res.status, 400);
    assert.equal((await createUser(env, { username: "carol", display_name: "Carol", permissions: [{ engine_id: "icc", access_level: "superuser" }] })).res.status, 400);
  });

  test("existing owner functionality remains intact and the engine registry matches real modules", async () => {
    const { env } = seeded();
    const page = await app.request("/dashboard", { headers: { authorization: AUTH } }, env);
    assert.equal(page.status, 200);
    const html = await page.text();
    for (const marker of ["User Management", "Preview as user", "Reset passcode", "Copy credentials", "Live Command Centre", "Operational safeguards"]) {
      assert.ok(html.includes(marker), "missing marker: " + marker);
    }
    const snapshot = await owner(env, "/dashboard/data");
    assert.equal(snapshot.status, 200);
    const data = await snapshot.json();
    assert.equal(data.engines.length, 6, "owner snapshot keeps all six project engines");
    assert.equal(Object.prototype.hasOwnProperty.call(data, "access"), false, "owner snapshot shape is unchanged");
    const list = await owner(env, "/dashboard/users");
    assert.equal(list.status, 200);
    const body = await list.json();
    assert.equal(body.engines.length, 10);
    for (const id of ["market", "icc", "trades", "business_flip", "faceless_studio", "faceless_turkce", "deep_history", "news", "infrastructure", "osint"]) {
      assert.ok(body.engines.some((e) => e.id === id), "engine registry missing: " + id);
    }
    const health = await app.request("/health", { headers: { authorization: AUTH } }, env);
    assert.equal(health.status, 200);
  });

  test("owner can edit user details and permissions, and the audit log records it", async () => {
    const { sqlite, env } = seeded();
    const { data: created } = await createUser(env);
    const id = created.user.id;
    const patched = await owner(env, "/dashboard/users/" + id, {
      method: "PATCH",
      body: { display_name: "Alice Updated", permissions: [{ engine_id: "business_flip", access_level: "read_only" }, { engine_id: "icc", access_level: "approved" }] },
    });
    assert.equal(patched.status, 200);
    const body = await patched.json();
    assert.equal(body.user.display_name, "Alice Updated");
    assert.equal(body.user.enabled_engines, 2);
    assert.deepEqual(
      body.user.permissions.map((p) => p.engine_id + ":" + p.access_level).sort(),
      ["business_flip:read_only", "icc:approved"],
    );
    const actions = auditActions(sqlite);
    assert.ok(actions.includes("user.permissions_updated"));
  });

  test("owner can assign granular trading and studio grants and an organization role", async () => {
    const { env } = seeded();
    const { data: created } = await createUser(env);
    const id = created.user.id;
    const patched = await owner(env, "/dashboard/users/" + id, {
      method: "PATCH",
      body: {
        grants: ["icc.view_analytics", "icc.view_opportunities", "icc.decide_take", "studio.trendscope.view", "studio.trendscope.download"],
        org_role: "trading_operator",
      },
    });
    assert.equal(patched.status, 200);
    const user = (await patched.json()).user;
    assert.equal(user.org_role, "trading_operator");
    assert.deepEqual(user.grants.map((g) => g.id).sort(), [
      "icc.decide_take", "icc.view_analytics", "icc.view_opportunities",
      "studio.trendscope.download", "studio.trendscope.view",
    ]);
    const meCookie = await loginCookie(env, "alice", "InitialPass123");
    const me = await (await userRequest(env, meCookie, "/user/api/me")).json();
    assert.deepEqual(me.grants.sort(), [
      "icc.decide_take", "icc.view_analytics", "icc.view_opportunities",
      "studio.trendscope.download", "studio.trendscope.view",
    ]);
    assert.equal(me.org_role, "trading_operator");
  });
});

describe("secondary user authentication", () => {
  test("new user authenticates and receives a protected session cookie; token is stored hashed", async () => {
    const { sqlite, env } = seeded();
    await createUser(env);
    const res = await login(env, "alice", "InitialPass123");
    assert.equal(res.status, 200);
    const data = await res.json();
    assert.equal(data.ok, true);
    assert.equal(data.user.username, "alice");
    assert.equal(data.must_change_password, true);
    assert.equal(Object.prototype.hasOwnProperty.call(data, "access_token"), false);
    const setCookie = res.headers.get("set-cookie") || "";
    assert.match(setCookie, /^opshub_user=[A-Za-z0-9_-]{20,};/);
    assert.match(setCookie, /HttpOnly/);
    assert.match(setCookie, /Secure/);
    assert.match(setCookie, /SameSite=Lax/);
    assert.match(setCookie, /Path=\//);
    const token = setCookie.split(";")[0].split("=")[1];
    const session = sqlite.prepare("SELECT * FROM user_sessions").get();
    assert.notEqual(session.session_token_hash, token);
    assert.match(session.session_token_hash, /^[a-f0-9]{64}$/);
    const user = sqlite.prepare("SELECT last_login_at FROM users WHERE username = 'alice'").get();
    assert.ok(user.last_login_at > 0);
    assert.ok(auditActions(sqlite).includes("user.login"));
    assert.ok(!JSON.stringify(data).includes("InitialPass123"));
  });

  test("invalid credentials are rejected with a generic error and audited", async () => {
    const { sqlite, env } = seeded();
    await createUser(env);
    const wrongPass = await login(env, "alice", "WrongPasscode1");
    assert.equal(wrongPass.status, 401);
    const wrongBody = await wrongPass.json();
    assert.equal(wrongBody.error, "invalid username or passcode");
    assert.equal(wrongPass.headers.get("set-cookie"), null);
    const unknown = await login(env, "nobody", "Whatever12345");
    assert.equal(unknown.status, 401);
    assert.equal((await unknown.json()).error, "invalid username or passcode");
    const failed = sqlite.prepare("SELECT COUNT(*) AS n FROM access_audit_log WHERE action = 'user.login_failed'").get();
    assert.equal(failed.n, 2);
    assert.equal((await login(env, "alice", "")).status, 400);
  });

  test("login is rate limited after repeated failures", async () => {
    const { sqlite, env } = seeded();
    await createUser(env);
    for (let i = 0; i < 8; i++) {
      assert.equal((await login(env, "alice", "WrongPasscode" + i)).status, 401);
    }
    const blocked = await login(env, "alice", "InitialPass123");
    assert.equal(blocked.status, 429);
    const body = await blocked.json();
    assert.match(body.error, /too many sign-in attempts/);
    assert.ok(Number(blocked.headers.get("retry-after")) > 0);
    assert.ok(auditActions(sqlite).includes("user.login_rate_limited"));
  });

  test("session expiration is enforced", async () => {
    const { sqlite, env } = seeded();
    await createUser(env);
    const cookie = await loginCookie(env, "alice", "InitialPass123");
    assert.equal((await userRequest(env, cookie, "/dashboard/data")).status, 200);
    sqlite.prepare("UPDATE user_sessions SET expires_at = 1").run();
    const res = await userRequest(env, cookie, "/dashboard/data");
    assert.equal(res.status, 401);
  });

  test("logout revokes the session and clears the cookie", async () => {
    const { sqlite, env } = seeded();
    await createUser(env);
    const cookie = await loginCookie(env, "alice", "InitialPass123");
    const out = await userRequest(env, cookie, "/user/logout", { method: "POST", body: {} });
    assert.equal(out.status, 200);
    assert.match(out.headers.get("set-cookie") || "", /Max-Age=0/);
    assert.equal((await userRequest(env, cookie, "/dashboard/data")).status, 401);
    assert.ok(auditActions(sqlite).includes("user.logout"));
  });

  test("user can change their own passcode; other sessions are signed out", async () => {
    const { sqlite, env } = seeded();
    await createUser(env);
    const firstCookie = await loginCookie(env, "alice", "InitialPass123");
    const secondCookie = await loginCookie(env, "alice", "InitialPass123");
    const wrong = await userRequest(env, firstCookie, "/user/password", {
      method: "POST", body: { current_passcode: "NotThePasscode", new_passcode: "MyNewPasscode9" },
    });
    assert.equal(wrong.status, 403);
    const changed = await userRequest(env, firstCookie, "/user/password", {
      method: "POST", body: { current_passcode: "InitialPass123", new_passcode: "MyNewPasscode9" },
    });
    assert.equal(changed.status, 200);
    assert.equal((await login(env, "alice", "InitialPass123")).status, 401);
    assert.equal((await login(env, "alice", "MyNewPasscode9")).status, 200);
    assert.equal((await userRequest(env, secondCookie, "/dashboard/data")).status, 401);
    assert.equal((await userRequest(env, firstCookie, "/dashboard/data")).status, 200);
    const row = sqlite.prepare("SELECT must_change_password FROM users WHERE username = 'alice'").get();
    assert.equal(row.must_change_password, 0);
    assert.ok(auditActions(sqlite).includes("user.passcode_changed"));
  });
});

describe("engine permissions and isolation", () => {
  test("new user sees only authorized engines and filtered snapshot sections", async () => {
    const { sqlite, env } = seeded();
    const { data: created } = await createUser(env);
    // Seed one deal and one production job to prove other engines are filtered out.
    await owner(env, "/dashboard/data");
    sqlite.prepare("INSERT INTO events (event_id, type, payload, received_at) VALUES (?,?,?,?)").run(
      "flip-1", "flip.deal_found",
      JSON.stringify({ event_id: "flip-1", type: "flip.deal_found", source: "flip-broker", deal_id: "deal-9", title: "Secret deal", asking: 100 }),
      100,
    );
    sqlite.prepare("INSERT INTO productions (job_id, studio, topic, status, stage, progress, detail, output, qa, approved_at, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)").run(
      "job-1", "trendscope", "Other studio topic", "complete", "done", 100, "", "", "{}", null, 1, 1,
    );
    const cookie = await loginCookie(env, "alice", "InitialPass123");
    const res = await userRequest(env, cookie, "/dashboard/data");
    assert.equal(res.status, 200);
    const text = await res.text();
    const data = JSON.parse(text);
    assert.equal(data.access.actor.type, "user");
    assert.equal(data.access.actor.username, "alice");
    assert.equal(data.access.actor.display_name, "Alice Example");
    assert.equal(data.access.preview, false);
    assert.deepEqual(data.access.permissions.map((p) => p.engine_id), ["icc"]);
    assert.equal(data.access.permissions[0].access_level, "read_only");
    assert.equal(data.access.permissions[0].can_write, false);
    assert.equal(data.engines.length, 1, "only the authorized ICC engine is listed");
    assert.equal(data.engines[0].repo, "icc-engine");
    assert.deepEqual(data.deals, [], "Business Flip deals are hidden");
    assert.deepEqual(data.productions, [], "other studio productions are hidden");
    assert.deepEqual(data.tasks.recent, []);
    for (const secret of [...SECRETS, PASSWORD, "InitialPass123", "password_hash"]) {
      assert.ok(!text.includes(secret), "response leaked: " + secret);
    }
    const me = await userRequest(env, cookie, "/user/api/me");
    assert.equal(me.status, 200);
    const meBody = await me.json();
    assert.equal(meBody.user.username, "alice");
    assert.deepEqual(meBody.permissions.map((p) => p.engine_id), ["icc"]);
    assert.equal(created.user.id.length > 4, true);
  });

  test("hidden engines cannot be accessed through direct API requests", async () => {
    const { env } = seeded();
    await createUser(env);
    const cookie = await loginCookie(env, "alice", "InitialPass123");
    assert.equal((await userRequest(env, cookie, "/dashboard/icc/watchlist")).status, 200);
    assert.equal((await userRequest(env, cookie, "/dashboard/deals")).status, 403);
    assert.equal((await userRequest(env, cookie, "/dashboard/deals/discovery")).status, 403);
    assert.equal((await userRequest(env, cookie, "/dashboard/markets/calendar")).status, 403);
    assert.equal((await userRequest(env, cookie, "/dashboard/headlines")).status, 403);
    assert.equal((await userRequest(env, cookie, "/dashboard/analytics")).status, 403);
    assert.equal((await userRequest(env, cookie, "/dashboard/osint")).status, 403);
    assert.equal((await userRequest(env, cookie, "/dashboard/deals", { method: "POST", body: {} })).status, 403);
  });

  test("read-only users cannot execute write operations; approved level unlocks only listed actions", async () => {
    const { sqlite, env } = seeded();
    const { data: created } = await createUser(env);
    const cookie = await loginCookie(env, "alice", "InitialPass123");
    assert.equal((await userRequest(env, cookie, "/dashboard/icc/watchlist")).status, 200, "authorized read works and creates the watchlist table");
    const readOnlyWrite = await userRequest(env, cookie, "/dashboard/icc/watchlist", { method: "POST", body: { symbol: "BTC" } });
    assert.equal(readOnlyWrite.status, 403);
    assert.match((await readOnlyWrite.json()).error, /read-only/);
    assert.equal(sqlite.prepare("SELECT COUNT(*) AS n FROM icc_watchlist").get().n, 0);

    const upgraded = await owner(env, "/dashboard/users/" + created.user.id, {
      method: "PATCH",
      body: { permissions: [{ engine_id: "icc", access_level: "approved" }] },
    });
    assert.equal(upgraded.status, 200);

    const approvedWrite = await userRequest(env, cookie, "/dashboard/icc/watchlist", { method: "POST", body: { symbol: "BTC" } });
    assert.equal(approvedWrite.status, 201);
    assert.equal(sqlite.prepare("SELECT COUNT(*) AS n FROM icc_watchlist").get().n, 1);

    const crossOrigin = await userRequest(env, cookie, "/dashboard/icc/watchlist", {
      method: "POST", body: { symbol: "ETH" }, headers: { origin: "https://evil.example" },
    });
    assert.equal(crossOrigin.status, 403);
    assert.match((await crossOrigin.json()).error, /cross-origin/);

    // Owner-only actions stay blocked even with an approved engine.
    assert.equal((await userRequest(env, cookie, "/dashboard/stop", { method: "POST", body: {} })).status, 403);
    assert.equal((await userRequest(env, cookie, "/dashboard/produce", { method: "POST", body: { studio: "trendscope", topic: "x" } })).status, 403);
    const denied = sqlite.prepare("SELECT COUNT(*) AS n FROM access_audit_log WHERE action = 'access.denied'").get();
    assert.ok(denied.n >= 3, "denied requests should be audited");
  });

  test("read-only ICC users cannot create trade notices; approved level unlocks the flag action only", async () => {
    const { sqlite, env } = seeded();
    sqlite.exec("CREATE TABLE IF NOT EXISTS icc_signals (signal_id TEXT PRIMARY KEY, symbol TEXT, timeframe TEXT, direction INTEGER, entry REAL, sl REAL, tp REAL, status TEXT, created_at INTEGER, updated_at INTEGER)");
    sqlite.prepare("INSERT INTO icc_signals (signal_id, symbol, timeframe, direction, entry, sl, tp, status, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?,?)").run(
      "sig-1", "XAUUSD", "15m", 1, 100, 95, 110, "pending", 1, 1,
    );
    const { data: created } = await createUser(env);
    const cookie = await loginCookie(env, "alice", "InitialPass123");

    const readOnly = await userRequest(env, cookie, "/dashboard/icc/notices", {
      method: "POST", body: { signal_id: "sig-1", note: "flag" },
    });
    assert.equal(readOnly.status, 403, "read-only user must not create a notice");
    assert.match((await readOnly.json()).error, /read-only/);
    const tables = sqlite.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='icc_trade_notices'").get();
    if (tables) assert.equal(sqlite.prepare("SELECT COUNT(*) AS n FROM icc_trade_notices").get().n, 0);

    const upgraded = await owner(env, "/dashboard/users/" + created.user.id, {
      method: "PATCH", body: { permissions: [{ engine_id: "icc", access_level: "approved" }] },
    });
    assert.equal(upgraded.status, 200);
    const approved = await userRequest(env, cookie, "/dashboard/icc/notices", {
      method: "POST", body: { signal_id: "sig-1", note: "flag" },
    });
    assert.equal(approved.status, 201);
    const notice = await approved.json();
    assert.equal(notice.status, "pending");
    assert.equal(sqlite.prepare("SELECT submitted_by, status FROM icc_trade_notices WHERE id = ?").get(notice.id).submitted_by, "alice");

    // Reviewing a notice stays owner-only even for an approved ICC user.
    const review = await userRequest(env, cookie, "/dashboard/icc/notices/" + notice.id, {
      method: "PATCH", body: { status: "taken" },
    });
    assert.equal(review.status, 403);
  });

  test("every secondary write endpoint refuses a read-only user", async () => {
    const { env } = seeded();
    const allReadOnly = ["market", "icc", "trades", "business_flip", "faceless_studio", "faceless_turkce", "deep_history", "news", "infrastructure", "osint"]
      .map((engine_id) => ({ engine_id, access_level: "read_only" }));
    await createUser(env, { permissions: allReadOnly });
    const cookie = await loginCookie(env, "alice", "InitialPass123");
    const writes = [
      ["POST", "/dashboard/notifications/read-all"],
      ["POST", "/dashboard/notifications/n1/read"],
      ["POST", "/dashboard/signals/sig-1/decision"],
      ["POST", "/dashboard/icc/notices"],
      ["POST", "/dashboard/icc/run"],
      ["POST", "/dashboard/icc/outcomes/evaluate"],
      ["POST", "/dashboard/icc/watchlist"],
      ["DELETE", "/dashboard/icc/watchlist/BTC"],
      ["POST", "/dashboard/icc/trades/import"],
      ["POST", "/dashboard/icc/paper-trades"],
      ["POST", "/dashboard/icc/paper-trades/p1/actions"],
      ["POST", "/dashboard/icc/paper-trades/sync"],
      ["POST", "/dashboard/icc/signals/sig-1/track"],
      ["POST", "/dashboard/deals/search"],
      ["POST", "/dashboard/deals/import"],
      ["POST", "/dashboard/deals/d1/decision"],
      ["POST", "/dashboard/deals/d1/draft"],
      ["POST", "/dashboard/deals/d1/status"],
      ["POST", "/dashboard/deals/d1/archive"],
      ["POST", "/dashboard/sync/flip"],
      ["POST", "/dashboard/osint/run"],
      ["POST", "/dashboard/osint/import"],
      // Owner-only writes stay closed in every case.
      ["POST", "/dashboard/users"],
      ["POST", "/dashboard/command"],
      ["POST", "/dashboard/stop"],
      ["POST", "/dashboard/produce"],
      ["POST", "/dashboard/media"],
      ["POST", "/dashboard/schedules"],
      ["POST", "/dashboard/series"],
      ["POST", "/dashboard/research"],
      ["POST", "/dashboard/publish-request"],
      ["POST", "/dashboard/workflows/opshub/1/cancel"],
    ];
    for (const [method, path] of writes) {
      const res = await userRequest(env, cookie, path, { method, body: {} });
      assert.equal(res.status, 403, method + " " + path + " must be refused for read-only users");
    }
  });

  test("users cannot access owner settings, user management, connections or other users", async () => {
    const { sqlite, env } = seeded();
    const { data: alice } = await createUser(env);
    const { data: bob } = await createUser(env, {
      display_name: "Bob Builder", username: "bob", passcode: "BobPasscode123",
      permissions: [{ engine_id: "business_flip", access_level: "read_only" }],
    });
    const aliceCookie = await loginCookie(env, "alice", "InitialPass123");
    const bobCookie = await loginCookie(env, "bob", "BobPasscode123");

    for (const path of ["/dashboard/connections", "/dashboard/schedules", "/dashboard/users", "/dashboard/users/audit", "/dashboard/users/" + bob.user.id, "/dashboard/users/" + bob.user.id + "/preview"]) {
      assert.equal((await userRequest(env, aliceCookie, path)).status, 403, "must be owner-only: " + path);
    }
    assert.equal((await userRequest(env, aliceCookie, "/dashboard/users", { method: "POST", body: { display_name: "Evil", username: "evil" } })).status, 403);
    assert.equal((await userRequest(env, aliceCookie, "/dashboard/users/" + alice.user.id, { method: "PATCH", body: { permissions: [{ engine_id: "business_flip", access_level: "approved" }] } })).status, 403);
    assert.equal((await userRequest(env, aliceCookie, "/dashboard/users/" + bob.user.id, { method: "PATCH", body: { display_name: "Hacked" } })).status, 403);
    assert.equal((await userRequest(env, aliceCookie, "/dashboard/users/" + bob.user.id + "/reset-passcode", { method: "POST", body: {} })).status, 403);
    assert.equal((await userRequest(env, aliceCookie, "/dashboard/users/" + bob.user.id + "/status", { method: "POST", body: { status: "disabled" } })).status, 403);
    assert.equal((await userRequest(env, aliceCookie, "/dashboard/users/" + bob.user.id, { method: "DELETE" })).status, 403);
    assert.equal((await userRequest(env, aliceCookie, "/social/accounts")).status, 403);
    assert.equal((await userRequest(env, aliceCookie, "/dashboard/connections/google-youtube/verify", { method: "POST", body: {} })).status, 403);

    // Alice never sees Bob's records, and Bob's account is untouched.
    const aliceData = await (await userRequest(env, aliceCookie, "/dashboard/data")).json();
    assert.equal(aliceData.access.actor.username, "alice");
    assert.deepEqual(aliceData.deals, []);
    assert.ok(!JSON.stringify(aliceData).includes("Bob"));
    const bobRow = sqlite.prepare("SELECT display_name, status FROM users WHERE id = ?").get(bob.user.id);
    assert.equal(bobRow.display_name, "Bob Builder");
    assert.equal(bobRow.status, "active");
    assert.equal((await userRequest(env, aliceCookie, "/dashboard/deals")).status, 403);
    assert.equal((await userRequest(env, bobCookie, "/dashboard/icc/watchlist")).status, 403);
    assert.equal((await userRequest(env, bobCookie, "/dashboard/deals")).status, 200);
  });

  test("updated permissions take effect immediately without a redeploy", async () => {
    const { env } = seeded();
    const { data: created } = await createUser(env);
    const cookie = await loginCookie(env, "alice", "InitialPass123");
    assert.equal((await userRequest(env, cookie, "/dashboard/deals")).status, 403);
    assert.equal((await userRequest(env, cookie, "/dashboard/icc/watchlist")).status, 200);

    const updated = await owner(env, "/dashboard/users/" + created.user.id, {
      method: "PATCH",
      body: { permissions: [{ engine_id: "business_flip", access_level: "read_only" }] },
    });
    assert.equal(updated.status, 200);

    assert.equal((await userRequest(env, cookie, "/dashboard/deals")).status, 200, "new permission applies with the same session");
    assert.equal((await userRequest(env, cookie, "/dashboard/icc/watchlist")).status, 403, "removed permission applies immediately");
    const snapshot = await (await userRequest(env, cookie, "/dashboard/data")).json();
    assert.deepEqual(snapshot.access.permissions.map((p) => p.engine_id), ["business_flip"]);
    assert.deepEqual(snapshot.engines.map((e) => e.repo), ["flip-broker"]);
  });
});

describe("lifecycle: reset, deactivate, reactivate, revoke, preview, audit", () => {
  test("owner can reset a passcode; old sessions stop working and the old passcode fails", async () => {
    const { sqlite, env } = seeded();
    const { data: created } = await createUser(env);
    const oldCookie = await loginCookie(env, "alice", "InitialPass123");
    const reset = await owner(env, "/dashboard/users/" + created.user.id + "/reset-passcode", {
      method: "POST", body: { passcode: "ResetPasscode456" },
    });
    assert.equal(reset.status, 200);
    const body = await reset.json();
    assert.equal(body.temporary_passcode, "ResetPasscode456");
    assert.equal(body.user.must_change_password, true);
    assert.match(body.dashboard_url, /\/user\/alice$/);
    assert.equal((await userRequest(env, oldCookie, "/dashboard/data")).status, 401);
    assert.equal((await login(env, "alice", "InitialPass123")).status, 401);
    assert.equal((await login(env, "alice", "ResetPasscode456")).status, 200);
    const row = sqlite.prepare("SELECT password_hash, must_change_password FROM users WHERE id = ?").get(created.user.id);
    assert.ok(row.password_hash.startsWith("pbkdf2_sha256$"));
    assert.equal(row.must_change_password, 1);
    assert.ok(auditActions(sqlite).includes("user.passcode_reset"));
  });

  test("owner can generate a new passcode on reset when none is supplied", async () => {
    const { env } = seeded();
    const { data: created } = await createUser(env);
    const reset = await owner(env, "/dashboard/users/" + created.user.id + "/reset-passcode", { method: "POST", body: {} });
    assert.equal(reset.status, 200);
    const body = await reset.json();
    assert.equal(body.generated, true);
    assert.ok(body.temporary_passcode.length >= 12);
    assert.equal((await login(env, "alice", body.temporary_passcode)).status, 200);
  });

  test("owner can deactivate and reactivate a user; deactivated sessions stop working", async () => {
    const { sqlite, env } = seeded();
    const { data: created } = await createUser(env);
    const cookie = await loginCookie(env, "alice", "InitialPass123");
    const disabled = await owner(env, "/dashboard/users/" + created.user.id + "/status", { method: "POST", body: { status: "disabled" } });
    assert.equal(disabled.status, 200);
    assert.equal((await disabled.json()).user.status, "disabled");
    assert.equal((await userRequest(env, cookie, "/dashboard/data")).status, 401, "revoked session is rejected");
    const blocked = await login(env, "alice", "InitialPass123");
    assert.equal(blocked.status, 403);
    assert.match((await blocked.json()).error, /not active/);

    const activated = await owner(env, "/dashboard/users/" + created.user.id + "/status", { method: "POST", body: { status: "active" } });
    assert.equal(activated.status, 200);
    assert.equal((await activated.json()).user.status, "active");
    const freshCookie = await loginCookie(env, "alice", "InitialPass123");
    assert.equal((await userRequest(env, freshCookie, "/dashboard/data")).status, 200);
    assert.equal((await userRequest(env, cookie, "/dashboard/data")).status, 401, "old session stays revoked");
    const actions = auditActions(sqlite);
    assert.ok(actions.includes("user.disabled"));
    assert.ok(actions.includes("user.activated"));
  });

  test("owner can permanently revoke an account; revoked accounts cannot be reactivated", async () => {
    const { env } = seeded();
    const { data: created } = await createUser(env);
    const cookie = await loginCookie(env, "alice", "InitialPass123");
    const revoked = await owner(env, "/dashboard/users/" + created.user.id, { method: "DELETE" });
    assert.equal(revoked.status, 200);
    assert.equal((await revoked.json()).user.status, "revoked");
    assert.equal((await userRequest(env, cookie, "/dashboard/data")).status, 401);
    assert.equal((await login(env, "alice", "InitialPass123")).status, 403);
    const reactivate = await owner(env, "/dashboard/users/" + created.user.id + "/status", { method: "POST", body: { status: "active" } });
    assert.equal(reactivate.status, 409);
    assert.match((await reactivate.json()).error, /cannot be reactivated/);
  });

  test("preview as user is owner-only, matches the user's effective access and creates no session", async () => {
    const { sqlite, env } = seeded();
    const { data: created } = await createUser(env);
    await createUser(env, { display_name: "Bob Builder", username: "bob", passcode: "BobPasscode123", permissions: [{ engine_id: "business_flip" }] });

    const anon = await app.request("/dashboard/users/" + created.user.id + "/preview", {}, env);
    assert.equal(anon.status, 401);
    const userAttempt = await loginCookie(env, "bob", "BobPasscode123");
    assert.equal((await userRequest(env, userAttempt, "/dashboard/users/" + created.user.id + "/preview")).status, 403);

    const res = await owner(env, "/dashboard/users/" + created.user.id + "/preview");
    assert.equal(res.status, 200);
    const text = await res.text();
    const preview = JSON.parse(text);
    assert.equal(preview.access.preview, true);
    assert.equal(preview.access.preview_by, "owner");
    assert.equal(preview.access.actor.username, "alice");
    assert.equal(preview.access.actor.type, "user");
    assert.deepEqual(preview.access.permissions.map((p) => p.engine_id), ["icc"]);
    assert.deepEqual(preview.engines.map((row) => row.repo), ["icc-engine"]);
    assert.deepEqual(preview.deals, []);
    assert.equal(sqlite.prepare("SELECT COUNT(*) AS n FROM user_sessions WHERE user_id = ?").get(created.user.id).n, 0, "preview must not create a session");
    for (const secret of [...SECRETS, PASSWORD, "InitialPass123", "password_hash"]) {
      assert.ok(!text.includes(secret), "preview leaked: " + secret);
    }
    assert.ok(auditActions(sqlite).includes("user.previewed"));
    assert.equal((await owner(env, "/dashboard/users/usr_missing/preview")).status, 404);
  });

  test("audit records cover authentication and permission changes without storing passcodes", async () => {
    const { sqlite, env } = seeded();
    const { data: created } = await createUser(env);
    const id = created.user.id;
    await login(env, "alice", "WrongPasscode1");
    const cookie = await loginCookie(env, "alice", "InitialPass123");
    assert.equal((await userRequest(env, cookie, "/dashboard/users")).status, 403);
    await owner(env, "/dashboard/users/" + id, { method: "PATCH", body: { display_name: "Alice A", permissions: [{ engine_id: "icc", access_level: "approved" }] } });
    await owner(env, "/dashboard/users/" + id + "/reset-passcode", { method: "POST", body: { passcode: "AnotherPass789" } });
    await owner(env, "/dashboard/users/" + id + "/status", { method: "POST", body: { status: "disabled" } });
    await owner(env, "/dashboard/users/" + id + "/status", { method: "POST", body: { status: "active" } });
    await owner(env, "/dashboard/users/" + id, { method: "DELETE" });
    assert.equal((await userRequest(env, cookie, "/dashboard/data")).status, 401, "revoked session is rejected");

    const res = await owner(env, "/dashboard/users/audit");
    assert.equal(res.status, 200);
    const body = await res.json();
    const actions = body.entries.map((e) => e.action);
    for (const expected of ["user.created", "user.login_failed", "user.login", "user.permissions_updated", "user.passcode_reset", "user.disabled", "user.activated", "user.revoked"]) {
      assert.ok(actions.includes(expected), "audit missing action: " + expected);
    }
    const serialized = JSON.stringify(body);
    for (const pass of ["InitialPass123", "AnotherPass789"]) {
      assert.ok(!serialized.includes(pass), "audit leaked a passcode");
    }
    const denied = body.entries.find((e) => e.action === "access.denied");
    assert.ok(denied, "owner-only access should be audited when denied");
    assert.equal(denied.actor_user_id, id);
    assert.equal(denied.details.path, "/dashboard/users");
    assert.equal(body.entries.some((e) => e.action === "user.created" && e.actor_user_id === "owner" && e.target_user_id === id), true);
  });
});

describe("engine signals and capability-driven permissions", () => {
  test("each authorized engine emits one engine signal and hidden engines emit none", async () => {
    const { sqlite, env } = seeded();
    const { data: created } = await createUser(env, {
      permissions: [
        { engine_id: "icc", access_level: "read_only" },
        { engine_id: "business_flip", access_level: "approved" },
        { engine_id: "deep_history", access_level: "read_only" },
        { engine_id: "market", access_level: "approved" },
      ],
    });
    // market has no approved actions for secondary users: level is clamped truthfully.
    assert.equal(created.user.permissions.find((p) => p.engine_id === "market").access_level, "read_only");
    await owner(env, "/dashboard/data");
    sqlite.prepare("INSERT INTO events (event_id, type, payload, received_at) VALUES (?,?,?,?)").run(
      "flip-signal", "flip.deal_found",
      JSON.stringify({ event_id: "flip-signal", type: "flip.deal_found", source: "flip-broker", deal_id: "deal-s1", title: "Signal deal", asking: 100 }),
      100,
    );
    sqlite.prepare("INSERT INTO productions (job_id, studio, topic, status, stage, progress, detail, output, qa, approved_at, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)").run(
      "job-s1", "deep-history", "History topic", "complete", "done", 100, "", "", "{}", null, 1, 1,
    );
    const cookie = await loginCookie(env, "alice", "InitialPass123");
    const data = await (await userRequest(env, cookie, "/dashboard/data")).json();
    assert.deepEqual(data.signals.map((s) => s.engine_id).sort(), ["business_flip", "deep_history", "icc", "market"]);
    for (const signal of data.signals) {
      assert.ok(signal.title, "signal title");
      assert.ok(signal.detail, "signal detail");
      assert.ok(signal.engine_label, "signal engine label");
      assert.ok(["info", "good", "warn", "bad"].includes(signal.severity), "signal severity");
    }
    assert.match(data.signals.find((s) => s.engine_id === "business_flip").title, /1 saved deal/);
    assert.match(data.signals.find((s) => s.engine_id === "deep_history").title, /1 recent production job/);
    const serialized = JSON.stringify(data.signals);
    assert.ok(!serialized.includes("trendscope"), "hidden studio data must not leak into signals");
    assert.ok(!serialized.includes("osint"), "hidden engine must not emit a signal");
    const preview = await (await owner(env, "/dashboard/users/" + created.user.id + "/preview")).json();
    assert.deepEqual(preview.signals.map((s) => s.engine_id), data.signals.map((s) => s.engine_id));
  });

  test("engine registry exposes capabilities, OSINT View naming and the fixed user-management wiring", async () => {
    const { env } = seeded();
    const body = await (await owner(env, "/dashboard/users")).json();
    const icc = body.engines.find((e) => e.id === "icc");
    assert.match(icc.read, /ICC signals/);
    assert.match(icc.approved, /watchlist/);
    for (const id of ["market", "faceless_studio", "faceless_turkce", "deep_history", "infrastructure"]) {
      const engine = body.engines.find((x) => x.id === id);
      assert.equal(engine.approved, null, id + " has no approved actions");
      assert.ok(engine.read, id + " names its read capability");
    }
    assert.equal(body.engines.find((e) => e.id === "osint").label, "OSINT View");
    const dashboard = await (await owner(env, "/dashboard")).text();
    assert.ok(dashboard.includes(">OSINT View<"), "nav tab renamed to OSINT View");
    assert.ok(dashboard.includes("OSINT View · live public data layers"));
    assert.ok(!dashboard.includes("God's Eye"), "old God's Eye name must not remain in the dashboard");
    assert.ok(dashboard.includes("um-preset-read"), "read-only preset exists");
    assert.ok(dashboard.includes("um-grants"), "owner can assign granular organization actions");
    assert.ok(dashboard.includes("um-org-role"), "owner can set an organization role");
    assert.ok(dashboard.includes("umCollectGrants"), "granular grants are saved with the user");
    assert.ok(dashboard.includes("Trading operations"), "trading action grants are grouped in the editor");
    assert.ok(dashboard.includes("Studio operations"), "studio action grants are grouped in the editor");
    assert.ok(dashboard.includes("loadUsers();clock();load();setInterval(load,30000)"), "user list loads once at init, not in the telemetry refresh");
    assert.ok(!dashboard.includes("loadDiscovery();loadUsers();"), "user list is no longer refreshed with the telemetry cycle");
    assert.ok(dashboard.includes("Creating user…"), "create button shows immediate feedback");
  });
});

describe("secondary dashboard page and secret exposure", () => {
  test("personal dashboard link serves a static responsive shell with no data before sign-in", async () => {
    const { env } = seeded();
    await createUser(env);
    const res = await app.request("/user/alice", {}, env);
    assert.equal(res.status, 200);
    assert.match(res.headers.get("content-type") || "", /text\/html/);
    assert.equal(res.headers.get("cache-control"), "no-store");
    assert.equal(res.headers.get("x-content-type-options"), "nosniff");
    assert.match(res.headers.get("content-security-policy") || "", /frame-ancestors 'none'/);
    const html = await res.text();
    for (const marker of [
      'name="viewport"',
      "[hidden]{display:none !important}",
      "Sign in to your dashboard",
      "This link does not open access by itself.",
      "grid-template-columns:repeat(auto-fit,minmax(250px,1fr))",
      "@media(max-width:560px)",
      "Read-only",
      "Approved actions",
      "Engine signals",
      "renderSignals",
      "You can read:",
      "Change my passcode",
      "Log out",
      "/user/api/me",
      "/dashboard/data",
    ]) {
      assert.ok(html.includes(marker), "secondary page missing: " + marker);
    }
    assert.ok(!html.includes("alice"), "the page must not reveal whether a username exists");
    assert.ok(!html.includes("ICC Engine"), "engine cards are rendered only after server authorization");
    for (const secret of [...SECRETS, PASSWORD]) assert.ok(!html.includes(secret));
    assert.equal((await app.request("/user/..bad", {}, env)).status, 404);
    assert.equal((await app.request("/user/a", {}, env)).status, 404);
  });

  test("the personal dashboard entry point /user is served, not a 404", async () => {
    const { env } = seeded();
    await createUser(env);
    const res = await app.request("/user", {}, env);
    assert.equal(res.status, 200);
    assert.match(res.headers.get("content-type") || "", /text\/html/);
    assert.equal(res.headers.get("cache-control"), "no-store");
    assert.equal(res.headers.get("x-content-type-options"), "nosniff");
    const html = await res.text();
    assert.ok(html.includes("Sign in to your dashboard"));
    assert.ok(html.includes("/user/api/me"));
    assert.ok(!html.includes(PASSWORD));
    // Signed-in users still get the same static shell; data comes from the API.
    const loginRes = await login(env, "alice", "InitialPass123");
    const cookie = cookieFrom(loginRes);
    const authed = await app.request("/user", { headers: { cookie } }, env);
    assert.equal(authed.status, 200);
    assert.match(authed.headers.get("content-type") || "", /text\/html/);
  });

  test("secondary user API responses never include secrets or sensitive configuration", async () => {
    const { env } = seeded();
    await createUser(env, { permissions: [{ engine_id: "business_flip" }, { engine_id: "deep_history" }] });
    const loginRes = await login(env, "alice", "InitialPass123");
    const cookie = cookieFrom(loginRes);
    const texts = [await loginRes.text()];
    texts.push(await (await userRequest(env, cookie, "/user/api/me")).text());
    const snapshot = await userRequest(env, cookie, "/dashboard/data");
    assert.equal(snapshot.status, 200);
    texts.push(await snapshot.text());
    texts.push(await (await userRequest(env, cookie, "/dashboard/deals")).text());
    for (const text of texts) {
      for (const forbidden of [
        ...SECRETS, PASSWORD, "InitialPass123",
        "password_hash", "session_token_hash", "DASHBOARD_PASSWORD",
        "HUB_WEBHOOK_SECRET", "GOOGLE_CLIENT_ID", "TIKTOK_CLIENT_SECRET", "CLOUDFLARE_API_TOKEN",
      ]) {
        assert.ok(!text.includes(forbidden), "response leaked: " + forbidden);
      }
    }
  });

  test("unauthenticated requests keep failing closed on protected routes", async () => {
    const { env } = seeded();
    await createUser(env);
    for (const path of ["/dashboard/data", "/dashboard/users", "/dashboard/connections", "/social/accounts", "/dashboard/icc/watchlist"]) {
      const res = await app.request(path, {}, env);
      assert.equal(res.status, 401, "expected 401 for " + path);
      assert.match(res.headers.get("www-authenticate") || "", /Basic/);
    }
    const forged = await app.request("/dashboard/data", { headers: { cookie: "opshub_user=forged-token-value" } }, env);
    assert.equal(forged.status, 401);
    const noPassword = await app.request("/dashboard", {}, { DB: env.DB });
    assert.equal(noPassword.status, 503);
  });
});


describe("scoped engine view routing", () => {
  test("ICC, trades and market views require distinct engine grants", () => {
    assert.deepEqual(scopedEngineIdsFor("icc"), ["icc"]);
    assert.deepEqual(scopedEngineIdsFor("trades"), ["trades"]);
    assert.deepEqual(scopedEngineIdsFor("market"), ["market"]);

    const tradeHtml = scopedEngineHtml("trades");
    assert.match(tradeHtml, /if\(VIEW==="icc"\)renderIcc\(\);else if\(VIEW==="trades"\)renderTrades\(\);else renderGeneric\(\)/);
    assert.match(tradeHtml, /"trades":\["\/dashboard\/icc\/paper-trades\?limit=50","\/dashboard\/icc\/trades"\]/);
    assert.doesNotMatch(tradeHtml, /Paper trades \(backlog\)/);
    assert.match(tradeHtml, /function renderTrades\(\)/);
    assert.match(tradeHtml, /Start paper tracking/);
    assert.match(tradeHtml, /Reconcile open plans/);
    assert.match(tradeHtml, /x-opshub-user-session/);
    assert.match(tradeHtml, /No broker order is sent from this workspace/);

    // The scoped page reads the permissions array returned by /user/api/me and
    // only offers the notice flag button to users with approved ICC actions.
    const iccHtml = scopedEngineHtml("icc");
    assert.match(iccHtml, /\(me&&me\.permissions\)\|\|\(me&&me\.access&&me\.access\.permissions\)/);
    assert.match(iccHtml, /canWriteEngine\(state\.me,\["icc"\]\)/);
    assert.match(iccHtml, /Read-only users can view notices only/);
  });

  test("approved trade users can run paper reconciliation without broker execution", async () => {
    const { env } = seeded();
    await createUser(env, {
      permissions: [{ engine_id: "trades", access_level: "approved" }],
    });
    const cookie = await loginCookie(env, "alice", "InitialPass123");
    const response = await userRequest(env, cookie, "/dashboard/icc/paper-trades/sync", {
      method: "POST", body: {}, headers: { "x-opshub-user-session": "1" },
    });
    assert.equal(response.status, 200);
    const result = await response.json();
    assert.equal(result.mode, "paper");
    assert.ok(Array.isArray(result.resolved));
    assert.ok(Array.isArray(result.skipped));
  });

  test("signed-in users share the read-only trading signals but not the ICC workspace", async () => {
    const { env } = seeded();
    await createUser(env, {
      permissions: [{ engine_id: "trades", access_level: "read_only" }],
    });
    const cookie = await loginCookie(env, "alice", "InitialPass123");
    assert.equal((await userRequest(env, cookie, "/dashboard/icc/paper-trades?limit=50")).status, 200);
    assert.equal((await userRequest(env, cookie, "/dashboard/icc/trades")).status, 200);
    assert.equal((await userRequest(env, cookie, "/dashboard/icc/paper-trades/sync", { method: "POST", body: {} })).status, 403);
    // The same signal list the owner dashboard reads is shared read-only.
    const signals = await userRequest(env, cookie, "/dashboard/signals");
    assert.equal(signals.status, 200);
    const body = await signals.json();
    assert.ok(Array.isArray(body.signals), "shared signal list exists");
    // Engine workspace details and writes remain gated.
    assert.equal((await userRequest(env, cookie, "/dashboard/icc/instruments?interval=15m")).status, 403);
    assert.equal((await userRequest(env, cookie, "/dashboard/markets/calendar")).status, 403);
    assert.equal((await userRequest(env, cookie, "/dashboard/signals/sig-1/decision", { method: "POST", body: { decision: "approve" } })).status, 403);
  });

  test("a user with no engine permission still sees the shared trading signals", async () => {
    const { env } = seeded();
    await createUser(env, { permissions: [] });
    const cookie = await loginCookie(env, "alice", "InitialPass123");
    const signals = await userRequest(env, cookie, "/dashboard/signals");
    assert.equal(signals.status, 200);
    const html = await (await userRequest(env, cookie, "/dashboard")).text();
    assert.ok(html.includes('<section class="card view-panel" data-view="icc" style="margin-top:14px"><div class="row"><div><h2 style="margin:0">ICC · signals &amp; market context</h2>'), "shared signal card is not gated by an engine attribute");
    assert.ok(html.includes("loadSignals();if(has(\"icc\"))"), "secondary dashboards load the shared signals for every user");
  });
});

