#!/usr/bin/env node
/**
 * Canonical repository registry check.
 *
 * Fails when a retired GitHub repository name appears in tracked code, config,
 * workflow or active documentation, or when the registry, .gitmodules URLs and
 * dispatch tables disagree. Retired names that must remain for backward
 * compatibility are listed explicitly below with a reason.
 */
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, statSync } from "node:fs";
import { join, relative, resolve } from "node:path";

const ALLOWED_RETIRED_NAMES = new Map([
  [".gitmodules", "local submodule directory names are retained; canonical URLs are validated separately"],
  ["opshub/config/repositories.json", "declares retired aliases for documentation and migration"],
  ["opshub/scripts/check-repo-registry.mjs", "defines the retired-name check"],
  ["opshub/worker/notifications.js", "maps legacy stored studio names to dashboard workspaces"],
  ["opshub/shared/tests/test_studio_job_report.py", "compatibility test fixture for retired studio names"],
  ["docs/PRODUCTION_DIAGNOSTICS_REPORT.md", "historical production diagnostics snapshot; current registry is authoritative"],
]);

const root = resolve(execFileSync("git", ["rev-parse", "--show-toplevel"], { encoding: "utf8" }).trim());
const registryPath = join(root, "opshub/config/repositories.json");
const errors = [];
const fail = (message) => errors.push(message);

if (!existsSync(registryPath)) {
  console.error("Repository registry is missing: opshub/config/repositories.json");
  process.exit(1);
}
const registry = JSON.parse(readFileSync(registryPath, "utf8"));
const org = String(registry.organization || "").trim();
if (!org) fail("registry.organization is required");
const repos = Array.isArray(registry.repositories) ? registry.repositories : [];
if (repos.length < 7) fail("registry must list all ParadisLabs repositories");

const names = new Set();
for (const repo of repos) {
  if (!repo || typeof repo.name !== "string" || !repo.name) {
    fail("every registry repository needs a name");
    continue;
  }
  if (names.has(repo.name)) fail(`duplicate repository in registry: ${repo.name}`);
  names.add(repo.name);
  if (repo.role === "studio") {
    if (!repo.studio) fail(`${repo.name}: studio repositories need a studio id`);
    if (!repo.dispatchable) fail(`${repo.name}: studio repositories must be dispatchable`);
  }
}
for (const required of [
  "opshub", "trendscope-studio", "turkish-true-crime-studio",
  "deep-history-studio", "icc-engine", "flip-broker", "rwanda-crypto-access-platform",
]) {
  if (!names.has(required)) fail(`registry is missing canonical repository: ${required}`);
}

// Validate .gitmodules URLs resolve to canonical GitHub repository names.
const gitmodulesPath = join(root, ".gitmodules");
if (!existsSync(gitmodulesPath)) {
  fail(".gitmodules is missing");
} else {
  const content = readFileSync(gitmodulesPath, "utf8");
  const urls = [...content.matchAll(/url\s*=\s*https:\/\/github\.com\/([^/\s]+)\/([^/\s]+?)(?:\.git)?\s*$/gm)]
    .map((m) => ({ owner: m[1], repo: m[2] }));
  if (!urls.length) fail(".gitmodules has no GitHub URLs");
  for (const entry of urls) {
    if (entry.owner !== org) fail(`.gitmodules URL owner ${entry.owner} is not ${org}`);
    if (!names.has(entry.repo)) fail(`.gitmodules points to non-canonical repository: ${org}/${entry.repo}`);
  }
}

// Validate the dispatch and quota tables agree with the registry.
function requireText(file, needles) {
  const full = join(root, file);
  if (!existsSync(full)) {
    fail(`expected file is missing: ${file}`);
    return;
  }
  const content = readFileSync(full, "utf8");
  for (const needle of needles) {
    if (!content.includes(needle)) fail(`${file} is missing canonical reference: ${needle}`);
  }
}
const studioRepos = repos.filter((r) => r.role === "studio").map((r) => r.name);
const engineRepos = repos.filter((r) => r.role === "engine").map((r) => r.name);
requireText("convex/dispatch.ts", studioRepos.map((name) => `${org}/${name}`));
requireText("convex/engineDispatch.ts", engineRepos.map((name) => `${org}/${name}`));
requireText("convex/http.ts", studioRepos);
requireText("opshub/worker/index.js", repos.filter((r) => r.name !== "opshub").map((r) => r.name));
requireText("opshub/worker/productions.js", studioRepos);

// Scan tracked files for retired repository names.
const retired = [...new Set(repos.flatMap((r) => r.legacy_aliases || []))].filter(Boolean);
const tracked = execFileSync("git", ["ls-files", "-z"], { cwd: root, encoding: "utf8" }).split("\0").filter(Boolean);
const skipFiles = new Set(["package-lock.json", "opshub/package-lock.json", "convex/_generated/api.d.ts", "convex/_generated/server.d.ts"]);
for (const rel of tracked) {
  if (skipFiles.has(rel) || ALLOWED_RETIRED_NAMES.has(rel)) continue;
  const full = join(root, rel);
  let info;
  try { info = statSync(full); } catch (_) { continue; }
  if (!info.isFile() || info.size > 1_000_000) continue;
  if (!/\.(md|json|jsonc|js|mjs|cjs|ts|tsx|yml|yaml|py|toml|txt|html)$/i.test(rel)) continue;
  let content;
  try { content = readFileSync(full, "utf8"); } catch (_) { continue; }
  if (content.includes("\0")) continue;
  const lines = content.split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    for (const alias of retired) {
      if (lines[i].includes(alias)) {
        fail(`${relative(root, full)}:${i + 1} uses retired repository name "${alias}": ${lines[i].trim().slice(0, 140)}`);
      }
    }
  }
}

if (errors.length) {
  console.error("Canonical repository registry check failed:");
  for (const error of errors) console.error(" - " + error);
  process.exit(1);
}
console.log(`Canonical repository registry check passed: ${repos.length} repositories, ${retired.length} retired aliases isolated.`);
