/**
 * Markets data for the dashboard: economic calendar and headlines.
 *
 * Both sources already existed for Telegram, but were never exposed to the
 * Markets workspace. This module is the shared, testable half:
 *  - the Forex Factory weekly XML keeps date and time in separate fields and
 *    the feed's times are UTC. The old parser used the date only, so every
 *    event landed at local midnight and an intraday release looked absent.
 *  - a headline is only given an image when the feed itself supplied one.
 *    Nothing here invents a headline, an event, a figure or a picture.
 */

export const CALENDAR_SOURCE = {
  name: "Forex Factory weekly calendar",
  url: "https://nfs.faireconomy.media/ff_calendar_thisweek.xml",
  timezone: "UTC",
};

/** Instruments that a currency's releases can move, from the existing ICC universe. */
export const SENSITIVE_INSTRUMENTS = {
  USD: ["XAUUSD", "GBPUSD", "US30", "NAS100", "USOIL", "BTC"],
  EUR: ["EURUSD"],
  GBP: ["GBPUSD"],
  JPY: ["USDJPY"],
};

function tag(block, name) {
  const m = block.match(new RegExp(`<${name}[^>]*>(?:<!\\[CDATA\\[)?([\\s\\S]*?)(?:\\]\\]>)?</${name}>`));
  return m ? String(m[1]).trim() : "";
}

function attr(block, name, attribute) {
  const m = block.match(new RegExp(`<${name}[^>]*\\s${attribute}="([^"]+)"`, "i"));
  return m ? String(m[1]).trim() : "";
}

/** Parse `MM-DD-YYYY` + `h:mmam` (UTC). Returns epoch seconds or null. */
export function parseCalendarStamp(date, time) {
  const d = /^(\d{1,2})-(\d{1,2})-(\d{4})$/.exec(String(date || "").trim());
  if (!d) return null;
  const t = /^(\d{1,2}):(\d{2})\s*(am|pm)?$/i.exec(String(time || "").trim());
  let hour = 0;
  let minute = 0;
  let exact = false;
  if (t) {
    hour = Number(t[1]);
    minute = Number(t[2]);
    const suffix = (t[3] || "").toLowerCase();
    if (suffix === "pm" && hour < 12) hour += 12;
    if (suffix === "am" && hour === 12) hour = 0;
    if (hour >= 0 && hour <= 23 && minute >= 0 && minute <= 59) exact = true;
  }
  const ms = Date.UTC(Number(d[3]), Number(d[1]) - 1, Number(d[2]), hour, minute, 0);
  if (!Number.isFinite(ms)) return null;
  return { ts: Math.floor(ms / 1000), time_exact: exact };
}

export function parseForexFactory(xml) {
  const events = [];
  const blocks = String(xml || "").split(/<event[\s>]/).slice(1);
  for (const raw of blocks) {
    const b = raw.split("</event>")[0];
    const title = tag(b, "title");
    const date = tag(b, "date");
    const time = tag(b, "time");
    if (!title || !date) continue;
    const stamp = parseCalendarStamp(date, time);
    if (!stamp) continue;
    const impact = tag(b, "impact") || "Unknown";
    events.push({
      event_id: `${stamp.ts}:${title.slice(0, 60)}`,
      title,
      country: tag(b, "country"),
      impact,
      ts: stamp.ts,
      time_exact: stamp.time_exact,
      forecast: tag(b, "forecast"),
      previous: tag(b, "previous"),
      actual: tag(b, "actual"),
      url: tag(b, "url"),
    });
  }
  return events.sort((a, b) => a.ts - b.ts);
}

export function calendarStatus(event, now) {
  if (Number(event.ts) > now) return "upcoming";
  return String(event.actual || "").trim() ? "released" : "awaiting_actual";
}

function localStamp(ts, timeZone) {
  try {
    return new Intl.DateTimeFormat("en-GB", {
      timeZone,
      weekday: "short",
      day: "2-digit",
      month: "short",
      year: "numeric",
      hour: "2-digit",
      minute: "2-digit",
      hourCycle: "h23",
      timeZoneName: "short",
    }).format(new Date(Number(ts) * 1000));
  } catch (_) {
    return new Date(Number(ts) * 1000).toISOString();
  }
}

