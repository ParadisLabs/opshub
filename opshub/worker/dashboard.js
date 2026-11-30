/**
 * OpsHub Live Command Centre.
 * Read-only browser surface: all privileged actions remain behind signed routes.
 * Dynamic content is inserted with textContent; no untrusted HTML is rendered.
 */
export function dashboardHtml(version = "3.4.0") {
  return \`<!DOCTYPE html>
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
.row{display:flex;justify-content:space-between;gap:12px;padding:9px 0;border-top:1px solid #26364a;align-items:flex-start}.row:first-child{border-top:0}.row-title{font-weight:600;overflow-wrap:anywhere}.right{text-align:right;white-space:nowrap}.scroll{max-height:360px;overflow:auto}.deal{padding:12px 0;border-top:1px solid var(--line)}.deal:first-child{border-top:0}.deal a{color:var(--blue);text-decoration:none}.deal a:hover{text-decoration:underline}.deal-meta{display:flex;gap:8px;flex-wrap:wrap;margin-top:5px}.tag{font-size:11px;color:var(--muted);background:#0b1420;border:1px solid var(--line);border-radius:7px;padding:2px 7px}
table{width:100%;border-collapse:collapse;font-size:12px}th{text-align:left;color:var(--muted);font-weight:500;text-transform:uppercase;font-size:10px;letter-spacing:.08em;padding:8px;border-bottom:1px solid var(--line)}td{padding:9px 8px;border-bottom:1px solid #223146;vertical-align:top}.empty{color:var(--muted);padding:15px}.foot{color:var(--muted);font-size:11px;margin-top:10px}.safety{display:flex;gap:8px;flex-wrap:wrap}.safety .tag{color:var(--green)}
@media(max-width:950px){.hero{grid-template-columns:repeat(2,minmax(0,1fr))}.metrics{grid-template-columns:repeat(3,minmax(0,1fr))}.cols{grid-template-columns:1fr}}
@media(max-width:560px){header{padding:12px 14px}main{padding:14px}.hero{grid-template-columns:1fr 1fr}.metrics{grid-template-columns:repeat(2,minmax(0,1fr))}.big{font-size:22px}.card{padding:13px}}
</style></head>
<body>
<header><div><h1>OPSHUB <span style="color:var(--cyan)">/</span> COMMAND CENTRE</h1><div class="sub">ParadisLabs · live operations fabric</div></div><span class="spacer"></span><span id="hub-pill" class="pill unknown">Connecting</span><span id="last-refresh" class="sub">Waiting for telemetry</span><button id="refresh">Refresh ↻</button></header>
<main>
<div class="topline"><div><div class="sub" id="local-date">—</div><div class="big" id="clock">--:--:--</div><div class="sub" id="zone">Local operations time</div></div><div class="safety"><span class="tag">Publishing OFF</span><span class="tag">Live trading OFF</span><span class="tag">Purchases require approval</span></div></div>
<div class="grid hero">
<section class="card"><h2>Weather · <span id="place">configured location</span></h2><div class="weather-line"><span class="weather-icon" id="weather-icon">🌤</span><div><div class="big" id="temperature">—°</div><div id="weather-desc" class="small">Loading weather…</div></div></div><div class="small" id="weather-range">Today —</div></section>
<section class="card"><h2>System pulse</h2><div class="big" id="engine-count">—</div><div class="small">Connected project engines</div><div class="foot" id="engine-summary">Waiting for health signals</div></section>
<section class="card"><h2>Task completion</h2><div class="big" id="completed">—</div><div class="small">Verified completed tasks</div><div class="foot" id="task-summary">—</div></section>
<section class="card"><h2>Deal Bridge</h2><div class="big" id="deal-count">—</div><div class="small">Active tracked deals</div><div class="foot" id="deal-summary">—</div></section>
</div>
<div class="grid metrics">
<section class="card"><div class="metric-label">Task records</div><div class="big" id="total-tasks">—</div></section>
<section class="card"><div class="metric-label">Running / queued</div><div class="big" id="running-tasks">—</div></section>
<section class="card"><div class="metric-label">Failed</div><div class="big" id="failed-tasks">—</div></section>
<section class="card"><div class="metric-label">Awaiting approval</div><div class="big" id="awaiting-tasks">—</div></section>
<section class="card"><div class="metric-label">Events recorded</div><div class="big" id="events-recorded">—</div></section>
</div>
<div class="card" style="margin-top:14px"><h2>Engine health · GitHub workflow + OpsHub activity signals</h2><div class="grid engine-grid" id="engines"><div class="empty">Loading connected engines…</div></div><div class="foot">A successful workflow is a workflow signal, not proof that an external runtime is healthy. No recent activity is shown as unknown/stale, never green by assumption.</div></div>
<div class="grid cols">
<section class="card"><h2>Business Flip · live deal pipeline</h2><div class="scroll" id="deals"><div class="empty">Loading deal events…</div></div></section>
<section class="card"><h2>Recent operations</h2><div class="scroll" id="activity"><div class="empty">Loading activity…</div></div></section>
</div>
<div class="grid cols">
<section class="card"><h2>Production engines</h2><div class="scroll" id="productions"><div class="empty">Loading production jobs…</div></div></section>
<section class="card"><h2>Upcoming reminders</h2><div class="scroll" id="reminders"><div class="empty">Loading reminders…</div></div><div class="foot" id="reminder-note"></div></section>
</div>
<section class="card" style="margin-top:14px"><h2>Operational safeguards</h2><div class="safety" id="safety"><span class="tag">Read-only dashboard</span><span class="tag">No public publishing</span><span class="tag">No live orders</span></div><div class="foot">This dashboard is observational. Approvals and privileged commands remain authenticated through the existing OpsHub control paths.</div></section>
</main>
<script>
(function(){
  "use strict";
  var snapshot=null;
  function byId(id){return document.getElementById(id);}
  function node(tag,cls,text){var n=document.createElement(tag);if(cls)n.className=cls;if(text!==undefined&&text!==null)n.textContent=String(text);return n;}
  function number(v){return new Intl.NumberFormat().format(Number(v)||0);}
  function ago(ts){if(!ts)return "No activity";var s=Math.max(0,Math.floor(Date.now()/1000-Number(ts)));if(s<60)return s+"s ago";if(s<3600)return Math.floor(s/60)+"m ago";if(s<86400)return Math.floor(s/3600)+"h ago";return Math.floor(s/86400)+"d ago";}
  function money(v){return v==null?"—":"$"+Number(v).toLocaleString(undefined,{maximumFractionDigits:0});}
  function clock(){if(!snapshot)return;var tz=snapshot.location.timezone||undefined;var now=new Date();try{byId("clock").textContent=new Intl.DateTimeFormat("en-US",{timeZone:tz,hour:"2-digit",minute:"2-digit",second:"2-digit",hour12:false}).format(now);byId("local-date").textContent=new Intl.DateTimeFormat("en-US",{timeZone:tz,weekday:"long",year:"numeric",month:"long",day:"numeric"}).format(now);byId("zone").textContent=(snapshot.location.place||"Configured location")+" · "+(tz||"browser timezone");}catch(_){byId("clock").textContent=now.toLocaleTimeString();}}
  function weatherCode(code){if(code===0)return ["☀️","Clear"];if(code<=2)return ["🌤","Partly cloudy"];if(code===3)return ["☁️","Overcast"];if(code===45||code===48)return ["🌫","Fog"];if(code>=51&&code<=67)return ["🌧","Rain / showers"];if(code>=71&&code<=77)return ["🌨","Snow"];if(code>=80&&code<=82)return ["🌦","Showers"];if(code>=95)return ["⛈","Thunderstorm"];return ["🌡","Conditions reported"];}
  function statusClass(state,result){if(state==="in_progress"||state==="queued"||result==="running")return "warn";if(result==="success")return "good";if(result==="failure"||result==="timed_out"||result==="cancelled"||state==="error")return "bad";return "unknown";}
  function renderEngines(data){var host=byId("engines");host.textContent="";var list=[{repo:"opshub",state:"online",result:"success",updated_at:data.generated_at,url:null,last_activity:data.generated_at}].concat(data.engines||[]);var good=0,running=0,failed=0;
    list.forEach(function(e){var cls=statusClass(e.state,e.result);if(cls==="good")good++;else if(cls==="warn")running++;else if(cls==="bad")failed++;var card=node("div","engine");var head=node("div","engine-head");head.appendChild(node("span","engine-name",e.repo));head.appendChild(node("span","pill "+cls,e.result||e.state||"unknown"));card.appendChild(head);var bar=node("div","bar "+cls);var fill=node("i");fill.style.width=cls==="good"?"100%":cls==="warn"?"62%":cls==="bad"?"12%":"0%";bar.appendChild(fill);card.appendChild(bar);card.appendChild(node("div","small","Workflow: "+(e.state||"unknown")+" · "+ago(e.updated_at?Date.parse(e.updated_at)/1000:null)));card.appendChild(node("div","small","OpsHub activity: "+ago(e.last_activity)));if(e.url){var a=node("a","small","Open latest workflow ↗");a.href=e.url;a.target="_blank";a.rel="noopener noreferrer";card.appendChild(a);}host.appendChild(card);});
    byId("engine-count").textContent=list.length;byId("engine-summary").textContent=good+" healthy workflow signals · "+running+" running · "+failed+" failed";
  }
  function renderDeals(deals){var host=byId("deals");host.textContent="";var active=deals.filter(function(d){return !["won","lost","closed"].includes(String(d.status).toLowerCase());});byId("deal-count").textContent=active.length;byId("deal-summary").textContent=deals.length+" deals in event history · "+(deals.filter(function(d){return d.status==="won";}).length)+" won";
    if(!deals.length){host.appendChild(node("div","empty","No Flip deal events have reached OpsHub yet."));return;}
    deals.forEach(function(d){var item=node("div","deal");var title=node("div","row-title",d.title||d.deal_id);if(d.url&&/^https:\\/\\//i.test(d.url)){var a=node("a","row-title",d.title||d.deal_id);a.href=d.url;a.target="_blank";a.rel="noopener noreferrer";item.appendChild(a);}else item.appendChild(title);var meta=node("div","deal-meta");meta.appendChild(node("span","tag",String(d.status||"found").toUpperCase()));meta.appendChild(node("span","tag","Ask "+money(d.asking)));if(d.est_spread!=null)meta.appendChild(node("span","tag","Est. spread "+money(d.est_spread)));if(d.max_offer!=null)meta.appendChild(node("span","tag","Max offer "+money(d.max_offer)));if(d.city)meta.appendChild(node("span","tag",d.city));item.appendChild(meta);item.appendChild(node("div","small","Updated "+ago(d.updated_at)));host.appendChild(item);});
  }
  function renderActivity(tasks){var host=byId("activity");host.textContent="";var rows=tasks.recent||[];if(!rows.length){host.appendChild(node("div","empty","No task events recorded yet."));return;}rows.forEach(function(t){var row=node("div","row");var left=node("div","");left.appendChild(node("div","row-title",t.service+" · "+t.kind));left.appendChild(node("div","small",t.detail||t.id));row.appendChild(left);var right=node("div","right");right.appendChild(node("span","pill "+statusClass("",t.status),t.status));right.appendChild(node("div","small",ago(t.updated_at)));row.appendChild(right);host.appendChild(row);});}
  function renderProductions(rows){var host=byId("productions");host.textContent="";if(!rows.length){host.appendChild(node("div","empty","No studio production jobs recorded."));return;}rows.forEach(function(p){var row=node("div","row");var left=node("div","");left.appendChild(node("div","row-title",p.topic||p.job_id));left.appendChild(node("div","small",p.studio+" · "+p.stage+" · "+(Number(p.progress)||0)+"%"));row.appendChild(left);row.appendChild(node("span","pill "+statusClass("",p.status),p.status));host.appendChild(row);});}
  function renderReminders(rows){var host=byId("reminders");host.textContent="";if(!rows.length){host.appendChild(node("div","empty","No upcoming reminders."));return;}rows.forEach(function(r){var row=node("div","row");row.appendChild(node("span","",r.text));row.appendChild(node("span","small right",new Date(Number(r.due_at)*1000).toLocaleString()));host.appendChild(row);});byId("reminder-note").textContent=rows.length+" active reminders";}
  function render(d){snapshot=d;clock();var weather=d.weather;if(weather&&weather.temperature_c!=null){var w=weatherCode(Number(weather.code));byId("weather-icon").textContent=w[0];byId("temperature").textContent=Math.round(weather.temperature_c)+"°C";byId("weather-desc").textContent=w[1]+" · wind "+Math.round(weather.wind_kmh||0)+" km/h";byId("weather-range").textContent="Today "+Math.round(weather.today_min_c)+"° / "+Math.round(weather.today_max_c)+"° · rain "+(weather.rain_probability??"—")+"%";}else{byId("weather-desc").textContent="Weather temporarily unavailable";byId("weather-range").textContent="Live weather will retry on refresh";}
    byId("place").textContent=d.location.place||"Configured location";var t=d.tasks||{};byId("completed").textContent=number(t.completed);byId("task-summary").textContent=number(t.running)+" running · "+number(t.failed)+" failed · "+number(t.awaiting)+" awaiting";byId("total-tasks").textContent=number(t.total);byId("running-tasks").textContent=number(t.running);byId("failed-tasks").textContent=number(t.failed);byId("awaiting-tasks").textContent=number(t.awaiting);byId("events-recorded").textContent=number(t.recordedEvents);renderEngines(d);renderDeals(d.deals||[]);renderActivity(t);renderProductions(d.productions||[]);renderReminders(d.reminders||[]);byId("hub-pill").className="pill good";byId("hub-pill").textContent="Hub live";byId("last-refresh").textContent="Updated "+new Date(Number(d.generated_at)*1000).toLocaleTimeString();}
  function load(){byId("hub-pill").className="pill warn";byId("hub-pill").textContent="Syncing";fetch("/dashboard/data",{credentials:"same-origin",cache:"no-store",headers:{accept:"application/json"}}).then(function(r){if(!r.ok)throw new Error("HTTP "+r.status);return r.json();}).then(render).catch(function(e){byId("hub-pill").className="pill bad";byId("hub-pill").textContent="Telemetry unavailable";byId("last-refresh").textContent=e.message;});}
  byId("refresh").addEventListener("click",load);load();setInterval(load,30000);setInterval(clock,1000);
})();
</script></body></html>\`.replace("\${version}", version);
}
