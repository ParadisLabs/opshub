/**
 * OSINT View: layer states, provider normalisation and honest failures.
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

  test("fires and vessels are available through keyless public providers", () => {
    const meta = layerMeta({});
    assert.equal(meta.find((l) => l.id === "fires").configured, true);
    assert.match(meta.find((l) => l.id === "fires").provider, /EONET/);
    assert.equal(meta.find((l) => l.id === "vessels").configured, true);
    assert.match(meta.find((l) => l.id === "vessels").provider, /Digitraffic/);
    assert.equal(meta.find((l) => l.id === "quakes").configured, true);
  });

  test("fires read NASA EONET without a key and name the provider", async () => {
    globalThis.fetch = respond({ events: [{
      id: "EONET_1", title: "Test wildfire", link: "https://eonet.gsfc.nasa.gov/1",
      sources: [{ url: "https://example.org/incident" }],
      geometry: [{ type: "Point", date: "2026-12-10T00:00:00Z", coordinates: [-114.5, 32.8], magnitudeValue: 500, magnitudeUnit: "acres" }],
    }] });
    const layer = await loadLayer("fires", { env: {} });
    assert.equal(layer.state, "live");
    assert.equal(layer.provider, "NASA EONET");
    assert.equal(layer.count, 1);
    assert.equal(layer.items[0].lat, 32.8);
  });

  test("vessels read Digitraffic AIS positions", async () => {
    globalThis.fetch = respond({ dataUpdatedTime: "2026-12-10T00:00:00Z", features: [{
      mmsi: 304111000,
      geometry: { type: "Point", coordinates: [20.1, 58.0] },
      properties: { sog: 9.5, heading: 220, navStat: 0, timestampExternal: 1797350000000 },
    }] });
    const layer = await loadLayer("vessels");
    assert.equal(layer.state, "live");
    assert.equal(layer.count, 1);
    assert.equal(layer.items[0].label, "Vessel 304111000");
    assert.equal(layer.items[0].observed_at, 1797350000);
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

  test("flights keep only aircraft with a real position", async () => {
    globalThis.fetch = respond({
      now: 1_800_000_000_000,
      aircraft: [
        { hex: "abc123", flight: "TEST1 ", lat: 35.1, lon: 25.5, alt_baro: 30000, gs: 210, track: 90 },
        { hex: "def456", flight: "NOPOS ", lat: null, lon: null, alt_baro: 10000 },
      ],
    });
    const layer = await loadLayer("flights", { bounds: { south: 30, west: 20, north: 41, east: 31 } });
    assert.equal(layer.state, "live");
    assert.equal(layer.count, 1);
    assert.equal(layer.items[0].label, "TEST1");
    assert.equal(layer.items[0].altitude_m, 9144);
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
    assert.match(layer.items[0].url, /n2yo\.com\/\?s=25544/);
    assert.equal(layer.items[0].provider, "CelesTrak");
  });

  test("satellites fall back to the live ISS position when CelesTrak fails", async () => {
    globalThis.fetch = async (url) => {
      if (String(url).includes("wheretheiss.at")) {
        return {
          ok: true, status: 200,
          json: async () => ({ name: "iss", id: 25544, latitude: 12.34, longitude: 56.78, altitude: 420.5, velocity: 27580.2, timestamp: 1_800_000_000 }),
          text: async () => "",
        };
      }
      return { ok: false, status: 503, json: async () => ({}), text: async () => "" };
    };
    const layer = await loadLayer("satellites");
    assert.equal(layer.state, "live");
    assert.match(layer.provider, /wheretheiss\.at/);
    assert.equal(layer.count, 1);
    assert.equal(layer.items[0].lat, 12.34);
    assert.equal(layer.items[0].lon, 56.78);
    assert.equal(layer.items[0].altitude_km, 420.5);
    assert.equal(layer.items[0].velocity_ms, 7661.2);
    assert.match(layer.items[0].url, /n2yo\.com/);
    assert.match(layer.note, /Only the ISS is shown/);
  });

  test("flights use adsb.fi first when it answers", async () => {
    globalThis.fetch = async (url) => {
      if (String(url).includes("adsb.fi")) {
        return {
          ok: true, status: 200,
          json: async () => ({ now: 1_800_000_000_000, aircraft: [{ hex: "4ca456", flight: "AEE2 ", lat: 36.2, lon: 24.1, alt_baro: 30000, gs: 400, track: 180 }] }),
          text: async () => "",
        };
      }
      return { ok: false, status: 429, json: async () => ({}), text: async () => "" };
    };
    const layer = await loadLayer("flights", { bounds: { south: 30, west: 20, north: 40, east: 30 } });
    assert.equal(layer.state, "live");
    assert.equal(layer.provider, "adsb.fi");
    assert.equal(layer.count, 1);
    assert.equal(layer.items[0].label, "AEE2");
    assert.equal(layer.items[0].altitude_m, 9144);
    assert.equal(layer.items[0].observed_at, 1_800_000_000);
  });

  test("flights fall back to adsb.lol when adsb.fi fails", async () => {
    globalThis.fetch = async (url) => {
      if (String(url).includes("adsb.fi")) return { ok: false, status: 503, json: async () => ({}), text: async () => "" };
      return {
        ok: true, status: 200,
        json: async () => ({ now: 1_800_000_000_000, ac: [{ hex: "4ca123", flight: "RYR1 ", lat: 35.2, lon: 25.1, alt_baro: 32000, gs: 430, track: 275 }] }),
        text: async () => "",
      };
    };
    const layer = await loadLayer("flights", { bounds: { south: 30, west: 20, north: 40, east: 30 } });
    assert.equal(layer.state, "live");
    assert.equal(layer.provider, "adsb.lol");
    assert.equal(layer.count, 1);
    assert.equal(layer.items[0].label, "RYR1");
    assert.equal(layer.items[0].altitude_m, 9754);
    assert.equal(layer.items[0].observed_at, 1_800_000_000);
  });

  test("flights retry adsb.lol once after a 429 and then use it", async () => {
    let calls = 0;
    globalThis.fetch = async (url) => {
      if (String(url).includes("adsb.fi")) return { ok: false, status: 403, json: async () => ({}), text: async () => "" };
      if (String(url).includes("adsb.lol")) {
        calls++;
        if (calls === 1) return { ok: false, status: 429, json: async () => ({}), text: async () => "" };
        return {
          ok: true, status: 200,
          json: async () => ({ now: 1_800_000_000_000, ac: [{ hex: "4ca777", flight: "RETRY1 ", lat: 35.4, lon: 25.4, alt_baro: 31000, gs: 420, track: 10 }] }),
          text: async () => "",
        };
      }
      return { ok: false, status: 429, json: async () => ({}), text: async () => "" };
    };
    const layer = await loadLayer("flights", { bounds: { south: 30, west: 20, north: 40, east: 31 } });
    assert.equal(layer.state, "live");
    assert.equal(layer.provider, "adsb.lol");
    assert.equal(layer.count, 1);
    assert.equal(calls, 2);
  });

  test("flights fall back to AvioADSB when adsb.fi and adsb.lol fail", async () => {
    globalThis.fetch = async (url) => {
      if (String(url).includes("avioadsb.org/v1/point/")) {
        return {
          ok: true, status: 200,
          json: async () => ({ now: 1_800_000_000_000, ac: [{ hex: "4ca999", flight: "AVI1 ", lat: 35.5, lon: 25.5, alt_baro: 30000, gs: 410, track: 90 }] }),
          text: async () => "",
        };
      }
      return { ok: false, status: 503, json: async () => ({}), text: async () => "" };
    };
    const layer = await loadLayer("flights", { bounds: { south: 30, west: 20, north: 40, east: 30 } });
    assert.equal(layer.state, "live");
    assert.equal(layer.provider, "AvioADSB");
    assert.equal(layer.count, 1);
    assert.equal(layer.items[0].label, "AVI1");
    assert.equal(layer.items[0].altitude_m, 9144);
  });

  test("every aircraft provider failing is unavailable, not empty", async () => {
    globalThis.fetch = async () => ({ ok: false, status: 503, json: async () => ({}), text: async () => "" });
    const layer = await loadLayer("flights", { bounds: { south: 30, west: 20, north: 40, east: 30 } });
    assert.equal(layer.state, "unavailable");
    assert.equal(layer.error, "aircraft_providers_failed");
    assert.match(layer.note, /adsb\.fi/);
  });

  test("flights report empty when a provider answers with no aircraft", async () => {
    globalThis.fetch = async (url) => {
      if (String(url).includes("adsb.fi")) return { ok: true, status: 200, json: async () => ({ now: 1_800_000_000_000, aircraft: [] }), text: async () => "" };
      return { ok: false, status: 429, json: async () => ({}), text: async () => "" };
    };
    const layer = await loadLayer("flights", { bounds: { south: 30, west: 20, north: 40, east: 32 } });
    assert.equal(layer.state, "empty");
    assert.equal(layer.ok, true);
    assert.equal(layer.count, 0);
    assert.match(layer.note, /no aircraft/i);
  });

  test("a configured FIRMS key reads the VIIRS CSV and keeps detection fields", async () => {
    const csv = [
      "country_id,latitude,longitude,bright_ti4,scan,track,acq_date,acq_time,satellite,instrument,confidence,version,frp,daynight",
      "GR,38.123,23.456,331.2,0.4,0.4,2026-12-10,1342,N,VIIRS,n,2.0NRT,12.5,D",
    ].join("\n");
    globalThis.fetch = async () => ({ ok: true, status: 200, json: async () => ({}), text: async () => csv });
    const layer = await loadLayer("fires", { env: { FIRMS_MAP_KEY: "test-key" } });
    assert.equal(layer.state, "live");
    assert.equal(layer.count, 1);
    assert.equal(layer.items[0].lat, 38.123);
    assert.equal(layer.items[0].confidence, "n");
    assert.equal(layer.items[0].frp, 12.5);
    assert.match(layer.note, /thermal anomaly/);
  });

  test("a rejected FIRMS key falls back to NASA EONET and says why", async () => {
    globalThis.fetch = async () => ({ ok: true, status: 200, json: async () => ({ events: [] }), text: async () => "Invalid MAP_KEY" });
    const layer = await loadLayer("fires", { env: { FIRMS_MAP_KEY: "bad" } });
    assert.equal(layer.provider, "NASA EONET");
    assert.equal(layer.state, "empty");
    assert.match(layer.note, /FIRMS rejected the key/);
  });

  test("fires and vessels use keyless providers instead of reporting not configured", async () => {
    const fires = await loadLayer("fires", { env: {} });
    assert.notEqual(fires.state, "not_configured");
    assert.equal(fires.provider, "NASA EONET");
    const vessels = await loadLayer("vessels", { env: {} });
    assert.notEqual(vessels.state, "not_configured");
    assert.match(vessels.provider, /Digitraffic/);
  });
});
