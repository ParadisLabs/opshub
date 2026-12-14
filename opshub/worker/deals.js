/**
 * Business Flip saved-deal view.
 *
 * Inputs are only the deduplicated `flip.*` event stream already ingested from
 * business-flip-, append-only operator transitions, and operator drafts. It
 * never runs discovery, never invents a seller or a price, and never mixes sold
 * comps with active asking prices.
 */

import {
  DEAL_STATES, TERMINAL_STATES, assessComps, isValidDealTransition,
  nextStates, normalizeDealState, riskFlags, sellerMessageDraft,
} from "./deal_state.js";
import { providerCatalogue } from "./flip_search.js";

const MAX_DEALS = 200;
const EVENT_SCAN = 2000;

function parsePayload(text) {
  try { return JSON.parse(text || "{}"); } catch (_) { return {}; }
}

async function safeAll(db, sql, ...params) {
  try {
    const stmt = db.prepare(sql);
    const bound = params.length ? stmt.bind(...params) : stmt;
    return (await bound.all()).results || [];
  } catch (_) {
    return [];
  }
}

/** Latest known state wins. An operator transition outranks an engine event at the same second. */
function latest(a, b) {
  if (!a) return b;
  if (!b) return a;
  if (a.at !== b.at) return a.at > b.at ? a : b;
  if (a.source === "operator" && b.source !== "operator") return a;
  return b;
}

async function rebuildDeals(db) {
  const rows = await safeAll(
    db,
    "SELECT type, payload, received_at FROM events WHERE type LIKE 'flip.%' ORDER BY received_at ASC, rowid ASC LIMIT " + EVENT_SCAN,
  );
  const dealMap = new Map();
  for (const row of rows) {
    const event = parsePayload(row.payload);
    const id = String(event.deal_id || "");
    if (!id) continue;
    const at = Number(event.occurred_at || row.received_at || 0);
    const current = dealMap.get(id) || { timeline: [], evidence: [], transitions: [] };
    const state = event.type === "flip.deal_found" ? "found"
      : normalizeDealState(event.status || current.status || "found");
    const timeline = current.timeline.concat([{
      state, at, source: "engine", type: event.type || "",
    }]);
    dealMap.set(id, {
      ...current,
      deal_id: id,
      title: event.title || current.title || id,
      asking: event.asking ?? current.asking ?? null,
      currency: event.currency || current.currency || "",
      low_comp: event.low_comp ?? current.low_comp ?? null,
      high_comp: event.high_comp ?? current.high_comp ?? null,
      sold_comps: Number(event.sold_comps ?? current.sold_comps ?? 0) || 0,
      engine_max_offer: event.max_offer ?? current.engine_max_offer ?? null,
      est_list: event.est_list ?? current.est_list ?? null,
      est_spread: event.est_spread ?? current.est_spread ?? null,
      max_offer_formula: event.max_offer_formula || current.max_offer_formula || "",
      city: event.city || current.city || "",
      country: event.country || current.country || "",
      url: event.url || current.url || "",
      listing_date: event.listing_date || current.listing_date || "",
      seller: event.seller_name || current.seller || "",
      seller_profile: event.seller_profile || current.seller_profile || "",
      engine_seller_draft: event.seller_message || event.seller_draft || current.engine_seller_draft || "",
      watch_id: event.watch_id || current.watch_id || "",
      origin: event.source || current.origin || "",
      provider: event.provider || current.provider || "",
      imported_by: event.imported_by || current.imported_by || "",
      imported_at: event.imported_at || current.imported_at || null,
      search_id: event.search_id || current.search_id || "",
      status: state,
      updated_at: at,
      last_event_type: event.type || "",
      evidence: Array.isArray(event.comps_evidence) && event.comps_evidence.length
        ? event.comps_evidence.slice(0, 40)
        : current.evidence,
      timeline,
      raw: JSON.stringify(event).length <= 4000 ? event : current.raw,
    });
  }

  const transitionRows = await safeAll(
    db,
    "SELECT deal_id, from_state, to_state, source, actor, note, delivery, occurred_at FROM deal_transitions ORDER BY occurred_at ASC, id ASC",
  );
  for (const t of transitionRows) {
    const id = String(t.deal_id || "");
    if (!id) continue;
    const current = dealMap.get(id) || { deal_id: id, title: id, timeline: [], evidence: [], transitions: [], status: "found", updated_at: 0 };
    current.transitions = (current.transitions || []).concat([{
      from: t.from_state || "", to: normalizeDealState(t.to_state), source: String(t.source || ""),
      actor: String(t.actor || ""), note: String(t.note || ""),
      delivery: String(t.delivery || "recorded"), at: Number(t.occurred_at || 0),
    }]);
    dealMap.set(id, {
      ...current,
      status: latest(
        { state: current.status, at: current.updated_at || 0, source: "engine" },
        { state: normalizeDealState(t.to_state), at: Number(t.occurred_at || 0), source: t.source === "telegram" || t.source === "dashboard" ? "operator" : "engine" },
      ).state,
      updated_at: Math.max(current.updated_at || 0, Number(t.occurred_at || 0)),
    });
  }

  // An archive is a separate audit row. It never deletes the imported listing
  // event, so history stays truthful while the deal leaves the active queue.
  const archiveRows = await safeAll(db, "SELECT deal_id, archived_by, reason, archived_at FROM deal_archives");
  const archiveMap = new Map();
  for (const row of archiveRows) archiveMap.set(String(row.deal_id), row);
  for (const [id, row] of archiveMap) {
    const current = dealMap.get(id);
    if (!current) continue;
    current.archived = true;
    current.archived_at = Number(row.archived_at || 0);
    current.archived_by = String(row.archived_by || "operator");
    current.archive_reason = String(row.reason || "");
  }

  const decisions = await safeAll(db, "SELECT deal_id, decision, operator, note, decided_at FROM deal_decisions");
  const decisionMap = new Map();
  for (const row of decisions) decisionMap.set(String(row.deal_id), row);
  const drafts = await safeAll(db, "SELECT deal_id, draft, updated_by, updated_at FROM deal_drafts");
  const draftMap = new Map();
  for (const row of drafts) draftMap.set(String(row.deal_id), row);

  return { dealMap, decisionMap, draftMap };
}

