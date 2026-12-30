/**
 * Shared AI provider gateway.
 *
 * Gemini and Groq are the existing providers. Every engine and the Telegram bot
 * go through this module so a provider can be added or reordered in one place,
 * fallback is automatic, and health is recorded from real responses instead of
 * being inferred from the presence of a secret.
 *
 * Credentials are read from the Worker environment and never returned to a
 * caller. Error bodies are truncated and scrubbed of the key before storage.
 */

const DEFAULT_ORDER = ["gemini", "groq"];

export const AI_PROVIDERS = {
  gemini: {
    id: "gemini",
    label: "Google Gemini",
    keyEnv: "GEMINI_API_KEY",
    // Tried in order: model availability differs per key and region, so a 404
    // on one model is not a provider failure. Gemini retired 2.x Flash for new
    // keys (HTTP 404 "no longer available to new users"), so the current Flash
    // Lite models go first and the older ones stay as a last resort.
    models: ["gemini-flash-lite-latest", "gemini-3.5-flash-lite", "gemini-3.5-flash", "gemini-2.5-flash"],
    kind: "gemini",
    // Gemini key formats differ by issuance path (a working key here does not
    // start with AIza), so no prefix is asserted: a false mismatch would send
    // the operator after a problem that does not exist.
  },
  groq: {
    id: "groq",
    label: "Groq",
    keyEnv: "GROQ_API_KEY",
    // Model access is per account: the llama-3.x ids answer 404 with "does not
    // exist or you do not have access" on accounts that only hold the open
    // models, so the open ids go first and the llama ids stay as a last resort.
    // A 404 on one model is not a provider failure; the next model is tried.
    models: ["openai/gpt-oss-120b", "openai/gpt-oss-20b", "llama-3.3-70b-versatile", "llama-3.1-8b-instant"],
    kind: "openai",
    // Groq keys are issued as gsk_…, so a stored value without that prefix is
    // the wrong value rather than a revoked key. Only the boolean is reported.
    keyPrefix: /^gsk_/,
    keyPrefixLabel: "gsk_",
  },
};

/**
 * Ordered key slots for a provider: primary, backup, then a legacy _2 name.
 * A backup is used only when the primary fails or is rate limited. Values are
 * never logged or returned to a caller.
 */
export function keyValues(env, provider) {
  const out = [];
  for (const name of [provider.keyEnv, provider.keyEnv + "_BACKUP", provider.keyEnv + "_2"]) {
    const value = String((env && env[name]) || "").trim();
    if (value && !out.includes(value)) out.push(value);
  }
  return out;
}

export function configuredProviders(env) {
  return Object.values(AI_PROVIDERS)
    .filter((p) => keyValues(env, p).length > 0)
    .map((p) => p.id);
}

/** Provider order for a task: explicit env override, then the default. */
export function providerOrder(env, task) {
  const raw = String((env && env.AI_PROVIDER_ORDER) || "").trim();
  const requested = raw
    ? raw.split(",").map((s) => s.trim().toLowerCase()).filter((s) => AI_PROVIDERS[s])
    : [];
  const order = requested.length ? requested : DEFAULT_ORDER.slice();
  // A task can pin a provider, e.g. AI_TASK_ROUTES="research=groq".
  const routes = String((env && env.AI_TASK_ROUTES) || "");
  for (const line of routes.split(",")) {
    const [name, provider] = line.split("=").map((s) => String(s || "").trim().toLowerCase());
    if (name && provider === task && AI_PROVIDERS[provider]) {
      order.sort((a, b) => (a === provider ? -1 : b === provider ? 1 : 0));
    }
  }
  return order;
}

function scrub(text, secret) {
  let out = String(text == null ? "" : text);
  const secrets = Array.isArray(secret) ? secret : (secret ? [secret] : []);
  for (const item of secrets) {
    if (item) out = out.split(String(item)).join("[redacted]");
  }
  // Provider errors occasionally echo Authorization headers; keep them short.
  return out.replace(/\s+/g, " ").slice(0, 300);
}

function messagesFor(messages) {
  const list = Array.isArray(messages) ? messages : [];
  return list
    .filter((m) => m && m.content)
    .map((m) => ({ role: m.role === "assistant" ? "assistant" : m.role === "system" ? "system" : "user", content: String(m.content) }));
}

async function withTimeout(promise, ms) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), ms);
  try {
    return await promise(controller.signal);
  } finally {
    clearTimeout(timer);
  }
}

