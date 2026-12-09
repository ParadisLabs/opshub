/**
 * Command-centre additions: durable notifications, saved-deal search and the
 * separate ICC paper-trade ledger. All routes must stay authenticated.
 */
import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";

globalThis.fetch = async (url) => {
  throw new Error("network blocked in tests: " + url);
};

const app = (await import("../worker/index.js")).default;
const AUTH = { authorization: "Basic b3BlcmF0b3I6ZGFzaGJvYXJkLXRlc3QtcGFzc3dvcmQ=" };
const ENV = () => ({ DB: d1(new DatabaseSync(":memory:")), DASHBOARD_PASSWORD: "dashboard-test-password" });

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

describe("notifications", () => {
  test("derives a deduplicated feed from persisted records and stores read state", async () => {
    const sqlite = new DatabaseSync(":memory:");
    const env = { DB: d1(sqlite), DASHBOARD_PASSWORD: "dashboard-test-password" };
    // Warm the tables.
    const warm = await app.request("/dashboard/notifications", { headers: AUTH }, env);
    assert.equal(warm.status, 200);
    sqlite.prepare("INSERT INTO jobs (job_id, service, kind, status, detail, created_at, updated_at) VALUES (?,?,?,?,?,?,?)")
      .run("job-1", "faceless-studio", "opshub.synthetic_test", "failed", "render failed", 100, 100);
    sqlite.prepare("INSERT INTO jobs (job_id, service, kind, status, detail, created_at, updated_at) VALUES (?,?,?,?,?,?,?)")
      .run("job-2", "business-flip-", "opshub.flip", "success", "ok", 101, 101);
    sqlite.prepare("INSERT INTO productions (job_id, studio, topic, status, stage, progress, detail, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?)")
      .run("ep-1", "deep-history", "Rome", "awaiting_approval", "qa", 90, "needs review", 102, 102);

    const first = await app.request("/dashboard/notifications", { headers: AUTH }, env);
    assert.equal(first.status, 200);
    const one = await first.json();
    assert.equal(one.notifications.length, 2, "only real failed/awaiting records become notifications");
    assert.equal(one.unread, 2);
    assert.ok(one.notifications.some((n) => n.type === "job.failed" && n.source === "faceless-studio"));
    assert.ok(one.notifications.some((n) => n.type === "production.awaiting_approval"));
    assert.ok(one.notifications.every((n) => n.read === false));

    // Re-sync must not duplicate.
    const second = await (await app.request("/dashboard/notifications", { headers: AUTH }, env)).json();
    assert.equal(second.notifications.length, 2);

    const target = one.notifications[0];
    const read = await app.request(`/dashboard/notifications/${target.id}/read`, { method: "POST", headers: AUTH }, env);
    assert.equal(read.status, 200);
    assert.equal((await read.json()).notification.read, true);

    const afterRead = await (await app.request("/dashboard/notifications", { headers: AUTH }, env)).json();
    assert.equal(afterRead.unread, 1);
    assert.equal(afterRead.notifications.length, 2, "read state must survive a re-sync");

    const all = await app.request("/dashboard/notifications/read-all", { method: "POST", headers: AUTH }, env);
    assert.equal(all.status, 200);
    assert.equal((await all.json()).unread, 0);
  });

  test("is authenticated and fails closed without a password", async () => {
    const sqlite = new DatabaseSync(":memory:");
    const env = { DB: d1(sqlite), DASHBOARD_PASSWORD: "dashboard-test-password" };
    assert.equal((await app.request("/dashboard/notifications", {}, env)).status, 401);
    assert.equal((await app.request("/dashboard/notifications/read-all", { method: "POST" }, env)).status, 401);
    assert.equal((await app.request("/dashboard/notifications", {}, { DB: env.DB })).status, 503);
  });
});

