/**
 * Connection registry — the single source of truth for the Connection Center.
 *
 * The dashboard must never invent a "connected" badge. Status is derived here
 * from what this deployment actually holds (env names and bindings only — never
 * their values) plus the result of an explicit probe the operator ran.
 *
 * Rules this module keeps:
 *  - it is pure: no network, no DB, no clock read beyond `nowMs`
 *  - a key present but never tested is "unverified", never "connected"
 *  - a missing optional key is "optional", not an error
 *  - an integration this codebase does not implement is "unavailable" and says
 *    so, rather than showing a dead button
 *  - values are never returned; only names, presence and probe outcomes
 */

const PROBE_TTL_S = 900;

export const CONNECTIONS = [
  {
    id: "github",
    name: "GitHub",
    category: "Development",
    required: true,
    implemented: true,
    unlocks: "Repository & workflow telemetry, studio job dispatch, run links",
    env: ["OPSHUB_GITHUB_TOKEN"],
    auth: "api_key",
    login: "https://github.com/login",
    developer: "https://github.com/settings/tokens",
    scopes: "Classic token: repo. Fine-grained: Actions read/write, Contents read, Metadata read on every studio repo.",
    free_tier: "Included with a GitHub account; Actions minutes follow the account plan.",
    setup:
      "Create a token, then store it as the Worker secret OPSHUB_GITHUB_TOKEN (npm run deploy:secrets). " +
      "The token needs repository_dispatch rights on ParadisLabs/faceless-studio, " +
      "faceless-turkce-studio, deep-history-studio, business-flip- and icc-engine.",
    probe: "github",
  },
  {
    id: "telegram",
    name: "Telegram (Jarvis)",
    category: "Operator interface",
    required: true,
    implemented: true,
    unlocks: "Commands, approvals, emergency stop, reminders, report delivery",
    env: ["TELEGRAM_BOT_TOKEN", "TELEGRAM_CHAT_ID", "TELEGRAM_WEBHOOK_SECRET"],
    auth: "api_key",
    login: "https://web.telegram.org/",
    developer: "https://t.me/BotFather",
    scopes: "Bot token from BotFather; no extra scopes.",
    free_tier: "Free Bot API.",
    setup:
      "Create the bot with @BotFather, send it /start once, then set the three secrets. " +
      "Register the webhook with POST /set-webhook after HUB_URL is set.",
    probe: "telegram",
  },
  {
    id: "hub",
    name: "Hub signing key",
    category: "Operator interface",
    required: true,
    implemented: true,
    unlocks: "Signed job/event writes, artifact storage, dashboard control panel",
    env: ["HUB_URL", "HUB_WEBHOOK_SECRET"],
    auth: "secret",
    login: null,
    developer: null,
    scopes: "Shared HMAC secret between the hub, the studios and this dashboard.",
    free_tier: null,
    setup:
      "Choose a long random value and store it in the Worker and in every studio's repository secrets. " +
      "The same value unlocks this dashboard's controls and signs artifact links.",
    probe: "self",
  },
  {
    id: "d1",
    name: "Cloudflare D1 (job ledger)",
    category: "Storage",
    required: true,
    implemented: true,
    unlocks: "Productions, jobs, events, reminders, emergency-stop state",
    bindings: ["DB"],
    auth: "binding",
    login: "https://dash.cloudflare.com/",
    developer: "https://developers.cloudflare.com/d1/",
    scopes: "Worker binding DB.",
    free_tier: "D1 free tier: 5 GB storage and 5M rows read/day (verify current limits).",
    setup:
      "npm run provision:d1 writes database_id into wrangler.jsonc, then deploy. " +
      "Tables are created on first request by ensureTables.",
    probe: "d1",
  },
  {
    id: "r2",
    name: "Cloudflare R2 (artifacts)",
    category: "Storage",
    required: false,
    implemented: true,
    unlocks: "Rendered video, audio, thumbnails and QA reports in the dashboard",
    bindings: ["FILES"],
    auth: "binding",
    login: "https://dash.cloudflare.com/",
    developer: "https://developers.cloudflare.com/r2/",
    scopes: "Worker binding FILES.",
    free_tier: "R2 free tier: 10 GB storage, no egress fee (verify current limits).",
    setup: "npm run provision:r2 creates the bucket and adds the FILES binding, then deploy.",
    probe: "r2",
  },
  {
    id: "groq",
    name: "Groq (assistant)",
    category: "AI",
    required: false,
    implemented: true,
    unlocks: "Plain-language Telegram answers and report summaries",
    env: ["GROQ_API_KEY"],
    auth: "api_key",
    login: "https://console.groq.com/login",
    developer: "https://console.groq.com/keys",
    scopes: "Chat completions only.",
    free_tier: "Free developer tier with rate limits (verify current limits).",
    setup: "Create a key, store it as GROQ_API_KEY. Without it the bot answers commands only.",
    probe: "groq",
  },
  {
    id: "gemini",
    name: "Google Gemini (studios)",
    category: "AI",
    required: false,
    implemented: true,
    unlocks: "Script writing and research summaries in the media studios",
    env: ["GEMINI_API_KEY"],
    auth: "api_key",
    login: "https://accounts.google.com/",
    developer: "https://aistudio.google.com/apikey",
    scopes: "Generative Language API.",
    free_tier: "Free tier with per-minute/daily limits (verify current limits).",
    setup: "Create a key in AI Studio and add it as GEMINI_API_KEY to the studio repositories.",
    probe: "gemini",
  },
  {
    id: "cloudflare-ai",
    name: "Cloudflare Workers AI (fallback)",
    category: "AI",
    required: false,
    implemented: true,
    unlocks: "A no-extra-vendor fallback model for studio text steps",
    env: ["CLOUDFLARE_ACCOUNT_ID", "CLOUDFLARE_API_TOKEN"],
    auth: "api_key",
    login: "https://dash.cloudflare.com/",
    developer: "https://dash.cloudflare.com/profile/api-tokens",
    scopes: "Account: Workers AI Read.",
    free_tier: "Daily free allocation of neurons (verify current limits).",
    setup: "Create an API token with Workers AI read access and store both values in the studio repos.",
    probe: "cloudflare",
  },
  {
    id: "pixabay",
    name: "Pixabay (media)",
    category: "Media",
    required: false,
    implemented: true,
    unlocks: "Licensed stock stills and clips for the faceless studios",
    env: ["PIXABAY_API_KEY"],
    auth: "api_key",
    login: "https://pixabay.com/accounts/login/",
    developer: "https://pixabay.com/api/docs/",
    scopes: "Read-only media search.",
    free_tier: "Free API with request-rate limits.",
    setup: "Create an API key and store it as PIXABAY_API_KEY in the studio repos.",
    probe: null,
  },
  {
    id: "google-tts",
    name: "Google Cloud TTS (narration)",
    category: "Media",
    required: false,
    implemented: true,
    unlocks: "Turkish narration voice for faceless-turkce-studio",
    env: ["GOOGLE_TTS_API_KEY"],
    auth: "api_key",
    login: "https://console.cloud.google.com/",
    developer: "https://console.cloud.google.com/apis/library/texttospeech.googleapis.com",
    scopes: "Cloud Text-to-Speech API key.",
    free_tier: "Free monthly character allowance on the standard voices (verify current limits).",
    setup:
      "Enable the Text-to-Speech API, create an API key, and set GOOGLE_TTS_API_KEY. " +
      "Edge TTS remains the keyless fallback.",
    probe: null,
  },
  {
    id: "ffmpeg",
    name: "FFmpeg (local render)",
    category: "Media",
    required: false,
    implemented: true,
    unlocks: "Subtitle burn-in, concatenation, muxing and vertical/landscape renders",
    env: ["FFMPEG_BIN", "FFPROBE_BIN"],
    auth: "none",
    login: null,
    developer: "https://ffmpeg.org/download.html",
    scopes: "Local binary, no account.",
    free_tier: "Open source (LGPL/GPL).",
    setup:
      "Runs on the GitHub Actions runner via the distro package; FFMPEG_BIN/FFPROBE_BIN are only " +
      "needed for a non-standard path.",
    probe: null,
  },
  {
    id: "youtube",
    name: "YouTube publishing",
    category: "Publishing",
    required: false,
    implemented: true,
    unlocks: "Uploading finished videos after explicit approval (currently disabled)",
    env: ["YOUTUBE_CLIENT_ID", "YOUTUBE_CLIENT_SECRET", "YOUTUBE_REFRESH_TOKEN", "YOUTUBE_CHANNEL_ID"],
    auth: "oauth",
    login: "https://studio.youtube.com/",
    developer: "https://console.cloud.google.com/apis/credentials",
    scopes: "https://www.googleapis.com/auth/youtube.upload and https://www.googleapis.com/auth/youtube.readonly",
    free_tier: "Upload quota is included but bounded by the YouTube Data API daily quota.",
    setup:
      "Create an OAuth client, complete the consent flow once, and store the refresh token. " +
      "Publishing stays disabled in this deployment: approval does not publish.",
    probe: null,
  },
  {
    id: "tiktok",
    name: "TikTok publishing",
    category: "Publishing",
    required: false,
    implemented: true,
    unlocks: "Vertical uploads after explicit approval (currently disabled)",
    env: ["TIKTOK_CLIENT_KEY", "TIKTOK_CLIENT_SECRET", "TIKTOK_REFRESH_TOKEN"],
    auth: "oauth",
    login: "https://www.tiktok.com/login",
    developer: "https://developers.tiktok.com/",
    scopes: "Content Posting API: video.upload / video.publish (app review required by TikTok).",
    free_tier: "No fee; app review is mandatory before posting.",
    setup:
      "Register an app, request the Content Posting API, and store the OAuth values. " +
      "Manual upload through the TikTok web uploader remains the reliable path.",
    probe: null,
  },
  {
    id: "meta",
    name: "Instagram / Meta publishing",
    category: "Publishing",
    required: false,
    implemented: true,
    unlocks: "Reels and posts after explicit approval (currently disabled)",
    env: ["META_APP_ID", "META_APP_SECRET", "META_ACCESS_TOKEN"],
    auth: "oauth",
    login: "https://business.facebook.com/",
    developer: "https://developers.facebook.com/apps/",
    scopes: "instagram_content_publish, pages_manage_posts, pages_read_engagement.",
    free_tier: "No fee; app review is mandatory for publishing scopes.",
    setup:
      "Create a Meta app, attach the Instagram business account, and store a long-lived token. " +
      "Manual publishing via Meta Business Suite is the fallback.",
    probe: null,
  },
  {
    id: "ebay",
    name: "eBay (deal data)",
    category: "Business Flip",
    required: false,
    implemented: true,
    unlocks: "Listing and sold-price data for deal comparison",
    env: ["EBAY_CLIENT_ID", "EBAY_CLIENT_SECRET"],
    auth: "oauth",
    login: "https://www.ebay.com/signin",
    developer: "https://developer.ebay.com/my/keys",
    scopes: "Buy Browse API (client credentials).",
    free_tier: "Free API with a daily call allowance (verify current limits).",
    setup: "Create a production keyset and store both values in business-flip-.",
    probe: null,
  },
  {
    id: "apify",
    name: "Apify (Marketplace discovery)",
    category: "Business Flip",
    required: false,
    implemented: true,
    unlocks: "Automated Marketplace scans when FLIP_DISCOVERY_ENABLED is on",
    env: ["APIFY_TOKEN"],
    auth: "api_key",
    login: "https://console.apify.com/sign-in",
    developer: "https://console.apify.com/account/integrations",
    scopes: "Actor run permission for the Marketplace scraper.",
    free_tier: "Limited free credits; this is a metered service — treat as paid above the allowance.",
    setup:
      "Optional. Discovery is off by default (FLIP_DISCOVERY_ENABLED) and capped by FLIP_MAX_ACTIVE. " +
      "Do not enable it while the monthly budget must stay at zero.",
    probe: null,
    paid: true,
  },
  {
    id: "weather",
    name: "Open-Meteo (weather)",
    category: "Utilities",
    required: false,
    implemented: true,
    unlocks: "Current conditions and the daily forecast on the dashboard",
    env: [],
    auth: "none",
    login: null,
    developer: "https://open-meteo.com/en/docs",
    scopes: "None — keyless.",
    free_tier: "Free for non-commercial use with fair-use limits.",
    setup: "Nothing to configure. The location follows /where and /tz in Telegram.",
    probe: "weather",
  },
  {
    id: "calendar",
    name: "Forex Factory calendar",
    category: "Utilities",
    required: false,
    implemented: true,
    unlocks: "High-impact news windows and pre-news trade blocks",
    env: [],
    auth: "none",
    login: null,
    developer: "https://nfs.faireconomy.media/ff_calendar_thisweek.xml",
    scopes: "None — public XML feed.",
    free_tier: "Free public feed.",
    setup: "Nothing to configure; cached in D1 for six hours.",
    probe: "calendar",
  },
  {
    id: "headlines",
    name: "News headlines (RSS)",
    category: "Utilities",
    required: false,
    implemented: true,
    unlocks: "Headline context for Telegram questions and the report",
    env: [],
    auth: "none",
    login: null,
    developer: "https://feeds.bbci.co.uk/news/world/rss.xml",
    scopes: "None — public RSS.",
    free_tier: "Free public feeds.",
    setup: "Nothing to configure. Sources are listed in the utilities registry.",
    probe: null,
  },
  {
    id: "maps",
    name: "OpenStreetMap directions",
    category: "Utilities",
    required: false,
    implemented: true,
    unlocks: "/directions, /walk and /area lookups",
    env: [],
    auth: "none",
    login: null,
    developer: "https://nominatim.org/release-docs/latest/api/Overview/",
    scopes: "None — public endpoints with a usage policy.",
    free_tier: "Free with a strict fair-use policy.",
    setup: "Nothing to configure.",
    probe: null,
  },
  {
    id: "tradingview",
    name: "TradingView (chart)",
    category: "Trading",
    required: false,
    implemented: true,
    unlocks: "A real, interactive XAUUSD chart inside the dashboard",
    env: [],
    auth: "none",
    login: "https://www.tradingview.com/",
    developer: "https://www.tradingview.com/widget/advanced-chart/",
    scopes: "Public widget — no account needed.",
    free_tier: "Public widget is free; your TradingView plan and watchlists are separate.",
    setup:
      "Nothing to configure. The embedded widget is TradingView's public chart: it does not inherit " +
      "your private TradingView login, watchlists or alerts. Use the Open TradingView button for those.",
    probe: null,
  },
  {
    id: "ctrader",
    name: "cTrader demo account",
    category: "Trading",
    required: false,
    implemented: false,
    unlocks: "Nothing yet — no broker adapter exists in icc-engine",
    env: [],
    auth: "oauth",
    login: "https://ctrader.com/",
    developer: "https://spotware.com/",
    scopes: "Not requested. No credentials are read by this codebase.",
    free_tier: "Demo accounts are free.",
    setup:
      "Not implemented. icc-engine is a shadow/paper simulator over local data; it has no broker API " +
      "client, so this dashboard cannot show a live cTrader account. Live execution stays disabled.",
    probe: null,
    unavailable: "no broker adapter in icc-engine — shadow/paper simulation only",
  },
  {
    id: "rwanda",
    name: "Rwanda access platform",
    category: "Studios",
    required: false,
    implemented: false,
    unlocks: "Nothing yet — the repository is not in this workspace",
    env: [],
    auth: "none",
    login: null,
    developer: null,
    scopes: "None.",
    free_tier: null,
    setup:
      "Not available. rwanda-crypto-access-platform is absent from this workspace and could not be " +
      "cloned. It must remain simulation-only when it is added.",
    probe: null,
    unavailable: "repository not present in this workspace",
  },
];

