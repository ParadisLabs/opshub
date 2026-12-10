/**
 * ICC tracking arithmetic and signal-derived levels.
 *
 * No network and no D1 are needed for these tests: the provider payload is
 * supplied directly. The regression protected here is the manual-entry loop:
 * a stored signal already has entry, stop and often a target, so tracking must
 * start from those values and must refuse to invent a missing stop.
 */
import { test, describe } from "node:test";
import { DatabaseSync } from "node:sqlite";
import assert from "node:assert/strict";
import { assessTracking, trackingLevels, startTracking } from "../worker/tracking.js";
import { SIGNAL_DDL } from "../worker/signals.js";
import { PAPER_TRADE_DDL } from "../worker/paper_trades.js";

function trade(overrides = {}) {
  return {
    id: "t1", signal_id: "sig-1", symbol: "XAUUSD", timeframe: "15m",
    direction: "long", entry: 2000, initial_stop: 1990, stop: 1995, status: "open",
    targets: { tp1: 2020 }, ...overrides,
  };
}

function candles(price, ts) {
  return {
    ok: true, source: "yahoo:chart", fetched_at: ts,
    bars: [[(ts - 900) * 1000, price - 1, price + 1, price - 2, price]],
  };
}


function d1(sqlite) {
  return {
    prepare(sql) {
      const stmt = sqlite.prepare(sql);
      const make = (params) => ({
        bind: (...more) => make([...params, ...more]),
        run: async () => {
          const result = stmt.run(...params);
          return { meta: { changes: Number(result.changes) } };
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

async function seedSignal(db, { signalId = "sig-1", sl = 95, tp = 110 } = {}) {
  for (const sql of SIGNAL_DDL) await db.prepare(sql).run();
  await db.prepare(
    "INSERT INTO icc_signals (signal_id, symbol, direction, timeframe, entry, sl, tp, status, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?,?)"
  ).bind(signalId, "XAUUSD", 1, "15m", 100, sl, tp, "pending", 1700000000, 1700000000).run();
}

describe("start tracking directly from a stored signal", () => {
  test("creates a paper plan from stored levels without operator-entered prices", async () => {
    const sqlite = new DatabaseSync(":memory:");
    const db = d1(sqlite);
    await seedSignal(db);
    const result = await startTracking(db, "sig-1");
    assert.equal(result.ok, true);
    assert.equal(result.created, true);
    assert.equal(result.levels.source, "stored signal");
    assert.equal(result.trade.signal_id, "sig-1");
    assert.equal(result.trade.entry, 100);
    assert.equal(result.trade.initial_stop, 95);
    assert.deepEqual(result.trade.targets, { tp1: 110 });
    assert.equal(result.trade.mode, "paper");
    sqlite.close();
  });

  test("repeated clicks return the same paper plan", async () => {
    const sqlite = new DatabaseSync(":memory:");
    const db = d1(sqlite);
    await seedSignal(db);
    const first = await startTracking(db, "sig-1");
    const second = await startTracking(db, "sig-1");
    assert.equal(second.ok, true);
    assert.equal(second.created, false);
    assert.equal(second.trade.id, first.trade.id);
    sqlite.close();
  });

  test("refuses to invent a missing stop and reports an unknown signal", async () => {
    const sqlite = new DatabaseSync(":memory:");
    const db = d1(sqlite);
    await seedSignal(db, { signalId: "missing-stop", sl: null, tp: null });
    const missing = await startTracking(db, "missing-stop");
    const unknown = await startTracking(db, "not-found");
    assert.equal(missing.ok, false);
    assert.equal(missing.status, 422);
    assert.deepEqual(missing.missing, ["stop loss (sl)"]);
    assert.equal(unknown.ok, false);
    assert.equal(unknown.status, 404);
    sqlite.close();
  });
});

describe("tracking levels", () => {
  test("a complete signal carries entry, stop and target", () => {
    const levels = trackingLevels({ entry: 100, sl: 95, tp: 110 });
    assert.deepEqual(levels.missing, []);
    assert.equal(levels.tp, 110);
  });

  test("a signal without a stop is refused rather than guessed", () => {
    const levels = trackingLevels({ entry: 100, sl: null });
    assert.deepEqual(levels.missing, ["stop loss (sl)"]);
  });

  test("an entry equal to the stop is not a valid risk", () => {
    assert.ok(trackingLevels({ entry: 100, sl: 100 }).missing.length > 0);
  });
});

describe("tracking assessment", () => {
  const now = 1_800_000_000;

  test("movement, stop distance and unrealised R are measured from the candle", () => {
    const result = assessTracking(trade(), candles(2010, now), { now });
    assert.equal(result.current_price, 2010);
    assert.equal(result.movement, 10);
    assert.equal(result.distance_to_stop, 15);
    assert.equal(result.unrealized_r, 1);
    assert.equal(result.price_status, "fresh");
    assert.deepEqual(result.targets.map((t) => t.label), ["tp1"]);
  });

  test("a millisecond candle stamp is not misread as 1970", () => {
    const nowMs = now * 1000;
    const result = assessTracking(trade(), { ok: true, source: "test", fetched_at: now, bars: [[nowMs - 900000, 2009, 2011, 2008, 2010]] }, { now });
    assert.equal(result.last_data_at, now - 900);
    assert.equal(result.stale, false);
    assert.equal(result.price_status, "fresh");
  });

  test("a provider failure says unavailable instead of showing a price", () => {
    const result = assessTracking(trade(), { ok: false, error: "provider_http_503" }, { now });
    assert.equal(result.current_price, null);
    assert.equal(result.price_status, "unavailable");
    assert.equal(result.error, "provider_http_503");
  });

  test("an old candle is labelled stale, not live", () => {
    const result = assessTracking(trade(), candles(2010, now - 7200), { now });
    assert.equal(result.stale, true);
    assert.equal(result.price_status, "stale");
  });

  test("stop and target states are derived from the price", () => {
    const stop = assessTracking(trade(), candles(1994, now), { now });
    const target = assessTracking(trade(), candles(2021, now), { now });
    assert.equal(stop.status, "stop_breached");
    assert.equal(target.status, "target_reached");
  });

  test("a closed plan stays closed", () => {
    const result = assessTracking(trade({ status: "closed" }), candles(2010, now), { now });
    assert.equal(result.status, "closed");
  });
});
