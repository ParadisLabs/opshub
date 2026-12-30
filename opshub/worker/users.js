/**
 * Multi-user dashboard access for OpsHub.
 *
 * The owner keeps the existing HTTP Basic credential (operator +
 * DASHBOARD_PASSWORD). Secondary users are stored in D1 with a PBKDF2-SHA256
 * passcode hash, per-engine permissions, and server-side sessions. A session
 * cookie only identifies an actor: every request reloads the user row and the
 * current permissions from D1, so deactivation or a permission change applies
 * immediately without a redeploy.
 *
 * Authorization is never done in the browser. The middleware below runs before
 * every /dashboard/* and /social/* handler, denies secondary users on
 * owner-only routes, and checks the engine permission (and, for writes, the
 * "approved" level) for each request.
 */

import { lifecycleSummary } from "./lifecycle.js";

export const ACCESS_LEVELS = ["hidden", "read_only", "approved"];

// Engine registry. Identifiers follow the owner's requested permission table.
// Each entry maps to real routes and modules that exist in this worker:
//  - faceless_studio / faceless_turkce are the two studios that were renamed to
//    trendscope-studio and turkish-true-crime-studio (same engines/routes).
//  - osint is the OSINT workspace plus the OSINT View live map, added so the
//    owner can grant or hide it like any other engine.
export const ENGINES = [
  {
    id: "market", label: "Market intelligence",
    description: "Economic calendar, market headlines and market news.",
    read: "View the economic calendar, market headlines and market news.",
    approved: null,
  },
  {
    id: "icc", label: "ICC Engine",
    description: "ICC signals, instruments, watchlist and outcome statistics (shadow and paper only).",
    read: "View ICC signals, instruments, watchlist, outcome statistics and performance.",
    approved: "Run the ICC shadow scan, manage the watchlist, evaluate signal outcomes and flag a signal for owner review.",
  },
  {
    id: "trades", label: "Trade tracking",
    description: "Paper trade ledger, tracking and trade import.",
    read: "View paper trade plans, paper trade history and trade tracking.",
    approved: "Create paper plans from stored signals, track signals and import trades.",
  },
  {
    id: "business_flip", label: "Business Flip",
    description: "Saved deals, deal evidence and deal workflow decisions.",
    read: "View saved deals, deal evidence and the deal pipeline.",
    approved: "Search deals, import listings, change deal state or draft, archive deals and queue a saved-deal sync.",
  },
  {
    id: "faceless_studio", label: "TrendScope Studio",
    description: "TrendScope Studio engine (former Faceless Studio, repo trendscope-studio).",
    read: "View TrendScope Studio production status and recent jobs.",
    approved: null,
  },
  {
    id: "faceless_turkce", label: "Turkish True Crime Studio",
    description: "Turkish True Crime Studio engine (former Faceless Turkce Studio, repo turkish-true-crime-studio).",
    read: "View Turkish True Crime Studio production status and recent jobs.",
    approved: null,
  },
  {
    id: "deep_history", label: "Deep History Studio",
    description: "Deep History Studio engine (repo deep-history-studio).",
    read: "View Deep History Studio production status and recent jobs.",
    approved: null,
  },
  {
    id: "news", label: "News",
    description: "RSS headlines and the notification feed.",
    read: "Read RSS headlines and the notification feed.",
    approved: "Mark notifications as read.",
  },
  {
    id: "infrastructure", label: "Infrastructure",
    description: "Project lifecycle, schedules and platform status.",
    read: "View project lifecycle, schedules and platform status.",
    approved: null,
  },
  {
    id: "osint", label: "OSINT View",
    description: "Public-source OSINT investigations and the OSINT View live map (aircraft, satellites, earthquakes, wildfires and vessels).",
    read: "View OSINT investigations and open the OSINT View live map.",
    approved: "Run and import OSINT investigations.",
  },
];
export const ENGINE_IDS = ENGINES.map((e) => e.id);

// Granular organization permissions. They are separate from the engine
// read_only/approved level: an approved ICC user still cannot decide on a
// trade opportunity unless the specific grant is present. Studio grants are
// per studio, so a user can trigger one studio and only read another.
export const ORG_STUDIOS = [
  { id: "trendscope", label: "TrendScope Studio (Faceless Studio)", engine_id: "faceless_studio" },
  { id: "true-crime", label: "Turkish True Crime Studio (Faceless Türkçe Studio)", engine_id: "faceless_turkce" },
  { id: "deep-history", label: "Deep History Studio", engine_id: "deep_history" },
];
export const STUDIO_GRANT_ACTIONS = [
  ["view", "View studio"],
  ["history", "View production history"],
  ["trigger", "Trigger production"],
  ["monitor", "Monitor jobs"],
  ["download", "Download deliverables"],
  ["deliver", "Upload or confirm delivery"],
  ["review", "Review and approve output"],
];
export const ICC_GRANTS = [
  ["icc.view_analytics", "View ICC historical performance analytics"],
  ["icc.view_opportunities", "View assigned trade opportunities"],
  ["icc.decide_take", "TAKE an assigned opportunity"],
  ["icc.decide_skip", "SKIP an assigned opportunity"],
  ["icc.view_trade_history", "View resolved trade history"],
  ["icc.record_execution", "Record an actual execution against an accepted opportunity"],
  ["icc.manage_assignments", "Assign opportunities to operators"],
  ["icc.manage_opportunities", "Publish opportunities from eligible signals"],
];
export const GRANULAR_PERMISSIONS = [
  ...ICC_GRANTS.map(([id, label]) => ({ id, label, group: "icc" })),
  ...ORG_STUDIOS.flatMap((studio) => STUDIO_GRANT_ACTIONS.map(([action, label]) => ({
    id: `studio.${studio.id}.${action}`,
    label: `${studio.label}: ${label}`,
    group: "studio",
    studio: studio.id,
    action,
  }))),
];
export const GRANT_IDS = GRANULAR_PERMISSIONS.map((g) => g.id);
export const ORG_ROLES = ["director", "trading_operator", "studio_operator", "collaborator", "viewer"];
export function normalizeGrants(input) {
  if (input == null) return { value: [] };
  if (!Array.isArray(input)) return { error: "grants must be an array" };
  const out = [];
  const seen = new Set();
  for (const raw of input) {
    const id = String(typeof raw === "object" && raw ? (raw.id || raw.permission || "") : (raw || "")).trim();
    if (!GRANT_IDS.includes(id)) return { error: `unknown permission grant: ${id || "(empty)"}` };
    if (!seen.has(id)) { seen.add(id); out.push(id); }
  }
  return { value: out };
}
export function normalizeOrgRole(value) {
  if (value === undefined) return null;
  const role = String(value || "").trim().toLowerCase() || "collaborator";
  if (!ORG_ROLES.includes(role)) return { error: "org_role must be one of " + ORG_ROLES.join(", ") };
  return { value: role };
}
const ENGINE_LABELS = Object.fromEntries(ENGINES.map((e) => [e.id, e.label]));
const ENGINE_BY_ID = Object.fromEntries(ENGINES.map((e) => [e.id, e]));

// Only engines with a capability string expose approved write actions. This
// keeps the owner UI honest: it never offers "Approved actions" for an engine
// that has no write route for secondary users.
export function canEngineWrite(engineId) {
  const engine = ENGINE_BY_ID[engineId];
  return !!(engine && engine.approved);
}

export const REPO_ENGINES = {
  "trendscope-studio": ["faceless_studio"],
  "turkish-true-crime-studio": ["faceless_turkce"],
  "deep-history-studio": ["deep_history"],
  "icc-engine": ["icc", "trades"],
  "flip-broker": ["business_flip"],
  "rwanda-crypto-access-platform": ["infrastructure"],
};

export const STUDIO_ENGINES = {
  trendscope: ["faceless_studio"],
  "trendscope-studio": ["faceless_studio"],
  "true-crime": ["faceless_turkce"],
  "turkish-true-crime-studio": ["faceless_turkce"],
  "deep-history": ["deep_history"],
  "deep-history-studio": ["deep_history"],
};

const PROJECT_ENGINES = {
  opshub: ["infrastructure"],
  "trendscope-studio": ["faceless_studio"],
  "turkish-true-crime-studio": ["faceless_turkce"],
  "deep-history-studio": ["deep_history"],
  "icc-engine": ["icc", "trades"],
  "flip-broker": ["business_flip"],
  "rwanda-crypto-access-platform": ["infrastructure"],
};

function enginesForService(service) {
  const s = String(service || "").trim().toLowerCase();
  if (!s) return ["infrastructure"];
  if (s.includes("flip")) return ["business_flip"];
  if (s.includes("icc")) return ["icc", "trades"];
  if (s.includes("trendscope") || s.includes("faceless") || s.includes("studio-en")) return ["faceless_studio"];
  if (s.includes("true-crime") || s.includes("truecrime") || s.includes("turkce") || s.includes("studio-tr")) return ["faceless_turkce"];
  if (s.includes("deep-history") || s.includes("deep_history") || s.includes("studio-dh")) return ["deep_history"];
  if (s.includes("market")) return ["market"];
  if (s.includes("news") || s.includes("headline")) return ["news"];
  return ["infrastructure"];
}

export function enginesForStudio(studio) {
  return STUDIO_ENGINES[String(studio || "").trim().toLowerCase()] || [];
}

// ---------------------------------------------------------------------------
// Schema
// ---------------------------------------------------------------------------

