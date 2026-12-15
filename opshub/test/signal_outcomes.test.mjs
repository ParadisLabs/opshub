/**
 * ICC signal outcome tests (Phase 6B).
 *
 * What this proves, against the real rules module, the real Hono worker and a
 * real in-memory SQLite:
 *  1. A bar that closed before (or at) the signal is never used as evidence.
 *  2. Target and stop outcomes are derived from actual bar ranges.
 *  3. An ambiguous bar (stop and target touched together) resolves as a stop.
 *  4. A setup that never fills expires; a breakout setup that breaks down is
 *     invalidated before entry, with no position and no P&L.
 *  5. A terminal outcome is final — a later evaluation cannot rewrite it.
 *  6. Provider failure is a reported failure, never an invented outcome.
 *  7. A bucket with too few closed signals reports "insufficient", not a rate.
 *  8. Broker/paper imports are reconciled to signals and stay in their own
 *     population; a duplicate ticket is not imported twice.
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
const {
  evaluateSignal,
  recordOutcome,
  summarisePerformance,
  parseBrokerExport,
  importTrades,
  ensureOutcomeTables,
  evaluateOpenSignals,
  slotProfile,
  aggregateBars,
  getOutcome,
  OUTCOME_RULES,
} = await import("../worker/signal_outcomes.js");
const { ensureSignalTables } = await import("../worker/signals.js");

const SECRET = "test-hub-secret";
const AUTH = "Basic " + Buffer.from("operator:dashboard-test-password").toString("base64");
const T0 = 1700000000; // signal created at
const M15 = 900;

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

async function makeEnv() {
  const sqlite = new DatabaseSync(":memory:");
  const env = {
    DB: d1(sqlite),
    HUB_WEBHOOK_SECRET: SECRET,
    HUB_CRON_SECRET: "test-cron-secret",
    TELEGRAM_WEBHOOK_SECRET: "test-telegram-webhook-secret",
    DASHBOARD_PASSWORD: "dashboard-test-password",
    GITHUB_OWNER: "landryparadis012-git",
    TELEGRAM_BOT_TOKEN: "",
  };
  await ensureSignalTables(env.DB);
  await ensureOutcomeTables(env.DB);
  return { env, sqlite };
}

function addSignal(sqlite, over = {}) {
  const sig = {
    signal_id: "XAUUSD|1|100.00000|" + T0,
    symbol: "XAUUSD",
    direction: 1,
    timeframe: "15m",
    entry: 100,
    sl: 95,
    tp: null,
    tp_r: 2,
    status: "pending",
    created_at: T0,
    updated_at: T0,
    revision: 1,
    ...over,
  };
  sqlite
    .prepare(
      `INSERT INTO icc_signals (signal_id, symbol, direction, timeframe, entry, sl, tp, tp_r,
         status, created_at, updated_at, revision)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`
    )
    .run(
      sig.signal_id, sig.symbol, sig.direction, sig.timeframe, sig.entry, sig.sl,
      sig.tp, sig.tp_r, sig.status, sig.created_at, sig.updated_at, sig.revision
    );
  return sig;
}

/** bars: [offsetInBars, open, high, low, close] relative to T0 */
function bars(rows) {
  return rows.map(([i, o, h, l, c]) => [T0 + i * M15, o, h, l, c]);
}

const authedGet = (path, env) => app.request(path, { headers: { authorization: AUTH } }, env);
const authedPost = (path, env, body) =>
  app.request(path, {
    method: "POST",
    headers: { authorization: AUTH, "content-type": "application/json" },
    body: JSON.stringify(body || {}),
  }, env);

const setup = { direction: 1, entry: 100, sl: 95, tp_price: 110, timeframe: "15m", created_at: T0 };

