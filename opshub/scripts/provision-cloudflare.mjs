/**
 * Provision OpsHub's Cloudflare D1 and R2 bindings idempotently.
 *
 * Uses only CLOUDFLARE_ACCOUNT_ID and CLOUDFLARE_API_TOKEN from the
 * deployment environment. Never logs credentials or API response bodies.
 * Run from the opshub/ directory before Wrangler deploy.
 */
import fs from "node:fs";
import { parseJsonc } from "./jsonc.mjs";

const accountId = String(process.env.CLOUDFLARE_ACCOUNT_ID || "").trim();
const token = String(process.env.CLOUDFLARE_API_TOKEN || "").trim();
if (!/^[a-f0-9]{32}$/i.test(accountId)) {
  throw new Error("CLOUDFLARE_ACCOUNT_ID is missing or is not a 32-character account ID");
}
if (!token) throw new Error("CLOUDFLARE_API_TOKEN is not available to this workflow");

const apiBase = `https://api.cloudflare.com/client/v4/accounts/${accountId}`;
async function apiEnvelope(path, options = {}) {
  const response = await fetch(apiBase + path, {
    ...options,
    headers: {
      Authorization: `Bearer ${token}`,
      "Content-Type": "application/json",
      ...(options.headers || {}),
    },
  });
  let payload;
  try { payload = await response.json(); } catch { payload = null; }
  if (!response.ok || payload?.success !== true) {
    const errors = Array.isArray(payload?.errors)
      ? payload.errors.map((e) => e.code).filter(Boolean).join(",")
      : "";
    throw new Error(`Cloudflare API request failed (${response.status})${errors ? `; codes: ${errors}` : ""}`);
  }
  return payload;
}

async function api(path, options = {}) {
  return (await apiEnvelope(path, options)).result;
}

async function listAll(path) {
  const all = [];
  let page = 1;
  while (true) {
    const join = path.includes("?") ? "&" : "?";
    const result = await api(`${path}${join}page=${page}&per_page=100`);
    if (!Array.isArray(result)) throw new Error("Cloudflare returned an unexpected list response");
    all.push(...result);
    if (result.length < 100) return all;
    page += 1;
    if (page > 20) throw new Error("Cloudflare resource listing exceeded the safety page limit");
  }
}

async function ensureD1(name) {
  let dbs = await listAll("/d1/database");
  let db = dbs.find((item) => item.name === name);
  if (!db) {
    try {
      db = await api("/d1/database", {
        method: "POST",
        body: JSON.stringify({ name }),
      });
    } catch (error) {
      // A concurrent workflow may have created it; re-read before failing.
      dbs = await listAll("/d1/database");
      db = dbs.find((item) => item.name === name);
      if (!db) throw error;
    }
  }
  if (!db?.uuid) throw new Error(`D1 database "${name}" exists but has no UUID in the API response`);
  return db.uuid;
}

async function listR2Buckets() {
  const buckets = [];
  let cursor = "";
  let pages = 0;
  do {
    const query = new URLSearchParams({ per_page: "1000" });
    if (cursor) query.set("cursor", cursor);
    const envelope = await apiEnvelope(`/r2/buckets?${query.toString()}`);
    const result = envelope.result;
    if (!Array.isArray(result?.buckets)) {
      throw new Error("Cloudflare returned an unexpected R2 bucket-list response");
    }
    buckets.push(...result.buckets);
    cursor = String(envelope?.result_info?.cursor || "");
    pages += 1;
    if (pages > 20) throw new Error("R2 bucket listing exceeded the safety page limit");
  } while (cursor);
  return buckets;
}

async function ensureR2(name) {
  let buckets = await listR2Buckets();
  if (buckets.some((item) => item.name === name)) return;
  try {
    await api("/r2/buckets", {
      method: "POST",
      body: JSON.stringify({ name }),
    });
  } catch (error) {
    // Re-read after a possible concurrent create; never delete or replace data.
    buckets = await listR2Buckets();
    if (!buckets.some((item) => item.name === name)) throw error;
  }
}

const configPath = "wrangler.jsonc";
// Keep wrangler.jsonc documented: comments are stripped outside strings before
// parsing, so a note can never break provisioning again.
const config = parseJsonc(fs.readFileSync(configPath, "utf8"));
const d1Binding = (config.d1_databases || []).find((item) => item.binding === "DB");
const r2Binding = (config.r2_buckets || []).find((item) => item.binding === "FILES");
if (!d1Binding) throw new Error('wrangler.jsonc is missing the "DB" D1 binding');
if (!r2Binding || r2Binding.bucket_name !== "files") {
  throw new Error('wrangler.jsonc must declare the existing "FILES" → "files" R2 binding');
}

const databaseId = await ensureD1("opshub");
await ensureR2("files");
d1Binding.database_id = databaseId;
fs.writeFileSync(configPath, JSON.stringify(config, null, 2) + "\n", { mode: 0o600 });
console.log("Cloudflare storage ready: D1 database and R2 bucket verified; IDs are not logged.");
