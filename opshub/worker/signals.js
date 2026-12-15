/**
 * ICC signals — the dashboard leg of the signal pipeline.
 *
 * The engine already generates a setup, persists it in its own SQLite
 * `signals` table and sends it to Telegram. Until now that setup never left
 * the engine, so the dashboard could only report workflow telemetry. This
 * module receives the same signal through the signed /ingest route, keeps one
 * durable row per signal_id in D1, and lets the ICC workspace read it back.
 *
 * Rules that matter:
 *  - One row per signal_id. Re-delivery is idempotent, never a second row.
 *  - Status only moves forward (pending → opened/rejected/dismissed → closed).
 *    A late or replayed event can never reopen a closed signal.
 *  - A payload that fails validation is refused, not guessed at. Nothing here
 *    invents a price, a target, or an outcome.
 *  - Telegram delivery and this store are independent: the engine emits the
 *    signal before it talks to the dashboard, and a dashboard failure never
 *    blocks Telegram.
 */

// Engine symbol → the code the keyless Yahoo chart endpoint understands.
// This is the same provider chain the ICC engine itself reads from, so the
// dashboard shows the price series the signal was actually derived from.
export const SIGNAL_SYMBOLS = {
  XAUUSD: "GC=F",
  GBPUSD: "GBPUSD=X",
  US30: "^DJI",
  NAS100: "NQ=F",
  USOIL: "CL=F",
  BTC: "BTC-USD",
};

export const SIGNAL_TIMEFRAMES = {
  "15m": { interval: "15m", range: "5d" },
  "60m": { interval: "60m", range: "1mo" },
  "1d": { interval: "1d", range: "3mo" },
};

// Higher rank wins. The dashboard must never show a closed signal as pending
// because an older event arrived second.
const STATUS_RANK = { pending: 1, rejected: 2, dismissed: 2, opened: 3, closed: 4 };

const SIGNAL_EVENT_TYPES = new Set([
  "signal.emitted",
  "signal.updated",
  "signal.opened",
  "signal.closed",
  "signal.rejected",
  "signal.dismissed",
]);

export function isSignalEvent(type) {
  return SIGNAL_EVENT_TYPES.has(String(type || ""));
}

export const SIGNAL_DDL = [
  `CREATE TABLE IF NOT EXISTS icc_signals (
     signal_id TEXT PRIMARY KEY,
     symbol TEXT NOT NULL,
     direction INTEGER NOT NULL,
     timeframe TEXT,
     entry REAL, sl REAL, tp REAL, tp_r REAL,
     tier TEXT, quality REAL, momentum REAL, session TEXT, regime INTEGER,
     status TEXT NOT NULL,
     reason TEXT,
     source TEXT,
     source_ts INTEGER,
     created_at INTEGER NOT NULL,
     updated_at INTEGER NOT NULL,
     revision INTEGER NOT NULL DEFAULT 1
   )`,
  `CREATE TABLE IF NOT EXISTS icc_signal_events (
     id INTEGER PRIMARY KEY AUTOINCREMENT,
     signal_id TEXT NOT NULL,
     status TEXT,
     revision INTEGER,
     received_at INTEGER NOT NULL,
     payload TEXT
   )`,
  `CREATE INDEX IF NOT EXISTS idx_icc_signal_events_signal ON icc_signal_events(signal_id)`,
  `CREATE TABLE IF NOT EXISTS icc_engine_results (
     signal_id TEXT PRIMARY KEY,
     r_multiple REAL,
     exit_price REAL,
     closed_at INTEGER NOT NULL,
     reason TEXT,
     source TEXT,
     created_at INTEGER NOT NULL
   )`,
];

export async function ensureSignalTables(db) {
  for (const sql of SIGNAL_DDL) await db.prepare(sql).run();
}

function num(value) {
  if (value === null || value === undefined || value === "") return null;
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}

function text(value, max = 400) {
  return value === null || value === undefined ? "" : String(value).slice(0, max);
}

