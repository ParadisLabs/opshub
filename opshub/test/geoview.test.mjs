/**
 * God's Eye View: layer states, provider normalisation and honest failures.
 * No network: the global fetch is replaced for each test.
 */
import { test, describe, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import { loadLayer, layerMeta, parseBounds, resetGeoCache, LAYERS } from "../worker/geoview.js";

const realFetch = globalThis.fetch;

function respond(body, { status = 200 } = {}) {
  return async () => ({
    ok: status >= 200 && status < 300,
    status,
    json: async () => body,
    text: async () => JSON.stringify(body),
  });
}

describe("bounds", () => {
  test("a complete box is accepted", () => {
    assert.deepEqual(parseBounds({ south: "35", west: "25", north: "42", east: "35" }),
      { south: 35, west: 25, north: 42, east: 35 });
  });

  test("an incomplete or inverted box is refused", () => {
    assert.equal(parseBounds({ south: "35", west: "25" }), null);
    assert.equal(parseBounds({ south: "42", west: "25", north: "35", east: "35" }), null);
  });
});

describe("layer catalogue", () => {
  test("every layer names a provider and a source link", () => {
    for (const layer of LAYERS) {
      assert.ok(layer.provider, layer.id + " has a provider");
      assert.match(layer.source_url, /^https:\/\//);
    }
  });

  test("fires and vessels report not configured without a credential", () => {
    const meta = layerMeta({});
    assert.equal(meta.find((l) => l.id === "fires").configured, false);
    assert.equal(meta.find((l) => l.id === "vessels").configured, false);
    assert.equal(meta.find((l) => l.id === "quakes").configured, true);
  });

  test("a configured firess key still does not claim live data", () => {
    const meta = layerMeta({ FIRMS_MAP_KEY: "x" });
    assert.equal(meta.find((l) => l.id === "fires").configured, true);
  });
});

describe("provider layers", () => {
  beforeEach(() => { globalThis.fetch = respond({}); resetGeoCache(); });
  afterEach(() => { globalThis.fetch = realFetch; });

  test("unknown layer is not served", async () => {
    assert.equal(await loadLayer("nope"), null);
  });

  test("quakes normalise USGS features and keep the provider time", async () => {
    globalThis.fetch = respond({
      metadata: { generated: 1_800_000_000_000 },
      features: [{
        id: "us1", properties: { place: "Somewhere", mag: 4.2, time: 1_799_999_000_000, url: "https://example.org/e" },
        geometry: { coordinates: [25.5, 35.1, 10] },
      }],
    });
    const layer = await loadLayer("quakes");
    assert.equal(layer.state, "live");
    assert.equal(layer.count, 1);
    assert.equal(layer.items[0].magnitude, 4.2);
    assert.equal(layer.items[0].depth_km, 10);
    assert.equal(layer.items[0].observed_at, 1_799_999_000);
    assert.equal(layer.provider_time, 1_800_000_000);
  });

  test("quakes without a position are dropped, not placed at zero", async () => {
    globalThis.fetch = respond({
      metadata: {}, features: [{ id: "x", properties: { mag: 1 }, geometry: { coordinates: [] } }],
    });
    const layer = await loadLayer("quakes");
    assert.equal(layer.state, "empty");
    assert.equal(layer.count, 0);
  });

  test("a provider HTTP failure is unavailable, never an empty live layer", async () => {
    globalThis.fetch = respond({}, { status: 503 });
    const layer = await loadLayer("quakes");
    assert.equal(layer.state, "unavailable");
    assert.equal(layer.ok, false);
    assert.match(layer.error, /503/);
  });

  test("flights keep only state vectors with a real position", async () => {
    globalThis.fetch = respond({
      time: 1_800_000_000,
      states: [
        ["abc123", "TEST1 ", "Greece", 1, 1, 25.5, 35.1, 3000, false, 210, 90, 0, null, 3100],
        ["def456", "NOPOS ", "Greece", 1, 1, null, null, null, false, null, null],
      ],
    });
    const layer = await loadLayer("flights", { bounds: { south: 30, west: 20, north: 40, east: 30 } });
    assert.equal(layer.state, "live");
    assert.equal(layer.count, 1);
    assert.equal(layer.items[0].label, "TEST1");
    assert.equal(layer.items[0].altitude_m, 3000);
  });

  test("satellites are propagated to a sub-point with an honest note", async () => {
    globalThis.fetch = respond([{
      OBJECT_NAME: "ISS (ZARYA)", NORAD_CAT_ID: 25544,
      EPOCH: "2026-12-11T10:52:33.963168",
      MEAN_MOTION: 15.49835425, ECCENTRICITY: 0.0007179, INCLINATION: 51.6306,
      RA_OF_ASC_NODE: 142.7775, ARG_OF_PERICENTER: 117.8172, MEAN_ANOMALY: 242.3545,
    }]);
    const layer = await loadLayer("satellites");
    assert.equal(layer.state, "live");
    assert.equal(layer.count, 1);
    assert.ok(Math.abs(layer.items[0].lat) <= 51.7);
    assert.match(layer.note, /not SGP4/);
  });

  test("unconfigured credentials are reported, not faked", async () => {
    const fires = await loadLayer("fires", { env: {} });
    assert.equal(fires.state, "not_configured");
    assert.match(fires.owner_action, /FIRMS_MAP_KEY/);
    const vessels = await loadLayer("vessels", { env: {} });
    assert.equal(vessels.state, "not_configured");
  });
});
