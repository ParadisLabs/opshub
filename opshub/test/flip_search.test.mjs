/**
 * Business Flip discovery: an operator search is explicit, attributed and
 * honest, and an imported listing is stored with its source and no price claim.
 *
 * Everything runs against the real worker with an in-memory D1 adapter. The
 * GitHub dispatch is mocked; no marketplace, Telegram or GitHub request leaves
 * this process.
 */
import { test, describe, afterEach } from "node:test";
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

async function env(extra = {}) {
  const sqlite = new DatabaseSync(":memory:");
  const built = { DB: d1(sqlite), DASHBOARD_PASSWORD: "dashboard-test-password", ...extra };
  // Create the tables through the worker itself.
  await app.request("/dashboard/data", { headers: AUTH }, built);
  return { sqlite, env: built };
}

const originalFetch = globalThis.fetch;
afterEach(() => { globalThis.fetch = originalFetch; });

describe("Business Flip discovery", () => {
  test("validates the request before any dispatch", async () => {
    const { env: e } = await env({ APIFY_TOKEN: "apify-test", HUB_GITHUB_TOKEN: "gh" });
    const res = await app.request("/dashboard/deals/search", {
      method: "POST", headers: JSON_HEADERS, body: JSON.stringify({ city: "Miami" }),
    }, e);
    assert.equal(res.status, 400);
    const body = await res.json();
    assert.match(body.error, /keyword/i);
  });

  test("without an Apify credential nothing is searched and the UI is told why", async () => {
    const { env: e } = await env({ HUB_GITHUB_TOKEN: "gh" });
    const res = await app.request("/dashboard/deals/search", {
      method: "POST", headers: JSON_HEADERS,
      body: JSON.stringify({ query: "playstation 5", city: "Miami", max_price: 450 }),
    }, e);
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.equal(body.searched, false);
    assert.equal(body.provider_called, false);
    assert.match(body.error, /APIFY_TOKEN/);
    assert.equal(body.search.status, "blocked");

    const discovery = await (await app.request("/dashboard/deals/discovery", { headers: AUTH }, e)).json();
    assert.equal(discovery.searched, false);
    assert.equal(discovery.searches.length, 1);
    assert.equal(discovery.searches[0].provider, "apify-facebook-marketplace");
    assert.equal(discovery.searches[0].provider_called, false);
  });

  test("a manual search dispatches once and claims no result before the engine answers", async () => {
    const { env: e } = await env({ APIFY_TOKEN: "apify-test", HUB_GITHUB_TOKEN: "gh" });
    const calls = [];
    globalThis.fetch = async (url, init) => {
      calls.push({ url: String(url), body: JSON.parse(init.body) });
      return new Response("", { status: 200 });
    };
    const res = await app.request("/dashboard/deals/search", {
      method: "POST", headers: JSON_HEADERS,
      body: JSON.stringify({
        query: "macbook air m1", city: "Miami", category: "electronics",
        min_price: 150, max_price: 350, results_cap: 6,
      }),
    }, e);
    assert.equal(res.status, 202);
    const body = await res.json();
    assert.equal(body.dispatched, true);
    assert.equal(body.searched, false);
    assert.equal(body.provider_called, false);
    assert.equal(calls.length, 1);
    assert.match(calls[0].url, /business-flip-\/dispatches$/);
    assert.equal(calls[0].body.event_type, "opshub.flip");
    // A wide payload is folded into `meta`; the engine flattens it back.
    const payload = { ...(calls[0].body.client_payload.meta || {}), ...calls[0].body.client_payload };
    assert.equal(payload.action, "search");
    assert.equal(payload.query, "macbook air m1");
    assert.equal(payload.city, "miami");
    assert.equal(payload.results_cap, 6);
    assert.equal(payload.search_id, body.search_id);

    const discovery = await (await app.request("/dashboard/deals/discovery", { headers: AUTH }, e)).json();
    assert.equal(discovery.searches[0].status, "dispatched");
    assert.equal(discovery.searches[0].provider_called, false);
  });

  test("a failed dispatch is reported as failed, not as an empty search", async () => {
    const { env: e } = await env({ APIFY_TOKEN: "apify-test", HUB_GITHUB_TOKEN: "gh" });
    globalThis.fetch = async () => new Response("nope", { status: 500 });
    const res = await app.request("/dashboard/deals/search", {
      method: "POST", headers: JSON_HEADERS,
      body: JSON.stringify({ query: "xbox series x", city: "Miami" }),
    }, e);
    assert.equal(res.status, 502);
    const body = await res.json();
    assert.equal(body.searched, false);
    assert.match(body.error, /dispatch failed/i);
    const discovery = await (await app.request("/dashboard/deals/discovery", { headers: AUTH }, e)).json();
    assert.equal(discovery.searches[0].status, "dispatch_failed");
    assert.equal(discovery.searches[0].provider_called, false);
    assert.equal(discovery.searches[0].retryable, true);
  });

  test("the Marketplace session opens a real URL and calls no provider", async () => {
    const { env: e } = await env({ HUB_GITHUB_TOKEN: "gh" });
    let githubCalls = 0;
    globalThis.fetch = async () => { githubCalls += 1; return new Response("", { status: 200 }); };
    const res = await app.request("/dashboard/deals/search", {
      method: "POST", headers: JSON_HEADERS,
      body: JSON.stringify({ provider: "facebook-marketplace-session", query: "standing desk", city: "Miami" }),
    }, e);
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.equal(body.searched, false);
    assert.equal(body.provider_called, false);
    assert.equal(githubCalls, 0);
    assert.equal(body.url, "https://www.facebook.com/marketplace/miami/search?query=standing%20desk");
    assert.ok(body.limitations.some((line) => /express written permission/i.test(line)));
  });

  test("an imported listing is stored with its source and stays unpriced", async () => {
    const { env: e } = await env();
    const res = await app.request("/dashboard/deals/import", {
      method: "POST", headers: JSON_HEADERS,
      body: JSON.stringify({
        title: "PlayStation 5 Slim with two controllers", price: 320, currency: "USD",
        url: "https://www.facebook.com/marketplace/item/1234567890", city: "Miami",
        provider: "facebook-marketplace-session",
      }),
    }, e);
    assert.equal(res.status, 201);
    const body = await res.json();
    assert.equal(body.deal_id, "1234567890");

    const deals = await (await app.request("/dashboard/deals?state=active", { headers: AUTH }, e)).json();
    const deal = deals.deals.find((d) => d.deal_id === "1234567890");
    assert.ok(deal, "the imported listing appears in saved deals");
    assert.equal(deal.asking, 320);
    assert.equal(deal.provider, "facebook-marketplace-session");
    assert.equal(deal.origin, "operator_import");
    assert.equal(deal.usable_comps, 0);
    assert.equal(deal.max_offer, null);
    assert.ok(deal.evidence_flags.includes("no_sold_evidence"));

    // Re-importing the same URL does not duplicate the listing event.
    const again = await app.request("/dashboard/deals/import", {
      method: "POST", headers: JSON_HEADERS,
      body: JSON.stringify({
        title: "PlayStation 5 Slim with two controllers", price: 320,
        url: "https://www.facebook.com/marketplace/item/1234567890",
      }),
    }, e);
    assert.equal(again.status, 200);
    assert.equal((await again.json()).duplicate, true);
  });

  test("an import rejects a foreign URL, a bad price and a non-USD listing", async () => {
    const { env: e } = await env();
    const bad = [
      { title: "PS5", price: 300, url: "https://example.com/item/1" },
      { title: "PS5", price: -5, url: "https://www.facebook.com/marketplace/item/2" },
      { title: "PS5", price: 300, currency: "EUR", url: "https://www.facebook.com/marketplace/item/3" },
      { title: "", price: 300, url: "https://www.facebook.com/marketplace/item/4" },
    ];
    for (const body of bad) {
      const res = await app.request("/dashboard/deals/import", {
        method: "POST", headers: JSON_HEADERS, body: JSON.stringify(body),
      }, e);
      assert.equal(res.status, 400, JSON.stringify(body));
    }
  });

  test("the discovery endpoint names both providers and never claims a search", async () => {
    const { env: e } = await env();
    const body = await (await app.request("/dashboard/deals/discovery", { headers: AUTH }, e)).json();
    const ids = body.providers.map((p) => p.id);
    assert.deepEqual(ids, ["apify-facebook-marketplace", "facebook-marketplace-session"]);
    assert.equal(body.searched, false);
    assert.equal(body.providers.find((p) => p.id === "apify-facebook-marketplace").enabled, false);
    assert.equal(body.providers.find((p) => p.id === "facebook-marketplace-session").enabled, true);
  });
});
