/** The studio launchpad's stored-episode render path (Deep History only). */
import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";

import app from "../worker/index.js";

const AUTH = "Basic b3BlcmF0b3I6ZGFzaGJvYXJkLXRlc3QtcGFzc3dvcmQ=";
const HEADERS = { authorization: AUTH, "content-type": "application/json" };
const SLUG = "ep001-a-day-in-the-life-of-a-roman-legionary";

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

function env() {
  return {
    DB: d1(new DatabaseSync(":memory:")),
    DASHBOARD_PASSWORD: "dashboard-test-password",
    HUB_GITHUB_TOKEN: "test-github-token",
  };
}

async function dispatch(body) {
  const previous = globalThis.fetch;
  let seen = null;
  globalThis.fetch = async (url, options) => {
    seen = { url: String(url), body: JSON.parse(options.body) };
    return new Response(null, { status: 204 });
  };
  try {
    const response = await app.request("/dashboard/produce", {
      method: "POST", headers: HEADERS, body: JSON.stringify(body),
    }, env());
    const data = await response.json();
    return { status: response.status, data, dispatch: seen };
  } finally {
    globalThis.fetch = previous;
  }
}

describe("studio stored-episode render", () => {
  test("queues a stored Deep History episode without a synthetic flag", async () => {
    const { status, data, dispatch: sent } = await dispatch({
      studio: "deep-history", episode: SLUG, render_stored: true,
    });
    assert.equal(status, 202);
    assert.equal(data.ok, true);
    assert.equal(data.workflow_event, "opshub.render_stored");
    assert.equal(sent.body.event_type, "opshub.render_stored");
    assert.equal(sent.body.client_payload.episode, SLUG);
    assert.equal(sent.body.client_payload.synthetic, false);
    assert.equal(sent.body.client_payload.publishing_enabled, false);
    assert.equal(sent.body.client_payload.meta.production_mode, "stored_render");
  });

  test("refuses a stored render for another studio", async () => {
    const { status, dispatch: sent } = await dispatch({
      studio: "trendscope", topic: "x", episode: SLUG, render_stored: true,
    });
    assert.equal(status, 400);
    assert.equal(sent, null);
  });

  test("refuses a missing or unsafe episode slug", async () => {
    for (const episode of ["", "EP001", "ep1", "../../etc/passwd", "ep001-../x"]) {
      const { status, dispatch: sent } = await dispatch({
        studio: "deep-history", episode, render_stored: true,
      });
      assert.equal(status, 400, "slug accepted: " + episode);
      assert.equal(sent, null);
    }
  });

  test("the plain synthetic launch still sends a synthetic event", async () => {
    const { status, dispatch: sent } = await dispatch({
      studio: "deep-history", topic: "Synthetic history QA",
    });
    assert.equal(status, 202);
    assert.equal(sent.body.event_type, "opshub.synthetic_smoke");
    assert.equal(sent.body.client_payload.synthetic, true);
  });

  test("the launchpad exposes the stored render control", async () => {
    const response = await app.request("/dashboard", { headers: { authorization: AUTH } }, env());
    const html = await response.text();
    for (const marker of ["studio-episode", "studio-render", "launchStored("]) {
      assert.ok(html.includes(marker), "missing marker: " + marker);
    }
  });
});
