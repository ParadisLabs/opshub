/**
 * Studio series proposals.
 *
 * A series must not need a hand-invented title. The studio's existing niche and
 * configuration are the only inputs; the AI gateway writes a proposal when it
 * is configured, and a deterministic niche-based proposal is used otherwise.
 * Nothing is produced or published until the operator accepts the proposal and
 * starts one episode through the existing dispatch path.
 */

const nowSec = () => Math.floor(Date.now() / 1000);

export const SERIES_NICHES = {
  trendscope: {
    label: "TrendScope · English",
    niche: "technology, internet culture and research-backed stories",
    format: "short documentary",
    language: "English",
  },
  "true-crime": {
    label: "True Crime · Turkish",
    niche: "Turkish true-crime, trends and carefully researched stories",
    format: "short documentary",
    language: "Turkish",
  },
  "deep-history": {
    label: "Deep History · English",
    niche: "historical documentary storytelling with primary-source care",
    format: "documentary",
    language: "English",
  },
};

export const SERIES_DDL = [
  `CREATE TABLE IF NOT EXISTS studio_series (
     id TEXT PRIMARY KEY,
     studio TEXT NOT NULL,
     title TEXT NOT NULL,
     description TEXT NOT NULL,
     topic TEXT,
     episodes TEXT NOT NULL DEFAULT '[]',
     status TEXT NOT NULL DEFAULT 'proposed',
     dedupe_key TEXT NOT NULL UNIQUE,
     created_at INTEGER NOT NULL,
     updated_at INTEGER NOT NULL
   )`,
];

export async function ensureSeriesTables(db) {
  for (const sql of SERIES_DDL) await db.prepare(sql).run();
}

export function slug(text) {
  return String(text || "").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 80);
}

function parseJson(text) {
  const raw = String(text || "").trim().replace(/^```(?:json)?/i, "").replace(/```$/, "").trim();
  try {
    return JSON.parse(raw);
  } catch (_) {
    const m = raw.match(/\{[\s\S]*\}/);
    if (!m) return null;
    try { return JSON.parse(m[0]); } catch (_) { return null; }
  }
}

function fallbackProposal(studio, topic) {
  const niche = SERIES_NICHES[studio];
  const cleanTopic = String(topic || "").trim();
  const title = cleanTopic
    ? cleanTopic.slice(0, 90)
    : niche.label.replace(/\s*·.*$/, "") + " Essentials";
  return {
    title,
    description: cleanTopic
      ? "A " + niche.format + " series about " + cleanTopic + ", made for the " + niche.label + " niche."
      : "A " + niche.format + " series for " + niche.niche + ". Episodes are proposed from the studio's niche and reviewed before production.",
    topics: cleanTopic ? [cleanTopic] : [],
    generated_by: "studio niche configuration",
  };
}

/**
 * Propose a series. The draft is returned for review; it is not saved until the
 * operator accepts it. Repeated calls with the same input are stable.
 */
export async function proposeSeries(env, { studio, topic, complete }) {
  const niche = SERIES_NICHES[studio];
  if (!niche) return { ok: false, status: 400, error: "unknown studio" };
  const cleanTopic = String(topic || "").trim().slice(0, 160);
  let proposal = null;
  if (typeof complete === "function") {
    const prompt =
      "You plan a video series for a faceless studio.\n" +
      "Studio: " + niche.label + "\nNiche: " + niche.niche + "\nFormat: " + niche.format + "\nLanguage: " + niche.language + "\n" +
      (cleanTopic ? "Operator topic: " + cleanTopic + "\n" : "No operator topic was supplied; propose one that fits the niche.\n") +
      "Return strict JSON only: {\"title\": string, \"description\": string, \"topics\": [three episode topics]}. " +
      "The title must be concrete and under 90 characters. Do not invent statistics, dates, names or claims.";
    try {
      const result = await complete(env, {
        task: "planning",
        maxTokens: 350,
        temperature: 0.4,
        messages: [{ role: "system", content: "You write concise series plans. Reply with JSON only." },
          { role: "user", content: prompt }],
      });
      if (result && result.ok && result.text) {
        const parsed = parseJson(result.text);
        if (parsed && typeof parsed.title === "string" && parsed.title.trim()) {
          proposal = {
            title: parsed.title.trim().slice(0, 90),
            description: String(parsed.description || "").slice(0, 600) || fallbackProposal(studio, cleanTopic).description,
            topics: Array.isArray(parsed.topics) ? parsed.topics.filter((t) => typeof t === "string" && t.trim()).slice(0, 5) : [],
            generated_by: "AI provider (" + (result.provider || "configured") + ")",
          };
        }
      }
    } catch (_) { proposal = null; }
  }
  if (!proposal) {
    proposal = fallbackProposal(studio, cleanTopic);
    proposal.fallback = true;
  }
  const firstTopic = cleanTopic || proposal.topics[0] || proposal.title;
  return {
    ok: true,
    studio,
    niche,
    proposal: { ...proposal, first_episode_topic: firstTopic },
    note: proposal.fallback
      ? "The AI provider is not available, so this proposal comes from the studio's niche configuration. Edit the title or add a topic before starting."
      : "Review the proposal. Nothing is produced until you accept it and start an episode.",
  };
}