function decorate(deal, decisionMap, draftMap, today) {
  const decision = decisionMap.get(deal.deal_id);
  const draft = draftMap.get(deal.deal_id);
  const assessment = assessComps(deal.evidence, { asking: deal.asking, today });
  const engineDraft = String(deal.engine_seller_draft || "").trim();
  const draftText = draft && draft.draft ? String(draft.draft)
    : engineDraft || sellerMessageDraft(deal.title);
  const draftSource = draft && draft.draft ? "operator" : engineDraft ? "engine" : (draftText ? "template" : "none");
  const engineMax = deal.engine_max_offer == null ? null : Number(deal.engine_max_offer);
  const computed = assessment.pricing ? assessment.pricing.max_offer : null;
  const flags = [];
  if (!assessment.usable) flags.push("no_sold_evidence");
  else if (assessment.usable < assessment.required) flags.push("insufficient_comps");
  if (assessment.stale) flags.push("stale_comps");
  if (assessment.usable && engineMax != null && Number.isFinite(engineMax) && computed != null &&
      Math.abs(engineMax - computed) > 0.01) flags.push("max_offer_mismatch");
  return {
    ...deal,
    evidence: assessment.comps,
    rejected_evidence: assessment.rejected,
    usable_comps: assessment.usable,
    stale_comps: assessment.stale,
    comps_required: assessment.required,
    comps_confidence: assessment.confidence,
    comps_reason: assessment.reason,
    comps_checked_at: assessment.checked_at,
    low_comp: assessment.low_comp ?? deal.low_comp ?? null,
    high_comp: assessment.pricing ? assessment.pricing.high_comp : (deal.high_comp ?? null),
    pricing: assessment.pricing,
    // A number without sold-comp evidence is never shown as this system's offer.
    max_offer: computed,
    engine_max_offer: Number.isFinite(engineMax) ? engineMax : null,
    est_list: assessment.pricing ? assessment.pricing.est_list : (deal.est_list ?? null),
    est_spread: assessment.pricing ? assessment.pricing.est_spread : (deal.est_spread ?? null),
    seller_draft: draftText,
    seller_draft_source: draftSource,
    seller_draft_updated_at: draft ? Number(draft.updated_at || 0) : null,
    risk_flags: riskFlags(deal.title),
    evidence_flags: flags,
    next_states: nextStates(deal.status),
    decision: decision ? decision.decision : null,
    decided_at: decision ? decision.decided_at : null,
    decided_by: decision ? decision.operator : null,
    decision_note: decision ? decision.note : null,
    terminal: TERMINAL_STATES.includes(normalizeDealState(deal.status)),
    // Provenance is stored with the listing event, never guessed afterwards.
    origin: deal.origin === "operator-import" ? "operator_import" : (deal.origin || "engine"),
    provider: deal.provider || "",
    imported_by: deal.imported_by || "",
    imported_at: deal.imported_at || null,
    search_id: deal.search_id || "",
    archived: deal.archived === true,
    archived_at: deal.archived_at || null,
    archived_by: deal.archived_by || "",
    archive_reason: deal.archive_reason || "",
  };
}

