/**
 * OpsHub Browser Execution Adapter
 * ============================================================================
 * OpsHub runs on Cloudflare Workers, which cannot execute Chromium. Browser work
 * is therefore delegated to the ParadisLabs Browser Runner (`runner/server.mjs`):
 * a small Node service that drives a real Chromium via Playwright.
 *
 * This module is the *client* half. It never pretends to have executed anything:
 * if `BROWSER_RUNNER_URL` / `BROWSER_RUNNER_TOKEN` are not configured, or the
 * runner refuses a request, the caller gets an explicit error — never a fake
 * success.
 *
 * Security rules (mandate Phase C)
 *  - The runner is the only component that touches a browser.
 *  - Passwords and MFA codes are never accepted by any function here.
 *  - Authentication is only recorded after the runner observes signed-in state
 *    on the real page. A bare status flag is refused.
 *  - Sessions are isolated, expire, and can be revoked (runner context closed
 *    and stored browser state wiped).
 *  - Screenshots and downloads are stored in R2 (FILES) with SHA-256 checks.
 */

const SESSION_PREFIX = "browser_session:";
const TASK_PREFIX = "browser_task:";
const SESSION_TTL_SECONDS = 24 * 60 * 60;

/* ------------------------------- helpers -------------------------------- */

function now() {
  return Math.floor(Date.now() / 1000);
}

async function kvGet(db, k) {
  const row = await db.prepare("SELECT v FROM kv WHERE k = ?").bind(k).first();
  return row ? row.v : null;
}

async function kvSet(db, k, v) {
  await db
    .prepare("INSERT INTO kv(k,v) VALUES(?,?) ON CONFLICT(k) DO UPDATE SET v=excluded.v")
    .bind(k, typeof v === "string" ? v : JSON.stringify(v))
    .run();
}

async function jget(db, key) {
  const raw = await kvGet(db, key);
  return raw ? JSON.parse(raw) : null;
}

async function jset(db, key, value) {
  await kvSet(db, key, JSON.stringify(value));
  return value;
}

/** Resolve runner configuration; returns a plain error when unavailable. */
function runnerConfig(env) {
  const base = String((env && env.BROWSER_RUNNER_URL) || "").trim().replace(/\/+$/, "");
  const token = String((env && env.BROWSER_RUNNER_TOKEN) || "");
  if (!base || !token) {
    return {
      ok: false,
      error:
        "browser runner not configured: set BROWSER_RUNNER_URL and BROWSER_RUNNER_TOKEN (deploy runner/server.mjs and point them at it)",
    };
  }
  return { ok: true, base, token };
}

async function runnerFetch(cfg, method, path, body, timeoutMs = 90000) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(`${cfg.base}${path}`, {
      method,
      headers: {
        authorization: `Bearer ${cfg.token}`,
        "content-type": "application/json",
      },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: controller.signal,
    });
    const text = await res.text();
    let json;
    try {
      json = text ? JSON.parse(text) : {};
    } catch (e) {
      json = { error: `non-JSON runner response (${res.status})` };
    }
    return { status: res.status, ok: res.ok, body: json };
  } catch (e) {
    return { status: 0, ok: false, body: { error: `runner unreachable: ${String(e).slice(0, 200)}` } };
  } finally {
    clearTimeout(timer);
  }
}

function serviceInstructions(service) {
  const map = {
    youtube: { title: "Sign in to YouTube", url: "https://studio.youtube.com" },
    tiktok: { title: "Sign in to TikTok", url: "https://www.tiktok.com/upload" },
    instagram: { title: "Sign in to Instagram", url: "https://www.instagram.com/" },
    facebook: { title: "Sign in to Facebook", url: "https://www.facebook.com/" },
    github: { title: "Sign in to GitHub", url: "https://github.com/" },
  };
  const base = map[service] || { title: `Sign in to ${service}`, url: `https://${service}.com` };
  return {
    ...base,
    steps: [
      "The runner opens a real Chromium session for this service.",
      "Sign in on the real website — OpsHub never receives your password or MFA code.",
      "Complete any MFA yourself.",
      `Then verify: POST /browser/verify { session_id } — OpsHub asks the runner what the live page shows.`,
    ],
    note: "Authentication is recorded only from observed browser state, never from a caller-supplied flag.",
    signInUrl: base.url,
  };
}

/* ------------------------------ sessions -------------------------------- */

/**
 * Start a browser session. Creates a real runner session immediately; the owner
 * then signs in on the actual website.
 */