async function callGemini(env, provider, model, messages, opts, key) {
  const system = messages.filter((m) => m.role === "system").map((m) => m.content).join("\n");
  const contents = messages
    .filter((m) => m.role !== "system")
    .map((m) => ({ role: m.role === "assistant" ? "model" : "user", parts: [{ text: m.content }] }));
  const body = {
    contents: contents.length ? contents : [{ role: "user", parts: [{ text: "OK" }] }],
    generationConfig: { maxOutputTokens: opts.maxTokens, temperature: opts.temperature },
  };
  if (system) body.systemInstruction = { parts: [{ text: system }] };
  const started = Date.now();
  const res = await withTimeout(
    (signal) => fetch(
      "https://generativelanguage.googleapis.com/v1beta/models/" + encodeURIComponent(model) + ":generateContent",
      {
        method: "POST",
        headers: { "content-type": "application/json", "x-goog-api-key": key },
        body: JSON.stringify(body),
        signal,
      },
    ),
    opts.timeoutMs,
  );
  const text = await res.text();
  return { res, body: text, latency: Date.now() - started };
}

async function callOpenAiCompatible(env, provider, model, messages, opts, key) {
  const started = Date.now();
  const body = { model, messages, max_tokens: opts.maxTokens, temperature: opts.temperature };
  // The open gpt-oss ids are reasoning models: they spend the token budget on
  // reasoning first and answer with an empty completion when the budget is
  // small. Keep enough room for the answer and ask for low reasoning effort.
  if (/^openai\/gpt-oss/.test(model)) {
    body.reasoning_effort = "low";
    body.max_tokens = Math.max(Number(opts.maxTokens) || 0, 800);
  }
  const res = await withTimeout(
    (signal) => fetch(opts.baseUrl || "https://api.groq.com/openai/v1/chat/completions", {
      method: "POST",
      headers: { "content-type": "application/json", authorization: "Bearer " + key },
      body: JSON.stringify(body),
      signal,
    }),
    opts.timeoutMs,
  );
  const text = await res.text();
  return { res, body: text, latency: Date.now() - started };
}

function parseText(kind, raw) {
  let data = {};
  try { data = JSON.parse(raw || "{}"); } catch (_) { return { text: "", error: "provider returned non-JSON output" }; }
  if (kind === "gemini") {
    const parts = (((data.candidates || [])[0] || {}).content || {}).parts || [];
    const text = parts.map((p) => p.text || "").join("").trim();
    if (!text) return { text: "", error: (data.error && data.error.message) || "empty Gemini candidate" };
    return { text, usage: data.usageMetadata || null };
  }
  const text = (((data.choices || [])[0] || {}).message || {}).content || "";
  if (!String(text).trim()) return { text: "", error: (data.error && data.error.message) || "empty completion" };
  return { text: String(text).trim(), usage: data.usage || null };
}

async function callProvider(env, providerId, messages, opts) {
  const provider = AI_PROVIDERS[providerId];
  const keys = keyValues(env, provider);
  const attempts = [];
  if (!keys.length) {
    return { ok: false, provider: providerId, attempts: [{ error: provider.keyEnv + " is not configured" }] };
  }
  for (const model of provider.models) {
    for (let keyIndex = 0; keyIndex < keys.length; keyIndex++) {
      const key = keys[keyIndex];
      const slot = keyIndex + 1;
      let result;
      try {
        result = provider.kind === "gemini"
          ? await callGemini(env, provider, model, messages, opts, key)
          : await callOpenAiCompatible(env, provider, model, messages, opts, key);
      } catch (e) {
        attempts.push({ model, key_slot: slot, error: scrub(e && e.message ? e.message : e, keys) });
        continue; // transport failure: try the next key, then the next model
      }
      if (!result.res.ok) {
        const parsed = parseText(provider.kind, result.body);
        attempts.push({
          model, key_slot: slot, status: result.res.status,
          error: scrub(parsed.error || result.body || ("HTTP " + result.res.status), keys),
          rate_limit: {
            remaining_requests: result.res.headers.get("x-ratelimit-remaining-requests"),
            remaining_tokens: result.res.headers.get("x-ratelimit-remaining-tokens"),
            retry_after: result.res.headers.get("retry-after"),
          },
        });
        // A missing model applies to every key: move to the next model.
        if (result.res.status === 404 || result.res.status === 400) break;
        // Auth failure, quota or upstream error: retry the same model with the backup key.
        continue;
      }
      const parsed = parseText(provider.kind, result.body);
      if (!parsed.text) {
        attempts.push({ model, key_slot: slot, error: scrub(parsed.error, keys) });
        continue;
      }
      return {
        ok: true, provider: providerId, model,
        key_slot: slot, backup_key_used: keyIndex > 0,
        text: parsed.text, usage: parsed.usage || null,
        latency_ms: result.latency, attempts,
      };
    }
  }
  return { ok: false, provider: providerId, attempts };
}

/** Complete a prompt with automatic cross-provider fallback. */
export async function complete(env, options = {}) {
  const messages = messagesFor(options.messages);
  const opts = {
    maxTokens: Number(options.maxTokens) || 400,
    temperature: options.temperature == null ? 0.3 : Number(options.temperature),
    timeoutMs: Number(options.timeoutMs) || 15000,
    baseUrl: options.baseUrl,
  };
  if (!messages.length) return { ok: false, error: "no messages supplied", attempts: [] };
  const tried = [];
  for (const providerId of providerOrder(env, options.task)) {
    const provider = AI_PROVIDERS[providerId];
    if (!keyValues(env, provider).length) {
      tried.push({ provider: providerId, error: provider.keyEnv + " is not configured" });
      continue;
    }
    const result = await callProvider(env, providerId, messages, opts);
    if (result.ok) {
      return { ...result, task: options.task || "general", fallback_used: tried.length > 0, skipped: tried };
    }
    tried.push({ provider: providerId, attempts: result.attempts });
  }
  return { ok: false, error: "Every configured AI provider failed", attempts: tried };
}

