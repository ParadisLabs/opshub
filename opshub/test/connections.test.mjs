/**
 * Connection registry — honesty tests.
 *
 * The Connection Center is only useful if its badges are true. These tests pin
 * the rules: a missing required key is never "connected", a present but untested
 * key is never "connected", an unimplemented integration is "unavailable", and
 * no environment value can reach the output.
 */

import { test, describe } from "node:test";
import assert from "node:assert/strict";

const { CONNECTIONS, buildConnections, connectionSummary, connectionById } =
  await import("../worker/connections.js");

describe("connections registry", () => {
  test("every entry is complete and has a unique id", () => {
    const ids = new Set();
    for (const c of CONNECTIONS) {
      assert.ok(c.id && c.name && c.unlocks && c.setup && c.auth, "incomplete entry: " + c.id);
      assert.ok(!ids.has(c.id), "duplicate id: " + c.id);
      ids.add(c.id);
      assert.ok(Array.isArray(c.env || []), "env must be an array: " + c.id);
      for (const name of (c.env || []).concat(c.bindings || [])) {
        assert.match(name, /^[A-Z][A-Z0-9_]*$/, "env name must be UPPER_SNAKE: " + name);
      }
      if (c.login) assert.match(c.login, /^https:\/\//, "login link must be https: " + c.id);
      if (c.developer) assert.match(c.developer, /^https:\/\//, "developer link must be https: " + c.id);
    }
  });

  test("a missing required key is API KEY REQUIRED, not connected", () => {
    const list = buildConnections({}, {}, Date.now());
    const github = list.find((c) => c.id === "github");
    assert.equal(github.status, "api_key_required");
    assert.equal(github.configured, false);
    assert.deepEqual(github.missing_env, ["OPSHUB_GITHUB_TOKEN"]);
  });

  test("a missing OAuth refresh token is NEEDS LOGIN", () => {
    const list = buildConnections({}, {}, Date.now());
    const youtube = list.find((c) => c.id === "youtube");
    assert.equal(youtube.status, "needs_login");
    assert.equal(youtube.required, false);
    assert.ok(youtube.missing_env.includes("YOUTUBE_REFRESH_TOKEN"));
  });

  test("optional keys that are absent stay optional, not errors", () => {
    const list = buildConnections({}, {}, Date.now());
    const groq = list.find((c) => c.id === "groq");
    assert.equal(groq.status, "optional");
    assert.equal(groq.configured, false);
  });

  test("a present key with no probe is unverified, never connected", () => {
    const list = buildConnections({ GROQ_API_KEY: "test-value" }, {}, Date.now());
    const groq = list.find((c) => c.id === "groq");
    assert.equal(groq.status, "unverified");
    assert.equal(groq.configured, true);
    assert.match(groq.detail, /never tested/);
  });

  test("a passing probe is connected and a failing probe is error", () => {
    const env = { GROQ_API_KEY: "k", GEMINI_API_KEY: "k", OPSHUB_GITHUB_TOKEN: "t" };
    const now = 1_700_000_000;
    const list = buildConnections(env, {
      groq: { ok: true, at: now - 30, detail: "reachable" },
      gemini: { ok: false, at: now - 30, detail: "HTTP 401" },
      github: { ok: true, at: now - 7200, detail: "authenticated as operator" },
    }, now * 1000);
    const byId = Object.fromEntries(list.map((c) => [c.id, c]));
    assert.equal(byId.groq.status, "connected");
    assert.equal(byId.groq.stale, false);
    assert.equal(byId.gemini.status, "error");
    assert.match(byId.gemini.detail, /HTTP 401/);
    assert.equal(byId.github.status, "connected");
    assert.equal(byId.github.stale, true);
  });

  test("bindings count as configuration for D1 and R2", () => {
    const list = buildConnections({ DB: {}, FILES: {} }, {}, Date.now());
    const byId = Object.fromEntries(list.map((c) => [c.id, c]));
    assert.equal(byId.d1.status, "unverified");
    assert.equal(byId.r2.status, "unverified");
  });

  test("an unimplemented integration is unavailable and says why", () => {
    const list = buildConnections({}, {}, Date.now());
    const byId = Object.fromEntries(list.map((c) => [c.id, c]));
    assert.equal(byId.ctrader.status, "unavailable");
    assert.match(byId.ctrader.detail, /shadow\/paper/);
    assert.equal(byId.rwanda.status, "unavailable");
    assert.equal(byId.ctrader.required, false);
  });

  test("no environment value is ever returned", () => {
    const secret = "super-secret-token-value-123";
    const list = buildConnections({
      OPSHUB_GITHUB_TOKEN: secret,
      GROQ_API_KEY: secret,
      HUB_WEBHOOK_SECRET: secret,
      HUB_URL: "https://hub.example",
    }, { github: { ok: true, at: 1, detail: "ok" } }, Date.now());
    const text = JSON.stringify(list);
    assert.ok(!text.includes(secret), "a secret leaked into the registry output");
  });

  test("summary counts every item exactly once", () => {
    const list = buildConnections({ DB: {}, FILES: {}, GROQ_API_KEY: "k" }, {}, Date.now());
    const s = connectionSummary(list);
    assert.equal(s.total, list.length);
    const counted = s.connected + s.unverified + s.api_key_required + s.needs_login +
      s.optional + s.error + s.unavailable;
    assert.equal(counted, list.length);
    assert.ok(s.required_missing >= 2, "github and telegram secrets are absent");
  });

  test("lookup by id is exact", () => {
    assert.equal(connectionById("github").name, "GitHub");
    assert.equal(connectionById("nope"), null);
  });

  test("TradingView is documented as a public widget that ignores a private login", () => {
    const tv = CONNECTIONS.find((c) => c.id === "tradingview");
    assert.equal(tv.auth, "none");
    assert.deepEqual(tv.env, []);
    assert.match(tv.setup, /does not inherit/);
  });
});
