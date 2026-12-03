/** Weather and clock independence, bounded retries and honest offline states. */
import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";

import {
  NICOSIA,
  WEATHER_TIMEOUT_MS,
  fetchWeather,
  weatherUrl,
  weatherView,
} from "../worker/weather.js";

const AUTH = "Basic b3BlcmF0b3I6ZGFzaGJvYXJkLXRlc3QtcGFzc3dvcmQ=";
const HEADERS = { authorization: AUTH };

function d1(sqlite) {
  return {
    prepare(sql) {
      const stmt = sqlite.prepare(sql);
      const make = (params) => ({
        bind: (...more) => make([...params, ...more]),
        run: async () => {
          const info = stmt.run(...params);
          return { meta: { changes: Number(info.changes), last_row_id: Number(info.lastInsertRowid) } };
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

const { default: app } = await import("../worker/index.js");

function payload(overrides = {}) {
  return {
    current: { temperature_2m: 27.4, weather_code: 1, wind_speed_10m: 12.3 },
    daily: {
      temperature_2m_max: [31, 30, 29],
      temperature_2m_min: [22, 21, 20],
      precipitation_probability_max: [5, 10, 15],
      weather_code: [1, 2, 3],
    },
    ...overrides,
  };
}

async function withFetch(stub, fn) {
  const real = globalThis.fetch;
  globalThis.fetch = stub;
  try {
    return await fn();
  } finally {
    globalThis.fetch = real;
  }
}

function jsonResponse(body, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
}

describe("weather module", () => {
  test("queries Open-Meteo for Nicosia in Europe/Nicosia", () => {
    const url = weatherUrl({});
    assert.match(url, /^https:\/\/api\.open-meteo\.com\/v1\/forecast\?/);
    assert.match(url, /latitude=35\.1856/);
    assert.match(url, /longitude=33\.3823/);
    assert.match(url, /timezone=Europe%2FNicosia/);
    assert.match(url, /forecast_days=3/);
    assert.equal(NICOSIA.tz, "Europe/Nicosia");
  });

  test("normalizes a live observation and never invents fields", async () => {
    const res = await withFetch(
      async () => jsonResponse(payload()),
      () => fetchWeather({}, { now: () => 1000 }),
    );
    assert.equal(res.ok, true);
    assert.equal(res.observation.today.max, 31);
    assert.equal(res.observation.tomorrow.rain, 10);
    assert.equal(res.observation.cur.temperature_2m, 27.4);
  });

  test("times out with a bounded retry instead of hanging", async () => {
    let calls = 0;
    const res = await withFetch(
      async () => { calls++; throw new TypeError("network down"); },
      () => fetchWeather({}, { timeoutMs: 25, retries: 1 }),
    );
    assert.equal(res.ok, false);
    assert.equal(res.retryable, true);
    assert.equal(calls, 2, "one retry is attempted");
    assert.match(res.reason, /unreachable/);
  });

  test("retries a 5xx once and reports a 4xx immediately", async () => {
    let calls = 0;
    const okThen = await withFetch(
      async () => { calls++; return calls === 1 ? jsonResponse({}, 503) : jsonResponse(payload()); },
      () => fetchWeather({}, { retries: 1 }),
    );
    assert.equal(okThen.ok, true);
    assert.equal(calls, 2);

    calls = 0;
    const denied = await withFetch(
      async () => { calls++; return jsonResponse({}, 400); },
      () => fetchWeather({}, { retries: 1 }),
    );
    assert.equal(denied.ok, false);
    assert.equal(calls, 1, "a 4xx is not retried");
    assert.match(denied.reason, /HTTP 400/);
  });

  test("invalid JSON and incomplete payloads are reported, not thrown", async () => {
    const bad = await withFetch(
      async () => new Response("not json", { status: 200 }),
      () => fetchWeather({}),
    );
    assert.equal(bad.ok, false);
    assert.match(bad.reason, /invalid JSON|incomplete/);

    const sparse = await withFetch(
      async () => jsonResponse({ current: {} }),
      () => fetchWeather({}),
    );
    assert.equal(sparse.ok, false);
    assert.match(sparse.reason, /incomplete/);
  });

  test("a cache fallback is labelled cached with its age and the failure reason", () => {
    const view = weatherView({
      result: { ok: false, reason: "open-meteo timed out after 4000ms" },
      cached: { observation: { t: 900, place: "Nicosia", today: { max: 1, min: 0 } }, cached_at: 900 },
      now: 1500,
    });
    assert.equal(view.state, "cached");
    assert.equal(view.available, true);
    assert.equal(view.age_s, 600);
    assert.match(view.reason, /timed out/);

    const down = weatherView({ result: { ok: false, reason: "unreachable" }, cached: null, now: 1 });
    assert.equal(down.state, "unavailable");
    assert.equal(down.available, false);
    assert.equal(down.observation, null);
  });

  test("default timeout stays bounded", () => {
    assert.ok(WEATHER_TIMEOUT_MS <= 5000);
  });
});

describe("weather route (independent of telemetry)", () => {
  test("requires the dashboard credential", async () => {
    const env = { DB: d1(new DatabaseSync(":memory:")), DASHBOARD_PASSWORD: "dashboard-test-password" };
    const res = await app.request("/dashboard/weather", {}, env);
    assert.equal(res.status, 401);
  });

  test("serves Nicosia weather with no GitHub or job telemetry configured", async () => {
    const env = { DB: d1(new DatabaseSync(":memory:")), DASHBOARD_PASSWORD: "dashboard-test-password" };
    const res = await withFetch(
      async () => jsonResponse(payload()),
      () => app.request("/dashboard/weather", { headers: HEADERS }, env),
    );
    assert.equal(res.status, 200);
    const data = await res.json();
    assert.equal(data.weather.state, "live");
    assert.equal(data.weather.observation.today.max, 31);
    assert.equal(data.location.timezone, "Europe/Nicosia");
    assert.equal(data.clock.independent, true);
    assert.equal(data.clock.timezone, "Europe/Nicosia");
  });

  test("reports an offline state with a reason instead of failing the request", async () => {
    const env = { DB: d1(new DatabaseSync(":memory:")), DASHBOARD_PASSWORD: "dashboard-test-password" };
    const res = await withFetch(
      async () => { throw new TypeError("blocked"); },
      () => app.request("/dashboard/weather", { headers: HEADERS }, env),
    );
    assert.equal(res.status, 200);
    const data = await res.json();
    assert.equal(data.weather.state, "unavailable");
    assert.equal(data.weather.available, false);
    assert.match(data.weather.reason, /unreachable/);
    assert.equal(data.clock.independent, true, "the clock payload never depends on weather success");
  });

  test("falls back to the stored observation with a cached label", async () => {
    const sqlite = new DatabaseSync(":memory:");
    const env = { DB: d1(sqlite), DASHBOARD_PASSWORD: "dashboard-test-password" };
    const live = await withFetch(
      async () => jsonResponse(payload()),
      () => app.request("/dashboard/weather", { headers: HEADERS }, env),
    );
    assert.equal(live.status, 200);

    const row = sqlite.prepare("SELECT v FROM kv WHERE k = 'weather'").get();
    const stored = JSON.parse(row.v);
    stored.t = Math.floor(Date.now() / 1000) - 7 * 60 * 60;
    sqlite.prepare("UPDATE kv SET v = ? WHERE k = 'weather'").run(JSON.stringify(stored));

    const res = await withFetch(
      async () => { throw new TypeError("blocked"); },
      () => app.request("/dashboard/weather", { headers: HEADERS }, env),
    );
    const data = await res.json();
    assert.equal(data.weather.state, "cached");
    assert.equal(data.weather.available, true);
    assert.ok(data.weather.age_s >= 7 * 60 * 60 - 5);
    assert.match(data.weather.reason, /unreachable/);
  });
});

describe("dashboard snapshot budget and clock independence", () => {
  test("the snapshot answers while GitHub is slow and marks engines degraded", async () => {
    const env = {
      DB: d1(new DatabaseSync(":memory:")),
      DASHBOARD_PASSWORD: "dashboard-test-password",
      HUB_GITHUB_TOKEN: "test-token",
      GITHUB_OWNER: "ParadisLabs",
      ENGINE_BUDGET_MS: "1000",
    };
    const hanging = () => new Promise(() => {});
    const started = Date.now();
    const res = await withFetch(hanging, () => app.request("/dashboard/data", { headers: HEADERS }, env));
    const elapsed = Date.now() - started;
    assert.equal(res.status, 200);
    const data = await res.json();
    assert.equal(data.engines_degraded, true);
    assert.equal(data.engines_source, "unknown");
    assert.ok(elapsed < 3000, `snapshot should answer within the budget, took ${elapsed}ms`);
  });

  test("a GitHub failure does not 500 the snapshot", async () => {
    const env = {
      DB: d1(new DatabaseSync(":memory:")),
      DASHBOARD_PASSWORD: "dashboard-test-password",
      HUB_GITHUB_TOKEN: "test-token",
    };
    const res = await withFetch(
      async () => { throw new TypeError("github blocked"); },
      () => app.request("/dashboard/data", { headers: HEADERS }, env),
    );
    assert.equal(res.status, 200);
    const data = await res.json();
    assert.equal(data.engines.length, 6);
    assert.equal(data.engines_degraded, true);
  });

  test("clock and weather code never read the telemetry snapshot", async () => {
    const res = await app.request("/dashboard", { headers: HEADERS }, {
      DB: d1(new DatabaseSync(":memory:")),
      DASHBOARD_PASSWORD: "dashboard-test-password",
    });
    const html = await res.text();
    const clock = html.slice(html.indexOf("function clock(){"), html.indexOf("function weatherCode("));
    assert.ok(clock.length > 100, "clock function should be present");
    assert.ok(!clock.includes("snapshot."), "the clock must not depend on the telemetry snapshot");
    assert.ok(clock.includes("Europe/Nicosia"));
    assert.ok(clock.includes("clock runs without telemetry"));
    const weather = html.slice(html.indexOf("function renderWeather("), html.indexOf("function loadWeather("));
    assert.ok(!weather.includes("snapshot."), "weather rendering must not depend on the snapshot");
    assert.ok(html.includes("function loadWeather()"));
    assert.ok(html.includes('requestJson("/dashboard/weather"'));
    assert.ok(html.includes("clock();load();setInterval(load,30000)"));
  });
});
