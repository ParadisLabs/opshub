/**
 * Signed-write verification with a freshness window.
 *
 * The original hub contract signs the raw request body only. That proves
 * possession of the shared secret, but a captured request stays valid forever
 * and can be replayed. This helper adds an optional timestamp:
 *
 *   x-hub-timestamp: <unix seconds>
 *   x-hub-signature-256: sha256=HMAC_SHA256(secret, "<timestamp>.<raw body>")
 *
 * A request that carries the header is refused when it is outside the window,
 * so replaying it later fails. Requests without the header keep the legacy
 * body-only signature so existing studio and engine integrations do not break;
 * they are reported as `fresh:false` so callers can log the weaker mode.
 */

export const SIGNED_WRITE_TTL_S = 300;

export function signedCanonical(raw, timestamp) {
  return timestamp ? `${timestamp}.${String(raw)}` : String(raw);
}

/**
 * @param {{verifySignature:Function, raw:string, signature:string, timestamp?:string, secret:string, nowS?:number, ttlS?:number}} input
 * @returns {Promise<{ok:boolean, fresh:boolean, error?:string, age_s?:number}>}
 */
export async function checkSignedWrite({
  verifySignature,
  raw,
  signature,
  timestamp,
  secret,
  nowS,
  ttlS = SIGNED_WRITE_TTL_S,
} = {}) {
  if (typeof verifySignature !== "function") return { ok: false, fresh: false, error: "signature verification unavailable" };
  if (!secret) return { ok: false, fresh: false, error: "shared secret is not configured" };
  if (!signature) return { ok: false, fresh: false, error: "missing x-hub-signature-256" };
  if (!timestamp) {
    const ok = await verifySignature(String(raw), signature, secret);
    return ok ? { ok: true, fresh: false } : { ok: false, fresh: false, error: "invalid signature" };
  }
  const ts = Number(timestamp);
  if (!Number.isFinite(ts) || ts <= 0) {
    return { ok: false, fresh: false, error: "malformed x-hub-timestamp" };
  }
  const now = Number(nowS) || Math.floor(Date.now() / 1000);
  const age = Math.abs(now - ts);
  if (age > ttlS) {
    return {
      ok: false,
      fresh: false,
      age_s: age,
      error: `stale signed request: ${Math.round(age)}s outside the ${ttlS}s window`,
    };
  }
  const ok = await verifySignature(signedCanonical(raw, ts), signature, secret);
  return ok
    ? { ok: true, fresh: true, age_s: age }
    : { ok: false, fresh: false, error: "invalid signature" };
}
