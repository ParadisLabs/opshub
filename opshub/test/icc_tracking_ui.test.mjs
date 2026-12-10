import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { fileURLToPath } from "node:url";

const dashboardPath = fileURLToPath(new URL("../worker/dashboard.js", import.meta.url));
const dashboard = readFileSync(dashboardPath, "utf8");

test("signal tracking renders in its dedicated panel, not the status row", () => {
  assert.match(dashboard, /trackBox\.id\s*=\s*"icc-signal-tracking"/);
  assert.match(dashboard, /loadTrackingInto\(d\.trade\.id,\s*byId\("icc-signal-tracking"\)\)/);
  assert.doesNotMatch(dashboard, /loadTrackingInto\(d\.trade\.id,\s*byId\("icc-detail-body"\)\.lastElementChild\)/);
});