describe("outcome rules read only the future of the signal", () => {
  test("a bar at or before the signal is ignored even if it would have hit the target", () => {
    const series = bars([
      [-1, 100, 200, 50, 199], // before the signal: must never count
      [0, 100, 200, 50, 199], // same second as the signal: also excluded
      [1, 100, 101, 99, 100.5], // entry touched here
      [2, 100, 111, 100, 110],
    ]);
    const out = evaluateSignal(setup, series);
    assert.equal(out.state, "target_reached");
    assert.equal(out.entry_at, T0 + M15);
    assert.equal(out.exit_at, T0 + 2 * M15, "the exit came from the first bar after entry");
    assert.equal(out.exit_price, 110);
    assert.equal(out.r_multiple, 2);
  });

  test("a stop is reported at the stop price, not at the bar extreme", () => {
    const series = bars([
      [1, 100, 101, 99, 100.5],
      [2, 100, 100.5, 90, 94],
    ]);
    const out = evaluateSignal(setup, series);
    assert.equal(out.state, "stop_reached");
    assert.equal(out.exit_price, 95);
    assert.equal(out.r_multiple, -1);
    assert.equal(out.mae_r <= -1, true);
  });

  test("a bar touching both levels resolves conservatively as a stop", () => {
    const series = bars([
      [1, 100, 101, 99, 100.5],
      [2, 100, 115, 90, 105],
    ]);
    const out = evaluateSignal(setup, series);
    assert.equal(out.state, "stop_reached");
    assert.equal(out.ambiguous, true);
    assert.equal(out.exit_reason, "stop_hit_same_bar_as_target");
  });

  test("the entry bar is not used for exit checks", () => {
    // The fill bar alone spans the target: without rule 6 that would be a win.
    const series = bars([
      [1, 100, 115, 90, 105],
      [2, 100, 101, 99, 100],
    ]);
    const out = evaluateSignal(setup, series);
    assert.equal(out.state, "entry_reached");
    assert.equal(out.resolved, false);
  });

  test("a setup that never fills expires with no position and no P&L", () => {
    const flat = Array.from({ length: 40 }, (_, i) => [i + 1, 120, 121, 119, 120]);
    const out = evaluateSignal({ ...setup, entry: 100, sl: 95, tp_price: 105 }, bars(flat));
    assert.equal(out.state, "expired");
    assert.equal(out.resolved, true);
    assert.equal(out.r_multiple, 0);
    assert.equal(out.exit_reason, "entry_window_elapsed");
    assert.equal(out.entry_price, null);
  });

  test("a breakout setup that breaks down before its trigger is invalidated", () => {
    // BUY entry 110 above market, stop 95. Price never trades up to 110.
    const series = bars([
      [1, 100, 105, 98, 99],
      [2, 99, 100, 93, 94], // closes below the stop, entry never touched
    ]);
    const out = evaluateSignal({ ...setup, entry: 110, sl: 95, tp_price: 130 }, series);
    assert.equal(out.state, "invalidated");
    assert.equal(out.exit_reason, "closed_beyond_stop_before_entry");
    assert.equal(out.r_multiple, 0);
  });

  test("an open position stays unresolved while the hold window is running", () => {
    const series = bars([
      [1, 100, 101, 99, 100.5],
      [2, 100.5, 102, 99.5, 101],
    ]);
    const out = evaluateSignal(setup, series);
    assert.equal(out.state, "entry_reached");
    assert.equal(out.resolved, false);
    assert.equal(out.bars_held, 1);
  });

  test("a position still open at the hold limit closes at the last close", () => {
    const rows = [[1, 100, 101, 99, 100.5]];
    for (let i = 2; i <= OUTCOME_RULES.maxHoldBars["15m"] + 1; i++) rows.push([i, 100, 102, 99, 101]);
    const out = evaluateSignal(setup, bars(rows));
    assert.equal(out.state, "closed");
    assert.equal(out.exit_reason, "hold_window_elapsed");
    assert.equal(out.exit_price, 101);
    assert.equal(out.r_multiple, 0.2);
  });

  test("a series that does not reach past the signal proves nothing", () => {
    const out = evaluateSignal(setup, bars([[-3, 100, 101, 99, 100]]));
    assert.equal(out.state, "pending");
    assert.equal(out.resolved, false);
    assert.equal(out.why, "series_does_not_cover_signal");
  });

  test("a SELL setup mirrors the same rules", () => {
    const short = { direction: -1, entry: 100, sl: 105, tp_price: 90, timeframe: "15m", created_at: T0 };
    const series = bars([
      [1, 100, 101, 99, 100],
      [2, 100, 100.5, 89, 90],
    ]);
    const out = evaluateSignal(short, series);
    assert.equal(out.state, "target_reached");
    assert.equal(out.exit_price, 90);
    assert.equal(out.r_multiple, 2);
  });
});

