/**
 * ICC instrument-universe tests.
 *
 * What this proves, against the real Hono worker and a real in-memory SQLite:
 *  1. The instrument list no longer depends on which symbols produced signals.
 *  2. Availability is measured from providers; a symbol that no provider serves
 *     is reported unavailable with the provider's own error, never a fake bar.
 *  3. The provider that served a series is named, and a fallback is recorded.
 *  4. Candles do not confer strategy eligibility — only the engine config does.
 *  5. The watchlist persists, is idempotent and refuses unknown symbols.
 *  6. Both routes are authenticated.
 *
 * Network is replaced with a stub for the whole file: no Yahoo, Stooq or Binance
 * call is made and no secret is needed.
 */

import { test, describe, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";

const realFetch = globalThis.fetch;
const calls = [];

function yahooBody(base, n = 5) {
  const now = Math.floor(Date.now() / 1000) - 900;
  const timestamp = [];
  const open = [], high = [], low = [], close = [];
  for (let i = 0; i < n; i++) {
    timestamp.push(now + i * 900);
    open.push(base + i);
    high.push(base + i + 1);
    low.push(base + i - 1);
    close.push(base + i + 0.5);
  }
  return { chart: { result: [{ timestamp, indicators: { quote: [{ open, high, low, close }] } }] } };
}

// A keyless-provider stub: Yahoo answers for every mapped code, Binance and
// Stooq answer too, except the two symbols we deliberately break below.
globalThis.fetch = async (url) => {
  const u = String(url);
  calls.push(u);
  if (u.includes("query1.finance.yahoo.com")) {
    if (u.includes("GBPUSD%3DX") || u.includes("GBPUSD=X")) {
      return { ok: false, status: 429, json: async () => ({}) };
    }
    if (u.includes("BTC-USD")) {
      return { ok: false, status: 429, json: async () => ({}) };
    }
    // Rate limited on the first host only: the second host must answer.
    if (u.includes("SI%3DF") || u.includes("SI=F")) {
      return { ok: false, status: 429, json: async () => ({}) };
    }
    if (u.includes("USDJPY")) {
      return { ok: false, status: 429, json: async () => ({}) };
    }
    if (u.includes("CL%3DF") || u.includes("CL=F")) {
      return { ok: false, status: 404, json: async () => ({}) };
    }
    const base = u.includes("GC%3DF") || u.includes("GC=F") ? 2650 : 100;
    return { ok: true, status: 200, json: async () => yahooBody(base) };
  }
  if (u.includes("query2.finance.yahoo.com")) {
    if (u.includes("SI%3DF") || u.includes("SI=F")) {
      return { ok: true, status: 200, json: async () => yahooBody(28) };
    }
    return { ok: false, status: 429, json: async () => ({}) };
  }
  if (u.includes("data-api.binance.vision")) {
    const rows = [];
    for (let i = 0; i < 4; i++) rows.push([1700000000000 + i * 900000, "100", "101", "99", "100.5"]);
    return { ok: true, status: 200, json: async () => rows };
  }
  if (u.includes("api.binance.com")) {
    // The restricted host answers 451; no bar may come from it.
    return { ok: false, status: 451, json: async () => ({}) };
  }
  if (u.includes("api.frankfurter.app")) {
    return { ok: true, status: 200, json: async () => ({ rates: { "2026-11-03": { JPY: 155.2 }, "2026-11-04": { JPY: 156.1 } } }) };
  }
  if (u.includes("api.kraken.com")) {
    return { ok: true, status: 200, json: async () => ({ error: [], result: { XXBTZUSD: [[1700000000, "100", "101", "99", "100.5"]], last: 1700000900 } }) };
  }
  if (u.includes("stooq.com")) {
    return { ok: false, status: 503, text: async () => "", json: async () => ({}) };
  }
  throw new Error("unexpected network call in tests: " + u);
};

const app = (await import("../worker/index.js")).default;
const {
  INSTRUMENTS,
  PROVIDERS,
  normaliseWatchSymbol,
  summariseUniverse,
  universe,
  isStrategyEligible,
  probeInstrument,
  probeUniverse,
  WATCHLIST_DDL,
} = await import("../worker/instruments.js");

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
      HUB_WEBHOOK_SECRET: "test-hub-secret",
      HUB_CRON_SECRET: "test-cron-secret",
      TELEGRAM_WEBHOOK_SECRET: "test-telegram-webhook-secret",
      DASHBOARD_PASSWORD: "dashboard-test-password",
      GITHUB_OWNER: "landryparadis012-git",
      TELEGRAM_BOT_TOKEN: "",
    },
  };
}

