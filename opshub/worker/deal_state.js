/**
 * Business Flip shared deal rules.
 *
 * One module owns: allowed state transitions, sold-comp evidence checks, the
 * maximum-offer formula and the seller message draft. The dashboard and the
 * Telegram webhook must use these same functions, so both surfaces can never
 * disagree about what a deal may do or what a comp is worth.
 *
 * Nothing here fetches, scans, buys, contacts a seller or changes a listing.
 */

export const DEAL_STATES = ["found", "taken", "contacted", "posted", "won", "lost"];
export const TERMINAL_STATES = ["won", "lost"];

// Decisions stored by the dashboard map onto engine states.
export const DECISION_TO_STATE = { take: "taken", skip: "lost" };

const NEXT = {
  found: ["taken", "lost"],
  taken: ["contacted", "lost"],
  contacted: ["posted", "lost"],
  posted: ["won", "lost"],
  won: [],
  lost: [],
};

export function normalizeDealState(value) {
  const s = String(value == null ? "" : value).trim().toLowerCase();
  if (s === "take") return "taken";
  if (s === "skip") return "lost";
  if (s === "closed" || s === "cancelled" || s === "canceled") return "lost";
  return s || "found";
}

export function nextStates(state) {
  return [...(NEXT[normalizeDealState(state)] || [])];
}

export function isValidDealTransition(from, to) {
  const a = normalizeDealState(from);
  const b = normalizeDealState(to);
  if (!DEAL_STATES.includes(a) || !DEAL_STATES.includes(b)) return false;
  return (NEXT[a] || []).includes(b);
}

// Same constants as business-flip-/flip_broker.py. Keep them in step.
export const PRICING = {
  costsPct: 0.10,
  bufferPct: 0.05,
  bufferMin: 25,
  feePct: 0.35,
  feeMin: 50,
  feeMax: 1500,
  listDiscount: 0.05,
  minComps: 3,
  staleDays: 30,
};
export const MAX_OFFER_FORMULA =
  "lowest sold comp - 10% costs - fee (35% of spread, $50-$1500) - buffer (max($25, 5% of low comp))";

const RISK_WORDS = [
  "salvage", "check engine", "no title", "cracked", "broken", "not working",
  "parts only", "for parts", "torn", "missing", "junk",
];

function dayNumber(value) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(value || "").trim());
  if (!m) return null;
  const t = Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
  if (!Number.isFinite(t)) return null;
  const d = new Date(t);
  if (d.getUTCFullYear() !== Number(m[1]) || d.getUTCMonth() !== Number(m[2]) - 1 ||
      d.getUTCDate() !== Number(m[3])) return null;
  return Math.floor(t / 86400000);
}

function todayNumber(today) {
  if (today instanceof Date && Number.isFinite(today.getTime())) {
    return Math.floor(Date.UTC(today.getUTCFullYear(), today.getUTCMonth(), today.getUTCDate()) / 86400000);
  }
  const parsed = dayNumber(today);
  if (parsed != null) return parsed;
  const now = new Date();
  return Math.floor(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()) / 86400000);
}

/**
 * Classify stored comp evidence. Only recent, dated completed sales with a
 * `_sold` source can set the market floor. Asking prices are reported as
 * rejected evidence, never used in the arithmetic.
 */