const REQUIRED_STATUS = {
  api_key: "api_key_required",
  oauth: "needs_login",
  secret: "api_key_required",
  binding: "api_key_required",
  none: "api_key_required",
};

function present(env, name) {
  return Boolean(String((env && env[name]) || "").trim());
}

function bindingPresent(env, name) {
  return Boolean(env && env[name]);
}

/**
 * @param {object} env      Worker env bindings (values are never returned)
 * @param {object} probes   map of connection id -> {ok, at, detail, latency_ms}
 * @param {number} nowMs    current time
 */
export function buildConnections(env = {}, probes = {}, nowMs = Date.now()) {
  const now = Math.floor(nowMs / 1000);
  return CONNECTIONS.map((c) => {
    const requires = c.env || [];
    const bindings = c.bindings || [];
    const missing_env = requires.filter((k) => !present(env, k)).concat(
      bindings.filter((k) => !bindingPresent(env, k))
    );
    const probe = probes[c.id] || null;
    const base = {
      id: c.id,
      name: c.name,
      category: c.category,
      required: c.required === true,
      implemented: c.implemented !== false,
      unlocks: c.unlocks,
      auth: c.auth,
      login: c.login || null,
      developer: c.developer || null,
      scopes: c.scopes,
      free_tier: c.free_tier || null,
      setup: c.setup,
      paid: c.paid === true,
      env: requires,
      bindings,
      probe_id: c.probe || null,
      last_test_at: probe && probe.at ? Number(probe.at) : null,
      last_test_ok: probe ? probe.ok === true : null,
      last_test_detail: probe && probe.detail ? String(probe.detail).slice(0, 200) : null,
    };

    if (c.implemented === false || c.unavailable) {
      return {
        ...base,
        status: "unavailable",
        configured: false,
        missing_env: requires.concat(bindings),
        detail: c.unavailable || "not implemented in this deployment",
      };
    }

    if (missing_env.length) {
      // OAuth grants are a login the operator must complete whether or not the
      // integration is mandatory, so say NEEDS LOGIN rather than burying it in
      // "optional". A plain optional API key stays optional.
      const status = c.auth === "oauth"
        ? "needs_login"
        : c.required
          ? REQUIRED_STATUS[c.auth] || "api_key_required"
          : "optional";
      return {
        ...base,
        status,
        configured: false,
        missing_env,
        detail:
          (c.required ? "missing: " : "optional, missing: ") + missing_env.join(", "),
      };
    }

    if (probe && probe.ok === true) {
      return {
        ...base,
        status: "connected",
        configured: true,
        missing_env: [],
        stale: probe.at ? now - Number(probe.at) > PROBE_TTL_S : false,
        detail:
          "test passed " + (probe.at ? new Date(Number(probe.at) * 1000).toISOString() : "") +
          (probe.detail ? " — " + probe.detail : ""),
      };
    }
    if (probe && probe.ok === false) {
      return {
        ...base,
        status: "error",
        configured: true,
        missing_env: [],
        detail: "test failed: " + (probe.detail || "unknown error"),
      };
    }
    return {
      ...base,
      status: "unverified",
      configured: true,
      missing_env: [],
      detail: c.probe
        ? "credentials present, never tested — run Test connection"
        : "credentials present; this provider has no safe read-only test",
    };
  });
}

export function connectionSummary(list) {
  const out = {
    total: list.length,
    connected: 0,
    unverified: 0,
    api_key_required: 0,
    needs_login: 0,
    optional: 0,
    error: 0,
    unavailable: 0,
    required_missing: 0,
  };
  for (const c of list) {
    if (out[c.status] !== undefined) out[c.status] += 1;
    if (c.required && (c.status === "api_key_required" || c.status === "needs_login")) {
      out.required_missing += 1;
    }
  }
  return out;
}

export function connectionById(id) {
  return CONNECTIONS.find((c) => c.id === id) || null;
}

export { PROBE_TTL_S };