export async function startBrowserSession(db, env, service, owner = "operator") {
  const cfg = runnerConfig(env);
  if (!cfg.ok) return { ok: false, status: "runner_unconfigured", detail: cfg.error };

  const created = await runnerFetch(cfg, "POST", "/sessions", {
    service: String(service),
    name: `${service}:${owner}`,
  });
  if (!created.ok || !created.body || !created.body.session) {
    return {
      ok: false,
      status: "runner_error",
      detail: created.body?.error || `runner returned ${created.status}`,
    };
  }

  const session = {
    id: `${service}:${Date.now()}:${Math.random().toString(36).slice(2, 8)}`,
    service: String(service),
    owner,
    runnerSessionId: created.body.session.id,
    status: "awaiting_owner_signin",
    authenticated: false,
    created_at: now(),
    expires_at: now() + SESSION_TTL_SECONDS,
    evidence: null,
    last_error: null,
  };
  await jset(db, `${SESSION_PREFIX}${session.id}`, session);

  return {
    ok: true,
    sessionId: session.id,
    runnerSessionId: session.runnerSessionId,
    status: session.status,
    instructions: serviceInstructions(service),
    expiresAt: new Date(session.expires_at * 1000).toISOString(),
  };
}

export async function probeBrowserSession(db, env, sessionId) {
  const session = await jget(db, `${SESSION_PREFIX}${sessionId}`);
  if (!session) return { ok: false, status: "not_found", detail: "browser session not found" };

  if (session.expires_at && now() > session.expires_at) {
    session.status = "expired";
    await jset(db, `${SESSION_PREFIX}${sessionId}`, session);
    return { ok: false, status: "expired", detail: "browser session expired", session: redact(session) };
  }

  const cfg = runnerConfig(env);
  if (cfg.ok && session.runnerSessionId) {
    const live = await runnerFetch(cfg, "GET", `/tasks?sessionId=${encodeURIComponent(session.runnerSessionId)}`, undefined, 10000);
    if (live.status === 404) {
      session.status = "revoked";
      session.last_error = "runner no longer holds this session";
      await jset(db, `${SESSION_PREFIX}${sessionId}`, session);
    }
  }
  return { ok: true, status: session.status, authenticated: session.authenticated, session: redact(session) };
}

/**
 * Ask the live browser whether the owner is actually signed in, and record only
 * what the page shows. `probeUrl` may point at the service's account page.
 */
export async function verifyBrowserSession(db, env, sessionId, probeUrl) {
  const session = await jget(db, `${SESSION_PREFIX}${sessionId}`);
  if (!session) return { ok: false, status: "not_found", detail: "browser session not found" };

  const cfg = runnerConfig(env);
  if (!cfg.ok) return { ok: false, status: "runner_unconfigured", detail: cfg.error };

  const res = probeUrl
    ? await runnerFetch(cfg, "POST", "/tasks", {
        action: "verify",
        params: { probeUrl },
        sessionId: session.runnerSessionId,
      })
    : await runnerFetch(cfg, "POST", `/sessions/${encodeURIComponent(session.runnerSessionId)}/verify`);

  if (!res.ok) {
    session.status = "verify_failed";
    session.last_error = res.body?.error || `runner returned ${res.status}`;
    await jset(db, `${SESSION_PREFIX}${sessionId}`, session);
    return { ok: false, status: "verify_failed", detail: session.last_error };
  }

  const result = (res.body && (res.body.task && res.body.task.result)) || res.body.result || res.body || {};
  const authenticated = result.authenticated === true;
  session.status = authenticated ? "authenticated" : "signed_out";
  session.authenticated = authenticated;
  session.evidence = {
    url: result.evidence?.url || null,
    title: result.evidence?.title || null,
    passwordField: result.evidence?.passwordField ?? null,
    signedOutText: result.evidence?.signedOutText ?? null,
    observed_at: now(),
  };
  session.last_error = null;
  await jset(db, `${SESSION_PREFIX}${sessionId}`, session);

  await logJob(db, `browser_verify:${sessionId}`, session.service, "browser_connection",
    authenticated ? "completed" : "blocked",
    authenticated ? `authenticated as ${session.owner}` : "owner not signed in");

  return { ok: true, status: session.status, authenticated, evidence: session.evidence };
}

/**
 * Record authentication ONLY if the runner observed it. Callers cannot assert
 * authentication by passing a flag.
 */
export async function markAuthenticated(db, env, sessionId, ownerIdentifier = "operator") {
  const verified = await verifyBrowserSession(db, env, sessionId);
  if (!verified.ok) return verified;
  if (!verified.authenticated) {
    return {
      ok: false,
      status: "signed_out",
      detail: "runner did not observe a signed-in session; sign in on the real site first",
      evidence: verified.evidence,
    };
  }
  const session = await jget(db, `${SESSION_PREFIX}${sessionId}`);
  session.owner = ownerIdentifier;
  await jset(db, `${SESSION_PREFIX}${sessionId}`, session);
  return { ok: true, status: "authenticated", owner: ownerIdentifier, evidence: verified.evidence };
}

