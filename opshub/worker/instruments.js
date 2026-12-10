/**
 * ICC instruments — the market universe, independent of the signal table.
 *
 * Why this module exists: the Markets workspace used to build its instrument
 * list from the signal rows it happened to hold, so a week in which the engine
 * only alerted on BTC made the whole workspace look BTC-only. The universe is a
 * property of the data providers, not of the strategy.
 *
 * Rules that matter:
 *  - An instrument is "available" only when a provider actually returned bars
 *    for it now. Anything else is reported as unavailable with the provider's
 *    own error; no bar, price or timestamp is ever invented.
 *  - Having candles does NOT make an instrument strategy-eligible. Only the six
 *    symbols in the engine's frozen config can produce signals; everything else
 *    is chart-only and says so.
 *  - Every payload names the provider that served it and the timestamp of the
 *    last bar, so two providers are never blended into one silent price.
 *  - Providers are keyless public endpoints. A 429 is reported as rate_limited
 *    and the chain moves on instead of retrying into a wall.
 */

import { fetchCandles, SIGNAL_SYMBOLS } from "./signals.js";

/**
 * The engine's frozen symbol universe (mirrors icc-engine/engine/config.py) plus
 * keyless chart-only instruments. `strategy_eligible` is explicit: only the
 * engine symbols can ever produce a signal.
 */
export const INSTRUMENTS = [
  // --- engine symbols: strategy eligible ---------------------------------
  { symbol: "XAUUSD", name: "GOLD", asset_class: "commodity", codes: { yahoo: "GC=F", stooq: "xauusd" } },
  { symbol: "GBPUSD", name: "GBPUSD", asset_class: "fx", codes: { yahoo: "GBPUSD=X", stooq: "gbpusd" } },
  { symbol: "US30", name: "DOW/US30", asset_class: "index", codes: { yahoo: "^DJI", stooq: "^dji" } },
  { symbol: "NAS100", name: "NAS100", asset_class: "index", codes: { yahoo: "NQ=F", stooq: "^ndq" } },
  { symbol: "USOIL", name: "WTI OIL", asset_class: "commodity", codes: { yahoo: "CL=F", stooq: "cl.f" } },
  { symbol: "BTC", name: "BITCOIN", asset_class: "crypto", codes: { yahoo: "BTC-USD", binance: "BTCUSDT", stooq: "btcusd" } },
  // --- chart-only: real free series, never signal-eligible ---------------
  { symbol: "ETH", name: "ETHEREUM", asset_class: "crypto", codes: { yahoo: "ETH-USD", binance: "ETHUSDT", stooq: "ethusd" } },
  { symbol: "EURUSD", name: "EURUSD", asset_class: "fx", codes: { yahoo: "EURUSD=X", stooq: "eurusd" } },
  { symbol: "USDJPY", name: "USDJPY", asset_class: "fx", codes: { yahoo: "USDJPY=X", stooq: "usdjpy" } },
  { symbol: "SPX", name: "S&P 500", asset_class: "index", codes: { yahoo: "^GSPC", stooq: "^spx" } },
  { symbol: "XAGUSD", name: "SILVER", asset_class: "commodity", codes: { yahoo: "SI=F", stooq: "xagusd" } },
  { symbol: "AAPL", name: "APPLE", asset_class: "equity", codes: { yahoo: "AAPL", stooq: "aapl.us" } },
];

export const INSTRUMENT_BY_SYMBOL = new Map(INSTRUMENTS.map((i) => [i.symbol, i]));

export const TIMEFRAMES = ["15m", "60m", "1d"];

export function isStrategyEligible(symbol) {
  const s = String(symbol || "").toUpperCase();
  return s in SIGNAL_SYMBOLS;
}

export function universe() {
  return INSTRUMENTS.map((i) => ({
    symbol: i.symbol,
    name: i.name,
    asset_class: i.asset_class,
    strategy_eligible: isStrategyEligible(i.symbol),
    providers: Object.keys(i.codes),
  }));
}

