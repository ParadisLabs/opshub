import { test, describe } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";

import { parseJsonc } from "../scripts/jsonc.mjs";

describe("wrangler.jsonc parsing", () => {
  test("parses the real configuration including its cron trigger", () => {
    const config = parseJsonc(fs.readFileSync(new URL("../wrangler.jsonc", import.meta.url), "utf8"));
    assert.equal(config.main, "worker/index.js");
    assert.deepEqual(config.triggers.crons, ["*/5 * * * *"]);
    assert.equal(config.d1_databases[0].binding, "DB");
  });

  test("strips line and block comments without touching strings", () => {
    const config = parseJsonc(`{
      // a line note
      "name": "opshub", /* a block note */
      "url": "https://example.com/a//b",
      "crons": ["*/5 * * * *"]
    }`);
    assert.equal(config.name, "opshub");
    assert.equal(config.url, "https://example.com/a//b");
    assert.deepEqual(config.crons, ["*/5 * * * *"]);
  });
});
