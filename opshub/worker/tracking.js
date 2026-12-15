/**
 * ICC tracking built from a stored signal.
 *
 * The operator must never type a signal id, an entry, a stop or a target that
 * the strategy already measured. Tracking starts from the signal row, reads the
 * same keyless candle series the chart shows, and reports provider failure as a
 * failure. These are paper/shadow records: no broker order exists.
 */

import { applyPaperAction, createPaperTrade, getPaperTrade, rMultiple } from "./paper_trades.js";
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
  let tp = Number.isFinite(rawTp) && rawTp > 0 ? rawTp : null;
  let targetSource = tp != null ? "stored take-profit price" : null;
  // Older signals stored the target as an R multiple without a price. The
  // signal's own risk (entry minus stop) gives that price without inventing a
  // level. Only derive when both entry and stop are valid and the result is on
  // the profitable side.
  if (tp == null && Number.isFinite(entry) && Number.isFinite(stop) && entry !== stop) {
    const tpR = signal && signal.tp_r != null ? Number(signal.tp_r) : null;
    if (Number.isFinite(tpR) && tpR > 0) {
      const short = Number(signal && signal.direction) === -1 ||
        String((signal && (signal.side || signal.direction)) || "").toLowerCase().startsWith("s");
      const risk = Math.abs(entry - stop);
      const derived = short ? entry - risk * tpR : entry + risk * tpR;
      if (Number.isFinite(derived) && derived > 0 && (short ? derived < entry : derived > entry)) {
        tp = Number(derived.toFixed(8));
        targetSource = "tp_r multiple of stored risk";
      }
    }
  }
  return { entry, stop, tp, targetSource, missing };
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
    let trackedTrade = result.trade;
    // A plan created before targets were carried can be completed from its
    // own stored signal on the next click.
    if (!result.created && trackedTrade && Object.keys(trackedTrade.targets || {}).length === 0) {
      trackedTrade = await ensureStoredTarget(db, trackedTrade);
    }
    return {
      ok: true,
      created: result.created,
      trade: trackedTrade,
      levels: {
        entry: levels.entry,
        stop: levels.stop,
        target: levels.tp,
        target_source: levels.targetSource,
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
  // Progress toward a target is measured only from the real entry price and
  // the live provider price. It is clamped to 0..100 so a gap beyond the target
  // reads as 100% (reached), never as an invented 120%.
  const progressTo = (target) => {
    const span = direction === "long" ? target - entry : entry - target;
    if (!Number.isFinite(span) || span <= 0) return null;
    const moved = direction === "long" ? price - entry : entry - price;
    return Number(Math.max(0, Math.min(100, (moved / span) * 100)).toFixed(1));
  };
  const targetRows = Object.entries(trade.targets || {}).map(([label, value]) => {
    const target = Number(value);
    const distance = Math.abs(target - price);
    const progress = progressTo(target);
    return {
      label,
      price: target,
      distance,
      progress_pct: progress,
      r_multiple: rMultiple(direction, entry, initialStop, target),
      reached: direction === "long" ? price >= target : price <= target,
    };
  });
  const primary = targetRows.find((t) => Number.isFinite(t.progress_pct));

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
    progress_to_target_pct: primary ? primary.progress_pct : null,
    progress_target_label: primary ? primary.label : null,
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

/**
 * Decide whether the stored plan was already resolved by provider candles.
 * Only bars that opened AFTER the plan was created are eligible. When one bar
 * touches both the stop and a target, the STOP wins (conservative), the same
 * rule the hypothetical outcome engine uses. Returns null when nothing is
 * proven.
 */
export function resolvePlanFromBars(trade, bars) {
  const open = (bars || []).filter((bar) => {
    const ts = Number(bar[0]);
    return Number.isFinite(ts) && ts > Number(trade.created_at || 0);
  });
  if (!open.length) return null;
  const direction = trade.direction === "short" ? "short" : "long";
  const stop = Number(trade.stop);
  const targets = Object.entries(trade.targets || {})
    .map(([, value]) => Number(value))
    .filter((value) => Number.isFinite(value) && value > 0);
  const finalTarget = targets.length
    ? (direction === "long" ? Math.max(...targets) : Math.min(...targets))
    : null;
  for (const bar of open) {
    const high = Number(bar[2]);
    const low = Number(bar[3]);
    const at = Math.floor(Number(bar[0]));
    if (!Number.isFinite(high) || !Number.isFinite(low)) continue;
    const stopHit = direction === "long" ? low <= stop : high >= stop;
    const targetHit = finalTarget != null && (direction === "long" ? high >= finalTarget : low <= finalTarget);
    if (stopHit) {
      return { action: "close", price: stop, reason: "auto: provider candle touched the plan stop", at, outcome: "stop" };
    }
    if (targetHit) {
      return { action: "close", price: finalTarget, reason: "auto: provider candle reached the final target", at, outcome: "target" };
    }
  }
  return null;
}

/**
 * Resolve open paper plans from real provider candles and append the close to
 * the append-only ledger. A provider failure or a stale series is reported as
 * skipped; nothing is closed on a guess.
 */
export async function autoResolvePaperTrades(db, { fetchCandles: candleFetch = fetchCandles } = {}, { limit = 5 } = {}) {
  const rows = await db.prepare(
    "SELECT * FROM icc_paper_trades WHERE status = 'open' ORDER BY updated_at ASC LIMIT ?"
  ).bind(Math.max(1, Math.min(20, Number(limit) || 5))).all();
  const trades = rows.results || [];
  const resolved = [];
  const skipped = [];
  for (const row of trades) {
    let trade = await getPaperTrade(db, row.id);
    if (!trade) continue;
    trade = await ensureStoredTarget(db, trade);
    const interval = ["15m", "60m", "1d"].includes(trade.timeframe) ? trade.timeframe : "15m";
    let payload;
    try {
      payload = await candleFetch(trade.symbol, interval);
    } catch (e) {
      skipped.push({ trade_id: trade.id, reason: "provider_unreachable" });
      continue;
    }
    if (!payload || !payload.ok || !Array.isArray(payload.bars) || !payload.bars.length) {
      skipped.push({ trade_id: trade.id, reason: (payload && payload.error) || "provider_unavailable" });
      continue;
    }
    const hit = resolvePlanFromBars(trade, payload.bars);
    if (!hit) {
      skipped.push({ trade_id: trade.id, reason: "no_resolution" });
      continue;
    }
    try {
      const result = await applyPaperAction(db, trade.id, {
        action: "close",
        price: hit.price,
        reason: hit.reason,
        action_id: "auto:close:" + trade.id + ":" + hit.at,
      });
      resolved.push({
        trade_id: trade.id, signal_id: trade.signal_id, symbol: trade.symbol,
        outcome: hit.outcome, price: hit.price, at: hit.at,
        duplicate: !!result.duplicate, realized_r: result.trade ? result.trade.realized_r : null,
        provider: payload.source || "unknown",
      });
    } catch (e) {
      skipped.push({ trade_id: trade.id, reason: String(e.message || e).slice(0, 120) });
    }
  }
  return { checked: trades.length, resolved, skipped };
}

export async function closePaperTradesFromEngine(db, signalId, realizedR, exitPrice, reason = "icc-engine closed the tracked trade") {
  const id = String(signalId || "").trim();
  if (!id || !Number.isFinite(Number(realizedR))) return { closed: [], skipped: [] };
  const rows = await db
    .prepare("SELECT id, entry, initial_stop, direction FROM icc_paper_trades WHERE signal_id = ? AND status = 'open'")
    .bind(id)
    .all();
  const closed = [];
  const skipped = [];
  if (!rows.results || !rows.results.length) return { closed, skipped };
  let price = Number(exitPrice);
  for (const row of rows.results) {
    if (!Number.isFinite(price) || price <= 0) {
      const risk = Math.abs(Number(row.entry) - Number(row.initial_stop));
      const dir = String(row.direction) === "short" ? -1 : 1;
      price = Number(row.entry) + dir * risk * Number(realizedR);
    }
    try {
      const result = await applyPaperAction(db, row.id, {
        action: "close",
        price,
        reason,
        action_id: "engine:close:" + id + ":" + Math.round(Number(realizedR) * 10000),
      });
      closed.push({ trade_id: row.id, realized_r: result.trade ? result.trade.realized_r : null, duplicate: !!result.duplicate });
    } catch (e) {
      skipped.push({ trade_id: row.id, reason: String(e.message || e).slice(0, 120) });
    }
  }
  return { closed, skipped };
}

// Complete an old open plan from its stored signal when it has no target yet.
// Uses only the signal's own tp_price or tp_r; it never guesses a level.
async function ensureStoredTarget(db, trade) {
  if (!trade || trade.status !== "open" || Object.keys(trade.targets || {}).length) return trade;
  let signal;
  try {
    signal = await db.prepare("SELECT * FROM icc_signals WHERE signal_id = ?").bind(trade.signal_id).first();
  } catch (_) {
    return trade;
  }
  if (!signal) return trade;
  const levels = trackingLevels(signal);
  if (levels.tp == null) return trade;
  const beyond = trade.direction === "long" ? levels.tp > Number(trade.entry) : levels.tp < Number(trade.entry);
  if (!beyond) return trade;
  try {
    const result = await applyPaperAction(db, trade.id, {
      action: "set_target",
      label: "tp1",
      price: levels.tp,
      reason: "target completed from stored signal (" + (levels.targetSource || "stored level") + ")",
      action_id: "signal-target:" + trade.id + ":tp1",
    });
    return result.trade || trade;
  } catch (_) {
    return trade;
  }
}

export async function trackingSnapshot(db, tradeId, opts = {}) {
  const id = String(tradeId || "").trim();
  let trade = id ? await getPaperTrade(db, id) : null;
  if (!trade) return { ok: false, status: 404, error: "Unknown paper trade" };
  trade = await ensureStoredTarget(db, trade);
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
