/**
 * Media library gateway.
 *
 * Pixabay is the first provider: image and video search with filters, results
 * cached in D1 for the 24 hours the Pixabay API terms require, deduplicated by
 * provider id, and stored with full provenance (source page, licence, author,
 * retrieval time). A selected asset can be staged into the existing R2 FILES
 * bucket so a studio reuses it instead of calling the API again.
 *
 * Nothing here publishes, uploads to a social platform, or claims a licence
 * grants unlimited commercial use. The Pixabay Content Licence is recorded with
 * every asset and the current terms must be checked before commercial reuse.
 *
 * The API key is read from the Worker environment, is only ever placed in the
 * outbound query string, and is scrubbed from every stored or returned error.
 */

export const CACHE_TTL_S = 86400; // Pixabay requires responses to be cached for 24h.
const REQUEST_TIMEOUT_MS = 15000;
const MAX_STAGE_BYTES = 15 * 1024 * 1024;
const MAX_STORED_RESULT_BYTES = 60000;
const LOCAL_RATE_LIMIT = 60; // Proactive cap; Pixabay allows 100 per 60s per key.
const PIXABAY_LICENSE = "Pixabay Content Licence";

const IMAGE_TYPES = ["all", "photo", "illustration", "vector"];
const VIDEO_TYPES = ["all", "film", "animation"];
const ORIENTATIONS = ["all", "horizontal", "vertical"];
const ORDERS = ["popular", "latest"];
const CATEGORIES = [
  "backgrounds", "fashion", "nature", "science", "education", "feelings",
  "health", "people", "religion", "places", "animals", "industry", "computer",
  "food", "sports", "transportation", "travel", "buildings", "business", "music",
];

export const MEDIA_PROVIDERS = {
  pixabay: {
    id: "pixabay",
    label: "Pixabay",
    keyEnv: "PIXABAY_API",
    license: PIXABAY_LICENSE,
    imageEndpoint: "https://pixabay.com/api/",
    videoEndpoint: "https://pixabay.com/api/videos/",
  },
};

// Isolate-local window. The authoritative limit lives with Pixabay; this keeps
// a single Worker instance from bursting past it and backs off on a 429.
const rateState = { count: 0, windowStart: 0, blockedUntil: 0 };

function nowSec() {
  return Math.floor(Date.now() / 1000);
}

function scrub(text, secret) {
  let out = String(text == null ? "" : text);
  if (secret) out = out.split(String(secret)).join("[redacted]");
  return out.replace(/\s+/g, " ").slice(0, 300);
}

async function sha256Hex(text) {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

async function sha256Bytes(bytes) {
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

/** Only Pixabay-hosted URLs are accepted, so a tampered row cannot redirect a download. */
export function isPixabayUrl(raw) {
  try {
    const url = new URL(String(raw || ""));
    if (url.protocol !== "https:") return false;
    const host = url.hostname.toLowerCase();
    return host === "pixabay.com" || host.endsWith(".pixabay.com") ||
      host === "vimeocdn.com" || host.endsWith(".vimeocdn.com");
  } catch (_) {
    return false;
  }
}

function clampInt(value, min, max, fallback) {
  const n = Number.parseInt(value, 10);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, n));
}

function pickEnum(value, allowed, fallback) {
  const v = String(value || "").trim().toLowerCase();
  return allowed.includes(v) ? v : fallback;
}

/**
 * Validate and normalise operator input into the exact Pixabay query shape.
 * Throws a MediaError with a 400 status for anything that cannot be honoured,
 * rather than silently searching for something else.
 */