export async function markFailed(db, sessionId, detail) {
  const session = await jget(db, `${SESSION_PREFIX}${sessionId}`);
  if (!session) return { ok: false, detail: "browser session not found" };
  session.status = "failed";
  session.last_error = String(detail || "sign-in failed").slice(0, 300);
  session.updated_at = now();
  await jset(db, `${SESSION_PREFIX}${sessionId}`, session);
  return { ok: true, status: "failed", detail: session.last_error };
}

export async function revokeBrowserSession(db, env, sessionId) {
  const session = await jget(db, `${SESSION_PREFIX}${sessionId}`);
  if (!session) return { ok: false, detail: "browser session not found" };

  const cfg = runnerConfig(env);
  let runnerRevoked = false;
  if (cfg.ok && session.runnerSessionId) {
    const res = await runnerFetch(cfg, "DELETE", `/sessions/${encodeURIComponent(session.runnerSessionId)}?wipe=1`);
    runnerRevoked = res.ok;
  }
  session.status = "revoked";
  session.authenticated = false;
  session.updated_at = now();
  await jset(db, `${SESSION_PREFIX}${sessionId}`, session);
  return { ok: true, status: "revoked", runnerRevoked, session: redact(session) };
}

export async function listBrowserSessions(db) {
  // D1 has no prefix scan through kvGet; use a direct LIKE query.
  const rows = await db
    .prepare("SELECT k, v FROM kv WHERE k LIKE ? ORDER BY k DESC LIMIT 100")
    .bind(`${SESSION_PREFIX}%`)
    .all();
  const sessions = (rows.results || []).map((r) => {
    try {
      return redact(JSON.parse(r.v));
    } catch (e) {
      return { id: r.k.replace(SESSION_PREFIX, ""), status: "corrupt" };
    }
  });
  return { ok: true, sessions };
}

function redact(session) {
  if (!session) return null;
  // Never leak browser state; only status + metadata leaves this module.
  return {
    id: session.id,
    service: session.service,
    owner: session.owner,
    status: session.status,
    authenticated: !!session.authenticated,
    created_at: session.created_at,
    expires_at: session.expires_at,
    evidence: session.evidence || null,
    last_error: session.last_error || null,
  };
}

/* -------------------------------- tasks --------------------------------- */

async function ensureRunnerSession(db, env, cfg, session) {
  if (session.runnerSessionId) {
    const check = await runnerFetch(cfg, "GET", "/sessions", undefined, 10000);
    const alive = (check.body?.sessions || []).some((s) => s.id === session.runnerSessionId);
    if (alive) return session;
  }
  const created = await runnerFetch(cfg, "POST", "/sessions", {
    service: session.service,
    name: `${session.service}:${session.owner}`,
  });
  if (!created.ok || !created.body?.session) {
    throw new Error(created.body?.error || "runner refused to create a session");
  }
  session.runnerSessionId = created.body.session.id;
  await jset(db, `${SESSION_PREFIX}${session.id}`, session);
  return session;
}