export async function saveSeries(db, { studio, title, description, topic }) {
  await ensureSeriesTables(db);
  const cleanTitle = String(title || "").trim().slice(0, 90);
  if (!cleanTitle) return { ok: false, status: 400, error: "a series title is required" };
  const key = studio + ":" + slug(cleanTitle);
  const existing = await db.prepare("SELECT * FROM studio_series WHERE dedupe_key = ?").bind(key).first();
  if (existing) return { ok: true, created: false, series: seriesView(existing) };
  const id = crypto.randomUUID();
  const now = nowSec();
  await db.prepare(
    "INSERT INTO studio_series (id, studio, title, description, topic, episodes, status, dedupe_key, created_at, updated_at) VALUES (?,?,?,?,?, '[]', 'ready', ?, ?, ?)",
  ).bind(id, studio, cleanTitle, String(description || "").slice(0, 600), String(topic || "").slice(0, 160), key, now, now).run();
  const row = await db.prepare("SELECT * FROM studio_series WHERE id = ?").bind(id).first();
  return { ok: true, created: true, series: seriesView(row) };
}

function episodesOf(row) {
  try {
    const parsed = JSON.parse(row.episodes || "[]");
    return Array.isArray(parsed) ? parsed : [];
  } catch (_) { return []; }
}

function seriesView(row) {
  return {
    id: row.id,
    studio: row.studio,
    title: row.title,
    description: row.description,
    topic: row.topic || "",
    status: row.status,
    episodes: episodesOf(row),
    created_at: row.created_at,
    updated_at: row.updated_at,
  };
}

export async function getSeries(db, id) {
  await ensureSeriesTables(db);
  const row = await db.prepare("SELECT * FROM studio_series WHERE id = ?").bind(String(id)).first();
  return row ? seriesView(row) : null;
}

export async function listSeries(db, studio) {
  await ensureSeriesTables(db);
  const rows = studio
    ? await db.prepare("SELECT * FROM studio_series WHERE studio = ? ORDER BY updated_at DESC LIMIT 20").bind(studio).all()
    : await db.prepare("SELECT * FROM studio_series ORDER BY updated_at DESC LIMIT 40").all();
  return (rows.results || []).map(seriesView);
}

/**
 * Append the next episode and return it. The caller dispatches the existing
 * studio workflow; this function never publishes anything.
 */
export async function addEpisode(db, seriesId, { topic, jobId }) {
  await ensureSeriesTables(db);
  const row = await db.prepare("SELECT * FROM studio_series WHERE id = ?").bind(seriesId).first();
  if (!row) return { ok: false, status: 404, error: "Unknown series" };
  const episodes = episodesOf(row);
  const normalized = String(topic || "").trim().slice(0, 200) || row.topic || row.title;
  const duplicate = episodes.find((e) => e.job_id === jobId);
  if (duplicate) return { ok: true, duplicate: true, episode: duplicate, series: seriesView(row) };
  const episode = {
    index: episodes.length + 1,
    topic: normalized,
    job_id: jobId,
    created_at: nowSec(),
  };
  episodes.push(episode);
  await db.prepare(
    "UPDATE studio_series SET episodes = ?, status = 'in_progress', updated_at = ? WHERE id = ?",
  ).bind(JSON.stringify(episodes), nowSec(), seriesId).run();
  const fresh = await db.prepare("SELECT * FROM studio_series WHERE id = ?").bind(seriesId).first();
  return { ok: true, duplicate: false, episode, series: seriesView(fresh) };
}

/** Attach real production statuses so progress is not a local guess. */
export async function seriesProgress(db, series) {
  const episodes = series.episodes || [];
  const ids = episodes.map((e) => e.job_id).filter(Boolean);
  let jobs = [];
  if (ids.length) {
    const rows = await db.prepare(
      "SELECT job_id, status, stage, progress FROM productions WHERE job_id IN (" + ids.map(() => "?").join(",") + ")",
    ).bind(...ids).all();
    jobs = rows.results || [];
  }
  const byId = new Map(jobs.map((j) => [j.job_id, j]));
  const detailed = episodes.map((e) => {
    const job = byId.get(e.job_id) || null;
    return { ...e, status: job ? job.status : "dispatched", stage: job ? job.stage : "", progress: job ? job.progress : 0 };
  });
  return {
    ...series,
    episodes: detailed,
    progress: {
      total: detailed.length,
      completed: detailed.filter((e) => e.status === "complete").length,
      pending: detailed.filter((e) => ["dispatched", "accepted", "running", "quality_review", "awaiting_approval", "approved"].includes(e.status)).length,
      failed: detailed.filter((e) => ["failed", "blocked", "cancelled", "dispatch_failed"].includes(e.status)).length,
    },
  };
}