export function assessComps(evidence, { asking = null, today = null } = {}) {
  const todayNum = todayNumber(today);
  const accepted = [];
  const rejected = [];
  const list = Array.isArray(evidence) ? evidence : [];
  for (const raw of list.slice(0, 40)) {
    const item = raw && typeof raw === "object" ? raw : {};
    const source = String(item.source || "").trim();
    const price = Number(item.price);
    const date = String(item.date || "").trim();
    const day = dayNumber(date);
    const reason =
      !source ? "source missing"
      : !source.toLowerCase().endsWith("_sold") ? "not a completed sale"
      : !Number.isFinite(price) || price <= 0 ? "invalid price"
      : day == null ? "invalid date"
      : day > todayNum ? "future dated"
      : todayNum - day > PRICING.staleDays ? "stale"
      : "";
    const row = {
      price: Number.isFinite(price) ? Math.round(price * 100) / 100 : null,
      source: source || "unknown",
      date,
      condition: String(item.condition || "").slice(0, 40),
      note: String(item.note || "").slice(0, 160),
      age_days: day == null ? null : todayNum - day,
    };
    if (reason) rejected.push({ ...row, reason });
    else accepted.push(row);
  }
  accepted.sort((a, b) => a.price - b.price);
  const staleCount = rejected.filter((r) => r.reason === "stale").length;
  const askingPrice = asking == null || asking === "" ? null : Number(asking);
  const low = accepted.length ? accepted[0].price : null;
  let pricing = null;
  let reason = "";
  if (accepted.length < PRICING.minComps) {
    const staleOnly = accepted.length === 0 && staleCount > 0;
    reason = staleOnly
      ? "recorded sales are older than " + PRICING.staleDays + " days; refresh the sold comps"
      : "fewer than " + PRICING.minComps + " recent sold comps";
  } else if (askingPrice != null && !Number.isFinite(askingPrice)) {
    reason = "asking price is not a number";
  } else {
    const fee = Math.min(PRICING.feeMax,
      Math.max(PRICING.feeMin, PRICING.feePct * Math.max(low - (askingPrice || 0), 0)));
    const buffer = Math.max(PRICING.bufferMin, low * PRICING.bufferPct);
    const maxOffer = Math.round((low * (1 - PRICING.costsPct) - fee - buffer) * 100) / 100;
    const listPrice = Math.round(low * (1 - PRICING.listDiscount) * 100) / 100;
    const spread = askingPrice == null ? null : Math.round((low - askingPrice) * 100) / 100;
    pricing = {
      usable: accepted.length,
      low_comp: low,
      high_comp: accepted[accepted.length - 1].price,
      fee: Math.round(fee * 100) / 100,
      buffer: Math.round(buffer * 100) / 100,
      max_offer: maxOffer,
      est_list: listPrice,
      est_spread: spread,
      margin: askingPrice && low ? Math.round(((low - askingPrice) / low) * 1000) / 1000 : null,
      formula: MAX_OFFER_FORMULA,
      currency: "USD",
    };
  }
  return {
    comps: accepted,
    rejected,
    stale: staleCount,
    usable: accepted.length,
    required: PRICING.minComps,
    low_comp: low,
    pricing,
    confidence: compConfidence(accepted),
    reason,
    checked_at: new Date().toISOString(),
  };
}

/**
 * Confidence in a price is a stated rule, not a feeling. It needs the minimum
 * number of completed sales, more than one independent source, and a price
 * band that is not wildly wide. Asking prices never enter this calculation.
 */
export function compConfidence(accepted) {
  const rows = Array.isArray(accepted) ? accepted : [];
  if (!rows.length) {
    return { level: "none", score: 0, sources: 0, spread: null, reason: "no completed sale on record" };
  }
  if (rows.length < PRICING.minComps) {
    return {
      level: "insufficient", score: 0.2, sources: new Set(rows.map((r) => r.source)).size, spread: null,
      reason: rows.length + " completed sale(s); " + PRICING.minComps + " are required",
    };
  }
  const prices = rows.map((r) => Number(r.price)).filter((p) => Number.isFinite(p) && p > 0).sort((a, b) => a - b);
  const sources = new Set(rows.map((r) => r.source)).size;
  if (!prices.length) return { level: "none", score: 0, sources, spread: null, reason: "no usable price" };
  const median = prices[Math.floor(prices.length / 2)];
  const spread = median > 0 ? Math.round(((prices[prices.length - 1] - prices[0]) / median) * 1000) / 1000 : null;
  if (sources >= 2 && spread != null && spread <= 0.35) {
    return { level: "high", score: 0.85, sources, spread, reason: rows.length + " sales from " + sources + " sources within a narrow band" };
  }
  if (spread != null && spread <= 0.5) {
    return {
      level: "medium", score: 0.6, sources, spread,
      reason: sources < 2 ? "one source only; corroborate with a second" : "price band is wide",
    };
  }
  return { level: "low", score: 0.4, sources, spread, reason: "price band is too wide to trust" };
}

export function riskFlags(title) {
  const t = String(title || "").toLowerCase();
  return RISK_WORDS.filter((w) => t.includes(w));
}

/**
 * Deterministic draft. It states the broker role and asks permission. The
 * operator must copy and send it manually; nothing sends it automatically.
 */
export function sellerMessageDraft(title) {
  const clean = String(title || "").replace(/\s+/g, " ").trim().slice(0, 120);
  if (!clean) return "";
  return "Hi! Is the " + clean + " still available? I connect sellers with serious local buyers - " +
    "if it is still there, may I share your listing with a buyer who is hunting? " +
    "Not buying it myself, and I won't repost your photos without your OK.";
}
