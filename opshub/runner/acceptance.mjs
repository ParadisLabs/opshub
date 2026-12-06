/**
 * Real browser acceptance test for the OpsHub Browser Runner.
 *
 * This is NOT a mocked Playwright test. It starts:
 *   1. a local test website (fixture server), and
 *   2. the real browser runner (Chromium via Playwright),
 * then drives an actual browser through: navigate → click → type → scroll →
 * screenshot → file upload → file download → auth probe → revoke.
 *
 * Run: node runner/acceptance.mjs
 * Requires: RUNNER_ALLOW_LOCAL=1 is set by this script for the fixture host.
 */
import http from "node:http";
import { spawn } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const ARTIFACTS = path.join(here, "..", ".runner-artifacts");
await fs.mkdir(ARTIFACTS, { recursive: true });

const RUNNER_PORT = 8799;
const FIXTURE_PORT = 8798;
const TOKEN = crypto.randomBytes(16).toString("hex");
const FIXTURE = `http://127.0.0.1:${FIXTURE_PORT}`;

const results = [];
function record(name, ok, detail = "") {
  results.push({ name, ok, detail });
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail ? ` — ${detail}` : ""}`);
}

/* ------------------------------ fixture site ------------------------------ */
const fixture = http.createServer((req, res) => {
  const url = new URL(req.url, FIXTURE);
  if (url.pathname === "/") {
    res.writeHead(200, { "content-type": "text/html" });
    return res.end(`<!doctype html><html><head><title>OpsHub Browser Fixture</title></head>
<body>
  <h1 id="h">fixture ready</h1>
  <button id="btn" onclick="document.getElementById('h').textContent='clicked-ok';document.getElementById('out').textContent='BUTTON_PRESSED'">Click me</button>
  <input id="name" placeholder="name" />
  <input id="file" type="file" />
  <a id="dl" href="/download">Download artifact</a>
  <pre id="out"></pre>
  <div style="height:2000px">scroll area</div>
  <div id="bottom">BOTTOM_REACHED</div>
</body></html>`);
  }
  if (url.pathname === "/download") {
    const body = "PARADISLABS-BROWSER-ARTIFACT\n" + "x".repeat(64);
    res.writeHead(200, {
      "content-type": "application/octet-stream",
      "content-disposition": 'attachment; filename="paradislabs-artifact.txt"',
    });
    return res.end(body);
  }
  if (url.pathname === "/login") {
    res.writeHead(200, { "content-type": "text/html" });
    return res.end(`<!doctype html><html><head><title>Sign in</title></head>
<body><h1>Sign in</h1><form><input type="password" name="pw"/></form>
<p>Please sign in to continue</p></body></html>`);
  }
  res.writeHead(404); res.end("nope");
});

await new Promise((r) => fixture.listen(FIXTURE_PORT, "127.0.0.1", r));
console.log(`[acceptance] fixture site on ${FIXTURE}`);

/* ------------------------------ start runner ------------------------------ */
const runner = spawn(process.execPath, [path.join(here, "server.mjs")], {
  env: {
    ...process.env,
    PORT: String(RUNNER_PORT),
    RUNNER_TOKEN: TOKEN,
    RUNNER_ALLOW_LOCAL: "1",
    RUNNER_STATE_DIR: path.join(ARTIFACTS, "state"),
    RUNNER_TASK_TIMEOUT_MS: "45000",
  },
  stdio: ["ignore", "pipe", "pipe"],
});
runner.stdout.on("data", (d) => process.stdout.write(`[runner] ${d}`));
runner.stderr.on("data", (d) => process.stderr.write(`[runner:err] ${d}`));

async function waitHealthy() {
  for (let i = 0; i < 60; i++) {
    try {
      const r = await fetch(`http://127.0.0.1:${RUNNER_PORT}/health`);
      if (r.ok) return true;
    } catch { /* not up yet */ }
    await new Promise((r) => setTimeout(r, 500));
  }
  return false;
}
if (!(await waitHealthy())) {
  console.error("[acceptance] runner failed to start");
  runner.kill("SIGKILL"); fixture.close(); process.exit(1);
}

async function api(method, p, body) {
  const r = await fetch(`http://127.0.0.1:${RUNNER_PORT}${p}`, {
    method,
    headers: { authorization: `Bearer ${TOKEN}`, "content-type": "application/json" },
    body: body ? JSON.stringify(body) : undefined,
  });
  const j = await r.json().catch(() => ({}));
  return { status: r.status, body: j };
}