describe("a strategy slot is evaluated on real bars", () => {
  test("an H4 slot reads 60m bars and folds four into one", () => {
    assert.deepEqual(slotProfile("H4-slot"), { base: "60m", minutes: 240, group: 4 });
    assert.deepEqual(slotProfile("15m"), { base: "15m", minutes: 15, group: 1 });
    assert.equal(slotProfile("M5-slot"), null, "finer than any served series");
  });

  test("bar folding keeps the real open, extremes and close on UTC boundaries", () => {
    const src = [
      [3600 * 4, 10, 12, 9, 11],
      [3600 * 5, 11, 15, 10, 14],
      [3600 * 6, 14, 14, 8, 9],
      [3600 * 7, 9, 10, 7, 8],
    ];
    const out = aggregateBars(src, 240);
    assert.equal(out.length, 1);
    assert.deepEqual(out[0], [3600 * 4, 10, 15, 7, 8]);
  });

  test("the evaluator asks for the base series and records the fold", async () => {
    const { env, sqlite } = await makeEnv();
    addSignal(sqlite, { signal_id: "NAS100|-1|100.00000|" + T0, symbol: "NAS100", timeframe: "H4-slot" });
    const asked = [];
    const base = [];
    for (let i = 1; i <= 8; i += 1) base.push([T0 + i * 3600, 100, 101, 99, 100.5]);
    const out = await evaluateOpenSignals(env.DB, {
      fetchCandles: async (symbol, interval) => {
        asked.push(symbol + " " + interval);
        return { ok: true, bars: base, source: "test-series", fetched_at: T0 };
      },
    }, { limit: 5 });
    assert.deepEqual(asked, ["NAS100 60m"], "the slot never reaches the provider as H4-slot");
    assert.equal(out.failures.length, 0);
    assert.equal(out.evaluated.length, 1);
    const stored = await getOutcome(env.DB, "NAS100|-1|100.00000|" + T0);
    const prov = JSON.parse(stored.outcome.provenance);
    assert.equal(prov.interval, "H4-slot");
    assert.equal(prov.base_interval, "60m");
    assert.equal(prov.bar_group, 4);
    // Eight hour bars cross two aligned 4h boundaries, so three H4 buckets
    // exist: the fold never moves a bar into the wrong window.
    assert.equal(prov.bar_count, 3);
  });
});

