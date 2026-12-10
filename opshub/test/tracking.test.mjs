/**
 * ICC tracking arithmetic and signal-derived levels.
 *
 * No network and no D1 are needed for these tests: the provider payload is
 * supplied directly. The regression protected here is the manual-entry loop:
 * a stored signal already has entry, stop and often a target, so tracking must
 * start from those values and must refuse to invent a missing stop.
 */
import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { assessTracking, trackingLevels } from "../worker/tracking.js";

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