/**
 * Validate a raw signal payload. Returns {ok:true, value} or {ok:false, error}.
 * Anything the engine did not actually measure stays null.
 */
export function normaliseSignal(body) {
  if (!body || typeof body !== "object") return { ok: false, error: "not an object" };
  const symbol = text(body.symbol, 16).toUpperCase();
  if (!/^[A-Z0-9]{2,16}$/.test(symbol)) return { ok: false, error: "invalid symbol" };
  const direction = num(body.direction);
  if (direction !== 1 && direction !== -1) return { ok: false, error: "direction must be 1 or -1" };
  const entry = num(body.entry);
  const sl = num(body.sl);
  if (entry === null || entry <= 0) return { ok: false, error: "invalid entry" };
  if (sl === null || sl <= 0) return { ok: false, error: "invalid stop loss" };
  if (entry === sl) return { ok: false, error: "entry equals stop loss" };

  const status = text(body.status || "pending", 16).toLowerCase();
  if (!STATUS_RANK[status]) return { ok: false, error: "invalid status" };

  const createdRaw = num(body.created_at);
  const createdAt = createdRaw && createdRaw > 0 ? Math.floor(createdRaw > 1e12 ? createdRaw / 1000 : createdRaw) : Math.floor(Date.now() / 1000);
  const signalId = text(body.signal_id, 120) ||
    `${symbol}|${direction}|${entry.toFixed(5)}|${createdAt}`;

  const risk = Math.abs(entry - sl);
  // The engine reports tp_r (a multiple of risk). A price is only accepted when
  // it is genuinely on the same scale as entry/sl; otherwise it is derived.
  const tpR = num(body.tp_r);
  const candidate = num(body.tp);
  const tpPrice = num(body.tp_price) ?? (candidate !== null && risk > 0 && Math.abs(candidate - entry) < risk * 50
    ? candidate
    : null);

  return {
    ok: true,
    value: {
      signal_id: signalId,
      symbol,
      direction,
      timeframe: text(body.tf || body.timeframe || "", 12) || null,
      entry,
      sl,
      tp: tpPrice,
      tp_r: tpR,
      tier: text(body.tier, 16) || null,
      quality: num(body.quality),
      momentum: num(body.momentum),
      session: text(body.session, 12) || null,
      regime: num(body.regime),
      status,
      reason: text(body.reason, 400),
      source: text(body.source || "icc-engine", 40),
      source_ts: createdRaw && createdRaw > 0 ? createdAt : null,
      created_at: createdAt,
      updated_at: Math.floor(Date.now() / 1000),
      revision: num(body.revision) ?? 1,
    },
  };
}

/**
 * Store a signal event. Idempotent, and status only advances.
 * Returns {action, signal_id, status}.
 */