const authedGet = (path, env) => app.request(path, { headers: { authorization: AUTH } }, env);
const authedJson = (path, method, body, env) =>
  app.request(path, {
    method,
    headers: { authorization: AUTH, "content-type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  }, env);

beforeEach(() => {
  calls.length = 0;
});

describe("instrument catalogue", () => {
  test("the universe is a provider catalogue, not the signal table", () => {
    const u = universe();
    assert.ok(u.length >= 10, "the catalogue holds every instrument we can serve");
    const symbols = u.map((i) => i.symbol);
    assert.ok(symbols.includes("BTC"));
    assert.ok(symbols.includes("XAUUSD"));
    assert.ok(symbols.includes("AAPL"), "chart-only equities are in the catalogue");
    assert.equal(new Set(symbols).size, symbols.length, "no duplicate instrument");
  });

  test("candles do not confer strategy eligibility", () => {
    assert.equal(isStrategyEligible("BTC"), true);
    assert.equal(isStrategyEligible("ETH"), false, "ETH has real candles but the engine never trades it");
    assert.equal(isStrategyEligible("AAPL"), false);
    const eth = universe().find((i) => i.symbol === "ETH");
    assert.equal(eth.strategy_eligible, false);
    assert.equal(eth.providers.includes("binance"), true);
  });

  test("the strategy-eligible set is exactly the engine's frozen config", () => {
    const eligible = universe().filter((i) => i.strategy_eligible).map((i) => i.symbol).sort();
    assert.deepEqual(eligible, ["BTC", "GBPUSD", "NAS100", "US30", "USOIL", "XAUUSD"]);
  });

  test("every instrument declares at least one real provider code", () => {
    for (const i of INSTRUMENTS) {
      assert.ok(Object.keys(i.codes).length > 0, i.symbol + " has no provider mapping");
    }
  });
});

describe("provider probe", () => {
  test("a served series names its provider, bar count and last bar stamp", async () => {
    const out = await probeInstrument("XAUUSD", "15m", { noCache: true });
    assert.equal(out.ok, true);
    assert.equal(out.provider, "yahoo:chart");
    assert.equal(out.symbol, "XAUUSD");
    assert.equal(out.strategy_eligible, true);
    assert.equal(out.bars, 5);
    assert.equal(typeof out.last_bar_at, "number");
    assert.ok(out.last_bar_at > 0);
    assert.equal(typeof out.price, "number");
    assert.ok(calls.some((u) => u.includes("yahoo")));
  });

  test("a crypto instrument falls back to Binance when Yahoo refuses", async () => {
    const out = await probeInstrument("BTC", "15m", { noCache: true });
    assert.equal(out.ok, true);
    assert.equal(out.provider, "binance:klines", "yahoo answered 429, so binance served it");
    assert.equal(out.bars, 4);
    // The chart read carries the fallback itself; the payload must name the
    // provider that really served the bars, never Yahoo.
  });

  test("a provider that serves nothing yields unavailable with the real error", async () => {
    const out = await probeInstrument("USOIL", "15m", { noCache: true });
    assert.equal(out.ok, false);
    assert.equal(out.error, "no_provider_returned_bars");
    assert.ok(out.attempts.length >= 1);
    assert.equal(out.attempts[0].provider, "yahoo:chart");
    assert.equal(out.attempts[0].error, "provider_http_404");
    assert.equal(out.price, undefined, "no price is invented for an unavailable instrument");
  });

  test("a rate-limited provider is reported as such, not retried forever", async () => {
    const out = await probeInstrument("GBPUSD", "15m", { noCache: true });
    assert.equal(out.ok, false);
    assert.equal(out.error, "provider_rate_limited");
  });

  test("an unknown symbol is refused instead of fetched", async () => {
    const out = await probeInstrument("DOGE", "15m", { noCache: true });
    assert.equal(out.ok, false);
    assert.equal(out.error, "unsupported_symbol");
    assert.equal(calls.length, 0);
  });

  test("an unsupported interval is refused", async () => {
    const out = await probeInstrument("BTC", "5m", { noCache: true });
    assert.equal(out.ok, false);
    assert.equal(out.error, "unsupported_interval");
  });

  test("the universe probe returns every instrument plus a measured summary", async () => {
    const out = await probeUniverse({ interval: "15m", noCache: true });
    assert.equal(out.ok, true);
    assert.equal(out.instruments.length, INSTRUMENTS.length);
    assert.equal(out.summary.total, INSTRUMENTS.length);
    assert.equal(out.summary.available + out.summary.unavailable, out.summary.total);
    assert.ok(out.summary.available >= 3, "at least three instruments are genuinely served by the stubs");
    assert.equal(out.summary.strategy_eligible, 6);
  });

  test("the summary counts a provider even when it only appears as a fallback", () => {
    const s = summariseUniverse([
      { ok: true, provider: "yahoo:chart", last_bar_at: 100, strategy_eligible: true, attempts: [] },
      { ok: false, attempts: [{ provider: "stooq:csv", error: "provider_http_503" }] },
    ]);
    assert.equal(s.available, 1);
    assert.equal(s.unavailable, 1);
    assert.equal(s.providers["yahoo:chart"], 1);
    assert.equal(s.providers["stooq:csv"], 0);
    assert.equal(s.newest_last_bar_at, 100);
  });

  test("every declared provider is a callable adapter", () => {
    for (const [name, fn] of Object.entries(PROVIDERS)) {
      assert.equal(typeof fn, "function", name + " is not callable");
    }
    assert.deepEqual(Object.keys(PROVIDERS).sort(),
      ["binance:klines", "frankfurter:ecb", "kraken:ohlc", "stooq:csv", "yahoo:chart"]);
  });

  test("the second Yahoo host answers when the first is rate limited", async () => {
    // 60m keeps this read out of the candle cache earlier tests filled.
    const out = await probeInstrument("XAGUSD", "60m", { noCache: true });
    assert.equal(out.ok, true);
    assert.equal(out.provider, "yahoo:chart");
    assert.ok(calls.some((u) => u.includes("query1.finance.yahoo.com")));
    assert.ok(calls.some((u) => u.includes("query2.finance.yahoo.com")), "the second host was tried");
  });

  test("a chart-only symbol is read through its own Yahoo code", async () => {
    const out = await probeInstrument("AAPL", "1d", { noCache: true });
    assert.equal(out.ok, true, "AAPL has no engine mapping, but it has a chart code");
    assert.equal(out.provider, "yahoo:chart");
    assert.equal(out.strategy_eligible, false, "a chart is not a strategy approval");
  });

  test("crypto is served by the public Binance mirror, not the restricted host", async () => {
    calls.length = 0;
    const out = await probeInstrument("BTC", "60m", { noCache: true });
    assert.equal(out.ok, true);
    assert.equal(out.provider, "binance:klines");
    assert.ok(calls.some((u) => u.includes("data-api.binance.vision")));
    assert.equal(calls.some((u) => u.includes("api.binance.com")), false, "the 451 host is not needed");
  });

  test("Kraken is a real third provider for crypto", async () => {
    const res = await PROVIDERS["kraken:ohlc"](
      { symbol: "BTC", codes: { kraken: "XXBTZUSD" } },
      "15m",
      { fetchImpl: async () => ({ ok: true, json: async () => ({ error: [], result: { XXBTZUSD: [[1700000000, "1", "2", "0.5", "1.5"]], last: 1700000900 } }) }) },
    );
    assert.equal(res.ok, true);
    assert.equal(res.provider, "kraken:ohlc");
    assert.equal(res.bars.length, 1);
    assert.equal(res.bars[0][0], 1700000000000, "Kraken seconds are normalised to milliseconds");
    const empty = await PROVIDERS["kraken:ohlc"](
      { symbol: "BTC", codes: { kraken: "XXBTZUSD" } },
      "15m",
      { fetchImpl: async () => ({ ok: true, json: async () => ({ error: ["EQuery:Unknown asset pair"], result: {} }) }) },
    );
    assert.equal(empty.ok, false);
    assert.equal(empty.error, "provider_error");
  });

  test("ECB reference rates serve a daily FX series, labelled as a reference close", async () => {
    const out = await probeInstrument("USDJPY", "1d", { noCache: true });
    assert.equal(out.ok, true, "Yahoo was rate limited, so the ECB series served it");
    assert.equal(out.provider, "frankfurter:ecb");
    assert.equal(out.bar_kind, "reference_close");
    assert.equal(out.bars, 2);
    assert.equal(out.price, 156.1);
    const intraday = await PROVIDERS["frankfurter:ecb"](
      { symbol: "USDJPY", codes: { frankfurter: { from: "USD", to: "JPY" } } },
      "15m",
      { fetchImpl: async () => ({ ok: true, json: async () => ({ rates: {} }) }) },
    );
    assert.equal(intraday.ok, false);
    assert.equal(intraday.error, "unsupported_interval", "a daily fixing is never offered as an intraday bar");
  });

  test("the stooq parser rejects a non-CSV body instead of inventing bars", async () => {
    const res = await PROVIDERS["stooq:csv"](
      { symbol: "SPX", codes: { stooq: "^spx" } },
      "1d",
      { fetchImpl: async () => ({ ok: true, text: async () => "<html>blocked</html>" }) }
    );
    assert.equal(res.ok, false);
    assert.equal(res.error, "no_bars");
  });
});

describe("watchlist", () => {
  test("only catalogue symbols can be watched", () => {
    assert.equal(normaliseWatchSymbol("btc").symbol, "BTC");
    assert.equal(normaliseWatchSymbol("DOGE").ok, false);
    assert.equal(normaliseWatchSymbol("").ok, false);
  });

  test("adding twice keeps one row", async () => {
    const { env, sqlite } = makeEnv();
    const first = await authedJson("/dashboard/icc/watchlist", "POST", { symbol: "BTC" }, env);
    assert.equal(first.status, 201);
    const again = await authedJson("/dashboard/icc/watchlist", "POST", { symbol: "btc" }, env);
    assert.equal(again.status, 201);
    const rows = sqlite.prepare("SELECT COUNT(*) AS n FROM icc_watchlist").get();
    assert.equal(rows.n, 1);
  });

  test("an unknown symbol is a 400, not a silent insert", async () => {
    const { env, sqlite } = makeEnv();
    const res = await authedJson("/dashboard/icc/watchlist", "POST", { symbol: "DOGE" }, env);
    assert.equal(res.status, 400);
    for (const sql of WATCHLIST_DDL) sqlite.prepare(sql).run();
    assert.equal(sqlite.prepare("SELECT COUNT(*) AS n FROM icc_watchlist").get().n, 0);
  });

  test("list, add and remove round-trip through D1", async () => {
    const { env } = makeEnv();
    await authedJson("/dashboard/icc/watchlist", "POST", { symbol: "XAUUSD", note: "gold" }, env);
    await authedJson("/dashboard/icc/watchlist", "POST", { symbol: "ETH" }, env);
    const list = await (await authedGet("/dashboard/icc/watchlist", env)).json();
    assert.equal(list.count, 2);
    assert.deepEqual(list.symbols.map((s) => s.symbol), ["XAUUSD", "ETH"]);
    assert.equal(list.symbols[0].note, "gold");
    assert.equal(list.symbols[0].strategy_eligible, true);
    assert.equal(list.symbols[1].strategy_eligible, false);

    const del = await authedJson("/dashboard/icc/watchlist/BTC", "DELETE", undefined, env);
    assert.equal(del.status, 200);
    assert.equal((await del.json()).action, "not_watched");

    const del2 = await authedJson("/dashboard/icc/watchlist/XAUUSD", "DELETE", undefined, env);
    assert.equal((await del2.json()).action, "removed");
    const after = await (await authedGet("/dashboard/icc/watchlist", env)).json();
    assert.equal(after.count, 1);
  });

  test("the watchlist DDL is idempotent", async () => {
    const { env } = makeEnv();
    for (const sql of WATCHLIST_DDL) {
      await env.DB.prepare(sql).run();
      await env.DB.prepare(sql).run();
    }
    assert.equal((await (await authedGet("/dashboard/icc/watchlist", env)).json()).count, 0);
  });
});

describe("routes", () => {
  test("instruments and watchlist refuse an unauthenticated caller", async () => {
    const { env } = makeEnv();
    const a = await app.request("/dashboard/icc/instruments", {}, env);
    assert.equal(a.status, 401);
    const b = await app.request("/dashboard/icc/watchlist", {}, env);
    assert.equal(b.status, 401);
    const c = await app.request("/dashboard/icc/watchlist", { method: "POST", body: "{}" }, env);
    assert.equal(c.status, 401);
  });

  test("the catalogue route answers without probing when probe=0", async () => {
    const { env } = makeEnv();
    const res = await authedGet("/dashboard/icc/instruments?probe=0", env);
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.equal(body.probed, false);
    assert.equal(body.instruments.length, INSTRUMENTS.length);
    assert.equal(calls.length, 0, "no provider is contacted for the catalogue");
  });

  test("the probe route returns real availability", async () => {
    const { env } = makeEnv();
    const res = await authedGet("/dashboard/icc/instruments?interval=15m", env);
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.equal(body.probed, true);
    assert.ok(body.summary.available >= 3);
    assert.equal(body.instruments.length, INSTRUMENTS.length);
  });

  test("an unsupported interval is a 400", async () => {
    const { env } = makeEnv();
    const res = await authedGet("/dashboard/icc/instruments?interval=5m", env);
    assert.equal(res.status, 400);
    assert.equal((await res.json()).error, "unsupported_interval");
  });

  test("the single-instrument route distinguishes 404 from a provider failure", async () => {
    const { env } = makeEnv();
    const missing = await authedGet("/dashboard/icc/instruments/DOGE", env);
    assert.equal(missing.status, 404);
    const unavailable = await authedGet("/dashboard/icc/instruments/USOIL", env);
    assert.equal(unavailable.status, 502);
    const ok = await authedGet("/dashboard/icc/instruments/BTC", env);
    assert.equal(ok.status, 200);
  });
});

test.after(() => {
  globalThis.fetch = realFetch;
});
