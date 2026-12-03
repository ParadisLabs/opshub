/**
 * Encryption for third-party connection credentials.
 *
 * Access and refresh tokens are stored encrypted at rest in D1 with AES-GCM
 * (256-bit), keyed by the Worker secret CONNECTIONS_ENCRYPTION_KEY (base64 of
 * 32 random bytes). There is deliberately no plaintext fallback: when the key
 * is missing every write/read is refused and the dashboard reports the
 * connection store as blocked instead of pretending a provider is connected.
 *
 * Associated data binds a ciphertext to one provider, so a token moved to a
 * different provider row fails to decrypt instead of being silently reused.
 */

const KEY_BYTES = 32;
const IV_BYTES = 12;

export function decodeKey(value) {
  const raw = String(value || "").trim();
  if (!raw) return null;
  let bytes;
  try {
    const normalized = raw.replace(/-/g, "+").replace(/_/g, "/");
    const binary = atob(normalized + "=".repeat((4 - (normalized.length % 4)) % 4));
    bytes = Uint8Array.from(binary, (ch) => ch.charCodeAt(0));
  } catch (e) {
    return null;
  }
  return bytes.length === KEY_BYTES ? bytes : null;
}

export function keyStatus(env) {
  if (decodeKey(env && env.CONNECTIONS_ENCRYPTION_KEY)) return { configured: true, reason: "" };
  return {
    configured: false,
    reason: "CONNECTIONS_ENCRYPTION_KEY is not set to a base64 32-byte key; encrypted token storage is disabled",
  };
}

function toB64(bytes) {
  let out = "";
  for (const b of bytes) out += String.fromCharCode(b);
  return btoa(out);
}

function fromB64(text) {
  const binary = atob(String(text || ""));
  return Uint8Array.from(binary, (ch) => ch.charCodeAt(0));
}

async function importKey(env) {
  const bytes = decodeKey(env && env.CONNECTIONS_ENCRYPTION_KEY);
  if (!bytes) throw new Error("connection encryption key is not configured");
  return crypto.subtle.importKey("raw", bytes, { name: "AES-GCM" }, false, ["encrypt", "decrypt"]);
}

/** Encrypt a JSON-serialisable value. Returns a versioned compact string. */
export async function sealJson(env, provider, value) {
  const key = await importKey(env);
  const iv = crypto.getRandomValues(new Uint8Array(IV_BYTES));
  const plaintext = new TextEncoder().encode(JSON.stringify(value));
  const sealed = await crypto.subtle.encrypt(
    { name: "AES-GCM", iv, additionalData: new TextEncoder().encode(String(provider)) },
    key,
    plaintext,
  );
  return `v1.${toB64(iv)}.${toB64(new Uint8Array(sealed))}`;
}

/** Decrypt a sealed value. Throws on a wrong key, wrong provider or tampering. */
export async function openJson(env, provider, sealedText) {
  const parts = String(sealedText || "").split(".");
  if (parts.length !== 3 || parts[0] !== "v1") throw new Error("unsupported sealed value");
  const key = await importKey(env);
  const plaintext = await crypto.subtle.decrypt(
    {
      name: "AES-GCM",
      iv: fromB64(parts[1]),
      additionalData: new TextEncoder().encode(String(provider)),
    },
    key,
    fromB64(parts[2]),
  );
  return JSON.parse(new TextDecoder().decode(plaintext));
}

/** Mask a secret for diagnostics. Never returns enough to reconstruct it. */
export function maskSecret(value) {
  const text = String(value || "");
  if (!text) return "";
  if (text.length <= 6) return "***";
  return text.slice(0, 2) + "…" + text.slice(-2);
}