export async function ingestSignalEvent(db, body) {
  const parsed = normaliseSignal(body);
  if (!parsed.ok) return { action: "rejected", error: parsed.error };
  const s = parsed.value;
  const rank = STATUS_RANK[s.status];

  const existing = await db
    .prepare("SELECT signal_id, status, revision, updated_at FROM icc_signals WHERE signal_id = ?")
    .bind(s.signal_id)
    .first();

  let action;
  if (!existing) {
    await db
      .prepare(
        `INSERT INTO icc_signals (signal_id, symbol, direction, timeframe, entry, sl, tp, tp_r,
           tier, quality, momentum, session, regime, status, reason, source, source_ts,
           created_at, updated_at, revision)
         VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`
      )
      .bind(
        s.signal_id, s.symbol, s.direction, s.timeframe, s.entry, s.sl, s.tp, s.tp_r,
        s.tier, s.quality, s.momentum, s.session, s.regime, s.status, s.reason, s.source,
        s.source_ts, s.created_at, s.updated_at, s.revision
      )
      .run();
    action = "inserted";
  } else {
    const prevRank = STATUS_RANK[String(existing.status || "").toLowerCase()] || 0;
    const incomingRank = rank;
    if (incomingRank > prevRank) {
      // Forward transition: the outcome fields and status both move.
      await db
        .prepare(
          `UPDATE icc_signals SET status = ?, reason = ?, updated_at = ?, revision = revision + 1,
             tp = COALESCE(?, tp), tp_r = COALESCE(?, tp_r)
           WHERE signal_id = ?`
        )
        .bind(s.status, s.reason, s.updated_at, s.tp, s.tp_r, s.signal_id)
        .run();
      action = "advanced";
    } else if (incomingRank === prevRank) {
      // Same state re-delivered: refresh the descriptive fields only.
      await db
        .prepare(
          `UPDATE icc_signals SET reason = ?, updated_at = MAX(updated_at, ?),
             quality = COALESCE(?, quality), momentum = COALESCE(?, momentum)
           WHERE signal_id = ?`
        )
        .bind(s.reason, s.updated_at, s.quality, s.momentum, s.signal_id)
        .run();
      action = "refreshed";
    } else {
      action = "stale"; // never move backwards
    }
  }

  // The engine's own managed close is the authoritative result for a tracked
  // signal. Store it beside the derived hypothetical outcome, never inside it.
  const realized = num(body.realized_r);
  if (s.status === "closed" && realized !== null) {
    const now = Math.floor(Date.now() / 1000);
    let exitPrice = num(body.exit_price);
    if (exitPrice === null) {
      const risk = Math.abs(Number(s.entry) - Number(s.sl));
      if (Number.isFinite(risk) && risk > 0) {
        exitPrice = Number((Number(s.entry) + Number(s.direction) * risk * realized).toFixed(8));
      }
    }
    await db
      .prepare(
        `INSERT INTO icc_engine_results (signal_id, r_multiple, exit_price, closed_at, reason, source, created_at)
         VALUES (?,?,?,?,?,?,?)
         ON CONFLICT(signal_id) DO UPDATE SET
           r_multiple = excluded.r_multiple, exit_price = excluded.exit_price,
           closed_at = excluded.closed_at, reason = excluded.reason`
      )
      .bind(
        s.signal_id, realized, exitPrice, s.updated_at || now,
        s.reason || "managed close", "icc-engine", now
      )
      .run();
  }

  await db
    .prepare(
      "INSERT INTO icc_signal_events (signal_id, status, revision, received_at, payload) VALUES (?,?,?,?,?)"
    )
    .bind(s.signal_id, s.status, s.revision, Math.floor(Date.now() / 1000), JSON.stringify(body).slice(0, 4000))
    .run();

  return { action, signal_id: s.signal_id, status: s.status, realized_r: realized };
}

// ------------------------------------------------------------------ read side

export async function listEngineResults(db, opts = {}) {
  const limit = Math.min(Math.max(Number(opts.limit) || 500, 1), 2000);
  const res = await db
    .prepare(
      `SELECT er.signal_id, er.r_multiple, er.exit_price, er.closed_at, er.reason, er.source,
              s.symbol AS symbol, s.timeframe AS timeframe, s.direction AS direction
         FROM icc_engine_results er
         LEFT JOIN icc_signals s ON s.signal_id = er.signal_id
        ORDER BY er.closed_at DESC LIMIT ?`
    )
    .bind(limit)
    .all();
  return res.results || [];
}

