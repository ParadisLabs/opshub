/**
 * Utilities registry — honest status, no secret values.
 *
 * The registry must never turn "configured but never run" into "healthy", must
 * mark a source it cannot reach as unavailable, and must never echo an
 * environment value into its output.
 */

import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";

globalThis.fetch = async (url) => {
  throw new Error("network blocked in tests: " + url);
};

const { UTILITIES, buildUtilities, utilitiesSummary } = await import("../worker/utilities.js");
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

const NOW = 1_780_000_000_000; // fixed clock, seconds = 1_780_000_000

describe("utilities registry (pure)", () => {
  test("every entry has an id, a label and a real source", () => {
    assert.ok(UTILITIES.length >= 15);
    for (const u of UTILITIES) {
      assert.match(u.id, /^[a-z][a-z0-9_]*$/);
      assert.ok(u.label && u.label.length > 3, "label for " + u.id);
      assert.ok(u.source && u.source.length > 3, "source for " + u.id);
    }
    assert.equal(new Set(UTILITIES.map((u) => u.id)).size, UTILITIES.length, "ids are unique");
  });

  test("an unconfigured source is reported as such, with the missing names only", () => {
    const list = buildUtilities({ DB: {} }, {}, NOW);
    const github = list.find((u) => u.id === "github");
    assert.equal(github.configured, false);
    assert.equal(github.state, "unconfigured");
    assert.deepEqual(github.missing_env, ["OPSHUB_GITHUB_TOKEN"]);
  });

  test("configured but never run is idle, not ok", () => {
    const env = { DB: {}, OPSHUB_GITHUB_TOKEN: "present-but-never-returned" };
    const github = buildUtilities(env, {}, NOW).find((u) => u.id === "github");
    assert.equal(github.configured, true);
    assert.equal(github.state, "idle");
    assert.equal(github.last_success_at, null);
  });

  test("a fresh cached success is ok; an old one is stale", () => {
    const env = { DB: {} };
    const nowS = Math.floor(NOW / 1000);
    const fresh = buildUtilities(env, { weather: nowS - 60 }, NOW).find((u) => u.id === "weather");
    assert.equal(fresh.state, "ok");
    assert.equal(fresh.age_s, 60);
    const old = buildUtilities(env, { weather: nowS - 7 * 3600 }, NOW).find((u) => u.id === "weather");
    assert.equal(old.state, "stale");
  });

  test("a source that is not connected is unavailable, never dropped or faked", () => {
    const rwanda = buildUtilities({}, {}, NOW).find((u) => u.id === "rwanda");
    assert.equal(rwanda.state, "unavailable");
    assert.equal(rwanda.configured, false);
    assert.match(rwanda.detail, /not connected/);
  });

  test("no environment value ever appears in the registry output", () => {
    const env = {
      DB: {}, FILES: {}, HUB_WEBHOOK_SECRET: "hub-secret-value",
      TELEGRAM_BOT_TOKEN: "123:bot-token-value", TELEGRAM_CHAT_ID: "42",
      TELEGRAM_WEBHOOK_SECRET: "tg-webhook-value", GROQ_API_KEY: "gsk-value",
      OPSHUB_GITHUB_TOKEN: "ghp-value",
    };
    const text = JSON.stringify(buildUtilities(env, {}, NOW));
    for (const v of ["hub-secret-value", "bot-token-value", "tg-webhook-value", "gsk-value", "ghp-value"]) {
      assert.ok(!text.includes(v), "leaked " + v);
    }
  });

  test("the summary counts every state it reports", () => {
    const list = buildUtilities({ DB: {} }, {}, NOW);
    const s = utilitiesSummary(list);
    assert.equal(s.total, list.length);
    assert.equal(s.ok + s.stale + s.idle + s.unconfigured + s.unavailable + s.on_demand, list.length);
  });
});

describe("utilities registry (HTTP)", () => {
  test("GET /utilities lists the inventory without secrets", async () => {
    const env = { DB: d1(new DatabaseSync(":memory:")), HUB_WEBHOOK_SECRET: "must-not-appear-secret" };
    const res = await app.request("/utilities", {}, env);
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.ok(Array.isArray(body.utilities));
    assert.equal(body.utilities.length, UTILITIES.length);
    assert.equal(typeof body.summary.total, "number");
    assert.ok(!JSON.stringify(body).includes("must-not-appear-secret"));
  });

  test("the dashboard snapshot carries the same registry", async () => {
    const env = { DB: d1(new DatabaseSync(":memory:")), HUB_WEBHOOK_SECRET: "x" };
    const body = await (await app.request("/dashboard/snapshot", {}, env)).json();
    assert.equal(body.utilities.items.length, UTILITIES.length);
    assert.equal(typeof body.utilities.summary.unavailable, "number");
  });

  test("/utilities works from Telegram", async () => {
    const env = { DB: d1(new DatabaseSync(":memory:")), HUB_WEBHOOK_SECRET: "x", TELEGRAM_BOT_TOKEN: "" };
    const res = await app.request("/_telegram?echo=1", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ message: { chat: { id: 9 }, text: "/utilities" } }),
    }, env);
    const j = await res.json();
    assert.match(j.reply, /Utilities:/);
    assert.match(j.reply, /Rwanda access platform/);
    assert.match(j.reply, /unavailable/);
  });
});
