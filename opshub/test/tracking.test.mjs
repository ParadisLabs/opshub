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
import { assessTracking, autoResolvePaperTrades, resolvePlanFromBars, trackingLevels, startTracking } from "../worker/tracking.js";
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

async function seedSignal(db, { signalId = "sig-1", sl = 95, tp = 110, tpR = null } = {}) {
  for (const sql of SIGNAL_DDL) await db.prepare(sql).run();
  await db.prepare(
    "INSERT INTO icc_signals (signal_id, symbol, direction, timeframe, entry, sl, tp, tp_r, status, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?)"
  ).bind(signalId, "XAUUSD", 1, "15m", 100, sl, tp, tpR, "pending", 1700000000, 1700000000).run();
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

  test("a stored tp_r multiple fills the target when the price is absent", () => {
    const long = trackingLevels({ entry: 100, sl: 95, tp_r: 3 });
    assert.equal(long.tp, 115);
    assert.equal(long.targetSource, "tp_r multiple of stored risk");
    const short = trackingLevels({ entry: 100, sl: 105, tp_r: 2, side: "SELL" });
    assert.equal(short.tp, 90);
  });

  test("a signal with tp_r starts tracking with that derived target", async () => {
    const sqlite = new DatabaseSync(":memory:");
    const db = d1(sqlite);
    await seedSignal(db, { signalId: "sig-tpr", tp: null, tpR: 2 });
    const result = await startTracking(db, "sig-tpr");
    assert.equal(result.ok, true);
    assert.deepEqual(result.trade.targets, { tp1: 110 });
    sqlite.close();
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

describe("automatic paper-plan resolution from provider candles", () => {
  const createdAt = 1_800_000_000;
  const plan = trade({ created_at: createdAt });

  test("bars that opened before the plan cannot resolve it", () => {
    const bars = [[createdAt - 1800, 2009, 2030, 1990, 2025]];
    assert.equal(resolvePlanFromBars(plan, bars), null);
  });

  test("a candle that touches the stop closes the plan at the stop", () => {
    const hit = resolvePlanFromBars(plan, [[createdAt + 900, 2000, 2002, 1994, 1996]]);
    assert.equal(hit.outcome, "stop");
    assert.equal(hit.price, 1995);
  });

  test("a candle that reaches the final target closes the plan at the target", () => {
    const hit = resolvePlanFromBars(plan, [[createdAt + 900, 2000, 2025, 1999, 2024]]);
    assert.equal(hit.outcome, "target");
    assert.equal(hit.price, 2020);
  });

  test("one candle touching both stop and target resolves as the stop", () => {
    const hit = resolvePlanFromBars(plan, [[createdAt + 900, 2000, 2030, 1990, 2000]]);
    assert.equal(hit.outcome, "stop");
  });

  test("a provider failure leaves the plan open", async () => {
    const sqlite = new DatabaseSync(":memory:");
    const db = d1(sqlite);
    await seedSignal(db);
    const created = await startTracking(db, "sig-1");
    assert.equal(created.ok, true);
    const result = await autoResolvePaperTrades(db, {
      fetchCandles: async () => ({ ok: false, error: "provider_http_429" }),
    });
    assert.equal(result.resolved.length, 0);
    assert.equal(result.skipped[0].reason, "provider_http_429");
    const row = sqlite.prepare("SELECT status FROM icc_paper_trades WHERE id = ?").get(created.trade.id);
    assert.equal(row.status, "open");
    sqlite.close();
  });

  test("a touched stop closes the stored plan once and records realized R", async () => {
    const sqlite = new DatabaseSync(":memory:");
    const db = d1(sqlite);
    await seedSignal(db);
    const created = await startTracking(db, "sig-1");
    const fetched = async () => ({
      ok: true, source: "test", fetched_at: createdAt + 1800,
      bars: [[createdAt + 900, 100, 101, 94, 96]],
    });
    const first = await autoResolvePaperTrades(db, { fetchCandles: fetched });
    assert.equal(first.resolved.length, 1);
    assert.equal(first.resolved[0].outcome, "stop");
    assert.equal(first.resolved[0].realized_r, -1);
    const row = sqlite.prepare("SELECT status FROM icc_paper_trades WHERE id = ?").get(created.trade.id);
    assert.equal(row.status, "closed");
    const second = await autoResolvePaperTrades(db, { fetchCandles: fetched });
    assert.equal(second.checked, 0);
    sqlite.close();
  });
});
