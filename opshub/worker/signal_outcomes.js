/**
 * ICC signal outcomes — what happened after the alert, from real candles.
 *
 * Every rule below is explicit and versioned (OUTCOME_RULES.version). Nothing
 * here reads the future, guesses a fill, or invents a price:
 *
 *  1. Only bars that OPEN strictly after the signal's `created_at` are eligible.
 *     The signal was derived from the bar that closed before it, so that bar can
 *     never be used as evidence of an outcome.
 *  2. A limit fill is modelled at the signal's own entry price — never better.
 *  3. Entry is touched when the bar's low <= entry (BUY) or high >= entry (SELL).
 *  4. Before a fill, a bar CLOSING beyond the stop invalidates the setup. An
 *     unfilled setup has no position and therefore no P&L (r_multiple = 0).
 *  5. If no fill happens inside the entry window the signal EXPIRES.
 *  6. The entry bar itself is not used for exit checks: intrabar order is
 *     unknown, so assuming "entry then target" would flatter every result.
 *  7. When one bar touches both stop and target, the STOP wins and the outcome
 *     is flagged `ambiguous` — the honest, conservative reading.
 *  8. A position still open after the hold window is CLOSED at the last close.
 *  9. Terminal states are final. Re-evaluation preserves the first terminal
 *     record and appends history; it never rewrites a closed outcome.
 *
 * Hypothetical performance (this module), paper trades and imported broker
 * trades are stored with an explicit `execution_mode` and are never merged into
 * one statistic.
 */

export const OUTCOME_RULES = {
  version: "icc-outcome-v1",
  entryWindowBars: { "15m": 32, "60m": 24, "1d": 5 },
  maxHoldBars: { "15m": 96, "60m": 60, "1d": 20 },
  ambiguousBar: "stop_wins",
  entryBarExcludedFromExits: true,
  minSamplesForStats: 30,
};

const BASE_MINUTES = { "15m": 15, "60m": 60, "1d": 1440 };

/**
 * The engine labels a signal with the strategy slot it came from ("H4-slot"),
 * not with a candle timeframe, so the reader must translate it. A slot maps to
 * the nearest series the candle provider really serves; `group` says how many
 * of those base bars make one slot bar.
 */
export function slotProfile(timeframe) {
  const tf = String(timeframe || "").trim();
  if (BASE_MINUTES[tf]) return { base: tf, minutes: BASE_MINUTES[tf], group: 1 };
  const m = /^(M|H|D|W)(\d+)-?slot$/i.exec(tf);
  if (!m) return null;
  const unit = { M: 1, H: 60, D: 1440, W: 10080 }[m[1].toUpperCase()];
  const minutes = unit * Number(m[2]);
  if (!(minutes > 0)) return null;
  if (minutes >= 1440) return { base: "1d", minutes, group: Math.max(1, Math.round(minutes / 1440)) };
  if (minutes > 60) return { base: "60m", minutes, group: minutes / 60 };
  if (minutes > 15) return { base: "15m", minutes, group: minutes / 15 };
  // Finer than the smallest series the provider serves: nothing to read.
  return minutes === 15 ? { base: "15m", minutes, group: 1 } : null;
}

/**
 * Fold base bars into slot bars on real UTC boundaries: first open, highest
 * high, lowest low, last close. Prices are never interpolated or invented, and
 * an incomplete last bucket is kept as it stands.
 */
export function aggregateBars(bars, minutes) {
  const size = Math.max(1, Number(minutes) || 0) * 60;
  const buckets = new Map();
  for (const b of Array.isArray(bars) ? bars : []) {
    if (!Array.isArray(b) || b.length < 5) continue;
    const ts = Number(b[0]);
    if (!Number.isFinite(ts)) continue;
    const key = Math.floor(ts / size) * size;
    const hit = buckets.get(key);
    if (!hit) buckets.set(key, { ts: key, o: Number(b[1]), h: Number(b[2]), l: Number(b[3]), c: Number(b[4]) });
    else {
      hit.h = Math.max(hit.h, Number(b[2]));
      hit.l = Math.min(hit.l, Number(b[3]));
      hit.c = Number(b[4]);
    }
  }
  return [...buckets.values()]
    .filter((b) => [b.o, b.h, b.l, b.c].every(Number.isFinite) && b.o > 0 && b.c > 0 && b.h >= b.l)
    .sort((a, b) => a.ts - b.ts)
    .map((b) => [b.ts, b.o, b.h, b.l, b.c]);
}

export const TERMINAL_STATES = new Set([
  "target_reached",
  "stop_reached",
  "expired",
  "invalidated",
  "closed",
]);

const STATE_RANK = {
  pending: 1,
  entry_reached: 2,
  target_reached: 3,
  stop_reached: 3,
  expired: 3,
  invalidated: 3,
  closed: 3,
};

export const EXECUTION_MODES = new Set(["hypothetical", "paper", "broker"]);