/**
 * Saved-deal search. Filters are applied to the rebuilt state, never to raw SQL,
 * so an event can never be filtered out before its latest state is known.
 */
export async function listDeals(db, { q = "", state = "", watch = "", flag = "", limit = 50, today = null, includeArchived = false } = {}) {
  const { dealMap, decisionMap, draftMap } = await rebuildDeals(db);
  let deals = [...dealMap.values()].map((d) => decorate(d, decisionMap, draftMap, today));
  const rawStateFilter = String(state || "").trim().toLowerCase();
  if (!includeArchived && !["archived", "history", "all"].includes(rawStateFilter)) {
    deals = deals.filter((deal) => !deal.archived);
  }

  const needle = String(q || "").trim().toLowerCase();
  if (needle) {
    deals = deals.filter((deal) =>
      [deal.title, deal.deal_id, deal.city, deal.country, deal.watch_id, deal.seller]
        .some((v) => String(v || "").toLowerCase().includes(needle)),
    );
  }
  if (watch) deals = deals.filter((deal) => String(deal.watch_id) === String(watch));
  if (flag) deals = deals.filter((deal) => (deal.evidence_flags || []).includes(String(flag)));
  const wantedState = normalizeDealState(state);
  const rawState = String(state || "").trim().toLowerCase();
  if (state) {
    deals = deals.filter((deal) => {
      if (rawState === "history") {
        return TERMINAL_STATES.includes(deal.status) || deal.archived === true;
      }
      if (rawState === "archived") return deal.archived === true;
      if (rawState === "active" || wantedState === "active") {
        // A skipped deal leaves the active queue; it stays readable in history.
        return !TERMINAL_STATES.includes(deal.status) && deal.archived !== true && deal.decision !== "skip";
      }
      // "Lost / skipped" is the shape the dashboard offers for a skipped deal.
      if (["lost", "skip", "skipped"].includes(rawState)) return deal.decision === "skip" || deal.status === "lost";
      if (wantedState === "decided") return !!deal.decision;
      if (wantedState === "attention") return (deal.evidence_flags || []).length > 0;
      return deal.status === wantedState || deal.decision === rawState || deal.decision === wantedState;
    });
  }
  deals.sort((a, b) => b.updated_at - a.updated_at);
  const total = deals.length;
  const capped = Math.max(1, Math.min(MAX_DEALS, Number(limit) || 50));
  const all = [...dealMap.values()].map((d) => decorate(d, decisionMap, draftMap, today));
  const summary = {
    total,
    active: all.filter((d) => !TERMINAL_STATES.includes(d.status) && !d.archived && d.decision !== "skip").length,
    skipped: all.filter((d) => d.decision === "skip").length,
    history: all.filter((d) => TERMINAL_STATES.includes(d.status) || d.archived).length,
    archived: all.filter((d) => d.archived).length,
    without_evidence: all.filter((d) => !d.usable_comps).length,
    stale_evidence: all.filter((d) => d.stale_comps > 0).length,
  };
  return {
    deals: deals.slice(0, capped),
    total,
    summary,
    query: needle,
    state: state ? wantedState : "",
    states: DEAL_STATES,
    discovery: "disabled",
  };
}

/** One deal with full evidence, pricing and its shared transition history. */
export async function getDeal(db, dealId, { today = null } = {}) {
  const id = String(dealId || "").trim();
  if (!id) return null;
  const { dealMap, decisionMap, draftMap } = await rebuildDeals(db);
  const deal = dealMap.get(id);
  if (!deal) return null;
  const decorated = decorate(deal, decisionMap, draftMap, today);
  decorated.timeline = (deal.timeline || [])
    .map((t) => ({ state: t.state, at: t.at, source: t.source, type: t.type || "" }))
    .sort((a, b) => a.at - b.at)
    .slice(-40);
  decorated.transitions = (deal.transitions || []).slice(-40).reverse();
  return decorated;
}

export async function getDealState(db, dealId) {
  const deal = await getDeal(db, dealId);
  return deal ? { deal_id: deal.deal_id, status: deal.status, title: deal.title, next_states: deal.next_states } : null;
}

/**
 * Append one validated transition. Callers must check `isValidDealTransition`
 * first; this function checks again so a direct call cannot bypass the rules.
 * `eventKey` makes a repeated callback or retried request a no-op.
 */