export function normaliseMediaQuery(input = {}) {
  const provider = String(input.provider || "pixabay").trim().toLowerCase();
  if (!MEDIA_PROVIDERS[provider]) throw new MediaError("Unknown media provider: " + provider, 400);
  const kind = pickEnum(input.kind || input.media_type || "image", ["image", "video"], null);
  if (!kind) throw new MediaError("kind must be image or video", 400);
  const query = String(input.query == null ? input.q || "" : input.query).trim().slice(0, 100);
  const category = String(input.category || "").trim().toLowerCase();
  if (category && !CATEGORIES.includes(category)) {
    throw new MediaError("category must be one of: " + CATEGORIES.join(", "), 400);
  }
  if (!query && !category) {
    throw new MediaError("A search query or a category is required", 400);
  }
  const normalized = {
    provider,
    kind,
    q: query,
    lang: String(input.lang || "en").trim().toLowerCase().slice(0, 5) || "en",
    category,
    orientation: pickEnum(input.orientation || "all", ORIENTATIONS, "all"),
    order: pickEnum(input.order || "popular", ORDERS, "popular"),
    image_type: pickEnum(input.image_type || "all", IMAGE_TYPES, "all"),
    video_type: pickEnum(input.video_type || "all", VIDEO_TYPES, "all"),
    min_width: clampInt(input.min_width, 0, 10000, 0),
    min_height: clampInt(input.min_height, 0, 10000, 0),
    per_page: clampInt(input.per_page, 3, 50, 12),
    page: clampInt(input.page, 1, 100, 1),
    safesearch: input.safesearch === false ? false : true,
    editors_choice: input.editors_choice === true,
    colors: String(input.colors || "").trim().slice(0, 80),
  };
  // Keep a deterministic key so an identical search is served from cache.
  normalized.cache_key = [
    normalized.provider, normalized.kind, normalized.q, normalized.lang,
    normalized.category, normalized.orientation, normalized.order,
    normalized.image_type, normalized.video_type, normalized.min_width,
    normalized.min_height, normalized.per_page, normalized.page,
    normalized.safesearch ? 1 : 0, normalized.editors_choice ? 1 : 0,
    normalized.colors,
  ].join("|");
  return normalized;
}

export class MediaError extends Error {
  constructor(message, status = 500) {
    super(message);
    this.name = "MediaError";
    this.status = status;
  }
}

export async function ensureMediaTables(db) {
  await db.prepare(
    "CREATE TABLE IF NOT EXISTS media_searches (id TEXT PRIMARY KEY, cache_key TEXT NOT NULL UNIQUE, provider TEXT NOT NULL, kind TEXT NOT NULL, query TEXT, filters TEXT, page INTEGER, per_page INTEGER, total_hits INTEGER DEFAULT 0, result_count INTEGER DEFAULT 0, status TEXT NOT NULL, error TEXT, result_json TEXT, created_at INTEGER NOT NULL, fetched_at INTEGER)"
  ).run();
  await db.prepare(
    "CREATE INDEX IF NOT EXISTS idx_media_searches_created ON media_searches(created_at)"
  ).run();
  await db.prepare(
    "CREATE TABLE IF NOT EXISTS media_assets (provider TEXT NOT NULL, provider_id TEXT NOT NULL, kind TEXT NOT NULL, page_url TEXT, preview_url TEXT, download_url TEXT, width INTEGER, height INTEGER, duration INTEGER, author TEXT, author_url TEXT, tags TEXT, license TEXT, raw TEXT, first_seen_at INTEGER NOT NULL, last_seen_at INTEGER NOT NULL, PRIMARY KEY (provider, provider_id))"
  ).run();
  await db.prepare(
    "CREATE TABLE IF NOT EXISTS media_staged (id TEXT PRIMARY KEY, provider TEXT NOT NULL, provider_id TEXT NOT NULL, r2_key TEXT NOT NULL, sha256 TEXT NOT NULL, bytes INTEGER, content_type TEXT, source_url TEXT, page_url TEXT, license TEXT, staged_at INTEGER NOT NULL)"
  ).run();
  await db.prepare(
    "CREATE TABLE IF NOT EXISTS media_provider_health (provider TEXT PRIMARY KEY, status TEXT NOT NULL, latency_ms INTEGER, total_hits INTEGER DEFAULT 0, last_error TEXT, checked_at INTEGER NOT NULL, successes INTEGER DEFAULT 0, failures INTEGER DEFAULT 0)"
  ).run();
}

function configured(env, provider) {
  return String((env && env[provider.keyEnv]) || "").trim().length > 0;
}

export function mediaProviderStatus(env) {
  return Object.values(MEDIA_PROVIDERS).map((provider) => ({
    provider: provider.id,
    label: provider.label,
    required_env: provider.keyEnv,
    configured: configured(env, provider),
    license: provider.license,
    state: configured(env, provider) ? "configured" : "not_configured",
  }));
}