export const OUTCOME_DDL = [
  `CREATE TABLE IF NOT EXISTS icc_signal_outcomes (
     signal_id TEXT PRIMARY KEY,
     state TEXT NOT NULL,
     execution_mode TEXT NOT NULL DEFAULT 'hypothetical',
     entry_at INTEGER, entry_price REAL,
     exit_at INTEGER, exit_price REAL, exit_reason TEXT,
     r_multiple REAL, mfe_r REAL, mae_r REAL,
     bars_to_entry INTEGER, bars_held INTEGER,
     ambiguous INTEGER NOT NULL DEFAULT 0,
     provider TEXT, rule_version TEXT NOT NULL,
     evaluated_at INTEGER NOT NULL,
     event_count INTEGER NOT NULL DEFAULT 1,
     provenance TEXT
   )`,
  `CREATE TABLE IF NOT EXISTS icc_signal_outcome_events (
     id INTEGER PRIMARY KEY AUTOINCREMENT,
     signal_id TEXT NOT NULL,
     state TEXT NOT NULL,
     at INTEGER NOT NULL,
     detail TEXT,
     rule_version TEXT NOT NULL,
     provenance TEXT
   )`,
  `CREATE INDEX IF NOT EXISTS idx_icc_outcome_events_signal ON icc_signal_outcome_events(signal_id)`,
  `CREATE TABLE IF NOT EXISTS icc_trades (
     trade_id TEXT PRIMARY KEY,
     execution_mode TEXT NOT NULL,
     signal_id TEXT,
     symbol TEXT NOT NULL,
     direction INTEGER NOT NULL,
     entry REAL, exit REAL, sl REAL, tp REAL, volume REAL,
     opened_at INTEGER, closed_at INTEGER,
     gross_profit REAL, currency TEXT,
     broker TEXT, account TEXT, ticket TEXT,
     r_multiple REAL, match_state TEXT NOT NULL,
     provenance TEXT, imported_at INTEGER NOT NULL
   )`,
  `CREATE UNIQUE INDEX IF NOT EXISTS idx_icc_trades_ticket ON icc_trades(execution_mode, broker, ticket) WHERE ticket IS NOT NULL`,
  `CREATE INDEX IF NOT EXISTS idx_icc_trades_signal ON icc_trades(signal_id)`,
];

export async function ensureOutcomeTables(db) {
  for (const sql of OUTCOME_DDL) await db.prepare(sql).run();
}

function toSec(ts) {
  const n = Number(ts);
  if (!Number.isFinite(n)) return null;
  return n > 1e11 ? Math.floor(n / 1000) : Math.floor(n);
}

function round(value, digits = 4) {
  if (!Number.isFinite(value)) return null;
  const f = 10 ** digits;
  return Math.round(value * f) / f;
}

/**
 * Evaluate one stored signal against a candle series.
 * Pure function: no network, no database, no clock beyond what is passed in.
 * Returns {state, resolved, ...evidence} — never a fabricated price.
 */
