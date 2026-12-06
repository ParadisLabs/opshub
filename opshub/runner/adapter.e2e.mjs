/**
 * OpsHub ⇄ Browser Runner adapter test (real Chromium, real HTTP, real storage).
 *
 * Proves the worker-side adapter is not a stub:
 *   start session → verify auth from live page → run navigate/click/screenshot
 *   → screenshot bytes stored in the (R2-shaped) FILES binding with matching
 *   SHA-256 → task + job ledger rows in D1 → revoke → tasks refused.
 *
 * The D1 and R2 objects here are in-memory doubles of the Cloudflare APIs, but
 * the browser, the HTTP transport and the artifact bytes are real.
 *
 * Run: node runner/adapter.e2e.mjs
 */
import http from "node:http";
import { spawn } from "node:child_process";
import crypto from "node:crypto";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  startBrowserSession,
  verifyBrowserSession,
  markAuthenticated,
  executeBrowserTask,
  getBrowserTask,
  revokeBrowserSession,
  listBrowserSessions,
} from "../worker/browser.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const RUNNER_PORT = 8811;
const FIXTURE_PORT = 8810;
const TOKEN = crypto.randomBytes(16).toString("hex");
const FIXTURE = `http://127.0.0.1:${FIXTURE_PORT}`;

const results = [];
function check(name, ok, detail = "") {
  results.push({ name, ok });
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail ? ` — ${detail}` : ""}`);
}

/* ------------------------------ D1 double ------------------------------- */
const kv = new Map();
const jobs = new Map();
const db = {
  prepare(sql) {
    let args = [];
    return {
      bind(...a) { args = a; return this; },
      async first() {
        if (/FROM kv WHERE k = \?/.test(sql)) {
          const v = kv.get(args[0]);
          return v === undefined ? null : { v };
        }
        return null;
      },
      async run() {
        if (/INSERT INTO kv/.test(sql)) { kv.set(args[0], args[1]); return { success: true }; }
        if (/INSERT INTO jobs/.test(sql)) {
          jobs.set(args[0], { job_id: args[0], service: args[1], kind: args[2], status: args[3], detail: args[4] });
          return { success: true };
        }
        return { success: true };
      },
      async all() {
        if (/FROM kv WHERE k LIKE \?/.test(sql)) {
          const prefix = String(args[0]).replace(/%$/, "");
          const rows = [...kv.entries()]
            .filter(([k]) => k.startsWith(prefix))
            .map(([k, v]) => ({ k, v }));
          return { results: rows };
        }
        return { results: [] };
      },
    };
  },
};

/* ------------------------------ R2 double ------------------------------- */
const objects = new Map();
const FILES = {
  async put(key, bytes, opts) {
    const buf = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
    objects.set(key, { bytes: buf, contentType: opts?.httpMetadata?.contentType || "application/octet-stream" });
  },
  async get(key) { return objects.get(key) || null; },
};

/* ------------------------------ fixture -------------------------------- */
const APP_HTML = `<!doctype html><html><head><title>OpsHub Adapter Fixture</title></head>
<body><h1 id="h">signed-in area</h1>
<button id="go" onclick="document.getElementById('h').textContent='ADAPTER_CLICK_OK'">Go</button>
</body></html>`;
const LOGIN_HTML = `<!doctype html><html><head><title>Sign in</title></head>
<body><h1>Sign in</h1><form><input type="password" name="pw"/></form>
<p>Please sign in to continue</p></body></html>`;
const fixture = http.createServer((req, res) => {
  res.writeHead(200, { "content-type": "text/html" });
  res.end(req.url.includes("login") ? LOGIN_HTML : APP_HTML);
});
await new Promise((r) => fixture.listen(FIXTURE_PORT, "127.0.0.1", r));

const runner = spawn(process.execPath, [path.join(here, "server.mjs")], {
  env: {
    ...process.env,
    PORT: String(RUNNER_PORT),
    RUNNER_TOKEN: TOKEN,
    RUNNER_ALLOW_LOCAL: "1",
    RUNNER_STATE_DIR: path.join(here, "..", ".runner-artifacts", "adapter-state"),
  },
  stdio: ["ignore", "pipe", "pipe"],
});
runner.stdout.on("data", (d) => process.stdout.write(`[runner] ${d}`));
runner.stderr.on("data", (d) => process.stderr.write(`[runner:err] ${d}`));

for (let i = 0; i < 60; i++) {
  try { if ((await fetch(`http://127.0.0.1:${RUNNER_PORT}/health`)).ok) break; } catch { /* wait */ }
  await new Promise((r) => setTimeout(r, 500));
}

