/**
 * Business Flip saved-deal view.
 *
 * The only source is the deduplicated `flip.*` event stream already ingested
 * from business-flip-, joined to operator decisions stored separately. It never
 * runs discovery, never fabricates a seller or a price, and never merges sold
 * comps with active asking prices.
 */

const MAX_DEALS = 200;

function parsePayload(text) {
  try { return JSON.parse(text || "{}"); } catch (_) { return {}; }
}

export const DEAL_STATES = ["found", "take", "skip", "contacted", "posted", "won", "lost", "closed"];

function normalizeState(value) {
  const s = String(value || "").trim().toLowerCase();
  return s || "found";
}

/**
 * Rebuild the latest state for every deal from the immutable event stream,
 * then attach the operator decision (TAKE/SKIP) when one exists.
 */
export async function listDeals(db, { q = "", state = "", limit = 50 } = {}) {
  const rows = await db.prepare(
    "SELECT type, payload, received_at FROM events WHERE type LIKE 'flip.%' ORDER BY received_at ASC, rowid ASC LIMIT 2000"
  ).all();
  const dealMap = new Map();
  for (const row of rows.results || []) {
    const event = parsePayload(row.payload);
    const id = String(event.deal_id || "");
    if (!id) continue;
    const current = dealMap.get(id) || {};
    const payloadJson = JSON.stringify(event);
    dealMap.set(id, {
      ...current,
      deal_id: id,
      title: event.title || current.title || id,
      asking: event.asking ?? current.asking ?? null,
      currency: event.currency || current.currency || "",
      low_comp: event.low_comp ?? current.low_comp ?? null,
      high_comp: event.high_comp ?? current.high_comp ?? null,
      sold_comps: Number(event.sold_comps ?? current.sold_comps ?? 0) || 0,
      max_offer: event.max_offer ?? current.max_offer ?? null,
      est_list: event.est_list ?? current.est_list ?? null,
      est_spread: event.est_spread ?? current.est_spread ?? null,
      city: event.city || current.city || "",
      country: event.country || current.country || "",
      url: event.url || current.url || "",
      listing_date: event.listing_date || current.listing_date || "",
      seller: event.seller_name || current.seller || "",
      seller_profile: event.seller_profile || current.seller_profile || "",
      seller_draft: event.seller_message || current.seller_draft || "",
      watch_id: event.watch_id || current.watch_id || "",
      status: event.type === "flip.deal_found" ? "found"
        : event.type === "flip.deal_closed" ? normalizeState(event.status || "closed")
        : normalizeState(event.status || current.status || "found"),
      updated_at: Number(event.occurred_at || row.received_at || 0),
      last_event_type: event.type || "",
      raw: payloadJson.length <= 4000 ? event : current.raw,
    });
  }

  const decisions = await db.prepare("SELECT deal_id, decision, operator, note, decided_at FROM deal_decisions").all();
  const decisionMap = new Map();
  for (const row of decisions.results || []) decisionMap.set(String(row.deal_id), row);

  let deals = [...dealMap.values()].map((deal) => {
    const decision = decisionMap.get(deal.deal_id);
    return {
      ...deal,
      decision: decision ? decision.decision : null,
      decided_at: decision ? decision.decided_at : null,
      decided_by: decision ? decision.operator : null,
      decision_note: decision ? decision.note : null,
    };
  });

  const needle = String(q || "").trim().toLowerCase();
  const wantedState = normalizeState(state);
  if (needle) {
    deals = deals.filter((deal) =>
      [deal.title, deal.deal_id, deal.city, deal.country, deal.watch_id, deal.seller]
        .some((v) => String(v || "").toLowerCase().includes(needle))
    );
  }
  if (state) {
    deals = deals.filter((deal) => {
      if (wantedState === "active") return !["won", "lost", "closed"].includes(deal.status);
      if (wantedState === "decided") return !!deal.decision;
      return deal.status === wantedState || deal.decision === wantedState;
    });
  }
  deals.sort((a, b) => b.updated_at - a.updated_at);
  const total = deals.length;
  const capped = Math.max(1, Math.min(MAX_DEALS, Number(limit) || 50));
  return {
    deals: deals.slice(0, capped),
    total,
    query: needle,
    state: state ? wantedState : "",
  };
}