export function evaluateSignal(signal, bars, opts = {}) {
  const rules = opts.rules || OUTCOME_RULES;
  const dir = Number(signal.direction) === 1 ? 1 : Number(signal.direction) === -1 ? -1 : null;
  const entry = Number(signal.entry);
  const sl = Number(signal.sl);
  if (dir === null) return { state: "pending", resolved: false, why: "invalid_direction" };
  if (!Number.isFinite(entry) || entry <= 0) return { state: "pending", resolved: false, why: "invalid_entry" };
  if (!Number.isFinite(sl) || sl <= 0) return { state: "pending", resolved: false, why: "invalid_stop" };
  const risk = Math.abs(entry - sl);
  if (!(risk > 0)) return { state: "pending", resolved: false, why: "zero_risk" };

  const tpRaw = signal.tp_price !== undefined && signal.tp_price !== null ? signal.tp_price : signal.tp;
  const tp = Number(tpRaw);
  const hasTarget = Number.isFinite(tp) && tp > 0 && Math.abs(tp - entry) > 1e-12;

  const tf = String(signal.timeframe || "15m");
  const entryWindow = rules.entryWindowBars[tf] ?? rules.entryWindowBars["15m"];
  const maxHold = rules.maxHoldBars[tf] ?? rules.maxHoldBars["15m"];
  const createdSec = toSec(signal.created_at) ?? 0;

  const series = (Array.isArray(bars) ? bars : [])
    .filter((b) => Array.isArray(b) && b.length >= 5)
    .map((b) => [toSec(b[0]), Number(b[1]), Number(b[2]), Number(b[3]), Number(b[4])])
    .filter((b) => b[0] !== null && [b[1], b[2], b[3], b[4]].every((v) => Number.isFinite(v)))
    .sort((a, b) => a[0] - b[0]);

  const eligible = series.filter((b) => b[0] > createdSec);
  const base = {
    resolved: false,
    bars_available: eligible.length,
    entry_window_bars: entryWindow,
    max_hold_bars: maxHold,
    rule_version: rules.version,
  };

  if (!eligible.length) {
    return { ...base, state: "pending", why: "series_does_not_cover_signal" };
  }

  // The bar the setup was derived from tells us which side the market was on,
  // so a pullback entry and a breakout entry fill from opposite directions.
  const before = series.filter((b) => b[0] <= createdSec);
  const refPrice = before.length ? before[before.length - 1][4] : null;

  // ---- phase 1: did price ever reach the entry, or did the setup die first?
  let entryIdx = -1;
  const windowBars = eligible.slice(0, entryWindow);
  for (let i = 0; i < windowBars.length; i++) {
    const [ts, , high, low, close] = windowBars[i];
    let touched;
    if (refPrice === null) {
      // No reference price: the bar must genuinely span the level.
      touched = high >= entry && low <= entry;
    } else if (refPrice > entry) {
      touched = low <= entry; // price has to come down to the level
    } else if (refPrice < entry) {
      touched = high >= entry; // price has to rise to the level
    } else {
      touched = true; // already at the level: the next bar fills it
    }
    if (touched) {
      entryIdx = i;
      break;
    }
    const beyond = dir === 1 ? close < sl : close > sl;
    if (beyond) {
      return {
        ...base,
        state: "invalidated",
        resolved: true,
        entry_at: null,
        entry_price: null,
        exit_at: ts,
        exit_price: round(close, 5),
        exit_reason: "closed_beyond_stop_before_entry",
        r_multiple: 0,
        mfe_r: 0,
        mae_r: 0,
        bars_to_entry: null,
        bars_held: 0,
        why: "setup invalidated before a fill; no position, no P&L",
      };
    }
  }

  if (entryIdx < 0) {
    if (eligible.length >= entryWindow) {
      return {
        ...base,
        state: "expired",
        resolved: true,
        entry_at: null,
        entry_price: null,
        exit_at: windowBars[windowBars.length - 1][0],
        exit_price: null,
        exit_reason: "entry_window_elapsed",
        r_multiple: 0,
        mfe_r: 0,
        mae_r: 0,
        bars_to_entry: null,
        bars_held: 0,
        why: "entry not touched inside the entry window; no position, no P&L",
      };
    }
    return {
      ...base,
      state: "pending",
      resolved: false,
      why: "entry_window_still_open",
      bars_to_entry: null,
      bars_held: 0,
    };
  }

  // ---- phase 2: the fill happened. Walk forward from the NEXT bar.
  const entryBar = eligible[entryIdx];
  const holdBars = eligible.slice(entryIdx + 1, entryIdx + 1 + maxHold);
  const entered = {
    ...base,
    resolved: false,
    state: "entry_reached",
    entry_at: entryBar[0],
    entry_price: entry,
    bars_to_entry: entryIdx + 1,
    bars_held: holdBars.length,
  };

  let mfe = 0;
  let mae = 0;
  for (let i = 0; i < holdBars.length; i++) {
    const [ts, , high, low, close] = holdBars[i];
    const favourable = dir === 1 ? high - entry : entry - low;
    const adverse = dir === 1 ? entry - low : high - entry;
    mfe = Math.max(mfe, favourable / risk);
    // Maximum adverse excursion is negative by definition: it is the worst
    // the position went against the entry, in R.
    mae = Math.min(mae, -adverse / risk);

    const stopHit = dir === 1 ? low <= sl : high >= sl;
    const targetHit = hasTarget && (dir === 1 ? high >= tp : low <= tp);

    if (stopHit || targetHit) {
      const stopWins = stopHit; // rule 7: conservative on an ambiguous bar
      const exitPrice = stopWins ? sl : tp;
      return {
        ...entered,
        resolved: true,
        state: stopWins ? "stop_reached" : "target_reached",
        exit_at: ts,
        exit_price: round(exitPrice, 5),
        exit_reason: stopWins
          ? targetHit ? "stop_hit_same_bar_as_target" : "stop_hit"
          : "target_hit",
        r_multiple: round((dir * (exitPrice - entry)) / risk),
        mfe_r: round(mfe),
        mae_r: round(mae),
        bars_held: i + 1,
        ambiguous: Boolean(stopHit && targetHit),
        close_in_bar: round(close, 5),
      };
    }
  }

  if (holdBars.length >= maxHold) {
    const last = holdBars[holdBars.length - 1];
    return {
      ...entered,
      resolved: true,
      state: "closed",
      exit_at: last[0],
      exit_price: round(last[4], 5),
      exit_reason: "hold_window_elapsed",
      r_multiple: round((dir * (last[4] - entry)) / risk),
      mfe_r: round(mfe),
      mae_r: round(mae),
      bars_held: holdBars.length,
      ambiguous: false,
    };
  }

  return {
    ...entered,
    mfe_r: round(mfe),
    mae_r: round(mae),
    why: "position still open inside the hold window",
  };
}

/**
 * Persist an evaluation. Terminal states are final; history is append-only, so
 * a re-run can extend the record but can never rewrite a closed outcome.
 */
