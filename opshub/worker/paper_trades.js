/**
 * ICC paper / shadow trade management.
 *
 * This is a separate, versioned ledger from the immutable signal history in
 * `icc_signals` and `icc_signal_outcomes`. Nothing here is a broker order:
 * every record is labelled PAPER/SHADOW, requires operator authentication, and
 * every mutation appends to `icc_paper_trade_events` (append-only) before the
 * plan is advanced. `action_id` makes each action idempotent.
 */

const nowSec = () => Math.floor(Date.now() / 1000);
const TARGET_LABELS = ["tp1", "tp2", "tp3"];
const ACTIONS = new Set([
  "move_stop_breakeven",
  "set_stop",
  "set_target",
  "remove_target",
  "partial_close",
  "close",
]);

export const PAPER_TRADE_DDL = [
  `CREATE TABLE IF NOT EXISTS icc_paper_trades (
     id TEXT PRIMARY KEY,
     signal_id TEXT NOT NULL UNIQUE,
     symbol TEXT NOT NULL,
     timeframe TEXT,
     direction TEXT NOT NULL,
     entry REAL NOT NULL,
     initial_stop REAL NOT NULL,
     initial_size REAL NOT NULL,
     signal_entry REAL,
     signal_stop REAL,
     plan_json TEXT NOT NULL,
     status TEXT NOT NULL DEFAULT 'open',
     version INTEGER NOT NULL DEFAULT 1,
     actor TEXT,
     created_at INTEGER NOT NULL,
     updated_at INTEGER NOT NULL
   )`,
  `CREATE TABLE IF NOT EXISTS icc_paper_trade_events (
     id INTEGER PRIMARY KEY AUTOINCREMENT,
     trade_id TEXT NOT NULL,
     action TEXT NOT NULL,
     action_id TEXT NOT NULL,
     reason TEXT,
     previous_value TEXT,
     new_value TEXT,
     payload TEXT,
     actor TEXT,
     created_at INTEGER NOT NULL,
     UNIQUE(trade_id, action_id)
   )`,
  `CREATE INDEX IF NOT EXISTS idx_paper_trade_events_trade ON icc_paper_trade_events(trade_id)`,
];

export async function ensurePaperTradeTables(db) {
  for (const sql of PAPER_TRADE_DDL) await db.prepare(sql).run();
}

function fail(status, error) {
  const err = new Error(error);
  err.status = status;
  return err;
}

function finite(value) {
  if (value === null || value === undefined || String(value).trim() === "") return null;
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}

/** First value that is genuinely supplied; an empty form field is not a value. */
function pick(...values) {
  for (const value of values) {
    if (value !== null && value !== undefined && String(value).trim() !== "") return value;
  }
  return null;
}

function directionOf(value, signalDirection) {
  const raw = String(value || "").trim().toLowerCase();
  if (raw === "long" || raw === "short") return raw;
  if (value === 1 || value === "1") return "long";
  if (value === -1 || value === "-1") return "short";
  if (signalDirection != null) return Number(signalDirection) >= 0 ? "long" : "short";
  return null;
}

/** Signed R multiple of a price against the original entry and stop. */
export function rMultiple(direction, entry, stop, price) {
  const risk = Math.abs(entry - stop);
  if (!(risk > 0)) return null;
  const move = direction === "long" ? price - entry : entry - price;
  return move / risk;
}

function parsePlan(text) {
  try {
    const plan = JSON.parse(text || "{}");
    return {
      stop: plan.stop,
      size: plan.size,
      targets: plan.targets || {},
      partials: Array.isArray(plan.partials) ? plan.partials : [],
      realized_r: Number(plan.realized_r) || 0,
      closed_percent: Number(plan.closed_percent) || 0,
      close_price: plan.close_price ?? null,
    };
  } catch (_) {
    return { stop: null, size: 1, targets: {}, partials: [], realized_r: 0, closed_percent: 0, close_price: null };
  }
}

