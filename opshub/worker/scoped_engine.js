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
      <a href="/user" style="color:var(--blue);text-decoration:none;font-size:12px">Personal dashboard</a>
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
    byId("view-title").textContent=VIEW.toUpperCase()+" · scoped view";
  }

  // Engine access check
  function hasEngine(me, ids){
    var perms=(me.access&&me.access.permissions)||[];
    if(!perms.length && me.user){ /* permissions may live in /dashboard/data */ }
    return perms.some(function(p){return ids.indexOf(p.engine_id)!==-1;});
  }

  function engineIdsFor(view){
    if(view==="icc"||view==="trades")return ["icc","trades"];
    if(view==="flip"||view==="business_flip")return ["business_flip"];
    if(view==="studio-en"||view==="faceless_studio")return ["faceless_studio"];
    if(view==="studio-tr"||view==="faceless_turkce")return ["faceless_turkce"];
    if(view==="studio-dh"||view==="deep_history")return ["deep_history"];
    if(view==="osint")return ["osint"];
    if(view==="jobs"||view==="infrastructure")return ["infrastructure"];
    if(view==="market")return ["market"];
    if(view==="news")return ["news"];
    return [view];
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
    sfilters.appendChild(statusSel);sfilters.appendChild(symSel);sfilters.appendChild(refreshBtn);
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
    var ncard=node("div","card");ncard.innerHTML="<h2>Trade notices</h2><div class='small' style='margin-bottom:8px'>Flag a signal for the owner to review. The owner marks it taken or skipped. No live order is sent.</div>";
    var nhost=node("div","scroll");nhost.id="icc-notices";nhost.appendChild(node("div","empty","Loading notices…"));
    ncard.appendChild(nhost);
    var nrefresh=node("button","mini-button","Refresh");nrefresh.type="button";nrefresh.style.marginTop="8px";
    nrefresh.addEventListener("click",loadNotices);
    ncard.appendChild(nrefresh);
    body.appendChild(ncard);

    // paper trades
    var pcard=node("div","card");pcard.innerHTML="<h2>Paper trades (backlog)</h2>";
    var phost=node("div","scroll");phost.id="icc-paper";phost.appendChild(node("div","empty","Loading paper trades…"));
    pcard.appendChild(phost);
    body.appendChild(pcard);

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
          var flagBtn=node("button","mini-button","Flag as notice");flagBtn.type="button";
          flagBtn.addEventListener("click",function(){flagNotice(sig,flagBtn);});
          actions.appendChild(flagBtn);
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

    function loadPaper(){
      var host=byId("icc-paper");host.textContent="";host.appendChild(node("div","empty","Loading paper trades…"));
      api("/dashboard/icc/paper-trades?limit=50",{cache:"no-store"}).then(function(d){
        host.textContent="";var rows=d.trades||d.paper_trades||[];
        if(!rows.length){host.appendChild(node("div","empty","No paper trades yet."));return;}
        var table=node("table");var thead=document.createElement("thead");var hr=document.createElement("tr");
        ["Symbol","Side","Entry","SL","TP","Status","Created"].forEach(function(h){hr.appendChild(node("th",null,h));});thead.appendChild(hr);table.appendChild(thead);
        var tb=document.createElement("tbody");
        rows.forEach(function(t){
          var tr=document.createElement("tr");
          [t.symbol,t.side,t.entry,t.stop_loss,t.take_profit,t.status,fmtTime(t.created_at)].forEach(function(v){tr.appendChild(node("td",null,v==null?"—":v));});
          tb.appendChild(tr);
        });
        table.appendChild(tb);host.appendChild(table);
      }).catch(function(e){host.textContent="";host.appendChild(node("div","empty","Paper trades unavailable: "+e.message));});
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

    loadSignals();loadNotices();loadPaper();loadInstruments();
  }

  // ---- Generic engine view (market, news, flip, osint, infra, studios) ----
  function renderGeneric(){
    var body=byId("view-body");body.textContent="";
    var info=node("div","card");info.innerHTML="<h2>Engine data</h2><div class='small'>Read-only data for this engine. Owner controls are not available here.</div>";
    var host=node("div","scroll");host.id="generic-data";host.appendChild(node("div","empty","Loading…"));
    info.appendChild(host);body.appendChild(info);

    var endpoints={
      "business_flip":["/dashboard/deals?limit=50"],
      "faceless_studio":["/dashboard/data"],
      "faceless_turkce":["/dashboard/data"],
      "deep_history":["/dashboard/data"],
      "osint":["/dashboard/osint"],
      "infrastructure":["/dashboard/lifecycle","/dashboard/schedules","/dashboard/analytics","/dashboard/telegram"],
      "market":["/dashboard/markets/calendar","/dashboard/markets/headlines","/dashboard/markets/news"],
      "news":["/dashboard/headlines","/dashboard/notifications"],
      "trades":["/dashboard/icc/paper-trades?limit=50","/dashboard/icc/trades"]
    };
    var eps=endpoints[VIEW]||["/dashboard/data"];
    var box=byId("generic-data");box.textContent="";
    eps.forEach(function(ep){
      var sec=node("div","card");sec.style.marginBottom="10px";
      sec.appendChild(node("h2",null,ep));
      var pre=node("pre",null,"Loading…");pre.style.whiteSpace="pre-wrap";pre.style.fontSize="11px";pre.style.maxHeight="260px";pre.style.overflow="auto";
      sec.appendChild(pre);
      box.appendChild(sec);
      api(ep,{cache:"no-store"}).then(function(d){pre.textContent=JSON.stringify(d,null,2).slice(0,8000);}).catch(function(e){pre.textContent="Unavailable: "+e.message;});
    });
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
      if(VIEW==="icc"||VIEW==="trades")renderIcc();else renderGeneric();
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