describe("outcome persistence preserves history", () => {
  test("a terminal outcome is final", async () => {
    const { env, sqlite } = await makeEnv();
    const sig = addSignal(sqlite);
    await recordOutcome(env.DB, sig.signal_id, {
      state: "target_reached", resolved: true, exit_price: 110, r_multiple: 2,
      entry_at: T0 + M15, exit_at: T0 + 2 * M15, exit_reason: "target_hit",
    }, { provider: "yahoo:chart" });

    const second = await recordOutcome(env.DB, sig.signal_id, {
      state: "stop_reached", resolved: true, exit_price: 95, r_multiple: -1, exit_reason: "stop_hit",
    }, { provider: "yahoo:chart" });

    assert.equal(second.action, "preserved");
    const row = sqlite.prepare("SELECT state, r_multiple, event_count FROM icc_signal_outcomes").get();
    assert.equal(row.state, "target_reached");
    assert.equal(row.r_multiple, 2);
    assert.equal(row.event_count, 1);
    assert.equal(sqlite.prepare("SELECT COUNT(*) AS n FROM icc_signal_outcome_events").get().n, 1);
  });

  test("an open outcome advances to a terminal one and appends history", async () => {
    const { env, sqlite } = await makeEnv();
    const sig = addSignal(sqlite);
    await recordOutcome(env.DB, sig.signal_id, { state: "entry_reached", resolved: false, entry_at: T0 + M15, entry_price: 100 });
    await recordOutcome(env.DB, sig.signal_id, {
      state: "closed", resolved: true, exit_price: 101, r_multiple: 0.2, exit_at: T0 + 5 * M15, exit_reason: "hold_window_elapsed",
    });
    const row = sqlite.prepare("SELECT state, event_count FROM icc_signal_outcomes").get();
    assert.equal(row.state, "closed");
    assert.equal(row.event_count, 2);
    const history = sqlite.prepare("SELECT state FROM icc_signal_outcome_events ORDER BY id").all().map((r) => r.state);
    assert.deepEqual(history, ["entry_reached", "closed"]);
  });

  test("the signal row follows the outcome without ever moving backwards", async () => {
    const { env, sqlite } = await makeEnv();
    const sig = addSignal(sqlite);
    await recordOutcome(env.DB, sig.signal_id, { state: "entry_reached", resolved: false, entry_at: T0 + M15, entry_price: 100 });
    assert.equal(sqlite.prepare("SELECT status FROM icc_signals").get().status, "opened");
    await recordOutcome(env.DB, sig.signal_id, {
      state: "stop_reached", resolved: true, exit_price: 95, r_multiple: -1, exit_at: T0 + 3 * M15, exit_reason: "stop_hit",
    });
    assert.equal(sqlite.prepare("SELECT status FROM icc_signals").get().status, "closed");
    // Recording the same terminal state again changes nothing.
    await recordOutcome(env.DB, sig.signal_id, { state: "entry_reached", resolved: false });
    assert.equal(sqlite.prepare("SELECT status FROM icc_signals").get().status, "closed");
    assert.equal(sqlite.prepare("SELECT state FROM icc_signal_outcomes").get().state, "stop_reached");
  });
});

describe("performance is only reported on enough evidence", () => {
  const closed = (r, symbol = "XAUUSD") => ({ state: "closed", r_multiple: r, symbol, exit_at: T0 + r });

  test("a small bucket reports provisional wins, losses and its sample count", () => {
    const out = summarisePerformance([closed(1), closed(-1), closed(2)], { groupBy: "symbol" });
    assert.equal(out.buckets.length, 1);
    assert.equal(out.buckets[0].closed, 3);
    assert.equal(out.buckets[0].sufficient, false);
    assert.equal(out.buckets[0].wins, 2);
    assert.equal(out.buckets[0].losses, 1);
    assert.equal(out.buckets[0].win_rate, 0.6667);
    assert.equal(out.buckets[0].sample_size, "very_small");
    assert.match(out.buckets[0].note, /provisional/);
  });

  test("a large enough bucket reports real, reproducible numbers", () => {
    const rows = [];
    for (let i = 0; i < 20; i++) rows.push(closed(1));
    for (let i = 0; i < 10; i++) rows.push(closed(-1));
    const out = summarisePerformance(rows, { groupBy: "symbol" });
    const b = out.buckets[0];
    assert.equal(b.sufficient, true);
    assert.equal(b.closed, 30);
    assert.equal(b.wins, 20);
    assert.equal(b.losses, 10);
    assert.equal(b.win_rate, 0.6667);
    assert.equal(b.total_r, 10);
    assert.equal(b.profit_factor, 2);
    assert.equal(b.max_drawdown_r !== null, true);
  });

  test("expired and invalidated signals do not enter the return statistics", () => {
    const rows = [];
    for (let i = 0; i < 30; i++) rows.push(closed(1));
    rows.push({ state: "expired", r_multiple: 0, symbol: "XAUUSD" });
    rows.push({ state: "invalidated", r_multiple: 0, symbol: "XAUUSD" });
    const b = summarisePerformance(rows, { groupBy: "symbol" }).buckets[0];
    assert.equal(b.closed, 30);
    assert.equal(b.expired, 1);
    assert.equal(b.invalidated, 1);
    assert.equal(b.win_rate, 1);
  });
});

