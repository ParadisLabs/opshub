/**
 * OSINT View — real public data, one layer per provider.
 *
 * Every layer reports its own state: live, empty (provider answered with no
 * records), unavailable (provider failed), or not_configured (no credential).
 * Nothing is filled in to make the globe look busy, and no record is invented.
 * Each item keeps the provider's own timestamp and the source URL an operator
 * can open to check it.
 *
 * Providers
 *   flights    adsb.fi, adsb.lol, AvioADSB and OpenSky (all keyless, rate limited)
 *   quakes     USGS earthquake feed (no key, 1-minute feed)
 *   satellites CelesTrak GP elements (no key). Positions are a two-body
 *              propagation from the published element set, labelled as an
 *              approximation, not SGP4.
 *   fires      NASA FIRMS VIIRS area CSV (needs FIRMS_MAP_KEY)
 *   vessels    AISStream (needs AISSTREAM_API_KEY; WebSocket feed)
 */

const CACHE_TTL_S = 60;
const SATELLITE_TTL_S = 300;
const cache = new Map();

export const LAYERS = [
  {
    id: "flights",
    label: "Aircraft",
    provider: "adsb.fi, adsb.lol, AvioADSB, then OpenSky",
    source_url: "https://adsb.fi/",
    attribution: "adsb.fi open ADS-B data, adsb.lol community feed, AvioADSB community network and OpenSky Network (anonymous)",
    note: "Live aircraft positions for the requested area from adsb.fi, then adsb.lol, then AvioADSB, then OpenSky. A missing position is left out, not placed on the map.",
  },
  {
    id: "quakes",
    label: "Earthquakes (24 h)",
    provider: "USGS",
    source_url: "https://earthquake.usgs.gov/earthquakes/feed/v1.0/geojson.php",
    attribution: "USGS Earthquake Hazards Program",
    note: "All earthquakes recorded in the last 24 hours. Magnitude and time are the provider's values.",
  },
  {
    id: "satellites",
    label: "Satellites",
    provider: "CelesTrak",
    source_url: "https://celestrak.org/",
    attribution: "CelesTrak GP data (NORAD element sets); each satellite links to n2yo.com for live pass viewing",
    note: "Satellites and stations from CelesTrak elements. Positions come from a two-body propagation of the published elements, not SGP4. Expect a small positional error; this is context, not tracking. Select a satellite for its coordinates, altitude and a live tracking link.",
  },
  {
    id: "fires",
    label: "Wildfires",
    provider: "NASA EONET, then NASA FIRMS",
    source_url: "https://eonet.gsfc.nasa.gov/",
    attribution: "NASA EONET natural events (keyless); NASA FIRMS VIIRS when FIRMS_MAP_KEY is set",
    note: "Open wildfire events from NASA EONET with no key. When FIRMS_MAP_KEY is configured, thermal detections from NASA FIRMS are used.",
  },
  {
    id: "vessels",
    label: "Vessels",
    provider: "Digitraffic AIS (Finland open data)",
    source_url: "https://meri.digitraffic.fi/",
    attribution: "Fintraffic / Digitraffic open AIS data (Finland waters)",
    note: "Keyless public AIS positions from Digitraffic covering Finnish waters. Global coverage needs a WebSocket feed such as AISStream.",
  },
];

export function layerMeta(env = {}) {
  return LAYERS.map((layer) => {
    let configured = true;
    let reason = layer.note;
    // Both layers now have a keyless public source, so they are always
    // selectable. The note names the provider that will actually answer.
    if (layer.id === "fires") {
      configured = true;
      if (!String(env.FIRMS_MAP_KEY || "").trim()) {
        reason = layer.note;
      }
    }
    if (layer.id === "vessels") {
      configured = true;
      reason = layer.note;
    }
    return {
      id: layer.id,
      label: layer.label,
      provider: layer.provider,
      source_url: layer.source_url,
      attribution: layer.attribution,
      note: reason,
      configured,
      selectable: true,
    };
  });
}

const nowSec = () => Math.floor(Date.now() / 1000);

/** Test helper: forget cached provider payloads. */
export function resetGeoCache() {
  cache.clear();
}

function cached(key, ttl, loader) {
  const hit = cache.get(key);
  if (hit && Date.now() / 1000 - hit.at < ttl) {
    return Promise.resolve({ ...hit.value, cached: true });
  }
  return loader().then((value) => {
    cache.set(key, { at: nowSec(), value });
    return { ...value, cached: false };
  });
}