export async function listSignals(db, opts = {}) {
  const limit = Math.min(Math.max(Number(opts.limit) || 50, 1), 200);
  const where = [];
  const binds = [];
  if (opts.symbol) {
    where.push("s.symbol = ?");
    binds.push(String(opts.symbol).toUpperCase());
  }
  if (opts.status) {
    where.push("s.status = ?");
    binds.push(String(opts.status).toLowerCase());
  }
  // The outcome is joined in, not merged: a signal without an evaluated
  // outcome keeps reading as null rather than as an implied result.
  const sql =
    "SELECT s.signal_id, s.symbol, s.direction, s.timeframe, s.entry, s.sl, s.tp, s.tp_r, s.tier," +
    " s.quality, s.momentum, s.session, s.regime, s.status, s.reason, s.source, s.source_ts," +
    " s.created_at, s.updated_at, s.revision," +
    " o.state AS outcome_state, o.r_multiple AS outcome_r, o.exit_at AS outcome_exit_at," +
    " o.exit_reason AS outcome_reason, o.execution_mode AS outcome_mode," +
    " er.r_multiple AS engine_r, er.exit_price AS engine_exit_price," +
    " er.closed_at AS engine_closed_at, er.reason AS engine_reason" +
    " FROM icc_signals s LEFT JOIN icc_signal_outcomes o ON o.signal_id = s.signal_id" +
    " LEFT JOIN icc_engine_results er ON er.signal_id = s.signal_id" +
    (where.length ? " WHERE " + where.join(" AND ") : "") +
    " ORDER BY s.created_at DESC, s.revision DESC LIMIT ?";
  const res = await db.prepare(sql).bind(...binds, limit).all();
  const rows = res.results || [];
  return rows.map((row) => {
    const risk = Math.abs(Number(row.entry) - Number(row.sl));
    return {
      ...row,
      side: Number(row.direction) === 1 ? "BUY" : "SELL",
      risk: Number.isFinite(risk) ? Number(risk.toFixed(5)) : null,
      tp_price: row.tp !== null && row.tp !== undefined
        ? Number(row.tp)
        : (row.tp_r !== null && row.tp_r !== undefined && Number.isFinite(risk)
          ? Number((Number(row.entry) + Number(row.direction) * risk * Number(row.tp_r)).toFixed(5))
          : null),
    };
  });
}

/**
 * Split measured outcomes by the signal's own characteristics (tier, quality
 * score band, momentum band and session). Only the same measured wins/losses
 * used for the headline count are bucketed; a signal without a result is
 * never included in a win rate.
 */
export function summariseSignalQuality(rows) {
  const band = (value, cuts) => {
    const v = value === null || value === undefined || value === "" ? NaN : Number(value);
    if (!Number.isFinite(v)) return "unrated";
    for (const [label, test] of cuts) if (test(v)) return label;
    return "other";
  };
  const qualityBands = [["below 50", (v) => v < 50], ["50-59", (v) => v < 60], ["60-69", (v) => v < 70], ["70-79", (v) => v < 80], ["80+", (v) => v >= 80]];
  const momentumBands = [["below 25", (v) => v < 25], ["25-49", (v) => v < 50], ["50-74", (v) => v < 75], ["75+", (v) => v >= 75]];
  const groups = { tier: new Map(), quality: new Map(), momentum: new Map(), session: new Map() };
  const add = (field, bucket, r) => {
    const key = field + ":" + bucket;
    const map = groups[field];
    if (!map.has(key)) map.set(key, { bucket, wins: 0, losses: 0, total_r: 0, evaluated: 0 });
    const g = map.get(key);
    g.evaluated += 1;
    g.total_r += r;
    if (r > 0) g.wins += 1; else if (r < 0) g.losses += 1;
  };
  for (const row of rows) {
    let r = row.engine_r !== null && row.engine_r !== undefined ? Number(row.engine_r)
      : (row.outcome_r !== null && row.outcome_r !== undefined ? Number(row.outcome_r) : null);
    if (r === null || !Number.isFinite(r)) {
      if (row.outcome_state === "target_reached") r = 1;
      else if (row.outcome_state === "stop_reached") r = -1;
    }
    if (r === null || !Number.isFinite(r) || ["expired", "invalidated"].includes(String(row.outcome_state || ""))) continue;
    const fromEngine = row.engine_r !== null && row.engine_r !== undefined;
    const fromOutcome = ["target_reached", "stop_reached", "closed"].includes(String(row.outcome_state || ""));
    if (!fromEngine && !fromOutcome) continue;
    add("tier", String(row.tier || "unrated"), r);
    add("quality", band(row.quality, qualityBands), r);
    add("momentum", band(row.momentum, momentumBands), r);
    add("session", String(row.session || "unknown"), r);
  }
  const finish = (map) => [...map.values()].map((g) => ({
    ...g,
    total_r: Number(g.total_r.toFixed(2)),
    avg_r: g.evaluated ? Number((g.total_r / g.evaluated).toFixed(2)) : null,
    win_rate: g.evaluated ? Number((g.wins / g.evaluated).toFixed(4)) : null,
    sample_size: g.evaluated >= 30 ? "adequate" : g.evaluated >= 10 ? "small" : "very_small",
  })).sort((a, b) => (b.win_rate || 0) - (a.win_rate || 0) || b.evaluated - a.evaluated);
  return { tier: finish(groups.tier), quality: finish(groups.quality), momentum: finish(groups.momentum), session: finish(groups.session) };
}