/** Map one Pixabay hit to our asset shape. Returns null when it has no usable URL. */
export function mapPixabayHit(hit, kind) {
  const id = String((hit && (hit.id ?? hit.picture_id)) || "").trim();
  if (!id) return null;
  const isVideo = kind === "video";
  const videos = (hit && hit.videos) || {};
  const pick = (key) => {
    const entry = videos[key];
    const url = entry && typeof entry === "object" ? entry.url : entry;
    return isPixabayUrl(url) ? { url, width: Number(entry && entry.width) || 0, height: Number(entry && entry.height) || 0 } : null;
  };
  const video = isVideo ? (pick("large") || pick("medium") || pick("small") || pick("tiny")) : null;
  const downloadUrl = isVideo
    ? (video ? video.url : null)
    : [hit.largeImageURL, hit.webformatURL, hit.previewURL].find(isPixabayUrl) || null;
  if (!downloadUrl) return null;
  const previewUrl = isVideo
    ? (hit.picture_id ? "https://i.vimeocdn.com/video/" + encodeURIComponent(String(hit.picture_id)) + "_295x166.jpg" : (isPixabayUrl(hit.pageURL) ? hit.pageURL : null))
    : [hit.webformatURL, hit.previewURL].find(isPixabayUrl) || downloadUrl;
  const width = isVideo ? (video ? video.width : 0) : Number(hit.imageWidth || hit.webformatWidth || 0);
  const height = isVideo ? (video ? video.height : 0) : Number(hit.imageHeight || hit.webformatHeight || 0);
  return {
    provider: "pixabay",
    provider_id: id,
    kind,
    page_url: isPixabayUrl(hit.pageURL) ? hit.pageURL : "https://pixabay.com/",
    preview_url: previewUrl,
    download_url: downloadUrl,
    width: width || null,
    height: height || null,
    duration: isVideo ? Number(hit.duration) || null : null,
    author: String(hit.user || "").slice(0, 120) || null,
    author_url: hit.user_id ? "https://pixabay.com/users/" + encodeURIComponent(String(hit.user_id)) + "/" : null,
    tags: String(hit.tags || "").slice(0, 400) || null,
    license: PIXABAY_LICENSE,
    views: Number(hit.views) || 0,
    downloads: Number(hit.downloads) || 0,
    likes: Number(hit.likes) || 0,
  };
}

async function fetchPixabay(env, query) {
  const provider = MEDIA_PROVIDERS.pixabay;
  const key = String(env[provider.keyEnv] || "").trim();
  const endpoint = query.kind === "video" ? provider.videoEndpoint : provider.imageEndpoint;
  const params = new URLSearchParams({
    key,
    q: query.q,
    lang: query.lang,
    per_page: String(query.per_page),
    page: String(query.page),
    order: query.order,
    safesearch: query.safesearch ? "true" : "false",
  });
  if (query.category) params.set("category", query.category);
  if (query.kind === "video") {
    if (query.video_type !== "all") params.set("video_type", query.video_type);
  } else {
    if (query.image_type !== "all") params.set("image_type", query.image_type);
    if (query.orientation !== "all") params.set("orientation", query.orientation);
    if (query.colors) params.set("colors", query.colors);
  }
  if (query.min_width) params.set("min_width", String(query.min_width));
  if (query.min_height) params.set("min_height", String(query.min_height));
  if (query.editors_choice) params.set("editors_choice", "true");

  let lastError = null;
  for (let attempt = 1; attempt <= 2; attempt++) {
    const started = Date.now();
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
    try {
      const res = await fetch(endpoint + "?" + params.toString(), {
        headers: { accept: "application/json", "user-agent": "OpsHub-Media/1.0 (+https://github.com/ParadisLabs/opshub)" },
        signal: controller.signal,
      });
      const text = await res.text();
      const rateLimit = {
        limit: res.headers.get("x-ratelimit-limit"),
        remaining: res.headers.get("x-ratelimit-remaining"),
        reset_s: res.headers.get("x-ratelimit-reset"),
        retry_after_s: res.headers.get("retry-after"),
      };
      if (res.ok) {
        let data;
        try {
          data = JSON.parse(text);
        } catch (_) {
          throw new MediaError("Pixabay returned a non-JSON response", 502);
        }
        return { ok: true, data, latency_ms: Date.now() - started, rate_limit: rateLimit, attempts: attempt };
      }
      const errorText = scrub(text, key);
      const status = res.status;
      // 5xx is worth one retry; 4xx is a real answer and must not be retried.
      if (status >= 500 && attempt < 2) {
        lastError = { status, error: "Pixabay returned HTTP " + status, rate_limit: rateLimit };
        continue;
      }
      const error = status === 401 || status === 403
        ? "Pixabay rejected the API key (HTTP " + status + "). Re-issue PIXABAY_API and redeploy."
        : status === 429
          ? "Pixabay rate limit reached (HTTP 429). Results stay cached; retry later."
          : "Pixabay returned HTTP " + status + (errorText ? ": " + errorText : "");
      return { ok: false, status, error, rate_limit: rateLimit, latency_ms: Date.now() - started, attempts: attempt };
    } catch (e) {
      const message = e instanceof MediaError ? e.message : scrub(e && e.message ? e.message : e, key);
      lastError = { status: 0, error: message || "network failure", rate_limit: null };
      if (attempt >= 2) break;
    } finally {
      clearTimeout(timer);
    }
  }
  return { ok: false, status: 0, error: lastError ? lastError.error : "Pixabay request failed", rate_limit: lastError ? lastError.rate_limit : null, attempts: 2 };
}