export async function recordOutcome(db, signalId, outcome, provenance = {}) {
  await ensureOutcomeTables(db);
  const now = Math.floor(Date.now() / 1000);
  const state = String(outcome.state || "pending");
  const ruleVersion = String(outcome.rule_version || outcome.rule || OUTCOME_RULES.version);
  const prov = JSON.stringify({ ...provenance, rule_version: ruleVersion }).slice(0, 4000);

  const existing = await db
    .prepare("SELECT state, event_count FROM icc_signal_outcomes WHERE signal_id = ?")
    .bind(signalId)
    .first();

  if (existing && TERMINAL_STATES.has(String(existing.state))) {
    return { action: "preserved", state: String(existing.state), signal_id: signalId };
  }
  const prevRank = existing ? STATE_RANK[String(existing.state)] || 0 : 0;
  const nextRank = STATE_RANK[state] || 0;
  if (existing && nextRank < prevRank) {
    return { action: "preserved", state: String(existing.state), signal_id: signalId };
  }
  if (existing && nextRank === prevRank && String(existing.state) === state) {
    // Same state: refresh evidence only, then stop. No duplicate history rows.
    await db
      .prepare(
        `UPDATE icc_signal_outcomes SET mfe_r = ?, mae_r = ?, bars_held = ?,
           exit_at = COALESCE(?, exit_at), evaluated_at = ?, provenance = ?
         WHERE signal_id = ?`
      )
      .bind(
        outcome.mfe_r ?? null, outcome.mae_r ?? null, outcome.bars_held ?? null,
        outcome.exit_at ?? null, now, prov, signalId
      )
      .run();
    return { action: "refreshed", state, signal_id: signalId };
  }

  const values = [
    signalId, state, "hypothetical",
    outcome.entry_at ?? null, outcome.entry_price ?? null,
    outcome.exit_at ?? null, outcome.exit_price ?? null, outcome.exit_reason ?? null,
    outcome.r_multiple ?? null, outcome.mfe_r ?? null, outcome.mae_r ?? null,
    outcome.bars_to_entry ?? null, outcome.bars_held ?? null,
    outcome.ambiguous ? 1 : 0,
    provenance.provider || null, ruleVersion, now, prov,
  ];

  if (!existing) {
    await db
      .prepare(
        `INSERT INTO icc_signal_outcomes (signal_id, state, execution_mode, entry_at, entry_price,
           exit_at, exit_price, exit_reason, r_multiple, mfe_r, mae_r, bars_to_entry, bars_held,
           ambiguous, provider, rule_version, evaluated_at, provenance)
         VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`
      )
      .bind(...values)
      .run();
  } else {
    await db
      .prepare(
        `UPDATE icc_signal_outcomes SET state = ?, entry_at = COALESCE(?, entry_at),
           entry_price = COALESCE(?, entry_price), exit_at = COALESCE(?, exit_at),
           exit_price = COALESCE(?, exit_price), exit_reason = COALESCE(?, exit_reason),
           r_multiple = COALESCE(?, r_multiple), mfe_r = ?, mae_r = ?,
           bars_to_entry = COALESCE(?, bars_to_entry), bars_held = ?,
           ambiguous = ?, provider = ?, rule_version = ?, evaluated_at = ?,
           event_count = event_count + 1, provenance = ?
         WHERE signal_id = ?`
      )
      .bind(
        state, outcome.entry_at ?? null, outcome.entry_price ?? null,
        outcome.exit_at ?? null, outcome.exit_price ?? null, outcome.exit_reason ?? null,
        outcome.r_multiple ?? null, outcome.mfe_r ?? null, outcome.mae_r ?? null,
        outcome.bars_to_entry ?? null, outcome.bars_held ?? null,
        outcome.ambiguous ? 1 : 0, provenance.provider || null, ruleVersion, now, prov,
        signalId
      )
      .run();
  }

  await db
    .prepare(
      `INSERT INTO icc_signal_outcome_events (signal_id, state, at, detail, rule_version, provenance)
       VALUES (?,?,?,?,?,?)`
    )
    .bind(signalId, state, now, String(outcome.exit_reason || outcome.why || "").slice(0, 200), ruleVersion, prov)
    .run();

  // Mirror the advance onto the signal row so the list view shows the same fact.
  if (state === "entry_reached") {
    await db
      .prepare("UPDATE icc_signals SET status = 'opened', updated_at = ? WHERE signal_id = ? AND status = 'pending'")
      .bind(now, signalId)
      .run();
  } else if (TERMINAL_STATES.has(state)) {
    await db
      .prepare("UPDATE icc_signals SET status = 'closed', updated_at = ? WHERE signal_id = ? AND status IN ('pending','opened')")
      .bind(now, signalId)
      .run();
  }

  return { action: existing ? "advanced" : "created", state, signal_id: signalId };
}

/**
 * Evaluate stored signals against real candles. Provider failure is reported
 * per signal and never converted into an outcome.
 */
