/**
 * Telegram webhook guards.
 *
 * Production must refuse an update when the bot credentials are incomplete and
 * must accept it when they are complete. The first version refused every update
 * because the guard tested a (always truthy) array instead of its length, so
 * the deployed bot answered 503 "telegram not configured" with `missing: []`
 * while all three secrets were present.
 */
import { test, describe } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { DatabaseSync } from "node:sqlite";

const app = (await import("../worker/index.js")).default;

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

function dbEnv(extra = {}) {
  const sqlite = new DatabaseSync(":memory:");
  return { sqlite, env: { ...env(), DB: d1(sqlite), DASHBOARD_PASSWORD: "dashboard-test-password", ...extra } };
}

const DASH_AUTH = { authorization: "Basic b3BlcmF0b3I6ZGFzaGJvYXJkLXRlc3QtcGFzc3dvcmQ=" };

const SECRET = "test-telegram-webhook-secret";
const CHAT_ID = "424242";

function env(extra = {}) {
  return {
    ENVIRONMENT: "production",
    TELEGRAM_BOT_TOKEN: "123:test-token",
    TELEGRAM_WEBHOOK_SECRET: SECRET,
    TELEGRAM_CHAT_ID: CHAT_ID,
    ...extra,
  };
}

const update = (text = "/repos") =>
  JSON.stringify({
    update_id: 1,
    message: {
      message_id: 1,
      date: 1,
      chat: { id: Number(CHAT_ID), type: "private" },
      from: { id: Number(CHAT_ID), is_bot: false, first_name: "Operator" },
      text,
    },
  });

function post(body, { secret = SECRET, environment = env() } = {}) {
  return app.request(
    "/telegram?echo=1",
    {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-telegram-bot-api-secret-token": secret,
      },
      body,
    },
    environment
  );
}

function messageUpdate(text, updateId) {
  return JSON.stringify({
    ...(updateId === undefined ? {} : { update_id: updateId }),
    message: {
      message_id: 1,
      date: 1,
      chat: { id: Number(CHAT_ID), type: "private" },
      from: { id: Number(CHAT_ID), is_bot: false, first_name: "Operator" },
      text,
    },
  });
}

function callbackUpdate(data, msgId, updateId) {
  return JSON.stringify({
    ...(updateId === undefined ? {} : { update_id: updateId }),
    callback_query: { id: "cb-" + msgId, data, message: { message_id: msgId, chat: { id: Number(CHAT_ID), type: "private" } } },
  });
}

function deliver(body, environment, { secret = SECRET, path = "/telegram?echo=1" } = {}) {
  return app.request(path, {
    method: "POST",
    headers: { "content-type": "application/json", "x-telegram-bot-api-secret-token": secret },
    body,
  }, environment);
}

describe("telegram webhook production guard", () => {
  test("accepts an update when every credential is configured", async () => {
    const res = await post(update());
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.equal(body.status, "ok");
    assert.equal(body.error, undefined);
  });

  test("rejects a wrong webhook secret with 403, not 503", async () => {
    const res = await post(update(), { secret: "wrong" });
    assert.equal(res.status, 403);
  });

  test("names the missing credential when one is absent", async () => {
    const res = await post(update(), { environment: env({ TELEGRAM_CHAT_ID: "" }) });
    assert.equal(res.status, 503);
    const body = await res.json();
    assert.equal(body.error, "telegram not configured");
    assert.deepEqual(body.missing, ["TELEGRAM_CHAT_ID"]);
  });

  test("stays open outside production so local runs need no bot", async () => {
    const res = await post(update(), { environment: env({ ENVIRONMENT: "development", TELEGRAM_WEBHOOK_SECRET: SECRET }) });
    assert.equal(res.status, 200);
  });

  test("accepts only POST; a browser GET cannot reach the handler", async () => {
    const res = await app.request("/telegram", {}, env());
    assert.ok([404, 405].includes(res.status), "GET returned " + res.status);
  });

  test("refuses an update from a chat outside the allowlist", async () => {
    const body = JSON.stringify({
      update_id: 5,
      message: { message_id: 1, date: 1, chat: { id: 999, type: "private" }, text: "/repos" },
    });
    const res = await deliver(body, dbEnv().env);
    assert.equal(res.status, 403);
  });
});