async function loadCached(db, cacheKey) {
  try {
    const row = await db.prepare(
      "SELECT id, result_json, fetched_at, total_hits, result_count FROM media_searches WHERE cache_key = ? AND status = 'ok'"
    ).bind(cacheKey).first();
    if (!row || !row.result_json) return null;
    if (nowSec() - Number(row.fetched_at || 0) > CACHE_TTL_S) return null;
    return row;
  } catch (_) {
    return null;
  }
}

async function storeAssets(db, assets, seenAt) {
  for (const asset of assets) {
    try {
      await db.prepare(
        "INSERT INTO media_assets (provider, provider_id, kind, page_url, preview_url, download_url, width, height, duration, author, author_url, tags, license, raw, first_seen_at, last_seen_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT(provider, provider_id) DO UPDATE SET page_url = excluded.page_url, preview_url = excluded.preview_url, download_url = excluded.download_url, width = excluded.width, height = excluded.height, duration = excluded.duration, author = excluded.author, tags = excluded.tags, license = excluded.license, last_seen_at = excluded.last_seen_at"
      ).bind(
        asset.provider, asset.provider_id, asset.kind, asset.page_url, asset.preview_url,
        asset.download_url, asset.width, asset.height, asset.duration, asset.author,
        asset.author_url, asset.tags, asset.license, JSON.stringify(asset).slice(0, 4000),
        seenAt, seenAt,
      ).run();
    } catch (_) {
      // A library write must not fail the search that already succeeded.
    }
  }
}

async function recordSearch(db, query, result) {
  const at = nowSec();
  try {
    await db.prepare(
      "INSERT INTO media_searches (id, cache_key, provider, kind, query, filters, page, per_page, total_hits, result_count, status, error, result_json, created_at, fetched_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT(cache_key) DO UPDATE SET status = excluded.status, error = excluded.error, total_hits = excluded.total_hits, result_count = excluded.result_count, result_json = excluded.result_json, fetched_at = excluded.fetched_at"
    ).bind(
      crypto.randomUUID(), query.cache_key, query.provider, query.kind, query.q || null,
      JSON.stringify(query).slice(0, 1000), query.page, query.per_page,
      Number(result.total_hits) || 0, (result.assets || []).length,
      result.ok ? "ok" : "failed", result.error || null,
      result.ok ? JSON.stringify({
        total: result.total, total_hits: result.total_hits, assets: result.assets,
        rate_limit: result.rate_limit, retrieved_at: at,
      }).slice(0, MAX_STORED_RESULT_BYTES) : null,
      at, at,
    ).run();
  } catch (_) {
    // Search logging is best effort; it never changes the answer.
  }
}

function rateLimited() {
  const now = Math.floor(Date.now() / 1000);
  if (rateState.blockedUntil > now) return rateState.blockedUntil - now;
  if (now - rateState.windowStart >= 60) {
    rateState.windowStart = now;
    rateState.count = 0;
  }
  return rateState.count >= LOCAL_RATE_LIMIT ? 60 - (now - rateState.windowStart) : 0;
}

/**
 * Search the media library. Identical searches are answered from the D1 cache
 * for 24 hours, which is both the Pixabay requirement and what keeps the
 * studios from burning the shared rate limit.
 */
