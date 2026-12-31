/**
 * OpsHub v3 — Telegram-first control hub.
 *
 * v3 (why):
 *  - TIME is local: default Europe/Nicosia (Cyprus). The user can say
 *    "I'm in <place>" (or /where) and every time display, report window,
 *    reminder time and news alert shifts with them. /tz sets the zone directly.
 *  - WEATHER follows the location (open-meteo, free, keyless) and the daily
 *    report says whether it's a good day for the plans they schedule on here.
 *  - NEWS for trading: Forex Factory weekly calendar (nfs.faireconomy.media,
 *    free) — alerts 45m before High-impact releases, a news block in the
 *    report, and the AI is told to keep the user out of trades right before
 *    news and to reason from actual-vs-forecast after releases.
 *  - HEADLINES from free RSS (BBC, ForexLive, Al Jazeera, DW, CNN) cached in
 *    D1 so the AI can answer "what's going on with X" without inventing.
 *  - NAVIGATION: /directions (Nominatim geocode + OSRM route) and /area
 *    (geocode + Overpass amenity profile around a place).
 *  - The AI answers free text with PROTOCOL lines (DELETE:, REMIND:,
 *    REMINDAT:, WHERE:, TZ:, WEATHER:, NEWS:, HEADLINES:, DIRECTIONS:,
 *    AREA:) which the worker executes — so "delete it" or "I'm in Turkey
 *    now" actually does something. Short chat history is kept per chat.
 *  - Scheduler: Convex cron pings /sweep + /report-tick every 5 minutes
 *    (the GitHub workflow route was blocked by token scope).
 *
 * Uses Web Crypto API (globalThis.crypto) — no Node crypto import.
 */

import { Hono } from "hono";
import {
  TERMINAL_JOBS,
  STUDIO_REPO,
  canonStudio,
  createProduction,
  getProduction,
  registerProductionRoutes,
  updateProduction,
  dashboardAuthResponse,
} from "./productions.js";
import { dashboardHtml } from "./dashboard.js";
import { dashboardAccessMiddleware, filterSnapshotForActor, registerUserRoutes } from "./users.js";
import { userDashboardPage } from "./user_dashboard.js";
import { scopedEnginePage } from "./scoped_engine.js";
import { decisionDeskPage, teamOperationsPage } from "./org_pages.js";
import {
  registerOrgRoutes,
  onArtifactStored,
  onProductionUpdated,
  registerStudioJob,
  recordActivity,
  notifyUser,
  hasGrant,
} from "./org.js";
import { verifyProviders, healthSnapshot, complete as aiComplete } from "./ai.js";
import { runResearch, listResearch, browserRuntimeStatus, normaliseProject } from "./research.js";
import {
  MediaError,
  ensureMediaTables,
  mediaLibrary,
  mediaProviderStatus,
  mediaSnapshot,
  searchMedia,
  stageMediaAsset,
  verifyMediaProviders,
} from "./media.js";
import { registerFileRoutes } from "./files.js";
import {
  ensureSignalTables,
  ingestSignalEvent,
  isSignalEvent,
  listEngineResults,
  listSignals,
  summariseSignals,
  fetchCandles,
} from "./signals.js";
import {
  addWatch,
  listWatchlist,
  probeInstrument,
  probeUniverse,
  removeWatch,
  universe,
  INSTRUMENTS,
  TIMEFRAMES,
} from "./instruments.js";
import {
  ensureOutcomeTables,
  evaluateOpenSignals,
  getOutcome,
  importTrades,
  listOutcomes,
  listTrades,
  summarisePerformance,
  OUTCOME_RULES,
} from "./signal_outcomes.js";
import { connections } from "./connections.js";
import { listDeals, getDeal, getDealState, recordDealTransition, saveSellerDraft, setTransitionDelivery, archiveDeal, discoveryStatus } from "./deals.js";
import {
  CATEGORIES as FLIP_CATEGORIES,
  PROVIDER_APIFY,
  PROVIDER_SESSION,
  createSearch as createFlipSearch,
  ensureFlipSearchTables,
  finishSearch as finishFlipSearch,
  importListing,
  listSearches as listFlipSearches,
  markSearchDispatched,
  marketplaceSearchUrl,
  normalizeSearchRequest,
} from "./flip_search.js";
import { calendarView, parseForexFactory, parseRssItems } from "./markets.js";
import { autoResolvePaperTrades, closePaperTradesFromEngine, startTracking, trackingSnapshot } from "./tracking.js";
import { layerMeta, loadLayer, parseBounds, placeDetails } from "./geoview.js";
import { ensureOsintTables, getInvestigation, importFindings, listInvestigations, renderReport, runInvestigation } from "./osint.js";
import { LAND_RINGS } from "./globe/land.js";
import { addEpisode, getSeries, listSeries, proposeSeries, saveSeries, seriesProgress } from "./series.js";
import { DECISION_TO_STATE, isValidDealTransition, normalizeDealState } from "./deal_state.js";
import {
  ensureNotificationTables,
  listNotifications,
  markAllNotificationsRead,
  markNotificationRead,
  syncNotifications,
} from "./notifications.js";
import {
  applyPaperAction,
  createPaperTrade,
  ensurePaperTradeTables,
  getPaperTrade,
  listPaperTrades,
} from "./paper_trades.js";
import {
  ensureSocialTables,
  listAccounts as listSocialAccounts,
  addAccountSlot,
  buildAuthorizeUrl,
  completeAuthorization,
  syncAccount,
  setPrimary as setPrimarySocialAccount,
  assignStudio as assignSocialStudio,
  disconnectAccount as disconnectSocialAccount,
  deleteAccount as deleteSocialAccount,
  socialStatus,
  resolvePublishingTarget,
  verifyPublicChannel,
  channelPerformance,
} from "./social.js";
import {
  WEATHER_RETRIES,
  WEATHER_TIMEOUT_MS,
  WEATHER_TTL_S,
  fetchWeather,
  weatherSettings,
  weatherView,
} from "./weather.js";
import {
  PROJECTS,
  STALE_AFTER_S,
  actionToState,
  buildLifecycle,
  intentBlock,
  intentKey,
  lifecycleSummary,
  normalizeIntent,
  projectById,
  projectConnectionReadiness,
  projectForRepo,
  projectForStudio,
  staleJobsFor,
} from "./lifecycle.js";
import { rateLimitBody, rateLimitKey, takeLimit } from "./rate-limit.js";
import { checkSignedWrite } from "./signed-write.js";
import {
  SCHEDULE_TZ_DEFAULT,
  createSchedule,
  deleteSchedule,
  ensureScheduleTables,
  listSchedules,
  runDue,
  runNow,
  updateSchedule,
  validateSchedule,
} from "./scheduler.js";

const app = new Hono();
// Server-side access control for every dashboard and social route. The actor is
// the owner (existing HTTP Basic) or a secondary user session from D1. A
// secondary user only reaches routes allowed by the current engine permissions.
app.use("/dashboard", dashboardAccessMiddleware());
app.use("/dashboard/*", dashboardAccessMiddleware());
app.use("/social/*", dashboardAccessMiddleware());
const VERSION = "3.9.3";
const HTTP_UNAVAILABLE = { error: "hub misconfigured" };
const REPOS = [
  { name: "trendscope-studio", event: "opshub.synthetic_test" },
  { name: "turkish-true-crime-studio", event: "opshub.synthetic_test" },
  { name: "deep-history-studio", event: "opshub.synthetic_smoke" },
  { name: "flip-broker", event: "opshub.flip" },
  { name: "icc-engine", event: "icc.run" },
  // Monitored as an existing project; no automated dispatch or real-money actions.
  { name: "rwanda-crypto-access-platform", event: null },
];
const REPO_NAMES = REPOS.map((r) => r.name);
const DISPATCH_TARGETS = {
  trendscope: { label: "TrendScope Studio", repo: "trendscope-studio", event: "opshub.synthetic_test", studio: true, language: "en" },
  "true-crime": { label: "Turkish True Crime Studio", repo: "turkish-true-crime-studio", event: "opshub.synthetic_test", studio: true, language: "tr" },
  "deep-history": { label: "Deep History Studio", repo: "deep-history-studio", event: "opshub.synthetic_smoke", studio: true, language: "en" },
  icc: { label: "ICC (shadow/paper only)", repo: "icc-engine", event: "icc.run", studio: false },
  flip: { label: "Flip Broker (discovery only)", repo: "flip-broker", event: "opshub.flip", studio: false },
  benji: { label: "Free Benji", repo: null, event: null, studio: false, unavailable: "no Free Benji repository or workflow is connected" },
};
const TARGET_ALIASES = {
  english: "trendscope", trend: "trendscope", faceless: "trendscope",
  turkce: "true-crime", turkish: "true-crime", truecrime: "true-crime", true_crime: "true-crime",
  history: "deep-history", deep_history: "deep-history", deephistory: "deep-history",
  business: "flip", "business-flip": "flip", dealbridge: "flip",
};
function canonTarget(value) {
  const raw = String(value || "").trim().toLowerCase();
  const key = TARGET_ALIASES[raw] || raw;
  return Object.prototype.hasOwnProperty.call(DISPATCH_TARGETS, key) ? key : null;
}
const REPORT_TTL_S = 900;
const FF_TTL_S = 21600;
const HEADLINES_TTL_S = 1800;
const DEFAULT_SETTINGS = {
  tz: "Europe/Nicosia",
  place: "Cyprus",
  lat: 35.17,
  lon: 33.36,
};
const CURRENCIES = {
  "United States": "USD", "Euro Zone": "EUR", "European Union": "EUR",
  Germany: "EUR", France: "EUR", Italy: "EUR", Spain: "EUR", Netherlands: "EUR",
  Belgium: "EUR", Austria: "EUR", Portugal: "EUR", Ireland: "EUR", Greece: "EUR",
  Finland: "EUR", "United Kingdom": "GBP", Japan: "JPY", Canada: "CAD",
  Australia: "AUD", "New Zealand": "NZD", Switzerland: "CHF", China: "CNY",
  Turkey: "TRY", "Türkiye": "TRY", Russia: "RUB", Brazil: "BRL", Mexico: "MXN",
  India: "INR", "South Korea": "KRW", "South Africa": "ZAR", Sweden: "SEK",
  Norway: "NOK", Denmark: "DKK", Poland: "PLN", "Saudi Arabia": "SAR",
  "United Arab Emirates": "AED", Qatar: "QAR", Israel: "ILS", Singapore: "SGD",
  "Hong Kong": "HKD", Indonesia: "IDR", Thailand: "THB", Malaysia: "MYR",
  Philippines: "PHP", Egypt: "EGP", Nigeria: "NGN", Ukraine: "UAH",
  "Czech Republic": "CZK", Hungary: "HUF", Romania: "RON", Iceland: "ISK",
  Pakistan: "PKR", Taiwan: "TWD", Colombia: "COP", Chile: "CLP", Peru: "PEN",
  Argentina: "ARS", Kenya: "KES",
};
const FEEDS = [
  { name: "BBC World", url: "https://feeds.bbci.co.uk/news/world/rss.xml" },
  { name: "BBC Business", url: "https://feeds.bbci.co.uk/news/business/rss.xml" },
  { name: "ForexLive", url: "https://www.forexlive.com/feed/news" },
  { name: "Al Jazeera", url: "https://www.aljazeera.com/xml/rss/all.xml" },
  { name: "CNN", url: "https://rss.cnn.com/rss/edition.rss" },
  { name: "DW", url: "https://rss.dw.com/rdf/rss-en" },
];

// --- health ---
app.get("/", async (ctx) => {
  return ctx.json({ status: "ok", version: VERSION, mode: "dashboard-first", fallback: "telegram" });
});

// Read-only operator dashboard. Writes stay on signed Telegram/HTTP paths.
app.get("/dashboard", async (ctx) => {
  const denied = dashboardAuthResponse(ctx);
  if (denied) return denied;
  return new Response(dashboardHtml(VERSION), {
    headers: {
      "content-type": "text/html; charset=utf-8",
      "cache-control": "no-store",
      "pragma": "no-cache",
      "expires": "0",
      "x-content-type-options": "nosniff",
      "referrer-policy": "no-referrer",
      "content-security-policy": "default-src 'self'; script-src 'self' 'unsafe-inline' https://cdn.jsdelivr.net https://unpkg.com; style-src 'self' 'unsafe-inline' https://cdn.jsdelivr.net https://unpkg.com; connect-src 'self' https://tiles.openfreemap.org https://*.openfreemap.org https://unpkg.com https://cdn.jsdelivr.net; worker-src 'self' blob:; child-src 'self' blob:; img-src 'self' data: https:; font-src 'self' data: https://cdn.jsdelivr.net; object-src 'none'; base-uri 'none'; frame-ancestors 'none'",
      "permissions-policy": "camera=(), microphone=(), geolocation=()",
    },
  });
});

// ---------------- shared Telegram command surface ----------------
app.post("/dashboard/command", async (ctx) => {
  const denied = dashboardAuthResponse(ctx);
  if (denied) return denied;
  if (!sameOriginRequest(ctx)) return ctx.json({ error: "cross-origin request refused" }, 403);
  if (!ctx.env.DB) return ctx.json({ error: "OpsHub database unavailable" }, 503);
  let body = {};
  try { body = await ctx.req.json(); } catch (_) {
    return ctx.json({ error: "A JSON command request is required" }, 400);
  }
  const command = String(body.command || "").trim().slice(0, 500);
  if (!command) return ctx.json({ error: "Enter a command or request" }, 400);
  await ensureTables(ctx.env.DB);
  try {
    const settings = await getSettings(ctx.env.DB);
    // Dashboard and Telegram share owner-scoped reminder/report records.
    // Pass the real Hono context for commands that need req/json/executionCtx.
    const ownerChatId = String(ctx.env.TELEGRAM_CHAT_ID || "").split(",")[0].trim();
    if (!ownerChatId) return ctx.json({ error: "The primary OpsHub owner chat is not configured" }, 503);
    const result = await handleCommand(command, ownerChatId, ctx, settings);
    return ctx.json({ ok: true, command, result: String(result || "No response").slice(0, 12000), generated_at: nowSec() }, 200, { "cache-control": "no-store" });
  } catch (e) {
    console.error("Dashboard command failed:", e);
    return ctx.json({ error: "Command failed: " + String(e).slice(0, 180) }, 500);
  }
});

app.get("/dashboard/headlines", async (ctx) => {
  const denied = dashboardAuthResponse(ctx);
  if (denied) return denied;
  try {
    const h = await getHeadlines(ctx, false);
    return ctx.json({ generated_at: nowSec(), ...h }, 200, { "cache-control": "no-store" });
  } catch (e) {
    return ctx.json({ error: "Headlines unavailable" }, 502);
  }
});

app.get("/dashboard/markets/news", async (ctx) => {
  const denied = dashboardAuthResponse(ctx);
  if (denied) return denied;
  try {
    const settings = ctx.env.DB ? await getSettings(ctx.env.DB) : { ...DEFAULT_SETTINGS };
    const events = await getFF(ctx);
    const now = nowSec();
    const upcoming = events.filter((e) => e.ts >= now).slice(0, 16);
    const released = events.filter((e) => e.ts < now && e.actual).slice(-6);
    return ctx.json({ generated_at: now, timezone: settings.tz, place: settings.place, upcoming, released }, 200, { "cache-control": "no-store" });
  } catch (e) {
    return ctx.json({ error: "Forex calendar unavailable" }, 502);
  }
});

// ---------------- weather · independent of telemetry ----------------
// The weather card must survive a broken GitHub/D1 telemetry path, so it has
// its own endpoint, its own bounded Open-Meteo call and an explicit offline
// state. It never returns a fabricated observation.
app.get("/dashboard/weather", async (ctx) => {
  const denied = dashboardAuthResponse(ctx);
  if (denied) return denied;
  let settings = { ...DEFAULT_SETTINGS };
  if (ctx.env.DB) {
    try {
      await ensureTables(ctx.env.DB);
      settings = await getSettings(ctx.env.DB);
    } catch (e) { /* settings are optional; the Nicosia default stands */ }
  }
  const s = weatherSettings(settings);
  const view = await loadWeather(ctx.env, settings);
  return ctx.json(
    {
      generated_at: nowSec(),
      location: { place: s.place, timezone: s.tz, lat: s.lat, lon: s.lon },
      clock: { timezone: s.tz, place: s.place, independent: true },
      weather: view,
    },
    200,
    { "cache-control": "no-store" },
  );
});

// ---------------- studio analytics (real persisted counts only) ----------------
app.get("/dashboard/analytics", async (ctx) => {
  const denied = dashboardAuthResponse(ctx);
  if (denied) return denied;
  if (!ctx.env.DB) return ctx.json({ error: "analytics database unavailable" }, 503);
  try {
    await ensureTables(ctx.env.DB);
    const [productionRows, postRows, recentRows] = await Promise.all([
      ctx.env.DB.prepare(
        "SELECT studio, status, COUNT(*) AS count FROM productions GROUP BY studio, status"
      ).all(),
      ctx.env.DB.prepare(
        "SELECT studio, platform, status, COUNT(*) AS count FROM platform_posts GROUP BY studio, platform, status"
      ).all(),
      ctx.env.DB.prepare(
        "SELECT job_id, studio, topic, status, stage, progress, detail, created_at, updated_at FROM productions ORDER BY updated_at DESC LIMIT 30"
      ).all(),
    ]);
    const studios = {};
    for (const row of productionRows.results || []) {
      const key = String(row.studio || "unknown");
      studios[key] ||= { productions: 0, production_status: {}, publishing: {} };
      studios[key].productions += Number(row.count || 0);
      studios[key].production_status[String(row.status || "unknown")] = Number(row.count || 0);
    }
    for (const row of postRows.results || []) {
      const key = String(row.studio || "unknown");
      studios[key] ||= { productions: 0, production_status: {}, publishing: {} };
      const platform = String(row.platform || "unknown");
      studios[key].publishing[platform] ||= {};
      studios[key].publishing[platform][String(row.status || "unknown")] = Number(row.count || 0);
    }
    return ctx.json({
      generated_at: nowSec(),
      source: "OpsHub D1 productions and platform_posts",
      scope: "persisted operational counts; not platform view/reach analytics",
      studios,
      recent_productions: recentRows.results || [],
      platform_metrics: { available: false, reason: "YouTube/TikTok performance metrics require verified OAuth account scopes and a successful platform API sync." },
    }, 200, { "cache-control": "no-store" });
  } catch (error) {
    console.error("Studio analytics unavailable:", error);
    return ctx.json({ error: "studio analytics query failed" }, 503);
  }
});

// ---------------- connections centre ----------------
// Every route requires the operator dashboard credential. OAuth start and
// callback additionally validate a single-use state row; token material never
// leaves the Worker.
function sameOriginRequest(ctx) {
  const origin = ctx.req.header("origin");
  if (!origin) return true;
  try {
    return new URL(origin).origin === new URL(ctx.req.url).origin;
  } catch (e) {
    return false;
  }
}

function connectionReturn(ctx, providerId, result, message) {
  const q = new URLSearchParams({
    connection: providerId,
    result,
    message: String(message || "").slice(0, 300),
  });
  return ctx.redirect(`/dashboard?${q.toString()}`, 303);
}

app.get("/dashboard/connections", async (ctx) => {
  const denied = dashboardAuthResponse(ctx);
  if (denied) return denied;
  try {
    let origin = "";
    try { origin = new URL(ctx.req.url).origin; } catch (e) { origin = ""; }
    const data = await connections.list(ctx.env, { origin });
    return ctx.json(data, 200, { "cache-control": "no-store" });
  } catch (e) {
    console.error("Connections listing failed:", e);
    return ctx.json({ error: "connection store unavailable" }, 500);
  }
});

// Telegram bridge state for the Connections Centre. It reports what the single
// shared bot has actually done, never a token or a full chat id. The webhook
// source of truth is Telegram; this view is what D1 can prove.
app.get("/dashboard/telegram", async (ctx) => {
  const denied = dashboardAuthResponse(ctx);
  if (denied) return denied;
  if (!ctx.env.DB) return ctx.json({ error: "No DB" }, 500);
  try {
    await ensureTables(ctx.env.DB);
    const allowedChats = String(ctx.env.TELEGRAM_CHAT_ID || "").split(",").map((v) => v.trim()).filter(Boolean);
    const inbound = await ctx.env.DB.prepare(
      "SELECT COUNT(*) AS total, SUM(duplicates) AS duplicates, MAX(received_at) AS last_at FROM telegram_updates"
    ).first();
    const last = await ctx.env.DB.prepare(
      "SELECT kind, chat_id, received_at FROM telegram_updates ORDER BY received_at DESC, rowid DESC LIMIT 1"
    ).first();
    const recent = await ctx.env.DB.prepare(
      "SELECT kind, chat_id, received_at, duplicates FROM telegram_updates ORDER BY received_at DESC, rowid DESC LIMIT 10"
    ).all();
    const acks = await ctx.env.DB.prepare("SELECT COUNT(*) AS n FROM tgacks").first();
    const events = await ctx.env.DB.prepare(
      "SELECT job_id, kind, status, detail, updated_at FROM jobs WHERE kind IN ('telegram_command','telegram_button','global_stop') ORDER BY updated_at DESC LIMIT 10"
    ).all();
    let link = null;
    try {
      link = await ctx.env.DB.prepare(
        "SELECT status, account, last_verified_at, last_error FROM connections WHERE provider = 'telegram'"
      ).first();
    } catch (e) { link = null; }
    return ctx.json({
      generated_at: nowSec(),
      bot: {
        configured: Boolean(String(ctx.env.TELEGRAM_BOT_TOKEN || "").trim()),
        single_bot: true,
        transport: "webhook",
        polling: false,
      },
      webhook: {
        path: "/telegram",
        secret_present: Boolean(String(ctx.env.TELEGRAM_WEBHOOK_SECRET || "").trim()),
        allowed_chat_count: allowedChats.length,
      },
      inbound: {
        total: Number((inbound && inbound.total) || 0),
        duplicates: Number((inbound && inbound.duplicates) || 0),
        last_at: Number((inbound && inbound.last_at) || 0) || null,
        last_kind: last ? String(last.kind || "") : "",
        last_chat: last ? maskChatId(last.chat_id) : "",
      },
      pending_button_acks: Number((acks && acks.n) || 0),
      state: {
        global_stop: await globalStopEnabled(ctx.env.DB),
        connection: link
          ? {
              state: String(link.status || ""),
              account: String(link.account || ""),
              last_verified_at: Number(link.last_verified_at || 0) || null,
              last_error: String(link.last_error || "").slice(0, 300),
            }
          : null,
      },
      recent_updates: (recent.results || []).map((row) => ({
        kind: row.kind,
        chat: maskChatId(row.chat_id),
        at: Number(row.received_at) || 0,
        duplicates: Number(row.duplicates) || 0,
      })),
      // Chat identifiers can appear in job details; redact any long digit run
      // so the dashboard never publishes a full chat id.
      recent_events: (events.results || []).map((row) => ({
        kind: row.kind,
        status: row.status,
        detail: String(row.detail || "").replace(/-?\d{5,}/g, (m) => maskChatId(m)),
        updated_at: Number(row.updated_at) || 0,
      })),
    }, 200, { "cache-control": "no-store" });
  } catch (e) {
    console.error("Telegram bridge state failed:", e);
    return ctx.json({ error: "telegram bridge state unavailable" }, 500);
  }
});

app.get("/dashboard/connections/:id/start", async (ctx) => {
  const denied = dashboardAuthResponse(ctx);
  if (denied) return denied;
  const out = await connections.start({
    env: ctx.env,
    providerId: ctx.req.param("id"),
    requestUrl: ctx.req.url,
  });
  if (out.redirect) return ctx.redirect(out.redirect, 302);
  return ctx.json({ error: out.error, missing_env: out.missing_env || [], setup: out.setup || [] }, out.status || 400);
});

app.get("/dashboard/connections/:id/callback", async (ctx) => {
  const denied = dashboardAuthResponse(ctx);
  if (denied) return denied;
  const providerId = ctx.req.param("id");
  let query = {};
  try {
    query = Object.fromEntries(new URL(ctx.req.url).searchParams.entries());
  } catch (e) { query = {}; }
  const out = await connections.finish({ env: ctx.env, providerId, query, requestUrl: ctx.req.url });
  if (out.error) return connectionReturn(ctx, providerId, "error", out.error);
  // The redirect carries a result label and a message only — never a code,
  // state or token.
  return connectionReturn(ctx, providerId, out.result || "connected", out.message || "Connection updated.");
});

app.post("/dashboard/connections/:id/verify", async (ctx) => {
  const denied = dashboardAuthResponse(ctx);
  if (denied) return denied;
  if (!sameOriginRequest(ctx)) return ctx.json({ error: "cross-origin request refused" }, 403);
  const out = await connections.verify({ env: ctx.env, providerId: ctx.req.param("id") });
  return ctx.json(out, out.status || 200, { "cache-control": "no-store" });
});

app.post("/dashboard/connections/:id/disconnect", async (ctx) => {
  const denied = dashboardAuthResponse(ctx);
  if (denied) return denied;
  if (!sameOriginRequest(ctx)) return ctx.json({ error: "cross-origin request refused" }, 403);
  const out = await connections.disconnect({ env: ctx.env, providerId: ctx.req.param("id") });
  return ctx.json(out, out.status || 200, { "cache-control": "no-store" });
});

// ---------------- helpers ----------------
async function notifyOwnerTelegram(env, text) {
  try {
    const token = String((env && env.TELEGRAM_BOT_TOKEN) || "").trim();
    const chat = String((env && env.TELEGRAM_CHAT_ID) || "").split(",")[0].trim();
    if (!token || !chat) return false;
    return await sendTelegram(token, chat, text);
  } catch (_) { return false; }
}
async function sendTelegram(botToken, chatId, text) {
  try {
    const resp = await fetch("https://api.telegram.org/bot" + botToken + "/sendMessage", {
      method: "POST",
      headers: { "Content-Type": "application/json", "User-Agent": "OpsHub" },
      body: JSON.stringify({ chat_id: chatId, text: String(text).slice(0, 4000) }),
    });
    if (!resp.ok) {
      console.error("Telegram send rejected:", resp.status);
      return false;
    }
    const result = await resp.json().catch(() => null);
    if (!result || result.ok !== true) {
      console.error("Telegram send returned non-ok response:", JSON.stringify(result).slice(0, 300));
      return false;
    }
    return true;
  } catch (e) {
    console.error("Failed to send Telegram reply:", e);
    return false;
  }
}

async function ghGet(path, token) {
  const r = await fetch("https://api.github.com" + path, {
    headers: {
      Authorization: "token " + token,
      Accept: "application/vnd.github+json",
      "User-Agent": "OpsHub",
    },
    signal: AbortSignal.timeout(7000),
  });
  if (!r.ok) throw new Error("github " + r.status + " " + path);
  return r.json();
}

function errorName(e) {
  return e && e.name ? e.name : "network error";
}
// GitHub accepts at most ten top-level client_payload properties and rejects
// anything richer with HTTP 422 ("No more than 10 properties are allowed").
// Both the dashboard launch and the scheduler used to send twelve or thirteen,
// so every real studio dispatch failed while unit tests, which stub fetch,
// passed. Extra fields are nested under `meta`, which studios also receive in
// HUB_PAYLOAD, and the safety flags stay at the top level.
const DISPATCH_PAYLOAD_MAX = 10;
function packDispatchPayload(payload) {
  const source = payload && typeof payload === "object" ? payload : {};
  const entries = Object.entries(source);
  if (entries.length <= DISPATCH_PAYLOAD_MAX) return { ...source };
  const head = Object.fromEntries(entries.slice(0, DISPATCH_PAYLOAD_MAX - 1));
  head.meta = Object.fromEntries(entries.slice(DISPATCH_PAYLOAD_MAX - 1));
  return head;
}

async function dispatchGitHubDetailed(token, repo, eventType, payload) {
  let last = "";
  const clientPayload = packDispatchPayload(payload);
  for (let attempt = 1; attempt <= 3; attempt++) {
    try {
      const resp = await fetch(
        "https://api.github.com/repos/ParadisLabs/" + repo + "/dispatches",
        {
          method: "POST",
          headers: {
            Authorization: "token " + token,
            Accept: "application/vnd.github+json",
            "Content-Type": "application/json",
            "User-Agent": "OpsHub",
          },
          body: JSON.stringify({ event_type: eventType, client_payload: clientPayload }),
          signal: AbortSignal.timeout(10000),
        }
      );
      if (resp.ok) return { ok: true, status: resp.status, attempts: attempt };
      // GitHub explains a rejected dispatch in the body; discarding it left
      // "HTTP 422" as the only clue about a real production failure.
      let detail = "HTTP " + resp.status;
      try {
        const raw = await resp.text();
        const parsed = JSON.parse(raw);
        if (parsed && parsed.message) {
          detail += ": " + String(parsed.message).replace(/\s+/g, " ").slice(0, 200);
        }
      } catch (_) { /* keep the status */ }
      last = detail;
      if (resp.status < 500 && resp.status !== 429) return { ok: false, status: resp.status, error: last, attempts: attempt };
    } catch (e) { last = errorName(e); }
    if (attempt < 3) await new Promise((resolve) => setTimeout(resolve, 200 * attempt));
  }
  return { ok: false, error: last || "dispatch failed", attempts: 3 };
}
async function dispatchGitHub(token, repo, eventType, payload) {
  return (await dispatchGitHubDetailed(token, repo, eventType, payload)).ok;
}

async function callGroq(groqKey, messages) {
  const groqResp = await fetch("https://api.groq.com/openai/v1/chat/completions", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: "Bearer " + groqKey,
      "User-Agent": "OpsHub",
    },
    body: JSON.stringify({
      model: "openai/gpt-oss-120b",
      messages,
      max_tokens: 500,
    }),
  });
  const data = await groqResp.json();
  if (data.choices && data.choices[0] && data.choices[0].message) {
    return data.choices[0].message.content;
  }
  console.error("Groq error:", JSON.stringify(data).slice(0, 400));
  return null;
}

async function kvGet(db, k) {
  const row = await db.prepare("SELECT v FROM kv WHERE k = ?").bind(k).first();
  return row ? row.v : null;
}

async function kvSet(db, k, v) {
  await db
    .prepare("INSERT INTO kv(k,v) VALUES(?,?) ON CONFLICT(k) DO UPDATE SET v=excluded.v")
    .bind(k, typeof v === "string" ? v : JSON.stringify(v))
    .run();
}

async function globalStopEnabled(db) {
  if (!db) return false;
  const value = await kvGet(db, "global_stop");
  return value === "true" || value === "1";
}

async function setGlobalStop(db, enabled) {
  await kvSet(db, "global_stop", enabled ? "true" : "false");
  return enabled;
}

// --- per-project operator intent ------------------------------------------
// Persisted in D1 so a redeploy, isolate restart or scheduler sweep cannot
// quietly reactivate a project the operator paused or stopped.
async function readProjectIntent(db, projectId) {
  if (!db || !projectId) return normalizeIntent(null);
  try {
    return normalizeIntent(await kvGet(db, intentKey(projectId)));
  } catch (e) {
    return normalizeIntent(null);
  }
}

async function readProjectIntents(db) {
  const intents = {};
  for (const project of PROJECTS) intents[project.id] = await readProjectIntent(db, project.id);
  return intents;
}

async function dispatchBlockedByProject(db, repo) {
  const project = projectForRepo(repo);
  if (!project || !db) return null;
  const intent = await readProjectIntent(db, project.id);
  const reason = intentBlock(intent);
  return reason ? { error: reason, project: project.id, state: intent.state } : null;
}

// A connection counts only after a successful live verification, so these
// helpers read the persisted status rather than the presence of a secret.
async function verifiedProviderIds(db) {
  if (!db) return [];
  try {
    await connections.ensure(db);
    const rows = await db.prepare("SELECT provider FROM connections WHERE status = 'verified'").all();
    return (rows.results || []).map((row) => String(row.provider));
  } catch (e) {
    return [];
  }
}

async function projectCapabilities(db, repo) {
  const project = projectForRepo(repo) || projectById(repo);
  if (!project) return null;
  return projectConnectionReadiness(project.id, await verifiedProviderIds(db));
}

function capabilityWarnings(readiness) {
  if (!readiness || readiness.ready) return [];
  const missing = [...(readiness.required_missing || [])];
  for (const group of readiness.any_of_missing || []) missing.push(group.join(" or "));
  return missing.length ? ["unverified providers: " + missing.join(", ")] : [];
}

async function loadLifecycle(db) {
  const [intents, jobs, productions] = await Promise.all([
    readProjectIntents(db),
    db.prepare("SELECT job_id, service, status, detail, created_at, updated_at FROM jobs ORDER BY updated_at DESC LIMIT 200").all(),
    db.prepare("SELECT job_id, studio, topic, status, created_at, updated_at FROM productions ORDER BY updated_at DESC LIMIT 100").all(),
  ]);
  return buildLifecycle({
    intents,
    jobs: jobs.results || [],
    productions: productions.results || [],
  });
}

// R2 access lives in ./files.js: the old helpers here used Buffer, which does
// not exist in the Workers runtime, so they would have thrown on first use.

// ---------------- D1: tables ----------------
// DDL used to run on every dashboard request. Memoised per database binding so
// a warm isolate pays for schema checks once, and a failure is retried rather
// than cached forever.
const TABLES_READY = new WeakMap();
async function ensureTables(db) {
  const ready = TABLES_READY.get(db);
  if (ready) return ready;
  const run = _ensureTables(db).catch((e) => {
    TABLES_READY.delete(db);
    throw e;
  });
  TABLES_READY.set(db, run);
  return run;
}

async function _ensureTables(db) {
  await db
    .prepare(
      "CREATE TABLE IF NOT EXISTS dispatched (id INTEGER PRIMARY KEY AUTOINCREMENT, dedup_key TEXT UNIQUE, repo TEXT, series TEXT, episode TEXT, dispatched_at TEXT)"
    )
    .run();
  await db
    .prepare(
      "CREATE TABLE IF NOT EXISTS events (event_id TEXT PRIMARY KEY, type TEXT, payload TEXT, received_at INTEGER)"
    )
    .run();
  await db
    .prepare(
      "CREATE TABLE IF NOT EXISTS reminders (id INTEGER PRIMARY KEY AUTOINCREMENT, chat_id TEXT NOT NULL, text TEXT NOT NULL, due_at INTEGER NOT NULL, repeat_h INTEGER DEFAULT 0, active INTEGER DEFAULT 1, created_at TEXT)"
    )
    .run();
  await db.prepare("CREATE TABLE IF NOT EXISTS kv (k TEXT PRIMARY KEY, v TEXT)").run();
  await db
    .prepare(
      "CREATE TABLE IF NOT EXISTS tgacks (id INTEGER PRIMARY KEY AUTOINCREMENT, target TEXT NOT NULL, data TEXT NOT NULL, chat_id TEXT, message_id TEXT, created_at INTEGER, UNIQUE(target, message_id, data))"
    )
    .run();
  // Inbound Telegram update ledger. Telegram retries an update when the webhook
  // answer is slow, so the same update must never run a command twice.
  await db
    .prepare(
      "CREATE TABLE IF NOT EXISTS telegram_updates (dedup_key TEXT PRIMARY KEY, update_id INTEGER, kind TEXT NOT NULL, chat_id TEXT, received_at INTEGER NOT NULL, duplicates INTEGER NOT NULL DEFAULT 0)"
    )
    .run();
  await db.prepare("CREATE INDEX IF NOT EXISTS idx_telegram_updates_received ON telegram_updates(received_at DESC)").run();
  await db
    .prepare(
      "CREATE TABLE IF NOT EXISTS jobs (job_id TEXT PRIMARY KEY, service TEXT, kind TEXT, status TEXT, detail TEXT, url TEXT, created_at INTEGER, updated_at INTEGER)"
    )
    .run();
  await db
    .prepare(
      "CREATE TABLE IF NOT EXISTS productions (job_id TEXT PRIMARY KEY, studio TEXT NOT NULL, topic TEXT, status TEXT NOT NULL, stage TEXT, progress INTEGER DEFAULT 0, detail TEXT, output TEXT, qa TEXT, approved_at INTEGER, created_at INTEGER, updated_at INTEGER)"
    )
    .run();
  await db
    .prepare(
      "CREATE TABLE IF NOT EXISTS platform_posts (id TEXT PRIMARY KEY, episode_id TEXT NOT NULL, studio TEXT NOT NULL, platform TEXT NOT NULL, channel_key TEXT NOT NULL, visibility TEXT NOT NULL, status TEXT NOT NULL, idempotency_key TEXT NOT NULL UNIQUE, external_post_id TEXT, permalink TEXT, attempt_count INTEGER DEFAULT 0, last_error TEXT, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL, published_at INTEGER)"
    )
    .run();
  await db.prepare("CREATE INDEX IF NOT EXISTS idx_platform_posts_episode ON platform_posts(episode_id)").run();
  await db.prepare("CREATE INDEX IF NOT EXISTS idx_platform_posts_platform_channel ON platform_posts(platform, channel_key)").run();
  await ensureScheduleTables(db);
  // Deal decisions, research provenance and the publishing-request message are
  // additive: existing rows keep working and nothing is rewritten in place.
  await db.prepare("CREATE TABLE IF NOT EXISTS deal_decisions (deal_id TEXT PRIMARY KEY, decision TEXT NOT NULL, operator TEXT, note TEXT, decided_at INTEGER NOT NULL)").run();
  // Append-only operator history shared by the dashboard and the Telegram webhook.
  await db.prepare("CREATE TABLE IF NOT EXISTS deal_transitions (id INTEGER PRIMARY KEY AUTOINCREMENT, deal_id TEXT NOT NULL, from_state TEXT, to_state TEXT NOT NULL, source TEXT NOT NULL, actor TEXT, note TEXT, delivery TEXT NOT NULL DEFAULT 'recorded', event_key TEXT NOT NULL UNIQUE, occurred_at INTEGER NOT NULL)").run();
  await db.prepare("CREATE INDEX IF NOT EXISTS idx_deal_transitions_deal ON deal_transitions(deal_id, occurred_at)").run();
  await db.prepare("CREATE TABLE IF NOT EXISTS deal_drafts (deal_id TEXT PRIMARY KEY, draft TEXT NOT NULL, updated_by TEXT, updated_at INTEGER NOT NULL)").run();
  await db.prepare("CREATE TABLE IF NOT EXISTS deal_archives (deal_id TEXT PRIMARY KEY, archived_by TEXT, reason TEXT, archived_at INTEGER NOT NULL)").run();
  await db.prepare("CREATE TABLE IF NOT EXISTS research_jobs (id TEXT PRIMARY KEY, query TEXT NOT NULL, project TEXT NOT NULL, status TEXT NOT NULL, mode TEXT, source_count INTEGER DEFAULT 0, error TEXT, created_at INTEGER NOT NULL, finished_at INTEGER)").run();
  await db.prepare("CREATE TABLE IF NOT EXISTS research_sources (id TEXT PRIMARY KEY, job_id TEXT NOT NULL, url TEXT NOT NULL, final_url TEXT, title TEXT, content_type TEXT, excerpt TEXT, characters INTEGER, content_hash TEXT, discovered_by TEXT, retrieved_at INTEGER)").run();
  await db.prepare("CREATE INDEX IF NOT EXISTS idx_research_sources_job ON research_sources(job_id)").run();
  // Media library: search cache, deduplicated assets and R2 staging records.
  await ensureMediaTables(db);
  // ICC signals: the dashboard copy of every setup the engine already sent to
  // Telegram. Additive; an environment without rows simply shows none.
  await ensureSignalTables(db);
  // Secondary-user trade notices: a user flags a signal for the owner to review.
  // Additive; an environment without rows simply shows none.
  await db.prepare(`CREATE TABLE IF NOT EXISTS icc_trade_notices (
     id TEXT PRIMARY KEY,
     signal_id TEXT,
     symbol TEXT NOT NULL,
     timeframe TEXT,
     direction INTEGER,
     entry REAL, sl REAL, tp REAL,
     note TEXT,
     submitted_by TEXT NOT NULL,
     submitted_at INTEGER NOT NULL,
     status TEXT NOT NULL DEFAULT 'pending',
     reviewed_by TEXT,
     reviewed_at INTEGER,
     review_note TEXT
   )`).run();
  await db.prepare("CREATE INDEX IF NOT EXISTS idx_icc_trade_notices_status ON icc_trade_notices(status, submitted_at DESC)").run();
  // Generalized notices: any engine can flag an item for owner review. Additive;
  // an environment without rows simply shows none. ICC trade notices remain for
  // backward compatibility.
  await db.prepare(`CREATE TABLE IF NOT EXISTS notices (
     id TEXT PRIMARY KEY,
     engine TEXT NOT NULL,
     item_type TEXT,
     item_id TEXT,
     title TEXT,
     details TEXT,
     note TEXT,
     submitted_by TEXT NOT NULL,
     submitted_at INTEGER NOT NULL,
     status TEXT NOT NULL DEFAULT 'pending',
     reviewed_by TEXT,
     reviewed_at INTEGER,
     review_note TEXT
   )`).run();
  await db.prepare("CREATE INDEX IF NOT EXISTS idx_notices_engine_status ON notices(engine, status, submitted_at DESC)").run();
  // Signal outcomes, outcome history and imported fills: additive tables, so a
  // database that predates them simply starts empty.
  await ensureOutcomeTables(db);
  // Operator notification ledger and the separate paper-trade management plan.
  await ensureNotificationTables(db);
  await ensurePaperTradeTables(db);
  for (const [column, type] of [["owner_message", "TEXT"], ["decided_by", "TEXT"], ["decided_at", "INTEGER"]]) {
    const info = await db.prepare("PRAGMA table_info(platform_posts)").all();
    if (!(info.results || []).some((row) => row.name === column)) {
      await db.prepare("ALTER TABLE platform_posts ADD COLUMN " + column + " " + type).run();
    }
  }
}

// ---------------- settings: location + timezone ----------------
async function getSettings(db) {
  try {
    const raw = await kvGet(db, "settings");
    if (raw) return { ...DEFAULT_SETTINGS, ...JSON.parse(raw) };
  } catch (e) { /* fall through to defaults */ }
  return { ...DEFAULT_SETTINGS };
}

async function saveSettings(db, patch) {
  const cur = await getSettings(db);
  const next = { ...cur, ...patch };
  await kvSet(db, "settings", next);
  return next;
}

function tzValid(tz) {
  try {
    new Intl.DateTimeFormat("en-GB", { timeZone: tz });
    return true;
  } catch (e) {
    return false;
  }
}

// ---------------- time (all local, per settings) ----------------
function pad2(n) {
  return String(n).padStart(2, "0");
}

function localEpochParts(d, tz) {
  const p = new Intl.DateTimeFormat("en-GB", {
    timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit",
    hour: "2-digit", minute: "2-digit", hourCycle: "h23",
  }).formatToParts(d).reduce((a, x) => ((a[x.type] = x.value), a), {});
  return {
    y: parseInt(p.year, 10), mo: parseInt(p.month, 10), d: parseInt(p.day, 10),
    h: parseInt(p.hour, 10) % 24, mi: parseInt(p.minute, 10),
  };
}

function localParts(d, tz) {
  const p = localEpochParts(d, tz);
  return {
    date: `${p.y}-${pad2(p.mo)}-${pad2(p.d)}`,
    hour: p.h,
    hhmm: `${pad2(p.h)}:${pad2(p.mi)}`,
    weekday: new Intl.DateTimeFormat("en-GB", { timeZone: tz, weekday: "short" }).format(d),
  };
}

// wall-clock "YYYY-MM-DD HH:MM" in tz → epoch seconds
function zonedTimeToEpoch(str, tz) {
  const m = String(str).match(/^(\d{4})-(\d{1,2})-(\d{1,2})[ T](\d{1,2}):(\d{2})$/);
  if (!m) return null;
  const want = Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], 0);
  let guess = want;
  for (let i = 0; i < 3; i++) {
    const p = localEpochParts(new Date(guess), tz);
    const got = Date.UTC(p.y, p.mo - 1, p.d, p.h, p.mi, 0);
    const diff = want - got;
    if (diff === 0) break;
    guess += diff;
  }
  return Math.floor(guess / 1000);
}

function zonedDayStart(nowMs, tz) {
  const p = localEpochParts(new Date(nowMs), tz);
  return zonedTimeToEpoch(`${p.y}-${pad2(p.mo)}-${pad2(p.d)} 00:00`, tz);
}

function fmtClock(epoch, tz) {
  const p = localEpochParts(new Date(epoch * 1000), tz);
  return `${pad2(p.h)}:${pad2(p.mi)}`;
}

function fmtDayClock(epoch, tz) {
  const p = localEpochParts(new Date(epoch * 1000), tz);
  return `${pad2(p.d)}.${pad2(p.mo)} ${pad2(p.h)}:${pad2(p.mi)}`;
}

// ---------------- HMAC (events from studios / icc-engine) ----------------
function telegramChatAllowed(env, chatId) {
  const allowed = String((env && env.TELEGRAM_CHAT_ID) || "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
  if (!allowed.length) return true; // development only; production is rejected below
  return allowed.includes(String(chatId));
}

// Production may never run an open webhook or an unallowlisted chat.
function telegramProductionError(env) {
  const production = String((env && env.ENVIRONMENT) || "").trim().toLowerCase() === "production";
  if (!production) return null;
  const required = ["TELEGRAM_BOT_TOKEN", "TELEGRAM_WEBHOOK_SECRET", "TELEGRAM_CHAT_ID"];
  return required.filter((k) => !String((env && env[k]) || "").trim());
}

function timingSafeStringEqual(a, b) {
  const left = String(a || "");
  const right = String(b || "");
  let diff = left.length ^ right.length;
  const size = Math.max(left.length, right.length);
  for (let i = 0; i < size; i++) {
    diff |= (left.charCodeAt(i) || 0) ^ (right.charCodeAt(i) || 0);
  }
  return diff === 0;
}

// Telegram retries an update when it does not receive an answer quickly, so the
// webhook must recognise the same update before it runs any side effect.
function telegramUpdateKey(update) {
  // Telegram always sends update_id and repeats it on a retry. Callback ids are
  // the stable fallback for an internal replay. Without either there is no
  // identifier to dedupe, so the update is handled once per request.
  if (update && update.update_id !== undefined && update.update_id !== null) {
    return `u:${String(update.update_id)}`;
  }
  if (update && update.callback_query && update.callback_query.id) {
    return `cb:${String(update.callback_query.id)}`;
  }
  return "";
}

async function recordTelegramUpdate(db, { update, raw, kind, chatId }) {
  const key = telegramUpdateKey(update, raw);
  if (!key) return { stored: true, key: "" };
  const updateId = update && Number.isFinite(Number(update.update_id)) ? Number(update.update_id) : null;
  const res = await db.prepare(
    "INSERT OR IGNORE INTO telegram_updates (dedup_key, update_id, kind, chat_id, received_at, duplicates) VALUES (?,?,?,?,?,0)"
  ).bind(key, updateId, String(kind || "other"), String(chatId === undefined || chatId === null ? "" : chatId), Math.floor(Date.now() / 1000)).run();
  const stored = Number((res.meta && res.meta.changes) || 0) > 0;
  if (!stored) {
    await db.prepare("UPDATE telegram_updates SET duplicates = duplicates + 1 WHERE dedup_key = ?").bind(key).run();
  }
  return { stored, key };
}

function maskChatId(value) {
  const text = String(value === undefined || value === null ? "" : value);
  if (!text) return "";
  return text.length <= 3 ? "***" : "***" + text.slice(-3);
}

async function verifySignature(rawBody, header, secret) {
  if (!secret) return false;
  if (!header) return false;
  const enc = new TextEncoder();
  const key = await crypto.subtle.importKey(
    "raw", enc.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]
  );
  const sig = await crypto.subtle.sign("HMAC", key, enc.encode(rawBody));
  const hex = [...new Uint8Array(sig)].map((b) => b.toString(16).padStart(2, "0")).join("");
  const expected = "sha256=" + hex;
  if (header.length !== expected.length) return false;
  let diff = 0;
  for (let i = 0; i < header.length; i++) diff |= header.charCodeAt(i) ^ expected.charCodeAt(i);
  return diff === 0;
}

async function requireHubSignature(ctx, rawBody) {
  const secret = String(ctx.env.HUB_WEBHOOK_SECRET || "");
  if (!secret) return ctx.json(HTTP_UNAVAILABLE, 503);
  const checked = await checkSignedWrite({
    verifySignature,
    raw: rawBody,
    signature: ctx.req.header("x-hub-signature-256") || "",
    timestamp: ctx.req.header("x-hub-timestamp") || "",
    secret,
  });
  if (!checked.ok) return ctx.json({ error: checked.error || "invalid signature" }, 401);
  return null;
}

async function requireCronSignature(ctx, rawBody) {
  const secret = String(ctx.env.HUB_CRON_SECRET || "");
  if (!secret) return ctx.json({ error: "hub cron authentication is not configured" }, 503);
  const valid = await verifySignature(
    rawBody,
    ctx.req.header("x-hub-cron-signature") || "",
    secret
  );
  if (!valid) return ctx.json({ error: "invalid cron signature" }, 401);
  return null;
}

function requireOperator(ctx) {
  return dashboardAuthResponse(ctx);
}

async function storeEvent(db, body) {
  const eventId = body.event_id ||
    (body.type ? body.type + ":" + Math.random().toString(36).slice(2, 12) : null);
  if (!eventId || !body.type) return { stored: false, reason: "no event_id/type" };
  const res = await db
    .prepare(
      "INSERT OR IGNORE INTO events (event_id, type, payload, received_at) VALUES (?, ?, ?, ?)"
    )
    .bind(eventId, body.type, JSON.stringify(body), Math.floor(Date.now() / 1000))
    .run();
  const changed = res.meta && (res.meta.changes ?? 0);
  return { stored: changed > 0 };
}

// ---------------- D1: reminders ----------------
function normChat(v) {
  const n = Number(v);
  return Number.isFinite(n) ? String(Math.trunc(n)) : String(v);
}

async function addReminder(db, chatId, text, hours, repeatH, dueOverride) {
  const due = dueOverride != null
    ? Math.floor(dueOverride)
    : Math.floor(Date.now() / 1000) + Math.floor(hours * 3600);
  const repeat = repeatH > 0 ? Math.floor(repeatH) : 0;
  const res = await db
    .prepare(
      "INSERT INTO reminders (chat_id, text, due_at, repeat_h, active, created_at) VALUES (?, ?, ?, ?, 1, ?)"
    )
    .bind(normChat(chatId), text, due, repeat, new Date().toISOString())
    .run();
  return { id: res.meta && res.meta.last_row_id, due };
}

async function listReminders(db, chatId) {
  const rs = await db
    .prepare(
      "SELECT id, text, due_at, repeat_h FROM reminders WHERE active = 1 AND CAST(chat_id AS REAL) = CAST(? AS REAL) ORDER BY due_at ASC LIMIT 30"
    )
    .bind(chatId)
    .all();
  return rs.results || [];
}

async function deleteReminder(db, chatId, id) {
  const row = await db
    .prepare(
      "SELECT id, text FROM reminders WHERE id = ? AND CAST(chat_id AS REAL) = CAST(? AS REAL) AND active = 1"
    )
    .bind(id, chatId)
    .first();
  if (!row) return null;
  await db
    .prepare(
      "UPDATE reminders SET active = 0 WHERE id = ? AND CAST(chat_id AS REAL) = CAST(? AS REAL)"
    )
    .bind(id, chatId)
    .run();
  return row;
}

function repeatLabel(repeatH) {
  if (!repeatH) return "";
  if (repeatH % 168 === 0 && repeatH >= 168) return ` every ${repeatH / 168}w`;
  if (repeatH % 24 === 0) return ` daily${repeatH > 24 ? ` every ${repeatH / 24}d` : ""}`;
  return ` every ${repeatH}h`;
}

function fmtDue(dueAt, settings) {
  const delta = dueAt - Math.floor(Date.now() / 1000);
  const clock = `${fmtClock(dueAt, settings.tz)} ${settings.place} time`;
  if (delta <= 0) return `due now · was ${clock}`;
  const h = Math.floor(delta / 3600);
  const m = Math.floor((delta % 3600) / 60);
  if (h >= 48) return `in ${Math.floor(h / 24)}d · ${fmtDayClock(dueAt, settings.tz)}`;
  if (h > 0) return `in ${h}h ${m}m · ${clock}`;
  return `in ${m}m · ${clock}`;
}

function remindersText(rows, settings) {
  if (!rows.length) {
    return "Active reminders:\n(none)\n\nSet one with:\n/remind 48 <text> — one-shot in 48h\n/remind 24 every <text> — repeats every 24h\nor just say e.g. \"remind me every day at 08:00 to check the studios\"";
  }
  const lines = rows.map(
    (r) => `#${r.id} ${fmtDue(r.due_at, settings)}${repeatLabel(r.repeat_h)} — ${r.text}`
  );
  return "Active reminders:\n" + lines.join("\n") + "\n\nCancel: /delete <id>";
}

// ---------------- chat memory ----------------
async function getChatLog(db, chatId) {
  try {
    const raw = await kvGet(db, "chatlog:" + normChat(chatId));
    const arr = raw ? JSON.parse(raw) : [];
    return Array.isArray(arr) ? arr : [];
  } catch (e) {
    return [];
  }
}

async function pushChatLog(db, chatId, role, text) {
  try {
    const log = await getChatLog(db, chatId);
    log.push({ r: role, t: String(text).slice(0, 300) });
    while (log.length > 8) log.shift();
    await kvSet(db, "chatlog:" + normChat(chatId), log);
  } catch (e) { /* memory is best-effort */ }
}

// ---------------- weather (open-meteo, free, keyless) ----------------
function wmo(code) {
  if (code === 0) return { i: "☀️", t: "clear" };
  if (code <= 2) return { i: "🌤", t: "partly cloudy" };
  if (code === 3) return { i: "☁️", t: "overcast" };
  if (code === 45 || code === 48) return { i: "🌫", t: "fog" };
  if (code >= 51 && code <= 67) return { i: "🌧", t: "rain/showers" };
  if (code >= 71 && code <= 77) return { i: "🌨", t: "snow" };
  if (code >= 80 && code <= 82) return { i: "🌦", t: "showers" };
  if (code >= 85 && code <= 86) return { i: "🌨", t: "snow showers" };
  if (code >= 95) return { i: "⛈", t: "thunderstorm" };
  return { i: "•", t: "" };
}

function feelFor(maxC) {
  if (maxC >= 32) return "hot — plan outdoor stuff early or late";
  if (maxC >= 24) return "warm — good for outdoor plans";
  if (maxC >= 16) return "mild — fine to be outside";
  if (maxC >= 8) return "cold — dress warm, indoor-friendly day";
  return "freezing — keep plans indoors";
}

/**
 * One weather read, independent of every telemetry source.
 *
 * A D1 observation younger than the TTL is reused; otherwise Open-Meteo is
 * asked with a bounded timeout and one retry. A failure falls back to a
 * labelled cached observation or reports an explicit unavailable state. The
 * function never throws and never fabricates a reading.
 */
async function loadWeather(env, settings) {
  const now = Math.floor(Date.now() / 1000);
  const s = weatherSettings(settings);
  let cached = null;
  if (env.DB) {
    try {
      const raw = await kvGet(env.DB, "weather");
      const parsed = raw ? JSON.parse(raw) : null;
      if (parsed && parsed.today && parsed.lat === s.lat && parsed.tz === s.tz) {
        cached = { observation: parsed, cached_at: Number(parsed.t) || 0 };
      }
    } catch (e) { /* a cache read is best-effort */ }
  }
  if (cached && now - cached.cached_at < WEATHER_TTL_S) {
    const fresh = weatherView({ result: { ok: true, observation: cached.observation }, cached: null, now });
    return { ...fresh, state: "cached", reason: "fresh cached observation", source: "d1-cache", age_s: Math.max(0, now - cached.cached_at) };
  }
  const result = await fetchWeather(s, { timeoutMs: WEATHER_TIMEOUT_MS, retries: WEATHER_RETRIES });
  if (result.ok) {
    if (env.DB) {
      try { await kvSet(env.DB, "weather", result.observation); } catch (e) { /* cache best-effort */ }
    }
    return weatherView({ result, cached: null, now });
  }
  return weatherView({ result, cached, now });
}

// Telegram and the daily report still want the observation itself.
async function getWeather(ctx, settings) {
  const view = await loadWeather(ctx.env, settings);
  return view.observation || null;
}

function weatherLine(w, settings) {
  if (!w || !w.today) return null;
  const now = w.cur ? `${Math.round(w.cur.temperature_2m)}°C ${wmo(w.cur.weather_code).t}` : null;
  return (
    `🌡 ${now ? now + " · " : ""}today ${Math.round(w.today.max)}°/${Math.round(w.today.min)}° ` +
    `${wmo(w.today.code).i} ${feelFor(w.today.max)} · rain ${w.today.rain}%` +
    ` (tomorrow ${Math.round(w.tom.max)}°/${Math.round(w.tom.min)}°, rain ${w.tom.rain}%)`
  );
}

async function weatherTextCmd(ctx, settings) {
  const w = await getWeather(ctx, settings);
  if (!w) return `Weather unavailable right now (checked ${settings.lat}, ${settings.lon} — ${settings.place}).`;
  const now = w.cur
    ? `Now: ${Math.round(w.cur.temperature_2m)}°C, ${wmo(w.cur.weather_code).t}, wind ${Math.round(w.cur.wind_speed_10m)} km/h`
    : "";
  const day = (lbl, d) =>
    `${lbl}: ${Math.round(d.max)}°/${Math.round(d.min)}° ${wmo(d.code).i} ${wmo(d.code).t}, rain ${d.rain}% — ${feelFor(d.max)}`;
  return `Weather for ${settings.place}:\n${now}\n${day("Today", w.today)}\n${day("Tomorrow", w.tom)}`;
}

// ---------------- Forex Factory calendar ----------------
// Delegated to markets.js: date + UTC time must be combined. The whole weekly
// feed used to land at local midnight because only the date was parsed.
const parseFF = parseForexFactory;

async function getFF(ctx, force) {
  const db = ctx.env.DB;
  if (!force) {
    try {
      const raw = await kvGet(db, "ffcal");
      if (raw) {
        const c = JSON.parse(raw);
        if (Date.now() / 1000 - c.t < FF_TTL_S && c.events?.length) return c.events;
      }
    } catch (e) { /* refetch */ }
  }
  try {
    const r = await fetch(
      "https://nfs.faireconomy.media/ff_calendar_thisweek.xml",
      { signal: AbortSignal.timeout(10000), headers: { "User-Agent": "OpsHub/3.0" } }
    );
    const xml = await r.text();
    const events = parseFF(xml);
    if (events.length) {
      try { await kvSet(db, "ffcal", { t: Date.now() / 1000, events }); } catch (e) {}
      return events;
    }
  } catch (e) { /* fall back to stale cache */ }
  try {
    const raw = await kvGet(db, "ffcal");
    if (raw) return JSON.parse(raw).events || [];
  } catch (e) {}
  return [];
}

function ffEventLine(e, settings) {
  const cur = CURRENCIES[e.country] || "";
  const time = fmtClock(e.ts, settings.tz);
  const bits = [];
  if (e.actual) bits.push(`actual ${e.actual}`);
  if (e.forecast) bits.push(`f ${e.forecast}`);
  if (e.previous) bits.push(`p ${e.previous}`);
  const suffix = bits.length ? ` (${bits.join(" · ")})` : "";
  const flag = e.impact === "High" ? "🚨" : e.impact === "Medium" ? "🟡" : "⚪️";
  return `• ${time} ${cur || e.country} — ${e.title} ${flag}${e.impact ? ` ${e.impact}` : ""}${suffix}`;
}

function sameLocalDay(epoch, tz) {
  return localParts(new Date(epoch * 1000), tz).date === localParts(new Date(), tz).date;
}

async function newsBlock(ctx, settings, opts) {
  opts = opts || {};
  const events = await getFF(ctx, opts.force);
  const now = Math.floor(Date.now() / 1000);
  const upcoming = events
    .filter((e) => e.ts >= now && (!opts.todayOnly || sameLocalDay(e.ts, settings.tz)))
    .slice(0, opts.limit || 6);
  const released = events
    .filter((e) => e.ts < now && e.actual && (!opts.todayOnly || sameLocalDay(e.ts, settings.tz)))
    .slice(-3);
  let out = "📰 Forex news (times in " + settings.place + " time):\n";
  if (upcoming.length) {
    out += "Upcoming:\n" + upcoming.map((e) => ffEventLine(e, settings)).join("\n") + "\n";
  }
  if (released.length) {
    out += "Just released:\n" + released.map((e) => ffEventLine(e, settings)).join("\n");
  }
  if (!upcoming.length && !released.length) out += "(no events found)";
  return out;
}

// 45 minutes before every High-impact event → one alert per event, ever.
async function newsAlerts(ctx) {
  const db = ctx.env.DB;
  const settings = await getSettings(db);
  const now = Math.floor(Date.now() / 1000);
  const events = await getFF(ctx);
  let sent = 0;
  for (const e of events) {
    if (e.impact !== "High") continue;
    const delta = e.ts - now;
    if (delta <= 0 || delta > 45 * 60) continue;

    const base = e.ts + ":" + e.title.slice(0, 40);
    const alertKey = "ffalert:" + base;
    const guardKey = "fficcguard:" + base;
    const cur = CURRENCIES[e.country] || e.country;

    // Telegram alert and ICC guard dispatch are independent. If either side
    // fails, its own key remains unset and the next 5m sweep retries it.
    try {
      if (!(await kvGet(db, alertKey))) {
        const mins = Math.round(delta / 60);
        const bits = [];
        if (e.forecast) bits.push(`Forecast ${e.forecast}`);
        if (e.previous) bits.push(`Prev ${e.previous}`);
        const text =
          `🚨 HIGH IMPACT in ${mins}m (${fmtClock(e.ts, settings.tz)} ${settings.place})\n` +
          `${cur} — ${e.title}\n` +
          (bits.length ? bits.join(" · ") + "\n" : "") +
          `Avoid new entries until after the release. ICC will enforce a temporary entry blackout and resume after the release buffer.`;
        const botToken = ctx.env.TELEGRAM_BOT_TOKEN;
        const ownerRow = await kvGet(db, "report_owner");
        const owner = ownerRow ? JSON.parse(ownerRow).chat : null;
        if (botToken && owner) {
          const delivered = await sendTelegram(botToken, owner, text);
          if (delivered) {
            await kvSet(db, alertKey, now);
            sent++;
          } else {
            console.error("Pre-news Telegram alert not delivered; will retry:", e.title);
          }
        }
      }

      if (!(await globalStopEnabled(db)) && !(await kvGet(db, guardKey))) {
        const token = ctx.env.HUB_GITHUB_TOKEN;
        if (!token) {
          console.error("Pre-news ICC guard dispatch skipped: HUB_GITHUB_TOKEN unavailable");
        } else {
          const ok = await dispatchGitHub(token, "icc-engine", "icc.news_guard", {
            reason: "pre-news guard",
            currency: cur,
            event: e.title,
            event_ts: e.ts,
          });
          if (ok) {
            await kvSet(db, guardKey, now);
          } else {
            console.error("Pre-news ICC guard dispatch failed; will retry next sweep:", e.title);
          }
        }
      }
    } catch (e2) {
      console.error("Pre-news event processing failed; will retry next sweep:", e.title, e2);
    }
  }
  try {
    await db
      .prepare("DELETE FROM kv WHERE (k LIKE 'ffalert:%' OR k LIKE 'fficcguard:%') AND CAST(v AS INTEGER) < ?")
      .bind(now - 43200)
      .run();
  } catch (e) { /* pruning best-effort */ }
  return sent;
}

// ---------------- post-release follow-up ----------------
// One follow-up per High-impact event ~2min after it lands: the actual number,
// the surprise direction, the pairs to trade on it, and a live engine scan
// whose setup cards carry the concrete entry/SL/TP levels.
const TRADE_PAIRS = {
  USD: ["EUR/USD", "GBP/USD", "XAU/USD", "USD/JPY"],
  EUR: ["EUR/USD", "EUR/GBP", "EUR/JPY"],
  GBP: ["GBP/USD", "EUR/GBP", "GBP/JPY"],
  JPY: ["USD/JPY", "EUR/JPY", "GBP/JPY"],
  AUD: ["AUD/USD", "AUD/JPY", "EUR/AUD"],
  NZD: ["NZD/USD", "NZD/JPY", "EUR/NZD"],
  CAD: ["USD/CAD", "CAD/JPY", "EUR/CAD"],
  CHF: ["USD/CHF", "EUR/CHF", "GBP/CHF"],
  CNY: ["USD/CNH", "AUD/USD", "EUR/USD"],
  TRY: ["USD/TRY", "EUR/TRY", "GBP/TRY"],
};

function parseNum(s) {
  if (!s) return null;
  const raw = String(s).replace(/,/g, "");
  const m = raw.match(/-?\d+(\.\d+)?/);
  if (!m) return null;
  let n = parseFloat(m[0]);
  if (/[kK]\s*$/.test(raw)) n *= 1000;
  if (/[mM]\s*$/.test(raw)) n *= 1000000;
  return n;
}

async function newsPost(ctx) {
  const db = ctx.env.DB;
  const settings = await getSettings(db);
  const now = Math.floor(Date.now() / 1000);
  const inWindow = (e) => e.impact === "High" && now >= e.ts + 90 && now <= e.ts + 2700;

  let events = await getFF(ctx);
  let due = events.filter(inWindow);
  if (!due.length) return 0;

  // Actuals can arrive after the calendar's cached copy. Force-refresh while
  // an in-window event still has no actual, then retry on the next 5m sweep.
  if (due.some((e) => !e.actual)) {
    events = await getFF(ctx, true).catch(() => events);
    due = events.filter(inWindow);
  }

  const botToken = ctx.env.TELEGRAM_BOT_TOKEN;
  const ownerRow = await kvGet(db, "report_owner");
  const owner = ownerRow ? JSON.parse(ownerRow).chat : null;
  if (!botToken || !owner) return 0;

  let sent = 0;
  for (const e of due) {
    const base = e.ts + ":" + e.title.slice(0, 40);
    const postKey = "ffpost:" + base;
    const dispatchKey = "fficcdispatch:" + base;
    try {
      if (!e.actual) continue; // still no actual — retry next sweep

      const cur = CURRENCIES[e.country] || e.country;
      const pairs = TRADE_PAIRS[cur] || [];
      const a = parseNum(e.actual);
      const f = parseNum(e.forecast);
      const p = parseNum(e.previous);

      // A raw numeric beat/miss is not universally bullish or bearish:
      // higher inflation, unemployment and jobless claims have different
      // policy implications. Never infer direction from sign alone.
      let surprise = "";
      if (a !== null && f !== null) {
        const relation = Math.abs(a - f) < 1e-9 ? "in line with" : a > f ? "above" : "below";
        surprise = `➡️ Actual is ${relation} forecast. Interpret the surprise using the indicator's meaning and central-bank reaction function.`;
      }

      const bits = [];
      if (e.actual) bits.push(`Actual ${e.actual}`);
      if (e.forecast) bits.push(`Forecast ${e.forecast}`);
      if (e.previous) bits.push(`Prev ${e.previous}`);

      const groqKey = ctx.env.GROQ_API_KEY;
      const alreadyPosted = Boolean(await kvGet(db, postKey));
      if (!alreadyPosted) {
        let text =
          `🔔 RELEASED — ${cur} · ${e.title} (${fmtClock(e.ts, settings.tz)} ${settings.place})\n` +
          (bits.length ? bits.join(" · ") + "\n" : "") +
          (surprise ? surprise + "\n" : "") +
          (pairs.length ? `Pairs to watch: ${pairs.join(" · ")}\n` : "");

        if (groqKey) {
          try {
            const analysis = await callGroq(groqKey, [
              { role: "system", content: "You are a concise forex news analyst. Reply in plain text, max 110 words, no markdown, no preamble. Give exactly: (1) indicator-specific market interpretation (hawkish/dovish, beat/miss and why), (2) a conditional bias for the listed pairs with BUY/SELL direction, (3) two concrete levels or behaviors to watch after the release. Do not infer direction from above/below alone; consider what the indicator measures. Never promise outcomes; hedge where needed." },
              { role: "user", content: `Event: ${cur} ${e.title}\nActual: ${e.actual} | Forecast: ${e.forecast || "n/a"} | Previous: ${e.previous || "n/a"}\nPairs: ${pairs.join(", ") || cur + " crosses"}` },
            ]);
            if (analysis) text += "\n" + analysis.trim() + "\n";
          } catch (e2) { console.error("Post-news analysis failed:", e2); }
        }

        const delivered = await sendTelegram(botToken, owner, text);
        if (delivered) {
          await kvSet(db, postKey, now);
          sent++;
        } else {
          console.error("Post-news Telegram follow-up not delivered; will retry next sweep:", e.title);
        }
      }

      // Dispatch is tracked independently from the Telegram follow-up. A
      // successful message must never suppress retries of a failed GitHub
      // dispatch. The sweep retries this for the rest of the 45m event window.
      if (!(await globalStopEnabled(db)) && !(await kvGet(db, dispatchKey))) {
        const token = ctx.env.HUB_GITHUB_TOKEN;
        if (!token) {
          console.error("Post-news ICC dispatch skipped: HUB_GITHUB_TOKEN unavailable");
        } else {
          const ok = await dispatchGitHub(token, "icc-engine", "icc.news.shadow", {
            reason: "post-news read-only shadow scan",
            event_id: "ff:" + e.ts + ":" + e.title.toLowerCase().replace(/[^a-z0-9]+/g, "-").slice(0, 48),
            currency: cur,
            title: e.title,
            impact: "HIGH",
            event_time_ms: e.ts * 1000,
            actual: e.actual,
            forecast: e.forecast,
            previous: e.previous,
          });
          if (ok) {
            await kvSet(db, dispatchKey, now);
            await kvSet(db, "icc_dispatch", { t: Math.floor(Date.now() / 1000) });
          } else {
            console.error("Post-news ICC dispatch failed; will retry next sweep:", e.title);
          }
        }
      }
    } catch (e2) {
      console.error("Post-news processing failed; will retry next sweep:", e.title, e2);
    }
  }
  return sent;
}

// ---------------- headlines (free RSS) ----------------
function stripXml(s) {
  const A = "&";
  let out = String(s).replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, "$1");
  out = out.replace(/&#x([0-9a-fA-F]+);/g, (_, n) => String.fromCharCode(parseInt(n, 16)));
  out = out.replace(/&#(\d+);/g, (_, n) => String.fromCharCode(parseInt(n, 10)));
  out = out.replace(/&([a-zA-Z]+);/g, (m, n) => (
    { lt: "<", gt: ">", quot: "\"", apos: "'", amp: A }[n] || m
  ));
  return out.replace(/\s+/g, " ").trim();
}

async function getHeadlines(ctx, force) {
  const db = ctx.env.DB;
  if (!force) {
    try {
      const raw = await kvGet(db, "headlines");
      if (raw) {
        const h = JSON.parse(raw);
        if (Date.now() / 1000 - h.t < HEADLINES_TTL_S && h.items?.length) return h;
      }
    } catch (e) { /* refetch */ }
  }
  const results = await Promise.allSettled(
    FEEDS.map(async (f) => {
      const r = await fetch(f.url, {
        signal: AbortSignal.timeout(7000),
        headers: { "User-Agent": "OpsHub/3.0 (personal news reader)" },
      });
      const xml = await r.text();
      const items = parseRssItems(xml, f.name, 4).map((item) => ({
        feed: item.feed,
        title: stripXml(item.title),
        link: stripXml(item.link || ""),
        at: item.at,
        image: item.image || "",
        summary: stripXml(item.summary || "").slice(0, 300),
      }));
      if (!items.length) throw new Error("empty feed " + f.name);
      return items;
    })
  );
  const items = [];
  const okFeeds = [];
  results.forEach((r, i) => {
    if (r.status === "fulfilled") {
      okFeeds.push(FEEDS[i].name);
      items.push(...r.value);
    }
  });
  items.sort((a, b) => (b.at || 0) - (a.at || 0));
  const h = { t: Date.now() / 1000, feeds: okFeeds, items: items.slice(0, 18) };
  try { await kvSet(db, "headlines", h); } catch (e) {}
  return h;
}

function headlinesText(h, limit) {
  if (!h || !h.items || !h.items.length) return "Headlines unavailable right now.";
  const seen = new Set();
  const lines = [];
  for (const it of h.items) {
    if (seen.has(it.title)) continue;
    seen.add(it.title);
    lines.push(`• [${it.feed}] ${it.title}`);
    if (lines.length >= (limit || 10)) break;
  }
  return "Headlines (" + h.feeds.join(", ") + "):\n" + lines.join("\n");
}

// ---------------- navigation ----------------
const COUNTRY_TZ = {
  Cyprus: "Europe/Nicosia", Turkey: "Europe/Istanbul", "Türkiye": "Europe/Istanbul",
  Greece: "Europe/Athens", "United Kingdom": "Europe/London", Germany: "Europe/Berlin",
  France: "Europe/Paris", Spain: "Europe/Madrid", Italy: "Europe/Rome",
  Portugal: "Europe/Lisbon", Netherlands: "Europe/Amsterdam", Belgium: "Europe/Brussels",
  Austria: "Europe/Vienna", Switzerland: "Europe/Zurich", Sweden: "Europe/Stockholm",
  Norway: "Europe/Oslo", Denmark: "Europe/Copenhagen", Finland: "Europe/Helsinki",
  Poland: "Europe/Warsaw", Czechia: "Europe/Prague", "Czech Republic": "Europe/Prague",
  Hungary: "Europe/Budapest", Romania: "Europe/Bucharest", Bulgaria: "Europe/Sofia",
  Ireland: "Europe/Dublin", Russia: "Europe/Moscow", Ukraine: "Europe/Kyiv",
  Israel: "Asia/Jerusalem", Lebanon: "Asia/Beirut", Jordan: "Asia/Amman",
  "Saudi Arabia": "Asia/Riyadh", Qatar: "Asia/Qatar", "United Arab Emirates": "Asia/Dubai",
  Egypt: "Africa/Cairo", Nigeria: "Africa/Lagos", Kenya: "Africa/Nairobi",
  "South Africa": "Africa/Johannesburg", "United States": "America/New_York",
  Canada: "America/Toronto", Mexico: "America/Mexico_City", Brazil: "America/Sao_Paulo",
  Argentina: "America/Argentina/Buenos_Aires", India: "Asia/Kolkata",
  Pakistan: "Asia/Karachi", China: "Asia/Shanghai", Japan: "Asia/Tokyo",
  "South Korea": "Asia/Seoul", Singapore: "Asia/Singapore", Thailand: "Asia/Bangkok",
  Malaysia: "Asia/Kuala_Lumpur", Indonesia: "Asia/Jakarta", Vietnam: "Asia/Ho_Chi_Minh",
  Philippines: "Asia/Manila", Australia: "Australia/Sydney", "New Zealand": "Pacific/Auckland",
  Iran: "Asia/Tehran", Iraq: "Asia/Baghdad", Kazakhstan: "Asia/Almaty",
};

// Resolve a timezone for a place: Open-Meteo geocoding first (city-level),
// then a country-name fallback (islands/regions often have no city match).
async function lookupTz(q, countryEn) {
  let omCountry = null;
  try {
    const r = await fetch(
      "https://geocoding-api.open-meteo.com/v1/search?count=1&language=en&name=" + encodeURIComponent(q),
      { signal: AbortSignal.timeout(6000) }
    );
    const j = await r.json();
    const first = j.results && j.results[0];
    if (first) {
      omCountry = first.country || null;
      if (first.timezone && tzValid(first.timezone)) return first.timezone;
    }
  } catch (e) { /* fall through */ }
  const mapped = COUNTRY_TZ[String(countryEn || "").trim()] || COUNTRY_TZ[String(omCountry || "").trim()];
  return mapped && tzValid(mapped) ? mapped : null;
}

async function geocode(q) {
  try {
    const r = await fetch(
      "https://nominatim.openstreetmap.org/search?format=jsonv2&limit=1&accept-language=en&q=" + encodeURIComponent(q),
      {
        headers: { "User-Agent": "OpsHub/3.0 personal Telegram assistant", "Accept": "application/json" },
        signal: AbortSignal.timeout(8000),
      }
    );
    const ct = (r.headers.get("content-type") || "");
    if (!r.ok || ct.indexOf("json") === -1) return null;
    const j = await r.json().catch(() => null);
    if (!j || !Array.isArray(j) || !j.length) return null;
    const g = j[0];
    return {
      label: g.display_name, lat: parseFloat(g.lat), lon: parseFloat(g.lon),
      type: (g.addresstype || g.type || "").toString(),
      country: (g.address && (g.address.country || "")) || "",
    };
  } catch (e) {
    return null;
  }
}

function fmtMeters(m) {
  return m < 1000 ? `${Math.round(m)} m` : `${(m / 1000).toFixed(1)} km`;
}

function fmtSeconds(s) {
  if (s < 90) return `${Math.round(s / 60) * 60 === 0 ? 1 : Math.round(s / 60)} min`;
  if (s < 3600) return `${Math.round(s / 60)} min`;
  const h = Math.floor(s / 3600);
  const m = Math.round((s % 3600) / 60);
  return `${h}h ${m}m`;
}

async function osrmRoute(a, b, walk) {
  const providers = walk
    ? ["https://routing.openstreetmap.de/routed-foot/route/v1/driving"]
    : [
        "https://router.project-osrm.org/route/v1/driving",
        "https://routing.openstreetmap.de/routed-car/route/v1/driving",
      ];
  for (const base of providers) {
    try {
      const url =
        `${base}/${a.lon},${a.lat};${b.lon},${b.lat}?overview=false&steps=true&alternatives=false`;
      const r = await fetch(url, {
        headers: { "Accept": "application/json", "User-Agent": "OpsHub/3.0" },
        signal: AbortSignal.timeout(9000),
      });
      const ct = (r.headers.get("content-type") || "");
      if (!r.ok || ct.indexOf("json") === -1) continue;
      const j = await r.json().catch(() => null);
      if (!j || j.code !== "Ok" || !j.routes || !j.routes.length) continue;
      const rt = j.routes[0];
      const steps = [];
      for (const leg of rt.legs) {
        for (const s of leg.steps || []) {
          const mv = s.maneuver || {};
          const road = s.name ? ` onto ${s.name}` : "";
          let t = "";
          if (mv.type === "depart") t = `Head ${mv.modifier || "out"}${road}`;
          else if (mv.type === "arrive") t = "Arrive at destination";
          else if (mv.type === "roundabout" || mv.type === "rotary") t = `Take the roundabout${road}`;
          else if (mv.type === "merge") t = `Merge${road}`;
          else if (mv.type === "on ramp") t = `Take the ramp${road}`;
          else if (mv.type === "off ramp") t = `Take the exit${road}`;
          else if (mv.type === "fork") t = `Keep ${mv.modifier || "left"} at the fork${road}`;
          else if (mv.type === "new name") t = `Continue${road}`;
          else if (mv.type === "turn") t = `Turn ${mv.modifier || ""}${road}`.trim();
          else if (mv.type === "continue" || mv.type === "end of road") t = `Continue${road}`;
          else t = `${mv.type || "Go"}${road}`;
          if (t && steps.length < 12) steps.push(t.replace(/\s+/g, " "));
        }
      }
      return { dist: rt.distance, dur: rt.duration, steps };
    } catch (e) { /* try next provider */ }
  }
  return null;
}

async function directionsText(fromQ, toQ, walk, settings) {
  const a = await geocode(fromQ);
  if (!a) return `Couldn't find "${fromQ}". Try /directions <place> to <place>.`;
  const b = await geocode(toQ);
  if (!b) return `Couldn't find "${toQ}". Try /directions <place> to <place>.`;
  const rt = await osrmRoute(a, b, walk);
  if (!rt) return `No route found between ${a.label} and ${b.label} right now.`;
  const mode = walk ? "🚶 walking" : "🚗 driving";
  return (
    `${mode}: ${a.label.split(",")[0]} → ${b.label.split(",")[0]}\n` +
    `${fmtMeters(rt.dist)} · about ${fmtSeconds(rt.dur)}\n\n` +
    rt.steps.map((s, i) => `${i + 1}. ${s}`).join("\n")
  );
}

async function areaText(q) {
  const g = await geocode(q);
  if (!g) return `Couldn't find "${q}".`;
  let extra = "";
  try {
    const r = await fetch(
      "https://geocoding-api.open-meteo.com/v1/search?count=1&language=en&name=" + encodeURIComponent(q),
      { signal: AbortSignal.timeout(6000) }
    );
    const j = await r.json();
    const f = j.results && j.results[0];
    if (f) {
      if (f.population) extra += ` · pop ~${Number(f.population).toLocaleString("en")}`;
      const tz = (f.timezone && tzValid(f.timezone)) ? f.timezone : COUNTRY_TZ[String(f.country || "").trim()];
      if (tz) {
        const pp = localParts(new Date(), tz);
        extra += `\nlocal time there: ${pp.hhmm} ${pp.weekday} (${tz})`;
      }
    }
  } catch (e) { /* enrichment optional */ }
  let profile = "";
  const mirrors = ["https://overpass-api.de/api/interpreter"];
  for (const mirror of mirrors) {
    try {
      const cats = [
        ["schools", 'nwr(around:900,LAT,LON)["amenity"="school"]'],
        ["hospitals/clinics", 'nwr(around:1500,LAT,LON)["amenity"~"hospital|clinic"]'],
        ["cafes/restaurants", 'nwr(around:700,LAT,LON)["amenity"~"cafe|restaurant|bar|fast_food"]'],
        ["supermarkets", 'nwr(around:900,LAT,LON)["shop"~"supermarket|convenience"]'],
        ["parks", 'nwr(around:1500,LAT,LON)["leisure"="park"]'],
        ["pharmacies", 'nwr(around:700,LAT,LON)["amenity"="pharmacy"]'],
      ];
      const body =
        "[out:json][timeout:12];" +
        cats.map(([_, q2]) => q2.replace("LAT", g.lat).replace("LON", g.lon) + ";out count;").join("");
      const r = await fetch(mirror, {
        method: "POST",
        headers: {
          "Content-Type": "application/x-www-form-urlencoded",
          "Accept": "application/json",
          "User-Agent": "OpsHub/3.0 personal Telegram assistant",
        },
        body: "data=" + encodeURIComponent(body),
        signal: AbortSignal.timeout(8000),
      });
      const ct = (r.headers.get("content-type") || "");
      if (!r.ok || ct.indexOf("json") === -1) continue;
      const j2 = await r.json().catch(() => null);
      if (!j2 || !Array.isArray(j2.elements)) continue;
      const counts = j2.elements.map((e) => {
        const n = (e.tags && (e.tags.total ?? e.tags.total_count)) ?? e.total ?? 0;
        return Number(n) || 0;
      });
      const icons = ["🏫", "🏥", "☕️", "🛒", "🌳", "💊"];
      profile = cats.map(([name], i2) => `${icons[i2]} ${counts[i2] ?? 0} ${name}`).join(" · ");
      break;
    } catch (e) { /* try next mirror */ }
  }
  if (!profile) profile = "(nearby-places lookup unavailable)";
  return `📍 ${g.label}\ntype: ${g.type}${g.country ? ` · ${g.country}` : ""}${extra}\ncoords: ${g.lat.toFixed(4)}, ${g.lon.toFixed(4)}\nnearby: ${profile}`;
}

// ---------------- report data (REAL, cached) ----------------
/**
 * GitHub workflow signals with a hard time budget.
 *
 * This used to be awaited with no deadline while the browser aborted at 15s,
 * which is exactly how the dashboard could sit on "Connecting / Waiting for
 * telemetry". The work now races a budget: a slow or rate-limited GitHub
 * returns the last cached rows (or nothing) with `degraded: true` instead of
 * failing the whole snapshot.
 */
async function loadEngineSignal(ctx, opts = {}) {
  const db = ctx.env.DB;
  const token = ctx.env.HUB_GITHUB_TOKEN;
  const owner = ctx.env.GITHUB_OWNER || "ParadisLabs";
  const budgetMs = Math.max(1000, Number(opts.budgetMs) || 9000);
  const startedAt = Date.now();
  if (!token) return { rows: null, source: "unconfigured", age_s: null, degraded: false };
  let cached = null;
  try {
    const hit = await kvGet(db, "repostatus");
    if (hit) {
      const parsed = JSON.parse(hit);
      const age = Math.max(0, Math.floor(Date.now() / 1000 - parsed.t));
      cached = { rows: parsed.data, age_s: age };
      if (age < REPORT_TTL_S) return { rows: parsed.data, source: "cache", age_s: age, degraded: false };
    }
  } catch (e) { /* cache miss is fine */ }
  const work = (async () => {
  // Discover every repository in the organization so the command centre
  // grows with the user's projects instead of enforcing a fixed business count.
  let names = REPO_NAMES.slice();
  try {
    const orgRepos = await ghGet(`/orgs/${owner}/repos?per_page=100&type=all&sort=updated`, token);
    if (Array.isArray(orgRepos) && orgRepos.length) {
      names = Array.from(new Set([...orgRepos.map((r) => r.name).filter((name) => name && name !== "opshub"), ...REPO_NAMES]));
    }
  } catch (e) {
    // Some fine-grained tokens cannot list org repositories; known engines remain visible.
  }
  const out = [];
  // Fetch workflow signals in small concurrent batches. A serial request per
  // repository made the dashboard wait linearly as the organization grew.
  // Bounded batches preserve API headroom while keeping the dashboard useful.
  for (let offset = 0; offset < names.length; offset += 8) {
    const batch = await Promise.all(names.slice(offset, offset + 8).map(async (name) => {
      try {
        const j = await ghGet(`/repos/${owner}/${name}/actions/runs?per_page=1`, token);
        const run = j.workflow_runs && j.workflow_runs[0];
        return run
          ? {
              repo: name, controls_enabled: REPO_NAMES.includes(name), wf: run.name || "?", state: run.status,
              result: run.conclusion || (run.status === "in_progress" ? "running" : "-"),
              run_id: run.id, event: run.event || "", branch: run.head_branch || "",
              at: run.updated_at, url: run.html_url,
            }
          : { repo: name, controls_enabled: REPO_NAMES.includes(name), wf: "-", state: "none", result: "no runs", at: "", url: "" };
      } catch (e) {
        return { repo: name, wf: "-", state: "error", result: String(e).slice(0, 60), at: "", url: "" };
      }
    }));
    out.push(...batch);
  }
  try {
    await kvSet(db, "repostatus", { t: Date.now() / 1000, data: out });
  } catch (e) { /* cache write is best-effort */ }
    return out;
  })().catch(() => null);

  const fresh = await Promise.race([
    work,
    new Promise((resolve) => setTimeout(() => resolve(null), budgetMs)),
  ]);
  if (fresh && fresh.length) {
    // Every repository erroring means GitHub is unreachable or rate-limited;
    // that is degraded telemetry, not six healthy "error" engines.
    const allFailed = fresh.every((row) => row.state === "error");
    if (!allFailed) return { rows: fresh, source: "live", age_s: 0, degraded: false };
    if (cached) return { rows: cached.rows, source: "cache", age_s: cached.age_s, degraded: true };
    return { rows: fresh, source: "unavailable", age_s: null, degraded: true };
  }
  if (cached) return { rows: cached.rows, source: "cache", age_s: cached.age_s, degraded: true };
  return { rows: null, source: "unknown", age_s: null, degraded: true };
}

// Telegram/report paths only need the rows; the dashboard uses the signal.
async function repoStatuses(ctx) {
  const signal = await loadEngineSignal(ctx, { budgetMs: Number(ctx.env.ENGINE_BUDGET_MS) || 9000 });
  return signal.rows || [];
}

function ago(iso) {
  if (!iso) return "";
  const d = (Date.now() - new Date(iso).getTime()) / 1000;
  if (d < 90) return "just now";
  if (d < 3600) return `${Math.round(d / 60)}m ago`;
  if (d < 86400) return `${Math.round(d / 3600)}h ago`;
  return `${Math.round(d / 86400)}d ago`;
}

function iconFor(result, state) {
  if (state === "in_progress" || state === "queued") return "🔄";
  if (result === "success") return "✅";
  if (result === "failure" || result === "timed_out" || result === "cancelled") return "❌";
  return "•";
}

// ---------------- job ledger + failure triage ----------------
// Every service event lands in `jobs`, keyed by an idempotency key so a
// replayed webhook or a re-run never duplicates history. /jobs reads it.
const nowSec = () => Math.floor(Date.now() / 1000);

async function recordJob(db, j) {
  if (!db || !j || !j.job_id) return;
  try {
    await db
      .prepare(
        "INSERT INTO jobs (job_id, service, kind, status, detail, url, created_at, updated_at) " +
          "VALUES (?,?,?,?,?,?,?,?) ON CONFLICT(job_id) DO UPDATE SET " +
          "status=excluded.status, detail=excluded.detail, url=excluded.url, updated_at=excluded.updated_at"
      )
      .bind(
        String(j.job_id),
        String(j.service || "hub"),
        String(j.kind || "?"),
        String(j.status || "?"),
        String(j.detail || "").slice(0, 4000),
        String(j.url || ""),
        Number(j.created_at) || nowSec(),
        nowSec()
      )
      .run();
  } catch (e) {
    console.error("recordJob failed:", e);
  }
}

async function listJobs(db, limit) {
  try {
    const r = await db
      .prepare("SELECT job_id, service, kind, status, detail, url, created_at, updated_at FROM jobs ORDER BY updated_at DESC LIMIT ?")
      .bind(Math.min(Number(limit) || 15, 50))
      .all();
    return r.results || [];
  } catch (e) {
    return [];
  }
}

// Heuristic diagnosis: service failure evidence -> cause + concrete fix.
// Rules are ordered from most specific to most general.
const FAILURE_RULES = [
  { re: /no queued topics|topics\.json has no queued topics/i,
    cause: "topic queue is empty",
    fix: "refill memory/topics.json (git owns it; a stale actions/cache copy used to clobber it — fixed 2026-10-30)" },
  { re: /daily (free )?limit|DAILY LIMIT|daily free allocation|quota exceeded|insufficient quota| neurons used up/i,
    cause: "free-tier AI quota exhausted",
    fix: "rerun after the provider's UTC reset — cached progress resumes, nothing is lost" },
  { re: /ModuleNotFoundError|No module named|Cannot find module|ERR_MODULE_NOT_FOUND/i,
    cause: "missing dependency",
    fix: "add it to requirements.txt / package.json and pin a version" },
  { re: /401 Unauthorized|403 Forbidden|Bad credentials|unauthorized|invalid .*key|invalid .*token|secret.*not set|Webhook response code: 40[13]/i,
    cause: "missing or invalid credential/secret",
    fix: "check the secret NAME in Actions secrets or Sites → Secrets, then redeploy" },
  { re: /timed out|timeout|ETIMEDOUT|ECONNRESET|Temporary failure in name resolution|getaddrinfo|fetch failed/i,
    cause: "network timeout / upstream unreachable",
    fix: "safe to retry; the pipeline resumes from cached work" },
  { re: /MemoryError|out of memory|Killed process|signal 9/i,
    cause: "runner ran out of memory",
    fix: "reduce images/chapters per run or split write and produce" },
  { re: /Traceback \(most recent call last\)|^\w*Error:/m,
    cause: "unhandled code error",
    fix: "reproduce locally with the same command; log tail below shows the frame" },
];

function classifyFailure(step, logTail) {
  const hay = `${step || ""}\n${logTail || ""}`;
  for (const r of FAILURE_RULES) if (r.re.test(hay)) return r;
  return { cause: "unclassified failure", fix: "open the run log (link below)" };
}

async function ghText(path, token) {
  const r = await fetch("https://api.github.com" + path, {
    headers: { Authorization: "token " + token, Accept: "application/vnd.github+json", "User-Agent": "OpsHub" },
  });
  if (!r.ok) throw new Error("github " + r.status + " " + path);
  return r.text();
}

// Pull the part of a job log that actually explains the failure. GitHub logs
// end in job-cleanup noise (git config, node deprecation warnings), so a plain
// tail hides the error — search for real failure markers first, window around
// the first hit, and fall back to the tail only when nothing matches.
const LOG_MARKERS = /##\[error\]|Traceback \(most recent call last\)|PIPELINE FAILED|RuntimeError|ModuleNotFoundError|ImportError|No module named|DAILY LIMIT|daily (free )?limit|daily free allocation|Uncaught |Command failed with exit code|returned non-zero exit status|FATAL|MemoryError/;
// Marks that indicate the error itself (not a script echo of the command).
const STRONG_MARKERS = /##\[error\]Process completed|Traceback \(most recent call last\)|RuntimeError|ModuleNotFoundError|ImportError|No module named|DAILY LIMIT|daily (free )?limit|daily free allocation|MemoryError|Uncaught /;

function extractEvidence(rawText) {
  // Strip GitHub's timestamp prefix FIRST so the marker/cut patterns below can
  // match at the start of a line, and so the evidence reads cleanly.
  const lines = rawText
    .split("\n")
    .filter((l) => l.trim().length)
    .map((l) => l.replace(/^\d{4}-\d{2}-\d{2}T[\d:.]+Z\s*/, "").slice(0, 400));
  const hits = [];
  const strong = [];
  for (let i = 0; i < lines.length; i++) {
    if (LOG_MARKERS.test(lines[i])) {
      hits.push(i);
      if (STRONG_MARKERS.test(lines[i])) strong.push(i);
    }
  }
  // Prefer the LAST strong error marker: earlier hits are often the workflow
  // echoing its own shell script, and cleanup noise follows the real error.
  const anchor = strong.length ? strong[strong.length - 1] : hits.length ? hits[hits.length - 1] : -1;
  let window;
  if (anchor >= 0) {
    window = lines.slice(Math.max(0, anchor - 6), anchor + 34);
    // Stop at the next workflow step or cleanup boilerplate — everything after
    // the error is unrelated (artifact upload config, git config, job cleanup).
    const cut = window.findIndex(
      (l, i) => i > 0 && (/^##\[group\]/.test(l) || /^\[command\]/.test(l) ||
        /^Post job cleanup\./.test(l) || /^Cleaning up orphan processes/.test(l))
    );
    if (cut > 0) window = window.slice(0, cut);
  } else {
    window = lines.slice(-45);
  }
  return window.join("\n").slice(-2500);
}

// Watch every registered repo for NEW failed runs: one Telegram report per run
// with the failing step, log evidence, a diagnosed cause, a proposed fix and
// the run link. Deduped by run id in D1 so a re-run never re-spams.
async function failureWatch(ctx, opts) {
  opts = opts || {};
  const db = ctx.env.DB;
  const token = ctx.env.HUB_GITHUB_TOKEN;
  const owner = ctx.env.GITHUB_OWNER || "ParadisLabs";
  const dryRun = opts.dryRun === true || opts.dry_run === "1" || opts.dry_run === "true";
  const sinceHours = Number(opts.sinceHours || 26);
  if (!db) return { found: 0, reports: [], skipped: "no_db" };
  if (!token) return { found: 0, reports: [], skipped: "no_token" };
  const cutoff = Date.now() - sinceHours * 3600000;
  const reports = [];

  for (const name of REPO_NAMES) {
    let runs = [];
    try {
      const j = await ghGet(`/repos/${owner}/${name}/actions/runs?per_page=10`, token);
      runs = j.workflow_runs || [];
    } catch (e) {
      continue;
    }
    for (const run of runs) {
      // cancelled/superseded runs are not real failures — only report true failures
      if (!["failure", "timed_out"].includes(run.conclusion || "")) continue;
      if (Date.parse(run.created_at) < cutoff) continue;
      const key = `fail:${name}:${run.id}`;
      try {
        if (await kvGet(db, key)) continue;
      } catch (e) { /* treat as unseen */ }

      let step = "unknown step";
      let jobId = 0;
      try {
        const jj = await ghGet(`/repos/${owner}/${name}/actions/runs/${run.id}/jobs?per_page=20`, token);
        const bad = (jj.jobs || []).find((x) => x.conclusion === "failure");
        if (bad) {
          jobId = bad.id || 0;
          // Prefer the failing STEP over the job name — that's what broke.
          const badStep = (bad.steps || []).find((s) => s.conclusion === "failure");
          step = (badStep && badStep.name) || bad.name || step;
        }
      } catch (e) { /* jobs list optional */ }

      let logTail = "";
      let logNote = "";
      if (jobId) {
        try {
          const txt = await ghText(`/repos/${owner}/${name}/actions/jobs/${jobId}/logs`, token);
          logTail = extractEvidence(txt.replace(/\r/g, ""));
        } catch (e) {
          logNote = `logs unavailable (${String(e).slice(0, 60)}) — token may lack actions:read`;
        }
      }

      const d = classifyFailure(step, logTail || logNote);
      const text =
        `🚨 SERVICE FAILURE — ${name}\n` +
        `${run.name || "workflow"} · ${ago(run.created_at)} · ${run.conclusion}\n` +
        `step: ${step}\n` +
        `cause: ${d.cause}\n` +
        `fix: ${d.fix}\n\n` +
        (logTail ? `evidence:\n\`\`\`\n${logTail.slice(-1400)}\n\`\`\`\n` : `${logNote || "no log captured"}\n`) +
        `status: diagnosed automatically · 1 alert per run\n` +
        (run.html_url || "");

      reports.push({ repo: name, run_id: run.id, step, cause: d.cause, fix: d.fix, text });
      await recordJob(db, {
        job_id: `run:${name}:${run.id}`,
        service: name,
        kind: "workflow_run",
        status: "failed",
        detail: `${step} — ${d.cause}`,
        url: run.html_url || "",
        created_at: Math.floor(Date.parse(run.created_at) / 1000),
      });

      if (dryRun) continue;
      try {
        const botToken = ctx.env.TELEGRAM_BOT_TOKEN;
        const ownerRow = await kvGet(db, "report_owner");
        const chat = ownerRow ? JSON.parse(ownerRow).chat : null;
        if (botToken && chat) await sendTelegram(botToken, chat, text);
        await kvSet(db, key, nowSec());
      } catch (e) { /* send/dedupe best-effort */ }
    }
  }
  return { found: reports.length, reports, sent: dryRun ? 0 : reports.length };
}

async function webhookHealth(ctx) {
  const tok = (ctx.env.TELEGRAM_BOT_TOKEN || "").trim();
  if (!tok) return null;
  try {
    const r = await fetch("https://api.telegram.org/bot" + tok + "/getWebhookInfo", {
      signal: AbortSignal.timeout(8000),
      headers: { "User-Agent": "OpsHub" },
    });
    const j = await r.json();
    return (j && j.result) || null;
  } catch (e) {
    return null;
  }
}

async function healthText(ctx, settings) {
  const db = ctx.env.DB;
  const statuses = (await repoStatuses(ctx)) || [];
  const out = [`🩺 OpsHub ${VERSION} · ${localParts(new Date(), settings.tz).hhmm} ${settings.place}`];
  out.push("Services:");
  for (const s of statuses) {
    out.push(`${iconFor(s.result, s.state)} ${s.repo} — ${s.result}${s.at ? " " + ago(s.at) : ""}`);
  }
  try {
    const fails = await db
      .prepare("SELECT service, detail, url, updated_at FROM jobs WHERE status = 'failed' ORDER BY updated_at DESC LIMIT 5")
      .all();
    const rows = fails.results || [];
    if (rows.length) {
      out.push("Recent failures:");
      for (const f of rows) out.push(`  ❌ ${f.service} ${ago(new Date(f.updated_at * 1000).toISOString())} — ${f.detail}`);
    }
  } catch (e) { /* ledger unreadable is a health signal, not a crash */ }
  const wh = await webhookHealth(ctx);
  if (wh) {
    out.push(`Telegram webhook: ${wh.url ? "ok" : "unset"} · pending ${wh.pending_update_count ?? 0}${wh.last_error_message ? ` · ⚠️ ${wh.last_error_message}` : ""}`);
  } else {
    out.push("Telegram webhook: unavailable (no bot token?)");
  }
  try {
    const ack = await db.prepare("SELECT COUNT(*) AS n FROM tgacks").first();
    const job = await db.prepare("SELECT COUNT(*) AS n FROM jobs").first();
    out.push(`Ledger: ${job ? job.n : 0} job records · ${ack ? ack.n : 0} pending button acks`);
  } catch (e) { out.push("Ledger: unavailable"); }
  out.push("Commands: /health · /jobs · /status · /report");
  return out.join("\n");
}

async function buildReport(ctx, chatId, mode, settings) {
  mode = mode || "daily";
  const db = ctx.env.DB;
  const statuses = (await repoStatuses(ctx)) || [];
  const now = localParts(new Date(), settings.tz);
  const head =
    mode === "morning" ? `☀️ MORNING BRIEF — ${now.date}`
    : mode === "evening" ? `🌙 DAY REPORT — ${now.date}`
    : `📊 OpsHub Daily Report — ${now.date}`;

  let out = `${head}\n(${settings.place} time ${now.hhmm} · ${settings.tz})\n\n🔨 Studio runs:\n`;
  const todos = [];
  for (const s of statuses) {
    out += `${iconFor(s.result, s.state)} ${s.repo} — ${s.result}${s.at ? ` (${ago(s.at)})` : ""}\n`;
    if (s.result === "failure" || s.result === "timed_out" || s.result === "cancelled") {
      todos.push(`Check ${s.repo} — last run ${s.result}`);
    }
    if (s.state === "none" || s.result === "no runs") {
      todos.push(`Trigger ${s.repo} — it has never run`);
    }
  }

  // trading lifecycle from stored events (real, from icc-engine hub_sync)
  try {
    const dayStart = zonedDayStart(Date.now(), settings.tz);
    const evRows = await db.prepare(
      "SELECT type, payload FROM events WHERE type LIKE 'trade.%' ORDER BY received_at DESC LIMIT 300"
    ).all();
    const openMap = {};
    let closedR = 0, closedN = 0;
    for (const row of evRows.results || []) {
      let p = {};
      try { p = JSON.parse(row.payload); } catch (_) {}
      const tid = p.trade_id || "";
      if (!tid) continue;
      if (row.type === "trade.opened") {
        if (!(tid in openMap)) openMap[tid] = p;
      } else if (row.type === "trade.closed") {
        delete openMap[tid];
        const rr = Number(p.realized_r);
        if (Number.isFinite(rr) && (p.occurred_at || 0) >= dayStart) { closedN++; closedR += rr; }
      }
    }
    const openList = Object.values(openMap);
    out += `\n📈 Trading\n• open: ${openList.length}` +
      (openList.length ? " (" + openList.map((t) => `${t.symbol || "?"} ${t.side || ""}`).join(", ") + ")" : "") +
      ` · closed today: ${closedN}${closedN ? `, ${closedR >= 0 ? "+" : ""}${closedR.toFixed(2)}R` : ""}\n`;
  } catch (e) { /* events table optional */ }

  // weather for planning the day
  try {
    const w = await getWeather(ctx, settings);
    const wl = weatherLine(w, settings);
    if (wl) out += `\n🌤 Weather\n• ${wl}\n`;
  } catch (e) { /* weather optional */ }

  // forex news — the trading-critical part
  try {
    const events = await getFF(ctx);
    const nowS = Math.floor(Date.now() / 1000);
    const up = events
      .filter((e) => e.ts >= nowS && sameLocalDay(e.ts, settings.tz) && e.impact === "High")
      .slice(0, 3);
    const rel = events
      .filter((e) => e.ts < nowS && e.actual && sameLocalDay(e.ts, settings.tz))
      .slice(-2);
    if (up.length || rel.length) {
      out += `\n⚠️ News (high impact, ${settings.place} time):\n`;
      for (const e of up) {
        out += `• ${fmtClock(e.ts, settings.tz)} ${CURRENCIES[e.country] || e.country} — ${e.title}` +
          `${e.forecast ? ` (f ${e.forecast} · p ${e.previous})` : ""}\n`;
        const delta = e.ts - nowS;
        if (delta < 5400) todos.push(`${e.title} in ${Math.round(delta / 60)}m — no new entries before it`);
      }
      for (const e of rel) {
        out += `• released ${fmtClock(e.ts, settings.tz)} ${CURRENCIES[e.country] || e.country} — ${e.title}: actual ${e.actual}${e.forecast ? ` vs f ${e.forecast}` : ""}\n`;
      }
    }
  } catch (e) { /* calendar optional */ }

  // reminders due in next 24h
  let rows = [];
  try {
    rows = await listReminders(db, chatId);
  } catch (e) { /* table may not exist yet */ }
  const soon = Math.floor(Date.now() / 1000) + 86400;
  const dueSoon = rows.filter((r) => r.due_at <= soon);
  out += `\n⏰ Reminders (next 24h):\n`;
  out += dueSoon.length
    ? dueSoon.map((r) => `• #${r.id} ${fmtDue(r.due_at, settings)} — ${r.text}`).join("\n")
    : "• none";

  // recent dispatches from D1
  try {
    const rec = await db
      .prepare("SELECT repo, series, episode, dispatched_at FROM dispatched ORDER BY id DESC LIMIT 5")
      .all();
    const recs = rec.results || [];
    if (recs.length) {
      out += `\n\n📤 Recent dispatches:\n`;
      out += recs
        .map(
          (r) =>
            `• ${r.repo}${r.series ? ` : ${r.series}` : ""}${r.episode ? ` ep${r.episode}` : ""} (${ago(r.dispatched_at)})`
        )
        .join("\n");
    }
  } catch (e) { /* dispatched table optional */ }

  const todoHead = mode === "evening" ? "📌 First thing tomorrow" : "✅ Do first";
  if (todos.length) {
    out += `\n\n${todoHead}:\n` + todos.map((t, i) => `${i + 1}. ${t}`).join("\n");
  } else {
    out += `\n\n${todoHead}:\n• All green — nothing needs you today.`;
  }
  return out.slice(0, 4000);
}

// ---------------- AI context + protocol ----------------
async function aiContext(db, chatId, settings, statuses, reminders) {
  const now = localParts(new Date(), settings.tz);
  const [w, headlines, cal, log] = await Promise.all([
    getWeather({ env: { DB: db } }, settings).catch(() => null),
    getHeadlines({ env: { DB: db } }).catch(() => ({ items: [], feeds: [] })),
    getFF({ env: { DB: db } }).catch(() => []),
    getChatLog(db, chatId),
  ]);
  const runLine = (statuses || [])
    .map((s) => `${s.repo}: ${s.result}${s.at ? ` (${ago(s.at)})` : ""}`)
    .join("; ");
  const remLine = reminders.length
    ? reminders
        .map(
          (r) =>
            `#${r.id} ${fmtDue(r.due_at, settings)}${repeatLabel(r.repeat_h)}: "${r.text}"`
        )
        .join("; ")
    : "none";
  const nowS = Math.floor(Date.now() / 1000);
  const upcoming = cal
    .filter((e) => e.ts >= nowS && e.ts < nowS + 86400 && e.impact === "High")
    .slice(0, 6)
    .map((e) => ffEventLine(e, settings))
    .join("\n  ");
  const released = cal
    .filter((e) => e.ts < nowS && e.ts > nowS - 86400 && e.actual)
    .slice(-3)
    .map((e) => ffEventLine(e, settings))
    .join("\n  ");
  const heads = (headlines.items || [])
    .slice(0, 8)
    .map((h) => `[${h.feed}] ${h.title}`)
    .join("\n  ");
  const history = log
    .map((m) => `${m.r === "user" ? "User" : "OpsHub"}: ${m.t}`)
    .join("\n  ");
  return `LIVE CONTEXT (real — never invent beyond this):
- Now: ${now.weekday} ${now.date} ${now.hhmm} in ${settings.place} (${settings.tz})
- Weather: ${weatherLine(w, settings) || "unavailable"}
- Forex news — upcoming 24h (High impact, ${settings.place} time):
  ${upcoming || "none listed"}
- Released last 24h:
  ${released || "none"}
- Headlines (${(headlines.feeds || []).join(", ") || "none"}):
  ${heads || "none"}
- Active reminders: ${remLine}
- Latest GitHub run per repo: ${runLine || "unavailable"}
- Recent chat:
  ${history || "(empty)"}`;
}

function aiRules(settings) {
  return `RULES:
- All times you mention are in ${settings.tz} — ${settings.place} local — matching LIVE CONTEXT.
- Reports and to-do lists: answer ONLY from LIVE CONTEXT. Never invent tasks, metrics, news, prices or headlines; if something isn't in context, say you don't have it.
- Trading: factor the news calendar in. Warn against opening positions within 30 minutes before a High-impact release; after releases, reason from actual vs forecast values shown. Keep it factual.
- The user lives in / travels to different places: if they say they are now in / moved to / landed in <place>, or ask you to remember where they are, reply with ONLY this line: WHERE:<place>
- If they ask to set/confirm the timezone, reply ONLY: TZ:<IANA name>
- If they ask about the weather, reply ONLY: WEATHER:
- If they ask for directions or how to get somewhere, reply ONLY: DIRECTIONS:<from> to <to> (use their saved place as <from> when they don't say it; mention walking only if they asked to walk)
- If they ask about an area / neighborhood / what's around somewhere, reply ONLY: AREA:<place>
- If they ask what news is coming out / forex calendar / any economic events, reply ONLY: NEWS:
- If they ask for news headlines / articles / "what's in the news", reply ONLY: HEADLINES:
- ONLY when the user explicitly asks to delete/cancel/remove an EXISTING reminder, reply ONLY: DELETE:<id> (pick the id from Active reminders; "it"/"that" with one obvious candidate → that id; if none exist, reply normally that there are no reminders).
- ONLY when the user asks for a reminder within hours/days ("in 2 hours", "tomorrow in 3h"), reply ONLY: REMIND:<hours>:<repeat_h or 0>:<text>
- ONLY when the user asks for a reminder at a clock time ("at 15:30", "every day at 08:00", "every Monday 09:00" → next occurrence), reply ONLY: REMINDAT:<YYYY-MM-DD HH:MM>:<repeat_h or 0>:<text> — compute the date/time in ${settings.tz}; use repeat 1440 for daily, 0 for once.
- If you emit a protocol line, emit NOTHING else (one line only).
- Otherwise: concise, friendly, plain text. Max 150 words. No markdown tables.`;
}

// Executes at most 2 protocol actions from an AI reply.
// Returns { text, acted } — text is what to send the user.
async function runProtocol(aiReply, chatId, ctx, settings) {
  const db = ctx.env.DB;
  const actions = [];
  const send = (s) => actions.push(s);
  let remaining = String(aiReply || "");

  const del = remaining.match(/^\s*DELETE:\s*(\d+)\s*$/m);
  const rem = remaining.match(/^\s*REMIND:\s*([\d.]+):(\d*):(.+)$/m);
  const remAt = remaining.match(/^\s*REMINDAT:\s*([^\s:]+(?:\s+\d{1,2}:\d{2})):(\d*):(.+)$/m);
  const where = remaining.match(/^\s*WHERE:\s*(.+)$/m);
  const tz = remaining.match(/^\s*TZ:\s*(\S+)$/m);
  const wantsWeather = /^\s*WEATHER:\s*$/m.test(remaining);
  const wantsNews = /^\s*NEWS:\s*$/m.test(remaining);
  const wantsHeads = /^\s*HEADLINES:\s*$/m.test(remaining);
  const dir = remaining.match(/^\s*DIRECTIONS:\s*(.+?)\s+to\s+(.+)$/m);
  const area = remaining.match(/^\s*AREA:\s*(.+)$/m);

  let acted = false;

  if (del && actions.length < 2) {
    acted = true;
    try {
      const row = await deleteReminder(db, chatId, parseInt(del[1], 10));
      send(row
        ? `✅ Reminder #${row.id} cancelled: "${row.text}"`
        : `No active reminder #${del[1]}. /reminders shows what's active.`);
    } catch (e) { send("Could not delete: " + String(e).slice(0, 100)); }
  } else if (rem && actions.length < 2) {
    acted = true;
    try {
      const hours = parseFloat(rem[1]);
      const repeatH = parseInt(rem[2] || "0", 10) || 0;
      const body = rem[3].trim();
      const r = await addReminder(db, chatId, body, hours, repeatH);
      send(`✅ Reminder #${r.id} set for ${fmtClock(r.due, settings.tz)} ${settings.place} time${repeatLabel(repeatH)}:\n"${body}"`);
    } catch (e) { send("Could not store reminder: " + String(e).slice(0, 100)); }
  } else if (remAt && actions.length < 2) {
    acted = true;
    try {
      const when = remAt[1].trim();
      const repeatH = parseInt(remAt[2] || "0", 10) || 0;
      const body = remAt[3].trim();
      let epoch = zonedTimeToEpoch(when, settings.tz);
      if (epoch == null) {
        send(`Couldn't read the time "${when}". Say e.g. "at 15:30" or "every day at 08:00".`);
      } else {
        const nowS = Math.floor(Date.now() / 1000);
        if (epoch <= nowS) {
          if (repeatH > 0) {
            while (epoch <= nowS) epoch += repeatH * 3600;
          } else {
            send(`That time (${when}) already passed in ${settings.place}. Give a future time.`);
            epoch = null;
          }
        }
        if (epoch) {
          const r = await addReminder(db, chatId, body, (epoch - nowS) / 3600, repeatH, epoch);
          send(`✅ Reminder #${r.id} set for ${fmtClock(r.due, settings.tz)} ${settings.place} time${repeatLabel(repeatH)}:\n"${body}"`);
        }
      }
    } catch (e) { send("Could not store reminder: " + String(e).slice(0, 100)); }
  }

  if (where && actions.length < 2) {
    acted = true;
    const placeQ = where[1].trim().replace(/[.!?]+$/, "");
    try {
      const geo = await geocode(placeQ);
      if (geo) {
        const tzOf = await lookupTz(placeQ, geo.country);
        const s2 = await saveSettings(db, {
          place: geo.label.split(",")[0].trim(),
          lat: geo.lat, lon: geo.lon,
          ...(tzOf && tzValid(tzOf) ? { tz: tzOf } : {}),
        });
        const p = localParts(new Date(), s2.tz);
        send(`📍 Location updated: ${s2.place} (${s2.lat.toFixed(2)}, ${s2.lon.toFixed(2)})\nTimezone: ${s2.tz} — local time now ${p.hhmm}.\nWeather, report windows and news alerts all shifted with you.`);
      } else {
        send(`Couldn't find "${placeQ}" — give me a clearer place name (city + country).`);
      }
    } catch (e) { send("Location update failed: " + String(e).slice(0, 100)); }
  }

  if (tz && actions.length < 2) {
    acted = true;
    const z = tz[1].trim();
    if (tzValid(z)) {
      const s2 = await saveSettings(db, { tz: z });
      const p = localParts(new Date(), s2.tz);
      send(`✅ Timezone set to ${z} — local time now ${p.hhmm} (${p.weekday} ${p.date}).`);
    } else {
      send(`"${z}" isn't a valid timezone. Example: Europe/Nicosia, Europe/Istanbul, Asia/Dubai.`);
    }
  }

  if (wantsWeather && actions.length < 2) {
    acted = true;
    send(await weatherTextCmd(ctx, settings));
  }
  if (wantsNews && actions.length < 2) {
    acted = true;
    send(await newsBlock(ctx, settings, { limit: 8 }));
  }
  if (wantsHeads && actions.length < 2) {
    acted = true;
    const h = await getHeadlines(ctx, true).catch(() => null);
    send(headlinesText(h, 10));
  }
  if (dir && actions.length < 2) {
    acted = true;
    const from = dir[1].trim() || settings.place;
    send(await directionsText(from, dir[2].trim(), /walk/i.test(from + " " + dir[2]), settings));
  }
  if (area && actions.length < 2) {
    acted = true;
    send(await areaText(area[1].trim()));
  }

  if (!acted) return { text: aiReply, acted: false };
  // strip protocol lines from whatever the model also said
  const stripped = remaining
    .split("\n")
    .filter((l) => !/^\s*(DELETE|REMIND|REMINDAT|WHERE|TZ|WEATHER|NEWS|HEADLINES|DIRECTIONS|AREA)\s*:/i.test(l))
    .join("\n")
    .trim();
  const parts = actions.slice(0, 2);
  if (stripped.length > 3) parts.push(stripped);
  return { text: parts.join("\n\n"), acted: true };
}

// ---------------- slash command handling ----------------
async function handleCommand(text, chatId, ctx, settings) {
  const db = ctx.env.DB;

  if (text === "/repos") {
    return "Registered repos:\n" + REPOS.map((r) => `• ${r.name} (${r.event})`).join("\n");
  }
  if (text === "/status") {
    const statuses = (await repoStatuses(ctx)) || [];
    const lines = [`Hub status: OK`, `Version: ${VERSION}`, `Mode: Telegram-first`, `Location: ${settings.place} (${settings.tz})`, `Local time: ${localParts(new Date(), settings.tz).hhmm}`, `Reminders: D1-backed (swept every 5m by Convex cron)`, `News alerts: 45m before High impact`, ``, `Services (last run per repo):`];
    for (const s of statuses) {
      const icon = iconFor(s.result, s.state);
      const when = s.at ? ago(s.at) : "";
      lines.push(`${icon} ${s.repo} — ${s.result}${when ? ` (${when})` : ""}${s.state === "in_progress" || s.state === "queued" ? ` (${s.state})` : ""}`);
    }
    return lines.join("\n");
  }
  if (text === "/health") {
    try { return await healthText(ctx, settings); }
    catch (e) { return "Health check failed: " + String(e).slice(0, 120); }
  }
  if (/^\/jobs\b/.test(text)) {
    const limit = parseInt((text.match(/\d+/) || [15])[0], 10);
    try {
      const rows = await listJobs(db, limit);
      if (!rows.length) return "No job records yet — the ledger fills as studios and ICC report in.";
      const head = `📒 Last ${rows.length} job records (newest first):\n`;
      return head + rows.map((r) => {
        const when = ago(new Date(r.updated_at * 1000).toISOString());
        const icon = r.status === "failed" ? "❌" : r.status === "duplicate" || r.status === "recorded" ? "✅" : "•";
        return `${icon} ${r.service} · ${r.kind} · ${r.status} · ${when}\n   ${(r.detail || "").replace(/\s+/g, " ").slice(0, 140)}`;
      }).join("\n");
    } catch (e) {
      return "Could not read the job ledger: " + String(e).slice(0, 120);
    }
  }
  if (text === "/close") {
    if (!db) return "No database — can't close trades here.";
    try {
      await ensureTables(db);
      const chat = String(chatId);
      const data = "C|close";
      const existing = await db
        .prepare("SELECT id FROM tgacks WHERE target = 'icc' AND data = ? AND chat_id = ? ORDER BY id DESC LIMIT 1")
        .bind(data, chat)
        .first();
      if (existing) {
        return "Close already queued for this chat — the engine applies it on its next scan. Use /status for service health.";
      }
      await db
        .prepare("INSERT INTO tgacks(target,data,chat_id,message_id,created_at) VALUES(?,?,?,?,?)")
        .bind("icc", data, chat, "cmd-close-" + Math.floor(Date.now() / 1000), Math.floor(Date.now() / 1000))
        .run();
      await recordJob(db, {
        job_id: `ack:close:${chat}:${Math.floor(Date.now() / 1000)}`,
        service: "icc-engine",
        kind: "telegram_command",
        status: "C|close",
        detail: `typed /close by chat ${chat} → relayed to /acks for the next engine scan`,
      });
      return "✅ Close queued — icc-engine applies C|close on its next scan (closes the most recent open trade).";
    } catch (e) {
      return "Could not queue close: " + String(e).slice(0, 120);
    }
  }
  if (text === "/report" || text === "/daily") {
    try {
      const cur = await kvGet(db, "report_owner");
      if (!cur) await kvSet(db, "report_owner", { chat: String(chatId), setAt: Date.now() });
    } catch (e) { /* registration best-effort */ }
    return buildReport(ctx, chatId, "daily", settings);
  }
  if (text === "/reminders") {
    try {
      return remindersText(await listReminders(db, chatId), settings);
    } catch (e) {
      return "Reminders unavailable: " + String(e).slice(0, 120);
    }
  }
  if (/^\/remind\s+\d+/.test(text)) {
    const m = text.match(/^\/remind\s+(\d+(?:\.\d+)?)\s+(?:every\s+)?(.+)$/);
    if (!m) return "Usage:\n/remind 48 <text>\n/remind 24 every <text>";
    const hours = parseFloat(m[1]);
    const body = m[2].trim();
    const repeat = /\bevery\b/.test(text);
    try {
      const r = await addReminder(db, chatId, body, hours, repeat ? Math.max(1, Math.round(hours)) : 0);
      return `✅ Reminder #${r.id} set${repeat ? ` (repeats every ${Math.round(hours)}h)` : ""} for ${fmtClock(r.due, settings.tz)} ${settings.place} time:\n"${body}"`;
    } catch (e) {
      return "Could not store reminder: " + String(e).slice(0, 120);
    }
  }
  if (/^\/delete\s+\d+/.test(text)) {
    const id = parseInt(text.match(/^\/delete\s+(\d+)/)[1], 10);
    try {
      const row = await deleteReminder(db, chatId, id);
      return row
        ? `✅ Reminder #${id} cancelled: "${row.text}"`
        : `No active reminder #${id}. Use /reminders to see active ones.`;
    } catch (e) {
      return "Could not delete: " + String(e).slice(0, 120);
    }
  }
  if (text.startsWith("/forget ")) {
    const chain = text.substring(8).trim();
    try {
      const res = await db
        .prepare("DELETE FROM dispatched WHERE series = ? OR repo = ?")
        .bind(chain, chain)
        .run();
      const n = (res.meta && res.meta.changes) || 0;
      return n
        ? `✅ Chain "${chain}" forgotten — ${n} dispatch record(s) cleared; it can fire again.`
        : `Nothing found for chain "${chain}".`;
    } catch (e) {
      return "Could not forget: " + String(e).slice(0, 120);
    }
  }
  if (text === "/studios") {
    if (!db) return "No database — studio state unavailable.";
    try {
      await ensureTables(db);
      const r = await db
        .prepare("SELECT studio, status, stage, progress, updated_at FROM productions ORDER BY updated_at DESC LIMIT 60")
        .all();
      const rows = r.results || [];
      if (!rows.length) return "No productions recorded yet. Use /run <studio> to dispatch one.";
      const latest = {};
      for (const row of rows) if (!latest[row.studio]) latest[row.studio] = row;
      return (
        "🎬 Studios:\n" +
        Object.entries(latest)
          .map(([s, j]) => `${s}: ${j.status} · ${j.stage} · ${j.progress}%`)
          .join("\n") +
        "\n\nApproval and publishing stay manual."
      );
    } catch (e) {
      return "Could not read studios: " + String(e).slice(0, 120);
    }
  }
  if (text.toLowerCase() === "/stop all") {
    await ensureTables(db);
    await setGlobalStop(db, true);
    await recordJob(db, { job_id: `global-stop-${nowSec()}`, service: "opshub", kind: "global_stop", status: "stopped", detail: "Global stop engaged; new dispatches are blocked" });
    return "🛑 Global stop engaged. New engine dispatches are blocked. Already-running jobs may need to be cancelled in their own workflow.";
  }
  if (text.toLowerCase() === "/resume all") {
    await ensureTables(db);
    await setGlobalStop(db, false);
    await recordJob(db, { job_id: `global-resume-${nowSec()}`, service: "opshub", kind: "global_stop", status: "resumed", detail: "Manual dispatch unlocked; no jobs were started" });
    return "Manual dispatch is unlocked again. Nothing has been started automatically.";
  }
  if ((text.toLowerCase() === "/sync flip" || /^\/run\b/i.test(text)) && await globalStopEnabled(db)) {
    return "🛑 Global stop is engaged. New dispatches are blocked. Use /resume all only when you are ready.";
  }
  if (text.toLowerCase() === "/sync flip") {
    const token = ctx.env.HUB_GITHUB_TOKEN;
    if (!token) return "Cannot sync Flip: HUB_GITHUB_TOKEN is not configured on the hub.";
    try {
      await ensureTables(db);
      const flipBlock = await dispatchBlockedByProject(db, "flip-broker");
      if (flipBlock) return "🛑 " + flipBlock.error;
      const ok = await dispatchGitHub(token, "flip-broker", "opshub.flip", {
        schema_version: 1, action: "sync_deals", requested_by: "telegram",
        approval_required: true,
      });
      await recordJob(db, {
        job_id: `flip-sync:${Math.floor(Date.now() / 1000)}`,
        service: "flip-broker", kind: "repository_dispatch",
        status: ok ? "dispatched" : "dispatch_failed",
        detail: "OpsHub requested a no-discovery deal-state backfill",
      });
      return ok
        ? "🔄 Flip deal sync queued. Existing saved deals will be sent to the dashboard; marketplace discovery is skipped."
        : "Flip sync could not be queued. Check the engine's GitHub access.";
    } catch (e) {
      return "Flip sync failed: " + String(e).slice(0, 100);
    }
  }
  if (/^\/run\b/.test(text)) {
    const arg = (text.split(/\s+/)[1] || "").toLowerCase();
    const requested = arg === "all"
      ? Object.keys(DISPATCH_TARGETS)
      : [canonTarget(arg)].filter(Boolean);
    if (!requested.length) {
      return "Usage: /run trendscope | /run truecrime | /run history | /run icc | /run flip | /run benji | /run all";
    }
    const token = ctx.env.HUB_GITHUB_TOKEN;
    if (!token) return "Cannot dispatch: HUB_GITHUB_TOKEN is not configured on the hub.";
    const lines = [];
    for (const target of requested) {
      const spec = DISPATCH_TARGETS[target];
      if (!spec.repo || !spec.event) {
        lines.push(`${target}: unavailable — ${spec.unavailable}`);
        continue;
      }
      try {
        await ensureTables(db);
        const projectBlocked = await dispatchBlockedByProject(db, spec.repo);
        if (projectBlocked) {
          lines.push(`${target}: blocked — ${projectBlocked.error}`);
          continue;
        }
        const cutoff = Math.floor(Date.now() / 1000) - 600;
        let active = null;
        if (spec.studio) {
          active = await db.prepare(
            "SELECT job_id FROM productions WHERE studio = ? AND status IN ('dispatched','accepted','running','quality_review','awaiting_approval') AND created_at >= ? ORDER BY created_at DESC LIMIT 1"
          ).bind(target, cutoff).first();
        } else {
          active = await db.prepare(
            "SELECT job_id FROM jobs WHERE service = ? AND kind = 'repository_dispatch' AND status = 'dispatched' AND created_at >= ? ORDER BY created_at DESC LIMIT 1"
          ).bind(spec.repo, cutoff).first();
        }
        if (active && active.job_id) {
          lines.push(`${target}: deduplicated (${active.job_id} already active)`);
          continue;
        }
        const jobId = `${target}-${Math.floor(Date.now() / 1000)}-${Math.random().toString(36).slice(2, 8)}`;
        if (spec.studio) {
          await createProduction(db, {
            job_id: jobId, studio: target, status: "dispatched", stage: "research",
            detail: "telegram /run", production_mode: "test",
            qa: { synthetic: true, publishable: false, approval_required: true },
          });
        }
        // Keep synthetic/approval_required in the first nine keys: the studio
        // workflow gates on client_payload.synthetic, and everything past the
        // ten-property GitHub limit is nested under `meta`.
        const payload = spec.studio ? {
          schema_version: "1.0", event: spec.event, job_id: jobId, studio: target,
          topic: "", synthetic: true, approval_required: true,
          requested_by: "telegram", language: spec.language,
          format: "short", production_mode: "test",
        } : {
          schema_version: "1.0", event: spec.event, job_id: jobId, source: "opshub",
          requested_by: "telegram", production_mode: "test", approval_required: true,
          ...(target === "icc" ? { shadow: true, paper_only: true } : { discovery_only: true }),
        };
        const result = await dispatchGitHubDetailed(token, spec.repo, spec.event, payload);
        await recordJob(db, {
          job_id: `dispatch:${jobId}`, service: spec.repo,
          kind: "repository_dispatch", status: result.ok ? "dispatched" : "dispatch_failed",
          detail: `${target}: ${result.error || ("HTTP " + result.status)} job=${jobId}`,
        });
        if (spec.studio && !result.ok) {
          await updateProduction(db, jobId, { status: "failed", detail: `dispatch failed: ${result.error || result.status}` });
        }
        lines.push(`${target}: ${result.ok ? `dispatched ${jobId} (not a production yet)` : `dispatch FAILED (${result.error || result.status})`}`);
      } catch (e) {
        lines.push(`${target}: dispatch error ${String(e).slice(0, 80)}`);
      }
    }
    const queued = lines.filter((line) => /dispatched|deduplicated/.test(line)).length;
    return lines.join("\n") + `\nQueued ${queued}/${requested.length}. Tracking: /jobs`;
  }
  if (/^\/(approve|cancel|retry)\b/.test(text)) {
    const parts = text.split(/\s+/);
    const verb = parts[0].slice(1);
    let id = parts[1];
    if (!id && verb === "cancel" && db) {
      try {
        const active = await db.prepare(
          "SELECT job_id FROM productions WHERE status NOT IN ('complete','cancelled','failed') ORDER BY updated_at DESC LIMIT 1"
        ).first();
        id = active && active.job_id;
      } catch (e) { id = null; }
    }
    if (!id) return `Usage: /${verb} JOB_ID`;
    if (!db) return "No database.";
    try {
      await ensureTables(db);
      const job = await getProduction(db, id);
      if (!job) return `No job ${id}. Use /jobs to list.`;
      if (verb === "approve") {
        if (!["quality_review", "awaiting_approval"].includes(job.status))
          return `Cannot approve ${id} while ${job.status}.`;
        const qa = job.qa || {};
        if (qa.verdict !== "pass" || (Array.isArray(qa.blocking_failures) && qa.blocking_failures.length)) {
          return `Cannot approve ${id}: QA is ${qa.verdict || "missing"}. An empty or blocked QA cannot pass.`;
        }
        const synthetic = qa.synthetic === true || qa.publishable !== true;
        await updateProduction(db, id, {
          status: "approved", approved_at: nowSec(),
          detail: synthetic ? "test result reviewed (synthetic, not publishable)" : "approved from Telegram",
        });
        return synthetic
          ? `✅ ${id} test result marked reviewed. It is synthetic and can never be published.`
          : `✅ ${id} approved for the next authorized stage. Publishing is still disabled.`;
      }
      if (verb === "cancel") {
        if (job.status === "complete") return `${id} is already complete.`;
        await updateProduction(db, id, { status: "cancelled", detail: "cancelled from Telegram" });
        return `🛑 ${id} cancelled.`;
      }
      if (TERMINAL_JOBS.has(job.status)) return `Cannot retry ${id} while ${job.status}.`;
      await updateProduction(db, id, {
        status: "accepted", stage: "research", progress: 0,
        detail: "retry requested from Telegram",
      });
      return `🔁 ${id} marked for retry — the studio re-runs on its next dispatch.`;
    } catch (e) {
      return "Job action failed: " + String(e).slice(0, 120);
    }
  }
  if (text === "/storage") {
    if (!db) return "No database.";
    try {
      await ensureTables(db);
      const total = await db.prepare("SELECT COUNT(*) AS n FROM productions").first();
      const done = await db.prepare("SELECT COUNT(*) AS n FROM productions WHERE status = 'complete'").first();
      return (
        `🗄 Productions: ${total ? total.n : 0} total · ${done ? done.n : 0} complete\n` +
        `Durable object storage: ${ctx.env.FILES ? "FILES binding present" : "not provisioned — renders only exist in the studio workspace"}`
      );
    } catch (e) {
      return "Storage read failed: " + String(e).slice(0, 120);
    }
  }
  if (text === "/weather") return weatherTextCmd(ctx, settings);
  if (text === "/news") return newsBlock(ctx, settings, { limit: 8 });
  if (text === "/headlines") {
    const h = await getHeadlines(ctx, false).catch(() => null);
    return headlinesText(h, 10);
  }
  if (text.startsWith("/push")) {
    const parts = text.trim().split(/\s+/);
    const platform = parts[1]?.toLowerCase();
    const epId = parts[2];
    if (!platform || !epId) {
      return "Usage: /push yt <episode-id> /push tiktok <episode-id>";
    }
    try {
      await kvSet(db, "pending_upload:" + chatId, JSON.stringify({ platform, episodeId: epId, setAt: Date.now() }));
      return `✅ Pending upload set: ${platform === 'yt' ? 'YouTube' : platform === 'tiktok' ? 'TikTok' : platform} for episode ${epId}\n\nUpload the video to the corresponding drafts from your device when ready.`;
    } catch (e) {
      return "Failed to set pending upload: " + String(e).slice(0, 80);
    }
  }
  if (/^\/time\b/.test(text)) {
    const arg = text.replace(/^\/time\s*/, "").trim();
    if (!arg) {
      const p = localParts(new Date(), settings.tz);
      return `🕐 ${p.hhmm} ${p.weekday} ${p.date} — ${settings.place} (${settings.tz})`;
    }
    const g = await (async () => {
      try {
        const r = await fetch(
          "https://geocoding-api.open-meteo.com/v1/search?count=1&language=en&name=" + encodeURIComponent(arg),
          { signal: abort2(6000) }
        );
        const j = await r.json();
        return j.results && j.results[0] ? j.results[0] : null;
      } catch (e) { return null; }
    })();
    if (!g) return `Couldn't find "${arg}".`;
    const tzOf = (g.timezone && tzValid(g.timezone)) ? g.timezone : COUNTRY_TZ[String(g.country || "").trim()];
    if (!tzOf) return `Found ${g.name}${g.country ? `, ${g.country}` : ""} but couldn't detect its timezone. Coordinates: ${g.latitude}, ${g.longitude}`;
    const p = localParts(new Date(), tzOf);
    return `🕐 ${p.hhmm} ${p.weekday} ${p.date} in ${g.name}${g.country ? `, ${g.country}` : ""} (${tzOf})`;
  }
  if (/^\/tz\b/.test(text)) {
    const z = text.replace(/^\/tz\s*/, "").trim();
    if (!z) return `Current timezone: ${settings.tz}. Set with /tz Europe/Istanbul`;
    if (!tzValid(z)) return `"${z}" isn't a valid timezone. Example: /tz Europe/Istanbul`;
    await saveSettings(db, { tz: z });
    const p = localParts(new Date(), z);
    return `✅ Timezone: ${z} — local time now ${p.hhmm} (${p.weekday} ${p.date}).`;
  }
  if (/^\/where\b/.test(text)) {
    const q = text.replace(/^\/where\s*/, "").trim();
    if (!q) {
      return `Current location: ${settings.place} (${settings.lat}, ${settings.lon}) · ${settings.tz}\nSet a new one with /where <city or place>`;
    }
    const geo = await geocode(q);
    if (!geo) return `Couldn't find "${q}". Try /where Limassol or /where "Berlin, Germany".`;
    const tzOf = await lookupTz(q, geo.country);
    const s2 = await saveSettings(db, {
      place: geo.label.split(",")[0].trim(), lat: geo.lat, lon: geo.lon,
      ...(tzOf ? { tz: tzOf } : {}),
    });
    const p = localParts(new Date(), s2.tz);
    const warn = tzOf ? "" : "\n⚠️ Could not auto-detect the timezone — set it with /tz <IANA> (e.g. /tz Europe/Nicosia).";
    return `📍 Location: ${geo.label}\nTimezone ${s2.tz} — local time ${p.hhmm}. Weather, times and news alerts now follow this place.${warn}`;
  }
  if (/^\/(directions|nav)\b/.test(text)) {
    const arg = text.replace(/^\/(directions|nav)\s*/, "").trim();
    if (!arg) return "Usage: /directions <from> to <to>\nExample: /directions Nicosia to Limassol";
    const m = arg.match(/^(.+?)\s+(?:to|->|→)\s+(.+)$/);
    const from = m ? m[1] : settings.place;
    const to = m ? m[2] : arg;
    return directionsText(from, to, false, settings);
  }
  if (/^\/walk\b/.test(text)) {
    const arg = text.replace(/^\/walk\s*/, "").trim();
    const m = arg.match(/^(.+?)\s+(?:to|->|→)\s+(.+)$/);
    const from = m ? m[1] : settings.place;
    const to = m ? m[2] : arg;
    if (!to) return "Usage: /walk <from> to <to>";
    return directionsText(from, to, true, settings);
  }
  if (/^\/area\b/.test(text)) {
    const q = text.replace(/^\/area\s*/, "").trim();
    if (!q) return "Usage: /area <place> — what's around there";
    return areaText(q);
  }
  if (text === "/start" || text === "/help") {
    return `👋 OpsHub v${VERSION}

Commands:
/report — daily report (runs, trading, weather, news, reminders, to-dos)
/reminders · /remind 48 <text> · /remind 24 every <text> · /delete <id>
/weather — now + today/tomorrow where you are
/news — forex calendar (Forex Factory), times in YOUR time
/headlines — free news articles (BBC, ForexLive, Al Jazeera, DW, CNN)
/push yt <ep> · /push tiktok <ep> — mark episode for manual draft upload
/directions <from> to <to> · /walk <from> to <to> · /area <place>
/where <place> — move OpsHub with you (time, weather, alerts shift)
/tz <IANA> — set timezone · /time [place] — what time is it there
/schedules — what is scheduled, next run in your time
/notices — pending operator notices · /review <id> approve|reject|taken|skipped
/health · /jobs · /repos · /status · /sync flip · /run english|turkce|history|all · /forget <chain>

Or just talk to me: "I'm in Turkey now", "remind me every day at 08:00",
"delete it", "any news before I trade?", "how do I get to Limassol?"`;
  }
  if (/^\/schedules?\b/.test(text)) {
    if (!ctx.env.DB) return "Schedule store is unavailable.";
    const data = await listSchedules(ctx.env.DB);
    if (!data.schedules.length) {
      return "No schedules yet. Create one in the dashboard → Schedules (Cyprus time by default).";
    }
    const lines = data.schedules.slice(0, 12).map((s) => {
      const when = s.next_run_at ? fmtDayClock(s.next_run_at, settings.tz) : "no future run";
      return `${s.paused ? "⏸" : "▶️"} ${s.name} — ${s.project} · ${s.summary} · next ${when}${s.last_status ? " · last " + s.last_status : ""}`;
    });
    return `Schedules (${data.summary.active} active · ${data.summary.paused} paused):\n` + lines.join("\n") +
      "\nPause, resume, run now or delete in the dashboard → Schedules.";
  }
  if (/^\/notices\b/.test(text)) {
    try {
      await ensureTables(db);
      const gen = await db.prepare("SELECT id, engine, item_type, item_id, title, note, submitted_by, status, submitted_at FROM notices WHERE status = 'pending' ORDER BY submitted_at DESC LIMIT 20").all();
      const icc = await db.prepare("SELECT id, symbol, timeframe, note, submitted_by, status, submitted_at FROM icc_trade_notices WHERE status = 'pending' ORDER BY submitted_at DESC LIMIT 20").all();
      const rows = [];
      for (const n of (gen.results || [])) rows.push(`• [${n.engine}] ${n.title || n.item_type || "notice"}${n.item_id ? " (" + n.item_id + ")" : ""} · by @${n.submitted_by}${n.note ? " — " + n.note : ""}\n   id ${n.id} · /review ${n.id} approve|reject`);
      for (const n of (icc.results || [])) rows.push(`• [icc] ${n.symbol || ""} ${n.timeframe || ""} · by @${n.submitted_by}${n.note ? " — " + n.note : ""}\n   id ${n.id} · /review ${n.id} taken|skipped`);
      if (!rows.length) return "No pending notices. Operators can flag items from the dashboard; each flag lands here for review.";
      return `Pending notices (${rows.length}):\n` + rows.join("\n");
    } catch (e) {
      return "Notices unavailable: " + String(e).slice(0, 140);
    }
  }
  if (/^\/review\b/.test(text)) {
    const m = text.match(/^\/review\s+(\S+)\s+(approve|reject|approved|rejected|taken|skipped)\b/i);
    if (!m) return "Usage: /review <notice id> approve|reject (or taken|skipped for an ICC trade notice)";
    const id = m[1];
    let action = m[2].toLowerCase();
    if (action === "approve") action = "approved";
    if (action === "reject") action = "rejected";
    try {
      await ensureTables(db);
      const now = Math.floor(Date.now() / 1000);
      const reviewer = "operator";
      const gen = await db.prepare("SELECT id FROM notices WHERE id = ?").bind(id).first();
      if (gen) {
        if (!["approved", "rejected"].includes(action)) return "A general notice accepts approve or reject.";
        await db.prepare("UPDATE notices SET status = ?, reviewed_by = ?, reviewed_at = ?, review_note = COALESCE(review_note, '') WHERE id = ?").bind(action, reviewer, now, id).run();
        return `✅ Notice ${id} ${action} (Telegram).`;
      }
      const icc = await db.prepare("SELECT id FROM icc_trade_notices WHERE id = ?").bind(id).first();
      if (icc) {
        if (!["taken", "skipped"].includes(action)) return "An ICC trade notice accepts taken or skipped.";
        await db.prepare("UPDATE icc_trade_notices SET status = ?, reviewed_by = ?, reviewed_at = ?, review_note = COALESCE(review_note, '') WHERE id = ?").bind(action, reviewer, now, id).run();
        return `✅ Trade notice ${id} ${action} (Telegram). No order was sent.`;
      }
      return `No notice with id ${id}. Use /notices to list pending ones.`;
    } catch (e) {
      return "Review failed: " + String(e).slice(0, 140);
    }
  }
  if (text.startsWith("/")) {
    return "Unknown command. Use /start for the list, or just ask me in plain words.";
  }
  return null;
}

function abort2(ms) {
  return AbortSignal.timeout(ms);
}

// ---------------- Telegram webhook ----------------
// The Telegram webhook handler. Registered under BOTH spellings: the
// register-webhook workflow posts to /telegram (with an optional
// x-telegram-bot-api-secret-token), older setups used /_telegram.
const telegramHandler = async (ctx) => {
  try {
    const missing = telegramProductionError(ctx.env);
    // An empty array is truthy: refusing on `missing` alone rejected every
    // update in production even when the bot was fully configured.
    if (missing && missing.length) {
      console.error("Telegram webhook refused: production auth missing", missing.join(","));
      return ctx.json({ error: "telegram not configured", missing }, 503);
    }
    const ws = String(ctx.env.TELEGRAM_WEBHOOK_SECRET || "").trim();
    if (!ws) return ctx.json({ error: "telegram webhook authentication is not configured" }, 503);
    if (!timingSafeStringEqual(ctx.req.header("x-telegram-bot-api-secret-token") || "", ws)) {
      return ctx.json({ error: "forbidden" }, 403);
    }
    let raw = "";
    try { raw = await ctx.req.text(); } catch (e) { raw = ""; }
    let update = null;
    try { update = JSON.parse(raw); } catch (e) { update = null; }
    if (!update || typeof update !== "object") return ctx.json({ error: "invalid update body" }, 400);
    const incomingChat =
      (update.message && update.message.chat && update.message.chat.id) ??
      (update.callback_query && update.callback_query.message &&
        update.callback_query.message.chat && update.callback_query.message.chat.id);
    const allowedChats = String(ctx.env.TELEGRAM_CHAT_ID || "")
      .split(",").map((value) => value.trim()).filter(Boolean);
    if (incomingChat == null) return ctx.json({ error: "unsupported update" }, 400);
    if (allowedChats.length && !allowedChats.includes(String(incomingChat))) {
      return ctx.json({ error: "forbidden" }, 403);
    }
    const botToken = ctx.env.TELEGRAM_BOT_TOKEN;
    const db = ctx.env.DB;
    if (db) {
      try {
        await ensureTables(db);
        const kind = update.callback_query ? "callback_query" : update.message ? "message" : "other";
        const recorded = await recordTelegramUpdate(db, { update, raw, kind, chatId: incomingChat });
        if (!recorded.stored) return ctx.json({ status: "ok", duplicate: true }, 200);
      } catch (e) {
        console.error("Telegram update ledger failed:", e);
      }
    }
    const settings = db ? await getSettings(db) : { ...DEFAULT_SETTINGS };
    const echo = ctx.req.query("echo") === "1"; // test mode: no Telegram delivery

    let reply = null;
    let chatId = null;
    let needsAI = false;
    let userText = "";

    if (update.message && update.message.text) {
      const text = update.message.text.trim();
      chatId = update.message.chat.id;
      userText = text;

      if (db && text.startsWith("/")) {
        try { await ensureTables(db); } catch (e) { /* surfaced below if critical */ }
        reply = await handleCommand(text, chatId, ctx, settings);
      } else {
        needsAI = true;
      }
    }

    if (update.callback_query) {
      chatId = update.callback_query.message.chat.id;
      const data = update.callback_query.data || "";
      const cbId = update.callback_query.id || "";
      const msgId = String(update.callback_query.message.message_id || "");
      // Telegram keeps a pressed button spinning until it is answered — always ack.
      const answerCb = async (toast) => {
        if (!botToken || !cbId) return;
        try {
          await fetch("https://api.telegram.org/bot" + botToken + "/answerCallbackQuery", {
            method: "POST",
            headers: { "Content-Type": "application/json", "User-Agent": "OpsHub" },
            body: JSON.stringify({
              callback_query_id: cbId,
              ...(toast ? { text: toast } : {}),
            }),
          });
        } catch (e) { /* best-effort */ }
      };

      if (data.startsWith("delete:") && db) {
        const id = parseInt(data.substring(7), 10);
        try {
          await ensureTables(db);
          const row = await deleteReminder(db, chatId, id);
          reply = row
            ? `✅ Reminder #${id} cancelled: "${row.text}"`
            : `No active reminder #${id}.`;
        } catch (e) {
          reply = "Could not delete: " + String(e).slice(0, 120);
        }
        await answerCb();
      } else if (/^T\|(take|contacted|posted):([A-Za-z0-9._:-]{1,160})$/.test(data) && db) {
        // Business Flip buttons are relayed through OpsHub; Flip never polls Telegram.
        const match = data.match(/^T\|(take|contacted|posted):([A-Za-z0-9._:-]{1,160})$/);
        const allowedChats = String(ctx.env.TELEGRAM_CHAT_ID || "").split(",").map((x) => x.trim()).filter(Boolean);
        if (allowedChats.length && !allowedChats.includes(String(chatId))) {
          await answerCb("This chat is not authorized.");
        } else {
          try {
            await ensureTables(db);
            if (await globalStopEnabled(db)) {
              await answerCb("🛑 Global stop is engaged; new dispatches are blocked.");
              return ctx.json({ status: "ok" });
            }
            const flipBlock = await dispatchBlockedByProject(db, "flip-broker");
            if (flipBlock) {
              await answerCb("🛑 " + flipBlock.error);
              return ctx.json({ status: "ok" });
            }
            const token = ctx.env.HUB_GITHUB_TOKEN;
            if (!token) {
              await answerCb("Flip dispatch is not configured.");
            } else {
              // One shared rule set: reject an invalid or repeated press before
              // any dispatch, and persist the accepted transition first.
              const target = normalizeDealState(match[1]);
              const current = await getDealState(db, match[2]);
              if (!current) {
                await answerCb("Unknown deal — nothing changed.");
                return ctx.json({ status: "ok" });
              }
              if (current.status === target) {
                await answerCb("Already " + target + " — nothing changed.");
                return ctx.json({ status: "ok" });
              }
              if (!isValidDealTransition(current.status, target)) {
                await answerCb("Not allowed: " + current.status + " -> " + target + ". Allowed: " +
                  (current.next_states.join(", ") || "none") + ".");
                return ctx.json({ status: "ok" });
              }
              const callbackKey = "tg:" + (cbId || msgId + ":" + data);
              const transition = await recordDealTransition(db, {
                dealId: match[2], toState: target, source: "telegram",
                actor: "chat:" + maskChatId(chatId), note: "Telegram button",
                eventKey: callbackKey, delivery: "recorded",
              });
              if (!transition.ok) {
                await answerCb(transition.error || "That change is not allowed.");
                return ctx.json({ status: "ok" });
              }
              if (transition.duplicate) {
                await answerCb("Already " + target + " — nothing changed.");
                return ctx.json({ status: "ok" });
              }
              let delivered = "dispatch_failed";
              try {
                delivered = await dispatchGitHub(token, "flip-broker", "opshub.flip", {
                  schema_version: 1,
                  action: "deal_status",
                  deal_id: match[2],
                  status: target,
                  requested_by: "telegram",
                  approval_required: true,
                }) ? "dispatched" : "dispatch_failed";
              } catch (_) { delivered = "dispatch_failed"; }
              await setTransitionDelivery(db, callbackKey, delivered);
              await recordJob(db, {
                job_id: `flip-ack:${msgId}:${data}`,
                service: "flip-broker",
                kind: "telegram_button",
                status: delivered,
                detail: `Operator pressed ${target} for deal ${match[2]} (${current.status} -> ${target}); engine relay ${delivered}`,
              });
              await answerCb(delivered === "dispatched"
                ? "Logged " + target + " — the engine applies it on its next run."
                : "Saved " + target + " in OpsHub; the engine relay failed.");
            }
          } catch (e) {
            await answerCb("Flip update failed: " + String(e).slice(0, 50));
          }
        }
      } else if (/^T\|(take|risky|no|both|swap|cswap|tpup)$|^C\|close/.test(data) && db) {
        // icc-engine setup-card buttons: store the choice; the engine's next
        // scan pulls it from POST /acks and applies it via handle_ack().
        try {
          await ensureTables(db);
          await db
            .prepare(
              "INSERT OR IGNORE INTO tgacks(target,data,chat_id,message_id,created_at) VALUES(?,?,?,?,?)"
            )
            .bind("icc", data, String(chatId), msgId, Math.floor(Date.now() / 1000))
            .run();
          await recordJob(db, {
            job_id: `ack:${msgId}:${data}`,
            service: "icc-engine",
            kind: "telegram_button",
            status: data,
            detail: `pressed by chat ${chatId} → relayed to /acks for the next engine scan`,
          });
          if (echo) {
            const c = await db
              .prepare("SELECT COUNT(*) AS n FROM tgacks WHERE target = 'icc'")
              .first();
            reply = `ack stored: ${data} | msg ${msgId} | icc acks in db: ${c ? c.n : "?"}`;
          }
          await answerCb("✅ Recorded — icc-engine applies it on its next scan.");
        } catch (e) {
          await answerCb("Could not record: " + String(e).slice(0, 60));
        }
      } else {
        await answerCb();
      }
    }

    // AI path: ack fast, resolve in background with live context + protocol.
    // ?echo=1 runs it synchronously and returns the text instead of sending
    // (test hook — verifies context/protocol without spamming a chat).
    if (needsAI) {
      const work = (async () => {
        if (!ctx.env.GROQ_API_KEY && !ctx.env.GEMINI_API_KEY) return "AI is not configured.";
        try {
          await ensureTables(db);
          await pushChatLog(db, chatId, "user", userText);
          const [statuses, reminders] = await Promise.all([
            repoStatuses(ctx).catch(() => null),
            listReminders(db, chatId).catch(() => []),
          ]);
          const context = await aiContext(db, chatId, settings, statuses, reminders);
          const messages = [
            { role: "system", content: `You are OpsHub, a personal Telegram operations assistant (AI studio fleet + trading + daily planning).\n\n${context}\n\n${aiRules(settings)}` },
            { role: "user", content: userText },
          ];
          // Shared gateway: Gemini then Groq, with automatic fallback and
          // health recorded from the real response.
          const aiResult = await aiComplete(ctx.env, { task: "telegram", messages, maxTokens: 500 });
          const aiReply = aiResult.ok ? aiResult.text : "";
          if (!aiReply) return "AI had an issue (no provider completed the request). Try /start for commands.";
          const out = await runProtocol(aiReply, chatId, ctx, settings);
          const finalText = out.text || aiReply;
          await pushChatLog(db, chatId, "bot", finalText);
          return finalText;
        } catch (e) {
          console.error("Groq AI error:", e);
          return "AI is having issues. Try /start for commands.";
        }
      })();

      if (echo) {
        const text = await work;
        return ctx.json({ status: "ok", reply: text }, 200);
      }

      if (botToken && chatId) {
        try {
          await fetch("https://api.telegram.org/bot" + botToken + "/sendChatAction", {
            method: "POST",
            headers: { "Content-Type": "application/json", "User-Agent": "OpsHub" },
            body: JSON.stringify({ chat_id: chatId, action: "typing" }),
          });
        } catch (e) { /* best-effort */ }
      }
      ctx.executionCtx.waitUntil(
        work.then((t) => (botToken && chatId ? sendTelegram(botToken, chatId, t) : null))
      );
      return ctx.json({ status: "ok" }, 200);
    }

    if (reply && chatId && botToken && !echo) {
      await sendTelegram(botToken, chatId, reply);
    }

    return ctx.json({ status: "ok", reply: reply || undefined }, 200);
  } catch (e) {
    console.error("Telegram webhook error:", e);
    return ctx.json({ status: "ok", error: String((e && e.message) || e) }, 200);
  }
};
// Only POST carries an update; a browser GET must not reach the handler.
app.post("/_telegram", telegramHandler);
app.post("/telegram", telegramHandler);

// ---------------- button-ack relay (icc-engine pulls these each scan) --------
// Telegram delivers callback queries to this webhook, but icc-engine can only
// read them via getUpdates while its workflow run is alive — so presses are
// stored here and the engine claims them with an HMAC-signed POST /acks.
//   {"op":"list"}                     -> {acks:[{id,data,created_at}]}
//   {"op":"consume","ids":[1,2,3]}    -> {ok:true, consumed:n}
app.post("/acks", async (ctx) => {
  try {
    const raw = await ctx.req.text();
    const secret = ctx.env.HUB_WEBHOOK_SECRET;
    if (!secret) return ctx.json(HTTP_UNAVAILABLE, 503);
    const checked = await checkSignedWrite({
      verifySignature, raw,
      signature: ctx.req.header("x-hub-signature-256") || "",
      timestamp: ctx.req.header("x-hub-timestamp") || "",
      secret,
    });
    if (!checked.ok) return ctx.json({ error: checked.error || "invalid signature" }, 401);
    if (!ctx.env.DB) return ctx.json({ error: "No DB" }, 500);
    let body;
    try { body = JSON.parse(raw); } catch (_) { return ctx.json({ error: "bad json" }, 400); }
    // Keep this integration independent from unrelated dashboard migrations.
    // The acknowledgement bridge only needs its own queue table; running the
    // full application schema here made ICC fail whenever any other additive
    // D1 migration was incompatible with the current production database.
    await ctx.env.DB.prepare(
      "CREATE TABLE IF NOT EXISTS tgacks (id INTEGER PRIMARY KEY AUTOINCREMENT, target TEXT NOT NULL, data TEXT NOT NULL, chat_id TEXT, message_id TEXT, created_at INTEGER, UNIQUE(target, message_id, data))"
    ).run();
    const acksLimit = await takeLimit(ctx.env.DB, { key: rateLimitKey("acks", "engine"), limit: 120, windowS: 60 });
    if (!acksLimit.allowed) {
      return ctx.json(rateLimitBody(acksLimit, "acks"), 429, { "retry-after": String(acksLimit.retry_after_s) });
    }

    if (body.op === "consume") {
      const ids = (Array.isArray(body.ids) ? body.ids : [])
        .map(Number)
        .filter((n) => Number.isFinite(n));
      if (!ids.length) return ctx.json({ ok: true, consumed: 0 });
      const ph = ids.map(() => "?").join(",");
      const res = await ctx.env.DB
        .prepare(`DELETE FROM tgacks WHERE target = 'icc' AND id IN (${ph})`)
        .bind(...ids)
        .run();
      return ctx.json({ ok: true, consumed: (res.meta && res.meta.changes) || 0 });
    }

    const rows = await ctx.env.DB
      .prepare("SELECT id, data, created_at FROM tgacks WHERE target = 'icc' ORDER BY id ASC LIMIT 50")
      .all();
    return ctx.json({ acks: rows.results || [] });
  } catch (e) {
    // Keep the response bounded while retaining actionable diagnostics in
    // Worker logs. Never log request bodies, signatures, or shared secrets.
    console.error("[acks] request failed", {
      name: String((e && e.name) || "Error"),
      message: String((e && e.message) || e).slice(0, 300),
    });
    return ctx.json({ error: String((e && e.message) || e).slice(0, 200) }, 500);
  }
});

// ---------------- sweep: Convex cron pings this every 5 minutes ----------------
app.post("/sweep", async (ctx) => {
  const raw = await ctx.req.text();
  const denied = await requireCronSignature(ctx, raw);
  if (denied) return denied;
  if (!ctx.env.DB) return ctx.json({ error: "No DB" }, 500);
  try {
    await ensureTables(ctx.env.DB);
    const now = Math.floor(Date.now() / 1000);
    const due = await ctx.env.DB
      .prepare(
        "SELECT id, chat_id, text, due_at, repeat_h FROM reminders WHERE active = 1 AND due_at <= ? LIMIT 20"
      )
      .bind(now)
      .all();
    const rows = due.results || [];
    const botToken = ctx.env.TELEGRAM_BOT_TOKEN;
    let fired = 0;
    for (const r of rows) {
      if (botToken) {
        const ok = await sendTelegram(botToken, r.chat_id, `⏰ Reminder #${r.id}: ${r.text}`);
        if (!ok) continue;
      }
      if (r.repeat_h > 0) {
        let next = r.due_at;
        while (next <= now) next += r.repeat_h * 3600;
        await ctx.env.DB
          .prepare("UPDATE reminders SET due_at = ? WHERE id = ?")
          .bind(next, r.id)
          .run();
      } else {
        await ctx.env.DB
          .prepare("UPDATE reminders SET active = 0 WHERE id = ?")
          .bind(r.id)
          .run();
      }
      fired++;
    }
    let alerts = 0;
    try { alerts = await newsAlerts(ctx); } catch (e) { /* alerts best-effort */ }
    let post = 0;
    try { post = await newsPost(ctx); } catch (e) { /* post-release best-effort */ }    let fails = { found: 0, sent: 0 };
    try { fails = await failureWatch(ctx); } catch (e) { console.error("failureWatch:", e); }

    // Operator schedules: due occurrences are claimed idempotently and the
    // same stop/intent guards as a manual dispatch are applied first.
    let scheduled = { due: 0, completed: 0, failed: 0, blocked: 0, missed: 0 };
    try {
      scheduled = await runDue(ctx.env.DB, now, {
        blocked: (schedule) => scheduledBlockedReason(ctx.env, schedule),
        execute: (schedule) => executeSchedule(ctx.env, schedule),
      });
    } catch (e) { console.error("scheduler:", e); }

    // Self-heal icc-engine: GitHub's scheduled cron misses slots (it went
    // 90+ minutes without a run today), so if the last scan is >20min old
    // and nothing is queued/running, re-dispatch it ourselves.
    let icc = "skipped";
    try {
      const token = ctx.env.HUB_GITHUB_TOKEN;

      if (token) {

        const j = await ghGet("/repos/ParadisLabs/icc-engine/actions/runs?per_page=3", token);
        const runs = j.workflow_runs || [];
        const active = runs.some((r) => r.status === "queued" || r.status === "in_progress");
        const last = runs[0] ? Date.parse(runs[0].created_at) : 0;
        const staleMin = last ? (Date.now() - last) / 60000 : 1e9;
        const dispRaw = await kvGet(ctx.env.DB, "icc_dispatch");
        const dispT = dispRaw ? (JSON.parse(dispRaw).t || 0) : 0;
        const dispAgeMin = Date.now() / 1000 / 60 - dispT / 60;
        const stopped = await globalStopEnabled(ctx.env.DB);
        // The cron must respect operator intent exactly like a manual dispatch.
        const iccBlock = await dispatchBlockedByProject(ctx.env.DB, "icc-engine");
        if (!stopped && !iccBlock && !active && staleMin > 20 && dispAgeMin > 20) {
          const ok = await dispatchGitHub(token, "icc-engine", "icc.run", {
            reason: "sweep self-heal", staleMin: Math.round(staleMin),
          });
          if (ok) {
            await kvSet(ctx.env.DB, "icc_dispatch", { t: Math.floor(Date.now() / 1000) });
            icc = "dispatched";
          } else icc = "dispatch_failed";
        } else icc = stopped ? "global_stop" : iccBlock ? "project_" + iccBlock.state : active ? "running" : "fresh";
      } else icc = "no_token";
    } catch (e) { icc = "error:" + String(e).slice(0, 40); }

    // Signal outcomes advance on the same 5-minute sweep. Non-fatal on purpose:
    // a candle provider outage must never break reminders or alerts.
    let outcomes = { evaluated: 0, failures: 0 };
    try {
      const outcomeRun = await evaluateOpenSignals(ctx.env.DB, { fetchCandles }, { limit: 4 });
      outcomes = {
        evaluated: outcomeRun.evaluated.length,
        failures: outcomeRun.failures.length,
        rule_version: outcomeRun.rule_version,
      };
    } catch (e) {
      outcomes = { error: String(e).slice(0, 80) };
    }

    // Open paper plans close only on a real provider candle that touches the
    // stored stop or final target. A provider outage skips the plan.
    let paper = { checked: 0, resolved: [], skipped: [] };
    try {
      paper = await autoResolvePaperTrades(ctx.env.DB, { fetchCandles }, { limit: 5 });
    } catch (e) {
      paper = { checked: 0, resolved: [], skipped: [{ reason: String(e).slice(0, 80) }] };
    }

    return ctx.json({ status: "ok", global_stop: await globalStopEnabled(ctx.env.DB), due: rows.length, fired, alerts, post, fails: fails.found, icc, scheduled, outcomes, paper });
  } catch (e) {
    console.error("Sweep error:", e);
    return ctx.json({ error: String(e).slice(0, 200) }, 500);
  }
});

// ---------------- ingest (dedup + HMAC events) ----------------
app.post("/ingest", async (ctx) => {
  try {
    const raw = await ctx.req.text();
    let body;
    try { body = JSON.parse(raw); } catch (_) { return ctx.json({ error: "bad json" }, 400); }
    const token = ctx.env.HUB_GITHUB_TOKEN;

    const secret = ctx.env.HUB_WEBHOOK_SECRET;
    if (!secret) {
      if (ctx.env.DB) await ensureTables(ctx.env.DB);
      return ctx.json(HTTP_UNAVAILABLE, 503);
    }
    const checked = await checkSignedWrite({
      verifySignature, raw,
      signature: ctx.req.header("x-hub-signature-256") || "",
      timestamp: ctx.req.header("x-hub-timestamp") || "",
      secret,
    });
    if (!checked.ok) return ctx.json({ error: checked.error || "invalid signature" }, 401);
    // A signed Business Flip probe verifies URL + shared HMAC without writing
    // an event, creating a job, or invoking any provider.
    if (body.type === "system.healthcheck" && body.source === "flip" && body.event_id === "flip-webhook-healthcheck") {
      return ctx.json({ status: "ok", event: body.type, stored: false }, 200);
    }
    if (!ctx.env.DB) return ctx.json({ status: "ok", event: body.type, stored: false }, 200);
    await ensureTables(ctx.env.DB);
    const ingestLimit = await takeLimit(ctx.env.DB, {
      key: rateLimitKey("ingest", body.repo || body.source || "hub"), limit: 600, windowS: 60,
    });
    if (!ingestLimit.allowed) {
      return ctx.json(rateLimitBody(ingestLimit, "ingest"), 429, { "retry-after": String(ingestLimit.retry_after_s) });
    }
    const r = await storeEvent(ctx.env.DB, body);
    // A manual search is only marked finished when the engine reports what the
    // provider really returned. A failed search stays retryable.
    if (body.type === "flip.search_completed" && body.search_id) {
      try {
        await finishFlipSearch(ctx.env.DB, body.search_id, {
          status: String(body.status || "completed").slice(0, 40),
          results: Number(body.results) || 0,
          error: String(body.error || ""),
          retryable: body.retryable === true || body.status !== "completed",
        });
      } catch (_) { /* the stored event still keeps the raw receipt */ }
    }
    // A signal is a first-class record, not just an audit row: it is stored in
    // its own table so the dashboard can list, filter and chart it even when the
    // engine's ephemeral runner is gone.
    let signal = null;
    if (isSignalEvent(body.type)) {
      try {
        signal = await ingestSignalEvent(ctx.env.DB, body);
        // A managed close by ICC itself closes any open paper plan for the
        // same signal, so tracking follows the engine and never waits for a
        // manual stop or a second candle rule to agree.
        if (signal && signal.realized_r !== null && signal.realized_r !== undefined && String(signal.status) === "closed") {
          try {
            const paperClosed = await closePaperTradesFromEngine(
              ctx.env.DB, signal.signal_id, Number(signal.realized_r),
              body.exit_price,
              "icc-engine closed the tracked trade: " + String(body.reason || "managed close").slice(0, 200)
            );
            signal = { ...signal, paper_closed: paperClosed.closed, paper_skipped: paperClosed.skipped };
          } catch (e) {
            signal = { ...signal, paper_error: String(e).slice(0, 120) };
          }
        }
      } catch (e) {
        signal = { action: "error", error: String(e).slice(0, 120) };
      }
    }
    await recordJob(ctx.env.DB, {
      job_id: body.event_id || `${body.type}:${body.repo || body.channel_name || body.source || "hub"}`,
      service: body.repo || body.channel_name || body.source || "hub",
      kind: body.type,
      status: r.stored ? "recorded" : "duplicate",
      detail: JSON.stringify(body).slice(0, 500),
    });
    return ctx.json({ status: "ok", event: body.type, ...r, ...(signal ? { signal } : {}) }, 200);
  } catch (e) {
    console.error("Ingest error:", e);
    return ctx.json({ error: "internal error" }, 500);
  }
  if (!token || !body.repo) {
    return ctx.json({ error: "missing token or repo" }, 400);
  }

  const seriesName = body.client_payload?.series_name || "";
  const episode = body.client_payload?.episode || "";
  const dedupKey = body.repo + ":" + seriesName + ":" + episode;

  if (ctx.env.DB) {
    try {
      await ensureTables(ctx.env.DB);
      const existing = await ctx.env.DB
        .prepare("SELECT id FROM dispatched WHERE dedup_key = ?")
        .bind(dedupKey).first();

      if (existing) {
        return ctx.json({
          status: "duplicate",
          message: "Episode already dispatched: " + dedupKey,
        }, 200);
      }

      await ctx.env.DB
        .prepare(
          "INSERT INTO dispatched (dedup_key, repo, series, episode, dispatched_at) VALUES (?, ?, ?, ?, ?)"
        )
        .bind(dedupKey, body.repo, seriesName, episode, new Date().toISOString()).run();
    } catch (e) {
      console.error("D1 dedup error:", e);
    }
  }

  const success = await dispatchGitHub(token, body.repo, "opshub.produce", body.client_payload);
  if (ctx.env.DB) {
    await recordJob(ctx.env.DB, {
      job_id: `dispatch:${dedupKey}`,
      service: body.repo,
      kind: "repository_dispatch",
      status: success ? "dispatched" : "dispatch_failed",
      detail: `topic=${seriesName || "-"} episode=${episode || "-"}`,
      created_at: Math.floor(Date.parse(body.client_payload?.dispatched_at || "") / 1000) || nowSec(),
    });
  }
  return ctx.json({ status: success ? "accepted" : "dispatch_failed", dedup_key: dedupKey }, 200);
});

// ---------------- legacy emit ----------------
app.post("/emit", async (ctx) => {
  try {
    const raw = await ctx.req.text();
    const denied = await requireHubSignature(ctx, raw);
    if (denied) return denied;
    let body;
    try { body = JSON.parse(raw); } catch (_) { return ctx.json({ error: "bad json" }, 400); }

    const secret = ctx.env.HUB_WEBHOOK_SECRET;
    if (body && body.type && !body.repo) {
      if (!secret) {
        if (ctx.env.DB) await ensureTables(ctx.env.DB);
        return ctx.json(HTTP_UNAVAILABLE, 503);
      }
      // Already verified by requireHubSignature above, including the optional
      // timestamp freshness window; do not verify the same body twice with a
      // different canonical string.
      if (ctx.env.DB) {
        await ensureTables(ctx.env.DB);
        const r = await storeEvent(ctx.env.DB, body);
        return ctx.json({ status: "accepted", ...r }, 200);
      }
      return ctx.json({ status: "accepted", stored: false }, 200);
    }

    const token = ctx.env.HUB_GITHUB_TOKEN;
    if (ctx.env.DB) await ensureTables(ctx.env.DB);
    if (await globalStopEnabled(ctx.env.DB)) {
      return ctx.json({ status: "accepted", dispatch: "blocked_global_stop" }, 200);
    }
    if (token && body.repo) {
      await dispatchGitHub(token, body.repo, "legacy.produce", body.client_payload);
    }
    return ctx.json({ status: "accepted" }, 200);
  } catch (e) {
    return ctx.json({ error: "internal error" }, 500);
  }
});

// ---------------- read endpoints ----------------
// ---------------- webhook diagnostics ----------------
// Telegram's getWebhookInfo (no token echoed back) is the only way to see
// where updates are actually landing and why presses might go missing.
app.get("/tg-webhook-info", async (ctx) => {
  const denied = requireOperator(ctx);
  if (denied) return denied;
  if (!(ctx.env.TELEGRAM_BOT_TOKEN || "").trim()) return ctx.json({ error: "no bot token configured" }, 500);
  const info = await webhookHealth(ctx);
  return info ? ctx.json({ ok: true, result: info }) : ctx.json({ error: "telegram unreachable" }, 502);
});

// JSON health snapshot for scripts/dashboards (Telegram /health is the same data).
// Register this worker's Telegram webhook (the worker calls Telegram
// directly with its own TELEGRAM_BOT_TOKEN so Telegram can resolve the
// webhook URL from the same network the worker is reachable on).
app.post("/set-webhook", async (ctx) => {
  const denied = requireOperator(ctx);
  if (denied) return denied;
  const tok = (ctx.env.TELEGRAM_BOT_TOKEN || "").trim();
  if (!tok) return ctx.json({ error: "no bot token configured" }, 500);
  const secret = (ctx.env.TELEGRAM_WEBHOOK_SECRET || "").trim();
  if (!secret) return ctx.json({ error: "TELEGRAM_WEBHOOK_SECRET not configured" }, 503);
  const baseUrl = (ctx.env.HUB_URL || "").trim().replace(/\/?$/, "");
  if (!baseUrl) return ctx.json({ error: "no HUB_URL configured" }, 500);
  const url = baseUrl + "/telegram";
  try {
    const r = await fetch("https://api.telegram.org/bot" + tok + "/setWebhook", {
      method: "POST",
      headers: { "Content-Type": "application/json", "User-Agent": "OpsHub" },
      body: JSON.stringify({
        url,
        secret_token: secret,
        allowed_updates: ["message", "callback_query"],
      }),
    });
    const j = await r.json();
    return ctx.json({ ok: j && j.ok, result: j && j.result });
  } catch (e) {
    return ctx.json({ ok: false, error: String(e).slice(0, 200) }, 502);
  }
});

// Authenticated, read-only command-centre snapshot. This is the single dashboard
// contract: D1 ledger + production jobs + Flip events + repository workflow signals.
async function buildDashboardSnapshot(ctx) {
    try { await ensureTables(ctx.env.DB); } catch (e) { console.error("ensureTables failed:", e); }
    const settings = await getSettings(ctx.env.DB);
    const [engineSignal, jobCounts, productionCounts, jobs, productions, flipEvents, reminders, platformPosts, dealDecisionRows] = await Promise.all([
      // A short budget keeps the page responsive: a cached engine snapshot is
      // served immediately instead of holding the whole dashboard behind GitHub.
      loadEngineSignal(ctx, { budgetMs: Number(ctx.env.ENGINE_BUDGET_MS) || 2500 })
        .catch(() => ({ rows: null, source: "unknown", age_s: null, degraded: true })),
      ctx.env.DB.prepare("SELECT kind, status, COUNT(*) AS count FROM jobs GROUP BY kind, status").all().catch(() => ({ results: [] })),
      ctx.env.DB.prepare("SELECT status, COUNT(*) AS count FROM productions GROUP BY status").all().catch(() => ({ results: [] })),
      ctx.env.DB.prepare("SELECT job_id, service, kind, status, detail, url, created_at, updated_at FROM jobs ORDER BY updated_at DESC LIMIT 40").all().catch(() => ({ results: [] })),
      ctx.env.DB.prepare("SELECT job_id, studio, topic, status, stage, progress, output, qa, approved_at, created_at, updated_at FROM productions WHERE status IN ('awaiting_approval','quality_review','blocked') OR job_id IN (SELECT job_id FROM productions ORDER BY updated_at DESC LIMIT 30) ORDER BY updated_at DESC LIMIT 120").all().catch(() => ({ results: [] })),
      ctx.env.DB.prepare("SELECT type, payload, received_at FROM events WHERE type LIKE 'flip.%' ORDER BY received_at DESC, rowid DESC LIMIT 150").all().catch(() => ({ results: [] })),
      ctx.env.DB.prepare("SELECT id, text, due_at, repeat_h FROM reminders WHERE active = 1 ORDER BY due_at ASC LIMIT 12").all().catch(() => ({ results: [] })),
      ctx.env.DB.prepare("SELECT id, episode_id, studio, platform, channel_key, visibility, status, attempt_count, last_error, owner_message, decided_by, decided_at, created_at, updated_at, published_at FROM platform_posts ORDER BY created_at DESC LIMIT 20").all().catch(() => ({ results: [] })),
      ctx.env.DB.prepare("SELECT deal_id, decision, operator, note, decided_at FROM deal_decisions").all().catch(() => ({ results: [] })),
    ]);

    const counts = { total: 0, completed: 0, running: 0, failed: 0, awaiting: 0, recordedEvents: 0 };
    for (const row of (jobCounts && jobCounts.results) || []) {
      if (!row) continue;
      const n = Number(row.count) || 0;
      counts.total += n;
      const status = String(row.status || "").toLowerCase();
      if (status === "recorded") counts.recordedEvents += n;
      if (row.kind === "production_status") continue;
      if (["success", "complete", "completed"].includes(status)) counts.completed += n;
      if (["running", "in_progress", "queued", "accepted"].includes(status)) counts.running += n;
      if (["failed", "dispatch_failed", "failure", "timed_out"].includes(status)) counts.failed += n;
      if (["awaiting_approval", "quality_review", "blocked"].includes(status)) counts.awaiting += n;
    }

    for (const row of (productionCounts && productionCounts.results) || []) {
      if (!row) continue;
      const n = Number(row.count) || 0;
      if (row.status === "complete") counts.completed += n;
      if (["accepted", "dispatched", "running"].includes(row.status)) counts.running += n;
      if (row.status === "failed") counts.failed += n;
      if (["awaiting_approval", "quality_review", "blocked"].includes(row.status)) counts.awaiting += n;
    }

    const productionRows = ((productions && productions.results) || []).map((row) => {
      if (!row) return null;
      let rawQa = {};
      try { rawQa = JSON.parse(row.qa || "{}"); } catch (_) { rawQa = {}; }
      const qa = {
        verdict: typeof rawQa.verdict === "string" ? rawQa.verdict : "",
        synthetic: rawQa.synthetic === true,
        publishable: rawQa.publishable === false ? false : rawQa.publishable === true ? true : undefined,
        blocking_failures: Array.isArray(rawQa.blocking_failures)
          ? rawQa.blocking_failures.slice(0, 8).map((v) => String(v).slice(0, 160)) : [],
      };
      const output = /^https:\/\/github\.com\/[^/]+\/[^/]+\/actions\/runs\/\d+$/.test(String(row.output || ""))
        ? row.output : "";
      const { output: _output, qa: _qa, ...safeRow } = row;
      return { ...safeRow, qa, ...(output ? { output } : {}) };
    });

    // Rebuild each deal's latest state from the immutable, deduplicated event stream.
    const dealMap = new Map();
    for (const row of [...(flipEvents.results || [])].reverse()) {
      let event;
      try { event = JSON.parse(row.payload || "{}"); } catch (_) { continue; }
      if (!event || typeof event !== "object") continue;
      const id = String(event.deal_id || "");
      if (!id) continue;
      const current = dealMap.get(id) || {};
      dealMap.set(id, {
        ...current,
        deal_id: id,
        title: event.title || current.title || id,
        asking: event.asking ?? current.asking ?? null,
        low_comp: event.low_comp ?? current.low_comp ?? null,
        max_offer: event.max_offer ?? current.max_offer ?? null,
        est_list: event.est_list ?? current.est_list ?? null,
        est_spread: event.est_spread ?? current.est_spread ?? null,
        city: event.city || current.city || "",
        country: event.country || current.country || "",
        url: event.url || current.url || "",
        seller: event.seller_name || event.seller || current.seller || "",
        seller_profile: event.seller_profile || current.seller_profile || "",
        origin: event.source || event.origin || current.origin || "",
        provider: event.provider || current.provider || "",
        watch_id: event.watch_id || current.watch_id || "",
        status: event.type === "flip.deal_found" ? "found"
          : event.type === "flip.deal_closed" ? String(event.status || "closed")
          : String(event.status || current.status || "found"),
        updated_at: Number(event.occurred_at || row.received_at || 0),
      });
    }
    const deals = [...dealMap.values()].filter(Boolean).sort((a, b) => (Number(b.updated_at) || 0) - (Number(a.updated_at) || 0)).slice(0, 20);
    // A TAKE/SKIP decision is operator intent stored separately from the imported
    // marketplace event stream, so a Flip sync can never overwrite it.
    const decisionMap = new Map();
    for (const row of (dealDecisionRows && dealDecisionRows.results) || []) { if (!row) continue; decisionMap.set(String(row.deal_id), row); }
    for (const deal of deals) {
      const decision = decisionMap.get(deal.deal_id);
      if (decision) {
        deal.decision = decision.decision;
        deal.decided_at = decision.decided_at;
        deal.decided_by = decision.operator;
        deal.decision_note = decision.note;
      } else {
        deal.decision = null;
      }
      // The pipeline hides what the operator skipped; the record stays in the
      // Saved Deals and history views so a decision can always be undone.
      deal.skipped = deal.decision === "skip";
    }
    const dealsSkipped = deals.filter((deal) => deal.skipped).length;
    const aiHealth = await healthSnapshot(ctx.env.DB).catch(() => ({ providers: [], checked_at: null }));
    const researchView = await listResearch(ctx.env.DB).catch(() => []);
    const mediaView = await mediaSnapshot(ctx.env, ctx.env.DB).catch(() => ({ providers: [], recent_searches: [], staged: [] }));
    const lifecycleView = await loadLifecycle(ctx.env.DB).catch((e) => { console.error("Lifecycle load failed:", e && e.stack ? e.stack : e); return { generated_at: nowSec(), stale_after_s: 0, projects: [], summary: {} }; });
    const lastActivity = new Map();
    for (const job of (jobs && jobs.results) || []) {
      if (!job) continue;
      const key = String(job.service || "unknown");
      if (!lastActivity.has(key)) lastActivity.set(key, Number(job.updated_at || 0));
    }

    const activityAliases = { "flip-broker": "flip", "icc-engine": "icc" };
    const statusRows = engineSignal && Array.isArray(engineSignal.rows) && engineSignal.rows.length
      ? engineSignal.rows
      : REPO_NAMES.map((repo) => ({ repo, wf: "—", state: "unknown", result: "unknown", at: null, url: null }));
    const snapshotNow = nowSec();
    const workflowStaleAfterS = 48 * 3600;
    const engines = statusRows.map((run) => {
      const workflowState = run.state || "unknown";
      const workflowResult = run.result || "unknown";
      const parsed = run.at ? Date.parse(run.at) : NaN;
      const workflowAgeS = Number.isFinite(parsed) ? Math.max(0, snapshotNow - Math.floor(parsed / 1000)) : null;
      const active = ["in_progress", "queued", "waiting", "requested", "pending"].includes(workflowState);
      const missing = workflowAgeS === null;
      const telemetryError = workflowState === "error";
      const workflowStale = !active && (missing || workflowAgeS > workflowStaleAfterS);
      return {
        repo: run.repo,
        workflow: run.wf || "—",
        // Legacy state/result fields stay for existing clients, but a stale or
        // missing workflow signal is never presented as a current success.
        state: telemetryError ? workflowState : (workflowStale ? "unknown" : workflowState),
        result: telemetryError ? workflowResult : (missing ? "unknown" : (workflowStale ? "stale" : workflowResult)),
        run_id: run.run_id || null,
        controls_enabled: run.controls_enabled === true,
        event: run.event || "",
        branch: run.branch || "",
        updated_at: run.at || null,
        url: run.url || null,
        last_activity: lastActivity.get(run.repo) || lastActivity.get(activityAliases[run.repo] || "") || null,
        signal_kind: "github_workflow",
        workflow_state: workflowState,
        workflow_result: workflowResult,
        workflow_age_s: workflowAgeS,
        workflow_stale: workflowStale,
        provider_health: "unverified",
        output_health: "see_productions",
        delivery_health: "see_deliverables",
        approval_health: "see_productions",
        health_note: "GitHub workflow signal only; provider, output, delivery and approval health are tracked separately.",
      };
    });
    const snapshot = {
      generated_at: nowSec(),
      location: { place: (settings && settings.place) || "Cyprus", timezone: (settings && settings.tz) || "Europe/Nicosia", lat: (settings && settings.lat) || 35.17, lon: (settings && settings.lon) || 33.36 },
      // Weather is deliberately absent: the card reads /dashboard/weather so a
      // slow Open-Meteo response can never hold the telemetry snapshot.
      engines_source: (engineSignal && engineSignal.source) || "unknown",
      engines_age_s: (engineSignal && engineSignal.age_s) || null,
      engines_degraded: (engineSignal && engineSignal.degraded) === true,
      engines_stale_after_s: workflowStaleAfterS,
      engines,
      tasks: {
        ...counts,
        recent: ((jobs && jobs.results) || []).filter(Boolean).slice(0, 16).map((j) => ({
          id: j.job_id, service: j.service, kind: j.kind, status: j.status,
          detail: j.detail, url: j.url, updated_at: j.updated_at,
        })),
      },
      productions: (productionRows || []).filter(Boolean),
      deals,
      deals_skipped: dealsSkipped,
      ai: aiHealth,
      research: { jobs: researchView, browser: browserRuntimeStatus(ctx.env), projects: ["trendscope", "true-crime", "deep-history", "icc", "flip", "rwanda", "opshub"] },
      media: mediaView,
      reminders: reminders.results || [],
      telegram: { configured: !!String(ctx.env.TELEGRAM_BOT_TOKEN || "").trim() },
      publishing: {
        enabled: false,
        ready: false,
        providers: {
          youtube: !!(ctx.env.YOUTUBE_CLIENT_ID && ctx.env.YOUTUBE_CLIENT_SECRET && ctx.env.YOUTUBE_REFRESH_TOKEN),
          tiktok: !!(ctx.env.TIKTOK_CLIENT_KEY && ctx.env.TIKTOK_CLIENT_SECRET && ctx.env.TIKTOK_REFRESH_TOKEN),
          instagram: !!(ctx.env.META_APP_ID && ctx.env.META_APP_SECRET && ctx.env.META_ACCESS_TOKEN),
          postiz: !!(ctx.env.POSTIZ_API_URL && ctx.env.POSTIZ_API_KEY),
        },
        requests: (platformPosts.results || []).map((row) => ({
          id: row.id, episode_id: row.episode_id, studio: row.studio,
          platform: row.platform, channel_key: row.channel_key, visibility: row.visibility,
          status: row.status, attempt_count: row.attempt_count,
          owner_message: row.owner_message || "",
          decided_by: row.decided_by || null, decided_at: row.decided_at || null,
          last_error: row.last_error, created_at: row.created_at,
          updated_at: row.updated_at, published_at: row.published_at,
        })),
      },
      lifecycle: (() => {
        const view = lifecycleView || {};
        const projects = Array.isArray(view.projects) ? view.projects : [];
        let summary = {};
        try { summary = lifecycleSummary(view) || {}; } catch (e) { console.error("lifecycleSummary failed:", e && e.stack ? e.stack : e); }
        return {
          generated_at: view.generated_at || nowSec(),
          stale_after_s: view.stale_after_s || 0,
          summary,
          projects,
        };
      })(),
      safety: {
        global_stop: await globalStopEnabled(ctx.env.DB).catch((e) => { console.error("globalStopEnabled failed:", e && e.stack ? e.stack : e); return false; }),
        publishing_enabled: false, live_trading_enabled: false, unattended_purchases_enabled: false,
        project_states: Object.fromEntries((Array.isArray(lifecycleView && lifecycleView.projects) ? lifecycleView.projects : []).map((p) => [p.id, p.state])),
      },
    };
    return snapshot;
}

// Secondary users receive the same snapshot filtered on the server to their
// current engine permissions; the owner response shape is unchanged.
app.get("/dashboard/data", async (ctx) => {
  const denied = dashboardAuthResponse(ctx);
  if (denied) return denied;
  if (!ctx.env.DB) return ctx.json({ error: "No DB" }, 500);
  try {
    const snapshot = await buildDashboardSnapshot(ctx);
    const actor = typeof ctx.get === "function" ? ctx.get("actor") : null;
    if (actor && actor.type === "user") return ctx.json(filterSnapshotForActor(snapshot, actor));
    return ctx.json(snapshot);
  } catch (e) {
    console.error("Dashboard snapshot failed:", e && e.stack ? e.stack : e);
    return ctx.json({ error: "dashboard snapshot unavailable", detail: String(e && e.message ? e.message : e).slice(0, 500) }, 500);
  }
});

// ---------------- notification feed ----------------
// Every entry is derived from a persisted record by syncNotifications; the
// endpoints below only read or change read state. Nothing is fabricated here.
app.get("/dashboard/notifications", async (ctx) => {
  const denied = dashboardAuthResponse(ctx);
  if (denied) return denied;
  if (!ctx.env.DB) return ctx.json({ error: "No DB" }, 500);
  try {
    await ensureTables(ctx.env.DB);
    const synced = await syncNotifications(ctx.env.DB);
    const view = await listNotifications(ctx.env.DB, {
      unreadOnly: ctx.req.query("unread") === "1",
      workspace: String(ctx.req.query("workspace") || "").slice(0, 40),
      limit: Number(ctx.req.query("limit")) || 50,
    });
    return ctx.json({ generated_at: nowSec(), ...view, synced }, 200, { "cache-control": "no-store" });
  } catch (e) {
    console.error("Notifications failed:", e);
    return ctx.json({ error: "notification feed unavailable" }, 500);
  }
});

app.post("/dashboard/notifications/read-all", async (ctx) => {
  const denied = dashboardAuthResponse(ctx);
  if (denied) return denied;
  if (!ctx.env.DB) return ctx.json({ error: "No DB" }, 500);
  await ensureTables(ctx.env.DB);
  const result = await markAllNotificationsRead(ctx.env.DB);
  const view = await listNotifications(ctx.env.DB, { limit: 50 });
  return ctx.json({
    ok: true,
    changed: result.changed,
    unread: view.unread,
    unread_by_workspace: view.unread_by_workspace,
  });
});

app.post("/dashboard/notifications/:id/read", async (ctx) => {
  const denied = dashboardAuthResponse(ctx);
  if (denied) return denied;
  if (!ctx.env.DB) return ctx.json({ error: "No DB" }, 500);
  await ensureTables(ctx.env.DB);
  const result = await markNotificationRead(ctx.env.DB, ctx.req.param("id"));
  if (!result.found) return ctx.json({ error: "Unknown notification" }, 404);
  return ctx.json({ ok: true, changed: result.changed, notification: result.notification });
});

// ---------------- Studio series ----------------
// A proposal is generated from the studio's niche or the operator's topic and
// reviewed before anything is dispatched. Accepting it never publishes.
app.get("/dashboard/series", async (ctx) => {
  const denied = dashboardAuthResponse(ctx);
  if (denied) return denied;
  if (!ctx.env.DB) return ctx.json({ error: "No DB" }, 500);
  const studio = canonStudio(ctx.req.query("studio"));
  const rows = await listSeries(ctx.env.DB, studio || "");
  const withProgress = await Promise.all(rows.map((s) => seriesProgress(ctx.env.DB, s)));
  return ctx.json({ series: withProgress, note: "Progress comes from stored production rows. Nothing is published automatically." }, 200, { "cache-control": "no-store" });
});

app.post("/dashboard/series/propose", async (ctx) => {
  const denied = dashboardAuthResponse(ctx);
  if (denied) return denied;
  let body = {};
  try { body = await ctx.req.json(); } catch (_) { body = {}; }
  const studio = canonStudio(body.studio);
  if (!studio) return ctx.json({ error: "unknown studio" }, 400);
  const result = await proposeSeries(ctx.env, { studio, topic: body.topic, complete: aiComplete });
  return ctx.json(result, result.ok ? 200 : result.status || 400);
});

app.post("/dashboard/series", async (ctx) => {
  const denied = dashboardAuthResponse(ctx);
  if (denied) return denied;
  if (!ctx.env.DB) return ctx.json({ error: "No DB" }, 500);
  let body = {};
  try { body = await ctx.req.json(); } catch (_) { body = {}; }
  const studio = canonStudio(body.studio);
  if (!studio) return ctx.json({ error: "unknown studio" }, 400);
  const result = await saveSeries(ctx.env.DB, {
    studio, title: body.title, description: body.description, topic: body.topic,
  });
  if (!result.ok) return ctx.json(result, result.status || 400);
  return ctx.json({ ...result, message: result.created ? "Series saved for review." : "This series already exists; the existing one is returned." }, result.created ? 201 : 200);
});

app.post("/dashboard/series/:id/episodes", async (ctx) => {
  const denied = dashboardAuthResponse(ctx);
  if (denied) return denied;
  if (!ctx.env.DB) return ctx.json({ error: "No DB" }, 500);
  await ensureTables(ctx.env.DB);
  if (await globalStopEnabled(ctx.env.DB)) {
    return ctx.json({ error: "Global stop is engaged; no episode can be dispatched." }, 423);
  }
  let body = {};
  try { body = await ctx.req.json(); } catch (_) { body = {}; }
  const series = await getSeries(ctx.env.DB, ctx.req.param("id"));
  if (!series) return ctx.json({ error: "Unknown series" }, 404);
  const token = String(ctx.env.HUB_GITHUB_TOKEN || "");
  if (!token) return ctx.json({ error: "HUB_GITHUB_TOKEN is not configured" }, 503);
  const repo = STUDIO_REPO[series.studio];
  const blocked = repo ? await dispatchBlockedByProject(ctx.env.DB, repo).catch(() => null) : null;
  if (blocked) return ctx.json(blocked, 423);
  const index = (series.episodes || []).length + 1;
  const topic = String(body.topic || series.topic || series.title).slice(0, 200);
  const jobId = "series-" + series.studio + "-" + (series.id.slice(0, 8)) + "-ep" + index + "-" + nowSec();
  const saved = await addEpisode(ctx.env.DB, series.id, { topic, jobId });
  if (!saved.ok) return ctx.json(saved, saved.status || 409);
  await createProduction(ctx.env.DB, {
    job_id: jobId, studio: series.studio, topic,
    status: "dispatched", stage: "research",
    detail: "Series “" + series.title + "” episode " + index + "; dispatch is not a production",
  });
  let ok = false;
  try {
    ok = await dispatchGitHub(token, repo, "opshub.produce", {
      schema_version: "1.0", event: "opshub.produce", job_id: jobId, studio: series.studio,
      topic, language: series.studio === "true-crime" ? "tr" : "en", format: "short",
      series_id: series.id, series_title: series.title, episode_index: index,
      requested_by: "dashboard-series", production_mode: "test", approval_required: true,
    });
  } catch (_) { ok = false; }
  await recordJob(ctx.env.DB, {
    job_id: "series-dispatch:" + jobId, service: repo || "studio",
    kind: "repository_dispatch", status: ok ? "dispatched" : "dispatch_failed",
    detail: "Series “" + series.title + "” episode " + index + (ok ? " dispatched" : " dispatch failed"),
  });
  const fresh = await getSeries(ctx.env.DB, series.id);
  return ctx.json({
    ok, episode: saved.episode, job_id: jobId, series: fresh,
    publishing_enabled: false,
    message: ok
      ? "Episode " + index + " queued in the studio workflow. Publishing stays manual and owner-approved."
      : "Episode recorded, but the GitHub dispatch failed. No production is claimed.",
  }, ok ? 202 : 502);
});

// ---------------- Markets: economic calendar and headlines ----------------
// The provider has always been available to Telegram. These routes expose the
// same feed to the Markets workspace, with real times and honest status.
app.get("/dashboard/markets/calendar", async (ctx) => {
  const denied = dashboardAuthResponse(ctx);
  if (denied) return denied;
  if (!ctx.env.DB) return ctx.json({ error: "No DB" }, 500);
  await ensureTables(ctx.env.DB);
  let settings;
  try { settings = await getSettings(ctx.env.DB); } catch (_) { settings = { tz: "Europe/Nicosia", place: "Nicosia" }; }
  let fetchedAt = null;
  let cached = false;
  try {
    const raw = await kvGet(ctx.env.DB, "ffcal");
    if (raw) {
      const parsed = JSON.parse(raw);
      fetchedAt = parsed && parsed.t ? Math.floor(Number(parsed.t)) : null;
      cached = !!fetchedAt && Date.now() / 1000 - fetchedAt < FF_TTL_S;
    }
  } catch (_) { /* no cache yet */ }
  let events = [];
  let error = "";
  try {
    events = await getFF(ctx, String(ctx.req.query("refresh") || "") === "1");
  } catch (e) {
    error = "calendar provider unreachable: " + String(e).slice(0, 120);
  }
  if (!fetchedAt && events.length) fetchedAt = nowSec();
  let signals = [];
  try { signals = await listSignals(ctx.env.DB, { limit: 100 }); } catch (_) { signals = []; }
  const symbols = [...new Set(signals.map((s) => String(s.symbol || "").toUpperCase()).filter(Boolean))];
  const view = calendarView(events, {
    now: nowSec(),
    timezone: settings.tz,
    fetchedAt,
    cached,
    days: Number(ctx.req.query("days")) || 3,
    symbols,
  });
  // Conditional watch zones only exist when a stored signal already names the
  // sensitive instrument. No setup is created because an event is scheduled.
  const scenarios = view.high_impact.slice(0, 8).map((event) => {
    const linked = signals.filter((s) => event.watch_symbols.includes(String(s.symbol || "").toUpperCase()));
    return {
      event_id: event.event_id,
      conditional: true,
      label: "Conditional watch only — not a prediction and not a trade",
      candidates: linked.map((s) => ({
        signal_id: s.signal_id, symbol: s.symbol, side: s.side, status: s.status,
        entry: s.entry, sl: s.sl, tp_price: s.tp_price,
      })),
      missing: linked.length ? [] : ["no stored signal for a sensitive instrument"],
    };
  });
  return ctx.json({
    ...view,
    error: error || undefined,
    scenarios,
    stored_signal_symbols: symbols,
    note: view.note + " A trade appears only when the existing strategy has already produced a signal; nothing is opened here.",
  }, 200, { "cache-control": "no-store" });
});

app.get("/dashboard/markets/headlines", async (ctx) => {
  const denied = dashboardAuthResponse(ctx);
  if (denied) return denied;
  if (!ctx.env.DB) return ctx.json({ error: "No DB" }, 500);
  const force = String(ctx.req.query("refresh") || "") === "1";
  let snapshot = null;
  let error = "";
  try {
    snapshot = await getHeadlines(ctx, force);
  } catch (e) {
    error = "headline feeds unreachable: " + String(e).slice(0, 120);
  }
  const seen = new Set();
  const items = [];
  for (const item of (snapshot && snapshot.items) || []) {
    const title = String(item.title || "").trim();
    if (!title || seen.has(title)) continue;
    seen.add(title);
    if (!/^https:\/\//i.test(String(item.link || ""))) continue;
    items.push({
      title,
      link: item.link,
      feed: item.feed || "RSS",
      published_at: Number(item.at) || null,
      image: item.image || "",
      summary: item.summary || "",
    });
    if (items.length >= 12) break;
  }
  return ctx.json({
    generated_at: nowSec(),
    items,
    available: items.length > 0,
    feeds: (snapshot && snapshot.feeds) || [],
    fetched_at: snapshot && snapshot.t ? Math.floor(Number(snapshot.t)) : null,
    cached: !force && !!(snapshot && snapshot.t && Date.now() / 1000 - snapshot.t < HEADLINES_TTL_S),
    source: "free RSS feeds (BBC, ForexLive, Al Jazeera, DW, CNN)",
    error: error || undefined,
    note: "Headlines and images come from the feeds themselves. A card without a feed image shows a text fallback; no picture is invented.",
  }, 200, { "cache-control": "no-store" });
});

// ---------------- saved-deal search ----------------
// Reads the persisted flip.* event stream only. No discovery is triggered.
app.get("/dashboard/deals", async (ctx) => {
  const denied = dashboardAuthResponse(ctx);
  if (denied) return denied;
  if (!ctx.env.DB) return ctx.json({ error: "No DB" }, 500);
  await ensureTables(ctx.env.DB);
  const view = await listDeals(ctx.env.DB, {
    q: String(ctx.req.query("q") || "").slice(0, 120),
    state: String(ctx.req.query("state") || "").slice(0, 40),
    watch: String(ctx.req.query("watch") || "").slice(0, 80),
    flag: String(ctx.req.query("flag") || "").slice(0, 40),
    limit: Number(ctx.req.query("limit")) || 50,
  });
  return ctx.json({ generated_at: nowSec(), ...view, discovery: "disabled", discovery_state: discoveryStatus(ctx.env) }, 200, { "cache-control": "no-store" });
});

// New Deals: provider status plus the stored search history. Reading this makes
// no provider call and names no marketplace as searched.
app.get("/dashboard/deals/discovery", async (ctx) => {
  const denied = dashboardAuthResponse(ctx);
  if (denied) return denied;
  if (!ctx.env.DB) return ctx.json({ error: "No DB" }, 500);
  await ensureFlipSearchTables(ctx.env.DB);
  const searches = await listFlipSearches(ctx.env.DB, 12);
  return ctx.json({
    generated_at: nowSec(),
    ...discoveryStatus(ctx.env),
    searches,
    last_search: searches[0] || null,
    categories: FLIP_CATEGORIES,
    filters: { query: "", area: "", category: "", min_price: null, max_price: null, results_cap: 12 },
    note: "No search runs by itself. Start search sends one manual request to the engine; the " +
      "Marketplace session opens the search in your browser and imports only what you pick.",
  }, 200, { "cache-control": "no-store" });
});

// One explicit operator search. OpsHub validates it, records it and dispatches
// it. Only the engine calls the provider, and an engine failure is reported as
// a failure, never as an empty result set.
app.post("/dashboard/deals/search", async (ctx) => {
  const denied = dashboardAuthResponse(ctx);
  if (denied) return denied;
  if (!ctx.env.DB) return ctx.json({ error: "No DB" }, 500);
  await ensureFlipSearchTables(ctx.env.DB);
  if (await globalStopEnabled(ctx.env.DB)) {
    return ctx.json({ error: "Global stop is engaged; no search can start." }, 423);
  }
  let body = {};
  try { body = await ctx.req.json(); } catch (_) {
    return ctx.json({ error: "A JSON search request is required" }, 400);
  }
  const checked = normalizeSearchRequest(body);
  if (!checked.ok) return ctx.json({ ok: false, errors: checked.errors, error: checked.errors.join("; ") }, 400);
  const request = checked.request;

  if (request.provider === PROVIDER_SESSION) {
    const url = marketplaceSearchUrl(request);
    const search = await createFlipSearch(ctx.env.DB, request, {
      status: "session_opened", searchUrl: url, retryable: true, finished: true,
    });
    return ctx.json({
      ok: true, searched: false, provider_called: false, provider: PROVIDER_SESSION,
      url, search,
      limitations: [
        "Automated collection from Facebook Marketplace needs Meta's express written permission.",
        "OpsHub does not scrape a logged-in session, read cookies or solve CAPTCHAs.",
        "OpsHub never asks for your Facebook password.",
      ],
      message: "Open the Marketplace search in your own browser. Import a listing here to evaluate it; nothing is collected automatically.",
    }, 200, { "cache-control": "no-store" });
  }

  if (!String(ctx.env.APIFY_TOKEN || "").trim()) {
    const search = await createFlipSearch(ctx.env.DB, request, {
      status: "blocked", retryable: false, finished: true,
      error: "APIFY_TOKEN is not configured, so no paid request was made.",
      ownerAction: "Set the APIFY_TOKEN secret to allow paid manual searches.",
    });
    return ctx.json({
      ok: false, searched: false, provider_called: false, provider: PROVIDER_APIFY, search,
      error: search.error, owner_action: search.owner_action,
    }, 200, { "cache-control": "no-store" });
  }

  const dispatchToken = String(ctx.env.HUB_GITHUB_TOKEN || "");
  const search = await createFlipSearch(ctx.env.DB, request, {
    status: "dispatching", retryable: true, providerCalled: false,
  });
  if (!dispatchToken) {
    const failed = await finishFlipSearch(ctx.env.DB, search.id, {
      status: "dispatch_failed", retryable: true, providerCalled: false,
      error: "HUB_GITHUB_TOKEN is not configured, so the engine was not started.",
    });
    return ctx.json({
      ok: false, searched: false, provider_called: false, search: failed || search,
      error: "HUB_GITHUB_TOKEN is not configured, so the engine was not started.",
    }, 503, { "cache-control": "no-store" });
  }
  const blocked = await dispatchBlockedByProject(ctx.env.DB, "flip-broker").catch(() => null);
  if (blocked) {
    const failed = await finishFlipSearch(ctx.env.DB, search.id, {
      status: "blocked", retryable: true, providerCalled: false,
      error: "The flip-broker project is stopped, so no search was dispatched.",
    });
    return ctx.json({ ok: false, searched: false, search: failed || search, ...blocked }, 423);
  }
  let ok = false;
  try {
    ok = await dispatchGitHub(dispatchToken, "flip-broker", "opshub.flip", {
      schema_version: 1,
      action: "search",
      search_id: search.id,
      query: request.query,
      city: request.city,
      area: request.area,
      category: request.category,
      min_price: request.min_price,
      max_price: request.max_price,
      filters: request.filters,
      results_cap: request.results_cap,
      requested_by: "dashboard",
      approval_required: true,
    });
  } catch (_) { ok = false; }
  if (!ok) {
    const failed = await finishFlipSearch(ctx.env.DB, search.id, {
      status: "dispatch_failed", retryable: true, providerCalled: false,
      error: "The GitHub dispatch failed, so the engine never ran.",
    });
    await recordJob(ctx.env.DB, {
      job_id: "flip-search:" + search.id, service: "flip", kind: "search_dispatch",
      status: "dispatch_failed", detail: "Manual search " + search.id + " was not dispatched",
    });
    return ctx.json({
      ok: false, searched: false, provider_called: false, search: failed || search,
      error: "The GitHub dispatch failed, so the engine never ran.",
    }, 502, { "cache-control": "no-store" });
  }
  const dispatched = await markSearchDispatched(ctx.env.DB, search.id);
  await recordJob(ctx.env.DB, {
    job_id: "flip-search:" + search.id, service: "flip", kind: "search_dispatch",
    status: "dispatched",
    detail: "Manual search for '" + request.query + "' in " + request.city + " dispatched; provider call happens in the engine",
  });
  return ctx.json({
    ok: true, searched: false, provider_called: false, dispatched: true, provider: PROVIDER_APIFY,
    search: dispatched || search, search_id: search.id,
    message: "Search dispatched. The engine makes the Apify request within the monthly cap and reports back; results are not claimed until they arrive.",
  }, 202, { "cache-control": "no-store" });
});

// Import one listing the operator selected in their own browser. It is stored
// with its original URL and provider, and stays unpriced without sold comps.
app.post("/dashboard/deals/import", async (ctx) => {
  const denied = dashboardAuthResponse(ctx);
  if (denied) return denied;
  if (!ctx.env.DB) return ctx.json({ error: "No DB" }, 500);
  await ensureTables(ctx.env.DB);
  if (await globalStopEnabled(ctx.env.DB)) {
    return ctx.json({ error: "Global stop is engaged; no deal can be imported." }, 423);
  }
  let body = {};
  try { body = await ctx.req.json(); } catch (_) {
    return ctx.json({ error: "A JSON listing is required" }, 400);
  }
  const result = await importListing(ctx.env.DB, body, { actor: "operator" });
  if (!result.ok) return ctx.json(result, result.status || 400);
  if (!result.duplicate) {
    await recordJob(ctx.env.DB, {
      job_id: "deal-import:" + result.deal_id, service: "flip", kind: "listing_imported",
      status: "imported",
      detail: "Operator imported " + result.listing.title.slice(0, 60) + " from " +
        result.listing.provider + "; no scrape, purchase or seller contact",
    });
  }
  return ctx.json({ ...result, discovery: "operator import" }, result.duplicate ? 200 : 201, { "cache-control": "no-store" });
});

// Delete means archive: the deal leaves the active queue and history keeps it.
app.post("/dashboard/deals/:id/archive", async (ctx) => {
  const denied = dashboardAuthResponse(ctx);
  if (denied) return denied;
  if (!ctx.env.DB) return ctx.json({ error: "No DB" }, 500);
  await ensureTables(ctx.env.DB);
  if (await globalStopEnabled(ctx.env.DB)) {
    return ctx.json({ error: "Global stop is engaged; deal changes are blocked." }, 423);
  }
  let body = {};
  try { body = await ctx.req.json(); } catch (_) { body = {}; }
  if (body.confirm !== true) {
    return ctx.json({ error: "Deleting a deal requires explicit confirmation." }, 400);
  }
  const result = await archiveDeal(ctx.env.DB, ctx.req.param("id"), {
    actor: "operator", reason: String(body.reason || "operator deleted deal").slice(0, 300),
  });
  if (!result.ok) return ctx.json(result, result.status || 409);
  if (!result.duplicate) {
    await recordJob(ctx.env.DB, {
      job_id: "deal-archive:" + result.deal_id + ":" + nowSec(),
      service: "flip", kind: "deal_archived", status: "archived",
      detail: "Operator archived " + result.deal_id + "; listing history kept, no purchase or seller contact",
    });
  }
  return ctx.json({
    ...result,
    message: result.duplicate
      ? "This deal is already archived. Nothing changed."
      : result.message,
  });
});

// Full deal detail: stored sold-comp evidence, recomputed maximum offer, the
// persisted draft and the shared transition history. Read-only and free.
app.get("/dashboard/deals/:id", async (ctx) => {
  const denied = dashboardAuthResponse(ctx);
  if (denied) return denied;
  if (!ctx.env.DB) return ctx.json({ error: "No DB" }, 500);
  await ensureTables(ctx.env.DB);
  const deal = await getDeal(ctx.env.DB, ctx.req.param("id"));
  if (!deal) return ctx.json({ error: "Unknown deal" }, 404);
  return ctx.json({
    deal,
    discovery: "disabled",
    outreach: "manual",
    note: "Evidence is the stored sold-comp record only. The offer math is recomputed here; no marketplace call was made. Sending the draft stays manual.",
  }, 200, { "cache-control": "no-store" });
});

// One transition endpoint for the dashboard. Telegram uses the same rules in the
// webhook below, so an invalid or repeated press is rejected on both surfaces.
app.post("/dashboard/deals/:id/status", async (ctx) => {
  const denied = dashboardAuthResponse(ctx);
  if (denied) return denied;
  if (!ctx.env.DB) return ctx.json({ error: "No DB" }, 500);
  await ensureTables(ctx.env.DB);
  if (await globalStopEnabled(ctx.env.DB)) {
    return ctx.json({ error: "Global stop is engaged; deal state changes are blocked." }, 423);
  }
  let body = {};
  try { body = await ctx.req.json(); } catch (_) {
    return ctx.json({ error: "A JSON request is required" }, 400);
  }
  const to = normalizeDealState(body.to_state || body.status);
  if (!to || !body.to_state && !body.status) return ctx.json({ error: "A target state is required" }, 400);
  const note = String(body.note || "").slice(0, 500);
  const dealId = String(ctx.req.param("id") || "").trim();
  const eventKey = String(body.event_key || "").slice(0, 160) ||
    "dashboard:" + dealId + ":" + to + ":" + nowSec() + ":" + Math.random().toString(36).slice(2, 8);
  const result = await recordDealTransition(ctx.env.DB, {
    dealId, toState: to, source: "dashboard", actor: "operator", note, eventKey,
  });
  if (!result.ok) return ctx.json(result, result.status || 409);
  if (result.duplicate) {
    return ctx.json({ ...result, message: "This deal is already " + result.status + ". Nothing was changed." });
  }
  // Relay to the engine when it is reachable. The local record stays the shared
  // source of truth for the dashboard and Telegram, even if the relay fails.
  let delivery = "not_dispatched";
  const token = ctx.env.HUB_GITHUB_TOKEN;
  const blocked = await dispatchBlockedByProject(ctx.env.DB, "flip-broker").catch(() => null);
  if (token && !blocked) {
    try {
      const ok = await dispatchGitHub(token, "flip-broker", "opshub.flip", {
        schema_version: 1, action: "deal_status", deal_id: dealId,
        status: DECISION_TO_STATE[to] || to, requested_by: "dashboard", approval_required: true,
      });
      delivery = ok ? "dispatched" : "dispatch_failed";
    } catch (_) { delivery = "dispatch_failed"; }
  } else if (blocked) { delivery = "blocked"; }
  await setTransitionDelivery(ctx.env.DB, eventKey, delivery);
  await recordJob(ctx.env.DB, {
    job_id: "deal-status:" + dealId + ":" + to + ":" + nowSec(),
    service: "flip", kind: "deal_transition", status: to,
    detail: "Dashboard recorded " + result.from + " -> " + to + " for " + dealId +
      "; delivery " + delivery + "; no purchase, payment, seller contact or repost was made",
  });
  return ctx.json({
    ok: true, ...result, delivery,
    message: "Deal recorded as " + to.toUpperCase() + ". Engine relay: " + delivery +
      ". Nothing was purchased, paid, sent to a seller or reposted.",
  });
});

app.post("/dashboard/deals/:id/draft", async (ctx) => {
  const denied = dashboardAuthResponse(ctx);
  if (denied) return denied;
  if (!ctx.env.DB) return ctx.json({ error: "No DB" }, 500);
  await ensureTables(ctx.env.DB);
  let body = {};
  try { body = await ctx.req.json(); } catch (_) {
    return ctx.json({ error: "A JSON request is required" }, 400);
  }
  const result = await saveSellerDraft(ctx.env.DB, ctx.req.param("id"), body.draft, "operator");
  if (!result.ok) return ctx.json(result, result.status || 400);
  await recordJob(ctx.env.DB, {
    job_id: "deal-draft:" + result.deal_id + ":" + nowSec(),
    service: "flip", kind: "deal_draft", status: "saved",
    detail: "Operator saved a seller-message draft for " + result.deal_id +
      " (" + result.draft.length + " characters); nothing was sent",
  });
  return ctx.json({
    ok: true, ...result,
    message: "Draft saved. Sending stays manual; no message was sent to a seller.",
  });
});

// ---------------- ICC paper-trade management ----------------
// A separate, versioned ledger. Original signal rows and outcomes are never
// mutated; every action is authenticated, idempotent and append-only.
app.get("/dashboard/icc/paper-trades", async (ctx) => {
  const denied = dashboardAuthResponse(ctx);
  if (denied) return denied;
  if (!ctx.env.DB) return ctx.json({ error: "No DB" }, 500);
  await ensureTables(ctx.env.DB);
  const view = await listPaperTrades(ctx.env.DB, {
    signalId: String(ctx.req.query("signal_id") || ""),
    status: String(ctx.req.query("status") || ""),
    limit: Number(ctx.req.query("limit")) || 50,
  });
  return ctx.json({ generated_at: nowSec(), ...view }, 200, { "cache-control": "no-store" });
});

app.get("/dashboard/icc/paper-trades/:id", async (ctx) => {
  const denied = dashboardAuthResponse(ctx);
  if (denied) return denied;
  if (!ctx.env.DB) return ctx.json({ error: "No DB" }, 500);
  const trade = await getPaperTrade(ctx.env.DB, ctx.req.param("id"));
  if (!trade) return ctx.json({ error: "Unknown paper trade" }, 404);
  return ctx.json({ trade }, 200, { "cache-control": "no-store" });
});

// One click from a stored signal: entry, stop and target come from the signal.
app.post("/dashboard/icc/signals/:id/track", async (ctx) => {
  const denied = dashboardAuthResponse(ctx);
  if (denied) return denied;
  if (!ctx.env.DB) return ctx.json({ error: "No DB" }, 500);
  await ensureTables(ctx.env.DB);
  const result = await startTracking(ctx.env.DB, ctx.req.param("id"));
  if (!result.ok) return ctx.json({ error: result.error, missing: result.missing, signal_id: result.signal_id }, result.status || 400);
  if (result.created) {
    await recordJob(ctx.env.DB, {
      job_id: "icc-track:" + result.trade.id,
      service: "icc", kind: "paper_tracking", status: "open",
      detail: "Paper tracking started from stored signal " + result.trade.signal_id + " (no broker order)",
    });
  }
  return ctx.json({ ok: true, mode: "paper", ...result }, result.created ? 201 : 200);
});

// Resolve open paper plans from provider candles on demand. This never opens a
// broker position; it appends a close to the paper ledger when the stored stop
// or final target was truly touched.
app.post("/dashboard/icc/paper-trades/sync", async (ctx) => {
  const denied = dashboardAuthResponse(ctx);
  if (denied) return denied;
  if (!ctx.env.DB) return ctx.json({ error: "No DB" }, 500);
  await ensureTables(ctx.env.DB);
  const result = await autoResolvePaperTrades(ctx.env.DB, { fetchCandles }, { limit: 20 });
  return ctx.json({ ok: true, mode: "paper", ...result }, 200, { "cache-control": "no-store" });
});

app.get("/dashboard/icc/paper-trades/:id/tracking", async (ctx) => {
  const denied = dashboardAuthResponse(ctx);
  if (denied) return denied;
  if (!ctx.env.DB) return ctx.json({ error: "No DB" }, 500);
  await ensureTables(ctx.env.DB);
  const result = await trackingSnapshot(ctx.env.DB, ctx.req.param("id"));
  if (!result.ok) return ctx.json({ error: result.error }, result.status || 404);
  return ctx.json({ ok: true, ...result }, 200, { "cache-control": "no-store" });
});

app.post("/dashboard/icc/paper-trades", async (ctx) => {
  const denied = dashboardAuthResponse(ctx);
  if (denied) return denied;
  if (!ctx.env.DB) return ctx.json({ error: "No DB" }, 500);
  await ensureTables(ctx.env.DB);
  let body = {};
  try { body = await ctx.req.json(); } catch (_) {
    return ctx.json({ error: "A JSON request is required" }, 400);
  }
  try {
    const result = await createPaperTrade(ctx.env.DB, body);
    return ctx.json({ ok: true, mode: "paper", ...result }, result.created ? 201 : 200);
  } catch (e) {
    if (e && e.status) return ctx.json({ error: e.message }, e.status);
    console.error("Paper trade create failed:", e);
    return ctx.json({ error: "paper trade could not be created" }, 500);
  }
});

app.post("/dashboard/icc/paper-trades/:id/actions", async (ctx) => {
  const denied = dashboardAuthResponse(ctx);
  if (denied) return denied;
  if (!ctx.env.DB) return ctx.json({ error: "No DB" }, 500);
  await ensureTables(ctx.env.DB);
  let body = {};
  try { body = await ctx.req.json(); } catch (_) {
    return ctx.json({ error: "A JSON request is required" }, 400);
  }
  try {
    const result = await applyPaperAction(ctx.env.DB, ctx.req.param("id"), body);
    return ctx.json({ ok: true, mode: "paper", ...result });
  } catch (e) {
    if (e && e.status) return ctx.json({ error: e.message }, e.status);
    console.error("Paper action failed:", e);
    return ctx.json({ error: "paper trade action failed" }, 500);
  }
});

app.post("/dashboard/jobs/:id/approve", async (ctx) => {
  const denied = dashboardAuthResponse(ctx);
  if (denied) return denied;
  if (!ctx.env.DB) return ctx.json({ error: "No DB" }, 500);
  await ensureTables(ctx.env.DB);
  const jobId = ctx.req.param("id");
  const job = await getProduction(ctx.env.DB, jobId);
  if (!job) return ctx.json({ error: "Unknown production job" }, 404);
  if (!["quality_review", "awaiting_approval"].includes(job.status)) {
    return ctx.json({ error: "This job is not awaiting editorial approval." }, 409);
  }
  const qa = job.qa || {};
  if (qa.verdict !== "pass" ||
      (Array.isArray(qa.blocking_failures) && qa.blocking_failures.length)) {
    return ctx.json({ error: "QA must pass with no blocking failures before approval." }, 409);
  }
  const synthetic = qa.synthetic === true || qa.publishable !== true;
  const approved = await updateProduction(ctx.env.DB, jobId, {
    status: "approved", approved_at: nowSec(),
    detail: synthetic
      ? "test result reviewed and approved (synthetic, not publishable); public publishing remains disabled"
      : "approved from OpsHub dashboard; public publishing remains disabled",
  });
  await recordJob(ctx.env.DB, {
    job_id: "production:" + jobId + ":approved",
    service: job.studio, kind: "production_status", status: "approved",
    detail: synthetic
      ? "Synthetic test result approved from OpsHub; it can never be published"
      : "Editorial approval recorded from OpsHub; publishing remains disabled",
  });
  try {
    await ctx.env.DB.prepare("UPDATE notifications SET read_at = ? WHERE ref = ? AND type = 'production.awaiting_approval' AND read_at IS NULL").bind(nowSec(), jobId).run();
  } catch (_) { /* the approval still counts without the feed update */ }
  return ctx.json({
    ok: true, job_id: jobId, status: approved.status, synthetic,
    publishing_enabled: false,
    message: synthetic
      ? "Test result approved for review. It is synthetic and can never be published."
      : "Editorial approval recorded. Public publishing remains disabled until a platform publisher is configured and separately enabled.",
  });
});

app.post("/dashboard/publish-request", async (ctx) => {
  const denied = dashboardAuthResponse(ctx);
  if (denied) return denied;
  if (!ctx.env.DB) return ctx.json({ error: "No DB" }, 500);
  await ensureTables(ctx.env.DB);
  if (await globalStopEnabled(ctx.env.DB)) {
    return ctx.json({ error: "Global stop is engaged; new publish requests are blocked." }, 423);
  }
  let body = {};
  try { body = await ctx.req.json(); } catch (_) {
    return ctx.json({ error: "A JSON request is required" }, 400);
  }
  const jobId = String(body.job_id || "").trim();
  const platform = String(body.platform || "").trim().toLowerCase();
  const channelKey = String(body.channel_key || "").trim().toLowerCase();
  const visibility = String(body.visibility || "").trim().toLowerCase();
  if (!jobId || jobId.length > 128) return ctx.json({ error: "A valid production job_id is required" }, 400);
  if (!["youtube", "tiktok"].includes(platform)) {
    return ctx.json({ error: "Only YouTube and TikTok request records are supported" }, 400);
  }
  if (!/^[a-z0-9][a-z0-9._-]{1,63}$/.test(channelKey)) {
    return ctx.json({ error: "Provide a channel profile key (2-64 lowercase letters, digits, dot, underscore or hyphen)" }, 400);
  }
  if (platform === "youtube" && !["private", "unlisted"].includes(visibility)) {
    return ctx.json({ error: "YouTube requests must be private or unlisted; public is disabled" }, 400);
  }
  if (platform === "tiktok" && visibility !== "inbox") {
    return ctx.json({ error: "TikTok requests are limited to upload-to-inbox; Direct Post is disabled" }, 400);
  }

  const production = await getProduction(ctx.env.DB, jobId);
  if (!production) return ctx.json({ error: "Unknown production job" }, 404);
  if (!["approved", "complete"].includes(production.status) || !production.approved_at) {
    return ctx.json({ error: "The production must be editorially approved before a publish request can be queued." }, 409);
  }
  const qa = production.qa || {};
  if (qa.verdict !== "pass" || qa.synthetic === true || qa.publishable !== true ||
      (Array.isArray(qa.blocking_failures) && qa.blocking_failures.length)) {
    return ctx.json({ error: "QA must explicitly pass and mark the episode publishable; synthetic or blocked content is rejected." }, 409);
  }
  const productionProject = projectForStudio(production.studio);
  const productionIntent = await readProjectIntent(ctx.env.DB, productionProject && productionProject.id);
  const productionBlocked = intentBlock(productionIntent);
  if (productionBlocked) {
    return ctx.json({ error: productionBlocked, project: productionProject && productionProject.id, state: productionIntent.state }, 423);
  }
  const expectedRepo = STUDIO_REPO[production.studio];
  const runMatch = String(production.output || "").match(/^https:\/\/github\.com\/([^/]+)\/([^/]+)\/actions\/runs\/\d+$/);
  if (!expectedRepo || !runMatch || runMatch[1] !== "ParadisLabs" || runMatch[2] !== expectedRepo) {
    return ctx.json({ error: "No validated workflow run from the registered studio repository is attached to this episode." }, 409);
  }

  const idempotencyKey = jobId + ":" + platform + ":" + channelKey;
  const ownerMessage = String(body.caption || body.owner_message || "").slice(0, 2200);
  const requestId = crypto.randomUUID();
  const now = nowSec();
  const insert = await ctx.env.DB.prepare(
    "INSERT INTO platform_posts (id, episode_id, studio, platform, channel_key, visibility, status, idempotency_key, external_post_id, permalink, attempt_count, last_error, owner_message, created_at, updated_at, published_at) VALUES (?, ?, ?, ?, ?, ?, 'needs_user_action', ?, NULL, NULL, 0, ?, ?, ?, ?, NULL) ON CONFLICT(idempotency_key) DO NOTHING"
  ).bind(requestId, jobId, production.studio, platform, channelKey, visibility,
    idempotencyKey, "No upload attempted. Platform OAuth and a compliant publisher workflow are not configured.", ownerMessage, now, now).run();
  const request = await ctx.env.DB.prepare(
    "SELECT id, episode_id, studio, platform, channel_key, visibility, status, attempt_count, last_error, owner_message, decided_by, decided_at, created_at, updated_at, published_at FROM platform_posts WHERE idempotency_key = ?"
  ).bind(idempotencyKey).first();
  const created = Number(insert.meta?.changes || 0) > 0;
  if (created) {
    await recordJob(ctx.env.DB, {
      job_id: "publish-request:" + requestId, service: production.studio,
      kind: "publish_request", status: "needs_user_action",
      detail: platform + " " + visibility + " request recorded for " + jobId + "; no upload or external dispatch attempted",
    });
  }
  return ctx.json({
    ok: true, duplicate: !created, upload_attempted: false, request,
    message: created
      ? "Publish request recorded. No upload or external dispatch was attempted; platform authorization and publisher setup are still required."
      : "This publish request already exists. No duplicate was created and no upload was attempted.",
  }, created ? 202 : 200);
});

// ---------------- Business Flip decisions ----------------
// TAKE means "select this deal for further consideration". It never buys, pays,
// contacts a seller or reposts a listing; those remain separate approvals.
app.post("/dashboard/deals/:id/decision", async (ctx) => {
  const denied = dashboardAuthResponse(ctx);
  if (denied) return denied;
  if (!ctx.env.DB) return ctx.json({ error: "No DB" }, 500);
  await ensureTables(ctx.env.DB);
  const dealId = String(ctx.req.param("id") || "").trim();
  if (!dealId || dealId.length > 128) return ctx.json({ error: "A valid deal id is required" }, 400);
  let body = {};
  try { body = await ctx.req.json(); } catch (_) {
    return ctx.json({ error: "A JSON request is required" }, 400);
  }
  const decision = String(body.decision || "").trim().toLowerCase();
  if (!["take", "skip", "clear"].includes(decision)) {
    return ctx.json({ error: "decision must be take, skip or clear" }, 400);
  }
  const note = String(body.note || "").slice(0, 500);
  const notify = body.notify !== false;
  const now = nowSec();
  const priorRow = await ctx.env.DB.prepare("SELECT decision FROM deal_decisions WHERE deal_id = ?").bind(dealId).first();
  const previousDecision = priorRow && priorRow.decision ? String(priorRow.decision) : "";
  if (decision === "clear") {
    await ctx.env.DB.prepare("DELETE FROM deal_decisions WHERE deal_id = ?").bind(dealId).run();
  } else {
    await ctx.env.DB.prepare(
      "INSERT INTO deal_decisions (deal_id, decision, operator, note, decided_at) VALUES (?,?,?,?,?) ON CONFLICT(deal_id) DO UPDATE SET decision = excluded.decision, operator = excluded.operator, note = excluded.note, decided_at = excluded.decided_at"
    ).bind(dealId, decision, "operator", note, now).run();
  }
  await recordJob(ctx.env.DB, {
    job_id: "deal-decision:" + dealId + ":" + now,
    service: "flip", kind: "deal_decision", status: decision === "clear" ? "cleared" : decision,
    detail: decision === "clear" ? "Decision cleared for " + dealId : "Deal " + dealId + " marked " + decision.toUpperCase() + "; no purchase, payment or seller contact was made",
  });
  // Best-effort operator notification; a Telegram outage never fails the write.
  try {
    const botToken = String(ctx.env.TELEGRAM_BOT_TOKEN || "");
    const chatId = String(ctx.env.TELEGRAM_CHAT_ID || "");
    if (botToken && chatId && decision !== "clear" && notify && previousDecision !== decision) {
      await sendTelegram(botToken, chatId,
        "Business Flip · " + decision.toUpperCase() + "\nDeal: " + dealId +
        (note ? "\nNote: " + note : "") +
        "\nSelection only: nothing was purchased and no seller was contacted.");
    }
  } catch (_) { /* notification is optional */ }
  return ctx.json({
    ok: true, deal_id: dealId, decision: decision === "clear" ? null : decision, decided_at: decision === "clear" ? null : now,
    message: decision === "clear"
      ? "Decision cleared. The deal is back to undecided."
      : "Deal marked " + decision.toUpperCase() + ". This records a decision only: no purchase, payment, seller contact or repost happened.",
  });
});

// ---------------- Publishing request message + decision ----------------
// The single persisted record shared by Telegram drafts and the dashboard: the
// operator's caption/message lives on the request itself, and approve/reject
// records who decided and when without uploading anything.
app.post("/dashboard/publish-requests/:id", async (ctx) => {
  const denied = dashboardAuthResponse(ctx);
  if (denied) return denied;
  if (!ctx.env.DB) return ctx.json({ error: "No DB" }, 500);
  await ensureTables(ctx.env.DB);
  const id = String(ctx.req.param("id") || "").trim();
  if (!id) return ctx.json({ error: "A publish request id is required" }, 400);
  let body = {};
  try { body = await ctx.req.json(); } catch (_) {
    return ctx.json({ error: "A JSON request is required" }, 400);
  }
  const op = String(body.op || "save_message").trim().toLowerCase();
  const existing = await ctx.env.DB.prepare(
    "SELECT id, episode_id, studio, platform, channel_key, visibility, status, owner_message, decided_by, decided_at FROM platform_posts WHERE id = ?"
  ).bind(id).first();
  if (!existing) return ctx.json({ error: "Unknown publish request" }, 404);
  const now = nowSec();
  if (op === "save_message") {
    if (["published", "approved"].includes(existing.status)) {
      return ctx.json({ error: "An approved or published request can no longer be edited" }, 409);
    }
    const message = String(body.owner_message == null ? body.message || "" : body.owner_message).slice(0, 2200);
    await ctx.env.DB.prepare(
      "UPDATE platform_posts SET owner_message = ?, last_error = ? , updated_at = ? WHERE id = ?"
    ).bind(message, existing.last_error || null, now, id).run();
    await recordJob(ctx.env.DB, {
      job_id: "publish-message:" + id + ":" + now, service: existing.studio,
      kind: "publish_request", status: "message_saved",
      detail: "Owner message saved for " + existing.platform + " request " + id + " (" + message.length + " characters); nothing was published",
    });
    const row = await ctx.env.DB.prepare(
      "SELECT id, owner_message, status, updated_at FROM platform_posts WHERE id = ?"
    ).bind(id).first();
    return ctx.json({
      ok: true, request: row,
      message: "Owner message saved. Publishing stays disabled, so this saved nothing to a platform.",
    });
  }
  if (!["approve", "reject"].includes(op)) {
    return ctx.json({ error: "op must be save_message, approve or reject" }, 400);
  }
  if (await globalStopEnabled(ctx.env.DB)) {
    return ctx.json({ error: "Global stop is engaged; publish decisions are blocked." }, 423);
  }
  if (existing.status === "published") {
    return ctx.json({ error: "This request is already published" }, 409);
  }
  const nextStatus = op === "approve" ? "approved" : "rejected";
  await ctx.env.DB.prepare(
    "UPDATE platform_posts SET status = ?, decided_by = ?, decided_at = ?, updated_at = ? WHERE id = ?"
  ).bind(nextStatus, "operator", now, now, id).run();
  await recordJob(ctx.env.DB, {
    job_id: "publish-decision:" + id + ":" + nextStatus + ":" + now, service: existing.studio,
    kind: "publish_request", status: nextStatus,
    detail: "Publish request " + id + " " + nextStatus + " by operator; no upload was attempted",
  });
  return ctx.json({
    ok: true, status: nextStatus, decided_at: now, upload_attempted: false,
    message: op === "approve"
      ? "Approved for the publishing queue. No upload was attempted: platform authorization and a publisher adapter are still required."
      : "Request rejected. Nothing will be published for this episode and channel.",
  });
});

// ---------------- AI provider gateway ----------------
app.post("/dashboard/ai/verify", async (ctx) => {
  const denied = dashboardAuthResponse(ctx);
  if (denied) return denied;
  if (!ctx.env.DB) return ctx.json({ error: "No DB" }, 500);
  await ensureTables(ctx.env.DB);
  const result = await verifyProviders(ctx.env, ctx.env.DB);
  await recordJob(ctx.env.DB, {
    job_id: "ai-verify:" + result.checked_at, service: "opshub", kind: "ai_provider_check",
    status: result.verified ? "operational" : "failed",
    detail: result.operational.length
      ? "Verified with a live request: " + result.operational.join(", ")
      : "No AI provider completed a live request",
  });
  return ctx.json({ ...result, secrets_exposed: false });
});

app.post("/dashboard/ai/ask", async (ctx) => {
  const denied = dashboardAuthResponse(ctx);
  if (denied) return denied;
  let body = {};
  try { body = await ctx.req.json(); } catch (_) {
    return ctx.json({ error: "A JSON request is required" }, 400);
  }
  const prompt = String(body.prompt || "").trim();
  if (!prompt || prompt.length > 4000) return ctx.json({ error: "A prompt of 1-4000 characters is required" }, 400);
  const result = await aiComplete(ctx.env, {
    task: String(body.task || "general"),
    messages: [{ role: "user", content: prompt }],
    maxTokens: Number(body.max_tokens) || 500,
  });
  if (ctx.env.DB) {
    await recordJob(ctx.env.DB, {
      job_id: "ai-ask:" + crypto.randomUUID(), service: "opshub", kind: "ai_request",
      status: result.ok ? "completed" : "failed",
      detail: result.ok
        ? (result.provider + " · " + result.model + " · " + result.latency_ms + "ms" + (result.fallback_used ? " · fallback" : ""))
        : (result.error || "AI request failed"),
    });
  }
  if (!result.ok) return ctx.json({ ok: false, error: result.error, attempts: result.attempts }, 502);
  return ctx.json({
    ok: true, provider: result.provider, model: result.model,
    latency_ms: result.latency_ms, fallback_used: result.fallback_used === true,
    text: result.text, usage: result.usage || null,
  });
});

// ---------------- Web Research Gateway ----------------
app.get("/dashboard/research", async (ctx) => {
  const denied = dashboardAuthResponse(ctx);
  if (denied) return denied;
  if (!ctx.env.DB) return ctx.json({ error: "No DB" }, 500);
  await ensureTables(ctx.env.DB);
  const project = ctx.req.query("project");
  return ctx.json({
    ok: true,
    project: project ? normaliseProject(project) : null,
    jobs: await listResearch(ctx.env.DB, project || null),
    browser: browserRuntimeStatus(ctx.env),
    discovery: "Wikimedia search API (keyless). Operator-supplied URLs are fetched directly.",
  });
});

app.post("/dashboard/research", async (ctx) => {
  const denied = dashboardAuthResponse(ctx);
  if (denied) return denied;
  if (!ctx.env.DB) return ctx.json({ error: "No DB" }, 500);
  await ensureTables(ctx.env.DB);
  let body = {};
  try { body = await ctx.req.json(); } catch (_) {
    return ctx.json({ error: "A JSON request is required" }, 400);
  }
  try {
    const result = await runResearch(ctx.env, ctx.env.DB, body);
    await recordJob(ctx.env.DB, {
      job_id: "research:" + result.id, service: result.project, kind: "web_research",
      status: result.status, detail: result.sources.length + " source(s) for \"" + result.query.slice(0, 120) + "\"; provenance stored",
    });
    return ctx.json(result, result.ok ? 202 : 502);
  } catch (e) {
    return ctx.json({ ok: false, error: String(e && e.message ? e.message : e).slice(0, 300) }, 502);
  }
});

// ---------------- Media library gateway (Pixabay) ----------------
app.get("/dashboard/media", async (ctx) => {
  const denied = dashboardAuthResponse(ctx);
  if (denied) return denied;
  if (!ctx.env.DB) return ctx.json({ error: "No DB" }, 500);
  await ensureMediaTables(ctx.env.DB);
  const view = await mediaLibrary(ctx.env.DB);
  return ctx.json({
    ok: true,
    providers: mediaProviderStatus(ctx.env),
    ...view,
    r2: { configured: Boolean(ctx.env.FILES), bucket_binding: "FILES" },
    note: "Results are cached in D1 for 24 hours. A staged asset is copied into R2 with its source page, licence and hash; nothing is published.",
  });
});

app.post("/dashboard/media", async (ctx) => {
  const denied = dashboardAuthResponse(ctx);
  if (denied) return denied;
  if (!ctx.env.DB) return ctx.json({ error: "No DB" }, 500);
  await ensureMediaTables(ctx.env.DB);
  let body = {};
  try { body = await ctx.req.json(); } catch (_) {
    return ctx.json({ error: "A JSON request is required" }, 400);
  }
  try {
    const result = await searchMedia(ctx.env, ctx.env.DB, body);
    if (result.ok) {
      await recordJob(ctx.env.DB, {
        job_id: "media-search:" + crypto.randomUUID(), service: "opshub", kind: "media_search",
        status: "completed",
        detail: result.provider + " " + result.kind + " search \"" + String(result.query || "").slice(0, 60) +
          "\": " + result.assets.length + " asset(s)" + (result.cached ? " (cached)" : ""),
      });
      return ctx.json(result);
    }
    if (result.status === "not_configured") return ctx.json(result, 503);
    if (result.status === "rate_limited") return ctx.json(result, 429);
    return ctx.json(result, 502);
  } catch (e) {
    if (e instanceof MediaError) return ctx.json({ ok: false, error: e.message }, e.status);
    return ctx.json({ ok: false, error: String(e && e.message ? e.message : e).slice(0, 300) }, 502);
  }
});

app.post("/dashboard/media/verify", async (ctx) => {
  const denied = dashboardAuthResponse(ctx);
  if (denied) return denied;
  if (!ctx.env.DB) return ctx.json({ error: "No DB" }, 500);
  await ensureMediaTables(ctx.env.DB);
  const result = await verifyMediaProviders(ctx.env, ctx.env.DB);
  await recordJob(ctx.env.DB, {
    job_id: "media-verify:" + result.checked_at, service: "opshub", kind: "media_provider_check",
    status: result.verified ? "operational" : "failed",
    detail: result.operational.length
      ? "Media provider verified with a live search: " + result.operational.join(", ")
      : "No media provider completed a live search",
  });
  return ctx.json(result);
});

app.post("/dashboard/media/stage", async (ctx) => {
  const denied = dashboardAuthResponse(ctx);
  if (denied) return denied;
  if (!ctx.env.DB) return ctx.json({ error: "No DB" }, 500);
  await ensureMediaTables(ctx.env.DB);
  let body = {};
  try { body = await ctx.req.json(); } catch (_) {
    return ctx.json({ error: "A JSON request is required" }, 400);
  }
  try {
    const result = await stageMediaAsset(ctx.env, ctx.env.DB, body);
    await recordJob(ctx.env.DB, {
      job_id: "media-stage:" + result.provider_id + ":" + result.sha256.slice(0, 12), service: "opshub",
      kind: "media_stage", status: "completed",
      detail: "Staged " + result.provider + " asset " + result.provider_id + " into R2 at " + result.r2_key,
    });
    return ctx.json(result);
  } catch (e) {
    if (e instanceof MediaError) return ctx.json({ ok: false, error: e.message }, e.status);
    return ctx.json({ ok: false, error: String(e && e.message ? e.message : e).slice(0, 300) }, 502);
  }
});

app.post("/dashboard/workflows/:repo/:runId/cancel", async (ctx) => {
  const denied = dashboardAuthResponse(ctx);
  if (denied) return denied;
  if (!ctx.env.DB) return ctx.json({ error: "No DB" }, 500);
  await ensureTables(ctx.env.DB);
  const repo = String(ctx.req.param("repo") || "");
  const runId = String(ctx.req.param("runId") || "");
  if (!/^[A-Za-z0-9_.-]{1,100}$/.test(repo) || !/^\d{1,20}$/.test(runId)) {
    return ctx.json({ error: "Unknown repository or workflow run" }, 400);
  }
  if (!REPO_NAMES.includes(repo)) {
    return ctx.json({ error: "Workflow controls are restricted to configured ParadisLabs projects" }, 404);
  }
  const token = String(ctx.env.HUB_GITHUB_TOKEN || "");
  if (!token) return ctx.json({ error: "HUB_GITHUB_TOKEN is not configured" }, 503);
  try {
    const run = await ghGet("/repos/ParadisLabs/" + repo + "/actions/runs/" + runId, token);
    if (run.repository?.full_name !== "ParadisLabs/" + repo) {
      return ctx.json({ error: "Workflow run does not belong to this repository" }, 403);
    }
    if (!["queued", "in_progress", "waiting", "requested", "pending"].includes(String(run.status))) {
      return ctx.json({ error: "Workflow is not active; current state is " + String(run.status || "unknown") }, 409);
    }
    const response = await fetch("https://api.github.com/repos/ParadisLabs/" + repo + "/actions/runs/" + runId + "/cancel", {
      method: "POST",
      headers: { Authorization: "token " + token, Accept: "application/vnd.github+json", "User-Agent": "OpsHub" },
      signal: AbortSignal.timeout(10000),
    });
    if (!response.ok) return ctx.json({ error: "GitHub rejected workflow cancellation (HTTP " + response.status + "). Check Actions write permission." }, response.status === 403 ? 403 : 502);
    await recordJob(ctx.env.DB, {
      job_id: "workflow-cancel:" + repo + ":" + runId, service: repo,
      kind: "workflow_control", status: "cancel_requested",
      detail: "Operator requested cancellation of GitHub Actions run " + runId,
    });
    return ctx.json({ ok: true, run_id: Number(runId), message: "Workflow cancellation requested. Refresh to confirm its final state." }, 202);
  } catch (error) {
    return ctx.json({ error: "Workflow cancellation failed: " + String(error).slice(0, 160) }, 502);
  }
});

app.post("/dashboard/workflows/:repo/:runId/retry", async (ctx) => {
  const denied = dashboardAuthResponse(ctx);
  if (denied) return denied;
  if (!ctx.env.DB) return ctx.json({ error: "No DB" }, 500);
  await ensureTables(ctx.env.DB);
  if (await globalStopEnabled(ctx.env.DB)) {
    return ctx.json({ error: "Global stop is engaged; new workflow retries are blocked." }, 423);
  }
  const repo = String(ctx.req.param("repo") || "");
  const runId = String(ctx.req.param("runId") || "");
  if (!/^[A-Za-z0-9_.-]{1,100}$/.test(repo) || !/^\d{1,20}$/.test(runId)) {
    return ctx.json({ error: "Unknown repository or workflow run" }, 400);
  }
  if (!REPO_NAMES.includes(repo)) {
    return ctx.json({ error: "Workflow controls are restricted to configured ParadisLabs projects" }, 404);
  }
  const token = String(ctx.env.HUB_GITHUB_TOKEN || "");
  if (!token) return ctx.json({ error: "HUB_GITHUB_TOKEN is not configured" }, 503);
  try {
    const run = await ghGet("/repos/ParadisLabs/" + repo + "/actions/runs/" + runId, token);
    if (run.repository?.full_name !== "ParadisLabs/" + repo) {
      return ctx.json({ error: "Workflow run does not belong to this repository" }, 403);
    }
    if (run.status !== "completed" || !["failure", "timed_out"].includes(String(run.conclusion || ""))) {
      return ctx.json({ error: "Only failed or timed-out completed workflows can be retried" }, 409);
    }
    const response = await fetch("https://api.github.com/repos/ParadisLabs/" + repo + "/actions/runs/" + runId + "/rerun-failed-jobs", {
      method: "POST",
      headers: { Authorization: "token " + token, Accept: "application/vnd.github+json", "User-Agent": "OpsHub" },
      signal: AbortSignal.timeout(10000),
    });
    if (!response.ok) return ctx.json({ error: "GitHub rejected retry (HTTP " + response.status + "). Check Actions write permission." }, response.status === 403 ? 403 : 502);
    await recordJob(ctx.env.DB, {
      job_id: "workflow-retry:" + repo + ":" + runId, service: repo,
      kind: "workflow_control", status: "retry_requested",
      detail: "Operator requested retry of failed jobs for GitHub Actions run " + runId,
    });
    return ctx.json({ ok: true, run_id: Number(runId), message: "Retry of failed jobs requested. Refresh to follow the new attempt." }, 202);
  } catch (error) {
    return ctx.json({ error: "Workflow retry failed: " + String(error).slice(0, 160) }, 502);
  }
});

// Every setup the engine already sent to Telegram, plus its outcome once the
// engine records one. Read-only: this route cannot emit, take or close a signal.
app.get("/dashboard/signals", async (ctx) => {
  const denied = dashboardAuthResponse(ctx);
  if (denied) return denied;
  if (!ctx.env.DB) return ctx.json({ error: "No DB" }, 500);
  try {
    await ensureTables(ctx.env.DB);
    const rows = await listSignals(ctx.env.DB, {
      limit: Number(ctx.req.query("limit")) || 50,
      symbol: ctx.req.query("symbol") || undefined,
      status: ctx.req.query("status") || undefined,
    });
    return ctx.json({
      generated_at: nowSec(),
      summary: summariseSignals(rows),
      signals: rows,
      delivery: {
        telegram: { configured: !!String(ctx.env.TELEGRAM_BOT_TOKEN || "").trim(), channel: "engine" },
        dashboard: { configured: true, store: "d1:icc_signals" },
      },
      note: "Research and shadow records only. A signal is not an executed trade and no live order exists.",
    });
  } catch (e) {
    return ctx.json({ error: "Signal read failed: " + String(e).slice(0, 160) }, 500);
  }
});

// Review a pending ICC signal from the dashboard. Approval marks the stored
// setup as reviewed for shadow/paper tracking only; no live order is sent and
// no price or outcome is invented. The engine's Telegram buttons remain the
// path that starts its own paper plan.
app.post("/dashboard/signals/:id/decision", async (ctx) => {
  const denied = dashboardAuthResponse(ctx);
  if (denied) return denied;
  const actor = ctx.get("actor");
  if (actor && actor.type !== "owner") return ctx.json({ error: "owner access is required for this route" }, 403);
  if (!ctx.env.DB) return ctx.json({ error: "No DB" }, 500);
  let body = {};
  try { body = await ctx.req.json(); } catch (_) { body = {}; }
  const decision = String(body.decision || "").trim().toLowerCase();
  if (!["approve", "dismiss"].includes(decision)) {
    return ctx.json({ error: "decision must be approve or dismiss" }, 400);
  }
  try {
    await ensureTables(ctx.env.DB);
    await ensureSignalTables(ctx.env.DB);
    const id = ctx.req.param("id");
    const row = await ctx.env.DB.prepare("SELECT signal_id, symbol, status FROM icc_signals WHERE signal_id = ?").bind(id).first();
    if (!row) return ctx.json({ error: "Unknown signal" }, 404);
    if (String(row.status || "").toLowerCase() !== "pending") {
      return ctx.json({ error: "This signal is already " + row.status + "." }, 409);
    }
    const now = nowSec();
    const status = decision === "approve" ? "opened" : "dismissed";
    const reason = decision === "approve"
      ? "Approved from OpsHub dashboard (shadow/paper only)"
      : "Dismissed from OpsHub dashboard";
    await ctx.env.DB.prepare(
      "UPDATE icc_signals SET status = ?, reason = ?, updated_at = ?, revision = revision + 1 WHERE signal_id = ? AND status = 'pending'"
    ).bind(status, reason, now, id).run();
    try {
      await ctx.env.DB.prepare("UPDATE notifications SET read_at = ? WHERE ref = ? AND type = 'icc.signal_pending' AND read_at IS NULL").bind(now, id).run();
    } catch (_) { /* feed update is best-effort */ }
    await recordJob(ctx.env.DB, {
      job_id: "signal-review:" + id + ":" + now, service: "icc-engine",
      kind: "signal_review", status: status,
      detail: row.symbol + " signal " + (decision === "approve" ? "approved" : "dismissed") + " from OpsHub dashboard; shadow/paper only, no live order",
    }).catch(() => {});
    return ctx.json({
      ok: true, signal_id: id, status,
      message: decision === "approve"
        ? "Signal approved for paper tracking. Use Track this signal to open a paper plan; no live order is sent."
        : "Signal dismissed and removed from the pending review queue.",
    });
  } catch (e) {
    return ctx.json({ error: "Signal review failed: " + String(e).slice(0, 160) }, 500);
  }
});

// ---------------- ICC instruments (market universe) ----------------
// The instrument list is a property of the data providers, not of the signals
// we happen to hold. This route probes the real providers, so an instrument is
// only listed as available when bars actually came back just now. Candles do
// not make a symbol strategy-eligible: only the engine's frozen config does.
app.get("/dashboard/icc/instruments", async (ctx) => {
  const denied = dashboardAuthResponse(ctx);
  if (denied) return denied;
  const interval = String(ctx.req.query("interval") || "15m");
  if (!TIMEFRAMES.includes(interval)) {
    return ctx.json({ error: "unsupported_interval", supported: TIMEFRAMES }, 400);
  }
  const probe = String(ctx.req.query("probe") || "1") !== "0";
  const symbolsRaw = String(ctx.req.query("symbols") || "").trim();
  const symbols = symbolsRaw ? symbolsRaw.split(",").map((s) => s.trim()).filter(Boolean) : undefined;
  try {
    if (!probe) {
      return ctx.json({
        generated_at: nowSec(),
        interval,
        probed: false,
        instruments: universe(),
        note: "Unprobed catalogue. Add probe=1 to query the providers for real bars.",
      });
    }
    const result = await probeUniverse({ interval, symbols, concurrency: 4 });
    return ctx.json({
      ...result,
      probed: true,
      supported_intervals: TIMEFRAMES,
      note: "Availability is measured per request from keyless public providers. The provider name and last bar timestamp are quoted verbatim; nothing is interpolated or blended across providers.",
    });
  } catch (e) {
    return ctx.json({ error: "Instrument probe failed: " + String(e).slice(0, 160) }, 502);
  }
});

app.get("/dashboard/icc/instruments/:symbol", async (ctx) => {
  const denied = dashboardAuthResponse(ctx);
  if (denied) return denied;
  const symbol = String(ctx.req.param("symbol") || "").toUpperCase();
  const interval = String(ctx.req.query("interval") || "15m");
  if (!TIMEFRAMES.includes(interval)) {
    return ctx.json({ error: "unsupported_interval", supported: TIMEFRAMES }, 400);
  }
  const result = await probeInstrument(symbol, interval);
  return ctx.json(result, result.ok ? 200 : result.error === "unsupported_symbol" ? 404 : 502);
});

// ---------------- ICC trade notices ----------------
// A secondary user with approved ICC actions can flag a pending ICC signal for
// the owner to review. The owner then marks it "taken" or "skipped". No live
// order is sent. The middleware requires the approved level; the explicit
// check below keeps the same rule if this handler is called directly.
app.get("/dashboard/icc/notices", async (ctx) => {
  const denied = dashboardAuthResponse(ctx);
  if (denied) return denied;
  if (!ctx.env.DB) return ctx.json({ error: "No DB" }, 500);
  try {
    await ensureTables(ctx.env.DB);
    const actor = ctx.get("actor");
    const isOwner = !actor || actor.type === "owner";
    let sql = "SELECT * FROM icc_trade_notices";
    const binds = [];
    if (!isOwner) {
      sql += " WHERE submitted_by = ?";
      binds.push(actor.username);
    }
    sql += " ORDER BY submitted_at DESC LIMIT 200";
    const res = await ctx.env.DB.prepare(sql).bind(...binds).all();
    return ctx.json({ notices: res.results || [] });
  } catch (e) {
    return ctx.json({ error: "Notice list failed: " + String(e).slice(0, 160) }, 500);
  }
});

app.post("/dashboard/icc/notices", async (ctx) => {
  const denied = dashboardAuthResponse(ctx);
  if (denied) return denied;
  if (!ctx.env.DB) return ctx.json({ error: "No DB" }, 500);
  let body = {};
  try { body = await ctx.req.json(); } catch (_) { body = {}; }
  try {
    await ensureTables(ctx.env.DB);
    const actor = ctx.get("actor");
    if (actor && actor.type !== "owner") {
      const perm = actor.permissions && actor.permissions.icc;
      if (!perm || perm.enabled === false || perm.access_level !== "approved") {
        return ctx.json({ error: "read-only access: this action is not authorized" }, 403);
      }
    }
    const username = (actor && actor.username) || "user";
    const signalId = String(body.signal_id || "").trim();
    if (!signalId) return ctx.json({ error: "signal_id is required" }, 400);
    const row = await ctx.env.DB.prepare("SELECT signal_id, symbol, timeframe, direction, entry, sl, tp FROM icc_signals WHERE signal_id = ?").bind(signalId).first();
    if (!row) return ctx.json({ error: "Unknown signal" }, 404);
    const id = crypto.randomUUID();
    const now = Math.floor(Date.now() / 1000);
    await ctx.env.DB.prepare(
      "INSERT INTO icc_trade_notices (id, signal_id, symbol, timeframe, direction, entry, sl, tp, note, submitted_by, submitted_at, status) VALUES (?,?,?,?,?,?,?,?,?,?,?, 'pending')"
    ).bind(id, signalId, row.symbol, row.timeframe, row.direction, row.entry, row.sl, row.tp, String(body.note || "").slice(0, 500), username, now).run();
    await notifyOwnerTelegram(ctx.env,
      `New trade notice from @${username}: ${row.symbol} ${String(row.timeframe || "")} by @${username} signal ${signalId}${body.note ? " — " + String(body.note).slice(0, 200) : ""}\nReview: /review ${id} taken|skipped`);
    return ctx.json({ ok: true, id, status: "pending" }, 201);
  } catch (e) {
    return ctx.json({ error: "Notice submit failed: " + String(e).slice(0, 160) }, 500);
  }
});

app.patch("/dashboard/icc/notices/:id", async (ctx) => {
  // Owner-only review: mark a notice taken or skipped.
  const denied = dashboardAuthResponse(ctx);
  if (denied) return denied;
  const actor = ctx.get("actor");
  if (actor && actor.type !== "owner") return ctx.json({ error: "owner access is required for this route" }, 403);
  if (!ctx.env.DB) return ctx.json({ error: "No DB" }, 500);
  let body = {};
  try { body = await ctx.req.json(); } catch (_) { body = {}; }
  const status = String(body.status || "").trim().toLowerCase();
  if (!["taken", "skipped"].includes(status)) return ctx.json({ error: "status must be taken or skipped" }, 400);
  try {
    await ensureTables(ctx.env.DB);
    const id = ctx.req.param("id");
    const now = Math.floor(Date.now() / 1000);
    const reviewer = (actor && actor.username) || "operator";
    await ctx.env.DB.prepare(
      "UPDATE icc_trade_notices SET status = ?, reviewed_by = ?, reviewed_at = ?, review_note = ? WHERE id = ?"
    ).bind(status, reviewer, now, String(body.note || "").slice(0, 500), id).run();
    return ctx.json({ ok: true, id, status });
  } catch (e) {
    return ctx.json({ error: "Notice review failed: " + String(e).slice(0, 160) }, 500);
  }
});

// ---------------- Generalized notices (all engines) ----------------
// Any engine can flag an item for owner review. Secondary users need approved
// access to the engine; review and status changes stay owner-only. No external
// action is triggered by creating a notice.
app.get("/dashboard/notices", async (ctx) => {
  const denied = dashboardAuthResponse(ctx);
  if (denied) return denied;
  if (!ctx.env.DB) return ctx.json({ error: "No DB" }, 500);
  try {
    await ensureTables(ctx.env.DB);
    const actor = ctx.get("actor");
    const isOwner = !actor || actor.type === "owner";
    const engine = String(ctx.req.query("engine") || "").trim();
    let sql = "SELECT * FROM notices";
    const binds = [];
    const where = [];
    if (!isOwner) {
      where.push("submitted_by = ?");
      binds.push(actor.username);
    }
    if (engine) {
      where.push("engine = ?");
      binds.push(engine);
    }
    if (where.length) sql += " WHERE " + where.join(" AND ");
    sql += " ORDER BY submitted_at DESC LIMIT 200";
    const res = await ctx.env.DB.prepare(sql).bind(...binds).all();
    return ctx.json({ notices: res.results || [] });
  } catch (e) {
    return ctx.json({ error: "Notice list failed: " + String(e).slice(0, 160) }, 500);
  }
});

app.post("/dashboard/notices", async (ctx) => {
  const denied = dashboardAuthResponse(ctx);
  if (denied) return denied;
  if (!ctx.env.DB) return ctx.json({ error: "No DB" }, 500);
  let body = {};
  try { body = await ctx.req.json(); } catch (_) { body = {}; }
  try {
    await ensureTables(ctx.env.DB);
    const actor = ctx.get("actor");
    const engine = String(body.engine || "").trim();
    if (!engine) return ctx.json({ error: "engine is required" }, 400);
    if (actor && actor.type !== "owner") {
      const perm = actor.permissions && actor.permissions[engine];
      if (!perm || perm.enabled === false || perm.access_level !== "approved") {
        return ctx.json({ error: "read-only access: this action is not authorized" }, 403);
      }
    }
    const username = (actor && actor.username) || "operator";
    const id = crypto.randomUUID();
    const now = Math.floor(Date.now() / 1000);
    await ctx.env.DB.prepare(
      "INSERT INTO notices (id, engine, item_type, item_id, title, details, note, submitted_by, submitted_at, status) VALUES (?,?,?,?,?,?,?,?,?, 'pending')"
    ).bind(
      id,
      engine,
      body.item_type == null ? null : String(body.item_type).slice(0, 60),
      body.item_id == null ? null : String(body.item_id).slice(0, 200),
      body.title == null ? null : String(body.title).slice(0, 200),
      body.details == null ? null : String(typeof body.details === "string" ? body.details : JSON.stringify(body.details)).slice(0, 2000),
      String(body.note || "").slice(0, 500),
      username,
      now,
    ).run();
    await notifyOwnerTelegram(ctx.env,
      `New ${engine} notice from @${username}: ${String(body.title || body.item_type || "item").slice(0, 160)}${body.item_id ? " (" + String(body.item_id).slice(0, 80) + ")" : ""}${body.note ? " — " + String(body.note).slice(0, 200) : ""}\nReview: /review ${id} approve|reject`);
    return ctx.json({ ok: true, id, status: "pending" }, 201);
  } catch (e) {
    return ctx.json({ error: "Notice submit failed: " + String(e).slice(0, 160) }, 500);
  }
});

app.patch("/dashboard/notices/:id", async (ctx) => {
  const denied = dashboardAuthResponse(ctx);
  if (denied) return denied;
  const actor = ctx.get("actor");
  if (actor && actor.type !== "owner") return ctx.json({ error: "owner access is required for this route" }, 403);
  if (!ctx.env.DB) return ctx.json({ error: "No DB" }, 500);
  let body = {};
  try { body = await ctx.req.json(); } catch (_) { body = {}; }
  const status = String(body.status || "").trim().toLowerCase();
  if (!["taken", "skipped", "approved", "rejected"].includes(status)) return ctx.json({ error: "status must be taken, skipped, approved or rejected" }, 400);
  try {
    await ensureTables(ctx.env.DB);
    const id = ctx.req.param("id");
    const now = Math.floor(Date.now() / 1000);
    const reviewer = (actor && actor.username) || "operator";
    await ctx.env.DB.prepare(
      "UPDATE notices SET status = ?, reviewed_by = ?, reviewed_at = ?, review_note = ? WHERE id = ?"
    ).bind(status, reviewer, now, String(body.note || "").slice(0, 500), id).run();
    return ctx.json({ ok: true, id, status });
  } catch (e) {
    return ctx.json({ error: "Notice review failed: " + String(e).slice(0, 160) }, 500);
  }
});

// ---------------- ICC watchlist ----------------
app.get("/dashboard/icc/watchlist", async (ctx) => {
  const denied = dashboardAuthResponse(ctx);
  if (denied) return denied;
  if (!ctx.env.DB) return ctx.json({ error: "No DB" }, 500);
  try {
    const symbols = await listWatchlist(ctx.env.DB);
    return ctx.json({
      generated_at: nowSec(),
      count: symbols.length,
      symbols,
      catalogue: INSTRUMENTS.map((i) => i.symbol),
    });
  } catch (e) {
    return ctx.json({ error: "Watchlist read failed: " + String(e).slice(0, 160) }, 500);
  }
});

app.post("/dashboard/icc/watchlist", async (ctx) => {
  const denied = dashboardAuthResponse(ctx);
  if (denied) return denied;
  if (!ctx.env.DB) return ctx.json({ error: "No DB" }, 500);
  let body = {};
  try { body = await ctx.req.json(); } catch (e) { body = {}; }
  try {
    const result = await addWatch(ctx.env.DB, body.symbol || ctx.req.query("symbol"), body.note || null);
    if (!result.ok) return ctx.json(result, 400);
    return ctx.json({ ...result, symbols: await listWatchlist(ctx.env.DB) }, 201);
  } catch (e) {
    return ctx.json({ error: "Watchlist write failed: " + String(e).slice(0, 160) }, 500);
  }
});

app.delete("/dashboard/icc/watchlist/:symbol", async (ctx) => {
  const denied = dashboardAuthResponse(ctx);
  if (denied) return denied;
  if (!ctx.env.DB) return ctx.json({ error: "No DB" }, 500);
  try {
    const result = await removeWatch(ctx.env.DB, ctx.req.param("symbol"));
    if (!result.ok) return ctx.json(result, 400);
    return ctx.json({ ...result, symbols: await listWatchlist(ctx.env.DB) });
  } catch (e) {
    return ctx.json({ error: "Watchlist delete failed: " + String(e).slice(0, 160) }, 500);
  }
});

// Candles for the instrument a signal was derived from, read from the same
// keyless provider chain the engine uses. A provider failure is reported as a
// failure — the chart never fills the gap with invented prices.
app.get("/dashboard/icc/candles", async (ctx) => {
  const denied = dashboardAuthResponse(ctx);
  if (denied) return denied;
  const symbol = String(ctx.req.query("symbol") || "").toUpperCase();
  const interval = String(ctx.req.query("interval") || "15m");
  if (!symbol) return ctx.json({ error: "symbol is required" }, 400);
  const result = await fetchCandles(symbol, interval);
  return ctx.json(result, result.ok ? 200 : 502);
});

// ---------------- OSINT workspace (public sources only) ----------------
app.get("/dashboard/osint", async (ctx) => {
  const denied = dashboardAuthResponse(ctx);
  if (denied) return denied;
  if (!ctx.env.DB) return ctx.json({ error: "No DB" }, 500);
  await ensureOsintTables(ctx.env.DB);
  return ctx.json(
    {
      ok: true,
      investigations: await listInvestigations(ctx.env.DB, Number(ctx.req.query("limit")) || 25),
      sources: [
        { id: "dns", label: "DNS (Cloudflare DoH)", credential: "none" },
        { id: "rdap", label: "WHOIS / RDAP (IANA bootstrap)", credential: "none" },
        { id: "crt", label: "Certificate transparency (crt.sh, then Cert Spotter)", credential: "none" },
        { id: "github", label: "GitHub public users", credential: "optional token, higher rate limit" },
        { id: "hn", label: "Hacker News (Algolia)", credential: "none" },
        { id: "keybase", label: "Keybase public lookup", credential: "none" },
        { id: "gitlab", label: "GitLab public users", credential: "none" },
        { id: "codeberg", label: "Codeberg public users", credential: "none" },
        { id: "devto", label: "DEV Community public profile", credential: "none" },
        { id: "dockerhub", label: "Docker Hub public user", credential: "none" },
        { id: "mastodon", label: "Mastodon public profile", credential: "none" },
        { id: "telegram", label: "Telegram public profile page", credential: "none" },
        { id: "reddit", label: "Reddit public profile", credential: "none" },
        { id: "bluesky", label: "Bluesky public profile", credential: "none" },
        { id: "youtube", label: "YouTube public channel", credential: "none" },
        { id: "lemmy", label: "Lemmy public profile", credential: "none" },
        { id: "email_mx", label: "Email domain MX routing (Cloudflare DoH)", credential: "none" },
        { id: "gravatar", label: "Gravatar public profile (address hash)", credential: "none" },
        { id: "github_email", label: "GitHub public email search", credential: "optional operator token" },
        { id: "openalex", label: "OpenAlex", credential: "optional key" },
        { id: "crossref", label: "Crossref", credential: "none" },
        { id: "pubmed", label: "PubMed", credential: "none" },
        { id: "archive", label: "Internet Archive", credential: "none" },
        { id: "wikidata", label: "Wikidata", credential: "none" },
      ],
      policy: "Public sources only. No login, paywall, CAPTCHA or rate limit is bypassed. Username research asks public profile endpoints whether an account exists; it never attempts access.",
    },
    200,
    { "cache-control": "no-store" },
  );
});

app.post("/dashboard/osint/run", async (ctx) => {
  const denied = dashboardAuthResponse(ctx);
  if (denied) return denied;
  if (!ctx.env.DB) return ctx.json({ error: "No DB" }, 500);
  await ensureOsintTables(ctx.env.DB);
  let body = {};
  try { body = await ctx.req.json(); } catch (_) {
    return ctx.json({ error: "A JSON request is required" }, 400);
  }
  try {
    const result = await runInvestigation(ctx.env, ctx.env.DB, body);
    await recordJob(ctx.env.DB, {
      job_id: "osint:" + result.id, service: "opshub", kind: "osint_investigation",
      status: result.status,
      detail: result.type + " investigation of \"" + result.target.slice(0, 100) + "\": " + result.findings + " finding(s)" + (result.failures ? ", " + result.failures + " source failure(s)" : ""),
    });
    // A finished investigation is a 200 even when every source returned no
    // account or failed: the run happened, and its result and history are real.
    return ctx.json({
      ...result,
      message: result.ok
        ? result.summary
        : "No usable finding. " + result.failures + " source(s) returned nothing or failed; open the report for the exact reason.",
    }, 200);
  } catch (e) {
    return ctx.json({ ok: false, error: String(e && e.message ? e.message : e).slice(0, 300) }, 400);
  }
});

app.post("/dashboard/osint/import", async (ctx) => {
  const denied = dashboardAuthResponse(ctx);
  if (denied) return denied;
  if (!ctx.env.DB) return ctx.json({ error: "No DB" }, 500);
  await ensureOsintTables(ctx.env.DB);
  let body = {};
  try { body = await ctx.req.json(); } catch (_) {
    return ctx.json({ error: "A JSON request is required" }, 400);
  }
  try {
    const result = await importFindings(ctx.env, ctx.env.DB, body);
    await recordJob(ctx.env.DB, {
      job_id: "osint-import:" + result.id, service: "opshub", kind: "osint_import", status: "imported",
      detail: result.summary + " for \"" + String(body.target || "").slice(0, 80) + "\"",
    });
    return ctx.json(result, 200);
  } catch (e) {
    return ctx.json({ ok: false, error: String(e && e.message ? e.message : e).slice(0, 300) }, 400);
  }
});

app.get("/dashboard/osint/:id", async (ctx) => {
  const denied = dashboardAuthResponse(ctx);
  if (denied) return denied;
  if (!ctx.env.DB) return ctx.json({ error: "No DB" }, 500);
  await ensureOsintTables(ctx.env.DB);
  const investigation = await getInvestigation(ctx.env.DB, ctx.req.param("id"));
  if (!investigation) return ctx.json({ error: "Unknown investigation" }, 404);
  return ctx.json({ ok: true, investigation }, 200, { "cache-control": "no-store" });
});

app.get("/dashboard/osint/:id/export", async (ctx) => {
  const denied = dashboardAuthResponse(ctx);
  if (denied) return denied;
  if (!ctx.env.DB) return ctx.json({ error: "No DB" }, 500);
  await ensureOsintTables(ctx.env.DB);
  const investigation = await getInvestigation(ctx.env.DB, ctx.req.param("id"));
  if (!investigation) return ctx.json({ error: "Unknown investigation" }, 404);
  if (String(ctx.req.query("format") || "md").toLowerCase() === "json") {
    return ctx.json({ ok: true, investigation }, 200, {
      "content-disposition": "attachment; filename=\"osint-" + investigation.id + ".json\"",
      "cache-control": "no-store",
    });
  }
  const filename = "osint-" + String(investigation.target).replace(/[^a-z0-9.-]+/gi, "-").slice(0, 40) + ".md";
  return new Response(renderReport(investigation), {
    headers: {
      "content-type": "text/markdown; charset=utf-8",
      "content-disposition": "attachment; filename=\"" + filename + "\"",
      "cache-control": "no-store",
    },
  });
});

// ---------------- OSINT View (public data globe) ----------------
// Each layer is proxied here so the browser never needs a third-party origin
// (the dashboard CSP allows same-origin only). A provider failure is returned
// as a failed layer, never as an empty map with invented markers.
app.get("/dashboard/globe/layers", async (ctx) => {
  const denied = dashboardAuthResponse(ctx);
  if (denied) return denied;
  return ctx.json(
    { generated_at: nowSec(), layers: layerMeta(ctx.env) },
    200,
    { "cache-control": "no-store" },
  );
});

// Coastline geometry for the background canvas. Static public-domain data, so
// it is cached by the browser and never treated as live information.
app.get("/dashboard/globe/land", async (ctx) => {
  const denied = dashboardAuthResponse(ctx);
  if (denied) return denied;
  return ctx.json(
    { source: "Natural Earth 1:110m land (public domain)", rings: LAND_RINGS },
    200,
    { "cache-control": "private, max-age=86400" },
  );
});

// Place lookup for the map search box. Two keyless geocoders are asked in
// turn; the answer names the provider and returns no invented coordinate.
app.get("/dashboard/globe/geocode", async (ctx) => {
  const denied = dashboardAuthResponse(ctx);
  if (denied) return denied;
  const q = String(ctx.req.query("q") || "").trim().slice(0, 120);
  if (q.length < 2) return ctx.json({ ok: false, error: "query_too_short", results: [] }, 400);
  let results = [];
  let provider = "";
  try {
    const r = await fetch(
      "https://nominatim.openstreetmap.org/search?format=jsonv2&limit=5&accept-language=en&q=" + encodeURIComponent(q),
      {
        headers: { "user-agent": "OpsHub/3.0 personal Telegram assistant", Accept: "application/json" },
        signal: AbortSignal.timeout(8000),
      }
    );
    if (r.ok) {
      const j = await r.json().catch(() => null);
      if (Array.isArray(j)) {
        results = j.map((g) => ({
          label: String(g.display_name || g.name || q),
          lat: parseFloat(g.lat), lon: parseFloat(g.lon),
          type: String(g.addresstype || g.type || "place"),
          provider: "OpenStreetMap Nominatim",
          url: "https://www.openstreetmap.org/" + (g.osm_type && g.osm_id ? g.osm_type + "/" + g.osm_id : "search?query=" + encodeURIComponent(q)),
        })).filter((g) => Number.isFinite(g.lat) && Number.isFinite(g.lon));
        if (results.length) provider = "OpenStreetMap Nominatim";
      }
    }
  } catch (_) { results = []; }
  if (!results.length) {
    try {
      const r = await fetch(
        "https://geocoding-api.open-meteo.com/v1/search?count=5&language=en&name=" + encodeURIComponent(q),
        { headers: { accept: "application/json" }, signal: AbortSignal.timeout(8000) }
      );
      if (r.ok) {
        const j = await r.json().catch(() => null);
        results = ((j && j.results) || []).map((g) => ({
          label: [g.name, g.admin1, g.country].filter(Boolean).join(", "),
          lat: Number(g.latitude), lon: Number(g.longitude),
          type: "place", provider: "Open-Meteo geocoding",
          url: "https://open-meteo.com/",
        })).filter((g) => Number.isFinite(g.lat) && Number.isFinite(g.lon));
        if (results.length) provider = "Open-Meteo geocoding";
      }
    } catch (_) { results = []; }
  }
  if (!results.length) return ctx.json({ ok: false, error: "place_not_found", results: [], query: q }, 404);
  return ctx.json({ ok: true, query: q, provider, results }, 200, { "cache-control": "no-store" });
});

// Place context for the 3D map explorer: nearby Wikipedia articles, licensed
// Wikimedia Commons photos and independent street-view/drone search links.
app.get("/dashboard/globe/place", async (ctx) => {
  const denied = dashboardAuthResponse(ctx);
  if (denied) return denied;
  const lat = Number(ctx.req.query("lat"));
  const lon = Number(ctx.req.query("lon"));
  if (!Number.isFinite(lat) || !Number.isFinite(lon)) {
    return ctx.json({ ok: false, error: "lat and lon are required" }, 400);
  }
  const result = await placeDetails({ lat, lon, name: String(ctx.req.query("name") || "").slice(0, 160) });
  return ctx.json(result, result.ok ? 200 : 400, { "cache-control": "no-store" });
});

app.get("/dashboard/globe/data", async (ctx) => {
  const denied = dashboardAuthResponse(ctx);
  if (denied) return denied;
  const layer = String(ctx.req.query("layer") || "").toLowerCase();
  const bounds = parseBounds({
    south: ctx.req.query("south"), west: ctx.req.query("west"),
    north: ctx.req.query("north"), east: ctx.req.query("east"),
  });
  const result = await loadLayer(layer, { env: ctx.env, bounds });
  if (!result) return ctx.json({ error: "unknown layer" }, 404);
  return ctx.json(result, result.ok ? 200 : 502, { "cache-control": "no-store" });
});

// ---------------- ICC signal outcomes ----------------
// Outcomes are derived from the same public candle series the chart shows, by
// the versioned rules in worker/signal_outcomes.js. This route never takes a
// trade, never contacts a broker and never writes an outcome it cannot prove
// from bars.
app.post("/dashboard/icc/outcomes/evaluate", async (ctx) => {
  const denied = dashboardAuthResponse(ctx);
  if (denied) return denied;
  if (!ctx.env.DB) return ctx.json({ error: "No DB" }, 500);
  let body = {};
  try { body = await ctx.req.json(); } catch (e) { body = {}; }
  try {
    await ensureTables(ctx.env.DB);
    const result = await evaluateOpenSignals(
      ctx.env.DB,
      { fetchCandles },
      { limit: body.limit || ctx.req.query("limit") }
    );
    return ctx.json({ ...result, rules: OUTCOME_RULES }, result.ok ? 200 : 503);
  } catch (e) {
    return ctx.json({ error: "Outcome evaluation failed: " + String(e).slice(0, 160) }, 500);
  }
});

app.get("/dashboard/icc/outcomes", async (ctx) => {
  const denied = dashboardAuthResponse(ctx);
  if (denied) return denied;
  if (!ctx.env.DB) return ctx.json({ error: "No DB" }, 500);
  const signalId = String(ctx.req.query("signal_id") || "");
  try {
    await ensureTables(ctx.env.DB);
    if (signalId) {
      const detail = await getOutcome(ctx.env.DB, signalId);
      return ctx.json({ signal_id: signalId, ...detail, rules: OUTCOME_RULES });
    }
    const rows = await listOutcomes(ctx.env.DB, {
      mode: ctx.req.query("mode") || "hypothetical",
      state: ctx.req.query("state") || undefined,
      limit: ctx.req.query("limit"),
    });
    return ctx.json({ outcomes: rows, rules: OUTCOME_RULES });
  } catch (e) {
    return ctx.json({ error: "Outcome read failed: " + String(e).slice(0, 160) }, 500);
  }
});

// Performance is only reported once a bucket has enough closed outcomes. Below
// that threshold the route says so instead of quoting a number from 3 trades.
app.get("/dashboard/icc/performance", async (ctx) => {
  const denied = dashboardAuthResponse(ctx);
  if (denied) return denied;
  if (!ctx.env.DB) return ctx.json({ error: "No DB" }, 500);
  const groupBy = String(ctx.req.query("group_by") || "symbol");
  try {
    await ensureTables(ctx.env.DB);
    const hypothetical = await listOutcomes(ctx.env.DB, { mode: "hypothetical", limit: 1000 });
    const paper = await listTrades(ctx.env.DB, { mode: "paper", limit: 1000 });
    const broker = await listTrades(ctx.env.DB, { mode: "broker", limit: 1000 });
    let engineRows = [];
    try { engineRows = await listEngineResults(ctx.env.DB, { limit: 2000 }); } catch (_) { engineRows = []; }
    const asClosed = (trades) =>
      trades.map((t) => ({ state: "closed", r_multiple: t.r_multiple, symbol: t.symbol, exit_at: t.closed_at }));
    const asEngine = (rows) => rows.map((r) => ({
      state: Number(r.r_multiple) > 0 ? "target_reached" : Number(r.r_multiple) < 0 ? "stop_reached" : "closed",
      r_multiple: r.r_multiple, symbol: r.symbol, timeframe: r.timeframe, exit_at: r.closed_at,
    }));
    return ctx.json({
      generated_at: nowSec(),
      group_by: groupBy,
      rules: OUTCOME_RULES,
      engine: summarisePerformance(asEngine(engineRows), { groupBy }),
      hypothetical: summarisePerformance(hypothetical, { groupBy }),
      paper: summarisePerformance(asClosed(paper), { groupBy }),
      broker: summarisePerformance(asClosed(broker), { groupBy }),
      separation: {
        engine: engineRows.length,
        hypothetical: "derived from public candles by versioned rules; no order exists",
        paper: paper.length,
        broker: broker.length,
        merged: false,
      },
      note: "Engine-managed results, hypothetical outcomes, paper plans and broker fills are separate populations and are never combined into one statistic.",
    });
  } catch (e) {
    return ctx.json({ error: "Performance read failed: " + String(e).slice(0, 160) }, 500);
  }
});

app.post("/dashboard/icc/trades/import", async (ctx) => {
  const denied = dashboardAuthResponse(ctx);
  if (denied) return denied;
  if (!ctx.env.DB) return ctx.json({ error: "No DB" }, 500);
  let body = {};
  try { body = await ctx.req.json(); } catch (e) { return ctx.json({ error: "JSON body expected" }, 400); }
  try {
    await ensureTables(ctx.env.DB);
    const result = await importTrades(ctx.env.DB, body);
    return ctx.json(result, result.ok ? 200 : 400);
  } catch (e) {
    return ctx.json({ error: "Trade import failed: " + String(e).slice(0, 160) }, 500);
  }
});

app.get("/dashboard/icc/trades", async (ctx) => {
  const denied = dashboardAuthResponse(ctx);
  if (denied) return denied;
  if (!ctx.env.DB) return ctx.json({ error: "No DB" }, 500);
  try {
    await ensureTables(ctx.env.DB);
    const rows = await listTrades(ctx.env.DB, {
      mode: ctx.req.query("mode") || undefined,
      signal_id: ctx.req.query("signal_id") || undefined,
      limit: ctx.req.query("limit"),
    });
    return ctx.json({ trades: rows, count: rows.length });
  } catch (e) {
    return ctx.json({ error: "Trade read failed: " + String(e).slice(0, 160) }, 500);
  }
});

app.post("/dashboard/icc/run", async (ctx) => {
  const denied = dashboardAuthResponse(ctx);
  if (denied) return denied;
  if (!ctx.env.DB) return ctx.json({ error: "No DB" }, 500);
  await ensureTables(ctx.env.DB);
  if (await globalStopEnabled(ctx.env.DB)) {
    return ctx.json({ error: "Global stop is engaged; new engine dispatches are blocked." }, 423);
  }
  const token = String(ctx.env.HUB_GITHUB_TOKEN || "");
  if (!token) return ctx.json({ error: "HUB_GITHUB_TOKEN is not configured" }, 503);
  const result = await dispatchGitHubDetailed(token, "icc-engine", "icc.run", {
    requested_by: "dashboard", mode: "shadow", reason: "operator-triggered dashboard shadow run",
    approval_required: true, live_trading_enabled: false,
  });
  await recordJob(ctx.env.DB, {
    job_id: "icc-dashboard-run:" + nowSec(), service: "icc-engine",
    kind: "operator_dispatch", status: result.ok ? "dispatched" : "dispatch_failed",
    detail: result.ok ? "Operator triggered ICC shadow/paper workflow; live orders remain disabled"
      : "ICC dispatch failed: " + String(result.error || result.status).slice(0, 120),
  });
  if (!result.ok) return ctx.json({ error: "ICC shadow dispatch failed", detail: result.error || result.status }, 502);
  return ctx.json({ ok: true, message: "ICC shadow/paper workflow dispatched. No live order can be placed." }, 202);
});

app.post("/dashboard/stop", async (ctx) => {
  const denied = dashboardAuthResponse(ctx);
  if (denied) return denied;
  if (!ctx.env.DB) return ctx.json({ error: "No DB" }, 500);
  await ensureTables(ctx.env.DB);
  await setGlobalStop(ctx.env.DB, true);
  await recordJob(ctx.env.DB, {
    job_id: `global-stop-dashboard-${nowSec()}`,
    service: "opshub", kind: "global_stop", status: "stopped",
    detail: "Dashboard emergency stop engaged; new dispatches are blocked",
  });
  return ctx.json({ ok: true, global_stop: true, message: "Global stop engaged. New dispatches are blocked; already-running jobs are not automatically cancelled." });
});

app.post("/dashboard/resume", async (ctx) => {
  const denied = dashboardAuthResponse(ctx);
  if (denied) return denied;
  if (!ctx.env.DB) return ctx.json({ error: "No DB" }, 500);
  await ensureTables(ctx.env.DB);
  await setGlobalStop(ctx.env.DB, false);
  await recordJob(ctx.env.DB, {
    job_id: `global-resume-dashboard-${nowSec()}`,
    service: "opshub", kind: "global_stop", status: "resumed",
    detail: "Dashboard unlocked manual dispatch; no jobs were started",
  });
  return ctx.json({ ok: true, global_stop: false, message: "Manual dispatch unlocked. Nothing has been started automatically." });
});

async function lifecycleSnapshot(ctx) {
  const view = await loadLifecycle(ctx.env.DB);
  const verified = await verifiedProviderIds(ctx.env.DB);
  const projects = view.projects.map((row) => ({
    ...row,
    capabilities: projectConnectionReadiness(row.id, verified),
    actions: ["start", "pause", "resume", "stop"],
    recoverable: row.stale_jobs.length > 0,
  }));
  return ctx.json({
    generated_at: view.generated_at,
    stale_after_s: view.stale_after_s,
    summary: lifecycleSummary(view),
    verified_providers: verified,
    projects,
  });
}

// Read per-project lifecycle state. No action is ever taken by a GET.
app.get("/dashboard/lifecycle", async (ctx) => {
  const denied = dashboardAuthResponse(ctx);
  if (denied) return denied;
  if (!ctx.env.DB) return ctx.json({ error: "No DB" }, 500);
  await ensureTables(ctx.env.DB);
  return lifecycleSnapshot(ctx);
});

// Set persisted operator intent for one project. This never starts, pauses or
// cancels a running workflow: it only records what the operator wants and
// blocks later dispatches while the project is paused or stopped.
app.post("/dashboard/lifecycle/:id", async (ctx) => {
  const denied = dashboardAuthResponse(ctx);
  if (denied) return denied;
  if (!ctx.env.DB) return ctx.json({ error: "No DB" }, 500);
  const project = projectById(ctx.req.param("id"));
  if (!project) return ctx.json({ error: "Unknown project" }, 404);
  let body = {};
  try { body = await ctx.req.json(); } catch (_) { body = {}; }
  const nextState = actionToState(body.action);
  if (!nextState) {
    return ctx.json({ error: "action must be one of start, pause, resume or stop" }, 400);
  }
  await ensureTables(ctx.env.DB);
  const previous = await readProjectIntent(ctx.env.DB, project.id);
  const intent = {
    state: nextState,
    changed_at: nowSec(),
    changed_by: "dashboard",
    reason: String(body.reason || "").slice(0, 300),
  };
  await kvSet(ctx.env.DB, intentKey(project.id), JSON.stringify(intent));
  await recordJob(ctx.env.DB, {
    job_id: "lifecycle:" + project.id + ":" + intent.changed_at,
    service: project.repo,
    kind: "lifecycle",
    status: nextState,
    detail: "Operator set " + project.id + " from " + previous.state + " to " + nextState +
      " (persisted; no workflow was started or cancelled)",
  });
  return ctx.json({
    ok: true,
    project: project.id,
    previous: previous.state,
    state: nextState,
    intent,
    message: "Operator intent saved. " + (nextState === "running"
      ? "New dispatches are allowed again; nothing was started automatically."
      : "New dispatches for this project are blocked until you resume or start it."),
  });
});

// Close stale rows for a project. This is the only path that may finish work a
// studio abandoned without a status update.
app.post("/dashboard/lifecycle/:id/recover", async (ctx) => {
  const denied = dashboardAuthResponse(ctx);
  if (denied) return denied;
  if (!ctx.env.DB) return ctx.json({ error: "No DB" }, 500);
  const project = projectById(ctx.req.param("id"));
  if (!project) return ctx.json({ error: "Unknown project" }, 404);
  await ensureTables(ctx.env.DB);
  const view = await loadLifecycle(ctx.env.DB);
  const stale = staleJobsFor(view, project.id);
  if (!stale.length) {
    return ctx.json({ ok: true, project: project.id, recovered: 0, message: "No stale jobs to recover." });
  }
  const active = "('dispatched','accepted','running','queued','in_progress','quality_review','awaiting_approval')";
  const detail = "Marked stale by operator: no status update for over " +
    Math.floor(STALE_AFTER_S / 3600) + " hours";
  let recovered = 0;
  for (const job of stale) {
    const jobsUpdate = await ctx.env.DB.prepare(
      "UPDATE jobs SET status='failed', detail=?, updated_at=? WHERE job_id=? AND status IN " + active
    ).bind(detail, nowSec(), job.job_id).run();
    const changes = Number((jobsUpdate.meta && jobsUpdate.meta.changes) || 0);
    recovered += changes;
    if (!changes) {
      const prodUpdate = await ctx.env.DB.prepare(
        "UPDATE productions SET status='failed', detail=?, updated_at=? WHERE job_id=? AND status IN " + active
      ).bind(detail, nowSec(), job.job_id).run();
      recovered += Number((prodUpdate.meta && prodUpdate.meta.changes) || 0);
    }
  }
  await recordJob(ctx.env.DB, {
    job_id: "lifecycle-recover:" + project.id + ":" + nowSec(),
    service: project.repo,
    kind: "lifecycle_recover",
    status: "success",
    detail: "Operator closed " + recovered + " stale job(s) for " + project.id,
  });
  return ctx.json({
    ok: true, project: project.id, recovered,
    message: "Recovered " + recovered + " stale job(s). Recovery marks them failed; it does not re-run them.",
  });
});

app.post("/dashboard/sync/flip", async (ctx) => {
  const denied = dashboardAuthResponse(ctx);
  if (denied) return denied;
  if (!ctx.env.DB) return ctx.json({ error: "No DB" }, 500);
  await ensureTables(ctx.env.DB);
  if (await globalStopEnabled(ctx.env.DB)) {
    return ctx.json({ error: "Global stop is engaged; new dispatches are blocked." }, 423);
  }
  const flipLimit = await takeLimit(ctx.env.DB, {
    key: rateLimitKey("flip-sync", ctx.req.header("cf-connecting-ip") || "operator"),
    limit: 6, windowS: 60,
  });
  if (!flipLimit.allowed) {
    return ctx.json(rateLimitBody(flipLimit, "flip sync"), 429, { "retry-after": String(flipLimit.retry_after_s) });
  }
  const flipBlocked = await dispatchBlockedByProject(ctx.env.DB, "flip-broker");
  if (flipBlocked) return ctx.json(flipBlocked, 423);
  // Read the canonical saved state through the existing OpsHub GitHub token.
  // This avoids depending on a possibly stale repo-level webhook secret and
  // never starts Apify discovery, seller contact, purchases or Telegram polling.
  try {
    const response = await fetch(
      "https://raw.githubusercontent.com/ParadisLabs/flip-broker/main/data/state.json",
      { headers: { Accept: "application/json", "User-Agent": "ParadisLabs-OpsHub" } }
    );
    if (!response.ok) return ctx.json({ error: "Could not read public Business Flip state", status: response.status }, 502);
    const state = await response.json();
    const saved = state && state.deals && typeof state.deals === "object" ? state.deals : {};
    const entries = Object.entries(saved);
    if (!entries.length) {
      return ctx.json({
        error: "Business Flip memory holds 0 saved deals, so there is nothing to import. The engine writes that memory on each run; a full reset empties it. OpsHub keeps the deals it already received.",
        deals_in_engine_memory: 0,
      }, 404);
    }

    let inserted = 0;
    for (const [dealId, deal] of entries) {
      const occurredAt = Number(deal.updated_ts || deal.opened_ts) || nowSec();
      const base = {
        deal_id: String(dealId),
        watch_id: String(deal.watch || ""),
        title: String(deal.title || dealId),
        asking: deal.asking ?? null,
        city: String(deal.city || ""),
        url: String(deal.url || ""),
      };
      const found = { ...base, event_id: "flip-" + dealId + "-found",
        type: "flip.deal_found", source: "flip-broker", occurred_at: occurredAt };
      const foundResult = await ctx.env.DB.prepare(
        "INSERT OR IGNORE INTO events (event_id, type, payload, received_at) VALUES (?,?,?,?)"
      ).bind(found.event_id, found.type, JSON.stringify(found), occurredAt).run();
      inserted += Number(foundResult.meta && foundResult.meta.changes || 0);

      const status = String(deal.status || "found").toLowerCase();
      let statusType = "";
      if (["won", "lost"].includes(status)) statusType = "flip.deal_closed";
      else if (["taken", "contacted", "posted"].includes(status)) statusType = "flip.status_changed";
      if (statusType) {
        const suffix = statusType === "flip.deal_closed" ? "closed" : "status";
        const event = { ...base, status, event_id: "flip-" + dealId + "-" + suffix + "-" + status,
          type: statusType, source: "flip-broker", occurred_at: occurredAt };
        const result = await ctx.env.DB.prepare(
          "INSERT OR IGNORE INTO events (event_id, type, payload, received_at) VALUES (?,?,?,?)"
        ).bind(event.event_id, event.type, JSON.stringify(event), occurredAt).run();
        inserted += Number(result.meta && result.meta.changes || 0);
      }
    }
    const jobId = "flip-state-sync-" + nowSec();
    await recordJob(ctx.env.DB, {
      job_id: jobId, service: "flip-broker", kind: "state_sync",
      status: "success",
      detail: "Imported " + entries.length + " saved deals from main state.json; " + inserted + " new events; marketplace discovery skipped",
    });
    return ctx.json({
      ok: true, job_id: jobId, total: entries.length, inserted,
      message: "Synced " + entries.length + " saved Business Flip deals into OpsHub. No marketplace discovery or purchases were run.",
    });
  } catch (e) {
    return ctx.json({ error: "Flip state sync failed: " + String(e).slice(0, 160) }, 500);
  }
});

app.post("/dashboard/produce", async (ctx) => {
  const denied = dashboardAuthResponse(ctx);
  if (denied) return denied;
  const produceActor = ctx.get("actor") || null;
  if (!ctx.env.DB) return ctx.json({ error: "No DB" }, 500);
  await ensureTables(ctx.env.DB);
  if (await globalStopEnabled(ctx.env.DB)) {
    return ctx.json({ error: "Global stop is engaged; new dispatches are blocked." }, 423);
  }
  const produceLimit = await takeLimit(ctx.env.DB, {
    key: rateLimitKey("produce", ctx.req.header("cf-connecting-ip") || "operator"),
    limit: 10, windowS: 60,
  });
  if (!produceLimit.allowed) {
    return ctx.json(rateLimitBody(produceLimit, "studio produce"), 429, { "retry-after": String(produceLimit.retry_after_s) });
  }
  if (produceActor && produceActor.type === "user" && !(produceActor.grants || []).some((g) => /^studio\.[a-z-]+\.trigger$/.test(g))) {
    return ctx.json({ error: "studio trigger permission is required", reason: "missing_studio_trigger_grant" }, 403);
  }
  let body = {};
  try { body = await ctx.req.json(); } catch (_) {
    return ctx.json({ error: "A JSON request is required" }, 400);
  }
  const studio = canonStudio(body.studio);
  if (!studio || !STUDIO_REPO[studio]) return ctx.json({ error: "Unknown studio" }, 400);
  if (produceActor && produceActor.type === "user" && !hasGrant(produceActor, `studio.${studio}.trigger`)) {
    return ctx.json({ error: `studio.${studio}.trigger permission is required`, reason: "missing_studio_trigger_grant" }, 403);
  }
  const token = ctx.env.HUB_GITHUB_TOKEN;
  if (!token) return ctx.json({ error: "Studio dispatch is not configured" }, 503);
  const topic = String(body.topic || "").trim().slice(0, 300);
  // A stored-episode render produces a real MP4 from a committed script. It is
  // Deep History only, and it never calls an AI writer.
  const renderStored = body.render_stored === true || String(body.render_stored || "") === "true";
  const episode = String(body.episode || "").trim().slice(0, 120);
  if (renderStored && studio !== "deep-history") {
    return ctx.json({ error: "Stored-episode rendering is only available for Deep History" }, 400);
  }
  if (renderStored && !/^ep[0-9]{3}[a-z0-9-]*$/.test(episode)) {
    return ctx.json({ error: "A stored episode slug is required (for example ep001-a-day-in-the-life-of-a-roman-legionary)" }, 400);
  }
  if (!topic && !renderStored) return ctx.json({ error: "Please provide a production topic" }, 400);
  const repo = STUDIO_REPO[studio];
  const target = Object.values(DISPATCH_TARGETS).find((item) => item.repo === repo);
  if (!target) return ctx.json({ error: "Studio dispatch target is unavailable" }, 503);
  const project = projectForRepo(repo);
  const projectIntent = await readProjectIntent(ctx.env.DB, project && project.id);
  const projectBlocked = intentBlock(projectIntent);
  if (projectBlocked) {
    return ctx.json({ error: projectBlocked, project: project && project.id, state: projectIntent.state }, 423);
  }
  // Report the studio's unverified provider requirements with the dispatch, so
  // a queued run is never mistaken for a fully capable one.
  const capabilities = await projectCapabilities(ctx.env.DB, repo);
  const warnings = capabilityWarnings(capabilities);
  const cutoff = nowSec() - 600;
  const active = await ctx.env.DB.prepare(
    "SELECT job_id FROM productions WHERE studio = ? AND status IN ('dispatched','accepted','running','quality_review','awaiting_approval') AND created_at >= ? ORDER BY created_at DESC LIMIT 1"
  ).bind(studio, cutoff).first();
  if (active) return ctx.json({ ok: true, deduplicated: true, job_id: active.job_id,
    message: "A recent studio run is already active." }, 200);

  const jobId = studio + "-" + nowSec() + "-" + Math.random().toString(36).slice(2, 8);
  await createProduction(ctx.env.DB, {
    job_id: jobId, studio, topic, status: "dispatched", stage: "research",
    detail: (renderStored
      ? "Stored episode render requested from OpsHub dashboard: " + episode
      : "Synthetic render test requested from OpsHub dashboard") +
      (warnings.length ? " (" + warnings.join("; ") + ")" : ""),
    qa: renderStored
      ? { synthetic: false, publishable: false, approval_required: true, render_stored: true, episode }
      : { synthetic: true, publishable: false, approval_required: true },
  });
  // Organization metadata: who triggered the job and which operators are
  // assigned. A secondary operator is always assigned to their own trigger;
  // the owner may assign selected active users.
  let assignedUsers = [];
  if (produceActor && produceActor.type === "user") {
    assignedUsers = [{ id: produceActor.id, username: produceActor.username }];
  } else if (Array.isArray(body.user_ids) || Array.isArray(body.usernames) || Array.isArray(body.assignees)) {
    const refs = Array.isArray(body.user_ids) ? body.user_ids : Array.isArray(body.usernames) ? body.usernames : body.assignees;
    for (const ref of refs) {
      const u = await ctx.env.DB.prepare("SELECT id, username FROM users WHERE (id = ? OR username = ? COLLATE NOCASE) AND status = 'active' AND role = 'user'").bind(String(ref || ""), String(ref || "")).first();
      if (u && !assignedUsers.some((x) => x.id === u.id)) assignedUsers.push({ id: u.id, username: u.username });
    }
  }
  await registerStudioJob(ctx.env.DB, {
    job_id: jobId, studio, title: topic || episode || jobId, topic,
    repo, status: "dispatched",
    triggered_by_user_id: produceActor ? produceActor.id : "owner",
    triggered_by_username: produceActor ? produceActor.username : "owner",
    assigned_users: assignedUsers.map((u) => u.id),
  });
  await recordActivity(ctx.env.DB, produceActor || { id: "owner", username: "owner" }, "studio.production_triggered", "production", jobId, {
    studio, title: topic || episode || jobId, render_stored: renderStored, assigned_users: assignedUsers.map((u) => u.username),
  });
  await notifyUser(ctx.env.DB, "owner", {
    kind: "info", title: `Studio production triggered: ${studio}`,
    body: `Job ${jobId} by @${produceActor ? produceActor.username : "owner"}`, refType: "production", refId: jobId,
  });
  for (const u of assignedUsers) {
    await notifyUser(ctx.env.DB, u.id, {
      kind: "info", title: `Studio job assigned: ${studio}`,
      body: `Job ${jobId} (${topic || episode || "production"})`, refType: "production", refId: jobId,
    });
  }
  const eventType = renderStored ? "opshub.render_stored"
    : (studio === "deep-history" ? "opshub.synthetic_smoke" : "opshub.synthetic_test");
  // Order matters: the first nine keys stay top-level, everything else is
  // nested under `meta` to stay inside GitHub's ten-property limit. The studio
  // gate reads client_payload.synthetic, so it must stay at the top level.
  const payload = renderStored ? {
    schema_version: "1.0", event: eventType, job_id: jobId, studio, topic,
    episode, synthetic: false, approval_required: true, publishing_enabled: false,
    meta: { requested_by: "dashboard", language: "en", format: "documentary",
            production_mode: "stored_render" },
  } : {
    schema_version: "1.0", event: eventType, job_id: jobId, studio, topic,
    synthetic: true, approval_required: true, publishing_enabled: false,
    requested_by: "dashboard",
    language: target.language || "en", format: "short", production_mode: "test",
  };
  const result = await dispatchGitHubDetailed(token, repo, eventType, payload);
  await recordJob(ctx.env.DB, {
    job_id: "dispatch:" + jobId, service: repo,
    kind: "repository_dispatch", status: result.ok ? "dispatched" : "dispatch_failed",
    detail: result.ok
      ? (renderStored
        ? "Stored episode render dispatched: " + episode
        : "Synthetic video test dispatched; no AI provider calls or public publishing")
      : "Studio dispatch failed: " + String(result.error || result.status).slice(0, 120),
  });
  if (!result.ok) {
    await updateProduction(ctx.env.DB, jobId, {
      status: "failed", detail: "GitHub dispatch failed: " + String(result.error || result.status).slice(0, 160),
    });
    return ctx.json({ error: "Studio dispatch failed", detail: result.error || result.status }, 502);
  }
  return ctx.json({
    ok: true, job_id: jobId, repo, workflow_event: eventType,
    capabilities: capabilities || null,
    warnings,
    message: (renderStored
      ? "Stored episode render queued. The MP4 and SRT will be attached to its GitHub Actions run; nothing is published."
      : "Synthetic render queued. The finished MP4 will be attached to its GitHub Actions run; it will not be published.") +
      (warnings.length ? " Unverified providers: " + warnings.join("; ") + "." : ""),
  }, 202);
});

// ---------------- scheduler ----------------
// Schedules live in D1 and are claimed only by the signed cron sweep or an
// explicit operator action. The dashboard never starts work because it loaded.
// Only actions that are actually implemented can be scheduled: a scheduled run
// can never claim to publish, trade or purchase.
const SCHEDULE_PROJECTS = {
  trendscope: { label: "TrendScope · English", repo: "trendscope-studio", actions: ["studio_production"] },
  "true-crime": { label: "True Crime · Turkish", repo: "turkish-true-crime-studio", actions: ["studio_production"] },
  "deep-history": { label: "Deep History · English", repo: "deep-history-studio", actions: ["studio_production"] },
  icc: { label: "ICC research (shadow/paper only)", repo: "icc-engine", actions: ["icc_run"] },
  flip: { label: "Business Flip (discovery only)", repo: "flip-broker", actions: ["project_dispatch"] },
};

async function scheduledBlockedReason(env, schedule) {
  if (!env.DB) return "No DB is bound";
  if (await globalStopEnabled(env.DB)) {
    return "Global stop is engaged; scheduled dispatches are blocked until an operator resumes manual controls.";
  }
  const spec = SCHEDULE_PROJECTS[schedule.project];
  if (!spec) return "Unknown project";
  const block = await dispatchBlockedByProject(env.DB, spec.repo);
  return block ? block.error : null;
}

async function executeSchedule(env, schedule) {
  const spec = SCHEDULE_PROJECTS[schedule.project];
  if (!spec) return { ok: false, detail: "Unknown project" };
  const token = env.HUB_GITHUB_TOKEN;
  if (!token) return { ok: false, detail: "HUB_GITHUB_TOKEN is not configured; nothing was dispatched" };

  if (schedule.action === "studio_production") {
    const studio = canonStudio(schedule.project);
    const repo = STUDIO_REPO[studio];
    if (!repo) return { ok: false, detail: "Studio dispatch target is unavailable" };
    if (schedule.payload.intent !== "test_render") {
      // Generation/publishing intents are deliberately not schedulable yet: the
      // studios only expose a verified synthetic render path.
      return { ok: false, detail: "Only the verified synthetic test render can be scheduled; intent " + String(schedule.payload.intent || "unknown") + " is not enabled" };
    }
    const topic = String(schedule.payload.topic || "").trim().slice(0, 300);
    if (!topic) return { ok: false, detail: "The schedule has no production topic" };
    const target = Object.values(DISPATCH_TARGETS).find((item) => item.repo === repo);
    if (!target) return { ok: false, detail: "Studio dispatch target is unavailable" };
    const jobId = studio + "-" + nowSec() + "-" + Math.random().toString(36).slice(2, 8);
    await createProduction(env.DB, {
      job_id: jobId, studio, topic, status: "dispatched", stage: "research",
      detail: "Scheduled synthetic render from OpsHub (schedule " + schedule.id + ")",
      qa: { synthetic: true, publishable: false, approval_required: true },
    });
    const eventType = studio === "deep-history" ? "opshub.synthetic_smoke" : "opshub.synthetic_test";
    const result = await dispatchGitHubDetailed(token, repo, eventType, {
      schema_version: "1.0", event: eventType, job_id: jobId, studio, topic,
      synthetic: true, approval_required: true, publishing_enabled: false,
      schedule_id: schedule.id,
      language: target.language || "en", format: "short", requested_by: "scheduler",
      production_mode: "test",
    });
    await recordJob(env.DB, {
      job_id: "dispatch:" + jobId, service: repo, kind: "repository_dispatch",
      status: result.ok ? "dispatched" : "dispatch_failed",
      detail: result.ok
        ? "Scheduled synthetic render dispatched; no publishing"
        : "Scheduled dispatch failed: " + String(result.error || result.status).slice(0, 120),
    });
    if (!result.ok) {
      await updateProduction(env.DB, jobId, {
        status: "failed", detail: "GitHub dispatch failed: " + String(result.error || result.status).slice(0, 160),
      });
      return { ok: false, job_id: jobId, detail: "GitHub dispatch failed: " + String(result.error || result.status) };
    }
    return { ok: true, job_id: jobId, detail: "Synthetic render dispatched; the output is not publishable." };
  }

  if (schedule.action === "icc_run") {
    const result = await dispatchGitHubDetailed(token, "icc-engine", "icc.run", {
      reason: "scheduled shadow scan", schedule_id: schedule.id,
    });
    await recordJob(env.DB, {
      job_id: "dispatch:icc:" + schedule.id + ":" + nowSec(), service: "icc-engine",
      kind: "repository_dispatch", status: result.ok ? "dispatched" : "dispatch_failed",
      detail: result.ok ? "Scheduled ICC shadow scan dispatched" : "Scheduled ICC dispatch failed: " + String(result.error || result.status).slice(0, 120),
    });
    return result.ok
      ? { ok: true, detail: "ICC shadow scan dispatched (read-only research)." }
      : { ok: false, detail: "ICC dispatch failed: " + String(result.error || result.status) };
  }

  if (schedule.action === "project_dispatch" && schedule.project === "flip") {
    const result = await dispatchGitHubDetailed(token, "flip-broker", "opshub.flip", {
      reason: "scheduled discovery", schedule_id: schedule.id, discovery_only: true,
    });
    await recordJob(env.DB, {
      job_id: "dispatch:flip:" + schedule.id + ":" + nowSec(), service: "flip-broker",
      kind: "repository_dispatch", status: result.ok ? "dispatched" : "dispatch_failed",
      detail: result.ok ? "Scheduled Flip discovery dispatched" : "Scheduled Flip dispatch failed: " + String(result.error || result.status).slice(0, 120),
    });
    return result.ok
      ? { ok: true, detail: "Business Flip discovery dispatched; no purchase or seller contact." }
      : { ok: false, detail: "Flip dispatch failed: " + String(result.error || result.status) };
  }

  return { ok: false, detail: "Unsupported scheduled action" };
}

app.get("/dashboard/schedules", async (ctx) => {
  const denied = dashboardAuthResponse(ctx);
  if (denied) return denied;
  if (!ctx.env.DB) return ctx.json({ error: "No DB" }, 500);
  try {
    await ensureTables(ctx.env.DB);
    const data = await listSchedules(ctx.env.DB);
    return ctx.json({
      ...data,
      default_timezone: SCHEDULE_TZ_DEFAULT,
      projects: Object.entries(SCHEDULE_PROJECTS).map(([id, spec]) => ({ id, ...spec })),
      safeguards: {
        global_stop: await globalStopEnabled(ctx.env.DB),
        publishing: false,
        live_trading: false,
        purchases: false,
      },
    }, 200, { "cache-control": "no-store" });
  } catch (e) {
    console.error("Schedule listing failed:", e);
    return ctx.json({ error: "Schedule store unavailable" }, 500);
  }
});

app.post("/dashboard/schedules", async (ctx) => {
  const denied = dashboardAuthResponse(ctx);
  if (denied) return denied;
  if (!sameOriginRequest(ctx)) return ctx.json({ error: "cross-origin request refused" }, 403);
  if (!ctx.env.DB) return ctx.json({ error: "No DB" }, 500);
  let body = {};
  try { body = await ctx.req.json(); } catch (_) {
    return ctx.json({ error: "A JSON request is required" }, 400);
  }
  const checked = validateSchedule(body, SCHEDULE_PROJECTS);
  if (!checked.ok) return ctx.json({ error: checked.error }, 400);
  try {
    await ensureTables(ctx.env.DB);
    if (await globalStopEnabled(ctx.env.DB)) {
      return ctx.json({ error: "Global stop is engaged; creating a schedule would be misleading until dispatches resume." }, 423);
    }
    const schedule = await createSchedule(ctx.env.DB, checked.value, nowSec(), "dashboard");
    return ctx.json({ ok: true, schedule }, 201);
  } catch (e) {
    console.error("Schedule creation failed:", e);
    return ctx.json({ error: "Could not save the schedule" }, 500);
  }
});

app.post("/dashboard/schedules/:id", async (ctx) => {
  const denied = dashboardAuthResponse(ctx);
  if (denied) return denied;
  if (!sameOriginRequest(ctx)) return ctx.json({ error: "cross-origin request refused" }, 403);
  if (!ctx.env.DB) return ctx.json({ error: "No DB" }, 500);
  let body = {};
  try { body = await ctx.req.json(); } catch (_) { body = {}; }
  const op = String(body.op || "").trim();
  const id = ctx.req.param("id");
  await ensureTables(ctx.env.DB);
  if (op === "delete") {
    const out = await deleteSchedule(ctx.env.DB, id);
    return ctx.json(out, out.status || 200);
  }
  const out = await updateSchedule(ctx.env.DB, id, { op });
  return ctx.json(out, out.status || 200);
});

app.post("/dashboard/schedules/:id/run", async (ctx) => {
  const denied = dashboardAuthResponse(ctx);
  if (denied) return denied;
  if (!sameOriginRequest(ctx)) return ctx.json({ error: "cross-origin request refused" }, 403);
  if (!ctx.env.DB) return ctx.json({ error: "No DB" }, 500);
  await ensureTables(ctx.env.DB);
  const out = await runNow(ctx.env.DB, ctx.req.param("id"), {
    blocked: (schedule) => scheduledBlockedReason(ctx.env, schedule),
    execute: (schedule) => executeSchedule(ctx.env, schedule),
  }, nowSec());
  return ctx.json(out, out.status || 200);
});

app.get("/health", async (ctx) => {
  const denied = requireOperator(ctx);
  if (denied) return denied;
  if (!ctx.env.DB) return ctx.json({ error: "No DB" }, 500);
  try {
    await ensureTables(ctx.env.DB);
    const settings = await getSettings(ctx.env.DB);
    const statuses = (await repoStatuses(ctx)) || [];
    const wh = await webhookHealth(ctx);
    const fails = await ctx.env.DB
      .prepare("SELECT service, detail, url, updated_at FROM jobs WHERE status = 'failed' ORDER BY updated_at DESC LIMIT 10")
      .all();
    const acks = await ctx.env.DB.prepare("SELECT COUNT(*) AS n FROM tgacks").first();
    const jobs = await ctx.env.DB.prepare("SELECT COUNT(*) AS n FROM jobs").first();
    return ctx.json({
      ok: true,
      version: VERSION,
      cron_auth_configured: !!String(ctx.env.HUB_CRON_SECRET || "").trim(),
      time: localParts(new Date(), settings.tz),
      services: statuses,
      failures: fails.results || [],
      telegram: wh
        ? { url: wh.url || "", pending: wh.pending_update_count ?? 0, last_error: wh.last_error_message || null }
        : null,
      ledger: { jobs: jobs ? jobs.n : 0, pending_acks: acks ? acks.n : 0 },
    });
  } catch (e) {
    return ctx.json({ ok: false, error: String(e).slice(0, 200) }, 500);
  }
});

// Failure triage hook: ?dry_run=1 diagnoses and returns reports WITHOUT
// messaging Telegram — used to verify triage before enabling alerts.
app.post("/failure-watch", async (ctx) => {
  const denied = requireOperator(ctx);
  if (denied) return denied;
  if (!ctx.env.DB) return ctx.json({ error: "No DB" }, 500);
  try {
    await ensureTables(ctx.env.DB);
    // Sending an alert is privileged: without the shared secret this endpoint
    // only diagnoses (dry run), so an unauthenticated caller cannot spam you.
    const provided = ctx.req.query("token") || ctx.req.header("x-ops-token") || "";
    const authorized = !!ctx.env.HUB_WEBHOOK_SECRET && provided === ctx.env.HUB_WEBHOOK_SECRET;
    const r = await failureWatch(ctx, {
      dryRun: ctx.req.query("dry_run") === "1" || !authorized,
      sinceHours: Number(ctx.req.query("since_hours") || 26),
    });
    return ctx.json({ ...r, authorized });
  } catch (e) {
    return ctx.json({ error: String(e).slice(0, 200) }, 500);
  }
});

app.get("/repos", async (ctx) => ctx.json({ repos: REPOS }));

app.get("/status", async (ctx) => {
  const denied = requireOperator(ctx);
  if (denied) return denied;
  const settings = ctx.env.DB ? await getSettings(ctx.env.DB) : { ...DEFAULT_SETTINGS };
  const p = localParts(new Date(), settings.tz);
  return ctx.json({
    status: "ok", version: VERSION, mode: "Telegram-first",
    place: settings.place, tz: settings.tz, local_time: p.hhmm,
  });
});

app.get("/report", async (ctx) => {
  const denied = requireOperator(ctx);
  if (denied) return denied;
  const settings = ctx.env.DB ? await getSettings(ctx.env.DB) : { ...DEFAULT_SETTINGS };
  const text = await buildReport(ctx, ctx.req.query("chat_id") || "0", "daily", settings);
  return ctx.text(text);
});

// Scheduled sender: Convex cron POSTs here every 5 min (via sweepPing).
// Windows + per-day dedup bound it to at most 2 messages/day.
app.post("/report-tick", async (ctx) => {
  const raw = await ctx.req.text();
  const denied = await requireCronSignature(ctx, raw);
  if (denied) return denied;
  if (!ctx.env.DB) return ctx.json({ error: "No DB" }, 500);
  try {
    await ensureTables(ctx.env.DB);
    const ownerRow = await kvGet(ctx.env.DB, "report_owner");
    const owner = ownerRow ? JSON.parse(ownerRow).chat : null;
    if (!owner) return ctx.json({ status: "ok", skipped: "no owner registered" });
    const settings = await getSettings(ctx.env.DB);
    const local = localParts(new Date(), settings.tz);
    const force = ctx.req.query("force");
    let mode = null;
    if (local.hour >= 7 && local.hour <= 9) mode = "morning";
    else if (local.hour >= 21) mode = "evening";
    if (!mode && !force) {
      return ctx.json({ status: "ok", skipped: "outside report windows", local: local.hhmm, tz: settings.tz });
    }
    if (!mode) mode = "daily";
    const key = `report:${mode}:${local.date}`;
    if (!force) {
      const done = await kvGet(ctx.env.DB, key);
      if (done) return ctx.json({ status: "ok", skipped: "already sent", local: local.hhmm });
    }
    const text = await buildReport(ctx, owner, mode, settings);
    const sent = await sendTelegram(ctx.env.TELEGRAM_BOT_TOKEN, owner, text);
    if (sent && !force) await kvSet(ctx.env.DB, key, { sentAt: Date.now() });
    return ctx.json({ status: "ok", sent: sent ? mode : "telegram failed", local: local.hhmm });
  } catch (e) {
    return ctx.json({ error: String(e).slice(0, 200) }, 500);
  }
});

app.post("/reminders", async (ctx) => {
  const denied = requireOperator(ctx);
  if (denied) return denied;
  if (!ctx.env.DB) return ctx.json({ error: "No DB" }, 500);
  try {
    await ensureTables(ctx.env.DB);
    const body = await ctx.req.json();
    const chatId = body.chat_id || body.chatId;
    if (!chatId) return ctx.json({ error: "chat_id required" }, 400);
    const rows = await listReminders(ctx.env.DB, chatId);
    return ctx.json({ reminders: rows });
  } catch (e) {
    return ctx.json({ error: String(e).slice(0, 200) }, 500);
  }
});

// First-set is open (registers the report owner); changing needs the secret.
app.post("/set-owner", async (ctx) => {
  const denied = requireOperator(ctx);
  if (denied) return denied;
  if (!ctx.env.DB) return ctx.json({ error: "No DB" }, 500);
  try {
    const body = await ctx.req.json();
    if (!body.chat_id) return ctx.json({ error: "chat_id required" }, 400);
    await ensureTables(ctx.env.DB);
    await kvSet(ctx.env.DB, "report_owner", { chat: String(body.chat_id), setAt: Date.now() });
    return ctx.json({ status: "ok", owner: String(body.chat_id) });
  } catch (e) {
    return ctx.json({ error: String(e).slice(0, 200) }, 500);
  }
});

// Private read endpoints use the same operator authentication as the dashboard.
app.get("/reminders", async (ctx) => {
  const denied = requireOperator(ctx);
  if (denied) return denied;
  if (!ctx.env.DB) return ctx.json({ error: "No DB" }, 500);
  try {
    await ensureTables(ctx.env.DB);
    const chatId = ctx.req.query("chat_id") || "0";
    return ctx.json({ reminders: await listReminders(ctx.env.DB, chatId) });
  } catch (e) {
    return ctx.json({ error: String(e).slice(0, 200) }, 500);
  }
});

app.get("/settings", async (ctx) => {
  const denied = requireOperator(ctx);
  if (denied) return denied;
  if (!ctx.env.DB) return ctx.json({ error: "No DB" }, 500);
  const s = await getSettings(ctx.env.DB);
  const p = localParts(new Date(), s.tz);
  return ctx.json({ settings: s, local_time: p.hhmm });
});

// ---------------- debug/admin ----------------
app.post("/debug-dispatch", async (ctx) => {
  const denied = requireOperator(ctx);
  if (denied) return denied;
  try {
    if (ctx.env.DB) {
      await ensureTables(ctx.env.DB);
      if (await globalStopEnabled(ctx.env.DB)) {
        return ctx.json({ error: "Global stop is engaged; new dispatches are blocked." }, 423);
      }
    }
    const body = await ctx.req.json();
    const repo = body.repo || "trendscope-studio";
    const token = ctx.env.HUB_GITHUB_TOKEN;
    if (!token) return ctx.json({ error: "HUB_GITHUB_TOKEN not set" }, 500);
    const success = await dispatchGitHub(token, repo, "opshub.produce", body.client_payload);
    return ctx.json({ success });
  } catch (e) {
    return ctx.json({ error: e.message }, 500);
  }
});

app.get("/init-db", async (ctx) => {
  const denied = requireOperator(ctx);
  if (denied) return denied;
  if (!ctx.env.DB) return ctx.json({ error: "No DB" }, 500);
  try {
    await ensureTables(ctx.env.DB);
    return ctx.json({ status: "ok" });
  } catch (e) {
    return ctx.json({ error: e.message }, 500);
  }
});

app.post("/debug-ai", async (ctx) => {
  const denied = requireOperator(ctx);
  if (denied) return denied;
  try {
    const body = await ctx.req.json();
    const groqKey = ctx.env.GROQ_API_KEY;
    if (!groqKey) return ctx.json({ error: "GROQ_API_KEY not set" }, 500);
    const reply = await callGroq(groqKey, [
      { role: "system", content: body.system || "You are OpsHub. Reply concisely." },
      { role: "user", content: body.text || "Say hello" },
    ]);
    return ctx.json({ reply });
  } catch (e) {
    return ctx.json({ error: e.message }, 500);
  }
});

registerProductionRoutes(app, {
  ensureTables,
  recordJob,
  verifySignature,
  dispatchGitHub,
  projectBlock: dispatchBlockedByProject,
  globalStop: globalStopEnabled,
  HTTP_UNAVAILABLE,
  checkSignedWrite,
  takeLimit,
  rateLimitKey,
  rateLimitBody,
  projectCapabilities,
  capabilityWarnings,
  onProductionUpdated: (env, job) => onProductionUpdated(env, job),
});

// Signed R2 object storage (upload / read / list / delete).
registerFileRoutes(app, {
  verifySignature,
  HTTP_UNAVAILABLE,
  onStored: (ctx, key, meta) => onArtifactStored(ctx.env, key, meta),
});

// Organization operations: Decision Desk, shared deliverables, team queue.
registerOrgRoutes(app, { dispatchGitHubDetailed, recordJob });

// Owner-only organization pages.
for (const [pagePath, renderPage] of [
  ["/dashboard/decision-desk", () => decisionDeskPage(VERSION)],
  ["/dashboard/team-operations", () => teamOperationsPage(VERSION)],
]) {
  app.get(pagePath, async (ctx) => {
    const actor = ctx.get("actor");
    if (!actor || actor.type !== "owner") return ctx.json({ error: "owner access is required for this page" }, 403);
    const page = renderPage();
    return new Response(page, {
      headers: {
        "content-type": "text/html; charset=utf-8",
        "cache-control": "no-store",
        "x-content-type-options": "nosniff",
        "referrer-policy": "no-referrer",
        "content-security-policy": "default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; connect-src 'self'; img-src 'self' data:; font-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'",
        "permissions-policy": "camera=(), microphone=(), geolocation=()",
      },
    });
  });
}

// Multi-user dashboard access: secondary sign-in and owner-only user management.
registerUserRoutes(app, {
  takeLimit,
  rateLimitKey,
  buildSnapshot: buildDashboardSnapshot,
  userDashboardPage: () => userDashboardPage(VERSION),
  scopedEnginePage: (view) => scopedEnginePage(view, VERSION),
});

// Manual, admin-only retention. Dry-run by default; approved jobs are preserved.
app.post("/retention/run", async (ctx) => {
  const denied = requireOperator(ctx);
  if (denied) return denied;
  if (!ctx.env.FILES) return ctx.json({ error: "FILES binding not configured" }, 503);
  let body = {};
  try { body = await ctx.req.json(); } catch (e) { body = {}; }
  const days = Math.max(1, Number(body.days || ctx.env.RETENTION_DAYS || 90));
  const dryRun = body.dry_run !== false;
  const cutoff = Date.now() - days * 86400000;
  const approved = new Set();
  if (ctx.env.DB) {
    try {
      await ensureTables(ctx.env.DB);
      const rows = await ctx.env.DB.prepare("SELECT job_id FROM productions WHERE status = 'approved'").all();
      for (const row of rows.results || []) approved.add(String(row.job_id));
    } catch (e) { /* approval lookup is best-effort; dry-run still safe */ }
  }
  let cursor;
  let scanned = 0, deleted = 0, kept = 0;
  try {
    do {
      const page = await ctx.env.FILES.list({ prefix: "jobs/", cursor, limit: 1000 });
      for (const obj of page.objects || []) {
        scanned += 1;
        const jobId = String(obj.key).split("/")[1] || "";
        const uploaded = obj.uploaded ? new Date(obj.uploaded).getTime() : 0;
        const expired = uploaded > 0 && uploaded < cutoff;
        if (!expired || approved.has(jobId)) { kept += 1; continue; }
        if (!dryRun) await ctx.env.FILES.delete(obj.key);
        deleted += 1;
      }
      cursor = page.truncated ? page.cursor : undefined;
    } while (cursor);
    return ctx.json({ dry_run: dryRun, days, scanned, deleted, kept, approved_preserved: approved.size });
  } catch (e) {
    return ctx.json({ error: "retention failed: " + String(e).slice(0, 160) }, 500);
  }
});

// Cloudflare Cron Trigger (every five minutes): operator schedules are claimed
// here as well as by the signed /sweep ping, so the scheduler never depends on
// an external cron service being deployed. The same stop/intent guards apply.
app.scheduled = async (controller, env) => {
  if (!env || !env.DB) return;
  try {
    await ensureTables(env.DB);
    const out = await runDue(env.DB, nowSec(), {
      blocked: (schedule) => scheduledBlockedReason(env, schedule),
      execute: (schedule) => executeSchedule(env, schedule),
    });
    if (out.due) console.log("Scheduled occurrences claimed:", JSON.stringify(out));
  } catch (e) {
    console.error("scheduled trigger failed:", e);
  }
};

/* ------------------------------------------------------------------ *
 * Social Account Centre
 *
 * Per-studio YouTube and TikTok account slots. A pasted channel URL only
 * creates an `awaiting_authorization` slot: the account is never reported as
 * connected until the platform's own OAuth page returns a token and the
 * platform API confirms the identity. Metrics are read with that token, and a
 * metric the granted scopes cannot provide reads "Unavailable" instead of a
 * fabricated number.
 *
 * Authorisation is the same HTTP Basic operator gate the rest of the dashboard
 * control plane uses, so the browser never has to paste an ops secret into a
 * page. `/social/callback` is the one unauthenticated route: it is the URL the
 * provider redirects the owner's browser to, and it is protected by a signed,
 * single-use OAuth state row in D1.
 * ------------------------------------------------------------------ */
async function socialBody(ctx) {
  try {
    return await ctx.req.json();
  } catch (e) {
    return {};
  }
}

function socialDenied(ctx) {
  const denied = dashboardAuthResponse(ctx);
  if (denied) return denied;
  if (!sameOriginRequest(ctx)) return ctx.json({ error: "cross-origin request refused" }, 403);
  return null;
}

app.get("/social/accounts", async (ctx) => {
  const denied = socialDenied(ctx);
  if (denied) return denied;
  if (!ctx.env.DB) return ctx.json({ error: "No DB" }, 500);
  try {
    await ensureSocialTables(ctx.env.DB);
    return ctx.json(await listSocialAccounts(ctx.env.DB, ctx.env));
  } catch (e) {
    return ctx.json({ error: "failed to list social accounts" }, 500);
  }
});

app.post("/social/accounts/add", async (ctx) => {
  const denied = socialDenied(ctx);
  if (denied) return denied;
  if (!ctx.env.DB) return ctx.json({ error: "No DB" }, 500);
  const body = await socialBody(ctx);
  try {
    await ensureSocialTables(ctx.env.DB);
    const result = await addAccountSlot(ctx.env.DB, {
      studio: String(body.studio || ""),
      platform: String(body.platform || ""),
      identifier: String(body.identifier || ""),
      label: body.label ? String(body.label) : null,
    });
    let public_verification = null;
    if (result.ok && result.account && result.account.platform === "youtube") {
      try { public_verification = await verifyPublicChannel(ctx.env.DB, result.account.id); }
      catch (e) { public_verification = { ok: false, error: String(e && e.message ? e.message : e).slice(0, 120) }; }
    }
    return ctx.json({ ...result, public_verification }, result.ok ? 200 : 400);
  } catch (e) {
    return ctx.json({ error: "failed to add account slot" }, 500);
  }
});

app.post("/social/authorize", async (ctx) => {
  const denied = socialDenied(ctx);
  if (denied) return denied;
  if (!ctx.env.DB) return ctx.json({ error: "No DB" }, 500);
  const body = await socialBody(ctx);
  try {
    await ensureSocialTables(ctx.env.DB);
    const result = await buildAuthorizeUrl(ctx.env, ctx.env.DB, {
      platform: String(body.platform || ""),
      studio: String(body.studio || ""),
    });
    return ctx.json(result, result.ok ? 200 : 503);
  } catch (e) {
    return ctx.json({ error: "failed to start authorization" }, 500);
  }
});

// Which account a studio would publish with, resolved from the live grants. The
// upload itself stays unimplemented on purpose (see docs/SOCIAL_ACCOUNTS.md).
app.get("/social/publishing-target", async (ctx) => {
  const denied = socialDenied(ctx);
  if (denied) return denied;
  if (!ctx.env.DB) return ctx.json({ error: "No DB" }, 500);
  try {
    await ensureSocialTables(ctx.env.DB);
    const result = await resolvePublishingTarget(ctx.env.DB, ctx.env, {
      studio: String(ctx.req.query("studio") || ""),
      platform: String(ctx.req.query("platform") || ""),
    });
    if (!result.ok) return ctx.json(result, 409);
    return ctx.json({
      ok: true,
      studio: result.account.studio,
      platform: result.account.platform,
      account_id: result.account.account_id,
      display_name: result.account.display_name,
      handle: result.account.handle,
      required_scope: result.required_scope,
    });
  } catch (e) {
    return ctx.json({ error: "failed to resolve publishing target" }, 500);
  }
});

// Provider redirect target. Unauthenticated by necessity; the state value is
// HMAC-signed and registered in D1, so it expires and can be used once only.
app.get("/social/callback", async (ctx) => {
  if (!ctx.env.DB) return ctx.text("No DB", 500);
  const platform = String(ctx.req.query("platform") || "");
  const code = String(ctx.req.query("code") || "");
  const state = String(ctx.req.query("state") || "");
  const providerError = String(ctx.req.query("error") || "");
  const back = (msg) =>
    new Response(null, {
      status: 302,
      headers: { location: "/dashboard?social=" + encodeURIComponent(msg) + "#social", "cache-control": "no-store" },
    });
  if (providerError) return back("authorization_refused");
  if (!platform || !code || !state) return back("authorization_incomplete");
  try {
    await ensureSocialTables(ctx.env.DB);
    const result = await completeAuthorization(ctx.env, ctx.env.DB, { platform, code, state });
    if (!result.ok) return back(result.error || "authorization_failed");
    return back("connected");
  } catch (e) {
    return back("authorization_failed");
  }
});

app.post("/social/sync", async (ctx) => {
  const denied = socialDenied(ctx);
  if (denied) return denied;
  if (!ctx.env.DB) return ctx.json({ error: "No DB" }, 500);
  const body = await socialBody(ctx);
  const accountId = String(body.account_id || "").trim();
  if (!accountId) return ctx.json({ error: "account_id required" }, 400);
  try {
    await ensureSocialTables(ctx.env.DB);
    const result = await syncAccount(ctx.env.DB, ctx.env, accountId);
    return ctx.json(result, result.ok ? 200 : 502);
  } catch (e) {
    return ctx.json({ error: "failed to synchronise account" }, 500);
  }
});

// Verify a YouTube channel from its public page and RSS feed (no password and
// no OAuth needed). Uploads and private analytics still need Google OAuth.
app.post("/social/verify-public", async (ctx) => {
  const denied = socialDenied(ctx);
  if (denied) return denied;
  if (!ctx.env.DB) return ctx.json({ error: "No DB" }, 500);
  const body = await socialBody(ctx);
  const accountId = String(body.account_id || "").trim();
  if (!accountId) return ctx.json({ error: "account_id required" }, 400);
  try {
    await ensureSocialTables(ctx.env.DB);
    const result = await verifyPublicChannel(ctx.env.DB, accountId);
    return ctx.json(result, result.ok ? 200 : 502);
  } catch (e) {
    return ctx.json({ error: "public channel verification failed" }, 500);
  }
});

// Stored YouTube/TikTok performance for studio research: top and low videos by
// views, from real snapshots only.
app.get("/social/performance", async (ctx) => {
  const denied = socialDenied(ctx);
  if (denied) return denied;
  if (!ctx.env.DB) return ctx.json({ error: "No DB" }, 500);
  try {
    await ensureSocialTables(ctx.env.DB);
    const result = await channelPerformance(ctx.env.DB, { studio: String(ctx.req.query("studio") || "") });
    return ctx.json(result, 200, { "cache-control": "no-store" });
  } catch (e) {
    return ctx.json({ error: "failed to read channel performance" }, 500);
  }
});

app.post("/social/primary", async (ctx) => {
  const denied = socialDenied(ctx);
  if (denied) return denied;
  if (!ctx.env.DB) return ctx.json({ error: "No DB" }, 500);
  const body = await socialBody(ctx);
  const accountId = String(body.account_id || "").trim();
  if (!accountId) return ctx.json({ error: "account_id required" }, 400);
  try {
    await ensureSocialTables(ctx.env.DB);
    const result = await setPrimarySocialAccount(ctx.env.DB, accountId);
    return ctx.json(result, result.ok ? 200 : 409);
  } catch (e) {
    return ctx.json({ error: "failed to set primary account" }, 500);
  }
});

app.post("/social/assign", async (ctx) => {
  const denied = socialDenied(ctx);
  if (denied) return denied;
  if (!ctx.env.DB) return ctx.json({ error: "No DB" }, 500);
  const body = await socialBody(ctx);
  const accountId = String(body.account_id || "").trim();
  if (!accountId) return ctx.json({ error: "account_id required" }, 400);
  try {
    await ensureSocialTables(ctx.env.DB);
    const result = await assignSocialStudio(ctx.env.DB, accountId, String(body.studio || ""));
    return ctx.json(result, result.ok ? 200 : 400);
  } catch (e) {
    return ctx.json({ error: "failed to reassign account" }, 500);
  }
});

app.post("/social/disconnect", async (ctx) => {
  const denied = socialDenied(ctx);
  if (denied) return denied;
  if (!ctx.env.DB) return ctx.json({ error: "No DB" }, 500);
  const body = await socialBody(ctx);
  const accountId = String(body.account_id || "").trim();
  if (!accountId) return ctx.json({ error: "account_id required" }, 400);
  try {
    await ensureSocialTables(ctx.env.DB);
    const result = await disconnectSocialAccount(ctx.env.DB, ctx.env, accountId, { revoke: body.revoke !== false });
    return ctx.json(result, result.ok ? 200 : 404);
  } catch (e) {
    return ctx.json({ error: "failed to disconnect account" }, 500);
  }
});

app.post("/social/delete", async (ctx) => {
  const denied = socialDenied(ctx);
  if (denied) return denied;
  if (!ctx.env.DB) return ctx.json({ error: "No DB" }, 500);
  const body = await socialBody(ctx);
  const accountId = String(body.account_id || "").trim();
  if (!accountId) return ctx.json({ error: "account_id required" }, 400);
  try {
    await ensureSocialTables(ctx.env.DB);
    const result = await deleteSocialAccount(ctx.env.DB, accountId);
    return ctx.json(result, result.ok ? 200 : 404);
  } catch (e) {
    return ctx.json({ error: "failed to delete account" }, 500);
  }
});

export default app;

// Pure helpers exported for the test suite (no I/O, no side effects).
export { classifyFailure, extractEvidence, parseNum, verifySignature };
