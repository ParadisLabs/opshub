/**
 * Weather for OpsHub, independent of telemetry.
 *
 * The dashboard weather card must never depend on GitHub, D1 job counts or the
 * health snapshot: Open-Meteo is queried directly, with a bounded timeout and
 * one retry, and the result is cached in D1 only as a fallback observation.
 * Failures are reported as an explicit offline state with a reason and a
 * timestamp — never as a fabricated observation.
 */

export const NICOSIA = {
  place: "Nicosia",
  tz: "Europe/Nicosia",
  lat: 35.1856,
  lon: 33.3823,
};

export const WEATHER_TTL_S = 6 * 60 * 60;
export const WEATHER_TIMEOUT_MS = 4000;
export const WEATHER_RETRIES = 1;

export function weatherSettings(settings) {
  const lat = Number(settings && settings.lat);
  const lon = Number(settings && settings.lon);
  const tz = String((settings && settings.tz) || NICOSIA.tz);
  return {
    place: String((settings && settings.place) || NICOSIA.place),
    tz,
    lat: Number.isFinite(lat) ? lat : NICOSIA.lat,
    lon: Number.isFinite(lon) ? lon : NICOSIA.lon,
  };
}

export function weatherUrl(settings) {
  const s = weatherSettings(settings);
  return (
    "https://api.open-meteo.com/v1/forecast" +
    `?latitude=${s.lat}&longitude=${s.lon}` +
    "&current=temperature_2m,weather_code,wind_speed_10m" +
    "&daily=weather_code,temperature_2m_max,temperature_2m_min,precipitation_probability_max" +
    `&timezone=${encodeURIComponent(s.tz)}&forecast_days=3`
  );
}

function shape(payload, settings, now) {
  const daily = payload && payload.daily;
  const cur = (payload && payload.current) || null;
  if (!daily || !Array.isArray(daily.temperature_2m_max) || daily.temperature_2m_max.length === 0) {
    return null;
  }
  return {
    t: now,
    place: settings.place,
    tz: settings.tz,
    lat: settings.lat,
    lon: settings.lon,
    cur,
    today: {
      max: daily.temperature_2m_max[0],
      min: daily.temperature_2m_min[0],
      rain: daily.precipitation_probability_max?.[0] ?? null,
      code: daily.weather_code?.[0] ?? null,
    },
    tomorrow: {
      max: daily.temperature_2m_max[1] ?? null,
      min: daily.temperature_2m_min[1] ?? null,
      rain: daily.precipitation_probability_max?.[1] ?? null,
      code: daily.weather_code?.[1] ?? null,
    },
  };
}

/**
 * Fetch one observation. Never throws: the caller gets either an observation
 * or a failure with a machine-readable reason and whether a retry is sensible.
 */
export async function fetchWeather(settings, opts = {}) {
  const fetchImpl = opts.fetchImpl || ((...args) => fetch(...args));
  const now = opts.now ? opts.now() : Math.floor(Date.now() / 1000);
  const timeoutMs = Number(opts.timeoutMs) || WEATHER_TIMEOUT_MS;
  const retries = opts.retries === undefined ? WEATHER_RETRIES : Number(opts.retries);
  const s = weatherSettings(settings);
  let reason = "weather request failed";
  let status = 0;

  for (let attempt = 0; attempt <= retries; attempt++) {
    try {
      const res = await fetchImpl(weatherUrl(s), {
        headers: { accept: "application/json", "user-agent": "OpsHub" },
        signal: AbortSignal.timeout(timeoutMs),
      });
      status = res.status;
      if (!res.ok) {
        reason = `open-meteo HTTP ${res.status}`;
        if (res.status >= 500 || res.status === 429) continue;
        return { ok: false, reason, status, retryable: false };
      }
      let payload;
      try {
        payload = await res.json();
      } catch (e) {
        return { ok: false, reason: "open-meteo returned invalid JSON", status, retryable: true };
      }
      const observation = shape(payload, s, now);
      if (!observation) {
        return { ok: false, reason: "open-meteo payload was incomplete", status, retryable: false };
      }
      return { ok: true, observation, status };
    } catch (e) {
      const name = e && e.name ? e.name : "";
      reason =
        name === "TimeoutError" || name === "AbortError"
          ? `open-meteo timed out after ${timeoutMs}ms`
          : `open-meteo unreachable (${name || "network error"})`;
      status = 0;
    }
  }
  return { ok: false, reason, status, retryable: true };
}

/**
 * Compose the dashboard view: live observation, a labelled cached fallback, or
 * an honest unavailable state. A cached observation is never presented as live.
 */
export function weatherView({ result, cached, now }) {
  const observedIsFresh = result && result.ok && result.observation;
  if (observedIsFresh) {
    return {
      state: "live",
      available: true,
      observation: result.observation,
      updated_at: result.observation.t,
      age_s: 0,
      reason: "",
      place: result.observation.place,
      timezone: result.observation.tz,
      source: "open-meteo",
    };
  }
  if (cached && cached.observation) {
    return {
      state: "cached",
      available: true,
      observation: cached.observation,
      updated_at: cached.cached_at || cached.observation.t,
      age_s: Math.max(0, Math.floor(now - (cached.cached_at || cached.observation.t))),
      reason: (result && result.reason) || "live weather unavailable; showing the last stored observation",
      place: cached.observation.place,
      timezone: cached.observation.tz,
      source: "d1-cache",
    };
  }
  return {
    state: "unavailable",
    available: false,
    observation: null,
    updated_at: null,
    age_s: null,
    reason: (result && result.reason) || "weather request failed",
    place: (result && result.place) || weatherSettings().place,
    timezone: weatherSettings().tz,
    source: "open-meteo",
  };
}