/** Persist a provider observation. Never stores prompt or credential material. */
export async function recordHealth(db, observation) {
  if (!db) return;
  try {
    await db.prepare(
      "CREATE TABLE IF NOT EXISTS ai_provider_health (provider TEXT PRIMARY KEY, status TEXT NOT NULL, model TEXT, latency_ms INTEGER, last_error TEXT, checked_at INTEGER NOT NULL, successes INTEGER DEFAULT 0, failures INTEGER DEFAULT 0)"
    ).run();
    const existing = await db.prepare("SELECT provider FROM ai_provider_health WHERE provider = ?").bind(observation.provider).first();
    if (existing) {
      await db.prepare(
        "UPDATE ai_provider_health SET status = ?, model = ?, latency_ms = ?, last_error = ?, checked_at = ?, successes = successes + ?, failures = failures + ? WHERE provider = ?"
      ).bind(
        observation.status, observation.model || null, observation.latency_ms || null,
        observation.last_error || null, Math.floor(Date.now() / 1000),
        observation.ok ? 1 : 0, observation.ok ? 0 : 1, observation.provider,
      ).run();
    } else {
      await db.prepare(
        "INSERT INTO ai_provider_health (provider, status, model, latency_ms, last_error, checked_at, successes, failures) VALUES (?,?,?,?,?,?,?,?)"
      ).bind(
        observation.provider, observation.status, observation.model || null,
        observation.latency_ms || null, observation.last_error || null,
        Math.floor(Date.now() / 1000), observation.ok ? 1 : 0, observation.ok ? 0 : 1,
      ).run();
    }
  } catch (e) {
    // Health bookkeeping must never break the caller.
  }
}

/**
 * Live verification: one real, minimal generation per configured provider.
 * Returns no secret material, only status, model, latency and quota headers.
 */
export async function verifyProviders(env, db) {
  const now = Math.floor(Date.now() / 1000);
  const providers = [];
  for (const provider of Object.values(AI_PROVIDERS)) {
    const keys = keyValues(env, provider);
    const configured = keys.length > 0;
    if (!configured) {
      providers.push({
        provider: provider.id, label: provider.label, configured: false,
        status: "not_configured", missing_env: provider.keyEnv,
      });
      continue;
    }
    const started = Date.now();
    const result = await callProvider(env, provider.id, [
      { role: "user", content: "Reply with the single word OK." },
    ], { maxTokens: 24, temperature: 0, timeoutMs: 12000 });
    const observation = {
      provider: provider.id,
      ok: result.ok === true,
      status: result.ok ? "operational" : "failed",
      model: result.model || null,
      latency_ms: result.latency_ms || Date.now() - started,
      last_error: result.ok ? null : scrub(JSON.stringify(result.attempts || []), keys),
    };
    await recordHealth(db, observation);
    providers.push({
      provider: provider.id, label: provider.label, configured: true,
      // A boolean about the key's shape, never the key: it separates "the
      // secret holds the wrong value" from "the provider revoked a valid key".
      key_format: provider.keyPrefix
        ? { expected_prefix: provider.keyPrefixLabel, matches: provider.keyPrefix.test(String(env[provider.keyEnv] || "").trim()) }
        : null,
      backup_key_configured: keys.length > 1,
      backup_key_used: result.backup_key_used === true,
      status: observation.status, model: observation.model,
      latency_ms: observation.latency_ms,
      reply_ok: result.ok === true ? /ok/i.test(result.text || "") : false,
      error: observation.last_error,
      attempts: (result.attempts || []).map((a) => ({ model: a.model, status: a.status, error: a.error })),
      checked_at: now,
    });
  }
  const operational = providers.filter((p) => p.status === "operational").map((p) => p.provider);
  return {
    checked_at: now,
    operational,
    verified: operational.length > 0,
    degraded: providers.some((p) => p.configured && p.status !== "operational"),
    providers,
    routing: { order: providerOrder(env), task_routes: String(env.AI_TASK_ROUTES || "") },
  };
}

export async function healthSnapshot(db) {
  if (!db) return { providers: [], checked_at: null };
  try {
    const rows = await db.prepare(
      "SELECT provider, status, model, latency_ms, last_error, checked_at, successes, failures FROM ai_provider_health ORDER BY provider"
    ).all();
    return { providers: rows.results || [], checked_at: Math.floor(Date.now() / 1000) };
  } catch (_) {
    return { providers: [], checked_at: null };
  }
}