export const USER_DDL = [
  `CREATE TABLE IF NOT EXISTS users (
     id TEXT PRIMARY KEY,
     username TEXT NOT NULL UNIQUE COLLATE NOCASE,
     display_name TEXT NOT NULL,
     password_hash TEXT NOT NULL,
     role TEXT NOT NULL DEFAULT 'user' CHECK (role IN ('owner', 'user')),
     status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'disabled', 'revoked')),
     must_change_password INTEGER NOT NULL DEFAULT 1,
     created_at INTEGER NOT NULL,
     updated_at INTEGER NOT NULL,
     last_login_at INTEGER
   )`,
  `CREATE TABLE IF NOT EXISTS user_permissions (
     id TEXT PRIMARY KEY,
     user_id TEXT NOT NULL,
     engine_id TEXT NOT NULL,
     access_level TEXT NOT NULL DEFAULT 'read_only' CHECK (access_level IN ('read_only', 'approved')),
     enabled INTEGER NOT NULL DEFAULT 1,
     updated_at INTEGER NOT NULL,
     UNIQUE (user_id, engine_id)
   )`,
  `CREATE INDEX IF NOT EXISTS idx_user_permissions_user ON user_permissions(user_id)`,
  `CREATE TABLE IF NOT EXISTS user_sessions (
     id TEXT PRIMARY KEY,
     user_id TEXT NOT NULL,
     session_token_hash TEXT NOT NULL UNIQUE,
     expires_at INTEGER NOT NULL,
     created_at INTEGER NOT NULL,
     revoked_at INTEGER
   )`,
  `CREATE INDEX IF NOT EXISTS idx_user_sessions_user ON user_sessions(user_id)`,
  `CREATE TABLE IF NOT EXISTS access_audit_log (
     id TEXT PRIMARY KEY,
     actor_user_id TEXT,
     target_user_id TEXT,
     action TEXT NOT NULL,
     details TEXT NOT NULL DEFAULT '{}',
     created_at INTEGER NOT NULL
   )`,
  `CREATE INDEX IF NOT EXISTS idx_access_audit_created ON access_audit_log(created_at)`,
  `CREATE TABLE IF NOT EXISTS user_grants (
     id TEXT PRIMARY KEY,
     user_id TEXT NOT NULL,
     permission TEXT NOT NULL,
     created_at INTEGER NOT NULL,
     UNIQUE (user_id, permission)
   )`,
  `CREATE INDEX IF NOT EXISTS idx_user_grants_user ON user_grants(user_id)`,
  `CREATE TABLE IF NOT EXISTS user_profiles (
     user_id TEXT PRIMARY KEY,
     org_role TEXT NOT NULL DEFAULT 'collaborator',
     updated_at INTEGER NOT NULL
   )`,
];

const userReady = new WeakSet();
export async function ensureUserTables(db) {
  if (userReady.has(db)) return;
  for (const sql of USER_DDL) await db.prepare(sql).run();
  userReady.add(db);
}

// ---------------------------------------------------------------------------
// Crypto helpers (Web Crypto only, same runtime model as the rest of the worker)
// ---------------------------------------------------------------------------

const enc = new TextEncoder();
const PBKDF2_ITERATIONS = 100000; // Cloudflare Workers caps PBKDF2 at 100000
const PBKDF2_LABEL = "pbkdf2_sha256";

function toB64(bytes) {
  let bin = "";
  for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
  return btoa(bin);
}

