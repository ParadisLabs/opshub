/**
 * Utilities registry.
 *
 * One declarative inventory of every operator utility OpsHub exposes, so the
 * dashboard, Telegram and the docs can report the same truth: what the utility
 * is, which source it actually uses, whether this deployment has what it needs,
 * when it last succeeded, and whether that result is stale.
 *
 * Rules this module keeps:
 *  - it is pure: no network, no DB, no clock reads beyond the `nowMs` argument
 *  - it never returns an environment value, only whether a name is present
 *  - "configured but never run" is reported as idle, never as healthy
 *  - a missing source is "unavailable", never silently dropped
 */

const TTL_S = 6 * 3600;

export const UTILITIES = [
  {
    id: "clock", label: "Clock, date & timezone", kind: "local",
    source: "ICU/Intl in the Worker runtime", command: "/time · /tz · /where",
  },
  {
    id: "weather", label: "Weather & forecast", kind: "http", ttl_s: TTL_S,
    source: "open-meteo.com (keyless)", command: "/weather", kv: "weather",
    requires: [],
  },
  {
    id: "news", label: "Forex economic calendar", kind: "http", ttl_s: TTL_S,
    source: "nfs.faireconomy.media (Forex Factory XML)", command: "/news", kv: "ffcal",
    requires: [],
  },
  {
    id: "headlines", label: "News headlines", kind: "http", ttl_s: 1800,
    source: "RSS: BBC, ForexLive, Al Jazeera, CNN, DW", command: "/headlines", kv: "headlines",
    requires: [],
  },
  {
    id: "maps", label: "Directions & area lookup", kind: "http",
    source: "OpenStreetMap Nominatim + OSRM", command: "/directions · /walk · /area",
    requires: [], on_demand: true,
  },
  {
    id: "reminders", label: "Reminders & scheduled notifications", kind: "db",
    source: "D1 reminders + 5-minute sweep", command: "/remind · /reminders · /delete",
    requires: ["DB"],
  },
  {
    id: "github", label: "Repository & workflow monitoring", kind: "http", ttl_s: 900,
    source: "GitHub REST (cached)", command: "/status · /health", kv: "repostatus",
    requires: ["OPSHUB_GITHUB_TOKEN"],
  },
  {
    id: "telegram", label: "Telegram operator interface", kind: "http",
    source: "Telegram Bot API webhook", command: "/help",
    requires: ["TELEGRAM_BOT_TOKEN", "TELEGRAM_CHAT_ID", "TELEGRAM_WEBHOOK_SECRET"],
  },
  {
    id: "files", label: "Artifact storage", kind: "storage",
    source: "R2 binding FILES", command: "/storage", requires: ["FILES"],
  },
  {
    id: "jobs", label: "Job orchestration & ledger", kind: "db",
    source: "D1 productions + jobs ledger", command: "/jobs · /run · /cancel · /retry",
    requires: ["DB"],
  },
  {
    id: "publishing", label: "Publishing approval queue", kind: "db",
    source: "D1 approvals — publishing is disabled", command: "/approve",
    requires: ["DB"],
  },
  {
    id: "estop", label: "Global emergency stop", kind: "db",
    source: "D1 kv, enforced at the dispatch choke point",
    command: "/estop · /estop off · /estop status", requires: ["DB"],
  },
  {
    id: "ai", label: "Conversational assistant", kind: "http",
    source: "Groq chat completions (optional)", command: "plain-language messages",
    requires: ["GROQ_API_KEY"],
  },
  {
    id: "flip", label: "Business Flip deal bridge", kind: "ingest",
    source: "flip.deal_found events; discovery is opt-in in the repo",
    command: "/run flip", requires: ["HUB_WEBHOOK_SECRET"],
  },
  {
    id: "icc", label: "ICC shadow/paper monitor", kind: "ingest",
    source: "trade.* events + icc.run dispatch", command: "/run icc · /close",
    requires: ["HUB_WEBHOOK_SECRET"],
  },
  {
    id: "media", label: "Media production (3 studios)", kind: "ingest",
    source: "studio job/QA events + opshub.produce dispatch",
    command: "/run trendscope · /run truecrime · /run history", requires: ["HUB_WEBHOOK_SECRET"],
  },
  {
    id: "rwanda", label: "Rwanda access platform", kind: "none",
    source: "not connected to the hub", unavailable: "not connected — rwanda-crypto-access-platform has no hub integration and no checkout in this workspace",
  },
];

function has(env, name) {
  return Boolean(String((env && env[name]) || "").trim());
}

/**
 * @param {object} env   Worker env bindings (values are never returned)
 * @param {object} cache map of utility id -> last success epoch seconds
 * @param {number} nowMs current time
 */
export function buildUtilities(env = {}, cache = {}, nowMs = Date.now()) {
  const now = Math.floor(nowMs / 1000);
  return UTILITIES.map((u) => {
    const base = {
      id: u.id,
      label: u.label,
      kind: u.kind,
      source: u.source,
      command: u.command || null,
      on_demand: u.on_demand === true,
    };
    if (u.unavailable) {
      return { ...base, state: "unavailable", configured: false, last_success_at: null, age_s: null, detail: u.unavailable };
    }
    const missing = (u.requires || []).filter((k) => !has(env, k));
    const configured = missing.length === 0;
    const at = u.kv && cache && cache[u.id] ? Number(cache[u.id]) || null : null;
    const age = at ? Math.max(0, now - at) : null;
    let state;
    if (!configured) state = "unconfigured";
    else if (at && u.ttl_s && age > u.ttl_s) state = "stale";
    else if (at) state = "ok";
    else state = u.on_demand ? "on_demand" : "idle";
    return {
      ...base,
      state,
      configured,
      missing_env: missing,
      last_success_at: at,
      age_s: age,
      detail: !configured
        ? "missing: " + missing.join(", ")
        : state === "stale"
          ? "last success is older than its refresh window"
          : state === "idle"
            ? "configured, no successful run recorded yet"
            : null,
    };
  });
}

export function utilitiesSummary(list) {
  const out = { total: list.length, ok: 0, stale: 0, idle: 0, unconfigured: 0, unavailable: 0, on_demand: 0 };
  for (const u of list) {
    if (out[u.state] !== undefined) out[u.state] += 1;
  }
  return out;
}
