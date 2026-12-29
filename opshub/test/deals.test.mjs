/**
 * Business Flip saved deals: evidence-backed pricing, shared transitions,
 * duplicate callbacks, stale comps and persistence.
 *
 * Everything runs against the real worker and an in-memory D1 adapter. No
 * marketplace, Telegram or GitHub request leaves this process.
 */
import { test, describe, beforeEach, afterEach } from "node:test";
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
const SECRET = "deal-test-webhook-secret";
const CHAT = "5150";

// Comp dates are relative to today so the 30-day recency rule stays testable.
const day = (daysAgo) => new Date(Date.now() - daysAgo * 86400000).toISOString().slice(0, 10);
const comps = (overrides = []) => [
  { price: 380, source: "swappa_sold", date: day(20), condition: "good", note: "avg sale" },
  { price: 390, source: "swappa_sold", date: day(10), condition: "good", note: "avg sale" },
  { price: 400, source: "backmarket_good_sold", date: day(15), condition: "good", note: "sold" },
  { price: 300, source: "swappa_sold", date: day(400), condition: "good", note: "old sale" },
  { price: 470, source: "swappa_asking", date: day(1), condition: "good", note: "asking only" },
  ...overrides,
];

async function seeded({ dealId = "ps5-1", evidence = comps(), asking = 300, maxOffer = null } = {}) {
  const sqlite = new DatabaseSync(":memory:");
  const env = {
    DB: d1(sqlite), DASHBOARD_PASSWORD: "dashboard-test-password",
    TELEGRAM_BOT_TOKEN: "123:test-token", TELEGRAM_WEBHOOK_SECRET: SECRET,
    TELEGRAM_CHAT_ID: CHAT, HUB_GITHUB_TOKEN: "test-github-token",
  };
  await app.request("/dashboard/data", { headers: AUTH }, env);
  sqlite.prepare("INSERT INTO events (event_id, type, payload, received_at) VALUES (?,?,?,?)").run(
    dealId + "-found", "flip.deal_found",
    JSON.stringify({
      event_id: dealId + "-found", type: "flip.deal_found", source: "flip-broker",
      deal_id: dealId, title: "Sony PlayStation 5 Slim", asking, currency: "USD",
      watch_id: "playstation-5-miami", city: "Miami", url: "https://example.test/" + dealId,
      comps_evidence: evidence, low_comp: 380, sold_comps: 3,
      seller_message: "Hi! Is the Sony PlayStation 5 Slim still available?",
      max_offer_formula: "lowest sold comp - 10% costs - fee - buffer",
      max_offer: maxOffer, occurred_at: 500,
    }), 500,
  );
  return { sqlite, env };
}

let calls;
let realFetch;
beforeEach(() => {
  calls = [];
  realFetch = globalThis.fetch;
  globalThis.fetch = async (url, options = {}) => {
    calls.push({ url: String(url), body: options.body });
    return { ok: true, status: 200, json: async () => ({ ok: true }), text: async () => "{}" };
  };
});
afterEach(() => { globalThis.fetch = realFetch; });

function callbackBody(data, msgId, updateId, chat = CHAT) {
  return JSON.stringify({
    update_id: updateId,
    callback_query: {
      id: "cb-" + updateId, data,
      message: { message_id: msgId, chat: { id: Number(chat), type: "private" } },
    },
  });
}

function deliver(body, env) {
  return app.request("/telegram?echo=1", {
    method: "POST",
    headers: { "content-type": "application/json", "x-telegram-bot-api-secret-token": SECRET },
    body,
  }, env);
}