function surpriseOf(event) {
  const a = Number(String(event.actual || "").replace(/[^0-9.-]/g, ""));
  const f = Number(String(event.forecast || "").replace(/[^0-9.-]/g, ""));
  if (!Number.isFinite(a) || !Number.isFinite(f) || !String(event.actual).trim() || !String(event.forecast).trim()) {
    return null;
  }
  if (Math.abs(a - f) < 1e-9) return "in_line";
  return a > f ? "above_forecast" : "below_forecast";
}

/**
 * Build the Markets calendar view. `events` must be freshly read from the
 * provider (or its persisted cache). Every label is derived from the feed.
 */
export function calendarView(events, {
  now = Math.floor(Date.now() / 1000),
  timezone = "Europe/Nicosia",
  fetchedAt = null,
  cached = false,
  days = 3,
  symbols = [],
} = {}) {
  const horizon = now + Math.max(1, Math.min(Number(days) || 3, 14)) * 86400;
  const list = (Array.isArray(events) ? events : [])
    .filter((e) => e && Number.isFinite(Number(e.ts)))
    .filter((e) => Number(e.ts) >= now - 2 * 86400 && Number(e.ts) <= horizon)
    .map((e) => {
      const status = calendarStatus(e, now);
      const currency = String(e.country || "").toUpperCase();
      const sensitive = SENSITIVE_INSTRUMENTS[currency] || [];
      return {
        ...e,
        currency,
        status,
        local_time: localStamp(e.ts, timezone),
        time_utc: new Date(Number(e.ts) * 1000).toISOString(),
        surprise: surpriseOf(e),
        sensitive_instruments: sensitive,
        watch_symbols: sensitive.filter((s) => symbols.includes(s)),
        source: CALENDAR_SOURCE.name,
      };
    })
    .sort((a, b) => a.ts - b.ts);

  const high = list.filter((e) => String(e.impact).toLowerCase() === "high");
  const next = high.find((e) => e.status === "upcoming") || null;
  const todayLocal = localStamp(now, timezone).slice(0, 10);
  const today = list.filter((e) => e.local_time.slice(0, 10) === todayLocal);
  return {
    source: CALENDAR_SOURCE,
    fetched_at: fetchedAt,
    cached: cached === true,
    timezone,
    generated_at: now,
    events: list,
    high_impact: high,
    today,
    next_high_impact: next,
    summary: {
      total: list.length,
      high_impact: high.length,
      upcoming: list.filter((e) => e.status === "upcoming").length,
      released: list.filter((e) => e.status === "released").length,
      awaiting_actual: list.filter((e) => e.status === "awaiting_actual").length,
    },
    note: "Times are converted from the provider's UTC stamp to the dashboard timezone. A released event keeps its actual only when the provider supplied one; no figure is inferred.",
  };
}

/* ------------------------------- headlines ------------------------------- */

export function headlineImage(block) {
  return attr(block, "media:thumbnail", "url") ||
    attr(block, "media:content", "url") ||
    attr(block, "enclosure", "url") ||
    "";
}

export function isSafeImage(url) {
  return /^https:\/\//i.test(String(url || ""));
}

/**
 * Parse one RSS document into items. Images and summaries come from the feed
 * only; a missing image is left missing so the card can show a fallback.
 */
export function parseRssItems(xml, feed, limit = 4) {
  const items = [];
  const chunks = String(xml || "").split(/<item[\s>]/i).slice(1);
  for (const c of chunks.slice(0, limit)) {
    const titleMatch = c.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
    if (!titleMatch) continue;
    const link = (c.match(/<link[^>]*>([\s\S]*?)<\/link>/i) || [])[1] || "";
    const pub = (c.match(/<pubDate[^>]*>([\s\S]*?)<\/pubDate>/i) || [])[1] || "";
    const desc = (c.match(/<description[^>]*>([\s\S]*?)<\/description>/i) || [])[1] || "";
    const parsed = pub ? Date.parse(pub) : NaN;
    const image = headlineImage(c);
    items.push({
      feed,
      title: titleMatch[1],
      link,
      at: Number.isFinite(parsed) ? Math.floor(parsed / 1000) : 0,
      image: isSafeImage(image) ? image : "",
      summary: desc,
    });
  }
  return items;
}
