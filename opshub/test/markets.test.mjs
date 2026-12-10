/**
 * Markets calendar and headline rules.
 *
 * The regression this file protects: Forex Factory keeps the date and the time
 * in separate fields, and the time is UTC. Parsing the date alone put every
 * event at midnight, so an intraday release (CPI at 13:30 UTC) never appeared
 * where the dashboard looked for it.
 */
import { test, describe } from "node:test";
import assert from "node:assert/strict";
import {
  calendarStatus,
  calendarView,
  parseCalendarStamp,
  parseForexFactory,
  parseRssItems,
} from "../worker/markets.js";
import { barSeconds } from "../worker/instruments.js";

const XML = `<?xml version="1.0"?>
<weeklyevents>
<event><title>CPI y/y</title><country>USD</country><date><![CDATA[12-10-2026]]></date><time><![CDATA[1:30pm]]></time><impact><![CDATA[High]]></impact><forecast><![CDATA[3.7%]]></forecast><previous><![CDATA[3.7%]]></previous><actual /><url><![CDATA[https://www.forexfactory.com/calendar/1]]></url></event>
<event><title>Unemployment Claims</title><country>USD</country><date><![CDATA[12-10-2026]]></date><time><![CDATA[1:30pm]]></time><impact><![CDATA[Low]]></impact><forecast><![CDATA[192K]]></forecast><previous><![CDATA[181K]]></previous><actual><![CDATA[190K]]></actual></event>
<event><title>FOMC Statement</title><country>USD</country><date><![CDATA[12-09-2026]]></date><time><![CDATA[7:00pm]]></time><impact><![CDATA[High]]></impact><forecast /><previous /><actual /></event>
</weeklyevents>`;

describe("calendar parsing", () => {
  test("date and UTC time are combined", () => {
    const stamp = parseCalendarStamp("12-10-2026", "1:30pm");
    assert.equal(stamp.ts, Date.UTC(2026, 11, 10, 13, 30) / 1000);
    assert.equal(stamp.time_exact, true);
    assert.equal(new Date(stamp.ts * 1000).toISOString(), "2026-12-10T13:30:00.000Z");
  });

  test("midnight is expressed as 12am, not 12pm", () => {
    assert.equal(parseCalendarStamp("12-10-2026", "12:00am").ts, Date.UTC(2026, 11, 10, 0, 0) / 1000);
    assert.equal(parseCalendarStamp("12-10-2026", "12:00pm").ts, Date.UTC(2026, 11, 10, 12, 0) / 1000);
  });

  test("CPI is parsed at its real release time and stays high impact", () => {
    const events = parseForexFactory(XML);
    assert.equal(events.length, 3);
    const cpi = events.find((e) => e.title === "CPI y/y");
    assert.equal(cpi.ts, Date.UTC(2026, 11, 10, 13, 30) / 1000);
    assert.equal(cpi.impact, "High");
    assert.equal(cpi.forecast, "3.7%");
  });
});

describe("calendar view", () => {
  const now = Date.UTC(2026, 11, 10, 12, 0) / 1000;
  const events = parseForexFactory(XML);

  test("an upcoming CPI is listed, not hidden at midnight", () => {
    const view = calendarView(events, { now, timezone: "Europe/Nicosia" });
    const cpi = view.events.find((e) => e.title === "CPI y/y");
    assert.equal(cpi.status, "upcoming");
    assert.equal(cpi.currency, "USD");
    assert.ok(cpi.sensitive_instruments.includes("XAUUSD"));
    assert.equal(view.next_high_impact.title, "CPI y/y");
  });

  test("released versus awaiting-actual is taken from the provider", () => {
    const later = Date.UTC(2026, 11, 10, 14, 0) / 1000;
    const view = calendarView(events, { now: later });
    const cpi = view.events.find((e) => e.title === "CPI y/y");
    const claims = view.events.find((e) => e.title === "Unemployment Claims");
    assert.equal(cpi.status, "awaiting_actual");
    assert.equal(claims.status, "released");
    assert.equal(claims.surprise, "below_forecast");
    assert.equal(calendarStatus({ ts: later, actual: "" }, later), "awaiting_actual");
  });

  test("conditional watch zones only mention stored signal symbols", () => {
    const view = calendarView(events, { now, symbols: ["XAUUSD"] });
    const cpi = view.events.find((e) => e.title === "CPI y/y");
    assert.deepEqual(cpi.watch_symbols, ["XAUUSD"]);
  });

  test("no events in the window yields an empty, honest view", () => {
    const view = calendarView([], { now });
    assert.equal(view.events.length, 0);
    assert.equal(view.next_high_impact, null);
    assert.equal(view.summary.total, 0);
  });
});

describe("provider bar stamps", () => {
  test("seconds and milliseconds both resolve to a real date, never 1970", () => {
    const sec = Date.UTC(2026, 11, 10, 11, 45) / 1000;
    assert.equal(barSeconds(sec), sec);
    assert.equal(barSeconds(sec * 1000), sec);
    assert.equal(new Date(barSeconds(sec) * 1000).getUTCFullYear(), 2026);
  });
});

describe("headline parsing", () => {
  test("a feed image is kept only when the feed supplies an https one", () => {
    const xml = `<rss><channel>
      <item><title><![CDATA[Oil rises]]></title><link><![CDATA[https://example.com/a]]></link><pubDate>Tue, 10 Dec 2026 09:00:00 GMT</pubDate><description>Markets today</description><media:thumbnail url="https://images.example.com/a.jpg" /></item>
      <item><title><![CDATA[Second story]]></title><link><![CDATA[https://example.com/b]]></link><pubDate>Tue, 10 Dec 2026 08:00:00 GMT</pubDate><media:content url="javascript:alert(1)" /></item>
    </channel></rss>`;
    const items = parseRssItems(xml, "BBC World");
    assert.equal(items.length, 2);
    assert.equal(items[0].image, "https://images.example.com/a.jpg");
    assert.equal(items[1].image, "");
    assert.equal(items[0].feed, "BBC World");
  });
});