export async function evaluateOpenSignals(db, deps, opts = {}) {
  const limit = Math.min(Math.max(Number(opts.limit) || 6, 1), 25);
  const fetchCandles = deps.fetchCandles;
  if (typeof fetchCandles !== "function") {
    return { ok: false, error: "candle_provider_missing", evaluated: [], failures: [] };
  }
  await ensureOutcomeTables(db);

  const due = await db
    .prepare(
      `SELECT s.signal_id, s.symbol, s.direction, s.timeframe, s.entry, s.sl, s.tp, s.tp_r,
              s.created_at, s.status, o.state AS outcome_state
         FROM icc_signals s
         LEFT JOIN icc_signal_outcomes o ON o.signal_id = s.signal_id
        WHERE o.state IS NULL
           OR o.state NOT IN ('target_reached','stop_reached','expired','invalidated','closed')
        ORDER BY s.created_at DESC
        LIMIT ?`
    )
    .bind(limit)
    .all();

  const rows = due.results || [];
  const evaluated = [];
  const failures = [];

  for (const row of rows) {
    const risk = Math.abs(Number(row.entry) - Number(row.sl));
    const tpPrice = row.tp !== null && row.tp !== undefined
      ? Number(row.tp)
      : (row.tp_r !== null && row.tp_r !== undefined && Number.isFinite(risk)
        ? Number(row.entry) + Number(row.direction) * risk * Number(row.tp_r)
        : null);
    const tf = String(row.timeframe || "15m");
    const profile = slotProfile(tf);
    if (!profile) {
      failures.push({ signal_id: row.signal_id, symbol: row.symbol, error: "unsupported_interval" });
      continue;
    }
    // A slot wider than the series is folded from real base bars; the entry and
    // hold windows scale with it so an H4 slot is never judged on 15m rules.
    const scale = profile.minutes / BASE_MINUTES[profile.base];
    const rules = scale === 1 ? OUTCOME_RULES : {
      ...OUTCOME_RULES,
      entryWindowBars: {
        ...OUTCOME_RULES.entryWindowBars,
        [tf]: Math.max(1, Math.round(OUTCOME_RULES.entryWindowBars[profile.base] * scale)),
      },
      maxHoldBars: {
        ...OUTCOME_RULES.maxHoldBars,
        [tf]: Math.max(1, Math.round(OUTCOME_RULES.maxHoldBars[profile.base] * scale)),
      },
    };
    const series = await fetchCandles(row.symbol, profile.base, deps);
    if (!series || !series.ok) {
      failures.push({
        signal_id: row.signal_id,
        symbol: row.symbol,
        error: (series && series.error) || "provider_unavailable",
      });
      continue;
    }
    const bars = profile.group > 1 ? aggregateBars(series.bars, profile.minutes) : series.bars;
    const outcome = evaluateSignal(
      {
        direction: row.direction, entry: row.entry, sl: row.sl, tp_price: tpPrice,
        timeframe: tf, created_at: row.created_at,
      },
      bars,
      { rules }
    );
    const written = await recordOutcome(db, row.signal_id, outcome, {
      provider: series.source || "unknown",
      interval: tf,
      base_interval: profile.base,
      bar_group: profile.group,
      // Counted on the bars actually evaluated, so a folded slot reports its
      // own bar count and not the base series behind it.
      bar_count: Array.isArray(bars) ? bars.length : 0,
      first_bar: Array.isArray(bars) && bars.length ? bars[0][0] : null,
      last_bar: Array.isArray(bars) && bars.length ? bars[bars.length - 1][0] : null,
      fetched_at: series.fetched_at || null,
    });
    evaluated.push({ signal_id: row.signal_id, symbol: row.symbol, ...written, why: outcome.why || null });
  }

  return { ok: true, considered: rows.length, evaluated, failures, rule_version: OUTCOME_RULES.version };
}

// ------------------------------------------------------------------ read side

export async function getOutcome(db, signalId) {
  await ensureOutcomeTables(db);
  const outcome = await db
    .prepare("SELECT * FROM icc_signal_outcomes WHERE signal_id = ?")
    .bind(signalId)
    .first();
  const history = await db
    .prepare(
      "SELECT id, state, at, detail, rule_version FROM icc_signal_outcome_events WHERE signal_id = ? ORDER BY id ASC LIMIT 200"
    )
    .bind(signalId)
    .all();
  return { outcome: outcome || null, history: history.results || [] };
}

export async function listOutcomes(db, opts = {}) {
  await ensureOutcomeTables(db);
  const limit = Math.min(Math.max(Number(opts.limit) || 200, 1), 1000);
  const where = ["execution_mode = ?"];
  const binds = [String(opts.mode || "hypothetical")];
  if (opts.state) {
    where.push("state = ?");
    binds.push(String(opts.state));
  }
  // Symbol/timeframe live on the signal, not on the outcome: joined, never copied.
  const res = await db
    .prepare(
      `SELECT o.*, s.symbol AS symbol, s.timeframe AS timeframe, s.tier AS tier
         FROM icc_signal_outcomes o
         LEFT JOIN icc_signals s ON s.signal_id = o.signal_id
        WHERE ${where.map((w) => w.replace(/^([a-z_]+)/, "o.$1")).join(" AND ")}
        ORDER BY COALESCE(o.exit_at, o.entry_at, o.evaluated_at) DESC LIMIT ?`
    )
    .bind(...binds, limit)
    .all();
  return res.results || [];
}