export function summariseSignals(rows) {
  const out = { total: rows.length, pending: 0, opened: 0, closed: 0, rejected: 0, dismissed: 0, today: 0, instruments: [], wins: 0, losses: 0, evaluated: 0 };
  const dayStart = new Date();
  dayStart.setHours(0, 0, 0, 0);
  const dayStartSec = Math.floor(dayStart.getTime() / 1000);
  const instruments = new Set();
  for (const row of rows) {
    const status = String(row.status || "");
    if (status in out) out[status] += 1;
    if (Number(row.created_at) >= dayStartSec) out.today += 1;
    if (row.symbol) instruments.add(row.symbol);
    // A win/loss is counted only from a measured result: the engine's managed
    // close when it exists, otherwise a terminal candle outcome.
    let r = row.engine_r !== null && row.engine_r !== undefined ? Number(row.engine_r)
      : (row.outcome_r !== null && row.outcome_r !== undefined ? Number(row.outcome_r) : null);
    if (r === null || !Number.isFinite(r)) {
      if (row.outcome_state === "target_reached") r = 1;
      else if (row.outcome_state === "stop_reached") r = -1;
    }
    if (r !== null && Number.isFinite(r) && !["expired", "invalidated"].includes(String(row.outcome_state || ""))) {
      if (row.engine_r !== null && row.engine_r !== undefined) {
        out.evaluated += 1;
        if (r > 0) out.wins += 1; else if (r < 0) out.losses += 1;
      } else if (["target_reached", "stop_reached", "closed"].includes(String(row.outcome_state || ""))) {
        out.evaluated += 1;
        if (r > 0) out.wins += 1; else if (r < 0) out.losses += 1;
      }
    }
  }
  out.instruments = [...instruments].sort();
  out.win_rate = out.evaluated ? Number((out.wins / out.evaluated).toFixed(4)) : null;
  out.breakdown = summariseSignalQuality(rows);
  out.latest_created_at = rows.length
    ? rows.reduce((max, r) => Math.max(max, Number(r.created_at) || 0), 0)
    : null;
  return out;
}

// ------------------------------------------------------------------ candles

const candleCache = new Map(); // key → {at, payload}
const CANDLE_TTL_MS = 120000;

// Second keyless sources for the same instrument. They are tried only after
// Yahoo fails, and every payload names the provider that actually served it.
const BINANCE_SYMBOLS = { "BTC-USD": "BTCUSDT", "ETH-USD": "ETHUSDT" };
const KRAKEN_SYMBOLS = { "BTC-USD": "XXBTZUSD", "ETH-USD": "XETHZUSD" };
const KRAKEN_INTERVALS = { "15m": 15, "60m": 60, "1d": 1440 };
// Yahoo answers 429 from one host while the other still serves the same chart,
// so both hosts are tried before a second provider is used.
export const YAHOO_HOSTS = ["query1.finance.yahoo.com", "query2.finance.yahoo.com"];
const STOOQ_SYMBOLS = {
  "GC=F": "xauusd", "GBPUSD=X": "gbpusd", "^DJI": "^dji",
  "NQ=F": "^ndx", "CL=F": "cl.f", "BTC-USD": "btcusd",
};

