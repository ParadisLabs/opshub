#!/usr/bin/env node
/**
 * Provision the D1 database used by the OpsHub Worker.
 *
 * Fails closed: without CLOUDFLARE_API_TOKEN and CLOUDFLARE_ACCOUNT_ID it
 * prints what is missing and exits 2 without touching anything. It never prints
 * credential values, and it is safe to re-run: an existing database is reported,
 * never deleted or recreated.
 *
 * The database id is NOT a secret, but it is still supplied to the deploy step
 * through the D1_DATABASE_ID secret so wrangler.jsonc can stay id-free.
 *
 *   CLOUDFLARE_API_TOKEN=... CLOUDFLARE_ACCOUNT_ID=... npm run provision:d1
 */
import { execFileSync } from "node:child_process";

const need = ["CLOUDFLARE_API_TOKEN", "CLOUDFLARE_ACCOUNT_ID"];
const missing = need.filter((name) => !process.env[name]);
if (missing.length) {
  console.error("Cannot provision D1: missing " + missing.join(", "));
  console.error("Set them in this shell or in the deploy environment, then re-run.");
  process.exit(2);
}

const name = String(process.env.D1_DATABASE_NAME || "opshub-db").trim();
if (!name) {
  console.error("D1_DATABASE_NAME is empty");
  process.exit(1);
}
console.log("database name:", name);

function run(args) {
  return execFileSync("npx", ["--yes", "wrangler@4", ...args], {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
    timeout: 120000,
  });
}

function findId(text) {
  const m = /"?database_id"?\s*[:=]\s*"?([0-9a-f-]{36})"?/i.exec(text || "");
  return m ? m[1] : null;
}

let created = false;
let id = null;
try {
  const out = run(["d1", "create", name]);
  created = true;
  id = findId(out);
  console.log("created database", name);
} catch (e) {
  const out = String(e.stdout || "") + String(e.stderr || "");
  if (/already exists|already owned|10007|duplicate/i.test(out)) {
    console.log("database already exists:", name, "(not recreated)");
  } else {
    console.error("create failed:", out.split("\n").filter(Boolean).slice(-4).join("\n"));
    process.exit(1);
  }
}

// Verify the database is visible and recover its id when create did not print it.
try {
  const listed = run(["d1", "list", "--json"]);
  let parsed = [];
  try { parsed = JSON.parse(listed); } catch (e) { parsed = []; }
  const row = Array.isArray(parsed)
    ? parsed.find((d) => String(d.name || d.database_name || "") === name)
    : null;
  if (row) {
    id = id || row.uuid || row.database_id || null;
    console.log("verified: database is listed");
  } else {
    console.log("warning: database not found in list output yet");
  }
} catch (e) {
  console.error("list failed:", String(e.stderr || e).split("\n")[0]);
  process.exit(1);
}

if (id) {
  // The id is not a credential; it is required configuration for deployment.
  console.log("D1_DATABASE_ID=" + id);
  console.log("Store it as the D1_DATABASE_ID repository/organization secret.");
} else {
  console.log("Could not read the database id automatically — copy it from the Cloudflare dashboard.");
}

console.log(created ? "D1 provisioning complete" : "D1 provisioning already satisfied");
