/**
 * ICC signal pipeline tests (Phase 6A).
 *
 * What this proves, against the real Hono worker and a real in-memory SQLite:
 *  1. A signed signal event from the engine becomes one durable D1 row.
 *  2. Re-delivery is idempotent — never a second row for one setup.
 *  3. Status only advances: a late `pending` can never reopen a closed signal.
 *  4. A malformed payload is refused, never guessed at.
 *  5. The read route is authenticated and returns real stored rows + summary.
 *  6. A provider failure on the chart route is reported as a failure; no candle
 *     is ever invented to fill the gap.
 *
 * Network is blocked for the whole file, so nothing here calls Yahoo or
 * Telegram and no secret is needed.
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
const { normaliseSignal, isSignalEvent, summariseSignals, yahooCode, SIGNAL_DDL } =
  await import("../worker/signals.js");

const SECRET = "test-hub-secret";
const AUTH = "Basic " + Buffer.from("operator:dashboard-test-password").toString("base64");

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
      HUB_CRON_SECRET: "test-cron-secret",
      TELEGRAM_WEBHOOK_SECRET: "test-telegram-webhook-secret",
      DASHBOARD_PASSWORD: "dashboard-test-password",
      GITHUB_OWNER: "landryparadis012-git",
      TELEGRAM_BOT_TOKEN: "",
    },
  };
}

const sign = (raw) => "sha256=" + createHmac("sha256", SECRET).update(raw).digest("hex");
const signedIngest = (body, env) => {
  const raw = JSON.stringify(body);
  return app.request("/ingest", {
    method: "POST",
    headers: { "content-type": "application/json", "x-hub-signature-256": sign(raw) },
    body: raw,
  }, env);
};
const authedGet = (path, env) => app.request(path, { headers: { authorization: AUTH } }, env);

function signalBody(over = {}) {
  const now = Math.floor(Date.now() / 1000);
  return {
    type: "signal.emitted",
    event_id: "sig-" + Math.random().toString(36).slice(2, 10),
    signal_id: "XAUUSD|1|2650.00000|1700000000",
    symbol: "XAUUSD",
    direction: 1,
    tf: "15m",
    entry: 2650,
    sl: 2645,
    tp: null,
    tp_r: 1.5,
    tier: "TAKE",
    quality: 82,
    momentum: 71,
    session: "LDN",
    regime: 1,
    status: "pending",
    reason: "HIST+CURRENT",
    created_at: 1700000000,
    source: "icc-engine",
    ...over,
  };
}

describe("signal payload validation", () => {
  test("only signal.* events are treated as signals", () => {
    assert.equal(isSignalEvent("signal.emitted"), true);
    assert.equal(isSignalEvent("signal.updated"), true);
    assert.equal(isSignalEvent("trade.opened"), false);
    assert.equal(isSignalEvent("flip.deal_found"), false);
  });

  test("a complete setup normalises without inventing values", () => {
    const out = normaliseSignal(signalBody());
    assert.equal(out.ok, true);
    assert.equal(out.value.signal_id, "XAUUSD|1|2650.00000|1700000000");
    assert.equal(out.value.tp, null, "no target price was sent, so none is stored");
    assert.equal(out.value.tp_r, 1.5);
  });

  test("refuses a setup with a missing or nonsensical stop", () => {
    assert.equal(normaliseSignal(signalBody({ sl: 2650 })).ok, false); // entry == sl
    assert.equal(normaliseSignal(signalBody({ sl: null })).ok, false);
    assert.equal(normaliseSignal(signalBody({ entry: 0 })).ok, false);
    assert.equal(normaliseSignal(signalBody({ direction: 0 })).ok, false);
    assert.equal(normaliseSignal(signalBody({ status: "teleported" })).ok, false);
    assert.equal(normaliseSignal(signalBody({ symbol: "GOLD!" })).ok, false);
  });

  test("a tp on the price scale is kept, an R multiple is not mistaken for a price", () => {
    assert.equal(normaliseSignal(signalBody({ tp: 2657.5 })).value.tp, 2657.5);
    assert.equal(normaliseSignal(signalBody({ tp: 1.5 })).value.tp, null);
  });

  test("summary counts real statuses only", () => {
    const s = summariseSignals([
      { status: "pending", created_at: 1700000000, symbol: "XAUUSD" },
      { status: "opened", created_at: 1700000000, symbol: "XAUUSD" },
      { status: "closed", created_at: 1700000000, symbol: "BTC" },
    ]);
    assert.equal(s.total, 3);
    assert.equal(s.pending, 1);
    assert.equal(s.opened, 1);
    assert.equal(s.closed, 1);
    assert.deepEqual(s.instruments, ["BTC", "XAUUSD"]);
  });
});

describe("ingest stores the signal the engine already sent to Telegram", () => {
  test("a signed event creates one durable row", async () => {
    const { env, sqlite } = makeEnv();
    const res = await signedIngest(signalBody(), env);
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.equal(body.signal.action, "inserted");

    const row = sqlite.prepare("SELECT * FROM icc_signals").get();
    assert.equal(row.signal_id, "XAUUSD|1|2650.00000|1700000000");
    assert.equal(row.status, "pending");
    assert.equal(row.entry, 2650);
    assert.equal(row.sl, 2645);
    assert.equal(row.tp_r, 1.5);
    assert.equal(row.direction, 1);
    assert.equal(sqlite.prepare("SELECT COUNT(*) AS n FROM icc_signal_events").get().n, 1);
  });

  test("re-delivery does not create a second row", async () => {
    const { env, sqlite } = makeEnv();
    await signedIngest(signalBody(), env);
    const again = await signedIngest(signalBody({ event_id: "another-transport-id" }), env);
    const body = await again.json();
    assert.equal(body.signal.action, "refreshed");
    assert.equal(sqlite.prepare("SELECT COUNT(*) AS n FROM icc_signals").get().n, 1);
  });

  test("an unsigned signal is refused entirely", async () => {
    const { env, sqlite } = makeEnv();
    const res = await app.request("/ingest", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(signalBody()),
    }, env);
    assert.equal(res.status, 401);
    // Refused before any table was touched: an unsigned body never reaches storage.
    const created = sqlite
      .prepare("SELECT COUNT(*) AS n FROM sqlite_master WHERE type='table' AND name IN ('icc_signals','events')")
      .get();
    assert.equal(created.n, 0);
  });

  test("status advances and never regresses", async () => {
    const { env, sqlite } = makeEnv();
    await signedIngest(signalBody(), env);
    const opened = await signedIngest(signalBody({ status: "opened", type: "signal.updated", event_id: "opened-1" }), env);
    assert.equal((await opened.json()).signal.action, "advanced");
    assert.equal(sqlite.prepare("SELECT status FROM icc_signals").get().status, "opened");

    // A late pending delivery (e.g. an outbox replay) must not reopen it.
    const replay = await signedIngest(signalBody({ event_id: "late-pending" }), env);
    assert.equal((await replay.json()).signal.action, "stale");
    assert.equal(sqlite.prepare("SELECT status FROM icc_signals").get().status, "opened");

    await signedIngest(signalBody({ status: "closed", type: "signal.updated", event_id: "closed-1" }), env);
    assert.equal(sqlite.prepare("SELECT status FROM icc_signals").get().status, "closed");
    const back = await signedIngest(signalBody({ status: "opened", event_id: "back-open" }), env);
    assert.equal((await back.json()).signal.action, "stale");
    assert.equal(sqlite.prepare("SELECT status FROM icc_signals").get().status, "closed");
  });

  test("a malformed signal is refused and stored nowhere", async () => {
    const { env, sqlite } = makeEnv();
    const res = await signedIngest(signalBody({ sl: null }), env);
    const body = await res.json();
    assert.equal(body.signal.action, "rejected");
    assert.match(body.signal.error, /stop loss/);
    assert.equal(sqlite.prepare("SELECT COUNT(*) AS n FROM icc_signals").get().n, 0);
  });

  test("trade.opened still works and creates no signal row", async () => {
    const { env, sqlite } = makeEnv();
    const res = await signedIngest({
      type: "trade.opened", event_id: "trade-1", trade_id: "XAUUSD|1|1700000000",
      symbol: "XAUUSD", side: "BUY", entry: 2650, sl: 2645, occurred_at: 1700000000,
    }, env);
    assert.equal(res.status, 200);
    assert.equal((await res.json()).signal, undefined);
    assert.equal(sqlite.prepare("SELECT COUNT(*) AS n FROM icc_signals").get().n, 0);
  });
});

describe("dashboard read route", () => {
  test("refuses an unauthenticated read", async () => {
    const { env } = makeEnv();
    const res = await app.request("/dashboard/signals", {}, env);
    assert.equal(res.status, 401);
  });

  test("returns the stored signals with a real summary", async () => {
    const { env } = makeEnv();
    await signedIngest(signalBody(), env);
    await signedIngest(signalBody({
      event_id: "btc-1", signal_id: "BTC|1|61000.00000|1700000100",
      symbol: "BTC", direction: 1, entry: 61000, sl: 60000, status: "opened",
      type: "signal.updated", created_at: 1700000100,
    }), env);

    const res = await authedGet("/dashboard/signals", env);
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.equal(body.signals.length, 2);
    assert.equal(body.summary.total, 2);
    assert.equal(body.summary.opened, 1);
    assert.equal(body.summary.pending, 1);
    assert.deepEqual(body.summary.instruments, ["BTC", "XAUUSD"]);
    const xau = body.signals.find((s) => s.symbol === "XAUUSD");
    assert.equal(xau.side, "BUY");
    assert.equal(xau.tp_price, 2657.5, "target derived from entry + 1.5R when no price was sent");
    assert.equal(xau.status, "pending");
    assert.equal(body.note.includes("not an executed trade"), true);
  });

  test("filters by instrument and status", async () => {
    const { env } = makeEnv();
    await signedIngest(signalBody(), env);
    await signedIngest(signalBody({
      event_id: "btc-2", signal_id: "BTC|1|61000.00000|1700000100",
      symbol: "BTC", entry: 61000, sl: 60000, created_at: 1700000100,
    }), env);

    const bySymbol = await (await authedGet("/dashboard/signals?symbol=BTC", env)).json();
    assert.equal(bySymbol.signals.length, 1);
    assert.equal(bySymbol.signals[0].symbol, "BTC");

    const byStatus = await (await authedGet("/dashboard/signals?status=opened", env)).json();
    assert.equal(byStatus.signals.length, 0);
  });
});

describe("chart route never substitutes invented prices", () => {
  test("an instrument the engine does not trade is refused", async () => {
    const { env } = makeEnv();
    const res = await authedGet("/dashboard/icc/candles?symbol=NOTREAL&interval=15m", env);
    assert.equal(res.status, 502);
    assert.equal((await res.json()).error, "unsupported_symbol");
  });

  test("a provider outage is reported, not drawn around", async () => {
    const { env } = makeEnv();
    const res = await authedGet("/dashboard/icc/candles?symbol=XAUUSD&interval=15m", env);
    assert.equal(res.status, 502);
    const body = await res.json();
    assert.equal(body.ok, false);
    assert.equal(body.error, "provider_unreachable");
    assert.equal(body.bars, undefined);
    assert.equal(networkCalls.length, 1, "exactly one provider attempt, no retry storm");
  });

  test("the engine symbol map matches the ICC configuration", () => {
    assert.equal(yahooCode("xauusd"), "GC=F");
    assert.equal(yahooCode("NAS100"), "NQ=F");
    assert.equal(yahooCode("BTC"), "BTC-USD");
    assert.equal(yahooCode("nonsense"), null);
  });

  test("signal tables are additive DDL", () => {
    assert.equal(SIGNAL_DDL.some((sql) => sql.includes("icc_signals")), true);
    assert.equal(SIGNAL_DDL.every((sql) => sql.includes("IF NOT EXISTS")), true);
  });
});