try {
  /* 1. unauthenticated requests are rejected */
  const anon = await fetch(`http://127.0.0.1:${RUNNER_PORT}/sessions`);
  record("runner rejects unauthenticated request", anon.status === 401, `status=${anon.status}`);

  /* 2. create a real browser session */
  const created = await api("POST", "/sessions", { service: "generic", name: "acceptance" });
  /* NOTE: one real Chromium, one isolated context per session. */
  const sessionId = created.body?.session?.id;
  record("created real browser session", created.status === 201 && !!sessionId, `session=${sessionId}`);

  const task = async (action, params = {}, sid = sessionId) => {
    const r = await api("POST", "/tasks", { action, params, sessionId: sid });
    return r.body;
  };

  /* 3. navigate */
  const nav = await task("navigate", { url: `${FIXTURE}/` });
  record("navigate to page in real browser", nav.ok && nav.task?.result?.title === "OpsHub Browser Fixture",
    `title=${nav.task?.result?.title}`);

  /* 4. click + verify DOM actually changed */
  await task("click", { selector: "#btn" });
  const afterClick = await task("exists", { selector: "#out" });
  const outText = await task("text", {});
  record("click changed live page state",
    outText.ok && String(outText.task?.result?.text || "").includes("BUTTON_PRESSED"),
    "found BUTTON_PRESSED in body text");

  /* 5. type into a field and read the value back out of the live DOM */
  await task("type", { selector: "#name", text: "ParadisLabs" });
  const typed = await task("value", { selector: "#name" });
  record("typed text into input",
    typed.ok && typed.task?.result?.value === "ParadisLabs",
    `value=${JSON.stringify(typed.task?.result?.value)}`);

  /* 6. scroll */
  const scrolled = await task("scroll", { y: 900 });
  record("scrolled page", scrolled.ok && scrolled.task?.result?.scrolledTo > 0,
    `scrollY=${scrolled.task?.result?.scrolledTo}`);

  /* 7. screenshot at the top of the page → save to disk (R2 stand-in) */
  await task("scroll", { y: -2000 });
  const shot = await task("screenshot", {});
  let shotOk = false, shotDetail = "";
  if (shot.ok && shot.task?.result?.screenshotBase64) {
    const buf = Buffer.from(shot.task.result.screenshotBase64, "base64");
    const sha = crypto.createHash("sha256").update(buf).digest("hex");
    await fs.writeFile(path.join(ARTIFACTS, "screenshot.png"), buf);
    shotOk = buf.length > 1000 && sha === shot.task.result.sha256;
    shotDetail = `${buf.length} bytes, sha256 match=${sha === shot.task.result.sha256}`;
  }
  record("captured screenshot artifact", shotOk, shotDetail);

  /* 8. upload a harmless test file into the page's file input */
  const uploadBody = "harmless test upload\n";
  const up = await task("upload", {
    selector: "#file",
    filename: "harmless.txt",
    contentBase64: Buffer.from(uploadBody).toString("base64"),
  });
  record("uploaded a test file to page", up.ok && up.task?.result?.bytes === Buffer.byteLength(uploadBody),
    `bytes=${up.task?.result?.bytes}`);

  /* 9. download an artifact from the page and save it */
  const dl = await task("download", { url: `${FIXTURE}/download` });
  let dlOk = false, dlDetail = "";
  if (dl.ok && dl.task?.result?.contentBase64) {
    const buf = Buffer.from(dl.task.result.contentBase64, "base64");
    const sha = crypto.createHash("sha256").update(buf).digest("hex");
    await fs.writeFile(path.join(ARTIFACTS, "downloaded-artifact.txt"), buf);
    dlOk = buf.length > 0 && sha === dl.task.result.sha256 &&
      String(dl.task.result.suggestedFilename).includes("paradislabs-artifact");
    dlDetail = `${buf.length} bytes, file=${dl.task.result.suggestedFilename}`;
  }
  record("downloaded artifact from page", dlOk, dlDetail);

  /* 10. authentication probe reflects real signed-out page state */
  const verify = await api("POST", "/tasks", {
    action: "verify",
    params: { probeUrl: `${FIXTURE}/login` },
    sessionId,
  });
  record("auth probe detects signed-out state from real page",
    verify.body?.ok === true && verify.body?.task?.result?.authenticated === false &&
      verify.body?.task?.result?.evidence?.passwordField === true,
    `url=${verify.body?.task?.result?.evidence?.url} passwordField=${verify.body?.task?.result?.evidence?.passwordField}`);

  /* 11. revoke session, then prove it cannot execute */
  const revoked = await api("DELETE", `/sessions/${sessionId}?wipe=1`);
  const afterRevoke = await task("navigate", { url: `${FIXTURE}/` });
  record("revoked session cannot execute tasks",
    revoked.status === 200 && afterRevoke.ok === false && /unknown session|expired/.test(String(afterRevoke.task?.error)),
    `error=${afterRevoke.task?.error}`);

  /* 12. unsafe URL scheme is refused */
  const s2 = await api("POST", "/sessions", { service: "generic", name: "safety" });
  const badScheme = await task("navigate", { url: "file:///etc/passwd" }, s2.body.session.id);
  record("runner refuses non-http scheme", badScheme.ok === false && /scheme/.test(String(badScheme.task?.error)),
    `error=${badScheme.task?.error}`);
  await api("DELETE", `/sessions/${s2.body.session.id}?wipe=1`);
} catch (e) {
  record("acceptance run", false, String(e).slice(0, 300));
} finally {
  runner.kill("SIGTERM");
  fixture.close();
  await new Promise((r) => setTimeout(r, 500));
  const passed = results.filter((r) => r.ok).length;
  console.log(`\n${passed}/${results.length} acceptance checks passed`);
  console.log(`artifacts: ${ARTIFACTS}`);
  process.exit(passed === results.length ? 0 : 1);
}