export function paperTradeView(row) {
  const plan = parsePlan(row.plan_json);
  const riskPerUnit = Math.abs(Number(row.entry) - Number(row.initial_stop));
  const openRiskPerUnit = Math.abs(Number(row.entry) - Number(plan.stop));
  const targetR = {};
  for (const label of TARGET_LABELS) {
    const price = plan.targets[label];
    if (price != null) {
      const r = rMultiple(row.direction, Number(row.entry), Number(row.initial_stop), Number(price));
      targetR[label] = r == null ? r : Number(r.toFixed(6));
    }
  }
  const furthest = TARGET_LABELS.map((l) => targetR[l]).filter((v) => v != null).sort((a, b) => b - a)[0];
  return {
    id: row.id,
    signal_id: row.signal_id,
    symbol: row.symbol,
    timeframe: row.timeframe || "",
    direction: row.direction,
    entry: Number(row.entry),
    initial_stop: Number(row.initial_stop),
    initial_size: Number(row.initial_size),
    stop: plan.stop,
    targets: plan.targets,
    partials: plan.partials,
    realized_r: plan.realized_r,
    closed_percent: plan.closed_percent,
    close_price: plan.close_price,
    status: row.status,
    version: Number(row.version) || 1,
    risk_per_unit: riskPerUnit,
    initial_risk: riskPerUnit * Number(row.initial_size),
    open_risk_per_unit: openRiskPerUnit,
    target_r: targetR,
    reward_risk: furthest == null ? null : furthest,
    signal_entry: row.signal_entry == null ? null : Number(row.signal_entry),
    signal_stop: row.signal_stop == null ? null : Number(row.signal_stop),
    created_at: row.created_at,
    updated_at: row.updated_at,
    mode: "paper",
    label: "PAPER / SHADOW",
  };
}

export async function getPaperTrade(db, id) {
  await ensurePaperTradeTables(db);
  const row = await db.prepare("SELECT * FROM icc_paper_trades WHERE id = ?").bind(String(id)).first();
  if (!row) return null;
  const events = await db.prepare(
    "SELECT id, action, action_id, reason, previous_value, new_value, payload, actor, created_at FROM icc_paper_trade_events WHERE trade_id = ? ORDER BY id ASC LIMIT 500"
  ).bind(String(id)).all();
  return {
    ...paperTradeView(row),
    history: (events.results || []).map((e) => ({
      id: e.id, action: e.action, action_id: e.action_id, reason: e.reason || "",
      previous_value: e.previous_value || "", new_value: e.new_value || "",
      payload: e.payload ? JSON.parse(e.payload) : null, actor: e.actor || "", created_at: e.created_at,
    })),
  };
}

export async function listPaperTrades(db, { signalId = "", status = "", limit = 50 } = {}) {
  await ensurePaperTradeTables(db);
  const clauses = [];
  const params = [];
  if (signalId) { clauses.push("signal_id = ?"); params.push(String(signalId)); }
  if (status) { clauses.push("status = ?"); params.push(String(status)); }
  const sql = "SELECT * FROM icc_paper_trades" +
    (clauses.length ? " WHERE " + clauses.join(" AND ") : "") +
    " ORDER BY updated_at DESC LIMIT ?";
  params.push(Math.max(1, Math.min(200, Number(limit) || 50)));
  const rows = await db.prepare(sql).bind(...params).all();
  return { trades: (rows.results || []).map(paperTradeView), mode: "paper" };
}

/**
 * Create one management plan per signal. Creating twice returns the existing
 * plan instead of forking history.
 */
