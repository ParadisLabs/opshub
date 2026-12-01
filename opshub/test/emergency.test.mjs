/**
 * Global emergency stop — enforcement tests.
 *
 * The stop must be real, not decorative: engaging it has to refuse new work on
 * every outbound path (Telegram /run, the signed /dispatch contract, the admin
 * debug route) while leaving read-only monitoring working. Clearing it must
 * restore dispatch. All network is blocked in this suite, so a "dispatched"
 * result is impossible; we assert on the refusal instead.
 */

import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { createHmac } from "node:crypto";

const networkCalls = [];
globalThis.fetch = async (url) => {
  networkCalls.push(String(url));
  throw new Error("network blocked in tests: " + url);
};

const app = (await import("../worker/index.js")).default;

const SECRET = "estop-test-secret";
const TOKEN = "fake-github-token-not-used";

function d1(sqlite) {
  return {
    prepare(sql) {
      const stmt = sqlite.prepare(sql);
      const make = (params) => ({
        bind: (...more) => make([...params, ...more]),
        run: async () => {
          const r = stmt.run(...params);
          return { meta: { changes: Number(r.changes), last_row_id: Number(r.lastInsertRowid) } };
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

function makeEnv() {
  const sqlite = new DatabaseSync(":memory:");
  return {
    sqlite,
    env: {
      DB: d1(sqlite),
      HUB_WEBHOOK_SECRET: SECRET,
      GITHUB_OWNER: "ParadisLabs",
      OPSHUB_GITHUB_TOKEN: TOKEN,
      TELEGRAM_BOT_TOKEN: "",
    },
  };
}

const post = (path, body, env, headers = {}) =>
  app.request(
    path,
    {
      method: "POST",
      headers: { "content-type": "application/json", ...headers },
      body: typeof body === "string" ? body : JSON.stringify(body),
    },
    env
  );

const tg = (text, env) =>
  post("/_telegram?echo=1", { message: { chat: { id: 4242 }, text } }, env).then((r) => r.json());

const sign = (raw) => "sha256=" + createHmac("sha256", SECRET).update(raw).digest("hex");

describe("emergency stop — operator control", () => {
  test("/estop engages, /estop status reports, /estop off clears", async () => {
    const { env } = makeEnv();

    const before = await tg("/estop status", env);
    assert.match(before.reply, /OFF/);

    const engaged = await tg("/estop", env);
    assert.match(engaged.reply, /EMERGENCY STOP ENGAGED/);

    const during = await tg("/estop status", env);
    assert.match(during.reply, /IS ACTIVE/);
    assert.match(during.reply, /telegram:4242/);

    const again = await tg("/estop", env);
    assert.match(again.reply, /already active/);

    const cleared = await tg("/estop off", env);
    assert.match(cleared.reply, /cleared/);

    const after = await tg("/estop status", env);
    assert.match(after.reply, /OFF/);
  });

  test("every activation and deactivation is recorded in the job ledger", async () => {
    const { env, sqlite } = makeEnv();
    await tg("/estop", env);
    await tg("/estop off", env);
    const rows = sqlite
      .prepare("SELECT status, detail FROM jobs WHERE kind = 'emergency_stop' ORDER BY rowid")
      .all();
    assert.equal(rows.length, 2);
    assert.equal(rows[0].status, "stopped");
    assert.equal(rows[1].status, "cleared");
    assert.match(rows[0].detail, /Telegram/);
  });

  test("/estop is in /help", async () => {
    const { env } = makeEnv();
    const help = await tg("/help", env);
    assert.match(help.reply, /\/estop/);
  });
});

describe("emergency stop — server-side enforcement", () => {
  test("Telegram /run refuses to dispatch while the stop is active", async () => {
    const { env } = makeEnv();
    await tg("/estop", env);
    const callsBefore = networkCalls.length;

    const reply = await tg("/run trendscope", env);
    assert.match(reply.reply, /Emergency stop is active/);
    assert.equal(networkCalls.length, callsBefore, "no outbound dispatch may be attempted");
  });

  test("the signed /dispatch contract returns 409 while the stop is active", async () => {
    const { env } = makeEnv();
    await tg("/estop", env);

    const raw = JSON.stringify({ studio: "trendscope", job_id: "job-estop-1" });
    const res = await post("/dispatch", raw, env, { "x-hub-signature-256": sign(raw) });
    assert.equal(res.status, 409);
    const body = await res.json();
    assert.match(body.error, /emergency stop/);
    assert.equal(body.emergency_stop.on, true);
  });

  test("the admin debug route cannot dispatch around the stop", async () => {
    const { env } = makeEnv();
    await tg("/estop", env);
    const res = await post(
      "/debug-dispatch",
      { repo: "faceless-studio", client_payload: { topic: "x" } },
      env,
      { "x-ops-secret": SECRET }
    );
    assert.equal(res.status, 200);
    assert.equal((await res.json()).success, false);
  });

  test("clearing the stop restores the dispatch path (network is still attempted)", async () => {
    const { env } = makeEnv();
    await tg("/estop", env);
    await tg("/estop off", env);
    const callsBefore = networkCalls.length;

    const reply = await tg("/run trendscope", env);
    assert.match(reply.reply, /dispatch FAILED/);
    assert.ok(networkCalls.length > callsBefore, "a cleared stop must not block dispatch");
    assert.ok(networkCalls.some((u) => u.includes("api.github.com")));
  });

  test("a missing dispatch database fails closed instead of dispatching", async () => {
    // No DB binding: the stop state is unverifiable, so the admin route must
    // report failure rather than start work.
    const env = { HUB_WEBHOOK_SECRET: SECRET, OPSHUB_GITHUB_TOKEN: TOKEN };
    const res = await post("/debug-dispatch", { repo: "faceless-studio" }, env, { "x-ops-secret": SECRET });
    assert.equal(res.status, 200);
    assert.equal((await res.json()).success, false);
  });

  test("monitoring stays available while the stop is active", async () => {
    const { env } = makeEnv();
    await tg("/estop", env);
    const snap = await app.request("/dashboard/snapshot", {}, env);
    assert.equal(snap.status, 200);
    const body = await snap.json();
    assert.equal(body.emergency_stop.on, true);
    assert.equal(body.publishing.enabled, false);
    const health = await app.request("/", {}, env);
    assert.equal(health.status, 200);
  });
});