describe("deal detail and evidence-backed offer", () => {
  test("recomputes the maximum offer from recent sold comps only", async () => {
    const { env } = await seeded();
    const res = await app.request("/dashboard/deals/ps5-1", { headers: AUTH }, env);
    assert.equal(res.status, 200);
    const data = await res.json();
    const deal = data.deal;
    assert.equal(deal.usable_comps, 3, "the stale sold comp and the asking price are excluded");
    assert.equal(deal.low_comp, 380);
    // 380 - 10% costs (38) - fee 50 - buffer 25 = 267
    assert.equal(deal.max_offer, 267);
    assert.equal(deal.est_list, 361);
    assert.equal(deal.est_spread, 80);
    assert.ok(deal.rejected_evidence.some((c) => c.reason === "not a completed sale"));
    assert.ok(deal.rejected_evidence.some((c) => c.reason === "stale"));
    assert.equal(deal.seller_draft_source, "engine");
    assert.match(deal.seller_draft, /still available/);
    assert.equal(data.discovery, "disabled");
    assert.equal(data.outreach, "manual");
    assert.deepEqual(deal.next_states, ["taken", "lost"]);
  });

  test("shows no offer when every sold comp is stale", async () => {
    const stale = [
      { price: 500, source: "swappa_sold", date: day(120) },
      { price: 510, source: "swappa_sold", date: day(110) },
      { price: 520, source: "swappa_sold", date: day(100) },
    ];
    const { env } = await seeded({ evidence: stale });
    const deal = (await (await app.request("/dashboard/deals/ps5-1", { headers: AUTH }, env)).json()).deal;
    assert.equal(deal.max_offer, null);
    assert.equal(deal.est_spread, null);
    assert.ok(deal.evidence_flags.includes("no_sold_evidence"));
    assert.ok(deal.evidence_flags.includes("stale_comps"));
    assert.match(deal.comps_reason, /older than 30 days/);
    assert.match(deal.comps_reason, /refresh/);

    const list = await (await app.request("/dashboard/deals?flag=stale_comps", { headers: AUTH }, env)).json();
    assert.equal(list.total, 1);
    assert.equal(list.summary.without_evidence, 1);
  });

  test("flags an engine offer that does not match the stored evidence", async () => {
    const { env } = await seeded({ maxOffer: 999 });
    const deal = (await (await app.request("/dashboard/deals/ps5-1", { headers: AUTH }, env)).json()).deal;
    assert.equal(deal.max_offer, 267);
    assert.equal(deal.engine_max_offer, 999);
    assert.ok(deal.evidence_flags.includes("max_offer_mismatch"));
  });

  test("404s for an unknown deal and 401s without dashboard auth", async () => {
    const { env } = await seeded();
    assert.equal((await app.request("/dashboard/deals/nope", { headers: AUTH }, env)).status, 404);
    assert.equal((await app.request("/dashboard/deals/ps5-1", {}, env)).status, 401);
  });
});

describe("manual Business Flip discovery dispatch", () => {
  test("dispatches an explicit Apify search without requiring a duplicate Worker token", async () => {
    const { sqlite, env } = await seeded();
    assert.equal(env.APIFY_TOKEN, undefined);
    const res = await app.request("/dashboard/deals/search", {
      method: "POST", headers: JSON_HEADERS,
      body: JSON.stringify({ query: "MacBook Pro", city: "Nicosia", results_cap: 12 }),
    }, env);
    assert.equal(res.status, 202);
    const body = await res.json();
    assert.equal(body.ok, true);
    assert.equal(body.dispatched, true);
    assert.equal(body.searched, false, "dispatch is not misreported as completed provider work");
    assert.equal(body.provider_called, false, "the Worker does not make the paid provider call");
    assert.equal(sqlite.prepare("SELECT status FROM flip_searches WHERE id = ?").get(body.search_id).status, "dispatched");
    const dispatch = calls.find((call) => call.url.includes("/dispatches"));
    assert.ok(dispatch, "the engine receives the explicit search request");
    assert.equal(JSON.parse(dispatch.body).event_type, "opshub.flip");
  });

  test("refuses an explicit search when the OpsHub GitHub dispatch credential is absent", async () => {
    const { env } = await seeded();
    delete env.HUB_GITHUB_TOKEN;
    const res = await app.request("/dashboard/deals/search", {
      method: "POST", headers: JSON_HEADERS,
      body: JSON.stringify({ query: "PS5", city: "Nicosia" }),
    }, env);
    assert.equal(res.status, 503);
    const body = await res.json();
    assert.equal(body.searched, false);
    assert.match(body.error, /HUB_GITHUB_TOKEN/);
    assert.ok(!calls.some((call) => call.url.includes("/dispatches")));
  });
});

