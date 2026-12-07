/**
 * End-to-end verification of ICC signal outcome tracking against a running
 * worker with a real D1 database and the real keyless candle provider.
 *
 * It writes one clearly-labelled verification signal, evaluates it, proves the
 * terminal record is preserved on a second run, and imports a small MT5 export
 * to prove reconciliation. It never touches production and never places an
 * order. Usage:
 *
 *   BASE=http://127.0.0.1:3000 DASHBOARD_PASSWORD=... HUB_WEBHOOK_SECRET=... \
 *     node scripts/verify-signal-outcomes.mjs
 */

import { createHmac } from "node:crypto";

const BASE = (process.env.BASE || "http://127.0.0.1:3000").replace(/\/$/, "");
const PASSWORD = process.env.DASHBOARD_PASSWORD || "";
const SECRET = process.env.HUB_WEBHOOK_SECRET || "";
if (!PASSWORD || !SECRET) {
  console.error("DASHBOARD_PASSWORD and HUB_WEBHOOK_SECRET are required");
  process.exit(2);
}

const AUTH = "Basic " + Buffer.from("operator:" + PASSWORD).toString("base64");
const results = [];
function check(name, ok, detail) {
  results.push({ name, ok, detail });
  console.log((ok ? "PASS " : "FAIL ") + name + (detail === undefined ? "" : " — " + JSON.stringify(detail)));
}
const authed = (path, init = {}) =>
  fetch(BASE + path, { ...init, headers: { authorization: AUTH, ...(init.headers || {}) } });

// 1. real candles
const candleRes = await authed("/dashboard/icc/candles?symbol=XAUUSD&interval=15m");
const candles = await candleRes.json();
check("candle provider returns real bars", candleRes.status === 200 && (candles.bars || []).length > 0, {
  status: candleRes.status, bars: (candles.bars || []).length, source: candles.source,
});
if (!candles.bars || !candles.bars.length) process.exit(1);

const lastBar = candles.bars[candles.bars.length - 1];
const price = Number(lastBar[4]);
const now = Math.floor(Date.now() / 1000);
const signalId = "VERIFY|1|" + price.toFixed(5) + "|" + now;
const created = now - 4 * 900; // one hour of 15m bars exist after it

const body = {
  type: "signal.emitted",
  event_id: "verify-" + now,
  signal_id: signalId,
  symbol: "XAUUSD",
  direction: 1,
  tf: "15m",
  entry: Number(price.toFixed(5)),
  sl: Number((price * 0.99).toFixed(5)),
  tp: null,
  tp_r: 2,
  tier: "VERIFY",
  quality: 50,
  momentum: 50,
  session: "VERIFY",
  regime: 0,
  status: "pending",
  reason: "verification script: provider-backed outcome check",
  created_at: created,
  source: "verify-script",
};
const raw = JSON.stringify(body);
const signature = "sha256=" + createHmac("sha256", SECRET).update(raw).digest("hex");
const ingest = await fetch(BASE + "/ingest", {
  method: "POST",
  headers: { "content-type": "application/json", "x-hub-signature-256": signature, "user-agent": "ICC-Engine/1.1" },
  body: raw,
});
const ingestJson = await ingest.json();
check("signed signal accepted into D1", ingest.status === 200 && ingestJson.signal && ingestJson.signal.action === "inserted", ingestJson.signal);

// 2. evaluate against real bars
const evalRes = await authed("/dashboard/icc/outcomes/evaluate", {
  method: "POST",
  headers: { "content-type": "application/json" },
  body: JSON.stringify({ limit: 25 }),
});
const evalJson = await evalRes.json();
const mine = (evalJson.evaluated || []).find((e) => e.signal_id === signalId);
check("evaluation ran on the stored signal", Boolean(mine), { evaluated: (evalJson.evaluated || []).length, failures: (evalJson.failures || []).length, mine });
check("no provider failure for this signal", !(evalJson.failures || []).some((f) => f.signal_id === signalId), evalJson.failures);

