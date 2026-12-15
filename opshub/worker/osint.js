/**
 * OSINT workspace — lawful public-source research with stored provenance.
 *
 * Only public, unauthenticated or operator-supplied sources are read. Nothing
 * here bypasses a login, a paywall, a CAPTCHA or a rate limit, and nothing here
 * probes a private account. Username research asks public profile endpoints
 * whether an account with that name exists; it does not attempt access.
 *
 * Every finding keeps:
 *   - the exact source URL
 *   - the retrieval time
 *   - a SHA-256 hash of the stored record
 *   - a reliability label with its reason
 * A provider failure is stored as a failed source, never as an empty result.
 */

const TIMEOUT_MS = 12000;
const MAX_ITEMS = 12;
const UA = "OpsHub-OSINT/1.0 (+https://github.com/ParadisLabs/opshub)";

export const INVESTIGATION_TYPES = ["domain", "username", "topic", "email"];

/** MD5 hex of a string. Used only for the public Gravatar address hash. */
function md5Hex(input) {
  const bytes = new TextEncoder().encode(String(input));
  const s = [7, 12, 17, 22, 7, 12, 17, 22, 7, 12, 17, 22, 7, 12, 17, 22, 5, 9, 14, 20, 5, 9, 14, 20, 5, 9, 14, 20, 5, 9, 14, 20, 4, 11, 16, 23, 4, 11, 16, 23, 4, 11, 16, 23, 4, 11, 16, 23, 6, 10, 15, 21, 6, 10, 15, 21, 6, 10, 15, 21, 6, 10, 15, 21];
  const K = new Uint32Array(64);
  for (let i = 0; i < 64; i++) K[i] = Math.floor(Math.abs(Math.sin(i + 1)) * 4294967296);
  const len = bytes.length;
  const bitLen = len * 8;
  const padded = new Uint8Array((((len + 8) >> 6) + 1) << 6);
  padded.set(bytes);
  padded[len] = 0x80;
  const dv = new DataView(padded.buffer);
  dv.setUint32(padded.length - 8, bitLen >>> 0, true);
  dv.setUint32(padded.length - 4, Math.floor(bitLen / 4294967296), true);
  let a0 = 0x67452301; let b0 = 0xefcdab89; let c0 = 0x98badcfe; let d0 = 0x10325476;
  for (let i = 0; i < padded.length; i += 64) {
    const M = new Uint32Array(16);
    for (let j = 0; j < 16; j++) M[j] = dv.getUint32(i + j * 4, true);
    let A = a0; let B = b0; let C = c0; let D = d0;
    for (let j = 0; j < 64; j++) {
      let F; let g;
      if (j < 16) { F = (B & C) | (~B & D); g = j; }
      else if (j < 32) { F = (D & B) | (~D & C); g = (5 * j + 1) % 16; }
      else if (j < 48) { F = B ^ C ^ D; g = (3 * j + 5) % 16; }
      else { F = C ^ (B | ~D); g = (7 * j) % 16; }
      F = (F + A + K[j] + M[g]) >>> 0;
      A = D; D = C; C = B;
      B = (B + (((F << s[j]) | (F >>> (32 - s[j]))) >>> 0)) >>> 0;
    }
    a0 = (a0 + A) >>> 0; b0 = (b0 + B) >>> 0; c0 = (c0 + C) >>> 0; d0 = (d0 + D) >>> 0;
  }
  return [a0, b0, c0, d0].map((v) => {
    let h = "";
    for (let i = 0; i < 4; i++) h += ((v >>> (i * 8)) & 0xff).toString(16).padStart(2, "0");
    return h;
  }).join("");
}

export const OSINT_DDL = [
  `CREATE TABLE IF NOT EXISTS osint_investigations (
     id TEXT PRIMARY KEY,
     type TEXT NOT NULL,
     target TEXT NOT NULL,
     status TEXT NOT NULL,
     summary TEXT NOT NULL DEFAULT '',
     reliability TEXT NOT NULL DEFAULT '',
     finding_count INTEGER NOT NULL DEFAULT 0,
     created_at INTEGER NOT NULL,
     finished_at INTEGER,
     error TEXT NOT NULL DEFAULT ''
   )`,
  `CREATE TABLE IF NOT EXISTS osint_findings (
     id TEXT PRIMARY KEY,
     investigation_id TEXT NOT NULL,
     kind TEXT NOT NULL,
     label TEXT NOT NULL,
     detail TEXT NOT NULL DEFAULT '',
     url TEXT NOT NULL DEFAULT '',
     retrieved_at INTEGER NOT NULL,
     sha256 TEXT NOT NULL DEFAULT '',
     reliability TEXT NOT NULL DEFAULT 'low',
     reliability_score REAL NOT NULL DEFAULT 0,
     reliability_reason TEXT NOT NULL DEFAULT '',
     data TEXT NOT NULL DEFAULT '{}'
   )`,
  `CREATE INDEX IF NOT EXISTS idx_osint_findings_inv ON osint_findings(investigation_id)`,
  `CREATE INDEX IF NOT EXISTS idx_osint_inv_created ON osint_investigations(created_at)`,
];

export async function ensureOsintTables(db) {
  for (const sql of OSINT_DDL) await db.prepare(sql).run();
}

const nowSec = () => Math.floor(Date.now() / 1000);

export function normaliseType(value) {
  const type = String(value || "").trim().toLowerCase();
  return INVESTIGATION_TYPES.includes(type) ? type : null;
}

