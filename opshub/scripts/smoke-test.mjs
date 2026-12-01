#!/usr/bin/env node
/**
 * Read-only end-to-end smoke test for a deployed OpsHub Worker.
 *
 * It only issues GETs, never writes, never approves, never dispatches and never
 * prints secret values (only the NAMES of missing configuration). Run it after
 * `npm run deploy:worker`:
 *
 *   HUB_URL=https://hub.example.com npm run smoke
 *   HUB_URL=... npm run smoke -- --json
 *   npm run smoke -- --dry-run          # list checks, no network
 *
 * Exit codes: 0 all checks passed, 1 a check failed, 2 bad usage/config.
 */
const args = process.argv.slice(2);
const dryRun = args.includes("--dry-run");
const asJson = args.includes("--json");

function argValue(flag) {
  const i = args.indexOf(flag);
  return i >= 0 ? args[i + 1] : null;
}

const base = String(argValue("--url") || process.env.HUB_URL || "").replace(/\/+$/, "");

const results = [];
function record(name, ok, detail) {
  results.push({ name, ok: Boolean(ok), detail: String(detail === undefined ? "" : detail).slice(0, 300) });
}

const CHECKS = [
  "health endpoint answers ok:true",
  "dashboard snapshot is complete",
  "six engines are represented",
  "weather is either live or an honest error",
  "GitHub telemetry is labelled",
  "publishing stays disabled",
  "signed /jobs refuses an unsigned read",
  "R2 binding is reported",
  "dashboard HTML serves the control surface",
  "connection registry is present in the snapshot",
  "control view refuses an unauthenticated read",
  "schema init is POST-only (GET answers 405)",
  "admin routes refuse a query-string secret",
];

if (dryRun) {
  console.log("Smoke checks that would run against " + (base || "<HUB_URL>") + ":");
  for (const c of CHECKS) console.log("  - " + c);
  process.exit(0);
}

if (!base) {
  console.error("HUB_URL (or --url) is required");
  process.exit(2);
}

async function get(path) {
  const res = await fetch(base + path, { headers: { accept: "application/json" } });
  let body = null;
  try { body = await res.json(); } catch (e) { body = null; }
  return { status: res.status, body };
}

async function main() {
  const health = await get("/health");
  record(CHECKS[0], health.status === 200 && health.body && health.body.ok === true,
    "status=" + health.status + (health.body && health.body.version ? " version=" + health.body.version : ""));

  const snap = await get("/dashboard/snapshot");
  const s = snap.body || {};
  record(CHECKS[1], snap.status === 200 && s.ok === true && Boolean(s.local) && Boolean(s.settings),
    "status=" + snap.status + " tz=" + (s.settings && s.settings.tz));
  record(CHECKS[2], Array.isArray(s.engines) && s.engines.length === 6,
    (Array.isArray(s.engines) ? s.engines.length : "?") + " engines");
  record(CHECKS[3], Boolean(s.weather) && (s.weather.ok === true || typeof s.weather.error === "string"),
    s.weather ? (s.weather.ok ? "live" : "error: " + s.weather.error) : "missing");
  record(CHECKS[4], Boolean(s.telemetry) && typeof s.telemetry.github === "string",
    s.telemetry ? "github=" + s.telemetry.github : "missing");
  record(CHECKS[5], Boolean(s.publishing) && s.publishing.enabled === false,
    s.publishing ? "enabled=" + s.publishing.enabled : "missing");

  const jobs = await get("/jobs");
  record(CHECKS[6], jobs.status === 401, "status=" + jobs.status + " (401 expected without a signature)");

  const ready = await get("/api-readiness");
  const storage = ready.body && ready.body.storage;
  record(CHECKS[7], Boolean(storage) && storage.r2 === true,
    storage ? "d1=" + storage.d1 + " r2=" + storage.r2 : "missing");

  const page = await fetch(base + "/dashboard", { headers: { accept: "text/html" } });
  const html = await page.text();
  record(CHECKS[8], page.status === 200 && html.includes("Complete your connections") &&
    html.includes("/dashboard/action"),
    "status=" + page.status + " html=" + html.length + "B");

  const conns = s.connections && s.connections.items;
  const required = Array.isArray(conns)
    ? conns.filter((c) => c.required && c.status !== "connected").map((c) => c.id)
    : null;
  record(CHECKS[9], Array.isArray(conns) && conns.length > 0,
    required && required.length ? "need attention: " + required.join(", ") : "all required connected");

  const control = await get("/dashboard/control");
  record(CHECKS[10], control.status === 401, "status=" + control.status + " (401 expected without the secret)");

  // Schema creation must never be a GET, and a secret in the URL must not work.
  const initGet = await get("/init-db");
  record(CHECKS[11], initGet.status === 405, "status=" + initGet.status + " (405 expected on GET)");
  const settingsQuery = await get("/settings?secret=smoke-not-the-secret");
  record(CHECKS[12], settingsQuery.status !== 200,
    "status=" + settingsQuery.status + " (200 would mean a query secret was accepted)");

  const failed = results.filter((r) => !r.ok);
  if (asJson) {
    console.log(JSON.stringify({ base, passed: results.length - failed.length, failed: failed.length, results }, null, 2));
  } else {
    for (const r of results) console.log((r.ok ? "PASS " : "FAIL ") + r.name + (r.detail ? "  [" + r.detail + "]" : ""));
    console.log("\n" + (results.length - failed.length) + "/" + results.length + " checks passed");
  }
  process.exit(failed.length ? 1 : 0);
}

main().catch((e) => {
  console.error("smoke test could not run:", String(e && e.message ? e.message : e).slice(0, 200));
  process.exit(1);
});
