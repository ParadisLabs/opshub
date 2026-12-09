/**
 * Command-centre additions: durable notifications, saved-deal search and the
 * separate ICC paper-trade ledger. All routes must stay authenticated.
 */
import { test, describe } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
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

describe("workspace notification routing", () => {
  test("links real job, studio, ICC, flip and connection records to their workspaces", async () => {
    const sqlite = new DatabaseSync(":memory:");
    const env = { DB: d1(sqlite), DASHBOARD_PASSWORD: "dashboard-test-password" };
    await app.request("/dashboard/notifications", { headers: AUTH }, env);
    await app.request("/dashboard/connections", { headers: AUTH }, env);

    const insertJob = sqlite.prepare("INSERT INTO jobs (job_id, service, kind, status, detail, created_at, updated_at) VALUES (?,?,?,?,?,?,?)");
    insertJob.run("job-fail", "deep-history-studio", "opshub.synthetic_smoke", "failed", "dispatch rejected", 400, 400);
    insertJob.run("job-ok", "business-flip-", "opshub.flip", "success", "ok", 401, 401);

    const insertProduction = sqlite.prepare("INSERT INTO productions (job_id, studio, topic, status, stage, progress, detail, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?)");
    insertProduction.run("ep-en", "trendscope", "Ocean energy", "awaiting_approval", "qa", 90, "awaiting review", 402, 402);
    insertProduction.run("ep-tr", "true-crime", "İstanbul dosyası", "quality_review", "qa", 80, "needs review", 403, 403);
    insertProduction.run("ep-dh", "deep-history", "Rome", "failed", "rendering", 60, "ffmpeg failed", 404, 404);

    sqlite.prepare(
      "INSERT INTO icc_signals (signal_id, symbol, direction, timeframe, entry, sl, tp, status, tier, quality, created_at, updated_at, revision) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)"
    ).run("sig-pending", "XAUUSD", 1, "15m", 2400, 2390, 2420, "pending", "A", 0.82, 405, 405, 2);
    sqlite.prepare(
      "INSERT INTO icc_paper_trades (id, signal_id, symbol, direction, entry, initial_stop, initial_size, plan_json, status, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?)"
    ).run("paper-1", "sig-closed", "EURUSD", "long", 1.1, 1.09, 1, "{}", "closed", 406, 406);

    const insertEvent = sqlite.prepare("INSERT INTO events (event_id, type, payload, received_at) VALUES (?,?,?,?)");
    insertEvent.run("flip-1", "flip.deal_found", JSON.stringify({
      type: "flip.deal_found", deal_id: "deal-1", title: "PlayStation 5", asking: 300,
      currency: "EUR", city: "Nicosia", occurred_at: 407,
    }), 407);
    insertEvent.run("flip-2", "flip.deal_closed", JSON.stringify({
      type: "flip.deal_closed", deal_id: "deal-1", title: "PlayStation 5", status: "won", occurred_at: 408,
    }), 408);

    sqlite.prepare("INSERT INTO connections (provider, status, last_error, updated_at) VALUES (?,?,?,?)")
      .run("youtube", "expired", "refresh token expired", 409);

    const first = await (await app.request("/dashboard/notifications?limit=50", { headers: AUTH }, env)).json();
    const find = (type) => first.notifications.filter((n) => n.type === type);

    assert.equal(find("job.failed").length, 1);
    assert.equal(find("job.failed")[0].workspace, "jobs");
    assert.equal(find("job.failed")[0].link, "/dashboard#jobs");

    const byStudio = Object.fromEntries(find("production.awaiting_approval").map((n) => [n.source, n]));
    assert.equal(byStudio["true-crime"].workspace, "studio-tr");
    assert.equal(byStudio["true-crime"].link, "/dashboard#studio-tr");
    assert.equal(byStudio["trendscope"].workspace, "studio-en");
    assert.equal(find("production.failed")[0].workspace, "studio-dh");

    assert.equal(find("icc.signal_pending").length, 1);
    assert.equal(find("icc.signal_pending")[0].workspace, "icc");
    assert.equal(find("icc.signal_pending")[0].ref, "sig-pending");
    assert.equal(find("icc.paper_closed")[0].workspace, "icc");

    assert.equal(find("flip.deal_found").length, 1);
    assert.equal(find("flip.deal_found")[0].workspace, "flip");
    assert.equal(find("flip.deal_found")[0].link, "/dashboard#flip");
    assert.equal(find("flip.deal_closed")[0].workspace, "flip");

    assert.equal(find("connection.unhealthy")[0].workspace, "connections");

    assert.equal(first.unread, 9, "only the nine real records become notifications");
    assert.equal(first.unread_by_workspace.jobs, 1);
    assert.equal(first.unread_by_workspace["studio-en"], 1);
    assert.equal(first.unread_by_workspace["studio-tr"], 1);
    assert.equal(first.unread_by_workspace["studio-dh"], 1);
    assert.equal(first.unread_by_workspace.icc, 2);
    assert.equal(first.unread_by_workspace.flip, 2);
    assert.equal(first.unread_by_workspace.connections, 1);
    const sum = Object.values(first.unread_by_workspace).reduce((n, v) => n + v, 0);
    assert.equal(sum, first.unread, "workspace counts must add up to the unread total");

    // Re-sync is idempotent, and the same record never becomes a second item.
    const second = await (await app.request("/dashboard/notifications?limit=50", { headers: AUTH }, env)).json();
    assert.equal(second.notifications.length, 9);
    assert.equal(second.unread, 9);

    const flipOnly = await (await app.request("/dashboard/notifications?workspace=flip", { headers: AUTH }, env)).json();
    assert.equal(flipOnly.notifications.length, 2);
    assert.ok(flipOnly.notifications.every((n) => n.workspace === "flip"));
    assert.equal((await app.request("/dashboard/notifications?workspace=unknown", { headers: AUTH }, env)).status, 200);

    const iccItem = find("icc.signal_pending")[0];
    const read = await app.request(`/dashboard/notifications/${iccItem.id}/read`, { method: "POST", headers: AUTH }, env);
    assert.equal((await read.json()).notification.workspace, "icc");
    const afterRead = await (await app.request("/dashboard/notifications", { headers: AUTH }, env)).json();
    assert.equal(afterRead.unread_by_workspace.icc, 1);
    assert.equal(afterRead.unread, 8);

    const again = await app.request(`/dashboard/notifications/${iccItem.id}/read`, { method: "POST", headers: AUTH }, env);
    assert.equal((await again.json()).changed, false, "marking read twice must not change state");

    const all = await app.request("/dashboard/notifications/read-all", { method: "POST", headers: AUTH }, env);
    const allData = await all.json();
    assert.equal(allData.changed, 8);
    assert.equal(allData.unread, 0);
    assert.ok(Object.values(allData.unread_by_workspace).every((n) => n === 0));
  });

  test("migration 0001 upgrades a ledger created before workspace routing", async () => {
    const sqlite = new DatabaseSync(":memory:");
    sqlite.exec("CREATE TABLE notifications (id TEXT PRIMARY KEY, dedup_key TEXT NOT NULL UNIQUE, type TEXT NOT NULL, severity TEXT NOT NULL DEFAULT 'info', source TEXT NOT NULL, title TEXT NOT NULL, detail TEXT, ref TEXT, link TEXT, action_required INTEGER NOT NULL DEFAULT 0, created_at INTEGER NOT NULL, read_at INTEGER)");
    sqlite.prepare("INSERT INTO notifications (id, dedup_key, type, source, title, created_at) VALUES (?,?,?,?,?,?)")
      .run("old-1", "job:old-1:failed", "job.failed", "faceless-studio", "Old failed job", 500);

    const file = fs.readFileSync(new URL("../migrations/0001_notification_workspace.sql", import.meta.url), "utf8");
    const statements = file
      .split(";")
      .map((chunk) => chunk.split("\n").filter((line) => !line.trim().startsWith("--")).join("\n").trim())
      .filter(Boolean);
    assert.ok(statements.length >= 2, "the migration file must contain its statements");
    for (const statement of statements) sqlite.exec(statement + ";");
    const columns = sqlite.prepare("PRAGMA table_info(notifications)").all().map((row) => row.name);
    assert.ok(columns.includes("workspace"));
    assert.equal(sqlite.prepare("SELECT workspace FROM notifications WHERE id = 'old-1'").get().workspace, "overview");

    // The worker applies the same migration at runtime, so an existing D1 table
    // keeps its read state and gains a route.
    const env = { DB: d1(sqlite), DASHBOARD_PASSWORD: "dashboard-test-password" };
    const res = await app.request("/dashboard/notifications", { headers: AUTH }, env);
    assert.equal(res.status, 200);
    const data = await res.json();
    const old = data.notifications.find((n) => n.id === "old-1");
    assert.equal(old.workspace, "overview");
    assert.equal(old.link, "/dashboard#overview");
    assert.equal(old.read, false);
  });
});

describe("dashboard panels", () => {
  test("renders the new notification, deal-search and paper-trade controls", async () => {
    const env = ENV();
    const res = await app.request("/dashboard", { headers: AUTH }, env);
    const html = await res.text();
    for (const marker of ["Actionable notifications", "notif-read-all", "loadNotifications",
                          "id=\"notif-workspaces\"", "renderNotifWorkspaces", "unread_by_workspace",
                          "data-notif-workspace", "/dashboard#", "openHashView",
                          "Search saved deals", "deal-search-run", "/dashboard/deals",
                          "Paper-trade management · PAPER/SHADOW", "paper-create", "Break-even",
                          "No order was sent", "no seller contact",
                          "Telegram webhook bridge", "id=\"telegram-bridge\"", "loadTelegramBridge",
                          "health_status", "health_reason"]) {
      assert.ok(html.includes(marker), "missing marker: " + marker);
    }
    assert.ok(!html.includes("send_live_order"), "dashboard must not offer live-order controls");
  });
});