export async function createPaperTrade(db, body = {}) {
  await ensurePaperTradeTables(db);
  const signalId = String(body.signal_id || "").trim();
  if (!signalId) throw fail(400, "signal_id is required");

  const existing = await db.prepare("SELECT * FROM icc_paper_trades WHERE signal_id = ?").bind(signalId).first();
  if (existing) return { created: false, trade: paperTradeView(existing) };

  const signal = await db.prepare("SELECT * FROM icc_signals WHERE signal_id = ?").bind(signalId).first();
  if (!signal) throw fail(404, "Unknown ICC signal");

  const direction = directionOf(body.direction, signal.direction);
  if (!direction) throw fail(400, "direction must be long or short");
  const entry = finite(pick(body.entry, signal.entry));
  const stop = finite(pick(body.stop, signal.sl));
  if (entry == null || stop == null || entry === stop) {
    throw fail(400, "entry and stop must be different finite numbers");
  }
  if (direction === "long" ? stop >= entry : stop <= entry) {
    throw fail(400, "stop must be on the losing side of entry for the chosen direction");
  }
  const size = finite(body.size ?? body.position_size ?? 1);
  if (size == null || size <= 0) throw fail(400, "size must be a positive number");

  const targets = {};
  for (const label of TARGET_LABELS) {
    const value = finite(pick(body[label], body.targets && body.targets[label]));
    if (value == null) continue;
    if (direction === "long" ? value <= entry : value >= entry) {
      throw fail(400, `${label} must be beyond entry for a ${direction} trade`);
    }
    targets[label] = value;
  }
  if (Object.keys(targets).length === 0) {
    let tp = finite(pick(body.tp, signal.tp, signal.tp_price));
    if (tp == null) {
      const tpR = finite(signal.tp_r);
      if (tpR != null && tpR > 0) {
        const derived = direction === "long" ? entry + Math.abs(entry - stop) * tpR : entry - Math.abs(stop - entry) * tpR;
        if (Number.isFinite(derived) && derived > 0) tp = Number(derived.toFixed(8));
      }
    }
    if (tp != null && (direction === "long" ? tp > entry : tp < entry)) targets.tp1 = tp;
  }

  const id = crypto.randomUUID();
  const now = nowSec();
  const plan = { stop, size, targets, partials: [], realized_r: 0, closed_percent: 0, close_price: null };
  const actor = "operator";
  await db.prepare(
    "INSERT INTO icc_paper_trades (id, signal_id, symbol, timeframe, direction, entry, initial_stop, initial_size, signal_entry, signal_stop, plan_json, status, version, actor, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?, 'open', 1, ?, ?, ?)"
  ).bind(
    id, signalId, String(signal.symbol || body.symbol || "?"), String(signal.timeframe || body.timeframe || ""),
    direction, entry, stop, size,
    signal.entry == null ? null : Number(signal.entry),
    signal.sl == null ? null : Number(signal.sl),
    JSON.stringify(plan), actor, now, now,
  ).run();
  await db.prepare(
    "INSERT INTO icc_paper_trade_events (trade_id, action, action_id, reason, previous_value, new_value, payload, actor, created_at) VALUES (?,?,?,?,?,?,?,?,?)"
  ).bind(id, "create", "create:" + signalId, "plan created from stored signal", "", JSON.stringify(plan),
    JSON.stringify({ targets }), actor, now).run();
  const row = await db.prepare("SELECT * FROM icc_paper_trades WHERE id = ?").bind(id).first();
  return { created: true, trade: paperTradeView(row) };
}

/**
 * Apply one management action. The event row is written first with a unique
 * `action_id`; a replay returns `duplicate: true` and changes nothing.
 */
