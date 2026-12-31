#!/usr/bin/env node
/**
 * Central credential registry for ParadisLabs.
 *
 * One inventory file (config/credentials.json) is the single statement of which
 * credential exists, which scope owns it, which repositories consume it and how
 * it was last verified. This script does three things and never prints a value:
 *
 *   1. renders docs/CONFIG_REGISTRY.md from the inventory;
 *   2. scans every workflow for `secrets.NAME` references and reports names that
 *      no repository or organization secret provides (the PIXABAY_API_KEY bug);
 *   3. with --github, lists repository secret names through the GitHub API and
 *      reports names that shadow an organization secret.
 *
 * Usage, from the repository root:
 *   node opshub/scripts/config-registry.mjs            # report only
 *   node opshub/scripts/config-registry.mjs --write     # also rewrite the doc
 *   GITHUB_TOKEN=... node opshub/scripts/config-registry.mjs --github
 *   node opshub/scripts/config-registry.mjs --strict    # non-zero on mismatches
 */
import fs from "node:fs";
import path from "node:path";

const ROOT = process.cwd();
const INVENTORY = path.join(ROOT, "opshub", "config", "credentials.json");
const OUT = path.join(ROOT, "docs", "CONFIG_REGISTRY.md");

const args = new Set(process.argv.slice(2));
const has = (flag) => args.has(flag);

function readJson(file) {
  return JSON.parse(fs.readFileSync(file, "utf8"));
}

/** Every `secrets.NAME` reference in a workflow file. */
export function secretRefs(text) {
  return [...String(text).matchAll(/\bsecrets\.([A-Za-z_][A-Za-z0-9_]*)/g)].map((m) => m[1]);
}

function workflowFiles(repoDir) {
  const dir = path.join(repoDir, ".github", "workflows");
  if (!fs.existsSync(dir)) return [];
  return fs
    .readdirSync(dir)
    .filter((f) => f.endsWith(".yml") || f.endsWith(".yaml"))
    .map((f) => path.join(dir, f));
}

/** Map name -> set of workflows that reference it, per repository. */
export function collectReferences(repos, root = ROOT) {
  const out = new Map();
  for (const repo of repos) {
    for (const file of workflowFiles(path.join(root, repo))) {
      const text = fs.readFileSync(file, "utf8");
      for (const name of secretRefs(text)) {
        if (!out.has(name)) out.set(name, new Set());
        out.get(name).add(`${repo}/${path.basename(file)}`);
      }
    }
  }
  return out;
}

/**
 * Names a workflow reads that no known credential provides. A name listed in
 * the inventory counts as known even when its status is MISSING: that is an
 * owner action, not a bug. A name absent from the inventory is a mismatch.
 */
export function unknownReferences(refs, inventory) {
  const known = new Set(inventory.credentials.map((c) => c.name));
  const unknown = [];
  for (const [name, uses] of refs) {
    if (!known.has(name)) unknown.push({ name, uses: [...uses].sort() });
  }
  return unknown.sort((a, b) => a.name.localeCompare(b.name));
}

async function githubSecrets(token, repo) {
  const res = await fetch(
    `https://api.github.com/repos/ParadisLabs/${repo}/actions/secrets?per_page=100`,
    {
      headers: {
        authorization: `Bearer ${token}`,
        accept: "application/vnd.github+json",
        "user-agent": "paradislabs-config-registry",
      },
    },
  );
  if (!res.ok) return { error: `HTTP ${res.status}` };
  const body = await res.json();
  return { names: (body.secrets || []).map((s) => s.name) };
}

function scopeLabel(scope) {
  if (scope === "organization") return "organization";
  if (scope === "repository") return "repository";
  if (scope === "environment") return "environment";
  return "not configured";
}