export async function recordDealTransition(db, {
  dealId, toState, source, actor = "", note = "", eventKey = "", delivery = "recorded", occurredAt = null,
}) {
  const id = String(dealId || "").trim();
  const to = normalizeDealState(toState);
  const current = await getDealState(db, id);
  if (!current) return { ok: false, status: 404, error: "Unknown deal" };
  if (current.status === to) {
    return { ok: true, duplicate: true, changed: false, deal_id: id, status: current.status, next_states: current.next_states };
  }
  if (!isValidDealTransition(current.status, to)) {
    return {
      ok: false, status: 409, changed: false, deal_id: id, from: current.status, to,
      error: "Cannot move " + current.status + " to " + to,
      allowed: current.next_states,
    };
  }
  const at = Number(occurredAt) || Math.floor(Date.now() / 1000);
  const key = String(eventKey || "").trim() ||
    ["deal", id, to, at, Math.random().toString(36).slice(2, 10)].join(":");
  const result = await db.prepare(
    "INSERT OR IGNORE INTO deal_transitions (deal_id, from_state, to_state, source, actor, note, delivery, event_key, occurred_at) VALUES (?,?,?,?,?,?,?,?,?)",
  ).bind(id, current.status, to, String(source || "operator"), String(actor || ""), String(note || "").slice(0, 500), String(delivery || "recorded"), key, at).run();
  if (!Number(result.meta && result.meta.changes)) {
    return { ok: true, duplicate: true, changed: false, deal_id: id, status: current.status };
  }
  return {
    ok: true, duplicate: false, changed: true, deal_id: id,
    from: current.status, status: to, occurred_at: at, next_states: nextStates(to),
    delivery: String(delivery || "recorded"),
  };
}

export async function setTransitionDelivery(db, eventKey, delivery) {
  if (!eventKey) return;
  await db.prepare("UPDATE deal_transitions SET delivery = ? WHERE event_key = ?")
    .bind(String(delivery), String(eventKey)).run();
}

export async function saveSellerDraft(db, dealId, draft, actor = "operator") {
  const deal = await getDealState(db, dealId);
  if (!deal) return { ok: false, status: 404, error: "Unknown deal" };
  const text = String(draft || "").slice(0, 1200);
  const now = Math.floor(Date.now() / 1000);
  await db.prepare(
    "INSERT INTO deal_drafts (deal_id, draft, updated_by, updated_at) VALUES (?,?,?,?) ON CONFLICT(deal_id) DO UPDATE SET draft = excluded.draft, updated_by = excluded.updated_by, updated_at = excluded.updated_at",
  ).bind(deal.deal_id, text, String(actor || "operator"), now).run();
  return { ok: true, deal_id: deal.deal_id, draft: text, updated_at: now, sent: false };
}

export const DEAL_STATE_VALUES = DEAL_STATES;

/**
 * Archive (operator "delete") one deal. The imported event stream and the
 * transition history stay intact; a separate row records who removed it, when
 * and why. A second press is a duplicate, not an error.
 */
export async function archiveDeal(db, dealId, { actor = "operator", reason = "" } = {}) {
  const id = String(dealId || "").trim();
  if (!id) return { ok: false, status: 400, error: "deal id is required" };
  const deal = await getDealState(db, id);
  if (!deal) return { ok: false, status: 404, error: "Unknown deal" };
  const now = Math.floor(Date.now() / 1000);
  const result = await db.prepare(
    "INSERT OR IGNORE INTO deal_archives (deal_id, archived_by, reason, archived_at) VALUES (?,?,?,?)",
  ).bind(id, String(actor || "operator").slice(0, 80), String(reason || "").slice(0, 300), now).run();
  if (!Number(result.meta && result.meta.changes)) {
    return { ok: true, duplicate: true, deal_id: id, archived: true, status: deal.status };
  }
  return {
    ok: true, duplicate: false, deal_id: id, archived: true, archived_at: now,
    status: deal.status,
    message: "Deal archived and removed from the active queue. Its listing record and history are kept.",
  };
}

/**
 * Honest discovery state. A search happens only on an explicit operator action;
 * a listing can always be imported from the operator's own browser session.
 */
export function discoveryStatus(env = {}) {
  const providers = providerCatalogue(env).map((p) => ({ ...p, state: p.enabled ? "ready" : "blocked" }));
  return {
    searched: false,
    enabled: providers.some((p) => p.enabled),
    providers,
    note: "No search runs by itself. A manual search names its provider, and an imported listing stays unpriced until fresh sold comps exist.",
  };
}
