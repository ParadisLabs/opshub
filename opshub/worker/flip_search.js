/**
 * Business Flip discovery: explicit operator searches and assisted import.
 *
 * Two providers exist and both are honest about what they do:
 *
 *   apify-facebook-marketplace
 *     The existing Apify actor. A search runs only when the operator asks for
 *     one; OpsHub dispatches it to the engine, which makes the real provider
 *     call inside the monthly result cap. OpsHub itself never calls Apify.
 *
 *   facebook-marketplace-session
 *     User-controlled research. OpsHub builds the Marketplace search URL and
 *     the operator reads it in their own browser. OpsHub does not scrape a
 *     logged-in session, extract cookies, solve CAPTCHAs or ask for a Facebook
 *     password. The operator imports a listing explicitly.
 *
 * An import stores the listing and its original URL. It never prices it: the
 * existing evidence engine needs three fresh completed-sale comps, and an
 * asking price is never sold-comp evidence.
 */

export const PROVIDER_APIFY = "apify-facebook-marketplace";
export const PROVIDER_SESSION = "facebook-marketplace-session";
export const PROVIDERS = [PROVIDER_APIFY, PROVIDER_SESSION];

export const CATEGORIES = [
  "electronics", "furniture", "tools", "bikes", "photography",
  "appliances", "instruments", "vehicles", "other",
];
const FILTER_KEYS = ["condition", "sort", "days_listed", "radius_km"];
const DEFAULT_RESULTS_CAP = 12;
const MAX_RESULTS_CAP = 40;
const MAX_HISTORY = 40;

export const SEARCH_DDL = [
  `CREATE TABLE IF NOT EXISTS flip_searches (
     id TEXT PRIMARY KEY,
     provider TEXT NOT NULL,
     status TEXT NOT NULL,
     query TEXT NOT NULL,
     city TEXT NOT NULL,
     area TEXT NOT NULL DEFAULT '',
     category TEXT NOT NULL DEFAULT '',
     min_price REAL,
     max_price REAL,
     filters TEXT NOT NULL DEFAULT '{}',
     results_cap INTEGER NOT NULL DEFAULT ${DEFAULT_RESULTS_CAP},
     requested_by TEXT NOT NULL DEFAULT 'operator',
     requested_at INTEGER NOT NULL,
     finished_at INTEGER,
     provider_called INTEGER NOT NULL DEFAULT 0,
     results INTEGER NOT NULL DEFAULT 0,
     error TEXT NOT NULL DEFAULT '',
     retryable INTEGER NOT NULL DEFAULT 1,
     owner_action TEXT NOT NULL DEFAULT '',
     search_url TEXT NOT NULL DEFAULT ''
   )`,
];

export async function ensureFlipSearchTables(db) {
  for (const sql of SEARCH_DDL) await db.prepare(sql).run();
}

const nowSec = () => Math.floor(Date.now() / 1000);

export function slug(text, limit = 80) {
  return String(text || "").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, limit);
}

function finiteNumber(value, name, errors, { min = 0, max = 1e9 } = {}) {
  if (value == null || value === "") return null;
  const number = Number(value);
  if (!Number.isFinite(number)) {
    errors.push(name + " must be a number");
    return null;
  }
  if (number < min || number > max) {
    errors.push(name + " must be between " + min + " and " + max);
    return null;
  }
  return number;
}

/** Validate one operator search. The dashboard must pass this before dispatch. */
export function normalizeSearchRequest(body = {}) {
  const errors = [];
  const query = String(body.query || "").trim().slice(0, 120);
  const city = slug(body.city, 80);
  const area = String(body.area || "").trim().slice(0, 120);
  const category = String(body.category || "").trim().toLowerCase().slice(0, 40);
  const provider = String(body.provider || PROVIDER_APIFY).trim().toLowerCase().slice(0, 60);

  if (!query) errors.push("a search keyword or product name is required");
  if (!city) errors.push("a city or location is required (for example 'Miami')");
  if (category && !CATEGORIES.includes(category)) {
    errors.push("category must be one of: " + CATEGORIES.join(", "));
  }
  if (!PROVIDERS.includes(provider)) {
    errors.push("provider must be one of: " + PROVIDERS.join(", "));
  }
  const minPrice = finiteNumber(body.min_price, "min_price", errors);
  const maxPrice = finiteNumber(body.max_price, "max_price", errors);
  if (minPrice != null && maxPrice != null && minPrice > maxPrice) {
    errors.push("min_price must be lower than max_price");
  }
  let resultsCap = DEFAULT_RESULTS_CAP;
  if (body.results_cap != null && body.results_cap !== "") {
    const value = finiteNumber(body.results_cap, "results_cap", errors, { min: 1, max: MAX_RESULTS_CAP });
    if (value != null) resultsCap = Math.trunc(value);
  }
  const rawFilters = body.filters && typeof body.filters === "object" ? body.filters : {};
  const filters = {};
  for (const key of FILTER_KEYS) {
    const value = rawFilters[key];
    if (value == null || value === "") continue;
    filters[key] = String(value).trim().slice(0, 40);
  }

  return {
    ok: errors.length === 0,
    errors,
    request: {
      query, city, area, category, provider,
      min_price: minPrice, max_price: maxPrice,
      results_cap: resultsCap, filters,
    },
  };
}

