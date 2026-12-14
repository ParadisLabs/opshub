/**
 * Sold-comp confidence: a stated rule over completed sales only.
 */
import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { assessComps, compConfidence } from "../worker/deal_state.js";

const day = (offset) => {
  const d = new Date(Date.UTC(2026, 11, 11));
  d.setUTCDate(d.getUTCDate() - offset);
  return d.toISOString().slice(0, 10);
};

describe("comp confidence", () => {
  test("no completed sale is none", () => {
    assert.equal(compConfidence([]).level, "none");
  });

  test("fewer than three sales is insufficient", () => {
    const c = compConfidence([{ price: 100, source: "swappa_sold" }, { price: 110, source: "swappa_sold" }]);
    assert.equal(c.level, "insufficient");
    assert.match(c.reason, /3 are required/);
  });

  test("three sales from two sources in a narrow band is high", () => {
    const c = compConfidence([
      { price: 380, source: "swappa_sold" }, { price: 390, source: "ebay_sold" }, { price: 400, source: "swappa_sold" },
    ]);
    assert.equal(c.level, "high");
    assert.equal(c.sources, 2);
  });

  test("one source only is medium, not high", () => {
    const c = compConfidence([
      { price: 380, source: "swappa_sold" }, { price: 390, source: "swappa_sold" }, { price: 400, source: "swappa_sold" },
    ]);
    assert.equal(c.level, "medium");
    assert.match(c.reason, /second/);
  });

  test("a wide band is low", () => {
    const c = compConfidence([
      { price: 200, source: "swappa_sold" }, { price: 400, source: "ebay_sold" }, { price: 600, source: "ebay_sold" },
    ]);
    assert.equal(c.level, "low");
  });
});

describe("assessment carries confidence", () => {
  test("asking prices never raise confidence", () => {
    const assessment = assessComps([
      { price: 380, source: "swappa_asking", date: day(1) },
      { price: 390, source: "swappa_asking", date: day(1) },
      { price: 400, source: "swappa_asking", date: day(1) },
    ], { asking: 300, today: "2026-12-11" });
    assert.equal(assessment.usable, 0);
    assert.equal(assessment.confidence.level, "none");
    assert.equal(assessment.pricing, null);
  });

  test("three fresh sold comps price a deal and report high confidence", () => {
    const assessment = assessComps([
      { price: 380, source: "swappa_sold", date: day(2) },
      { price: 390, source: "ebay_sold", date: day(3) },
      { price: 400, source: "swappa_sold", date: day(4) },
    ], { asking: 300, today: "2026-12-11" });
    assert.equal(assessment.usable, 3);
    assert.equal(assessment.confidence.level, "high");
    assert.ok(assessment.pricing.max_offer > 0);
    assert.ok(assessment.pricing.max_offer < 380);
  });

  test("stale sold comps are rejected and confidence stays none", () => {
    const assessment = assessComps([
      { price: 380, source: "swappa_sold", date: day(90) },
      { price: 390, source: "swappa_sold", date: day(91) },
      { price: 400, source: "swappa_sold", date: day(92) },
    ], { asking: 300, today: "2026-12-11" });
    assert.equal(assessment.usable, 0);
    assert.equal(assessment.stale, 3);
    assert.equal(assessment.confidence.level, "none");
    // A recorded but stale sale must say so, not pretend nothing was recorded.
    assert.match(assessment.reason, /older than 30 days/);
  });
});
