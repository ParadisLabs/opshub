/**
 * OSINT workspace: provenance, reliability rules and honest failures.
 * No network: global fetch is replaced with a URL router per test.
 */
import { test, describe, beforeEach, afterEach } from "node:test";
import { DatabaseSync } from "node:sqlite";
import assert from "node:assert/strict";
import {
  ensureOsintTables, getInvestigation, importFindings, listInvestigations, normaliseTarget,
  reliabilityFor, renderReport, runInvestigation,
} from "../worker/osint.js";

const realFetch = globalThis.fetch;

function d1(sqlite) {
  return {
    prepare(sql) {
      const stmt = sqlite.prepare(sql);
      const make = (params) => ({
        bind: (...more) => make([...params, ...more]),
        run: async () => {
          const result = stmt.run(...params);
          return { meta: { changes: Number(result.changes) } };
        },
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

function router(routes) {
  return async (url) => {
    const text = String(url);
    for (const [pattern, handler] of routes) {
      if (text.includes(pattern)) {
        const value = typeof handler === "function" ? handler(text) : handler;
        if (value && value.__status) {
          return { ok: false, status: value.__status, json: async () => ({}), text: async () => "" };
        }
        return {
          ok: true, status: 200, url: text,
          headers: { get: (name) => (value && value.__headers ? value.__headers[name.toLowerCase()] : null) },
          json: async () => value,
          text: async () => (typeof value === "string" ? value : JSON.stringify(value)),
        };
      }
    }
    return { ok: false, status: 404, json: async () => ({}), text: async () => "" };
  };
}

describe("targets and reliability", () => {
  test("a domain is reduced to a hostname", () => {
    assert.deepEqual(normaliseTarget("domain", "https://Example.com/path?x=1"), { ok: true, target: "example.com" });
    assert.equal(normaliseTarget("domain", "not a domain").ok, false);
  });

  test("a username with spaces is refused", () => {
    assert.equal(normaliseTarget("username", "two words").ok, false);
    assert.equal(normaliseTarget("username", "valid_name-1").ok, true);
  });

  test("reliability follows the published rule", () => {
    assert.equal(reliabilityFor("https://www.sec.gov/x").label, "high");
    assert.equal(reliabilityFor("https://doi.org/10.1/x").label, "high");
    assert.equal(reliabilityFor("https://en.wikipedia.org/wiki/X").label, "medium");
    assert.equal(reliabilityFor("https://github.com/someone").label, "low");
    assert.equal(reliabilityFor("https://random-blog.example/x").label, "low");
  });
});

describe("domain investigation", () => {
  let sqlite, db;
  beforeEach(async () => {
    sqlite = new DatabaseSync(":memory:");
    db = d1(sqlite);
    await ensureOsintTables(db);
    globalThis.fetch = router([
      ["cloudflare-dns.com", (url) => url.includes("type=A")
        ? { Answer: [{ name: "example.com", type: 1, TTL: 60, data: "93.184.216.34" }] }
        : { Answer: [] }],
      ["data.iana.org/rdap/dns.json", { services: [[["com"], ["https://rdap.example/rdap/"]]] }],
      ["rdap.example/rdap/domain/example.com", {
        events: [{ eventAction: "registration", eventDate: "1995-08-14T04:00:00Z" }],
        status: ["client transfer prohibited"],
        entities: [{ roles: ["registrar"], vcardArray: [null, [["fn", {}, "text", "Example Registrar"]]] }],
        nameservers: [{ ldhName: "A.IANA-SERVERS.NET" }],
      }],
      ["crt.sh", [{ name_value: "example.com\nexample.com", not_before: "2026-01-01T00:00:00", issuer_name: "Test CA" }]],
      ["https://example.com/", "<html><head><title>Example Domain</title></head><body>hello</body></html>"],
      ["archive.org/wayback/available", { archived_snapshots: { closest: { available: true, status: "200", url: "http://web.archive.org/web/20261215080105/https://example.com/", timestamp: "20261215080105" } } }],
    ]);
  });
  afterEach(() => { globalThis.fetch = realFetch; sqlite.close(); });

  test("stores findings with URL, hash, reliability and a timeline", async () => {
    const result = await runInvestigation({}, db, { type: "domain", target: "example.com" });
    assert.equal(result.ok, true);
    assert.equal(result.status, "complete");
    const inv = await getInvestigation(db, result.id);
    assert.ok(inv.findings.length >= 4);
    for (const finding of inv.findings) {
      assert.match(finding.sha256, /^[0-9a-f]{64}$/);
      assert.ok(finding.url.startsWith("https://"));
      assert.ok(finding.retrieved_at > 0);
      assert.ok(["high", "medium", "low"].includes(finding.reliability));
    }
    const dns = inv.findings.find((f) => f.kind === "dns" && f.label.startsWith("A"));
    assert.match(dns.detail, /93\.184\.216\.34/);
    const registration = inv.findings.find((f) => f.kind === "registration");
    assert.match(registration.detail, /Example Registrar/);
    // Registration (1995) and the newest certificate (2026) both carry a date.
    assert.equal(inv.timeline.length, 2);
    assert.match(inv.timeline[0].date, /^1995-08-14/);
    assert.match(inv.timeline[1].date, /^2026-01-01/);
    const report = renderReport(inv);
    assert.match(report, /# OSINT report: example\.com/);
    assert.match(report, /Record hash \(SHA-256\)/);
    assert.match(report, /## Timeline/);
  });

  test("a provider failure is recorded, not hidden", async () => {
    globalThis.fetch = router([
      ["cloudflare-dns.com", { Answer: [] }],
      ["data.iana.org/rdap/dns.json", { services: [] }],
      ["crt.sh", { __status: 503 }],
      ["https://example.com/", { __status: 500 }],
    ]);
    const result = await runInvestigation({}, db, { type: "domain", target: "example.com" });
    const inv = await getInvestigation(db, result.id);
    const failures = inv.findings.filter((f) => f.kind === "source_failure");
    assert.ok(failures.length >= 2);
    assert.equal(result.status, "partial");
  });

  test("a busy crt.sh falls back to Cert Spotter instead of hiding certificates", async () => {
    globalThis.fetch = router([
      ["cloudflare-dns.com", { Answer: [] }],
      ["data.iana.org/rdap/dns.json", { services: [] }],
      ["crt.sh", { __status: 502 }],
      ["api.certspotter.com", [{ dns_names: ["example.com", "www.example.com"], not_before: "2026-11-01T00:00:00Z", issuer: { friendly_name: "Test CA" } }]],
      ["https://example.com/", "<html><head><title>Example Domain</title></head></html>"],
    ]);
    const result = await runInvestigation({}, db, { type: "domain", target: "example.com" });
    assert.equal(result.ok, true);
    const inv = await getInvestigation(db, result.id);
    const cert = inv.findings.find((f) => f.kind === "certificate");
    assert.ok(cert, "the second log supplied the certificates");
    assert.match(cert.url, /api\.certspotter\.com/);
    assert.match(cert.detail, /via certspotter/);
    assert.equal(cert.reliability, "high");
    assert.equal(cert.data.provider, "certspotter");
    assert.equal(inv.findings.filter((f) => f.kind === "source_failure" && f.label === "Certificates").length, 0);
  });

  test("history lists the investigation", async () => {
    await runInvestigation({}, db, { type: "domain", target: "example.com" });
    const list = await listInvestigations(db);
    assert.equal(list.length, 1);
    assert.equal(list[0].target, "example.com");
  });
});

describe("username investigation", () => {
  let sqlite, db;
  beforeEach(async () => {
    sqlite = new DatabaseSync(":memory:");
    db = d1(sqlite);
    await ensureOsintTables(db);
  });
  afterEach(() => { globalThis.fetch = realFetch; sqlite.close(); });

  test("a present profile and an absent profile are both recorded", async () => {
    globalThis.fetch = router([
      ["api.github.com/users/octocat", { login: "octocat", html_url: "https://github.com/octocat", public_repos: 8, created_at: "2011-01-25T18:44:36Z" }],
      ["hn.algolia.com", { __status: 404 }],
      ["keybase.io", { status: { code: 0 }, them: { id: "abc", basics: { ctime: 1573895176 } } }],
      ["gitlab.com/api/v4/users", []],
      ["codeberg.org", { __status: 404 }],
      ["dev.to/api/users", { username: "octocat", name: "Jose" }],
      ["hub.docker.com", { __status: 404 }],
      ["https://t.me/octocat", "<html><head><title>Telegram: View @octocat</title></head><body><div class=\"tgme_page_title\">Octo</div></body></html>"],
      ["mastodon.social/api/v1/accounts/lookup", { username: "octocat", display_name: "Octo", url: "https://mastodon.social/@octocat", created_at: "2020-01-01T00:00:00.000Z", followers_count: 3 }],
    ]);
    const result = await runInvestigation({}, db, { type: "username", target: "octocat" });
    assert.equal(result.ok, true);
    const inv = await getInvestigation(db, result.id);
    assert.ok(inv.findings.some((f) => f.kind === "profile_present" && f.label === "GitHub account"));
    assert.ok(inv.findings.some((f) => f.kind === "profile_absent" && f.label === "Hacker News"));
    assert.ok(inv.findings.some((f) => f.kind === "profile_present" && f.label === "Keybase account"));
    // Each extra public profile endpoint reports a link, and an empty GitLab
    // answer is recorded as absent, not as a failure.
    const devto = inv.findings.find((f) => f.label === "DEV Community account");
    assert.equal(devto.kind, "profile_present");
    assert.equal(devto.url, "https://dev.to/octocat");
    const telegram = inv.findings.find((f) => f.label === "Telegram account");
    assert.equal(telegram.kind, "profile_present");
    assert.equal(telegram.url, "https://t.me/octocat");
    const gitlab = inv.findings.find((f) => f.label === "GitLab");
    assert.equal(gitlab.kind, "profile_absent");
    const docker = inv.findings.find((f) => f.label === "Docker Hub");
    assert.equal(docker.kind, "profile_absent");
    assert.equal(devto.reliability, "low", "a self-declared profile stays low reliability");
  });

  test("a rate limit does not claim the account is absent", async () => {
    globalThis.fetch = router([
      ["api.github.com", { __status: 429 }],
      ["hn.algolia.com", { __status: 429 }],
      ["keybase.io", { __status: 429 }],
      ["gitlab.com", { __status: 429 }],
      ["codeberg.org", { __status: 429 }],
      ["dev.to", { __status: 429 }],
      ["hub.docker.com", { __status: 429 }],
      ["t.me", { __status: 429 }],
      ["mastodon.social", { __status: 429 }],
      ["reddit.com", { __status: 429 }],
      ["public.api.bsky.app", { __status: 429 }],
      ["youtube.com", { __status: 429 }],
      ["lemmy.world", { __status: 429 }],
    ]);
    const result = await runInvestigation({}, db, { type: "username", target: "someone" });
    assert.equal(result.ok, false);
    const inv = await getInvestigation(db, result.id);
    assert.equal(inv.findings.filter((f) => f.kind === "profile_absent").length, 0);
    assert.ok(inv.findings.filter((f) => f.kind === "source_failure").length >= 3);
  });
});

describe("run route answers an empty result honestly", () => {
  let sqlite, db;
  beforeEach(async () => {
    sqlite = new DatabaseSync(":memory:");
    db = d1(sqlite);
    await ensureOsintTables(db);
  });
  afterEach(() => { globalThis.fetch = realFetch; sqlite.close(); });

  test("no account anywhere is a 200 with the reason, not a failed request", async () => {
    // Every profile endpoint refuses with a rate limit: nothing was proven.
    globalThis.fetch = router([
      ["api.github.com", { __status: 429 }],
      ["hn.algolia.com", { __status: 429 }],
      ["keybase.io", { __status: 429 }],
      ["gitlab.com", { __status: 429 }],
      ["codeberg.org", { __status: 429 }],
      ["dev.to", { __status: 429 }],
      ["hub.docker.com", { __status: 429 }],
      ["t.me", { __status: 429 }],
      ["mastodon.social", { __status: 429 }],
      ["reddit.com", { __status: 429 }],
      ["public.api.bsky.app", { __status: 429 }],
      ["youtube.com", { __status: 429 }],
      ["lemmy.world", { __status: 429 }],
    ]);
    const { default: app } = await import("../worker/index.js");
    const AUTH = "Basic " + Buffer.from("operator:dashboard-test-password").toString("base64");
    const res = await app.request("/dashboard/osint/run", {
      method: "POST",
      headers: { authorization: AUTH, "content-type": "application/json" },
      body: JSON.stringify({ type: "username", target: "nobody12345" }),
    }, { DB: db, DASHBOARD_PASSWORD: "dashboard-test-password" });
    assert.equal(res.status, 200, "a finished investigation is not an HTTP failure");
    const body = await res.json();
    assert.equal(body.ok, false);
    assert.match(body.message, /No usable finding/);
    assert.equal(body.investigation.status, "failed");
    assert.ok(body.investigation.findings.filter((f) => f.kind === "source_failure").length >= 3);
    assert.equal(body.investigation.findings.filter((f) => f.kind === "profile_present").length, 0);
  });
});

describe("external tool import", () => {
  let sqlite, db;
  beforeEach(async () => {
    sqlite = new DatabaseSync(":memory:");
    db = d1(sqlite);
    await ensureOsintTables(db);
  });
  afterEach(() => { sqlite.close(); });

  test("Sherlock findings are stored with their own URLs and stay low reliability", async () => {
    const result = await importFindings({}, db, {
      type: "username", target: "octocat", tool: "sherlock",
      findings: [
        { label: "GitHub", url: "https://github.com/octocat", detail: "Sherlock: Claimed (HTTP 200)", found: true },
        { label: "ExampleSite", url: "https://example.org/octocat", detail: "Sherlock: Available (HTTP 404)", found: false },
        { label: "NoUrl", detail: "dropped" },
      ],
    });
    assert.equal(result.ok, true);
    assert.equal(result.imported, 2);
    const inv = await getInvestigation(db, result.id);
    assert.equal(inv.status, "imported");
    assert.equal(inv.findings.length, 2);
    assert.equal(inv.findings[0].reliability, "low");
    assert.ok(inv.findings.some((f) => f.kind === "profile_absent"));
  });

  test("a payload without a usable finding is refused", async () => {
    await assert.rejects(() => importFindings({}, db, { type: "username", target: "x1", findings: [] }));
    await assert.rejects(() => importFindings({}, db, { type: "username", target: "x1", findings: [{ label: "a" }] }));
  });
});

describe("topic investigation", () => {
  let sqlite, db;
  beforeEach(async () => {
    sqlite = new DatabaseSync(":memory:");
    db = d1(sqlite);
    await ensureOsintTables(db);
  });
  afterEach(() => { globalThis.fetch = realFetch; sqlite.close(); });

  test("documents, archive records and coordinates are stored", async () => {
    globalThis.fetch = router([
      ["en.wikipedia.org/w/api.php", { query: { search: [{ title: "Roman legion", snippet: "A legion was a unit" }] } }],
      ["api.openalex.org", { results: [{ title: "Legions of Rome", doi: "https://doi.org/10.1/abc", publication_year: 2002, publication_date: "2002-05-01" }] }],
      ["api.crossref.org", { message: { items: [{ title: ["Roman military"], DOI: "10.2/def", created: { "date-parts": [[1999]] } }] } }],
      ["eutils.ncbi.nlm.nih.gov/entrez/eutils/esearch", { esearchresult: { idlist: ["123"] } }],
      ["eutils.ncbi.nlm.nih.gov/entrez/eutils/esummary", { result: { 123: { title: "Legion health study.", pubdate: "2010 Mar" } } }],
      ["archive.org/advancedsearch.php", { response: { docs: [{ identifier: "legion-book", title: "Legion book", date: "1950-01-01" }] } }],
      ["www.wikidata.org/w/api.php", { search: [{ id: "Q163323", label: "Roman legion", description: "military unit" }] }],
      ["Special:EntityData/Q163323.json", { entities: { Q163323: { claims: { P625: [{ mainsnak: { datavalue: { value: { latitude: 41.9, longitude: 12.5 } } } }] } } } }],
      ["openlibrary.org/search.json", { docs: [{ key: "/works/OL1W", title: "The Roman Army", author_name: ["Test Author"], first_publish_year: 1979 }] }],
    ]);
    const result = await runInvestigation({}, db, { type: "topic", target: "roman legion" });
    assert.equal(result.ok, true);
    const inv = await getInvestigation(db, result.id);
    assert.ok(inv.findings.some((f) => f.kind === "document" && f.url === "https://doi.org/10.1/abc"));
    assert.ok(inv.findings.some((f) => f.kind === "archive"));
    assert.equal(inv.geo.length, 1);
    assert.equal(inv.geo[0].lat, 41.9);
    assert.ok(inv.timeline.length >= 2);
  });
});