export function marketplaceSearchUrl(request = {}) {
  const city = slug(request.city, 80);
  return "https://www.facebook.com/marketplace/" + city +
    "/search?query=" + encodeURIComponent(String(request.query || ""));
}

/** What the dashboard may honestly offer right now. */
export function providerCatalogue(env = {}) {
  // The provider credential belongs to Flip Broker, not the OpsHub Worker.
  // OpsHub can only establish whether it can dispatch the manual request;
  // the engine checks APIFY_TOKEN and its budget before making any paid call.
  const dispatchReady = !!String(env.HUB_GITHUB_TOKEN || "").trim();
  return [
    {
      id: PROVIDER_APIFY,
      name: "Facebook Marketplace (Apify actor)",
      mode: "manual search only",
      enabled: dispatchReady,
      credential_present: null,
      engine_credential_managed: true,
      dispatch_ready: dispatchReady,
      paid: true,
      reason: dispatchReady
        ? "OpsHub can dispatch an explicit search. Flip Broker validates its own APIFY_TOKEN and monthly result cap before any paid provider call."
        : "HUB_GITHUB_TOKEN is not configured, so OpsHub cannot dispatch a search. Nothing is searched.",
    },
    {
      id: PROVIDER_SESSION,
      name: "Marketplace research session (your browser)",
      mode: "user controlled",
      enabled: true,
      credential_present: true,
      paid: false,
      reason: "OpsHub opens the Marketplace search for you. You choose the listings to import. No scraping, no password, no cookie access.",
    },
  ];
}

function searchView(row) {
  if (!row) return null;
  let filters = {};
  try { filters = JSON.parse(row.filters || "{}"); } catch (_) { filters = {}; }
  return {
    id: row.id,
    provider: row.provider,
    status: row.status,
    query: row.query,
    city: row.city,
    area: row.area || "",
    category: row.category || "",
    min_price: row.min_price,
    max_price: row.max_price,
    filters,
    results_cap: Number(row.results_cap || DEFAULT_RESULTS_CAP),
    requested_by: row.requested_by,
    requested_at: Number(row.requested_at || 0),
    finished_at: row.finished_at ? Number(row.finished_at) : null,
    provider_called: Number(row.provider_called || 0) === 1,
    results: Number(row.results || 0),
    error: row.error || "",
    retryable: Number(row.retryable || 0) === 1,
    owner_action: row.owner_action || "",
    search_url: row.search_url || "",
  };
}

export async function createSearch(db, request, {
  status, providerCalled = false, results = 0, error = "", retryable = true,
  ownerAction = "", searchUrl = "", actor = "operator", finished = false,
} = {}) {
  await ensureFlipSearchTables(db);
  const id = "flipsearch-" + nowSec() + "-" + crypto.randomUUID().slice(0, 8);
  const at = nowSec();
  await db.prepare(
    "INSERT INTO flip_searches (id, provider, status, query, city, area, category, min_price, max_price, filters, results_cap, requested_by, requested_at, finished_at, provider_called, results, error, retryable, owner_action, search_url) " +
    "VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)",
  ).bind(
    id, request.provider, status, request.query, request.city, request.area || "",
    request.category || "", request.min_price, request.max_price,
    JSON.stringify(request.filters || {}), request.results_cap,
    String(actor || "operator").slice(0, 80), at, finished ? at : null,
    providerCalled ? 1 : 0, Number(results) || 0, String(error || "").slice(0, 400),
    retryable ? 1 : 0, String(ownerAction || "").slice(0, 300),
    String(searchUrl || "").slice(0, 500),
  ).run();
  const row = await db.prepare("SELECT * FROM flip_searches WHERE id = ?").bind(id).first();
  return searchView(row);
}

/** The engine accepted the request. It is not finished and no result is claimed. */
export async function markSearchDispatched(db, searchId) {
  const id = String(searchId || "").trim();
  if (!id) return null;
  await ensureFlipSearchTables(db);
  await db.prepare("UPDATE flip_searches SET status = 'dispatched' WHERE id = ?").bind(id).run();
  const row = await db.prepare("SELECT * FROM flip_searches WHERE id = ?").bind(id).first();
  return searchView(row);
}