export async function searchMedia(env, db, input = {}) {
  const query = normaliseMediaQuery(input);
  const provider = MEDIA_PROVIDERS[query.provider];
  if (!configured(env, provider)) {
    return {
      ok: false, status: "not_configured", provider: provider.id,
      missing_env: provider.keyEnv, assets: [], total_hits: 0,
      error: provider.label + " is not configured in this Worker (" + provider.keyEnv + " is unset).",
    };
  }
  if (!input.bypass_cache) {
    const cached = await loadCached(db, query.cache_key);
    if (cached) {
      let payload = {};
      try { payload = JSON.parse(cached.result_json); } catch (_) { payload = {}; }
      return {
        ok: true, provider: provider.id, kind: query.kind, query: query.q,
        page: query.page, per_page: query.per_page,
        total: Number(payload.total) || 0,
        total_hits: Number(cached.total_hits) || 0,
        assets: Array.isArray(payload.assets) ? payload.assets : [],
        rate_limit: payload.rate_limit || null,
        license: provider.license,
        cached: true,
        cache_age_s: nowSec() - Number(cached.fetched_at || 0),
        retrieved_at: Number(cached.fetched_at) || null,
      };
    }
  }
  const wait = rateLimited();
  if (wait > 0) {
    return {
      ok: false, status: "rate_limited", provider: provider.id, assets: [],
      total_hits: 0, retry_after_s: wait,
      error: "Local media request budget is exhausted; retry in " + wait + "s. Cached results are still served.",
    };
  }
  rateState.count += 1;
  const response = await fetchPixabay(env, query);
  if (!response.ok) {
    if (response.status === 429) {
      const retry = Number.parseInt(response.rate_limit && response.rate_limit.retry_after_s, 10);
      rateState.blockedUntil = Math.floor(Date.now() / 1000) + (Number.isFinite(retry) && retry > 0 ? retry : 60);
    }
    const failure = {
      ok: false, status: response.status === 429 ? "rate_limited" : response.status === 401 || response.status === 403 ? "authentication_failed" : "provider_error",
      provider: provider.id, assets: [], total_hits: 0,
      error: response.error, rate_limit: response.rate_limit || null,
      retry_after_s: response.status === 429 ? (Number.parseInt(response.rate_limit && response.rate_limit.retry_after_s, 10) || 60) : null,
    };
    await recordSearch(db, query, failure);
    return failure;
  }
  const hits = Array.isArray(response.data.hits) ? response.data.hits : [];
  const seen = new Set();
  const assets = [];
  for (const hit of hits) {
    const asset = mapPixabayHit(hit, query.kind);
    if (!asset || seen.has(asset.provider_id)) continue;
    seen.add(asset.provider_id);
    assets.push(asset);
  }
  const result = {
    ok: true,
    provider: provider.id,
    kind: query.kind,
    query: query.q,
    filters: {
      orientation: query.orientation, order: query.order, category: query.category || null,
      image_type: query.kind === "image" ? query.image_type : null,
      video_type: query.kind === "video" ? query.video_type : null,
      min_width: query.min_width, min_height: query.min_height,
      safesearch: query.safesearch, page: query.page, per_page: query.per_page,
    },
    total: Number(response.data.total) || 0,
    total_hits: Number(response.data.totalHits) || 0,
    assets,
    deduplicated: hits.length - assets.length,
    rate_limit: response.rate_limit,
    license: provider.license,
    license_note: "Pixabay Content Licence. Attribution is not required by the API terms, but verify the current terms before commercial use and never redistribute the library as stock media.",
    cached: false,
    retrieved_at: nowSec(),
    latency_ms: response.latency_ms,
    attempts: response.attempts || 1,
  };
  await storeAssets(db, assets, result.retrieved_at);
  await recordSearch(db, query, result);
  return result;
}

/**
 * Copy one library asset into the R2 FILES bucket. Only a URL already recorded
 * against that provider asset is fetched, so the download target cannot be
 * supplied by a caller.
 */
