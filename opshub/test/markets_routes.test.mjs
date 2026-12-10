/**
 * Dashboard routes for the repaired workspaces: calendar, headlines, the
 * discovery gate, deal archive, one-click tracking and studio series.
 *
 * The provider caches are seeded, so no external request leaves this process.
 */
import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";

const app = (await import("../worker/index.js")).default;

function d1(sqlite) {
  return {
    prepare(sql) {
      const stmt = sqlite.prepare(sql);
      const make = (params) => ({
        bind: (...more) => make([...params, ...more]),
        run: async () => ({ meta: { changes: Number(stmt.run(...params).changes) } }),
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

const AUTH = { authorization: "Basic b3BlcmF0b3I6ZGFzaGJvYXJkLXRlc3QtcGFzc3dvcmQ=" };
const JSON_HEADERS = { ...AUTH, "content-type": "application/json" };
const env = () => ({
  DB: null, DASHBOARD_PASSWORD: "dashboard-test-password",
  TELEGRAM_BOT_TOKEN: "123:test-token", TELEGRAM_WEBHOOK_SECRET: "secret",
  TELEGRAM_CHAT_ID: "1",
});

async function setup() {
  const sqlite = new DatabaseSync(":memory:");
  const e = env();
  e.DB = d1(sqlite);
  await app.request("/dashboard/data", { headers: AUTH }, e);
  return { sqlite, env: e };
}

const now = () => Math.floor(Date.now() / 1000);

describe("Markets calendar route", () => {
  test("serves the cached feed with its real UTC release time", async () => {
    const { sqlite, env } = await setup();
    // One hour from now, so the fixture cannot flip from "upcoming" to "past"
    // when this suite happens to run after the hard-coded time of day.
    const cpi = now() + 3600;
    sqlite.prepare("INSERT OR REPLACE INTO kv (k, v) VALUES (?,?)").run("ffcal", JSON.stringify({
      t: now(),
      events: [{ event_id: "cpi", title: "CPI y/y", country: "USD", impact: "High", ts: cpi, time_exact: true, forecast: "3.7%", previous: "3.7%", actual: "", url: "" }],
    }));
    const res = await app.request("/dashboard/markets/calendar", { headers: AUTH }, env);
    assert.equal(res.status, 200);
    const body = await res.json();
    const event = body.events.find((e) => e.title === "CPI y/y");
    assert.ok(event, "CPI must be in the Markets window");
    assert.equal(event.time_utc, new Date(cpi * 1000).toISOString());
    assert.equal(event.status, "upcoming");
    assert.equal(body.source.name, "Forex Factory weekly calendar");
  });

  test("requires dashboard authentication", async () => {
    const { env } = await setup();
    const res = await app.request("/dashboard/markets/calendar", {}, env);
    assert.equal(res.status, 401);
  });
});

describe("headline route", () => {
  test("returns feed items with their own image and link", async () => {
    const { sqlite, env } = await setup();
    sqlite.prepare("INSERT OR REPLACE INTO kv (k, v) VALUES (?,?)").run("headlines", JSON.stringify({
      t: now(), feeds: ["BBC World"],
      items: [{ feed: "BBC World", title: "Oil rises", link: "https://example.com/a", at: now(), image: "https://img.example/a.jpg", summary: "s" }],
    }));
    const res = await app.request("/dashboard/markets/headlines", { headers: AUTH }, env);
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.equal(body.items[0].title, "Oil rises");
    assert.equal(body.items[0].image, "https://img.example/a.jpg");
    assert.equal(body.available, true);
  });
});

describe("deal discovery gate and archive", () => {
  test("discovery never claims a search and names each provider", async () => {
    const { env } = await setup();
    const res = await app.request("/dashboard/deals/discovery", { headers: AUTH }, env);
    const body = await res.json();
    assert.equal(res.status, 200);
    assert.equal(body.searched, false);
    assert.equal(body.searches.length, 0);
    const apify = body.providers.find((p) => p.id === "apify-facebook-marketplace");
    assert.equal(apify.enabled, false);
    assert.equal(apify.state, "blocked");
    const session = body.providers.find((p) => p.id === "facebook-marketplace-session");
    assert.equal(session.enabled, true);
  });

  test("archive requires confirmation, hides the deal and keeps it in history", async () => {
    const { sqlite, env } = await setup();
    sqlite.prepare("INSERT INTO events (event_id, type, payload, received_at) VALUES (?,?,?,?)").run(
      "d1", "flip.deal_found",
      JSON.stringify({ deal_id: "d1", title: "Test camera", asking: 100, status: "found" }), now(),
    );
    const bad = await app.request("/dashboard/deals/d1/archive", { method: "POST", headers: JSON_HEADERS, body: "{}" }, env);
    assert.equal(bad.status, 400);

    const ok = await app.request("/dashboard/deals/d1/archive", {
      method: "POST", headers: JSON_HEADERS, body: JSON.stringify({ confirm: true }),
    }, env);
    assert.equal(ok.status, 200);
    assert.equal((await ok.json()).archived, true);

    const active = await app.request("/dashboard/deals", { headers: AUTH }, env);
    const activeBody = await active.json();
    assert.equal(activeBody.deals.some((d) => d.deal_id === "d1"), false);

    const history = await app.request("/dashboard/deals?state=history", { headers: AUTH }, env);
    const historyBody = await history.json();
    assert.equal(historyBody.deals.some((d) => d.deal_id === "d1" && d.archived), true);

    const again = await app.request("/dashboard/deals/d1/archive", {
      method: "POST", headers: JSON_HEADERS, body: JSON.stringify({ confirm: true }),
    }, env);
    assert.equal((await again.json()).duplicate, true);
  });
});

describe("one-click tracking", () => {
  test("uses the stored signal levels and is idempotent", async () => {
    const { sqlite, env } = await setup();
    sqlite.prepare(
      "INSERT INTO icc_signals (signal_id, symbol, direction, timeframe, entry, sl, tp, tp_r, status, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?)",
    ).run("sig-1", "XAUUSD", 1, "15m", 2000, 1990, 2020, 2, "pending", now(), now());
    const first = await app.request("/dashboard/icc/signals/sig-1/track", { method: "POST", headers: JSON_HEADERS, body: "{}" }, env);
    assert.equal(first.status, 201);
    const firstBody = await first.json();
    assert.equal(firstBody.trade.entry, 2000);
    assert.equal(firstBody.trade.initial_stop, 1990);
    assert.equal(firstBody.levels.source, "stored signal");

    const second = await app.request("/dashboard/icc/signals/sig-1/track", { method: "POST", headers: JSON_HEADERS, body: "{}" }, env);
    assert.equal(second.status, 200);
    assert.equal((await second.json()).created, false);
  });

  test("a signal without a stop is refused with an explanation", async () => {
    const { sqlite, env } = await setup();
    sqlite.prepare(
      "INSERT INTO icc_signals (signal_id, symbol, direction, timeframe, entry, sl, tp, tp_r, status, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?)",
    ).run("sig-2", "XAUUSD", 1, "15m", 2000, null, null, null, "pending", now(), now());
    const res = await app.request("/dashboard/icc/signals/sig-2/track", { method: "POST", headers: JSON_HEADERS, body: "{}" }, env);
    assert.equal(res.status, 422);
    const body = await res.json();
    assert.match(body.error, /stop loss/);
    assert.deepEqual(body.missing, ["stop loss (sl)"]);
  });
});

describe("studio series", () => {
  test("proposes without AI, saves idempotently and lists progress", async () => {
    const { env } = await setup();
    const proposal = await app.request("/dashboard/series/propose", {
      method: "POST", headers: JSON_HEADERS, body: JSON.stringify({ studio: "deep-history" }),
    }, env);
    assert.equal(proposal.status, 200);
    const p = await proposal.json();
    assert.ok(p.proposal.title);
    assert.equal(p.proposal.fallback, true);

    const save = await app.request("/dashboard/series", {
      method: "POST", headers: JSON_HEADERS,
      body: JSON.stringify({ studio: "deep-history", title: p.proposal.title, description: p.proposal.description, topic: "" }),
    }, env);
    assert.equal(save.status, 201);
    const saved = await save.json();
    assert.equal(saved.created, true);

    const again = await app.request("/dashboard/series", {
      method: "POST", headers: JSON_HEADERS,
      body: JSON.stringify({ studio: "deep-history", title: p.proposal.title, description: "", topic: "" }),
    }, env);
    assert.equal((await again.json()).created, false);

    const list = await app.request("/dashboard/series?studio=deep-history", { headers: AUTH }, env);
    const listBody = await list.json();
    assert.equal(listBody.series.length, 1);
    assert.equal(listBody.series[0].progress.total, 0);
  });

  test("an episode without a GitHub token is refused, not claimed as dispatched", async () => {
    const { env } = await setup();
    const save = await app.request("/dashboard/series", {
      method: "POST", headers: JSON_HEADERS,
      body: JSON.stringify({ studio: "trendscope", title: "Test Series", description: "d", topic: "" }),
    }, env);
    const id = (await save.json()).series.id;
    const res = await app.request("/dashboard/series/" + encodeURIComponent(id) + "/episodes", {
      method: "POST", headers: JSON_HEADERS, body: "{}",
    }, env);
    assert.equal(res.status, 503);
  });
});
