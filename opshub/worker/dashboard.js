/**
 * OpsHub dashboard — operator control surface.
 *
 * Security decisions:
 *  - the page shell contains no secrets and needs no server-side data
 *  - reads use the public sanitized snapshot; richer detail needs the agent
 *    secret, which the operator types and which is kept in sessionStorage only
 *    (never localStorage, never the URL, never a cookie)
 *  - the secret travels only in the x-ops-secret request header
 *  - every rendered value goes through textContent, never innerHTML
 *  - third-party code is limited to TradingView's official widget script,
 *    loaded only on the Trading view
 *
 * Resilience decisions:
 *  - the clock renders client-side and never waits for the API
 *  - the last successful snapshot is cached, so a failed refresh shows honest
 *    stale data with a banner instead of an empty page
 *  - a write that returns 401 locks the controls and explains why
 */

export function dashboardHtml(version = "4.0.0") {
  // Client code uses string concatenation only: no template literals, so no
  // server-side interpolation happens inside this page.
  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<meta name="color-scheme" content="dark">
<title>OpsHub Control</title>
<style>
  :root {
    --bg: #0b1016; --panel: #131b24; --panel2: #0f1720; --line: #223140;
    --text: #e6edf3; --muted: #8fa3b8; --accent: #3fb6a8; --warn: #e3b341;
    --bad: #f06b6b; --ok: #4cc38a; --idle: #7d8fa3;
  }
  * { box-sizing: border-box; }
  [hidden] { display: none !important; }
  html { -webkit-text-size-adjust: 100%; }
  body { margin: 0; background: var(--bg); color: var(--text);
    font: 14px/1.5 ui-sans-serif, system-ui, -apple-system, "Segoe UI", Roboto, sans-serif; }
  a { color: var(--accent); }
  header { position: sticky; top: 0; z-index: 20; background: rgba(11,16,22,.96);
    border-bottom: 1px solid var(--line); backdrop-filter: blur(6px); }
  .hrow { display: flex; align-items: center; gap: 10px; padding: 12px 18px; flex-wrap: wrap; }
  h1 { font-size: 16px; margin: 0; letter-spacing: .2px; white-space: nowrap; }
  .ver { color: var(--muted); font-size: 12px; }
  .spacer { flex: 1 1 auto; }
  button, .btn { background: var(--panel2); color: var(--text); border: 1px solid var(--line);
    border-radius: 9px; padding: 8px 13px; font-size: 13px; cursor: pointer; min-height: 38px;
    text-decoration: none; display: inline-flex; align-items: center; gap: 6px; }
  button:hover, .btn:hover { border-color: var(--accent); }
  button:disabled { opacity: .45; cursor: not-allowed; }
  button.primary { border-color: var(--accent); color: var(--accent); }
  button.danger { border-color: var(--bad); color: var(--bad); }
  button.small { min-height: 32px; padding: 5px 10px; font-size: 12px; }
  nav { display: flex; gap: 6px; padding: 0 14px 10px; overflow-x: auto; scrollbar-width: thin;
    scroll-snap-type: x proximity; overscroll-behavior-x: contain; }
  nav button { border-radius: 999px; white-space: nowrap; min-height: 34px; padding: 6px 14px;
    scroll-snap-align: start; flex: 0 0 auto; }
  nav button[aria-current="page"] { border-color: var(--accent); color: var(--accent); background: rgba(63,182,168,.08); }
  main { padding: 18px 18px 70px; max-width: 1320px; margin: 0 auto; }
  .grid { display: grid; gap: 14px; }
  .studios { grid-template-columns: repeat(auto-fit, minmax(260px, 1fr)); }
  .card { background: var(--panel); border: 1px solid var(--line); border-radius: 12px; padding: 15px; }
  .card h2 { font-size: 12px; text-transform: uppercase; letter-spacing: .08em;
    color: var(--muted); margin: 0 0 12px; }
  .card h3 { font-size: 15px; margin: 0 0 4px; }
  .stack { display: flex; flex-direction: column; gap: 10px; }
  .row { display: flex; gap: 10px; align-items: center; flex-wrap: wrap; }
  .pill { display: inline-block; padding: 2px 9px; border-radius: 999px; font-size: 12px;
    border: 1px solid var(--line); color: var(--muted); white-space: nowrap; }
  .pill.running, .pill.running-stage, .pill.dispatched, .pill.accepted, .pill.connected,
  .pill.approved, .pill.complete { color: var(--ok); border-color: var(--ok); }
  .pill.awaiting_approval, .pill.quality_review, .pill.unverified, .pill.stale,
  .pill.optional { color: var(--warn); border-color: var(--warn); }
  .pill.failed, .pill.blocked, .pill.error, .pill.cancelled, .pill.api_key_required { color: var(--bad); border-color: var(--bad); }
  .pill.needs_login { color: var(--warn); border-color: var(--warn); }
  .pill.unavailable, .pill.idle { color: var(--idle); border-color: var(--line); }
  .bar { height: 6px; background: #0a1219; border-radius: 999px; overflow: hidden; margin: 10px 0 6px; }
  .bar > i { display: block; height: 100%; background: var(--accent); width: 0%; transition: width .4s; }
  .meta { color: var(--muted); font-size: 12px; display: flex; justify-content: space-between; gap: 8px; flex-wrap: wrap; }
  .mono { font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-size: 12px; }
  .muted { color: var(--muted); }
  .ok { color: var(--ok); } .bad { color: var(--bad); } .warn { color: var(--warn); }
  .note { color: var(--muted); font-size: 12px; margin: 10px 0 0; }
  .banner { border: 1px solid var(--warn); color: var(--warn); background: rgba(227,179,65,.07);
    border-radius: 10px; padding: 10px 14px; margin-bottom: 14px; font-size: 13px; }
  .banner.bad { border-color: var(--bad); color: var(--bad); background: rgba(240,107,107,.07); }
  .stats { display: grid; gap: 10px; grid-template-columns: repeat(auto-fit, minmax(140px, 1fr)); }
  .stat { background: var(--panel2); border: 1px solid var(--line); border-radius: 10px; padding: 12px; }
  .stat b { display: block; font-size: 22px; line-height: 1.2; }
  .stat b.bad { color: var(--bad); }
  .stat.bad { border-color: var(--bad); }
  .stat span { color: var(--muted); font-size: 12px; }
  .job { border: 1px solid var(--line); border-radius: 10px; padding: 12px; background: var(--panel2); }
  .job + .job { margin-top: 10px; }
  .job .actions { display: flex; gap: 8px; flex-wrap: wrap; margin-top: 10px; }
  .empty { color: var(--muted); padding: 14px 4px; }
  .feed { list-style: none; margin: 0; padding: 0; font-size: 13px; }
  .feed li { display: flex; gap: 8px; padding: 7px 0; border-bottom: 1px solid #1a2632; flex-wrap: wrap; }
  .feed li:last-child { border-bottom: 0; }
  .conn { border: 1px solid var(--line); border-radius: 10px; padding: 13px; background: var(--panel2); }
  .conn.required { border-left: 3px solid var(--accent); }
  .conn .head { display: flex; gap: 8px; align-items: center; justify-content: space-between; flex-wrap: wrap; }
  .conn .envs { display: flex; gap: 6px; flex-wrap: wrap; margin-top: 8px; }
  .env { font-family: ui-monospace, monospace; font-size: 11px; border: 1px solid var(--line);
    border-radius: 6px; padding: 2px 6px; color: var(--text); background: #0a1219; }
  .conn details { margin-top: 8px; }
  .conn summary { cursor: pointer; color: var(--muted); font-size: 12px; min-height: 32px; }
  .conn .links { display: flex; gap: 8px; flex-wrap: wrap; margin-top: 10px; }
  .lockbar { display: flex; gap: 8px; align-items: center; flex-wrap: wrap;
    border: 1px solid var(--line); border-radius: 10px; padding: 10px 12px; margin-bottom: 14px;
    background: rgba(19,27,36,.7); }
  .lockbar input { flex: 1 1 200px; min-width: 160px; background: #0a1219; color: var(--text);
    border: 1px solid var(--line); border-radius: 8px; padding: 9px 11px; font-size: 13px; min-height: 38px; }
  .chip { font-size: 12px; color: var(--muted); }
  .twocol { grid-template-columns: minmax(0, 1.6fr) minmax(0, 1fr); }
  .chartbox { min-height: 420px; border: 1px solid var(--line); border-radius: 12px; overflow: hidden; background: var(--panel2); }
  .tradingview-widget-container { height: 100%; }
  .table-wrap { width: 100%; overflow-x: auto; }
  table { width: 100%; border-collapse: collapse; font-size: 13px; }
  th { text-align: left; color: var(--muted); font-weight: 500; font-size: 11px;
    text-transform: uppercase; letter-spacing: .06em; padding: 8px; border-bottom: 1px solid var(--line); }
  td { padding: 8px; border-bottom: 1px solid #1a2632; vertical-align: top; }
  .drawer { position: fixed; inset: 0; z-index: 40; display: flex; justify-content: flex-end;
    background: rgba(0,0,0,.55); }
  .drawer > div { width: min(560px, 100%); height: 100%; overflow: auto; background: var(--panel);
    border-left: 1px solid var(--line); padding: 18px; }
  .drawer pre { white-space: pre-wrap; word-break: break-word; font-size: 12px; color: var(--muted); }
  .toast { position: fixed; left: 50%; transform: translateX(-50%); bottom: 22px; z-index: 50;
    background: #17222d; border: 1px solid var(--accent); border-radius: 10px; padding: 10px 16px;
    max-width: min(92vw, 560px); font-size: 13px; }
  .toast.bad { border-color: var(--bad); }
  .field { display: flex; flex-direction: column; gap: 5px; }
  .field label { font-size: 12px; color: var(--muted); }
  .field input, .field select { background: #0a1219; color: var(--text); border: 1px solid var(--line);
    border-radius: 8px; padding: 9px 10px; font-size: 13px; min-height: 40px; min-width: 0; }
  @media (max-width: 700px) {
    main { padding: 12px 12px 80px; }
    .hrow { padding: 10px 12px; gap: 8px; }
    h1 { font-size: 15px; }
    /* Touch: every control reaches the 44px target, and the section nav
       scrolls with room to reveal the last tab instead of clipping it. */
    button, .btn { min-height: 44px; }
    button.small { min-height: 40px; }
    nav { padding: 0 10px 8px; scroll-padding-left: 10px; }
    nav button { min-height: 44px; padding: 8px 16px; }
    nav::after { content: ""; flex: 0 0 14px; }
    .stats { grid-template-columns: repeat(2, 1fr); }
    .chartbox { min-height: 340px; }
    .twocol { grid-template-columns: 1fr; }
    .ver { display: none; }
  }
  @media (prefers-reduced-motion: reduce) { .bar > i { transition: none; } }
</style>
</head>
<body>
<header>
  <div class="hrow">
    <h1>OpsHub Control</h1>
    <span class="ver">v${version}</span>
    <span class="spacer"></span>
    <span id="hub-state" class="pill">connecting…</span>
    <span id="estop" class="pill" data-testid="estop">stop: ?</span>
    <button id="refresh" type="button">Refresh</button>
  </div>
  <nav id="nav" aria-label="Sections">
    <button type="button" data-view="overview" aria-current="page">Overview</button>
    <button type="button" data-view="jobs">Jobs</button>
    <button type="button" data-view="trading">Trading</button>
    <button type="button" data-view="flip">Flip</button>
    <button type="button" data-view="publishing">Publishing</button>
    <button type="button" data-view="connections">Connections</button>
  </nav>
</header>
<main>
  <div id="banner" class="banner" hidden></div>

  <div class="lockbar" id="lockbar">
    <span id="lock-state" class="chip">Controls locked</span>
    <input id="secret" type="password" autocomplete="off" spellcheck="false"
      placeholder="HUB_WEBHOOK_SECRET to unlock start / approve / stop" aria-label="Operator secret">
    <button id="unlock" type="button" class="primary">Unlock</button>
    <button id="lock" type="button" class="small" hidden>Lock</button>
    <span class="chip muted">Kept in this tab's sessionStorage only · sent in a request header</span>
  </div>

  <section id="view-overview">
    <div class="row" style="justify-content:space-between;margin-bottom:12px">
      <div>
        <h3 style="margin:0" id="clock" data-testid="clock">--:--:--</h3>
        <div class="chip" id="clock-date">local time</div>
      </div>
      <div class="row">
        <span id="telemetry" class="pill" data-testid="telemetry">telemetry: ?</span>
        <span id="weather" class="chip" data-testid="weather">Weather loading…</span>
      </div>
    </div>

    <div class="stats" id="stats" data-testid="stats"></div>

    <div class="card" style="margin-top:14px">
      <h2>Needs attention</h2>
      <div id="issues" class="stack"><div class="empty">Checking…</div></div>
    </div>

    <section style="margin-top:14px">
      <div class="grid studios" id="studios" data-testid="studios"></div>
    </section>

    <div class="grid" style="grid-template-columns:repeat(auto-fit,minmax(280px,1fr));margin-top:14px">
      <div class="card">
        <h2>Recent activity</h2>
        <ul class="feed" id="activity" data-testid="activity"><li class="empty">Loading…</li></ul>
      </div>
      <div class="card">
        <h2>System</h2>
        <div class="stack" id="system"><div class="empty">Loading…</div></div>
      </div>
    </div>
  </section>

  <section id="view-jobs" hidden>
    <div class="card">
      <h2>Start a production</h2>
      <div class="row" style="align-items:flex-end">
        <div class="field" style="flex:1 1 200px">
          <label for="dispatch-target">Target</label>
          <select id="dispatch-target"></select>
        </div>
        <div class="field" style="flex:2 1 240px">
          <label for="dispatch-topic">Topic (optional)</label>
          <input id="dispatch-topic" type="text" maxlength="200" placeholder="e.g. the 1907 financial panic">
        </div>
        <div class="field">
          <label for="dispatch-format">Format</label>
          <select id="dispatch-format">
            <option value="short">short</option>
            <option value="documentary">documentary</option>
          </select>
        </div>
        <button id="dispatch-go" type="button" class="primary" disabled>Dispatch</button>
      </div>
      <p class="note" id="dispatch-note">Dispatch is asynchronous: success means GitHub accepted the
        event, not that a video exists. Studio status updates appear below.</p>
    </div>

    <div class="card" style="margin-top:14px">
      <div class="row" style="justify-content:space-between">
        <h2 style="margin:0">Productions</h2>
        <span class="chip" id="jobs-count"></span>
      </div>
      <div id="jobs" data-testid="jobs" style="margin-top:12px"><div class="empty">Loading…</div></div>
    </div>
  </section>

  <section id="view-trading" hidden>
    <div class="grid twocol">
      <div class="card" style="padding:0;overflow:hidden">
        <div class="row" style="justify-content:space-between;padding:12px 14px">
          <span class="chip">TradingView public chart · XAUUSD</span>
          <a class="btn small" href="https://www.tradingview.com/chart/?symbol=OANDA%3AXAUUSD"
             target="_blank" rel="noopener noreferrer">Open TradingView</a>
        </div>
        <div id="tv-chart" class="chartbox" data-testid="tv-chart"></div>
        <p class="note" style="padding:0 14px 12px">
          This is TradingView's public embed. It does not inherit your private TradingView login,
          watchlists, alerts or saved layouts — open TradingView for those.
        </p>
      </div>
      <div class="card">
        <h2>ICC engine (shadow / paper)</h2>
        <div id="trading" class="stack" data-testid="trading"><div class="empty">Loading…</div></div>
      </div>
    </div>
  </section>

  <section id="view-flip" hidden>
    <div class="card">
      <h2>Business Flip deals</h2>
      <div id="flip" class="stack" data-testid="flip"><div class="empty">Loading…</div></div>
      <p class="note">Deals come from stored flip events. Discovery is opt-in and this dashboard never
        buys, messages a seller or reposts a listing.</p>
    </div>
  </section>

  <section id="view-publishing" hidden>
    <div class="card">
      <h2>Publishing workspace</h2>
      <div id="publishing" class="stack" data-testid="publishing"><div class="empty">Loading…</div></div>
      <p class="note">Approval records your decision; it does not upload. The platform buttons open the
        official uploaders, where you publish manually.</p>
    </div>
  </section>

  <section id="view-connections" hidden>
    <div class="card">
      <h2>Complete your connections</h2>
      <p class="note" style="margin:0 0 12px">Status comes from this deployment's configuration and the
        last test you ran — never from a URL existing. A key present but untested reads
        <span class="pill unverified">unverified</span>.</p>
      <div class="row" id="conn-summary" data-testid="conn-summary"></div>
    </div>
    <div id="connections" class="grid" data-testid="connections" style="margin-top:14px"></div>
  </section>
</main>

<div id="drawer" class="drawer" hidden>
  <div>
    <div class="row" style="justify-content:space-between">
      <h3 id="drawer-title" style="margin:0">Job</h3>
      <button id="drawer-close" type="button" class="small">Close</button>
    </div>
    <div id="drawer-body" style="margin-top:12px"></div>
  </div>
</div>
<div id="toast" class="toast" hidden></div>

<script>
(function () {
  var TZ_DEFAULT = "Europe/Nicosia";
  var CACHE_KEY = "opshub:lastSnapshot";
  var SECRET_KEY = "opshub:sessionSecret";
  var tz = TZ_DEFAULT;
  var state = { snapshot: null, control: null, stale: false };
  var secret = "";
  var view = "overview";

  function el(tag, cls, text) {
    var n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text !== undefined && text !== null) n.textContent = String(text);
    return n;
  }
  function btn(label, cls, onclick) {
    var b = el("button", cls || "", label);
    b.type = "button";
    b.addEventListener("click", onclick);
    return b;
  }
  function linkEl(label, href, cls) {
    var a = el("a", cls || "btn small", label);
    a.href = href;
    a.target = "_blank";
    a.rel = "noopener noreferrer";
    return a;
  }
  function ago(ts) {
    if (!ts) return "—";
    var s = Math.max(0, Math.floor(Date.now() / 1000 - Number(ts)));
    if (s < 60) return s + "s ago";
    if (s < 3600) return Math.floor(s / 60) + "m ago";
    if (s < 86400) return Math.floor(s / 3600) + "h ago";
    return Math.floor(s / 86400) + "d ago";
  }
  function clockOf(ts) {
    if (!ts) return "—";
    try {
      return new Intl.DateTimeFormat("en-GB", { timeZone: tz, hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(new Date(Number(ts) * 1000));
    } catch (e) { return new Date(Number(ts) * 1000).toISOString().slice(11, 16); }
  }
  function getJson(url, withSecret) {
    var headers = { accept: "application/json" };
    if (withSecret) headers["x-ops-secret"] = secret;
    return fetch(url, { headers: headers, credentials: "omit" }).then(function (r) {
      if (r.status === 401) { lockControls("That secret was rejected."); throw new Error("unauthorized"); }
      if (!r.ok) throw new Error(url + " → " + r.status);
      return r.json();
    });
  }
  function toast(msg, bad) {
    var t = document.getElementById("toast");
    t.textContent = msg;
    t.className = "toast" + (bad ? " bad" : "");
    t.hidden = false;
    clearTimeout(toast._t);
    toast._t = setTimeout(function () { t.hidden = true; }, bad ? 7000 : 4200);
  }
  function setBanner(msg, bad) {
    var b = document.getElementById("banner");
    if (!msg) { b.hidden = true; b.textContent = ""; return; }
    b.className = "banner" + (bad ? " bad" : "");
    b.textContent = msg;
    b.hidden = false;
  }
  function readCache() {
    try { var raw = localStorage.getItem(CACHE_KEY); return raw ? JSON.parse(raw) : null; }
    catch (e) { return null; }
  }
  function writeCache(d) {
    try { localStorage.setItem(CACHE_KEY, JSON.stringify(d)); } catch (e) { /* quota / private mode */ }
  }

  // ---------------- controls lock ----------------
  function paintLock() {
    var st = document.getElementById("lock-state");
    var input = document.getElementById("secret");
    var unlock = document.getElementById("unlock");
    var lock = document.getElementById("lock");
    var on = Boolean(secret);
    st.textContent = on ? "Controls unlocked" : "Controls locked";
    st.className = "chip " + (on ? "ok" : "warn");
    str_swap(input, on);
    unlock.hidden = on;
    lock.hidden = !on;
    var go = document.getElementById("dispatch-go");
    if (go) go.disabled = !on;
    paintViewChrome();
  }
  function str_swap(input, hide) { input.hidden = hide; input.value = hide ? "" : input.value; }
  function unlockControls() {
    var input = document.getElementById("secret");
    var value = String(input.value || "").trim();
    if (value.length < 8) { toast("That does not look like the operator secret.", true); return; }
    secret = value;
    input.value = "";
    try { sessionStorage.setItem(SECRET_KEY, secret); } catch (e) { /* session-only */ }
    paintLock();
    loadControl().then(function () { toast("Controls unlocked for this tab."); });
  }
  function lockControls(reason) {
    secret = "";
    try { sessionStorage.removeItem(SECRET_KEY); } catch (e) { /* ignore */ }
    paintLock();
    if (reason) toast(reason, true);
  }

  function act(action, payload) {
    if (!secret) { toast("Unlock controls first.", true); return Promise.reject(new Error("locked")); }
    return fetch("/dashboard/action", {
      method: "POST",
      headers: { "content-type": "application/json", "x-ops-secret": secret },
      credentials: "omit",
      body: JSON.stringify(Object.assign({ action: action }, payload || {})),
    }).then(function (r) {
      if (r.status === 401) { lockControls("That secret was rejected."); throw new Error("unauthorized"); }
      return r.json().then(function (body) {
        if (!r.ok) throw new Error(body && body.error ? body.error : ("HTTP " + r.status));
        return body;
      });
    });
  }

  // ---------------- clock ----------------
  function tickClock() {
    var now = new Date();
    var clock = document.getElementById("clock");
    var dateEl = document.getElementById("clock-date");
    try {
      clock.textContent = new Intl.DateTimeFormat("en-GB", {
        timeZone: tz, hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23"
      }).format(now);
      dateEl.textContent = new Intl.DateTimeFormat("en-GB", {
        timeZone: tz, weekday: "short", year: "numeric", month: "short", day: "2-digit"
      }).format(now) + " · " + tz;
    } catch (e) {
      clock.textContent = now.toTimeString().slice(0, 8);
      dateEl.textContent = tz + " (invalid timezone — using local time)";
    }
  }

  // ---------------- views ----------------
  function showView(next) {
    view = next;
    var views = ["overview", "jobs", "trading", "flip", "publishing", "connections"];
    views.forEach(function (v) {
      document.getElementById("view-" + v).hidden = v !== next;
    });
    Array.prototype.forEach.call(document.querySelectorAll("#nav button"), function (b) {
      if (b.getAttribute("data-view") === next) b.setAttribute("aria-current", "page");
      else b.removeAttribute("aria-current");
    });
    if (next === "trading") mountChart();
    if (history.replaceState) history.replaceState(null, "", "#" + next);
  }

  function mountChart() {
    var host = document.getElementById("tv-chart");
    if (host.getAttribute("data-mounted") === "1") return;
    host.setAttribute("data-mounted", "1");
    var inner = el("div", "tradingview-widget-container");
    var widget = el("div", "tradingview-widget-container__widget");
    inner.appendChild(widget);
    host.appendChild(inner);
    var s = document.createElement("script");
    s.src = "https://s3.tradingview.com/external-embedding/embed-widget-advanced-chart.js";
    s.async = true;
    s.textContent = JSON.stringify({
      symbol: "OANDA:XAUUSD",
      interval: "60",
      timezone: "Etc/UTC",
      theme: "dark",
      style: "1",
      locale: "en",
      autosize: true,
      allow_symbol_change: true,
      hide_side_toolbar: false,
      withdateranges: true,
      studies: []
    });
    inner.appendChild(s);
  }

  // ---------------- overview ----------------
  function renderStats(d) {
    var host = document.getElementById("stats");
    host.textContent = "";
    var jobs = d.jobs || [];
    var running = jobs.filter(function (j) { return j.status === "running" || j.status === "accepted" || j.status === "dispatched"; }).length;
    var failed = jobs.filter(function (j) { return j.status === "failed" || j.status === "blocked"; }).length;
    var done = jobs.filter(function (j) { return j.status === "complete"; }).length;
    var waiting = jobs.filter(function (j) { return j.status === "awaiting_approval" || j.status === "quality_review"; }).length;
    var items = [
      ["Running", running, "queued or active productions"],
      ["Awaiting review", waiting, "need an operator decision"],
      ["Failed / blocked", failed, "inspect and retry"],
      ["Completed", done, "recorded in the ledger"]
    ];
    items.forEach(function (it) {
      var box = el("div", "stat" + (it[0].indexOf("Failed") === 0 && it[1] > 0 ? " bad" : ""));
      box.appendChild(el("b", it[0].indexOf("Failed") === 0 && it[1] > 0 ? "bad" : "", it[1]));
      box.appendChild(el("span", "", it[0]));
      box.appendChild(el("div", "chip", it[2]));
      host.appendChild(box);
    });
  }

  function renderEngines(engines) {
    var host = document.getElementById("studios");
    host.textContent = "";
    (engines || []).forEach(function (s) {
      var card = el("div", "card");
      card.appendChild(el("h3", "", s.label));
      var sub = s.connected ? (s.repo + " · " + s.event) : (s.unavailable || "not connected");
      card.appendChild(el("div", "chip", sub));
      var status = s.job_status || "idle";
      var row = el("div", "row");
      row.appendChild(el("span", "pill " + status, String(status).replace(/_/g, " ")));
      row.appendChild(el("span", "chip", s.job_updated_at ? ago(s.job_updated_at) : "no production yet"));
      card.appendChild(row);
      var bar = el("div", "bar");
      var fill = el("i");
      fill.style.width = Math.max(0, Math.min(100, Number(s.job_progress) || 0)) + "%";
      bar.appendChild(fill);
      card.appendChild(bar);
      card.appendChild(el("div", "meta", (s.job_stage ? "stage: " + s.job_stage : "idle") + " · " + (Number(s.job_progress) || 0) + "%"));
      var wf = s.workflow;
      var wfText = wf ? ("workflow: " + (wf.result || wf.state || "?") + (s.workflow_stale ? " (cached)" : "")) : "workflow: not fetched";
      var wfRow = el("div", "row");
      wfRow.appendChild(el("span", "chip", wfText));
      if (wf && wf.url) wfRow.appendChild(linkEl("Open run", wf.url, "btn small"));
      card.appendChild(wfRow);
      host.appendChild(card);
    });
  }

  function renderActivity(list) {
    var host = document.getElementById("activity");
    host.textContent = "";
    if (!list || !list.length) { host.appendChild(el("li", "empty", "No ledger entries yet.")); return; }
    list.forEach(function (a) {
      var li = el("li");
      li.appendChild(el("span", "pill " + a.status, a.status));
      li.appendChild(el("span", "mono", a.kind));
      li.appendChild(el("span", "muted", a.service));
      li.appendChild(el("span", "spacer"));
      li.appendChild(el("span", "chip", ago(a.at)));
      host.appendChild(li);
    });
  }

  function renderSystem(d) {
    var host = document.getElementById("system");
    host.textContent = "";
    var rows = [
      ["Emergency stop", d.emergency_stop && d.emergency_stop.on ? "ENGAGED" : "clear"],
      ["Publishing", d.publishing && d.publishing.enabled ? "enabled" : "disabled (approval only)"],
      ["Reminders", String((d.reminders && d.reminders.active) || 0) + " active"],
      ["Last job activity", d.telemetry && d.telemetry.last_job_age_s !== null && d.telemetry.last_job_age_s !== undefined ? ago(Math.floor(Date.now() / 1000) - d.telemetry.last_job_age_s) : "never"],
      ["GitHub telemetry", String((d.telemetry && d.telemetry.github) || "unavailable").replace(/_/g, " ")],
      ["Snapshot time", d.server_time ? clockOf(d.server_time) : "—"]
    ];
    rows.forEach(function (r) {
      var row = el("div", "row");
      row.appendChild(el("span", "chip", r[0]));
      row.appendChild(el("span", "spacer"));
      row.appendChild(el("span", "mono", r[1]));
      host.appendChild(row);
    });
    var estopBtn;
    var on = d.emergency_stop && d.emergency_stop.on;
    estopBtn = btn(on ? "Clear emergency stop" : "Engage emergency stop", on ? "small" : "danger small", function () {
      var msg = on ? "Clear the emergency stop and allow new work?" : "Stop all new work across every dispatch path?";
      if (!window.confirm(msg)) return;
      act("estop", { on: !on }).then(function () {
        toast(on ? "Emergency stop cleared." : "Emergency stop engaged.");
        load();
      }).catch(function (e) { toast(e.message, true); });
    });
    host.appendChild(estopBtn);
  }

  function renderIssues(d) {
    var host = document.getElementById("issues");
    host.textContent = "";
    var out = [];
    if (d.emergency_stop && d.emergency_stop.on) {
      out.push(["bad", "Emergency stop is engaged — no new work will start.", "Clear it in System once you have checked the cause."]);
    }
    var failed = (d.jobs || []).filter(function (j) { return j.status === "failed" || j.status === "blocked"; });
    failed.slice(0, 3).forEach(function (j) {
      out.push(["warn", "Job " + j.job_id + " is " + j.status + ".", "Open Jobs to inspect and retry."]);
    });
    if (d.weather && d.weather.ok === false) {
      out.push(["", "Weather cache is unavailable (" + (d.weather.error || "unknown") + ").", "Not critical; it refreshes on the next successful call."]);
    }
    var conns = d.connections && d.connections.items ? d.connections.items : [];
    var requiredMissing = conns.filter(function (c) { return c.required && (c.status === "api_key_required" || c.status === "needs_login"); });
    if (requiredMissing.length) {
      out.push(["bad", requiredMissing.length + " required connection(s) need you.",
        requiredMissing.map(function (c) { return c.name; }).join(", ") + " — see Connections."]);
    }
    var errs = conns.filter(function (c) { return c.status === "error"; });
    errs.forEach(function (c) {
      out.push(["bad", c.name + " failed its last test.", c.last_test_detail || "Open Connections for details."]);
    });
    if (d.telemetry && d.telemetry.github === "unavailable") {
      out.push(["", "GitHub telemetry has never been fetched.", "Open Connections and test GitHub."]);
    }
    if (!out.length) { host.appendChild(el("div", "ok", "Nothing needs attention.")); return; }
    out.forEach(function (o) {
      var box = el("div", "job");
      box.appendChild(el("div", "mono " + (o[0] || ""), o[1]));
      box.appendChild(el("div", "chip", o[2]));
      host.appendChild(box);
    });
  }

  // ---------------- jobs ----------------
  function renderDispatchTargets(d) {
    var sel = document.getElementById("dispatch-target");
    var prev = sel.value;
    sel.textContent = "";
    (d.engines || []).forEach(function (e) {
      if (!e.connected) return;
      var o = el("option", "", e.label + (e.studio ? "" : " (job)"));
      o.value = e.id;
      sel.appendChild(o);
    });
    if (prev) sel.value = prev;
  }

  function renderJobs(d) {
    var host = document.getElementById("jobs");
    host.textContent = "";
    var jobs = d.jobs || [];
    document.getElementById("jobs-count").textContent = jobs.length + " shown";
    if (!jobs.length) {
      host.appendChild(el("div", "empty", "No productions recorded. Dispatch one above, or use Telegram /run all."));
      return;
    }
    jobs.forEach(function (j) {
      var box = el("div", "job");
      var head = el("div", "row");
      head.appendChild(el("span", "mono", j.job_id || j.studio));
      head.appendChild(el("span", "pill " + (j.status || "idle"), String(j.status || "idle").replace(/_/g, " ")));
      head.appendChild(el("span", "spacer"));
      head.appendChild(el("span", "chip", ago(j.updated_at)));
      if (j.approved_at) head.appendChild(el("span", "chip", "approved " + ago(j.approved_at)));
      box.appendChild(head);
      box.appendChild(el("div", "chip", j.studio + (j.topic ? " · " + j.topic : "") + (j.stage ? " · stage " + j.stage : "")));
      var bar = el("div", "bar");
      var fill = el("i");
      fill.style.width = Math.max(0, Math.min(100, Number(j.progress) || 0)) + "%";
      bar.appendChild(fill);
      box.appendChild(bar);

      var actions = el("div", "actions");
      actions.appendChild(btn("Details", "small", function () { openJob(j); }));
      if (j.status === "failed" || j.status === "blocked" || j.status === "complete") {
        actions.appendChild(btn("Retry", "small", function () {
          act("retry", { job_id: j.job_id }).then(function () { toast("Retry recorded for " + j.job_id); load(); })
            .catch(function (e) { toast(e.message, true); });
        }));
      }
      if (["awaiting_approval", "quality_review"].indexOf(j.status) >= 0) {
        actions.appendChild(btn("Approve", "small primary", function () {
          if (!window.confirm("Approve " + j.job_id + "? This records the decision; it does not publish.")) return;
          act("approve", { job_id: j.job_id }).then(function () { toast("Approved " + j.job_id + " (not published)."); load(); })
            .catch(function (e) { toast(e.message, true); });
        }));
        actions.appendChild(btn("Reject", "small danger", function () {
          if (!window.confirm("Reject and cancel " + j.job_id + "?")) return;
          act("reject", { job_id: j.job_id }).then(function () { toast("Rejected " + j.job_id + "."); load(); })
            .catch(function (e) { toast(e.message, true); });
        }));
      }
      if (["cancelled", "complete", "approved"].indexOf(j.status) < 0) {
        actions.appendChild(btn("Cancel", "small danger", function () {
          if (!window.confirm("Cancel " + j.job_id + "? Cancelled is final.")) return;
          act("cancel", { job_id: j.job_id }).then(function () { toast("Cancelled " + j.job_id + "."); load(); })
            .catch(function (e) { toast(e.message, true); });
        }));
      }
      box.appendChild(actions);
      host.appendChild(box);
    });
  }

  function openJob(j) {
    var drawer = document.getElementById("drawer");
    document.getElementById("drawer-title").textContent = j.job_id || j.studio;
    var body = document.getElementById("drawer-body");
    body.textContent = "";
    var meta = el("div", "stack");
    [["Studio", j.studio], ["Status", String(j.status || "").replace(/_/g, " ")],
     ["Stage", j.stage || "—"], ["Progress", (Number(j.progress) || 0) + "%"],
     ["Updated", ago(j.updated_at)], ["QA verdict", j.qa_verdict || "not reported"],
     ["Topic", j.topic || "—"], ["Detail", j.detail || "—"]].forEach(function (row) {
      var r = el("div", "row");
      r.appendChild(el("span", "chip", row[0]));
      r.appendChild(el("span", "mono", row[1]));
      meta.appendChild(r);
    });
    body.appendChild(meta);
    var art = el("div", "stack");
    art.appendChild(el("h3", "", "Artifacts"));
    var listing = el("div", "empty", secret ? "Loading…" : "Unlock controls to list stored artifacts.");
    art.appendChild(listing);
    body.appendChild(art);
    drawer.hidden = false;
    if (secret) {
      getJson("/dashboard/artifacts?job_id=" + encodeURIComponent(j.job_id), true).then(function (r) {
        listing.textContent = "";
        if (!r.objects || !r.objects.length) { listing.className = "empty"; listing.textContent = "No objects stored for this job."; return; }
        r.objects.forEach(function (o) {
          var row = el("div", "row");
          row.appendChild(el("span", "mono", o.key.split("/").slice(2).join("/") || o.key));
          row.appendChild(el("span", "chip", Math.round((o.size || 0) / 1024) + " KB"));
          row.appendChild(linkEl("Open", o.url, "btn small"));
          listing.appendChild(row);
        });
      }).catch(function (e) {
        listing.className = "empty";
        listing.textContent = e.message === "unauthorized" ? "Session locked." : "Artifacts unavailable: " + e.message;
      });
    }
  }

  // ---------------- trading / flip / publishing ----------------
  function renderTrading(d) {
    var host = document.getElementById("trading");
    host.textContent = "";
    var t = d.trading || { open_shadow_positions: [], recent_closed: [], closed_count: 0, feed: "none" };
    var engine = (d.engines || []).filter(function (e) { return e.id === "icc"; })[0];
    if (t.redacted) {
      host.appendChild(el("div", "note", t.price_note || ""));
      host.appendChild(el("div", "empty", "Unlock controls to load recorded shadow/paper events."));
      var lockedLinks = el("div", "row");
      if (engine && engine.workflow && engine.workflow.url) lockedLinks.appendChild(linkEl("Engine workflow run", engine.workflow.url, "btn small"));
      lockedLinks.appendChild(linkEl("cTrader demo (manual)", "https://ctrader.com/", "btn small"));
      host.appendChild(lockedLinks);
      return;
    }
    var rows = [
      ["Data feed", t.feed === "none" ? "none connected" : String(t.feed)],
      ["Shadow positions open", String((t.open_shadow_positions || []).length)],
      ["Closed trades seen", String(t.closed_count || 0)],
      ["Win rate (recorded)", t.win_rate === null || t.win_rate === undefined ? "—" : t.win_rate + "%"],
      ["Last engine event", t.last_event_at ? ago(t.last_event_at) : "never"],
      ["Engine workflow", engine && engine.workflow ? (engine.workflow.result || engine.workflow.state || "?") : "not fetched"]
    ];
    rows.forEach(function (r) {
      var row = el("div", "row");
      row.appendChild(el("span", "chip", r[0]));
      row.appendChild(el("span", "spacer"));
      row.appendChild(el("span", "mono", r[1]));
      host.appendChild(row);
    });
    host.appendChild(el("div", "note", t.price_note || ""));

    var open = t.open_shadow_positions || [];
    host.appendChild(el("h3", "", "Open shadow positions"));
    if (!open.length) host.appendChild(el("div", "empty", "None recorded."));
    open.forEach(function (p) {
      var row = el("div", "row");
      row.appendChild(el("span", "mono", p.symbol));
      row.appendChild(el("span", "pill", p.side));
      row.appendChild(el("span", "chip", p.tier));
      row.appendChild(el("span", "mono", p.entry === null ? "entry —" : "entry " + p.entry));
      row.appendChild(el("span", "spacer"));
      row.appendChild(el("span", "chip", ago(p.at)));
      host.appendChild(row);
    });

    var closed = (t.recent_closed || []).slice(0, 6);
    host.appendChild(el("h3", "", "Recently closed (recorded)"));
    if (!closed.length) host.appendChild(el("div", "empty", "None recorded."));
    closed.forEach(function (p) {
      var row = el("div", "row");
      row.appendChild(el("span", "mono", p.symbol));
      row.appendChild(el("span", "pill " + (p.realized_r > 0 ? "complete" : "failed"), p.side));
      row.appendChild(el("span", "mono", (p.realized_r === null ? "—" : p.realized_r + "R")));
      row.appendChild(el("span", "spacer"));
      row.appendChild(el("span", "chip", ago(p.at)));
      host.appendChild(row);
    });

    var links = el("div", "row");
    if (engine && engine.workflow && engine.workflow.url) links.appendChild(linkEl("Engine workflow run", engine.workflow.url, "btn small"));
    links.appendChild(linkEl("cTrader demo (manual)", "https://ctrader.com/", "btn small"));
    links.appendChild(linkEl("TradingView", "https://www.tradingview.com/", "btn small"));
    host.appendChild(links);
  }

  function renderFlip(d) {
    var host = document.getElementById("flip");
    host.textContent = "";
    var f = d.flip || { deals: [] };
    var deals = f.deals || [];
    host.appendChild(el("div", "note", "Source: stored flip events. Discovery: " + (f.discovery || "opt-in") + "."));
    if (!deals.length) {
      host.appendChild(el("div", "empty", "No deals recorded. Business Flip discovery is off by default; run it from its own repo when you want it."));
      return;
    }
    deals.forEach(function (deal) {
      var box = el("div", "job");
      var head = el("div", "row");
      head.appendChild(el("span", "pill " + (deal.status || "idle"), String(deal.status || "").replace(/_/g, " ")));
      head.appendChild(el("span", "mono", deal.title || deal.deal_id));
      head.appendChild(el("span", "spacer"));
      head.appendChild(el("span", "chip", deal.city || ""));
      box.appendChild(head);
      var nums = el("div", "row");
      nums.appendChild(el("span", "chip", "asking " + (deal.asking === null ? "—" : deal.asking)));
      nums.appendChild(el("span", "chip", "max offer " + (deal.max_offer === null ? "—" : deal.max_offer)));
      nums.appendChild(el("span", "chip", "est. list " + (deal.est_list === null ? "—" : deal.est_list)));
      nums.appendChild(el("span", "chip", "spread " + (deal.est_spread === null ? "—" : deal.est_spread)));
      box.appendChild(nums);
      var links = el("div", "row");
      if (deal.url) links.appendChild(linkEl("Open listing", deal.url, "btn small"));
      if (deal.updated_at) links.appendChild(el("span", "chip", "updated " + ago(deal.updated_at)));
      if (links.childNodes.length) box.appendChild(links);
      host.appendChild(box);
    });
  }

  function renderPublishing(d) {
    var host = document.getElementById("publishing");
    host.textContent = "";
    var items = (d.publishing_items && d.publishing_items.items) || [];
    host.appendChild(el("div", "note",
      "Awaiting: " + ((d.publishing_items && d.publishing_items.awaiting) || 0) +
      " · Approved: " + ((d.publishing_items && d.publishing_items.approved) || 0) +
      " · Upload adapters: disabled"));
    if (!items.length) {
      host.appendChild(el("div", "empty", "Nothing is waiting for a publishing decision."));
      return;
    }
    items.forEach(function (it) {
      var box = el("div", "job");
      var head = el("div", "row");
      head.appendChild(el("span", "mono", it.job_id));
      head.appendChild(el("span", "pill " + it.status, String(it.status).replace(/_/g, " ")));
      head.appendChild(el("span", "spacer"));
      head.appendChild(el("span", "chip", it.studio));
      box.appendChild(head);
      box.appendChild(el("div", "chip", it.topic || "(no topic recorded)"));
      box.appendChild(el("div", "chip", "QA: " + (it.qa_verdict || "not reported") +
        " · artifacts: " + it.artifact_prefix));
      var actions = el("div", "actions");
      if (it.status !== "approved") {
        actions.appendChild(btn("Approve", "small primary", function () {
          if (!window.confirm("Approve " + it.job_id + "? Approval does not publish.")) return;
          act("approve", { job_id: it.job_id }).then(function () { toast("Approved (not published)."); load(); })
            .catch(function (e) { toast(e.message, true); });
        }));
        actions.appendChild(btn("Reject", "small danger", function () {
          if (!window.confirm("Reject " + it.job_id + "?")) return;
          act("reject", { job_id: it.job_id }).then(function () { toast("Rejected."); load(); })
            .catch(function (e) { toast(e.message, true); });
        }));
      }
      actions.appendChild(btn("Artifacts", "small", function () { openJob(it); }));
      actions.appendChild(linkEl("YouTube Studio", "https://studio.youtube.com/"));
      actions.appendChild(linkEl("TikTok upload", "https://www.tiktok.com/upload"));
      actions.appendChild(linkEl("Meta Business Suite", "https://business.facebook.com/latest/home"));
      box.appendChild(actions);
      var copy = btn("Copy summary", "small", function () {
        var text = it.job_id + " | " + it.studio + " | " + it.status + " | QA " + (it.qa_verdict || "n/a") +
          " | " + (it.topic || "");
        if (navigator.clipboard) {
          navigator.clipboard.writeText(text).then(function () { toast("Summary copied."); },
            function () { toast("Clipboard blocked by the browser.", true); });
        } else { toast("Clipboard unavailable.", true); }
      });
      box.appendChild(copy);
      host.appendChild(box);
    });
  }

  // ---------------- connections ----------------
  var STATUS_LABEL = {
    connected: "CONNECTED",
    unverified: "PRESENT — TEST",
    api_key_required: "API KEY REQUIRED",
    needs_login: "NEEDS LOGIN",
    optional: "OPTIONAL",
    error: "ERROR",
    unavailable: "UNAVAILABLE"
  };

  function renderConnections(d) {
    var host = document.getElementById("connections");
    var sumHost = document.getElementById("conn-summary");
    host.textContent = "";
    sumHost.textContent = "";
    var conn = d.connections || { items: [], summary: {} };
    var list = conn.items || [];
    var s = conn.summary || {};
    [["Connected", s.connected], ["Present, untested", s.unverified],
     ["Needs a key", s.api_key_required], ["Needs login", s.needs_login],
     ["Optional", s.optional], ["Error", s.error]].forEach(function (pair) {
      if (pair[1] === undefined || pair[1] === null) return;
      var chip = el("span", "pill", pair[0] + ": " + pair[1]);
      sumHost.appendChild(chip);
    });

    var order = ["api_key_required", "needs_login", "error", "unverified", "connected", "optional", "unavailable"];
    list.slice().sort(function (a, b) {
      var ra = a.required ? 0 : 1;
      var rb = b.required ? 0 : 1;
      if (ra !== rb) return ra - rb;
      var oa = order.indexOf(a.status);
      var ob = order.indexOf(b.status);
      return (oa < 0 ? 9 : oa) - (ob < 0 ? 9 : ob);
    }).forEach(function (c) {
      var card = el("div", "conn" + (c.required ? " required" : ""));
      var head = el("div", "head");
      var left = el("div", "row");
      left.appendChild(el("h3", "", c.name));
      left.appendChild(el("span", "pill " + c.status, STATUS_LABEL[c.status] || String(c.status).toUpperCase()));
      left.appendChild(el("span", "chip", c.required ? "required" : "optional"));
      if (c.paid) left.appendChild(el("span", "pill", "metered"));
      head.appendChild(left);
      card.appendChild(head);
      card.appendChild(el("div", "chip", c.category + " · " + c.unlocks));
      if (c.detail) card.appendChild(el("div", "note", c.detail));

      var envs = el("div", "envs");
      (c.env || []).concat(c.bindings || []).forEach(function (name) {
        envs.appendChild(el("span", "env", name));
      });
      if (!(c.env || []).length && !(c.bindings || []).length) {
        envs.appendChild(el("span", "chip", "no credentials needed"));
      }
      card.appendChild(envs);

      var facts = el("div", "chip", "auth: " + c.auth +
        (c.free_tier ? " · free tier: " + c.free_tier : "") +
        (c.last_test_at ? " · last test " + ago(c.last_test_at) : ""));
      card.appendChild(facts);
      if (c.scopes) card.appendChild(el("div", "chip", "scopes: " + c.scopes));

      var links = el("div", "links");
      if (c.login) links.appendChild(linkEl("Official login", c.login));
      if (c.developer) links.appendChild(linkEl("Developer / API", c.developer));
      if (c.probe_id) {
        links.appendChild(btn("Test connection", "small primary", function (ev) {
          var b = ev.currentTarget;
          if (!secret) { toast("Unlock controls to run a test.", true); return; }
          b.disabled = true;
          b.textContent = "Testing…";
          fetch("/dashboard/test-connection", {
            method: "POST",
            headers: { "content-type": "application/json", "x-ops-secret": secret },
            credentials: "omit",
            body: JSON.stringify({ id: c.id }),
          }).then(function (r) {
            if (r.status === 401) { lockControls("That secret was rejected."); throw new Error("unauthorized"); }
            return r.json().then(function (j) {
              if (!r.ok) throw new Error(j && j.error ? j.error : ("HTTP " + r.status));
              return j;
            });
          }).then(function (j) {
            toast((j.result && j.result.ok ? "Passed: " : "Failed: ") + c.name +
              (j.result && j.result.detail ? " — " + j.result.detail : ""));
            load();
          }).catch(function (e) { toast("Test failed: " + e.message, true); })
            .finally(function () { b.disabled = false; b.textContent = "Test connection"; });
        }));
      } else {
        links.appendChild(el("span", "chip", "manual check only"));
      }
      if (links.childNodes.length) card.appendChild(links);

      var det = el("details");
      det.appendChild(el("summary", "", "Setup instructions"));
      det.appendChild(el("div", "note", c.setup));
      card.appendChild(det);
      host.appendChild(card);
    });
  }

  // ---------------- weather ----------------
  function renderWeather(w) {
    var host = document.getElementById("weather");
    if (!w || w.ok !== true || !w.data || !w.data.today) {
      host.textContent = "weather unavailable" + (w && w.error ? " (" + w.error + ")" : "");
      return;
    }
    var d = w.data;
    var now = d.cur ? (Math.round(d.cur.temperature_2m) + "°C") : "";
    host.textContent = (now ? now + " · " : "") + "today " + Math.round(d.today.max) + "°/" +
      Math.round(d.today.min) + "° · rain " + (d.today.rain === undefined ? "?" : d.today.rain) + "%";
  }

  // ---------------- render + load ----------------
  function paintViewChrome() {
    // Nothing view-specific depends on the lock except job actions, which are
    // rendered on each load; this keeps the function as the single repaint hook.
  }

  function render() {
    var s = state.snapshot || {};
    var c = state.control || {};
    var merged = Object.assign({}, s, c);
    tz = (s.settings && s.settings.tz) || TZ_DEFAULT;

    var es = merged.emergency_stop || { on: false };
    var ep = document.getElementById("estop");
    ep.className = "pill " + (es.on ? "failed" : "complete");
    ep.textContent = es.on ? "STOP ENGAGED" : "stop: clear";

    var gh = (merged.telemetry && merged.telemetry.github) || "unavailable";
    var tp = document.getElementById("telemetry");
    tp.className = "pill " + (gh === "unavailable" ? "idle" : (gh === "cached_stale" ? "awaiting_approval" : "complete"));
    tp.textContent = "telemetry: " + String(gh).replace(/_/g, " ");

    var st = document.getElementById("hub-state");
    st.className = "pill " + (state.stale ? "stale" : "complete");
    st.textContent = state.stale ? "cached snapshot" : "live snapshot";

    renderWeather(merged.weather);
    renderStats(merged);
    renderIssues(merged);
    renderEngines(merged.engines || []);
    renderActivity(merged.activity || []);
    renderSystem(merged);
    renderDispatchTargets(merged);
    renderJobs(merged);
    renderTrading(merged);
    renderFlip(merged);
    renderPublishing(merged);
    renderConnections(merged);
  }

  function load() {
    return getJson("/dashboard/snapshot").then(function (d) {
      if (!d || d.ok !== true) throw new Error("snapshot rejected");
      state.snapshot = d;
      state.stale = false;
      writeCache(d);
      setBanner("");
      render();
      return loadControl();
    }).catch(function (e) {
      if (e.message === "unauthorized") return;
      state.stale = true;
      var cached = state.snapshot || readCache();
      if (cached) {
        state.snapshot = cached;
        render();
        setBanner("Live snapshot unavailable (" + e.message + "). Showing the last successful snapshot from " +
          new Date(Number(cached.server_time || 0) * 1000).toLocaleString() + ".", true);
      } else {
        setBanner("Cannot reach the hub API: " + e.message, true);
      }
    });
  }

  function loadControl() {
    if (!secret) { state.control = null; return Promise.resolve(); }
    return getJson("/dashboard/control", true).then(function (c) {
      state.control = c;
      render();
    }).catch(function (e) {
      if (e.message === "unauthorized") return;
      toast("Control details unavailable: " + e.message, true);
    });
  }

  document.getElementById("refresh").addEventListener("click", function () { load(); });
  document.getElementById("unlock").addEventListener("click", unlockControls);
  document.getElementById("lock").addEventListener("click", function () { lockControls(); });
  document.getElementById("secret").addEventListener("keydown", function (ev) {
    if (ev.key === "Enter") unlockControls();
  });
  document.getElementById("dispatch-go").addEventListener("click", function () {
    var target = document.getElementById("dispatch-target").value;
    var topic = document.getElementById("dispatch-topic").value.trim();
    var format = document.getElementById("dispatch-format").value;
    if (!target) { toast("No connected target to dispatch to.", true); return; }
    if (!window.confirm("Dispatch " + target + "? This starts a GitHub workflow run.")) return;
    act("dispatch", { target: target, topic: topic, format: format }).then(function (r) {
      toast(r.status === "dispatched" ? "Dispatched " + r.job_id + " to " + target + "." :
        "Dispatch failed: " + (r.error || r.status));
      document.getElementById("dispatch-topic").value = "";
      load();
    }).catch(function (e) { toast(e.message, true); });
  });
  document.getElementById("drawer-close").addEventListener("click", function () {
    document.getElementById("drawer").hidden = true;
  });
  document.getElementById("drawer").addEventListener("click", function (ev) {
    if (ev.target.id === "drawer") document.getElementById("drawer").hidden = true;
  });
  document.addEventListener("keydown", function (ev) {
    if (ev.key === "Escape") document.getElementById("drawer").hidden = true;
  });
  Array.prototype.forEach.call(document.querySelectorAll("#nav button"), function (b) {
    b.addEventListener("click", function () { showView(b.getAttribute("data-view")); });
  });

  try {
    var saved = sessionStorage.getItem(SECRET_KEY);
    if (saved) secret = saved;
  } catch (e) { secret = ""; }
  paintLock();
  tickClock();
  setInterval(tickClock, 1000);
  var hash = String(location.hash || "").replace("#", "");
  showView(["overview", "jobs", "trading", "flip", "publishing", "connections"].indexOf(hash) >= 0 ? hash : "overview");
  load();
  setInterval(load, 20000);
})();
</script>
</body>
</html>`;
}
