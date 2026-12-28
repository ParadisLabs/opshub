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
@media(max-width:560px){main{padding:14px}.card{padding:13px}.account-actions{width:100%}.account-actions button{flex:1 1 auto}.grid{grid-template-columns:1fr}}
</style>
</head>
<body>
<main>
  <div class="topbar">
    <div class="brand"><span class="brand-mark">O</span><span>OpsHub</span><span class="small">v${String(version).replace(/[^0-9.]/g, "")}</span></div>
    <div class="account-actions">
      <span class="pill" id="access-pill" hidden>Checking</span>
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
      <h1 id="greeting">Welcome</h1>
      <div class="small" id="identity">Signed in</div>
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
    byId("logout-btn").hidden=true;byId("access-pill").hidden=true;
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
    var viewMap={icc:"icc",trades:"icc",business_flip:"flip",faceless_studio:"studio-en",faceless_turkce:"studio-tr",deep_history:"studio-dh",osint:"osint",infrastructure:"jobs",market:"overview",news:"overview"};
    permissions.forEach(function(perm){
      var card=node("div","engine");
      card.style.cursor="pointer";
      var targetView=viewMap[perm.engine_id]||"overview";
      var targetUrl="/dashboard#"+targetView;
      card.addEventListener("click",function(){window.open(targetUrl,"_blank","noopener");});
      var head=node("div","engine-head");
      var title=document.createElement("a");title.href=targetUrl;title.textContent=perm.engine_label||perm.engine_id;title.className="engine-title";title.style.cssText="color:inherit;text-decoration:none";title.target="_blank";title.rel="noopener";head.appendChild(title);
      head.appendChild(node("span","pill "+(perm.can_write?"warn":"good"),perm.can_write?"Approved actions":"Read-only"));
      card.appendChild(head);
      if(perm.description)card.appendChild(node("div","small",perm.description));
      card.appendChild(node("div","small",engineStatus(perm,data)));
      if(perm.read){var caps=node("div","caps");var r=document.createElement("strong");r.textContent="You can read: ";caps.appendChild(r);caps.appendChild(document.createTextNode(perm.read));card.appendChild(caps);}
      if(perm.can_write&&perm.approved){var caps2=node("div","caps");var w=document.createElement("strong");w.textContent="You can do: ";caps2.appendChild(w);caps2.appendChild(document.createTextNode(perm.approved));card.appendChild(caps2);}else{card.appendChild(node("div","foot","View only. Write actions are refused by the server."));}
      var openLink=document.createElement("a");openLink.href=targetUrl;openLink.textContent="Open in full dashboard ↗";openLink.style.cssText="display:inline-block;margin-top:8px;font-size:12px;color:var(--blue);text-decoration:none";      openLink.target="_blank";openLink.rel="noopener";card.appendChild(openLink);
      host.appendChild(card);
    });
  }

  function applyAccessNote(){
    var list=(state.data&&state.data.access&&state.data.access.permissions)||[];
    var writeCount=list.filter(function(p){return p.can_write;}).length;
    var pill=byId("access-pill");pill.hidden=false;
    if(!list.length){pill.className="pill";pill.textContent="No engines";}
    else if(writeCount===0){pill.className="pill good";pill.textContent="Read-only";}
    else{pill.className="pill warn";pill.textContent="Approved actions";}
    var note=byId("access-note");
    note.hidden=false;
    note.textContent=writeCount===0
      ?"Your account is read-only. You can view authorized engines but cannot change data."
      :"Your account has read access and approved write actions for "+writeCount+" engine(s). Everything else is blocked.";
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

  function loadData(){
    api("/dashboard/data",{cache:"no-store"}).then(function(data){
      state.data=data;renderSignals(data);renderEngines(data);applyAccessNote();
    }).catch(function(e){
      byId("engines-note").textContent="Your dashboard data could not be loaded: "+e.message;
      byId("signals-note").textContent="Your engine signals could not be loaded: "+e.message;
    });
  }

  function showApp(me){
    state.me=me;
    byId("login-view").hidden=true;byId("app-view").hidden=false;byId("logout-btn").hidden=false;
    var name=me.user&&me.user.display_name?me.user.display_name:"there";
    byId("greeting").textContent="Welcome, "+name;
    byId("identity").textContent="@"+(me.user?me.user.username:"")+" · personal dashboard";
    byId("account-identity").textContent=(me.user?me.user.display_name:"")+" (@"+(me.user?me.user.username:"")+")";
    byId("session-expiry").textContent=fmtTime(me.expires_at);
    if(me.user&&me.user.must_change_password){
      byId("access-note").hidden=false;
      byId("access-note").textContent="You are using a temporary passcode. Set your own passcode under Account.";
    }
    loadData();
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