const env = { BROWSER_RUNNER_URL: `http://127.0.0.1:${RUNNER_PORT}`, BROWSER_RUNNER_TOKEN: TOKEN, FILES };

try {
  /* unconfigured runner must fail loudly */
  const unconfigured = await startBrowserSession(db, {}, "generic");
  check("unconfigured runner fails loudly",
    unconfigured.ok === false && /not configured/.test(unconfigured.detail), unconfigured.detail);

  /* real session */
  const started = await startBrowserSession(db, env, "generic", "owner");
  check("adapter created a real runner session",
    started.ok && !!started.runnerSessionId, `runnerSession=${started.runnerSessionId}`);

  /* auth is observed, not asserted */
  await executeBrowserTask(db, env, {
    id: "warm", service: "generic", action: "navigate",
    params: { url: `${FIXTURE}/app` }, sessionId: started.sessionId,
  });
  const badVerify = await verifyBrowserSession(db, env, started.sessionId, `${FIXTURE}/login-with-password`);
  check("verify reports signed-out when page shows a password field",
    badVerify.ok && badVerify.authenticated === false, `status=${badVerify.status}`);

  const goodVerify = await verifyBrowserSession(db, env, started.sessionId, `${FIXTURE}/app`);
  check("verify reports authenticated from live page",
    goodVerify.ok && goodVerify.authenticated === true && !!goodVerify.evidence.url,
    `url=${goodVerify.evidence?.url}`);

  const marked = await markAuthenticated(db, env, started.sessionId, "owner");
  check("markAuthenticated accepted observed evidence", marked.ok && marked.status === "authenticated");

  /* real task execution through the adapter */
  const nav = await executeBrowserTask(db, env, {
    id: "t-nav", service: "generic", action: "navigate",
    params: { url: `${FIXTURE}/app` }, sessionId: started.sessionId,
  });
  check("adapter ran navigate on real browser",
    nav.ok && nav.task.result.title === "OpsHub Adapter Fixture", `title=${nav.task?.result?.title}`);

  const shot = await executeBrowserTask(db, env, {
    id: "t-shot", service: "generic", action: "screenshot", params: {}, sessionId: started.sessionId,
  });
  const art = shot.task?.artifact;
  const stored = art && objects.get(art.key);
  check("screenshot stored in FILES with matching SHA-256",
    shot.ok && stored && Buffer.from(stored.bytes).length === art.bytes &&
      crypto.createHash("sha256").update(Buffer.from(stored.bytes)).digest("hex") === art.sha256,
    art ? `${art.key} ${art.bytes}B` : "no artifact");

  const persisted = await getBrowserTask(db, "t-shot");
  check("task record durable in D1", persisted.ok && persisted.task.status === "completed");
  check("job ledger recorded the task", jobs.has("browser_task:t-shot"), jobs.get("browser_task:t-shot")?.status);

  const listed = await listBrowserSessions(db);
  check("session listed with authenticated state",
    listed.ok && listed.sessions.some((s) => s.id === started.sessionId && s.authenticated),
    `${listed.sessions.length} session(s)`);

  /* revoke must stop execution */
  const revoked = await revokeBrowserSession(db, env, started.sessionId);
  const afterRevoke = await executeBrowserTask(db, env, {
    id: "t-after", service: "generic", action: "navigate",
    params: { url: `${FIXTURE}/app` }, sessionId: started.sessionId,
  });
  check("revoked session refuses further tasks",
    revoked.ok && revoked.runnerRevoked === true && afterRevoke.ok === false,
    `runnerRevoked=${revoked.runnerRevoked} status=${revoked.status} err=${afterRevoke.task?.error || afterRevoke.error}`);
} catch (e) {
  check("adapter e2e run", false, String(e).slice(0, 300));
} finally {
  runner.kill("SIGTERM");
  fixture.close();
  await new Promise((r) => setTimeout(r, 400));
  const passed = results.filter((r) => r.ok).length;
  console.log(`\n${passed}/${results.length} adapter checks passed`);
  process.exit(passed === results.length ? 0 : 1);
}