describe("routes: evaluation, performance and imports", () => {
  test("evaluation requires the dashboard password", async () => {
    const { env } = await makeEnv();
    const res = await app.request("/dashboard/icc/outcomes/evaluate", { method: "POST" }, env);
    assert.equal(res.status, 401);
  });

  test("a provider outage is reported per signal and writes no outcome", async () => {
    const { env, sqlite } = await makeEnv();
    addSignal(sqlite);
    const before = networkCalls.length;
    const res = await authedPost("/dashboard/icc/outcomes/evaluate", env, { limit: 5 });
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.equal(body.ok, true);
    assert.equal(body.failures.length, 1);
    assert.equal(body.failures[0].error, "provider_unreachable");
    assert.equal(body.evaluated.length, 0);
    assert.equal(networkCalls.length, before + 1, "one attempt, no retry storm");
    assert.equal(sqlite.prepare("SELECT COUNT(*) AS n FROM icc_signal_outcomes").get().n, 0);
  });

  test("the performance route separates populations and never merges them", async () => {
    const { env, sqlite } = await makeEnv();
    const sig = addSignal(sqlite);
    await recordOutcome(env.DB, sig.signal_id, {
      state: "target_reached", resolved: true, exit_price: 110, r_multiple: 2, exit_reason: "target_hit",
    });
    const res = await authedGet("/dashboard/icc/performance?group_by=symbol", env);
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.equal(body.hypothetical.buckets[0].bucket, "XAUUSD");
    assert.equal(body.hypothetical.buckets[0].sufficient, false);
    assert.equal(body.separation.merged, false);
    assert.equal(body.paper.total_closed, 0);
    assert.equal(body.broker.total_closed, 0);
  });

  test("signals list carries the joined outcome without inventing one", async () => {
    const { env, sqlite } = await makeEnv();
    const sig = addSignal(sqlite);
    let body = await (await authedGet("/dashboard/signals", env)).json();
    assert.equal(body.signals[0].outcome_state, null);
    await recordOutcome(env.DB, sig.signal_id, {
      state: "stop_reached", resolved: true, exit_price: 95, r_multiple: -1, exit_reason: "stop_hit",
    });
    body = await (await authedGet("/dashboard/signals", env)).json();
    assert.equal(body.signals[0].outcome_state, "stop_reached");
    assert.equal(body.signals[0].outcome_r, -1);
  });
});

