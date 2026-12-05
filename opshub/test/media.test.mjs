/**
 * Media library gateway regression suite.
 *
 * Covers query validation, Pixabay response mapping, the 24-hour D1 cache,
 * credential failures that must not leak the key, R2 staging provenance and the
 * dashboard wiring. Network is always stubbed; no provider is contacted.
 */
import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";

const app = (await import("../worker/index.js")).default;
const {
  CACHE_TTL_S,
  MediaError,
  ensureMediaTables,
  isPixabayUrl,
  mapPixabayHit,
  normaliseMediaQuery,
  searchMedia,
  stageMediaAsset,
  verifyMediaProviders,
  mediaLibrary,
} = await import("../worker/media.js");

function d1(sqlite) {
  return {
    prepare(sql) {
      const stmt = sqlite.prepare(sql);
      const make = (params) => ({
        bind: (...more) => make([...params, ...more]),
        run: async () => ({ meta: { changes: Number(stmt.run(...params).changes) } }),
        first: async () => {
          const row = stmt.get(...params);
          return row === undefined ? null : row;
        },
        all: async () => ({ results: stmt.all(...params) }),
      });
      return make([]);
    },
  };
}

function stubFetch(handler) {
  const previous = globalThis.fetch;
  globalThis.fetch = handler;
  return () => { globalThis.fetch = previous; };
}

const AUTH = { authorization: "Basic b3BlcmF0b3I6ZGFzaGJvYXJkLXRlc3QtcGFzc3dvcmQ=" };

const imageHit = (id = 101) => ({
  id,
  pageURL: "https://pixabay.com/photos/mountain-sunrise-" + id + "/",
  tags: "mountain, sunrise, landscape",
  previewURL: "https://cdn.pixabay.com/photo/2024/01/01/" + id + "-150.jpg",
  webformatURL: "https://cdn.pixabay.com/photo/2024/01/01/" + id + "-640.jpg",
  largeImageURL: "https://cdn.pixabay.com/photo/2024/01/01/" + id + "-1280.jpg",
  imageWidth: 4000, imageHeight: 3000,
  views: 1200, downloads: 430, likes: 55,
  user: "alpine", user_id: 42,
});

const videoHit = (id = 7, pictureId = 555) => ({
  id,
  pageURL: "https://pixabay.com/videos/ocean-waves-" + id + "/",
  tags: "ocean, waves",
  picture_id: pictureId,
  duration: 21,
  videos: {
    large: { url: "https://cdn.pixabay.com/video/2024/01/01/" + id + "-large.mp4", width: 1920, height: 1080, size: 900000 },
    tiny: { url: "https://cdn.pixabay.com/video/2024/01/01/" + id + "-tiny.mp4", width: 640, height: 360, size: 60000 },
  },
  views: 90, downloads: 12, likes: 3,
  user: "waves", user_id: 77,
});

describe("media query validation", () => {
  test("normalises filters and clamps paging", () => {
    const q = normaliseMediaQuery({ query: "mountain sunrise", kind: "video", orientation: "vertical", per_page: 500, page: 0, order: "latest" });
    assert.equal(q.kind, "video");
    assert.equal(q.per_page, 50);
    assert.equal(q.page, 1);
    assert.equal(q.order, "latest");
    assert.equal(q.orientation, "vertical");
    assert.equal(q.safesearch, true);
  });

  test("rejects a search with no query and no category", () => {
    assert.throws(() => normaliseMediaQuery({}), (e) => e instanceof MediaError && e.status === 400);
  });

  test("rejects an unknown category instead of searching something else", () => {
    assert.throws(() => normaliseMediaQuery({ query: "x", category: "nonsense" }), /category must be one of/);
  });

  test("the cache key is stable for identical filters only", () => {
    const a = normaliseMediaQuery({ query: "sea", kind: "image" });
    const b = normaliseMediaQuery({ query: "sea", kind: "image", per_page: 3 });
    const c = normaliseMediaQuery({ query: "sea", kind: "image", per_page: 12 });
    assert.equal(a.cache_key, c.cache_key);
    assert.notEqual(a.cache_key, b.cache_key);
  });
});