export async function stageMediaAsset(env, db, input = {}) {
  const providerId = String(input.provider || "pixabay").trim().toLowerCase();
  const assetId = String(input.asset_id || input.provider_id || "").trim();
  if (!MEDIA_PROVIDERS[providerId]) throw new MediaError("Unknown media provider", 400);
  if (!assetId) throw new MediaError("asset_id is required", 400);
  if (!env.FILES) throw new MediaError("The R2 FILES binding is not configured", 503);
  const row = await db.prepare(
    "SELECT provider, provider_id, kind, page_url, download_url, license FROM media_assets WHERE provider = ? AND provider_id = ?"
  ).bind(providerId, assetId).first();
  if (!row) throw new MediaError("That asset is not in the media library; search for it first", 404);
  if (!isPixabayUrl(row.download_url)) throw new MediaError("The stored asset URL is not a trusted Pixabay host", 409);
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 30000);
  let res;
  try {
    res = await fetch(row.download_url, {
      headers: { accept: "image/*,video/*", "user-agent": "OpsHub-Media/1.0 (+https://github.com/ParadisLabs/opshub)" },
      signal: controller.signal,
      redirect: "follow",
    });
  } finally {
    clearTimeout(timer);
  }
  if (!res.ok) throw new MediaError("Asset download returned HTTP " + res.status, 502);
  const contentType = String(res.headers.get("content-type") || "").split(";")[0].trim().toLowerCase();
  if (!/^(image|video)\//.test(contentType)) {
    throw new MediaError("Asset download was not an image or a video (" + (contentType || "unknown") + ")", 415);
  }
  const declared = Number(res.headers.get("content-length") || 0);
  if (declared > MAX_STAGE_BYTES) throw new MediaError("Asset is larger than the 15 MiB staging limit", 413);
  const bytes = new Uint8Array(await res.arrayBuffer());
  if (bytes.byteLength > MAX_STAGE_BYTES) throw new MediaError("Asset is larger than the 15 MiB staging limit", 413);
  // Hash the stored bytes themselves so the object's checksum is verifiable later.
  const digest = await sha256Bytes(bytes);
  const ext = contentType === "image/jpeg" ? "jpg" : contentType === "image/png" ? "png"
    : contentType === "image/webp" ? "webp" : contentType === "video/mp4" ? "mp4"
    : contentType === "image/gif" ? "gif" : contentType.split("/")[1] || "bin";
  const key = "media/" + providerId + "/" + assetId.replace(/[^A-Za-z0-9_-]/g, "") + "-" + digest.slice(0, 12) + "." + ext;
  await env.FILES.put(key, bytes, {
    httpMetadata: { contentType },
    customMetadata: {
      sha256: digest, provider: providerId, provider_id: assetId,
      source_url: row.download_url, page_url: row.page_url || "",
      license: row.license || PIXABAY_LICENSE, staged_at: String(nowSec()),
    },
  });
  const staged = {
    id: crypto.randomUUID(), provider: providerId, provider_id: assetId, r2_key: key,
    sha256: digest, bytes: bytes.byteLength, content_type: contentType,
    source_url: row.download_url, page_url: row.page_url || "",
    license: row.license || PIXABAY_LICENSE, staged_at: nowSec(),
  };
  await db.prepare(
    "INSERT INTO media_staged (id, provider, provider_id, r2_key, sha256, bytes, content_type, source_url, page_url, license, staged_at) VALUES (?,?,?,?,?,?,?,?,?,?,?)"
  ).bind(staged.id, staged.provider, staged.provider_id, staged.r2_key, staged.sha256,
    staged.bytes, staged.content_type, staged.source_url, staged.page_url,
    staged.license, staged.staged_at).run();
  return {
    ok: true, ...staged,
    note: "Staged in the R2 FILES bucket with provenance. Nothing was published and no external platform was contacted.",
  };
}

export async function recordMediaHealth(db, observation) {
  if (!db) return;
  try {
    await ensureMediaTables(db);
    const existing = await db.prepare("SELECT provider FROM media_provider_health WHERE provider = ?").bind(observation.provider).first();
    if (existing) {
      await db.prepare(
        "UPDATE media_provider_health SET status = ?, latency_ms = ?, total_hits = ?, last_error = ?, checked_at = ?, successes = successes + ?, failures = failures + ? WHERE provider = ?"
      ).bind(observation.status, observation.latency_ms || null, observation.total_hits || 0,
        observation.last_error || null, nowSec(), observation.ok ? 1 : 0, observation.ok ? 0 : 1,
        observation.provider).run();
    } else {
      await db.prepare(
        "INSERT INTO media_provider_health (provider, status, latency_ms, total_hits, last_error, checked_at, successes, failures) VALUES (?,?,?,?,?,?,?,?)"
      ).bind(observation.provider, observation.status, observation.latency_ms || null,
        observation.total_hits || 0, observation.last_error || null, nowSec(),
        observation.ok ? 1 : 0, observation.ok ? 0 : 1).run();
    }
  } catch (_) {
    // Health bookkeeping never breaks the caller.
  }
}