function barsFromRows(rows) {
  const bars = [];
  for (const row of rows) {
    const ts = Number(row[0]);
    const o = Number(row[1]);
    const h = Number(row[2]);
    const l = Number(row[3]);
    const c = Number(row[4]);
    if (![ts, o, h, l, c].every(Number.isFinite)) continue;
    if (!(o > 0 && h > 0 && l > 0 && c > 0) || h < l) continue;
    bars.push([ts > 1e12 ? Math.floor(ts / 1000) : ts, o, h, l, c]);
  }
  return bars.sort((a, b) => a[0] - b[0]);
}

async function binanceBars(code, interval, fetchImpl) {
  const pair = BINANCE_SYMBOLS[code];
  if (!pair) return null;
  const binanceInterval = interval === "60m" ? "1h" : interval;
  const url = `https://data-api.binance.vision/api/v3/klines?symbol=${pair}&interval=${binanceInterval}&limit=180`;
  const res = await fetchImpl(url, { signal: AbortSignal.timeout(8000) });
  if (!res.ok) return null;
  const rows = await res.json();
  if (!Array.isArray(rows)) return null;
  const bars = barsFromRows(rows);
  return bars.length ? bars : null;
}

async function krakenBars(code, interval, fetchImpl) {
  const pair = KRAKEN_SYMBOLS[code];
  const minutes = KRAKEN_INTERVALS[interval];
  if (!pair || !minutes) return null;
  const url = `https://api.kraken.com/0/public/OHLC?pair=${pair}&interval=${minutes}`;
  const res = await fetchImpl(url, { signal: AbortSignal.timeout(8000) });
  if (!res.ok) return null;
  const data = await res.json();
  if (!data || (Array.isArray(data.error) && data.error.length)) return null;
  const rows = Object.entries(data.result || {}).find(([key]) => key !== "last");
  if (!rows || !Array.isArray(rows[1])) return null;
  const bars = barsFromRows(rows[1]);
  return bars.length ? bars.slice(-180) : null;
}

async function stooqBars(chartCode, fetchImpl) {
  const stooqCode = STOOQ_SYMBOLS[chartCode];
  if (!stooqCode) return null;
  const url = `https://stooq.com/q/d/l/?s=${encodeURIComponent(stooqCode)}&i=d`;
  const res = await fetchImpl(url, { signal: AbortSignal.timeout(8000) });
  if (!res.ok) return null;
  const text = await res.text();
  const lines = text.trim().split("\n");
  if (lines.length < 2 || !/^date,/i.test(lines[0])) return null;
  const rows = [];
  for (const line of lines.slice(1)) {
    const parts = line.split(",");
    if (parts.length < 5) continue;
    const ts = Math.floor(Date.parse(parts[0] + "T00:00:00Z") / 1000);
    rows.push([ts, parts[1], parts[2], parts[3], parts[4]]);
  }
  const bars = barsFromRows(rows);
  return bars.length ? bars.slice(-180) : null;
}

export function yahooCode(symbol) {
  return SIGNAL_SYMBOLS[String(symbol || "").toUpperCase()] || null;
}

/**
 * One chart read against the Yahoo hosts in turn. A definitive 4xx (other than
 * 429) stops the host loop; the first status seen is kept so the caller can
 * still report why every host refused.
 */
async function yahooChart(code, tf, fetchImpl) {
  const path = `/v8/finance/chart/${encodeURIComponent(code)}?interval=${encodeURIComponent(tf.interval)}&range=${encodeURIComponent(tf.range)}`;
  let status = 0;
  for (const host of YAHOO_HOSTS) {
    try {
      const res = await fetchImpl("https://" + host + path, {
        headers: { "User-Agent": "Mozilla/5.0 (compatible; OpsHub/3)", Accept: "*/*" },
        signal: AbortSignal.timeout(8000),
      });
      if (res.ok) return { json: await res.json(), status: 200, host };
      if (!status) status = res.status;
      // Only a rate limit or a server error moves on to the second host. A
      // definite answer (404) or a dead network does not, so one outage never
      // doubles the wait or multiplies attempts.
      if (res.status !== 429 && res.status < 500) return { json: null, status };
    } catch (_) {
      return { json: null, status };
    }
  }
  return { json: null, status };
}

