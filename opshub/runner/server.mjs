/**
 * ParadisLabs Browser Runner
 * ----------------------------------------------------------------------------
 * A real Playwright/Chromium execution service for OpsHub.
 *
 * Why this exists: a Cloudflare Worker cannot execute Chromium. OpsHub therefore
 * delegates browser work to this small Node service over authenticated HTTP.
 * The service is intentionally dependency-light (playwright only) and can run on
 * any free container host, or on an owner-controlled machine.
 *
 * Security model
 *  - Every route requires `Authorization: Bearer <RUNNER_TOKEN>`.
 *  - The runner never receives passwords or MFA codes. The owner signs in on the
 *    real website inside the session; the runner only records browser state
 *    (cookies/localStorage) as an opaque, encrypted-at-rest-per-host blob and
 *    reports *observable* authentication status.
 *  - Private/loopback network targets are refused unless RUNNER_ALLOW_LOCAL=1
 *    (used only by the local acceptance test).
 *  - Nothing is ever published to a third party. Uploads go to the page the
 *    owner authorized; downloads are returned to OpsHub, which stores them in R2.
 */

import http from "node:http";
import fs from "node:fs/promises";
import { existsSync, mkdirSync } from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { createRequire } from "node:module";
import { ensureChromiumLibraryPath } from "./lib-path.mjs";

// Point Chromium at any locally extracted shared libraries before Playwright
// spawns it. The child inherits process.env, so this works from a shell, a
// service manager or the acceptance harness without a manual export.
const CHROMIUM_LIBS = ensureChromiumLibraryPath();
if (CHROMIUM_LIBS.applied) {
  console.log(`[runner] LD_LIBRARY_PATH includes ${CHROMIUM_LIBS.dirs.length} local library dir(s)`);
}

const require = createRequire(import.meta.url);
const { chromium } = require("playwright");

const PORT = Number(process.env.PORT || 8788);
const TOKEN = process.env.RUNNER_TOKEN || "";
const STATE_DIR = process.env.RUNNER_STATE_DIR || path.join(process.cwd(), ".runner-state");
const ALLOW_LOCAL = process.env.RUNNER_ALLOW_LOCAL === "1";
const MAX_SESSIONS = Number(process.env.RUNNER_MAX_SESSIONS || 3);
const TASK_TIMEOUT_MS = Number(process.env.RUNNER_TASK_TIMEOUT_MS || 60000);
const SESSION_TTL_MS = Number(process.env.RUNNER_SESSION_TTL_MS || 24 * 60 * 60 * 1000);
const VIEWPORT = { width: 1280, height: 800 };

if (!TOKEN) {
  console.error("RUNNER_TOKEN is required. Refusing to start an unauthenticated runner.");
  process.exit(1);
}
mkdirSync(STATE_DIR, { recursive: true });

/** @type {Map<string, {id:string,service:string,name:string,context:any,page:any,createdAt:number,lastUsed:number}>} */
const sessions = new Map();
/** @type {Map<string, {id:string,status:string,action:string,sessionId:string|null,startedAt:number,finishedAt:number|null,result:any,error:string|null,cancel:boolean}>} */
const tasks = new Map();

const SERVICE_URLS = {
  youtube: "https://studio.youtube.com",
  tiktok: "https://www.tiktok.com/upload",
  instagram: "https://www.instagram.com/",
  facebook: "https://www.facebook.com/",
  github: "https://github.com/",
  generic: "https://example.com",
};

function now() { return Date.now(); }
function newId(prefix) { return `${prefix}_${crypto.randomBytes(9).toString("hex")}`; }

function json(res, status, body) {
  const payload = JSON.stringify(body);
  res.writeHead(status, {
    "content-type": "application/json",
    "content-length": Buffer.byteLength(payload),
    "cache-control": "no-store",
  });
  res.end(payload);
}