// ---------------------------------------------------------------- providers
// Each provider normalises to [ts_ms, o, h, l, c] and reports its own name.
// None of them needs a key, an account or a paid tier.

const BINANCE_INTERVAL = { "15m": "15m", "60m": "1h", "1d": "1d" };
const STOOQ_INTERVAL = { "1d": "d" };

async function yahooProvider(instrument, interval, opts) {
  const payload = await fetchCandles(instrument.symbol, interval, opts);
  if (!payload || !payload.ok) {
    return { ok: false, provider: "yahoo:chart", error: (payload && payload.error) || "no_payload" };
  }
  return { ok: true, provider: "yahoo:chart", bars: payload.bars, fetched_at: payload.fetched_at, cached: !!payload.cached };
}

async function binanceProvider(instrument, interval, opts) {
  const pair = instrument.codes.binance;
  if (!pair) return { ok: false, provider: "binance:klines", error: "no_symbol_mapping" };
  const bi = BINANCE_INTERVAL[interval];
  if (!bi) return { ok: false, provider: "binance:klines", error: "unsupported_interval" };
  const limit = interval === "1d" ? 200 : 160;
  const url = `https://api.binance.com/api/v3/klines?symbol=${pair}&interval=${bi}&limit=${limit}`;
  const fetchImpl = (opts && opts.fetchImpl) || fetch;
  let rows;
  try {
    const res = await fetchImpl(url, { headers: { Accept: "application/json" }, signal: AbortSignal.timeout(8000) });
    if (!res.ok) return { ok: false, provider: "binance:klines", error: "provider_http_" + res.status };
    rows = await res.json();
  } catch (e) {
    return { ok: false, provider: "binance:klines", error: "provider_unreachable", detail: String(e).slice(0, 120) };
  }
  if (!Array.isArray(rows) || !rows.length) return { ok: false, provider: "binance:klines", error: "provider_empty" };
  const bars = rows
    .map((r) => [Number(r[0]), Number(r[1]), Number(r[2]), Number(r[3]), Number(r[4])])
    .filter((b) => b.every((n) => Number.isFinite(n)));
  if (!bars.length) return { ok: false, provider: "binance:klines", error: "no_bars" };
  return { ok: true, provider: "binance:klines", bars, fetched_at: Math.floor(Date.now() / 1000) };
}

function parseStooqCsv(text) {
  const lines = String(text || "").trim().split("\n");
  if (lines.length < 3) return [];
  // header: Date,Open,High,Low,Close,Volume
  const out = [];
  for (const line of lines.slice(1)) {
    const p = line.split(",");
    if (p.length < 5) continue;
    const ts = Date.parse(p[0] + "T00:00:00Z");
    const [o, h, l, c] = [p[1], p[2], p[3], p[4]].map(Number);
    if (!Number.isFinite(ts) || [o, h, l, c].some((n) => !Number.isFinite(n))) continue;
    out.push([ts, o, h, l, c]);
  }
  return out;
}

async function stooqProvider(instrument, interval, opts) {
  const code = instrument.codes.stooq;
  if (!code) return { ok: false, provider: "stooq:csv", error: "no_symbol_mapping" };
  if (!STOOQ_INTERVAL[interval]) return { ok: false, provider: "stooq:csv", error: "unsupported_interval" };
  const url = `https://stooq.com/q/d/l/?s=${encodeURIComponent(code)}&i=d`;
  const fetchImpl = (opts && opts.fetchImpl) || fetch;
  let text;
  try {
    const res = await fetchImpl(url, { headers: { Accept: "text/csv" }, signal: AbortSignal.timeout(8000) });
    if (!res.ok) return { ok: false, provider: "stooq:csv", error: "provider_http_" + res.status };
    text = await res.text();
  } catch (e) {
    return { ok: false, provider: "stooq:csv", error: "provider_unreachable", detail: String(e).slice(0, 120) };
  }
  const bars = parseStooqCsv(text);
  if (!bars.length) return { ok: false, provider: "stooq:csv", error: "no_bars" };
  return { ok: true, provider: "stooq:csv", bars: bars.slice(-160), fetched_at: Math.floor(Date.now() / 1000) };
}