function bytesFromBase64(b64) {
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

async function sha256Hex(bytes) {
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

async function storeArtifact(env, taskId, name, bytes, contentType) {
  if (!env || !env.FILES) return { stored: false, reason: "FILES binding not configured" };
  const key = `browser/${taskId}/${name}`;
  await env.FILES.put(key, bytes, { httpMetadata: { contentType } });
  return { stored: true, key, bytes: bytes.length, sha256: await sha256Hex(bytes), contentType };
}

/**
 * Execute a browser task on a real browser through the runner.
 *
 * @param {object} db
 * @param {object} env
 * @param {{id:string, service:string, action:string, params?:object, sessionId?:string}} task
 */
/** Read-only actions that are safe before the owner signs in. */
const PREAUTH_ACTIONS = new Set(["navigate", "text", "html", "screenshot", "exists", "value", "verify", "scroll"]);

export async function executeBrowserTask(db, env, task) {
  const id = String(task.id || "").trim();
  const action = String(task.action || "").trim();
  const service = String(task.service || "generic").trim();
  if (!id || !action) return { ok: false, error: "task id and action are required" };

  const cfg = runnerConfig(env);
  const record = {
    id,
    service,
    action,
    status: "running",
    session_id: task.sessionId || null,
    params: sanitizeParams(task.params || {}),
    created_at: now(),
    updated_at: now(),
    error: null,
    result: null,
    artifact: null,
  };
  await jset(db, `${TASK_PREFIX}${id}`, record);

  if (!cfg.ok) {
    record.status = "failed";
    record.error = cfg.error;
    record.updated_at = now();
    await jset(db, `${TASK_PREFIX}${id}`, record);
    return { ok: false, task: record };
  }

  try {
    // Resolve an authenticated session for this service.
    let session;
    if (record.session_id) {
      session = await jget(db, `${SESSION_PREFIX}${record.session_id}`);
      if (!session) throw new Error(`unknown browser session: ${record.session_id}`);
      if (["revoked", "expired", "failed"].includes(session.status)) {
        throw new Error(`browser session is ${session.status}; start a new session`);
      }
      if (!session.authenticated && !PREAUTH_ACTIONS.has(action)) {
        throw new Error(`browser session is not authenticated (status: ${session.status}); action "${action}" requires sign-in`);
      }
    } else {
      const listed = await listBrowserSessions(db);
      session = null;
      for (const s of listed.sessions) {
        if (s.authenticated && s.service === service) {
          session = await jget(db, `${SESSION_PREFIX}${s.id}`);
          break;
        }
      }
      if (!session) throw new Error(`no authenticated browser session for "${service}" — start one and sign in first`);
    }

    await ensureRunnerSession(db, env, cfg, session);

    const run = await runnerFetch(cfg, "POST", "/tasks", {
      action,
      params: task.params || {},
      sessionId: session.runnerSessionId,
    });
    const runnerTask = run.body?.task || {};
    if (!run.ok || runnerTask.status !== "completed") {
      throw new Error(runnerTask.error || run.body?.error || `runner returned ${run.status}`);
    }

    const result = { ...(runnerTask.result || {}) };
    delete result.screenshotBase64;
    delete result.contentBase64;

    record.status = "completed";
    record.result = result;
    record.updated_at = now();

    // Persist permitted artifacts to R2.
    const raw = runnerTask.result || {};
    if (raw.screenshotBase64) {
      const bytes = bytesFromBase64(raw.screenshotBase64);
      record.artifact = await storeArtifact(env, id, `screenshot-${Date.now()}.png`, bytes, "image/png");
    } else if (raw.contentBase64) {
      const bytes = bytesFromBase64(raw.contentBase64);
      const name = raw.suggestedFilename || `download-${Date.now()}.bin`;
      record.artifact = await storeArtifact(env, id, name, bytes, raw.contentType || "application/octet-stream");
    }

    await jset(db, `${TASK_PREFIX}${id}`, record);
    await logJob(db, `browser_task:${id}`, service, "browser_task", "completed",
      `${action}${record.artifact?.stored ? ` → ${record.artifact.key}` : ""}`);
    return { ok: true, task: record };
  } catch (e) {
    record.status = "failed";
    record.error = String(e && e.message ? e.message : e).slice(0, 500);
    record.updated_at = now();
    await jset(db, `${TASK_PREFIX}${id}`, record);
    await logJob(db, `browser_task:${id}`, service, "browser_task", "failed", `${action}: ${record.error}`);
    return { ok: false, task: record };
  }
}

export async function getBrowserTask(db, taskId) {
  const task = await jget(db, `${TASK_PREFIX}${taskId}`);
  if (!task) return { ok: false, error: "task not found" };
  return { ok: true, task };
}

export async function cancelBrowserTask(db, env, taskId) {
  const task = await jget(db, `${TASK_PREFIX}${taskId}`);
  if (!task) return { ok: false, error: "task not found" };
  const cfg = runnerConfig(env);
  let runnerCancelled = false;
  if (cfg.ok) {
    const res = await runnerFetch(cfg, "POST", `/tasks/${encodeURIComponent(taskId)}/cancel`, {});
    runnerCancelled = res.ok;
  }
  if (task.status === "running" || task.status === "queued") {
    task.status = "cancelled";
    task.updated_at = now();
    await jset(db, `${TASK_PREFIX}${taskId}`, task);
  }
  return { ok: true, task, runnerCancelled };
}

function sanitizeParams(params) {
  const out = { ...params };
  // Never persist uploaded bytes or credentials in D1.
  if (out.contentBase64) out.contentBase64 = `<redacted ${String(out.contentBase64).length} b64 chars>`;
  delete out.password;
  delete out.otp;
  delete out.mfa;
  return out;
}

async function logJob(db, jobId, service, kind, status, detail) {
  try {
    const t = now();
    await db
      .prepare(
        "INSERT INTO jobs (job_id, service, kind, status, detail, created_at, updated_at) VALUES (?,?,?,?,?,?,?) ON CONFLICT(job_id) DO UPDATE SET status=excluded.status, detail=excluded.detail, updated_at=excluded.updated_at"
      )
      .bind(jobId, service, kind, status, String(detail || "").slice(0, 300), t, t)
      .run();
  } catch (e) {
    /* job ledger is best-effort */
  }
}