/** Live check: one real search per configured media provider. No key is returned. */
export async function verifyMediaProviders(env, db) {
  const providers = [];
  for (const provider of Object.values(MEDIA_PROVIDERS)) {
    if (!configured(env, provider)) {
      providers.push({ provider: provider.id, label: provider.label, configured: false, status: "not_configured", missing_env: provider.keyEnv });
      continue;
    }
    const query = normaliseMediaQuery({ query: "mountains", kind: "image", per_page: 3, safesearch: true });
    const started = Date.now();
    const response = await fetchPixabay(env, query);
    const assets = response.ok
      ? (Array.isArray(response.data.hits) ? response.data.hits.map((hit) => mapPixabayHit(hit, "image")).filter(Boolean).slice(0, 3) : [])
      : [];
    const observation = {
      provider: provider.id,
      ok: response.ok === true && assets.length > 0,
      status: response.ok === true && assets.length > 0 ? "operational" : "failed",
      latency_ms: response.latency_ms || Date.now() - started,
      total_hits: Number(response.ok ? response.data.totalHits : 0) || 0,
      last_error: response.ok ? (assets.length ? null : "Pixabay returned no usable asset") : response.error,
    };
    await recordMediaHealth(db, observation);
    providers.push({
      provider: provider.id, label: provider.label, configured: true,
      status: observation.status, latency_ms: observation.latency_ms,
      total_hits: observation.total_hits,
      sample: assets[0] ? { id: assets[0].provider_id, page_url: assets[0].page_url, download_url: assets[0].download_url, license: assets[0].license } : null,
      error: observation.last_error,
    });
  }
  const operational = providers.filter((p) => p.status === "operational").map((p) => p.provider);
  return {
    checked_at: nowSec(), operational, verified: operational.length > 0,
    providers, license_note: "Results are cached in D1 for 24 hours as the Pixabay API terms require.",
    secrets_exposed: false,
  };
}

export async function mediaLibrary(db) {
  const searches = await db.prepare(
    "SELECT id, provider, kind, query, page, per_page, total_hits, result_count, status, error, created_at, fetched_at FROM media_searches ORDER BY created_at DESC LIMIT 12"
  ).all().catch(() => ({ results: [] }));
  const staged = await db.prepare(
    "SELECT id, provider, provider_id, r2_key, sha256, bytes, content_type, page_url, license, staged_at FROM media_staged ORDER BY staged_at DESC LIMIT 12"
  ).all().catch(() => ({ results: [] }));
  const assetCount = await db.prepare("SELECT COUNT(*) AS n FROM media_assets").first().catch(() => null);
  const health = await db.prepare(
    "SELECT provider, status, latency_ms, total_hits, last_error, checked_at, successes, failures FROM media_provider_health ORDER BY provider"
  ).all().catch(() => ({ results: [] }));
  return {
    searches: searches.results || [],
    staged: staged.results || [],
    library_assets: Number(assetCount && assetCount.n) || 0,
    health: health.results || [],
    cache_ttl_s: CACHE_TTL_S,
  };
}

/** Small D1-only summary for the dashboard snapshot. */
export async function mediaSnapshot(env, db) {
  try {
    await ensureMediaTables(db);
    const view = await mediaLibrary(db);
    return {
      providers: mediaProviderStatus(env),
      configured: mediaProviderStatus(env).filter((p) => p.configured).map((p) => p.provider),
      recent_searches: view.searches.slice(0, 5),
      staged: view.staged.slice(0, 5),
      library_assets: view.library_assets,
      health: view.health,
      cache_ttl_s: view.cache_ttl_s,
    };
  } catch (_) {
    return { providers: mediaProviderStatus(env), recent_searches: [], staged: [], library_assets: 0, health: [], cache_ttl_s: CACHE_TTL_S };
  }
}