/**
 * Performance statistics. A bucket is only reported when it has at least
 * `minSamples` CLOSED outcomes; below that the answer is "not enough data",
 * never a percentage computed from three trades.
 */
export function summarisePerformance(rows, opts = {}) {
  const minSamples = Number(opts.minSamples) || OUTCOME_RULES.minSamplesForStats;
  const buckets = new Map();
  for (const row of rows) {
    if (!TERMINAL_STATES.has(String(row.state))) continue;
    const key = [
      opts.groupBy === "symbol" ? row.symbol || "unknown" : null,
      opts.groupBy === "timeframe" ? row.timeframe || "unknown" : null,
    ].filter(Boolean).join("|") || "all";
    if (!buckets.has(key)) buckets.set(key, []);
    buckets.get(key).push(row);
  }

  const out = [];
  for (const [key, list] of buckets) {
    const closed = list.filter((r) => ["target_reached", "stop_reached", "closed"].includes(r.state));
    const rValues = closed.map((r) => Number(r.r_multiple)).filter((v) => Number.isFinite(v));
    const wins = rValues.filter((v) => v > 0).length;
    const losses = rValues.filter((v) => v < 0).length;
    const grossWin = rValues.filter((v) => v > 0).reduce((a, b) => a + b, 0);
    const grossLoss = Math.abs(rValues.filter((v) => v < 0).reduce((a, b) => a + b, 0));
    const ordered = closed
      .slice()
      .sort((a, b) => (Number(a.exit_at) || 0) - (Number(b.exit_at) || 0));
    let equity = 0;
    let peak = 0;
    let maxDrawdown = 0;
    for (const r of ordered) {
      const v = Number(r.r_multiple);
      if (!Number.isFinite(v)) continue;
      equity += v;
      peak = Math.max(peak, equity);
      maxDrawdown = Math.max(maxDrawdown, peak - equity);
    }
    const n = rValues.length;
    const entry = {
      bucket: key,
      resolved: list.length,
      closed: n,
      wins,
      losses,
      win_rate: n ? round(wins / n, 4) : null,
      avg_r: n ? round(rValues.reduce((a, b) => a + b, 0) / n, 4) : null,
      total_r: round(equity, 4),
      expectancy_r: n ? round(rValues.reduce((a, b) => a + b, 0) / n, 4) : null,
      profit_factor: n && grossLoss > 0 ? round(grossWin / grossLoss, 4) : null,
      max_drawdown_r: round(maxDrawdown, 4),
      expired: list.filter((r) => r.state === "expired").length,
      invalidated: list.filter((r) => r.state === "invalidated").length,
      ambiguous: list.filter((r) => Number(r.ambiguous) === 1).length,
      sample_size: n >= 30 ? "adequate" : n >= 10 ? "small" : "very_small",
      sufficient: n >= minSamples,
      required: minSamples,
    };
    if (!entry.sufficient) {
      entry.note = `Based on ${n} closed signal(s). Treat the rate as provisional until ${minSamples}.`;
    }
    out.push(entry);
  }
  out.sort((a, b) => b.closed - a.closed);
  const totalClosed = rows.filter(
    (r) => ["target_reached", "stop_reached", "closed"].includes(String(r.state)) && Number.isFinite(Number(r.r_multiple))
  ).length;
  return { group_by: opts.groupBy || "all", min_samples: minSamples, buckets: out, total_closed: totalClosed };
}

// ------------------------------------------------------------------ trades

const HEADER_ALIASES = {
  ticket: ["ticket", "position id", "deal", "order", "id", "position"],
  symbol: ["symbol", "instrument", "pair", "market"],
  direction: ["type", "side", "direction", "action"],
  volume: ["volume", "size", "lots", "quantity"],
  entry: ["price", "entry price", "open price", "entry", "price open"],
  exit: ["close price", "closing price", "exit price", "price close", "exit"],
  sl: ["s / l", "s/l", "sl", "stop loss", "stop"],
  tp: ["t / p", "t/p", "tp", "take profit", "target"],
  opened_at: ["open time", "opening time", "time", "open date"],
  closed_at: ["close time", "closing time", "close date"],
  profit: ["profit", "gross profit", "net profit", "pnl", "p/l"],
  currency: ["currency", "account currency"],
  account: ["account", "account number", "account id"],
};

function headerKey(cell) {
  const norm = String(cell || "").trim().toLowerCase().replace(/\s+/g, " ");
  for (const [key, aliases] of Object.entries(HEADER_ALIASES)) {
    if (aliases.includes(norm)) return key;
  }
  return null;
}

function parseCsvLine(line, delimiter) {
  const cells = [];
  let cur = "";
  let quoted = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (quoted) {
      if (ch === '"' && line[i + 1] === '"') { cur += '"'; i++; }
      else if (ch === '"') quoted = false;
      else cur += ch;
    } else if (ch === '"') quoted = true;
    else if (ch === delimiter) { cells.push(cur); cur = ""; }
    else cur += ch;
  }
  cells.push(cur);
  return cells.map((c) => c.trim());
}