describe("telegram webhook idempotency and shared state", () => {
  test("runs a command once when Telegram repeats the same update id", async () => {
    const { sqlite, env } = dbEnv();
    const body = messageUpdate("/stop all", 9001);
    const first = await deliver(body, env);
    assert.equal(first.status, 200);
    assert.match((await first.json()).reply, /Global stop/);

    const replay = await deliver(body, env);
    assert.equal(replay.status, 200);
    assert.equal((await replay.json()).duplicate, true);

    assert.equal(sqlite.prepare("SELECT v FROM kv WHERE k = 'global_stop'").get().v, "true");
    assert.equal(sqlite.prepare("SELECT COUNT(*) AS n FROM jobs WHERE kind = 'global_stop'").get().n, 1);
    const row = sqlite.prepare("SELECT duplicates FROM telegram_updates").get();
    assert.equal(row.duplicates, 1, "the duplicate attempt is counted, not hidden");
  });

  test("stores one button ack when the same callback is delivered twice", async () => {
    const { sqlite, env } = dbEnv();
    const body = callbackUpdate("T|take", 77, 9002);
    assert.equal((await deliver(body, env)).status, 200);
    const replay = await deliver(body, env);
    assert.equal((await replay.json()).duplicate, true);
    assert.equal(sqlite.prepare("SELECT COUNT(*) AS n FROM tgacks").get().n, 1);
  });

  test("handles two distinct updates with different ids twice", async () => {
    const { sqlite, env } = dbEnv();
    assert.equal((await deliver(messageUpdate("/repos", 9010), env)).status, 200);
    assert.equal((await deliver(messageUpdate("/repos", 9011), env)).status, 200);
    assert.equal(sqlite.prepare("SELECT COUNT(*) AS n FROM telegram_updates").get().n, 2);
    assert.equal(sqlite.prepare("SELECT SUM(duplicates) AS n FROM telegram_updates").get().n, 0);
  });

  test("shows the same global stop state in Telegram and the dashboard", async () => {
    const { env } = dbEnv();
    await deliver(messageUpdate("/stop all", 9003), env);
    let data = await (await app.request("/dashboard/data", { headers: DASH_AUTH }, env)).json();
    assert.equal(data.safety.global_stop, true);

    await deliver(messageUpdate("/resume all", 9004), env);
    data = await (await app.request("/dashboard/data", { headers: DASH_AUTH }, env)).json();
    assert.equal(data.safety.global_stop, false);
  });

  test("publishes a sanitized bridge state for the dashboard", async () => {
    const { env } = dbEnv();
    assert.equal((await app.request("/dashboard/telegram", {}, env)).status, 401);

    await deliver(messageUpdate("/repos", 9005), env);
    await deliver(callbackUpdate("T|take", 78, 9006), env);
    const res = await app.request("/dashboard/telegram", { headers: DASH_AUTH }, env);
    assert.equal(res.status, 200);
    const text = await res.text();
    assert.ok(!text.includes(SECRET));
    assert.ok(!text.includes("123:test-token"));
    assert.ok(!text.includes(CHAT_ID), "a full chat id must not be published");

    const data = JSON.parse(text);
    assert.equal(data.bot.configured, true);
    assert.equal(data.bot.single_bot, true);
    assert.equal(data.bot.transport, "webhook");
    assert.equal(data.bot.polling, false);
    assert.equal(data.webhook.secret_present, true);
    assert.equal(data.webhook.path, "/telegram");
    assert.equal(data.webhook.allowed_chat_count, 1);
    assert.equal(data.inbound.total, 2);
    assert.equal(data.inbound.last_kind, "callback_query");
    assert.equal(data.state.global_stop, false);
    assert.ok(data.recent_updates.length >= 2);
    assert.ok(data.recent_updates.every((row) => /^\*\*\*\d{3}$/.test(row.chat)));
  });

  test("has no getUpdates poller in the worker source", () => {
    const source = fs.readFileSync(new URL("../worker/index.js", import.meta.url), "utf8");
    assert.ok(!source.includes("/getUpdates"), "legacy polling must stay disabled");
    assert.ok(!source.includes("deleteWebhook"), "the webhook must not be removed");
  });
});