export async function applyPaperAction(db, tradeId, body = {}) {
  await ensurePaperTradeTables(db);
  const id = String(tradeId || "").trim();
  const row = await db.prepare("SELECT * FROM icc_paper_trades WHERE id = ?").bind(id).first();
  if (!row) throw fail(404, "Unknown paper trade");
  const action = String(body.action || "").trim();
  if (!ACTIONS.has(action)) throw fail(400, "action is not supported");
  if (row.status === "closed" && action !== "close") {
    throw fail(409, "This paper trade is closed; the plan is read-only");
  }
  const plan = parsePlan(row.plan_json);
  const previous = JSON.parse(JSON.stringify(plan));
  const reason = String(body.reason || "").slice(0, 500);
  let summary = "";

  if (action === "move_stop_breakeven") {
    plan.stop = Number(row.entry);
    summary = "stop moved to break-even";
  } else if (action === "set_stop") {
    const price = finite(body.price);
    if (price == null || price <= 0) throw fail(400, "price must be a positive number");
    plan.stop = price;
    summary = "stop set to " + price;
  } else if (action === "set_target") {
    const label = String(body.label || "").trim().toLowerCase();
    if (!TARGET_LABELS.includes(label)) throw fail(400, "label must be tp1, tp2 or tp3");
    const price = finite(body.price);
    if (price == null || price <= 0) throw fail(400, "price must be a positive number");
    if (row.direction === "long" ? price <= Number(row.entry) : price >= Number(row.entry)) {
      throw fail(400, `target must be beyond entry for a ${row.direction} trade`);
    }
    plan.targets[label] = price;
    summary = label + " set to " + price;
  } else if (action === "remove_target") {
    const label = String(body.label || "").trim().toLowerCase();
    if (!TARGET_LABELS.includes(label)) throw fail(400, "label must be tp1, tp2 or tp3");
    delete plan.targets[label];
    summary = label + " removed";
  } else if (action === "partial_close") {
    const price = finite(body.price);
    const percent = finite(body.percent);
    if (price == null || price <= 0) throw fail(400, "price must be a positive number");
    if (percent == null || percent <= 0 || percent > 100) throw fail(400, "percent must be between 0 and 100");
    if (plan.closed_percent + percent > 100.0001) throw fail(409, "partial closes exceed 100% of the position");
    const r = rMultiple(row.direction, Number(row.entry), Number(row.initial_stop), price);
    const portion = percent / 100;
    plan.partials.push({
      label: String(body.label || "").slice(0, 20),
      price,
      percent,
      r,
      at: nowSec(),
    });
    plan.realized_r = Number(((plan.realized_r || 0) + r * portion).toFixed(6));
    plan.closed_percent = Number((plan.closed_percent + percent).toFixed(6));
    summary = `partial close ${percent}% at ${price} (${r.toFixed(2)}R portion)`;
  } else if (action === "close") {
    if (row.status === "closed") {
      return { duplicate: true, trade: await getPaperTrade(db, id) };
    }
    const price = finite(body.price ?? plan.close_price ?? plan.partials[plan.partials.length - 1]?.price);
    if (price == null || price <= 0) throw fail(400, "price must be a positive number");
    const remaining = Math.max(0, 100 - plan.closed_percent);
    const r = rMultiple(row.direction, Number(row.entry), Number(row.initial_stop), price);
    plan.realized_r = Number(((plan.realized_r || 0) + r * (remaining / 100)).toFixed(6));
    plan.closed_percent = 100;
    plan.close_price = price;
    summary = "position closed at " + price;
  }

  const actionId = String(body.action_id || `${action}:${JSON.stringify({ ...body, action: undefined, action_id: undefined, reason: undefined })}`).slice(0, 300);
  const now = nowSec();
  const actor = "operator";
  const insert = await db.prepare(
    "INSERT OR IGNORE INTO icc_paper_trade_events (trade_id, action, action_id, reason, previous_value, new_value, payload, actor, created_at) VALUES (?,?,?,?,?,?,?,?,?)"
  ).bind(
    id, action, actionId, reason,
    JSON.stringify(previous), JSON.stringify(plan),
    JSON.stringify({ summary, body: { ...body, action_id: undefined } }), actor, now,
  ).run();
  if ((insert.meta && (insert.meta.changes ?? 0)) === 0) {
    return { duplicate: true, trade: await getPaperTrade(db, id) };
  }

  const status = action === "close" ? "closed" : row.status;
  await db.prepare(
    "UPDATE icc_paper_trades SET plan_json = ?, status = ?, version = version + 1, updated_at = ? WHERE id = ?"
  ).bind(JSON.stringify(plan), status, now, id).run();
  return { duplicate: false, summary, trade: await getPaperTrade(db, id) };
}

export { ACTIONS, TARGET_LABELS };