describe("MT5 / cTrader import and reconciliation", () => {
  const MT5 = [
    "Ticket\tOpen Time\tType\tSize\tSymbol\tPrice\tS / L\tT / P\tClose Time\tPrice\tCommission\tSwap\tProfit",
    "101\t2023.11.14 22:13:20\tbuy\t0.10\tXAUUSD\t100.00\t95.00\t110.00\t2023.11.14 22:43:20\t110.00\t0\t0\t100.00",
    "102\t2023.11.14 22:13:20\tsell\t0.10\tBTC\t61000\t62000\t60000\t2023.11.14 22:43:20\t60500\t0\t0\t-50.00",
  ].join("\n");

  test("an MT5 tab export parses into typed fills", () => {
    const parsed = parseBrokerExport(MT5);
    assert.equal(parsed.ok, true);
    assert.equal(parsed.rows.length, 2);
    assert.equal(parsed.rows[0].symbol, "XAUUSD");
    assert.equal(parsed.rows[0].direction, 1);
    assert.equal(parsed.rows[0].entry, 100);
    assert.equal(parsed.rows[0].exit, 110);
    assert.equal(parsed.rows[1].direction, -1);
    assert.equal(parsed.rows[1].gross_profit, -50);
  });

  test("a cTrader HTML report parses too", () => {
    const html = `<table>
      <tr><th>Position ID</th><th>Opening Time</th><th>Closing Time</th><th>Type</th><th>Symbol</th><th>Volume</th><th>Entry Price</th><th>Closing Price</th><th>Stop Loss</th><th>Take Profit</th><th>Gross Profit</th></tr>
      <tr><td>9001</td><td>14/11/2023 22:13</td><td>14/11/2023 23:13</td><td>Buy</td><td>XAUUSD</td><td>0.1</td><td>100</td><td>105</td><td>95</td><td>110</td><td>50</td></tr>
    </table>`;
    const parsed = parseBrokerExport(html);
    assert.equal(parsed.ok, true);
    assert.equal(parsed.rows.length, 1);
    assert.equal(parsed.rows[0].ticket, "9001");
    assert.equal(parsed.rows[0].direction, 1);
  });

  test("an import reconciles to the nearest signal, is idempotent, and stays out of hypothetical results", async () => {
    const { env, sqlite } = await makeEnv();
    const sig = addSignal(sqlite, { created_at: 1700000000 });
    const first = await importTrades(env.DB, { mode: "broker", broker: "mt5", csv: MT5 });
    assert.equal(first.ok, true);
    assert.equal(first.imported, 2);
    // XAUUSD row opened within 30 min of the signal → matched. BTC has no signal.
    const xau = sqlite.prepare("SELECT * FROM icc_trades WHERE symbol = 'XAUUSD'").get();
    assert.equal(xau.signal_id, sig.signal_id);
    assert.equal(xau.match_state, "matched");
    assert.equal(xau.r_multiple, 2);
    const btc = sqlite.prepare("SELECT * FROM icc_trades WHERE symbol = 'BTC'").get();
    assert.equal(btc.match_state, "unmatched_signal");
    assert.equal(btc.signal_id, null, "an unmatched fill is kept, not force-fitted to a signal");

    const second = await importTrades(env.DB, { mode: "broker", broker: "mt5", csv: MT5 });
    assert.equal(second.imported, 0);
    assert.equal(second.duplicates, 2);
    assert.equal(sqlite.prepare("SELECT COUNT(*) AS n FROM icc_trades").get().n, 2);

    // A broker import never manufactures a hypothetical outcome.
    assert.equal(sqlite.prepare("SELECT COUNT(*) AS n FROM icc_signal_outcomes").get().n, 0);
  });

  test("a paper import keeps its own execution mode", async () => {
    const { env, sqlite } = await makeEnv();
    await importTrades(env.DB, { mode: "paper", broker: "paper-sim", csv: MT5 });
    const modes = sqlite.prepare("SELECT DISTINCT execution_mode FROM icc_trades").all().map((r) => r.execution_mode);
    assert.deepEqual(modes, ["paper"]);
  });

  test("a live mode is refused: imports are records, not trades", async () => {
    const { env, sqlite } = await makeEnv();
    const res = await importTrades(env.DB, { mode: "live", csv: MT5 });
    assert.equal(res.ok, false);
    assert.match(res.error, /paper or broker/);
    assert.equal(sqlite.prepare("SELECT COUNT(*) AS n FROM icc_trades").get().n, 0);
  });

  test("an unrecognised export is refused with a reason", () => {
    const parsed = parseBrokerExport("hello,world\n1,2");
    assert.equal(parsed.ok, false);
    assert.equal(parsed.error, "header_not_recognised");
  });

  test("the import route is authenticated", async () => {
    const { env } = await makeEnv();
    const res = await app.request("/dashboard/icc/trades/import", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ mode: "broker", csv: MT5 }),
    }, env);
    assert.equal(res.status, 401);
  });
});
