/**
 * Secondary-user dashboard for OpsHub.
 *
 * One static shell serves both the sign-in screen and the authorized view. It
 * contains no data and no secrets: the script checks /user/api/me and then asks
 * /dashboard/data, which is filtered on the server for the signed-in session.
 * All dynamic values are inserted with textContent.
 */
export function userDashboardHtml(version = "3.9.3") {
  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="color-scheme" content="dark"><title>OpsHub · Personal Dashboard</title>
<style>
:root{--bg:#070b12;--bg2:#0b1320;--panel:#101a27;--panel2:#0c1521;--line:#243449;--line2:#2e4258;--text:#e9f1fb;--muted:#93a7bf;--cyan:#54d8c4;--green:#54d79a;--amber:#f3be63;--red:#ff7b7b;--blue:#8bbcff}
*{box-sizing:border-box}
[hidden]{display:none !important}
body{margin:0;background:radial-gradient(ellipse at 15% 0%,#14243a 0%,var(--bg) 48%);color:var(--text);font:14px/1.5 Inter,ui-sans-serif,system-ui,-apple-system,"Segoe UI",sans-serif;min-height:100vh}
main{max-width:1120px;margin:auto;padding:22px 18px 56px}
.topbar{display:flex;justify-content:space-between;align-items:center;gap:12px;flex-wrap:wrap;margin-bottom:16px}
.brand{display:flex;align-items:center;gap:10px;font-weight:700;letter-spacing:-.01em}
.brand-mark{width:30px;height:30px;border-radius:9px;background:linear-gradient(135deg,var(--cyan),var(--blue));display:inline-flex;align-items:center;justify-content:center;color:#06121c;font-weight:800}
.pill{border:1px solid var(--line);border-radius:999px;padding:3px 9px;color:var(--muted);font-size:11px;text-transform:uppercase;letter-spacing:.06em;white-space:nowrap}
.pill.good{color:var(--green);border-color:#28694f}.pill.warn{color:var(--amber);border-color:#765a2e}.pill.bad{color:var(--red);border-color:#713d48}
.card{background:linear-gradient(145deg,#142033,var(--panel));border:1px solid var(--line);border-radius:14px;padding:16px;min-width:0;box-shadow:0 12px 30px #0002}
h1{font-size:22px;margin:0 0 4px;letter-spacing:-.02em}
h2{font-size:12px;color:var(--muted);text-transform:uppercase;letter-spacing:.1em;margin:0 0 12px}
.grid{display:grid;gap:13px;grid-template-columns:repeat(auto-fit,minmax(250px,1fr))}
.engine{border:1px solid var(--line);border-radius:11px;padding:13px;background:#0b1420;min-width:0;cursor:pointer;transition:border-color .15s ease}.engine:hover{border-color:var(--cyan)}
.engine-head{display:flex;justify-content:space-between;align-items:flex-start;gap:10px;margin-bottom:6px}
.engine-title{font-weight:600;font-size:15px;overflow-wrap:anywhere}
.small{font-size:12px;color:var(--muted)}
.foot{color:var(--muted);font-size:11px;margin-top:10px}
button{background:var(--panel2);color:var(--text);border:1px solid var(--line);border-radius:9px;padding:8px 12px;cursor:pointer;font:inherit}
button:hover{border-color:var(--cyan)}button:disabled{opacity:.6;cursor:default}
input{background:#0b1420;color:var(--text);border:1px solid var(--line);border-radius:9px;padding:9px 10px;font:inherit;width:100%;margin-bottom:8px}
input:focus{outline:none;border-color:var(--cyan)}
.login-wrap{min-height:70vh;display:flex;align-items:center;justify-content:center}
.login-card{width:100%;max-width:420px}
.login-card p{margin:0 0 14px}
.msg{min-height:18px;font-size:12px;margin-top:8px;color:var(--muted)}
.msg.bad{color:var(--red)}.msg.good{color:var(--green)}
.row{display:flex;justify-content:space-between;gap:12px;align-items:flex-start;padding:9px 0;border-top:1px solid #26364a}
.row:first-child{border-top:0}
.account-actions{display:flex;gap:8px;flex-wrap:wrap}
details{margin-top:14px}
summary{cursor:pointer;color:var(--muted);font-size:12px}
.stack{display:grid;gap:14px}
.banner{border:1px solid var(--line);border-radius:11px;padding:10px 12px;background:#0b1420;color:var(--muted);font-size:12px}
.signal{border:1px solid var(--line);border-radius:11px;padding:11px 12px;background:#0b1420;min-width:0}
.signal-head{display:flex;justify-content:space-between;gap:10px;align-items:flex-start;flex-wrap:wrap}
.signal-title{font-weight:600;font-size:14px;overflow-wrap:anywhere}
.signal-meta{display:flex;gap:6px;flex-wrap:wrap;align-items:center;margin-top:4px}
.inline-pill{display:inline-block;border:1px solid var(--line);border-radius:999px;padding:2px 8px;font-size:11px;color:var(--muted)}
.caps{margin-top:6px;font-size:12px;color:var(--muted)}
.caps strong{color:var(--text);font-weight:600}
.opp{border:1px solid var(--line);border-radius:11px;padding:11px 12px;background:#0b1420;min-width:0;margin-bottom:8px}
.opp-head{display:flex;justify-content:space-between;gap:8px;align-items:flex-start;flex-wrap:wrap}
.opp-title{font-weight:600;font-size:14px;overflow-wrap:anywhere}
.kv{display:grid;grid-template-columns:repeat(auto-fit,minmax(120px,1fr));gap:5px 10px;margin:7px 0;font-size:12px}.kv div span{display:block;color:var(--muted);font-size:10px;text-transform:uppercase;letter-spacing:.06em}
.evidence{border:1px solid #2c3f56;border-radius:10px;padding:8px 9px;background:#0d1826;margin-top:7px;font-size:12px}
.decision{border-left:3px solid var(--line);padding:3px 8px;margin-top:4px;font-size:12px}.decision.TAKE{border-left-color:var(--green)}.decision.SKIP{border-left-color:var(--amber)}
.control-row{display:flex;gap:8px;flex-wrap:wrap;align-items:center;margin:7px 0}
select,textarea{background:#0b1420;color:var(--text);border:1px solid var(--line);border-radius:9px;padding:8px 10px;font:inherit;max-width:100%;min-width:0}
.thumb{max-width:150px;max-height:100px;border-radius:8px;border:1px solid var(--line);display:block;margin-top:6px}
details summary{cursor:pointer;color:var(--muted);font-size:12px}
@media(max-width:560px){main{padding:14px}.card{padding:13px}.account-actions{width:100%}.account-actions button{flex:1 1 auto}.grid{grid-template-columns:1fr}}
</style>
</head>
<body>
<main>
  <div class="topbar">
    <div class="brand"><span class="brand-mark">O</span><span>OpsHub</span><span class="small">v${String(version).replace(/[^0-9.]/g, "")}</span></div>
    <div class="account-actions">
      <button type="button" id="logout-btn" hidden>Log out</button>
    </div>
  </div>

  <section id="login-view" class="login-wrap">
    <div class="card login-card">
      <h1>Sign in to your dashboard</h1>
      <p class="small">Use the username and temporary passcode the owner gave you. This link does not open access by itself.</p>
      <form id="login-form" autocomplete="off">
        <input id="login-username" name="username" maxlength="32" placeholder="Username" aria-label="Username" autocomplete="username">
        <input id="login-passcode" name="passcode" type="password" maxlength="128" placeholder="Passcode" aria-label="Passcode" autocomplete="current-password">
        <button type="submit" id="login-submit" style="width:100%">Sign in</button>
      </form>
      <div class="msg" id="login-msg" role="status"></div>
    </div>
  </section>

  <section id="app-view" hidden class="stack">
    <div class="card">
      <h1>Your dashboard</h1>
      <div class="small">Your approved engines and their latest status.</div>
      <div class="banner" id="access-note" style="margin-top:10px" hidden></div>
    </div>
    <div class="card">
      <h2>Engine signals</h2>
      <div class="small" id="signals-note" style="margin-bottom:10px">Notifications from the engines approved for your account.</div>
      <div class="stack" id="signals"></div>
    </div>
    <div class="card">
      <h2>Your engines</h2>
      <div class="small" id="engines-note" style="margin-bottom:10px">Loading your permitted engines…</div>
      <div class="grid" id="engines"></div>
      <div class="foot">Your access is set by the owner. Changes apply immediately. Unauthorized engines are hidden and blocked on the server.</div>
    </div>
    <div id="team-workspace" hidden class="stack">
      <div class="card" id="ws-queue-card">
        <h2>Your work queue</h2>
        <div class="small" id="ws-queue-note">Loading assigned work…</div>
        <div class="stack" id="ws-queue"></div>
      </div>
      <div class="card" id="ws-analytics-card" hidden>
        <h2>ICC historical performance</h2>
        <div class="small" id="ws-analytics-note" style="margin-bottom:8px">Loading analytics…</div>
        <div id="ws-analytics"></div>
      </div>
      <div class="card" id="ws-opps-card" hidden>
        <h2>Assigned trade opportunities</h2>
        <div class="small" style="margin-bottom:8px">Only opportunities assigned to you are shown. TAKE accepts the opportunity; it does not place a trade or prove execution.</div>
        <div class="msg" id="ws-opp-msg" role="status"></div>
        <div id="ws-opps"><div class="empty small">Loading opportunities…</div></div>
      </div>
      <div class="card" id="ws-studios-card" hidden>
        <h2>Studio operations</h2>
        <div class="control-row" id="ws-trigger-row" hidden>
          <select id="ws-studio-select" aria-label="Studio"></select>
          <input id="ws-topic" maxlength="300" placeholder="Production topic or brief" aria-label="Production topic" style="flex:1;min-width:160px">
          <button type="button" id="ws-trigger">Trigger production</button>
        </div>
        <div class="msg" id="ws-studio-msg" role="status"></div>
        <div class="foot">Synthetic test mode only. Existing production guards, provider limits and QA checks still apply. Nothing is published.</div>
        <div id="ws-jobs" style="margin-top:8px"></div>
      </div>
      <div class="card" id="ws-deliverables-card" hidden>
        <h2>Shared deliverables</h2>
        <div class="small" style="margin-bottom:8px">Private production files. Download needs the studio download permission.</div>
        <div class="msg" id="ws-deliv-msg" role="status"></div>
        <div id="ws-deliverables"><div class="empty small">Loading deliverables…</div></div>
      </div>
    </div>
    <div class="card">
      <h2>Account</h2>
      <div class="row"><div><div style="font-weight:600">Signed in as</div><div class="small" id="account-identity"></div></div><span class="pill good">Active session</span></div>
      <div class="row"><div><div style="font-weight:600">Session expires</div><div class="small" id="session-expiry"></div></div></div>
      <details>
        <summary>Change my passcode</summary>
        <form id="password-form" autocomplete="off" style="margin-top:10px;max-width:360px">
          <input id="current-passcode" type="password" maxlength="128" placeholder="Current passcode" aria-label="Current passcode" autocomplete="current-password">
          <input id="new-passcode" type="password" maxlength="128" placeholder="New passcode (at least 8 characters)" aria-label="New passcode" autocomplete="new-password">
          <input id="confirm-passcode" type="password" maxlength="128" placeholder="Repeat new passcode" aria-label="Repeat new passcode" autocomplete="new-password">
          <button type="submit" id="password-submit">Update passcode</button>
        </form>
        <div class="msg" id="password-msg" role="status"></div>
      </details>
    </div>
  </section>
</main>
<script>
(function(){
  "use strict";
  function byId(id){return document.getElementById(id);}
  function node(tag,cls,text){var n=document.createElement(tag);if(cls)n.className=cls;if(text!==undefined&&text!==null)n.textContent=String(text);return n;}
  function fmtTime(sec){if(!sec)return "—";var d=new Date(Number(sec)*1000);return isNaN(d.getTime())?"—":d.toLocaleString();}
  function api(path,options){
    var config=Object.assign({credentials:"same-origin",headers:{accept:"application/json"}},options||{});
    if(config.json!==undefined){config.body=JSON.stringify(config.json);config.headers["content-type"]="application/json";delete config.json;}
    return fetch(path,config).then(function(res){
      return res.text().then(function(raw){
        var data={};try{data=raw?JSON.parse(raw):{};}catch(_){data={};}
        if(!res.ok){throw new Error(data.error||("Request failed (HTTP "+res.status+")"));}
        return data;
      });
    });
  }
  function showLogin(message){
    byId("login-view").hidden=false;byId("app-view").hidden=true;
    byId("logout-btn").hidden=true;
    if(message){byId("login-msg").className="msg bad";byId("login-msg").textContent=message;}
    var pass=byId("login-passcode");if(pass)pass.value="";
  }
  function prefillUsername(){
    var parts=String(location.pathname||"").split("/").filter(Boolean);
    var hint=parts.length>1?decodeURIComponent(parts[1]):"";
    if(/^[a-zA-Z0-9_-]{3,32}$/.test(hint)){byId("login-username").value=hint.toLowerCase();}
  }
  var state={me:null,data:null};

  function engineStatus(perm,data){
    var rows=(data.engines||[]).filter(function(row){return (row.engine_ids||[]).indexOf(perm.engine_id)!==-1;});
    if(rows.length){
      var row=rows[0];
      var text="Workflow: "+(row.state||"unknown")+" / "+(row.result||"unknown");
      if(row.updated_at){text+=" · updated "+fmtTime(row.updated_at);}
      return text;
    }
    if(perm.engine_id==="business_flip"){return (data.deals||[]).length+" saved deal(s) visible.";}
    var map={faceless_studio:"trendscope",faceless_turkce:"true-crime",deep_history:"deep-history"};
    var studio=map[perm.engine_id];
    if(studio){
      var n=(data.productions||[]).filter(function(p){return String(p.studio||"").toLowerCase()===studio;}).length;
      return n+" recent production job(s) visible.";
    }
    if(perm.engine_id==="news"){return "Headlines and your notification feed are available.";}
    if(perm.engine_id==="market"){return "Economic calendar and market news are available.";}
    if(perm.engine_id==="icc"){return "ICC signals, instruments and watchlist are available.";}
    if(perm.engine_id==="trades"){return "Paper trades and trade tracking are available.";}
    if(perm.engine_id==="infrastructure"){return "Lifecycle, schedules and platform status are available.";}
    if(perm.engine_id==="osint"){return "OSINT investigations and the OSINT View live map are available.";}
    return "Access granted.";
  }

  function renderEngines(data){
    var host=byId("engines");host.textContent="";
    var permissions=(data.access&&data.access.permissions)||[];
    byId("engines-note").textContent=permissions.length?("You can open "+permissions.length+" engine(s). Other engines are hidden."):"No engines are assigned to your account yet. Ask the owner to grant access.";
          permissions.forEach(function(perm){
        var card=node("div","engine");
        card.style.cursor="pointer";
        var targetUrl="/user/engine/"+encodeURIComponent(perm.engine_id);
      card.addEventListener("click",function(){window.location.assign(targetUrl);});
      var head=node("div","engine-head");
      var title=document.createElement("a");title.href=targetUrl;title.textContent=perm.engine_label||perm.engine_id;title.className="engine-title";title.style.cssText="color:inherit;text-decoration:none";title.target="_blank";title.rel="noopener";head.appendChild(title);
      head.appendChild(node("span","pill "+(perm.can_write?"warn":"good"),perm.can_write?"Approved actions":"Read-only"));
      card.appendChild(head);
      if(perm.description)card.appendChild(node("div","small",perm.description));
      card.appendChild(node("div","small",engineStatus(perm,data)));
      if(perm.read){var caps=node("div","caps");var r=document.createElement("strong");r.textContent="You can read: ";caps.appendChild(r);caps.appendChild(document.createTextNode(perm.read));card.appendChild(caps);}
      if(perm.can_write&&perm.approved){var caps2=node("div","caps");var w=document.createElement("strong");w.textContent="You can do: ";caps2.appendChild(w);caps2.appendChild(document.createTextNode(perm.approved));card.appendChild(caps2);}else{card.appendChild(node("div","foot","View only. Write actions are refused by the server."));}
      var openLink=document.createElement("a");openLink.href=targetUrl;openLink.textContent="Open engine view ↗";openLink.style.cssText="display:inline-block;margin-top:8px;font-size:12px;color:var(--blue);text-decoration:none";      openLink.target="_blank";openLink.rel="noopener";card.appendChild(openLink);
      host.appendChild(card);
    });
  }


  function signalClass(sev){return sev==="bad"?"bad":sev==="warn"?"warn":sev==="good"?"good":"unknown";}
  function signalLabel(sev){return sev==="bad"?"Action needed":sev==="warn"?"Watch":sev==="good"?"Active":"Info";}
  function renderSignals(data){
    var host=byId("signals"),note=byId("signals-note");host.textContent="";
    var list=(data&&data.signals)||[];
    if(!list.length){note.textContent="No engine is approved for your account yet. Ask the owner to grant engine access.";host.appendChild(node("div","empty","No signal yet."));return;}
    note.textContent="One signal per approved engine · "+list.length+" active · generated "+fmtTime(data.generated_at);
    list.forEach(function(sigItem){
      var card=node("div","signal");
      var head=node("div","signal-head");
      head.appendChild(node("div","signal-title",sigItem.title||sigItem.engine_label||"Engine signal"));
      head.appendChild(node("span","pill "+signalClass(sigItem.severity),signalLabel(sigItem.severity)));
      card.appendChild(head);
      if(sigItem.detail)card.appendChild(node("div","small",sigItem.detail));
      var meta=node("div","signal-meta");
      meta.appendChild(node("span","inline-pill",sigItem.engine_label||sigItem.engine_id));
      meta.appendChild(node("span","inline-pill",sigItem.created_at?("Updated "+fmtTime(sigItem.created_at)):"Live"));
      card.appendChild(meta);
      host.appendChild(card);
    });
  }

  function grants(){return (state.me&&state.me.grants)||[];}
  function hasGrant(id){return grants().indexOf(id)!==-1;}
  function pct(v){if(v===null||v===undefined)return "—";return (Number(v)*100).toFixed(1)+"%";}
  function fmtNum(v,d){if(v===null||v===undefined||isNaN(Number(v)))return "—";return Number(v).toFixed(d===undefined?2:d);}
  function wsMsg(id,text,bad){var el=byId(id);if(!el)return;el.className="msg "+(bad?"bad":"good");el.textContent=text;}
  function renderAnalytics(d){
    var host=byId("ws-analytics");host.textContent="";var s=d.summary||{};
    byId("ws-analytics-note").textContent=(d.total_signals||0)+" stored signal(s) · engine-managed results "+((d.populations||{}).engine_managed||0)+" · hypothetical "+((d.populations||{}).hypothetical||0)+" · paper "+((d.populations||{}).paper||0)+" · broker "+((d.populations||{}).broker||0)+" (kept separate)";
    var top=node("div","evidence");
    top.appendChild(node("strong",null,"Measured signal results"));
    top.appendChild(node("div",null,"Evaluated "+(s.evaluated||0)+" · wins "+(s.wins||0)+" · losses "+(s.losses||0)+" · win rate "+pct(s.win_rate)+" (counts only; small samples are provisional)"));
    if(d.rules)top.appendChild(node("div","small","Same existing rules as the owner dashboard: "+(d.rules.source_files||[]).join(" · ")));
    host.appendChild(top);
    var bd=d.breakdown||{};
    ["tier","quality","momentum","session"].forEach(function(k){
      var rows=bd[k]||[];if(!rows.length)return;
      host.appendChild(node("div","small",k+" breakdown",null)).style.marginTop="8px";
      var wrap=node("div");wrap.style.overflow="auto";
      var t=document.createElement("table");t.style.width="100%";t.style.borderCollapse="collapse";t.style.fontSize="12px";
      var hr=document.createElement("tr");["Bucket","Resolved","Wins","Losses","Win rate","Avg R","Sample"].forEach(function(h){var th=node("th",null,h);th.style.textAlign="left";th.style.padding="5px";th.style.color="var(--muted)";hr.appendChild(th);});t.appendChild(hr);
      rows.slice(0,8).forEach(function(r){var tr=document.createElement("tr");[r.bucket,r.evaluated,r.wins,r.losses,pct(r.win_rate),fmtNum(r.avg_r,2),r.sample_size].forEach(function(v){var td=node("td",null,v);td.style.padding="5px";td.style.borderTop="1px solid #223146";tr.appendChild(td);});t.appendChild(tr);});
      wrap.appendChild(t);host.appendChild(wrap);
    });
    if((d.recent_signals||[]).length){
      host.appendChild(node("div","small","Recent stored signals")).style.marginTop="8px";
      d.recent_signals.slice(0,8).forEach(function(r){
        var line=node("div","small",(r.symbol||"")+" "+(r.side||"")+" "+(r.timeframe||"")+" · "+(r.status||"")+" · Q "+fmtNum(r.quality,1)+" MOM "+fmtNum(r.momentum,1)+" · "+(r.resolved?("result "+fmtNum(r.result,2)+"R"):(r.outcome_state?("outcome "+r.outcome_state):"pending")));
        host.appendChild(line);
      });
    }
  }
  function loadAnalytics(){if(!hasGrant("icc.view_analytics"))return;byId("ws-analytics-card").hidden=false;api("/dashboard/org/analytics",{cache:"no-store"}).then(renderAnalytics).catch(function(e){byId("ws-analytics-note").textContent="Analytics unavailable: "+e.message;});}
  function evidenceBlock(ev){var wrap=node("div","evidence");if(!ev){wrap.appendChild(node("div","small","No historical evidence available."));return wrap;}var p=ev.primary;wrap.appendChild(node("strong",null,"Historical evidence · "+p.cohort));wrap.appendChild(node("div",null,"Resolved "+p.resolved+" ("+p.wins+"W / "+p.losses+"L) · pending "+p.pending+" · expired/invalidated "+p.expired_or_invalidated+" · win rate "+pct(p.win_rate)+" · avg "+fmtNum(p.avg_r,2)+"R · observations "+p.observations));if(p.note)wrap.appendChild(node("div","small",p.note));if(p.recent_30d)wrap.appendChild(node("div","small","Last 30 days: resolved "+p.recent_30d.resolved+" · win rate "+pct(p.recent_30d.win_rate)+" · avg "+fmtNum(p.recent_30d.avg_r,2)+"R"));if(ev.broader)wrap.appendChild(node("div","small","Broader ("+ev.broader.cohort+"): resolved "+ev.broader.resolved+" ("+ev.broader.wins+"W / "+ev.broader.losses+"L) · pending "+ev.broader.pending+" · win rate "+pct(ev.broader.win_rate)+" · observations "+ev.broader.observations));wrap.appendChild(node("div","foot","Resolved outcomes only. Pending and expired/invalidated are counted separately."));return wrap;}
  function loadOpps(){
    var any=hasGrant("icc.view_opportunities")||hasGrant("icc.decide_take")||hasGrant("icc.decide_skip");
    if(!any)return;byId("ws-opps-card").hidden=false;
    api("/dashboard/org/opportunities",{cache:"no-store"}).then(function(d){
      var host=byId("ws-opps");host.textContent="";var rows=d.opportunities||[];
      if(!rows.length){host.appendChild(node("div","small","No opportunity is assigned to you yet."));return;}
      rows.forEach(function(o){
        var card=node("div","opp");var head=node("div","opp-head");
        head.appendChild(node("div","opp-title",o.symbol+" · "+o.side+" · "+(o.timeframe||"")));
        head.appendChild(node("span","pill "+(o.status==="open"?"warn":o.status==="accepted"?"good":"bad"),o.status));
        card.appendChild(head);
        var kv=node("div","kv");[["Entry",o.entry],["SL",o.sl],["TP",o.tp===null||o.tp===undefined?"—":o.tp],["TP (R)",o.tp_r],["Momentum",fmtNum(o.momentum,1)],["Quality",fmtNum(o.quality,1)],["Tier",o.tier||"—"],["Session",o.session||"—"],["Signal time",fmtTime(o.signal_created_at)],["Expires",fmtTime(o.expires_at)]].forEach(function(p){var x=document.createElement("div");x.appendChild(node("span",null,p[0]));x.appendChild(document.createTextNode(String(p[1]===null||p[1]===undefined?"—":p[1])));kv.appendChild(x);});
        card.appendChild(kv);if(o.signal_reason)card.appendChild(node("div","small","Signal note: "+o.signal_reason));
        card.appendChild(evidenceBlock(o.historical_evidence));
        if(o.my_decision){card.appendChild(node("div","decision "+o.my_decision.decision,"Your decision: "+o.my_decision.decision+" · "+fmtTime(o.my_decision.created_at)+(o.my_decision.comment?" · "+o.my_decision.comment:"")+(o.my_decision.reason?" · "+o.my_decision.reason:"")));}
        if(o.status==="open"&&!o.my_decision){
          var actions=node("div","control-row");
          if(hasGrant("icc.decide_take")){var take=node("button",null,"TAKE");take.type="button";take.style.borderColor="#28694f";take.style.color="var(--green)";take.addEventListener("click",function(){var comment=prompt("Optional comment for TAKE:");if(comment===null)return;decide(o,"TAKE",{comment:comment});});actions.appendChild(take);}
          if(hasGrant("icc.decide_skip")){var skip=node("button",null,"SKIP");skip.type="button";skip.style.borderColor="#765a2e";skip.style.color="var(--amber)";skip.addEventListener("click",function(){var reason=prompt("Optional reason for SKIP:");if(reason===null)return;decide(o,"SKIP",{reason:reason});});actions.appendChild(skip);}
          if(actions.childNodes.length)card.appendChild(actions);
        }
        if(o.status==="accepted"&&hasGrant("icc.record_execution")){
          var ex=node("button",null,"Record execution");ex.type="button";ex.style.marginTop="6px";
          ex.addEventListener("click",function(){var entry=prompt("Execution entry price:");if(entry===null)return;var exit=prompt("Exit price (optional):")||"";var outcome=prompt("Outcome R (optional):")||"";var ticket=prompt("Broker ticket (optional):")||"";var volume=prompt("Volume/lots (optional):")||"";var broker=prompt("Broker (optional):")||"";api("/dashboard/org/opportunities/"+encodeURIComponent(o.opportunity_id)+"/executions",{method:"POST",json:{entry_price:entry,exit_price:exit===""?null:exit,outcome_r:outcome===""?null:outcome,ticket:ticket,volume:volume===""?null:volume,broker:broker,comment:"Recorded from personal dashboard"}}).then(function(){wsMsg("ws-opp-msg","Execution recorded separately. No order was placed.",false);loadOpps();}).catch(function(e){wsMsg("ws-opp-msg","Execution failed: "+e.message,true);});});
          card.appendChild(ex);
        }
        if(o.executions&&o.executions.length)card.appendChild(node("div","small","Executed records: "+o.executions.length+" (decision and execution are stored separately)"));
        if(o.status==="accepted"&&!o.executed)card.appendChild(node("div","small","Accepted. No execution has been recorded."));
        card.appendChild(node("div","foot","Assigned to: "+((o.assigned_operators||[]).join(", ")||"—")));
        host.appendChild(card);
      });
    }).catch(function(e){byId("ws-opps").textContent="Opportunities unavailable: "+e.message;});
  }
  function decide(o,decision,payload){
    api("/dashboard/org/opportunities/"+encodeURIComponent(o.opportunity_id)+"/decision",{method:"POST",json:Object.assign({decision:decision},payload||{})}).then(function(d){wsMsg("ws-opp-msg",decision+" recorded. Status: "+d.opportunity_status+". No live order was placed.",false);loadOpps();}).catch(function(e){wsMsg("ws-opp-msg","Decision failed: "+e.message,true);});
  }
  function studioViewVisible(){return grants().some(function(g){return g.indexOf("studio.")===0;});}
  function loadStudios(){
    if(!studioViewVisible())return;byId("ws-studios-card").hidden=false;
    var sel=byId("ws-studio-select");var labels={trendscope:"TrendScope Studio","true-crime":"Turkish True Crime Studio","deep-history":"Deep History Studio"};
    ["trendscope","true-crime","deep-history"].forEach(function(s){if(hasGrant("studio."+s+".view")||hasGrant("studio."+s+".history")||hasGrant("studio."+s+".monitor")||hasGrant("studio."+s+".trigger")||hasGrant("studio."+s+".download")||hasGrant("studio."+s+".deliver")||hasGrant("studio."+s+".review")){var o=document.createElement("option");o.value=s;o.textContent=labels[s];sel.appendChild(o);}});
    var canTrigger=["trendscope","true-crime","deep-history"].filter(function(s){return hasGrant("studio."+s+".trigger");});
    byId("ws-trigger-row").hidden=canTrigger.length===0;
    if(canTrigger.length){sel.textContent="";canTrigger.forEach(function(s){var o=document.createElement("option");o.value=s;o.textContent=labels[s];sel.appendChild(o);});}
    api("/dashboard/org/studios/jobs?limit=50",{cache:"no-store"}).then(function(d){
      var host=byId("ws-jobs");host.textContent="";var jobs=d.jobs||[];if(!jobs.length){host.appendChild(node("div","small","No studio job visible yet."));return;}
      jobs.forEach(function(j){var row=node("div","opp");var head=node("div","opp-head");head.appendChild(node("div","opp-title",(j.studio_label||j.studio)+" · "+(j.topic||j.title||j.job_id)));head.appendChild(node("span","pill "+(j.status==="failed"?"bad":j.status==="complete"?"good":"warn"),j.status));row.appendChild(head);row.appendChild(node("div","small","Job "+j.job_id+" · stage "+(j.stage||"—")+" · "+(j.progress||0)+"% · updated "+fmtTime(j.updated_at)+(j.triggered_by_username?" · by @"+j.triggered_by_username:"")));if(j.detail)row.appendChild(node("div","small",j.detail));host.appendChild(row);});
    }).catch(function(e){byId("ws-jobs").textContent="Studio jobs unavailable: "+e.message;});
    loadDeliverables();
  }
  function loadDeliverables(){
    if(!grants().some(function(g){return g.indexOf("studio.")===0;}))return;byId("ws-deliverables-card").hidden=false;
    api("/dashboard/org/deliverables?limit=100",{cache:"no-store"}).then(function(d){
      var host=byId("ws-deliverables");host.textContent="";var rows=d.deliverables||[];if(!rows.length){host.appendChild(node("div","small","No deliverable is visible to you yet."));return;}
      rows.forEach(function(x){
        var card=node("div","opp");var head=node("div","opp-head");head.appendChild(node("div","opp-title",(x.output_title||x.job_id)+" · "+x.artifact_type));head.appendChild(node("span","pill "+(x.status==="approved"?"good":x.status==="rejected"?"bad":"warn"),x.status));card.appendChild(head);
        card.appendChild(node("div","small",x.filename+" · "+(x.size?Math.round(x.size/1024)+" KB":"size unknown")+" · QA "+x.qa_status+" · job "+x.job_id));
        if(x.artifact_type==="thumbnail"){var img=document.createElement("img");img.className="thumb";img.loading="lazy";img.src=x.download_url;img.alt="Thumbnail";card.appendChild(img);}
        var links=node("div","control-row");var prev=node("a","small","Preview");prev.href=x.download_url+"&preview=1";prev.target="_blank";prev.rel="noopener";prev.style.color="var(--blue)";links.appendChild(prev);
        if(hasGrant("studio."+x.studio+".download")){var dl=node("a","small","Download");dl.href=x.file_url;dl.style.color="var(--blue)";links.appendChild(dl);}
        card.appendChild(links);
        var canDeliver=hasGrant("studio."+x.studio+".deliver"),canReview=hasGrant("studio."+x.studio+".review");
        if(canDeliver||canReview){var actions=node("div","control-row");
          if(canDeliver){var md=node("button",null,"Mark delivered");md.type="button";md.addEventListener("click",function(){var dest=prompt("Destination (channel/folder):");if(dest===null)return;var platform=prompt("Platform (YouTube, TikTok, archive, client, other):")||"";var comment=prompt("Comment (optional):")||"";delivery(x,"mark_delivered",{destination:dest,platform:platform,comment:comment});});actions.appendChild(md);}
          if(canReview){var ap=node("button",null,"Approve");ap.type="button";ap.addEventListener("click",function(){delivery(x,"approve",{comment:"Approved"});});actions.appendChild(ap);var rj=node("button",null,"Reject");rj.type="button";rj.addEventListener("click",function(){var reason=prompt("Rejection reason:");if(!reason)return;delivery(x,"reject",{comment:reason});});actions.appendChild(rj);}
          card.appendChild(actions);
        }
        if(x.delivery_destination||x.delivery_platform)card.appendChild(node("div","small","Delivery: "+(x.delivery_destination||"—")+" · "+(x.delivery_platform||"—")));
        host.appendChild(card);
      });
    }).catch(function(e){byId("ws-deliverables").textContent="Deliverables unavailable: "+e.message;});
  }
  function delivery(x,action,payload){api("/dashboard/org/deliverables/"+encodeURIComponent(x.id)+"/delivery",{method:"POST",json:Object.assign({action:action},payload||{})}).then(function(d){wsMsg("ws-deliv-msg",action+" saved. Status: "+d.status+". Nothing was published.",false);loadDeliverables();}).catch(function(e){wsMsg("ws-deliv-msg",action+" failed: "+e.message,true);});}
  function loadQueue(){
    api("/dashboard/org/queue",{cache:"no-store"}).then(function(q){
      var host=byId("ws-queue");host.textContent="";
      byId("ws-queue-note").textContent="Role: "+(q.role||"collaborator")+" · "+(q.assigned_opportunities||[]).length+" opportunity(s) · "+(q.studio_jobs||[]).length+" studio job(s) · "+(q.deliverables||[]).length+" deliverable(s) · "+(q.tasks||[]).length+" task(s)";
      var pending=node("div","small",(q.pending_decisions||[]).length+" opportunity decision(s) pending yours · "+(q.running_jobs||[]).length+" job(s) in progress · "+(q.deliverables_awaiting_review||[]).length+" deliverable(s) awaiting review");host.appendChild(pending);
      (q.tasks||[]).forEach(function(t){var row=node("div","opp");row.appendChild(node("div","opp-title",t.title));row.appendChild(node("div","small",t.kind+" · "+t.status+" · assigned to @"+(t.assigned_to_username||"—")+(t.note?" · "+t.note:"")));if(t.status==="open"||t.status==="in_progress"){var done=node("button",null,"Mark done");done.type="button";done.addEventListener("click",function(){api("/dashboard/org/tasks/"+encodeURIComponent(t.id)+"/status",{method:"POST",json:{status:"done"}}).then(loadQueue).catch(function(e){wsMsg("ws-studio-msg",e.message,true);});});row.appendChild(done);}host.appendChild(row);});
      var notes=(q.notifications||[]).slice(0,5);if(notes.length){var details=document.createElement("details");details.appendChild(node("summary",null,"Notifications ("+notes.length+")"));notes.forEach(function(n){details.appendChild(node("div","small",fmtTime(n.created_at)+" · "+n.title+(n.body?" — "+n.body:"")));});host.appendChild(details);}
    }).catch(function(e){byId("ws-queue-note").textContent="Work queue unavailable: "+e.message;});
  }
  function loadTeamWorkspace(){
    var g=grants();if(!g.length)return;byId("team-workspace").hidden=false;
    loadQueue();loadAnalytics();loadOpps();loadStudios();
  }
  function loadData(){
    api("/dashboard/data",{cache:"no-store"}).then(function(data){
      state.data=data;renderSignals(data);renderEngines(data);
    }).catch(function(e){
      byId("engines-note").textContent="Your dashboard data could not be loaded: "+e.message;
      byId("signals-note").textContent="Your engine signals could not be loaded: "+e.message;
    });
  }

  function showApp(me){
    state.me=me;
    // A signed-in user lands in a real permitted engine workspace by default.
    // The operational summary remains available explicitly at /user?overview=1.
    var overview=new URLSearchParams(location.search).get("overview")==="1";
    var permissions=me.permissions||[];
    if(!overview&&permissions.length){var priority=["icc","market","trades","news","business_flip","osint","infrastructure","faceless_studio","faceless_turkce","deep_history"];var first=priority.map(function(id){return permissions.find(function(p){return p.engine_id===id;});}).find(Boolean)||permissions[0];if(first&&first.engine_id){location.replace("/user/engine/"+encodeURIComponent(first.engine_id));return;}}
    byId("login-view").hidden=true;byId("app-view").hidden=false;byId("logout-btn").hidden=false;
    byId("account-identity").textContent=(me.user?me.user.display_name:"")+" (@"+(me.user?me.user.username:"")+")";
    byId("session-expiry").textContent=fmtTime(me.expires_at);
    if(me.user&&me.user.must_change_password){
      byId("access-note").hidden=false;
      byId("access-note").textContent="You are using a temporary passcode. Set your own passcode under Account.";
    }
    loadData();
    loadTeamWorkspace();
  }

  function boot(){
    api("/user/api/me",{cache:"no-store"}).then(function(me){showApp(me);}).catch(function(){showLogin();});
  }

  byId("login-form").addEventListener("submit",function(event){
    event.preventDefault();
    var username=byId("login-username").value.trim();
    var passcode=byId("login-passcode").value;
    var msg=byId("login-msg");var btn=byId("login-submit");
    if(!username||!passcode){msg.className="msg bad";msg.textContent="Enter your username and passcode.";return;}
    btn.disabled=true;btn.textContent="Signing in…";msg.className="msg";msg.textContent="";
    api("/user/login",{method:"POST",json:{username:username,passcode:passcode}}).then(function(){
      location.reload();
    }).catch(function(e){
      msg.className="msg bad";msg.textContent=e.message||"Sign-in failed.";
      btn.disabled=false;btn.textContent="Sign in";
      byId("login-passcode").value="";
    });
  });

  byId("logout-btn").addEventListener("click",function(){
    var btn=byId("logout-btn");btn.disabled=true;
    api("/user/logout",{method:"POST",json:{}}).then(function(){location.reload();}).catch(function(){location.reload();});
  });

  byId("password-form").addEventListener("submit",function(event){
    event.preventDefault();
    var current=byId("current-passcode").value;
    var next=byId("new-passcode").value;
    var confirm=byId("confirm-passcode").value;
    var msg=byId("password-msg");var btn=byId("password-submit");
    if(next.length<8){msg.className="msg bad";msg.textContent="The new passcode must be at least 8 characters.";return;}
    if(next!==confirm){msg.className="msg bad";msg.textContent="The two new passcodes do not match.";return;}
    btn.disabled=true;msg.className="msg";msg.textContent="";
    api("/user/password",{method:"POST",json:{current_passcode:current,new_passcode:next}}).then(function(d){
      msg.className="msg good";msg.textContent=d.message||"Passcode updated.";
      byId("current-passcode").value="";byId("new-passcode").value="";byId("confirm-passcode").value="";
    }).catch(function(e){
      msg.className="msg bad";msg.textContent=e.message||"Passcode change failed.";
    }).finally(function(){btn.disabled=false;});
  });

  var triggerBtn=byId("ws-trigger");
  if(triggerBtn)triggerBtn.addEventListener("click",function(){
    var studio=byId("ws-studio-select").value,topic=byId("ws-topic").value.trim();
    if(!topic){wsMsg("ws-studio-msg","Add a production topic first.",true);return;}
    triggerBtn.disabled=true;wsMsg("ws-studio-msg","Validating permission and dispatching…",false);
    api("/dashboard/produce",{method:"POST",json:{studio:studio,topic:topic}}).then(function(d){wsMsg("ws-studio-msg",(d.message||"Dispatched.")+" Job: "+(d.job_id||"—"),false);byId("ws-topic").value="";loadStudios();}).catch(function(e){wsMsg("ws-studio-msg","Trigger failed: "+e.message,true);}).finally(function(){triggerBtn.disabled=false;});
  });
  prefillUsername();
  boot();
})();
</script>
</body>
</html>`;
}

export function userDashboardPage(version) {
  return userDashboardHtml(version || "3.9.3");
}