export const PROVIDERS = {
  "yahoo:chart": yahooProvider,
  "binance:klines": binanceProvider,
  "stooq:csv": stooqProvider,
};

function providerOrder(instrument, interval) {
  const order = ["yahoo:chart"];
  if (instrument.codes.binance) order.push("binance:klines");
  if (interval === "1d" && instrument.codes.stooq) order.push("stooq:csv");
  return order.filter((name) => !!PROVIDERS[name]);
}

/** Accept both epoch seconds and milliseconds from a provider. */
export function barSeconds(stamp) {
  const n = Number(stamp);
  if (!Number.isFinite(n)) return null;
  return Math.floor(n > 1e12 ? n / 1000 : n);
}

function precisionFor(price) {
  const p = Math.abs(Number(price) || 0);
  if (p >= 1000) return 2;
  if (p >= 10) return 3;
  if (p >= 1) return 4;
  return 5;
}

const probeCache = new Map(); // symbol|interval → {at, payload}
const PROBE_TTL_MS = 120000;

/**
 * Probe one instrument: first provider that returns bars wins, and the result
 * records which one it was, how fresh the last bar is, and what the others said.
 */
export async function probeInstrument(symbol, interval = "15m", opts = {}) {
  const key = String(symbol || "").toUpperCase();
  const instrument = INSTRUMENT_BY_SYMBOL.get(key);
  if (!instrument) return { ok: false, symbol: key, error: "unsupported_symbol" };
  if (!TIMEFRAMES.includes(interval)) return { ok: false, symbol: key, error: "unsupported_interval", interval };

  const cacheKey = `${key}|${interval}`;
  const hit = probeCache.get(cacheKey);
  if (!opts.noCache && hit && Date.now() - hit.at < PROBE_TTL_MS) return { ...hit.payload, cached: true };

  const attempts = [];
  for (const name of providerOrder(instrument, interval)) {
    const res = await PROVIDERS[name](instrument, interval, opts);
    if (!res.ok) {
      attempts.push({ provider: name, error: res.error, detail: res.detail });
      continue;
    }
    const bars = res.bars;
    const last = bars[bars.length - 1];
    const payload = {
      ok: true,
      symbol: key,
      name: instrument.name,
      asset_class: instrument.asset_class,
      strategy_eligible: isStrategyEligible(key),
      interval,
      provider: res.provider,
      bars: bars.length,
      last_bar_at: barSeconds(last[0]),
      price: Number(last[4]),
      precision: precisionFor(last[4]),
      fetched_at: res.fetched_at || Math.floor(Date.now() / 1000),
      fallbacks: attempts,
      cached: false,
    };
    probeCache.set(cacheKey, { at: Date.now(), payload });
    return payload;
  }

  const payload = {
    ok: false,
    symbol: key,
    name: instrument.name,
    asset_class: instrument.asset_class,
    strategy_eligible: isStrategyEligible(key),
    interval,
    error: attempts.some((a) => a.error === "provider_http_429") ? "provider_rate_limited" : "no_provider_returned_bars",
    attempts,
    fetched_at: Math.floor(Date.now() / 1000),
  };
  probeCache.set(cacheKey, { at: Date.now(), payload });
  return payload;
}