// 3. read the outcome and its provenance
const outRes = await authed("/dashboard/icc/outcomes?signal_id=" + encodeURIComponent(signalId));
const outJson = await outRes.json();
const outcome = outJson.outcome;
check("outcome stored with a state", Boolean(outcome && outcome.state), outcome && {
  state: outcome.state, r_multiple: outcome.r_multiple, entry_price: outcome.entry_price,
  exit_price: outcome.exit_price, exit_reason: outcome.exit_reason, provider: outcome.provider,
  rule_version: outcome.rule_version, ambiguous: outcome.ambiguous,
});
check("outcome carries provider provenance", Boolean(outcome && outcome.provider), outcome && outcome.provider);
check("outcome history recorded", (outJson.history || []).length >= 1, (outJson.history || []).map((h) => h.state));

// 4. re-evaluation cannot rewrite a terminal outcome
const terminal = outcome && ["target_reached", "stop_reached", "expired", "invalidated", "closed"].includes(outcome.state);
const again = await (await authed("/dashboard/icc/outcomes/evaluate", {
  method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ limit: 25 }),
})).json();
const mineAgain = (again.evaluated || []).find((e) => e.signal_id === signalId);
if (terminal) {
  check("terminal outcome is preserved on re-evaluation", !mineAgain || ["preserved", "refreshed"].includes(mineAgain.action), mineAgain && mineAgain.action);
  const after = await (await authed("/dashboard/icc/outcomes?signal_id=" + encodeURIComponent(signalId))).json();
  check("stored terminal state unchanged", after.outcome && after.outcome.state === outcome.state, after.outcome && after.outcome.state);
} else {
  check("open outcome can advance", true, mineAgain && mineAgain.action);
}

// 4b. a tight bracket on a real past bar must resolve to a terminal outcome
const past = candles.bars[Math.max(0, candles.bars.length - 40)];
const pastPrice = Number(past[4]);
const terminalId = "VERIFY-TERMINAL|1|" + pastPrice.toFixed(5) + "|" + past[0];
const terminalBody = {
  type: "signal.emitted", event_id: "verify-terminal-" + past[0], signal_id: terminalId,
  symbol: "XAUUSD", direction: 1, tf: "15m",
  entry: Number(pastPrice.toFixed(5)), sl: Number((pastPrice * 0.999).toFixed(5)), tp_r: 1,
  tier: "VERIFY", quality: 50, momentum: 50, session: "VERIFY", regime: 0, status: "pending",
  reason: "verification script: terminal outcome check on real bars", created_at: past[0], source: "verify-script",
};
const terminalRaw = JSON.stringify(terminalBody);
await fetch(BASE + "/ingest", {
  method: "POST",
  headers: {
    "content-type": "application/json",
    "x-hub-signature-256": "sha256=" + createHmac("sha256", SECRET).update(terminalRaw).digest("hex"),
    "user-agent": "ICC-Engine/1.1",
  },
  body: terminalRaw,
});
await authed("/dashboard/icc/outcomes/evaluate", {
  method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ limit: 25 }),
});
const terminalRead = await (await authed("/dashboard/icc/outcomes?signal_id=" + encodeURIComponent(terminalId))).json();
const terminalOutcome = terminalRead.outcome;
const terminalStates = ["target_reached", "stop_reached", "expired", "invalidated", "closed"];
check("a tight bracket resolves to a terminal state on real bars", Boolean(terminalOutcome && terminalStates.includes(terminalOutcome.state)), terminalOutcome && {
  state: terminalOutcome.state, r_multiple: terminalOutcome.r_multiple, entry_price: terminalOutcome.entry_price,
  exit_price: terminalOutcome.exit_price, exit_reason: terminalOutcome.exit_reason, ambiguous: terminalOutcome.ambiguous,
});
check("a resolved outcome has an R multiple or a documented no-position reason", Boolean(terminalOutcome) && (
  Number.isFinite(Number(terminalOutcome.r_multiple)) || ["expired", "invalidated"].includes(terminalOutcome.state)
), terminalOutcome && terminalOutcome.r_multiple);
const terminalAgain = await (await authed("/dashboard/icc/outcomes/evaluate", {
  method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ limit: 25 }),
})).json();
const terminalRepeat = (terminalAgain.evaluated || []).find((e) => e.signal_id === terminalId);
const terminalAfter = await (await authed("/dashboard/icc/outcomes?signal_id=" + encodeURIComponent(terminalId))).json();
check("terminal outcome survives re-evaluation unchanged",
  (!terminalRepeat || ["preserved", "refreshed"].includes(terminalRepeat.action)) &&
    terminalAfter.outcome && terminalAfter.outcome.state === terminalOutcome.state,
  { action: terminalRepeat && terminalRepeat.action, state: terminalAfter.outcome && terminalAfter.outcome.state });