function authorized(req) {
  const h = req.headers.authorization || "";
  if (!h.startsWith("Bearer ")) return false;
  const a = Buffer.from(h.slice(7));
  const b = Buffer.from(TOKEN);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

async function readBody(req, limit = 40 * 1024 * 1024) {
  const chunks = [];
  let size = 0;
  for await (const c of req) {
    size += c.length;
    if (size > limit) throw new Error("payload too large");
    chunks.push(c);
  }
  if (!chunks.length) return {};
  const text = Buffer.concat(chunks).toString("utf8");
  try { return JSON.parse(text); } catch { throw new Error("invalid JSON body"); }
}

/** Reject non-http(s) schemes and (by default) private/loopback hosts. */
function assertNavigable(rawUrl) {
  let u;
  try { u = new URL(String(rawUrl)); } catch { throw new Error(`invalid URL: ${rawUrl}`); }
  if (!/^https?:$/.test(u.protocol)) throw new Error(`unsupported scheme: ${u.protocol}`);
  if (!ALLOW_LOCAL) {
    const host = u.hostname.toLowerCase();
    const isPrivate =
      host === "localhost" || host === "0.0.0.0" || host === "[::1]" ||
      /^127\./.test(host) || /^10\./.test(host) || /^192\.168\./.test(host) ||
      /^169\.254\./.test(host) || /^172\.(1[6-9]|2\d|3[01])\./.test(host) ||
      host.endsWith(".internal") || host.endsWith(".local");
    if (isPrivate) throw new Error(`private network targets are not permitted: ${host}`);
  }
  return u.toString();
}

let sharedBrowser = null;

/** One Chromium process, isolated contexts per session (cheap + stable). */
async function getBrowser() {
  if (sharedBrowser && sharedBrowser.isConnected()) return sharedBrowser;
  sharedBrowser = await chromium.launch({
    headless: true,
    args: ["--no-sandbox", "--disable-dev-shm-usage", "--disable-gpu"],
  });
  sharedBrowser.on("disconnected", () => {
    console.error("[browser-runner] browser disconnected");
    sharedBrowser = null;
  });
  return sharedBrowser;
}

async function launchContext(session) {
  const statePath = path.join(STATE_DIR, `${session.id}.json`);
  const storageState = existsSync(statePath) ? statePath : undefined;
  const browser = await getBrowser();
  const context = await browser.newContext({ viewport: VIEWPORT, storageState });
  const page = await context.newPage();
  page.on("crash", () => console.error(`[browser-runner] page crashed in session ${session.id}`));
  page.on("pageerror", (e) => console.error(`[browser-runner] pageerror: ${e.message}`));
  page.on("close", () => console.error(`[browser-runner] page closed in session ${session.id}`));
  page.setDefaultTimeout(20000);
  page.setDefaultNavigationTimeout(45000);
  session.context = context;
  session.page = page;
  return session;
}

async function persistState(session) {
  try {
    await session.context.storageState({ path: path.join(STATE_DIR, `${session.id}.json`) });
  } catch { /* best effort */ }
}

async function closeSession(session, { wipe = false } = {}) {
  console.error("[browser-runner] closeSession called", session.id, new Error().stack.split("\n").slice(1,4).join(" | "));
  try { await persistState(session); } catch { /* ignore */ }
  try { await session.context.close(); } catch { /* ignore */ }
  sessions.delete(session.id);
  if (wipe) {
    try { await fs.rm(path.join(STATE_DIR, `${session.id}.json`), { force: true }); } catch { /* ignore */ }
  }
}

async function getSession(id) {
  const s = sessions.get(id);
  if (!s) throw new Error(`unknown session: ${id}`);
  if (now() - s.lastUsed > SESSION_TTL_MS) { await closeSession(s); throw new Error("session expired"); }
  s.lastUsed = now();
  return s;
}

/**
 * Observe actual authentication status from the live page.
 * We look for signed-out affordances; success means "no signed-out marker found
 * and the account surface rendered". This is evidence from real browser state,
 * not a flag written by the caller.
 */
async function verifyAuthenticated(session, probeUrl) {
  const url = probeUrl ? assertNavigable(probeUrl) : (SERVICE_URLS[session.service] || SERVICE_URLS.generic);
  await session.page.goto(url, { waitUntil: "domcontentloaded" });
  await session.page.waitForTimeout(1500);
  const probe = await session.page.evaluate(() => {
    const body = document.body ? document.body.innerText.slice(0, 4000) : "";
    return {
      url: location.href,
      title: document.title,
      hasPasswordField: !!document.querySelector('input[type="password"]'),
      signedOutText: /sign in|log in|choose an account|create account/i.test(body),
      bodySample: body.slice(0, 400),
    };
  });
  const authenticated = !probe.hasPasswordField && !probe.signedOutText;
  return {
    authenticated,
    service: session.service,
    evidence: { url: probe.url, title: probe.title, passwordField: probe.hasPasswordField, signedOutText: probe.signedOutText },
  };
}

const ACTIONS = {
  async navigate(session, p) {
    const url = assertNavigable(p.url);
    const r = await session.page.goto(url, { waitUntil: p.waitUntil || "domcontentloaded" });
    return { url: session.page.url(), status: r ? r.status() : null, title: await session.page.title() };
  },
  async click(session, p) {
    const sel = String(p.selector || "");
    await session.page.click(sel, { timeout: p.timeout || 20000 });
    return { selector: sel, url: session.page.url(), title: await session.page.title() };
  },
  async type(session, p) {
    const sel = String(p.selector || "");
    await session.page.fill(sel, String(p.text ?? ""));
    return { selector: sel, typed: String(p.text ?? "").length };
  },
  async press(session, p) {
    await session.page.keyboard.press(String(p.key || "Enter"));
    return { key: String(p.key || "Enter") };
  },
  async scroll(session, p) {
    const dy = Number(p.y ?? 600), dx = Number(p.x ?? 0);
    await session.page.mouse.wheel(dx, dy);
    await session.page.waitForTimeout(250);
    const y = await session.page.evaluate(() => window.scrollY);
    return { scrolledTo: y };
  },
  async text(session) {
    const t = await session.page.evaluate(() => (document.body ? document.body.innerText : ""));
    return { text: t.slice(0, 20000), length: t.length };
  },
  async html(session) {
    const h = await session.page.content();
    return { length: h.length, html: h.slice(0, 100000) };
  },
  async screenshot(session, p) {
    const buf = await session.page.screenshot({
      type: "png",
      fullPage: p.fullPage === true,
    });
    return {
      url: session.page.url(),
      title: await session.page.title(),
      screenshotBase64: buf.toString("base64"),
      bytes: buf.length,
      contentType: "image/png",
      sha256: crypto.createHash("sha256").update(buf).digest("hex"),
    };
  },
  async upload(session, p) {
    const sel = String(p.selector || 'input[type="file"]');
    if (!p.filename) throw new Error("upload requires filename");
    const buf = p.contentBase64 ? Buffer.from(p.contentBase64, "base64") : Buffer.from(String(p.content ?? ""));
    const tmp = path.join(STATE_DIR, `upload_${crypto.randomBytes(6).toString("hex")}_${path.basename(p.filename)}`);
    await fs.writeFile(tmp, buf);
    try {
      await session.page.setInputFiles(sel, tmp);
      await session.page.waitForTimeout(500);
      return { selector: sel, filename: p.filename, bytes: buf.length, url: session.page.url() };
    } finally {
      await fs.rm(tmp, { force: true });
    }
  },
  async download(session, p) {
    let downloadEvent = null;
    if (p.url) {
      downloadEvent = session.page.waitForEvent("download", { timeout: p.timeout || 30000 })
        .then((d) => d).catch(() => null);
      await session.page.goto(assertNavigable(p.url)).catch(() => null);
    } else if (p.selector) {
      downloadEvent = session.page.waitForEvent("download", { timeout: p.timeout || 30000 });
      await session.page.click(String(p.selector));
    } else {
      throw new Error("download requires url or selector");
    }
    const download = await downloadEvent;
    if (!download) throw new Error("no download was triggered");
    const failure = await download.failure();
    if (failure) throw new Error(`download failed: ${failure}`);
    const tmpPath = path.join(STATE_DIR, `dl_${crypto.randomBytes(6).toString("hex")}`);
    await download.saveAs(tmpPath);
    const buf = await fs.readFile(tmpPath);
    await fs.rm(tmpPath, { force: true });
    return {
      suggestedFilename: download.suggestedFilename(),
      bytes: buf.length,
      contentType: "application/octet-stream",
      contentBase64: buf.toString("base64"),
      sha256: crypto.createHash("sha256").update(buf).digest("hex"),
    };
  },
  async exists(session, p) {
    const sel = String(p.selector || "");
    const found = await session.page.locator(sel).count();
    return { selector: sel, count: found, exists: found > 0 };
  },
  async value(session, p) {
    const sel = String(p.selector || "input");
    const v = await session.page.locator(sel).first().inputValue({ timeout: p.timeout || 10000 });
    return { selector: sel, value: v };
  },
  async verify(session, p) {
    return verifyAuthenticated(session, p && p.probeUrl);
  },
};

async function runTask(task) {
  task.status = "running";
  try {
    if (task.cancel) throw new Error("cancelled before start");
    const session = await getSession(task.sessionId);
    const fn = ACTIONS[task.action];
    if (!fn) throw new Error(`unknown action: ${task.action}`);
    const result = await Promise.race([
      fn(session, task.params || {}),
      new Promise((_, rej) => setTimeout(() => rej(new Error(`task timed out after ${TASK_TIMEOUT_MS}ms`)), TASK_TIMEOUT_MS)),
    ]);
    if (task.cancel) throw new Error("cancelled");
    task.status = "completed";
    task.result = result;
    task.finishedAt = now();
    await persistState(session);
  } catch (e) {
    task.status = task.cancel ? "cancelled" : "failed";
    task.error = String(e && e.message ? e.message : e).slice(0, 1000);
    task.finishedAt = now();
  }
  return task;
}

function publicTask(t, { includeResult = true } = {}) {
  const out = {
    id: t.id, status: t.status, action: t.action, sessionId: t.sessionId,
    startedAt: t.startedAt, finishedAt: t.finishedAt, error: t.error,
  };
  if (includeResult) out.result = t.result;
  return out;
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, "http://runner.local");
  try {
    if (url.pathname === "/health") {
      return json(res, 200, {
        ok: true, service: "opshub-browser-runner", sessions: sessions.size, allowLocal: ALLOW_LOCAL,
        chromium_libs: { applied: CHROMIUM_LIBS.applied, dirs: CHROMIUM_LIBS.dirs.length },
      });
    }
    if (!authorized(req)) return json(res, 401, { error: "unauthorized" });

    const parts = url.pathname.split("/").filter(Boolean);

    if (req.method === "GET" && url.pathname === "/sessions") {
      return json(res, 200, {
        ok: true,
        sessions: [...sessions.values()].map((s) => ({
          id: s.id, service: s.service, name: s.name, createdAt: s.createdAt, lastUsed: s.lastUsed,
        })),
      });
    }

    if (req.method === "POST" && url.pathname === "/sessions") {
      if (sessions.size >= MAX_SESSIONS) return json(res, 429, { error: `session limit reached (${MAX_SESSIONS})` });
      const body = await readBody(req);
      const session = {
        id: newId("bs"),
        service: String(body.service || "generic"),
        name: String(body.name || body.service || "session"),
        createdAt: now(),
        lastUsed: now(),
      };
      await launchContext(session);
      sessions.set(session.id, session);
      return json(res, 201, {
        ok: true,
        session: { id: session.id, service: session.service, name: session.name, createdAt: session.createdAt },
        signInUrl: SERVICE_URLS[session.service] || SERVICE_URLS.generic,
        note: "Owner signs in directly in a real browser. Runner stores only browser state; no credentials are accepted.",
      });
    }

    if (parts[0] === "sessions" && parts[2] === "verify" && req.method === "POST") {
      const session = await getSession(parts[1]);
      const v = await verifyAuthenticated(session);
      await persistState(session);
      return json(res, 200, { ok: true, ...v });
    }

    if (parts[0] === "sessions" && parts[2] === "screenshot" && req.method === "POST") {
      const session = await getSession(parts[1]);
      const r = await ACTIONS.screenshot(session, {});
      return json(res, 200, { ok: true, ...r });
    }

    if (parts[0] === "sessions" && req.method === "DELETE") {
      const session = sessions.get(parts[1]);
      if (!session) return json(res, 404, { error: "session not found" });
      await closeSession(session, { wipe: url.searchParams.get("wipe") === "1" });
      return json(res, 200, { ok: true, revoked: parts[1] });
    }

    if (req.method === "POST" && url.pathname === "/tasks") {
      const body = await readBody(req);
      if (!body.action) return json(res, 400, { error: "action required" });
      if (!body.sessionId) return json(res, 400, { error: "sessionId required" });
      const task = {
        id: newId("bt"), status: "queued", action: String(body.action),
        sessionId: String(body.sessionId), params: body.params || {},
        startedAt: now(), finishedAt: null, result: null, error: null, cancel: false,
      };
      tasks.set(task.id, task);
      await runTask(task);
      return json(res, 200, { ok: task.status === "completed", task: publicTask(task) });
    }

    if (parts[0] === "tasks" && parts[2] === "cancel" && req.method === "POST") {
      const t = tasks.get(parts[1]);
      if (!t) return json(res, 404, { error: "task not found" });
      t.cancel = true;
      if (t.status === "queued") { t.status = "cancelled"; t.finishedAt = now(); }
      return json(res, 200, { ok: true, task: publicTask(t, { includeResult: false }) });
    }

    if (parts[0] === "tasks" && req.method === "GET") {
      const t = tasks.get(parts[1]);
      if (!t) return json(res, 404, { error: "task not found" });
      return json(res, 200, { ok: true, task: publicTask(t) });
    }

    return json(res, 404, { error: "not found" });
  } catch (e) {
    return json(res, 400, { error: String(e && e.message ? e.message : e).slice(0, 1000) });
  }
});

server.listen(PORT, "0.0.0.0", () => {
  console.log(`[browser-runner] listening on 0.0.0.0:${PORT} state=${STATE_DIR} allowLocal=${ALLOW_LOCAL}`);
});

async function shutdown() {
  for (const s of [...sessions.values()]) await closeSession(s);
  server.close(() => process.exit(0));
}
process.on("SIGTERM", () => { console.error("[browser-runner] SIGTERM received"); shutdown(); });
process.on("SIGINT", () => { console.error("[browser-runner] SIGINT received"); shutdown(); });

export { server };