/** Normalise the operator target. A domain is reduced to its hostname. */
export function normaliseTarget(type, raw) {
  const text = String(raw || "").trim();
  if (!text) return { ok: false, error: "A target is required" };
  if (type === "domain") {
    let host = text.toLowerCase();
    host = host.replace(/^https?:\/\//, "").replace(/\/.*$/, "").replace(/\.$/, "");
    if (!/^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?(\.[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?)+$/.test(host)) {
      return { ok: false, error: "Enter a domain such as example.com (no path or scheme)" };
    }
    return { ok: true, target: host };
  }
  if (type === "username") {
    if (!/^[A-Za-z0-9][A-Za-z0-9_.-]{1,38}$/.test(text)) {
      return { ok: false, error: "A username is 2 to 39 characters: letters, digits, dot, dash or underscore" };
    }
    return { ok: true, target: text };
  }
  if (type === "email") {
    const email = text.toLowerCase();
    if (email.length > 254 || !/^[a-z0-9.!#$%&'*+/=?^_`{|}~-]+@[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?(\.[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?)+$/.test(email)) {
      return { ok: false, error: "Enter a valid email address such as name@example.com" };
    }
    return { ok: true, target: email };
  }
  return { ok: true, target: text.slice(0, 200) };
}

/**
 * Reliability is a stated rule, not a guess. Registry and peer-reviewed
 * indexes rank highest; self-declared profiles rank lowest because the
 * account owner controls the content.
 */
export function reliabilityFor(url, kind = "") {
  let host = "";
  try { host = new URL(url).hostname.toLowerCase(); } catch (_) { host = ""; }
  const rule = (label, score, reason) => ({ label, score, reason });
  if (/(^|\.)gov$|\.gov\.[a-z]{2}$|(^|\.)gov\.[a-z]{2}$/.test(host)) {
    return rule("high", 0.9, "Government source");
  }
  if (/(^|\.)edu$|\.edu\.[a-z]{2}$/.test(host) || host === "doi.org" || host === "pubmed.ncbi.nlm.nih.gov") {
    return rule("high", 0.85, "Academic or DOI source");
  }
  if (host === "api.openalex.org" || host === "api.crossref.org" || host === "openalex.org") {
    return rule("high", 0.85, "Scholarly index");
  }
  if (host === "web.archive.org" || host === "archive.org" || host === "web.archive.org") {
    return rule("medium", 0.7, "Archive record; the original page is authoritative");
  }
  if (host === "www.wikidata.org" || host === "wikidata.org") {
    return rule("medium", 0.65, "Community-maintained structured data");
  }
  if (host === "openlibrary.org" || host === "www.openlibrary.org") {
    return rule("medium", 0.65, "Open library catalogue record");
  }
  if (/wikipedia\.org$/.test(host)) {
    return rule("medium", 0.6, "Community-edited encyclopaedia; check its citations");
  }
  if (["github.com", "api.github.com", "keybase.io", "hn.algolia.com", "gitlab.com",
    "codeberg.org", "dev.to", "hub.docker.com", "t.me", "mastodon.social",
    "reddit.com", "www.reddit.com", "bsky.app", "public.api.bsky.app", "youtube.com",
    "www.youtube.com", "lemmy.world", "gravatar.com", "www.gravatar.com"].includes(host)) {
    return rule("low", 0.45, "Self-declared public profile");
  }
  if (host.endsWith("cloudflare-dns.com") || /rdap/.test(host)) {
    return rule("high", 0.9, "Registry or resolver record");
  }
  if (host === "crt.sh" || host === "api.certspotter.com") {
    return rule("high", 0.85, "Certificate transparency log");
  }
  if (host) return rule("low", 0.4, "Public web page; verify it against a primary source");
  return rule("low", 0.3, "No usable source URL");
}

async function sha256Hex(text) {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(String(text)));
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

async function getJson(url, opts = {}) {
  const res = await fetch(url, {
    headers: { "user-agent": UA, accept: "application/json", ...(opts.headers || {}) },
    signal: AbortSignal.timeout(opts.timeout || TIMEOUT_MS),
    redirect: "follow",
  });
  if (!res.ok) {
    const error = new Error("HTTP " + res.status);
    error.status = res.status;
    throw error;
  }
  return res.json();
}

async function getText(url) {
  const res = await fetch(url, {
    headers: { "user-agent": UA, accept: "text/html,application/xhtml+xml,text/plain;q=0.9" },
    signal: AbortSignal.timeout(TIMEOUT_MS),
    redirect: "follow",
  });
  if (!res.ok) {
    const error = new Error("HTTP " + res.status);
    error.status = res.status;
    throw error;
  }
  return res.text();
}

function stripTags(html) {
  return String(html || "").replace(/<script[\s\S]*?<\/script>/gi, " ").replace(/<style[\s\S]*?<\/style>/gi, " ")
    .replace(/<[^>]+>/g, " ").replace(/&[a-z]+;/gi, " ").replace(/\s+/g, " ").trim();
}

// ---------------------------------------------------------------- domain
const DNS_TYPES = [["A", "ipv4"], ["AAAA", "ipv6"], ["MX", "mail"], ["TXT", "text"], ["NS", "nameserver"], ["CNAME", "alias"]];

async function dnsFindings(domain, add) {
  const results = await Promise.allSettled(DNS_TYPES.map(([type]) =>
    getJson("https://cloudflare-dns.com/dns-query?name=" + encodeURIComponent(domain) + "&type=" + type,
      { headers: { accept: "application/dns-json" } })));
  results.forEach((settled, index) => {
    const [type, label] = DNS_TYPES[index];
    if (settled.status !== "fulfilled") {
      add({
        kind: "source_failure", label: "DNS " + type, detail: "Resolver did not answer: " + String(settled.reason && settled.reason.message || settled.reason).slice(0, 120),
        url: "https://cloudflare-dns.com/dns-query?name=" + encodeURIComponent(domain) + "&type=" + type, reliability: { label: "low", score: 0.3, reason: "Provider failure" },
      });
      return;
    }
    const answers = (settled.value && settled.value.Answer) || [];
    if (!answers.length) {
      add({ kind: "dns", label: type + " record", detail: "No " + type + " record published", url: "https://cloudflare-dns.com/dns-query?name=" + encodeURIComponent(domain) + "&type=" + type });
      return;
    }
    for (const answer of answers.slice(0, 8)) {
      add({
        kind: "dns",
        label: type + " · " + label,
        detail: String(answer.data || "").slice(0, 300),
        url: "https://cloudflare-dns.com/dns-query?name=" + encodeURIComponent(domain) + "&type=" + type,
        data: { type, ttl: answer.TTL || null },
      });
    }
  });
}

let rdapBootstrap = null;
async function rdapBase(domain) {
  const tld = domain.split(".").pop();
  if (!rdapBootstrap) {
    try {
      const data = await getJson("https://data.iana.org/rdap/dns.json");
      rdapBootstrap = {};
      for (const [tlds, urls] of (data.services || [])) {
        for (const t of tlds) rdapBootstrap[t.toLowerCase()] = urls[0];
      }
    } catch (_) {
      rdapBootstrap = {};
    }
  }
  return rdapBootstrap[tld] || null;
}

async function rdapFindings(domain, add) {
  const base = await rdapBase(domain);
  if (!base) {
    add({ kind: "source_failure", label: "WHOIS / RDAP", detail: "No public RDAP service is listed for this TLD", url: "https://data.iana.org/rdap/dns.json", reliability: { label: "low", score: 0.3, reason: "Provider unavailable" } });
    return;
  }
  const url = base.replace(/\/$/, "") + "/domain/" + encodeURIComponent(domain);
  let data;
  try {
    data = await getJson(url);
  } catch (e) {
    add({ kind: "source_failure", label: "WHOIS / RDAP", detail: "Registry lookup failed: " + String(e.message || e).slice(0, 120), url, reliability: { label: "low", score: 0.3, reason: "Provider failure" } });
    return;
  }
  const events = {};
  for (const event of (data.events || [])) {
    if (event && event.eventAction) events[event.eventAction] = { date: event.eventDate, at: Date.parse(event.eventDate) };
  }
  const registrar = (data.entities || []).find((e) => (e.roles || []).includes("registrar"));
  const registrarName = registrar && registrar.vcardArray && registrar.vcardArray[1]
    ? (registrar.vcardArray[1].find((row) => row[0] === "fn") || [])[3] : null;
  const detail = [
    registrarName ? "registrar " + registrarName : "",
    (data.status || []).length ? "status " + data.status.join(", ") : "",
    events.registration ? "registered " + events.registration.date : "",
    events.expiration ? "expires " + events.expiration.date : "",
    events["last changed"] ? "changed " + events["last changed"].date : "",
  ].filter(Boolean).join(" · ");
  add({
    kind: "registration",
    label: "Domain registration",
    detail: detail || "The registry returned no registration fields",
    url,
    data: {
      registrar: registrarName,
      status: data.status || [],
      registration: events.registration ? events.registration.date : null,
      expiration: events.expiration ? events.expiration.date : null,
      changed: events["last changed"] ? events["last changed"].date : null,
      nameservers: (data.nameservers || []).map((n) => n.ldhName).filter(Boolean),
      at: events.registration && Number.isFinite(events.registration.at) ? Math.floor(events.registration.at / 1000) : null,
    },
  });
}

async function certificateFindings(domain, add) {
  const crtUrl = "https://crt.sh/?q=" + encodeURIComponent(domain) + "&output=json";
  let rows = null;
  let url = crtUrl;
  let provider = "crt.sh";
  let failure = "";
  try {
    const answer = await getJson(crtUrl, { timeout: 15000 });
    if (Array.isArray(answer) && answer.length) rows = answer;
    else failure = "the log returned no record";
  } catch (e) {
    failure = "Certificate transparency log did not answer: " + String(e.message || e).slice(0, 120);
  }
  // crt.sh returns 502 under load. Cert Spotter reads the same public logs and
  // needs no key, so a second log is asked before the source is called failed.
  if (!rows) {
    const csUrl = "https://api.certspotter.com/v1/issuances?domain=" + encodeURIComponent(domain) +
      "&include_subdomains=true&expand=dns_names&expand=issuer";
    try {
      const answer = await getJson(csUrl, { timeout: 15000 });
      if (Array.isArray(answer) && answer.length) {
        rows = answer.map((row) => ({
          name_value: (row.dns_names || []).join("\n"),
          not_before: row.not_before || "",
          issuer_name: (row.issuer && (row.issuer.friendly_name || row.issuer.name)) || "",
        }));
        url = csUrl;
        provider = "certspotter";
      } else if (!failure) {
        failure = "the log returned no record";
      }
    } catch (e) {
      failure = (failure ? failure + "; " : "") + "Cert Spotter did not answer: " + String(e.message || e).slice(0, 120);
    }
  }
  if (!rows) {
    add({ kind: "source_failure", label: "Certificates", detail: failure || "Certificate transparency logs did not answer", url: crtUrl, reliability: { label: "low", score: 0.3, reason: "Provider failure" } });
    return;
  }
  const names = new Set();
  for (const row of rows.slice(0, 300)) {
    for (const name of String(row.name_value || "").split("\n")) {
      const clean = name.trim().toLowerCase().replace(/^\*\./, "*.");
      if (clean) names.add(clean);
    }
  }
  const sorted = [...rows].sort((a, b) => String(b.not_before || "").localeCompare(String(a.not_before || "")));
  const newest = sorted[0] || {};
  const oldest = sorted[sorted.length - 1] || {};
  add({
    kind: "certificate",
    label: "Certificate transparency",
    detail: rows.length + " logged certificate(s) · " + names.size + " distinct name(s) · newest issued " + String(newest.not_before || "?").slice(0, 10) + " · via " + provider,
    url,
    data: {
      provider,
      certificates: rows.length,
      names: [...names].slice(0, 40),
      newest_not_before: newest.not_before || null,
      oldest_not_before: oldest.not_before || null,
      issuers: [...new Set(rows.map((r) => String(r.issuer_name || "")).filter(Boolean))].slice(0, 10),
      at: newest.not_before ? Math.floor(Date.parse(newest.not_before) / 1000) || null : null,
    },
  });
}

const TECH_SIGNATURES = [
  ["cloudflare", /cloudflare/i], ["wordpress", /wp-content|wp-includes/i], ["shopify", /cdn\.shopify\.com/i],
  ["wix", /wix\.com|wixstatic/i], ["react", /__next_data__|react/i], ["google-analytics", /googletagmanager|google-analytics/i],
  ["hubspot", /hubspot/i], ["squarespace", /squarespace/i], ["webflow", /webflow/i], ["bootstrap", /bootstrap(\.min)?\.css/i],
];

async function httpFindings(domain, add) {
  const url = "https://" + domain + "/";
  let html;
  let res;
  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
    try {
      res = await fetch(url, {
        headers: { "user-agent": UA, accept: "text/html" },
        signal: controller.signal,
        redirect: "follow",
      });
      html = (await res.text()).slice(0, 300000);
    } finally {
      clearTimeout(timer);
    }
  } catch (e) {
    add({ kind: "source_failure", label: "Website", detail: "Home page could not be read: " + String(e.message || e).slice(0, 120), url, reliability: { label: "low", score: 0.3, reason: "Provider failure" } });
    return;
  }
  const titleMatch = html.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
  const title = stripTags((titleMatch && titleMatch[1]) || "").slice(0, 160);
  const server = res.headers.get("server") || "";
  const powered = res.headers.get("x-powered-by") || "";
  const detected = TECH_SIGNATURES.filter(([, pattern]) => pattern.test(html)).map(([name]) => name);
  add({
    kind: "website",
    label: "Website fingerprint",
    detail: [
      "HTTP " + res.status,
      title ? "title: " + title : "",
      server ? "server: " + server : "",
      powered ? "powered by: " + powered : "",
      detected.length ? "detected: " + detected.join(", ") : "",
    ].filter(Boolean).join(" · "),
    url: res.url || url,
    data: { status: res.status, title, server, powered_by: powered, detected, content_type: res.headers.get("content-type") || "" },
  });
}

// Internet Archive availability is keyless public data and shows whether the
// site was captured. The snapshot date is kept as data, not forced into the
// timeline ordering used by registration and certificates.
async function waybackFindings(domain, add) {
  const url = "https://archive.org/wayback/available?url=" + encodeURIComponent(domain);
  let data;
  try {
    data = await getJson(url);
  } catch (e) {
    add({ kind: "source_failure", label: "Internet Archive", detail: "Availability lookup failed: " + String(e.message || e).slice(0, 120), url, reliability: { label: "low", score: 0.3, reason: "Provider failure" } });
    return;
  }
  const snap = data && data.archived_snapshots && data.archived_snapshots.closest;
  if (!snap || !snap.available || !snap.url) {
    add({ kind: "archive", label: "Internet Archive snapshot", detail: "No archived snapshot is listed for this domain", url: "https://web.archive.org/", data: { provider: "wayback" } });
    return;
  }
  const stamp = String(snap.timestamp || "");
  const captured = stamp.length >= 8 ? stamp.slice(0, 4) + "-" + stamp.slice(4, 6) + "-" + stamp.slice(6, 8) : null;
  add({
    kind: "archive",
    label: "Internet Archive snapshot",
    detail: "Archived " + (captured || "unknown date") + (snap.status ? " · HTTP " + snap.status : ""),
    url: String(snap.url).replace(/^http:\/\//i, "https://"),
    data: { provider: "wayback", captured_at: captured, status: snap.status || null, timestamp: stamp || null },
  });
}

async function investigateDomain(domain, add) {
  await Promise.all([dnsFindings(domain, add), rdapFindings(domain, add), certificateFindings(domain, add), httpFindings(domain, add), waybackFindings(domain, add)]);
}

// ---------------------------------------------------------------- username
// Every entry is a public profile endpoint. A 200 answer only proves that a
// public page exists; nothing here logs in, sets a cookie or attempts access.
// `kind: "text"` sources are read as a page and matched with a marker.
const PROFILE_SOURCES = [
  {
    id: "github", label: "GitHub", kind: "json", authGithub: true,
    url: (u) => "https://api.github.com/users/" + encodeURIComponent(u),
    profile: (u) => "https://github.com/" + encodeURIComponent(u),
    present: (d) => !!(d && d.login),
    describe: (d) => ({
      detail: [
        d.name ? "name: " + d.name : "", d.company ? "company: " + d.company : "",
        d.location ? "location: " + d.location : "", d.bio ? "bio: " + String(d.bio).slice(0, 120) : "",
        "public repos: " + Number(d.public_repos || 0), "created: " + String(d.created_at || "").slice(0, 10),
      ].filter(Boolean).join(" · "),
      page: d.html_url || null,
      data: { provider: "github", name: d.name || null, location: d.location || null, created_at: d.created_at || null, public_repos: d.public_repos || 0, followers: d.followers || 0 },
    }),
  },
  {
    id: "hackernews", label: "Hacker News", kind: "json",
    url: (u) => "https://hn.algolia.com/api/v1/users/" + encodeURIComponent(u),
    profile: (u) => "https://news.ycombinator.com/user?id=" + encodeURIComponent(u),
    present: (d) => !!(d && d.username),
    describe: (d) => ({
      detail: [d.about ? "about: " + String(d.about).slice(0, 120) : "", "karma: " + Number(d.karma || 0)].filter(Boolean).join(" · "),
      data: { provider: "hackernews", karma: d.karma || 0, created_at: d.created_at || null },
    }),
  },
  {
    id: "keybase", label: "Keybase", kind: "json",
    url: (u) => "https://keybase.io/_/api/1.0/user/lookup.json?username=" + encodeURIComponent(u),
    profile: (u) => "https://keybase.io/" + encodeURIComponent(u),
    present: (d) => !!(d && d.them),
    describe: (d) => ({
      detail: "Public Keybase identity exists" + (d.them.basics && d.them.basics.ctime ? " · created " + new Date(d.them.basics.ctime * 1000).toISOString().slice(0, 10) : ""),
      data: { provider: "keybase", id: d.them.id || null },
    }),
  },
  {
    id: "gitlab", label: "GitLab", kind: "json",
    url: (u) => "https://gitlab.com/api/v4/users?username=" + encodeURIComponent(u),
    profile: (u) => "https://gitlab.com/" + encodeURIComponent(u),
    present: (d, u) => Array.isArray(d) && d.some((row) => String(row && row.username || "").toLowerCase() === String(u).toLowerCase()),
    describe: (d, u) => {
      const row = (Array.isArray(d) ? d : []).find((r) => String(r && r.username || "").toLowerCase() === String(u).toLowerCase()) || {};
      return {
        detail: [row.name ? "name: " + row.name : "", row.state ? "state: " + row.state : "", row.locked ? "account locked" : ""].filter(Boolean).join(" · "),
        page: row.web_url || null,
        data: { provider: "gitlab", id: row.id || null, name: row.name || null },
      };
    },
  },
  {
    id: "codeberg", label: "Codeberg", kind: "json",
    url: (u) => "https://codeberg.org/api/v1/users/" + encodeURIComponent(u),
    profile: (u) => "https://codeberg.org/" + encodeURIComponent(u),
    present: (d) => !!(d && d.login),
    describe: (d) => ({
      detail: [d.full_name ? "name: " + d.full_name : "", d.created ? "created: " + String(d.created).slice(0, 10) : ""].filter(Boolean).join(" · "),
      data: { provider: "codeberg", id: d.id || null },
    }),
  },
  {
    id: "devto", label: "DEV Community", kind: "json",
    url: (u) => "https://dev.to/api/users/by_username?url=" + encodeURIComponent(u),
    profile: (u) => "https://dev.to/" + encodeURIComponent(u),
    present: (d) => !!(d && d.username),
    describe: (d) => ({
      detail: [d.name ? "name: " + d.name : "", d.summary ? "bio: " + String(d.summary).slice(0, 120) : ""].filter(Boolean).join(" · "),
      data: { provider: "devto", id: d.id || null },
    }),
  },
  {
    id: "dockerhub", label: "Docker Hub", kind: "json",
    url: (u) => "https://hub.docker.com/v2/users/" + encodeURIComponent(u) + "/",
    profile: (u) => "https://hub.docker.com/u/" + encodeURIComponent(u),
    present: (d) => !!(d && d.username),
    describe: (d) => ({
      detail: [d.full_name ? "name: " + d.full_name : "", d.date_joined ? "joined: " + String(d.date_joined).slice(0, 10) : ""].filter(Boolean).join(" · "),
      data: { provider: "dockerhub" },
    }),
  },
  {
    id: "mastodon", label: "Mastodon", kind: "json",
    url: (u) => "https://mastodon.social/api/v1/accounts/lookup?acct=" + encodeURIComponent(u),
    profile: (u) => "https://mastodon.social/@" + encodeURIComponent(u),
    present: (d) => !!(d && d.username),
    describe: (d) => ({
      detail: [d.display_name ? "name: " + d.display_name : "", "created: " + String(d.created_at || "").slice(0, 10), "followers: " + Number(d.followers_count || 0)].filter(Boolean).join(" · "),
      page: d.url || null,
      data: { provider: "mastodon", id: d.id || null, created_at: d.created_at || null, followers: d.followers_count || 0 },
    }),
  },
  {
    id: "telegram", label: "Telegram", kind: "text",
    url: (u) => "https://t.me/" + encodeURIComponent(u),
    profile: (u) => "https://t.me/" + encodeURIComponent(u),
    // Only a public profile page carries this marker; a free name renders a
    // contact page without it.
    present: (text) => /tgme_page_title/.test(String(text || "")),
    describe: () => ({ detail: "Public Telegram profile page exists", data: { provider: "telegram" } }),
  },
  {
    id: "reddit", label: "Reddit", kind: "json",
    url: (u) => "https://www.reddit.com/user/" + encodeURIComponent(u) + "/about.json",
    profile: (u) => "https://www.reddit.com/user/" + encodeURIComponent(u) + "/",
    present: (d) => !!(d && d.data && d.data.name),
    describe: (d) => {
      const u = d.data || {};
      return {
        detail: ["created: " + String(new Date(Number(u.created_utc || 0) * 1000).toISOString()).slice(0, 10), "link karma: " + Number(u.link_karma || 0), "comment karma: " + Number(u.comment_karma || 0)].join(" · "),
        data: { provider: "reddit", created_utc: u.created_utc || null, link_karma: u.link_karma || 0, comment_karma: u.comment_karma || 0 },
      };
    },
  },
  {
    id: "bluesky", label: "Bluesky", kind: "json",
    url: (u) => "https://public.api.bsky.app/xrpc/app.bsky.actor.getProfile?actor=" + encodeURIComponent(u + ".bsky.app"),
    profile: (u) => "https://bsky.app/profile/" + encodeURIComponent(u + ".bsky.app"),
    present: (d) => !!(d && d.handle && d.did),
    describe: (d) => ({
      detail: [d.displayName ? "name: " + d.displayName : "", d.description ? "bio: " + String(d.description).slice(0, 100) : "", "followers: " + Number(d.followersCount || 0)].filter(Boolean).join(" · "),
      data: { provider: "bluesky", did: d.did || null, followers: d.followersCount || 0, created_at: d.createdAt || null },
    }),
  },
  {
    id: "youtube", label: "YouTube", kind: "text",
    url: (u) => "https://www.youtube.com/@" + encodeURIComponent(u),
    profile: (u) => "https://www.youtube.com/@" + encodeURIComponent(u),
    present: (text) => /"channelId":"UC[\w-]{10,}"/.test(String(text || "")),
    describe: (text) => {
      const m = String(text || "").match(/"channelId":"(UC[\w-]{10,})"/);
      return { detail: "Public YouTube channel exists" + (m ? " · channel " + m[1] : ""), data: { provider: "youtube", channel_id: m ? m[1] : null } };
    },
  },
  {
    id: "lemmy", label: "Lemmy", kind: "json",
    url: (u) => "https://lemmy.world/api/v3/user?username=" + encodeURIComponent(u),
    profile: (u) => "https://lemmy.world/u/" + encodeURIComponent(u),
    present: (d) => !!(d && d.user && d.user.name),
    describe: (d) => {
      const person = d.user || {};
      const counts = d.counts || {};
      return {
        detail: [person.name ? "user: " + person.name : "", "posts: " + Number(counts.post_count || 0), "comments: " + Number(counts.comment_count || 0)].filter(Boolean).join(" · "),
        data: { provider: "lemmy", name: person.name || null },
      };
    },
  },
];

async function investigateUsername(username, add, env) {
  const authHeaders = {};
  if (env && env.HUB_GITHUB_TOKEN && /^[A-Za-z0-9_.-]+$/.test(username)) {
    authHeaders.authorization = "Bearer " + env.HUB_GITHUB_TOKEN;
  }
  const results = await Promise.allSettled(PROFILE_SOURCES.map((source) =>
    source.kind === "text"
      ? getText(source.url(username))
      : getJson(source.url(username), { headers: source.authGithub ? authHeaders : {}, timeout: 10000 })));
  results.forEach((settled, index) => {
    const source = PROFILE_SOURCES[index];
    if (settled.status !== "fulfilled") {
      const status = settled.reason && settled.reason.status;
      if (status === 404) {
        add({
          kind: "profile_absent", label: source.label,
          detail: "No public account with this username",
          url: source.profile(username),
          reliability: reliabilityFor(source.profile(username)),
        });
      } else if (status === 429) {
        add({ kind: "source_failure", label: source.label, detail: "Rate limited; absence is not proven", url: source.profile(username), reliability: { label: "low", score: 0.3, reason: "Rate limited" } });
      } else {
        add({ kind: "source_failure", label: source.label, detail: "Lookup failed: " + String(settled.reason && settled.reason.message || settled.reason).slice(0, 100), url: source.url(username), reliability: { label: "low", score: 0.3, reason: "Provider failure" } });
      }
      return;
    }
    const data = settled.value;
    if (!source.present(data, username)) {
      // A public answer that proves no account: recorded as absent, not a failure.
      add({
        kind: "profile_absent", label: source.label,
        detail: "No public account with this username",
        url: source.profile(username),
        reliability: reliabilityFor(source.profile(username)),
      });
      return;
    }
    const described = source.describe(data, username) || {};
    add({
      kind: "profile_present", label: source.label + " account",
      detail: described.detail || "Public profile page exists",
      url: described.page || source.profile(username),
      data: described.data || { provider: source.id },
    });
  });
}

// ---------------------------------------------------------------- topic
function yearOf(value) {
  const match = String(value || "").match(/(19|20)\d{2}/);
  return match ? Number(match[0]) : null;
}

// ---------------------------------------------------------------- email
// Public signals tied to an address. Nothing here checks a private mailbox,
// logs in to a provider or queries a breach dump. Gravatar is asked only for
// the public hash, and GitHub is queried only when an operator token exists.
async function investigateEmail(email, add, env) {
  const at = email.lastIndexOf("@");
  const domain = email.slice(at + 1).toLowerCase();
  add({
    kind: "email", label: "Address format",
    detail: "Valid public address format · domain " + domain + " · local part is not repeated here",
    url: "https://" + domain + "/",
    data: { provider: "syntax", domain },
  });
  const mxUrl = "https://cloudflare-dns.com/dns-query?name=" + encodeURIComponent(domain) + "&type=MX";
  try {
    const dns = await getJson(mxUrl, { headers: { accept: "application/dns-json" } });
    const answers = Array.isArray(dns.Answer) ? dns.Answer : [];
    if (answers.length) {
      for (const answer of answers.slice(0, 5)) {
        add({ kind: "dns", label: "MX · mail routing", detail: String(answer.data || "").slice(0, 300), url: mxUrl, data: { provider: "cloudflare-doh", type: "MX" } });
      }
    } else {
      add({ kind: "dns", label: "MX · mail routing", detail: "No MX record published for this domain; the address may not accept mail", url: mxUrl, data: { provider: "cloudflare-doh", type: "MX" } });
    }
  } catch (e) {
    add({ kind: "source_failure", label: "MX record", detail: "DNS resolver did not answer: " + String(e.message || e).slice(0, 100), url: mxUrl, reliability: { label: "low", score: 0.3, reason: "Provider failure" } });
  }
  const hash = md5Hex(email);
  const avatarUrl = "https://www.gravatar.com/avatar/" + hash + "?d=404&s=80";
  try {
    const res = await fetch(avatarUrl, { headers: { "user-agent": UA }, signal: AbortSignal.timeout(TIMEOUT_MS), redirect: "follow" });
    if (res.ok) {
      add({ kind: "profile_present", label: "Gravatar public profile", detail: "A public Gravatar image/profile exists for this address hash", url: "https://gravatar.com/" + hash, data: { provider: "gravatar", hash } });
    } else if (res.status === 404) {
      add({ kind: "profile_absent", label: "Gravatar public profile", detail: "No public Gravatar profile is linked to this address", url: "https://gravatar.com/", data: { provider: "gravatar" } });
    } else {
      add({ kind: "source_failure", label: "Gravatar", detail: "Gravatar answered HTTP " + res.status, url: "https://gravatar.com/", reliability: { label: "low", score: 0.3, reason: "Provider failure" } });
    }
  } catch (e) {
    add({ kind: "source_failure", label: "Gravatar", detail: "Gravatar lookup failed: " + String(e.message || e).slice(0, 100), url: "https://gravatar.com/", reliability: { label: "low", score: 0.3, reason: "Provider failure" } });
  }
  const token = env && (env.HUB_GITHUB_TOKEN || env.GITHUB_TOKEN);
  if (token) {
    const ghUrl = "https://api.github.com/search/users?q=" + encodeURIComponent(email + " in:email") + "&per_page=5";
    try {
      const result = await getJson(ghUrl, { headers: { authorization: "Bearer " + token, accept: "application/vnd.github+json" } });
      const items = Array.isArray(result.items) ? result.items : [];
      for (const item of items.slice(0, 5)) {
        add({ kind: "profile_present", label: "GitHub public email match", detail: "A public GitHub account lists this address in its public profile · @" + String(item.login || ""), url: item.html_url || ("https://github.com/" + item.login), data: { provider: "github-email", login: item.login || null } });
      }
      if (!items.length) add({ kind: "profile_absent", label: "GitHub public email match", detail: "No public GitHub profile lists this address (public email field only)", url: "https://github.com/search?q=" + encodeURIComponent(email) + "&type=users", data: { provider: "github-email" } });
    } catch (e) {
      add({ kind: "source_failure", label: "GitHub public email search", detail: "GitHub search failed: " + String(e.message || e).slice(0, 100), url: ghUrl, reliability: { label: "low", score: 0.3, reason: "Provider failure" } });
    }
  }
}

async function investigateTopic(query, add) {
  const q = encodeURIComponent(query);
  const settled = await Promise.allSettled([
    getJson("https://en.wikipedia.org/w/api.php?action=query&format=json&list=search&srlimit=5&srsearch=" + q),
    getJson("https://api.openalex.org/works?search=" + q + "&per-page=5"),
    getJson("https://api.crossref.org/works?query.bibliographic=" + q + "&rows=5"),
    getJson("https://eutils.ncbi.nlm.nih.gov/entrez/eutils/esearch.fcgi?db=pubmed&retmode=json&retmax=5&term=" + q),
    getJson("https://archive.org/advancedsearch.php?q=" + q + "&fl%5B%5D=identifier&fl%5B%5D=title&fl%5B%5D=date&rows=5&output=json"),
    getJson("https://www.wikidata.org/w/api.php?action=wbsearchentities&search=" + q + "&language=en&limit=5&format=json"),
    getJson("https://openlibrary.org/search.json?q=" + q + "&limit=4"),
  ]);
  const [wikipedia, openalex, crossref, pubmed, archive, wikidata, openlibrary] = settled;

  if (wikipedia.status === "fulfilled") {
    for (const hit of (wikipedia.value.query?.search || [])) {
      const url = "https://en.wikipedia.org/wiki/" + encodeURIComponent(String(hit.title || "").replace(/ /g, "_"));
      add({ kind: "document", label: String(hit.title || ""), detail: "Wikipedia article · " + stripTags(hit.snippet || "").slice(0, 200), url });
    }
  } else {
    add({ kind: "source_failure", label: "Wikipedia", detail: "Search failed", url: "https://en.wikipedia.org/", reliability: { label: "low", score: 0.3, reason: "Provider failure" } });
  }

  if (openalex.status === "fulfilled") {
    for (const item of (openalex.value.results || [])) {
      const doi = String(item.doi || "").replace(/^https?:\/\/doi.org\//i, "");
      const url = doi ? "https://doi.org/" + doi : String(item.id || "");
      if (!url) continue;
      add({
        kind: "document", label: String(item.title || "Untitled work"),
        detail: "OpenAlex · " + (item.publication_year || "year unknown") + (item.primary_location?.source?.display_name ? " · " + item.primary_location.source.display_name : ""),
        url, data: { provider: "openalex", year: item.publication_year || null, at: item.publication_date ? Math.floor(Date.parse(item.publication_date) / 1000) || null : null },
      });
    }
  } else {
    add({ kind: "source_failure", label: "OpenAlex", detail: "Search failed or daily budget exhausted", url: "https://api.openalex.org/", reliability: { label: "low", score: 0.3, reason: "Provider failure" } });
  }

  if (crossref.status === "fulfilled") {
    for (const item of (crossref.value.message?.items || [])) {
      const title = String((item.title || [])[0] || "").trim();
      const doi = String(item.DOI || "");
      if (!title || !doi) continue;
      add({ kind: "document", label: title, detail: "Crossref · " + String((item["published-print"]?.["date-parts"]?.[0] || item.created?.["date-parts"]?.[0] || ["year unknown"])[0]), url: "https://doi.org/" + doi, data: { provider: "crossref", year: yearOf((item["published-print"]?.["date-parts"]?.[0] || item.created?.["date-parts"]?.[0] || [""])[0]) } });
    }
  } else {
    add({ kind: "source_failure", label: "Crossref", detail: "Search failed", url: "https://api.crossref.org/", reliability: { label: "low", score: 0.3, reason: "Provider failure" } });
  }

  if (pubmed.status === "fulfilled") {
    const ids = pubmed.value.esearchresult?.idlist || [];
    if (ids.length) {
      try {
        const summary = await getJson("https://eutils.ncbi.nlm.nih.gov/entrez/eutils/esummary.fcgi?db=pubmed&retmode=json&id=" + ids.join(","));
        for (const id of ids) {
          const record = summary.result?.[id];
          if (!record) continue;
          add({
            kind: "document", label: String(record.title || "PubMed record").replace(/\.$/, ""),
            detail: "PubMed · " + String(record.pubdate || "date unknown"),
            url: "https://pubmed.ncbi.nlm.nih.gov/" + id + "/",
            data: { provider: "pubmed", pmid: id, year: yearOf(record.pubdate), at: record.pubdate ? Math.floor(Date.parse(record.pubdate) / 1000) || null : null },
          });
        }
      } catch (_) {
        add({ kind: "source_failure", label: "PubMed records", detail: "Summary fetch failed", url: "https://pubmed.ncbi.nlm.nih.gov/", reliability: { label: "low", score: 0.3, reason: "Provider failure" } });
      }
    }
  } else {
    add({ kind: "source_failure", label: "PubMed", detail: "Search failed", url: "https://pubmed.ncbi.nlm.nih.gov/", reliability: { label: "low", score: 0.3, reason: "Provider failure" } });
  }

  if (archive.status === "fulfilled") {
    for (const doc of (archive.value.response?.docs || [])) {
      if (!doc.identifier) continue;
      add({
        kind: "archive", label: String((Array.isArray(doc.title) ? doc.title[0] : doc.title) || doc.identifier),
        detail: "Internet Archive" + (doc.date ? " · " + String(doc.date).slice(0, 10) : ""),
        url: "https://archive.org/details/" + encodeURIComponent(doc.identifier),
        data: { provider: "archive", identifier: doc.identifier, at: doc.date ? Math.floor(Date.parse(doc.date) / 1000) || null : null },
      });
    }
  } else {
    add({ kind: "source_failure", label: "Internet Archive", detail: "Search failed", url: "https://archive.org/", reliability: { label: "low", score: 0.3, reason: "Provider failure" } });
  }

  if (wikidata.status === "fulfilled") {
    const top = (wikidata.value.search || [])[0];
    for (const hit of (wikidata.value.search || []).slice(0, 3)) {
      add({
        kind: "entity", label: String(hit.label || hit.title || hit.id),
        detail: "Wikidata · " + String(hit.description || ""),
        url: "https://www.wikidata.org/wiki/" + hit.id,
        data: { provider: "wikidata", qid: hit.id },
      });
    }
    if (top && top.id) {
      try {
        const entity = await getJson("https://www.wikidata.org/wiki/Special:EntityData/" + top.id + ".json");
        const claims = entity.entities?.[top.id]?.claims || {};
        const coord = claims.P625 && claims.P625[0] && claims.P625[0].mainsnak?.datavalue?.value;
        if (coord && Number.isFinite(coord.latitude) && Number.isFinite(coord.longitude)) {
          add({
            kind: "geo", label: top.label || top.id,
            detail: "Coordinates from Wikidata: " + coord.latitude.toFixed(4) + ", " + coord.longitude.toFixed(4),
            url: "https://www.wikidata.org/wiki/" + top.id,
            data: { provider: "wikidata", lat: coord.latitude, lon: coord.longitude, qid: top.id },
          });
        }
      } catch (_) { /* coordinates are optional context */ }
    }
  } else {
    add({ kind: "source_failure", label: "Wikidata", detail: "Search failed", url: "https://www.wikidata.org/", reliability: { label: "low", score: 0.3, reason: "Provider failure" } });
  }

  if (openlibrary.status === "fulfilled") {
    for (const doc of (openlibrary.value.docs || []).slice(0, 4)) {
      if (!doc.key) continue;
      const author = Array.isArray(doc.author_name) ? doc.author_name[0] : doc.author_name;
      add({
        kind: "document",
        label: String(doc.title || "Open Library record"),
        detail: "Open Library" + (author ? " · " + author : "") + (doc.first_publish_year ? " · " + doc.first_publish_year : ""),
        url: "https://openlibrary.org" + doc.key,
        data: { provider: "openlibrary", year: doc.first_publish_year || null },
      });
    }
  } else {
    add({ kind: "source_failure", label: "Open Library", detail: "Search failed", url: "https://openlibrary.org/", reliability: { label: "low", score: 0.3, reason: "Provider failure" } });
  }
}

// ---------------------------------------------------------------- run
export async function runInvestigation(env, db, input = {}) {
  const type = normaliseType(input.type);
  if (!type) throw new Error("type must be domain, username, email or topic");
  const checked = normaliseTarget(type, input.target);
  if (!checked.ok) throw new Error(checked.error);
  const target = checked.target;
  const id = crypto.randomUUID();
  const startedAt = nowSec();
  await db.prepare(
    "INSERT INTO osint_investigations (id, type, target, status, created_at) VALUES (?,?,?,?,?)"
  ).bind(id, type, target, "running", startedAt).run();

  const findings = [];
  const add = (finding) => findings.push(finding);
  let error = "";
  try {
    if (type === "domain") await investigateDomain(target, add);
    else if (type === "username") await investigateUsername(target, add, env);
    else if (type === "email") await investigateEmail(target, add, env);
    else await investigateTopic(target, add);
  } catch (e) {
    error = String(e && e.message ? e.message : e).slice(0, 300);
  }

  const retrievedAt = nowSec();
  for (const finding of findings) {
    const reliability = finding.reliability || reliabilityFor(finding.url || "", finding.kind);
    const data = finding.data || {};
    const record = JSON.stringify({ kind: finding.kind, label: finding.label, detail: finding.detail || "", data });
    await db.prepare(
      "INSERT INTO osint_findings (id, investigation_id, kind, label, detail, url, retrieved_at, sha256, reliability, reliability_score, reliability_reason, data) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)"
    ).bind(
      crypto.randomUUID(), id, String(finding.kind || "note").slice(0, 40), String(finding.label || "").slice(0, 200),
      String(finding.detail || "").slice(0, 1000), String(finding.url || "").slice(0, 800), retrievedAt,
      await sha256Hex(record), reliability.label, reliability.score, reliability.reason, record.slice(0, 4000),
    ).run();
  }

  const usable = findings.filter((f) => f.kind !== "source_failure");
  const failures = findings.length - usable.length;
  const providers = new Set(usable.map((f) => { try { return new URL(f.url).hostname; } catch (_) { return ""; } }).filter(Boolean));
  const state = usable.length ? (failures ? "partial" : "complete") : "failed";
  const topScore = usable.reduce((max, f) => Math.max(max, (f.reliability || reliabilityFor(f.url || "")).score), 0);
  const reliability = topScore >= 0.85 ? "high" : topScore >= 0.6 ? "medium" : topScore > 0 ? "low" : "none";
  const summary = usable.length
    ? usable.length + " finding(s) from " + providers.size + " provider(s)" + (failures ? "; " + failures + " source(s) unavailable" : "")
    : "No usable finding; " + failures + " source(s) failed";
  await db.prepare(
    "UPDATE osint_investigations SET status = ?, summary = ?, reliability = ?, finding_count = ?, finished_at = ?, error = ? WHERE id = ?"
  ).bind(state, summary, reliability, usable.length, nowSec(), error, id).run();

  return {
    ok: usable.length > 0, id, type, target, status: state, summary, reliability,
    findings: usable.length, failures, error,
    note: "Public sources only. A finding records what a provider published; verify anything important against its primary source.",
    investigation: await getInvestigation(db, id),
  };
}

/**
 * Import findings produced by an external lawful tool (for example a Sherlock
 * run in GitHub Actions). The importer states its own source; nothing is
 * promoted to a higher reliability than its URL allows.
 */
export async function importFindings(env, db, payload = {}) {
  const type = normaliseType(payload.type) || "username";
  const checked = normaliseTarget(type, payload.target);
  if (!checked.ok) throw new Error(checked.error);
  const rows = Array.isArray(payload.findings) ? payload.findings.slice(0, 200) : [];
  if (!rows.length) throw new Error("findings must be a non-empty array");
  const id = crypto.randomUUID();
  const startedAt = nowSec();
  const tool = String(payload.tool || "external").slice(0, 40);
  await db.prepare(
    "INSERT INTO osint_investigations (id, type, target, status, created_at) VALUES (?,?,?,?,?)"
  ).bind(id, type, checked.target, "running", startedAt).run();
  let stored = 0;
  for (const row of rows) {
    const url = String(row.url || "").slice(0, 800);
    if (!/^https?:\/\//i.test(url)) continue;
    const label = String(row.label || "").slice(0, 200);
    if (!label) continue;
    const reliability = reliabilityFor(url, "profile_present");
    const record = JSON.stringify({ tool, label, detail: String(row.detail || "").slice(0, 500), found: row.found !== false });
    await db.prepare(
      "INSERT INTO osint_findings (id, investigation_id, kind, label, detail, url, retrieved_at, sha256, reliability, reliability_score, reliability_reason, data) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)"
    ).bind(
      crypto.randomUUID(), id, row.found === false ? "profile_absent" : "profile_present", label,
      String(row.detail || "").slice(0, 1000), url, nowSec(), await sha256Hex(record),
      reliability.label, reliability.score, reliability.reason, record.slice(0, 4000),
    ).run();
    stored += 1;
  }
  if (!stored) throw new Error("no finding had a label and an http(s) URL");
  const summary = stored + " finding(s) imported from " + tool;
  await db.prepare(
    "UPDATE osint_investigations SET status = ?, summary = ?, reliability = ?, finding_count = ?, finished_at = ? WHERE id = ?"
  ).bind("imported", summary, "low", stored, nowSec(), id).run();
  return { ok: true, id, imported: stored, summary, investigation: await getInvestigation(db, id) };
}

export async function getInvestigation(db, id) {
  const row = await db.prepare("SELECT * FROM osint_investigations WHERE id = ?").bind(String(id)).first();
  if (!row) return null;
  const found = await db.prepare(
    "SELECT kind, label, detail, url, retrieved_at, sha256, reliability, reliability_score, reliability_reason, data FROM osint_findings WHERE investigation_id = ? ORDER BY rowid ASC"
  ).bind(String(id)).all();
  const findings = (found.results || []).map((f) => {
    let data = {};
    try { data = JSON.parse(f.data || "{}").data || {}; } catch (_) { data = {}; }
    return { ...f, data };
  });
  const timeline = findings
    .map((f) => ({ at: Number(f.data && f.data.at) || null, label: f.label, kind: f.kind, url: f.url }))
    .filter((t) => Number.isFinite(t.at) && t.at > 0)
    .sort((a, b) => a.at - b.at)
    .map((t) => ({ ...t, date: new Date(t.at * 1000).toISOString() }));
  const geo = findings.filter((f) => f.kind === "geo" && Number.isFinite(f.data.lat) && Number.isFinite(f.data.lon))
    .map((f) => ({ label: f.label, lat: f.data.lat, lon: f.data.lon, url: f.url }));
  return { ...row, findings, timeline, geo };
}

export async function listInvestigations(db, limit = 25) {
  const rows = await db.prepare(
    "SELECT id, type, target, status, summary, reliability, finding_count, created_at, finished_at, error FROM osint_investigations ORDER BY created_at DESC LIMIT ?"
  ).bind(Math.max(1, Math.min(Number(limit) || 25, 100))).all();
  return rows.results || [];
}

/** Markdown report with citations, hashes and a timeline. */
export function renderReport(investigation) {
  const lines = [];
  lines.push("# OSINT report: " + investigation.target);
  lines.push("");
  lines.push("- Type: " + investigation.type);
  lines.push("- Status: " + investigation.status);
  lines.push("- Reliability: " + (investigation.reliability || "none"));
  lines.push("- Started: " + new Date(investigation.created_at * 1000).toISOString());
  lines.push("- Summary: " + (investigation.summary || ""));
  lines.push("");
  lines.push("## Findings");
  lines.push("");
  for (const f of investigation.findings || []) {
    lines.push("### " + f.label);
    lines.push("");
    lines.push("- Kind: " + f.kind);
    if (f.detail) lines.push("- Detail: " + f.detail);
    if (f.url) lines.push("- Source: " + f.url);
    lines.push("- Retrieved: " + new Date(f.retrieved_at * 1000).toISOString());
    lines.push("- Reliability: " + f.reliability + " (" + f.reliability_reason + ")");
    lines.push("- Record hash (SHA-256): " + f.sha256);
    lines.push("");
  }
  if ((investigation.timeline || []).length) {
    lines.push("## Timeline");
    lines.push("");
    for (const t of investigation.timeline) lines.push("- " + t.date + " · " + t.label + " · " + t.url);
    lines.push("");
  }
  if ((investigation.geo || []).length) {
    lines.push("## Geographic context");
    lines.push("");
    for (const g of investigation.geo) lines.push("- " + g.label + ": " + g.lat + ", " + g.lon + " · " + g.url);
    lines.push("");
  }
  lines.push("---");
  lines.push("");
  lines.push("Public-source research only. Findings are provider records, not confirmed conclusions.");
  return lines.join("\n");
}