describe("saved-deal search", () => {
  test("filters the persisted flip event stream by text and state", async () => {
    const sqlite = new DatabaseSync(":memory:");
    const env = { DB: d1(sqlite), DASHBOARD_PASSWORD: "dashboard-test-password" };
    await app.request("/dashboard/data", { headers: AUTH }, env);
    const insert = sqlite.prepare("INSERT INTO events (event_id, type, payload, received_at) VALUES (?,?,?,?)");
    insert.run("e1", "flip.deal_found", JSON.stringify({
      event_id: "e1", type: "flip.deal_found", source: "flip", deal_id: "d1",
      title: "PlayStation 5", asking: 300, currency: "EUR", city: "Nicosia",
      low_comp: 380, sold_comps: 4, max_offer: 250, url: "https://example.test/d1",
      occurred_at: 200,
    }), 200);
    insert.run("e2", "flip.deal_found", JSON.stringify({
      event_id: "e2", type: "flip.deal_found", source: "flip", deal_id: "d2",
      title: "Office chair", asking: 40, currency: "EUR", city: "Limassol", occurred_at: 201,
    }), 201);
    sqlite.prepare("INSERT INTO deal_decisions (deal_id, decision, operator, note, decided_at) VALUES (?,?,?,?,?)")
      .run("d1", "take", "operator", "good spread", 202);

    const res = await app.request("/dashboard/deals?q=playstation", { headers: AUTH }, env);
    assert.equal(res.status, 200);
    const data = await res.json();
    assert.equal(data.total, 1);
    assert.equal(data.deals[0].deal_id, "d1");
    assert.equal(data.deals[0].decision, "take");
    assert.equal(data.deals[0].sold_comps, 4);
    assert.equal(data.discovery, "disabled");

    const active = await (await app.request("/dashboard/deals?state=active", { headers: AUTH }, env)).json();
    assert.equal(active.total, 2);
    const take = await (await app.request("/dashboard/deals?state=take", { headers: AUTH }, env)).json();
    assert.equal(take.total, 1);
    const none = await (await app.request("/dashboard/deals?q=missing", { headers: AUTH }, env)).json();
    assert.equal(none.total, 0);

    assert.equal((await app.request("/dashboard/deals", {}, env)).status, 401);
  });
});