describe("shared deal state transitions", () => {
  test("refuses an invalid jump and writes nothing", async () => {
    const { sqlite, env } = await seeded();
    const res = await app.request("/dashboard/deals/ps5-1/status", {
      method: "POST", headers: JSON_HEADERS, body: JSON.stringify({ to_state: "posted" }),
    }, env);
    assert.equal(res.status, 409);
    const body = await res.json();
    assert.deepEqual(body.allowed, ["taken", "lost"]);
    assert.equal(sqlite.prepare("SELECT COUNT(*) AS n FROM deal_transitions").get().n, 0);
  });

  test("persists a valid transition and treats a repeat as a duplicate", async () => {
    const { sqlite, env } = await seeded();
    const first = await app.request("/dashboard/deals/ps5-1/status", {
      method: "POST", headers: JSON_HEADERS, body: JSON.stringify({ to_state: "taken", note: "seller looks real" }),
    }, env);
    assert.equal(first.status, 200);
    const body = await first.json();
    assert.equal(body.changed, true);
    assert.equal(body.delivery, "dispatched");
    assert.equal(sqlite.prepare("SELECT COUNT(*) AS n FROM deal_transitions").get().n, 1);

    const again = await app.request("/dashboard/deals/ps5-1/status", {
      method: "POST", headers: JSON_HEADERS, body: JSON.stringify({ to_state: "taken" }),
    }, env);
    const dup = await again.json();
    assert.equal(dup.duplicate, true);
    assert.equal(dup.changed, false);
    assert.equal(sqlite.prepare("SELECT COUNT(*) AS n FROM deal_transitions").get().n, 1);

    const list = await (await app.request("/dashboard/deals?state=taken", { headers: AUTH }, env)).json();
    assert.equal(list.total, 1);
    const detail = (await (await app.request("/dashboard/deals/ps5-1", { headers: AUTH }, env)).json()).deal;
    assert.equal(detail.status, "taken");
    assert.deepEqual(detail.next_states, ["contacted", "lost"]);
    assert.equal(detail.transitions[0].delivery, "dispatched");
    assert.equal(detail.transitions[0].note, "seller looks real");
  });

  test("a terminal deal accepts no further transition", async () => {
    const { env } = await seeded();
    await app.request("/dashboard/deals/ps5-1/status", {
      method: "POST", headers: JSON_HEADERS, body: JSON.stringify({ to_state: "lost" }),
    }, env);
    const res = await app.request("/dashboard/deals/ps5-1/status", {
      method: "POST", headers: JSON_HEADERS, body: JSON.stringify({ to_state: "taken" }),
    }, env);
    assert.equal(res.status, 409);
    const detail = (await (await app.request("/dashboard/deals/ps5-1", { headers: AUTH }, env)).json()).deal;
    assert.equal(detail.status, "lost");
    assert.equal(detail.terminal, true);
    assert.deepEqual(detail.next_states, []);
  });

  test("keeps the operator draft and returns it on the next read", async () => {
    const { env } = await seeded();
    const save = await app.request("/dashboard/deals/ps5-1/draft", {
      method: "POST", headers: JSON_HEADERS,
      body: JSON.stringify({ draft: "Hi, is the PS5 still available? May I share it with a buyer?" }),
    }, env);
    const saved = await save.json();
    assert.equal(saved.sent, false);
    assert.match(saved.message, /manual/i);
    const detail = (await (await app.request("/dashboard/deals/ps5-1", { headers: AUTH }, env)).json()).deal;
    assert.equal(detail.seller_draft_source, "operator");
    assert.match(detail.seller_draft, /May I share it/);
  });
});

describe("Telegram callbacks share the dashboard rules", () => {
  test("refuses an invalid button press without dispatching", async () => {
    const { sqlite, env } = await seeded();
    const res = await deliver(callbackBody("T|posted:ps5-1", 11, 701), env);
    assert.equal(res.status, 200);
    assert.equal(sqlite.prepare("SELECT COUNT(*) AS n FROM deal_transitions").get().n, 0);
    assert.ok(!calls.some((c) => c.url.includes("/dispatches")), "nothing may be dispatched");
    assert.ok(calls.some((c) => c.url.includes("answerCallbackQuery")));
  });

  test("records one transition per press and suppresses the repeated press", async () => {
    const { sqlite, env } = await seeded();
    // Move to taken through the same shared rule set the dashboard uses.
    await app.request("/dashboard/deals/ps5-1/status", {
      method: "POST", headers: JSON_HEADERS, body: JSON.stringify({ to_state: "taken" }),
    }, env);
    const dispatchCount = () => calls.filter((c) => c.url.includes("/dispatches")).length;
    const before = dispatchCount();

    assert.equal((await deliver(callbackBody("T|contacted:ps5-1", 12, 702), env)).status, 200);
    assert.equal(dispatchCount(), before + 1);
    assert.equal(sqlite.prepare("SELECT COUNT(*) AS n FROM deal_transitions WHERE source = 'telegram'").get().n, 1);

    // A second physical press is a new Telegram callback id but the same intent.
    assert.equal((await deliver(callbackBody("T|contacted:ps5-1", 12, 703), env)).status, 200);
    assert.equal(dispatchCount(), before + 1, "a repeated press must not dispatch again");
    assert.equal(sqlite.prepare("SELECT COUNT(*) AS n FROM deal_transitions").get().n, 2);
    const reply = calls.filter((c) => c.url.includes("answerCallbackQuery")).pop();
    assert.match(String(reply.body), /Already contacted/);
  });

  test("does not accept a state change from an unknown deal", async () => {
    const { sqlite, env } = await seeded();
    assert.equal((await deliver(callbackBody("T|take:missing-deal", 13, 704), env)).status, 200);
    assert.equal(sqlite.prepare("SELECT COUNT(*) AS n FROM deal_transitions").get().n, 0);
    assert.ok(!calls.some((c) => c.url.includes("/dispatches")));
  });
});
