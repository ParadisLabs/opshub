/**
 * Web Research Gateway.
 *
 * Keyless by default: discovery uses the Wikimedia search API and each source is
 * fetched directly and reduced to text with provenance (URL, title, retrieval
 * time, content hash). No API key, no paid search provider, no scraping of
 * authenticated pages.
 *
 * Authenticated browser sessions are dispatched to an external runtime; a
 * Cloudflare Worker cannot host a browser. When BROWSER_RUNTIME_URL is not
 * configured the gateway reports that surface as not configured rather than
 * pretending a session exists.
 */

const MAX_SOURCES = 8;
const MAX_BYTES = 512 * 1024;
const MAX_EXCERPT = 2000;
const FETCH_TIMEOUT_MS = 12000;
const USER_AGENT = "OpsHub-Research/1.0 (+https://github.com/ParadisLabs/opshub)";

const RESEARCH_PROJECTS = [
  "trendscope", "true-crime", "deep-history", "icc", "flip", "rwanda", "opshub",
];

export function normaliseProject(value) {
  const id = String(value || "").trim().toLowerCase();
  return RESEARCH_PROJECTS.includes(id) ? id : "opshub";
}

function safeUrl(raw) {
  try {
    const url = new URL(String(raw || "").trim());
    if (url.protocol !== "https:") return null;
    if (["localhost", "127.0.0.1", "0.0.0.0", "[::1]"].includes(url.hostname)) return null;
    if (/^(10\.|192\.168\.|169\.254\.|172\.(1[6-9]|2\d|3[01])\.)/.test(url.hostname)) return null;
    url.hash = "";
    return url.toString();
  } catch (_) {
    return null;
  }
}

export function stripHtml(html) {
  return String(html || "")
    .replace(/<script[\s\S]*?<\/script>/gi, " ")
    .replace(/<style[\s\S]*?<\/style>/gi, " ")
    .replace(/<noscript[\s\S]*?<\/noscript>/gi, " ")
    .replace(/<nav[\s\S]*?<\/nav>/gi, " ")
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/\s+/g, " ")
    .trim();
}

