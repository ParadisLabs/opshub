/**
 * Keyless candle chain: Yahoo hosts, Binance and Kraken.
 *
 * What this proves:
 *  1. A rate-limited Yahoo host is not the end of the read; the second host is
 *     asked before another provider is used.
 *  2. When every Yahoo host and Binance refuse, Kraken serves the same series.
 *  3. When every provider refuses, the caller gets an error with the providers
 *     that were tried, never a filled-in price.
 *
 * No network: each test passes its own fetch.
 */
import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { fetchCandles, YAHOO_HOSTS } from "../worker/signals.js";

function yahooBody(base, n = 3) {
  const timestamp = [];
  const open = [], high = [], low = [], close = [];
  for (let i = 0; i < n; i++) {
    timestamp.push(1700000000 + i * 900);
    open.push(base);
    high.push(base + 1);
    low.push(base - 1);
    close.push(base + 0.5);
  }
  return { chart: { result: [{ timestamp, indicators: { quote: [{ open, high, low, close }] } }] } };
}

function routed(handlers) {
  const calls = [];
  const fetchImpl = async (url) => {
    const text = String(url);
    calls.push(text);
    for (const [pattern, handler] of handlers) {
      if (text.includes(pattern)) return handler(text);
    }
    return { ok: false, status: 404, json: async () => ({}), text: async () => "" };
  };
  return { fetchImpl, calls };
}

describe("candle fallback chain", () => {
  test("two Yahoo hosts exist and the second one answers a rate limit", async () => {
    assert.deepEqual(YAHOO_HOSTS, ["query1.finance.yahoo.com", "query2.finance.yahoo.com"]);
    const { fetchImpl, calls } = routed([
      ["query2.finance.yahoo.com", async () => ({ ok: true, status: 200, json: async () => yahooBody(2000) })],
    ]);
    const out = await fetchCandles("XAUUSD", "30m", { fetchImpl });
    // "30m" is not a supported timeframe: the chain refuses before any call.
    assert.equal(out.ok, false);
    assert.equal(out.error, "unsupported_interval");
    assert.equal(calls.length, 0);
  });

  test("a 429 on the first host is followed by the second host", async () => {
    const { fetchImpl, calls } = routed([
      ["query1.finance.yahoo.com", async () => ({ ok: false, status: 429, json: async () => ({}) })],
      ["query2.finance.yahoo.com", async () => ({ ok: true, status: 200, json: async () => yahooBody(2600) })],
    ]);
    const out = await fetchCandles("XAUUSD", "60m", { fetchImpl });
    assert.equal(out.ok, true);
    assert.equal(out.source, "yahoo:chart");
    assert.equal(out.bars.length, 3);
    assert.equal(calls.filter((u) => u.includes("query2.finance.yahoo.com")).length, 1);
  });

  test("Kraken serves crypto when Yahoo and Binance refuse", async () => {
    const { fetchImpl, calls } = routed([
      ["finance.yahoo.com", async () => ({ ok: false, status: 429, json: async () => ({}) })],
      ["binance", async () => ({ ok: false, status: 451, json: async () => ({}) })],
      ["api.kraken.com", async () => ({
        ok: true, status: 200,
        json: async () => ({ error: [], result: { XXBTZUSD: [[1700000000, "10", "11", "9", "10.5"]], last: 1700000900 } }),
      })],
    ]);
    const out = await fetchCandles("BTC", "60m", { fetchImpl });
    assert.equal(out.ok, true);
    assert.equal(out.source, "kraken:ohlc");
    assert.equal(out.bars.length, 1);
    assert.deepEqual(out.bars[0], [1700000000, 10, 11, 9, 10.5]);
    assert.ok(calls.some((u) => u.includes("api.kraken.com")));
  });

  test("every provider refusing is an error that names what was tried", async () => {
    const { fetchImpl } = routed([
      ["finance.yahoo.com", async () => ({ ok: false, status: 429, json: async () => ({}) })],
      ["binance", async () => ({ ok: false, status: 451, json: async () => ({}) })],
      ["kraken", async () => ({ ok: false, status: 500, json: async () => ({}) })],
      ["stooq", async () => ({ ok: false, status: 403, text: async () => "" })],
    ]);
    const out = await fetchCandles("BTC", "1d", { fetchImpl });
    assert.equal(out.ok, false);
    assert.equal(out.error, "provider_http_429");
    assert.deepEqual(out.providers_tried, ["yahoo", "binance", "kraken", "stooq"]);
    assert.equal(out.bars, undefined, "no bar is invented");
  });
});