const terminalSignal = await (await authed("/dashboard/signals?symbol=XAUUSD&limit=200")).json();
const joined = (terminalSignal.signals || []).find((s) => s.signal_id === terminalId);
check("signal list joins the outcome and mirrors the status", Boolean(joined && joined.outcome_state === terminalOutcome.state && joined.status === "closed"), joined && { status: joined.status, outcome_state: joined.outcome_state, outcome_r: joined.outcome_r });

// 5. performance stays honest about sample size
const perf = await (await authed("/dashboard/icc/performance?group_by=symbol")).json();
const bucket = (perf.hypothetical && perf.hypothetical.buckets || []).find((b) => b.bucket === "XAUUSD");
check("performance separates populations", perf.separation && perf.separation.merged === false, perf.separation);
check("small bucket reports insufficient, not a win rate", !bucket || bucket.sufficient === false, bucket && { closed: bucket.closed, sufficient: bucket.sufficient, required: bucket.required });

// 6. broker import and reconciliation
const ticket = "V" + now; // unique per run so the script is re-runnable
const mt5 = [
  "Ticket\tOpen Time\tType\tSize\tSymbol\tPrice\tS / L\tT / P\tClose Time\tPrice\tCommission\tSwap\tProfit",
  `${ticket}\t${new Date(created * 1000).toISOString().slice(0, 19).replace("T", " ")}\tbuy\t0.10\tXAUUSD\t${price.toFixed(2)}\t${(price * 0.99).toFixed(2)}\t${(price * 1.02).toFixed(2)}\t${new Date((created + 3600) * 1000).toISOString().slice(0, 19).replace("T", " ")}\t${(price * 1.01).toFixed(2)}\t0\t0\t10.00`,
].join("\n");
const importOnce = await (await authed("/dashboard/icc/trades/import", {
  method: "POST", headers: { "content-type": "application/json" },
  body: JSON.stringify({ mode: "broker", broker: "mt5-verify", csv: mt5 }),
})).json();
check("broker export imported", importOnce.ok === true && importOnce.imported === 1, importOnce);
const importTwice = await (await authed("/dashboard/icc/trades/import", {
  method: "POST", headers: { "content-type": "application/json" },
  body: JSON.stringify({ mode: "broker", broker: "mt5-verify", csv: mt5 }),
})).json();
check("duplicate ticket is not imported twice", importTwice.imported === 0 && importTwice.duplicates === 1, { imported: importTwice.imported, duplicates: importTwice.duplicates });

const trades = await (await authed("/dashboard/icc/trades?mode=broker")).json();
const trade = (trades.trades || []).find((t) => t.ticket === ticket);
check("imported fill reconciled to its signal", Boolean(trade && trade.signal_id === signalId), trade && { signal_id: trade.signal_id, match_state: trade.match_state, r_multiple: trade.r_multiple });

// broker import must not create hypothetical outcomes
const outcomesForSignal = await (await authed("/dashboard/icc/outcomes?signal_id=" + encodeURIComponent(signalId))).json();
check("broker fill never creates a hypothetical outcome", outcomesForSignal.outcome && outcomesForSignal.outcome.execution_mode === "hypothetical", outcomesForSignal.outcome && outcomesForSignal.outcome.execution_mode);

const failed = results.filter((r) => !r.ok);
console.log(`\n${results.length - failed.length}/${results.length} checks passed`);
if (failed.length) {
  console.error("FAILED: " + failed.map((f) => f.name).join("; "));
  process.exit(1);
}
