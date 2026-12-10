/**
 * ICC tracking built from a stored signal.
 *
 * The operator must never type a signal id, an entry, a stop or a target that
 * the strategy already measured. Tracking starts from the signal row, reads the
 * same keyless candle series the chart shows, and reports provider failure as a
 * failure. These are paper/shadow records: no broker order exists.
 */

import { createPaperTrade, getPaperTrade, rMultiple } from "./paper_trades.js";
import { fetchCandles } from "./signals.js";

const INTERVAL_SECONDS = { "15m": 900, "60m": 3600, "1d": 86400 };

export function trackingLevels(signal) {
  const entry = Number(signal && signal.entry);
  const stop = Number(signal && signal.sl);
  const missing = [];
  if (!Number.isFinite(entry) || entry <= 0) missing.push("entry");
  if (!Number.isFinite(stop) || stop <= 0) missing.push("stop loss (sl)");
  else if (Number.isFinite(entry) && stop === entry) missing.push("stop loss (sl) must differ from entry");
  const rawTp = signal && signal.tp != null ? Number(signal.tp)
    : (signal && signal.tp_price != null ? Number(signal.tp_price) : null);
  const tp = Number.isFinite(rawTp) && rawTp > 0 ? rawTp : null;
  return { entry, stop, tp, missing };
}

/** Start tracking directly from a stored signal. Repeated presses return the existing plan. */
export async function startTracking(db, signalId) {
  const id = String(signalId || "").trim();
  if (!id) return { ok: false, status: 400, error: "signal_id is required" };
  const signal = await db.prepare("SELECT * FROM icc_signals WHERE signal_id = ?").bind(id).first();
  if (!signal) return { ok: false, status: 404, error: "Unknown ICC signal" };
  const levels = trackingLevels(signal);
  if (levels.missing.length) {
    return {
      ok: false,
      status: 422,
      error: "The signal does not carry " + levels.missing.join(" and ") +
        ". Tracking cannot start without inventing a risk level.",
      missing: levels.missing,
      signal_id: id,
    };
  }
  const body = { signal_id: id, entry: levels.entry, stop: levels.stop };
  if (levels.tp != null) body.tp1 = levels.tp;
  try {
    const result = await createPaperTrade(db, body);
    return {
      ok: true,
      created: result.created,
      trade: result.trade,
      levels: {
        entry: levels.entry,
        stop: levels.stop,
        target: levels.tp,
        source: "stored signal",
        target_missing: levels.tp == null,
      },
      note: levels.tp == null
        ? "Tracking started. The signal has no take-profit price, so no target is drawn; add one from the plan controls."
        : "Tracking started from the stored signal levels. Paper/shadow only.",
    };
  } catch (e) {
    return { ok: false, status: e.status || 500, error: e.message || "tracking could not start" };
  }
}

/**
 * Pure assessment of a plan against the latest provider candle. Kept separate
 * so the arithmetic is testable without a network or a database.
 */
export function assessTracking(trade, candlePayload, { now = Math.floor(Date.now() / 1000) } = {}) {
  const base = {
    trade_id: trade.id,
    signal_id: trade.signal_id,
    symbol: trade.symbol,
    mode: "paper",
    label: "PAPER / SHADOW",
    provider: candlePayload && candlePayload.source ? candlePayload.source : null,
    fetched_at: candlePayload && candlePayload.fetched_at ? candlePayload.fetched_at : null,
    last_data_at: null,
    current_price: null,
    stale: true,
    price_status: "unavailable",
  };
  if (!candlePayload || !candlePayload.ok || !Array.isArray(candlePayload.bars) || !candlePayload.bars.length) {
    return {
      ...base,
      error: (candlePayload && candlePayload.error) || "provider_unavailable",
      note: "The price provider returned no candle, so distance, movement and P/L are unavailable. No price is assumed.",
    };
  }
  const bars = candlePayload.bars;
  const last = bars[bars.length - 1];
  const price = Number(last[4]);
  // Yahoo returns epoch seconds; some normalisers return milliseconds. Accept
  // both, so a fresh candle is never misread as 1970 (and never labelled stale).
  const rawStamp = Number(last[0]);
  const lastAt = Math.floor(rawStamp > 1e12 ? rawStamp / 1000 : rawStamp);
  if (!Number.isFinite(price) || !Number.isFinite(lastAt)) {
    return { ...base, error: "invalid_candle", note: "The provider returned an unusable last candle." };
  }
  const step = INTERVAL_SECONDS[String(trade.timeframe || "")] || 900;
  const age = Math.max(0, now - lastAt);
  const stale = age > step * 3;
  const direction = trade.direction === "short" ? "short" : "long";
  const entry = Number(trade.entry);
  const initialStop = Number(trade.initial_stop);
  const stop = Number(trade.stop);
  const r = rMultiple(direction, entry, initialStop, price);
  const openR = stop === initialStop ? r : rMultiple(direction, entry, initialStop, price);
  const movement = direction === "long" ? price - entry : entry - price;
  const targetRows = Object.entries(trade.targets || {}).map(([label, value]) => {
    const target = Number(value);
    const distance = Math.abs(target - price);
    return {
      label,
      price: target,
      distance,
      r_multiple: rMultiple(direction, entry, initialStop, target),
      reached: direction === "long" ? price >= target : price <= target,
    };
  });
  const stopBreached = direction === "long" ? price <= stop : price >= stop;
  const targetReached = targetRows.some((t) => t.reached);
  const status = trade.status === "closed" ? "closed"
    : stopBreached ? "stop_breached"
    : targetReached ? "target_reached"
    : "open";
  return {
    ...base,
    last_data_at: lastAt,
    fetched_at: candlePayload.fetched_at || null,
    provider: candlePayload.source || "unknown",
    current_price: price,
    movement,
    movement_pct: entry ? (movement / entry) * 100 : null,
    distance_to_stop: Math.abs(price - stop),
    distance_to_initial_stop: Math.abs(price - initialStop),
    open_risk_per_unit: Math.abs(entry - stop),
    unrealized_r: r == null ? null : Number(r.toFixed(4)),
    open_r: openR == null ? null : Number(openR.toFixed(4)),
    targets: targetRows,
    stop_breached: stopBreached,
    target_reached: targetReached,
    status,
    stale,
    age_seconds: age,
    price_status: stale ? "stale" : "fresh",
    note: stale
      ? "The newest candle is " + Math.floor(age / 60) + " minutes old; the plan is shown with that delay."
      : "Live keyless provider candle. Paper/shadow tracking only; no order is sent.",
  };
}

export async function trackingSnapshot(db, tradeId, opts = {}) {
  const id = String(tradeId || "").trim();
  const trade = id ? await getPaperTrade(db, id) : null;
  if (!trade) return { ok: false, status: 404, error: "Unknown paper trade" };
  const candleFetch = opts.fetchCandles || fetchCandles;
  const interval = ["15m", "60m", "1d"].includes(trade.timeframe) ? trade.timeframe : "15m";
  let payload;
  try {
    payload = await candleFetch(trade.symbol, interval, opts);
  } catch (e) {
    payload = { ok: false, error: "provider_unreachable", detail: String(e).slice(0, 120) };
  }
  return { ok: true, trade, interval, tracking: assessTracking(trade, payload, opts) };
}
