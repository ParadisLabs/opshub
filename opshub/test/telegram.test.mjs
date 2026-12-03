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

const app = (await import("../worker/index.js")).default;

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
});