export function pageTitle(html, fallback) {
  const match = String(html || "").match(/<title[^>]*>([\s\S]*?)<\/title>/i);
  const og = String(html || "").match(/<meta[^>]+property=["']og:title["'][^>]+content=["']([^"']+)["']/i);
  const title = stripHtml((match && match[1]) || (og && og[1]) || "");
  return (title || fallback || "").slice(0, 200);
}

async function sha256Hex(text) {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

/** Keyless discovery across scholarly indexes and Wikimedia.
 * Results preserve the discovery provider; fetched source text is still
 * untrusted research material and must be independently checked.
 */
export async function discoverSources(query, limit = 4) {
  const q = String(query || "").trim().slice(0, 300);
  if (!q) return [];
  const cap = Math.max(1, Math.min(Number(limit) || 4, 8));
  const headers = { "user-agent": USER_AGENT, accept: "application/json" };
  const settled = await Promise.allSettled([
    fetch("https://api.openalex.org/works?search=" + encodeURIComponent(q) +
      "&per-page=" + Math.min(cap, 5), { headers, signal: AbortSignal.timeout(FETCH_TIMEOUT_MS) }),
    fetch("https://api.crossref.org/works?query.bibliographic=" + encodeURIComponent(q) +
      "&rows=" + Math.min(cap, 5), { headers, signal: AbortSignal.timeout(FETCH_TIMEOUT_MS) }),
    fetch("https://en.wikipedia.org/w/api.php?action=query&format=json&list=search&srlimit=" +
      Math.min(cap, 5) + "&srsearch=" + encodeURIComponent(q), { headers, signal: AbortSignal.timeout(FETCH_TIMEOUT_MS) }),
  ]);
  const found = [];
  if (settled[0].status === "fulfilled" && settled[0].value.ok) {
    const data = await settled[0].value.json().catch(() => ({}));
    for (const item of (data.results || [])) {
      const title = String(item.title || "").trim();
      const url = safeUrl(item.doi ? "https://doi.org/" + String(item.doi).replace(/^https?:\/\/doi.org\//i, "") : item.id);
      if (title && url) found.push({ url, title, discovered_by: "openalex",
        snippet: String(item.publication_year || "") + (item.primary_location?.source?.display_name ? " · " + item.primary_location.source.display_name : "") });
    }
  }
  if (settled[1].status === "fulfilled" && settled[1].value.ok) {
    const data = await settled[1].value.json().catch(() => ({}));
    for (const item of (data.message?.items || [])) {
      const title = String((item.title || [])[0] || "").trim();
      const doi = String(item.DOI || "").trim();
      const url = doi ? safeUrl("https://doi.org/" + doi) : null;
      if (title && url) found.push({ url, title, discovered_by: "crossref",
        snippet: String((item["published-print"]?.["date-parts"] || item.created?.["date-parts"] || [[""]])[0][0] || "") });
    }
  }
  if (settled[2].status === "fulfilled" && settled[2].value.ok) {
    const data = await settled[2].value.json().catch(() => ({}));
    for (const hit of (data.query?.search || [])) {
      const title = String(hit.title || "").trim();
      const url = safeUrl("https://en.wikipedia.org/wiki/" + encodeURIComponent(title.replace(/ /g, "_")));
      if (title && url) found.push({ url, title, discovered_by: "wikimedia-search",
        snippet: stripHtml(hit.snippet || "").slice(0, 300) });
    }
  }
  const seen = new Set();
  return found.filter((item) => {
    const key = item.url.toLowerCase();
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  }).slice(0, cap);
}

export async function fetchSource(url) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);
  try {
    const res = await fetch(url, {
      headers: { "user-agent": USER_AGENT, accept: "text/html,application/xhtml+xml,text/plain;q=0.9" },
      signal: controller.signal,
      redirect: "follow",
    });
    if (!res.ok) throw new Error("HTTP " + res.status);
    const type = String(res.headers.get("content-type") || "");
    const raw = await res.text();
    const body = raw.slice(0, MAX_BYTES);
    const text = /html/i.test(type) || /<html/i.test(body.slice(0, 200))
      ? stripHtml(body)
      : String(body).replace(/\s+/g, " ").trim();
    return {
      url, final_url: res.url || url,
      title: pageTitle(body, url),
      content_type: type.split(";")[0] || "text/html",
      excerpt: text.slice(0, MAX_EXCERPT),
      characters: text.length,
      content_hash: await sha256Hex(text.slice(0, MAX_EXCERPT)),
      retrieved_at: Math.floor(Date.now() / 1000),
    };
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Run one research job. `urls` are operator-supplied sources; otherwise a
 * keyless discovery pass provides them. Every source keeps its own provenance.
 */
export async function runResearch(env, db, input = {}) {
  const query = String(input.query || "").trim().slice(0, 300);
  const project = normaliseProject(input.project);
  if (!query) throw new Error("A research query is required");
  const supplied = Array.isArray(input.urls)
    ? input.urls.map(safeUrl).filter(Boolean).slice(0, MAX_SOURCES)
    : [];
  const id = crypto.randomUUID();
  const startedAt = Math.floor(Date.now() / 1000);
  await db.prepare(
    "INSERT INTO research_jobs (id, query, project, status, mode, created_at) VALUES (?,?,?,?,?,?)"
  ).bind(id, query, project, "running", supplied.length ? "direct" : "discovery", startedAt).run();

  const sources = [];
  const errors = [];
  try {
    const candidates = supplied.length
      ? supplied.map((url) => ({ url, discovered_by: "operator" }))
      : await discoverSources(query);
    if (!candidates.length) throw new Error("No sources were discovered for this query");
    for (const candidate of candidates) {
      try {
        const source = await fetchSource(candidate.url);
        const row = { ...source, discovered_by: candidate.discovered_by || "operator", rank: sources.length + 1 };
        await db.prepare(
          "INSERT INTO research_sources (id, job_id, url, final_url, title, content_type, excerpt, characters, content_hash, discovered_by, retrieved_at) VALUES (?,?,?,?,?,?,?,?,?,?,?)"
        ).bind(
          crypto.randomUUID(), id, row.url, row.final_url, row.title, row.content_type,
          row.excerpt, row.characters, row.content_hash, row.discovered_by, row.retrieved_at,
        ).run();
        sources.push(row);
      } catch (e) {
        errors.push({ url: candidate.url, error: String(e && e.message ? e.message : e).slice(0, 200) });
      }
    }
    const status = sources.length ? (errors.length ? "partial" : "complete") : "failed";
    await db.prepare(
      "UPDATE research_jobs SET status = ?, source_count = ?, error = ?, finished_at = ? WHERE id = ?"
    ).bind(status, sources.length, errors.length ? JSON.stringify(errors).slice(0, 900) : null,
      Math.floor(Date.now() / 1000), id).run();
    return {
      ok: sources.length > 0, id, query, project, status, mode: supplied.length ? "direct" : "discovery",
      sources, errors,
      note: sources.length
        ? "Sources were fetched directly. Treat extracted text as material to verify, not as confirmed fact."
        : "No source could be read; nothing is being reported as researched.",
    };
  } catch (e) {
    await db.prepare(
      "UPDATE research_jobs SET status = 'failed', error = ?, finished_at = ? WHERE id = ?"
    ).bind(String(e && e.message ? e.message : e).slice(0, 900), Math.floor(Date.now() / 1000), id).run();
    throw e;
  }
}

export async function listResearch(db, project) {
  const base = "SELECT id, query, project, status, mode, source_count, error, created_at, finished_at FROM research_jobs";
  const rows = project
    ? await db.prepare(base + " WHERE project = ? ORDER BY created_at DESC LIMIT 20").bind(normaliseProject(project)).all()
    : await db.prepare(base + " ORDER BY created_at DESC LIMIT 20").all();
  const jobs = rows.results || [];
  const ids = jobs.map((job) => job.id);
  let sources = [];
  if (ids.length) {
    const placeholders = ids.map(() => "?").join(",");
    const found = await db.prepare(
      "SELECT job_id, url, final_url, title, content_type, characters, discovered_by, retrieved_at FROM research_sources WHERE job_id IN (" + placeholders + ") ORDER BY rowid ASC"
    ).bind(...ids).all();
    sources = found.results || [];
  }
  return jobs.map((job) => ({ ...job, sources: sources.filter((s) => s.job_id === job.id) }));
}

export function browserRuntimeStatus(env) {
  const url = String((env && env.BROWSER_RUNTIME_URL) || "").trim();
  return {
    configured: !!url,
    authenticated_sessions: false,
    status: url ? "configured_unverified" : "not_configured",
    detail: url
      ? "A browser runtime endpoint is configured. Sessions stay in that runtime; OpsHub only dispatches jobs and stores results."
      : "Authenticated browser sessions need an external browser runtime (BROWSER_RUNTIME_URL). A Cloudflare Worker cannot host a browser, so this surface is unavailable rather than simulated.",
  };
}