/** Probe the whole universe with a small concurrency window. */
export async function probeUniverse(opts = {}) {
  const interval = TIMEFRAMES.includes(opts.interval) ? opts.interval : "15m";
  const only = Array.isArray(opts.symbols) && opts.symbols.length
    ? opts.symbols.map((s) => String(s).toUpperCase()).filter((s) => INSTRUMENT_BY_SYMBOL.has(s))
    : INSTRUMENTS.map((i) => i.symbol);
  const window = Math.max(1, Math.min(Number(opts.concurrency) || 4, 8));
  const out = [];
  for (let i = 0; i < only.length; i += window) {
    const slice = only.slice(i, i + window);
    const batch = await Promise.all(slice.map((s) => probeInstrument(s, interval, opts)));
    out.push(...batch);
  }
  return {
    ok: true,
    interval,
    generated_at: Math.floor(Date.now() / 1000),
    instruments: out,
    summary: summariseUniverse(out),
  };
}

export function summariseUniverse(rows) {
  const list = Array.isArray(rows) ? rows : [];
  const available = list.filter((r) => r && r.ok);
  const providers = {};
  for (const r of list) {
    if (!r) continue;
    if (r.ok) providers[r.provider] = (providers[r.provider] || 0) + 1;
    for (const a of r.attempts || []) providers[a.provider] = providers[a.provider] || 0;
  }
  return {
    total: list.length,
    available: available.length,
    unavailable: list.length - available.length,
    strategy_eligible: list.filter((r) => r && r.strategy_eligible).length,
    providers,
    earliest_last_bar_at: available.length ? Math.min(...available.map((r) => r.last_bar_at || 0)) : null,
    newest_last_bar_at: available.length ? Math.max(...available.map((r) => r.last_bar_at || 0)) : null,
  };
}

// ---------------------------------------------------------------- watchlist
// Stored in D1 so it survives a dashboard reload and is shared between the UI
// and any agent reading the API. One row per symbol; adding twice is a no-op.

export const WATCHLIST_DDL = [
  `CREATE TABLE IF NOT EXISTS icc_watchlist (
     symbol TEXT PRIMARY KEY,
     note TEXT,
     added_at INTEGER NOT NULL
   )`,
];

export async function ensureWatchlistTable(db) {
  for (const sql of WATCHLIST_DDL) await db.prepare(sql).run();
}

export function normaliseWatchSymbol(input) {
  const symbol = String(input || "").trim().toUpperCase();
  if (!INSTRUMENT_BY_SYMBOL.has(symbol)) return { ok: false, error: "unsupported_symbol", symbol };
  return { ok: true, symbol };
}

export async function addWatch(db, input, note = null) {
  const parsed = normaliseWatchSymbol(input);
  if (!parsed.ok) return parsed;
  await ensureWatchlistTable(db);
  await db
    .prepare("INSERT INTO icc_watchlist (symbol, note, added_at) VALUES (?,?,?) ON CONFLICT(symbol) DO NOTHING")
    .bind(parsed.symbol, note === null ? null : String(note).slice(0, 200), Math.floor(Date.now() / 1000))
    .run();
  return { ok: true, symbol: parsed.symbol, action: "watching" };
}

export async function removeWatch(db, input) {
  const symbol = String(input || "").trim().toUpperCase();
  if (!symbol) return { ok: false, error: "symbol_required" };
  await ensureWatchlistTable(db);
  const res = await db.prepare("DELETE FROM icc_watchlist WHERE symbol = ?").bind(symbol).run();
  const changes = (res && res.meta && Number(res.meta.changes)) || 0;
  return { ok: true, symbol, action: changes ? "removed" : "not_watched" };
}

export async function listWatchlist(db) {
  await ensureWatchlistTable(db);
  const res = await db.prepare("SELECT symbol, note, added_at FROM icc_watchlist ORDER BY added_at ASC").all();
  const rows = (res && res.results) || [];
  return rows.map((r) => {
    const inst = INSTRUMENT_BY_SYMBOL.get(String(r.symbol).toUpperCase());
    return {
      symbol: r.symbol,
      name: inst ? inst.name : null,
      asset_class: inst ? inst.asset_class : null,
      strategy_eligible: isStrategyEligible(r.symbol),
      note: r.note,
      added_at: r.added_at,
    };
  });
}