describe("pixabay response mapping", () => {
  test("maps an image hit with a licence and source page", () => {
    const asset = mapPixabayHit(imageHit(), "image");
    assert.equal(asset.provider, "pixabay");
    assert.equal(asset.provider_id, "101");
    assert.equal(asset.kind, "image");
    assert.match(asset.download_url, /^https:\/\/cdn\.pixabay\.com\//);
    assert.equal(asset.width, 4000);
    assert.equal(asset.author, "alpine");
    assert.equal(asset.license, "Pixabay Content Licence");
  });

  test("maps a video hit to its largest available file", () => {
    const asset = mapPixabayHit(videoHit(), "video");
    assert.match(asset.download_url, /-large\.mp4$/);
    assert.equal(asset.width, 1920);
    assert.equal(asset.duration, 21);
  });

  test("drops a hit whose only URL is not a trusted host", () => {
    const broken = imageHit();
    broken.largeImageURL = "https://evil.example.com/x.jpg";
    broken.webformatURL = "https://evil.example.com/y.jpg";
    broken.previewURL = "https://evil.example.com/z.jpg";
    assert.equal(mapPixabayHit(broken, "image"), null);
    assert.equal(isPixabayUrl("http://cdn.pixabay.com/x.jpg"), false);
    assert.equal(isPixabayUrl("https://pixabay.com.evil.test/x.jpg"), false);
  });
});

describe("pixabay search", () => {
  test("reports not_configured instead of pretending to search", async () => {
    const db = d1(new DatabaseSync(":memory:"));
    await ensureMediaTables(db);
    const result = await searchMedia({}, db, { query: "mountains" });
    assert.equal(result.ok, false);
    assert.equal(result.status, "not_configured");
    assert.equal(result.missing_env, "PIXABAY_API");
    assert.deepEqual(result.assets, []);
  });

  test("returns mapped assets and then serves the identical search from D1", async () => {
    const sqlite = new DatabaseSync(":memory:");
    const db = d1(sqlite);
    await ensureMediaTables(db);
    let calls = 0;
    const restore = stubFetch(async (url) => {
      calls += 1;
      assert.match(String(url), /pixabay\.com\/api\/\?/);
      assert.match(String(url), /key=test-key/);
      return new Response(JSON.stringify({ total: 500, totalHits: 2, hits: [imageHit(1), imageHit(2)] }), {
        status: 200,
        headers: { "content-type": "application/json", "x-ratelimit-remaining": "99" },
      });
    });
    try {
      const first = await searchMedia({ PIXABAY_API: "test-key" }, db, { query: "mountain sunrise" });
      assert.equal(first.ok, true);
      assert.equal(first.assets.length, 2);
      assert.equal(first.cached, false);
      assert.equal(first.license, "Pixabay Content Licence");
      assert.ok(first.retrieved_at > 0);
      assert.equal(calls, 1);

      const second = await searchMedia({ PIXABAY_API: "test-key" }, db, { query: "mountain sunrise" });
      assert.equal(second.cached, true);
      assert.equal(second.assets.length, 2);
      assert.equal(calls, 1, "an identical search inside the cache window must not call Pixabay again");
      assert.ok(second.cache_age_s < CACHE_TTL_S);

      const assets = sqlite.prepare("SELECT COUNT(*) AS n FROM media_assets").get();
      assert.equal(Number(assets.n), 2, "assets are deduplicated into the library");
      const stored = await mediaLibrary(db);
      assert.equal(stored.searches.length, 1);
      assert.equal(stored.library_assets, 2);
    } finally { restore(); }
  });

  test("an invalid key is reported without echoing the key", async () => {
    const db = d1(new DatabaseSync(":memory:"));
    await ensureMediaTables(db);
    const restore = stubFetch(async () => new Response("Invalid API key: super-secret-key", { status: 401 }));
    try {
      const result = await searchMedia({ PIXABAY_API: "super-secret-key" }, db, { query: "mountains" });
      assert.equal(result.ok, false);
      assert.equal(result.status, "authentication_failed");
      assert.ok(!JSON.stringify(result).includes("super-secret-key"), "the key must be scrubbed from the error");
      assert.match(result.error, /rejected the API key/);
    } finally { restore(); }
  });

  test("verifyMediaProviders performs a real search and records health", async () => {
    const db = d1(new DatabaseSync(":memory:"));
    await ensureMediaTables(db);
    const restore = stubFetch(async () => new Response(JSON.stringify({ totalHits: 4, hits: [imageHit(9)] }), {
      status: 200, headers: { "content-type": "application/json" },
    }));
    try {
      const result = await verifyMediaProviders({ PIXABAY_API: "test-key" }, db);
      assert.deepEqual(result.operational, ["pixabay"]);
      assert.equal(result.verified, true);
      assert.equal(result.providers[0].sample.id, "9");
      assert.equal(result.secrets_exposed, false);
      const health = await db.prepare("SELECT status, successes FROM media_provider_health WHERE provider = 'pixabay'").first();
      assert.equal(health.status, "operational");
      assert.equal(Number(health.successes), 1);
    } finally { restore(); }
  });
});

describe("asset staging", () => {
  test("refuses an asset that was never searched", async () => {
    const db = d1(new DatabaseSync(":memory:"));
    await ensureMediaTables(db);
    await assert.rejects(() => stageMediaAsset({ FILES: {} }, db, { asset_id: "999" }), /not in the media library/);
  });

  test("refuses to stage without the R2 binding", async () => {
    const sqlite = new DatabaseSync(":memory:");
    const db = d1(sqlite);
    await ensureMediaTables(db);
    sqlite.prepare("INSERT INTO media_assets (provider, provider_id, kind, page_url, download_url, license, first_seen_at, last_seen_at) VALUES (?,?,?,?,?,?,?,?)")
      .run("pixabay", "5", "image", "https://pixabay.com/photos/x-5/", "https://cdn.pixabay.com/x-5.jpg", "Pixabay Content Licence", 1, 1);
    await assert.rejects(() => stageMediaAsset({}, db, { asset_id: "5" }), /FILES binding is not configured/);
  });

  test("stages the stored download URL into R2 with a verifiable hash", async () => {
    const sqlite = new DatabaseSync(":memory:");
    const db = d1(sqlite);
    await ensureMediaTables(db);
    sqlite.prepare("INSERT INTO media_assets (provider, provider_id, kind, page_url, download_url, license, first_seen_at, last_seen_at) VALUES (?,?,?,?,?,?,?,?)")
      .run("pixabay", "1", "image", "https://pixabay.com/photos/mountain-1/", "https://cdn.pixabay.com/mountain-1.jpg", "Pixabay Content Licence", 1, 1);
    const puts = [];
    const FILES = { put: async (key, bytes, options) => { puts.push({ key, bytes, options }); } };
    const restore = stubFetch(async (url) => {
      assert.equal(String(url), "https://cdn.pixabay.com/mountain-1.jpg");
      return new Response(new Uint8Array([1, 2, 3, 4]), {
        status: 200, headers: { "content-type": "image/jpeg", "content-length": "4" },
      });
    });
    try {
      const staged = await stageMediaAsset({ PIXABAY_API: "test-key", FILES }, db, { asset_id: "1" });
      assert.match(staged.r2_key, /^media\/pixabay\/1-[a-f0-9]{12}\.jpg$/);
      assert.equal(staged.bytes, 4);
      assert.match(staged.sha256, /^[a-f0-9]{64}$/);
      assert.equal(staged.license, "Pixabay Content Licence");
      assert.equal(puts.length, 1);
      assert.equal(puts[0].options.customMetadata.source_url, "https://cdn.pixabay.com/mountain-1.jpg");
      const row = sqlite.prepare("SELECT r2_key, sha256 FROM media_staged WHERE provider_id = '1'").get();
      assert.equal(row.r2_key, staged.r2_key);
    } finally { restore(); }
  });
});

describe("dashboard media surface", () => {
  test("every media control is rendered with a handler and the routes require auth", async () => {
    const res = await app.request("/dashboard", { headers: AUTH }, {
      DB: d1(new DatabaseSync(":memory:")), DASHBOARD_PASSWORD: "dashboard-test-password",
    });
    const html = await res.text();
    for (const view of ["media"]) {
      assert.ok(html.includes('data-view-target="' + view + '"'), "missing nav tab: " + view);
      assert.ok(html.includes('data-view="' + view + '"'), "missing panel: " + view);
    }
    for (const id of ["media-search", "media-verify", "media-query", "media-results", "media-staged"]) {
      assert.ok(html.includes('id="' + id + '"'), "missing media control: " + id);
    }
    assert.ok(html.includes('byId("media-search").addEventListener'));
    assert.ok(html.includes('byId("media-verify").addEventListener'));

    const unauth = await app.request("/dashboard/media", { method: "POST" }, {
      DB: d1(new DatabaseSync(":memory:")), DASHBOARD_PASSWORD: "dashboard-test-password",
    });
    assert.equal(unauth.status, 401, "the media route must stay behind dashboard auth");
  });

  test("an unconfigured provider answers 503 rather than an empty result set", async () => {
    const res = await app.request("/dashboard/media", {
      method: "POST", headers: { ...AUTH, "content-type": "application/json" },
      body: JSON.stringify({ query: "mountains" }),
    }, { DB: d1(new DatabaseSync(":memory:")), DASHBOARD_PASSWORD: "dashboard-test-password" });
    assert.equal(res.status, 503);
    const body = await res.json();
    assert.equal(body.status, "not_configured");
    assert.equal(body.missing_env, "PIXABAY_API");
  });
});

describe("pixabay rate limiting", () => {
  test("a 429 is reported as rate_limited, not as a successful search", async () => {
    const db = d1(new DatabaseSync(":memory:"));
    await ensureMediaTables(db);
    const restore = stubFetch(async () => new Response("API rate limit exceeded", {
      status: 429, headers: { "retry-after": "30" },
    }));
    try {
      const result = await searchMedia({ PIXABAY_API: "test-key" }, db, { query: "rate limited query" });
      assert.equal(result.ok, false);
      assert.equal(result.status, "rate_limited");
      assert.equal(result.retry_after_s, 30);
      assert.equal(result.assets.length, 0);
    } finally { restore(); }
  });
});
