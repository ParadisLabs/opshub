import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { fileURLToPath } from "node:url";

const workflowPath = fileURLToPath(new URL("../../.github/workflows/deploy.yml", import.meta.url));
const workflow = readFileSync(workflowPath, "utf8");

test("optional Apify token is forwarded to the OpsHub Worker", () => {
  assert.match(workflow, /APIFY_TOKEN:\s*\$\{\{\s*secrets\.APIFY_TOKEN\s*\}\}/);
  assert.match(workflow, /"HUB_GITHUB_TOKEN",\s*"APIFY_TOKEN"/);
});

test("Apify remains optional and is not a deployment preflight requirement", () => {
  const requiredLoop = workflow.match(/for name in([\s\S]*?)do/);
  assert.ok(requiredLoop, "required-secret preflight loop exists");
  assert.doesNotMatch(requiredLoop[1], /APIFY_TOKEN/);
});