/**
 * Read the same keyless Yahoo chart series the engine reads.
 * Returns {ok:true, bars, source, fetched_at, cached} or {ok:false, error}.
 * Never fabricates a candle: an unavailable provider is an error the dashboard
 * shows, not a flat line.
 */
export async function fetchCandles(symbol, interval = "15m", opts = {}) {
  // A caller that holds the chart code (the instrument universe does) passes
  // it in, so a chart-only symbol is not refused just because the strategy
  // does not trade it.
  const code = String(opts.code || "") || yahooCode(symbol);
  if (!code) return { ok: false, error: "unsupported_symbol", symbol };
  const tf = SIGNAL_TIMEFRAMES[interval];
  if (!tf) return { ok: false, error: "unsupported_interval", interval };
  const fetchImpl = opts.fetchImpl || fetch;
  const limit = Number(opts.limit) || 160;

  const key = `${code}|${interval}`;
  const hit = candleCache.get(key);
  if (hit && Date.now() - hit.at < CANDLE_TTL_MS) {
    return { ...hit.payload, cached: true };
  }

  const chart = await yahooChart(code, tf, fetchImpl);
  const json = chart.json;
  const yahooStatus = chart.status;

  let bars = [];
  const result = json && json.chart && json.chart.result && json.chart.result[0];
  const quote = result && result.indicators && result.indicators.quote && result.indicators.quote[0];
  if (result && quote) {
    const stamps = result.timestamp || [];
    for (let i = 0; i < stamps.length; i++) {
      const o = quote.open && quote.open[i];
      const h = quote.high && quote.high[i];
      const l = quote.low && quote.low[i];
      const c = quote.close && quote.close[i];
      if ([o, h, l, c].some((v) => v === null || v === undefined)) continue;
      bars.push([Number(stamps[i]), Number(o), Number(h), Number(l), Number(c)]);
    }
  }

  let source = "yahoo:chart";
  if (!bars.length) {
    // A second keyless provider for the same instrument. If both fail the
    // dashboard shows the failure, never a filled-in price.
    try {
      bars = (await binanceBars(code, interval, fetchImpl)) || [];
      if (bars.length) source = "binance:klines";
    } catch (_) { bars = []; }
  }
  if (!bars.length && KRAKEN_SYMBOLS[code]) {
    try {
      bars = (await krakenBars(code, interval, fetchImpl)) || [];
      if (bars.length) source = "kraken:ohlc";
    } catch (_) { bars = []; }
  }
  if (!bars.length && interval === "1d") {
    try {
      bars = (await stooqBars(code, fetchImpl)) || [];
      if (bars.length) source = "stooq:daily";
    } catch (_) { bars = []; }
  }
  if (!bars.length) {
    return {
      ok: false,
      error: yahooStatus ? "provider_http_" + yahooStatus : "provider_unreachable",
      symbol, code, providers_tried: ["yahoo", "binance", "kraken", "stooq"].filter((p) =>
        p === "yahoo" || p === "binance" && !!BINANCE_SYMBOLS[code] || p === "kraken" && !!KRAKEN_SYMBOLS[code] ||
        p === "stooq" && !!STOOQ_SYMBOLS[code] && interval === "1d"),
    };
  }

  const payload = {
    ok: true,
    symbol: String(symbol).toUpperCase(),
    code,
    interval,
    source,
    fetched_at: Math.floor(Date.now() / 1000),
    bars: bars.slice(-limit),
    cached: false,
  };
  candleCache.set(key, { at: Date.now(), payload });
  return payload;
}
