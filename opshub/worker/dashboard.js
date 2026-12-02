/**
 * OpsHub Live Command Centre.
 * Read-only browser surface: all privileged actions remain behind signed routes.
 * Dynamic content is inserted with textContent; no untrusted HTML is rendered.
 */
// URL patterns live outside the HTML template so their escapes survive
// template-literal evaluation; they are JSON-encoded into the page.
const ARTIFACT_URL_SOURCE = String.raw`^https:\/\/github\.com\/[^/]+\/[^/]+\/actions\/runs\/\d+$`;
const WEB_URL_SOURCE = String.raw`^https:\/\/`;

export function dashboardHtml(version = "3.5.0") {
  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="color-scheme" content="dark"><title>OpsHub · Live Command Centre</title>
<style>
:root{--bg:#080d14;--panel:#111b28;--panel2:#0d1622;--line:#26364a;--text:#e8f0fa;--muted:#91a4bb;--cyan:#55d6c2;--green:#53d69a;--amber:#f2bd62;--red:#ff7777;--blue:#83b8ff}
*{box-sizing:border-box}body{margin:0;background:radial-gradient(ellipse at 15% 0%,#14243a 0%,var(--bg) 48%);color:var(--text);font:14px/1.5 Inter,ui-sans-serif,system-ui,sans-serif}
header{position:sticky;top:0;z-index:5;display:flex;align-items:center;gap:14px;padding:15px 22px;background:#080d14ed;border-bottom:1px solid var(--line);backdrop-filter:blur(12px);flex-wrap:wrap}
h1{font-size:18px;margin:0;letter-spacing:.02em}.sub{font-size:12px;color:var(--muted)}.spacer{flex:1}
button{background:var(--panel2);color:var(--text);border:1px solid var(--line);border-radius:9px;padding:8px 12px;cursor:pointer}button:hover{border-color:var(--cyan)}
main{max-width:1500px;margin:auto;padding:20px 22px 56px}.topline{display:flex;justify-content:space-between;align-items:center;gap:12px;flex-wrap:wrap;margin-bottom:16px}
.pill{border:1px solid var(--line);border-radius:999px;padding:3px 9px;color:var(--muted);font-size:11px;text-transform:uppercase;letter-spacing:.06em}.good{color:var(--green);border-color:#28694f}.warn{color:var(--amber);border-color:#765a2e}.bad{color:var(--red);border-color:#713d48}.unknown{color:var(--muted)}
.grid{display:grid;gap:13px}.hero{grid-template-columns:repeat(4,minmax(0,1fr))}.metrics{grid-template-columns:repeat(5,minmax(0,1fr));margin-top:13px}.cols{grid-template-columns:1.15fr .85fr;margin-top:14px}.card{background:linear-gradient(145deg,#142033,var(--panel));border:1px solid var(--line);border-radius:14px;padding:16px;min-width:0;box-shadow:0 12px 30px #0002}
.card h2{font-size:12px;color:var(--muted);text-transform:uppercase;letter-spacing:.1em;margin:0 0 12px}.big{font-size:26px;font-weight:700;letter-spacing:-.04em}.metric-label{font-size:11px;color:var(--muted)}.weather-line{display:flex;align-items:center;gap:9px}.weather-icon{font-size:25px}.small{font-size:12px;color:var(--muted)}.engine-grid{grid-template-columns:repeat(auto-fit,minmax(220px,1fr))}
.engine{border:1px solid var(--line);border-radius:11px;padding:13px;background:#0b1420}.engine-head{display:flex;justify-content:space-between;gap:8px;align-items:center}.engine-name{font-weight:650;overflow-wrap:anywhere}.bar{height:7px;background:#08111b;border-radius:20px;overflow:hidden;margin:12px 0 7px}.bar i{display:block;height:100%;width:0;background:var(--green);transition:width .35s}.bar.running i{background:var(--cyan)}.bar.warn i{background:var(--amber)}.bar.bad i{background:var(--red)}
.row{display:flex;justify-content:space-between;gap:12px;padding:9px 0;border-top:1px solid #26364a;align-items:flex-start}.row:first-child{border-top:0}.row-title{font-weight:600;overflow-wrap:anywhere}.right{text-align:right;white-space:nowrap}.scroll{max-height:360px;overflow:auto}.deal{padding:12px 0;border-top:1px solid var(--line)}.deal:first-child{border-top:0}.deal a{color:var(--blue);text-decoration:none}.deal a:hover{text-decoration:underline}.deal-meta{display:flex;gap:8px;flex-wrap:wrap;margin-top:5px}.control-row{display:flex;gap:9px;flex-wrap:wrap;align-items:center}.control-row input,.control-row select{min-width:0;background:#0b1420;color:var(--text);border:1px solid var(--line);border-radius:9px;padding:9px 11px}.control-row input{flex:1 1 220px;min-width:0;max-width:100%}.control-row select{flex:0 1 220px;min-width:0;max-width:100%}.control-row button{max-width:100%}.control-row button:disabled{opacity:.5;cursor:wait}.mini-button{border:1px solid var(--line);border-radius:8px;background:#172638;color:var(--text);padding:6px 9px;font-size:12px;cursor:pointer}.mini-button:disabled{opacity:.5;cursor:wait}.tag{font-size:11px;color:var(--muted);background:#0b1420;border:1px solid var(--line);border-radius:7px;padding:2px 7px}
table{width:100%;border-collapse:collapse;font-size:12px}th{text-align:left;color:var(--muted);font-weight:500;text-transform:uppercase;font-size:10px;letter-spacing:.08em;padding:8px;border-bottom:1px solid var(--line)}td{padding:9px 8px;border-bottom:1px solid #223146;vertical-align:top}.empty{color:var(--muted);padding:15px}.foot{color:var(--muted);font-size:11px;margin-top:10px}.view-nav{display:flex;gap:8px;overflow-x:auto;padding:2px 0 12px;scrollbar-width:thin}.view-nav button{white-space:nowrap;flex:0 0 auto}.view-nav button[aria-selected="true"]{border-color:var(--cyan);background:#173044;color:var(--cyan)}.view-panel[hidden]{display:none!important}.safety{display:flex;gap:8px;flex-wrap:wrap}.safety .tag{color:var(--green)}
@media(max-width:950px){.hero{grid-template-columns:repeat(2,minmax(0,1fr))}.metrics{grid-template-columns:repeat(3,minmax(0,1fr))}.cols{grid-template-columns:1fr}}
@media(max-width:560px){header{padding:12px 14px}main{padding:14px}.hero{grid-template-columns:1fr 1fr}.metrics{grid-template-columns:repeat(2,minmax(0,1fr))}.big{font-size:22px}.card{padding:13px}.control-row{align-items:stretch}.control-row input,.control-row select,.control-row button{flex:1 1 100%;width:100%;min-width:0}.row{gap:8px}.right{white-space:normal}}
</style></head>
<body>
<header><div><h1>OPSHUB <span style="color:var(--cyan)">/</span> COMMAND CENTRE</h1><div class="sub">ParadisLabs · live operations fabric · v${version}</div></div><span class="spacer"></span><span id="hub-pill" class="pill unknown">Connecting…</span><span id="last-refresh" class="sub">Waiting for telemetry</span><button id="refresh">Refresh ↻</button></header>
<main>
<div id="dashboard-error" class="card" role="status" hidden style="margin-bottom:14px;border-color:#713d48;color:var(--red)"></div>
<nav class="view-nav" role="tablist" aria-label="OpsHub sections"><button type="button" data-view-target="overview" role="tab" aria-selected="true">Overview</button><button type="button" data-view-target="jobs" role="tab" aria-selected="false">Jobs</button><button type="button" data-view-target="trading" role="tab" aria-selected="false">Trading &amp; ICC</button><button type="button" data-view-target="flip" role="tab" aria-selected="false">Business Flip</button><button type="button" data-view-target="publishing" role="tab" aria-selected="false">Publishing</button><button type="button" data-view-target="connections" role="tab" aria-selected="false">Connections</button></nav>
<div class="topline"><div><div class="sub" id="local-date">—</div><div class="big" id="clock">--:--:--</div><div class="sub" id="zone">Local operations time</div></div><div class="safety"><span class="tag">Publishing OFF</span><span class="tag">Live trading OFF</span><span class="tag">Purchases require approval</span></div></div>
<div class="grid hero view-panel" data-view="overview">
<section class="card"><div class="row" style="padding:0 0 8px;border:0"><h2 style="margin:0">Weather · <span id="place">Nicosia</span></h2><span class="pill unknown" id="weather-source">Checking</span></div><div class="weather-line"><span class="weather-icon" id="weather-icon">🌤</span><div><div class="big" id="temperature">—°</div><div id="weather-desc" class="small">Loading weather…</div></div></div><div class="small" id="weather-range">Today —</div><div class="foot" id="weather-updated">Weather refresh —</div></section>
<section class="card"><h2>System pulse</h2><div class="big" id="engine-count">—</div><div class="small">Connected project engines</div><div class="foot" id="engine-summary">Waiting for health signals</div></section>
<section class="card"><h2>Task completion</h2><div class="big" id="completed">—</div><div class="small">Verified completed tasks</div><div class="foot" id="task-summary">—</div></section>
<section class="card"><h2>Deal Bridge</h2><div class="big" id="deal-count">—</div><div class="small">Active tracked deals</div><div class="foot" id="deal-summary">—</div></section>
</div>
<div class="grid metrics view-panel" data-view="overview">
<section class="card"><div class="metric-label">Task records</div><div class="big" id="total-tasks">—</div></section>
<section class="card"><div class="metric-label">Running / queued</div><div class="big" id="running-tasks">—</div></section>
<section class="card"><div class="metric-label">Failed</div><div class="big" id="failed-tasks">—</div></section>
<section class="card"><div class="metric-label">Awaiting approval</div><div class="big" id="awaiting-tasks">—</div></section>
<section class="card"><div class="metric-label">Events recorded</div><div class="big" id="events-recorded">—</div></section>
</div>
<div class="card view-panel" data-view="connections" style="margin-top:14px"><h2>Engine health · all ParadisLabs projects</h2><div class="grid engine-grid" id="engines"><div class="empty">Loading connected engines…</div></div><div class="foot">A successful workflow is a workflow signal, not proof that an external runtime is healthy. Missing or older-than-48-hour workflow signals stay unknown.</div></div>
<section class="card view-panel" data-view="connections" style="margin-top:14px"><div class="row"><h2>Connections Centre</h2><span class="pill unknown" id="connections-summary">Checking</span></div><div class="small">Authorize a provider once here. OpsHub validates the grant, verifies it with a real provider call, keeps the token encrypted server-side, and every ParadisLabs project reuses the same connection. A login alone is not a connection.</div><div class="foot" id="connections-note" role="status">Nothing is started, published, traded or purchased because this page loaded.</div><div class="grid engine-grid" id="connections" style="margin-top:12px"><div class="empty">Loading provider connections…</div></div><div class="row" style="margin-top:12px;align-items:center"><div><div class="row-title">Credential storage</div><div class="small" id="connections-encryption">Checking encryption key…</div></div><span class="pill unknown" id="connections-encryption-state">Checking</span></div><div class="foot">OAuth tokens are encrypted with AES-GCM before they are written to D1 and are never sent to the browser. API-key providers keep their credential in the Worker secret store; this page only receives a status. Verify performs a real authenticated call to the provider — a present key is never treated as a working connection.</div></section>
<section class="card view-panel" data-view="jobs" style="margin-top:14px"><div class="row"><h2>Project lifecycle</h2><span class="pill unknown" id="lifecycle-summary">Checking</span></div><div class="small">Persisted operator intent, stored in D1. Pausing or stopping a project blocks new dispatches for that project only; running workflows are never cancelled automatically.</div><div class="scroll" id="lifecycle"><div class="empty">Loading project lifecycle…</div></div><div class="foot" id="lifecycle-note">Nothing is started, paused or retried because this page loaded.</div></section>
<section class="card view-panel" data-view="jobs" style="margin-top:14px"><h2>Studio launchpad</h2><div class="small" style="margin-bottom:10px">Launch an isolated, deterministic video render test in any connected studio. Test outputs are watermarked/non-publishable and never sent to social platforms.</div><div class="control-row"><select id="studio-target" aria-label="Choose studio"><option value="trendscope">TrendScope · English</option><option value="true-crime">True Crime · Turkish</option><option value="deep-history">Deep History · English</option></select><input id="studio-topic" maxlength="300" placeholder="Enter a video topic or creative brief" aria-label="Video topic"><button id="studio-launch">Run synthetic video test ↗</button></div><div class="foot" id="studio-launch-note" role="status">Synthetic mode uses no paid AI APIs. It creates a real MP4 render for QA, not a publishable episode.</div></section>
<section class="card view-panel" data-view="publishing" style="margin-top:14px"><div class="row"><h2>Publishing desk</h2><span class="pill warn">Request only</span></div><div class="small" style="margin-bottom:9px">Provider connection status · credentials are never displayed</div><div class="grid" id="publisher-status"><div class="empty">Checking publisher connections…</div></div><div class="control-row" style="margin-top:10px;gap:8px;align-items:end"><label class="small">Platform<br><select id="publish-platform" style="padding:8px;border-radius:8px;background:var(--panel);color:var(--text);border:1px solid var(--border)"><option value="youtube">YouTube</option><option value="tiktok">TikTok</option></select></label><label class="small">Channel profile key<br><input id="publish-channel" placeholder="e.g. youtube-primary" style="padding:8px;border-radius:8px;background:var(--panel);color:var(--text);border:1px solid var(--border)"></label><label class="small">Visibility<br><select id="publish-visibility" style="padding:8px;border-radius:8px;background:var(--panel);color:var(--text);border:1px solid var(--border)"><option value="private">Private (YouTube)</option><option value="unlisted">Unlisted (YouTube)</option><option value="inbox">TikTok inbox</option></select></label></div><div class="control-row" style="margin-top:10px"><button id="publish-trigger" disabled>Actual upload disabled</button></div><div id="publish-request-note" class="foot" role="status">Choose a platform profile, then use “Queue publish request” on an editorially approved episode.</div><div class="scroll" id="publish-requests"><div class="empty">No publish requests yet.</div></div><div class="foot">This records an idempotent request only. No platform upload, GitHub dispatch or external account action occurs. YouTube is limited to private/unlisted requests; TikTok is limited to inbox upload. Public posting and TikTok Direct Post remain disabled.</div></section>
<div class="grid cols view-panel" data-view="flip">
<section class="card"><div class="row"><h2>Business Flip · live deal pipeline</h2><button id="sync-flip">Sync saved deals ↻</button></div><div class="scroll" id="deals"><div class="empty">Loading deal events…</div></div><div class="foot" id="flip-sync-note">Sync imports saved deals only; marketplace discovery and purchases are not triggered.</div></section>
</div>
<section class="card view-panel" data-view="jobs" style="margin-top:14px"><h2>Recent operations</h2><div class="scroll" id="activity"><div class="empty">Loading activity…</div></div></section>
<div class="grid cols view-panel" data-view="jobs">
<section class="card"><h2>Production engines</h2><div class="scroll" id="productions"><div class="empty">Loading production jobs…</div></div></section>
<section class="card"><h2>Upcoming reminders</h2><div class="scroll" id="reminders"><div class="empty">Loading reminders…</div></div><div class="foot" id="reminder-note"></div></section>
</div>
<section class="card view-panel" data-view="connections" style="margin-top:14px"><h2>Operational safeguards</h2><div class="safety" id="safety"><span class="tag">No public publishing</span><span class="tag">No live orders</span><span class="tag">No unattended purchases</span></div><div class="row" style="margin-top:12px;align-items:center"><div><div class="row-title" id="global-stop-state">Checking global stop…</div><div class="foot" id="global-stop-note">Emergency stop blocks new dispatches. It does not automatically cancel workflows already running.</div></div><button id="stop-all" style="border-color:#ef6464;color:#ef6464">Emergency stop</button><button id="resume-all" hidden>Resume manual controls</button></div><div class="foot">Resume only unlocks manual dispatch; it never starts jobs automatically.</div></section>
<section class="card view-panel" data-view="trading" style="margin-top:14px"><div class="row"><h2>ICC · trading research status</h2><button id="icc-run">Run ICC shadow scan ↗</button></div><div id="icc-status" class="row"><span class="small">Waiting for workflow telemetry…</span></div><div class="foot">ICC remains in research, shadow, and paper mode. This view reports the engine workflow signal only; it is not a live quote, trade recommendation, broker connection, or execution control.</div></section>
</main>
<script>
(function(){
  "use strict";
  var snapshot=null,loading=false,reloadQueued=false;
  function byId(id){return document.getElementById(id);}
  function showView(name){var selected=document.querySelector('[data-view-target="'+name+'"]');if(!selected)return;document.querySelectorAll("[data-view]").forEach(function(panel){panel.hidden=panel.getAttribute("data-view")!==name;});document.querySelectorAll("[data-view-target]").forEach(function(button){var active=button===selected;button.setAttribute("aria-selected",active?"true":"false");button.tabIndex=active?0:-1;});}
  function renderIccStatus(engines){var host=byId("icc-status");host.textContent="";var engine=(engines||[]).find(function(item){return item.repo==="icc-engine";});if(!engine){host.appendChild(node("span","pill unknown","UNKNOWN"));host.appendChild(node("span","small","No ICC workflow signal received yet."));return;}var cls=statusClass(engine.state,engine.result,engine.updated_at,true);host.appendChild(node("span","pill "+cls,engine.result||engine.state||"unknown"));host.appendChild(node("span","small","Last workflow update: "+ago(engine.updated_at?Date.parse(engine.updated_at)/1000:null)));if(engine.url){var link=node("a","small","Open ICC workflow ↗");link.href=engine.url;link.target="_blank";link.rel="noopener noreferrer";host.appendChild(link);}}
  function node(tag,cls,text){var n=document.createElement(tag);if(cls)n.className=cls;if(text!==undefined&&text!==null)n.textContent=String(text);return n;}
  function number(v){return new Intl.NumberFormat().format(Number(v)||0);}
  function ago(ts){if(!ts)return "No activity";var s=Math.max(0,Math.floor(Date.now()/1000-Number(ts)));if(s<60)return s+"s ago";if(s<3600)return Math.floor(s/60)+"m ago";if(s<86400)return Math.floor(s/3600)+"h ago";return Math.floor(s/86400)+"d ago";}
  function money(v){return v==null?"—":"$"+Number(v).toLocaleString(undefined,{maximumFractionDigits:0});}
  var clockLocation=null,telemetry=null,weatherState=null;
  // The clock is deliberately independent: it renders from the device clock and
  // the pinned Europe/Nicosia zone before, during and after any telemetry call.
  function clock(){var tz=(clockLocation&&clockLocation.timezone)||"Europe/Nicosia";var place=(clockLocation&&clockLocation.place)||"Nicosia";var now=new Date();try{byId("clock").textContent=new Intl.DateTimeFormat("en-US",{timeZone:tz,hour:"2-digit",minute:"2-digit",second:"2-digit",hour12:false}).format(now);byId("local-date").textContent=new Intl.DateTimeFormat("en-US",{timeZone:tz,weekday:"long",year:"numeric",month:"long",day:"numeric"}).format(now);byId("zone").textContent=place+" · "+tz+(telemetry?"":" · clock runs without telemetry");}catch(_){byId("clock").textContent=now.toLocaleTimeString();byId("zone").textContent="Device local time · clock runs without telemetry";}}
  function weatherCode(code){if(code===0)return ["☀️","Clear"];if(code<=2)return ["🌤","Partly cloudy"];if(code===3)return ["☁️","Overcast"];if(code===45||code===48)return ["🌫","Fog"];if(code>=51&&code<=67)return ["🌧","Rain / showers"];if(code>=71&&code<=77)return ["🌨","Snow"];if(code>=80&&code<=82)return ["🌦","Showers"];if(code>=95)return ["⛈","Thunderstorm"];return ["🌡","Conditions reported"];}
  function statusClass(state,result,updatedAt,engineSignal){if(engineSignal){if(!updatedAt)return "unknown";var sec=Number(updatedAt);if(!Number.isFinite(sec)||sec>1e12)sec=Date.parse(updatedAt)/1000;if(!Number.isFinite(sec)||Date.now()/1000-sec>172800)return result==="failure"||result==="timed_out"?"bad":"unknown";}if(state==="in_progress"||state==="queued"||["running","accepted","dispatched","awaiting_approval","quality_review","approved"].includes(result))return "warn";if(["success","complete","completed"].includes(result))return "good";if(["failure","failed","dispatch_failed","timed_out","cancelled","blocked"].includes(result)||state==="error")return "bad";if(result==="recorded")return "good";return "unknown";}
  function renderEngines(data){var host=byId("engines");host.textContent="";var list=[{repo:"opshub",state:"online",result:"success",updated_at:data.generated_at,url:null,last_activity:data.generated_at}].concat(data.engines||[]);var good=0,running=0,failed=0;
    list.forEach(function(e){var cls=statusClass(e.state,e.result,e.updated_at,true);if(cls==="good")good++;else if(cls==="warn")running++;else if(cls==="bad")failed++;var card=node("div","engine");var head=node("div","engine-head");head.appendChild(node("span","engine-name",e.repo));var label=cls==="unknown"&&e.result==="success"?"stale":(e.result||e.state||"unknown");head.appendChild(node("span","pill "+cls,label));card.appendChild(head);var bar=node("div","bar "+cls);var fill=node("i");fill.style.width=cls==="good"?"100%":cls==="warn"?"62%":cls==="bad"?"12%":"0%";bar.appendChild(fill);card.appendChild(bar);card.appendChild(node("div","small","Workflow: "+(e.state||"unknown")+" · "+ago(e.updated_at?Date.parse(e.updated_at)/1000:null)));card.appendChild(node("div","small","OpsHub activity: "+ago(e.last_activity)));if(e.url){var a=node("a","small","Open latest workflow ↗");a.href=e.url;a.target="_blank";a.rel="noopener noreferrer";card.appendChild(a);}if(e.controls_enabled&&e.run_id&&["queued","in_progress","waiting","requested","pending"].includes(e.state)){var cancel=node("button","mini-button","Cancel workflow");cancel.type="button";cancel.addEventListener("click",function(){controlWorkflow(e.repo,e.run_id,"cancel",cancel);});card.appendChild(cancel);}else if(e.controls_enabled&&e.run_id&&e.state==="completed"&&["failure","timed_out"].includes(e.result)){var retry=node("button","mini-button","Retry failed jobs");retry.type="button";retry.addEventListener("click",function(){controlWorkflow(e.repo,e.run_id,"retry",retry);});card.appendChild(retry);}host.appendChild(card);});
    byId("engine-count").textContent=list.length;byId("engine-summary").textContent=good+" healthy workflow signals · "+running+" running · "+failed+" failed";
  }
  function controlWorkflow(repo,runId,action,button){var label=button.textContent;button.disabled=true;button.textContent=action==="cancel"?"Cancelling…":"Retrying…";requestJson("/dashboard/workflows/"+encodeURIComponent(repo)+"/"+encodeURIComponent(runId)+"/"+action,{method:"POST",headers:{accept:"application/json"}}).then(function(d){button.textContent=d.message||"Request accepted";load();}).catch(function(e){button.textContent=action==="cancel"?"Cancel workflow":"Retry failed jobs";button.disabled=false;showDashboardError(e.message);});}
  function renderDeals(deals){var host=byId("deals");host.textContent="";var active=deals.filter(function(d){return !["won","lost","closed"].includes(String(d.status).toLowerCase());});byId("deal-count").textContent=active.length;byId("deal-summary").textContent=deals.length+" deals in event history · "+(deals.filter(function(d){return d.status==="won";}).length)+" won";
    if(!deals.length){host.appendChild(node("div","empty","No Flip deal events have reached OpsHub yet."));return;}
    deals.forEach(function(d){var item=node("div","deal");var title=node("div","row-title",d.title||d.deal_id);if(d.url&&new RegExp(${JSON.stringify(WEB_URL_SOURCE)},"i").test(d.url)){var a=node("a","row-title",d.title||d.deal_id);a.href=d.url;a.target="_blank";a.rel="noopener noreferrer";item.appendChild(a);}else item.appendChild(title);var meta=node("div","deal-meta");meta.appendChild(node("span","tag",String(d.status||"found").toUpperCase()));meta.appendChild(node("span","tag","Ask "+money(d.asking)));if(d.est_spread!=null)meta.appendChild(node("span","tag","Est. spread "+money(d.est_spread)));if(d.max_offer!=null)meta.appendChild(node("span","tag","Max offer "+money(d.max_offer)));if(d.city)meta.appendChild(node("span","tag",d.city));item.appendChild(meta);item.appendChild(node("div","small","Updated "+ago(d.updated_at)));host.appendChild(item);});
  }
  function renderActivity(tasks){var host=byId("activity");host.textContent="";var rows=tasks.recent||[];if(!rows.length){host.appendChild(node("div","empty","No task events recorded yet."));return;}rows.forEach(function(t){var row=node("div","row");var left=node("div","");left.appendChild(node("div","row-title",t.service+" · "+t.kind));left.appendChild(node("div","small",t.detail||t.id));row.appendChild(left);var right=node("div","right");right.appendChild(node("span","pill "+statusClass("",t.status),t.status));right.appendChild(node("div","small",ago(t.updated_at)));row.appendChild(right);host.appendChild(row);});}
  function approveProduction(id,button){button.disabled=true;button.textContent="Approving…";requestJson("/dashboard/jobs/"+encodeURIComponent(id)+"/approve",{method:"POST",headers:{accept:"application/json"}}).then(function(d){byId("activity").prepend(node("div","small",d.message));load();}).catch(function(e){byId("activity").prepend(node("div","small","Approval blocked: "+e.message));button.disabled=false;button.textContent="Approve next stage";});}
  function renderProductions(rows){var host=byId("productions");host.textContent="";if(!rows.length){host.appendChild(node("div","empty","No studio production jobs recorded."));return;}rows.forEach(function(p){var row=node("div","row");var left=node("div","");left.appendChild(node("div","row-title",p.topic||p.job_id));left.appendChild(node("div","small",p.studio+" · "+p.stage+" · "+(Number(p.progress)||0)+"%"));if(p.output&&new RegExp(${JSON.stringify(ARTIFACT_URL_SOURCE)}).test(p.output)){var a=node("a","small","Open video artifact ↗");a.href=p.output;a.target="_blank";a.rel="noopener noreferrer";left.appendChild(a);}var qa=p.qa||{};if(["quality_review","awaiting_approval"].includes(p.status)){if(qa.synthetic===true||qa.publishable!==true){left.appendChild(node("div","small","Synthetic / not cleared for publishing · approval disabled"));}else if(qa.verdict==="pass"&&!(qa.blocking_failures||[]).length){var btn=node("button","mini-button","Approve next stage");btn.type="button";btn.addEventListener("click",function(){approveProduction(p.job_id,btn);});left.appendChild(btn);}else{left.appendChild(node("div","small","Waiting for passing QA"));}}else if(p.status==="approved"){left.appendChild(node("div","small","Editorially approved · actual upload remains disabled"));}if(["approved","complete"].includes(p.status)&&p.approved_at&&qa.verdict==="pass"&&qa.synthetic!==true&&qa.publishable===true&&p.output){var requestBtn=node("button","mini-button","Queue publish request");requestBtn.type="button";requestBtn.addEventListener("click",function(){requestPublish(p.job_id,requestBtn);});left.appendChild(requestBtn);}row.appendChild(left);row.appendChild(node("span","pill "+statusClass("",p.status),p.status));host.appendChild(row);});}
  function renderReminders(rows){var host=byId("reminders");host.textContent="";if(!rows.length){host.appendChild(node("div","empty","No upcoming reminders."));return;}rows.forEach(function(r){var row=node("div","row");row.appendChild(node("span","",r.text));row.appendChild(node("span","small right",new Date(Number(r.due_at)*1000).toLocaleString()));host.appendChild(row);});byId("reminder-note").textContent=rows.length+" active reminders";}
  function requestPublish(jobId,button){var platform=byId("publish-platform").value;var channel=byId("publish-channel").value.trim();var visibility=byId("publish-visibility").value;var note=byId("publish-request-note");if(!channel){note.textContent="Enter a channel profile key before queueing a request.";byId("publish-channel").focus();return;}button.disabled=true;var label=button.textContent;button.textContent="Queueing…";requestJson("/dashboard/publish-request",{method:"POST",headers:{"content-type":"application/json",accept:"application/json"},body:JSON.stringify({job_id:jobId,platform:platform,channel_key:channel,visibility:visibility})}).then(function(d){note.textContent=(d.message||"Publish request recorded.")+" Request: "+(d.request&&d.request.id||"existing");load();}).catch(function(e){note.textContent="Request failed: "+e.message;}).finally(function(){button.disabled=false;button.textContent=label;});}
  function renderPublishing(p){var host=byId("publisher-status");host.textContent="";var providers=p.providers||{};[["youtube","YouTube"],["tiktok","TikTok"],["instagram","Instagram"],["postiz","Postiz"]].forEach(function(item){var row=node("div","row");row.appendChild(node("span","row-title",item[1]));var connected=providers[item[0]]===true;row.appendChild(node("span","pill "+(connected?"good":"unknown"),connected?"credentials present":"not connected"));host.appendChild(row);});byId("publish-trigger").disabled=true;byId("publish-trigger").textContent="Actual upload disabled";var list=byId("publish-requests");list.textContent="";var requests=p.requests||[];if(!requests.length){list.appendChild(node("div","empty","No publish requests yet."));return;}requests.forEach(function(r){var row=node("div","row");var left=node("div","");left.appendChild(node("div","row-title",r.platform+" · "+r.channel_key+" · "+r.visibility));left.appendChild(node("div","small",r.studio+" · episode "+r.episode_id+" · "+new Date(Number(r.created_at)*1000).toLocaleString()));if(r.last_error)left.appendChild(node("div","small",r.last_error));row.appendChild(left);row.appendChild(node("span","pill warn",r.status));list.appendChild(row);});}

  function lifecycleAction(id,action,button){var note=byId("lifecycle-note");button.disabled=true;var label=button.textContent;button.textContent="Saving…";requestJson("/dashboard/lifecycle/"+encodeURIComponent(id),{method:"POST",headers:{"content-type":"application/json",accept:"application/json"},body:JSON.stringify({action:action})}).then(function(d){note.textContent=d.message||"Operator intent saved.";loadLifecycle();}).catch(function(e){note.textContent="Lifecycle update failed: "+e.message;}).finally(function(){button.disabled=false;button.textContent=label;});}
  function recoverStale(id,button){var note=byId("lifecycle-note");button.disabled=true;var label=button.textContent;button.textContent="Recovering…";requestJson("/dashboard/lifecycle/"+encodeURIComponent(id)+"/recover",{method:"POST",headers:{accept:"application/json"}}).then(function(d){note.textContent=d.message||"Recovery finished.";loadLifecycle();}).catch(function(e){note.textContent="Recovery failed: "+e.message;}).finally(function(){button.disabled=false;button.textContent=label;});}
  function renderLifecycle(life){var host=byId("lifecycle");host.textContent="";var rows=(life&&life.projects)||[];var summary=(life&&life.summary)||{};var pill=byId("lifecycle-summary");
    if(!rows.length){pill.className="pill unknown";pill.textContent="Unavailable";host.appendChild(node("div","empty","Project lifecycle state is unavailable."));return;}
    var states=summary.states||{};pill.className="pill "+((summary.stale||0)>0?"bad":(states.paused||states.stopped)?"warn":"good");pill.textContent=(summary.stale||0)>0?summary.stale+" stale job(s)":((states.paused||0)+(states.stopped||0))+" held · "+(states.running||0)+" running";
    rows.forEach(function(p){var row=node("div","row");var left=node("div","");left.appendChild(node("div","row-title",p.label||p.id));if(p.role)left.appendChild(node("div","small",p.role));var meta=node("div","deal-meta");meta.appendChild(node("span","tag",p.id));meta.appendChild(node("span","tag",(p.active_jobs||0)+" active"));if(p.failed_jobs)meta.appendChild(node("span","tag",p.failed_jobs+" failed"));if((p.stale_jobs||[]).length)meta.appendChild(node("span","tag",p.stale_jobs.length+" stale"));left.appendChild(meta);
      var changed=p.intent&&p.intent.changed_at?new Date(Number(p.intent.changed_at)*1000).toLocaleString():"never";left.appendChild(node("div","small","Intent since "+changed+(p.intent&&p.intent.reason?" · "+p.intent.reason:"")));
      if(p.capabilities){var gaps=(p.capabilities.required_missing||[]).concat((p.capabilities.any_of_missing||[]).map(function(g){return g.join(" or ");}));left.appendChild(node("div","small",p.capabilities.ready?"All required provider connections are verified":("Unverified providers: "+gaps.join(", "))));}
      var controls=node("div","deal-meta");
      if(p.state==="running"){controls.appendChild(lifecycleButton(p.id,"pause","Pause","mini-button"));controls.appendChild(lifecycleButton(p.id,"stop","Stop","mini-button"));}
      else if(p.state==="paused"){controls.appendChild(lifecycleButton(p.id,"resume","Resume","mini-button"));controls.appendChild(lifecycleButton(p.id,"stop","Stop","mini-button"));}
      else {controls.appendChild(lifecycleButton(p.id,"start","Start","mini-button"));}
      if((p.stale_jobs||[]).length){var rec=node("button","mini-button","Recover "+p.stale_jobs.length+" stale");rec.type="button";rec.addEventListener("click",function(){recoverStale(p.id,rec);});controls.appendChild(rec);}
      left.appendChild(controls);row.appendChild(left);row.appendChild(node("span","pill "+(p.state==="running"?"good":p.state==="paused"?"warn":"bad"),p.state));host.appendChild(row);});
  }
  function lifecycleButton(id,action,label,cls){var b=node("button",cls,label);b.type="button";b.addEventListener("click",function(){lifecycleAction(id,action,b);});return b;}
  function loadLifecycle(){requestJson("/dashboard/lifecycle",{cache:"no-store",headers:{accept:"application/json"}}).then(renderLifecycle).catch(function(e){byId("lifecycle-summary").className="pill bad";byId("lifecycle-summary").textContent="Unavailable";byId("lifecycle").textContent="Could not read project lifecycle state: "+e.message;byId("lifecycle-note").textContent="No project state is being assumed.";});}
  function renderSafety(s){var stopped=!!(s&&s.global_stop);byId("global-stop-state").textContent=stopped?"GLOBAL STOP ACTIVE":"Manual dispatch unlocked";byId("global-stop-state").style.color=stopped?"#ef6464":"var(--text)";byId("global-stop-note").textContent=stopped?"New engine dispatches are blocked. Running workflows are not automatically cancelled.":"Emergency stop blocks new dispatches. It does not automatically cancel workflows already running.";byId("stop-all").hidden=stopped;byId("resume-all").hidden=!stopped;byId("sync-flip").disabled=stopped;byId("studio-launch").disabled=stopped;}
  function render(d){snapshot=d;telemetry=d;clock();
    byId("place").textContent=d.location.place||"Configured location";var t=d.tasks||{};byId("completed").textContent=number(t.completed);byId("task-summary").textContent=number(t.running)+" running · "+number(t.failed)+" failed · "+number(t.awaiting)+" awaiting";byId("total-tasks").textContent=number(t.total);byId("running-tasks").textContent=number(t.running);byId("failed-tasks").textContent=number(t.failed);byId("awaiting-tasks").textContent=number(t.awaiting);byId("events-recorded").textContent=number(t.recordedEvents);renderEngines(d);renderIccStatus(d.engines||[]);renderDeals(d.deals||[]);renderActivity(t);renderProductions(d.productions||[]);renderLifecycle(d.lifecycle||{});renderReminders(d.reminders||[]);renderPublishing(d.publishing||{});renderSafety(d.safety||{});byId("hub-pill").className="pill good";byId("hub-pill").textContent="Hub live";byId("last-refresh").textContent="Updated "+new Date(Number(d.generated_at)*1000).toLocaleTimeString();}
  function requestJson(path,options){var controller=new AbortController();var timer=setTimeout(function(){controller.abort();},15000);var config=Object.assign({credentials:"same-origin"},options||{});config.signal=controller.signal;return fetch(path,config).then(function(r){return r.text().then(function(raw){var data={};try{data=raw?JSON.parse(raw):{};}catch(_){throw new Error("Server returned a non-JSON response (HTTP "+r.status+").");}if(!r.ok){var message=data.error||data.message||("HTTP "+r.status);if(r.status===401||r.status===503)message="Dashboard authentication/configuration failed: "+message;throw new Error(message);}return data;});}).finally(function(){clearTimeout(timer);});}
  function showDashboardError(message){var banner=byId("dashboard-error");banner.hidden=false;banner.textContent="Dashboard refresh failed: "+message+" · Existing data is being kept. Use Refresh to retry.";}
  function showOfflineState(){var waiting="Unavailable — waiting for the first successful data response";byId("completed").textContent="—";byId("task-summary").textContent="Operational metrics unavailable";["total-tasks","running-tasks","failed-tasks","awaiting-tasks","events-recorded","engine-count","deal-count"].forEach(function(id){byId(id).textContent="—";});["engine-summary","deal-summary"].forEach(function(id){byId(id).textContent=waiting;});["engines","deals","activity","productions","reminders","publish-requests","safety"].forEach(function(id){byId(id).textContent=waiting;});byId("publisher-status").textContent="Publishing status unavailable";byId("connections").textContent=waiting;byId("global-stop-state").textContent="Control state unavailable — do not assume any change";byId("last-refresh").textContent="No successful telemetry received yet";}

  var weatherTimer=null;
  function renderWeather(view){
    var w=view&&view.observation;
    var pill=byId("weather-source");
    if(view&&view.available&&w&&w.today){
      var cur=w.cur||{};
      var code=cur.weather_code!=null?cur.weather_code:w.today.code;
      var meta=weatherCode(Number(code));
      byId("weather-icon").textContent=meta[0];
      byId("temperature").textContent=Math.round(cur.temperature_2m!=null?cur.temperature_2m:w.today.max)+"°C";
      byId("weather-desc").textContent=meta[1]+" · wind "+Math.round(cur.wind_speed_10m||0)+" km/h";
      byId("weather-range").textContent="Today "+Math.round(w.today.min)+"° / "+Math.round(w.today.max)+"° · rain "+(w.today.rain==null?"—":w.today.rain)+"%";
      byId("place").textContent=view.place||w.place||"Nicosia";
      if(view.state==="cached"){pill.className="pill warn";pill.textContent="Cached";byId("weather-updated").textContent="Last observation "+ago(view.updated_at)+" · "+(view.reason||"live weather unavailable");}
      else{pill.className="pill good";pill.textContent="Live";byId("weather-updated").textContent="Weather refreshed "+(view.age_s>90?ago(view.updated_at):"just now")+" · Open-Meteo";}
    }else{
      byId("weather-icon").textContent="⛅";
      byId("temperature").textContent="—";
      byId("weather-desc").textContent="Weather unavailable";
      byId("weather-range").textContent=(view&&view.reason)||"Open-Meteo could not be reached";
      byId("weather-updated").textContent="Independent of telemetry · retrying automatically";
      pill.className="pill bad";pill.textContent="Offline";
    }
  }
  function loadWeather(){
    if(weatherTimer){clearTimeout(weatherTimer);weatherTimer=null;}
    requestJson("/dashboard/weather",{cache:"no-store",headers:{accept:"application/json"}}).then(function(d){
      clockLocation=d.location||null;renderWeather(d.weather||{});clock();
      weatherTimer=setTimeout(loadWeather,120000);
    }).catch(function(e){
      renderWeather({available:false,reason:"weather service unreachable ("+e.message+")"});
      weatherTimer=setTimeout(loadWeather,60000);
    });
  }
  function connStateClass(state){if(state==="verified")return "good";if(state==="connected"||state==="available"||state==="ready")return "warn";if(state==="blocked"||state==="error"||state==="reauth_required")return "bad";return "unknown";}
  function connStateLabel(p){var labels={verified:"verified",connected:"authorized · unverified",reauth_required:"reauthorization required",error:"verification failed",available:"ready to connect",ready:"ready to verify",blocked:"blocked",not_configured:"setup required"};return labels[p.state]||p.state;}
  function connButton(label,handler,disabled,title){var b=node("button","mini-button",label);b.type="button";if(title)b.title=title;if(disabled){b.disabled=true;}else{b.addEventListener("click",handler);}return b;}
  function connectionCard(p){
    var card=node("div","engine");
    var head=node("div","engine-head");
    head.appendChild(node("div","engine-name",p.name));
    head.appendChild(node("span","pill "+connStateClass(p.state),connStateLabel(p)));
    card.appendChild(head);
    card.appendChild(node("div","small",p.summary||""));
    var meta=node("div","deal-meta");meta.style.marginTop="7px";
    (p.capabilities||[]).forEach(function(c){meta.appendChild(node("span","tag",c));});
    if(p.account)meta.appendChild(node("span","tag","account: "+p.account));
    card.appendChild(meta);
    if((p.consumers||[]).length)card.appendChild(node("div","small","Consumed by: "+p.consumers.join(", ")));
    card.appendChild(node("div","small",p.last_verified_at?"Last verified "+new Date(Number(p.last_verified_at)*1000).toLocaleString():"No successful provider verification yet"));
    if((p.missing_env||[]).length)card.appendChild(node("div","small","Missing requirements: "+p.missing_env.join(", ")));
    if(p.reason)card.appendChild(node("div","small",p.reason));
    if(p.blocked)card.appendChild(node("div","small","Limitation: "+p.blocked));
    var details=document.createElement("details");
    var summary=document.createElement("summary");summary.className="small";summary.textContent="Permissions, scopes and setup";
    details.appendChild(summary);
    details.appendChild(node("div","small","Permissions: "+((p.permissions||[]).join("; ")||"none declared")));
    if((p.scopes||[]).length)details.appendChild(node("div","small","Requested scopes: "+p.scopes.join(" ")));
    if((p.granted_scopes||[]).length)details.appendChild(node("div","small","Granted scopes: "+p.granted_scopes.join(" ")));
    if(p.callback_url)details.appendChild(node("div","small","Redirect URI to register: "+p.callback_url));
    (p.setup||[]).forEach(function(step,i){details.appendChild(node("div","small",(i+1)+". "+step));});
    if(p.docs){var link=node("a","small","Provider setup ↗");link.href=p.docs;link.target="_blank";link.rel="noopener noreferrer";details.appendChild(link);}
    card.appendChild(details);
    var actions=node("div","deal-meta");actions.style.marginTop="9px";
    actions.appendChild(connButton(p.mode==="oauth"?"Connect":p.keyless?"Keyless":"Setup",function(){
      var note=byId("connections-note");
      if(p.mode==="oauth"&&p.can_connect){note.textContent="Redirecting to "+p.name+" to authorize…";location.assign("/dashboard/connections/"+encodeURIComponent(p.id)+"/start");return;}
      note.textContent=p.connect_hint||("Add "+((p.env||[]).join(", "))+" in Cloudflare → Workers → Settings → Variables and Secrets.");
    },!(p.can_connect||p.mode==="secret"),p.mode==="secret"?"Server-side secret: the value is never entered here":"")); 
    actions.appendChild(connButton("Verify",function(){connectionAction(p.id,"verify",this,"Verifying "+p.name+" with a live provider call…");},!p.can_verify));
    if(p.state==="reauth_required"){
      actions.appendChild(connButton("Reauthorize",function(){location.assign("/dashboard/connections/"+encodeURIComponent(p.id)+"/start");},!p.can_connect));
    }else{
      actions.appendChild(connButton("Disconnect",function(){
        if(!window.confirm("Revoke and remove the "+p.name+" connection?"))return;
        connectionAction(p.id,"disconnect",this,"Revoking "+p.name+"…");
      },!p.can_disconnect,"Revokes at the provider when supported, then deletes the stored grant"));
    }
    card.appendChild(actions);
    return card;
  }
  function renderConnections(data){
    var host=byId("connections");host.textContent="";
    var list=(data&&data.providers)||[];
    if(!list.length){host.appendChild(node("div","empty","No providers are registered."));}
    list.forEach(function(p){host.appendChild(connectionCard(p));});
    var projects=(data&&data.projects)||[];
    var incomplete=projects.filter(function(p){return !p.ready;});
    if(incomplete.length){
      var gaps=incomplete.map(function(p){var missing=(p.required_missing||[]).concat((p.any_of_missing||[]).map(function(g){return g.join(" or ");}));return p.label+" ("+missing.join(", ")+")";});
      host.appendChild(node("div","small","Projects with unverified requirements: "+gaps.join("; ")));
    }
    var s=(data&&data.summary)||{};
    var pill=byId("connections-summary");
    var blocked=(s.blocked||[]).length, verified=(s.verified||[]).length;
    pill.className="pill "+(blocked?"bad":verified?"good":"warn");
    pill.textContent=verified+" verified · "+(s.ready||[]).length+" ready · "+(s.not_configured||[]).length+" need setup"+(blocked?" · "+blocked+" blocked":"");
    var enc=(data&&data.encryption)||{};
    byId("connections-encryption").textContent=enc.configured?"CONNECTIONS_ENCRYPTION_KEY is set: tokens are AES-GCM encrypted in D1 before storage.":(enc.reason||"Encryption key status unknown");
    var es=byId("connections-encryption-state");es.className="pill "+(enc.configured?"good":"bad");es.textContent=enc.configured?"encrypted":"not configured";
  }
  function loadConnections(){
    requestJson("/dashboard/connections",{cache:"no-store",headers:{accept:"application/json"}}).then(renderConnections).catch(function(e){
      byId("connections-summary").className="pill bad";byId("connections-summary").textContent="Unavailable";
      byId("connections").textContent="Could not read connection state: "+e.message;
      byId("connections-note").textContent="No connection is being assumed.";
    });
  }
  function connectionAction(id,action,button,noteText){
    var note=byId("connections-note");
    var label=button.textContent;
    button.disabled=true;button.textContent=action==="verify"?"Verifying…":"Revoking…";
    note.textContent=noteText;
    requestJson("/dashboard/connections/"+encodeURIComponent(id)+"/"+action,{method:"POST",headers:{accept:"application/json"}}).then(function(d){
      note.textContent=d.message||d.detail||(action==="verify"?"Provider verified.":"Connection removed.");
      loadConnections();
    }).catch(function(e){
      note.textContent=(action==="verify"?"Verification failed: ":"Disconnect failed: ")+e.message;
      loadConnections();
    }).finally(function(){button.disabled=false;button.textContent=label;});
  }

  function load(){loadWeather();loadConnections();if(loading){reloadQueued=true;return;}loading=true;byId("hub-pill").className="pill warn";byId("hub-pill").textContent=snapshot?"Refreshing":"Connecting…";requestJson("/dashboard/data",{cache:"no-store",headers:{accept:"application/json"}}).then(function(d){render(d);telemetry=d;byId("dashboard-error").hidden=true;loadLifecycle();}).catch(function(e){byId("hub-pill").className="pill bad";byId("hub-pill").textContent=snapshot?"Stale data":"Connection failed";showDashboardError((e.name==="AbortError"?"The dashboard API timed out after 15 seconds":e.message)+" · weather and clock keep running independently");if(!snapshot)showOfflineState();}).finally(function(){loading=false;if(reloadQueued){reloadQueued=false;load();}});}
  function syncFlip(){var b=byId("sync-flip"),note=byId("flip-sync-note");b.disabled=true;b.textContent="Queueing…";note.textContent="Requesting saved-deal sync — no marketplace scan will run.";requestJson("/dashboard/sync/flip",{method:"POST",headers:{accept:"application/json"}}).then(function(d){note.textContent=d.message||(d.deduplicated?"A sync is already queued.":"Saved-deal sync queued.");load();}).catch(function(e){note.textContent="Sync failed: "+e.message;}).finally(function(){b.disabled=false;b.textContent="Sync saved deals ↻";});}
  function launchStudio(){var b=byId("studio-launch"),note=byId("studio-launch-note"),studio=byId("studio-target").value,topic=byId("studio-topic").value.trim();if(!topic){note.textContent="Add a topic before launching the test.";byId("studio-topic").focus();return;}b.disabled=true;b.textContent="Dispatching…";note.textContent="Creating isolated render job and dispatching to GitHub Actions…";requestJson("/dashboard/produce",{method:"POST",headers:{"content-type":"application/json",accept:"application/json"},body:JSON.stringify({studio:studio,topic:topic})}).then(function(d){note.textContent=(d.message||"Synthetic render queued.")+" Job: "+d.job_id;load();}).catch(function(e){note.textContent="Launch failed: "+e.message;}).finally(function(){b.disabled=false;b.textContent="Run synthetic video test ↗";});}
  function setGlobalStop(path){var a=byId("stop-all"),b=byId("resume-all");a.disabled=true;b.disabled=true;requestJson(path,{method:"POST",headers:{accept:"application/json"}}).then(function(d){byId("global-stop-note").textContent=d.message||"Control state updated.";load();}).catch(function(e){byId("global-stop-note").textContent="Control update failed: "+e.message;}).finally(function(){a.disabled=false;b.disabled=false;});}
  document.querySelectorAll("[data-view-target]").forEach(function(button){button.addEventListener("click",function(){showView(button.getAttribute("data-view-target"));});});showView("overview");
  (function connectionBootstrap(){
    try{
      var params=new URLSearchParams(location.search);
      var id=params.get("connection");
      if(!id)return;
      showView("connections");
      var result=params.get("result")||"";
      var message=params.get("message")||"";
      var note=byId("connections-note");
      note.textContent=(result==="error"?"Connection failed: ":"Connection updated: ")+message;
      note.style.color=result==="error"?"#ff7777":"#53d69a";
      history.replaceState({},"","/dashboard");
    }catch(_){}
  })();
  byId("refresh").addEventListener("click",load);byId("icc-run").addEventListener("click",function(){var b=byId("icc-run");b.disabled=true;b.textContent="Dispatching…";requestJson("/dashboard/icc/run",{method:"POST",headers:{accept:"application/json"}}).then(function(d){b.textContent=d.message||"Dispatched";load();}).catch(function(e){b.textContent="Run ICC shadow scan ↗";showDashboardError(e.message);}).finally(function(){b.disabled=false;});});byId("sync-flip").addEventListener("click",syncFlip);byId("studio-launch").addEventListener("click",launchStudio);byId("stop-all").addEventListener("click",function(){setGlobalStop("/dashboard/stop");});byId("resume-all").addEventListener("click",function(){setGlobalStop("/dashboard/resume");});clock();load();setInterval(load,30000);setInterval(clock,1000);
})();
</script></body></html>`;
}