export function renderMarkdown(inventory, { refs, unknown, shadow, githubErrors } = {}) {
  const lines = [];
  const date = inventory.updated_at || new Date().toISOString().slice(0, 10);
  lines.push("# Central credential registry");
  lines.push("");
  lines.push("Generated from `opshub/config/credentials.json` on " + date + ".");
  lines.push("This file stores names, scope and measured status only. It never stores a value.");
  lines.push("");
  lines.push("Status values: VALID (the provider answered a real request), INVALID (present but rejected or unsafe for its intended use), PRESENT (the name resolves but no provider call was made), MISSING (nothing provides it), NOT REQUIRED (deliberately absent), INACCESSIBLE (cannot be read with the current token).");
  lines.push("");
  lines.push("## Summary");
  lines.push("");
  const counts = {};
  for (const c of inventory.credentials) counts[c.status] = (counts[c.status] || 0) + 1;
  lines.push("| Status | Count |");
  lines.push("| --- | --- |");
  for (const key of Object.keys(counts).sort()) lines.push(`| ${key} | ${counts[key]} |`);
  lines.push("");
  lines.push("## Credentials");
  lines.push("");
  lines.push("| Name | Provider | Scope | Consumers | Status | Evidence |");
  lines.push("| --- | --- | --- | --- | --- | --- |");
  for (const c of inventory.credentials.slice().sort((a, b) => a.name.localeCompare(b.name))) {
    lines.push(
      `| \`${c.name}\` | ${c.provider} | ${scopeLabel(c.scope)} | ${(c.used_by || []).join(", ")} | ${c.status} | ${c.evidence || ""} |`,
    );
  }
  lines.push("");

  const actions = inventory.credentials.filter((c) => c.owner_action);
  if (actions.length) {
    lines.push("## Owner actions");
    lines.push("");
    for (const c of actions) lines.push(`- \`${c.name}\`: ${c.owner_action}`);
    lines.push("");
  }

  if (unknown) {
    lines.push("## Workflow references with no provider");
    lines.push("");
    if (!unknown.length) {
      lines.push("None. Every `secrets.NAME` reference is in the inventory.");
    } else {
      for (const u of unknown) lines.push(`- \`${u.name}\` read by ${u.uses.join(", ")}`);
    }
    lines.push("");
  }

  if (shadow) {
    lines.push("## Repository secrets that shadow a shared secret");
    lines.push("");
    if (!shadow.length) lines.push("None.");
    for (const s of shadow) lines.push(`- \`${s.name}\` in ${s.repo} (organization value is hidden)`);
    lines.push("");
  }

  if (githubErrors && Object.keys(githubErrors).length) {
    lines.push("## Repositories that could not be read");
    lines.push("");
    for (const [repo, err] of Object.entries(githubErrors)) lines.push(`- ${repo}: ${err}`);
    lines.push("");
  }

  if (refs) {
    lines.push("## Reference count");
    lines.push("");
    lines.push(`The workflows in scope reference ${refs.size} distinct secret names.`);
    lines.push("");
  }
  return lines.join("\n") + "\n";
}

async function main() {
  const inventory = readJson(INVENTORY);
  const refs = collectReferences(inventory.repositories);
  const unknown = unknownReferences(refs, inventory);

  let shadow = null;
  const githubErrors = {};
  if (has("--github")) {
    const token = process.env.GITHUB_TOKEN || process.env.HUB_GITHUB_TOKEN || "";
    if (!token) {
      console.error("--github needs GITHUB_TOKEN in the environment");
      process.exitCode = 2;
      return;
    }
    shadow = [];
    for (const repo of inventory.repositories) {
      const res = await githubSecrets(token, repo);
      if (res.error) {
        githubErrors[repo] = res.error;
        continue;
      }
      for (const name of res.names) {
        const entry = inventory.credentials.find((c) => c.name === name);
        if (entry && entry.scope === "organization") shadow.push({ repo, name });
      }
    }
  }

  const markdown = renderMarkdown(inventory, { refs, unknown, shadow, githubErrors });

  console.log(`credentials: ${inventory.credentials.length}`);
  console.log(`distinct workflow secret references: ${refs.size}`);
  console.log(`references with no provider: ${unknown.length}`);
  for (const u of unknown) console.log(`  UNKNOWN ${u.name}  <- ${u.uses.join(", ")}`);
  if (shadow) {
    console.log(`repository copies that shadow an organization secret: ${shadow.length}`);
    for (const s of shadow) console.log(`  SHADOW ${s.name} in ${s.repo}`);
  }
  for (const [repo, err] of Object.entries(githubErrors)) console.log(`  ERROR ${repo}: ${err}`);

  if (has("--write")) {
    fs.mkdirSync(path.dirname(OUT), { recursive: true });
    fs.writeFileSync(OUT, markdown);
    console.log(`wrote ${path.relative(ROOT, OUT)}`);
  }

  if (has("--strict") && (unknown.length || Object.keys(githubErrors).length)) {
    process.exitCode = 1;
  }
}

if (import.meta.url === `file://${process.argv[1]}`) {
  await main();
}
