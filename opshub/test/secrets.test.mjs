import test from "node:test";
import assert from "node:assert/strict";
import { SECRET_NAMES, missingSecrets, syncSecrets } from "../scripts/sync-worker-secrets.mjs";

const EXPECTED = [
  "OPSHUB_GITHUB_TOKEN",
  "HUB_URL",
  "HUB_WEBHOOK_SECRET",
  "TELEGRAM_BOT_TOKEN",
  "TELEGRAM_WEBHOOK_SECRET",
  "TELEGRAM_CHAT_ID",
  "GROQ_API_KEY",
];

const dummyEnv = Object.fromEntries(EXPECTED.map((name) => [name, `dummy-${name}`]));

test("syncs exactly the runtime secrets named in the organization inventory", () => {
  assert.deepEqual([...SECRET_NAMES], EXPECTED);
});

test("reports missing names without exposing values", () => {
  assert.deepEqual(
    missingSecrets({ HUB_URL: "https://hub.example" }),
    EXPECTED.filter((name) => name !== "HUB_URL")
  );
  assert.throws(
    () => syncSecrets({ HUB_URL: "https://hub.example" }, { dryRun: true, log: () => {} }),
    /missing required secret names: OPSHUB_GITHUB_TOKEN, HUB_WEBHOOK_SECRET/
  );
});

test("dry run logs names only and never prints a value", () => {
  const logs = [];
  const result = syncSecrets(dummyEnv, { dryRun: true, log: (line) => logs.push(String(line)) });
  assert.equal(result.ok, true);
  assert.equal(result.dryRun, true);
  assert.deepEqual(result.synced, EXPECTED);
  assert.equal(logs.length, EXPECTED.length);
  assert.ok(logs.every((line) => !line.includes("dummy-")));
});