describe("ICC paper-trade management", () => {
  async function seedSignal(sqlite) {
    await app.request("/dashboard/data", { headers: AUTH }, { DB: d1(sqlite), DASHBOARD_PASSWORD: "dashboard-test-password" });
    sqlite.prepare(
      "INSERT INTO icc_signals (signal_id, symbol, direction, timeframe, entry, sl, tp, status, created_at, updated_at, revision) VALUES (?,?,?,?,?,?,?,?,?,?,?)"
    ).run("sig-1", "EURUSD", 1, "15m", 1.1, 1.095, 1.115, "opened", 300, 300, 1);
  }

  test("creates one plan per signal and keeps the original signal untouched", async () => {
    const sqlite = new DatabaseSync(":memory:");
    const env = { DB: d1(sqlite), DASHBOARD_PASSWORD: "dashboard-test-password" };
    await seedSignal(sqlite);
    const create = await app.request("/dashboard/icc/paper-trades", {
      method: "POST",
      headers: { ...AUTH, "content-type": "application/json" },
      body: JSON.stringify({ signal_id: "sig-1", tp1: 1.11 }),
    }, env);
    assert.equal(create.status, 201);
    const made = await create.json();
    assert.equal(made.trade.mode, "paper");
    assert.equal(made.trade.label, "PAPER / SHADOW");
    assert.equal(made.trade.direction, "long");
    assert.equal(made.trade.risk_per_unit.toFixed(4), "0.0050");
    assert.equal(made.trade.target_r.tp1, 2);

    const again = await app.request("/dashboard/icc/paper-trades", {
      method: "POST",
      headers: { ...AUTH, "content-type": "application/json" },
      body: JSON.stringify({ signal_id: "sig-1" }),
    }, env);
    assert.equal(again.status, 200);
    assert.equal((await again.json()).created, false);

    const signal = sqlite.prepare("SELECT entry, sl, status FROM icc_signals WHERE signal_id = ?").get("sig-1");
    assert.deepEqual({ ...signal }, { entry: 1.1, sl: 1.095, status: "opened" }, "original signal must not change");

    const unknown = await app.request("/dashboard/icc/paper-trades", {
      method: "POST",
      headers: { ...AUTH, "content-type": "application/json" },
      body: JSON.stringify({ signal_id: "missing" }),
    }, env);
    assert.equal(unknown.status, 404);
    assert.equal((await app.request("/dashboard/icc/paper-trades", {}, env)).status, 401);
  });

  test("applies idempotent adjustments, partial closes and R math", async () => {
    const sqlite = new DatabaseSync(":memory:");
    const env = { DB: d1(sqlite), DASHBOARD_PASSWORD: "dashboard-test-password" };
    await seedSignal(sqlite);
    const made = await (await app.request("/dashboard/icc/paper-trades", {
      method: "POST",
      headers: { ...AUTH, "content-type": "application/json" },
      body: JSON.stringify({ signal_id: "sig-1", tp1: 1.11 }),
    }, env)).json();
    const id = made.trade.id;

    const be = await app.request(`/dashboard/icc/paper-trades/${id}/actions`, {
      method: "POST",
      headers: { ...AUTH, "content-type": "application/json" },
      body: JSON.stringify({ action: "move_stop_breakeven", action_id: "be-1", reason: "1R reached" }),
    }, env);
    assert.equal(be.status, 200);
    const beData = await be.json();
    assert.equal(beData.trade.stop, 1.1);
    assert.equal(beData.trade.version, 2);
    assert.equal(beData.trade.history.length, 2);

    const replay = await (await app.request(`/dashboard/icc/paper-trades/${id}/actions`, {
      method: "POST",
      headers: { ...AUTH, "content-type": "application/json" },
      body: JSON.stringify({ action: "move_stop_breakeven", action_id: "be-1" }),
    }, env)).json();
    assert.equal(replay.duplicate, true);
    assert.equal(replay.trade.version, 2, "a replay must not change the version");

    const partial = await (await app.request(`/dashboard/icc/paper-trades/${id}/actions`, {
      method: "POST",
      headers: { ...AUTH, "content-type": "application/json" },
      body: JSON.stringify({ action: "partial_close", action_id: "pc-1", price: 1.11, percent: 50 }),
    }, env)).json();
    assert.equal(partial.trade.realized_r, 1, "half of a 2R target is 1R realized");

    const close = await (await app.request(`/dashboard/icc/paper-trades/${id}/actions`, {
      method: "POST",
      headers: { ...AUTH, "content-type": "application/json" },
      body: JSON.stringify({ action: "close", action_id: "close-1", price: 1.105 }),
    }, env)).json();
    assert.equal(close.trade.status, "closed");
    assert.equal(close.trade.realized_r, 1.5);

    const blocked = await app.request(`/dashboard/icc/paper-trades/${id}/actions`, {
      method: "POST",
      headers: { ...AUTH, "content-type": "application/json" },
      body: JSON.stringify({ action: "set_stop", action_id: "late", price: 1.09 }),
    }, env);
    assert.equal(blocked.status, 409);

    const list = await (await app.request("/dashboard/icc/paper-trades", { headers: AUTH }, env)).json();
    assert.equal(list.trades.length, 1);
    assert.equal(list.trades[0].history, undefined, "list view stays light");
  });

  test("rejects invalid plans and actions", async () => {
    const sqlite = new DatabaseSync(":memory:");
    const env = { DB: d1(sqlite), DASHBOARD_PASSWORD: "dashboard-test-password" };
    await seedSignal(sqlite);
    const wrongSide = await app.request("/dashboard/icc/paper-trades", {
      method: "POST",
      headers: { ...AUTH, "content-type": "application/json" },
      body: JSON.stringify({ signal_id: "sig-1", stop: 1.2 }),
    }, env);
    assert.equal(wrongSide.status, 400);
    const badAction = await app.request("/dashboard/icc/paper-trades", {
      method: "POST",
      headers: { ...AUTH, "content-type": "application/json" },
      body: JSON.stringify({ signal_id: "sig-1", stop: 1.09 }),
    }, env);
    const id = (await badAction.json()).trade.id;
    const unsupported = await app.request(`/dashboard/icc/paper-trades/${id}/actions`, {
      method: "POST",
      headers: { ...AUTH, "content-type": "application/json" },
      body: JSON.stringify({ action: "send_live_order" }),
    }, env);
    assert.equal(unsupported.status, 400);
  });
});

describe("dashboard panels", () => {
  test("renders the new notification, deal-search and paper-trade controls", async () => {
    const env = ENV();
    const res = await app.request("/dashboard", { headers: AUTH }, env);
    const html = await res.text();
    for (const marker of ["Actionable notifications", "notif-read-all", "loadNotifications",
                          "Search saved deals", "deal-search-run", "/dashboard/deals",
                          "Paper-trade management · PAPER/SHADOW", "paper-create", "Break-even",
                          "No order was sent", "no seller contact"]) {
      assert.ok(html.includes(marker), "missing marker: " + marker);
    }
    assert.ok(!html.includes("send_live_order"), "dashboard must not offer live-order controls");
  });
});