/** Engine feedback lands here; a search is only "completed" when it really ran. */
export async function finishSearch(db, searchId, {
  status, results = 0, error = "", retryable = false, providerCalled = true,
} = {}) {
  const id = String(searchId || "").trim();
  if (!id) return null;
  await ensureFlipSearchTables(db);
  const existing = await db.prepare("SELECT * FROM flip_searches WHERE id = ?").bind(id).first();
  if (!existing) return null;
  await db.prepare(
    "UPDATE flip_searches SET status = ?, finished_at = ?, provider_called = ?, results = ?, error = ?, retryable = ? WHERE id = ?",
  ).bind(String(status || "completed").slice(0, 40), nowSec(), providerCalled ? 1 : 0,
    Number(results) || 0, String(error || "").slice(0, 400), retryable ? 1 : 0, id).run();
  const row = await db.prepare("SELECT * FROM flip_searches WHERE id = ?").bind(id).first();
  return searchView(row);
}

export async function listSearches(db, limit = 12) {
  const capped = Math.max(1, Math.min(MAX_HISTORY, Number(limit) || 12));
  try {
    const rows = await db.prepare(
      "SELECT * FROM flip_searches ORDER BY requested_at DESC LIMIT " + capped,
    ).all();
    return (rows.results || []).map(searchView);
  } catch (_) {
    return [];
  }
}

const SUPPORTED_CURRENCIES = ["USD"];

/** Validate an operator-imported listing before it becomes a stored deal. */
export function normalizeImport(body = {}) {
  const errors = [];
  const title = String(body.title || "").trim().slice(0, 140);
  const url = String(body.url || "").trim();
  const price = Number(body.price);
  const currency = String(body.currency || "USD").trim().toUpperCase();
  if (!title) errors.push("the listing title is required");
  if (!Number.isFinite(price) || price <= 0) errors.push("the asking price must be a positive number");
  if (!SUPPORTED_CURRENCIES.includes(currency)) {
    errors.push("only " + SUPPORTED_CURRENCIES.join(", ") + " listings can be evaluated");
  }
  let host = "";
  try {
    const parsed = new URL(url);
    if (parsed.protocol !== "https:") errors.push("the listing URL must start with https://");
    host = parsed.hostname.toLowerCase();
  } catch (_) {
    errors.push("the listing URL is not a valid https URL");
  }
  if (host && !(host === "facebook.com" || host.endsWith(".facebook.com"))) {
    errors.push("import a Facebook Marketplace listing URL (facebook.com)");
  }
  return {
    ok: errors.length === 0,
    errors,
    listing: {
      title, url, price, currency,
      city: String(body.city || "").trim().slice(0, 80),
      provider: String(body.provider || PROVIDER_SESSION).slice(0, 60),
      search_id: String(body.search_id || "").slice(0, 80),
    },
  };
}

/**
 * Store an operator-selected listing as a deal in the existing event stream.
 * No comps, no price claim: the evidence engine marks it unpriced until real
 * completed sales exist.
 */
export async function importListing(db, body = {}, { actor = "operator" } = {}) {
  const checked = normalizeImport(body);
  if (!checked.ok) return { ok: false, status: 400, errors: checked.errors, error: checked.errors.join("; ") };
  const listing = checked.listing;
  await ensureFlipSearchTables(db);
  const occurredAt = nowSec();
  const match = listing.url.match(/\/item\/(\d+)/);
  const dealId = match ? match[1] : "import-" + occurredAt + "-" + crypto.randomUUID().slice(0, 6);
  const event = {
    schema_version: 1,
    event_id: "flip-import-" + dealId + "-" + occurredAt,
    type: "flip.deal_found",
    source: "operator-import",
    deal_id: dealId,
    title: listing.title,
    asking: listing.price,
    currency: listing.currency,
    city: listing.city,
    url: listing.url,
    provider: listing.provider,
    search_id: listing.search_id,
    imported_by: String(actor || "operator").slice(0, 80),
    imported_at: occurredAt,
    occurred_at: occurredAt,
    note: "Operator imported this listing from a Marketplace research session. No comps are attached and no provider was scraped.",
    comps_evidence: [],
  };
  const result = await db.prepare(
    "INSERT OR IGNORE INTO events (event_id, type, payload, received_at) VALUES (?,?,?,?)",
  ).bind(event.event_id, event.type, JSON.stringify(event), occurredAt).run();
  return {
    ok: true,
    duplicate: !Number(result.meta && result.meta.changes),
    deal_id: dealId,
    event,
    listing,
    message: Number(result.meta && result.meta.changes)
      ? "Listing imported and stored. It stays unpriced until fresh sold comps exist; nothing was purchased or sent."
      : "This listing is already imported. Nothing changed.",
  };
}