async function getJson(url, timeoutMs = 9000) {
  const res = await fetch(url, {
    headers: { "user-agent": "OpsHub-OSINTView/1 (+https://opshub.landryparadis012.workers.dev)", accept: "application/json" },
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (!res.ok) throw new Error("http_" + res.status);
  return res.json();
}

function emptyLayer(layer, state, extra = {}) {
  return {
    layer: layer.id,
    provider: layer.provider,
    source_url: layer.source_url,
    attribution: layer.attribution,
    state,
    ok: state === "live" || state === "empty",
    items: [],
    count: 0,
    fetched_at: nowSec(),
    ...extra,
  };
}

// ---------------------------------------------------------------- flights
async function flights(bounds) {
  const layer = LAYERS.find((l) => l.id === "flights");
  // Open ADS-B aggregators answer fast per area. Try adsb.fi, then adsb.lol,
  // then the OpenSky anonymous endpoint. A provider that fails never invents
  // aircraft; the next provider is tried.
  const area = bounds || { south: -60, west: -180, north: 80, east: 180 };
  const adsbFi = await adsbFiFallback(area);
  if (adsbFi && adsbFi.ok) return adsbFi;
  const adsbFiError = adsbFi && adsbFi.error ? adsbFi.error : "no_aircraft";
  const adsb = await adsbFallback(area);
  if (adsb && adsb.ok) return adsb;
  const adsbError = adsb && adsb.error ? adsb.error : "no_aircraft";
  const avio = await avioFallback(area);
  if (avio && avio.ok) return avio;
  const avioError = avio && avio.error ? avio.error : "no_aircraft";
  let url = "https://opensky-network.org/api/states/all";
  {
    const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
    url += `?lamin=${clamp(area.south, -90, 90)}&lomin=${clamp(area.west, -180, 180)}` +
      `&lamax=${clamp(area.north, -90, 90)}&lomax=${clamp(area.east, -180, 180)}`;
  }
  let payload;
  try {
    payload = await getJson(url, 9000);
  } catch (e) {
    return emptyLayer(layer, "unavailable", {
      error: "opensky_and_adsblol_failed",
      note: "No aircraft provider answered (adsb.fi: " + String(adsbFiError).slice(0, 40) +
        ", adsb.lol: " + String(adsbError).slice(0, 40) +
        ", AvioADSB: " + String(avioError).slice(0, 40) +
        ", OpenSky: " + String(e.message || e).slice(0, 40) + "). No aircraft is shown.",
    });
  }
  const rows = Array.isArray(payload && payload.states) ? payload.states : [];
  const items = [];
  for (const row of rows) {
    if (!Array.isArray(row) || row.length < 11) continue;
    // OpenSky uses null for an unknown position. Number(null) is 0, which
    // would place an aircraft at the Gulf of Guinea, so null is rejected first.
    if (row[5] == null || row[6] == null) continue;
    const lon = Number(row[5]);
    const lat = Number(row[6]);
    if (!Number.isFinite(lon) || !Number.isFinite(lat)) continue;
    items.push({
      id: String(row[0] || ""),
      label: String(row[1] || "").trim() || String(row[0] || "unknown"),
      lat, lon,
      altitude_m: Number.isFinite(Number(row[7])) ? Number(row[7]) : (Number.isFinite(Number(row[13])) ? Number(row[13]) : null),
      velocity_ms: Number.isFinite(Number(row[9])) ? Number(row[9]) : null,
      heading: Number.isFinite(Number(row[10])) ? Number(row[10]) : null,
      on_ground: row[8] === true,
      country: String(row[2] || ""),
      observed_at: Number(payload && payload.time) || null,
    });
  }
  if (!items.length) {
    return emptyLayer(layer, "empty", { note: "OpenSky returned no aircraft with a position for this area, and adsb.lol returned none." });
  }
  return {
    ...emptyLayer(layer, "live"),
    count: items.length,
    items: items.slice(0, 1500),
    provider_time: Number(payload.time) || null,
    note: "Live state vectors from OpenSky. Coverage depends on their volunteer receivers.",
  };
}

/**
 * adsb.lol is a keyless community ADS-B feed. It is used only when OpenSky
 * fails or returns nothing, and every item still carries its own position and
 * observation time. No position is estimated.
 */
function adsbArea(bounds) {
  const b = bounds || { south: -60, west: -180, north: 80, east: 180 };
  const lat = (b.south + b.north) / 2;
  const lon = (b.west + b.east) / 2;
  const span = Math.max(b.north - b.south, b.east - b.west);
  const radius = Math.max(50, Math.min(250, Math.round(span * 60)));
  return { lat, lon, radius };
}

function adsbItems(rows, now) {
  const items = [];
  for (const row of rows) {
    const plat = Number(row.lat);
    const plon = Number(row.lon);
    if (!Number.isFinite(plat) || !Number.isFinite(plon)) continue;
    items.push({
      id: String(row.hex || ""),
      label: String(row.flight || row.r || row.hex || "unknown").trim(),
      lat: plat, lon: plon,
      altitude_m: Number.isFinite(Number(row.alt_baro)) ? Math.round(Number(row.alt_baro) * 0.3048) : null,
      velocity_ms: Number.isFinite(Number(row.gs)) ? Number((Number(row.gs) * 0.514444).toFixed(1)) : null,
      heading: Number.isFinite(Number(row.track)) ? Number(row.track) : null,
      on_ground: row.alt_baro === "ground",
      country: "",
      observed_at: Number(now) ? Math.floor(Number(now) / 1000) : null,
    });
  }
  return items;
}

async function adsbProvider(payload, layer, provider, sourceUrl, attribution, note, errPrefix) {
  const rows = Array.isArray(payload && payload.ac) ? payload.ac : [];
  const items = adsbItems(rows, payload && payload.now);
  if (!items.length) return null;
  return {
    ...emptyLayer(layer, "live"),
    count: items.length,
    items: items.slice(0, 1500),
    provider,
    source_url: sourceUrl,
    attribution,
    provider_time: Number(payload && payload.now) ? Math.floor(Number(payload.now) / 1000) : null,
    note,
  };
}

async function adsbFiFallback(bounds) {
  const layer = LAYERS.find((l) => l.id === "flights");
  const { lat, lon, radius } = adsbArea(bounds);
  let payload;
  try {
    payload = await getJson(`https://opendata.adsb.fi/api/v2/lat/${lat.toFixed(3)}/lon/${lon.toFixed(3)}/dist/${radius}`, 12000);
  } catch (e) {
    return { ...emptyLayer(layer, "unavailable", {}), ok: false, error: "adsbfi_" + String(e.message || e).slice(0, 80) };
  }
  const rows = Array.isArray(payload && payload.aircraft) ? payload.aircraft : [];
  const items = adsbItems(rows, payload && payload.now);
  if (!items.length) return null;
  return {
    ...emptyLayer(layer, "live"),
    count: items.length,
    items: items.slice(0, 1500),
    provider: "adsb.fi",
    source_url: "https://adsb.fi/",
    attribution: "adsb.fi open ADS-B data",
    provider_time: Number(payload && payload.now) ? Math.floor(Number(payload.now) / 1000) : null,
    note: "Live aircraft positions from the adsb.fi open ADS-B feed. Coverage depends on volunteer receivers.",
  };
}

async function avioFallback(bounds) {
  const layer = LAYERS.find((l) => l.id === "flights");
  const { lat, lon } = adsbArea(bounds);
  // AvioADSB keys anonymous point queries to at most 100 nm. Its response
  // follows the adsb.lol v2 shape, so the same parser is used.
  const radius = 100;
  let payload;
  try {
    payload = await getJson(`https://avioadsb.org/v1/point/${lat.toFixed(3)}/${lon.toFixed(3)}/${radius}`, 12000);
  } catch (e) {
    return { ...emptyLayer(layer, "unavailable", {}), ok: false, error: "avioadsb_" + String(e.message || e).slice(0, 80) };
  }
  return adsbProvider(payload, layer, "AvioADSB", "https://avioadsb.org/",
    "AvioADSB community ADS-B network (keyless, anonymous quota)",
    "adsb.fi and adsb.lol did not answer, so this layer shows the AvioADSB community feed for up to 100 nm around the map centre. Coverage depends on volunteer receivers.",
    "avioadsb");
}

async function adsbFallback(bounds) {
  const layer = LAYERS.find((l) => l.id === "flights");
  const { lat, lon, radius } = adsbArea(bounds);
  let payload;
  try {
    payload = await getJson(`https://api.adsb.lol/v2/point/${lat.toFixed(3)}/${lon.toFixed(3)}/${radius}`, 12000);
  } catch (e) {
    return { ...emptyLayer(layer, "unavailable", {}), ok: false, error: "adsblol_" + String(e.message || e).slice(0, 80) };
  }
  return adsbProvider(payload, layer, "adsb.lol", "https://adsb.lol/", "adsb.lol community ADS-B feed",
    "adsb.fi did not answer, so this layer shows the adsb.lol community feed. Coverage depends on volunteer receivers.", "adsblol");
}

// ---------------------------------------------------------------- fires
function parseFirmsCsv(text) {
  const lines = String(text || "").trim().split(/\r?\n/);
  if (lines.length < 2) return [];
  const header = lines[0].split(",").map((h) => h.trim().toLowerCase());
  const index = (name) => header.indexOf(name);
  const latI = index("latitude");
  const lonI = index("longitude");
  if (latI < 0 || lonI < 0) return [];
  const out = [];
  for (const line of lines.slice(1)) {
    const cells = line.split(",");
    const lat = Number(cells[latI]);
    const lon = Number(cells[lonI]);
    if (!Number.isFinite(lat) || !Number.isFinite(lon)) continue;
    const date = index("acq_date") >= 0 ? cells[index("acq_date")] : "";
    const time = index("acq_time") >= 0 ? String(cells[index("acq_time")]).padStart(4, "0") : "";
    const stamp = date && time ? Date.parse(date + "T" + time.slice(0, 2) + ":" + time.slice(2) + ":00Z") : NaN;
    out.push({
      lat, lon,
      brightness: index("bright_ti4") >= 0 ? Number(cells[index("bright_ti4")]) || null : null,
      confidence: index("confidence") >= 0 ? String(cells[index("confidence")]) : null,
      frp: index("frp") >= 0 ? Number(cells[index("frp")]) || null : null,
      observed_at: Number.isFinite(stamp) ? Math.floor(stamp / 1000) : null,
      satellite: index("satellite") >= 0 ? String(cells[index("satellite")]) : null,
    });
  }
  return out;
}

async function eonetFires(layer, why = "") {
  let payload;
  try {
    payload = await getJson("https://eonet.gsfc.nasa.gov/api/v3/events?category=wildfires&status=open&limit=300", 12000);
  } catch (e) {
    return emptyLayer(layer, "unavailable", {
      provider: "NASA EONET", source_url: "https://eonet.gsfc.nasa.gov/", attribution: "NASA EONET natural events",
      error: String(e.message || e).slice(0, 120),
      note: "NASA EONET did not answer" + (why ? " (" + why + ")" : "") + ". No fire marker is shown.",
    });
  }
  const items = [];
  for (const ev of (payload && payload.events) || []) {
    const geometries = Array.isArray(ev.geometry) ? ev.geometry : [];
    const geo = geometries[geometries.length - 1];
    if (!geo || !Array.isArray(geo.coordinates)) continue;
    let lon; let lat;
    if (geo.type === "Point") { lon = Number(geo.coordinates[0]); lat = Number(geo.coordinates[1]); }
    else if (Array.isArray(geo.coordinates[0])) {
      // Polygon: use the centroid of the published vertices, labelled as such.
      const ring = geo.coordinates[0];
      const pts = ring.map((c) => [Number(c[0]), Number(c[1])]).filter((c) => c.every(Number.isFinite));
      if (!pts.length) continue;
      lon = pts.reduce((a, c) => a + c[0], 0) / pts.length;
      lat = pts.reduce((a, c) => a + c[1], 0) / pts.length;
    } else continue;
    if (!Number.isFinite(lat) || !Number.isFinite(lon)) continue;
    const stamp = geo.date ? Date.parse(geo.date) : NaN;
    items.push({
      id: String(ev.id || "eonet-" + items.length),
      label: String(ev.title || "Wildfire event"),
      lat, lon,
      magnitude: Number.isFinite(Number(geo.magnitudeValue)) ? Number(geo.magnitudeValue) : null,
      magnitude_unit: geo.magnitudeUnit || null,
      observed_at: Number.isFinite(stamp) ? Math.floor(stamp / 1000) : null,
      url: (ev.sources && ev.sources[0] && ev.sources[0].url) || ev.link || null,
      provider: "NASA EONET",
    });
  }
  if (!items.length) {
    return emptyLayer(layer, "empty", {
      provider: "NASA EONET", source_url: "https://eonet.gsfc.nasa.gov/", attribution: "NASA EONET natural events",
      note: "NASA EONET reported no open wildfire event" + (why ? " (" + why + ")" : "") + ".",
    });
  }
  return {
    ...emptyLayer(layer, "live"),
    provider: "NASA EONET", source_url: "https://eonet.gsfc.nasa.gov/", attribution: "NASA EONET natural events",
    count: items.length,
    items: items.slice(0, 2000),
    provider_time: payload && payload.events && payload.events.length ? null : null,
    note: "Open wildfire events from NASA EONET (keyless)" + (why ? "; FIRMS fallback: " + why : "") +
      ". An open EONET event is a reported incident, not a live thermal detection.",
  };
}

async function fires(env) {
  const layer = LAYERS.find((l) => l.id === "fires");
  const key = String(env.FIRMS_MAP_KEY || "").trim();
  if (!key) return eonetFires(layer, "FIRMS_MAP_KEY not set");
  const url = "https://firms.modaps.eosdis.nasa.gov/api/area/csv/" + encodeURIComponent(key) +
    "/VIIRS_SNPP_NRT/world/1";
  let text;
  try {
    const res = await fetch(url, { headers: { "user-agent": "OpsHub-OSINTView/1" }, signal: AbortSignal.timeout(15000) });
    if (!res.ok) throw new Error("http_" + res.status);
    text = await res.text();
  } catch (e) {
    return eonetFires(layer, "FIRMS failed: " + String(e.message || e).slice(0, 60));
  }
  if (/invalid|error|not found/i.test(text.slice(0, 200)) && !text.includes("latitude")) {
    return eonetFires(layer, "FIRMS rejected the key");
  }
  const rows = parseFirmsCsv(text);
  if (!rows.length) return eonetFires(layer, "FIRMS reported no detection in 24 h");
  return {
    ...emptyLayer(layer, "live"),
    count: rows.length,
    items: rows.slice(0, 2000).map((row, i) => ({
      id: "firms-" + i, label: "Fire detection", lat: row.lat, lon: row.lon,
      brightness: row.brightness, confidence: row.confidence, frp: row.frp,
      observed_at: row.observed_at, satellite: row.satellite,
    })),
    note: "NASA FIRMS VIIRS near-real-time detections for the last 24 hours. A detection is a thermal anomaly, not a confirmed wildfire.",
  };
}

// ---------------------------------------------------------------- quakes
async function quakes() {
  const layer = LAYERS.find((l) => l.id === "quakes");
  let payload;
  try {
    payload = await getJson("https://earthquake.usgs.gov/earthquakes/feed/v1.0/summary/all_day.geojson");
  } catch (e) {
    return emptyLayer(layer, "unavailable", { error: String(e.message || e).slice(0, 120) });
  }
  const features = Array.isArray(payload && payload.features) ? payload.features : [];
  const items = [];
  for (const f of features) {
    const c = f && f.geometry && f.geometry.coordinates;
    if (!Array.isArray(c) || c.length < 2) continue;
    const lon = Number(c[0]);
    const lat = Number(c[1]);
    if (!Number.isFinite(lon) || !Number.isFinite(lat)) continue;
    const props = f.properties || {};
    items.push({
      id: String(f.id || ""),
      label: String(props.place || "earthquake"),
      lat, lon,
      magnitude: Number.isFinite(Number(props.mag)) ? Number(props.mag) : null,
      depth_km: Number.isFinite(Number(c[2])) ? Number(c[2]) : null,
      observed_at: Number.isFinite(Number(props.time)) ? Math.floor(Number(props.time) / 1000) : null,
      url: props.url || null,
      alert: props.alert || null,
    });
  }
  if (!items.length) return emptyLayer(layer, "empty", { note: "USGS reported no earthquakes in the last 24 hours." });
  return {
    ...emptyLayer(layer, "live"),
    count: items.length,
    items,
    provider_time: payload.metadata && payload.metadata.generated ? Math.floor(payload.metadata.generated / 1000) : null,
    note: "USGS 24-hour feed. Magnitude and time are the provider's values.",
  };
}

// ---------------------------------------------------------------- satellites
const EARTH_RADIUS_KM = 6371.0;
const MU = 398600.4418; // km^3/s^2
const DEG = Math.PI / 180;

function gmstRadians(unixSeconds) {
  const jd = unixSeconds / 86400 + 2440587.5;
  const d = jd - 2451545.0;
  const gmst = 280.46061837 + 360.98564736629 * d;
  return ((gmst % 360) + 360) % 360 * DEG;
}

function tlePosition(el, atSeconds) {
  const nRevDay = Number(el.MEAN_MOTION);
  if (!Number.isFinite(nRevDay) || nRevDay <= 0) return null;
  const epoch = Date.parse(String(el.EPOCH || "").endsWith("Z") ? el.EPOCH : el.EPOCH + "Z");
  if (!Number.isFinite(epoch)) return null;
  const minutes = (atSeconds * 1000 - epoch) / 60000;
  const n = nRevDay * 2 * Math.PI / 86400; // rad/s
  const a = Math.cbrt(MU / (n * n));
  const e = Number(el.ECCENTRICITY) || 0;
  const incl = Number(el.INCLINATION) * DEG;
  const raan = Number(el.RA_OF_ASC_NODE) * DEG;
  const argp = Number(el.ARG_OF_PERICENTER) * DEG;
  const M = (Number(el.MEAN_ANOMALY) * DEG) + n * minutes * 60;
  let E = M;
  for (let i = 0; i < 6; i += 1) E = E - (E - e * Math.sin(E) - M) / (1 - e * Math.cos(E));
  const nu = 2 * Math.atan2(Math.sqrt(1 + e) * Math.sin(E / 2), Math.sqrt(1 - e) * Math.cos(E / 2));
  const r = a * (1 - e * Math.cos(E));
  const u = argp + nu;
  const x = r * (Math.cos(raan) * Math.cos(u) - Math.sin(raan) * Math.sin(u) * Math.cos(incl));
  const y = r * (Math.sin(raan) * Math.cos(u) + Math.cos(raan) * Math.sin(u) * Math.cos(incl));
  const z = r * Math.sin(u) * Math.sin(incl);
  let lon = Math.atan2(y, x) - gmstRadians(atSeconds);
  lon = ((lon + Math.PI) % (2 * Math.PI) + 2 * Math.PI) % (2 * Math.PI) - Math.PI;
  return {
    lat: Math.asin(z / r) / DEG,
    lon: lon / DEG,
    altitude_km: r - EARTH_RADIUS_KM,
  };
}

// Digitraffic publishes Finland's open AIS positions as GeoJSON and needs no
// key. It requires gzip on the wire; the Worker runtime decompresses it.
async function vessels() {
  const layer = LAYERS.find((l) => l.id === "vessels");
  let payload;
  try {
    const res = await fetch("https://meri.digitraffic.fi/api/ais/v1/locations", {
      headers: { "user-agent": "OpsHub-OSINTView/1", accept: "application/json", "accept-encoding": "gzip" },
      signal: AbortSignal.timeout(15000),
    });
    if (!res.ok) throw new Error("http_" + res.status);
    payload = await res.json();
  } catch (e) {
    return emptyLayer(layer, "unavailable", { error: String(e.message || e).slice(0, 120), note: "Digitraffic AIS did not answer. No vessel marker is shown." });
  }
  const features = Array.isArray(payload && payload.features) ? payload.features : [];
  const items = [];
  for (const f of features) {
    const c = f && f.geometry && f.geometry.coordinates;
    if (!Array.isArray(c) || c.length < 2) continue;
    const lon = Number(c[0]); const lat = Number(c[1]);
    if (!Number.isFinite(lat) || !Number.isFinite(lon)) continue;
    const p = f.properties || {};
    const raw = Number(p.timestampExternal || 0);
    items.push({
      id: String(f.mmsi || p.mmsi || ""),
      label: "Vessel " + String(f.mmsi || p.mmsi || "unknown"),
      lat, lon,
      speed_knots: Number.isFinite(Number(p.sog)) ? Number(p.sog) : null,
      heading: Number.isFinite(Number(p.heading)) ? Number(p.heading) : null,
      nav_status: p.navStat ?? null,
      observed_at: raw > 0 ? Math.floor(raw > 1e12 ? raw / 1000 : raw) : null,
      provider: "Digitraffic AIS",
    });
  }
  if (!items.length) return emptyLayer(layer, "empty", { note: "Digitraffic reported no vessel positions in Finnish waters." });
  return {
    ...emptyLayer(layer, "live"),
    count: items.length,
    items: items.slice(0, 2000),
    provider_time: payload.dataUpdatedTime ? Math.floor(Date.parse(payload.dataUpdatedTime) / 1000) || null : null,
    note: "Digitraffic open AIS positions (Finland waters), keyless. Coverage is limited to the Finnish AIS area.",
  };
}

async function issFallback(layer) {
  let payload;
  try {
    payload = await getJson("https://api.wheretheiss.at/v1/satellites/25544", 10000);
  } catch (e) {
    return null;
  }
  const lat = Number(payload && payload.latitude);
  const lon = Number(payload && payload.longitude);
  if (!Number.isFinite(lat) || !Number.isFinite(lon)) return null;
  const alt = Number(payload.altitude);
  const velKmh = Number(payload.velocity);
  return {
    ...emptyLayer(layer, "live"),
    provider: "wheretheiss.at (ISS live)",
    source_url: "https://wheretheiss.at/",
    attribution: "wheretheiss.at live ISS position (keyless)",
    count: 1,
    items: [{
      id: "25544",
      label: "ISS (ZARYA) · live",
      lat: Number(lat.toFixed(3)),
      lon: Number(lon.toFixed(3)),
      altitude_km: Number.isFinite(alt) ? Number(alt.toFixed(1)) : null,
      velocity_ms: Number.isFinite(velKmh) ? Number((velKmh / 3.6).toFixed(1)) : null,
      observed_at: Number(payload.timestamp) || nowSec(),
      url: "https://www.n2yo.com/?s=25544",
      provider: "wheretheiss.at",
    }],
    note: "CelesTrak did not answer, so this layer shows the live ISS position from wheretheiss.at at " +
      new Date().toISOString() + ". Only the ISS is shown; no other satellite position is invented.",
  };
}

async function satellites() {
  const layer = LAYERS.find((l) => l.id === "satellites");
  let payload;
  try {
    payload = await getJson("https://celestrak.org/NORAD/elements/gp.php?GROUP=stations&FORMAT=json", 15000);
  } catch (e) {
    const fallback = await issFallback(layer);
    if (fallback) return fallback;
    return emptyLayer(layer, "unavailable", { error: String(e.message || e).slice(0, 120) });
  }
  const rows = Array.isArray(payload) ? payload : [];
  const at = nowSec();
  const items = [];
  for (const el of rows) {
    const pos = tlePosition(el, at);
    if (!pos || !Number.isFinite(pos.lat) || !Number.isFinite(pos.lon)) continue;
    items.push({
      id: String(el.NORAD_CAT_ID || ""),
      label: String(el.OBJECT_NAME || "satellite"),
      lat: Number(pos.lat.toFixed(3)),
      lon: Number(pos.lon.toFixed(3)),
      altitude_km: Number(pos.altitude_km.toFixed(1)),
      epoch: el.EPOCH || null,
      observed_at: at,
      url: "https://www.n2yo.com/?s=" + encodeURIComponent(String(el.NORAD_CAT_ID || "")),
      provider: "CelesTrak",
    });
  }
  if (!items.length) return emptyLayer(layer, "empty", { note: "CelesTrak returned no usable element set." });
  return {
    ...emptyLayer(layer, "live"),
    count: items.length,
    items,
    note: "Two-body propagation from CelesTrak elements at " + new Date(at * 1000).toISOString() + ". Approximate position; not SGP4.",
  };
}

function notConfigured(layer, envVar) {
  const layerMetaRow = LAYERS.find((l) => l.id === layer);
  return Promise.resolve(emptyLayer(layerMetaRow, "not_configured", {
    note: layerMetaRow.provider + " needs a credential. Set " + envVar + " to enable this layer.",
    owner_action: "Configure " + envVar + " for the OpsHub Worker runtime (Cloudflare), not only a GitHub secret.",
  }));
}

// ---------------------------------------------------------------- entry
export function parseBounds(query = {}) {
  const nums = ["south", "west", "north", "east"].map((k) => Number(query[k]));
  if (!nums.every(Number.isFinite)) return null;
  const [south, west, north, east] = nums;
  if (south >= north || west >= east) return null;
  return { south, west, north, east };
}

export async function loadLayer(layerId, { env = {}, bounds = null } = {}) {
  const id = String(layerId || "").toLowerCase();
  if (!LAYERS.some((l) => l.id === id)) return null;
  if (id === "fires") return cached("fires", CACHE_TTL_S, () => fires(env));
  if (id === "vessels") return cached("vessels", CACHE_TTL_S, () => vessels());
  if (id === "flights") {
    const b = bounds || { south: -60, west: -180, north: 80, east: 180 };
    const key = "flights:" + JSON.stringify(b);
    return cached(key, CACHE_TTL_S, () => flights(b));
  }
  if (id === "quakes") return cached("quakes", CACHE_TTL_S, quakes);
  return cached("satellites", SATELLITE_TTL_S, satellites);
}

/**
 * Place context for the map explorer: nearby Wikipedia articles and Wikimedia
 * Commons photographs (keyless, CC-licensed with attribution), plus links to
 * independent street-level and drone searches. Nothing is copied from a
 * restricted service; images keep their source page and licence text.
 */
export async function placeDetails({ lat, lon, name = "", fetchImpl = fetch } = {}) {
  const latitude = Number(lat);
  const longitude = Number(lon);
  if (!Number.isFinite(latitude) || !Number.isFinite(longitude) || Math.abs(latitude) > 90 || Math.abs(longitude) > 180) {
    return { ok: false, error: "valid lat and lon are required" };
  }
  const label = String(name || "").slice(0, 160);
  const coord = latitude.toFixed(5) + "|" + longitude.toFixed(5);
  const wikiUrl = "https://en.wikipedia.org/w/api.php?action=query&format=json&list=geosearch&gscoord=" + coord + "&gsradius=10000&gslimit=6";
  const commonsUrl = "https://commons.wikimedia.org/w/api.php?action=query&format=json&generator=geosearch&ggscoord=" + coord +
    "&ggsradius=10000&ggslimit=10&ggsnamespace=6&prop=imageinfo&iiprop=url%7Cextmetadata&iiurlwidth=480";
  const [wikiRes, commonsRes] = await Promise.allSettled([
    getJson(wikiUrl, 10000),
    getJson(commonsUrl, 10000),
  ]);
  const articles = [];
  if (wikiRes.status === "fulfilled") {
    for (const row of (wikiRes.value.query?.geosearch || []).slice(0, 6)) {
      articles.push({
        title: String(row.title || ""),
        distance_m: Number(row.dist) || null,
        url: "https://en.wikipedia.org/wiki/" + encodeURIComponent(String(row.title || "").replace(/ /g, "_")),
      });
    }
  }
  const images = [];
  if (commonsRes.status === "fulfilled") {
    const pages = commonsRes.value.query?.pages || {};
    for (const page of Object.values(pages)) {
      const info = (page.imageinfo || [])[0];
      if (!info) continue;
      const meta = info.extmetadata || {};
      const clean = (v) => String(v || "").replace(/<[^>]+>/g, "").replace(/\s+/g, " ").trim();
      images.push({
        title: String(page.title || "").replace(/^File:/, ""),
        thumb: info.thumburl || info.url || "",
        url: info.descriptionurl || info.url || "",
        license: clean(meta.LicenseShortName?.value) || "see source page",
        artist: clean(meta.Artist?.value).slice(0, 120),
        source: "Wikimedia Commons",
      });
    }
  }
  const q = label || (latitude.toFixed(3) + "," + longitude.toFixed(3));
  const links = [
    { id: "street_view", label: "Street View (Google Maps, opens in a new tab)", url: `https://www.google.com/maps/@?api=1&map_action=pano&viewpoint=${latitude},${longitude}` },
    { id: "mapillary", label: "Street-level photos (Mapillary)", url: `https://www.mapillary.com/app/?lat=${latitude}&lng=${longitude}&z=17` },
    { id: "commons_drone", label: "Drone / aerial video search (Wikimedia Commons)", url: "https://commons.wikimedia.org/w/index.php?search=" + encodeURIComponent(q + " drone video") + "&title=Special:MediaSearch&type=video" },
    { id: "youtube_drone", label: "Drone footage search (YouTube)", url: "https://www.youtube.com/results?search_query=" + encodeURIComponent(q + " drone footage") },
    { id: "osm", label: "OpenStreetMap object page", url: "https://www.openstreetmap.org/#map=17/" + latitude.toFixed(5) + "/" + longitude.toFixed(5) },
  ];
  return {
    ok: true,
    label: q,
    lat: latitude,
    lon: longitude,
    provider: "Wikipedia GeoSearch + Wikimedia Commons GeoSearch (keyless)",
    articles,
    images: images.slice(0, 10),
    links,
    note: "Photographs come from Wikimedia Commons with their source page and licence. Street View, Mapillary and drone searches open the provider's own page; no feed is scraped and no location is estimated.",
    fetched_at: nowSec(),
  };
}
