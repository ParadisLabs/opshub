/**
 * God's Eye View — real public data, one layer per provider.
 *
 * Every layer reports its own state: live, empty (provider answered with no
 * records), unavailable (provider failed), or not_configured (no credential).
 * Nothing is filled in to make the globe look busy, and no record is invented.
 * Each item keeps the provider's own timestamp and the source URL an operator
 * can open to check it.
 *
 * Providers
 *   flights    OpenSky Network anonymous REST API (no key, rate limited)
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
    provider: "OpenSky Network, then adsb.lol",
    source_url: "https://opensky-network.org/",
    attribution: "OpenSky Network (anonymous, rate limited); adsb.lol community feed as fallback",
    note: "State vectors returned by OpenSky for the requested area, with adsb.lol as a fallback. A missing position is left out, not placed on the map.",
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
    label: "Orbital objects",
    provider: "CelesTrak",
    source_url: "https://celestrak.org/",
    attribution: "CelesTrak GP data (NORAD element sets)",
    note: "Positions come from a two-body propagation of the published elements, not SGP4. Expect a small positional error; this is context, not tracking.",
  },
  {
    id: "fires",
    label: "Wildfires",
    provider: "NASA FIRMS",
    source_url: "https://firms.modaps.eosdis.nasa.gov/",
    attribution: "NASA FIRMS (VIIRS near-real-time detections)",
    note: "FIRMS needs a free MAP_KEY. Until it is configured this layer stays off and says so.",
  },
  {
    id: "vessels",
    label: "Vessels",
    provider: "AISStream",
    source_url: "https://aisstream.io/",
    attribution: "AISStream",
    note: "AISStream is a WebSocket feed and needs an API key. Until it is configured this layer stays off and says so.",
  },
];

export function layerMeta(env = {}) {
  return LAYERS.map((layer) => {
    let configured = true;
    let reason = layer.note;
    if (layer.id === "fires") {
      configured = !!String(env.FIRMS_MAP_KEY || "").trim();
      if (!configured) reason = "NASA FIRMS is not configured: set FIRMS_MAP_KEY to enable this layer.";
    }
    if (layer.id === "vessels") {
      configured = !!String(env.AISSTREAM_API_KEY || "").trim();
      if (!configured) reason = "AISStream is not configured: set AISSTREAM_API_KEY to enable this layer.";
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
    headers: { "user-agent": "OpsHub-GodsEyeView/1 (+https://opshub.landryparadis012.workers.dev)", accept: "application/json" },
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
  let url = "https://opensky-network.org/api/states/all";
  if (bounds) {
    const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
    url += `?lamin=${clamp(bounds.south, -90, 90)}&lomin=${clamp(bounds.west, -180, 180)}` +
      `&lamax=${clamp(bounds.north, -90, 90)}&lomax=${clamp(bounds.east, -180, 180)}`;
  }
  let payload;
  try {
    payload = await getJson(url);
  } catch (e) {
    const fallback = await adsbFallback(bounds);
    if (fallback) return fallback;
    return emptyLayer(layer, "unavailable", { error: String(e.message || e).slice(0, 120) });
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
    const fallback = await adsbFallback(bounds);
    if (fallback) return fallback;
    return emptyLayer(layer, "empty", { note: "OpenSky returned no aircraft with a position for this area, and the adsb.lol fallback returned none." });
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
async function adsbFallback(bounds) {
  const layer = LAYERS.find((l) => l.id === "flights");
  const b = bounds || { south: -60, west: -180, north: 80, east: 180 };
  const lat = (b.south + b.north) / 2;
  const lon = (b.west + b.east) / 2;
  const span = Math.max(b.north - b.south, b.east - b.west);
  const radius = Math.max(50, Math.min(250, Math.round(span * 60)));
  let payload;
  try {
    payload = await getJson(`https://api.adsb.lol/v2/point/${lat.toFixed(3)}/${lon.toFixed(3)}/${radius}`, 9000);
  } catch (e) {
    return emptyLayer(layer, "unavailable", { error: "opensky_and_adsblol_failed", note: "Neither OpenSky nor adsb.lol answered. No aircraft is shown." });
  }
  const rows = Array.isArray(payload && payload.ac) ? payload.ac : [];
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
      observed_at: Number(payload.now) ? Math.floor(Number(payload.now) / 1000) : null,
    });
  }
  if (!items.length) return null;
  return {
    ...emptyLayer(layer, "live"),
    count: items.length,
    items: items.slice(0, 1500),
    provider: "adsb.lol",
    source_url: "https://adsb.lol/",
    attribution: "adsb.lol community ADS-B feed",
    provider_time: Number(payload.now) ? Math.floor(Number(payload.now) / 1000) : null,
    note: "OpenSky did not answer, so this layer shows the adsb.lol community feed. Coverage depends on volunteer receivers.",
  };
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

async function fires(env) {
  const layer = LAYERS.find((l) => l.id === "fires");
  const key = String(env.FIRMS_MAP_KEY || "").trim();
  const url = "https://firms.modaps.eosdis.nasa.gov/api/area/csv/" + encodeURIComponent(key) +
    "/VIIRS_SNPP_NRT/world/1";
  let text;
  try {
    const res = await fetch(url, { headers: { "user-agent": "OpsHub-GodsEyeView/1" }, signal: AbortSignal.timeout(15000) });
    if (!res.ok) throw new Error("http_" + res.status);
    text = await res.text();
  } catch (e) {
    return emptyLayer(layer, "unavailable", { error: String(e.message || e).slice(0, 120), note: "NASA FIRMS did not answer. No fire marker is shown." });
  }
  if (/invalid|error|not found/i.test(text.slice(0, 200)) && !text.includes("latitude")) {
    return emptyLayer(layer, "unavailable", { error: "firms_rejected_key", note: "NASA FIRMS rejected the request. Check FIRMS_MAP_KEY." });
  }
  const rows = parseFirmsCsv(text);
  if (!rows.length) return emptyLayer(layer, "empty", { note: "NASA FIRMS reported no detection in the last 24 hours." });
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

async function satellites() {
  const layer = LAYERS.find((l) => l.id === "satellites");
  let payload;
  try {
    payload = await getJson("https://celestrak.org/NORAD/elements/gp.php?GROUP=stations&FORMAT=json", 12000);
  } catch (e) {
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
  if (id === "fires") {
    if (!String(env.FIRMS_MAP_KEY || "").trim()) return notConfigured("fires", "FIRMS_MAP_KEY");
    return cached("fires", CACHE_TTL_S, () => fires(env));
  }
  if (id === "vessels") {
    if (!String(env.AISSTREAM_API_KEY || "").trim()) return notConfigured("vessels", "AISSTREAM_API_KEY");
    return emptyLayer(LAYERS.find((l) => l.id === "vessels"), "unavailable", {
      error: "aisstream_websocket_required",
      note: "AISStream is a WebSocket feed; the Worker has no persistent socket here. No vessel marker is shown.",
    });
  }
  if (id === "flights") {
    const b = bounds || { south: -60, west: -180, north: 80, east: 180 };
    const key = "flights:" + JSON.stringify(b);
    return cached(key, CACHE_TTL_S, () => flights(b));
  }
  if (id === "quakes") return cached("quakes", CACHE_TTL_S, quakes);
  return cached("satellites", SATELLITE_TTL_S, satellites);
}