/** Strip an MT5/cTrader HTML report down to its table rows. */
function htmlToRows(html) {
  const rows = [];
  const rowMatches = String(html).match(/<tr[^>]*>[\s\S]*?<\/tr>/gi) || [];
  for (const row of rowMatches) {
    const cells = [];
    const cellMatches = row.match(/<t[dh][^>]*>[\s\S]*?<\/t[dh]>/gi) || [];
    for (const cell of cellMatches) {
      cells.push(
        cell
          .replace(/<[^>]+>/g, " ")
          .replace(/&nbsp;/gi, " ")
          .replace(/&amp;/gi, "&")
          .replace(/&lt;/gi, "<")
          .replace(/&gt;/gi, ">")
          .replace(/\s+/g, " ")
          .trim()
      );
    }
    if (cells.length) rows.push(cells);
  }
  return rows;
}

/**
 * Parse a broker export (MT5 or cTrader CSV/TSV, or their HTML report).
 * Returns {ok, rows, errors} — a row that cannot be read is reported, never
 * quietly dropped.
 */
export function parseBrokerExport(text, opts = {}) {
  const raw = String(text || "");
  if (!raw.trim()) return { ok: false, error: "empty_export", rows: [], errors: [] };

  let grid;
  if (/<table|<tr/i.test(raw)) {
    grid = htmlToRows(raw);
  } else {
    const delimiter = opts.delimiter || (raw.split("\n")[0].includes("\t") ? "\t" : (raw.split("\n")[0].match(/;/g) || []).length > (raw.split("\n")[0].match(/,/g) || []).length ? ";" : ",");
    grid = raw
      .split(/\r?\n/)
      .filter((line) => line.trim().length)
      .map((line) => parseCsvLine(line, delimiter));
  }
  if (grid.length < 2) return { ok: false, error: "no_data_rows", rows: [], errors: [] };

  // The header may not be the first row (reports carry title lines).
  let headerIndex = -1;
  let map = null;
  for (let i = 0; i < Math.min(grid.length, 20); i++) {
    const candidate = grid[i].map(headerKey);
    const found = candidate.filter(Boolean);
    if (found.includes("symbol") && (found.includes("entry") || found.includes("profit"))) {
      headerIndex = i;
      map = candidate;
      break;
    }
  }
  if (headerIndex < 0) return { ok: false, error: "header_not_recognised", rows: [], errors: [] };

  const rows = [];
  const errors = [];
  for (let i = headerIndex + 1; i < grid.length; i++) {
    const cells = grid[i];
    const rec = {};
    for (let c = 0; c < map.length; c++) {
      const key = map[c];
      if (!key) continue;
      // Brokers repeat ambiguous headers ("Price"/"Time" for open and close).
      // The first occurrence is the opening one, the second the closing one.
      if (key === "entry" && rec.entry !== undefined) { rec.exit = cells[c]; continue; }
      if (key === "opened_at" && rec.opened_at !== undefined) { rec.closed_at = cells[c]; continue; }
      rec[key] = cells[c];
    }
    if (!rec.symbol) {
      if (cells.join("").trim()) errors.push({ line: i + 1, error: "missing_symbol" });
      continue;
    }
    const sideRaw = String(rec.direction || "").toLowerCase();
    let direction = null;
    if (/buy|long/.test(sideRaw)) direction = 1;
    else if (/sell|short/.test(sideRaw)) direction = -1;
    const parseNum = (v) => {
      const n = Number(String(v ?? "").replace(/[^0-9.\-]/g, ""));
      return Number.isFinite(n) ? n : null;
    };
    rows.push({
      symbol: String(rec.symbol).toUpperCase().replace(/[^A-Z0-9.]/g, ""),
      direction,
      volume: parseNum(rec.volume),
      entry: parseNum(rec.entry),
      exit: parseNum(rec.exit),
      sl: parseNum(rec.sl),
      tp: parseNum(rec.tp),
      opened_at: rec.opened_at || null,
      closed_at: rec.closed_at || null,
      gross_profit: parseNum(rec.profit),
      currency: rec.currency || null,
      account: rec.account || null,
      ticket: rec.ticket ? String(rec.ticket) : null,
    });
  }
  return { ok: true, header_index: headerIndex, rows, errors };
}

function parseBrokerTime(value) {
  if (!value) return null;
  const s = String(value).trim();
  if (/^\d{4}\.\d{2}\.\d{2}/.test(s)) {
    const iso = s.replace(/\./g, "-").replace(" ", "T");
    const t = Date.parse(iso + (iso.length <= 16 ? "Z" : ""));
    return Number.isFinite(t) ? Math.floor(t / 1000) : null;
  }
  const t = Date.parse(s);
  if (Number.isFinite(t)) return Math.floor(t / 1000);
  const n = Number(s);
  return Number.isFinite(n) ? Math.floor(n > 1e11 ? n / 1000 : n) : null;
}

