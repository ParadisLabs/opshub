#!/usr/bin/env node
/**
 * Sync the Worker's runtime secrets from the exact organization-secret names.
 *
 * Values are read from the environment and piped to `wrangler secret put`;
 * they are never printed or written to a temporary file.
 *
 * Required names:
 *   OPSHUB_GITHUB_TOKEN, HUB_URL, HUB_WEBHOOK_SECRET,
 *   TELEGRAM_BOT_TOKEN, TELEGRAM_WEBHOOK_SECRET, TELEGRAM_CHAT_ID,
 *   GROQ_API_KEY
 *
 * Usage: node scripts/sync-worker-secrets.mjs [--dry-run]
 */
import path from "node:path";
import { pathToFileURL } from "node:url";
import { spawnSync } from "node:child_process";

export const SECRET_NAMES = Object.freeze([
  "OPSHUB_GITHUB_TOKEN",
  "HUB_URL",
  "HUB_WEBHOOK_SECRET",
  "TELEGRAM_BOT_TOKEN",
  "TELEGRAM_WEBHOOK_SECRET",
  "TELEGRAM_CHAT_ID",
  "GROQ_API_KEY",
]);

export function missingSecrets(env = process.env) {
  return SECRET_NAMES.filter((name) => !String(env[name] || "").trim());
}

export function syncSecrets(env = process.env, opts = {}) {
  const missing = missingSecrets(env);
  if (missing.length) {
    throw new Error(`missing required secret names: ${missing.join(", ")}`);
  }
  const dryRun = opts.dryRun === true;
  const run = opts.spawn || spawnSync;
  const log = opts.log || console.log;
  const synced = [];

  for (const name of SECRET_NAMES) {
    if (dryRun) {
      log(`would sync ${name}`);
      synced.push(name);
      continue;
    }
    const result = run(
      "npx",
      ["--yes", "wrangler@4", "secret", "put", name],
      {
        input: String(env[name]),
        stdio: ["pipe", "inherit", "inherit"],
        env,
      }
    );
    if (result.error) throw new Error(`wrangler secret put ${name} failed: ${result.error.message}`);
    if (result.status !== 0) throw new Error(`wrangler secret put ${name} exited ${result.status}`);
    log(`synced ${name}`);
    synced.push(name);
  }
  return { ok: true, dryRun, synced };
}

const invokedDirectly =
  process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;

if (invokedDirectly) {
  try {
    syncSecrets(process.env, { dryRun: process.argv.includes("--dry-run") });
  } catch (e) {
    console.error("worker secret sync failed:", String(e.message || e).slice(0, 300));
    process.exit(1);
  }
}