function fromB64(text) {
  const bin = atob(String(text || ""));
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

function randomBytes(n) {
  const out = new Uint8Array(n);
  crypto.getRandomValues(out);
  return out;
}

export function randomToken(n = 32) {
  return toB64(randomBytes(n)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function randomId(prefix, bytes = 12) {
  const hex = Array.from(randomBytes(bytes)).map((b) => b.toString(16).padStart(2, "0")).join("");
  return prefix + "_" + hex;
}

export async function sha256Hex(text) {
  const digest = await crypto.subtle.digest("SHA-256", enc.encode(String(text)));
  return Array.from(new Uint8Array(digest)).map((b) => b.toString(16).padStart(2, "0")).join("");
}

async function deriveBits(passcode, salt, iterations, lengthBits) {
  const key = await crypto.subtle.importKey("raw", enc.encode(String(passcode)), "PBKDF2", false, ["deriveBits"]);
  return new Uint8Array(await crypto.subtle.deriveBits(
    { name: "PBKDF2", hash: "SHA-256", salt, iterations },
    key,
    lengthBits,
  ));
}

/** Hash a passcode as pbkdf2_sha256$<iterations>$<salt b64>$<hash b64>. */
export async function hashPasscode(passcode, salt) {
  const saltBytes = salt || randomBytes(16);
  const bits = await deriveBits(passcode, saltBytes, PBKDF2_ITERATIONS, 256);
  return `${PBKDF2_LABEL}$${PBKDF2_ITERATIONS}$${toB64(saltBytes)}$${toB64(bits)}`;
}

/** Constant-time check of a passcode against a stored hash. */
export async function verifyPasscode(passcode, stored) {
  const parts = String(stored || "").split("$");
  if (parts.length !== 4 || parts[0] !== PBKDF2_LABEL) return false;
  const iterations = Number(parts[1]);
  if (!Number.isFinite(iterations) || iterations < 1000 || iterations > PBKDF2_ITERATIONS) return false;
  let salt;
  let expected;
  try {
    salt = fromB64(parts[2]);
    expected = fromB64(parts[3]);
  } catch (e) {
    return false;
  }
  if (!salt.length || !expected.length) return false;
  const actual = await deriveBits(passcode, salt, iterations, expected.length * 8);
  if (actual.length !== expected.length) return false;
  let diff = 0;
  for (let i = 0; i < actual.length; i++) diff |= actual[i] ^ expected[i];
  return diff === 0;
}

const PASSCODE_ALPHABET = "abcdefghjkmnpqrstuvwxyzABCDEFGHJKMNPQRSTUVWXYZ23456789";

/** Generate a readable temporary passcode (12 characters, no ambiguous glyphs). */
export function generatePasscode(length = 12) {
  const bytes = randomBytes(length);
  let out = "";
  for (let i = 0; i < length; i++) out += PASSCODE_ALPHABET[bytes[i] % PASSCODE_ALPHABET.length];
  return out;
}

// ---------------------------------------------------------------------------
// Validation
// ---------------------------------------------------------------------------

const USERNAME_RE = /^[a-z0-9][a-z0-9_-]{2,31}$/;
const PASSCODE_MIN = 8;
const PASSCODE_MAX = 128;

export function normalizeUsername(value) {
  return String(value == null ? "" : value).trim().toLowerCase();
}

export function validateUsername(username) {
  return USERNAME_RE.test(String(username || ""));
}

function validatePasscode(passcode) {
  const value = String(passcode == null ? "" : passcode);
  if (value.length < PASSCODE_MIN) return `passcode must be at least ${PASSCODE_MIN} characters`;
  if (value.length > PASSCODE_MAX) return `passcode must be at most ${PASSCODE_MAX} characters`;
  return null;
}

function normalizeDisplayName(value) {
  const name = String(value == null ? "" : value).trim().replace(/\s+/g, " ");
  if (!name) return { error: "display name is required" };
  if (name.length > 80) return { error: "display name must be at most 80 characters" };
  return { value: name };
}

/**
 * Normalise a permission list. Only valid engine ids are accepted.
 * Missing access_level defaults to read_only, never approved. A hidden level
 * removes the engine grant. Duplicate engine ids keep the last entry.
 */
export function normalizePermissions(input) {
  if (input == null) return { value: [] };
  if (!Array.isArray(input)) return { error: "permissions must be an array" };
  const map = new Map();
  for (const raw of input) {
    if (!raw || typeof raw !== "object") return { error: "invalid permission entry" };
    const engineId = String(raw.engine_id || "").trim();
    if (!ENGINE_IDS.includes(engineId)) return { error: `unknown engine: ${engineId || "(empty)"}` };
    let level = String(raw.access_level || "read_only").trim().toLowerCase();
    if (!ACCESS_LEVELS.includes(level)) return { error: `unknown access level: ${level}` };
    // A read-only engine cannot use the approved level; store the truthful level.
    if (level === "approved" && !canEngineWrite(engineId)) level = "read_only";
    if (level === "hidden" || raw.enabled === false || raw.enabled === 0) {
      map.delete(engineId);
    } else {
      map.set(engineId, level);
    }
  }
  return {
    value: [...map.entries()].map(([engine_id, access_level]) => ({ engine_id, access_level })),
  };
}

// ---------------------------------------------------------------------------
// Audit log
// ---------------------------------------------------------------------------

export async function audit(db, { actor = null, target = null, action, details = {} } = {}) {
  if (!db || !action) return;
  const actorId = actor && typeof actor === "object" ? String(actor.id || actor.username || "") || null : (actor || null);
  const targetId = target && typeof target === "object" ? String(target.id || "") || null : (target || null);
  const clean = {};
  for (const [key, value] of Object.entries(details || {})) {
    if (value === undefined) continue;
    clean[key] = value;
  }
  const raw = JSON.stringify(clean);
  await db.prepare(
    "INSERT INTO access_audit_log (id, actor_user_id, target_user_id, action, details, created_at) VALUES (?,?,?,?,?,?)",
  ).bind(randomId("aud", 10), actorId === "owner" ? "owner" : actorId, targetId, String(action).slice(0, 80), raw.slice(0, 1000), Math.floor(Date.now() / 1000)).run();
}

export async function listAudit(db, limit = 100) {
  const rows = await db.prepare(
    "SELECT id, actor_user_id, target_user_id, action, details, created_at FROM access_audit_log ORDER BY created_at DESC, rowid DESC LIMIT ?",
  ).bind(Math.max(1, Math.min(500, Number(limit) || 100))).all();
  return (rows.results || []).map((row) => {
    let details = {};
    try { details = JSON.parse(row.details || "{}"); } catch (_) { details = {}; }
    return { ...row, details };
  });
}

// ---------------------------------------------------------------------------
// Users and permissions
// ---------------------------------------------------------------------------

export async function listPermissionRows(db, userId) {
  const rows = await db.prepare(
    "SELECT engine_id, access_level, enabled, updated_at FROM user_permissions WHERE user_id = ? ORDER BY engine_id",
  ).bind(userId).all();
  return (rows.results || []).map((row) => ({
    engine_id: row.engine_id,
    engine_label: ENGINE_LABELS[row.engine_id] || row.engine_id,
    access_level: row.access_level,
    enabled: Number(row.enabled) === 1,
    updated_at: row.updated_at,
  }));
}

export function publicUser(row, permissions = [], grants = []) {
  const active = permissions.filter((p) => p.enabled && p.access_level !== "hidden");
  return {
    id: row.id,
    username: row.username,
    display_name: row.display_name,
    role: row.role || "user",
    org_role: row.org_role || "collaborator",
    grants: grants.map((g) => ({ id: g, label: (GRANULAR_PERMISSIONS.find((p) => p.id === g) || {}).label || g })),
    status: row.status,
    must_change_password: Number(row.must_change_password) === 1,
    created_at: row.created_at,
    updated_at: row.updated_at,
    last_login_at: row.last_login_at || null,
    enabled_engines: active.length,
    permissions: active.map((p) => ({
      engine_id: p.engine_id,
      engine_label: p.engine_label || ENGINE_LABELS[p.engine_id] || p.engine_id,
      access_level: p.access_level,
    })),
  };
}

async function getUserRow(db, id) {
  return db.prepare(
    "SELECT u.id, u.username, u.display_name, u.role, u.status, u.must_change_password, u.created_at, u.updated_at, u.last_login_at, COALESCE(p.org_role, 'collaborator') AS org_role FROM users u LEFT JOIN user_profiles p ON p.user_id = u.id WHERE u.id = ?",
  ).bind(id).first();
}

export async function listGrantIds(db, userId) {
  const rows = await db.prepare("SELECT permission FROM user_grants WHERE user_id = ? ORDER BY permission").bind(userId).all();
  return (rows.results || []).map((r) => String(r.permission)).filter((id) => GRANT_IDS.includes(id));
}

async function replaceGrants(db, userId, grants) {
  await db.prepare("DELETE FROM user_grants WHERE user_id = ?").bind(userId).run();
  const now = Math.floor(Date.now() / 1000);
  for (const permission of grants) {
    await db.prepare("INSERT INTO user_grants (id, user_id, permission, created_at) VALUES (?,?,?,?)")
      .bind(randomId("grt"), userId, permission, now).run();
  }
}

export async function getUserWithPermissions(db, id) {
  const row = await getUserRow(db, id);
  if (!row) return null;
  const permissions = await listPermissionRows(db, id);
  const grants = await listGrantIds(db, id);
  return publicUser(row, permissions, grants);
}

export async function listUsers(db) {
  const rows = await db.prepare(
    "SELECT id, username, display_name, role, status, must_change_password, created_at, updated_at, last_login_at FROM users ORDER BY created_at ASC, username ASC",
  ).all();
  const permRows = await db.prepare(
    "SELECT user_id, engine_id, access_level, enabled, updated_at FROM user_permissions ORDER BY engine_id",
  ).all();
  const byUser = new Map();
  for (const row of permRows.results || []) {
    if (!byUser.has(row.user_id)) byUser.set(row.user_id, []);
    byUser.get(row.user_id).push({
      engine_id: row.engine_id,
      engine_label: ENGINE_LABELS[row.engine_id] || row.engine_id,
      access_level: row.access_level,
      enabled: Number(row.enabled) === 1,
      updated_at: row.updated_at,
    });
  }
  const grantRows = await db.prepare("SELECT user_id, permission FROM user_grants ORDER BY permission").all();
  const grantsByUser = new Map();
  for (const row of grantRows.results || []) {
    if (!grantsByUser.has(row.user_id)) grantsByUser.set(row.user_id, []);
    grantsByUser.get(row.user_id).push(row.permission);
  }
  const profileRows = await db.prepare("SELECT user_id, org_role FROM user_profiles").all();
  const roleByUser = new Map((profileRows.results || []).map((r) => [r.user_id, r.org_role]));
  return (rows.results || []).map((row) => publicUser(
    { ...row, org_role: roleByUser.get(row.id) || "collaborator" },
    byUser.get(row.id) || [],
    grantsByUser.get(row.id) || [],
  ));
}

async function replacePermissions(db, userId, permissions) {
  await db.prepare("DELETE FROM user_permissions WHERE user_id = ?").bind(userId).run();
  const now = Math.floor(Date.now() / 1000);
  for (const perm of permissions) {
    await db.prepare(
      "INSERT INTO user_permissions (id, user_id, engine_id, access_level, enabled, updated_at) VALUES (?,?,?,?,1,?)",
    ).bind(randomId("prm"), userId, perm.engine_id, perm.access_level, now).run();
  }
}

export async function createUser(db, input = {}, actor = "owner") {
  await ensureUserTables(db);
  const display = normalizeDisplayName(input.display_name);
  if (display.error) return { error: display.error, status: 400 };
  const username = normalizeUsername(input.username);
  if (!validateUsername(username)) {
    return { error: "username must be 3-32 characters: lowercase letters, numbers, - or _", status: 400 };
  }
  let passcode = input.passcode == null ? "" : String(input.passcode);
  let generated = false;
  if (!passcode) {
    passcode = generatePasscode();
    generated = true;
  }
  const passError = validatePasscode(passcode);
  if (passError) return { error: passError, status: 400 };
  const hasPerms = input.permissions !== undefined || input.engines !== undefined;
  const permsInput = hasPerms ? (input.permissions !== undefined ? input.permissions : input.engines) : ENGINES.map((e) => ({ engine_id: e.id, access_level: "read_only" }));
  const perms = normalizePermissions(permsInput);
  if (perms.error) return { error: perms.error, status: 400 };
  const grants = normalizeGrants(input.grants);
  if (grants.error) return { error: grants.error, status: 400 };
  const orgRole = normalizeOrgRole(input.org_role);
  if (orgRole && orgRole.error) return { error: orgRole.error, status: 400 };

  const existing = await db.prepare("SELECT id FROM users WHERE username = ? COLLATE NOCASE").bind(username).first();
  if (existing) return { error: "username already exists", status: 409 };

  const now = Math.floor(Date.now() / 1000);
  const id = randomId("usr");
  const hash = await hashPasscode(passcode);
  try {
    await db.prepare(
      "INSERT INTO users (id, username, display_name, password_hash, role, status, must_change_password, created_at, updated_at, last_login_at) VALUES (?,?,?,?,?,?,?,?,?,?)",
    ).bind(id, username, display.value, hash, "user", "active", 1, now, now, null).run();
  } catch (e) {
    if (/unique/i.test(String(e && e.message))) return { error: "username already exists", status: 409 };
    throw e;
  }
  await replacePermissions(db, id, perms.value);
  await replaceGrants(db, id, grants.value);
  await db.prepare("INSERT INTO user_profiles (user_id, org_role, updated_at) VALUES (?,?,?)")
    .bind(id, (orgRole && orgRole.value) || "collaborator", now).run();
  const user = await getUserWithPermissions(db, id);
  await audit(db, { actor, target: id, action: "user.created", details: { username, engines: perms.value.length, org_role: (orgRole && orgRole.value) || "collaborator", grants: grants.value } });
  return { user, passcode, generated };
}

export async function updateUser(db, id, patch = {}, actor = "owner") {
  await ensureUserTables(db);
  const row = await getUserRow(db, id);
  if (!row) return { error: "user not found", status: 404 };
  let displayName = row.display_name;
  if (patch.display_name !== undefined) {
    const display = normalizeDisplayName(patch.display_name);
    if (display.error) return { error: display.error, status: 400 };
    displayName = display.value;
  }
  let permissionsChanged = false;
  let perms = null;
  if (patch.permissions !== undefined || patch.engines !== undefined) {
    perms = normalizePermissions(patch.permissions !== undefined ? patch.permissions : patch.engines);
    if (perms.error) return { error: perms.error, status: 400 };
    permissionsChanged = true;
  }
  const now = Math.floor(Date.now() / 1000);
  await db.prepare("UPDATE users SET display_name = ?, updated_at = ? WHERE id = ?").bind(displayName, now, id).run();
  if (permissionsChanged) await replacePermissions(db, id, perms.value);
  let grantsChanged = false;
  if (patch.grants !== undefined) {
    const g = normalizeGrants(patch.grants);
    if (g.error) return { error: g.error, status: 400 };
    await replaceGrants(db, id, g.value);
    grantsChanged = true;
  }
  let orgRoleChanged = false;
  if (patch.org_role !== undefined) {
    const r = normalizeOrgRole(patch.org_role);
    if (r.error) return { error: r.error, status: 400 };
    await db.prepare("INSERT INTO user_profiles (user_id, org_role, updated_at) VALUES (?,?,?) ON CONFLICT(user_id) DO UPDATE SET org_role = excluded.org_role, updated_at = excluded.updated_at")
      .bind(id, r.value, now).run();
    orgRoleChanged = true;
    await audit(db, { actor, target: id, action: "user.role_updated", details: { username: row.username, org_role: r.value } });
  }
  if (grantsChanged) {
    const g = normalizeGrants(patch.grants);
    await audit(db, { actor, target: id, action: "user.grants_updated", details: { username: row.username, grants: g.value } });
  }
  const user = await getUserWithPermissions(db, id);
  if (permissionsChanged) {
    await audit(db, {
      actor, target: id, action: "user.permissions_updated",
      details: {
        username: row.username,
        display_name: displayName,
        engines: perms.value.map((p) => `${p.engine_id}:${p.access_level}`),
      },
    });
  }
  if (!permissionsChanged || patch.display_name !== undefined) {
    await audit(db, {
      actor, target: id, action: "user.updated",
      details: { username: row.username, display_name: displayName },
    });
  }
  return { user };
}

export async function resetUserPasscode(db, id, passcodeInput, actor = "owner") {
  await ensureUserTables(db);
  const row = await getUserRow(db, id);
  if (!row) return { error: "user not found", status: 404 };
  let passcode = passcodeInput == null ? "" : String(passcodeInput);
  let generated = false;
  if (!passcode) {
    passcode = generatePasscode();
    generated = true;
  }
  const passError = validatePasscode(passcode);
  if (passError) return { error: passError, status: 400 };
  const hash = await hashPasscode(passcode);
  const now = Math.floor(Date.now() / 1000);
  await db.prepare(
    "UPDATE users SET password_hash = ?, must_change_password = 1, updated_at = ? WHERE id = ?",
  ).bind(hash, now, id).run();
  await revokeAllUserSessions(db, id);
  await audit(db, { actor, target: id, action: "user.passcode_reset", details: { username: row.username } });
  return { passcode, generated };
}

export async function setUserStatus(db, id, statusInput, actor = "owner") {
  await ensureUserTables(db);
  const status = String(statusInput || "").trim().toLowerCase();
  if (!["active", "disabled", "revoked"].includes(status)) {
    return { error: "status must be active, disabled or revoked", status: 400 };
  }
  const row = await getUserRow(db, id);
  if (!row) return { error: "user not found", status: 404 };
  if (row.status === "revoked" && status !== "revoked") {
    return { error: "revoked accounts cannot be reactivated; create a new user", status: 409 };
  }
  const now = Math.floor(Date.now() / 1000);
  await db.prepare("UPDATE users SET status = ?, updated_at = ? WHERE id = ?").bind(status, now, id).run();
  if (status !== "active") await revokeAllUserSessions(db, id);
  const action = status === "active" ? "user.activated" : status === "disabled" ? "user.disabled" : "user.revoked";
  await audit(db, { actor, target: id, action, details: { username: row.username, from: row.status, to: status } });
  return { user: await getUserWithPermissions(db, id) };
}

// ---------------------------------------------------------------------------
// Authentication and sessions
// ---------------------------------------------------------------------------

export const SESSION_COOKIE = "opshub_user";
export const SESSION_TTL_S = 12 * 60 * 60;

export function sessionCookie(token, maxAge = SESSION_TTL_S) {
  return `${SESSION_COOKIE}=${token}; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=${Math.max(0, Math.floor(maxAge))}`;
}

export function clearSessionCookie() {
  return `${SESSION_COOKIE}=; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=0`;
}

export function parseCookies(header) {
  const out = {};
  for (const part of String(header || "").split(";")) {
    const idx = part.indexOf("=");
    if (idx <= 0) continue;
    const key = part.slice(0, idx).trim();
    if (!key) continue;
    out[key] = part.slice(idx + 1).trim();
  }
  return out;
}

const DUMMY_SALT = new Uint8Array([7, 11, 13, 17, 19, 23, 29, 31, 37, 41, 43, 47, 53, 59, 61, 67]);

/**
 * Verify username + passcode. Missing user and wrong passcode give the same
 * generic answer; the dummy derivation keeps the work similar.
 */
export async function authenticateUser(db, usernameInput, passcode) {
  await ensureUserTables(db);
  const username = normalizeUsername(usernameInput);
  const row = await db.prepare(
    "SELECT id, username, display_name, password_hash, role, status, must_change_password FROM users WHERE username = ? COLLATE NOCASE",
  ).bind(username).first();
  if (!row) {
    await deriveBits(String(passcode || "x"), DUMMY_SALT, PBKDF2_ITERATIONS, 256).catch(() => null);
    return { ok: false, status: 401, error: "invalid username or passcode" };
  }
  const verified = await verifyPasscode(passcode, row.password_hash);
  if (!verified) return { ok: false, status: 401, error: "invalid username or passcode", user_id: row.id };
  if (row.status !== "active") {
    return { ok: false, status: 403, error: "account is not active", user_id: row.id };
  }
  if (row.role !== "user") {
    return { ok: false, status: 403, error: "owner accounts sign in through the owner dashboard", user_id: row.id };
  }
  const now = Math.floor(Date.now() / 1000);
  await db.prepare("UPDATE users SET last_login_at = ? WHERE id = ?").bind(now, row.id).run();
  return {
    ok: true,
    user: {
      id: row.id,
      username: row.username,
      display_name: row.display_name,
      must_change_password: Number(row.must_change_password) === 1,
    },
  };
}

export async function createUserSession(db, userId) {
  const token = randomToken(32);
  const tokenHash = await sha256Hex(token);
  const now = Math.floor(Date.now() / 1000);
  const expiresAt = now + SESSION_TTL_S;
  const id = randomId("ses");
  await db.prepare(
    "INSERT INTO user_sessions (id, user_id, session_token_hash, expires_at, created_at, revoked_at) VALUES (?,?,?,?,?,NULL)",
  ).bind(id, userId, tokenHash, expiresAt, now).run();
  // Opportunistic retention: remove old expired or revoked rows.
  try {
    await db.prepare("DELETE FROM user_sessions WHERE expires_at < ? OR (revoked_at IS NOT NULL AND revoked_at < ?)")
      .bind(now - 86400, now - 7 * 86400).run();
  } catch (e) { /* retention is best-effort */ }
  return { id, token, tokenHash, expiresAt };
}

export async function revokeSessionByToken(db, token) {
  const tokenHash = await sha256Hex(String(token || ""));
  const row = await db.prepare("SELECT id, user_id FROM user_sessions WHERE session_token_hash = ?").bind(tokenHash).first();
  if (!row) return null;
  await db.prepare("UPDATE user_sessions SET revoked_at = ? WHERE id = ? AND revoked_at IS NULL")
    .bind(Math.floor(Date.now() / 1000), row.id).run();
  return row;
}

export async function revokeAllUserSessions(db, userId, exceptSessionId = null) {
  const now = Math.floor(Date.now() / 1000);
  if (exceptSessionId) {
    await db.prepare("UPDATE user_sessions SET revoked_at = ? WHERE user_id = ? AND id <> ? AND revoked_at IS NULL")
      .bind(now, userId, exceptSessionId).run();
  } else {
    await db.prepare("UPDATE user_sessions SET revoked_at = ? WHERE user_id = ? AND revoked_at IS NULL")
      .bind(now, userId).run();
  }
}

async function loadPermissionMap(db, userId) {
  const rows = await db.prepare(
    "SELECT engine_id, access_level FROM user_permissions WHERE user_id = ? AND enabled = 1",
  ).bind(userId).all();
  const map = {};
  for (const row of rows.results || []) {
    if (!ENGINE_IDS.includes(row.engine_id)) continue;
    if (row.access_level !== "read_only" && row.access_level !== "approved") continue;
    map[row.engine_id] = { access_level: row.access_level, enabled: true };
  }
  return map;
}

/**
 * Resolve a session token into an actor. Reloads user status and permissions
 * from D1 on every call, so deactivation and permission changes are immediate.
 */
export async function actorFromToken(db, token) {
  if (!token) return null;
  await ensureUserTables(db);
  const tokenHash = await sha256Hex(token);
  // Fold permissions, grants and org role into the session lookup. Each D1
  // call counts toward the Cloudflare per-invocation request limit, and
  // /dashboard/data needs most of that budget for the snapshot itself.
  const row = await db.prepare(
    "SELECT s.id AS session_id, s.expires_at, s.revoked_at, u.id, u.username, u.display_name, u.role, u.status, u.must_change_password, " +
    "(SELECT org_role FROM user_profiles WHERE user_id = u.id) AS org_role, " +
    "(SELECT group_concat(permission, ',') FROM user_grants WHERE user_id = u.id) AS grant_csv, " +
    "(SELECT group_concat(engine_id || ':' || access_level, ',') FROM user_permissions WHERE user_id = u.id AND enabled = 1) AS permission_csv " +
    "FROM user_sessions s JOIN users u ON u.id = s.user_id WHERE s.session_token_hash = ?",
  ).bind(tokenHash).first();
  if (!row) return null;
  if (row.revoked_at) return null;
  const now = Math.floor(Date.now() / 1000);
  if (Number(row.expires_at) <= now) return null;
  if (row.status !== "active") return null;
  if (row.role !== "user") return null;
  const permissions = {};
  for (const entry of String(row.permission_csv || "").split(",")) {
    const [engineId, level] = entry.split(":");
    if (!ENGINE_IDS.includes(engineId)) continue;
    if (level !== "read_only" && level !== "approved") continue;
    permissions[engineId] = { access_level: level, enabled: true };
  }
  const grants = String(row.grant_csv || "").split(",").filter((id) => GRANT_IDS.includes(id)).sort();
  const orgRole = row.org_role ? String(row.org_role) : "collaborator";
  return {
    type: "user",
    id: row.id,
    username: row.username,
    display_name: row.display_name,
    role: "user",
    org_role: orgRole,
    grants,
    session_id: row.session_id,
    expires_at: Number(row.expires_at),
    must_change_password: Number(row.must_change_password) === 1,
    permissions,
  };
}

export async function actorFromRequest(ctx) {
  const cookies = parseCookies(ctx.req.header("cookie") || "");
  const token = cookies[SESSION_COOKIE];
  if (!token || !ctx.env || !ctx.env.DB) return null;
  return actorFromToken(ctx.env.DB, token);
}

// ---------------------------------------------------------------------------
// Authorization
// ---------------------------------------------------------------------------

// Route table for secondary users. Anything not listed here is owner-only.
const USER_ROUTES = [
  // The shared owner dashboard shell is available to authenticated secondary
  // users too. Its client filters navigation and controls from /dashboard/data;
  // every API remains independently protected by this route table.
  { access: "public", methods: ["GET"], pattern: /^\/dashboard$/ },
  { access: "public", methods: ["GET"], pattern: /^\/dashboard\/data$/ },
  { access: "public", methods: ["GET"], pattern: /^\/dashboard\/weather$/ },

  { access: "engine", engine: "market", methods: ["GET"], pattern: /^\/dashboard\/markets\/(calendar|headlines|news)$/ },

  { access: "engine", engine: "news", methods: ["GET"], pattern: /^\/dashboard\/headlines$/ },
  { access: "engine", engine: "news", methods: ["GET"], pattern: /^\/dashboard\/notifications$/ },
  { access: "engine", engine: "news", methods: ["POST"], write: true, pattern: /^\/dashboard\/notifications\/(read-all|[^/]+\/read)$/ },

  // Trading signals are shared read-only with every signed-in dashboard user,
  // the same list the owner dashboard receives. Writes stay engine-gated.
  { access: "public", methods: ["GET"], pattern: /^\/dashboard\/signals$/ },
  { access: "engine", engine: "icc", methods: ["GET"], pattern: /^\/dashboard\/icc\/notices$/ },
  { access: "engine", engine: "icc", methods: ["POST"], write: true, pattern: /^\/dashboard\/icc\/notices$/ },
  { access: "engine", engine: "icc", methods: ["POST"], write: true, pattern: /^\/dashboard\/icc\/run$/ },
  { access: "engine", engine: "icc", methods: ["POST"], write: true, pattern: /^\/dashboard\/icc\/outcomes\/evaluate$/ },
  { access: "engine", engine: "icc", methods: ["GET", "POST", "DELETE"], write: true, pattern: /^\/dashboard\/icc\/watchlist(\/.*)?$/ },
  { access: "engine", engine: "icc", methods: ["GET"], pattern: /^\/dashboard\/icc\/(instruments|candles|outcomes|performance)(\/.*)?$/ },

  { access: "engine", engine: "trades", methods: ["GET"], pattern: /^\/dashboard\/icc\/(trades|paper-trades)(\/.*)?$/ },
  { access: "engine", engine: "trades", methods: ["POST"], write: true, pattern: /^\/dashboard\/icc\/(trades\/import|paper-trades(\/.*)?|signals\/[^/]+\/track)$/ },

  { access: "engine", engine: "business_flip", methods: ["GET"], pattern: /^\/dashboard\/deals(\/.*)?$/ },
  { access: "engine", engine: "business_flip", methods: ["POST"], write: true, pattern: /^\/dashboard\/deals(\/.*)?$/ },
  { access: "engine", engine: "business_flip", methods: ["POST"], write: true, pattern: /^\/dashboard\/sync\/flip$/ },

  { access: "engine", engine: "osint", methods: ["GET"], pattern: /^\/dashboard\/(osint|globe)(\/.*)?$/ },
  { access: "engine", engine: "osint", methods: ["POST"], write: true, pattern: /^\/dashboard\/osint\/(run|import)$/ },

  { access: "engine", engine: "infrastructure", methods: ["GET"], pattern: /^\/dashboard\/(analytics|telegram|lifecycle|schedules)$/ },
];

/**
 * Resolve the access rule for a route. Any route that is not explicitly listed
 * is owner-only, so new owner endpoints stay closed to secondary users by
 * default.
 */
export function routeAccess(method, path) {
  const m = String(method || "GET").toUpperCase() === "HEAD" ? "GET" : String(method || "GET").toUpperCase();
  const p = String(path || "").split("?")[0];
  if (m === "GET" && p === "/dashboard/users") return { access: "owner" };
  // Organization endpoints authenticate the actor here and enforce the
  // specific granular grant or owner-only rule inside each handler.
  if (/^\/dashboard\/org(\/|$)/.test(p)) return { access: "user" };
  if (/^\/dashboard\/icc\/opportunities(\/|$)/.test(p)) return { access: "user" };
  if (m === "POST" && p === "/dashboard/produce") return { access: "user" };
  // Generalized notices are available to any authenticated actor. The handler
  // enforces per-engine approved access for writes and owner-only review.
  if (/^\/dashboard\/notices(\/|$)/.test(p)) return { access: "user" };
  for (const rule of USER_ROUTES) {
    if (!rule.methods.includes(m)) continue;
    if (!rule.pattern.test(p)) continue;
    if (rule.access === "engine" && rule.methods.includes("GET") && rule.methods.includes("POST")) {
      return { access: "engine", engine: rule.engine, write: m !== "GET" };
    }
    return { access: rule.access, engine: rule.engine, write: rule.write === true };
  }
  return { access: "owner" };
}

function permissionAllows(permissions, engineId, write) {
  const perm = permissions && permissions[engineId];
  if (!perm || perm.enabled === false) return false;
  if (perm.access_level !== "read_only" && perm.access_level !== "approved") return false;
  if (write && perm.access_level !== "approved") return false;
  return true;
}

function ownerBasicOk(header, password) {
  let supplied = "";
  if (header.startsWith("Basic ")) {
    try { supplied = atob(header.slice(6).trim()); } catch (e) { supplied = ""; }
  }
  const expected = "operator:" + password;
  let diff = supplied.length ^ expected.length;
  const n = Math.max(supplied.length, expected.length);
  for (let i = 0; i < n; i++) diff |= (supplied.charCodeAt(i) || 0) ^ (expected.charCodeAt(i) || 0);
  return diff === 0;
}

function unauthorizedResponse(ctx, message = "authentication required") {
  return new Response(JSON.stringify({ error: message }), {
    status: 401,
    headers: {
      "content-type": "application/json; charset=utf-8",
      "www-authenticate": 'Basic realm="OpsHub", charset="UTF-8"',
      "cache-control": "no-store",
    },
  });
}

function notConfiguredResponse(ctx) {
  return ctx.json({ error: "dashboard authentication is not configured" }, 503);
}

/**
 * Resolve the actor for one request:
 *  - Basic owner header -> owner actor (existing owner flow, unchanged)
 *  - opshub_user cookie -> secondary user actor from D1
 * No header and no cookie fails closed exactly like the old helper.
 */
export async function resolveActor(ctx) {
  const header = ctx.req.header("authorization") || "";
  const password = String((ctx.env && ctx.env.DASHBOARD_PASSWORD) || "");
  const cookies = parseCookies(ctx.req.header("cookie") || "");
  const hasSecondaryCookie = Object.prototype.hasOwnProperty.call(cookies, SESSION_COOKIE);
  // The secondary dashboard marks its own API requests explicitly. This
  // prevents a browser-cached owner Basic credential from silently replacing
  // the secondary identity (and revoking that user's session) on the same
  // browser profile. The marker never grants access by itself: a live D1
  // secondary session cookie is still mandatory and all route/grant checks
  // remain in force.
  const preferSecondary = ctx.req.header("x-opshub-user-session") === "1";
  if (preferSecondary) {
    if (!hasSecondaryCookie || !ctx.env || !ctx.env.DB) {
      return { response: unauthorizedResponse(ctx, "secondary session required") };
    }
    try {
      const actor = await actorFromToken(ctx.env.DB, cookies[SESSION_COOKIE]);
      if (actor) return { actor };
    } catch (e) { /* fail closed below */ }
    return { response: unauthorizedResponse(ctx, "session expired or invalid") };
  }
  if (header.startsWith("Basic ")) {
    if (!password) return { response: notConfiguredResponse(ctx) };
    if (ownerBasicOk(header, password)) {
      // Owner authentication takes precedence over any secondary session
      // cookie. Revoke the secondary session (if present) so a stale cookie
      // cannot override owner access on a later request, and mark the cookie
      // for clearing on the response.
      if (hasSecondaryCookie && ctx.env && ctx.env.DB) {
        try { await revokeSessionByToken(ctx.env.DB, cookies[SESSION_COOKIE]); } catch (e) { /* best-effort */ }
      }
      return {
        actor: { type: "owner", id: "owner", username: "operator", display_name: "Owner", role: "owner", org_role: "director", grants: GRANT_IDS.slice() },
        clearSecondaryCookie: hasSecondaryCookie,
      };
    }
    return { response: unauthorizedResponse(ctx) };
  }
  if (hasSecondaryCookie) {
    if (!ctx.env || !ctx.env.DB) return { response: unauthorizedResponse(ctx, "session unavailable") };
    let actor = null;
    try {
      actor = await actorFromToken(ctx.env.DB, cookies[SESSION_COOKIE]);
    } catch (e) {
      actor = null;
    }
    if (actor) return { actor };
    return { response: unauthorizedResponse(ctx, "session expired or invalid") };
  }
  if (!password) return { response: notConfiguredResponse(ctx) };
  return { response: unauthorizedResponse(ctx) };
}

/**
 * Hono middleware for /dashboard/* and /social/*. Sets ctx.actor for every
 * authorized request and enforces engine permissions for secondary users.
 */
export function dashboardAccessMiddleware() {
  return async (ctx, next) => {
    const url = new URL(ctx.req.url);
    const path = url.pathname;
    if (path === "/social/callback") return next();
    const resolved = await resolveActor(ctx);
    if (resolved.response) return resolved.response;
    const actor = resolved.actor;
    ctx.set("actor", actor);
    const clearSecondaryCookie = resolved.clearSecondaryCookie === true;
    if (clearSecondaryCookie) ctx.header("set-cookie", clearSessionCookie());

    if (actor.type === "user") {
      const method = String(ctx.req.method || "GET").toUpperCase();
      const normalizedPath = /%2f|%2e|%5c/i.test(path) || path.includes("//") || path.includes("..");
      const decision = normalizedPath || path.startsWith("/social/") ? { access: "owner" } : routeAccess(method, path);
      let denied = null;
      if (decision.access === "owner") {
        denied = { error: "owner access is required for this route", reason: "owner_only" };
      } else if (decision.access === "engine") {
        const write = decision.write === true;
        if (!permissionAllows(actor.permissions, decision.engine, false)) {
          denied = { error: "engine access is not authorized", reason: "engine_hidden", engine: decision.engine };
        } else if (write && !permissionAllows(actor.permissions, decision.engine, true)) {
          denied = { error: "read-only access: this action is not authorized", reason: "read_only", engine: decision.engine };
        }
      }
      if (!denied && method !== "GET" && method !== "HEAD" && method !== "OPTIONS") {
        const origin = ctx.req.header("origin");
        if (origin) {
          try {
            if (new URL(origin).origin !== url.origin) {
              denied = { error: "cross-origin request refused", reason: "cross_origin" };
            }
          } catch (e) {
            denied = { error: "cross-origin request refused", reason: "cross_origin" };
          }
        }
      }
      if (denied) {
        try {
          await audit(ctx.env.DB, {
            actor, target: null, action: "access.denied",
            details: { method, path, engine: decision.engine || null, reason: denied.reason },
          });
        } catch (e) { /* audit must not change the denial */ }
        return ctx.json({ error: denied.error }, 403);
      }
    }
    return next();
  };
}

// ---------------------------------------------------------------------------
// Snapshot filtering (used by /dashboard/data and owner preview)
// ---------------------------------------------------------------------------

function compactPermissions(permissions) {
  const out = [];
  for (const engine of ENGINES) {
    const perm = permissions && permissions[engine.id];
    if (!perm || perm.enabled === false) continue;
    if (perm.access_level !== "read_only" && perm.access_level !== "approved") continue;
    const writable = !!engine.approved && perm.access_level === "approved";
    out.push({
      engine_id: engine.id,
      engine_label: engine.label,
      description: engine.description,
      access_level: writable ? "approved" : "read_only",
      can_write: writable,
      read: engine.read || null,
      approved: engine.approved || null,
    });
  }
  return out;
}

/**
 * Build one "engine signal" notification per authorized engine for the
 * secondary dashboard. Every value comes from the already-filtered snapshot,
 * so a signal can never reveal an engine or record the user cannot access.
 */
export function engineSignals(snapshot, permissions) {
  const list = Array.isArray(permissions) ? permissions : compactPermissions(permissions);
  const at = Number(snapshot && snapshot.generated_at) || Math.floor(Date.now() / 1000);
  const rows = (snapshot && snapshot.engines) || [];
  const iso = (value) => {
    const n = Number(value);
    return Number.isFinite(n) && n > 0 ? new Date(n * 1000).toISOString() : null;
  };
  const STUDIO_KEYS = {
    faceless_studio: ["trendscope", "trendscope-studio"],
    faceless_turkce: ["true-crime", "turkish-true-crime-studio"],
    deep_history: ["deep-history", "deep-history-studio"],
  };
  const out = [];
  for (const perm of list) {
    const id = perm.engine_id;
    const label = perm.engine_label || id;
    const row = rows.find((r) => (r.engine_ids || []).includes(id));
    const rowDetail = row
      ? "Latest " + row.repo + " workflow: " + (row.state || "unknown") + " / " + (row.result || "unknown") +
        (iso(row.updated_at) ? " · updated " + iso(row.updated_at) : "")
      : null;

    if (id === "business_flip") {
      const deals = (snapshot && snapshot.deals) || [];
      const latest = deals[0];
      out.push({
        engine_id: id, engine_label: label,
        severity: deals.length ? "good" : "info",
        title: deals.length
          ? label + ": " + deals.length + " saved deal" + (deals.length === 1 ? "" : "s") + " visible"
          : label + ": no saved deal yet",
        detail: latest
          ? "Latest: " + (latest.title || latest.deal_id) + (latest.status ? " · " + latest.status : "")
          : (rowDetail || "Saved deals appear here after the engine reports one."),
        created_at: Number(latest && latest.updated_at) || Number(row && row.updated_at) || at,
      });
      continue;
    }

    if (STUDIO_KEYS[id]) {
      const keys = STUDIO_KEYS[id];
      const jobs = ((snapshot && snapshot.productions) || []).filter((p) => keys.includes(String(p.studio || "").toLowerCase()));
      const latest = jobs[0];
      const status = latest ? String(latest.status || "recorded") : "";
      out.push({
        engine_id: id, engine_label: label,
        severity: !latest ? "info" : status === "failed" ? "bad" : status === "complete" ? "good" : "warn",
        title: latest
          ? label + ": " + jobs.length + " recent production job" + (jobs.length === 1 ? "" : "s") + " · latest " + status
          : label + ": no production job yet",
        detail: latest
          ? "Latest: " + (latest.topic || latest.job_id) + (iso(latest.updated_at) ? " · updated " + iso(latest.updated_at) : "")
          : (rowDetail || "Studio runs appear here after the owner dispatches one."),
        created_at: Number(latest && latest.updated_at) || Number(row && row.updated_at) || at,
      });
      continue;
    }

    if (id === "icc" || id === "trades") {
      const recent = ((snapshot && snapshot.tasks && snapshot.tasks.recent) || []).filter((job) => {
        const service = String(job.service || "").toLowerCase();
        const kind = String(job.kind || "").toLowerCase();
        if (!service.includes("icc")) return false;
        return id === "icc" ? true : /track|trade|paper/.test(kind);
      });
      const latest = recent[0];
      const status = latest ? String(latest.status || "").toLowerCase() : "";
      const bad = ["failed", "dispatch_failed", "failure", "timed_out"].includes(status);
      const good = ["success", "complete", "completed"].includes(status);
      out.push({
        engine_id: id, engine_label: label,
        severity: latest ? (bad ? "bad" : good ? "good" : "warn") : "info",
        title: latest
          ? label + ": " + recent.length + " recent job" + (recent.length === 1 ? "" : "s") + " · latest " + (status || "recorded")
          : label + " access is active",
        detail: latest
          ? (latest.kind || "job") + (latest.detail ? " · " + String(latest.detail).slice(0, 120) : "")
          : (rowDetail || perm.read || "Open the Markets workspace to view this engine."),
        created_at: Number(latest && latest.updated_at) || Number(row && row.updated_at) || at,
      });
      continue;
    }

    if (id === "infrastructure") {
      const projects = ((snapshot && snapshot.lifecycle && snapshot.lifecycle.projects) || []);
      out.push({
        engine_id: id, engine_label: label,
        severity: projects.length ? "good" : "info",
        title: label + ": " + projects.length + " project" + (projects.length === 1 ? "" : "s") + " tracked",
        detail: rowDetail || "Project lifecycle, schedules and platform status are visible under your account.",
        created_at: Number(row && row.updated_at) || at,
      });
      continue;
    }

    // Market, News and OSINT View have no workflow row: the signal is the
    // server-confirmed availability of the engine plus its read capability.
    out.push({
      engine_id: id, engine_label: label,
      severity: "info",
      title: label + " is available on your dashboard",
      detail: perm.read || perm.description || "Open this engine from your dashboard.",
      created_at: at,
    });
  }
  return out;
}

/**
 * Project the full owner snapshot onto one secondary user's effective access.
 * The same function serves the live /dashboard/data route and the owner-only
 * "Preview as user" endpoint, so preview shows exactly what the user would see.
 */
export function filterSnapshotForActor(snapshot, actor) {
  const permissions = (actor && actor.permissions) || {};
  const allowed = (engineIds) => (engineIds || []).some((id) => permissionAllows(permissions, id, false));
  const list = compactPermissions(permissions);

  const recent = ((snapshot.tasks && snapshot.tasks.recent) || []).filter((job) => allowed(enginesForService(job.service)));
  const counts = { total: recent.length, completed: 0, running: 0, failed: 0, awaiting: 0, recordedEvents: 0 };
  for (const job of recent) {
    const status = String(job.status || "").toLowerCase();
    if (["success", "complete", "completed"].includes(status)) counts.completed += 1;
    if (["running", "in_progress", "queued", "accepted", "dispatched"].includes(status)) counts.running += 1;
    if (["failed", "dispatch_failed", "failure", "timed_out"].includes(status)) counts.failed += 1;
    if (["awaiting_approval", "quality_review", "blocked"].includes(status)) counts.awaiting += 1;
  }

  const productions = (snapshot.productions || []).filter((row) => allowed(enginesForStudio(row.studio)));
  const dealsAllowed = allowed(["business_flip"]);
  const projects = ((snapshot.lifecycle && snapshot.lifecycle.projects) || [])
    .filter((project) => allowed(PROJECT_ENGINES[project.id] || enginesForService(project.id)));
  const publishingSource = snapshot.publishing || { enabled: false, ready: false, requests: [] };
  const publishRequests = (publishingSource.requests || []).filter((req) => allowed(enginesForStudio(req.studio)));
  const safety = snapshot.safety || {};

  const result = {
    generated_at: snapshot.generated_at,
    location: snapshot.location || null,
    access: {
      actor: {
        type: "user",
        id: actor.id || null,
        username: actor.username,
        display_name: actor.display_name,
        role: "user",
      },
      permissions: list,
      preview: actor.preview === true,
      preview_by: actor.preview === true ? "owner" : null,
    },
    engines_source: snapshot.engines_source,
    engines_age_s: snapshot.engines_age_s,
    engines_degraded: snapshot.engines_degraded === true,
    engines: (snapshot.engines || [])
      .filter((row) => allowed(REPO_ENGINES[row.repo] || []))
      .map((row) => ({
        repo: row.repo,
        engine_ids: REPO_ENGINES[row.repo] || [],
        state: row.state || "unknown",
        result: row.result || "unknown",
        updated_at: row.updated_at || null,
        last_activity: row.last_activity || null,
        controls_enabled: false,
      })),
    tasks: { ...counts, recent },
    productions: productions.map(({ output, ...safe }) => safe),
    deals: dealsAllowed ? (snapshot.deals || []) : [],
    deals_skipped: dealsAllowed ? Number(snapshot.deals_skipped || 0) : 0,
    ai: { providers: [], checked_at: null },
    research: { jobs: [], browser: null, projects: [] },
    media: { providers: [], recent_searches: [], staged: [] },
    reminders: [],
    telegram: null,
    publishing: {
      enabled: false,
      ready: false,
      providers: {},
      requests: publishRequests,
      can_write: false,
    },
    lifecycle: {
      generated_at: snapshot.lifecycle ? snapshot.lifecycle.generated_at : null,
      stale_after_s: snapshot.lifecycle ? snapshot.lifecycle.stale_after_s : null,
      summary: lifecycleSummary({ projects }),
      projects,
    },
    safety: {
      global_stop: allowed(["infrastructure"]) ? safety.global_stop : null,
      publishing_enabled: false,
      live_trading_enabled: false,
      unattended_purchases_enabled: false,
      project_states: Object.fromEntries(projects.map((p) => [p.id, p.state])),
    },
  };
  // One notification per authorized engine for the welcoming dashboard.
  result.signals = engineSignals(result, list);
  return result;
}

/** Effective permission map for a stored user, for owner preview. */
export async function permissionsForPreview(db, userId) {
  const row = await getUserRow(db, userId);
  if (!row) return null;
  const permissions = await loadPermissionMap(db, userId);
  const grants = await listGrantIds(db, userId);
  return { type: "user", id: row.id, username: row.username, display_name: row.display_name, role: "user", org_role: row.org_role || "collaborator", grants, permissions };
}

// ---------------------------------------------------------------------------
// Routes
// ---------------------------------------------------------------------------

const MINUTE = 60;
const LOGIN_USER_LIMIT = 8;
const LOGIN_USER_WINDOW_S = 5 * MINUTE;
const LOGIN_IP_LIMIT = 40;
const LOGIN_IP_WINDOW_S = 5 * MINUTE;

function dashboardUrl(ctx, username) {
  let origin = "";
  try { origin = new URL(ctx.req.url).origin; } catch (e) { origin = ""; }
  return `${origin}/user/${encodeURIComponent(username)}`;
}

function requestIp(ctx) {
  return String(ctx.req.header("cf-connecting-ip") || ctx.req.header("x-forwarded-for") || "local").split(",")[0].trim().slice(0, 80) || "local";
}

function clientError(ctx, message, status) {
  return ctx.json({ error: message }, status);
}

async function readJson(ctx) {
  try {
    const body = await ctx.req.json();
    return body && typeof body === "object" ? body : {};
  } catch (e) {
    return {};
  }
}

export function registerUserRoutes(app, deps = {}) {
  const { takeLimit, rateLimitKey, buildSnapshot, userDashboardPage, scopedEnginePage } = deps;
  const limiter = typeof takeLimit === "function" ? takeLimit : null;

  async function limitLogin(ctx, username) {
    if (!limiter) return null;
    const db = ctx.env.DB;
    const ip = requestIp(ctx);
    const userKey = rateLimitKey ? rateLimitKey("user-login", "user", username || "-") : `user-login:user:${username || "-"}`;
    const ipKey = rateLimitKey ? rateLimitKey("user-login", "ip", ip) : `user-login:ip:${ip}`;
    const ipLimit = await limiter(db, { key: ipKey, limit: LOGIN_IP_LIMIT, windowS: LOGIN_IP_WINDOW_S });
    if (!ipLimit.allowed) return { status: 429, retry_after_s: ipLimit.retry_after_s, error: "too many sign-in attempts; try again later" };
    if (username) {
      const userLimit = await limiter(db, { key: userKey, limit: LOGIN_USER_LIMIT, windowS: LOGIN_USER_WINDOW_S });
      if (!userLimit.allowed) return { status: 429, retry_after_s: userLimit.retry_after_s, error: "too many sign-in attempts for this account; try again later" };
    }
    return null;
  }

  // ---- Personal dashboard entry point (secondary users only) ----------------

  app.get("/user", async (ctx) => {
    return new Response(userDashboardPage(), {
      headers: {
        "content-type": "text/html; charset=utf-8",
        "cache-control": "no-store",
        "x-content-type-options": "nosniff",
        "referrer-policy": "no-referrer",
        "content-security-policy": "default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; connect-src 'self'; img-src 'self' data:; font-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'",
        "permissions-policy": "camera=(), microphone=(), geolocation=()",
      },
    });
  });

  // ---- Scoped engine views (secondary users only, no owner shell) ----------

  app.get("/user/engine/:view", async (ctx) => {
    const view = String(ctx.req.param("view") || "").toLowerCase();
    if (!/^[a-z0-9_-]{1,32}$/.test(view)) return ctx.json({ error: "unknown engine view" }, 404);
    const page = scopedEnginePage ? scopedEnginePage(view, "3.9.3") : "";
    if (!page) return ctx.json({ error: "scoped view unavailable" }, 503);
    return new Response(page, {
      headers: {
        "content-type": "text/html; charset=utf-8",
        "cache-control": "no-store",
        "x-content-type-options": "nosniff",
        "referrer-policy": "no-referrer",
        "content-security-policy": "default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; connect-src 'self'; img-src 'self' data:; font-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'",
        "permissions-policy": "camera=(), microphone=(), geolocation=()",
      },
    });
  });

  // ---- Secondary dashboard entry point -------------------------------------

  app.get("/user/:username", async (ctx) => {
    const username = normalizeUsername(ctx.req.param("username"));
    const hint = validateUsername(username) ? username : "";
    if (!hint) return ctx.json({ error: "unknown dashboard link" }, 404);
    return new Response(userDashboardPage(), {
      headers: {
        "content-type": "text/html; charset=utf-8",
        "cache-control": "no-store",
        "x-content-type-options": "nosniff",
        "referrer-policy": "no-referrer",
        "content-security-policy": "default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; connect-src 'self'; img-src 'self' data:; font-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'",
        "permissions-policy": "camera=(), microphone=(), geolocation=()",
      },
    });
  });

  app.post("/user/login", async (ctx) => {
    if (!ctx.env.DB) return clientError(ctx, "No DB", 500);
    const body = await readJson(ctx);
    const username = normalizeUsername(body.username);
    const passcode = body.passcode == null ? "" : String(body.passcode);
    if (!username || !passcode) return clientError(ctx, "username and passcode are required", 400);
    try {
      await ensureUserTables(ctx.env.DB);
      const limited = await limitLogin(ctx, username);
      if (limited) {
        await audit(ctx.env.DB, { actor: null, action: "user.login_rate_limited", details: { username, ip: requestIp(ctx) } }).catch(() => {});
        return ctx.json({ error: limited.error, retry_after_s: limited.retry_after_s }, 429, { "retry-after": String(limited.retry_after_s) });
      }
      const result = await authenticateUser(ctx.env.DB, username, passcode);
      if (!result.ok) {
        await audit(ctx.env.DB, {
          actor: null, target: result.user_id || null, action: "user.login_failed",
          details: { username, reason: result.status === 403 ? "inactive_account" : "invalid_credentials", ip: requestIp(ctx) },
        }).catch(() => {});
        return clientError(ctx, result.error, result.status);
      }
      const session = await createUserSession(ctx.env.DB, result.user.id);
      // A successful login clears the per-account failure counter.
      try {
        const userKey = rateLimitKey ? rateLimitKey("user-login", "user", username) : `user-login:user:${username}`;
        await ctx.env.DB.prepare("DELETE FROM rate_limits WHERE key = ?").bind(userKey).run();
      } catch (e) { /* counter reset is best-effort */ }
      await audit(ctx.env.DB, {
        actor: result.user, target: result.user.id, action: "user.login",
        details: { username: result.user.username, ip: requestIp(ctx), expires_at: session.expiresAt },
      }).catch(() => {});
      return ctx.json({
        ok: true,
        user: { username: result.user.username, display_name: result.user.display_name },
        must_change_password: result.user.must_change_password,
        expires_at: session.expiresAt,
      }, 200, { "set-cookie": sessionCookie(session.token), "cache-control": "no-store" });
    } catch (e) {
      console.error("User login failed:", e);
      return clientError(ctx, "sign-in unavailable", 500);
    }
  });

  app.post("/user/logout", async (ctx) => {
    if (!ctx.env.DB) return clientError(ctx, "No DB", 500);
    const cookies = parseCookies(ctx.req.header("cookie") || "");
    const token = cookies[SESSION_COOKIE];
    if (token) {
      try {
        await ensureUserTables(ctx.env.DB);
        const actor = await actorFromToken(ctx.env.DB, token).catch(() => null);
        const revoked = await revokeSessionByToken(ctx.env.DB, token);
        if (actor) {
          await audit(ctx.env.DB, { actor, target: actor.id, action: "user.logout", details: { username: actor.username } }).catch(() => {});
        }
        return ctx.json({ ok: true, revoked: !!revoked }, 200, { "set-cookie": clearSessionCookie(), "cache-control": "no-store" });
      } catch (e) {
        console.error("User logout failed:", e);
        return clientError(ctx, "sign-out unavailable", 500);
      }
    }
    return ctx.json({ ok: true, revoked: false }, 200, { "set-cookie": clearSessionCookie(), "cache-control": "no-store" });
  });

  app.get("/user/api/me", async (ctx) => {
    if (!ctx.env.DB) return clientError(ctx, "No DB", 500);
    try {
      const actor = await actorFromRequest(ctx);
      if (!actor) return clientError(ctx, "authentication required", 401);
      return ctx.json({
        authenticated: true,
        user: { username: actor.username, display_name: actor.display_name, must_change_password: actor.must_change_password },
        permissions: compactPermissions(actor.permissions),
        grants: actor.grants || [],
        org_role: actor.org_role || "collaborator",
        expires_at: actor.expires_at,
      }, 200, { "cache-control": "no-store" });
    } catch (e) {
      return clientError(ctx, "session check failed", 500);
    }
  });

  app.post("/user/password", async (ctx) => {
    if (!ctx.env.DB) return clientError(ctx, "No DB", 500);
    try {
      const actor = await actorFromRequest(ctx);
      if (!actor) return clientError(ctx, "authentication required", 401);
      const body = await readJson(ctx);
      const current = String(body.current_passcode || "");
      const next = String(body.new_passcode || "");
      const passError = validatePasscode(next);
      if (passError) return clientError(ctx, passError, 400);
      const row = await ctx.env.DB.prepare("SELECT password_hash FROM users WHERE id = ?").bind(actor.id).first();
      if (!row || !(await verifyPasscode(current, row.password_hash))) {
        await audit(ctx.env.DB, { actor, target: actor.id, action: "user.passcode_change_failed", details: { reason: "wrong_current_passcode" } }).catch(() => {});
        return clientError(ctx, "current passcode is not correct", 403);
      }
      const hash = await hashPasscode(next);
      await ctx.env.DB.prepare("UPDATE users SET password_hash = ?, must_change_password = 0, updated_at = ? WHERE id = ?")
        .bind(hash, Math.floor(Date.now() / 1000), actor.id).run();
      await revokeAllUserSessions(ctx.env.DB, actor.id, actor.session_id);
      await audit(ctx.env.DB, { actor, target: actor.id, action: "user.passcode_changed", details: { username: actor.username } }).catch(() => {});
      return ctx.json({ ok: true, message: "Passcode changed. Other sessions were signed out." }, 200, { "cache-control": "no-store" });
    } catch (e) {
      console.error("User passcode change failed:", e);
      return clientError(ctx, "passcode change unavailable", 500);
    }
  });

  // ---- Owner-only user management ------------------------------------------

  const ownerOnly = (actor) => actor && actor.type === "owner";

  app.get("/dashboard/users", async (ctx) => {
    if (!ctx.env.DB) return clientError(ctx, "No DB", 500);
    try {
      await ensureUserTables(ctx.env.DB);
      const users = await listUsers(ctx.env.DB);
      return ctx.json({ users, engines: ENGINES, access_levels: ACCESS_LEVELS, granular_permissions: GRANULAR_PERMISSIONS, org_roles: ORG_ROLES }, 200, { "cache-control": "no-store" });
    } catch (e) {
      console.error("User list failed:", e);
      return clientError(ctx, "user list unavailable", 500);
    }
  });

  app.get("/dashboard/users/audit", async (ctx) => {
    if (!ctx.env.DB) return clientError(ctx, "No DB", 500);
    try {
      await ensureUserTables(ctx.env.DB);
      const entries = await listAudit(ctx.env.DB, Number(ctx.req.query("limit")) || 100);
      return ctx.json({ entries }, 200, { "cache-control": "no-store" });
    } catch (e) {
      console.error("Audit list failed:", e);
      return clientError(ctx, "audit log unavailable", 500);
    }
  });

  app.post("/dashboard/users", async (ctx) => {
    if (!ctx.env.DB) return clientError(ctx, "No DB", 500);
    try {
      await ensureUserTables(ctx.env.DB);
      const body = await readJson(ctx);
      const result = await createUser(ctx.env.DB, body, ctx.get("actor") || "owner");
      if (result.error) return clientError(ctx, result.error, result.status || 400);
      return ctx.json({
        ok: true,
        user: result.user,
        temporary_passcode: result.passcode,
        generated: result.generated,
        dashboard_url: dashboardUrl(ctx, result.user.username),
        message: "User created. Share the dashboard link and temporary passcode once; the passcode cannot be read again.",
      }, 201, { "cache-control": "no-store" });
    } catch (e) {
      console.error("User create failed:", e);
      return clientError(ctx, "user creation failed", 500);
    }
  });

  app.get("/dashboard/users/:id", async (ctx) => {
    if (!ctx.env.DB) return clientError(ctx, "No DB", 500);
    try {
      await ensureUserTables(ctx.env.DB);
      const user = await getUserWithPermissions(ctx.env.DB, ctx.req.param("id"));
      if (!user) return clientError(ctx, "user not found", 404);
      return ctx.json({ user, dashboard_url: dashboardUrl(ctx, user.username) }, 200, { "cache-control": "no-store" });
    } catch (e) {
      return clientError(ctx, "user read failed", 500);
    }
  });

  const updateHandler = async (ctx) => {
    if (!ctx.env.DB) return clientError(ctx, "No DB", 500);
    try {
      await ensureUserTables(ctx.env.DB);
      const body = await readJson(ctx);
      const patch = {};
      if (body.display_name !== undefined) patch.display_name = body.display_name;
      if (body.permissions !== undefined) patch.permissions = body.permissions;
      else if (body.engines !== undefined) patch.engines = body.engines;
      if (body.grants !== undefined) patch.grants = body.grants;
      if (body.org_role !== undefined) patch.org_role = body.org_role;
      const actor = ctx.get("actor") || "owner";
      const result = await updateUser(ctx.env.DB, ctx.req.param("id"), patch, actor);
      if (result.error) return clientError(ctx, result.error, result.status || 400);
      return ctx.json({ ok: true, user: result.user, dashboard_url: dashboardUrl(ctx, result.user.username) }, 200, { "cache-control": "no-store" });
    } catch (e) {
      console.error("User update failed:", e);
      return clientError(ctx, "user update failed", 500);
    }
  };
  app.patch("/dashboard/users/:id", updateHandler);
  app.put("/dashboard/users/:id", updateHandler);

  app.post("/dashboard/users/:id/reset-passcode", async (ctx) => {
    if (!ctx.env.DB) return clientError(ctx, "No DB", 500);
    try {
      await ensureUserTables(ctx.env.DB);
      const body = await readJson(ctx);
      const result = await resetUserPasscode(ctx.env.DB, ctx.req.param("id"), body.passcode, ctx.get("actor") || "owner");
      if (result.error) return clientError(ctx, result.error, result.status || 400);
      const user = await getUserWithPermissions(ctx.env.DB, ctx.req.param("id"));
      return ctx.json({
        ok: true,
        user,
        temporary_passcode: result.passcode,
        generated: result.generated,
        dashboard_url: dashboardUrl(ctx, user.username),
        message: "Passcode reset. Active sessions were signed out.",
      }, 200, { "cache-control": "no-store" });
    } catch (e) {
      console.error("Passcode reset failed:", e);
      return clientError(ctx, "passcode reset failed", 500);
    }
  });

  app.post("/dashboard/users/:id/status", async (ctx) => {
    if (!ctx.env.DB) return clientError(ctx, "No DB", 500);
    try {
      await ensureUserTables(ctx.env.DB);
      const body = await readJson(ctx);
      const result = await setUserStatus(ctx.env.DB, ctx.req.param("id"), body.status, ctx.get("actor") || "owner");
      if (result.error) return clientError(ctx, result.error, result.status || 400);
      return ctx.json({ ok: true, user: result.user, dashboard_url: dashboardUrl(ctx, result.user.username) }, 200, { "cache-control": "no-store" });
    } catch (e) {
      console.error("User status change failed:", e);
      return clientError(ctx, "user status change failed", 500);
    }
  });

  app.delete("/dashboard/users/:id", async (ctx) => {
    if (!ctx.env.DB) return clientError(ctx, "No DB", 500);
    try {
      await ensureUserTables(ctx.env.DB);
      const result = await setUserStatus(ctx.env.DB, ctx.req.param("id"), "revoked", ctx.get("actor") || "owner");
      if (result.error) return clientError(ctx, result.error, result.status || 400);
      return ctx.json({ ok: true, revoked: true, user: result.user }, 200, { "cache-control": "no-store" });
    } catch (e) {
      console.error("User revoke failed:", e);
      return clientError(ctx, "user revoke failed", 500);
    }
  });

  app.get("/dashboard/users/:id/preview", async (ctx) => {
    if (!ctx.env.DB) return clientError(ctx, "No DB", 500);
    if (typeof buildSnapshot !== "function") return clientError(ctx, "preview unavailable", 503);
    try {
      await ensureUserTables(ctx.env.DB);
      const target = await permissionsForPreview(ctx.env.DB, ctx.req.param("id"));
      if (!target) return clientError(ctx, "user not found", 404);
      const snapshot = await buildSnapshot(ctx);
      const preview = filterSnapshotForActor(snapshot, { ...target, preview: true });
      await audit(ctx.env.DB, { actor: ctx.get("actor") || "owner", target: target.id, action: "user.previewed", details: { username: target.username } }).catch(() => {});
      return ctx.json(preview, 200, { "cache-control": "no-store" });
    } catch (e) {
      console.error("User preview failed:", e);
      return clientError(ctx, "preview unavailable", 500);
    }
  });
}
