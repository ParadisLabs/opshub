export const ENGINE_VIEW_PERMISSIONS = Object.freeze({
  icc: ["icc"],
  trades: ["trades"],
  market: ["market"],
  news: ["news"],
  business_flip: ["business_flip"],
  flip: ["business_flip"],
  osint: ["osint"],
  infrastructure: ["infrastructure"],
  faceless_studio: ["faceless_studio"],
  "studio-en": ["faceless_studio"],
  faceless_turkce: ["faceless_turkce"],
  "studio-tr": ["faceless_turkce"],
  deep_history: ["deep_history"],
  "studio-dh": ["deep_history"],
  jobs: ["infrastructure"],
});

export function scopedEngineIdsFor(view) {
  const key = String(view || "").toLowerCase();
  return [...(ENGINE_VIEW_PERMISSIONS[key] || [key])];
}

/**
 * Scoped engine views for secondary (non-owner) users.
 *
 * Secondary users never receive the owner dashboard shell. This module renders
 * a separate, minimal HTML document per engine. All data still comes from the
 * existing /dashboard/* endpoints, which are filtered and authorized on the
 * server by the access middleware, so no owner markup or hidden controls leak.
 */
export function scopedEngineHtml(view, version = "3.9.3") {
  const v = String(version).replace(/[^0-9.]/g, "");
  const safeView = String(view || "").toLowerCase().replace(/[^a-z0-9_-]/g, "");
  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="color-scheme" content="dark"><title>OpsHub · ${safeView} (scoped)</title>
<style>
:root{--bg:#070b12;--bg2:#0b1320;--panel:#101a27;--panel2:#0c1521;--line:#243449;--line2:#2e4258;--text:#e9f1fb;--muted:#93a7bf;--cyan:#54d8c4;--green:#54d79a;--amber:#f3be63;--red:#ff7b7b;--blue:#8bbcff}
*{box-sizing:border-box}[hidden]{display:none !important}
body{margin:0;background:radial-gradient(ellipse at 15% 0%,#14243a 0%,var(--bg) 48%);color:var(--text);font:14px/1.5 Inter,ui-sans-serif,system-ui,-apple-system,"Segoe UI",sans-serif;min-height:100vh}
main{max-width:1200px;margin:auto;padding:20px 18px 56px}
.topbar{display:flex;justify-content:space-between;align-items:center;gap:12px;flex-wrap:wrap;margin-bottom:16px}
.brand{display:flex;align-items:center;gap:10px;font-weight:700;letter-spacing:-.01em}
.brand-mark{width:30px;height:30px;border-radius:9px;background:linear-gradient(135deg,var(--cyan),var(--blue));display:inline-flex;align-items:center;justify-content:center;color:#06121c;font-weight:800}
.pill{border:1px solid var(--line);border-radius:999px;padding:3px 9px;color:var(--muted);font-size:11px;text-transform:uppercase;letter-spacing:.06em;white-space:nowrap}
.pill.good{color:var(--green);border-color:#28694f}.pill.warn{color:var(--amber);border-color:#765a2e}.pill.bad{color:var(--red);border-color:#713d48}
.card{background:linear-gradient(145deg,#142033,var(--panel));border:1px solid var(--line);border-radius:14px;padding:16px;min-width:0;box-shadow:0 12px 30px #0002;margin-bottom:14px}
h1{font-size:20px;margin:0 0 4px;letter-spacing:-.02em}h2{font-size:12px;color:var(--muted);text-transform:uppercase;letter-spacing:.1em;margin:0 0 12px}
.grid{display:grid;gap:13px;grid-template-columns:repeat(auto-fit,minmax(250px,1fr))}
.engine{border:1px solid var(--line);border-radius:11px;padding:13px;background:#0b1420}
.small{font-size:12px;color:var(--muted)}.foot{color:var(--muted);font-size:11px;margin-top:10px}
button{background:var(--panel2);color:var(--text);border:1px solid var(--line);border-radius:9px;padding:8px 12px;cursor:pointer;font:inherit}
button:hover{border-color:var(--cyan)}button:disabled{opacity:.6;cursor:default}
input,select{background:#0b1420;color:var(--text);border:1px solid var(--line);border-radius:9px;padding:9px 10px;font:inherit}
.row{display:flex;justify-content:space-between;gap:12px;align-items:flex-start;padding:9px 0;border-top:1px solid #26364a;flex-wrap:wrap}
.row:first-child{border-top:0}
.scroll{max-height:420px;overflow:auto;border:1px solid var(--line);border-radius:11px}
table{width:100%;border-collapse:collapse;font-size:12px}
th{text-align:left;color:var(--muted);font-weight:500;text-transform:uppercase;font-size:10px;letter-spacing:.08em;padding:8px;border-bottom:1px solid var(--line)}
td{padding:9px 8px;border-bottom:1px solid #223146;vertical-align:top}
.empty{color:var(--muted);padding:15px}
.signal{border:1px solid var(--line);border-radius:11px;padding:11px 12px;background:#0b1420;margin-bottom:8px}
.signal-title{font-weight:600;font-size:14px}
.msg{min-height:18px;font-size:12px;margin-top:8px;color:var(--muted)}.msg.bad{color:var(--red)}.msg.good{color:var(--green)}
.login-wrap{min-height:70vh;display:flex;align-items:center;justify-content:center}
.login-card{width:100%;max-width:420px}
.control-row{display:flex;gap:9px;flex-wrap:wrap;align-items:center;margin:8px 0}
.mini-button{border:1px solid var(--line);border-radius:8px;background:#172638;color:var(--text);padding:6px 9px;font-size:12px;cursor:pointer}
canvas{width:100%;height:260px;background:#0b1420;border:1px solid var(--line);border-radius:11px;display:block}
@media(max-width:560px){main{padding:14px}.card{padding:13px}}
</style>
</head>
<body>
<main>
  <div class="topbar">
    <div class="brand"><span class="brand-mark">O</span><span>OpsHub</span><span class="small">v${v} · scoped</span></div>
    <div class="account-actions" style="display:flex;gap:8px">
      <a href="/user?overview=1" style="color:var(--blue);text-decoration:none;font-size:12px">Overview / Account</a>
      <span id="engine-nav" style="display:flex;gap:7px;flex-wrap:wrap"></span>
      <button type="button" id="logout-btn" hidden>Log out</button>
    </div>
  </div>

  <section id="login-view" class="login-wrap" hidden>
    <div class="card login-card">
      <h1>Sign in</h1>
      <p class="small">Use the username and passcode the owner gave you.</p>
      <form id="login-form" autocomplete="off">
        <input id="login-username" placeholder="Username" aria-label="Username" autocomplete="username">
        <input id="login-passcode" type="password" placeholder="Passcode" aria-label="Passcode" autocomplete="current-password">
        <button type="submit" id="login-submit" style="width:100%">Sign in</button>
      </form>
      <div class="msg" id="login-msg" role="status"></div>
    </div>
  </section>

  <section id="app-view" hidden>
    <div class="card">
      <h1 id="view-title">Engine view</h1>
      <div class="small" id="view-sub">Scoped to your approved access. Owner controls are not available here.</div>
      <div class="msg" id="view-msg" role="status"></div>
    </div>
    <div id="view-body"></div>
  </section>
</main>
<script>
(function(){
  "use strict";
  const VIEW = ${JSON.stringify(safeView)};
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
  var state={me:null,data:null};

  function showLogin(msg){
    byId("login-view").hidden=false;byId("app-view").hidden=true;byId("logout-btn").hidden=true;
    if(msg){byId("login-msg").className="msg bad";byId("login-msg").textContent=msg;}
  }
  function showApp(){
    byId("login-view").hidden=true;byId("app-view").hidden=false;byId("logout-btn").hidden=false;
    var permissions=myPerms(state.me),active=permissions.find(function(p){return p.engine_id===VIEW;});
    byId("view-title").textContent=(active&&active.engine_label?active.engine_label:VIEW.replace(/_/g," "))+" workspace";
    var nav=byId("engine-nav");nav.textContent="";
    permissions.forEach(function(p){var a=document.createElement("a");a.href="/user/engine/"+encodeURIComponent(p.engine_id);a.textContent=p.engine_label||p.engine_id;a.style.cssText="color:"+(p.engine_id===VIEW?"var(--cyan)":"var(--blue)")+";text-decoration:none;font-size:11px;padding:4px 7px;border:1px solid var(--line);border-radius:8px";if(p.engine_id===VIEW)a.setAttribute("aria-current","page");nav.appendChild(a);});
  }

  // Engine access check. /user/api/me returns permissions at the top level;
  // accept me.access as a fallback for older responses.
  function myPerms(me){
    return (me&&me.permissions)||(me&&me.access&&me.access.permissions)||[];
  }
  function hasEngine(me, ids){
    return myPerms(me).some(function(p){return ids.indexOf(p.engine_id)!==-1;});
  }
  function canWriteEngine(me, ids){
    return myPerms(me).some(function(p){return ids.indexOf(p.engine_id)!==-1 && p.can_write===true;});
  }

  function engineIdsFor(view){
    var permissionsByView = ${JSON.stringify(ENGINE_VIEW_PERMISSIONS)};
    return permissionsByView[view] || [view];
  }

  // ---- ICC view ----
  function renderIcc(){
    var body=byId("view-body");body.textContent="";
    // signals card
    var scard=node("div","card");scard.innerHTML="<h2>ICC signals</h2>";
    var sfilters=node("div","control-row");
    var statusSel=document.createElement("select");statusSel.id="icc-status-filter";
    ["","pending","opened","closed","rejected","dismissed"].forEach(function(v){var o=document.createElement("option");o.value=v;o.textContent=v||"All statuses";statusSel.appendChild(o);});
    var symSel=document.createElement("select");symSel.id="icc-sym-filter";var o0=document.createElement("option");o0.value="";o0.textContent="All instruments";symSel.appendChild(o0);
    var refreshBtn=node("button","mini-button","Refresh");refreshBtn.type="button";
    sfilters.appendChild(statusSel);sfilters.appendChild(symSel);sfilters.appendChild(refreshBtn);if(canWriteEngine(state.me,["icc"])){var runBtn=node("button","mini-button","Run shadow scan");runBtn.type="button";runBtn.addEventListener("click",function(){runBtn.disabled=true;api("/dashboard/icc/run",{method:"POST",json:{}}).then(function(d){var msg=byId("view-msg");msg.className="msg good";msg.textContent=d.message||"ICC shadow scan dispatched. No live order can be placed.";}).catch(function(e){var msg=byId("view-msg");msg.className="msg bad";msg.textContent="Scan failed: "+e.message;}).finally(function(){runBtn.disabled=false;});});sfilters.appendChild(runBtn);}
    scard.appendChild(sfilters);
    var signalsHost=node("div","scroll");signalsHost.id="icc-signals";signalsHost.appendChild(node("div","empty","Loading signals…"));
    scard.appendChild(signalsHost);
    var detail=node("div",null);detail.id="icc-detail";detail.hidden=true;detail.style.marginTop="14px";
    detail.appendChild(node("div","row",null));
    body.appendChild(scard);
    body.appendChild(detail);

    // chart
    var ccard=node("div","card");ccard.innerHTML="<h2>Chart</h2>";
    var canvas=document.createElement("canvas");canvas.id="icc-chart";canvas.width=900;canvas.height=260;
    ccard.appendChild(canvas);
    var chartNote=node("div","foot","");chartNote.id="icc-chart-note";
    ccard.appendChild(chartNote);
    body.appendChild(ccard);

    // notices
    var ncard=node("div","card");ncard.innerHTML="<h2>Trade notices</h2><div class='small' style='margin-bottom:8px'>An approved user can flag a signal for the owner to review. Read-only users can view notices only. The owner marks it taken or skipped. No live order is sent.</div>";
    var nhost=node("div","scroll");nhost.id="icc-notices";nhost.appendChild(node("div","empty","Loading notices…"));
    ncard.appendChild(nhost);
    var nrefresh=node("button","mini-button","Refresh");nrefresh.type="button";nrefresh.style.marginTop="8px";
    nrefresh.addEventListener("click",loadNotices);
    ncard.appendChild(nrefresh);
    body.appendChild(ncard);

    // instruments
    var icard=node("div","card");icard.innerHTML="<h2>Instruments</h2>";
    var ihost=node("div","scroll");ihost.id="icc-inst";ihost.appendChild(node("div","empty","Loading instruments…"));
    icard.appendChild(ihost);
    body.appendChild(icard);

    var iccSignals=[];
    var selected=null;

    function loadSignals(){
      var qs=[];var st=byId("icc-status-filter"),sy=byId("icc-sym-filter");
      if(st&&st.value)qs.push("status="+encodeURIComponent(st.value));
      if(sy&&sy.value)qs.push("symbol="+encodeURIComponent(sy.value));
      api("/dashboard/signals"+(qs.length?"?"+qs.join("&"):""),{cache:"no-store"}).then(function(d){
        iccSignals=d.signals||[];
        var host=byId("icc-signals");host.textContent="";
        if(!iccSignals.length){host.appendChild(node("div","empty","No stored signal yet."));return;}
        // populate symbol filter
        if(sy && sy.options.length<=1){
          var syms=[...new Set(iccSignals.map(function(s){return s.symbol;}))];
          syms.forEach(function(s){var o=document.createElement("option");o.value=s;o.textContent=s;sy.appendChild(o);});
        }
        iccSignals.forEach(function(sig){
          var card=node("div","signal");
          var head=node("div","row");head.style.borderTop="0";
          head.appendChild(node("div","signal-title",(sig.symbol||"")+" · "+(sig.side||"")+" · "+(sig.status||"")));
          head.appendChild(node("span","pill",sig.tier||""));
          card.appendChild(head);
          if(sig.entry!=null)card.appendChild(node("div","small","Entry "+sig.entry+" · SL "+sig.stop_loss+" · TP "+sig.take_profit+" · R "+sig.risk_reward));
          if(sig.reason)card.appendChild(node("div","small",sig.reason));
          var actions=node("div","control-row");
          var openBtn=node("button","mini-button","View chart");openBtn.type="button";
          openBtn.addEventListener("click",function(){selected=sig;loadChart(sig, (sig.timeframe||"15m"));detail.hidden=false;detail.querySelector(".row").textContent="";detail.querySelector(".row").appendChild(node("div","signal-title",(sig.symbol||"")+" · "+(sig.timeframe||"")));});
          actions.appendChild(openBtn);
          if(canWriteEngine(state.me,["icc"])){
            var flagBtn=node("button","mini-button","Flag as notice");flagBtn.type="button";
            flagBtn.addEventListener("click",function(){flagNotice(sig,flagBtn);});
            actions.appendChild(flagBtn);
          }
          card.appendChild(actions);
          host.appendChild(card);
        });
      }).catch(function(e){var host=byId("icc-signals");if(!host)return;host.textContent="";host.appendChild(node("div","empty","Signals unavailable: "+e.message));});
    }
    refreshBtn.addEventListener("click",loadSignals);
    statusSel.addEventListener("change",loadSignals);
    symSel.addEventListener("change",loadSignals);

    function loadChart(sig,tf){
      var canvas=byId("icc-chart");var note=byId("icc-chart-note");
      note.textContent="Loading "+sig.symbol+" "+tf+" candles…";
      api("/dashboard/icc/candles?symbol="+encodeURIComponent(sig.symbol)+"&interval="+encodeURIComponent(tf),{cache:"no-store"}).then(function(d){
        note.textContent=(d.source||"")+" · "+(d.bars||[]).length+" bars · fetched "+fmtTime(d.fetched_at)+(d.cached?" · cached":"");
        drawCandles(canvas,sig,d.bars||[]);
      }).catch(function(e){note.textContent="Chart unavailable: "+e.message;});
    }
    function drawCandles(canvas,sig,bars){
      var ctx=canvas.getContext("2d");var w=canvas.width,h=canvas.height;
      ctx.clearRect(0,0,w,h);ctx.fillStyle="#0b1420";ctx.fillRect(0,0,w,h);
      if(!bars.length){ctx.fillStyle="#93a7bf";ctx.font="12px sans-serif";ctx.fillText("No candles",10,20);return;}
      var min=Math.min.apply(null,bars.map(function(b){return b.low;}));
      var max=Math.max.apply(null,bars.map(function(b){return b.high;}));
      var range=max-min||1;var pad=6;var plotH=h-2*pad;var barW=Math.max(2,Math.floor((w-2*pad)/bars.length));
      bars.forEach(function(b,i){
        var x=pad+i*barW;var o=(b.open-min)/range*plotH;var c=(b.close-min)/range*plotH;var hi=(b.high-min)/range*plotH;var lo=(b.low-min)/range*plotH;
        var top=Math.min(o,c),bot=Math.max(o,c);
        ctx.strokeStyle=b.close>=b.open?"#54d79a":"#ff7b7b";ctx.fillStyle=ctx.strokeStyle;
        ctx.beginPath();ctx.moveTo(x+barW/2,pad+plotH-hi);ctx.lineTo(x+barW/2,pad+plotH-lo);ctx.stroke();
        ctx.fillRect(x+1,pad+plotH-bot,barW-2,Math.max(1,bot-top));
      });
      // markers for signal entry/sl/tp
      if(sig && sig.entry!=null){
        function y(v){return pad+plotH-(v-min)/range*plotH;}
        ctx.strokeStyle="#8bbcff";ctx.setLineDash([4,3]);ctx.beginPath();ctx.moveTo(0,y(sig.entry));ctx.lineTo(w,y(sig.entry));ctx.stroke();
        ctx.strokeStyle="#ff7b7b";ctx.beginPath();ctx.moveTo(0,y(sig.stop_loss));ctx.lineTo(w,y(sig.stop_loss));ctx.stroke();
        ctx.strokeStyle="#54d79a";ctx.beginPath();ctx.moveTo(0,y(sig.take_profit));ctx.lineTo(w,y(sig.take_profit));ctx.stroke();
        ctx.setLineDash([]);
      }
    }

    function flagNotice(sig,btn){
      btn.disabled=true;
      api("/dashboard/icc/notices",{method:"POST",json:{signal_id:sig.id||sig.signal_id,note:"Flagged from scoped view"}}).then(function(){
        btn.textContent="Flagged";loadNotices();
      }).catch(function(e){btn.disabled=false;alert(e.message);});
    }

    function loadNotices(){
      var host=byId("icc-notices");host.textContent="";host.appendChild(node("div","empty","Loading notices…"));
      api("/dashboard/icc/notices",{cache:"no-store"}).then(function(d){
        host.textContent="";var rows=d.notices||[];
        if(!rows.length){host.appendChild(node("div","empty","No notices yet."));return;}
        rows.forEach(function(n){
          var row=node("div","row");
          row.appendChild(node("div","row-title",(n.symbol||"")+" · "+(n.status||"")+" · by "+(n.submitted_by||"")+(n.note?" — "+n.note:"")));
          if(String(n.status||"")==="pending"){
            row.appendChild(node("span","small","Awaiting owner review"));
          } else {
            row.appendChild(node("span","small",(n.reviewed_by||"")+" · "+(n.review_note||"")));
          }
          host.appendChild(row);
        });
      }).catch(function(e){host.textContent="";host.appendChild(node("div","empty","Notices unavailable: "+e.message));});
    }

    function loadInstruments(){
      var host=byId("icc-inst");host.textContent="";host.appendChild(node("div","empty","Loading instruments…"));
      api("/dashboard/icc/instruments?interval=15m",{cache:"no-store"}).then(function(d){
        host.textContent="";var rows=d.instruments||d||[];
        if(!Array.isArray(rows)||!rows.length){host.appendChild(node("div","empty","No instruments."));return;}
        var table=node("table");var thead=document.createElement("thead");var hr=document.createElement("tr");
        ["Symbol","Timeframe","Source"].forEach(function(h){hr.appendChild(node("th",null,h));});thead.appendChild(hr);table.appendChild(thead);
        var tb=document.createElement("tbody");
        rows.forEach(function(r){
          var tr=document.createElement("tr");
          [r.symbol,r.timeframe||r.interval,r.source].forEach(function(v){tr.appendChild(node("td",null,v==null?"—":v));});
          tb.appendChild(tr);
        });
        table.appendChild(tb);host.appendChild(table);
      }).catch(function(e){host.textContent="";host.appendChild(node("div","empty","Instruments unavailable: "+e.message));});
    }

    loadSignals();loadNotices();loadInstruments();
  }

  // ---- Real engine workspaces (structured data, never raw JSON dumps) ----
  function panel(title, subtitle){
    var card=node("div","card");card.appendChild(node("h2",null,title));
    if(subtitle)card.appendChild(node("div","small",subtitle));
    return card;
  }
  function statusPill(value){
    var v=String(value||"unknown").toLowerCase();
    var cls=/success|complete|active|open|verified|released|good/.test(v)?"good":/fail|error|blocked|closed|revoked/.test(v)?"bad":"warn";
    return node("span","pill "+cls,value||"unknown");
  }
  function metricGrid(host,items){
    var g=node("div","grid");g.style.gridTemplateColumns="repeat(auto-fit,minmax(130px,1fr))";
    items.forEach(function(x){var c=node("div","engine");c.appendChild(node("div","small",x[0]));c.appendChild(node("div",null,String(x[1]??"—")));g.appendChild(c);});
    host.appendChild(g);
  }
  function table(host,headers,rows){
    var wrap=node("div","scroll");var t=node("table");var thead=document.createElement("thead"),hr=document.createElement("tr");
    headers.forEach(function(h){hr.appendChild(node("th",null,h));});thead.appendChild(hr);t.appendChild(thead);
    var tb=document.createElement("tbody");
    if(!rows.length){var tr=document.createElement("tr"),td=node("td","empty","No records available.");td.colSpan=headers.length;tr.appendChild(td);tb.appendChild(tr);}
    rows.forEach(function(row){var tr=document.createElement("tr");row.forEach(function(v){var td=node("td");if(v&&typeof v==="object"&&v.nodeType){td.appendChild(v);}else{td.textContent=v==null||v===""?"—":String(v);}tr.appendChild(td);});tb.appendChild(tr);});
    t.appendChild(tb);wrap.appendChild(t);host.appendChild(wrap);
  }
  function value(v){return v===null||v===undefined||v===""?"—":String(v);}
  function money(v){var n=Number(v);return v==null||!Number.isFinite(n)?"—":n.toLocaleString(undefined,{maximumFractionDigits:2});}
  function safeLink(url,label){
    if(!/^https:\/\//i.test(String(url||"")))return node("span","small",label||"");
    var a=node("a","small",label||"Open source");a.href=url;a.target="_blank";a.rel="noopener noreferrer";a.style.color="var(--blue)";return a;
  }
  function loadMarket(){
    var body=byId("view-body");body.textContent="";
    var summary=panel("Market intelligence","Economic calendar, market headlines and news · read-only workspace.");
    var metrics=node("div","grid");metrics.id="market-metrics";summary.appendChild(metrics);body.appendChild(summary);
    var cal=panel("Economic calendar","Times are shown in the configured dashboard timezone. Source values are preserved.");cal.id="market-calendar";cal.appendChild(node("div","empty","Loading calendar…"));body.appendChild(cal);
    var headlines=panel("Market headlines","Verified RSS headlines from the connected public feeds.");headlines.id="market-headlines";headlines.appendChild(node("div","empty","Loading headlines…"));body.appendChild(headlines);
    var news=panel("Market news","Upcoming and released events with actual provider values.");news.id="market-news";news.appendChild(node("div","empty","Loading market news…"));body.appendChild(news);
    api("/dashboard/markets/calendar?days=7",{cache:"no-store"}).then(function(d){
      var m=byId("market-metrics");m.textContent="";
      var s=d.summary||{};metricGrid(m,[["Events",s.total||0],["High impact",s.high_impact||0],["Upcoming",s.upcoming||0],["Released",s.released||0]]);
      var host=byId("market-calendar");host.textContent="";
      var next=d.next_high_impact;
      if(next){var b=node("div","signal");b.appendChild(node("strong",null,"Next high-impact event"));b.appendChild(node("div",null,(next.title||"")+" · "+(next.currency||next.country||"")+" · "+(next.local_time||fmtTime(next.ts))));host.appendChild(b);}
      table(host,["Local time","Event","Currency","Impact","Forecast","Previous","Actual"],(d.events||[]).map(function(e){return [e.local_time,e.title,e.currency||e.country,statusPill(e.impact),e.forecast,e.previous,e.actual];}));
      host.appendChild(node("div","foot","Source: "+((d.source&&d.source.name)||"Forex Factory")+" · "+(d.cached?"cached":"latest provider response")+(d.error?" · "+d.error:"")));
    }).catch(function(e){byId("market-calendar").textContent="Calendar unavailable: "+e.message;});
    api("/dashboard/markets/headlines",{cache:"no-store"}).then(function(d){
      var host=byId("market-headlines");host.textContent="";
      (d.items||[]).forEach(function(x){var c=node("div","signal");c.appendChild(node("div","signal-title",x.title));c.appendChild(node("div","small",(x.feed||"RSS")+" · "+fmtTime(x.published_at)));if(x.summary)c.appendChild(node("div","small",x.summary.replace(/<[^>]*>/g," ").slice(0,260)));c.appendChild(safeLink(x.link,"Read headline ↗"));host.appendChild(c);});
      if(!(d.items||[]).length)host.appendChild(node("div","empty","No headlines available from the feeds right now."));
    }).catch(function(e){byId("market-headlines").textContent="Headlines unavailable: "+e.message;});
    api("/dashboard/markets/news",{cache:"no-store"}).then(function(d){
      var host=byId("market-news");host.textContent="";
      metricGrid(host,[["Upcoming", (d.upcoming||[]).length],["Released with actual", (d.released||[]).length]]);
      table(host,["Event","Time","Currency","Forecast","Actual"],(d.upcoming||[]).concat(d.released||[]).map(function(e){return [e.title,e.local_time||fmtTime(e.ts),e.currency||e.country,e.forecast,e.actual];}));
    }).catch(function(e){byId("market-news").textContent="Market news unavailable: "+e.message;});
  }
  function loadNews(){
    var body=byId("view-body");body.textContent="";
    var feed=panel("News feed","RSS headlines and account notifications.");feed.id="news-feed";feed.appendChild(node("div","empty","Loading headlines…"));body.appendChild(feed);
    var alerts=panel("Notifications","Engine alerts available to your account.");alerts.id="news-alerts";
    var refresh=node("button","mini-button","Refresh");refresh.type="button";refresh.addEventListener("click",loadNews);alerts.appendChild(refresh);
    if(canWriteEngine(state.me,["news"])){var all=node("button","mini-button","Mark all read");all.type="button";all.style.marginLeft="8px";all.addEventListener("click",function(){api("/dashboard/notifications/read-all",{method:"POST",json:{}}).then(loadNews).catch(function(e){alert(e.message);});});alerts.appendChild(all);}
    alerts.appendChild(node("div","empty","Loading notifications…"));body.appendChild(alerts);
    api("/dashboard/headlines",{cache:"no-store"}).then(function(d){
      var host=byId("news-feed");host.textContent="";
      (d.items||[]).forEach(function(x){var c=node("div","signal");c.appendChild(node("div","signal-title",x.title));c.appendChild(node("div","small",(x.feed||"RSS")+" · "+fmtTime(x.published_at)));if(x.summary)c.appendChild(node("div","small",x.summary.replace(/<[^>]*>/g," ").slice(0,320)));c.appendChild(safeLink(x.link,"Open article ↗"));host.appendChild(c);});
      if(!(d.items||[]).length)host.appendChild(node("div","empty","No RSS headlines available."));
    }).catch(function(e){byId("news-feed").textContent="Headlines unavailable: "+e.message;});
    api("/dashboard/notifications",{cache:"no-store"}).then(function(d){
      var host=byId("news-alerts");var controls=host.querySelectorAll("button");host.textContent="";
      controls.forEach(function(b){host.appendChild(b);});
      var rows=d.notifications||d.items||[];
      rows.forEach(function(n){var c=node("div","row");var left=node("div");left.appendChild(node("div","row-title",n.title||n.type));left.appendChild(node("div","small",(n.detail||n.body||"")+" · "+fmtTime(n.created_at)));c.appendChild(left);c.appendChild(statusPill(n.read_at?"read":n.severity||"unread"));if(canWriteEngine(state.me,["news"])&&!n.read_at){var b=node("button","mini-button","Mark read");b.type="button";b.addEventListener("click",function(){api("/dashboard/notifications/"+encodeURIComponent(n.id)+"/read",{method:"POST",json:{}}).then(loadNews).catch(function(e){alert(e.message);});});c.appendChild(b);}host.appendChild(c);});
      if(!rows.length)host.appendChild(node("div","empty","You're all caught up. No notifications are currently stored."));
    }).catch(function(e){var host=byId("news-alerts");host.appendChild(node("div","empty","Notifications unavailable: "+e.message));});
  }
  function loadTrades(){
    var body=byId("view-body");body.textContent="";
    var paper=panel("Paper trade ledger","Plans are simulated records only. No broker orders are placed.");paper.id="trade-paper";paper.appendChild(node("div","empty","Loading paper plans…"));body.appendChild(paper);
    var history=panel("Trade history","Imported and tracked records, kept separate from paper plans.");history.id="trade-history";history.appendChild(node("div","empty","Loading trade history…"));body.appendChild(history);
    api("/dashboard/icc/paper-trades?limit=100",{cache:"no-store"}).then(function(d){
      var host=byId("trade-paper");host.textContent="";
      var rows=d.trades||[];metricGrid(host,[["Paper plans",rows.length],["Open",rows.filter(function(x){return x.status==="open";}).length],["Closed",rows.filter(function(x){return x.status==="closed";}).length]]);
      rows.forEach(function(t){var c=node("div","signal");var head=node("div","row");head.appendChild(node("div","signal-title",(t.symbol||"")+" · "+String(t.direction||"").toUpperCase()+" · "+(t.timeframe||"")));head.appendChild(statusPill(t.status));c.appendChild(head);c.appendChild(node("div","small","Entry "+money(t.entry)+" · Stop "+money(t.stop)+" · Initial stop "+money(t.initial_stop)+" · Size "+money(t.initial_size)));c.appendChild(node("div","small","Targets "+Object.keys(t.targets||{}).map(function(k){return k.toUpperCase()+" "+money(t.targets[k]);}).join(" · ")+" · Realized "+money(t.realized_r)+"R · Closed "+money(t.closed_percent)+"%"));c.appendChild(node("div","foot","PAPER / SHADOW · Updated "+fmtTime(t.updated_at)));host.appendChild(c);});
      if(!rows.length)host.appendChild(node("div","empty","No paper trade plans have been created yet."));
    }).catch(function(e){byId("trade-paper").textContent="Paper ledger unavailable: "+e.message;});
    api("/dashboard/icc/trades?limit=100",{cache:"no-store"}).then(function(d){
      var host=byId("trade-history");host.textContent="";
      table(host,["Symbol","Side","Mode","Entry","Exit","Result","Status"],(d.trades||[]).map(function(t){return [t.symbol,t.side||t.direction,t.mode,money(t.entry),money(t.exit||t.exit_price),t.realized_r==null?"—":money(t.realized_r)+"R",t.status];}));
      host.appendChild(node("div","foot",(d.count||0)+" stored trade record(s)."));
    }).catch(function(e){byId("trade-history").textContent="Trade history unavailable: "+e.message;});
  }
  function loadFlip(){
    var body=byId("view-body");body.textContent="";
    var top=panel("Business Flip · Deal Bridge","Saved opportunities, evidence and decision history. No purchase or seller message is sent from this view.");top.id="flip-summary";body.appendChild(top);
    var controls=node("div","control-row");var search=document.createElement("input");search.placeholder="Search saved deals";search.setAttribute("aria-label","Search saved deals");search.style.flex="1";var filter=document.createElement("select");["","active","attention","history","archived"].forEach(function(v){var o=document.createElement("option");o.value=v;o.textContent=v||"All saved deals";filter.appendChild(o);});var go=node("button","mini-button","Apply");go.type="button";controls.appendChild(search);controls.appendChild(filter);controls.appendChild(go);top.appendChild(controls);
    var list=panel("Saved deals","Only stored listings are shown. Discovery is never triggered automatically.");list.id="flip-deals";list.appendChild(node("div","empty","Loading saved deals…"));body.appendChild(list);
    function load(){var url="/dashboard/deals?limit=100"+(search.value.trim()?"&q="+encodeURIComponent(search.value.trim()):"")+(filter.value?"&state="+encodeURIComponent(filter.value):"");api(url,{cache:"no-store"}).then(function(d){var host=byId("flip-deals");host.textContent="";var rows=d.deals||[];metricGrid(host,[["Deals",rows.length],["Active",(d.summary&&d.summary.active)||0],["History",(d.summary&&d.summary.history)||0],["Skipped",(d.summary&&d.summary.skipped)||0]]);rows.forEach(function(x){var c=node("div","signal");var h=node("div","row");h.appendChild(node("div","signal-title",x.title||x.deal_id));h.appendChild(statusPill(x.status));c.appendChild(h);c.appendChild(node("div","small",(x.city||"")+" "+(x.country||"")+" · Asking "+money(x.asking)+" · Max offer "+money(x.max_offer)+" · Est. spread "+money(x.est_spread)));c.appendChild(node("div","small","Evidence: "+(x.usable_comps||0)+"/"+(x.comps_required||0)+" usable comps · confidence "+(x.comps_confidence||"—")));if((x.evidence||[]).length){var ev=node("div","small","Comparable evidence: "+x.evidence.slice(0,3).map(function(e){return money(e.price||e.sold_price);}).join(" · "));c.appendChild(ev);}if(x.decision)c.appendChild(node("div","foot","Decision: "+x.decision+" · "+fmtTime(x.decided_at)));host.appendChild(c);});if(!rows.length)host.appendChild(node("div","empty","No saved deals match this filter."));host.appendChild(node("div","foot","Discovery state: "+(d.discovery_state||d.discovery||"not queried")+" · read-only listing view."));}).catch(function(e){byId("flip-deals").textContent="Saved deals unavailable: "+e.message;});}
    go.addEventListener("click",load);filter.addEventListener("change",load);search.addEventListener("keydown",function(e){if(e.key==="Enter")load();});load();
  }
  function loadOsint(){
    var body=byId("view-body");body.textContent="";
    var top=panel("OSINT View","Public-source investigations and provenance. No private-account access or covert collection.");body.appendChild(top);
    if(canWriteEngine(state.me,["osint"])){
      var row=node("div","control-row"),q=document.createElement("input");q.placeholder="Domain, public profile or research query";q.maxLength=240;q.style.flex="1";var run=node("button","mini-button","Run public-source investigation");run.type="button";row.appendChild(q);row.appendChild(run);top.appendChild(row);
      var msg=node("div","msg");top.appendChild(msg);run.addEventListener("click",function(){if(!q.value.trim()){msg.textContent="Enter a query first.";return;}run.disabled=true;api("/dashboard/osint/run",{method:"POST",json:{target:q.value.trim()}}).then(function(){msg.textContent="Investigation queued.";loadOsint();}).catch(function(e){msg.textContent=e.message;}).finally(function(){run.disabled=false;});});
    }
    var list=panel("Investigations","Stored investigations and their current state.");list.id="osint-list";list.appendChild(node("div","empty","Loading investigations…"));body.appendChild(list);
    api("/dashboard/osint?limit=50",{cache:"no-store"}).then(function(d){var host=byId("osint-list");host.textContent="";var rows=d.investigations||[];rows.forEach(function(x){var c=node("div","signal");var h=node("div","row");h.appendChild(node("div","signal-title",x.query||x.target||x.id));h.appendChild(statusPill(x.status));c.appendChild(h);c.appendChild(node("div","small","Created "+fmtTime(x.created_at||x.started_at)+" · "+(x.source_count||x.sources_count||0)+" source(s)"));if(x.error)c.appendChild(node("div","small",x.error));host.appendChild(c);});if(!rows.length)host.appendChild(node("div","empty","No investigations have been stored yet."));var src=panel("Available public sources","Provider availability and credential requirements.");table(src,["Source","Description","Credential"],(d.sources||[]).slice(0,30).map(function(s){return [s.label,s.id,s.credential];}));host.appendChild(src);}).catch(function(e){byId("osint-list").textContent="OSINT data unavailable: "+e.message;});
  }
  function loadInfrastructure(){
    var body=byId("view-body");body.textContent="";
    var life=panel("Project lifecycle","Current project states and recent operational health.");life.id="infra-life";life.appendChild(node("div","empty","Loading lifecycle…"));body.appendChild(life);
    var analytics=panel("Production analytics","Persisted production and publishing counts; not platform reach analytics.");analytics.id="infra-analytics";body.appendChild(analytics);
    var schedules=panel("Schedules","Configured schedule records. Secondary access is read-only.");schedules.id="infra-schedules";schedules.appendChild(node("div","empty","Loading schedules…"));body.appendChild(schedules);
    var telegram=panel("Telegram bridge","Delivery and webhook health summary.");telegram.id="infra-telegram";telegram.appendChild(node("div","empty","Loading Telegram status…"));body.appendChild(telegram);
    api("/dashboard/lifecycle",{cache:"no-store"}).then(function(d){var host=byId("infra-life");host.textContent="";metricGrid(host,[["Projects",(d.projects||[]).length],["Healthy",(d.projects||[]).filter(function(p){return p.state==="running";}).length],["Stale",(d.projects||[]).filter(function(p){return (p.stale_jobs||[]).length>0;}).length]]);table(host,["Project","State","Latest activity","Stale jobs"],(d.projects||[]).map(function(p){return [p.name||p.id,statusPill(p.state),p.last_activity||"—",(p.stale_jobs||[]).length];}));}).catch(function(e){byId("infra-life").textContent="Lifecycle unavailable: "+e.message;});
    api("/dashboard/analytics",{cache:"no-store"}).then(function(d){var host=byId("infra-analytics");host.textContent="";var rows=Object.entries(d.studios||{});metricGrid(host,[["Studios",rows.length],["Recent productions",(d.recent_productions||[]).length],["Platform metrics",d.platform_metrics&&d.platform_metrics.available?"Connected":"Not connected"]]);table(host,["Studio","Productions","Status counts"],rows.map(function(r){return [r[0],r[1].productions,Object.entries(r[1].production_status||{}).map(function(x){return x[0]+": "+x[1];}).join(" · ")];}));}).catch(function(e){byId("infra-analytics").textContent="Analytics unavailable: "+e.message;});
    api("/dashboard/schedules",{cache:"no-store"}).then(function(d){var host=byId("infra-schedules");host.textContent="";var rows=d.schedules||d.items||[];table(host,["Name","Project","Status","Next run","Timezone"],rows.map(function(x){return [x.name||x.id,x.project||x.target,x.enabled===false?"paused":"active",fmtTime(x.next_run_at||x.next_at),x.timezone||d.default_timezone];}));host.appendChild(node("div","foot","Global stop: "+(d.safeguards&&d.safeguards.global_stop?"engaged":"not engaged")+" · schedule editing remains owner-only."));}).catch(function(e){byId("infra-schedules").textContent="Schedules unavailable: "+e.message;});
    api("/dashboard/telegram",{cache:"no-store"}).then(function(d){var host=byId("infra-telegram");host.textContent="";metricGrid(host,[["Bot",d.bot&&d.bot.configured?"Configured":"Unavailable"],["Inbound updates",d.inbound&&d.inbound.total||0],["Pending acknowledgements",d.pending_button_acks||0]]);host.appendChild(node("div","foot","Sensitive tokens and full chat identifiers are never displayed."));}).catch(function(e){byId("infra-telegram").textContent="Telegram status unavailable: "+e.message;});
  }
  function loadStudios(){
    var body=byId("view-body");body.textContent="";
    var top=panel("Studio operations","Production history, QA and delivery state. Publishing remains disabled from secondary dashboards.");body.appendChild(top);
    var list=panel("Recent production jobs","Jobs filtered to the studio(s) approved for your account.");list.id="studio-jobs";list.appendChild(node("div","empty","Loading production jobs…"));body.appendChild(list);
    api("/dashboard/data",{cache:"no-store"}).then(function(d){var host=byId("studio-jobs");host.textContent="";var rows=d.productions||[];var ids=engineIdsFor(VIEW);rows=rows.filter(function(p){var s=String(p.studio||"").toLowerCase();return (ids.indexOf("faceless_studio")>=0&&/trend|faceless/.test(s))||(ids.indexOf("faceless_turkce")>=0&&/crime|turk|true/.test(s))||(ids.indexOf("deep_history")>=0&&/history/.test(s));});rows.forEach(function(x){var c=node("div","signal");var h=node("div","row");h.appendChild(node("div","signal-title",x.topic||x.title||x.job_id));h.appendChild(statusPill(x.status));c.appendChild(h);c.appendChild(node("div","small",(x.studio||"")+" · "+(x.stage||"")+" · "+(x.progress||0)+"% · updated "+fmtTime(x.updated_at)));if(x.detail)c.appendChild(node("div","small",x.detail));host.appendChild(c);});if(!rows.length)host.appendChild(node("div","empty","No production jobs are visible for this studio yet."));}).catch(function(e){byId("studio-jobs").textContent="Studio data unavailable: "+e.message;});
  }
  function renderGeneric(){
    if(VIEW==="market"){loadMarket();return;}
    if(VIEW==="news"){loadNews();return;}
    if(VIEW==="trades"){loadTrades();return;}
    if(VIEW==="business_flip"||VIEW==="flip"){loadFlip();return;}
    if(VIEW==="osint"){loadOsint();return;}
    if(VIEW==="infrastructure"||VIEW==="jobs"){loadInfrastructure();return;}
    if(["faceless_studio","studio-en","faceless_turkce","studio-tr","deep_history","studio-dh"].indexOf(VIEW)>=0){loadStudios();return;}
    var body=byId("view-body");body.textContent="This engine view is not available yet.";
  }
  function boot(){
    api("/user/api/me",{cache:"no-store"}).then(function(me){
      state.me=me;
      var ids=engineIdsFor(VIEW);
      if(!hasEngine(me,ids)){
        showLogin("You do not have access to this engine.");
        return;
      }
      showApp();
      if(VIEW==="icc")renderIcc();else renderGeneric();
    }).catch(function(){ showLogin(); });
  }

  // login form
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
    api("/user/logout",{method:"POST",json:{}}).then(function(){location.reload();}).catch(function(){location.reload();});
  });

  boot();
})();
</script>
</body>
</html>`;
}

export function scopedEnginePage(view, version) {
  return scopedEngineHtml(view, version || "3.9.3");
}