/**
 * Import broker/paper fills and reconcile them against stored signals.
 * Paper and broker rows keep their own mode; they never become hypothetical
 * outcomes and are never merged into one performance number.
 */
export async function importTrades(db, payload) {
  const mode = String(payload.mode || "");
  if (mode !== "paper" && mode !== "broker") {
    return { ok: false, error: "mode must be paper or broker" };
  }
  const parsed = parseBrokerExport(payload.csv || payload.text || "", { delimiter: payload.delimiter });
  if (!parsed.ok) return { ok: false, error: parsed.error };

  await ensureOutcomeTables(db);
  const broker = String(payload.broker || (mode === "paper" ? "paper" : "unknown")).slice(0, 40);
  const account = String(payload.account || "").slice(0, 60) || null;
  const now = Math.floor(Date.now() / 1000);
  const imported = [];
  const skipped = [];

  for (const row of parsed.rows) {
    const openedAt = parseBrokerTime(row.opened_at);
    const closedAt = parseBrokerTime(row.closed_at);
    if (!row.ticket && !closedAt) {
      skipped.push({ symbol: row.symbol, reason: "no_ticket_and_no_close_time" });
      continue;
    }
    const tradeId = `${mode}:${broker}:${row.ticket || `${row.symbol}|${row.direction}|${(openedAt || 0)}`}`;
    const risk = row.entry !== null && row.sl !== null ? Math.abs(row.entry - row.sl) : null;
    const rMultiple = risk && risk > 0 && row.exit !== null && row.direction !== null
      ? round((row.direction * (row.exit - row.entry)) / risk)
      : null;

    // Reconcile: a stamped signal_id wins; otherwise the nearest stored signal
    // on the same instrument and side inside ±30 minutes.
    let signalId = payload.signal_id || null;
    let matchState = signalId ? "matched" : "unmatched_signal";
    if (!signalId) {
      const anchor = openedAt || closedAt;
      if (anchor) {
        const candidate = await db
          .prepare(
            `SELECT signal_id, created_at FROM icc_signals
              WHERE symbol = ? AND direction = ? AND ABS(created_at - ?) <= 1800
              ORDER BY ABS(created_at - ?) ASC LIMIT 1`
          )
          .bind(row.symbol, row.direction, anchor, anchor)
          .first();
        if (candidate) {
          signalId = candidate.signal_id;
          matchState = "matched";
        }
      }
    }

    const insert = await db
      .prepare(
        `INSERT INTO icc_trades (trade_id, execution_mode, signal_id, symbol, direction, entry, exit,
           sl, tp, volume, opened_at, closed_at, gross_profit, currency, broker, account, ticket,
           r_multiple, match_state, provenance, imported_at)
         VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
         ON CONFLICT(trade_id) DO NOTHING`
      )
      .bind(
        tradeId, mode, signalId, row.symbol, row.direction, row.entry, row.exit,
        row.sl, row.tp, row.volume, openedAt, closedAt, row.gross_profit, row.currency,
        broker, account, row.ticket, rMultiple, matchState,
        JSON.stringify({ source: "import", format: payload.csv ? "csv" : "text", header_index: parsed.header_index }),
        now
      )
      .run();
    if (insert && insert.meta && Number(insert.meta.changes) === 0) {
      // Already imported (same broker ticket): never counted twice.
      skipped.push({ symbol: row.symbol, ticket: row.ticket, reason: "duplicate_import" });
      continue;
    }
    imported.push({ trade_id: tradeId, signal_id: signalId, match_state: matchState, r_multiple: rMultiple });
  }

  return {
    ok: true,
    mode,
    broker,
    parsed: parsed.rows.length,
    imported: imported.length,
    duplicates: skipped.filter((s) => s.reason === "duplicate_import").length,
    skipped,
    parse_errors: parsed.errors,
    reconciliation: {
      matched: imported.filter((t) => t.match_state === "matched").length,
      unmatched: imported.filter((t) => t.match_state === "unmatched_signal").length,
    },
    note: mode === "broker"
      ? "Imported broker fills are records. Importing a fill never places, edits or closes an order."
      : "Paper fills are simulated records kept separate from hypothetical outcomes and from broker fills.",
  };
}

export async function listTrades(db, opts = {}) {
  await ensureOutcomeTables(db);
  const limit = Math.min(Math.max(Number(opts.limit) || 100, 1), 500);
  const where = [];
  const binds = [];
  if (opts.mode) {
    where.push("execution_mode = ?");
    binds.push(String(opts.mode));
  }
  if (opts.signal_id) {
    where.push("signal_id = ?");
    binds.push(String(opts.signal_id));
  }
  const res = await db
    .prepare(
      `SELECT * FROM icc_trades ${where.length ? "WHERE " + where.join(" AND ") : ""}
        ORDER BY COALESCE(closed_at, opened_at, imported_at) DESC LIMIT ?`
    )
    .bind(...binds, limit)
    .all();
  return res.results || [];
}
