
(function(){
'use strict';
var SERVER='Linear';
var MISSION_PARENT='Validation/Mission Notes';
var THEME_KEY='fo-weekly-theme';
var DAY=86400000;
var NS='http://www.w3.org/2000/svg';
var DEF={workdays:5,val:1,dev:2,objPoints:3,extraPoints:5,project:'Flight test van outfitting',autoSync:true,wxWind:20,wxStop:30,wxVis:3,wxCeil:1000,
  checklist:['Airspace authorization confirmed (LAANC, waiver or COA)','NOTAMs and TFRs checked for the flight window','Weather go/no-go reviewed','Remote pilot certificate and currency checked','Aircraft inspected per the Pre-flight SOP','Batteries charged and checked','Equipment packed against the packing list','Crew briefed: roles, objectives, lost link and emergency plan','Launch, landing and emergency landing areas set','Site permission confirmed']};
var W={val:40,dev:35,proj:25};
var DOC_ID='809b0d91-3799-4325-9dda-80c2d155d673';
var TEAM='Askari Defense',PROJECT='Flight Ops Progress Tracker',LABEL='Completed To-Date';
var DOC_ANCHOR='| Status | Issue | Objective | Logged (week of) |\n| -- | -- | -- | -- |\n';
var syncState={};
var syncChain=Promise.resolve();
var HOLIDAYS=[{from:'2026-12-21',to:'2027-01-03',label:'Christmas hiatus'}];
function holidayFor(ws){
  for(var i=0;i<HOLIDAYS.length;i++){var hd=HOLIDAYS[i];if(ws.getTime()>=fromKey(hd.from).getTime()&&ws.getTime()<=fromKey(hd.to).getTime())return hd.label;}
  return null;
}

var cfg=clone(DEF);
var weeks={};
var data={missions:[],issues:[],docs:[],loaded:false,at:null};
var db=null,permWrite=true,canWrite=false;
function syncCanWrite(){canWrite=permWrite&&opsIn;}
var $=function(id){return document.getElementById(id)};

function clone(o){return JSON.parse(JSON.stringify(o))}
function clamp(n,a,b){return Math.min(b,Math.max(a,n))}
function weekStart(d){var x=new Date(d.getFullYear(),d.getMonth(),d.getDate());var wd=(x.getDay()+6)%7;x.setDate(x.getDate()-wd);return x}
function addDays(d,n){var x=new Date(d.getFullYear(),d.getMonth(),d.getDate());x.setDate(x.getDate()+n);return x}
function fmt(d,o){return d.toLocaleDateString(undefined,o||{month:'short',day:'numeric'})}
function wkey(ws){return ws.getFullYear()+'-'+String(ws.getMonth()+1).padStart(2,'0')+'-'+String(ws.getDate()).padStart(2,'0')}
function fromKey(k){var p=k.split('-');return new Date(+p[0],+p[1]-1,+p[2])}
function range(ws){var e=addDays(ws,6);return ws.getMonth()===e.getMonth()?fmt(ws)+' – '+e.getDate():fmt(ws)+' – '+fmt(e)}
function h(tag,attrs){
  var el=document.createElement(tag);
  if(attrs)for(var k in attrs){if(k==='class')el.className=attrs[k];else if(k==='text')el.textContent=attrs[k];else el.setAttribute(k,attrs[k]);}
  for(var i=2;i<arguments.length;i++){var c=arguments[i];if(c==null)continue;el.appendChild(typeof c==='string'?document.createTextNode(c):c);}
  return el;
}
function sv(tag,attrs){var el=document.createElementNS(NS,tag);for(var k in attrs)el.setAttribute(k,attrs[k]);return el;}
function safeUrl(u){return typeof u==='string'&&u.indexOf('https://')===0?u:null}
function plural(n,w){return n+' '+w+(n===1?'':'s')}

/* ---------- theme ---------- */
var themeMode='dark';
var themeMq=window.matchMedia?window.matchMedia('(prefers-color-scheme: dark)'):null;
function resolveTheme(m){return m==='auto'?(themeMq&&!themeMq.matches?'light':'dark'):m}
function applyTheme(m){
  themeMode=m;var r=resolveTheme(m);document.documentElement.setAttribute('data-theme',r);
  var s=document.querySelectorAll('[data-theme-btn]');for(var i=0;i<s.length;i++)s[i].setAttribute('aria-pressed',String(s[i].getAttribute('data-theme-btn')===m));
  var tt=document.getElementById('theme-toggle');if(tt)tt.setAttribute('aria-label',r==='dark'?'Switch to day mode':'Switch to night mode');
}
(function(){try{var s=localStorage.getItem(THEME_KEY);if(s==='light'||s==='dark'||s==='auto')themeMode=s;}catch(e){}document.documentElement.setAttribute('data-theme',resolveTheme(themeMode));})();
function setTheme(m){applyTheme(m);try{localStorage.setItem(THEME_KEY,m);}catch(e){}}
if(themeMq&&themeMq.addEventListener)themeMq.addEventListener('change',function(){if(themeMode==='auto')applyTheme('auto');});
$('theme-toggle').addEventListener('click',function(e){var b=e.currentTarget;themeSweep(function(){setTheme(resolveTheme(themeMode)==='dark'?'light':'dark');},b);});
applyTheme(themeMode);

/* ---------- Linear ---------- */
function parseMission(doc){
  var p=doc.parentDocument;
  if(!p||p.title!==MISSION_PARENT)return null;
  var m=/^\s*(\d{1,2})\/(\d{1,2})\/(\d{4})\s*\(([^)]*)\)/.exec(doc.title||'');
  if(!m)return null;
  var y=+m[3],fixed=false,d=new Date(y,+m[1]-1,+m[2]);
  if(d.getTime()>Date.now()+120*DAY){d=new Date(y-1,+m[1]-1,+m[2]);fixed=true;}
  var kind=m[4];
  return {id:doc.id,title:doc.title,date:d,kind:kind,url:doc.url,fixedYear:fixed,
    val:/validation/i.test(kind),dev:/\bdev\b|regression|tuning/i.test(kind)};
}
function doneDate(i){
  if(i.statusType!=='completed')return null;
  var m=/week of (\d{4})-(\d{2})-(\d{2})/.exec(i.description||'');
  if(m)return new Date(+m[1],+m[2]-1,+m[3]);
  if(i.completedAt){var c=new Date(i.completedAt);if(c.getTime()>=new Date(2026,11,14).getTime())return c;}
  return null;
}
function parsePayload(res){
  var p=res&&res.payload;
  if(typeof p==='string'){try{p=JSON.parse(p)}catch(e){p=null}}
  return p||{};
}
async function pageAll(mcp,tool,input,key){
  var all=[],cursor=null,guard=0;
  do{
    var inp=Object.assign({},input);if(cursor)inp.cursor=cursor;
    var res=await mcp.callTool(SERVER,tool,inp,{cache:{refresh:true}});
    var p=parsePayload(res);
    all=all.concat(p[key]||[]);
    cursor=p.hasNextPage?p.cursor:null;
  }while(cursor&&++guard<25);
  return all;
}
var mcpNs=null;
async function load(){
  try{
    if(!mcpNs)mcpNs=await claude.use('mcp');
    if(!mcpNs){if(isViewer())showViewerMsg();else showMsg('Linear is not available in this view, so mission counts start at zero. Everything you type still works.');data.loaded=true;return;}
    var res=await Promise.all([
      pageAll(mcpNs,'list_documents',{initiativeId:'I-9',fields:['title','url','parentDocument'],limit:100},'documents'),
      pageAll(mcpNs,'list_issues',{project:'Flight Ops Progress Tracker',limit:100},'issues')
    ]);
    var missions=[];
    res[0].forEach(function(d){var m=parseMission(d);if(m)missions.push(m);});
    var par=res[0].filter(function(d){return d.title===MISSION_PARENT})[0];
    if(par&&par.id)data.missionParentId=par.id;
    data.missions=missions;data.issues=res[1];data.docs=res[0].filter(function(d){return d&&d.id&&d.title;});
    data.loaded=true;data.at=new Date();
    showMsg(null);
    autoSyncAll();
    loadEquipment(eq.state==='ready');
    homeSync();
  }catch(e){
    data.loaded=true;showError(e);
  }finally{renderAll();}
}
function showMsg(text,bad){
  var box=$('msg');box.textContent='';
  if(text)box.appendChild(h('div',{class:'notice'+(bad?' bad':''),role:'status',text:text}));
}
function isViewer(){return !!(window.appBridge&&window.appBridge.viewer);}
/* someone who chose "I'm not an editor" in the app: say what works and how to connect */
function showViewerMsg(){
  var box=$('msg');box.textContent='';
  var b=h('button',{type:'button',class:'linkbtn',style:'font-weight:600;margin-left:6px',text:'Connect to Linear'});
  b.addEventListener('click',function(){window.appBridge.connect();});
  box.appendChild(h('div',{class:'notice',role:'status'},h('span',{text:'Viewing without Linear. Weather & Airspace works fully. The log, Mission Notes and reports are kept in Linear, so they show nothing until you connect.'}),b));
}
function showError(e){
  var c=e&&e.code,t;
  if(c==='needs_reauth')t='Linear needs to be reconnected. Reconnect it in claude.ai under Settings, Connectors.';
  else if(c==='server_not_connected'||c==='selection_required')t='Linear is not connected for your account. Connect it in claude.ai under Settings, Connectors.';
  else if(c==='not_in_manifest'||c==='approval_required'||c==='consent_required')t='Linear access was not allowed for this page. Allow it when asked, then refresh from Settings.';
  else if(c==='server_unavailable'||c==='upstream_error')t='Linear did not answer. Refresh from Settings to try again.';
  else t='Could not load data from Linear'+(c?' ('+c+')':'')+'.';
  showMsg(t+' Your own numbers are unaffected.',true);
}

/* ---------- saved data ---------- */
var chains={};
function persist(path,obj){
  if(!db)return;
  chains[path]=(chains[path]||Promise.resolve()).then(function(){return db.doc(path).set(obj)}).catch(function(e){
    if(e&&e.code==='invalid_argument'){permWrite=false;syncCanWrite();showMsg('This view can read the log but not change it. Ask the owner for edit access.');renderAll();}
    else showMsg('Could not save that change. Try again in a moment.',true);
  });
}
function getWeek(k){var w=weeks[k]||{};return {val:w.val,dev:w.dev,proj:w.proj,notes:typeof w.notes==='string'?w.notes:'',objectives:Array.isArray(w.objectives)?w.objectives.slice():[],
  sync:Array.isArray(w.sync)?w.sync.filter(function(e){return e&&typeof e.t==='string'}).slice():[]};}
function clean(w){var o={objectives:w.objectives};['val','dev','proj'].forEach(function(f){if(typeof w[f]==='number')o[f]=w[f];});if(w.notes)o.notes=w.notes.slice(0,2000);
  if(w.sync&&w.sync.length)o.sync=w.sync.slice(-200).map(function(e){var r={t:String(e.t).slice(0,200)};if(e.id)r.id=String(e.id).slice(0,20);if(e.u)r.u=String(e.u).slice(0,300);return r;});return o;}
function saveWeek(k,w){weeks[k]=clean(w);persist('weeks/'+k,clean(w));renderAll();homeSync();}
var cfgTimer=null;
function saveCfg(){clearTimeout(cfgTimer);cfgTimer=setTimeout(function(){persist('config/main',clone(cfg));},500);}
function applyCfg(d){
  if(!d)return;
  ['workdays','val','dev','objPoints','extraPoints','wxWind','wxStop','wxVis','wxCeil'].forEach(function(k){if(typeof d[k]==='number')cfg[k]=d[k];});
  if(typeof d.project==='string'&&d.project)cfg.project=d.project.slice(0,80);
  if(typeof d.autoSync==='boolean')cfg.autoSync=d.autoSync;
  if(Array.isArray(d.checklist))cfg.checklist=d.checklist.map(function(x){return String(x==null?'':x).replace(/[<>\r\n]/g,' ').replace(/\s+/g,' ').trim().slice(0,140);}).filter(Boolean).slice(0,30);
}
async function initStore(){
  try{
    var user=await claude.use('user');
    if(user){var ce=await user.canEdit(),ow=await user.isOwner();permWrite=!!(ce||ow);syncCanWrite();}
    db=await claude.use('db');
  }catch(e){db=null;}
  if(!db&&isViewer()){permWrite=false;syncCanWrite();showViewerMsg();renderAll();return;}
  if(!db){showMsg('Saving is not available in this view. Changes will not be kept after you close the page.');renderAll();return;}
  var t=setTimeout(function(){if(!$('msg').firstChild)showMsg('Saved numbers are taking a while to load.');},10000);
  db.doc('config/main').onSnapshot(function(s){clearTimeout(t);if(s.exists)applyCfg(s.data());renderAll();},function(){});
  db.collection('weeks').onSnapshot(function(q){
    clearTimeout(t);var m={};q.docs.forEach(function(d){m[d.id]=d.data();});weeks=m;renderAll();autoSyncAll();
  },function(e){if(e&&e.code==='revoked')showMsg('Saved numbers are no longer reachable from this view.');});
}

/* ---------- objectives to Linear ---------- */
function missionName(t){var n=t.replace(/^\s*\d{1,2}\/\d{1,2}\/\d{4}\s*/,'');var m=/^\(([^)]*)\)\s*([\s\S]*)$/.exec(n);return m?m[1]+' mission'+(m[2]?' · '+m[2]:''):n;}
function norm(s){return String(s||'').toLowerCase().replace(/\s+/g,' ').trim()}
function stripId(t){var m=/^(ASK-\d+)\s+([\s\S]*)$/.exec(t);return m?{id:m[1],title:m[2]}:null}
function iid(i){return i.identifier||i.id}
function issueByTitle(text){
  var n=norm(text);
  for(var j=0;j<data.issues.length;j++){var i=data.issues[j];if(i.statusType==='completed'&&norm(i.title)===n)return i;}
  return null;
}
function syncDate(key){return key===wkey(weekStart(new Date()))?wkey(new Date()):key}
function syncInfo(key,text){
  var wk=getWeek(key),n=norm(text);
  for(var j=0;j<wk.sync.length;j++){if(norm(wk.sync[j].t)===n)return {id:wk.sync[j].id,url:wk.sync[j].u};}
  var s=stripId(text);
  if(s){
    for(var k=0;k<data.issues.length;k++){if(iid(data.issues[k])===s.id)return {id:s.id,url:data.issues[k].url};}
    return {id:s.id};
  }
  var i=issueByTitle(text);
  return i?{id:iid(i),url:i.url}:null;
}
function okLine(id,url){
  var u=safeUrl(url),el=h('div',{class:'s ok'},'In Completed Objectives');
  el.appendChild(document.createTextNode(' · '));
  el.appendChild(u?h('a',{href:u,target:'_blank',rel:'noopener',text:id}):document.createTextNode(id));
  return el;
}
function unifiedObjectives(w){
  var out=[],seen={};
  w.wk.objectives.forEach(function(t){
    var s0=stripId(t),title=s0?s0.title:t,nn=norm(title);if(seen[nn])return;seen[nn]=1;
    var info=syncInfo(w.key,t)||{};
    out.push({title:title,id:s0?s0.id:info.id||null,url:info.url||null,text:t});
  });
  w.objsAuto.forEach(function(i){var nn=norm(i.title);if(seen[nn])return;seen[nn]=1;out.push({title:i.title,id:iid(i),url:i.url,text:null});});
  return out;
}
function syncStatus(key,text){
  var info=syncInfo(key,text);
  if(info){
    var u=safeUrl(info.url),el=h('div',{class:'s ok'},'In Completed Objectives');
    if(info.id){el.appendChild(document.createTextNode(' · '));el.appendChild(u?h('a',{href:u,target:'_blank',rel:'noopener',text:info.id}):document.createTextNode(info.id));}
    return el;
  }
  if(!cfg.autoSync)return null;
  var st=syncState[text];
  if(st==='error'){
    var el2=h('div',{class:'s bad'},'Not added to Linear.'),b=h('button',{type:'button',class:'linkbtn',text:'Retry'});
    b.addEventListener('click',function(){delete syncState[text];queueSync(key,text,syncDate(key));renderAll();});
    el2.appendChild(b);return el2;
  }
  if(st==='queued'||st==='working')return h('div',{class:'s',text:'Adding to Completed Objectives…'});
  if(!mcpNs||!canWrite)return null;
  return h('div',{class:'s',text:data.at?'Will be added to Completed Objectives':'Waiting for Linear…'});
}
function queueSync(key,text,dateStr){
  if(!mcpNs||!canWrite||!cfg.autoSync||!data.at)return;
  if(syncState[text]||syncInfo(key,text))return;
  syncState[text]='queued';
  syncChain=syncChain.then(function(){return doSync(key,text,dateStr)}).catch(function(){});
}
function autoSyncAll(){
  if(!mcpNs||!canWrite||!cfg.autoSync||!data.at)return;
  Object.keys(weeks).sort().forEach(function(k){getWeek(k).objectives.forEach(function(t){queueSync(k,t,syncDate(k));});});
}
function cell(t){return String(t).replace(/\|/g,'\\|').replace(/[<>]/g,'').replace(/\s+/g,' ')}
async function addDocRow(id,url,text,dateStr){
  var label=fromKey(dateStr).toLocaleDateString('en-US',{month:'short',day:'numeric'});
  var row='| <linear-highlight color="green">✅ Completed</linear-highlight> | ['+id+'](<'+url+'>) | '+cell(text)+' | '+label+' |\n';
  await mcpNs.callTool(SERVER,'save_document',{id:DOC_ID,patch:[{op:'insert_after',anchor:DOC_ANCHOR,text:row}]});
  try{
    var res=await mcpNs.callTool(SERVER,'get_document',{id:DOC_ID},{cache:{refresh:true}});
    var c=parsePayload(res).content||'';
    var m=/([\u{1F7E9}\u2B1C]{20}) \*\*(\d+)%\*\* \((\d+) of (\d+) tracker items\)/u.exec(c);
    var hd=/## ✅ (\d+) objectives completed/.exec(c);
    var rw=/(<linear-highlight color="green">\*\*Completed\*\*<\/linear-highlight> \| )\*\*(\d+)\*\*( \|)/.exec(c);
    if(m&&hd&&rw){
      var N=+m[3]+1,M=+m[4]+1,g=Math.round(N/M*20);
      var bar=new Array(g+1).join('🟩')+new Array(20-g+1).join('⬜');
      await mcpNs.callTool(SERVER,'save_document',{id:DOC_ID,patch:[
        {op:'replace',old_string:m[0],new_string:bar+' **'+Math.round(N/M*100)+'%** ('+N+' of '+M+' tracker items)'},
        {op:'replace',old_string:hd[0],new_string:'## ✅ '+(+hd[1]+1)+' objectives completed'},
        {op:'replace',old_string:rw[0],new_string:rw[1]+'**'+(+rw[2]+1)+'**'+rw[3]}]});
    }
  }catch(e){return 'counts';}
  return null;
}
async function doSync(key,text,dateStr){
  syncState[text]='working';renderAll();
  var warn=null;
  try{
    if(getWeek(key).objectives.indexOf(text)<0){delete syncState[text];renderAll();return;}
    data.issues=await pageAll(mcpNs,'list_issues',{project:PROJECT,limit:100},'issues');
    var ex=issueByTitle(text),id,url;
    if(ex){id=iid(ex);url=ex.url;}
    else{
      var res=await mcpNs.callTool(SERVER,'save_issue',{team:TEAM,project:PROJECT,title:text,state:'Done',labels:[LABEL],
        description:'Logged in Flight Operations Home. Completed: week of '+dateStr+'.'});
      var p=parsePayload(res);
      url=p.url;id=p.identifier||p.id;
      if(!/^[A-Z]+-\d+$/.test(String(id||''))){var mm=/issue\/([A-Z]+-\d+)/.exec(String(url||''));id=mm?mm[1]:null;}
      if(!id||!safeUrl(url))throw new Error('unexpected_response');
      data.issues.push({id:id,identifier:id,title:text,statusType:'completed',description:'week of '+dateStr,url:url});
      try{warn=await addDocRow(id,url,text,dateStr);}catch(e){warn='doc';}
    }
    var wk=getWeek(key);
    if(wk.objectives.indexOf(text)>=0&&!wk.sync.some(function(e){return norm(e.t)===norm(text)})){wk.sync.push({t:text,id:id,u:url});saveWeek(key,wk);}
    delete syncState[text];
    if(warn==='doc')showMsg('Added '+id+' to Linear, but the Completed Objectives page was not updated. Add its row by hand.',true);
    else if(warn==='counts')showMsg('Added '+id+' to Completed Objectives. The totals at the top of that page were not refreshed.',true);
  }catch(e){
    syncState[text]='error';
    showMsg('Could not add an objective to Linear. Use Retry on its row.',true);
  }
  renderAll();
}

/* ---------- scoring ---------- */
function target(id){return Math.max(1,Math.round((+cfg[id]||0)*cfg.workdays/5))}
function inWeek(d,ws){var t=d.getTime();return t>=ws.getTime()&&t<addDays(ws,7).getTime()}
function compute(ws){
  var k=wkey(ws),wk=getWeek(k);
  var missions=data.missions.filter(function(m){return inWeek(m.date,ws)}).sort(function(a,b){return a.date-b.date});
  var auto={val:missions.filter(function(m){return m.val&&!isPlanned(m)}).length,dev:missions.filter(function(m){return m.dev&&!isPlanned(m)}).length};
  var objsAuto=data.issues.filter(function(i){var d=doneDate(i);return d&&inWeek(d,ws)});
  var val=typeof wk.val==='number'?wk.val:auto.val,dev=typeof wk.dev==='number'?wk.dev:auto.dev;
  var pp=typeof wk.proj==='number'?wk.proj:null;
  var rows={
    val:{w:W.val,actual:val,target:target('val'),auto:auto.val,manual:typeof wk.val==='number',active:true},
    dev:{w:W.dev,actual:dev,target:target('dev'),auto:auto.dev,manual:typeof wk.dev==='number',active:true},
    proj:{w:W.proj,actual:pp==null?0:pp,target:100,manual:pp!=null,active:pp!=null}
  };
  var wsum=0,acc=0;
  Object.keys(rows).forEach(function(id){var r=rows[id];r.frac=Math.min(1,r.actual/r.target);if(r.active){wsum+=r.w;acc+=r.w*r.frac;}});
  var base=wsum?acc/wsum*100:0;
  var seen={},doneCount=0;
  wk.objectives.forEach(function(t){var n=norm(t.replace(/^ASK-\d+\s+/,''));if(!seen[n]){seen[n]=1;doneCount++;}});
  objsAuto.forEach(function(i){var n=norm(i.title);if(!seen[n]){seen[n]=1;doneCount++;}});
  var bonus=Math.max(0,cfg.objPoints)*doneCount;
  // Every validation or development mission above the weekly target earns extra points, with no cap.
  rows.val.extra=Math.max(0,rows.val.actual-rows.val.target);
  rows.dev.extra=Math.max(0,rows.dev.actual-rows.dev.target);
  var extra=rows.val.extra+rows.dev.extra;
  var extraBonus=Math.max(0,cfg.extraPoints)*extra;
  return {ws:ws,key:k,holiday:holidayFor(ws),wk:wk,missions:missions,objsAuto:objsAuto,rows:rows,doneCount:doneCount,base:Math.round(base),bonus:Math.round(bonus),extra:extra,extraBonus:Math.round(extraBonus),score:Math.round(base+bonus+extraBonus)};
}
function verdict(w,isCur){
  if(w.holiday&&w.score===0)return w.holiday;
  if(w.score>=100)return w.score>100?'Above target':'Goals hit';
  if(w.score>=70)return 'On track';
  if(w.score>=40)return isCur?'Catching up':'Partial week';
  return w.score>0?'Getting started':'No entries yet';
}

/* ---------- editor (home + sheet) ---------- */
function droneEl(cls){
  var g=sv('g',{class:'drone '+cls});g.style.opacity='0';
  [[1,1],[-1,1],[1,-1],[-1,-1]].forEach(function(p){
    g.appendChild(sv('line',{x1:'0',y1:'0',x2:String(p[0]*5.2),y2:String(p[1]*5.2),class:'arm'}));
    g.appendChild(sv('circle',{cx:String(p[0]*5.6),cy:String(p[1]*5.6),r:'3.1',class:'rotor'}));
  });
  g.appendChild(sv('circle',{cx:'0',cy:'0',r:'2.6',class:'body'}));
  g.appendChild(sv('circle',{cx:'0',cy:'-6.9',r:'1.3',class:'nose'}));
  return g;
}
function ringSet(radii,classes){
  var svg=sv('svg',{viewBox:'0 0 240 240','aria-hidden':'true'}),fgs=[],tgt=[0,0,0,0],raf=0,drones=[],parked=false;
  radii.forEach(function(r,i){
    svg.appendChild(sv('circle',{cx:'120',cy:'120',r:String(r),class:'trk '+classes[i]}));
    var c=2*Math.PI*r,fg=sv('circle',{cx:'120',cy:'120',r:String(r),class:'fg '+classes[i],'stroke-dasharray':String(c),'stroke-dashoffset':String(c)});
    fg._c=c;svg.appendChild(fg);fgs.push(fg);
  });
  svg.appendChild(sv('line',{x1:String(120+radii[radii.length-1]-10),y1:'120',x2:String(120+radii[0]+10),y2:'120',class:'finish'}));
  function paint(i,f){var fg=fgs[i];fg.style.strokeDashoffset=String(fg._c*(1-f));fg.style.opacity=f>0?'1':'0';}
  function place(i,f,vis){
    var g=drones[i],th=f*2*Math.PI,r=radii[i];
    g.setAttribute('transform','translate('+(120+r*Math.cos(th)).toFixed(2)+' '+(120+r*Math.sin(th)).toFixed(2)+') rotate('+(th*180/Math.PI+180).toFixed(1)+')');
    g.style.opacity=String(vis);
  }
  function hideDrones(){drones.forEach(function(g){g.style.opacity='0';});}
  /* after a race the drones stay on their rings, parked at each ring's progress */
  function parkAll(){parked=true;}
  function stop(){if(raf){cancelAnimationFrame(raf);raf=0;}parked=false;hideDrones();}
  function ease(x){return x<.5?4*x*x*x:1-Math.pow(-2*x+2,3)/2;}
  return {svg:svg,
    set:function(i,f){tgt[i]=f;if(raf)return;paint(i,f);},
    setAll:function(a){a.forEach(function(f,i){tgt[i]=f;});if(raf)return;a.forEach(function(f,i){paint(i,f);});if(parked)parkAll();},
    track:function(a){a.forEach(function(f,i){tgt[i]=f;});if(parked&&!raf)parkAll();},
    release:function(){svg.classList.remove('racing');},
    prime:function(a){stop();svg.classList.add('racing');a.forEach(function(f,i){tgt[i]=f;fgs[i].style.strokeDashoffset=String(fgs[i]._c);fgs[i].style.opacity='0';});},
    cancel:function(){stop();svg.classList.remove('racing');radii.forEach(function(r,i){paint(i,tgt[i]);});},
    race:function(getT,onTick,onDone){
      stop();svg.classList.add('racing');
      var t0=performance.now(),dur=[],dly=[],total=0,T0=getT();
      radii.forEach(function(r,i){dly[i]=i*60;dur[i]=600+500*Math.min(1,T0[i]);total=Math.max(total,dly[i]+dur[i]);});
      function finish(){
        raf=0;var T=getT();
        T.forEach(function(f,i){tgt[i]=f;paint(i,f);});
        svg.classList.remove('racing');parkAll();
        if(onTick)onTick(1);if(onDone)onDone();
      }
      function frame(now){
        var t=now-t0,T=getT();
        for(var i=0;i<radii.length;i++){
          var p=Math.max(0,Math.min(1,(t-dly[i])/dur[i])),f=T[i]*ease(p);
          tgt[i]=T[i];paint(i,f);
        }
        if(onTick)onTick(ease(Math.min(1,t/total)));
        if(t<total)raf=requestAnimationFrame(frame);else finish();
      }
      raf=requestAnimationFrame(frame);
    }};
}
function createEditor(){
  var ed={key:null};
  var rs=ringSet([112,94,76,58],['c-val','c-dev','c-proj','c-obj']);
  var pct=h('div',{class:'pct'}),vd=h('div',{class:'verdict'});
  var rings=h('div',{class:'rings'},rs.svg,h('div',{class:'center'},pct,vd));
  var pill=h('div',{class:'pill',hidden:''}),above=h('div',{class:'pill gold',hidden:''});
  var rv=ringView(rs,rings,pct,vd,above);rv.onDone=function(){if(ed.w)pill.hidden=!ed.w.extra;};
  var left=h('div',null,rings,h('div',{class:'pillrow'},above,pill));

  function metric(id,color,label){
    var o={};
    o.sub=h('div',{class:'msub'});o.val=h('div',{class:'mval'});
    o.dec=h('button',{type:'button','aria-label':'One fewer '+label.toLowerCase().replace(/s$/,'')},'−');
    o.inc=h('button',{type:'button','aria-label':'One more '+label.toLowerCase().replace(/s$/,'')},'+');
    o.reset=h('button',{type:'button',class:'linkbtn'});o.reset.textContent='Use Linear';
    o.reset.hidden=true;
    var dot=h('div',{class:'dot'});dot.style.background=color;
    o.lab=h('div',{class:'mlabel',text:label});
    o.el=h('div',{class:'metric'},dot,o.lab,h('div',{class:'mright'},o.val,h('div',{class:'step'},o.dec,o.inc)),
      h('div',{class:'msub',style:'display:flex;gap:10px;align-items:center;grid-column:2'},o.sub,o.reset));
    o.sub.style.display='inline';
    function bump(n){if(!canWrite)return;var wk=getWeek(ed.key),cur=typeof wk[id]==='number'?wk[id]:ed.w.rows[id].actual;wk[id]=clamp(cur+n,0,30);saveWeek(ed.key,wk);}
    o.dec.addEventListener('click',function(){bump(-1)});o.inc.addEventListener('click',function(){bump(1)});
    o.reset.addEventListener('click',function(){if(!canWrite)return;var wk=getWeek(ed.key);delete wk[id];saveWeek(ed.key,wk);});
    return o;
  }
  var mv=metric('val','var(--green)','Validation missions'),md=metric('dev','var(--blue)','Development missions');
  var pdot=h('div',{class:'dot'});pdot.style.background='var(--orange)';
  var plab=h('div',{class:'mlabel',text:'Major project'}),psub=h('div',{class:'msub'}),pval=h('div',{class:'mval'});
  var prange=h('input',{type:'range',min:'0',max:'100',step:'5',value:'0','aria-label':'Percent complete this week for the major project'});
  var pclear=h('button',{type:'button',class:'linkbtn'});pclear.textContent='Clear';
  prange.addEventListener('input',function(){pval.textContent=prange.value+'%';});
  prange.addEventListener('change',function(){if(!canWrite)return;var wk=getWeek(ed.key);wk.proj=+prange.value;saveWeek(ed.key,wk);});
  pclear.addEventListener('click',function(){if(!canWrite)return;var wk=getWeek(ed.key);delete wk.proj;saveWeek(ed.key,wk);});
  var pfill=h('i');
  var pm=h('div',{class:'metric'},pdot,plab,h('div',{class:'mright'},pval),
    h('div',{class:'msub',style:'grid-column:2'},psub),h('div',{class:'mrange'},prange,pclear),h('div',{class:'pbar'},pfill));
  var odot=h('div',{class:'dot'});odot.style.background='var(--purple)';
  var osub=h('div',{class:'msub'}),oval=h('div',{class:'mval pu'});
  var orp=h('button',{type:'button',class:'rplink',text:'View weekly report'});
  orp.addEventListener('click',function(e){openReport(ed.key,e.currentTarget);});
  var om=h('div',{class:'metric hasrp'},odot,h('div',{class:'mlabel',text:'Objectives completed'}),h('div',{class:'mright'},oval),h('div',{class:'msub',style:'grid-column:2'},osub),orp);
  var metrics=h('div',{class:'metrics'},mv.el,md.el,pm,om);

  /* objectives */
  var olist=h('div',{class:'group'}),oin=h('input',{type:'text',maxlength:'200',placeholder:'Add an objective you met','aria-label':'Add an objective you met'});
  var oadd=h('button',{type:'button',class:'addbtn','aria-label':'Add objective'},'+');
  var orow=h('div',{class:'row'},h('div',{class:'pdot'}),h('div',{class:'grow addrow'},oin,oadd));
  var ohead=h('h2',{text:'Objectives completed'});
  function addObj(text){
    var t=(text||oin.value).replace(/\s+/g,' ').trim().slice(0,200);
    if(!t||!canWrite)return;
    var wk=getWeek(ed.key);
    if(wk.objectives.length>=200){showMsg('A week holds up to 200 objectives.');return;}
    if(wk.objectives.indexOf(t)>=0)return;
    wk.objectives.push(t);if(!text)oin.value='';saveWeek(ed.key,wk);queueSync(ed.key,t,syncDate(ed.key));if(!text)oin.focus();
  }
  oadd.addEventListener('click',function(){addObj()});
  oin.addEventListener('keydown',function(e){if(e.key==='Enter'){e.preventDefault();addObj();}});
  var objsec=h('div',null,ohead,olist,h('div',{class:'group','data-opsin':''},orow));

  /* notes */
  var notes=h('textarea',{class:'notes',maxlength:'2000',placeholder:'Notes for the week','aria-label':'Notes for the week'});
  var nt=null;
  notes.addEventListener('input',function(){
    if(!canWrite)return;clearTimeout(nt);var k=ed.key;
    nt=setTimeout(function(){var wk=getWeek(k);wk.notes=notes.value;weeks[k]=clean(wk);persist('weeks/'+k,clean(wk));},700);
  });
  var notesec=h('div',null,h('h2',{text:'Notes'}),h('div',{class:'group'},notes));

  /* missions */
  var msum=h('span',{text:'Found in Linear'}),mcount=h('span',{class:'mut'});
  var mlist=h('div');
  var mdet=h('details',{class:'group'},h('summary',null,h('span',null,msum),mcount),mlist);

  var lkico=h('span',{class:'lkico','aria-hidden':'true'});
  lkico.innerHTML='<svg viewBox="0 0 24 24"><rect x="5" y="11" width="14" height="9" rx="2"></rect><path d="M8 11V8a4 4 0 0 1 8 0v3"></path></svg>';
  var lockhint=h('div',{class:'lockhint','data-opsout':''},lkico,h('span',{class:'grow',text:'Read-only view'}));
  ed.el=h('div',{class:'editor'},h('div',{class:'top'},left,metrics),lockhint,objsec,notesec,mdet);

  ed.update=function(w,opts){
    ed.key=w.key;ed.w=w;
    var isCur=w.key===wkey(weekStart(new Date()));
    paintRings(rv,w,isCur,opts);
    pill.hidden=!w.extra||!data.loaded||rv.pending||rv.racing;pill.className='pill g';pill.textContent=w.extra?'+'+w.extraBonus+' for '+plural(w.extra,'extra mission'):'';
    oval.textContent='+'+w.bonus;osub.textContent=plural(w.doneCount,'objective')+' · '+cfg.objPoints+' points each, no limit';
    [['val',mv],['dev',md]].forEach(function(p){
      var r=w.rows[p[0]],o=p[1];
      o.val.textContent=r.actual+'/'+r.target;
      o.sub.textContent=(r.manual?'Set by you · Linear shows '+r.auto:'From Linear')+(r.extra?' · '+r.extra+' extra, +'+(r.extra*Math.max(0,cfg.extraPoints))+' points':'');
      o.reset.hidden=!r.manual;o.reset.disabled=!canWrite;
      o.dec.disabled=!canWrite||r.actual<=0;o.inc.disabled=!canWrite;
    });
    var pr=w.rows.proj;
    pval.textContent=pr.active?pr.actual+'%':'–';
    psub.textContent=cfg.project;pfill.style.width=(pr.active?pr.actual:0)+'%';
    if(document.activeElement!==prange)prange.value=String(pr.active?pr.actual:0);
    prange.disabled=!canWrite;pclear.hidden=!pr.active;pclear.disabled=!canWrite;

    /* objectives: one list, whether it was typed here, in the desktop app, or marked Done in Linear */
    olist.textContent='';
    var rowsO=unifiedObjectives(w);
    ohead.textContent='Objectives completed'+(rowsO.length?' · '+rowsO.length:'');
    olist.hidden=!rowsO.length;ohead.hidden=!rowsO.length&&!canWrite;
    var objRows=[];
    rowsO.forEach(function(o){
      var main=h('div',{class:'grow'},h('div',{class:'t',text:o.title}));
      var st=o.id?okLine(o.id,o.url):(o.text?syncStatus(w.key,o.text):null);
      if(st)main.appendChild(st);
      var kids=[h('div',{class:'pdot'}),main,h('span',{class:'pts',text:'+'+cfg.objPoints})];
      if(o.text&&!o.id){
        var rm=h('button',{type:'button',class:'rm','aria-label':'Remove objective: '+o.title.slice(0,40),text:'Remove'});rm.disabled=!canWrite;
        rm.addEventListener('click',function(){if(!canWrite)return;var wk=getWeek(ed.key),ix=wk.objectives.indexOf(o.text);if(ix>=0){wk.objectives.splice(ix,1);saveWeek(ed.key,wk);}});
        kids.push(rm);
      }
      var rowEl=h('div',{class:'row'});kids.forEach(function(k){rowEl.appendChild(k)});objRows.push(rowEl);
    });
    foldRows(olist,objRows,3,'home:'+w.key,false);
    oin.disabled=!canWrite;oadd.disabled=!canWrite;

    if(document.activeElement!==notes&&notes.value!==w.wk.notes)notes.value=w.wk.notes;
    notes.disabled=!canWrite;notes.placeholder=canWrite?'Notes for the week':'No notes for this week';

    mlist.textContent='';
    mcount.textContent=data.loaded?String(w.missions.length):'…';
    if(!w.missions.length)mlist.appendChild(h('div',{class:'row'},h('div',{class:'grow s mut',text:data.loaded?'No mission notes are dated this week.':'Loading…'})));
    w.missions.forEach(function(m){
      var u=safeUrl(m.url),name=missionName(m.title);
      var t=h('div',{class:'grow t'},u?h('a',{href:u,target:'_blank',rel:'noopener',text:m.date.toLocaleDateString(undefined,{weekday:'short',month:'short',day:'numeric'})+' '+name}):h('span',{text:name}));
      if(m.val)t.appendChild(h('span',{class:'tag v',text:'Validation'}));
      if(m.dev)t.appendChild(h('span',{class:'tag d',text:'Development'}));
      if(!m.val&&!m.dev)t.appendChild(h('span',{class:'tag',text:'Not counted'}));
      if(isPlanned(m))t.appendChild(h('span',{class:'tag p',text:'Planned'}));
      if(m.fixedYear)t.appendChild(h('span',{class:'tag',text:'year corrected'}));
      mlist.appendChild(h('div',{class:'row'},t));
    });
  };
  return ed;
}

/* ---------- log ---------- */
function miniRing(frac,color){
  var r=15,c=2*Math.PI*r,svg=sv('svg',{viewBox:'0 0 38 38','aria-hidden':'true'});
  svg.appendChild(sv('circle',{cx:'19',cy:'19',r:String(r),stroke:color,'stroke-opacity':'.22'}));
  if(frac>0)svg.appendChild(sv('circle',{cx:'19',cy:'19',r:String(r),stroke:color,'stroke-dasharray':String(c),'stroke-dashoffset':String(c*(1-frac))}));
  return h('div',{class:'miniring'},svg);
}
function earliestWeek(){
  var first=weekStart(new Date());
  data.missions.forEach(function(m){var s=weekStart(m.date);if(s<first)first=s;});
  Object.keys(weeks).forEach(function(k){var s=fromKey(k);if(s<first)first=s;});
  data.issues.forEach(function(i){var d=doneDate(i);if(d){var s=weekStart(d);if(s<first)first=s;}});
  return first;
}
var wkMonth=null;
function renderWeekly(){
  var today=new Date();today=new Date(today.getFullYear(),today.getMonth(),today.getDate());
  var cur=weekStart(today),first=earliestWeek();
  var minM=new Date(first.getFullYear(),first.getMonth(),1),maxM=new Date(today.getFullYear(),today.getMonth(),1);
  if(!wkMonth||wkMonth>maxM)wkMonth=maxM;
  if(wkMonth<minM)wkMonth=minM;
  var m0=new Date(wkMonth.getFullYear(),wkMonth.getMonth(),1);
  $('wk-month').textContent=m0.toLocaleDateString(undefined,{month:'long',year:'numeric'});
  $('wk-prev').disabled=m0.getTime()<=minM.getTime();
  $('wk-next').disabled=m0.getTime()>=maxM.getTime();
  var grid=$('wk-grid');grid.textContent='';
  if(!data.loaded){for(var si=0;si<4;si++)grid.appendChild(h('div',{class:'wk sk','aria-hidden':'true'}));$('wk-sum').textContent='Reading Linear\u2026';return;}
  var mon=weekStart(m0);if(mon<m0)mon=addDays(mon,7);
  var n=0,sum=0,objs=0,ci=0,mk=wkey(m0);
  if(grid._mk!==mk){grid._mk=mk;grid._at=Date.now();}
  var enterEl=Date.now()-grid._at,enterOn=!noMotion()&&enterEl<1500;
  for(;mon.getMonth()===m0.getMonth();mon=addDays(mon,7)){
    var w=compute(mon);
    if(mon<=cur&&!(w.holiday&&w.score===0&&w.doneCount===0)){n++;sum+=w.score;objs+=w.doneCount;}
    var card=weekCard(w,cur);
    if(enterOn){card.classList.add('enter');card.style.animationDelay=(ci*70-enterEl)+'ms';}
    ci++;grid.appendChild(card);
  }
  $('wk-sum').textContent=n?plural(n,'week')+' · average '+Math.round(sum/n)+'% · '+plural(objs,'objective')+' completed':'No weeks yet this month';
}
function snow(){
  var e=sv('svg',{viewBox:'0 0 24 24','aria-hidden':'true',class:'snow'});
  ['M12 2v20','M3.3 7l17.4 10','M3.3 17L20.7 7'].forEach(function(d){e.appendChild(sv('path',{d:d,fill:'none',stroke:'currentColor','stroke-width':'2','stroke-linecap':'round'}));});
  return e;
}
function weekCard(w,cur){
  var ws=w.ws,future=ws>cur,isCur=ws.getTime()===cur.getTime();
  var has=w.score>0||w.doneCount>0||w.missions.length>0||w.rows.proj.active,hol=w.holiday;
  var col=w.score>=70?'var(--green)':w.score>=40?'var(--orange)':'var(--muted)';
  var ring=null;
  if(hol&&!has)ring=snow();
  else if(!future){ring=miniRing(Math.min(1,w.score/100),col);if(has)ring.appendChild(h('span',{class:'mpc',text:String(w.score)}));}
  var top=h('div',{class:'wk-top'},h('div',null,h('div',{class:'lbl',text:hol||(isCur?'This week':future?'Upcoming':'Week of')}),h('div',{class:'day',text:fmt(ws)})),ring);
  var stat=h('div',{class:'stat'});
  function st(c,t){var d=h('i');d.style.background=c;stat.appendChild(h('span',null,d,t));}
  if(hol&&!has){stat.appendChild(h('span',{text:'Team off · no targets'}));}
  else if(!future){
    if(has){
      st('var(--green)',w.rows.val.actual+'/'+w.rows.val.target+' validation');
      st('var(--blue)',w.rows.dev.actual+'/'+w.rows.dev.target+' dev missions');
      if(w.extra)st('var(--green)','+'+w.extraBonus+' extra missions');
      if(w.doneCount)st('var(--purple)',plural(w.doneCount,'objective'));
      if(w.rows.proj.active)st('var(--orange)','Project '+w.rows.proj.actual+'%');
    }else stat.appendChild(h('span',{text:'No entries'}));
  }
  var b=h('button',{type:'button',class:'wk'+(isCur?' cur':'')+(hol?' hol':''),'data-wk':w.key,
    'aria-label':'Week of '+range(ws)+(hol&&!has?', '+hol+(future?'':'. View more'):future?', upcoming':has?', '+w.score+' percent. View more':', no entries. View more')},
    top,stat,future?null:h('div',{class:'more',text:'View more ›'}));
  if(future)b.disabled=true;
  b.addEventListener('click',function(ev){openWeek(w.key,ev.currentTarget);});
  return b;
}
$('wk-prev').addEventListener('click',function(){wkMonth=new Date(wkMonth.getFullYear(),wkMonth.getMonth()-1,1);renderWeekly();});
$('wk-next').addEventListener('click',function(){wkMonth=new Date(wkMonth.getFullYear(),wkMonth.getMonth()+1,1);renderWeekly();});

/* ---------- week summary (read-only view of what was done) ---------- */
function weekObjectives(w){
  var out=[],seen={};
  w.wk.objectives.forEach(function(t){
    var s0=stripId(t),title=s0?s0.title:t,nn=norm(title);if(seen[nn])return;seen[nn]=1;
    var info=syncInfo(w.key,t)||{};
    out.push({title:title,id:s0?s0.id:info.id||null,url:info.url||null});
  });
  w.objsAuto.forEach(function(i){var nn=norm(i.title);if(seen[nn])return;seen[nn]=1;out.push({title:i.title,id:iid(i),url:i.url});});
  return out;
}
function createSummary(){
  var sm={};
  var rs=ringSet([112,94,76,58],['c-val','c-dev','c-proj','c-obj']);
  var pct=h('div',{class:'pct'}),vd=h('div',{class:'verdict'});
  var rings=h('div',{class:'rings'},rs.svg,h('div',{class:'center'},pct,vd));
  var tiles=h('div',{class:'tiles'});
  var body=h('div',{class:'editor'});
  var above=h('div',{class:'pill gold',hidden:''}),rv=ringView(rs,rings,pct,vd,above);
  sm.el=h('div',{class:'editor'},h('div',{class:'top'},h('div',null,rings,h('div',{class:'pillrow'},above)),tiles),body);
  function tile(color,label,value,sub){
    var d=h('i');d.style.background=color;
    return h('div',{class:'tile'},h('div',{class:'tl'},d,label),h('div',{class:'tv',text:value}),h('div',{class:'ts',text:sub}));
  }
  function sec(title,grp){return h('div',null,h('h2',{text:title}),grp);}
  sm.update=function(w,opts){
    var isCur=w.key===wkey(weekStart(new Date()));
    paintRings(rv,w,isCur,opts);
    tiles.textContent='';
    tiles.appendChild(tile('var(--green)','Validation',w.rows.val.actual+'/'+w.rows.val.target,w.rows.val.extra?'+'+(w.rows.val.extra*Math.max(0,cfg.extraPoints))+' for extra':'missions'));
    tiles.appendChild(tile('var(--blue)','Development',w.rows.dev.actual+'/'+w.rows.dev.target,w.rows.dev.extra?'+'+(w.rows.dev.extra*Math.max(0,cfg.extraPoints))+' for extra':'missions'));
    tiles.appendChild(tile('var(--orange)','Project',w.rows.proj.active?w.rows.proj.actual+'%':'–',cfg.project));
    tiles.appendChild(tile('var(--purple)','Objectives','+'+w.bonus,plural(w.doneCount,'objective')));
    body.textContent='';
    var any=false;
    if(w.holiday){
      any=true;
      body.appendChild(h('div',{class:'group'},h('div',{class:'row'},snow(),h('div',{class:'grow'},h('div',{class:'t',text:w.holiday}),h('div',{class:'s',text:'The team is off this week, so no targets apply.'})))));
    }
    if(w.missions.length){
      any=true;var g=h('div',{class:'group'});
      w.missions.forEach(function(m){
        var u=safeUrl(m.url),name=missionName(m.title);
        var tag=isPlanned(m)?h('span',{class:'tag p',text:'Planned'}):m.val?h('span',{class:'tag v',text:'Validation'}):m.dev?h('span',{class:'tag d',text:'Development'}):h('span',{class:'tag',text:'Mission'});
        g.appendChild(h('div',{class:'row'},h('div',{class:'grow'},
          h('div',{class:'t'},u?h('a',{href:u,target:'_blank',rel:'noopener',text:name}):h('span',{text:name})),
          h('div',{class:'s',text:m.date.toLocaleDateString(undefined,{weekday:'long',month:'short',day:'numeric'})})),tag));
      });
      body.appendChild(sec('Missions',g));
    }
    var objs=weekObjectives(w);
    if(objs.length){
      any=true;var g2=h('div',{class:'group'}),objEls=[];
      objs.forEach(function(o){
        var u=safeUrl(o.url);
        objEls.push(h('div',{class:'row'},h('div',{class:'pdot'}),h('div',{class:'grow'},
          h('div',{class:'t'},u?h('a',{href:u,target:'_blank',rel:'noopener',text:o.title}):h('span',{text:o.title})),
          o.id?h('div',{class:'s',text:o.id}):null),h('span',{class:'pts',text:'+'+cfg.objPoints})));
      });
      foldRows(g2,objEls,3,'wk:'+w.key,false);
      body.appendChild(sec('Objectives completed · '+objs.length,g2));
    }
    if(w.rows.proj.active){
      any=true;
      body.appendChild(sec('Major project',h('div',{class:'group'},h('div',{class:'row'},h('div',{class:'grow t',text:cfg.project}),h('span',{class:'mval',text:w.rows.proj.actual+'%'})))));
    }
    if(w.wk.notes&&w.wk.notes.trim()){
      any=true;body.appendChild(sec('Notes',h('div',{class:'group'},h('div',{class:'note',text:w.wk.notes}))));
    }
    if(!any)body.appendChild(h('div',{class:'group'},h('div',{class:'row'},h('div',{class:'grow s mut',text:'Nothing has been logged for this week.'}))));
  };
  return sm;
}

/* ---------- sheet ---------- */
var homeEd=createEditor(),sheetEd=createEditor(),sheetSum=createSummary();
var sheetTab='sum';
var tabSum=h('button',{type:'button','aria-pressed':'true',text:'Summary'}),tabEdit=h('button',{type:'button','aria-pressed':'false',text:'Edit'});
var weekWrap=h('div',{class:'editor'},h('div',{style:'display:flex;justify-content:center'},h('div',{class:'seg wkseg',role:'group','aria-label':'Week view'},tabSum,tabEdit)),sheetSum.el,sheetEd.el);
function setTab(t){
  sheetTab=t;tabSum.setAttribute('aria-pressed',String(t==='sum'));tabEdit.setAttribute('aria-pressed',String(t==='edit'));
  sheetSum.el.hidden=t!=='sum';sheetEd.el.hidden=t!=='edit';
}
tabSum.addEventListener('click',function(){setTab('sum')});
tabEdit.addEventListener('click',function(){setTab('edit')});
setTab('sum');
$('home-editor').appendChild(homeEd.el);
var sheet={open:false,mode:null,key:null,opener:null,settingsEl:null};
function mount(el){var b=$('sheet-body');b.textContent='';b.appendChild(el);b.scrollTop=0;}
function show(opener){
  sheet.open=true;sheet.opener=opener||null;$('overlay').hidden=false;document.body.style.overflow='hidden';
  setTimeout(function(){$('sh-close').focus();},0);
}
function closeSheet(){
  if(!sheet.open)return;sheet.raceKey=null;sheet.open=false;$('overlay').hidden=true;document.body.style.overflow='';
  $('overlay').classList.remove('unf');var shEl=document.querySelector('#overlay .sheet');if(shEl){shEl.classList.remove('unfold');shEl.classList.remove('zoomin');}
  if(sheet.opener&&document.contains(sheet.opener))sheet.opener.focus();
  else if(sheet.mode==='week'){var c=document.querySelector('[data-wk="'+sheet.key+'"]');if(c)c.focus();}
}
function openWeek(key,opener){
  sheet.mode='week';sheet.key=key;$('sh-nav').style.visibility='visible';
  setTab('sum');mount(weekWrap);show(opener);updateSheet();zoomFrom(opener);
}
function updateSheet(){
  if(!sheet.open||sheet.mode!=='week')return;
  var ws=fromKey(sheet.key),w=compute(ws);
  $('sheet-title').textContent=range(ws);
  $('sh-next').disabled=ws.getTime()>=weekStart(new Date()).getTime();
  tabEdit.hidden=!canWrite;tabSum.parentNode.parentNode.hidden=!canWrite;if(!canWrite&&sheetTab==='edit')setTab('sum');
  var rc=sheet.raceKey!==sheet.key;sheet.raceKey=sheet.key;sheetSum.update(w,{race:rc});sheetEd.update(w,{race:rc});
}
function stepWeek(n){
  var ws=addDays(fromKey(sheet.key),7*n);if(ws.getTime()>weekStart(new Date()).getTime())return;
  sheet.key=wkey(ws);$('sheet-body').scrollTop=0;updateSheet();slideBody(n);
}
$('sh-prev').addEventListener('click',function(){stepWeek(-1)});
$('sh-next').addEventListener('click',function(){stepWeek(1)});
$('sh-close').addEventListener('click',closeSheet);
$('overlay').addEventListener('click',function(e){if(e.target===$('overlay'))closeSheet();});
document.addEventListener('keydown',function(e){
  if(!sheet.open)return;
  if(e.key==='Escape'){closeSheet();return;}
  if(e.key==='Tab'){
    var f=$('overlay').querySelectorAll('button:not([disabled]),input:not([disabled]),select,textarea:not([disabled]),summary,a[href]');
    f=Array.prototype.filter.call(f,function(n){return n.offsetParent!==null});
    if(!f.length)return;var a=f[0],z=f[f.length-1];
    if(e.shiftKey&&document.activeElement===a){e.preventDefault();z.focus();}
    else if(!e.shiftKey&&document.activeElement===z){e.preventDefault();a.focus();}
  }
});

/* ---------- settings ---------- */
function buildSettings(){
  var box=h('div',{class:'set'});
  function numRow(label,key,min,max,sub){
    var inp=h('input',{type:'number',min:String(min),max:String(max),step:'1',id:'set-'+key,value:String(cfg[key])});
    inp.addEventListener('input',function(){if(!canWrite)return;cfg[key]=clamp(Math.round(+inp.value||0),min,max);saveCfg();renderAll();});
    return h('div',{class:'row'},h('label',{for:'set-'+key,class:'grow'},h('div',{class:'t',text:label}),sub?h('div',{class:'s',text:sub}):null),inp);
  }
  var wd=h('select',{id:'set-workdays'});
  [1,2,3,4,5,6,7].forEach(function(n){var o=h('option',{value:String(n),text:plural(n,'day')});if(n===cfg.workdays)o.selected=true;wd.appendChild(o);});
  wd.addEventListener('change',function(){if(!canWrite)return;cfg.workdays=+wd.value;saveCfg();renderAll();});
  var g1=h('div',{class:'group','data-opsin':''},
    h('div',{class:'row'},h('label',{for:'set-workdays',class:'grow'},h('div',{class:'t',text:'Workdays per week'}),h('div',{class:'s',text:'Targets scale from 5 days'})),wd),
    numRow('Validation missions','val',0,30,'Per week at 5 days'),
    numRow('Development missions','dev',0,30,'Per week at 5 days'),
    numRow('Points per objective','objPoints',0,50,'Every completed objective counts, with no cap'),
    numRow('Points per extra mission','extraPoints',0,50,'For each validation or development mission above the weekly target'));
  var gw=h('div',{class:'group','data-opsin':''},
    h('div',{class:'row'},h('div',{class:'grow s mut',text:'Flight check limits. The Weather & Airspace page says proceed with caution or not clear outside these. Set them to your aircraft’s limits.'})),
    numRow('Wind: proceed with caution above (mph)','wxWind',0,60,'Applies to steady wind and to gusts'),
    numRow('Wind: not clear to fly above (mph)','wxStop',0,80,'Applies to steady wind and to gusts'),
    numRow('Minimum visibility (statute miles)','wxVis',0,10,'Below this the check says not clear'),
    numRow('Minimum cloud ceiling (feet)','wxCeil',0,5000,'Below this the check says not clear'));
  var ck=h('textarea',{class:'fta',id:'set-checklist',maxlength:'4000','aria-label':'Preflight checklist, one item per line'});
  ck.value=cfg.checklist.join('\n');
  ck.addEventListener('input',function(){if(!canWrite)return;cfg.checklist=listLines(ck.value).map(function(x){return x.slice(0,140);}).slice(0,30);saveCfg();});
  var gck=h('div',{class:'group','data-opsin':''},
    h('div',{class:'row'},h('label',{for:'set-checklist',class:'grow'},h('div',{class:'t',text:'Test card preflight checklist'}),h('div',{class:'s',text:'One item per line. Every new test card starts with this list, and the team shares it.'}))),
    h('div',{class:'frow'},ck));
  var sw=h('input',{type:'checkbox',class:'switch',id:'set-autosync'});
  sw.checked=cfg.autoSync;
  sw.addEventListener('change',function(){if(!canWrite)return;cfg.autoSync=sw.checked;saveCfg();renderAll();if(cfg.autoSync)autoSyncAll();});
  var g5=h('div',{class:'group','data-opsin':''},h('div',{class:'row'},h('label',{for:'set-autosync',class:'grow'},h('div',{class:'t',text:'Add objectives to Linear'}),h('div',{class:'s',text:'Each objective you log becomes a Done item in the Flight Ops Progress Tracker and a row on Completed Objectives To-Date.'})),sw));
  var nm=h('input',{type:'text',id:'set-project',maxlength:'80',value:cfg.project});
  nm.addEventListener('input',function(){if(!canWrite)return;cfg.project=nm.value.slice(0,80)||'Major project';saveCfg();renderAll();});
  var g2=h('div',{class:'group','data-opsin':''},h('div',{class:'row'},h('label',{for:'set-project',class:'grow'},h('div',{class:'t',text:'Major project'})),nm));
  var dark=h('button',{type:'button','data-theme-btn':'dark','aria-pressed':'true',text:'Night'}),light=h('button',{type:'button','data-theme-btn':'light','aria-pressed':'false',text:'Day'}),auto=h('button',{type:'button','data-theme-btn':'auto','aria-pressed':'false',text:'Auto'});
  dark.addEventListener('click',function(e){var b=e.currentTarget;themeSweep(function(){setTheme('dark')},b)});light.addEventListener('click',function(e){var b=e.currentTarget;themeSweep(function(){setTheme('light')},b)});auto.addEventListener('click',function(e){var b=e.currentTarget;themeSweep(function(){setTheme('auto')},b)});
  var g3=h('div',{class:'group'},h('div',{class:'row'},h('div',{class:'grow'},h('div',{class:'t',text:'Appearance'}),h('div',{class:'s',text:'Auto follows your computer’s day and night setting'})),h('div',{class:'seg'},dark,light,auto)));
  var rf=h('button',{type:'button',class:'linkbtn',text:'Refresh from Linear'});
  var rfs=h('div',{class:'s'});
  rf.addEventListener('click',function(){rf.disabled=true;load().then(function(){rf.disabled=false;});});
  var g4=h('div',{class:'group'},h('div',{class:'row'},h('div',{class:'grow'},h('div',{class:'t',text:'Linear'}),rfs),rf));
  box._rfs=rfs;
  var how=h('div',{class:'group'},h('div',{class:'how'},
    h('div',null,h('b',{text:'Score. '}),'Validation missions (40), development missions (35) and the major project (25) each earn their weight times min(actual ÷ target, 1). The base is the earned weight divided by the weight scored that week. The project counts once you set it.'),
    h('div',null,h('b',{text:'Objectives. '}),'Every completed objective is worth 3 points, with no cap, so a week of objectives alone can reach 100% or more. They are added on top of the mission score and never lower it. Objectives already done in Linear count in the week they were logged.'),
    h('div',null,h('b',{text:'Extra missions. '}),'Each validation or development mission beyond the weekly target adds 5 points on top of the score, with no cap. You can change the points in the list above.'),
    h('div',null,h('b',{text:'Your numbers. '}),'Validation and development start from dated mission notes in Linear. Changing a number replaces Linear’s for that week until you press Use Linear.'),
    h('div',null,h('b',{text:'Objectives in Linear. '}),'A new objective is added once. If a Done item with the same title already exists in the Progress Tracker, nothing new is created. Removing an objective here does not delete it from Linear.'),
    h('div',null,h('b',{text:'Missions. '}),'A title with Validation counts as a validation. DEV, regression and tuning count as development. The 11/20/2027 page is read as 2026 because it is the only future date.')));
  var sav=h('div',{class:'s mut',style:'padding:0 16px',text:'Settings are saved for everyone who opens this log.'});
  box.appendChild(g1);box.appendChild(h('div',{style:'height:14px','data-opsin':''}));box.appendChild(gw);box.appendChild(h('div',{style:'height:14px','data-opsin':''}));box.appendChild(gck);box.appendChild(h('div',{style:'height:14px','data-opsin':''}));box.appendChild(g5);box.appendChild(h('div',{style:'height:14px','data-opsin':''}));box.appendChild(g2);box.appendChild(h('div',{style:'height:14px','data-opsin':''}));
  box.appendChild(g3);box.appendChild(h('div',{style:'height:14px'}));box.appendChild(g4);box.appendChild(h('div',{style:'height:14px'}));box.appendChild(how);
  if(window.appBridge&&window.appBridge.settingsGroup){box.appendChild(h('div',{style:'height:14px'}));box.appendChild(window.appBridge.settingsGroup());}
  box.appendChild(h('div',{style:'height:10px'}));box.appendChild(sav);
  return box;
}
var toastT=null;
function toast(msg){var t=$('toast');t.textContent=msg;t.classList.add('show');clearTimeout(toastT);toastT=setTimeout(function(){t.classList.remove('show');},3400);}
var addEl=null,addInp,addDate,addPrev,addBtn;
function buildAdd(){
  addInp=h('input',{type:'text',class:'fld',id:'add-text',maxlength:'200',placeholder:'What did you complete?','aria-label':'Objective completed'});
  addDate=h('input',{type:'date',class:'datef',id:'add-date','aria-label':'Date completed'});
  addPrev=h('div',{class:'s mut',style:'padding:0 16px'});
  addBtn=h('button',{type:'button',class:'primary',text:'Add objective'});
  function upd(){
    var v=addDate.value||wkey(new Date()),d=fromKey(v);
    addPrev.textContent='Goes in the week of '+range(weekStart(d))+'. '+(cfg.autoSync?'It will also be added to Completed Objectives in Linear.':'Automatic adding to Linear is off in Settings.');
    addBtn.disabled=!canWrite||!addInp.value.trim();
  }
  addInp.addEventListener('input',upd);addDate.addEventListener('input',upd);
  addInp.addEventListener('keydown',function(e){if(e.key==='Enter'){e.preventDefault();submitAdd();}});
  addBtn.addEventListener('click',submitAdd);
  addEl=h('div',{class:'set'},
    h('div',{class:'group'},h('div',{class:'row'},h('label',{for:'add-text',class:'grow'},addInp))),
    h('div',{style:'height:14px'}),
    h('div',{class:'group'},h('div',{class:'row'},h('label',{for:'add-date',class:'grow t',text:'Date completed'}),addDate)),
    h('div',{style:'height:10px'}),addPrev,h('div',{style:'height:18px'}),addBtn);
  addEl._upd=upd;
}
function submitAdd(){
  var t=addInp.value.replace(/\s+/g,' ').trim().slice(0,200);
  if(!t||!canWrite)return;
  var v=addDate.value||wkey(new Date()),d=fromKey(v),now=new Date();
  if(d>now){v=wkey(now);d=fromKey(v);}
  var key=wkey(weekStart(d)),wk=getWeek(key);
  if(wk.objectives.indexOf(t)<0){
    if(wk.objectives.length>=200){showMsg('A week holds up to 200 objectives.');return;}
    wk.objectives.push(t);saveWeek(key,wk);
  }
  queueSync(key,t,v);
  closeSheet();toast('Added to the week of '+range(weekStart(d)));
}
function openAdd(opener){
  if(!addEl)buildAdd();
  addInp.value='';addDate.value=wkey(new Date());addDate.max=wkey(new Date());
  sheet.mode='add';$('sheet-title').textContent='New objective';$('sh-nav').style.visibility='hidden';
  mount(addEl);addEl._upd();show(opener);
  setTimeout(function(){addInp.focus();},60);
}
$('open-add').addEventListener('click',function(e){openAdd(e.currentTarget)});
$('done-add').addEventListener('click',function(e){openAdd(e.currentTarget)});
var settingsEl=null;
$('open-settings').addEventListener('click',function(e){
  if(!settingsEl)settingsEl=buildSettings();
  sheet.mode='settings';$('sheet-title').textContent='Settings';$('sh-nav').style.visibility='hidden';
  mount(settingsEl);syncSettings();applyTheme(themeMode);show(e.currentTarget);
});
function syncSettings(){
  if(!settingsEl)return;
  var asw=document.getElementById('set-autosync');if(asw){asw.checked=cfg.autoSync;asw.disabled=!canWrite;}
  [['set-workdays',cfg.workdays],['set-val',cfg.val],['set-dev',cfg.dev],['set-objPoints',cfg.objPoints],['set-extraPoints',cfg.extraPoints],['set-wxWind',cfg.wxWind],['set-wxStop',cfg.wxStop],['set-wxVis',cfg.wxVis],['set-wxCeil',cfg.wxCeil],['set-project',cfg.project]].forEach(function(p){
    var el=document.getElementById(p[0]);if(el&&document.activeElement!==el)el.value=String(p[1]);
  });
  var ckEl=document.getElementById('set-checklist');if(ckEl){if(document.activeElement!==ckEl)ckEl.value=cfg.checklist.join('\n');ckEl.disabled=!canWrite;}
  settingsEl._rfs.textContent=data.at?'Last read at '+data.at.toLocaleTimeString([],{hour:'numeric',minute:'2-digit'}):'Not read yet';
}



/* ---------- PDF: a small writer for the weekly report, using the standard PDF fonts (works offline, no libraries) ---------- */
var PDF_WR=[278,278,355,556,556,889,667,191,333,333,389,584,278,333,278,278,556,556,556,556,556,556,556,556,556,556,278,278,584,584,584,556,1015,667,667,722,722,667,611,778,722,278,500,667,556,833,722,778,667,778,722,667,611,722,667,944,667,667,611,278,278,278,469,556,333,556,556,500,556,556,278,556,556,222,222,500,222,833,556,556,556,556,333,500,278,556,500,722,500,500,500,334,260,334,584];
var PDF_WB=[278,333,474,556,556,889,722,238,333,333,389,584,278,333,278,278,556,556,556,556,556,556,556,556,556,556,333,333,584,584,584,611,975,722,722,722,722,667,611,778,722,278,556,722,611,833,722,778,667,778,722,667,611,722,667,944,667,667,611,333,278,333,584,556,333,556,611,556,611,556,333,611,611,278,278,556,278,889,611,611,611,611,389,556,333,611,556,778,556,556,500,389,280,389,584];
var PDF_SP={'\u2013':[150,556],'\u2014':[151,1000],'\u2018':[145,222],'\u2019':[146,222],'\u201C':[147,333],'\u201D':[148,333],'\u2026':[133,1000],'\u2022':[149,350],'\u00B7':[183,278],'\u00B0':[176,400],'\u00D7':[215,584],'\u00A0':[32,278]};
/* text to the PDF's Windows-1252 bytes */
function pdfEnc(t){
  t=String(t==null?'':t).replace(/\u2192/g,'->').replace(/\u2265/g,'>=').replace(/\u2264/g,'<=').replace(/[\u2713\u2714]/g,'v').replace(/\u2212/g,'-');
  var o='';
  for(var i=0;i<t.length;i++){
    var ch=t.charAt(i),c=t.charCodeAt(i);
    if(c>=0xD800&&c<=0xDBFF){i++;continue;}
    if(c===0xFE0F||c===0x200D)continue;
    if(c>=32&&c<127)o+=ch;else if(PDF_SP[ch])o+=String.fromCharCode(PDF_SP[ch][0]);else if(c>=161&&c<=255)o+=ch;else if(c<32)o+=' ';else if(c>=0x2600&&c<=0x27BF)continue;else o+='?';
  }
  return o;
}
var PDF_SPW={};Object.keys(PDF_SP).forEach(function(k){PDF_SPW[PDF_SP[k][0]]=PDF_SP[k][1];});
function pdfW(b,f,size){
  var w=0;
  for(var i=0;i<b.length;i++){var c=b.charCodeAt(i);w+=f==='c'?600:c>=32&&c<127?(f==='b'?PDF_WB:PDF_WR)[c-32]:(PDF_SPW[c]||556);}
  return w*size/1000;
}
function pdfStr(b){var o='(';for(var i=0;i<b.length;i++){var ch=b.charAt(i),c=b.charCodeAt(i);if(ch==='\\'||ch==='('||ch===')')o+='\\'+ch;else if(c>126)o+='\\'+c.toString(8);else o+=ch;}return o+')';}
function pdfN(n){return (Math.round(n*100)/100).toString();}
function pdfC(c){return pdfN(c[0])+' '+pdfN(c[1])+' '+pdfN(c[2]);}
var PDF_F={r:'F1',b:'F2',i:'F3',c:'F4'};
/* inline Markdown (bold, italic, code, links) to runs of text */
function pdfRuns(t){
  var re=/(\*\*([^*]+)\*\*)|(\[([^\]]+)\]\(<?(https?:[^)>\s]+)>?\))|(\*([^*\n]+)\*)|(`([^`]+)`)/g,i=0,m,out=[];
  t=String(t).replace(/<linear-date date="([^"]+)"\s*\/>/g,'$1').replace(/<[^>]+>/g,'');
  while((m=re.exec(t))){
    if(m.index>i)out.push({t:t.slice(i,m.index),f:'r'});
    if(m[1])out.push({t:m[2],f:'b'});else if(m[3])out.push({t:m[4],f:'r',link:m[5]});else if(m[6])out.push({t:m[7],f:'i'});else if(m[8])out.push({t:m[9],f:'c'});
    i=m.index+m[0].length;
  }
  if(i<t.length)out.push({t:t.slice(i),f:'r'});
  return out;
}
/* break runs into lines that fit a width */
function pdfWrap(runs,width,size,base){
  var lines=[],cur=[],cw=0;
  function push(){lines.push({segs:cur,w:cw});cur=[];cw=0;}
  runs.forEach(function(r){
    var f=r.f==='r'&&base?base:r.f,parts=pdfEnc(r.t).split(/( +)/);
    parts.forEach(function(p){
      if(!p)return;
      var w=pdfW(p,f,size);
      if(/^ +$/.test(p)){if(cur.length){cur.push({t:p,f:f,link:r.link,w:w});cw+=w;}return;}
      if(cw+w>width&&cur.length){while(cur.length&&/^ +$/.test(cur[cur.length-1].t)){cw-=cur.pop().w;}push();}
      while(w>width){var k=p.length;while(k>1&&pdfW(p.slice(0,k),f,size)>width)k--;cur.push({t:p.slice(0,k),f:f,link:r.link,w:pdfW(p.slice(0,k),f,size)});push();p=p.slice(k);w=pdfW(p,f,size);}
      if(p){cur.push({t:p,f:f,link:r.link,w:w});cw+=w;}
    });
  });
  if(cur.length||!lines.length)push();
  return lines;
}
function pdfReport(md,meta){
  var W=612,H=792,M=54,FOOT=46,pages=[],pg,y;
  var INK=[0.09,0.1,0.12],MUT=[0.42,0.45,0.5],LINE=[0.86,0.87,0.89],LINK=[0.04,0.4,0.85];
  function newPage(){pg={ops:[],annots:[]};pages.push(pg);y=H-M;}
  function op(s){pg.ops.push(s);}
  function rect(x,yy,w,h,c){op(pdfC(c)+' rg '+pdfN(x)+' '+pdfN(yy)+' '+pdfN(w)+' '+pdfN(h)+' re f');}
  function stroke(x,yy,w,h,c,lw){op(pdfC(c)+' RG '+pdfN(lw||0.8)+' w '+pdfN(x)+' '+pdfN(yy)+' '+pdfN(w)+' '+pdfN(h)+' re S');}
  function line(x1,y1,x2,y2,c,lw){op(pdfC(c)+' RG '+pdfN(lw||0.6)+' w '+pdfN(x1)+' '+pdfN(y1)+' m '+pdfN(x2)+' '+pdfN(y2)+' l S');}
  function text(x,yy,b,f,size,c){op('BT /'+PDF_F[f]+' '+pdfN(size)+' Tf '+pdfC(c)+' rg '+pdfN(x)+' '+pdfN(yy)+' Td '+pdfStr(b)+' Tj ET');}
  function need(h){if(y-h<M+FOOT-20)newPage();}
  function drawLine(ln,x,yy,size,color){
    var cx=x;ln.segs.forEach(function(sg){
      var c=sg.link?LINK:color;text(cx,yy,sg.t,sg.f,size,c);
      if(sg.link){pg.annots.push([cx,yy-2,cx+sg.w,yy+size*0.8,sg.link]);line(cx,yy-1.5,cx+sg.w,yy-1.5,LINK,0.5);}
      cx+=sg.w;
    });
  }
  function para(runs,x,size,lh,color,base){
    var ls=pdfWrap(runs,W-M-x,size,base);
    ls.forEach(function(ln){need(lh);y-=lh;drawLine(ln,x,y+lh*0.28,size,color);});
  }
  newPage();
  /* header band */
  rect(0,H-92,W,92,[0.043,0.051,0.063]);rect(0,H-92,6,92,[0.898,0.22,0.231]);
  text(M,H-48,pdfEnc(meta.title),'b',22,[1,1,1]);
  text(M,H-68,pdfEnc(meta.sub),'r',10.5,[0.72,0.75,0.8]);
  var brand=pdfEnc('FLIGHT OPERATIONS HOME');text(W-M-pdfW(brand,'b',8),H-44,brand,'b',8,[0.72,0.75,0.8]);
  var org=pdfEnc('Askari Defense · Flight Test');text(W-M-pdfW(org,'r',8),H-56,org,'r',8,[0.55,0.58,0.63]);
  y=H-92-18;
  var L=String(md||'').replace(/\r/g,'').split('\n'),i=0,CALL={TIP:[0.13,0.6,0.35],WARNING:[0.88,0.53,0.1],CAUTION:[0.84,0.2,0.2],NOTE:[0.15,0.45,0.85],IMPORTANT:[0.5,0.3,0.85]};
  while(i<L.length){
    var l=L[i].replace(/\s+$/,''),m;
    if(!l.trim()){y-=4;i++;continue;}
    if(/^\*Compiled /.test(l)){para(pdfRuns(l.replace(/\. Edit anything here\.[^*]*/,'.').replace(/^\*|\*$/g,'')),M,8.5,12,MUT,'i');y-=6;i++;continue;}
    if(/^##\s+Comments\s*$/.test(l)){var nx=i+1;while(nx<L.length&&!L[nx].trim())nx++;if(nx>=L.length||/^\*Add anything the numbers do not show\.\*$/.test(L[nx].trim())){i=nx+1;continue;}}
    if((m=/^>\s*\[!(\w+)\]\s*$/.exec(l))){
      var col=CALL[m[1].toUpperCase()]||CALL.NOTE,body=[];i++;
      while(i<L.length&&/^>/.test(L[i])){body.push(L[i].replace(/^>\s?/,''));i++;}
      var lines=[];body.forEach(function(b){lines=lines.concat(pdfWrap(pdfRuns(b),W-2*M-28,11,'r'));});
      var bh=lines.length*16+18;need(bh+6);y-=bh;
      rect(M,y,W-2*M,bh,[col[0]*0.12+0.88,col[1]*0.12+0.88,col[2]*0.12+0.88]);rect(M,y,4,bh,col);
      lines.forEach(function(ln,k){drawLine(ln,M+16,y+bh-9-16*(k+1)+4,11,INK);});
      y-=10;continue;
    }
    if((m=/^(#{1,3})\s+(.*)$/.exec(l))){
      var lvl=m[1].length,size=lvl===1?16:lvl===2?13.5:11.5;
      need(size+30);y-=lvl===3?10:16;
      var hl=pdfWrap(pdfRuns(m[2].replace(/\*\*/g,'')),W-2*M,size,'b');
      hl.forEach(function(ln){y-=size+3;drawLine(ln,M,y,size,INK);});
      if(lvl<3){y-=5;line(M,y,W-M,y,LINE,0.7);}
      y-=6;i++;continue;
    }
    if(l.charAt(0)==='|'){
      var rows=[];
      while(i<L.length&&L[i].trim().charAt(0)==='|'){var cells=L[i].trim().split('|');cells=cells.slice(1,cells.length-1).map(function(c){return c.trim();});if(!cells.every(function(c){return /^:?-{2,}:?$/.test(c);}))rows.push(cells);i++;}
      var n=rows.reduce(function(a,r){return Math.max(a,r.length);},0),avail=W-2*M,nat=[];
      for(var c=0;c<n;c++){nat[c]=24;rows.forEach(function(r,ri){var t=r[c]||'';nat[c]=Math.max(nat[c],pdfW(pdfEnc(t.replace(/\*\*/g,'')),ri===0?'b':'r',9.5)+14);});}
      var tot=nat.reduce(function(a,b){return a+b;},0),cw=nat.map(function(v){return tot>avail?Math.max(46,v*avail/tot):v;});
      var cwt=cw.reduce(function(a,b){return a+b;},0);if(cwt<avail){cw[0]+=avail-cwt;}
      y-=4;
      rows.forEach(function(r,ri){
        var cellL=cw.map(function(w,c){return pdfWrap(pdfRuns(r[c]||''),w-12,9.5,ri===0?'b':'r');});
        var rh=Math.max.apply(null,cellL.map(function(x){return x.length;}))*13+9;
        need(rh);y-=rh;
        if(ri===0)rect(M,y,avail,rh,[0.94,0.95,0.96]);
        var cx=M;cellL.forEach(function(ls,c){ls.forEach(function(ln,k){drawLine(ln,cx+6,y+rh-5-13*(k+1)+3.5,9.5,INK);});cx+=cw[c];});
        line(M,y,M+avail,y,LINE,0.6);
      });
      y-=8;continue;
    }
    if((m=/^(\s*)[-*]\s+\[( |x|X)\]\s+(.*)$/.exec(l))){
      var ind=M+Math.min(3,Math.floor(m[1].length/2))*14;need(14);
      var bx=ind+1,by=y-11.5;stroke(bx,by,8,8,[0.45,0.48,0.53],0.8);
      if(/x/i.test(m[2])){line(bx+1.6,by+4.2,bx+3.4,by+2,INK,1.2);line(bx+3.4,by+2,bx+6.8,by+6.6,INK,1.2);}
      para(pdfRuns(m[3]),ind+15,10,14,INK);i++;continue;
    }
    if((m=/^(\s*)(?:[-*]|\d+\.)\s+(.*)$/.exec(l))){
      var ind2=M+Math.min(3,Math.floor(m[1].length/2))*14;need(14);
      text(ind2+2,y-10.5,pdfEnc('\u2022'),'b',10,MUT);
      para(pdfRuns(m[2]),ind2+14,10,14,INK);i++;continue;
    }
    para(pdfRuns(l),M,10,14,INK);y-=3;i++;
  }
  /* footers and the file */
  var stamp=new Date().toLocaleString('en-US',{month:'short',day:'numeric',year:'numeric',hour:'numeric',minute:'2-digit'});
  pages.forEach(function(p,k){
    pg=p;line(M,M-6,W-M,M-6,LINE,0.6);
    text(M,M-20,pdfEnc('Flight Operations Home · made '+stamp),'r',8,MUT);
    var pn=pdfEnc('Page '+(k+1)+' of '+pages.length);text(W-M-pdfW(pn,'r',8),M-20,pn,'r',8,MUT);
  });
  var objs=[],out='%PDF-1.4\n%\u00e2\u00e3\u00cf\u00d3\n',offs=[];
  function add(body){objs.push(body);return objs.length;}
  add('<< /Type /Catalog /Pages 2 0 R >>');add('');
  ['Helvetica','Helvetica-Bold','Helvetica-Oblique','Courier'].forEach(function(f){add('<< /Type /Font /Subtype /Type1 /BaseFont /'+f+' /Encoding /WinAnsiEncoding >>');});
  var info=add('<< /Title '+pdfStr(pdfEnc(meta.title+' · '+meta.sub))+' /Producer (Flight Operations Home) >>');
  var kids=[];
  pages.forEach(function(p){
    var st=p.ops.join('\n'),cid=add('<< /Length '+st.length+' >>\nstream\n'+st+'\nendstream');
    var an=p.annots.map(function(a){return add('<< /Type /Annot /Subtype /Link /Rect ['+[a[0],a[1],a[2],a[3]].map(pdfN).join(' ')+'] /Border [0 0 0] /A << /S /URI /URI '+pdfStr(pdfEnc(a[4]))+' >> >>');});
    kids.push(add('<< /Type /Page /Parent 2 0 R /MediaBox [0 0 '+W+' '+H+'] /Resources << /Font << /F1 3 0 R /F2 4 0 R /F3 5 0 R /F4 6 0 R >> >> /Contents '+cid+' 0 R'+(an.length?' /Annots ['+an.map(function(x){return x+' 0 R';}).join(' ')+']':'')+' >>'));
  });
  objs[1]='<< /Type /Pages /Kids ['+kids.map(function(x){return x+' 0 R';}).join(' ')+'] /Count '+kids.length+' >>';
  objs.forEach(function(b,k){offs.push(out.length);out+=(k+1)+' 0 obj\n'+b+'\nendobj\n';});
  var xref=out.length;
  out+='xref\n0 '+(objs.length+1)+'\n0000000000 65535 f \n'+offs.map(function(o){return String(o).padStart(10,'0')+' 00000 n \n';}).join('');
  out+='trailer\n<< /Size '+(objs.length+1)+' /Root 1 0 R /Info '+info+' 0 R >>\nstartxref\n'+xref+'\n%%EOF\n';
  var bytes=new Uint8Array(out.length);for(var j=0;j<out.length;j++)bytes[j]=out.charCodeAt(j)&255;
  return bytes;
}
/* hand the PDF to the person: the share sheet on a phone, a download on a computer */
function pdfDeliver(bytes,name,title){
  var blob=new Blob([bytes],{type:'application/pdf'}),file=null;
  try{file=new File([blob],name,{type:'application/pdf'});}catch(e){}
  var touch=/iPhone|iPad|iPod|Android/i.test(navigator.userAgent)||(navigator.maxTouchPoints>1&&/Mac/.test(navigator.platform||''));
  if(touch&&file&&navigator.canShare&&navigator.canShare({files:[file]})){
    return navigator.share({files:[file],title:title}).then(function(){return 'shared';},function(e){return e&&e.name==='AbortError'?'cancelled':pdfDownload(blob,name);});
  }
  return Promise.resolve(pdfDownload(blob,name));
}
function pdfDownload(blob,name){
  var u=URL.createObjectURL(blob),a=h('a',{href:u,download:name,style:'display:none'});
  document.body.appendChild(a);a.click();a.remove();setTimeout(function(){URL.revokeObjectURL(u);},60000);
  return 'downloaded';
}

/* ---------- weekly report: what we flew, how it went, and a rating, saved as an editable Linear page ---------- */
var RP_PARENT='Weekly Reports',RP_TITLE_RE=/^Weekly Report · Week of (.+)$/;
var RP_LVL={good:['Good week','TIP'],mixed:['Mixed week','WARNING'],bad:['Below target','CAUTION'],holiday:['Holiday week','NOTE']};
function rpTitle(ws){return 'Weekly Report · Week of '+ws.toLocaleDateString('en-US',{month:'short',day:'numeric',year:'numeric'});}
function rpDocs(){return (data.docs||[]).filter(function(d){return RP_TITLE_RE.test(d.title||'');}).sort(function(a,b){return Date.parse(RP_TITLE_RE.exec(b.title)[1])-Date.parse(RP_TITLE_RE.exec(a.title)[1]);});}
function rpLast(text,re){var m,last=null;re.lastIndex=0;while((m=re.exec(text)))last=m;return last;}
/* what one mission page says: its test card go/no-go, its last briefing and its last debrief */
function rpReadMission(text){
  var t=String(text||''),o={};
  var c=/### Go\/no-go when the card was created\s*\n\*\*Result: ([^*]+)\*\*/.exec(t);if(c)o.card=c[1].trim();
  var b=rpLast(t,/### Go\/no-go briefing · ([^\n]+)\n\*\*Result: ([^*]+)\*\*/g);if(b){o.brief=b[2].trim();o.briefAt=b[1].trim();}
  var oi=t.indexOf('\n## Objectives');
  if(oi>=0){var os=t.slice(oi+14),oe=os.indexOf('\n## ');if(oe>=0)os=os.slice(0,oe);o.objs=[];os.split('\n').forEach(function(x){var mm=/^\s*[-*]\s+\[( |x|X)\]\s+(.+)$/.exec(x);if(mm)o.objs.push({t:mm[2].trim(),done:/x/i.test(mm[1])});});}
  var i=t.lastIndexOf('## Debrief · ');
  if(i>=0){
    var d=t.slice(i),nx=d.indexOf('\n## ',4);if(nx>0)d=d.slice(0,nx);
    var g=function(re){var m=re.exec(d);return m?m[1].replace(/\s+/g,' ').trim():'';};
    o.outcome=g(/\*\*Outcome:\*\*\s*([^\n]+)/);o.tested=g(/\*\*What we tested:\*\*\s*([^\n]+)/);o.results=g(/\*\*Results:\*\*\s*([^\n]+)/);
    o.problems=g(/\*\*Problems and follow-ups:\*\*\s*([^\n]+)/);o.packs=g(/\*\*Packs used:\*\*\s*(\d+)/);
    o.debriefAt=g(/^## Debrief · ([^\n]+)/);
  }
  return o;
}
async function rpBuild(ws){
  var w=compute(ws),k=wkey(ws),isCur=k===wkey(weekStart(new Date()));
  var flown=w.missions.filter(function(m){return !isPlanned(m);}),later=w.missions.filter(isPlanned);
  var info={};
  if(mcpNs){
    for(var i=0;i<w.missions.length;i+=4){
      await Promise.all(w.missions.slice(i,i+4).map(async function(m){
        try{var r=await mcpNs.callTool(SERVER,'get_document',{id:m.id},{cache:{refresh:true}});info[m.id]=rpReadMission(parsePayload(r).content);}catch(e){info[m.id]={err:true};}
      }));
    }
  }
  var cnt={Success:0,Partial:0,Problems:0},noDeb=[];
  flown.forEach(function(m){var o=info[m.id]||{};if(cnt[o.outcome]!=null)cnt[o.outcome]++;else noDeb.push(m);});
  var R=w.rows,why=[],lvl;
  if(w.holiday&&!flown.length){lvl='holiday';why.push(w.holiday+': no targets this week.');}
  else{
    lvl=w.score>=100?'good':w.score>=70?'mixed':'bad';
    why.push('Weekly score '+w.score+'% ('+verdict(w,isCur).toLowerCase()+').');
    why.push('Validation missions '+R.val.actual+' of '+R.val.target+(R.val.actual>=R.val.target?', target met':', short by '+(R.val.target-R.val.actual))+'.');
    why.push('Development missions '+R.dev.actual+' of '+R.dev.target+(R.dev.actual>=R.dev.target?', target met':', short by '+(R.dev.target-R.dev.actual))+'.');
    if(w.extra)why.push(plural(w.extra,'extra mission')+' above target (+'+w.extraBonus+' points).');
    if(w.doneCount)why.push(plural(w.doneCount,'objective')+' completed (+'+w.bonus+' points).');
    if(cnt.Problems){why.push(plural(cnt.Problems,'mission')+' debriefed with problems.');if(lvl==='good'&&cnt.Problems>=cnt.Success)lvl='mixed';}
    if(cnt.Success)why.push(plural(cnt.Success,'mission')+' debriefed as a success'+(cnt.Partial?', '+cnt.Partial+' partial':'')+'.');
    else if(cnt.Partial)why.push(plural(cnt.Partial,'mission')+' debriefed as partial.');
    if(noDeb.length)why.push(plural(noDeb.length,'flown mission')+' not debriefed yet, so '+(noDeb.length===1?'its':'their')+' outcome is unknown.');
    if(!flown.length&&R.val.actual+R.dev.actual===0){why.push('No missions flown'+(isCur?' yet this week.':' this week.'));if(!w.doneCount)lvl='bad';}
    else if(!flown.length)why.push('The mission counts were entered by hand; no mission pages are dated this week, so there are no outcomes to read.');
    if(isCur)why.push('The week is not over, so this rating can still change.');
  }
  var LV=RP_LVL[lvl],stamp=new Date().toLocaleString('en-US',{month:'short',day:'numeric',year:'numeric',hour:'numeric',minute:'2-digit'});
  var L=['*Compiled by Flight Operations Home on '+stamp+' from Linear. Edit anything here. In the app, Rebuild from data replaces this page with a fresh copy.*','',
    '> [!'+LV[1]+']','> **'+LV[0]+'** · weekly score '+w.score+'% · '+range(ws),'',
    '## Summary','','| | Done | Target | |','| -- | -- | -- | -- |',
    '| Validation missions | '+R.val.actual+' | '+R.val.target+' | '+(R.val.actual>=R.val.target?'Met':'Missed by '+(R.val.target-R.val.actual))+' |',
    '| Development missions | '+R.dev.actual+' | '+R.dev.target+' | '+(R.dev.actual>=R.dev.target?'Met':'Missed by '+(R.dev.target-R.dev.actual))+' |',
    '| '+mdClean(cfg.project||'Major project').replace(/\|/g,'/')+' | '+(R.proj.active?R.proj.actual+'%':'Not logged')+' | 100% | |',
    '| Objectives completed | '+w.doneCount+' | No limit | +'+w.bonus+' points |'];
  L.push('| Extra missions | '+w.extra+' | Above target | +'+w.extraBonus+' points |');
  L.push('','**Why this rating:**');why.forEach(function(x){L.push('- '+x);});
  L.push('','## Missions flown');
  if(!flown.length)L.push('*None.*');
  flown.forEach(function(m){
    var o=info[m.id]||{},u=safeUrl(m.url);
    L.push('','### '+mdClean(m.title));
    L.push('- **Outcome:** '+(o.outcome||'Not debriefed yet'));
    if(o.brief||o.card)L.push('- **Go/no-go:** '+(o.brief?o.brief+' (briefing '+o.briefAt+')':o.card+' (when the test card was made)'));
    if(o.objs&&o.objs.length)L.push('- **Objectives:** '+o.objs.map(function(x){return mdClean(x.t)+(x.done?' (done)':' (open)');}).join(' · '));
    if(o.tested)L.push('- **Tested:** '+mdClean(o.tested));
    if(o.results)L.push('- **Results:** '+mdClean(o.results));
    if(o.problems)L.push('- **Problems and follow-ups:** '+mdClean(o.problems));
    if(o.packs)L.push('- **Packs used:** '+o.packs);
    if(o.err)L.push('- _Could not read this mission page.*');
    if(u)L.push('- [Open the mission page]('+u+')');
  });
  if(later.length){L.push('','## Still planned this week');later.forEach(function(m){var o=info[m.id]||{},u=safeUrl(m.url);L.push('- '+(u?'['+mdClean(m.title)+']('+u+')':mdClean(m.title))+(o.brief||o.card?' · go/no-go: '+(o.brief||o.card):'')+(o.objs&&o.objs.length?' · objectives: '+o.objs.map(function(x){return mdClean(x.t);}).join(', '):''));});}
  var probs=flown.map(function(m){var o=info[m.id]||{};return o.problems?mdClean(m.title)+': '+mdClean(o.problems):null;}).filter(Boolean);
  if(probs.length){L.push('','## Follow-ups');probs.forEach(function(x){L.push('- [ ] '+x);});}
  var objs=[],seen={};
  w.wk.objectives.forEach(function(t){var n=norm(t);if(!seen[n]){seen[n]=1;objs.push(t);}});
  w.objsAuto.forEach(function(i){var n=norm(i.title);if(!seen[n]){seen[n]=1;objs.push(i.title);}});
  L.push('','## Objectives completed');L.push.apply(L,objs.length?objs.map(function(x){return '- '+mdClean(x);}):['*None logged.*']);
  if(opsIn&&rqLoaded){
    var we=addDays(ws,7).getTime(),rq=reqAll.filter(function(r){var t=Date.parse(r.at||'');return t>=ws.getTime()&&t<we;});
    if(rq.length){var sc={};rq.forEach(function(r){var st=statusOf(r);sc[st]=(sc[st]||0)+1;});
      L.push('','## Flight requests received','- '+plural(rq.length,'request')+(sc.accepted?' · '+sc.accepted+' accepted':'')+(sc.declined?' · '+sc.declined+' declined':'')+(sc.new||sc.info?' · '+((sc.new||0)+(sc.info||0))+' still open':''));}
  }
  if(w.wk.notes&&w.wk.notes.trim())L.push('','## Notes from the week',mdClean(w.wk.notes));
  L.push('','## Comments','*Add anything the numbers do not show.*');
  return {md:L.join('\n')+'\n',lvl:lvl};
}
var rp={};
function rpRender(){
  if(!rp.el)return;
  var editing=rp.mode==='edit';
  rp.bPrev.setAttribute('aria-pressed',String(!editing));rp.bEdit.setAttribute('aria-pressed',String(editing));
  rp.ta.hidden=!editing;rp.view.hidden=editing;
  if(!editing){rp.view.textContent='';var xb=h('div',{class:'x-md',style:'padding:0'});mdView(xb,rp.ta.value||(rp.state==='loading'?'*Reading Linear…*':''),'rp-'+rp.key);rp.view.appendChild(xb);}
  var u=rp.doc&&safeUrl(rp.doc.url);rp.link.textContent='';if(u)rp.link.appendChild(h('a',{href:u,target:'_blank',rel:'noopener',text:'Open this report in Linear'}));
  rp.save.textContent=rp.busy?'Saving to Linear…':rp.doc?'Save changes to Linear':'Save to Linear (editable there)';
  rp.save.disabled=!canWrite||!mcpNs||rp.busy||rp.state==='loading'||!rp.ta.value.trim();
  rp.rebuild.disabled=rp.busy||rp.state==='loading';
  rp.pdf.disabled=rp.state==='loading'||!rp.ta.value.trim();
  rp.save.hidden=rp.rebuild.hidden=!canWrite;
}
async function rpGenerate(){
  rp.state='loading';rp.msg.textContent='Reading this week from Linear…';rp.msg.className='s mut';rpRender();
  try{var r=await rpBuild(fromKey(rp.key));rp.ta.value=r.md;rp.state='ready';rp.dirty=!!rp.doc;rp.msg.textContent=rp.doc?'Rebuilt from the data. Save to replace the report in Linear.':'A draft from this week\u2019s data. Edit it if you like, then save it to Linear.';}
  catch(e){rp.state='ready';rp.msg.textContent='Could not read everything from Linear. Try again.';rp.msg.className='s bad';}
  rpRender();
}
async function openReport(key,opener,keepOpen){
  var ws=fromKey(key);
  if(!rp.el){
    rp.ta=h('textarea',{class:'fta rpta',maxlength:'60000','aria-label':'Weekly report text (Markdown)'});
    rp.view=h('div',{class:'group rpview'});
    rp.bPrev=h('button',{type:'button',text:'Report'});rp.bEdit=h('button',{type:'button',text:'Edit'});
    rp.bPrev.addEventListener('click',function(){rp.mode='view';rpRender();});rp.bEdit.addEventListener('click',function(){rp.mode='edit';rpRender();rp.ta.focus();});
    rp.ta.addEventListener('input',function(){rp.dirty=true;rpRender();});
    rp.msg=h('div',{class:'s mut',style:'padding:0 16px'});rp.link=h('div',{class:'s',style:'padding:0 16px'});
    rp.save=h('button',{type:'button',class:'primary',style:'background:var(--card2);color:var(--ink)'});rp.save.addEventListener('click',rpSave);
    rp.pdf=h('button',{type:'button',class:'primary',text:'Download PDF'});rp.pdf.addEventListener('click',rpPdf);
    rp.wk=h('select',{class:'fin',id:'rp-week','aria-label':'Which week'});rp.wk.addEventListener('change',function(){openReport(rp.wk.value,null,true);});
    rp.rebuild=h('button',{type:'button',class:'linkbtn',text:'Rebuild from data'});
    rp.rebuild.addEventListener('click',function(){if(rp.dirty&&rp.doc&&!confirm('Replace the report text with a fresh copy built from the data? Your edits are kept in Linear until you save.'))return;rpGenerate();});
    rp.el=h('div',{class:'set'},h('div',{class:'group'},h('div',{class:'frow'},h('label',{for:'rp-week',text:'Week'}),rp.wk)),h('div',{style:'height:12px'}),
      rp.pdf,h('div',{style:'height:14px'}),
      h('div',{style:'display:flex;justify-content:center;margin-bottom:12px'},h('div',{class:'seg wkseg',role:'group','aria-label':'Report view'},rp.bPrev,rp.bEdit)),rp.view,rp.ta,h('div',{style:'height:10px'}),rp.msg,rp.link,h('div',{style:'height:12px'}),rp.save,h('div',{style:'display:flex;justify-content:center;margin-top:6px'},rp.rebuild));
  }
  rp.key=key;rp.mode='view';rp.busy=false;rp.dirty=false;rp.ta.value='';rp.msg.textContent='';rp.msg.className='s mut';
  rp.doc=docByTitle(rpTitle(ws));
  rp.wk.textContent='';var cw=weekStart(new Date()),seen=false;
  for(var q=0;q<26;q++){var wsq=addDays(cw,-7*q),kq=wkey(wsq);if(kq===key)seen=true;rp.wk.appendChild(h('option',{value:kq,text:(q===0?'This week · ':q===1?'Last week · ':'')+range(wsq)+', '+wsq.getFullYear()}));}
  if(!seen)rp.wk.appendChild(h('option',{value:key,text:range(ws)+', '+ws.getFullYear()}));
  rp.wk.value=key;
  sheet.mode='report';$('sheet-title').textContent='Weekly report';$('sh-nav').style.visibility='hidden';
  if(!keepOpen){mount(rp.el);show(opener);}
  if(rp.doc&&mcpNs){
    rp.state='loading';rpRender();
    try{var r=await mcpNs.callTool(SERVER,'get_document',{id:rp.doc.id},{cache:{refresh:true}});if(rp.key!==key)return;rp.ta.value=String(parsePayload(r).content||'');rp.state='ready';rp.msg.textContent='Saved in Linear. Tap Edit to change it.';}
    catch(e){rp.state='ready';rp.msg.textContent='Could not read the saved report from Linear.';rp.msg.className='s bad';}
    rpRender();
  }else rpGenerate();
}
function rpPdf(){
  var text=rp.ta.value.trim();if(!text)return;
  var ws=fromKey(rp.key),name='Weekly-Report-'+rp.key+'.pdf';
  try{
    var bytes=pdfReport(text,{title:'Weekly Report',sub:'Week of '+range(ws)+', '+ws.getFullYear()});
    pdfDeliver(bytes,name,'Weekly Report · '+range(ws)).then(function(r){
      if(r==='downloaded'){rp.msg.textContent='PDF saved: '+name+'.';rp.msg.className='s ok';}
      else if(r==='shared'){rp.msg.textContent='PDF shared.';rp.msg.className='s ok';}
    });
  }catch(e){rp.msg.textContent='Could not make the PDF.';rp.msg.className='s bad';}
}
async function rpSave(){
  if(!canWrite||!mcpNs||rp.busy)return;
  var text=rp.ta.value.replace(/\r/g,'').trim();if(!text)return;
  rp.busy=true;rpRender();
  try{
    if(rp.doc){await mcpNs.callTool(SERVER,'save_document',{id:rp.doc.id,content:text+'\n'});}
    else{
      var par=docByTitle(RP_PARENT);
      if(!par){var pr=parsePayload(await mcpNs.callTool(SERVER,'save_document',{title:RP_PARENT,initiative:'I-9',content:'One report per week: what we flew, the outcomes and a rating. Made in Flight Operations Home and editable here.\n'}));if(!pr.id)throw new Error('no parent');par={id:pr.id,title:RP_PARENT,url:pr.url};data.docs.push(par);}
      var title=rpTitle(fromKey(rp.key)),res=parsePayload(await mcpNs.callTool(SERVER,'save_document',{title:title,parentDocument:par.id,content:text+'\n'}));
      if(!res.id)throw new Error('no id');
      rp.doc={id:res.id,title:title,url:res.url,parentDocument:{title:RP_PARENT}};data.docs.push(rp.doc);
    }
    rp.busy=false;rp.dirty=false;rp.mode='view';rp.msg.textContent='Saved to Linear.';rp.msg.className='s ok';rpRender();toast('Weekly report saved to Linear');homeSync(true);
  }catch(e){rp.busy=false;rp.msg.textContent='Could not save to Linear. Nothing was changed. Try again.';rp.msg.className='s bad';rpRender();}
}

/* ---------- the Linear initiative page: kept up to date by the app, so it always matches ---------- */
var HS_ANCHOR='## 🧭 Quick Navigation',HS_MARK='*Updated automatically by Flight Operations Home',hs={t:null,busy:false,last:0,sent:''};
var HS_LINKS={apps:'https://github.com/west-afk/Askari-Flight-Test-Apps',phone:'https://west-afk.github.io/flight-ops-home/'};
function hsWeekLine(ws,label){var w=compute(ws),R=w.rows;return '- **'+label+' ('+range(ws)+'):** '+w.score+'% · '+verdict(w,label==='This week')+' · validation '+R.val.actual+'/'+R.val.target+' · development '+R.dev.actual+'/'+R.dev.target+(R.proj.active?' · '+mdClean(cfg.project)+' '+R.proj.actual+'%':'')+' · '+plural(w.doneCount,'objective');}
function hsBlock(){
  var ws=weekStart(new Date()),stamp=new Date().toLocaleString('en-US',{month:'short',day:'numeric',hour:'numeric',minute:'2-digit',timeZoneName:'short'});
  var L=['> [!TIP]','> **Flight Operations Home** · ['+'Download for Windows, Linux and phones]('+HS_LINKS.apps+') · [Open on your phone]('+HS_LINKS.phone+')',
    '> The team\u2019s app: the weekly log with activity rings, Mission Notes with test cards and go/no-go briefings, weekly reports, weather and airspace, equipment, the library and flight requests. Everything it saves lands here in Linear.','',
    '## 📡 This week',HS_MARK+' · '+stamp+'*',''];
  L.push(hsWeekLine(ws,'This week'));L.push(hsWeekLine(addDays(ws,-7),'Last week'));
  var up=data.missions.filter(isUpcoming).sort(function(a,b){return a.date-b.date;}).slice(0,3);
  L.push('- **Next missions:** '+(up.length?up.map(function(m){var u=safeUrl(m.url);return u?'['+mdClean(m.title)+']('+u+')':mdClean(m.title);}).join(' · '):'none planned'));
  var rd=rpDocs()[0];
  L.push('- **Latest weekly report:** '+(rd?(safeUrl(rd.url)?'['+rd.title.replace('Weekly Report · ','')+']('+rd.url+')':rd.title):'none yet'));
  return L.join('\n');
}
function hsRest(desc){
  var i=desc.indexOf(HS_ANCHOR),rest=i>=0?desc.slice(i):desc.replace(/^[\s\S]*?[_*]Updated automatically by Flight Operations Home[^\n]*\n(?:\s*\n)?(?:- [^\n]*\n?)*/,'').trim();
  rest=rest.replace('Every flight test, 10/02 to 12/10, with Slack transcripts','Every flight test since 10/02: test cards, go/no-go briefings, debriefs and Slack transcripts');
  var par=docByTitle(RP_PARENT),pu=par&&safeUrl(par.url);
  if(pu&&rest.indexOf('[Weekly Reports]')<0){
    var ls=rest.split('\n'),at=-1;ls.forEach(function(l,j){if(l.indexOf('[Validation/Mission Notes]')>=0)at=j;});
    if(at>=0){ls.splice(at+1,0,'| 📝 | [Weekly Reports](<'+pu+'>) | One report per week: what we flew, the outcomes and a rating |');rest=ls.join('\n');}
  }
  return rest;
}
function hsSame(a,b){var f=function(x){return String(x||'').replace(/[_*]Updated automatically by Flight Operations Home[^\n]*/,'').replace(/\s+/g,' ').trim();};return f(a)===f(b);}
function homeSync(now){
  if(!canWrite||!mcpNs||!data.loaded)return;
  clearTimeout(hs.t);
  var wait=now?600:Math.max(5000,120000-(Date.now()-hs.last));
  hs.t=setTimeout(hsRun,wait);
}
async function hsRun(){
  if(hs.busy||!canWrite||!mcpNs)return;hs.busy=true;
  try{
    var cur=parsePayload(await mcpNs.callTool(SERVER,'get_initiative',{query:'I-9'},{cache:{refresh:true}}));
    var desc=String(cur.description||(cur.initiative&&cur.initiative.description)||'');
    if(!desc&&!cur.id&&!cur.name)throw new Error('initiative not readable');
    var next=hsBlock()+'\n\n'+hsRest(desc);
    if(!hsSame(next,desc)){await mcpNs.callTool(SERVER,'save_initiative',{id:'I-9',description:next});hs.sent=next;}
    hs.last=Date.now();
  }catch(e){hs.last=Date.now();}
  finally{hs.busy=false;}
}

/* ---------- mission planning ---------- */
var MP_PARENT_ID='ae6a0264-84c7-4d23-afa3-241d05899776',PLAN_TAG='_Planned in Flight Operations Home_';
function todayEnd(){var n=new Date();return new Date(n.getFullYear(),n.getMonth(),n.getDate(),23,59,59,999)}
function isPlanned(m){return m.date.getTime()>todayEnd().getTime()}
function pad2(n){return String(n).padStart(2,'0')}
function missionTitle(dateStr,kind,name){var d=fromKey(dateStr);return pad2(d.getMonth()+1)+'/'+pad2(d.getDate())+'/'+d.getFullYear()+' ('+kind+')'+(name?' '+name:'')}
function mdClean(s){return String(s||'').replace(/[<>]/g,'').trim()}
function listLines(text){return String(text||'').split(/\n/).map(function(x){return mdClean(x.replace(/^\s*(?:[-*•]|\d+[.)])\s*(?:\[[ xX]\]\s*)?/,'')).replace(/\s+/g,' ')}).filter(Boolean).slice(0,60)}
function buildPlan(f){
  var d=fromKey(f.date);
  var L=[PLAN_TAG,'','**Date:** '+d.toLocaleDateString('en-US',{weekday:'long',month:'long',day:'numeric',year:'numeric'})];
  if(f.site)L.push('**Site:** '+mdClean(f.site).replace(/\s+/g,' '));
  if(f.card)L.push('',f.card.replace(/\s+$/,''));
  L.push('','## Objectives');
  var ob=listLines(f.objectives);L.push.apply(L,ob.length?ob.map(function(x){return '- [ ] '+x}):['*None yet.*']);
  L.push('','## Packing list');
  var pk=listLines(f.packing);L.push.apply(L,pk.length?pk.map(function(x){return '- [ ] '+x}):['*None yet.*']);
  if(f.files&&f.files.length){L.push('','## Files');f.files.forEach(function(x){L.push('- \uD83D\uDCCE ['+x.name+']('+x.url+')')});}
  L.push('','## Notes');L.push(mdClean(f.notes)||'*No notes yet.*');
  return L.join('\n')+'\n';
}
function missionRowEl(m){
  var b=h('button',{type:'button',class:'logrow'});
  var tags=h('div',{class:'t'});tags.appendChild(document.createTextNode(missionName(m.title)));
  if(isPlanned(m))tags.appendChild(h('span',{class:'tag p',text:'Planned'}));
  else if(m.val)tags.appendChild(h('span',{class:'tag v',text:'Validation'}));
  else if(m.dev)tags.appendChild(h('span',{class:'tag d',text:'Development'}));
  var rd=relDay(m);
  b.appendChild(h('div',{class:'logmain'},tags,h('div',{class:'s',text:m.date.toLocaleDateString(undefined,{weekday:'long',month:'short',day:'numeric',year:'numeric'})+(rd?' · '+rd:'')})));
  b.appendChild(h('div',{class:'chev','aria-hidden':'true',text:'›'}));
  b.addEventListener('click',function(e){openMission(m.id,e.currentTarget)});
  return b;
}
function startToday(){var n=new Date();return new Date(n.getFullYear(),n.getMonth(),n.getDate())}
function isUpcoming(m){return m.date.getTime()>=startToday().getTime()}
function relDay(m){
  var d0=startToday(),dd=Math.round((new Date(m.date.getFullYear(),m.date.getMonth(),m.date.getDate())-d0)/864e5);
  if(dd===0)return 'Today';if(dd===1)return 'Tomorrow';if(dd===-1)return 'Yesterday';
  if(dd>1&&dd<=14)return 'In '+dd+' days';if(dd<-1&&dd>=-14)return Math.abs(dd)+' days ago';return '';
}
var mpView=null;
function renderMissions(){
  var q=norm($('mp-q').value),up=[],past=[],allUp=0;
  data.missions.forEach(function(m){
    var u=isUpcoming(m);if(u)allUp++;
    if(q&&norm(m.title+' '+m.kind).indexOf(q)<0)return;
    (u?up:past).push(m);
  });
  up.sort(function(a,b){return a.date-b.date});past.sort(function(a,b){return b.date-a.date});
  if(mpView===null&&data.loaded)mpView=allUp?'upcoming':'past';
  var view=mpView||'upcoming';
  $('mp-sub2').textContent=data.loaded?(allUp+' upcoming \u00b7 '+(data.missions.length-allUp)+' past, all in Validation/Mission Notes'):'Loading\u2026';
  var seg=$('mp-seg');seg.textContent='';
  [['upcoming','Upcoming',up.length],['past','Past',past.length],['all','All',up.length+past.length]].forEach(function(x){
    var b=h('button',{type:'button','aria-pressed':view===x[0]?'true':'false',text:x[1]+(data.loaded?' '+x[2]:'')});
    b.addEventListener('click',function(){mpView=x[0];renderMissions();});seg.appendChild(b);
  });
  var box=$('mp-list');box.textContent='';
  if(!data.loaded){box.appendChild(skeletonGroup(4));return;}
  function grp(title,items){
    if(!items.length)return;
    var g=h('div',{class:'group'});items.forEach(function(m){g.appendChild(missionRowEl(m))});
    box.appendChild(h('div',null,h('h2',{class:'gh'},title,h('span',{class:'c',text:items.length})),g));
  }
  function months(items){
    var cur='',bucket=[];
    items.forEach(function(m){
      var k=m.date.toLocaleDateString(undefined,{month:'long',year:'numeric'});
      if(k!==cur){grp(cur,bucket);cur=k;bucket=[];}
      bucket.push(m);
    });
    grp(cur,bucket);
  }
  var shown=0;
  if(view!=='past'){grp('Upcoming',up);shown+=up.length;}
  if(view!=='upcoming'){months(past);shown+=past.length;}
  if(!shown){
    var msg=q?'Nothing matches that search.'
      :view==='upcoming'?'Nothing is planned yet.'+(opsIn?' Tap Test card to create one.':'')
      :view==='past'?'No past missions yet.':'No missions yet.'+(opsIn?' Tap Test card to create one.':'');
    box.appendChild(h('div',{class:'group'},h('div',{class:'row'},h('div',{class:'grow s mut',text:msg}))));
  }
}
function renderMissionEntry(){
  var tot=data.missions.filter(isPlanned).length;
  $('mp-count').textContent=data.missions.length?String(data.missions.length):'';
  $('mp-sub').textContent=data.loaded?(tot?plural(tot,'mission')+' planned · test cards and notes in Linear':'Test cards and mission notes in Linear'):'Test cards and mission notes';
}
$('mp-q').addEventListener('input',renderMissions);


/* ---------- test card: flight window, crew, go/no-go and the preflight checklist ---------- */
var TC_LVL={go:'Clear to fly',caution:'Proceed with caution',stop:'Not clear to fly'};
var tc={loc:null,conds:null,air:null,cErr:'',aErr:'',tok:0,sTok:0,cands:null,searching:false,picking:false,msg:'',at:0};
function tcTime(hm){var p=String(hm||'').split(':'),hh=+p[0],mm=+p[1]||0;if(!isFinite(hh))return hm;return (hh%12||12)+(mm?':'+pad2(mm):'')+(hh<12?' AM':' PM');}
function tcMin(hm){var p=String(hm||'').split(':');return (+p[0])*60+(+p[1]||0);}
/* the hours of one day's flight window at the place, in the shape the flight check uses */
function tcWindowFor(dateKey,t0,t1,conds){
  if(!dateKey||!/^\d{4}-\d{2}-\d{2}$/.test(dateKey))return {err:'Pick a date.'};
  if(!t0||!t1||tcMin(t1)<=tcMin(t0))return {err:'The flight window has to end after it starts.'};
  var hr=conds&&conds.hourly&&conds.hourly.ok?conds.hourly.data:[];
  var off=hr.length?String(hr[0].start).slice(19):'';
  var A=off?Date.parse(dateKey+'T'+t0+':00'+off):new Date(dateKey+'T'+t0+':00').getTime();
  var B=off?Date.parse(dateKey+'T'+t1+':00'+off):new Date(dateKey+'T'+t1+':00').getTime();
  var today=hr.length?String(hr[0].start).slice(0,10):wkey(new Date()),now=Date.now();
  var dl=fromKey(dateKey).toLocaleDateString(undefined,{weekday:'long',month:'long',day:'numeric'});
  var w={a:A,b:B,tA:A,tB:B,future:dateKey!==today,windLbl:'Forecast wind in the window',
    label:dl+', '+tcTime(t0)+' to '+tcTime(t1)+' at the location'};
  if(dateKey<today)w.past=true;
  else if(dateKey===today&&B<=now)w.over=true;
  var h0=tcMin(t0)/60,h1=tcMin(t1)/60;
  w.hours=hr.filter(function(p){
    var st=String(p.start);if(st.slice(0,10)!==dateKey)return false;
    var hh=+st.slice(11,13);if(!(hh+1>h0&&hh<h1))return false;
    return w.future||Date.parse(st)+3600e3>now;
  });
  if(!w.future&&w.a<now)w.a=w.tA=now;
  w.beyond=!w.past&&!w.over&&!w.hours.length&&hr.length>0&&dateKey>String(hr[hr.length-1].start).slice(0,10);
  return w;
}
/* the go/no-go written into the mission page, so there is a record of what conditions looked like */
function tcSnapshot(w,v,X,loc){
  var stamp=new Date().toLocaleString('en-US',{month:'short',day:'numeric',year:'numeric',hour:'numeric',minute:'2-digit',timeZoneName:'short'});
  var L=['**Result: '+(TC_LVL[v.lvl]||'Not checked')+'**','*Checked '+stamp+' for '+w.label+' ('+mdClean(loc.name)+').*'];
  var tag={stop:'**Not clear:** ',caution:'**Caution:** ',ok:'OK: ',note:'Note: '};
  v.R.forEach(function(r){L.push('- '+(tag[r.l]||'')+mdClean(r.t));});
  var c=X.conds;
  if(!w.future&&c&&c.metar&&c.metar.ok&&c.metar.data[0]){var m=c.metar.data[0];L.push('','Nearest METAR, '+m.id+' ('+m.distNm+' nm '+m.dir+'): `'+String(m.raw||'').replace(/`/g,'')+'`');}
  L.push('','*Limits: caution above '+v.L.caution+' mph, not clear above '+v.L.stop+' mph, visibility under '+v.L.vis+' SM, ceiling under '+v.L.ceil.toLocaleString('en-US')+' ft. Sources: National Weather Service forecast and alerts, Aviation Weather Center METARs, FAA TFR list. NOTAMs are not included. This is a decision aid; the remote pilot in command makes the go/no-go call.*');
  return L.join('\n');
}
function tcSameLoc(x,y){return x&&y&&Math.abs(x.lat-y.lat)<0.0005&&Math.abs(x.lon-y.lon)<0.0005;}
function tcFetch(){
  var loc=tc.loc;if(!WXN||!loc)return;
  if(tcSameLoc(wx.loc,loc)&&wx.conds&&wx.air&&Date.now()-wx.stamp<600000){tc.conds=wx.conds;tc.air=wx.air;tc.cErr='';tc.aErr='';tc.at=wx.stamp;tcRender();return;}
  var tk=++tc.tok;tc.conds=null;tc.air=null;tc.cErr='';tc.aErr='';tcRender();
  WXN.wxConditions(loc.lat,loc.lon).then(function(r){if(tk!==tc.tok)return;tc.conds=r;tc.at=Date.now();tcRender();},
    function(e){if(tk!==tc.tok)return;tc.cErr=wxErrText(e);tcRender();});
  WXN.wxAirspace(loc.lat,loc.lon,'').then(function(r){if(tk!==tc.tok)return;tc.air=r;tcRender();},
    function(e){if(tk!==tc.tok)return;tc.aErr=wxErrText(e);tcRender();});
}
function tcSetLoc(c){
  tc.loc={name:c.name,detail:c.detail||'',lat:+c.lat,lon:+c.lon};tc.cands=null;tc.picking=false;tc.msg='';
  if(nm.site&&!nm.site.value.trim())nm.site.value=c.name;
  wxRemember(tc.loc);tcFetch();
}
function tcSearch(q){
  q=String(q||'').trim();if(!WXN)return;
  if(!q){tc.msg='Type a town, ZIP code or airport code.';tcRender();return;}
  var tk=++tc.sTok;tc.searching=true;tc.msg='';tc.cands=null;tcRender();
  WXN.wxSearch(q).then(function(r){if(tk!==tc.sTok)return;tc.searching=false;if(r.length===1)tcSetLoc(r[0]);else{tc.cands=r;tcRender();}},
    function(e){if(tk!==tc.sTok)return;tc.searching=false;tc.msg=wxErrText(e);tcRender();});
}
function tcRender(){
  if(!nm.locBox)return;
  var box=nm.locBox;box.textContent='';
  if(!WXN){box.appendChild(h('div',{class:'row'},h('div',{class:'grow s mut',text:'The live go/no-go check runs in the desktop and phone apps. You can still create the test card here.'})));tcVerdict();return;}
  if(tc.loc){
    var ch=h('button',{type:'button',class:'linkbtn',text:tc.picking?'Cancel':'Change'});
    ch.addEventListener('click',function(){tc.picking=!tc.picking;tc.cands=null;tc.msg='';tcRender();if(tc.picking&&nm.locQ)nm.locQ.focus();});
    box.appendChild(h('div',{class:'row'},h('div',{class:'grow'},h('div',{class:'t',text:tc.loc.name}),h('div',{class:'s',text:(tc.loc.detail?tc.loc.detail+' · ':'')+tc.loc.lat.toFixed(4)+', '+tc.loc.lon.toFixed(4)})),ch));
  }
  if(!tc.loc||tc.picking){
    nm.locQ=h('input',{type:'text',class:'fin',id:'tc-q',maxlength:'80',placeholder:'Town, ZIP code or airport code','aria-label':'Weather location',autocomplete:'off'});
    var go=h('button',{type:'submit',class:'sbtn',text:tc.searching?'Finding…':'Find'});
    var f=h('form',{class:'prow',style:'display:flex;gap:8px'},nm.locQ,go);
    f.addEventListener('submit',function(e){e.preventDefault();tcSearch(nm.locQ.value);});
    var fr=h('div',{class:'frow'},h('label',{for:'tc-q',text:'Weather location for the go/no-go check'}),f);
    var rec=wxRecent();
    if(rec.length){var chips=h('div',{class:'pchips'});rec.forEach(function(x){var b=h('button',{type:'button',class:'pchip',text:x.name});b.addEventListener('click',function(){tcSetLoc(x);});chips.appendChild(b);});fr.appendChild(chips);}
    if(tc.msg)fr.appendChild(h('div',{class:'s bad',text:tc.msg}));
    if(tc.cands){
      if(!tc.cands.length)fr.appendChild(h('div',{class:'s mut',text:'No places found. Try a nearby town or a ZIP code.'}));
      tc.cands.slice(0,8).forEach(function(c){var b=h('button',{type:'button',class:'logrow'},h('div',{class:'logmain'},h('div',{class:'t',text:c.name}),h('div',{class:'s',text:c.detail||''})));b.addEventListener('click',function(){tcSetLoc(c);});fr.appendChild(b);});
    }
    box.appendChild(fr);
  }
  tcVerdict();
}
function tcVerdict(){
  var box=nm.vbox;if(!box)return;box.textContent='';
  if(!WXN)return;
  if(!tc.loc){box.appendChild(wxNote('Pick a weather location to check go/no-go for this date and flight window.'));return;}
  var w=tcWindowFor(nm.date.value,nm.t0.value,nm.t1.value,tc.conds);
  if(w.err){box.appendChild(wxNote(w.err,'bad'));return;}
  if(w.past){box.appendChild(wxNote('This date has passed, so conditions are not checked.'));return;}
  if(w.over){box.appendChild(wxNote('This flight window has already ended today.'));return;}
  var v=wxVerdict(w,tc);
  box.appendChild(wxBanner(w,v));
  if(w.beyond)box.appendChild(wxNote('The forecast reaches about 7 days ahead, so wind and rain are not checked yet. On the mission page, tap Record go/no-go briefing closer to the day.'));
  var again=h('button',{type:'button',class:'linkbtn',text:'Check again'});
  again.addEventListener('click',function(){tc.at=0;var keep=wx.stamp;wx.stamp=0;tcFetch();wx.stamp=keep;});
  box.appendChild(h('div',{class:'row'},h('div',{class:'grow s mut',text:v.lvl==='wait'?'Reading the forecast, airport reports and TFRs…':'Checked at '+new Date(tc.at||Date.now()).toLocaleTimeString([],{hour:'numeric',minute:'2-digit'})+'. This is saved on the mission page when you create the card.'}),again));
}
/* the test card part of the mission page */
function tcCard(){
  var L=['## Test card','**Flight window:** '+nm.t0.value+' to '+nm.t1.value+' local ('+tcTime(nm.t0.value)+' to '+tcTime(nm.t1.value)+')'];
  if(tc.loc)L.push('**Weather location:** '+mdClean(tc.loc.name).replace(/·/g,'-')+' · '+tc.loc.lat.toFixed(4)+', '+tc.loc.lon.toFixed(4));
  var air=mdClean(nm.air.value).replace(/\s+/g,' ');if(air)L.push('**Aircraft:** '+air);
  var att=mdClean(nm.att.value).replace(/\s+/g,' ').replace(/\s*,\s*/g,', ').replace(/^,\s*|,\s*$/g,'');
  if(att)L.push('**Attendees:** '+att);
  var r=nm.reqSel;
  if(r){var ru=safeUrl(r.url),rt=mdClean((r.type||'Flight')+' request from '+(r.name||'someone')+(r.date?', '+r.date:'')).replace(/[\[\]]/g,'');L.push('**Flight request:** '+(ru?'['+rt+']('+ru+')':rt));}
  L.push('','### Go/no-go when the card was created');
  var w=tc.loc&&WXN?tcWindowFor(nm.date.value,nm.t0.value,nm.t1.value,tc.conds):null;
  var v=w&&!w.err&&!w.past&&!w.over?wxVerdict(w,tc):null;
  if(v&&v.lvl!=='wait'){L.push(tcSnapshot(w,v,tc,tc.loc));if(w.beyond)L.push('','*The forecast did not reach this date yet. Record a go/no-go briefing closer to the day.*');}
  else L.push('*Not checked when the card was created. Use Record go/no-go briefing in Flight Operations Home on the day.*');
  L.push('','### Preflight checklist');
  var items=nm.ckEls.map(function(c){return (c.checked?'- [x] ':'- [ ] ')+mdClean(c.value);});
  L.push.apply(L,items.length?items:['*No checklist items.*']);
  return L.join('\n');
}
function tcChecklist(items){
  nm.ckBox.textContent='';
  nm.ckEls=items.map(function(label,i){
    var id='tc-ck'+i,cb=h('input',{type:'checkbox',id:id,value:label});
    nm.ckBox.appendChild(h('label',{class:'opt tcck',for:id},cb,h('span',{class:'ob',text:label})));
    return cb;
  });
}
function tcAddItem(){
  var t=mdClean(nm.ckNew.value).replace(/\s+/g,' ').slice(0,140);if(!t)return;
  var items=nm.ckEls.map(function(c){return c.value;}),was=nm.ckEls.map(function(c){return c.checked;});
  if(items.indexOf(t)<0){items.push(t);was.push(false);tcChecklist(items);nm.ckEls.forEach(function(c,i){c.checked=was[i];});}
  nm.ckNew.value='';nm.ckNew.focus();
}
function tcReqs(){
  var sel=nm.req;if(!sel)return;
  var cur=sel.value;sel.textContent='';
  sel.appendChild(h('option',{value:'',text:rqLoaded?'None':'Loading requests…'}));
  var list=reqAll.filter(function(r){return statusOf(r)!=='declined';}).slice().sort(function(a,b){return String(b.date||'').localeCompare(String(a.date||''));});
  list.forEach(function(r){sel.appendChild(h('option',{value:r.id,text:(r.date?fmt(fromKey(r.date),{month:'short',day:'numeric'}):'No date')+' · '+r.type+' · '+r.site+' · '+r.name+(statusOf(r)==='accepted'?' (accepted)':'')}));});
  sel.value=cur;nm.reqRow.hidden=!opsIn;
}
function tcUseReq(){
  var r=reqAll.filter(function(x){return x.id===nm.req.value;})[0]||null;nm.reqSel=r;if(!r){nm.upd();return;}
  if(r.date)nm.date.value=r.date;
  var tmap={'Validation':'Validation','Development (DEV)':'DEV','Demo':'Demo'};
  if(tmap[r.type]){nm.type.value=tmap[r.type];nm.kind.value='';}else{nm.type.value='Other';nm.kind.value=String(r.type||'').replace(/[()]/g,' ').trim().slice(0,40);}
  if(r.site&&!/^other or not sure$/i.test(r.site))nm.site.value=r.site;
  if(!nm.notes.value.trim())nm.notes.value='Requested by '+r.name+(r.aircraft?' · '+plural(r.aircraft,'aircraft').replace('aircrafts','aircraft'):'')+(r.notes?'\n'+r.notes:'');
  nm.upd();
}

/* open the Weather & Airspace page at a mission's place and day */
function openWeatherFor(loc,dateKey){
  if(sheet.open)closeSheet();
  var same=tcSameLoc(wx.loc,loc);
  wx.loc={name:loc.name,detail:loc.detail||'',lat:+loc.lat,lon:+loc.lon};wx.cands=null;wx.msg='';wx.sel=0;
  wx.when=dateKey&&dateKey!==wkey(new Date())?dateKey:'now';
  if(!same){wx.conds=null;wx.air=null;wx.cErr='';wx.aErr='';wx.stamp=0;}
  wxRemember(wx.loc);showPage('weather');window.scrollTo(0,0);
}
/* the up-to-date outlook shown on a mission page that has a test card */
var mwx={};
function missionWx(force){
  if(!md2||!md2.wx)return;
  var box=md2.wx,m=mdoc.m,pz=mdoc.state==='ready'?tcParse(mdoc.content):null;
  box.textContent='';
  if(!m||!pz||!WXN){box.hidden=true;return;}
  var dk=wkey(m.date);box.hidden=false;
  var key=pz.loc.lat+','+pz.loc.lon,c=mwx[key];
  var jump=h('button',{type:'button',class:'primary',style:'background:var(--card2);color:var(--ink)',text:'View weather for the day'});
  jump.addEventListener('click',function(){openWeatherFor(pz.loc,dk);});
  if(force||!c||(!c.busy&&Date.now()-c.at>600000)){
    c=mwx[key]={busy:true,at:0,X:{conds:null,air:null,cErr:'',aErr:'',sel:0}};
    var X=c.X,done=function(){if(--c.wait===0){c.busy=false;c.at=Date.now();if(mdoc.m===m)missionWx();}};c.wait=2;
    WXN.wxConditions(pz.loc.lat,pz.loc.lon).then(function(r){X.conds=r;done();},function(e){X.cErr=wxErrText(e);done();});
    WXN.wxAirspace(pz.loc.lat,pz.loc.lon,'').then(function(r){X.air=r;done();},function(e){X.aErr=wxErrText(e);done();});
  }
  var w=tcWindowFor(dk,pz.t0,pz.t1,c.X.conds);
  box.appendChild(h('h2',{text:'Weather outlook · '+pz.loc.name}));
  if(w.err||w.past||w.over)box.appendChild(wxNote(w.err||(w.past?'This mission day has passed. The Weather page shows conditions now.':'The flight window has ended for today. The Weather page shows conditions now.')));
  else{
    box.appendChild(wxBanner(w,wxVerdict(w,c.X)));
    if(w.beyond)box.appendChild(wxNote('The forecast reaches about 7 days ahead, so wind and rain for this day are not in yet. It fills in here on its own as the day gets closer.'));
    var again=h('button',{type:'button',class:'linkbtn',text:'Refresh'});again.addEventListener('click',function(){missionWx(true);});
    box.appendChild(h('div',{class:'row'},h('div',{class:'grow s mut',text:c.busy?'Reading the latest forecast, airport reports and TFRs…':'Live, updated '+new Date(c.at).toLocaleTimeString([],{hour:'numeric',minute:'2-digit'})+'. Not saved to Linear until you record a briefing.'}),again));
  }
  box.appendChild(h('div',{style:'height:10px'}));box.appendChild(jump);
}

/* on the mission page: read the place and window back and record a fresh go/no-go */
function tcParse(text){
  var t=String(text||''),w=/\*\*Flight window:\*\*\s*(\d{2}:\d{2}) to (\d{2}:\d{2})/.exec(t),l=/\*\*Weather location:\*\*\s*(.+?) · (-?\d+(?:\.\d+)?), (-?\d+(?:\.\d+)?)/.exec(t);
  if(!w||!l)return null;
  return {t0:w[1],t1:w[2],loc:{name:l[1].trim(),lat:+l[2],lon:+l[3]}};
}
async function recordBriefing(){
  var m=mdoc.m,pz=tcParse(mdoc.content);
  if(!m||!pz||!WXN||!canWrite||!mcpNs||md2.busy)return;
  md2.busy=true;renderMdoc();md2.st.textContent='Checking conditions…';md2.st.className='s mut';
  var X={conds:null,air:null,cErr:'',aErr:'',sel:0};
  await Promise.all([
    WXN.wxConditions(pz.loc.lat,pz.loc.lon).then(function(r){X.conds=r;},function(e){X.cErr=wxErrText(e);}),
    WXN.wxAirspace(pz.loc.lat,pz.loc.lon,'').then(function(r){X.air=r;},function(e){X.aErr=wxErrText(e);})
  ]);
  var w=tcWindowFor(wkey(m.date),pz.t0,pz.t1,X.conds);
  if(w.err||w.past||w.over){md2.busy=false;md2.st.textContent=w.err||(w.past?'This mission date has passed.':'The flight window has ended for today.');md2.st.className='s bad';renderMdoc();return;}
  var v=wxVerdict(w,X);
  var stamp=new Date().toLocaleString('en-US',{month:'short',day:'numeric',hour:'numeric',minute:'2-digit'});
  try{
    md2.st.textContent='Saving to Linear…';
    await mcpNs.callTool(SERVER,'save_document',{id:mdoc.id,patch:[{op:'append',text:'\n\n### Go/no-go briefing · '+stamp+'\n'+tcSnapshot(w,v,X,pz.loc)+(w.beyond?'\n\n_The forecast does not reach this date yet.*':'')}]});
    mwx[pz.loc.lat+','+pz.loc.lon]={busy:false,at:Date.now(),X:X};
    md2.busy=false;md2.st.textContent='Recorded: '+(TC_LVL[v.lvl]||'checked')+'. Saved to the mission page in Linear.';md2.st.className='s '+(v.lvl==='go'?'ok':v.lvl==='stop'?'bad':'mut');
    await loadMdoc();
  }catch(e){md2.busy=false;md2.st.textContent='Could not save the briefing. Nothing was changed.';md2.st.className='s bad';renderMdoc();}
}

/* new mission form, which is the test card */
var newMEl=null,nm={};
function frow(label,ctrl,id){return h('div',{class:'frow'},id?h('label',{for:id,text:label}):h('div',{class:'fl',text:label}),ctrl)}
/* the standard packout, as West listed it: no drone types and no quantities, so every mission starts from the same short list */
var STD_PACK=['TX (Bravo + Alpha + Borris)','Batteries','Mavic equipment','Balloon equipment','Spare props','Toolkit','Spare hardware'];
var PACK_EXTRAS=[['Enemy drone','Enemy drone'],['Enemy Pocket TX','Enemy Pocket TX'],['2200mAh (red air) batteries','2200mAh (red air) batteries'],['1700mAh 6S batteries','1700mAh 6S batteries']];
var FILE_OPTS=[{label:'Pre-flight SOP',name:'Askari_PreFlight_SOP.pdf',url:'https://uploads.linear.app/75fa4163-9e8b-4c9d-bba9-bc60e6e6f790/8a63dc0d-7450-4580-aba8-f9324c28f02b/f71ac4aa-7288-4d76-ab79-76e3c456d3e0'}];
var OBJ_OPTS=['Balloon validations','Virtual targets','Red air shootdown','Controls validation','Radio / mag calibration'];
function packKey(x){return String(x||'').toLowerCase().replace(/^\s*\(\d+\)\s*[-\u2013]?\s*/,'').replace(/[^a-z0-9]+/g,' ').trim()}
function addPackLines(items){
  var have={};nm.pack.value.split('\n').forEach(function(l){var k=packKey(l);if(k)have[k]=1});
  var add=items.filter(function(x){return !have[packKey(x)]});
  if(add.length){var cur=nm.pack.value.replace(/\s+$/,'');nm.pack.value=(cur?cur+'\n':'')+add.join('\n');}
  fitPack();return add.length;
}
function fitPack(){nm.pack.style.height='auto';nm.pack.style.height=Math.min(380,Math.max(96,nm.pack.scrollHeight+2))+'px'}
function buildNewMission(){
  nm.date=h('input',{type:'date',class:'fin',id:'nm-date'});
  nm.type=h('select',{class:'fin',id:'nm-type','aria-label':'Mission type'});
  [['Validation','Validation'],['DEV','Development (DEV)'],['Demo','Demo'],['Other','Other…']].forEach(function(o){nm.type.appendChild(h('option',{value:o[0],text:o[1]}))});
  nm.kind=h('input',{type:'text',class:'fin',id:'nm-kind',maxlength:'40',placeholder:'Type, for example Regression','aria-label':'Mission type name'});nm.kind.hidden=true;
  nm.name=h('input',{type:'text',class:'fin',id:'nm-name',maxlength:'80',placeholder:'Optional, for example Software push'});
  nm.site=h('input',{type:'text',class:'fin',id:'nm-site',maxlength:'120',placeholder:'Where is it?'});
  nm.obj=h('textarea',{class:'fta',id:'nm-obj',maxlength:'3000',placeholder:'Add details if you like, one per line'});
  nm.opts=h('div',{class:'opts',role:'group','aria-label':'Objectives'});
  nm.optEls=OBJ_OPTS.map(function(label,i){
    var id='nm-ob'+i,cb=h('input',{type:'checkbox',id:id,value:label});
    nm.opts.appendChild(h('label',{class:'opt',for:id},cb,h('span',{class:'ob',text:label})));
    return cb;
  });
  nm.objText=function(){var a=nm.optEls.filter(function(c){return c.checked}).map(function(c){return c.value}),x=nm.obj.value.trim();return a.join('\n')+(x?(a.length?'\n':'')+x:'')};
  nm.pack=h('textarea',{class:'fta',id:'nm-pack',maxlength:'3000',placeholder:'One per line. Tap Standard packout to fill in the usual list.'});
  nm.pack.addEventListener('input',fitPack);
  nm.packMsg=h('div',{class:'s mut pmsg','aria-live':'polite'});
  nm.stdBtn=h('button',{type:'button',class:'sbtn'},h('span',{'aria-hidden':'true',text:'\uD83C\uDF92'}),h('span',{text:'Standard packout'}));
  nm.clrBtn=h('button',{type:'button',class:'lbtn',text:'Clear list'});
  nm.stdBtn.addEventListener('click',function(){var n=addPackLines(STD_PACK);nm.packMsg.textContent=n?'Added '+n+' standard item'+(n===1?'':'s')+'. Change any quantity in the list below.':'The standard packout is already on the list.'});
  nm.clrBtn.addEventListener('click',function(){nm.pack.value='';fitPack();nm.packMsg.textContent='';nm.pack.focus()});
  nm.files=h('div',{class:'opts',role:'group','aria-label':'Files to attach'});
  nm.fileEls=FILE_OPTS.map(function(f,i){var id='nm-fl'+i,cb=h('input',{type:'checkbox',id:id,value:f.name});nm.files.appendChild(h('label',{class:'opt',for:id},cb,h('span',{class:'ob',text:f.label})));return cb});
  nm.fileList=function(){return FILE_OPTS.filter(function(f,i){return nm.fileEls[i].checked})};
  nm.chips=h('div',{class:'pchips'});
  PACK_EXTRAS.forEach(function(x){var b=h('button',{type:'button',class:'pchip',text:'+ '+x[0]});b.addEventListener('click',function(){var n=addPackLines([x[1]]);nm.packMsg.textContent=n?'Added '+x[0]+'.':x[0]+' is already on the list.'});nm.chips.appendChild(b)});
  nm.notes=h('textarea',{class:'fta',id:'nm-notes',maxlength:'3000',placeholder:'Anything to remember'});
  nm.prev=h('div',{class:'s mut',style:'padding:0 16px'});
  nm.btn=h('button',{type:'button',class:'primary',text:'Create test card'});
  nm.req=h('select',{class:'fin',id:'nm-req'});nm.req.addEventListener('change',tcUseReq);
  nm.reqRow=h('div',null,h('div',{class:'group'},frow('Start from a flight request (optional)',nm.req,'nm-req')),h('div',{style:'height:14px'}));
  nm.t0=h('input',{type:'time',class:'fin',id:'nm-t0',step:'900'});nm.t1=h('input',{type:'time',class:'fin',id:'nm-t1',step:'900'});
  nm.air=h('input',{type:'text',class:'fin',id:'nm-air',maxlength:'120',placeholder:'Which aircraft, for example 2x interceptor'});
  nm.att=h('input',{type:'text',class:'fin',id:'nm-att',maxlength:'300',placeholder:'Everyone attending, separated by commas'});
  nm.locBox=h('div',{class:'group'});nm.vbox=h('div',{class:'stack tcv',style:'gap:10px'});
  nm.ckBox=h('div',{class:'opts tcopts',role:'group','aria-label':'Preflight checklist'});nm.ckEls=[];
  nm.ckNew=h('input',{type:'text',class:'fin',id:'nm-cknew',maxlength:'140',placeholder:'Add an item for this card'});
  var ckAdd=h('button',{type:'button',class:'sbtn',text:'Add'});ckAdd.addEventListener('click',tcAddItem);
  nm.ckNew.addEventListener('keydown',function(e){if(e.key==='Enter'){e.preventDefault();tcAddItem();}});
  [nm.t0,nm.t1].forEach(function(e){e.addEventListener('input',function(){nm.upd();});e.addEventListener('change',function(){nm.upd();});});
  function kindVal(){return nm.type.value==='Other'?nm.kind.value.replace(/[()\r\n]/g,' ').replace(/\s+/g,' ').trim():nm.type.value}
  nm.kindVal=kindVal;
  function upd(){
    nm.kind.hidden=nm.type.value!=='Other';
    var winOk=nm.t0.value&&nm.t1.value&&tcMin(nm.t1.value)>tcMin(nm.t0.value);
    var ok=nm.date.value&&kindVal()&&winOk;
    nm.prev.textContent=ok?'Creates the test card and its Mission Notes page "'+missionTitle(nm.date.value,kindVal(),nm.name.value.replace(/\s+/g,' ').trim())+'" in Linear.':!winOk&&nm.date.value&&kindVal()?'The flight window has to end after it starts.':'Pick a date and a type.';
    nm.btn.disabled=!canWrite||!ok||nm.busy;
    tcVerdict();
  }
  [nm.date,nm.type,nm.kind,nm.name].forEach(function(e){e.addEventListener('input',upd);e.addEventListener('change',upd)});
  nm.btn.addEventListener('click',submitNewMission);
  nm.upd=upd;
  newMEl=h('div',{class:'set'},
    nm.reqRow,
    h('div',{class:'group'},frow('Date',nm.date,'nm-date'),h('div',{class:'frow'},h('label',{for:'nm-type',text:'Type'}),nm.type,nm.kind),frow('Name',nm.name,'nm-name'),frow('Site',nm.site,'nm-site')),
    h('div',{style:'height:14px'}),
    h('div',{class:'group'},
      h('div',{class:'frow frow2'},h('div',null,h('label',{for:'nm-t0',text:'Flight window starts'}),nm.t0),h('div',null,h('label',{for:'nm-t1',text:'Ends'}),nm.t1)),
      frow('Aircraft',nm.air,'nm-air'),
      frow('Attendees',nm.att,'nm-att')),
    h('div',{style:'height:18px'}),h('h2',{text:'Go/no-go'}),nm.locBox,h('div',{style:'height:10px'}),nm.vbox,
    h('div',{style:'height:18px'}),h('h2',{text:'Preflight checklist'}),
    h('div',{class:'group'},h('div',{class:'frow'},h('div',{class:'fl',text:'Tick what is done. The ticks are saved on the mission page.'}),nm.ckBox,h('div',{class:'prow',style:'display:flex;gap:8px'},nm.ckNew,ckAdd))),
    h('div',{style:'height:18px'}),h('h2',{text:'Mission'}),
    h('div',{class:'group'},
      h('div',{class:'frow'},h('div',{class:'fl',text:'Objectives \u00b7 tick what applies'}),nm.opts),
      frow('Extra objective notes (optional)',nm.obj,'nm-obj')),
    h('div',{style:'height:14px'}),
    h('div',{class:'group'},
      h('div',{class:'frow'},h('div',{class:'fl',text:'Packing list'}),h('div',{class:'prow'},nm.stdBtn,nm.clrBtn),nm.packMsg,nm.pack,nm.chips),
      h('div',{class:'frow'},h('div',{class:'fl',text:'Files \u00b7 tick to attach'}),nm.files),
      frow('Notes',nm.notes,'nm-notes')),
    h('div',{style:'height:10px'}),nm.prev,h('div',{style:'height:16px'}),nm.btn);
}
function openNewMission(opener){
  if(!newMEl)buildNewMission();
  nm.date.value=wkey(new Date());nm.type.value='Validation';nm.kind.value='';nm.name.value='';nm.site.value='';nm.obj.value='';nm.optEls.forEach(function(c){c.checked=false});nm.pack.value='';nm.packMsg.textContent='';nm.fileEls.forEach(function(c){c.checked=false});fitPack();nm.notes.value='';nm.busy=false;nm.btn.textContent='Create test card';
  nm.t0.value='07:00';nm.t1.value='19:00';nm.air.value='';nm.att.value='';nm.ckNew.value='';nm.reqSel=null;nm.req.value='';
  tcChecklist((cfg.checklist&&cfg.checklist.length?cfg.checklist:DEF.checklist).slice());
  if(!wx.loc)wxLoadSaved();
  tc={loc:wx.loc?{name:wx.loc.name,detail:wx.loc.detail||'',lat:wx.loc.lat,lon:wx.loc.lon}:null,conds:null,air:null,cErr:'',aErr:'',tok:tc.tok+1,sTok:tc.sTok+1,cands:null,searching:false,picking:false,msg:'',at:0};
  tcReqs();if(opsIn&&!rqLoaded)loadRequests().then(tcReqs);
  tcRender();if(tc.loc)tcFetch();
  sheet.mode='newmission';$('sheet-title').textContent='Create test card';$('sh-nav').style.visibility='hidden';
  mount(newMEl);nm.upd();show(opener);
}
async function submitNewMission(){
  if(!canWrite||nm.busy)return;
  if(!mcpNs){showMsg('Linear is not available in this view, so missions cannot be created here.',true);return;}
  var kind=nm.kindVal(),name=nm.name.value.replace(/\s+/g,' ').trim().slice(0,80);
  if(!nm.date.value||!kind)return;
  var title=missionTitle(nm.date.value,kind,name);
  if(data.missions.some(function(m){return norm(m.title)===norm(title)})){toast('A mission with that title already exists.');return;}
  nm.busy=true;nm.btn.disabled=true;nm.btn.textContent='Creating in Linear…';
  try{
    var res=await mcpNs.callTool(SERVER,'save_document',{title:title,parentDocument:data.missionParentId||MP_PARENT_ID,
      content:buildPlan({date:nm.date.value,site:nm.site.value,card:tcCard(),objectives:nm.objText(),packing:nm.pack.value,files:nm.fileList(),notes:nm.notes.value})});
    var p=parsePayload(res);
    if(!p.id)throw new Error('unexpected_response');
    var m=parseMission({id:p.id,title:title,url:p.url,parentDocument:{title:MISSION_PARENT}});
    if(m){data.missions.push(m);}
    closeSheet();toast('Test card created. Its Mission Notes page is in Linear.');renderAll();
    load().then(function(){if(m&&page==='missions'&&!sheet.open)openMission(m.id,$('mp-new'));});
  }catch(e){
    nm.busy=false;nm.btn.textContent='Create test card';nm.upd();
    showMsg('Could not create the mission in Linear. Nothing was saved. Try again.',true);
  }
}

/* mission detail: read the page, add notes */
var md2=null,mdoc={id:null,m:null,content:null,state:'loading'};
function buildMissionView(){
  md2={};
  md2.head=h('div',{class:'group'});
  md2.body=h('div',{class:'group'});
  md2.note=h('textarea',{class:'fta',maxlength:'1500',placeholder:'Add a note to this mission','aria-label':'Add a note to this mission'});
  md2.btn=h('button',{type:'button',class:'primary',text:'Add note to Linear'});
  md2.st=h('div',{class:'s mut',style:'padding:0 16px'});
  md2.btn.addEventListener('click',addMissionNote);
  md2.deb=h('button',{type:'button',class:'primary',style:'background:var(--card2);color:var(--blue)',text:'Debrief this mission'});
  md2.deb.addEventListener('click',function(e){if(mdoc.m)openDebrief(mdoc.m,e.currentTarget);});
  md2.brief=h('button',{type:'button',class:'primary',style:'background:var(--card2);color:var(--ink)',text:'Record go/no-go briefing'});
  md2.brief.addEventListener('click',recordBriefing);
  md2.wx=h('div',{class:'stack tcv',style:'gap:10px'});md2.wx.hidden=true;
  md2.el=h('div',{class:'set'},md2.head,h('div',{style:'height:14px'}),md2.wx,h('div',{style:'height:14px'}),h('h2',{text:'Mission page'}),md2.body,h('div',{'data-opsin':''},h('div',{style:'height:14px'}),h('h2',{text:'Add a note'}),h('div',{class:'group'},h('div',{class:'frow'},md2.note)),h('div',{style:'height:10px'}),md2.st,h('div',{style:'height:10px'}),md2.btn,h('div',{style:'height:10px'}),md2.brief,h('div',{style:'height:10px'}),md2.deb));
}
function appendLinked(el,t){
  var re=/\[([^\]]+)\]\((https:\/\/[^)\s]+)\)/g,i=0,m;
  while((m=re.exec(t))){if(m.index>i)el.appendChild(document.createTextNode(t.slice(i,m.index)));el.appendChild(h('a',{href:m[2],target:'_blank',rel:'noopener',text:m[1]}));i=m.index+m[0].length;}
  if(i<t.length)el.appendChild(document.createTextNode(t.slice(i)));
}
function renderMdoc(){
  if(!md2)return;
  var m=mdoc.m;if(!m)return;
  md2.head.textContent='';
  var u=safeUrl(m.url);
  var r1=h('div',{class:'row'},h('div',{class:'grow'},h('div',{class:'t',text:missionName(m.title)}),h('div',{class:'s',text:m.date.toLocaleDateString(undefined,{weekday:'long',month:'long',day:'numeric',year:'numeric'})})),
    isPlanned(m)?h('span',{class:'tag p',text:'Planned'}):m.val?h('span',{class:'tag v',text:'Validation'}):m.dev?h('span',{class:'tag d',text:'Development'}):null,
    /^##\s*Debrief/m.test(mdoc.content||'')?h('span',{class:'tag v',text:'Debriefed'}):null);
  md2.head.appendChild(r1);
  if(u)md2.head.appendChild(h('div',{class:'row'},h('div',{class:'grow'},h('a',{href:u,target:'_blank',rel:'noopener',text:'Open this page in Linear'}))));
  md2.body.textContent='';
  var box=h('div',{class:'mdoc'});
  if(mdoc.state==='loading')box.appendChild(h('div',{class:'s mut',text:'Loading from Linear…'}));
  else if(mdoc.state==='error')box.appendChild(h('div',{class:'s bad',text:'Could not load this page from Linear.'}));
  else{
    var xb=h('div',{class:'x-md',style:'padding:0'});mdView(xb,mdoc.content,mdoc.id);box.appendChild(xb);
  }
  md2.body.appendChild(box);
  md2.brief.hidden=!(WXN&&mdoc.state==='ready'&&tcParse(mdoc.content));
  missionWx();md2.brief.disabled=!canWrite||!mcpNs||md2.busy;
  md2.deb.hidden=isPlanned(m);md2.note.disabled=!canWrite||!mcpNs;md2.btn.disabled=!canWrite||!mcpNs||mdoc.state!=='ready'||md2.busy;
}
async function loadMdoc(){
  var id=mdoc.id;
  try{
    var res=await mcpNs.callTool(SERVER,'get_document',{id:id},{cache:{refresh:true}});
    if(mdoc.id!==id)return;
    mdoc.content=String(parsePayload(res).content||'');mdoc.state='ready';
  }catch(e){if(mdoc.id!==id)return;mdoc.state='error';}
  renderMdoc();
}
function openMission(id,opener){
  var m=data.missions.filter(function(x){return x.id===id})[0];if(!m)return;
  if(!md2)buildMissionView();
  mdoc={id:id,m:m,content:null,state:mcpNs?'loading':'error'};
  md2.note.value='';md2.st.textContent='';md2.busy=false;
  sheet.mode='mission';$('sheet-title').textContent=m.date.toLocaleDateString(undefined,{month:'short',day:'numeric',year:'numeric'});$('sh-nav').style.visibility='hidden';
  mount(md2.el);renderMdoc();show(opener);
  if(mcpNs)loadMdoc();
}
async function addMissionNote(){
  var text=md2.note.value.replace(/[<>]/g,'').trim().slice(0,1500);
  if(!text||!canWrite||!mcpNs||md2.busy)return;
  md2.busy=true;md2.btn.disabled=true;md2.st.textContent='Saving to Linear…';md2.st.className='s mut';
  var stamp=new Date().toLocaleString('en-US',{month:'short',day:'numeric',hour:'numeric',minute:'2-digit'});
  try{
    await mcpNs.callTool(SERVER,'save_document',{id:mdoc.id,patch:[{op:'append',text:'\n\n**'+stamp+':** '+text}]});
    md2.note.value='';md2.st.textContent='Saved to the mission page in Linear.';md2.st.className='s ok';
    md2.busy=false;await loadMdoc();
  }catch(e){
    md2.busy=false;md2.st.textContent='Could not save the note. Nothing was changed.';md2.st.className='s bad';renderMdoc();
  }
}
$('mp-new').addEventListener('click',function(e){openNewMission(e.currentTarget)});


/* ---------- flight test hub: documents, equipment, debriefs ---------- */
function docByTitle(t){var l=data.docs||[];for(var i=0;i<l.length;i++){if(l[i].title===t)return l[i];}return null;}
function xicon(k){
  var d=h('div',{class:'chk mp'}),s=sv('svg',{viewBox:'0 0 24 24','aria-hidden':'true'});
  var P={policy:'M6 4h10a2 2 0 0 1 2 2v14H8a2 2 0 0 1-2-2zM6 18a2 2 0 0 1 2-2h10',manual:'M7 3h7l4 4v14H7zM14 3v4h4M9 12h6M9 16h6',site:'M12 21s7-6.2 7-11a7 7 0 0 0-14 0c0 4.8 7 11 7 11zM12 12.5a2.5 2.5 0 1 0 0-5 2.5 2.5 0 0 0 0 5z',pack:'M4 8l8-4 8 4v8l-8 4-8-4zM4 8l8 4 8-4M12 12v8',battery:'M5 8h12a1 1 0 0 1 1 1v6a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V9a1 1 0 0 1 1-1zM20 11v2'};
  s.appendChild(sv('path',{d:P[k]||P.manual}));d.appendChild(s);return d;
}

/* a small markdown reader: headings, lists, tick boxes, tables, callouts, collapsible sections, links */
function mdInline(el,t){
  var re=/(\\[\\`*_{}\[\]()#+\-.!|<>~$])|(\*\*([^*]+)\*\*)|(\[([^\]]+)\]\(<?(https:[^)>\s]+)>?\))|(\*([^*\n]+)\*)|(`([^`]+)`)/g,i=0,m;
  t=String(t).replace(/<linear-date date="([^"]+)"\s*\/>/g,'$1').replace(/<\/?linear-highlight[^>]*>/g,'').replace(/<user [^>]*\/>/g,'');
  while((m=re.exec(t))){
    if(m.index>i)el.appendChild(document.createTextNode(t.slice(i,m.index)));
    if(m[1])el.appendChild(document.createTextNode(m[1].charAt(1)));
    else if(m[2])el.appendChild(h('strong',{text:m[3]}));
    else if(m[4]){var u=safeUrl(m[6]);if(u)el.appendChild(h('a',{href:u,target:'_blank',rel:'noopener',text:m[5]}));else el.appendChild(document.createTextNode(m[5]));}
    else if(m[7])el.appendChild(h('em',{text:m[8]}));
    else if(m[9])el.appendChild(h('code',{text:m[10]}));
    i=m.index+m[0].length;
  }
  if(i<t.length)el.appendChild(document.createTextNode(t.slice(i)));
}
function mdKey(key,i){return 'wl-x:'+key+':'+i;}
function mdView(root,text,key){
  root.textContent='';
  var lines=String(text||'').replace(/\r/g,'').replace(/<!--[\s\S]*?-->/g,'').split('\n'),n=Math.min(lines.length,1600),stack=[root],i=0;
  function cur(){return stack[stack.length-1];}
  while(i<n){
    var line=lines[i].replace(/\s+$/,'');
    if(!line.trim()){i++;continue;}
    var m;
    if((m=/^(>>>|\+\+\+)\s*(.*)$/.exec(line))){
      if(!m[2]&&stack.length>1){stack.pop();i++;continue;}
      var det=h('details',{class:'x-tog'}),sm=h('summary'),body=h('div',{class:'x-tbody'});
      mdInline(sm,(m[2]||'Details').replace(/^#+\s*/,'').replace(/\*\*/g,''));det.appendChild(sm);det.appendChild(body);cur().appendChild(det);stack.push(body);i++;continue;
    }
    if((m=/^(#{1,4})\s+(.*)$/.exec(line))){var hd=h('div',{class:'x-h x-h'+m[1].length});mdInline(hd,m[2].replace(/\*\*/g,''));cur().appendChild(hd);i++;continue;}
    if(/^-{3,}$/.test(line.trim())){cur().appendChild(h('div',{class:'x-hr'}));i++;continue;}
    if(line.charAt(0)==='|'){
      var rows=[];
      while(i<n&&lines[i].replace(/\s+$/,'').charAt(0)==='|'){
        var cells=lines[i].replace(/\s+$/,'').split('|');cells=cells.slice(1,cells.length-1).map(function(c){return c.trim();});
        if(!(cells.length&&cells.every(function(c){return /^:?-{2,}:?$/.test(c);})))rows.push(cells);
        i++;
      }
      if(rows.length){
        var tb=h('table'),th=h('thead'),tbd=h('tbody');
        rows.forEach(function(r,ri){
          var tr=h('tr');r.forEach(function(c){var cell=h(ri===0?'th':'td');mdInline(cell,c);tr.appendChild(cell);});
          (ri===0?th:tbd).appendChild(tr);
        });
        tb.appendChild(th);tb.appendChild(tbd);cur().appendChild(h('div',{class:'x-tw'},tb));
      }
      continue;
    }
    if(line.charAt(0)==='>'){
      var q=[];
      while(i<n&&/^>/.test(lines[i])&&!/^>>>/.test(lines[i])){q.push(lines[i].replace(/^>\s?/,'').replace(/\s+$/,''));i++;}
      var cm=/^\[!(NOTE|TIP|IMPORTANT|WARNING|CAUTION)\]$/i.exec((q[0]||'').trim());
      var box=h('div',{class:cm?'x-call '+cm[1].toLowerCase():'x-quote'});
      (cm?q.slice(1):q).forEach(function(l){if(l.trim()){var p=h('div',{class:'x-p'});mdInline(p,l);box.appendChild(p);}});
      cur().appendChild(box);continue;
    }
    if((m=/^(\s*)([-*]|\d+\.)\s+(.*)$/.exec(line))){
      var lvl=Math.min(3,Math.floor(m[1].length/3)),rest=m[3],cb=/^\\?\[( |x|X)\\?\]\s*(.*)$/.exec(rest),li=h('div',{class:'x-li',style:'margin-left:'+(lvl*18)+'px'}),cont=h('div');
      if(cb){
        var k=mdKey(key,i),st0=lsGet(k),on=st0==null?/x/i.test(cb[1]):st0==='1',bx=h('button',{type:'button',class:'x-box',role:'checkbox','aria-checked':on?'true':'false','aria-label':'Tick'});
        (function(bx,k){bx.addEventListener('click',function(){var v=bx.getAttribute('aria-checked')!=='true';bx.setAttribute('aria-checked',v?'true':'false');lsSet(k,v?'1':'0');});})(bx,k);
        mdInline(cont,cb[2]);li.appendChild(bx);li.appendChild(cont);
      }else{li.appendChild(h('span',{class:'m',text:/\d/.test(m[2])?m[2]:'•'}));mdInline(cont,rest);li.appendChild(cont);}
      cur().appendChild(li);i++;continue;
    }
    var pp=h('div',{class:'x-p'});mdInline(pp,line);cur().appendChild(pp);i++;
  }
  if(lines.length>n)root.appendChild(h('div',{class:'x-p s mut',text:'Showing the start of this page. Open it in Linear for everything.'}));
  if(!root.childNodes.length)root.appendChild(h('div',{class:'x-p s mut',text:'This page is empty so far.'}));
}
function mdReset(key,text){String(text||'').split('\n').forEach(function(_,i){lsDel(mdKey(key,i));});}

/* ---- documents library ---- */
var SYS_DENY=/^(Weekly Report|Validation\/Mission Notes|Completed Objectives To-Date|Wargaming Log Data|Flight Ops Progress Tracker|Lithium Battery Tracker|Flight Test Van|Software Push|Slack )/i;
var LIB_CATS=[['policy','Policies','Standing rules for flight operations'],['manual','Manuals & files','Manuals, FAA and compliance documents'],['site','Test sites','Where we can fly'],['pack','Packouts & checklists','What to bring and when']];
var libView='all',docCache={};
function libCat(d){
  var t=String(d.title||''),par=d.parentDocument&&d.parentDocument.title;
  if(par==='Available Test Sites')return 'site';
  if(par||SYS_DENY.test(t))return null;
  if(/available test sites/i.test(t))return 'site';
  if(/polic/i.test(t))return 'policy';
  if(/pack|cold weather|checklist/i.test(t))return 'pack';
  return 'manual';
}
function libDocs(){return (data.docs||[]).map(function(d){return {d:d,c:libCat(d)};}).filter(function(x){return x.c;});}
function splitStatus(t){var m=/^(.*?)\s*\(([^)]*)\)\s*$/.exec(t);return m?{name:m[1],status:m[2]}:{name:t,status:''};}
function statusTag(s){
  if(!s)return null;
  var c=/pending/i.test(s)?'p':/available/i.test(s)&&!/condition/i.test(s)?'v':'d';
  var tx=s.replace(/^Available - /i,'');return h('span',{class:'tag '+c,text:tx.charAt(0).toUpperCase()+tx.slice(1).toLowerCase()});
}
function renderLibrary(){
  if(!$('lib-list'))return;
  var q=norm($('lib-q').value),all=libDocs(),counts={};
  all.forEach(function(x){counts[x.c]=(counts[x.c]||0)+1;});
  $('lib-sub').textContent=data.loaded?plural(all.length,'document')+' from Linear':'Loading…';
  var seg=$('lib-seg');seg.textContent='';
  [['all','All',all.length]].concat(LIB_CATS.map(function(c){return [c[0],c[1],counts[c[0]]||0];})).forEach(function(x){
    var b=h('button',{type:'button','aria-pressed':libView===x[0]?'true':'false',text:x[1]+(data.loaded?' '+x[2]:'')});
    b.addEventListener('click',function(){libView=x[0];renderLibrary();});seg.appendChild(b);
  });
  var box=$('lib-list');box.textContent='';
  if(!data.loaded){box.appendChild(skeletonGroup(4));return;}
  var shown=0;
  LIB_CATS.forEach(function(c){
    if(libView!=='all'&&libView!==c[0])return;
    var items=all.filter(function(x){return x.c===c[0]&&(!q||norm(x.d.title).indexOf(q)>=0);}).sort(function(a,b){return a.d.title.localeCompare(b.d.title);});
    if(!items.length)return;shown+=items.length;
    var g=h('div',{class:'group'});
    items.forEach(function(x){
      var sp=splitStatus(x.d.title),t=h('div',{class:'t'});t.appendChild(document.createTextNode(sp.name));var st=statusTag(sp.status);if(st)t.appendChild(st);
      var b=h('button',{type:'button',class:'logrow'},xicon(c[0]),h('div',{class:'logmain'},t,h('div',{class:'s',text:c[2]})),h('div',{class:'chev','aria-hidden':'true',text:'›'}));
      b.addEventListener('click',function(e){openDoc(x.d,e.currentTarget);});g.appendChild(b);
    });
    box.appendChild(h('div',null,h('h2',{class:'gh'},c[1],h('span',{class:'c',text:items.length})),g));
  });
  if(!shown)box.appendChild(h('div',{class:'group'},h('div',{class:'row'},h('div',{class:'grow s mut',text:q?'Nothing matches that search.':'No documents found in Linear yet.'}))));
}
var dv=null;
function buildDocView(){
  dv={};dv.head=h('div',{class:'group'});dv.body=h('div',{class:'group'});
  dv.el=h('div',{class:'set'},dv.head,h('div',{style:'height:14px'}),dv.body);
}
async function openDoc(d,opener){
  if(!dv)buildDocView();
  var sp=splitStatus(d.title),u=safeUrl(d.url);
  dv.head.textContent='';
  var tt=h('div',{class:'t'});tt.appendChild(document.createTextNode(sp.name));var st=statusTag(sp.status);if(st)tt.appendChild(st);
  dv.head.appendChild(h('div',{class:'row'},h('div',{class:'grow'},tt)));
  if(u)dv.head.appendChild(h('div',{class:'row'},h('div',{class:'grow'},h('a',{href:u,target:'_blank',rel:'noopener',text:'Open this page in Linear'}))));
  dv.id=d.id;dv.body.textContent='';
  var box=h('div',{class:'x-md'});dv.body.appendChild(box);
  sheet.mode='doc';$('sheet-title').textContent='Document';$('sh-nav').style.visibility='hidden';mount(dv.el);show(opener);
  if(docCache[d.id])mdView(box,docCache[d.id],d.id);else box.appendChild(h('div',{class:'s mut',text:'Loading from Linear…'}));
  if(!mcpNs){if(!docCache[d.id])box.textContent='Linear is not available in this view.';return;}
  try{
    var res=await mcpNs.callTool(SERVER,'get_document',{id:d.id},{cache:{refresh:true}});
    var c=String(parsePayload(res).content||'');docCache[d.id]=c;
    if(dv.id===d.id)mdView(box,c,d.id);
  }catch(e){if(dv.id===d.id&&!docCache[d.id]){box.textContent='';box.appendChild(h('div',{class:'s bad',text:'Could not load this page from Linear.'}));}}
}
$('lib-q').addEventListener('input',renderLibrary);
$('lib-back').addEventListener('click',function(){showPage('main');});

/* ---- equipment: the lithium battery fleet and the flight test van ---- */
var BAT_TXT={charged:'⚡ Charged',storage:'📦 Storage',damaged:'⚠️ Damaged'},BAT_LBL={charged:'Charged',storage:'In storage',damaged:'Damaged'};
var eq={content:null,rows:[],totalsRaw:null,state:'idle',tab:'bat',f:'all',size:'all',chain:Promise.resolve()};
function batKey(t){return /damag/i.test(t)?'damaged':/storage/i.test(t)?'storage':'charged';}
function batRow(r){return '| '+[r.id,r.name,r.cap,BAT_TXT[r.status],r.cycles?r.cycles:'',r.notes,r.added].join(' | ')+' |';}
function parseBat(content){
  var rows=[],totals=null;
  String(content||'').split('\n').forEach(function(line){
    var l=line.replace(/\s+$/,'');
    if(/^\*\*Totals:\*\*/.test(l)){totals=l;return;}
    if(l.charAt(0)!=='|')return;
    var c=l.split('|');c=c.slice(1,c.length-1).map(function(x){return x.trim();});
    if(c.length<7||!/^\d+$/.test(c[0]))return;
    rows.push({raw:l,id:+c[0],name:c[1],cap:c[2],status:batKey(c[3]),cycles:parseInt(c[4],10)||0,notes:c[5],added:c[6]});
  });
  return {rows:rows,totals:totals};
}
function batTotals(rows){
  if(!rows.length)return '**Totals:** 0 batteries.';
  var sizes=[],cnt={},st={charged:0,storage:0,damaged:0};
  rows.forEach(function(r){if(!cnt[r.cap]){cnt[r.cap]=0;sizes.push(r.cap);}cnt[r.cap]++;st[r.status]++;});
  var sp=st.storage===0&&st.damaged===0?'All currently '+BAT_TXT.charged+'.':['charged','storage','damaged'].filter(function(k){return st[k];}).map(function(k){return st[k]+' '+BAT_TXT[k];}).join(', ')+'.';
  return '**Totals:** '+rows.length+(rows.length===1?' battery':' batteries')+' — '+sizes.map(function(s){return cnt[s]+' × '+s;}).join(', ')+'. '+sp;
}
async function loadEquipment(force){
  var d=docByTitle('Lithium Battery Tracker');
  if(!mcpNs||!d){eq.state=data.loaded?'missing':'idle';renderEquipment();return;}
  if(eq.state==='loading')return;
  if(eq.state==='ready'&&!force)return;
  eq.state=eq.content?'ready':'loading';eq.id=d.id;renderEquipment();
  try{
    var res=await mcpNs.callTool(SERVER,'get_document',{id:d.id},{cache:{refresh:true}});
    var c=String(parsePayload(res).content||''),p=parseBat(c);
    eq.content=c;eq.rows=p.rows;eq.totalsRaw=p.totals;eq.state='ready';
  }catch(e){eq.state=eq.content?'ready':'error';}
  renderEquipment();renderHubEntry();
}
function eqSave(patch,okText){
  var d=eq.id;
  eq.chain=eq.chain.then(async function(){
    try{await mcpNs.callTool(SERVER,'save_document',{id:d,patch:patch});if(okText)toast(okText);}
    catch(e){showMsg('Could not save that to Linear. The list was refreshed.',true);eq.state='idle';await loadEquipment(true);}
  });
  return eq.chain;
}
function eqAnchor(){
  if(eq.rows.length)return eq.rows[eq.rows.length-1].raw;
  var m=/^\|(?:[ \t]*:?-+:?[ \t]*\|)+[ \t]*$/m.exec(eq.content||'');
  return m?m[0]:null;
}
/* "48", "48, 49", "48-53" or a mix. Returns {names:[...]} or {err:'...'} */
function parseBatNums(text){
  var t=String(text||'').replace(/#/g,'').replace(/\s*[-\u2013]\s*/g,'-').trim();
  if(!t)return {err:'Enter the battery number.'};
  var names=[],seen={};
  var toks=t.split(/[,;\s]+/).filter(Boolean);
  for(var i=0;i<toks.length;i++){
    var m=/^(\d+)-(\d+)$/.exec(toks[i]),a,b,w;
    if(m){a=+m[1];b=+m[2];w=Math.max(4,m[1].length,m[2].length);if(a>b)return {err:'In '+toks[i]+' the first number must be the smaller one.'};if(b-a>=60)return {err:'A range can add up to 60 batteries at a time.'};}
    else if(/^\d+$/.test(toks[i])){a=b=+toks[i];w=Math.max(4,toks[i].length);}
    else return {err:'Use numbers, like 0048, or a range like 48-53.'};
    for(var n=a;n<=b;n++){var nm='#'+('0000000000'+n).slice(-w);if(!seen[nm]){seen[nm]=1;names.push(nm);}}
  }
  if(names.length>60)return {err:'You can add up to 60 batteries at a time.'};
  return {names:names};
}
function eqPatchFor(r,upd){
  var oldRaw=r.raw;
  for(var k in upd)r[k]=upd[k];
  var newRaw=batRow(r),tot=batTotals(eq.rows),ops=[{op:'replace',old_string:oldRaw,new_string:newRaw}];
  r.raw=newRaw;
  if(eq.totalsRaw){ops.push({op:'replace',old_string:eq.totalsRaw,new_string:tot});eq.totalsRaw=tot;}
  return ops;
}
function renderEquipment(){
  if(!$('eq-body'))return;
  var seg=$('eq-seg');seg.textContent='';
  [['bat','Batteries'],['van','Flight test van']].forEach(function(x){
    var b=h('button',{type:'button','aria-pressed':eq.tab===x[0]?'true':'false',text:x[1]});
    b.addEventListener('click',function(){eq.tab=x[0];renderEquipment();});seg.appendChild(b);
  });
  $('eq-add').style.display=eq.tab==='bat'?'':'none';
  var body=$('eq-body');body.textContent='';
  if(eq.tab==='van'){renderVan(body);$('eq-sub').textContent='Layout, systems and checklists';return;}
  var rows=eq.rows;
  if(!data.loaded||eq.state==='loading'||eq.state==='idle'){$('eq-sub').textContent='Loading…';body.appendChild(skeletonGroup(4));return;}
  if(eq.state==='missing'||eq.state==='error'){
    $('eq-sub').textContent='';
    body.appendChild(h('div',{class:'group'},h('div',{class:'row'},h('div',{class:'grow s '+(eq.state==='error'?'bad':'mut'),text:eq.state==='error'?'Could not read the Lithium Battery Tracker from Linear.':'The Lithium Battery Tracker page was not found in Linear.'}))));
    return;
  }
  var st={charged:0,storage:0,damaged:0};rows.forEach(function(r){st[r.status]++;});
  $('eq-sub').textContent=plural(rows.length,'battery').replace('batterys','batteries')+' · '+(st.damaged?st.damaged+' damaged':'none damaged');
  var tiles=h('div',{class:'x-tiles'});
  [['all','Total',rows.length,''],['charged','Charged',st.charged,'var(--green)'],['storage','In storage',st.storage,'var(--blue)'],['damaged','Damaged',st.damaged,'var(--red)']].forEach(function(t){
    var b=h('button',{type:'button',class:'x-tile','aria-pressed':t[0]!=='all'&&eq.f===t[0]?'true':'false',style:t[3]?'--c:'+t[3]:''},h('b',{text:String(t[2])}),h('span',{text:t[1]}));
    b.addEventListener('click',function(){eq.f=eq.f===t[0]?'all':t[0];renderEquipment();});tiles.appendChild(b);
  });
  body.appendChild(tiles);
  var bar=h('div',{class:'x-bar','aria-hidden':'true'});
  [['charged','var(--green)'],['storage','var(--blue)'],['damaged','var(--red)']].forEach(function(k){bar.appendChild(h('i',{style:'width:'+(rows.length?st[k[0]]/rows.length*100:0)+'%;background:'+k[1]}));});
  body.appendChild(bar);
  var sizes=[];rows.forEach(function(r){if(sizes.indexOf(r.cap)<0)sizes.push(r.cap);});
  if(sizes.length>1){
    var sz=h('div',{class:'x-sizes',role:'group','aria-label':'Battery size'});
    ['all'].concat(sizes).forEach(function(s){
      var b=h('button',{type:'button',class:'tagbtn','aria-pressed':eq.size===s?'true':'false',text:s==='all'?'All sizes':s+' ('+rows.filter(function(r){return r.cap===s;}).length+')'});
      b.addEventListener('click',function(){eq.size=s;renderEquipment();});sz.appendChild(b);
    });
    body.appendChild(sz);
  }
  var qi=h('input',{type:'search',class:'search',id:'eq-q',placeholder:'Search batteries','aria-label':'Search batteries'});qi.value=eq.q||'';
  qi.addEventListener('input',function(){eq.q=qi.value;renderBatGrid();});body.appendChild(qi);
  body.appendChild(h('div',{id:'eq-grid'}));
  renderBatGrid();
}
function renderBatGrid(){
  var g=$('eq-grid');if(!g)return;g.textContent='';
  var q=norm(eq.q||''),list=eq.rows.filter(function(r){return (eq.f==='all'||r.status===eq.f)&&(eq.size==='all'||r.cap===eq.size)&&(!q||norm(r.name+' '+r.cap+' '+r.notes+' '+BAT_LBL[r.status]).indexOf(q)>=0);});
  list.sort(function(a,b){return a.name.localeCompare(b.name);});
  if(!list.length){g.appendChild(h('div',{class:'group'},h('div',{class:'row'},h('div',{class:'grow s mut',text:'No batteries match.'}))));return;}
  var grid=h('div',{class:'x-grid'});
  list.forEach(function(r){
    var b=h('button',{type:'button',class:'x-bat','data-s':r.status},h('span',{class:'d','aria-hidden':'true'}),h('div',{class:'n',text:r.name}),h('div',{class:'z',text:r.cap}),h('div',{class:'cy',text:BAT_LBL[r.status]+(r.cycles?' · '+plural(r.cycles,'cycle'):'')}));
    if(r.notes)b.appendChild(h('div',{class:'x-note',text:r.notes.length>34?r.notes.slice(0,33)+'…':r.notes}));
    b.addEventListener('click',function(e){openBat(r,e.currentTarget);});grid.appendChild(b);
  });
  g.appendChild(grid);
}
function statusPicker(cur,onPick){
  var stw=h('div',{class:'group x-st'}),sb={};
  ['charged','storage','damaged'].forEach(function(k){
    var b=h('button',{type:'button','aria-pressed':cur===k?'true':'false',style:'--c:'+(k==='charged'?'var(--green)':k==='storage'?'var(--blue)':'var(--red)'),text:BAT_LBL[k]});
    b.addEventListener('click',function(){onPick(k);for(var j in sb)sb[j].setAttribute('aria-pressed',String(j===k));});sb[k]=b;stw.appendChild(b);
  });
  return stw;
}
function openBat(r,opener){
  var cy=r.cycles,stat=r.status,msg=h('div',{class:'s mut',style:'padding:0 16px'});
  var el=h('div',{class:'set'});
  el.appendChild(h('div',{class:'group'},h('div',{class:'row'},h('div',{class:'grow'},h('div',{class:'t',text:r.name}),h('div',{class:'s',text:r.cap+' · added '+r.added})))));
  if(!opsIn){
    el.appendChild(h('div',{style:'height:14px'}));
    el.appendChild(h('div',{class:'group'},h('div',{class:'row'},h('div',{class:'grow t',text:'Status'}),h('div',{class:'s',text:BAT_LBL[r.status]})),h('div',{class:'row'},h('div',{class:'grow t',text:'Charge cycles'}),h('div',{class:'s',text:String(r.cycles)})),r.notes?h('div',{class:'row'},h('div',{class:'grow s',text:r.notes})):null));
    el.appendChild(h('div',{class:'s mut',style:'padding:12px 16px',text:'Flight ops personnel can update batteries.'}));
  }else{
    el.appendChild(h('div',{style:'height:14px'}));el.appendChild(h('h2',{text:'Status'}));
    el.appendChild(statusPicker(stat,function(k){stat=k;}));
    el.appendChild(h('div',{style:'height:14px'}));el.appendChild(h('h2',{text:'Charge cycles'}));
    var cn=h('b',{text:String(cy)}),mi=h('button',{type:'button','aria-label':'One fewer cycle',text:'−'}),pl=h('button',{type:'button','aria-label':'One more cycle',text:'+'});
    mi.addEventListener('click',function(){cy=Math.max(0,cy-1);cn.textContent=String(cy);});pl.addEventListener('click',function(){cy=Math.min(9999,cy+1);cn.textContent=String(cy);});
    el.appendChild(h('div',{class:'group x-cy'},mi,cn,pl,h('div',{class:'grow',text:'Add one each time it is charged'})));
    el.appendChild(h('div',{style:'height:14px'}));el.appendChild(h('h2',{text:'Notes'}));
    var ta=h('textarea',{class:'fta',maxlength:'160',placeholder:'Anything worth knowing about this battery','aria-label':'Battery notes'});ta.value=r.notes;
    el.appendChild(h('div',{class:'group'},h('div',{class:'frow'},ta)));
    el.appendChild(h('div',{style:'height:14px'}));el.appendChild(msg);
    var sv2=h('button',{type:'button',class:'primary',text:'Save to Linear'});
    sv2.addEventListener('click',function(){
      var nn=ta.value.replace(/[\r\n|<>]+/g,' ').replace(/\s+/g,' ').trim().slice(0,160);
      if(stat===r.status&&cy===r.cycles&&nn===r.notes){closeSheet();return;}
      if(!mcpNs||!canWrite){msg.className='s bad';msg.textContent='Linear is not available in this view.';return;}
      var ops=eqPatchFor(r,{status:stat,cycles:cy,notes:nn});
      closeSheet();renderEquipment();renderHubEntry();eqSave(ops,r.name+' saved to Linear');
    });
    el.appendChild(h('div',{style:'height:10px'}));el.appendChild(sv2);
    var rmb=h('button',{type:'button',class:'dangerbtn',text:'Remove this battery'}),armed=false,rmt=null;
    function disarm(){armed=false;rmb.textContent='Remove this battery';rmb.classList.remove('armed');}
    rmb.addEventListener('click',function(){
      if(!armed){armed=true;rmb.textContent='Tap again to remove '+r.name+' from Linear';rmb.classList.add('armed');clearTimeout(rmt);rmt=setTimeout(disarm,5000);return;}
      clearTimeout(rmt);
      if(!mcpNs||!canWrite){disarm();msg.className='s bad';msg.textContent='Linear is not available in this view.';return;}
      var ix=eq.rows.indexOf(r);if(ix<0){closeSheet();return;}
      var ops=[{op:'replace',old_string:'\n'+r.raw,new_string:''}];
      eq.rows.splice(ix,1);
      var tot=batTotals(eq.rows);if(eq.totalsRaw){ops.push({op:'replace',old_string:eq.totalsRaw,new_string:tot});eq.totalsRaw=tot;}
      closeSheet();renderEquipment();renderHubEntry();eqSave(ops,r.name+' removed from Linear');
    });
    el.appendChild(rmb);
    el.appendChild(h('div',{class:'s mut',style:'padding:10px 16px 0;font-size:13px',text:'Removing deletes its row from the Lithium Battery Tracker page in Linear. To bring it back, add it again.'}));
  }
  sheet.mode='bat';$('sheet-title').textContent='Battery';$('sh-nav').style.visibility='hidden';mount(el);show(opener);
}
function openBatNew(opener){
  var stat='charged',msg=h('div',{class:'s',style:'padding:0 16px'});
  var num=h('input',{type:'text',class:'fld',maxlength:'120',placeholder:'Battery number, or several: 48, 49 or 48-53','aria-label':'Battery number'});
  var cap=h('input',{type:'text',class:'fld',maxlength:'30',placeholder:'Size, for example 1700mAh 6S','aria-label':'Battery size',list:'eq-caps'});
  var dl=h('datalist',{id:'eq-caps'});eq.rows.reduce(function(a,r){if(a.indexOf(r.cap)<0)a.push(r.cap);return a;},[]).forEach(function(c){dl.appendChild(h('option',{value:c}));});
  var ta=h('textarea',{class:'fta',maxlength:'160',placeholder:'Notes (optional)','aria-label':'Notes'});
  var el=h('div',{class:'set'},dl,h('div',{class:'group'},h('div',{class:'row'},h('label',{class:'grow'},num))),h('div',{style:'height:10px'}),h('div',{class:'group'},h('div',{class:'row'},h('label',{class:'grow'},cap))),h('div',{style:'height:14px'}),h('h2',{text:'Status'}));
  el.appendChild(statusPicker(stat,function(k){stat=k;}));
  el.appendChild(h('div',{style:'height:14px'}));el.appendChild(h('div',{class:'group'},h('div',{class:'frow'},ta)));el.appendChild(h('div',{style:'height:14px'}));el.appendChild(msg);
  var go=h('button',{type:'button',class:'primary',text:'Add battery'});
  function relabel(){var p=parseBatNums(num.value);go.textContent=p.names&&p.names.length>1?'Add '+p.names.length+' batteries':'Add battery';}
  num.addEventListener('input',relabel);
  go.addEventListener('click',function(){
    var p=parseBatNums(num.value);
    if(p.err){msg.className='s bad';msg.textContent=p.err;return;}
    var cp=cap.value.replace(/[|<>\r\n]+/g,' ').replace(/\s+/g,' ').trim();
    if(!cp){msg.className='s bad';msg.textContent='Enter the battery size.';return;}
    var dup=p.names.filter(function(nm){return eq.rows.some(function(r){return r.name===nm;});});
    if(dup.length){msg.className='s bad';msg.textContent=dup.length===1?dup[0]+' is already in the list.':'Already in the list: '+dup.slice(0,6).join(', ')+(dup.length>6?' and '+(dup.length-6)+' more':'')+'.';return;}
    var anchor=eqAnchor();
    if(!anchor||!mcpNs||!canWrite){msg.className='s bad';msg.textContent='The battery table is not available right now.';return;}
    var now=new Date(),added=now.getFullYear()+'-'+pad2(now.getMonth()+1)+'-'+pad2(now.getDate());
    var note=ta.value.replace(/[\r\n|<>]+/g,' ').replace(/\s+/g,' ').trim().slice(0,160);
    var nextId=eq.rows.length?Math.max.apply(null,eq.rows.map(function(r){return r.id;}))+1:1,made=[];
    p.names.forEach(function(nm,i){var row={id:nextId+i,name:nm,cap:cp,status:stat,cycles:0,notes:note,added:added};row.raw=batRow(row);made.push(row);});
    var ops=[{op:'insert_after',anchor:anchor,text:'\n'+made.map(function(r){return r.raw;}).join('\n')}];
    made.forEach(function(r){eq.rows.push(r);});
    var tot=batTotals(eq.rows);if(eq.totalsRaw){ops.push({op:'replace',old_string:eq.totalsRaw,new_string:tot});eq.totalsRaw=tot;}
    closeSheet();renderEquipment();renderHubEntry();eqSave(ops,made.length===1?made[0].name+' added to Linear':made.length+' batteries added to Linear');
  });
  el.appendChild(h('div',{style:'height:10px'}));el.appendChild(go);
  sheet.mode='batnew';$('sheet-title').textContent='New battery';$('sh-nav').style.visibility='hidden';mount(el);show(opener);
  setTimeout(function(){num.focus();},60);
}
$('eq-add').addEventListener('click',function(e){openBatNew(e.currentTarget);});
$('eq-back').addEventListener('click',function(){showPage('main');});
var van={state:'idle',content:null};
async function loadVan(){
  var d=docByTitle('Flight Test Van');
  if(!d||!mcpNs){van.state='missing';renderEquipment();return;}
  if(van.state==='loading'||van.state==='ready')return;
  van.state='loading';van.id=d.id;van.url=d.url;renderEquipment();
  try{var res=await mcpNs.callTool(SERVER,'get_document',{id:d.id},{cache:{refresh:true}});van.content=String(parsePayload(res).content||'');van.state='ready';}
  catch(e){van.state='error';}
  renderEquipment();
}
function renderVan(body){
  if(van.state==='idle'){loadVan();}
  if(van.state==='idle'||van.state==='loading'){body.appendChild(skeletonGroup(3));return;}
  if(van.state==='missing'||van.state==='error'){body.appendChild(h('div',{class:'group'},h('div',{class:'row'},h('div',{class:'grow s '+(van.state==='error'?'bad':'mut'),text:van.state==='error'?'Could not read the Flight Test Van page from Linear.':'The Flight Test Van page was not found in Linear.'}))));return;}
  var u=safeUrl(van.url),rs=h('button',{type:'button',class:'linkbtn',text:'Reset ticks'});
  rs.addEventListener('click',function(){mdReset('van',van.content);renderEquipment();toast('Checklist ticks cleared on this device');});
  body.appendChild(h('div',{class:'group'},h('div',{class:'x-link'},u?h('a',{href:u,target:'_blank',rel:'noopener',text:'Open this page in Linear'}):h('span'),rs)));
  var box=h('div',{class:'x-md group'});mdView(box,van.content,'van');body.appendChild(box);
}

/* ---- menu counts ---- */
function renderHubEntry(){
  var l=$('lib-count'),e=$('eq-count'),es=$('eq-sub-m');
  if(l)l.textContent=data.loaded&&libDocs().length?String(libDocs().length):'';
  if(e)e.textContent=eq.state==='ready'&&eq.rows.length?String(eq.rows.length):'';
  if(es){var dm=eq.rows.filter(function(r){return r.status==='damaged';}).length;es.textContent=eq.state==='ready'&&dm?dm+(dm===1?' battery damaged':' batteries damaged'):'Batteries and the flight test van';}
}

/* ---- mission debrief ---- */
function addObjectiveAt(t,v){
  var d=fromKey(v),now=new Date();
  if(d>now){v=wkey(now);d=fromKey(v);}
  var key=wkey(weekStart(d)),wk=getWeek(key);
  if(wk.objectives.indexOf(t)<0){if(wk.objectives.length>=200)return false;wk.objectives.push(t);saveWeek(key,wk);}
  queueSync(key,t,v);return true;
}
function openDebrief(m,opener){
  var out='Success',msg=h('div',{class:'s',style:'padding:0 16px'});
  function ta(ph,lbl,max){return h('textarea',{class:'fta',maxlength:String(max||800),placeholder:ph,'aria-label':lbl});}
  var tested=ta('What did we fly or test?','What was tested'),res=ta('Results and numbers','Results'),prob=ta('Problems, surprises, things to fix','Problems and follow-ups'),objs=ta('One objective per line. Each one is added to Completed Objectives.','Objectives met',1200);
  var packs=h('input',{type:'number',class:'fld',min:'0',max:'200',placeholder:'Packs used (optional)','aria-label':'Packs used'});
  var seg=h('div',{class:'seg rqseg',role:'group','aria-label':'How did it go'}),sb={};
  ['Success','Partial','Problems'].forEach(function(k){
    var b=h('button',{type:'button','aria-pressed':out===k?'true':'false',text:k});
    b.addEventListener('click',function(){out=k;for(var j in sb)sb[j].setAttribute('aria-pressed',String(j===k));});sb[k]=b;seg.appendChild(b);
  });
  var el=h('div',{class:'set'},h('div',{class:'group'},h('div',{class:'row'},h('div',{class:'grow'},h('div',{class:'t',text:missionName(m.title)}),h('div',{class:'s',text:m.date.toLocaleDateString(undefined,{weekday:'long',month:'long',day:'numeric',year:'numeric'})})))),h('div',{style:'height:14px'}),h('h2',{text:'How did it go'}),seg);
  [['What we tested',tested],['Results',res],['Problems and follow-ups',prob]].forEach(function(x){
    el.appendChild(h('div',{style:'height:14px'}));el.appendChild(h('h2',{text:x[0]}));el.appendChild(h('div',{class:'group'},h('div',{class:'frow'},x[1])));
  });
  el.appendChild(h('div',{style:'height:14px'}));el.appendChild(h('div',{class:'group'},h('div',{class:'row'},h('label',{class:'grow'},packs))));
  el.appendChild(h('div',{style:'height:14px'}));el.appendChild(h('h2',{text:'Objectives met'}));el.appendChild(h('div',{class:'group'},h('div',{class:'frow'},objs)));
  el.appendChild(h('div',{style:'height:14px'}));el.appendChild(msg);
  var go=h('button',{type:'button',class:'primary',text:'Save debrief to Linear'});
  go.addEventListener('click',async function(){
    var cl=function(s){return s.value.replace(/[<>]/g,'').trim();},t1=cl(tested),r1=cl(res),p1=cl(prob);
    var ol=objs.value.split('\n').map(function(s){return s.replace(/^[-*•\s]+/,'').replace(/[<>]/g,'').replace(/\s+/g,' ').trim().slice(0,200);}).filter(Boolean).slice(0,10);
    if(!t1&&!r1&&!p1&&!ol.length){msg.className='s bad';msg.textContent='Write something first.';return;}
    if(!mcpNs||!canWrite){msg.className='s bad';msg.textContent='Linear is not available in this view.';return;}
    go.disabled=true;msg.className='s mut';msg.textContent='Saving to Linear…';
    var stamp=new Date().toLocaleString('en-US',{month:'short',day:'numeric',hour:'numeric',minute:'2-digit'});
    var md='\n\n## Debrief · '+stamp+'\n**Outcome:** '+out;
    if(t1)md+='\n\n**What we tested:** '+t1.replace(/\n+/g,' ');
    if(r1)md+='\n\n**Results:** '+r1.replace(/\n+/g,' ');
    if(p1)md+='\n\n**Problems and follow-ups:** '+p1.replace(/\n+/g,' ');
    if(packs.value&&+packs.value>0)md+='\n\n**Packs used:** '+Math.floor(+packs.value);
    if(ol.length)md+='\n\n**Objectives met:**\n'+ol.map(function(s){return '- '+s;}).join('\n');
    try{
      await mcpNs.callTool(SERVER,'save_document',{id:m.id,patch:[{op:'append',text:md}]});
      var ds=wkey(m.date);ol.forEach(function(s){addObjectiveAt(s,ds);});
      closeSheet();toast('Debrief saved'+(ol.length?' · '+plural(ol.length,'objective')+' added':''));
      setTimeout(function(){openMission(m.id);},250);
    }catch(e){go.disabled=false;msg.className='s bad';msg.textContent='Could not save the debrief. Nothing was changed.';}
  });
  el.appendChild(h('div',{style:'height:10px'}));el.appendChild(go);
  sheet.mode='debrief';$('sheet-title').textContent='Debrief';$('sh-nav').style.visibility='hidden';mount(el);show(opener);
}

/* ---------- completed objectives page ---------- */
var page='main';
function allObjectives(){
  var map={},list=[];
  data.issues.forEach(function(i){
    if(i.statusType!=='completed')return;
    var n=norm(i.title);if(map[n])return;
    var d=doneDate(i);
    var o={title:i.title,id:iid(i),url:i.url,date:d,week:d?weekStart(d):null};
    map[n]=o;list.push(o);
  });
  Object.keys(weeks).forEach(function(k){
    getWeek(k).objectives.forEach(function(t){
      var s=stripId(t),title=s?s.title:t,n=norm(title);
      if(map[n])return;
      var info=syncInfo(k,t)||{};
      var o={title:title,id:s?s.id:info.id||null,url:info.url||null,date:null,week:fromKey(k)};
      map[n]=o;list.push(o);
    });
  });
  return list;
}
var PAGE_ORDER=['main','missions','weather','equipment','library','done','requests','feedback'];
var REDUCED=!!(window.matchMedia&&window.matchMedia('(prefers-reduced-motion: reduce)').matches);
var lastGhost=null;
function makeGhost(prev){
  if(lastGhost){lastGhost.remove();lastGhost=null;}
  var a=$('page-'+prev);if(REDUCED||!a||a.hidden)return null;
  var r=a.getBoundingClientRect();if(r.height<2||r.width<2)return null;
  var g=a.cloneNode(true);
  g.removeAttribute('id');[].forEach.call(g.querySelectorAll('[id]'),function(e){e.removeAttribute('id')});
  g.removeAttribute('hidden');g.className='stack pageghost';g.setAttribute('aria-hidden','true');g.setAttribute('inert','');
  g.style.left=r.left+'px';g.style.top=r.top+'px';g.style.width=r.width+'px';
  document.body.appendChild(g);lastGhost=g;return g;
}
function runSlide(g,from,to){
  var b=$('page-'+to),dir=PAGE_ORDER.indexOf(to)-PAGE_ORDER.indexOf(from);
  var dist=Math.min(Math.round(window.innerWidth*0.2),140),d=(dir>0?1:-1)*dist;
  if(b&&b.animate)b.animate([{transform:'translateX('+d+'px)',opacity:0},{transform:'translateX(0)',opacity:1}],{duration:340,easing:'cubic-bezier(.2,.8,.2,1)'});
  if(g.animate){
    var an=g.animate([{transform:'translateX(0)',opacity:1},{transform:'translateX('+(-d)+'px)',opacity:0}],{duration:260,easing:'cubic-bezier(.4,0,1,1)',fill:'forwards'});
    an.onfinish=function(){g.remove();if(lastGhost===g)lastGhost=null;};
  }else{g.remove();lastGhost=null;}
}
function showPage(p){
  if((p==='requests'||p==='feedback')&&!opsIn)p='main';
  var prev=page,ghost=(p!==prev&&PAGE_ORDER.indexOf(p)>=0&&PAGE_ORDER.indexOf(prev)>=0)?makeGhost(prev):null;
  page=p;$('page-main').hidden=p!=='main';$('page-done').hidden=p!=='done';$('page-missions').hidden=p!=='missions';
  $('page-requests').hidden=p!=='requests';$('page-feedback').hidden=p!=='feedback';$('page-equipment').hidden=p!=='equipment';$('page-library').hidden=p!=='library';$('page-weather').hidden=p!=='weather';
  if(p==='requests')renderRequests();
  if(p==='feedback')renderFeedback();
  if(p==='done')renderDone();
  if(p==='missions')renderMissions();
  if(p==='equipment'){renderEquipment();loadEquipment(false);}
  if(p==='library')renderLibrary();
  if(p==='weather')openWeather();
  closeNavMenu();syncNav();
  window.scrollTo(0,0);
  if(ghost)runSlide(ghost,prev,p);
}
function syncNav(){
  document.querySelectorAll('[data-nav]').forEach(function(b){
    if(b.getAttribute('data-nav')===page)b.setAttribute('aria-current','page');else b.removeAttribute('aria-current');
  });
  var lbl=document.getElementById('nav-label');if(lbl)lbl.textContent=NAV_NAMES[page]||'Menu';
}
/* the menu: a standard dropdown. The button names the page you are on; the panel lists every page. */
var NAV_NAMES={main:'Weekly log',missions:'Mission Notes',weather:'Weather & Airspace',equipment:'Equipment',library:'Library',done:'Completed objectives',requests:'Flight requests',feedback:'Feedback board'};
try{var logoVar=getComputedStyle($('splash')).getPropertyValue('--logo');if(logoVar)document.documentElement.style.setProperty('--logo',logoVar.trim());}catch(e){}
function navItems(){return [].slice.call($('navmenu').querySelectorAll('.logrow')).filter(function(r){return r.offsetParent!==null;});}
function openNavMenu(focusFirst){
  var m=$('navmenu'),btn=$('nav-menu');
  m.hidden=false;btn.setAttribute('aria-expanded','true');btn.classList.add('open');
  if(!noMotion()&&m.animate)m.animate([{opacity:0,transform:'translateY(-4px) scale(.98)'},{opacity:1,transform:'none'}],{duration:140,easing:'cubic-bezier(.2,.8,.2,1)'});
  if(focusFirst){var it=navItems(),cur=it.filter(function(r){return r.getAttribute('aria-current')==='page';})[0];(cur||it[0]||btn).focus();}
}
function closeNavMenu(){
  var m=$('navmenu');if(!m||m.hidden)return;
  var btn=$('nav-menu');m.hidden=true;btn.setAttribute('aria-expanded','false');btn.classList.remove('open');
}
$('nav-menu').addEventListener('click',function(){if($('navmenu').hidden)openNavMenu(false);else closeNavMenu();});
$('nav-menu').addEventListener('keydown',function(e){if(e.key==='ArrowDown'||e.key==='ArrowUp'){e.preventDefault();openNavMenu(true);}});
$('navmenu').addEventListener('keydown',function(e){
  var it=navItems();if(!it.length)return;var i=it.indexOf(document.activeElement);
  if(e.key==='ArrowDown'){e.preventDefault();it[(i+1)%it.length].focus();}
  else if(e.key==='ArrowUp'){e.preventDefault();it[(i-1+it.length)%it.length].focus();}
  else if(e.key==='Home'){e.preventDefault();it[0].focus();}
  else if(e.key==='End'){e.preventDefault();it[it.length-1].focus();}
  else if(e.key==='Tab'){closeNavMenu();}
});
document.querySelectorAll('[data-nav]').forEach(function(b){b.addEventListener('click',function(){showPage(b.getAttribute('data-nav'));});});
document.addEventListener('keydown',function(e){if(e.key==='Escape'&&!$('navmenu').hidden){closeNavMenu();$('nav-menu').focus();}});
document.addEventListener('click',function(e){if($('navmenu').hidden)return;if(!e.target.closest('#navmenu,#nav-menu'))closeNavMenu();});
/* long lists fold: the first rows show, "View all" drops the rest down in a short animation */
var cxState={};
function cxChev(){var s=sv('svg',{viewBox:'0 0 24 24','aria-hidden':'true'});s.appendChild(sv('path',{d:'M6 9l6 6 6-6'}));return s;}
function cxWire(box,btn,key,label){
  var busy=false;
  function paint(open){btn.setAttribute('aria-expanded',String(open));btn.firstChild.textContent=label(open);}
  btn.addEventListener('click',function(){
    if(busy)return;
    var open=box.hidden;cxState[key]=open;paint(open);
    if(noMotion()||!box.animate){box.hidden=!open;return;}
    busy=true;
    if(open){
      box.hidden=false;
      var hh=box.scrollHeight,kids=box.children;
      var a=box.animate([{height:'0px',opacity:0},{height:hh+'px',opacity:1}],{duration:300,easing:'cubic-bezier(.2,.8,.2,1)'});
      for(var i=0;i<kids.length&&i<10;i++)kids[i].animate([{opacity:0,transform:'translateY(-10px)'},{opacity:1,transform:'none'}],{duration:260,delay:i*22,easing:'cubic-bezier(.2,.8,.2,1)',fill:'backwards'});
      a.onfinish=a.oncancel=function(){busy=false;};
    }else{
      var a2=box.animate([{height:box.offsetHeight+'px',opacity:1},{height:'0px',opacity:0}],{duration:200,easing:'ease-in',fill:'forwards'});
      a2.onfinish=function(){box.hidden=true;a2.cancel();busy=false;};
      a2.oncancel=function(){busy=false;};
    }
  });
  paint(!box.hidden);
}
// Shows the first `keep` rows, then a View all button that drops the rest. A lone extra row is not worth hiding.
function foldRows(parent,els,keep,key,forceOpen){
  if(!cxState)cxState={};
  if(forceOpen||els.length<keep+2){els.forEach(function(e){parent.appendChild(e);});return;}
  els.slice(0,keep).forEach(function(e){parent.appendChild(e);});
  var box=h('div',{class:'cxmore'});els.slice(keep).forEach(function(e){box.appendChild(e);});
  box.hidden=!cxState[key];
  var btn=h('button',{type:'button',class:'cxbtn'},h('span'),cxChev());
  parent.appendChild(box);parent.appendChild(btn);
  cxWire(box,btn,key,function(o){return o?'Show less':'View all '+els.length;});
}
function renderDone(){
  if(!data.loaded){var dbx=$('done-list');dbx.textContent='';dbx.appendChild(skeletonGroup(5));return;}
  var all=allObjectives(),q=norm($('done-q').value);
  var scored=all.filter(function(o){return o.week}),wkset={};
  scored.forEach(function(o){wkset[wkey(o.week)]=1;});
  $('st-total').textContent=String(all.length);
  $('st-pts').textContent=String(scored.length*cfg.objPoints);
  $('st-weeks').textContent=String(Object.keys(wkset).length);
  $('done-sub2').textContent=data.at?'From Linear and this log, newest first':(data.loaded?'Linear is not connected, showing this log only':'Loading…');
  var list=all.filter(function(o){return !q||norm(o.title+' '+(o.id||'')).indexOf(q)>=0});
  var box=$('done-list');box.textContent='';
  if(!list.length){box.appendChild(h('div',{class:'group'},h('div',{class:'row'},h('div',{class:'grow s mut',text:all.length?'Nothing matches that search.':'No completed objectives yet.'}))));return;}
  var groups={},blocks=[];
  list.forEach(function(o){var k=o.week?wkey(o.week):'none';(groups[k]=groups[k]||[]).push(o);});
  var keys=Object.keys(groups).sort().reverse();
  var ni=keys.indexOf('none');if(ni>=0){keys.splice(ni,1);keys.push('none');}
  keys.forEach(function(k){
    var items=groups[k].sort(function(a,b){return (b.date?b.date.getTime():0)-(a.date?a.date.getTime():0)||a.title.localeCompare(b.title);});
    var head=h('h2',{class:'gh'},k==='none'?'No date logged':range(fromKey(k)),h('span',{class:'c',text:items.length}));
    var grp=h('div',{class:'group'}),rowsEls=[];
    items.forEach(function(o){
      var main=h('div',{class:'grow'},h('div',{class:'t',text:o.title}));
      main.appendChild(o.id?okLine(o.id,o.url):h('div',{class:'s',text:'Logged here'}));
      var rowEl=h('div',{class:'row'},h('div',{class:'pdot'}),main);
      if(o.week)rowEl.appendChild(h('span',{class:'pts',text:'+'+cfg.objPoints}));
      rowsEls.push(rowEl);
    });
    foldRows(grp,rowsEls,3,'done:'+k,!!q);
    blocks.push(h('div',null,head,grp));
  });
  // the newest weeks show; older ones sit behind one View earlier weeks button
  var SHOW_WEEKS=3;
  if(q||blocks.length<SHOW_WEEKS+2){blocks.forEach(function(b){box.appendChild(b);});}
  else{
    blocks.slice(0,SHOW_WEEKS).forEach(function(b){box.appendChild(b);});
    var older=blocks.slice(SHOW_WEEKS),wbox=h('div',{class:'cxmore cxweeks'});
    older.forEach(function(b){wbox.appendChild(b);});
    wbox.hidden=!cxState['done:older'];
    var wbtn=h('button',{type:'button',class:'cxbtn cxsolo'},h('span'),cxChev());
    box.appendChild(wbox);box.appendChild(wbtn);
    cxWire(wbox,wbtn,'done:older',function(o){return o?'Hide earlier weeks':'View '+older.length+' earlier week'+(older.length===1?'':'s');});
  }
}
function renderDoneEntry(){
  var all=allObjectives();
  $('done-count').textContent=String(all.length);
}
$('mp-back').addEventListener('click',function(){showPage('main')});
$('done-back').addEventListener('click',function(){showPage('main')});
$('done-q').addEventListener('input',renderDone);

/* ---------- flight requests (stored in Linear, same in the app and on the web) ---------- */
var FR_PROJECT='Flight Requests';
var reqAll=[],rqLoaded=false,rqBusy=false,rqErr='',rqFilter='new',rqSel=null;
var MAIL_DOMAIN='askaridefense.com';
var OPS_SALT='wl-ops-v1',OPS_HASH='19df0898f42db01cb693f27baa5cf8f07ef6455021cbde7d1271fb02d5ff7ddb';
var OPS_KEY='wl-ops',LOCK_KEY='wl-ops-lock',WHO_KEY='wl-req-who',MAXTRY=3,LOCKMIN=10;
var opsIn=false,memLS={};
function lsGet(k){try{return window.localStorage.getItem(k)}catch(e){return memLS[k]==null?null:memLS[k]}}
function lsSet(k,v){memLS[k]=v;try{window.localStorage.setItem(k,v)}catch(e){}}
function lsDel(k){delete memLS[k];try{window.localStorage.removeItem(k)}catch(e){}}
function ror(x,k){return (x>>>k)|(x<<(32-k))}
function sha256hex(str){
  var K=[0x428a2f98,0x71374491,0xb5c0fbcf,0xe9b5dba5,0x3956c25b,0x59f111f1,0x923f82a4,0xab1c5ed5,0xd807aa98,0x12835b01,0x243185be,0x550c7dc3,0x72be5d74,0x80deb1fe,0x9bdc06a7,0xc19bf174,0xe49b69c1,0xefbe4786,0x0fc19dc6,0x240ca1cc,0x2de92c6f,0x4a7484aa,0x5cb0a9dc,0x76f988da,0x983e5152,0xa831c66d,0xb00327c8,0xbf597fc7,0xc6e00bf3,0xd5a79147,0x06ca6351,0x14292967,0x27b70a85,0x2e1b2138,0x4d2c6dfc,0x53380d13,0x650a7354,0x766a0abb,0x81c2c92e,0x92722c85,0xa2bfe8a1,0xa81a664b,0xc24b8b70,0xc76c51a3,0xd192e819,0xd6990624,0xf40e3585,0x106aa070,0x19a4c116,0x1e376c08,0x2748774c,0x34b0bcb5,0x391c0cb3,0x4ed8aa4a,0x5b9cca4f,0x682e6ff3,0x748f82ee,0x78a5636f,0x84c87814,0x8cc70208,0x90befffa,0xa4506ceb,0xbef9a3f7,0xc67178f2];
  var H=[0x6a09e667,0xbb67ae85,0x3c6ef372,0xa54ff53a,0x510e527f,0x9b05688c,0x1f83d9ab,0x5be0cd19];
  var m=unescape(encodeURIComponent(str)),bl=m.length*8,a=[],i,j;
  for(i=0;i<m.length;i++)a[i>>2]=(a[i>>2]|0)|(m.charCodeAt(i)<<(24-(i%4)*8));
  a[bl>>5]=(a[bl>>5]|0)|(0x80<<(24-bl%32));
  a[(((bl+64)>>9)<<4)+15]=bl;
  for(i=0;i<a.length;i+=16){
    var w=[],v=H.slice();
    for(j=0;j<64;j++){
      if(j<16)w[j]=a[i+j]|0;
      else{
        var s0=ror(w[j-15],7)^ror(w[j-15],18)^(w[j-15]>>>3),s1=ror(w[j-2],17)^ror(w[j-2],19)^(w[j-2]>>>10);
        w[j]=(w[j-16]+s0+w[j-7]+s1)|0;
      }
      var S1=ror(v[4],6)^ror(v[4],11)^ror(v[4],25),ch=(v[4]&v[5])^(~v[4]&v[6]),t1=(v[7]+S1+ch+K[j]+w[j])|0;
      var S0=ror(v[0],2)^ror(v[0],13)^ror(v[0],22),mj=(v[0]&v[1])^(v[0]&v[2])^(v[1]&v[2]),t2=(S0+mj)|0;
      v=[(t1+t2)|0,v[0],v[1],v[2],(v[3]+t1)|0,v[4],v[5],v[6]];
    }
    for(j=0;j<8;j++)H[j]=(H[j]+v[j])|0;
  }
  return H.map(function(x){return ('00000000'+(x>>>0).toString(16)).slice(-8)}).join('');
}
function fullEmail(v){v=String(v||'').replace(/\s+/g,'');if(!v)return '';return v.indexOf('@')>=0?v:v+'@'+MAIL_DOMAIN}
var URG=['Routine','Priority','Urgent'],URG_PRI={Routine:0,Priority:2,Urgent:1};
var SITES=['Stone Mountain RC','PCMA','Hodges RC','Other or not sure'];
var RTYPES=['Validation','Development (DEV)','Demo','Training','Other'];
function okEmail(e){return /^[A-Za-z0-9._+\-]+@[A-Za-z0-9.\-]+\.[A-Za-z]{2,}$/.test(e)}
function t1(s,n){return String(s==null?'':s).replace(/\s+/g,' ').trim().slice(0,n)}
function isDay(s){return typeof s==='string'&&/^\d{4}-\d{2}-\d{2}$/.test(s)}
function isHm(s){return typeof s==='string'&&/^\d{2}:\d{2}$/.test(s)}
function dayLabel(s){return isDay(s)?fromKey(s).toLocaleDateString(undefined,{weekday:'short',month:'short',day:'numeric',year:'numeric'}):''}
function hmLabel(s){if(!isHm(s))return '';var p=s.split(':');return new Date(2000,0,1,+p[0],+p[1]).toLocaleTimeString([],{hour:'numeric',minute:'2-digit'})}
function cleanReq(r){
  if(!r||typeof r!=='object')return null;
  return {name:t1(r.name,80),email:okEmail(t1(r.email,120))?t1(r.email,120):'',type:t1(r.type,40),
    date:isDay(r.date)?r.date:'',date2:isDay(r.date2)?r.date2:'',
    site:t1(r.site,100),aircraft:Math.max(0,Math.min(99,Math.round(+r.aircraft||0))),urgency:URG.indexOf(r.urgency)>=0?r.urgency:'Routine',
    notes:String(r.notes==null?'':r.notes).replace(/\r/g,'').trim().slice(0,2000),at:isNaN(Date.parse(r.at))?null:r.at};
}
function cleanDec(d){
  if(!d||['accepted','declined','info'].indexOf(d.status)<0)return null;
  return {status:d.status,message:String(d.message==null?'':d.message).replace(/\r/g,'').trim().slice(0,1500),at:isNaN(Date.parse(d.at))?null:d.at};
}
var STAT={new:['New',''],info:['Info requested','o'],accepted:['Accepted','g'],declined:['Declined','r']};
function statusOf(r){if(r.dec)return r.dec.status;var t=r.statusType;return t==='completed'?'accepted':t==='canceled'?'declined':t==='started'?'info':'new'}
function urgTag(u){return u==='Urgent'?h('span',{class:'tag r',text:'Urgent'}):u==='Priority'?h('span',{class:'tag o',text:'Priority'}):null}
function reqCore(r){return {name:r.name,email:r.email,type:r.type,urgency:r.urgency,date:r.date,date2:r.date2,site:r.site,aircraft:r.aircraft,notes:r.notes,at:r.at}}
function reqTitle(r){return 'Flight request: '+r.type+' · '+(isDay(r.date)?fromKey(r.date).toLocaleDateString(undefined,{month:'short',day:'numeric'}):'no date')+' · '+r.name}
function reqDesc(r,dec){
  var core=reqCore(r),L=['**'+r.type+'** request from **'+r.name+'** ('+r.email+')',''];
  [['Urgency',r.urgency],['Preferred date',dayLabel(r.date)],['Backup date',dayLabel(r.date2)],
   ['Site',r.site],['Aircraft',r.aircraft?String(r.aircraft):'']].forEach(function(x){if(x[1])L.push('- **'+x[0]+':** '+x[1])});
  if(r.notes){L.push('','**Notes**','');r.notes.replace(/```/g,"'''").split('\n').forEach(function(x){L.push('> '+x)});}
  if(dec)L.push('','**Decision:** '+STAT[dec.status][0]+(dec.message?' · '+dec.message.replace(/```/g,"'''").replace(/\n/g,' '):''));
  L.push('','---','Data for the Flight Operations Home app. Please decide on requests in the app and do not edit below.','```json',JSON.stringify(dec?{req:core,dec:dec}:{req:core}),'```');
  return L.join('\n');
}
function parseReqIssue(i){
  var d=String(i.description||''),a=d.lastIndexOf('\n```json\n');if(a<0)return null;
  var b=d.indexOf('\n```',a+9);if(b<0)return null;
  var o;try{o=JSON.parse(d.slice(a+9,b));}catch(e){return null}
  var r=cleanReq(o&&o.req);if(!r)return null;
  r.id=i.id;r.url=safeUrl(i.url)?i.url:'';r.statusType=i.statusType||'';r.created=i.createdAt||null;
  r.dec=cleanDec(o.dec);if(!r.at)r.at=r.created;
  return r;
}
var descCache={};
/* Linear shortens long descriptions in lists, which cuts off the saved request data, so fetch the whole issue when that happens */
async function fullDescriptions(list,parse){
  parse=parse||parseReqIssue;var out=[];
  for(var k=0;k<list.length;k+=5){
    var got=await Promise.all(list.slice(k,k+5).map(async function(i){
      if(parse(i))return i;
      var c=descCache[i.id];if(c&&c.u===i.updatedAt)return Object.assign({},i,{description:c.d});
      try{
        var res=await mcpNs.callTool(SERVER,'get_issue',{id:i.id},{cache:{refresh:true}});var p=parsePayload(res);
        var d=p.description!=null?p.description:(p.issue&&p.issue.description);
        if(d){descCache[i.id]={u:i.updatedAt,d:d};return Object.assign({},i,{description:d});}
      }catch(e){}
      return i;
    }));
    out=out.concat(got);
  }
  return out;
}
async function loadRequests(){
  if(rqBusy)return;rqBusy=true;
  try{
    if(!mcpNs)mcpNs=await claude.use('mcp');
    if(!mcpNs){rqErr='Linear is not connected.';return}
    var list=await pageAll(mcpNs,'list_issues',{project:FR_PROJECT,limit:100,fields:['title','description','status','statusType','url','createdAt','updatedAt']},'issues');
    list=await fullDescriptions(list);
    reqAll=list.map(parseReqIssue).filter(Boolean);rqLoaded=true;rqErr='';
  }catch(e){rqErr='Could not read the requests from Linear. It will try again in a minute.'}
  finally{rqBusy=false;renderFlights();}
}

/* the request form, a pop-up like New objective */
var rf={};
function buildRequestForm(){
  var today=wkey(new Date());
  rf.name=h('input',{type:'text',class:'fin',id:'rf-name',maxlength:'80',autocomplete:'name'});
  rf.email=h('input',{type:'text',class:'fin',id:'rf-email',maxlength:'120',autocomplete:'username',inputmode:'email',autocapitalize:'none',spellcheck:'false',placeholder:'Email','aria-describedby':'rf-email-sfx'});
  rf.type=h('select',{class:'fin',id:'rf-type'});RTYPES.forEach(function(o){rf.type.appendChild(h('option',{value:o,text:o}))});
  rf.date=h('input',{type:'date',class:'fin',id:'rf-date',min:today});
  rf.date2=h('input',{type:'date',class:'fin',id:'rf-date2',min:today});
  rf.site=h('select',{class:'fin',id:'rf-site'});SITES.forEach(function(o){rf.site.appendChild(h('option',{value:o,text:o}))});
  rf.site2=h('input',{type:'text',class:'fin',id:'rf-site2',maxlength:'100',placeholder:'Where?'});rf.site2.hidden=true;
  rf.air=h('input',{type:'number',class:'fin',id:'rf-air',min:'1',max:'99',step:'1',value:'1'});
  rf.urg='Routine';
  var useg=h('div',{class:'seg',role:'group','aria-label':'Urgency'});
  rf.ubtn={};
  URG.forEach(function(u){var b=h('button',{type:'button','aria-pressed':u===rf.urg?'true':'false',text:u});rf.ubtn[u]=b;
    b.addEventListener('click',function(){rf.urg=u;URG.forEach(function(x){rf.ubtn[x].setAttribute('aria-pressed',x===u?'true':'false')});});useg.appendChild(b);});
  rf.notes=h('textarea',{class:'fta',id:'rf-notes',maxlength:'2000',placeholder:'What do you need to fly, and anything we should know?'});
  rf.msg=h('div',{class:'s mut',style:'padding:0 16px'});
  rf.btn=h('button',{type:'button',class:'primary',text:'Submit request'});
  rf.site.addEventListener('change',function(){rf.site2.hidden=rf.site.value!=='Other or not sure'});
  rf.btn.addEventListener('click',submitRequest);
  rf.form=h('div',{class:'set'},
    h('div',{class:'group'},frow('Your name',rf.name,'rf-name'),h('div',{class:'frow'},h('label',{for:'rf-email',text:'Work email'}),h('div',{class:'sfx'},rf.email,h('span',{id:'rf-email-sfx',text:'@'+MAIL_DOMAIN})))),
    h('div',{style:'height:14px'}),
    h('div',{class:'group'},frow('Type of flight',rf.type,'rf-type'),h('div',{class:'frow'},h('div',{class:'fl',text:'Urgency'}),useg),
      h('div',{class:'frow frow2'},h('div',null,h('label',{for:'rf-date',text:'Preferred date'}),rf.date),h('div',null,h('label',{for:'rf-date2',text:'Backup date'}),rf.date2))),
    h('div',{style:'height:14px'}),
    h('div',{class:'group'},h('div',{class:'frow'},h('label',{for:'rf-site',text:'Site'}),rf.site,rf.site2),frow('Number of aircraft',rf.air,'rf-air'),frow('Notes',rf.notes,'rf-notes')),
    h('div',{style:'height:10px'}),rf.msg,h('div',{style:'height:16px'}),rf.btn);
  rf.doneId=h('b',{text:''});
  rf.done=h('div',{class:'card',hidden:''},bigCheck(),h('div',{class:'t',text:'Request sent'}),
    h('div',{class:'s mut',style:'margin:6px 0 14px'},'Flight Test will review it and email you with the decision. Reference ',rf.doneId,'.'));
  var again=h('button',{type:'button',class:'linkbtn',text:'Submit another request'});
  again.addEventListener('click',function(){resetRequestForm(true);rf.name.focus();});
  rf.done.appendChild(again);
  rf.wrap=h('div',null,rf.form,rf.done);
}
function whoGet(){try{return JSON.parse(lsGet(WHO_KEY)||'{}')||{}}catch(e){return {}}}
function resetRequestForm(keepWho){
  var w=whoGet();
  rf.name.value=w.name||'';rf.email.value=w.email||'';
  rf.type.value=RTYPES[0];rf.site.value=SITES[0];rf.site2.value='';rf.site2.hidden=true;
  rf.date.value='';rf.date2.value='';rf.air.value='1';rf.notes.value='';
  rf.urg='Routine';URG.forEach(function(x){rf.ubtn[x].setAttribute('aria-pressed',x==='Routine'?'true':'false')});
  rf.msg.textContent='';rf.btn.disabled=false;rf.btn.textContent='Submit request';rf.busy=false;
  rf.form.hidden=false;rf.done.hidden=true;
}
function openRequestForm(opener){
  if(!rf.wrap)buildRequestForm();
  resetRequestForm();
  sheet.mode='reqnew';$('sheet-title').textContent='Request a flight';$('sh-nav').style.visibility='hidden';
  mount(rf.wrap);show(opener);
  setTimeout(function(){(rf.name.value?rf.date:rf.name).focus();},60);
}
function flyToForm(src,rect){openRequestForm(src);}
function collectReq(){
  var site=rf.site.value==='Other or not sure'&&rf.site2.value.trim()?rf.site2.value:rf.site.value;
  return {name:t1(rf.name.value,80),email:t1(fullEmail(rf.email.value),120),type:rf.type.value,urgency:rf.urg,
    date:rf.date.value,date2:rf.date2.value,site:t1(site,100),aircraft:Math.round(+rf.air.value||1),
    notes:rf.notes.value.replace(/\r/g,'').trim().slice(0,2000)};
}
function reqError(r){
  if(!r.name)return 'Add your name.';
  if(!okEmail(r.email))return 'Add your work email. Just the part before the @ is enough.';
  if(!isDay(r.date))return 'Pick a preferred date.';
  return '';
}
async function submitRequest(){
  if(rf.busy)return;
  var r=collectReq(),err=reqError(r);
  if(err){rf.msg.textContent=err;rf.msg.className='s bad';return;}
  rf.busy=true;rf.btn.disabled=true;rf.btn.textContent='Sending…';rf.msg.textContent='';
  try{
    if(!mcpNs)mcpNs=await claude.use('mcp');
    if(!mcpNs)throw new Error('no_linear');
    r.at=new Date().toISOString();
    var res=await mcpNs.callTool(SERVER,'save_issue',{team:TEAM,project:FR_PROJECT,title:reqTitle(r),description:reqDesc(r,null),state:'Todo',priority:URG_PRI[r.urgency]||0});
    var p=parsePayload(res),url=p.url,id=p.identifier||p.id;
    if(!/^[A-Z]+-\d+$/.test(String(id||''))){var mm=/issue\/([A-Z]+-\d+)/.exec(String(url||''));id=mm?mm[1]:null;}
    if(!id)throw new Error('unexpected_response');
    lsSet(WHO_KEY,JSON.stringify({name:r.name,email:r.email.replace('@'+MAIL_DOMAIN,'')}));
    rf.doneId.textContent=id;await sentFX(rf.btn,rf.form);rf.form.hidden=true;rf.done.hidden=false;
    if(opsIn)loadRequests();
  }catch(e){
    rf.msg.textContent=(e&&e.message==='no_linear')?'Linear is not connected, so the request could not be sent.':'Could not send your request. Check the connection and try again.';rf.msg.className='s bad';
  }finally{rf.busy=false;rf.btn.textContent='Submit request';rf.btn.disabled=false;}
}


/* feedback board: anyone can send feedback, a question or a concern; only flight ops can read it */
var FB_PROJECT='Program Feedback',FB_TYPES=['Feedback','Question','Concern'],FB_TAG={Feedback:'v',Question:'d',Concern:'o'};
var fbAll=[],fbLoaded=false,fbBusy=false,fbErr='',fbFilter='new';
function cleanFb(o){
  if(!o||typeof o!=='object')return null;
  var text=String(o.text==null?'':o.text).replace(/\r/g,'').trim().slice(0,2000);if(!text)return null;
  return {type:FB_TYPES.indexOf(o.type)>=0?o.type:'Feedback',text:text,at:isNaN(Date.parse(o.at))?null:o.at};
}
function fbSnippet(text,n){var t=String(text).replace(/\s+/g,' ').trim();return t.slice(0,n)+(t.length>n?'…':'')}
function fbTitle(){return 'Anonymous message'}
function fbDesc(f,read){
  var L=['**Anonymous message**','','This message is encrypted. Only flight ops can open it, in the Flight Operations Home app.','','---','Data for the Flight Operations Home app. Please mark items as read in the app and do not edit below.','```json',JSON.stringify({fbenc:f.enc,read:!!read}),'```'];
  return L.join('\n');
}
function parseFbIssue(i){
  var d=String(i.description||''),a=d.lastIndexOf('\n```json\n');if(a<0)return null;
  var b=d.indexOf('\n```',a+9);if(b<0)return null;
  var o;try{o=JSON.parse(d.slice(a+9,b));}catch(e){return null}
  if(o&&o.fbenc&&o.fbenc.k&&o.fbenc.iv&&o.fbenc.ct)return {id:i.id,read:i.statusType==='completed',enc:o.fbenc,at:i.createdAt||null,type:'Feedback',text:''};
  var f=cleanFb(o&&o.fb);if(!f)return null;
  f.id=i.id;f.read=i.statusType==='completed';if(!f.at)f.at=i.createdAt||null;f.legacy=true;
  return f;
}
/* feedback is encrypted on the sender's device with a public key, and only the flight ops sign-in can unlock the private key.
   nothing readable is stored in Linear. Without the sign-in password the messages cannot be opened, even from Linear itself. */
var FB_PUB={"kty":"RSA","n":"vA-S4-bdgaBpNMva4ipGv2FAj-wr9Jbf8UIdQd2VmREpLtEM8FMsItgzWg7v6838S4RJv-84VqAVYQN0YHCkOPOQnDR62kmiyfCi1IwreYUSFYWLrhIYltCGVjDFSOLF9MMXMb6NtzALumVEFxcCQRYTugErzZAO5rtoLjqlLyRmxXTung7g90qxb3EmxpJHRHp-tINIkaAVR6bLEw2muEIiATR_2tp_oTi65cHQfWEwLHnNkL96NvIlkRCkq6fvJU4aYUL4gsv1Q2waONSZ6rUlUlS8F-iR7UDtOxEGema3yfuynK1HQ4G5nuKuFomhVhdXlgpqjjM-_RG5Yx9gUw","e":"AQAB","alg":"RSA-OAEP-256","ext":true};
var FB_WRAP={"salt":"gmhxicIfMWsrrbRlCZRJsA==","iv":"3OqxhacAkDEi+meK","ct":"OXVIUEV1uQFNUdcTqiPCcEXsd1yof5Q7h3Yo5CsccAnKidLROpu9kRl+mFj+jmRqOPk0o9TL7nRtgKLxWLv10ZgMOhTVYXVtdw3TfXMvUmNi3oiKy3d6j0blP40W1bwlkNatEKDGtg34vZPCcBRvoetiGI7WqGSXND7u+/Q4YMaX9QSkPEfovjrrWrnGrMlZ6yulRwVp3m8/eBjxWwIeac7aNZN2LRs6ioU0vX3EmZdK5KGgu9y2kSuzIsV0omduCjF/VW6gFmFEgHmVstKxPx9Xo021bI1oWK0Ka7p2ORWrVVrClhn4pIjewlj628QuhzwHjHrd2LDGsS8QIOLYFptxu+RgdcVc1FIhyOSrHDjYY+lTawf/edhHsa/SCdzoKdAchOqpN29wudNVVdVl9iuLBe+EyouK+vhqfgRty9SCEzDySEfIFvaN3llIIQc2BTgQKIMfnJHsc7wveIqYY2GkA+WKhEPjzM77hv7NqVvq1dMxNixQh62P3rKLTgZkAbZgbCvxIdFFGHK85LC42EIpJEIW8nlPR0QCG6eptytdg3vgDDCRoFJXk5MgcYkdnubwjjVBmZ/F+1xiEylkr+9U5IrJxKOxNs4o4pbdJZqLB3mkI1YQk8iDvXlFYt6paHHg9s7Nmd5OfsmXmXVnR2n9ON13RfxFvsh3mgBZiaLWdlaTkkPcHr0fLbjvZTcIN/FUIhsJsh3C3hALrvoJtQ+Uq5/dDNDPjvOyFv9mzi6hJTfoUmaweEEiISaaznY2Sn5gGb6H+WZqhAP9D+wwNHnpiT2CzBNfM75vYwgBirOFVaJVe3GYtTxJHcgHodGTSGAZEkDqwrQ88/N03d0olvahyw/WrZ3KdkSSfcBSjG0bpY4peQzhhO4Ww+W32fIrICOdyVtcM5LPseshchUf4wV3IRVaz6lLTjL4DQhNtPl0kiCRq6n7y7dBlewQJoxV8iue4RZwsL7LB6oSIodnZosRJtsJIdyTJR/Lx5VDzAwOxacqy+M80+ghIO1yXJjy5VO5S1D+1u/9FdPwvmXC4aftaQI+qxHO5yoG6fts7dGNifpLDlO76sCoQJMQLzsmA0Sm2WPsIz4Z/qEVA1UecDJOf+ab2hDkA2/qdR6q70+iIBewyHQQOk+vRoRq1fu0szpqbB6cvpaqbYKkP8FlqHIHfmbmA844hrHAOZjEerujdyJUKQRk+xxrnUX5sNmPOdILA3CDVh6sztfFWV+gHENhw/egaXfqucIteKD6rRY766WRyInlkX+w38ZGWCsGVOcYVvsw2U98SnGCq12CQWQGmkeawjXN7mR0aP1i4wfMm8dBfSMeDB58dLz5BXMQiidPZls0c5tH+ygUOvwlMdcnYTbj5BNIY1CBP7kbPMQdfoE0QjsFM5l2Ce4gfZinYKHlSQ+9dXb1DjBeUxiHpjLw+g8Lx0XM7BJZG9NSwu2ZONNpUYs+2AsMx+svEMxlgYuNCEAXJCrETfYuQI1JQ2XlMGMTQ2WhkH+H5Bp3vMnMDfeFf7u+nbFz3iPSTljZ/LN2wtjGV8RcSrQFaLEc6fitV3FsRLsvQQwHLgCNlk+N+/x5R8WYuLgOAKDl9KSC3chba63RGEEhjCEwCmZEKTyXCYacKJQkAhvEWFk7r+8KDUBgsDKmmqPQygpVazI4a/2BjOnYvLUuYcO0YXWFnqIgrQY96dR5mZHzz0zh2WoaZc12Zl1N/UxeCrUfZsqAcKbS7V1JY7bfDlBM0+B1jQLN6cNUZOjBWqlPrjlSGzi8NHKnPijSe8fIIqTzlKFfat7w3yhBkAmvaPenFZn5NyYEnOqz2RrpG4yAVNFoPAXcUhrRLxX+tQKcqp13Y3EjDTNHVBGGOhfloT78GG/2KNLqmD2y+BxcWwl85XWNoZ3rU8unZom7QWSi7/MuCU0OLDB3KzEVuI1q00JxNRyPOnR7e35+peraxrV6ERan6V3666WU1b7gNBHUrc/+2F8RUkRBtvcRgqD6oj4mz4L041ff4VYm+uMcRvU/cL5TlAvMlA3spGkyBEFEcWGEXF532TE/1APTFNf7h7/BCUmstNIhcWu6GejqbT6Ou6szVCIACxf+AIsdD3EZxzIqA6+/w/UqzrmQlaoccHv5eutxy4ulSw79ksZr/33wnrr82LOF5zX7qv3+Gp8eHlTbhmqQvO5qsv2As++WsCilKIJ0xNdj8AV2xNyh5A4NZdiNoEph6Az3sqrBjWo4XtOlp6li5hkogw==","iter":600000};
var FB_KEYLS='wl-fbk',fbPriv=null,fbKeyP=null,fbKeyErr='',fbMig=false;
function cryptoOk(){return !!(window.crypto&&window.crypto.subtle&&window.isSecureContext!==false);}
function b64e(u){var s2='';u=new Uint8Array(u);for(var i=0;i<u.length;i++)s2+=String.fromCharCode(u[i]);return btoa(s2);}
function b64d(s2){var r=atob(s2),u=new Uint8Array(r.length);for(var i=0;i<r.length;i++)u[i]=r.charCodeAt(i);return u;}
async function fbEncrypt(obj){
  var S=crypto.subtle;
  var pub=await S.importKey('jwk',FB_PUB,{name:'RSA-OAEP',hash:'SHA-256'},false,['encrypt']);
  var aes=await S.generateKey({name:'AES-GCM',length:256},true,['encrypt']);
  var iv=crypto.getRandomValues(new Uint8Array(12));
  var ct=await S.encrypt({name:'AES-GCM',iv:iv},aes,new TextEncoder().encode(JSON.stringify(obj)));
  var k=await S.encrypt({name:'RSA-OAEP'},pub,await S.exportKey('raw',aes));
  return {v:1,k:b64e(k),iv:b64e(iv),ct:b64e(ct)};
}
function fbImportPriv(jwk){return crypto.subtle.importKey('jwk',jwk,{name:'RSA-OAEP',hash:'SHA-256'},false,['decrypt']);}
async function fbUnlock(pw){
  fbPriv=null;fbKeyErr='';
  if(!cryptoOk()){fbKeyErr='This device cannot open encrypted feedback.';return false;}
  try{
    var base=await crypto.subtle.importKey('raw',new TextEncoder().encode(pw),'PBKDF2',false,['deriveKey']);
    var key=await crypto.subtle.deriveKey({name:'PBKDF2',salt:b64d(FB_WRAP.salt),iterations:FB_WRAP.iter,hash:'SHA-256'},base,{name:'AES-GCM',length:256},false,['decrypt']);
    var pt=await crypto.subtle.decrypt({name:'AES-GCM',iv:b64d(FB_WRAP.iv)},key,b64d(FB_WRAP.ct));
    var jwk=JSON.parse(new TextDecoder().decode(pt));
    fbPriv=await fbImportPriv(jwk);lsSet(FB_KEYLS,JSON.stringify(jwk));return true;
  }catch(e){fbKeyErr='Feedback could not be unlocked. Sign out and sign in again.';return false;}
}
async function fbRestoreKey(){
  if(fbPriv)return true;
  var st=lsGet(FB_KEYLS);
  if(!st||!cryptoOk()){fbKeyErr='Sign out and sign in again to open feedback.';return false;}
  try{fbPriv=await fbImportPriv(JSON.parse(st));return true;}catch(e){fbKeyErr='Sign out and sign in again to open feedback.';return false;}
}
async function fbDecrypt(enc){
  var raw=await crypto.subtle.decrypt({name:'RSA-OAEP'},fbPriv,b64d(enc.k));
  var key=await crypto.subtle.importKey('raw',raw,{name:'AES-GCM'},false,['decrypt']);
  var pt=await crypto.subtle.decrypt({name:'AES-GCM',iv:b64d(enc.iv)},key,b64d(enc.ct));
  return cleanFb(JSON.parse(new TextDecoder().decode(pt)));
}
/* messages sent before encryption existed are encrypted in place the first time flight ops signs in */
async function migrateLegacyFb(){
  if(fbMig)return;fbMig=true;
  try{
    var todo=fbAll.filter(function(f){return f.legacy&&!f.enc});
    for(var i=0;i<todo.length;i++){
      var f=todo[i];
      try{
        var enc=await fbEncrypt({type:f.type,text:f.text,at:f.at});
        f.enc=enc;
        await mcpNs.callTool(SERVER,'save_issue',{id:f.id,title:fbTitle(f),description:fbDesc(f,f.read),state:f.read?'Done':'Todo'});
        f.legacy=false;
      }catch(e){f.enc=null;}
    }
  }finally{fbMig=false;}
}
async function loadFeedback(){
  if(fbBusy)return;fbBusy=true;
  try{
    if(!mcpNs)mcpNs=await claude.use('mcp');
    if(!mcpNs){fbErr='Linear is not connected.';return}
    var keyOk=await (fbKeyP||(fbKeyP=fbRestoreKey()));
    if(!keyOk){fbErr=fbKeyErr||'Sign out and sign in again to open feedback.';fbLoaded=false;return}
    var list=await pageAll(mcpNs,'list_issues',{project:FB_PROJECT,limit:100,fields:['title','description','status','statusType','url','createdAt','updatedAt']},'issues');
    list=await fullDescriptions(list,parseFbIssue);
    var recs=list.map(parseFbIssue).filter(Boolean);
    for(var ri=0;ri<recs.length;ri++){
      var r=recs[ri];
      if(r.enc){
        try{var dec=await fbDecrypt(r.enc);if(dec){r.type=dec.type;r.text=dec.text;if(dec.at)r.at=dec.at;}else r.locked=true;}catch(e2){r.locked=true;}
      }
    }
    fbAll=recs;fbLoaded=true;fbErr='';
    migrateLegacyFb();
  }catch(e){fbErr='Could not read the feedback from Linear. It will try again in a minute.'}
  finally{fbBusy=false;renderFeedback();}
}
var fb={};
function buildFeedbackForm(){
  fb.type='Feedback';
  var seg=h('div',{class:'seg',role:'group','aria-label':'What kind of message is it'});
  fb.tbtn={};
  FB_TYPES.forEach(function(t){var b=h('button',{type:'button','aria-pressed':t===fb.type?'true':'false',text:t});fb.tbtn[t]=b;
    b.addEventListener('click',function(){fb.type=t;FB_TYPES.forEach(function(x){fb.tbtn[x].setAttribute('aria-pressed',x===t?'true':'false')});});seg.appendChild(b);});
  fb.text=h('textarea',{class:'fta',id:'fb-text',maxlength:'2000',placeholder:'Tell us what is on your mind. Program feedback, a question, or a concern.'});
  fb.msg=h('div',{class:'s mut',style:'padding:0 16px'});
  fb.btn=h('button',{type:'button',class:'primary',text:'Send anonymously'});
  fb.btn.addEventListener('click',submitFeedback);
  fb.form=h('div',{class:'set'},
    h('div',{class:'card'},h('div',{class:'t',style:'font-weight:700;font-size:20px',text:'This is anonymous'}),
      h('div',{class:'s',style:'margin-top:8px',text:'It asks for no name and no email. Your message is encrypted on this device before it is sent, so only flight ops can read it.'}),
      h('div',{class:'s mut',style:'margin-top:8px;font-size:13px',text:'One thing to know: Linear keeps its own record of which account created each item, so it is hidden here but not from Linear itself.'})),
    h('div',{style:'height:14px'}),
    h('div',{class:'group'},h('div',{class:'frow'},h('div',{class:'fl',text:'What is it?'}),seg),frow('Your message',fb.text,'fb-text')),
    h('div',{style:'height:10px'}),fb.msg,h('div',{style:'height:16px'}),fb.btn);
  fb.done=h('div',{class:'card',hidden:''},bigCheck(),h('div',{class:'t',text:'Sent anonymously'}),
    h('div',{class:'s mut',style:'margin:6px 0 14px'},'Thank you. Only flight ops can read it.'));
  var again=h('button',{type:'button',class:'linkbtn',text:'Send another'});
  again.addEventListener('click',function(){resetFeedbackForm();fb.text.focus();});
  fb.done.appendChild(again);
  fb.wrap=h('div',null,fb.form,fb.done);
}
function resetFeedbackForm(){
  fb.type='Feedback';FB_TYPES.forEach(function(x){fb.tbtn[x].setAttribute('aria-pressed',x==='Feedback'?'true':'false')});
  fb.text.value='';fb.msg.textContent='';fb.btn.disabled=false;fb.btn.textContent='Send anonymously';fb.busy=false;
  fb.form.hidden=false;fb.done.hidden=true;
}
function openFeedbackForm(opener){
  if(!fb.wrap)buildFeedbackForm();
  resetFeedbackForm();
  sheet.mode='fbnew';$('sheet-title').textContent='Send feedback';$('sh-nav').style.visibility='hidden';
  mount(fb.wrap);show(opener);
  setTimeout(function(){fb.text.focus();},60);
}
async function submitFeedback(){
  if(fb.busy)return;
  var f=cleanFb({type:fb.type,text:fb.text.value,at:new Date().toISOString()});
  if(!f||f.text.length<3){fb.msg.textContent='Write a few words first.';fb.msg.className='s bad';return;}
  fb.busy=true;fb.btn.disabled=true;fb.btn.textContent='Sending…';fb.msg.textContent='';
  try{
    if(!mcpNs)mcpNs=await claude.use('mcp');
    if(!mcpNs)throw new Error('no_linear');
    if(!cryptoOk())throw new Error('no_crypto');
    f.enc=await fbEncrypt({type:f.type,text:f.text,at:f.at});
    var res=await mcpNs.callTool(SERVER,'save_issue',{team:TEAM,project:FB_PROJECT,title:fbTitle(f),description:fbDesc(f,false),state:'Todo'});
    var p=parsePayload(res),url=p.url,id=p.identifier||p.id;
    if(!/^[A-Z]+-\d+$/.test(String(id||''))){var mm=/issue\/([A-Z]+-\d+)/.exec(String(url||''));id=mm?mm[1]:null;}
    if(!id)throw new Error('unexpected_response');
    await sentFX(fb.btn,fb.form);fb.form.hidden=true;fb.done.hidden=false;
    if(opsIn)loadFeedback();
  }catch(e){
    fb.msg.textContent=(e&&e.message==='no_linear')?'Linear is not connected, so this could not be sent.':(e&&e.message==='no_crypto')?'This device cannot encrypt the message, so it was not sent. Open the log in the desktop app or a current browser.':'Could not send it. Check the connection and try again.';fb.msg.className='s bad';
  }finally{fb.busy=false;fb.btn.textContent='Send anonymously';fb.btn.disabled=false;}
}
function fbWhen(f){return f.at?new Date(f.at).toLocaleString(undefined,{month:'short',day:'numeric',hour:'numeric',minute:'2-digit'}):''}
function renderFeedback(){
  var nNew=0;fbAll.forEach(function(f){if(!f.read)nNew++});
  var c=$('fb-count');if(c)c.textContent=nNew?String(nNew):'';renderMods();
  if(page!=='feedback'||!$('fb-list'))return;
  $('fb-sub').textContent=fbErr?fbErr:(fbLoaded?(fbAll.length?(nNew+' new · '+fbAll.length+' total'):'Nothing has been sent yet'):'Loading from Linear…');
  var seg=$('fb-seg');seg.textContent='';
  [['new','New'],['read','Read'],['all','All']].forEach(function(x){
    var n=x[0]==='all'?fbAll.length:(x[0]==='new'?nNew:fbAll.length-nNew);
    var b=h('button',{type:'button','aria-pressed':fbFilter===x[0]?'true':'false',text:x[1]+(n?' '+n:'')});
    b.addEventListener('click',function(){fbFilter=x[0];renderFeedback();});seg.appendChild(b);
  });
  var q=norm($('fb-q').value);
  var list=fbAll.filter(function(f){return (fbFilter==='all'||(fbFilter==='new')===!f.read)&&(!q||norm(f.type+' '+f.text).indexOf(q)>=0)});
  list.sort(function(a,b){return String(b.at).localeCompare(String(a.at))});
  var box=$('fb-list');box.textContent='';
  if(!list.length){box.appendChild(h('div',{class:'group'},h('div',{class:'row'},h('div',{class:'grow s mut',text:fbAll.length?'Nothing in this view.':(fbLoaded?'No feedback yet. It appears here as soon as someone sends it.':'Loading…')}))));return;}
  var g=h('div',{class:'group'});
  list.forEach(function(f){
    var t=h('div',{class:'t'},f.locked?'Encrypted message (could not be opened)':fbSnippet(f.text,90));
    var b=h('button',{type:'button',class:'logrow'},h('div',{class:'logmain'},t,h('div',{class:'s',text:fbWhen(f)})),
      h('span',{class:'tag '+FB_TAG[f.type],text:f.type}),h('div',{class:'chev','aria-hidden':'true',text:'›'}));
    b.addEventListener('click',function(e){openFeedbackItem(f.id,e.currentTarget)});g.appendChild(b);
  });
  box.appendChild(g);
}
function openFeedbackItem(id,opener){
  var f=fbAll.filter(function(x){return x.id===id})[0];if(!f)return;
  var wrap=h('div',{class:'set'});
  var row=function(k,v){return h('div',{class:'row'},h('div',{class:'grow s',text:k}),h('div',{class:'t',style:'text-align:right;max-width:65%',text:v}))};
  wrap.appendChild(h('div',{class:'group'},row('Type',f.type),row('From','Anonymous'),row('Sent',fbWhen(f)),row('Status',f.read?'Read':'New')));
  wrap.appendChild(h('div',null,h('div',{style:'height:14px'}),h('h2',{text:'Message'}),h('div',{class:'group'},h('div',{class:'note',text:f.locked?'This message could not be decrypted. Sign out and sign in again.':f.text}))));
  var mk=h('button',{type:'button',class:'primary',text:f.read?'Mark as new':'Mark as read'});
  mk.addEventListener('click',function(){setFeedbackRead(id,!f.read,mk)});
  wrap.appendChild(h('div',{style:'height:16px'}));wrap.appendChild(mk);
  sheet.mode='feedback';$('sheet-title').textContent='Feedback';$('sh-nav').style.visibility='hidden';
  mount(wrap);show(opener);
}
async function setFeedbackRead(id,read,btn){
  var f=fbAll.filter(function(x){return x.id===id})[0];if(!f)return;
  var prev=f.read;f.read=read;if(btn){btn.disabled=true;}
  renderFeedback();
  try{
    if(!mcpNs)mcpNs=await claude.use('mcp');
    if(!f.enc)f.enc=await fbEncrypt({type:f.type,text:f.text,at:f.at});
    await mcpNs.callTool(SERVER,'save_issue',{id:id,title:fbTitle(f),state:read?'Done':'Todo',description:fbDesc(f,read)});
    if(sheet.open&&sheet.mode==='feedback')closeSheet();
    toast(read?'Marked as read':'Marked as new');
  }catch(e){
    f.read=prev;if(btn)btn.disabled=false;renderFeedback();
    showMsg('Could not save that to Linear. Try again.',true);
  }
}


/* flight ops sign-in: a simple gate, not strong security */
function lockLeft(){var o=null;try{o=JSON.parse(lsGet(LOCK_KEY)||'null')}catch(e){}return o&&o.until>Date.now()?o.until-Date.now():0}
function setOps(v){
  opsIn=!!v;syncCanWrite();document.documentElement.classList.toggle('opsin',opsIn);
  if(opsIn){lsSet(OPS_KEY,'1');loadRequests();loadFeedback();homeSync();}else{lsDel(OPS_KEY);fbPriv=null;fbKeyP=null;lsDel(FB_KEYLS);reqAll=[];rqLoaded=false;fbAll=[];fbLoaded=false;if(page==='requests'||page==='feedback')showPage('main');}
  renderAll();
}
function openSignIn(opener){
  var user=h('input',{type:'text',class:'fin',id:'op-user',autocomplete:'username',autocapitalize:'none',spellcheck:'false'});
  var pass=h('input',{type:'password',class:'fin',id:'op-pass',autocomplete:'current-password'});
  var msg=h('div',{class:'s bad',style:'padding:0 16px;min-height:20px',role:'alert'});
  var go=h('button',{type:'button',class:'primary',text:'Sign in'});
  var timer=null;
  function fmt(ms){var s=Math.ceil(ms/1000);return Math.floor(s/60)+':'+('0'+(s%60)).slice(-2)}
  function tick(){
    var l=lockLeft();
    if(l>0&&document.contains(msg)){msg.textContent='Too many attempts. Try again in '+fmt(l)+'.';go.disabled=true;if(!timer)timer=setInterval(tick,1000);}
    else{if(timer){clearInterval(timer);timer=null;}if(document.contains(msg)&&go.disabled){go.disabled=false;msg.textContent='';}}
  }
  function submit(){
    if(lockLeft()>0){tick();return}
    if(sha256hex(OPS_SALT+'|'+user.value.trim().toLowerCase()+'|'+pass.value)===OPS_HASH){
      lsDel(LOCK_KEY);fbKeyP=fbUnlock(pass.value);setOps(true);closeSheet();toast('Signed in to flight ops');showPage('requests');return;
    }
    var st=null;try{st=JSON.parse(lsGet(LOCK_KEY)||'null')}catch(e){}
    var n=((st&&st.n)||0)+1;pass.value='';
    if(n>=MAXTRY){lsSet(LOCK_KEY,JSON.stringify({n:0,until:Date.now()+LOCKMIN*60000}));tick();}
    else{lsSet(LOCK_KEY,JSON.stringify({n:n,until:0}));var left=MAXTRY-n;msg.textContent='That username or password is not right. '+left+(left===1?' try':' tries')+' left.';pass.focus();}
  }
  go.addEventListener('click',submit);
  [user,pass].forEach(function(i){i.addEventListener('keydown',function(e){if(e.key==='Enter'){e.preventDefault();submit();}})});
  var el=h('div',{class:'set'},
    h('div',{class:'card'},h('div',{class:'t',style:'font-weight:700;font-size:20px',text:'For flight ops personnel only'}),
      h('div',{class:'s',style:'margin-top:8px',text:'You do not need to sign in to request a flight. Use the Request a flight button instead.'})),
    h('div',{style:'height:14px'}),
    h('div',{class:'group'},frow('Username',user,'op-user'),frow('Password',pass,'op-pass')),
    h('div',{style:'height:10px'}),msg,h('div',{style:'height:14px'}),go);
  sheet.mode='signin';$('sheet-title').textContent='Flight ops sign in';$('sh-nav').style.visibility='hidden';mount(el);show(opener);
  tick();setTimeout(function(){if(!go.disabled)user.focus();},60);
}

/* the admin list, for flight ops only */
function urgRank(u){return u==='Urgent'?2:u==='Priority'?1:0}
function renderRequests(){
  if(!$('rq-list'))return;
  var cnt={new:0,info:0,accepted:0,declined:0};
  reqAll.forEach(function(r){cnt[statusOf(r)]++});
  $('rq-sub').textContent=rqErr?rqErr:(rqLoaded?(reqAll.length?(cnt.new+' new · '+reqAll.length+' total'):'Nothing has been submitted yet'):'Loading from Linear…');
  var seg=$('rq-seg');seg.textContent='';
  [['new','New'],['info','Info needed'],['accepted','Accepted'],['declined','Declined'],['all','All']].forEach(function(f){
    var n=f[0]==='all'?reqAll.length:cnt[f[0]];
    var b=h('button',{type:'button','aria-pressed':rqFilter===f[0]?'true':'false',text:f[1]+(n?' '+n:'')});
    b.addEventListener('click',function(){rqFilter=f[0];renderRequests();});seg.appendChild(b);
  });
  var q=norm($('rq-q').value);
  var list=reqAll.filter(function(r){return (rqFilter==='all'||statusOf(r)===rqFilter)&&(!q||norm([r.name,r.email,r.type,r.site,r.notes,r.id].join(' ')).indexOf(q)>=0)});
  list.sort(function(a,b){
    if(rqFilter==='new'||rqFilter==='info')return urgRank(b.urgency)-urgRank(a.urgency)||String(a.date).localeCompare(String(b.date));
    return String(b.date).localeCompare(String(a.date));
  });
  var box=$('rq-list');box.textContent='';
  if(!list.length){box.appendChild(h('div',{class:'group'},h('div',{class:'row'},h('div',{class:'grow s mut',text:reqAll.length?'Nothing in this view.':(rqLoaded?'No requests yet. They appear here as soon as someone submits the form.':'Loading…')}))));return;}
  var g=h('div',{class:'group'});
  list.forEach(function(r){
    var st=STAT[statusOf(r)];
    var t=h('div',{class:'t'},r.name+' · '+r.type);var ut=urgTag(r.urgency);if(ut)t.appendChild(ut);
    var b=h('button',{type:'button',class:'logrow'},h('div',{class:'logmain'},t,h('div',{class:'s',text:(dayLabel(r.date)||'No date')+' · '+(r.site||'No site')})),
      h('span',{class:'tag '+st[1],text:st[0]}),h('div',{class:'chev','aria-hidden':'true',text:'›'}));
    b.addEventListener('click',function(e){openRequest(r.id,e.currentTarget)});g.appendChild(b);
  });
  box.appendChild(g);
}
function renderFlights(){
  var n=0;reqAll.forEach(function(r){if(statusOf(r)==='new')n++});
  var b=$('rq-count');if(b)b.textContent=n?String(n):'';
  if(page==='requests')renderRequests();
  renderMods();
}

/* decision and the pre-written email */
function mailUrl(m){return 'mailto:'+m.to+'?subject='+encodeURIComponent(m.subject)+'&body='+encodeURIComponent(m.body.replace(/\n/g,'\r\n'))}
function webMailUrl(m){return 'https://outlook.office.com/mail/deeplink/compose?to='+encodeURIComponent(m.to)+'&subject='+encodeURIComponent(m.subject)+'&body='+encodeURIComponent(m.body.replace(/\n/g,'\r\n'))}
function composeMail(r,d){
  var first=r.name.split(' ')[0]||'there';
  var subj={accepted:'Flight request approved',declined:'Update on your flight request',info:'More information needed for your flight request'}[d.status]+(r.date?' · '+dayLabel(r.date):'');
  var lead={accepted:'Your flight request has been approved. Details are below.',
    declined:'Thank you for your flight request. Unfortunately we are not able to support it as submitted.',
    info:'Thanks for your flight request. Before we can schedule it, we need a bit more information.'}[d.status];
  function build(noteMax){
    var L=['Hi '+first+',','',lead,''];
    if(d.message){L.push(d.message,'');}
    if(d.status==='info')L.push('Please reply to this email with the details.','');
    L.push('Your request','------------','Type: '+r.type);
    if(r.date)L.push('Date: '+dayLabel(r.date));
    if(r.date2)L.push('Backup date: '+dayLabel(r.date2));
    if(r.site)L.push('Site: '+r.site);
    if(r.aircraft)L.push('Aircraft: '+r.aircraft);
    L.push('Urgency: '+r.urgency);
    if(r.notes){
      var nt=noteMax>=r.notes.length?r.notes:(noteMax>0?r.notes.slice(0,noteMax).trim()+'…':'(shortened, ask us for the full text)');
      L.push('','What you told us:');nt.split('\n').forEach(function(x){L.push('> '+x)});
    }
    L.push('','Thank you,','Flight Test');
    return L.join('\n');
  }
  var m={to:r.email,subject:subj,body:build(9999)};
  [600,300,120,0].forEach(function(n){if(mailUrl(m).length>1900)m.body=build(n);});
  return m;
}
function openMail(m){
  try{var a=document.createElement('a');a.href=mailUrl(m);a.rel='noopener';a.style.display='none';document.body.appendChild(a);a.click();a.remove();}catch(e){}
}
function abtn(text,href,newTab){var a=h('a',{class:'abtn',href:href,text:text});if(newTab){a.target='_blank';a.rel='noopener';}return a}
function mailPanel(r,d){
  var m=composeMail(r,d);
  var ta=h('textarea',{class:'mailbox',readonly:'','aria-label':'Email text'});ta.value=m.body;
  var copy=h('button',{type:'button',class:'abtn',text:'Copy email'});
  copy.addEventListener('click',function(){
    var full='To: '+m.to+'\nSubject: '+m.subject+'\n\n'+m.body;
    function fb(){ta.select();try{document.execCommand('copy');}catch(e){}}
    if(navigator.clipboard&&navigator.clipboard.writeText)navigator.clipboard.writeText(full).then(function(){copy.textContent='Copied'},fb);else fb();
  });
  return h('div',{class:'group'},h('div',{class:'frow'},h('div',{class:'fl',text:'Email to '+m.to}),h('div',{class:'t',text:m.subject}),ta,
    h('div',{class:'btnline'},abtn('Open in Outlook',mailUrl(m),false),abtn('Outlook on the web',webMailUrl(m),true),copy)));
}
function openRequest(id,opener){
  var r=reqAll.filter(function(x){return x.id===id})[0];if(!r)return;
  rqSel=id;renderReqSheet(r,false);
  sheet.mode='request';$('sheet-title').textContent='Flight request';$('sh-nav').style.visibility='hidden';
  show(opener);
}
function renderReqSheet(r,showMail){
  var d=r.dec||null,st=STAT[statusOf(r)];
  var kv=function(k,v){return v?h('div',{class:'row'},h('div',{class:'grow s',text:k}),h('div',{class:'t',style:'text-align:right;max-width:65%',text:v})):null};
  var details=h('div',{class:'group'},
    kv('From',r.name),kv('Email',r.email),kv('Type',r.type),kv('Urgency',r.urgency),
    kv('Preferred date',dayLabel(r.date)),kv('Backup date',dayLabel(r.date2)),
    kv('Site',r.site),kv('Aircraft',r.aircraft?String(r.aircraft):''),
    kv('Linear',r.id),
    kv('Submitted',r.at?new Date(r.at).toLocaleString(undefined,{month:'short',day:'numeric',hour:'numeric',minute:'2-digit'}):''));
  var wrap=h('div',{class:'set'},h('div',{class:'group'},h('div',{class:'row'},h('div',{class:'grow t',text:'Status'}),h('span',{class:'tag '+st[1],text:st[0]}))),h('div',{style:'height:14px'}),details);
  if(r.notes)wrap.appendChild(h('div',null,h('div',{style:'height:14px'}),h('h2',{text:'Their notes'}),h('div',{class:'group'},h('div',{class:'note',text:r.notes}))));
  var msg=h('textarea',{class:'fta',id:'rq-msg',maxlength:'1500',placeholder:'Optional message that goes in the email, for example your question or the time window we can offer'});
  if(d&&d.message)msg.value=d.message;
  var row=h('div',{class:'decide'});
  [['a','Accept','accepted'],['i','Request more info','info'],['d','Decline','declined']].forEach(function(o){
    var b=h('button',{type:'button',class:'dbtn '+o[0],text:o[1]});
    b.addEventListener('click',function(){decide(r,o[2],msg.value);});row.appendChild(b);
  });
  wrap.appendChild(h('div',null,h('div',{style:'height:14px'}),h('h2',{text:d?'Change your decision':'Decide'}),h('div',{class:'group'},h('div',{class:'frow'},msg,h('div',{style:'height:12px'}),row)),
    h('div',{class:'s mut',style:'padding:8px 16px 0',text:'Clicking a button saves your decision to Linear and opens a pre-written email in Outlook. You press send.'})));
  if(r.url)wrap.appendChild(h('div',{class:'btnline',style:'padding:0 2px'},abtn('Open in Linear',r.url,true)));
  var mp=h('div',{id:'rq-mail'});
  wrap.appendChild(mp);
  if(d&&(showMail||d.status)){
    mp.appendChild(h('div',{style:'height:14px'}));mp.appendChild(h('h2',{text:'Email'}));
    mp.appendChild(mailPanel(r,d));
  }
  mount(wrap);
}
async function decide(r,status,text){
  var d=cleanDec({status:status,message:text,at:new Date().toISOString()});
  openMail(composeMail(r,d));
  var prev=r.dec,prevType=r.statusType;
  r.dec=d;r.statusType={accepted:'completed',declined:'canceled',info:'started'}[status];
  renderReqSheet(r,true);renderFlights();
  try{
    if(!mcpNs)mcpNs=await claude.use('mcp');
    await mcpNs.callTool(SERVER,'save_issue',{id:r.id,state:{accepted:'Done',declined:'Canceled',info:'In Progress'}[status],description:reqDesc(r,d)});
    toast('Decision saved to Linear');
  }catch(e){
    r.dec=prev;r.statusType=prevType;
    showMsg('The email was prepared, but the decision could not be saved to Linear. Try again.',true);
    if(sheet.open&&sheet.mode==='request'&&rqSel===r.id)renderReqSheet(r,false);
  }
  renderFlights();
}
function doAct(a,b){
  var ic=b.querySelector('.chk')||b,rect=ic.getBoundingClientRect();closeNavMenu();
  if(a==='report')openReport(wkey(weekStart(new Date())),b);
  else if(a==='request')flyToForm(b,rect);else if(a==='signin')openSignIn(b);else if(a==='feedback')openFeedbackForm(b);
  else if(a==='signout'){setOps(false);toast('Signed out of flight ops');}
}
function initFlights(){
  document.querySelectorAll('[data-act]').forEach(function(b){b.addEventListener('click',function(){doAct(b.getAttribute('data-act'),b);});});
  $('rq-q').addEventListener('input',renderRequests);
  $('rq-back').addEventListener('click',function(){showPage('main')});
  $('rq-out').addEventListener('click',function(){setOps(false);toast('Signed out of flight ops')});
  $('fb-q').addEventListener('input',renderFeedback);
  $('fb-back').addEventListener('click',function(){showPage('main')});
  $('fb-out').addEventListener('click',function(){setOps(false);toast('Signed out of flight ops')});
  if(lsGet(OPS_KEY)==='1')setOps(true);
  setInterval(function(){if(opsIn&&!document.hidden){loadRequests();loadFeedback();}},60000);
}

/* ---------- 2.0: race rings, motion, quick search, swipe ---------- */
function noMotion(){return !!(window.matchMedia&&window.matchMedia('(prefers-reduced-motion: reduce)').matches);}
function skeletonGroup(n){
  var g=h('div',{class:'group','aria-hidden':'true'});
  for(var i=0;i<n;i++)g.appendChild(h('div',{class:'row'},h('div',{class:'sk sk-dot'}),h('div',{class:'grow'},h('div',{class:'sk sk-line',style:'width:'+(46+((i*17)%34))+'%'}),h('div',{class:'sk sk-line s',style:'width:'+(24+((i*13)%26))+'%'}))));
  return g;
}

/* rings: loading shimmer, a slow drone race, count-up, glow and confetti */
function ringView(rs,rings,pct,vd,above){return {rs:rs,rings:rings,pct:pct,vd:vd,above:above,raced:false,pending:false,racing:false,visible:false,io:null,last:null};}
function setPct(v,val,w){
  v.pct.className='pct'+(w.score>=100?' sm':'');v.pct.textContent='';
  v.pct.appendChild(document.createTextNode(String(val)));v.pct.appendChild(h('small',{text:'%'}));
}
function showAbove(v,w,pop){
  var on=w.score>100;v.above.hidden=!on;
  if(on){v.above.textContent='+'+(w.score-100)+'% above target';v.above.classList.remove('pop');if(pop){void v.above.offsetWidth;v.above.classList.add('pop');}}
}
function ringTargets(w){return [w.rows.val.frac,w.rows.dev.frac,w.rows.proj.active?w.rows.proj.frac:0,Math.min(1,w.bonus/100)];}
function paintRings(v,w,isCur,opts){
  opts=opts||{};
  var T=ringTargets(w);
  v.last={w:w,isCur:isCur,T:T};
  if(!data.loaded){
    v.rings.classList.add('loading');v.rings.classList.remove('glow');
    v.rs.prime(T);setPct(v,0,w);v.vd.textContent='Reading Linear…';v.above.hidden=true;return;
  }
  v.rings.classList.remove('loading');
  if(opts.race){v.rs.cancel();v.racing=false;v.pending=false;v.raced=false;}
  if(!v.raced&&!noMotion()){
    v.raced=true;v.pending=true;
    v.rs.prime(T);setPct(v,0,w);v.vd.textContent='';v.above.hidden=true;v.rings.classList.remove('glow');
    watchRings(v);return;
  }
  if(v.pending||v.racing){v.rs.track(T);return;}
  v.raced=true;
  v.rs.release();v.rs.setAll(T);setPct(v,w.score,w);v.vd.textContent=verdict(w,isCur);showAbove(v,w,false);
  v.rings.classList.toggle('glow',w.score>=100);
}
function watchRings(v){
  if(!('IntersectionObserver' in window)){v.visible=true;goRace(v);return;}
  if(!v.io){
    v.io=new IntersectionObserver(function(es){var e=es[es.length-1];v.visible=e.isIntersecting&&e.intersectionRatio>=.3;if(v.visible)goRace(v);},{threshold:[0,.3,.6,1]});
    v.io.observe(v.rings);
  }else if(v.visible)goRace(v);
}
function goRace(v){
  if(!v.pending)return;
  v.pending=false;v.racing=true;
  v.rs.race(function(){return v.last.T},function(p){setPct(v,Math.round(v.last.w.score*p),v.last.w)},function(){
    v.racing=false;var L=v.last;
    setPct(v,L.w.score,L.w);v.vd.textContent=verdict(L.w,L.isCur);showAbove(v,L.w,true);
    v.rings.classList.toggle('glow',L.w.score>=100);
    if(v.onDone)v.onDone();
  });
}
/* gear spin, theme sweep, card to sheet zoom, week slide, sent animation */
function themeSweep(apply,btn){
  if(noMotion()||typeof document.startViewTransition!=='function'||!btn){apply();return;}
  var r=btn.getBoundingClientRect(),x=r.left+r.width/2,y=r.top+r.height/2,end=Math.hypot(Math.max(x,window.innerWidth-x),Math.max(y,window.innerHeight-y)),t;
  try{t=document.startViewTransition(apply);}catch(e){apply();return;}
  t.ready.then(function(){
    document.documentElement.animate({clipPath:['circle(0px at '+x+'px '+y+'px)','circle('+end+'px at '+x+'px '+y+'px)']},{duration:380,easing:'cubic-bezier(.4,0,.2,1)',pseudoElement:'::view-transition-new(root)'});
  }).catch(function(){});
}
function zoomFrom(op){
  if(noMotion()||!op||!op.classList||!op.classList.contains('wk'))return;
  var ov=$('overlay'),sh=ov.querySelector('.sheet');if(!sh||!sh.animate)return;
  var r0=op.getBoundingClientRect();if(!r0.width)return;
  sh.classList.add('zoomin');
  var r1=sh.getBoundingClientRect();if(!r1.width){sh.classList.remove('zoomin');return;}
  var s=Math.max(.14,Math.min(1,r0.width/r1.width)),dx=(r0.left+r0.width/2)-(r1.left+r1.width/2),dy=(r0.top+r0.height/2)-(r1.top+r1.height/2);
  var a=sh.animate([{transform:'translate('+dx+'px,'+dy+'px) scale('+s+')',opacity:0},{opacity:1,offset:.3},{transform:'none',opacity:1}],{duration:300,easing:'cubic-bezier(.2,.8,.2,1)'});
  a.onfinish=a.oncancel=function(){sh.classList.remove('zoomin');};
  if(ov.animate)ov.animate([{opacity:0},{opacity:1}],{duration:320,easing:'ease-out'});
}
function slideBody(n){
  if(noMotion())return;var b=$('sheet-body');if(!b.animate)return;
  b.animate([{opacity:0,transform:'translateX('+(n>0?28:-28)+'px)'},{opacity:1,transform:'none'}],{duration:280,easing:'cubic-bezier(.2,.8,.2,1)'});
}
function bigCheck(){
  var s=sv('svg',{viewBox:'0 0 52 52',class:'bigcheck','aria-hidden':'true'});
  s.appendChild(sv('circle',{cx:'26',cy:'26',r:'23',class:'bc-c'}));
  s.appendChild(sv('path',{d:'M15 27l8 8 15-17',class:'bc-p'}));
  return s;
}
function sentFX(btn,form){
  return new Promise(function(res){
    if(noMotion()||!form||!form.animate){res();return;}
    var a=form.animate([{opacity:1,transform:'none'},{opacity:0,transform:'translateY(-6px)'}],{duration:180,easing:'ease-in',fill:'forwards'});
    a.onfinish=function(){a.cancel();res();};a.oncancel=function(){res();};
  });
}


/* quick search (Ctrl+K or the magnifier) */
var srch=null;
function qicon(k){
  var d=h('div',{class:'chk'+(k==='obj'?'':' mp')}),s=sv('svg',{viewBox:'0 0 24 24','aria-hidden':'true'});
  if(k==='week'){s.appendChild(sv('rect',{x:'4',y:'5',width:'16',height:'15',rx:'3'}));s.appendChild(sv('path',{d:'M8 3v4M16 3v4M4 10h16'}));}
  else if(k==='obj')s.appendChild(sv('path',{d:'M6 12.5l4 4 8-9'}));
  else if(k==='plane')s.appendChild(sv('path',{d:'M21 4L3 11l7 3 3 7z'}));
  else if(k==='mission'){s.appendChild(sv('path',{d:'M9 4h6v3H9zM7 6H6a2 2 0 0 0-2 2v10a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8a2 2 0 0 0-2-2h-1'}));}
  else s.appendChild(sv('path',{d:'M5 12h14M13 6l6 6-6 6'}));
  d.appendChild(s);return d;
}
/* smart search: nothing is listed until you type; matches words, endings, typos and related topics */
var SRCH_STOP={a:1,an:1,the:1,of:1,to:1,in:1,on:1,for:1,and:1,or:1,my:1,me:1,i:1,we:1,you:1,do:1,does:1,how:1,what:1,where:1,when:1,can:1,is:1,are:1,it:1,this:1,that:1,with:1,at:1,by:1,from:1,please:1,show:1,find:1,get:1,go:1};
var SRCH_MAIL='west@askaridefense.com';
function srchToks(s){return norm(s).replace(/[^a-z0-9]+/g,' ').trim().split(' ').filter(function(w){return w&&!SRCH_STOP[w];});}
function srchLev(a,b,max){
  if(Math.abs(a.length-b.length)>max)return max+1;
  var prev=[],prev2=[],i,j;for(j=0;j<=b.length;j++)prev[j]=j;
  for(i=1;i<=a.length;i++){
    var cur=[i],lo=i;
    for(j=1;j<=b.length;j++){
      var v=Math.min(prev[j]+1,cur[j-1]+1,prev[j-1]+(a.charAt(i-1)===b.charAt(j-1)?0:1));
      if(i>1&&j>1&&a.charAt(i-1)===b.charAt(j-2)&&a.charAt(i-2)===b.charAt(j-1))v=Math.min(v,prev2[j-2]+1);
      cur[j]=v;if(v<lo)lo=v;
    }
    if(lo>max)return max+1;
    prev2=prev;prev=cur;
  }
  return prev[b.length];
}
function srchWord(t,words){
  var best=0;
  for(var i=0;i<words.length;i++){
    var w=words[i];
    if(w===t)return 3;
    if(t.length>=2&&w.indexOf(t)===0){if(best<2.4)best=2.4;continue;}
    if(t.length>=3&&w.indexOf(t)>0){if(best<1.4)best=1.4;continue;}
    if(t.length>=4&&best<1){
      var m2=(t.length>=5&&t.charAt(0)===w.charAt(0)&&w.length>t.length)?2:1;
      if(srchLev(t,w,m2)<=m2||srchLev(t,w.slice(0,t.length),1)<=1)best=1;
    }
  }
  return best;
}
// How well the typed words fit a title and its other text. "all" means every typed word found something.
function srchScore(tokens,title,rest){
  var tw=srchToks(title),rw=srchToks(rest),total=0,hits=0;
  tokens.forEach(function(t){
    var m=Math.max(srchWord(t,tw)*1.4,srchWord(t,rw));
    if(m>0)hits++;total+=m;
  });
  return {s:total,all:hits===tokens.length,hits:hits};
}
function searchItems(qraw){
  var tokens=srchToks(qraw);
  if(norm(qraw).length<2||!tokens.length)return [];
  var direct=[],rel=[];
  var cat=[
    ['Weekly log','Back to the weekly view','page',function(){showPage('main');},'home weekly log week score rings progress efficiency target goal percent dashboard overview'],
        ['Mission Notes','Test cards and mission pages','mission',function(){showPage('missions');},'test card testcard go no-go nogo briefing checklist preflight mission missions notes plan planning planner validation development dev upcoming past schedule packout notes debrief checklist'],
    ['Weather & Airspace','Check before you fly: weather, METARs and TFRs','page',function(){showPage('weather');},'weather wx metar taf tfr notam airspace wind gust gusts forecast rain thunderstorm visibility ceiling temperature fly clear go restriction restrictions flight faa nws alerts'],
    ['Equipment','Batteries and the flight test van','page',function(){showPage('equipment');},'equipment battery batteries lipo charge cycles cell mah van inventory gear outfitting'],
    ['Library','Policies, manuals, test sites and checklists','page',function(){showPage('library');},'library documents docs policy policies manual manuals test site sites checklist checklists sop procedure procedures reference regulation'],
    ['Completed objectives','Every objective, with its ASK number','obj',function(){showPage('done');},'completed objectives done finished history ask accomplishments list'],
    ['Request a flight','Open the request form','plane',function(){openRequestForm($('open-search'));},'request flight schedule fly flying book test day urgency requestor submit'],
    ['Send feedback','Anonymous, no name needed','page',function(){openFeedbackForm($('open-search'));},'feedback question questions concern concerns idea suggestion anonymous comment complaint contact help'],
    ['Settings','Targets, points and options','page',function(){$('open-settings').click();},'settings targets points workdays options limits preferences config']
  ];
  if(opsIn){
    cat.push(['Flight requests','Requests waiting for a decision','plane',function(){showPage('requests');},'requests flight requests approve accept decline decision pending inbox admin']);
    cat.push(['Feedback board','Anonymous feedback, questions and concerns','page',function(){showPage('feedback');},'feedback board anonymous messages read admin']);
  }else cat.push(['Flight ops sign in','For flight ops personnel only','page',function(){$('open-signin').click();},'sign in signin login log admin flight ops password']);
  cat.forEach(function(c){
    var r=srchScore(tokens,c[0],c[1]+' '+c[4]);
    if(r.all)direct.push({g:'Go to',t:c[0],s:c[1],k:c[2],run:c[3],sc:r.s+3});
    else if(r.hits>0)rel.push({g:'Related',t:c[0],s:c[1],k:c[2],run:c[3],sc:r.s,rel:true});
  });
  var cur=weekStart(new Date()),first=earliestWeek(),ws=[],d=cur;
  while(d.getTime()>=first.getTime()&&ws.length<150){ws.push(d);d=addDays(d,-7);}
  var shown=0;
  ws.forEach(function(w0){
    if(shown>=5)return;
    var isNow=w0.getTime()===cur.getTime(),label='Week of '+range(w0);
    var r=srchScore(tokens,label,w0.toLocaleDateString(undefined,{month:'long',day:'numeric',year:'numeric'})+(isNow?' this week current':''));
    if(!r.all)return;
    var c=compute(w0);shown++;
    direct.push({g:'Weeks',t:label+(isNow?' · this week':''),s:c.score+'% · '+plural(c.doneCount,'objective')+' · '+plural(c.rows.val.actual+c.rows.dev.actual,'mission'),k:'week',sc:r.s,run:function(){openWeek(wkey(w0),$('open-search'));}});
  });
  var dc=0;
  libDocs().forEach(function(x){
    if(dc>=5)return;var nm=splitStatus(x.d.title).name,cl=LIB_CATS.filter(function(c){return c[0]===x.c;})[0][1];
    var r=srchScore(tokens,nm,cl);if(!r.all)return;dc++;
    direct.push({g:'Library',t:nm,s:cl,k:'page',sc:r.s,run:function(){openDoc(x.d,$('open-search'));}});
  });
  var bc=0;
  eq.rows.forEach(function(r0){
    if(bc>=5)return;var r=srchScore(tokens,r0.name,r0.cap+' battery batteries '+BAT_LBL[r0.status]);if(!r.all)return;bc++;
    direct.push({g:'Batteries',t:r0.name,s:r0.cap+' · '+BAT_LBL[r0.status],k:'page',sc:r.s,run:function(){showPage('equipment');eq.tab='bat';setTimeout(function(){openBat(r0,$('open-search'));},120);}});
  });
  var mc=0;
  data.missions.slice().sort(function(a,b){return b.date-a.date}).forEach(function(m){
    if(mc>=6)return;
    var ds=m.date.toLocaleDateString(undefined,{weekday:'short',month:'short',day:'numeric',year:'numeric'});
    var r=srchScore(tokens,missionName(m.title),(m.kind||'')+' '+ds+' '+m.date.toLocaleDateString(undefined,{month:'long',day:'numeric'})+' mission');
    if(!r.all)return;
    mc++;direct.push({g:'Missions',t:missionName(m.title),s:ds+(isPlanned(m)?' · Planned':''),k:'mission',sc:r.s,run:function(){openMission(m.id,$('open-search'));}});
  });
  var oc=0;
  allObjectives().forEach(function(o){
    if(oc>=6)return;
    var r=srchScore(tokens,o.title,(o.id||'')+' objective');if(!r.all)return;
    oc++;direct.push({g:'Objectives',t:o.title,s:(o.id||'Not in Linear yet')+(o.week?' · week of '+range(o.week):''),k:'obj',sc:r.s,run:function(){showPage('done');var di=$('done-q');di.value=o.title;renderDone();}});
  });
  // groups in order of their best match, best match first inside each group
  var top={};direct.forEach(function(it){if(!(it.g in top)||it.sc>top[it.g])top[it.g]=it.sc;});
  direct.sort(function(a,b){return (top[b.g]-top[a.g])||(a.g<b.g?-1:a.g>b.g?1:0)||(b.sc-a.sc);});
  var out=direct.slice(0,16);
  if(direct.length<5){
    var seen={};out.forEach(function(it){seen[it.t]=1;});
    rel.sort(function(a,b){return b.sc-a.sc;}).forEach(function(it){if(!seen[it.t]&&out.length<direct.length+4){seen[it.t]=1;out.push(it);}});
  }
  return out;
}
function buildSearch(){
  var s={sel:0,items:[]};
  s.inp=h('input',{type:'search',class:'search',id:'q-input',placeholder:'Search missions, equipment, documents, weeks','aria-label':'Search',autocomplete:'off',spellcheck:'false'});
  s.list=h('div',{class:'qlist',role:'listbox','aria-label':'Results'});
  s.el=h('div',{class:'set'},s.inp,h('div',{style:'height:14px'}),s.list,h('div',{class:'s mut qhint',text:'Up and down to move · Enter to open · Esc to close'}));
  s.inp.addEventListener('input',function(){s.sel=0;renderSearch();});
  s.inp.addEventListener('keydown',function(e){
    if(e.key==='ArrowDown'){e.preventDefault();moveSel(1);}
    else if(e.key==='ArrowUp'){e.preventDefault();moveSel(-1);}
    else if(e.key==='Enter'){e.preventDefault();var it=s.items[s.sel];if(it)runItem(it);}
  });
  return s;
}
function moveSel(n){
  if(!srch||!srch.items.length)return;
  srch.sel=(srch.sel+n+srch.items.length)%srch.items.length;paintSel(true);
}
function paintSel(scroll){
  var rows=srch.list.querySelectorAll('.sr');
  for(var i=0;i<rows.length;i++){var on=i===srch.sel;rows[i].setAttribute('aria-selected',String(on));if(on&&scroll&&rows[i].scrollIntoView)rows[i].scrollIntoView({block:'nearest'});}
}
function runItem(it){closeSheet();setTimeout(it.run,30);}
function renderSearch(){
  if(!srch)return;
  var qv=srch.inp.value,typed=norm(qv).length>=2;
  srch.items=searchItems(qv);srch.list.textContent='';
  if(!typed){
    srch.list.appendChild(h('div',{class:'group'},h('div',{class:'row'},h('div',{class:'grow s mut',text:'Start typing to search. Try a mission, a battery number, a policy, a week or a topic like wind or checklist.'}))));
    return;
  }
  if(!srch.items.length){
    var mail=h('a',{class:'qmail',href:'mailto:'+SRCH_MAIL,rel:'noopener',text:SRCH_MAIL});
    srch.list.appendChild(h('div',{class:'group qnone'},h('div',{class:'row'},h('div',{class:'grow'},
      h('div',{class:'t',text:'No results for \u201c'+qv.trim().slice(0,60)+'\u201d'}),
      h('div',{class:'s mut',text:(data.loaded?'':'Linear is still loading, so try again in a moment. ')+'For questions, email '}, mail,h('span',{text:'.'}))))));
    return;
  }
  var g=null,lastG=null;
  srch.items.forEach(function(it,i){
    if(it.g!==lastG){lastG=it.g;srch.list.appendChild(h('h2',{class:'gh',text:it.g}));g=h('div',{class:'group'});srch.list.appendChild(g);}
    var b=h('button',{type:'button',class:'logrow sr',role:'option','aria-selected':String(i===srch.sel)},qicon(it.k),h('div',{class:'logmain'},h('div',{class:'t',text:it.t}),h('div',{class:'s',text:it.s})),h('div',{class:'chev','aria-hidden':'true',text:'›'}));
    b.addEventListener('click',function(){runItem(it);});
    b.addEventListener('mousemove',function(){if(srch.sel!==i){srch.sel=i;paintSel(false);}});
    g.appendChild(b);
  });
}
function searchPop(op){
  if(noMotion())return;
  var rows=document.querySelectorAll('#overlay .sr');
  for(var i=0;i<rows.length&&i<8;i++)rows[i].animate([{opacity:0,transform:'translateY(4px)'},{opacity:1,transform:'none'}],{duration:180,delay:i*18,easing:'ease-out',fill:'backwards'});
}
function openSearch(opener){
  if(sheet.open&&sheet.mode==='search'){closeSheet();return;}
  if(sheet.open)closeSheet();
  if(!srch)srch=buildSearch();
  srch.inp.value='';srch.sel=0;
  sheet.mode='search';$('sheet-title').textContent='Search';$('sh-nav').style.visibility='hidden';
  mount(srch.el);renderSearch();show(opener||$('open-search'));
  searchPop(opener||$('open-search'));
  setTimeout(function(){srch.inp.focus();},50);
}
$('open-search').addEventListener('click',function(e){openSearch(e.currentTarget);});
document.addEventListener('keydown',function(e){if((e.ctrlKey||e.metaKey)&&!e.shiftKey&&!e.altKey&&(e.key==='k'||e.key==='K')){e.preventDefault();openSearch();}});

/* swipe: left and right between weeks, months and pages on touch screens */
(function(){
  var sx=0,sy=0,st=0,tg=null,on=false;
  document.addEventListener('touchstart',function(e){
    if(e.touches.length!==1){on=false;return;}
    var t=e.touches[0];sx=t.clientX;sy=t.clientY;st=Date.now();tg=e.target;on=true;
  },{passive:true});
  document.addEventListener('touchend',function(e){
    if(!on)return;on=false;
    var t=e.changedTouches[0],dx=t.clientX-sx,dy=t.clientY-sy;
    if(Date.now()-st>700||Math.abs(dx)<70||Math.abs(dx)<Math.abs(dy)*1.6)return;
    var el=tg&&tg.closest?tg:null;
    if(el&&el.closest('input,textarea,select,.rqseg,.mailbox,details[open]'))return;
    var dir=dx<0?1:-1;
    if(sheet.open){if(sheet.mode==='week')stepWeek(dir);return;}
    if(el&&el.closest('#wk-grid')){var b=$(dir>0?'wk-next':'wk-prev');if(b&&!b.disabled)b.click();return;}
    if(el&&el.closest('.wrap')){
      var order=PAGE_ORDER.filter(function(p){return (p!=='requests'&&p!=='feedback')||opsIn;}),i=order.indexOf(page)+dir;
      if(i>=0&&i<order.length)showPage(order[i]);
    }
  },{passive:true});
})();

/* home: workspace shortcuts with live status, built from the menu so the two never disagree */
function renderMods(){
  var box=$('mods');if(!box)return;
  box.textContent='';
  // The home page shows only the four things most people come for. Everything else lives in the menu.
  var T=[['[data-act="request"]','cta'],['[data-nav="weather"]','teal'],['[data-nav="missions"]','blue'],['[data-act="feedback"]','purple']];
  T.forEach(function(x){
    var src=document.querySelector('#navmenu '+x[0]);if(!src)return;
    var ic=src.querySelector('.chk svg'),t=src.querySelector('.t'),sub=src.querySelector('.s'),n=src.querySelector('.logpct');
    var nav=src.getAttribute('data-nav'),act=src.getAttribute('data-act');
    var st=sub?sub.textContent:'';if(x[2]==='guest'&&!st)st='For flight ops personnel only';
    var b=h('button',{type:'button',class:'mtile'+(x[1]==='cta'?' cta':''),style:x[1]==='cta'?'':'--c:var(--'+x[1]+')'},
      h('div',{class:'mt-top'},h('span',{class:'mt-ic','aria-hidden':'true'},ic?ic.cloneNode(true):null),x[2]==='ops'?h('span',{class:'mt-badge',text:'Flight ops'}):null),
      n&&n.textContent?h('div',{class:'mt-n',text:n.textContent}):null,
      h('div',{class:'mt-t',text:t?t.textContent:''}),
      st?h('div',{class:'mt-s',text:st}):null);
    if(x[2]==='ops')b.setAttribute('data-opsin','');
    if(x[2]==='guest')b.setAttribute('data-opsout','');
    b.addEventListener('click',function(){if(nav)showPage(nav);else doAct(act,b);});
    box.appendChild(b);
  });
}


/* ---------- weather and airspace: live data, read by the desktop app ---------- */
var WXN=(window.native&&window.native.wxSearch)?window.native:null;
var wx={loc:null,cands:null,conds:null,air:null,cLoad:false,aLoad:false,cErr:'',aErr:'',stamp:0,sel:0,when:'now',searching:false,msg:'',token:0,sTok:0};
var WX_LOC='foh-wx-loc',WX_REC='foh-wx-recent',WX_H0=7,WX_H1=19;
var WX_L={metar:'https://aviationweather.gov/',tfr:'https://tfr.faa.gov/',notam:'https://notams.aim.faa.gov/notamSearch/',brief:'https://www.1800wxbrief.com/',app:'https://github.com/west-afk/Askari-Flight-Test-Apps'};

function wxErrText(e){var m=String((e&&e.message)||e||'');var r=/(?:^|Error: )([a-z_]+)\|([\s\S]*)$/.exec(m);return r?r[2]:'Something went wrong. Try again.';}
function wxTime(t){try{return new Date(t).toLocaleTimeString([],{hour:'numeric',minute:'2-digit'});}catch(e){return '';}}
function wxZ(iso){if(!iso)return '—';var d=new Date(iso);if(isNaN(d.getTime()))return '—';return d.toLocaleString('en-US',{month:'short',day:'numeric',hour:'2-digit',minute:'2-digit',hourCycle:'h23',timeZone:'UTC'}).replace(', ',' ')+'Z';}
function wxFt(n){return n==null?'—':(n===0?'SFC':n.toLocaleString('en-US')+' ft');}
function wxVisNum(s){
  if(s==null)return null;s=String(s).replace(/[+M]/g,'').trim();
  var m=/^(\d+)\s+(\d+)\/(\d+)$/.exec(s);if(m)return +m[1]+(+m[2]/+m[3]);
  m=/^(\d+)\/(\d+)$/.exec(s);if(m)return +m[1]/+m[2];
  var n=parseFloat(s);return isFinite(n)?n:null;
}
function wxMph(kt){return Math.round(kt*1.151);}
function wxHourLbl(iso){var hh=+String(iso).slice(11,13);return (hh%12||12)+(hh<12?' AM':' PM');}
function wxLink(url,text){return h('a',{class:'abtn',href:url,target:'_blank',rel:'noopener noreferrer',text:text});}
function wxSection(title,node){return node?h('section',{class:'wxc'},h('h2',{class:'wxh',text:title}),node):null;}
function wxNote(text,cls){return h('div',{class:'group'},h('div',{class:'row'},h('div',{class:'grow s '+(cls||'mut'),text:text})));}

/* saved places */
function wxLoadSaved(){try{var s=JSON.parse(lsGet(WX_LOC)||'null');if(s&&isFinite(s.lat)&&isFinite(s.lon)&&s.name)wx.loc={name:String(s.name),detail:String(s.detail||''),lat:+s.lat,lon:+s.lon};}catch(e){}}
function wxRecent(){try{var a=JSON.parse(lsGet(WX_REC)||'[]');return Array.isArray(a)?a.filter(function(x){return x&&isFinite(x.lat)&&isFinite(x.lon)&&x.name;}).slice(0,6):[];}catch(e){return [];}}
function wxRemember(loc){
  var a=wxRecent().filter(function(x){return !(Math.abs(x.lat-loc.lat)<0.001&&Math.abs(x.lon-loc.lon)<0.001);});
  a.unshift({name:loc.name,detail:loc.detail||'',lat:loc.lat,lon:loc.lon});
  lsSet(WX_REC,JSON.stringify(a.slice(0,6)));lsSet(WX_LOC,JSON.stringify(loc));
}

/* searching and loading */
function wxSearch(q){
  if(!WXN)return;sugClose();q=String(q||'').trim();
  if(!q){wx.msg='Type a town, county, city, state, ZIP code or airport code.';renderWeather();return;}
  var tk=++wx.sTok;wx.searching=true;wx.msg='';wx.cands=null;renderWeather();
  WXN.wxSearch(q).then(function(r){
    if(tk!==wx.sTok)return;wx.searching=false;
    if(r.length===1)wxSelect(r[0]);else{wx.cands=r;renderWeather();}
  },function(e){if(tk!==wx.sTok)return;wx.searching=false;wx.msg=wxErrText(e);renderWeather();});
}
function wxSelect(c){
  sugClose();
  wx.loc={name:c.name,detail:c.detail||'',lat:c.lat,lon:c.lon};
  wx.cands=null;wx.conds=null;wx.air=null;wx.cErr='';wx.aErr='';wx.msg='';wx.sel=0;wx.when='now';wx.stamp=0;
  wxRemember(wx.loc);$('wx-q').value='';wxFetch();
}
function wxFetch(){
  var loc=wx.loc;if(!WXN||!loc)return;
  var tk=++wx.token;wx.cLoad=true;wx.aLoad=true;wx.cErr='';wx.aErr='';renderWeather();
  WXN.wxConditions(loc.lat,loc.lon).then(function(r){
    if(tk!==wx.token)return;wx.conds=r;wx.cLoad=false;wx.stamp=Date.now();renderWeather();
  },function(e){if(tk!==wx.token)return;wx.conds=null;wx.cLoad=false;wx.cErr=wxErrText(e);renderWeather();});
  WXN.wxAirspace(loc.lat,loc.lon,'').then(function(r){
    if(tk!==wx.token)return;wx.air=r;wx.aLoad=false;renderWeather();
  },function(e){if(tk!==wx.token)return;wx.air=null;wx.aLoad=false;wx.aErr=wxErrText(e);renderWeather();});
}
function wxIntro(){var g=$('wx-glyph');if(!g)return;g.classList.remove('go');void g.getBoundingClientRect();g.classList.add('go');}
function openWeather(){
  wxIntro();
  if(!wx.loc)wxLoadSaved();
  renderWeather();
  if(WXN&&wx.loc&&!wx.cLoad&&(!wx.conds||Date.now()-wx.stamp>600000))wxFetch();
}
setInterval(function(){if(WXN&&page==='weather'&&!document.hidden&&wx.loc&&!wx.cLoad&&Date.now()-wx.stamp>600000)wxFetch();},60000);

/* which hours the check covers: right now plus 3 hours, or one future day from 7 AM to 7 PM at the place */
function wxHourly(){var c=wx.conds;return c&&c.hourly&&c.hourly.ok?c.hourly.data:[];}
function wxDays(){
  var hr=wxHourly();if(!hr.length)return [];
  var today=String(hr[0].start).slice(0,10),map={},order=[];
  hr.forEach(function(p){
    var k=String(p.start).slice(0,10),hh=+String(p.start).slice(11,13);
    if(k===today||hh<WX_H0||hh>=WX_H1)return;
    if(!map[k]){map[k]={key:k,hours:[]};order.push(k);}
    map[k].hours.push(p);
  });
  return order.slice(0,7).map(function(k){
    var d=k.split('-'),dt=new Date(+d[0],+d[1]-1,+d[2]);
    map[k].label=dt.toLocaleDateString([],{weekday:'short',day:'numeric'});
    map[k].long=dt.toLocaleDateString([],{weekday:'long',month:'long',day:'numeric'});
    return map[k];
  });
}
function wxWindow(){
  var now=Date.now();
  if(wx.when!=='now'){
    var day=wxDays().filter(function(d){return d.key===wx.when;})[0];
    if(day){
      var f=day.hours[0],l=day.hours[day.hours.length-1],a=Date.parse(f.start),b=Date.parse(l.start)+3600e3;
      return {future:true,a:a,b:b,tA:a,tB:b,hours:day.hours,day:day,label:day.long+', 7 AM to 7 PM at the location'};
    }
    if(wxHourly().length)wx.when='now';
  }
  var hrs=wxHourly().filter(function(p){var s=Date.parse(p.start);return s+3600e3>now&&s<now+3*3600e3;});
  return {future:false,a:now,b:now+3*3600e3,tA:now,tB:now+12*3600e3,hours:hrs,label:'Right now and the next 3 hours'};
}
function wxAlertsFor(w,cc){
  var c=cc||wx.conds;if(!c||!c.alerts.ok)return [];
  return c.alerts.data.filter(function(x){var s=x.effective?Date.parse(x.effective):0,e=x.ends?Date.parse(x.ends):Infinity;return s<=w.b&&e>=w.a;});
}

/* the flight check: every reason is listed, and the worst one sets the banner */
function wxWindText(sust,gust){
  if(sust!=null&&gust&&gust>sust)return sust+' mph, gusting '+gust+' mph';
  if(sust==null&&gust)return 'gusts to '+gust+' mph';
  if(sust===0&&!gust)return 'calm';
  return sust+' mph';
}
function wxVerdict(w,X){
  X=X||wx;
  var L={caution:cfg.wxWind,stop:cfg.wxStop,vis:cfg.wxVis,ceil:cfg.wxCeil},R=[],c=X.conds,a=X.air;
  if((!c&&!X.cErr)||(!a&&!X.aErr))return {lvl:'wait',R:R,L:L};
  function add(l,t){R.push({l:l,t:t});}
  function wind(sust,gust,what){
    if(sust==null&&gust==null){add('caution',what+': wind not reported');return;}
    var top=Math.max(sust||0,gust||0),txt=what+': '+wxWindText(sust,gust);
    if(top>L.stop)add('stop',txt+'. Above the '+L.stop+' mph limit');
    else if(top>L.caution)add('caution',txt+'. Over '+L.caution+' mph');
    else add('ok',txt);
  }
  if(!c){add('caution','Weather could not be loaded'+(X.cErr?': '+X.cErr:''));}
  else{
    if(!w.future){
      if(!c.metar.ok)add('caution','Airport weather (METAR) is unavailable: '+c.metar.error);
      else{
        var m=c.metar.data[Math.min(X.sel||0,c.metar.data.length-1)],who=m.id+' ('+m.distNm+' nm '+m.dir+')';
        if(m.ageMin==null||m.ageMin>90)add('caution',who+' report is '+(m.ageMin==null?'undated':m.ageMin+' minutes old'));
        if(m.wspd==null&&m.vis==null&&!m.cat)add('caution',who+' has no decoded weather. Try another station.');
        else{
          wind(m.wspd==null?null:wxMph(m.wspd),m.wgst?wxMph(m.wgst):null,'Wind at '+m.id);
          var v=wxVisNum(m.vis);
          if(v==null)add('caution','Visibility not reported at '+m.id);
          else if(v<L.vis)add('stop','Visibility '+m.vis+' SM is below the '+L.vis+' SM minimum');
          else if(v<L.vis*1.5)add('caution','Visibility '+m.vis+' SM is close to the '+L.vis+' SM minimum');
          else add('ok','Visibility '+m.vis+' SM');
          if(m.ceilingFt!=null){
            if(m.ceilingFt<L.ceil)add('stop','Ceiling '+m.ceilingFt.toLocaleString('en-US')+' ft is below the '+L.ceil.toLocaleString('en-US')+' ft minimum');
            else if(m.ceilingFt<L.ceil*1.5)add('caution','Ceiling '+m.ceilingFt.toLocaleString('en-US')+' ft is close to the '+L.ceil.toLocaleString('en-US')+' ft minimum');
            else add('ok','Ceiling '+m.ceilingFt.toLocaleString('en-US')+' ft');
          }else add('ok','No cloud ceiling');
          var ph=m.wx||'';
          if(/TS|FC|GR|GS|FZ|PL|SS|DS|VA|\+RA|\+SN/.test(ph))add('stop','Hazardous weather reported: '+ph);
          else if(/RA|SN|DZ|SG|SH|FG|BR|HZ|UP/.test(ph))add('caution','Weather reported: '+ph);
        }
      }
    }else add('note','Visibility and cloud height are not in the forecast data. Check the TAF or a full briefing.');
    if(!c.hourly.ok)add('caution','Hourly forecast is unavailable: '+c.hourly.error);
    else if(!w.hours.length)add('caution','No hourly forecast covers this time.');
    else{
      var ms=0,mg=0,gk=false,pop=0,ts=false,tmin=999,tmax=-999;
      w.hours.forEach(function(p){
        ms=Math.max(ms,p.windMph||0);
        if(p.gustMph!=null){gk=true;mg=Math.max(mg,p.gustMph);}
        pop=Math.max(pop,p.pop||0);
        if(/thunder/i.test(p.short||''))ts=true;
        var t=p.unit==='C'?p.temp*9/5+32:p.temp;if(t<tmin)tmin=t;if(t>tmax)tmax=t;
      });
      wind(ms,gk?mg:null,w.windLbl||(w.future?'Forecast wind':'Forecast wind, next 3 hours'));
      if(!gk)add('note','A gust forecast was not available.');
      if(ts)add('caution','Thunderstorms in the forecast');
      if(pop>=50)add('caution','Precipitation likely ('+pop+'%)');
      if(!ts&&pop<50)add('ok','No significant rain in the forecast');
      if(tmin<32||tmax>100)add('caution','Temperatures of '+Math.round(tmin)+' to '+Math.round(tmax)+' °F are outside the usual battery range');
    }
    if(!c.alerts.ok)add('caution','Weather alerts could not be read');
    else{
      var rel=wxAlertsFor(w,c),GROUND=/flood|hydrolog|rip current|beach|surf|air quality|heat|dense smoke/i;
      var sev=rel.filter(function(x){return (x.severity==='Extreme'||x.severity==='Severe')&&!GROUND.test(x.event);});
      var mod=rel.filter(function(x){return x.severity==='Moderate'||((x.severity==='Extreme'||x.severity==='Severe')&&GROUND.test(x.event));});
      sev.slice(0,4).forEach(function(x){add('stop',x.event+' ('+x.severity.toLowerCase()+')');});
      mod.slice(0,3).forEach(function(x){add('caution',x.event);});
      var hid=Math.max(0,sev.length-4)+Math.max(0,mod.length-3);
      if(hid)add('caution','And '+hid+' more weather alert'+(hid===1?'':'s'));
      if(!sev.length&&!mod.length)add('ok','No significant weather alerts'+(w.future?' yet':''));
    }
  }
  if(!a)add('caution','Temporary flight restrictions could not be read'+(X.aErr?': '+X.aErr:''));
  else{
    var hit=false;
    a.items.forEach(function(t){
      var wins=t.windows||[];
      var ov=wins.length?wins.some(function(x){return (x.start==null||Date.parse(x.start)<=w.tB)&&(x.end==null||Date.parse(x.end)>=w.tA);}):true;
      if(!ov)return;
      var name='TFR '+t.id+' ('+(t.title||t.type)+')'+(t.schedule?', '+t.schedule+' UTC':'');
      if(t.inside){
        if(!w.future&&t.status!=='in_effect')add('caution','Inside '+name+', which has not started yet');else add('stop','Inside '+name);
        hit=true;
      }else if(t.distNm!=null&&t.distNm<=5){add('caution',name+' is '+t.distNm+' nm away');hit=true;}
    });
    var un=a.items.filter(function(t){return t.noDetail||t.noGeometry;}).length;
    if(un)add('caution',un+' TFR notice'+(un===1?'':'s')+' for '+(a.state||'this area')+' cannot be placed on a map. Check the FAA TFR map.');
    if(a.failed)add('caution','Could not read '+a.failed+' of '+a.total+' FAA TFR files');
    var cpAge=a.listAsOf?(Date.now()-Date.parse(a.listAsOf))/60000:0;
    if(cpAge>120)add('caution','The copy of the FAA TFR list is '+(cpAge>2880?Math.round(cpAge/1440)+' days':Math.round(cpAge/60)+' hours')+' old, so new TFRs may be missing. Check the FAA TFR map.');
    if(!hit&&!un&&!a.failed)add('ok','No TFRs within '+a.radiusNm+' nm'+(w.future?' yet':''));
  }
  var lvl='go',rank={stop:0,caution:1,ok:2,note:3};
  R.forEach(function(r){if(r.l==='stop')lvl='stop';else if(r.l==='caution'&&lvl!=='stop')lvl='caution';});
  R.sort(function(x,y){return rank[x.l]-rank[y.l];});
  return {lvl:lvl,R:R,L:L};
}
function wxBanner(w,v){
  var T={go:['Clear to fly','No weather, METAR or TFR conflicts found.','green','✓'],caution:['Proceed with caution','Review these items before you decide.','orange','!'],stop:['Not clear to fly','Do not fly until these are resolved.','red','✕'],wait:['Checking conditions…','Reading weather, METARs and restrictions.','blue','…']}[v.lvl];
  var box=h('div',{class:'wxban','data-l':v.lvl,style:'--c:var(--'+T[2]+')',role:'status','aria-live':'polite'});
  box.appendChild(h('div',{class:'wxb-top'},h('span',{class:'wxb-ic','aria-hidden':'true',text:T[3]}),h('div',null,h('div',{class:'wxb-t',text:T[0]}),h('div',{class:'wxb-s',text:T[1]}))));
  box.appendChild(h('div',{class:'wxb-w',text:w.label}));
  if(v.R.length){
    var ul=h('ul',{class:'wxb-list'});
    v.R.forEach(function(r){ul.appendChild(h('li',{'data-l':r.l},h('i',{'aria-hidden':'true'}),h('span',{text:r.t})));});
    box.appendChild(ul);
  }
  var f=h('div',{class:'wxb-f'});
  f.appendChild(h('div',null,h('b',{text:'NOTAMs are not included. '}),'Check them before every flight.'+(w.future?' Weather alerts and TFRs can appear at short notice, so check again on the day.':'')));
  f.appendChild(h('div',{text:'Limits: proceed with caution above '+v.L.caution+' mph (steady wind or gusts), not clear above '+v.L.stop+' mph, visibility under '+v.L.vis+' SM or a ceiling under '+v.L.ceil.toLocaleString('en-US')+' ft. Flight ops set these in Settings. This is a decision aid, not an authorization.'}));
  box.appendChild(f);
  return box;
}

/* cards */
function wxErr(msg,retry){
  var row=h('div',{class:'row'},h('div',{class:'grow s bad',text:msg}));
  if(retry){var b=h('button',{type:'button',class:'linkbtn',text:'Try again'});b.addEventListener('click',wxFetch);row.appendChild(b);}
  return h('div',{class:'group'},row);
}
function wxAlertsCard(w){
  var rel=wxAlertsFor(w);if(!rel.length)return null;
  var box=h('div',{class:'stack',style:'gap:8px'});
  rel.forEach(function(x){
    var col=(x.severity==='Extreme'||x.severity==='Severe')?'red':x.severity==='Moderate'?'orange':'blue';
    var until=x.ends?'Until '+new Date(x.ends).toLocaleString([],{weekday:'short',hour:'numeric',minute:'2-digit'}):'';
    box.appendChild(h('details',{class:'wxal',style:'--c:var(--'+col+')'},
      h('summary',null,h('div',{class:'wxt-h'},h('b',{text:x.event}),h('span',{class:'wxchip',text:x.severity})),h('div',{class:'wxt-s',text:until+(x.area?(until?' · ':'')+x.area.slice(0,90):'')})),
      h('div',{class:'wxt-b'},h('div',{class:'wxtx',text:(x.headline?x.headline+'\n\n':'')+x.description+(x.instruction?'\n\n'+x.instruction:'')}))));
  });
  return wxSection('Weather alerts',box);
}
function wxMetarCard(){
  var c=wx.conds;
  if(!c)return wx.cLoad?skeletonGroup(3):wxErr(wx.cErr||'Weather could not be loaded.',true);
  if(!c.metar.ok)return wxErr('Airport weather is unavailable: '+c.metar.error,true);
  var list=c.metar.data,m=list[Math.min(wx.sel,list.length-1)],wrap=h('div',{class:'stack',style:'gap:10px'});
  if(list.length>1){
    var sg=h('div',{class:'x-sizes',role:'group','aria-label':'Weather station'});
    list.forEach(function(s,i){
      var b=h('button',{type:'button',class:'tagbtn','aria-pressed':i===wx.sel?'true':'false',text:s.id+' · '+s.distNm+' nm '+s.dir});
      b.addEventListener('click',function(){wx.sel=i;renderWeather();});sg.appendChild(b);
    });
    wrap.appendChild(sg);
  }
  var col={VFR:'green',MVFR:'blue',IFR:'red',LIFR:'purple'}[m.cat]||'';
  var age=m.ageMin==null?'':(m.ageMin<2?'just now':m.ageMin<90?m.ageMin+' min ago':Math.round(m.ageMin/60*10)/10+' hours ago');
  wrap.appendChild(h('div',{class:'wxhead'},
    h('span',{class:'wxcat',style:col?'--c:var(--'+col+')':''},m.cat||'No category'),
    h('div',{class:'grow'},h('b',{text:m.name}),h('div',{class:'s',text:m.distNm+' nm '+m.dir+' of your location'+(m.obsTime?' · observed '+wxTime(m.obsTime)+' ('+age+')':'')}))));
  var cl=m.clouds.length?m.clouds.map(function(k){return /^(CLR|SKC)$/.test(k.cover)?'Clear':k.cover+(k.base!=null?' '+k.base.toLocaleString('en-US')+' ft':'');}).join(', '):'No cloud data';
  var F=function(c1){return Math.round(c1*9/5+32);};
  var cells=[
    ['Wind',m.wspd==null?'—':(m.wspd===0&&!m.wgst?'Calm':(m.wdir==null||m.wdir==='VRB'?'Variable':String(Math.round(+m.wdir)).padStart(3,'0')+'°')+' at '+m.wspd+' kt'+(m.wgst?', gusting '+m.wgst:'')+' ('+wxMph(m.wspd)+(m.wgst?' / '+wxMph(m.wgst):'')+' mph)')],
    ['Visibility',m.vis==null?'—':m.vis+' SM'],
    ['Ceiling',m.ceilingFt==null?'None':m.ceilingFt.toLocaleString('en-US')+' ft'],
    ['Clouds',cl],
    ['Temperature',m.tempC==null?'—':F(m.tempC)+'°F / '+Math.round(m.tempC)+'°C'],
    ['Dew point',m.dewC==null?'—':F(m.dewC)+'°F / '+Math.round(m.dewC)+'°C'],
    ['Altimeter',m.altimInHg==null?'—':m.altimInHg.toFixed(2)+' inHg'],
    ['Weather',m.wx||'None reported']
  ];
  var g=h('div',{class:'wxgrid'});
  cells.forEach(function(x){g.appendChild(h('div',null,h('small',{text:x[0]}),h('b',{text:x[1]})));});
  wrap.appendChild(g);
  if(m.raw)wrap.appendChild(h('div',{class:'wxraw',text:m.raw}));
  return wrap;
}
function wxTfrCard(w){
  var a=wx.air;
  if(!a)return wx.aLoad?skeletonGroup(2):wxErr(wx.aErr||'Restrictions could not be read.',true);
  var box=h('div',{class:'stack',style:'gap:8px'});
  if(!a.items.length)box.appendChild(wxNote('No temporary flight restrictions within '+a.radiusNm+' nm.'));
  a.items.forEach(function(t){
    var live=t.status==='in_effect',up=t.status==='upcoming';
    var col=t.inside?(live?'red':'orange'):(t.distNm!=null&&t.distNm<=25&&live)?'orange':t.status==='unknown'?'muted':'blue';
    var win=t.windows&&t.windows.length?t.windows.map(function(x){return wxZ(x.start)+' to '+wxZ(x.end);}).join('; '):'No dates listed';
    var chip=t.inside?'You are inside':(t.distNm==null?'Location unknown':t.distNm+' nm away');
    var body=h('div',{class:'wxt-b'},h('div',{class:'s mut',text:'Effective (UTC): '+(t.windows&&t.windows.length?win:'no dates listed, so it is treated as in effect')+(t.schedule?' · '+t.schedule+' UTC':'')}));
    if(t.text)body.appendChild(h('div',{class:'wxraw',text:t.text}));
    if(t.noGeometry||t.noDetail)body.appendChild(h('div',{class:'s mut',text:'The FAA file has no map outline for this one, so the distance is not known.'}));
    box.appendChild(h('details',{class:'wxtfr',style:'--c:var(--'+col+')'},
      h('summary',null,h('div',{class:'wxt-h'},h('b',{text:t.title||t.id}),h('span',{class:'wxchip',text:chip})),
        h('div',{class:'wxt-s',text:t.type+' · '+(live?'In effect':up?'Upcoming':'Dates unclear')+' · '+wxFt(t.lowFt)+' to '+wxFt(t.highFt)+' · '+t.id})),body));
  });
  box.appendChild(h('div',{class:'wxnote',text:(a.listAsOf?'FAA list copied at '+wxTime(a.listAsOf)+' (a fresh copy is made about every 10 minutes). ':'Read live from the FAA at '+wxTime(a.asOf)+'. ')+a.checked+' of '+a.total+' notices checked'+(a.noOutline?', '+a.noOutline+' with no map outline':'')+'. Distances are to the edge of each outline.'}));
  box.appendChild(h('div',{class:'wxlinks'},wxLink(WX_L.tfr,'Open the FAA TFR map')));
  return box;
}
function wxHourCard(w){
  var c=wx.conds;
  if(!c)return wx.cLoad?skeletonGroup(2):null;
  if(!c.hourly.ok)return wxErr('Hourly forecast is unavailable: '+c.hourly.error,true);
  var now=Date.now(),hr=wxHourly(),list=w.future?hr.filter(function(p){return String(p.start).slice(0,10)===wx.when;}):hr.filter(function(p){return Date.parse(p.start)+3600e3>now;}).slice(0,24);
  var L={caution:cfg.wxWind,stop:cfg.wxStop};
  var box=h('div',{class:'wxhours',tabindex:'0','aria-label':'Hourly forecast'});
  list.forEach(function(p){
    var top=Math.max(p.windMph||0,p.gustMph||0),wc=top>L.stop?'var(--red)':top>L.caution?'var(--orange)':'';
    var hh=+String(p.start).slice(11,13);
    box.appendChild(h('div',{class:'wxhr'+(w.future&&(hh<WX_H0||hh>=WX_H1)?' wxdim':''),title:w.future&&(hh<WX_H0||hh>=WX_H1)?'Outside the 7 AM to 7 PM check':''},
      h('div',{text:wxHourLbl(p.start)}),h('b',{text:p.temp+'°'}),
      h('div',{class:'w',style:wc?'color:'+wc+';font-weight:600':''},(p.windMph==null?'—':p.windMph)+' mph'),
      p.gustMph!=null&&p.gustMph>(p.windMph||0)?h('div',{class:'w',style:wc?'color:'+wc:''},'gust '+p.gustMph):null,
      (p.pop||0)>=10?h('div',{class:'p',text:p.pop+'%'}):null));
  });
  return box;
}
function wxDailyCard(){
  var c=wx.conds;
  if(!c)return wx.cLoad?skeletonGroup(3):null;
  if(!c.forecast.ok)return wxErr('Forecast is unavailable: '+c.forecast.error,true);
  var g=h('div',{class:'group'});
  c.forecast.data.forEach(function(d){
    var sel=wx.when!=='now'&&String(d.start||'').slice(0,10)===wx.when;
    g.appendChild(h('div',{class:'row'+(sel?' wxsel':'')},
      h('div',{class:'grow'},h('div',{class:'t',text:d.name}),h('div',{class:'s',text:d.short+(d.pop?' · '+d.pop+'% rain':'')})),
      h('div',{class:'wxdr'},h('b',{text:d.temp+'°'+d.unit}),h('div',{class:'s',text:d.wind}))));
  });
  return g;
}
function wxNotamCard(){
  return wxSection('NOTAMs and full briefing',h('div',{class:'group'},
    h('div',{class:'row'},h('div',{class:'grow'},h('div',{class:'t',text:'NOTAMs are not listed here yet'}),h('div',{class:'s',text:'The FAA’s NOTAM service needs a registered key, so check NOTAMs on the FAA site before every flight.'}))),
    h('div',{class:'row'},h('div',{class:'wxlinks'},wxLink(WX_L.notam,'FAA NOTAM Search'),wxLink(WX_L.brief,'1800wxbrief'),wxLink(WX_L.metar,'Aviation Weather')))));
}

/* forecast graph, in the style of the NWS hourly weather graph: temperature and dew point, wind and gusts against the
   caution and no-fly limits, then rain chance, sky cover and humidity. Hover, touch or use the arrow keys to read an hour. */
var WXC={temp:'#ff8a4c',dew:'#4c8dff',wind:'var(--ink)',gust:'#b28cff',rain:'#4c8dff',sky:'#8a94a6',rh:'#34c77b',caution:'#ff9f0a',stop:'#ff453a'};
var wxChartSeen={};
function wxChartHours(w){
  var hr=wxHourly();
  if(w.future)return hr.filter(function(p){return String(p.start).slice(0,10)===wx.when;});
  var now=Date.now();return hr.filter(function(p){return Date.parse(p.start)+3600e3>now;}).slice(0,48);
}
function wxNum(v){return typeof v==='number'&&isFinite(v)?v:null;}
function wxHas(hrs,k){return hrs.some(function(p){return wxNum(p[k])!=null;});}
function wxNice(lo,hi,step){lo=Math.floor(lo/step)*step;hi=Math.ceil(hi/step)*step;if(hi-lo<step*2)hi=lo+step*2;return [lo,hi];}
function wxDayName(iso){var d=String(iso).slice(0,10).split('-');return new Date(+d[0],+d[1]-1,+d[2]).toLocaleDateString([],{weekday:'short'});}
function wxCharts(w){
  var hrs=wxChartHours(w);if(hrs.length<2)return null;
  var L={caution:+cfg.wxWind||20,stop:+cfg.wxStop||30};
  var has={dew:wxHas(hrs,'dew'),gust:wxHas(hrs,'gustMph'),sky:wxHas(hrs,'sky'),rh:wxHas(hrs,'rh'),rain:wxHas(hrs,'pop')};
  var key=(wx.loc?wx.loc.lat+','+wx.loc.lon:'')+'|'+wx.when+'|'+hrs[0].start;
  var box=h('div',{class:'wxch'});
  var read=h('div',{class:'wxread','aria-live':'polite'});
  var stage=h('div',{class:'wxstage',tabindex:'0',role:'img','aria-label':'Forecast graph for '+(w.future&&w.day?w.day.long:'the next '+hrs.length+' hours')+'. Use the left and right arrow keys to read each hour.'});
  box.appendChild(read);box.appendChild(stage);
  var st={i:0,W:0,geo:null};
  if(w.future){for(var k=0;k<hrs.length;k++){if(+String(hrs[k].start).slice(11,13)>=12){st.i=k;break;}}}
  function sum(i){
    var p=hrs[i];if(!p)return;read.textContent='';
    var top=Math.max(wxNum(p.windMph)||0,wxNum(p.gustMph)||0),wc=top>L.stop?'stop':top>L.caution?'caution':'';
    var hh=+String(p.start).slice(11,13);
    read.appendChild(h('b',{class:'wxr-t',text:wxDayName(p.start)+' '+wxHourLbl(p.start)}));
    function chip(c,label,val,cls){read.appendChild(h('span',{class:'wxr'+(cls?' '+cls:'')},h('i',{style:'background:'+c}),h('span',{class:'wxr-l',text:label}),h('span',{class:'wxr-v',text:val})));}
    chip(WXC.temp,'Temp',p.temp+'°');
    if(has.dew&&wxNum(p.dew)!=null)chip(WXC.dew,'Dew',p.dew+'°');
    chip(WXC.wind,'Wind',(p.windDir?p.windDir+' ':'')+(wxNum(p.windMph)==null?'—':p.windMph)+' mph',wc);
    if(has.gust&&wxNum(p.gustMph)!=null)chip(WXC.gust,'Gust',p.gustMph+' mph',wc);
    if(has.rain)chip(WXC.rain,'Rain',(wxNum(p.pop)||0)+'%');
    if(has.sky&&wxNum(p.sky)!=null)chip(WXC.sky,'Sky',p.sky+'%');
    if(has.rh&&wxNum(p.rh)!=null)chip(WXC.rh,'Humidity',p.rh+'%');
    if(p.short)read.appendChild(h('span',{class:'wxr-s',text:p.short}));
    if(w.future&&(hh<WX_H0||hh>=WX_H1))read.appendChild(h('span',{class:'wxr-s',text:'outside the 7 AM to 7 PM check'}));
  }
  function draw(anim){
    var W=Math.max(280,Math.round(stage.clientWidth||0));if(!stage.clientWidth)return;
    st.W=W;stage.textContent='';
    var n=hrs.length,PL=34,PR=10,T=22,PH=[104,104,84],GAP=38,XB=24,Hh=T+PH[0]+GAP+PH[1]+GAP+PH[2]+XB;
    var step=(W-PL-PR)/(n-1);function X(i){return PL+i*step;}
    var y0=[T,T+PH[0]+GAP,T+PH[0]+GAP+PH[1]+GAP];
    var svg=sv('svg',{viewBox:'0 0 '+W+' '+Hh,width:String(W),height:String(Hh),class:'wxsvg','aria-hidden':'true'});
    function txt(x,y,s,cls,anchor){var t=sv('text',{x:String(x),y:String(y),class:cls||'wxt','text-anchor':anchor||'start'});t.textContent=s;svg.appendChild(t);return t;}
    function line(x1,y1,x2,y2,cls,extra){var a={x1:String(x1),y1:String(y1),x2:String(x2),y2:String(y2),class:cls};if(extra)for(var q in extra)a[q]=extra[q];var l=sv('line',a);svg.appendChild(l);return l;}
    /* the 7 AM to 7 PM check window on a chosen day; midnight lines when the graph spans days */
    if(w.future){
      var a0=-1,a1=-1;hrs.forEach(function(p,i){var hh=+String(p.start).slice(11,13);if(hh>=WX_H0&&hh<WX_H1){if(a0<0)a0=i;a1=i;}});
      if(a0>=0){var r=sv('rect',{x:String(X(a0)),y:String(T-6),width:String(Math.max(1,X(Math.min(n-1,a1+1))-X(a0))),height:String(Hh-T-XB+6),class:'wxwin'});svg.appendChild(r);if(W>=560)txt((X(a0)+X(Math.min(n-1,a1+1)))/2,T-9,'7 AM to 7 PM check','wxt wxt-s','middle');}
    }
    hrs.forEach(function(p,i){
      var hh=+String(p.start).slice(11,13);
      if(hh===0&&i>0){line(X(i),T-6,X(i),Hh-XB,'wxmid');}
      var every=n>30?6:3;
      if(hh%every===0)txt(X(i),Hh-8,hh===0?wxDayName(p.start):wxHourLbl(p.start).replace(' ',''),hh===0?'wxt wxt-b':'wxt','middle');
    });
    function panel(pi,title,lo,hi,ticks,legend){
      var top=y0[pi],ph=PH[pi];function Y(v){return top+ph-(v-lo)/(hi-lo)*ph;}
      txt(PL,top-9,title,'wxt wxt-h');
      var lx=W-PR;legend.slice().reverse().forEach(function(g){var t=txt(lx,top-9,g[1],'wxt wxt-s','end');var tw=g[1].length*6.1+4;lx-=tw;var sw=sv('line',{x1:String(lx-12),y1:String(top-13),x2:String(lx-2),y2:String(top-13),stroke:g[0],'stroke-width':'2.4','stroke-linecap':'round','stroke-dasharray':g[2]||''});svg.appendChild(sw);lx-=20;});
      ticks.forEach(function(v){line(PL,Y(v),W-PR,Y(v),'wxgrid');txt(PL-6,Y(v)+3.5,String(v),'wxt','end');});
      return Y;
    }
    function path(k,Y,color,cls,dash){
      var d='',pen=false;hrs.forEach(function(p,i){var v=wxNum(p[k]);if(v==null){pen=false;return;}d+=(pen?'L':'M')+X(i).toFixed(1)+' '+Y(v).toFixed(1);pen=true;});
      if(!d)return null;var e=sv('path',{d:d,class:'wxline '+(cls||''),stroke:color});if(dash)e.setAttribute('stroke-dasharray',dash);svg.appendChild(e);return e;
    }
    function area(k,Y,base,color,cls){
      var pts=[];hrs.forEach(function(p,i){var v=wxNum(p[k]);if(v!=null)pts.push([X(i),Y(v)]);});
      if(pts.length<2)return null;var d='M'+pts[0][0].toFixed(1)+' '+base;pts.forEach(function(q){d+='L'+q[0].toFixed(1)+' '+q[1].toFixed(1);});d+='L'+pts[pts.length-1][0].toFixed(1)+' '+base+'Z';
      var e=sv('path',{d:d,class:'wxarea '+(cls||''),fill:color});svg.appendChild(e);return e;
    }
    var lines=[];
    /* 1. temperature and dew point */
    var tv=[];hrs.forEach(function(p){if(wxNum(p.temp)!=null)tv.push(p.temp);if(has.dew&&wxNum(p.dew)!=null)tv.push(p.dew);});
    var tr=wxNice(Math.min.apply(null,tv),Math.max.apply(null,tv),5),tt=[];for(var v=tr[0];v<=tr[1];v+=Math.max(5,Math.round((tr[1]-tr[0])/15)*5))tt.push(v);
    var Yt=panel(0,'Temperature °F',tr[0],tr[1],tt,[[WXC.temp,'Temp']].concat(has.dew?[[WXC.dew,'Dew point']]:[]));
    if(has.dew)lines.push(path('dew',Yt,WXC.dew,'thin'));lines.push(path('temp',Yt,WXC.temp));
    /* 2. wind and gusts against the limits */
    var wmax=0;hrs.forEach(function(p){wmax=Math.max(wmax,wxNum(p.windMph)||0,wxNum(p.gustMph)||0);});
    var whi=Math.ceil(Math.max(wmax,L.stop+5)/10)*10,wt=[];for(var q=0;q<=whi;q+=whi>40?20:10)wt.push(q);
    var Yw=panel(1,'Wind mph',0,whi,wt,[[WXC.wind,'Sustained']].concat(has.gust?[[WXC.gust,'Gusts']]:[]));
    var bandTop=y0[1];
    svg.appendChild(sv('rect',{x:String(PL),y:String(bandTop),width:String(W-PL-PR),height:String(Math.max(0,Yw(L.stop)-bandTop)),class:'wxband stop'}));
    svg.appendChild(sv('rect',{x:String(PL),y:String(Yw(L.stop)),width:String(W-PL-PR),height:String(Math.max(0,Yw(L.caution)-Yw(L.stop))),class:'wxband caution'}));
    line(PL,Yw(L.caution),W-PR,Yw(L.caution),'wxlim caution');line(PL,Yw(L.stop),W-PR,Yw(L.stop),'wxlim stop');
    txt(W-PR-4,Yw(L.caution)-4,'Caution '+L.caution,'wxt wxt-s wxt-caution','end');txt(W-PR-4,Yw(L.stop)-4,'Not clear '+L.stop,'wxt wxt-s wxt-stop','end');
    if(has.gust)lines.push(path('gustMph',Yw,WXC.gust,'thin'));lines.push(path('windMph',Yw,WXC.wind));
    /* 3. rain chance, sky cover and humidity */
    var Yp=panel(2,'Percent',0,100,[0,50,100],[].concat(has.rain?[[WXC.rain,'Rain']]:[],has.sky?[[WXC.sky,'Sky']]:[],has.rh?[[WXC.rh,'Humidity']]:[]));
    var bars=[];
    if(has.sky)area('sky',Yp,Yp(0),WXC.sky,'sky');
    if(has.rain){var bw=Math.max(1.5,Math.min(10,step*.62));hrs.forEach(function(p,i){var v=wxNum(p.pop)||0;if(v<=0)return;var b=sv('rect',{x:(X(i)-bw/2).toFixed(1),y:Yp(v).toFixed(1),width:bw.toFixed(1),height:(Yp(0)-Yp(v)).toFixed(1),rx:'1.5',class:'wxbar',fill:WXC.rain});svg.appendChild(b);bars.push(b);});}
    if(has.rh)lines.push(path('rh',Yp,WXC.rh,'thin'));
    /* the hour you are reading */
    var cur=sv('g',{class:'wxcur'});var cl=sv('line',{x1:'0',y1:String(T-6),x2:'0',y2:String(Hh-XB),class:'wxcl'});cur.appendChild(cl);
    var dots=[['temp',Yt,WXC.temp],['dew',Yt,WXC.dew],['windMph',Yw,WXC.wind],['gustMph',Yw,WXC.gust],['rh',Yp,WXC.rh]].map(function(d){var c=sv('circle',{r:'3.6',class:'wxdot',fill:d[2]});cur.appendChild(c);return [c,d[0],d[1]];});
    svg.appendChild(cur);stage.appendChild(svg);
    st.geo={X:X,step:step,PL:PL,n:n,cur:cur,cl:cl,dots:dots};
    place(st.i);
    if(anim&&!noMotion()&&svg.animate){
      lines.forEach(function(e,j){if(!e||!e.getTotalLength)return;var len=e.getTotalLength();e.style.strokeDasharray=len+' '+len;
        var a=e.animate([{strokeDashoffset:len},{strokeDashoffset:0}],{duration:520,delay:j*40,easing:'cubic-bezier(.3,.7,.2,1)',fill:'backwards'});
        a.onfinish=function(){e.style.strokeDasharray=e.getAttribute('stroke-dasharray')||'';};});
      bars.forEach(function(b,j){b.animate([{transform:'scaleY(0)'},{transform:'scaleY(1)'}],{duration:360,delay:120+Math.min(j,48)*6,easing:'ease-out',fill:'backwards'});});
    }
  }
  function place(i){
    var g=st.geo;if(!g)return;i=Math.max(0,Math.min(g.n-1,i));st.i=i;
    var x=g.X(i).toFixed(1);g.cl.setAttribute('x1',x);g.cl.setAttribute('x2',x);
    g.dots.forEach(function(d){var v=wxNum(hrs[i][d[1]]);if(v==null){d[0].style.display='none';return;}d[0].style.display='';d[0].setAttribute('cx',x);d[0].setAttribute('cy',d[2](v).toFixed(1));});
    sum(i);
  }
  function fromX(cx){var g=st.geo;if(!g)return;var r=stage.getBoundingClientRect();place(Math.round((cx-r.left-g.PL)/g.step));}
  stage.addEventListener('pointermove',function(e){fromX(e.clientX);});
  stage.addEventListener('pointerdown',function(e){fromX(e.clientX);});
  stage.addEventListener('keydown',function(e){
    if(e.key==='ArrowRight'){e.preventDefault();place(st.i+1);}else if(e.key==='ArrowLeft'){e.preventDefault();place(st.i-1);}
    else if(e.key==='Home'){e.preventDefault();place(0);}else if(e.key==='End'){e.preventDefault();place(hrs.length-1);}
  });
  var first=!wxChartSeen[key];wxChartSeen[key]=1;
  function kick(){if(!stage.isConnected)return;if(stage.clientWidth){draw(first);first=false;}else requestAnimationFrame(kick);}
  if(window.ResizeObserver){var ro=new ResizeObserver(function(){if(!stage.isConnected){ro.disconnect();return;}var cw=Math.round(stage.clientWidth);if(cw&&Math.abs(cw-st.W)>3){draw(first);first=false;}});ro.observe(stage);}
  else setTimeout(kick,0);
  sum(st.i);
  return box;
}
/* a day chip: weekday, the high, and the strongest wind or gust in the 7 AM to 7 PM check */
function wxDayChip(d){
  var hi=null,top=0;d.hours.forEach(function(p){if(wxNum(p.temp)!=null)hi=hi==null?p.temp:Math.max(hi,p.temp);top=Math.max(top,wxNum(p.windMph)||0,wxNum(p.gustMph)||0);});
  var c=top>cfg.wxStop?'stop':top>cfg.wxWind?'caution':'ok';
  return [h('span',{class:'wxd-l',text:d.label}),h('span',{class:'wxd-m'},h('span',{text:(hi==null?'—':hi+'°')}),h('span',{class:'wxd-w '+c,text:top+' mph'}))];
}

/* the page */
function renderWeather(){
  var body=$('wx-body');if(!body)return;
  var sub=$('wx-sub'),pick=$('wx-pick'),rec=$('wx-recent'),days=$('wx-days');
  body.textContent='';pick.textContent='';rec.textContent='';days.textContent='';
  $('wx-form').hidden=!WXN;$('wx-refresh').hidden=!(WXN&&wx.loc);
  $('wx-refresh').disabled=!!wx.cLoad;
  if(!WXN){
    sub.textContent='Desktop app only';
    body.appendChild(h('div',{class:'group'},
      h('div',{class:'row'},h('div',{class:'grow'},h('div',{class:'t',text:'Live weather and airspace run in the desktop app'}),h('div',{class:'s',text:'The National Weather Service, Aviation Weather Center and FAA do not allow web pages to read their data, so this section works only in the Flight Operations Home app on your computer.'}))),
      h('div',{class:'row'},h('div',{class:'wxlinks'},wxLink(WX_L.app,'Get the desktop app'),wxLink(WX_L.metar,'Aviation Weather'),wxLink(WX_L.tfr,'FAA TFR map'),wxLink(WX_L.notam,'FAA NOTAM Search')))));
    return;
  }
  wxRecent().forEach(function(r){
    var on=wx.loc&&Math.abs(r.lat-wx.loc.lat)<0.001&&Math.abs(r.lon-wx.loc.lon)<0.001;
    var b=h('button',{type:'button',class:'tagbtn','aria-pressed':on?'true':'false',text:r.name});
    b.addEventListener('click',function(){wxSelect(r);});rec.appendChild(b);
  });
  if(wx.msg)body.appendChild(wxNote(wx.msg,'bad'));
  if(wx.searching){sub.textContent='Searching…';body.appendChild(skeletonGroup(2));return;}
  if(wx.cands){
    sub.textContent='Choose a match';
    var g=h('div',{class:'group'});
    wx.cands.forEach(function(c){
      var b=h('button',{type:'button',class:'row',style:'width:100%;text-align:left'},h('div',{class:'grow'},h('div',{class:'t',text:c.name}),h('div',{class:'s',text:c.detail})),h('div',{class:'chev','aria-hidden':'true',text:'›'}));
      b.addEventListener('click',function(){wxSelect(c);});g.appendChild(b);
    });
    pick.appendChild(g);return;
  }
  if(!wx.loc){
    sub.textContent='Check before you fly';
    body.appendChild(h('div',{class:'group'},h('div',{class:'row'},h('div',{class:'grow'},h('div',{class:'t',text:'Where are you flying?'}),h('div',{class:'s',text:'Start typing a town, county, city, state, ZIP code or airport code and pick a suggestion. You get a clear, caution or not-clear answer from live weather, nearby airport reports and flight restrictions, now or up to a week ahead.'})))));
    return;
  }
  sub.textContent=wx.loc.name+(wx.cLoad&&wx.stamp?' · refreshing…':wx.stamp?' · updated '+wxTime(wx.stamp):' · loading…');
  var dl=wxDays();
  if(wx.conds&&dl.length){
    days.appendChild(h('div',{class:'wxh',text:'When'}));
    var dg=h('div',{class:'x-sizes wxdaybar',role:'group','aria-label':'Day to check'});
    [['now',[h('span',{class:'wxd-l',text:'Now'}),h('span',{class:'wxd-m'},h('span',{text:'next 3 hours'}))]]].concat(dl.map(function(d){return [d.key,wxDayChip(d)];})).forEach(function(x){
      var b=h('button',{type:'button',class:'tagbtn wxday','aria-pressed':wx.when===x[0]?'true':'false'});x[1].forEach(function(n){b.appendChild(n);});
      b.addEventListener('click',function(){wx.when=x[0];renderWeather();});dg.appendChild(b);
    });
    days.appendChild(dg);
  }
  var w=wxWindow(),v=wxVerdict(w);
  var bn=wxBanner(w,v),pk=(wx.loc.lat+','+wx.loc.lon)+'|'+wx.when+'|'+v.lvl;
  if(wx.pop!==pk&&v.lvl!=='wait'){wx.pop=pk;bn.classList.add('wxpop');}
  body.appendChild(bn);
  var al=wxAlertsCard(w);if(al)body.appendChild(al);
  if(wx.conds&&wx.conds.hourly&&wx.conds.hourly.ok){var gc=wxCharts(w);if(gc)body.appendChild(wxSection(w.future?'Forecast graph · '+w.day.long:'Forecast graph · next 48 hours',gc));}
  if(!w.future)body.appendChild(wxSection('Conditions now',wxMetarCard()));
  body.appendChild(wxSection('Flight restrictions (TFRs)',wxTfrCard(w)));
  var hc=wxHourCard(w);if(hc)body.appendChild(wxSection(w.future?'Hour by hour (the check covers 7 AM to 7 PM)':'Next 24 hours',hc));
  var dc=wxDailyCard();if(dc)body.appendChild(wxSection('7-day forecast',dc));
  body.appendChild(wxNotamCard());
  body.appendChild(h('div',{class:'wxnote',text:'Read live from the National Weather Service, the Aviation Weather Center and the FAA. Not an official briefing.'}));
}

/* suggestions while typing: counties, states, towns, cities, ZIP codes and airport codes */
var sug={items:[],i:-1,tok:0,timer:null,busy:false,err:'',q:''};
function sugClose(){clearTimeout(sug.timer);sug.tok++;sug.busy=false;sug.items=[];sug.i=-1;var b=$('wx-sug');if(b){b.hidden=true;b.textContent='';}var q=$('wx-q');if(q){q.setAttribute('aria-expanded','false');q.removeAttribute('aria-activedescendant');}}
function sugRender(){
  var box=$('wx-sug'),q=$('wx-q');if(!box)return;box.textContent='';
  if(sug.busy&&!sug.items.length)box.appendChild(h('div',{class:'wxsm',text:'Searching…'}));
  else if(sug.err&&!sug.items.length)box.appendChild(h('div',{class:'wxsm bad',text:sug.err}));
  else if(!sug.items.length)box.appendChild(h('div',{class:'wxsm',text:'No match yet. Try a town, county, state, ZIP code or airport code.'}));
  sug.items.forEach(function(it,i){
    var b=h('button',{type:'button',class:'wxsg',id:'wx-sg-'+i,role:'option','aria-selected':i===sug.i?'true':'false'},h('b',{text:it.name}),h('span',{text:it.detail}));
    b.addEventListener('mousedown',function(e){e.preventDefault();});
    b.addEventListener('click',function(){wxSelect(it);q.blur();});
    box.appendChild(b);
  });
  box.classList.toggle('wxstale',!!(sug.busy&&sug.items.length));box.hidden=false;q.setAttribute('aria-expanded','true');
  if(sug.i>=0){q.setAttribute('aria-activedescendant','wx-sg-'+sug.i);var el=$('wx-sg-'+sug.i);if(el&&el.scrollIntoView)el.scrollIntoView({block:'nearest'});}else q.removeAttribute('aria-activedescendant');
}
function sugAsk(){
  var q=$('wx-q').value.trim();clearTimeout(sug.timer);
  if(!WXN||!WXN.wxSuggest||q.length<2){sugClose();return;}
  sug.busy=true;sug.err='';sug.q=q;sug.i=-1;sugRender();
  sug.timer=setTimeout(function(){
    var tk=++sug.tok;
    WXN.wxSuggest(q).then(function(r){if(tk!==sug.tok)return;sug.items=Array.isArray(r)?r:[];sug.busy=false;sug.i=-1;sugRender();},
      function(e){if(tk!==sug.tok)return;sug.items=[];sug.busy=false;sug.err=wxErrText(e);sugRender();});
  },260);
}
$('wx-q').addEventListener('input',sugAsk);
$('wx-q').addEventListener('focus',function(){if($('wx-q').value.trim().length>=2&&!sug.items.length&&!sug.busy)sugAsk();else if(sug.items.length)sugRender();});
$('wx-q').addEventListener('blur',function(){setTimeout(function(){if(document.activeElement!==$('wx-q'))sugClose();},150);});
$('wx-q').addEventListener('keydown',function(e){
  var open=!$('wx-sug').hidden&&sug.items.length&&!sug.busy;
  if(e.key==='ArrowDown'||e.key==='ArrowUp'){if(!open)return;e.preventDefault();sug.i=((sug.i+1+(e.key==='ArrowDown'?1:-1)+sug.items.length+1)%(sug.items.length+1))-1;sugRender();}
  else if(e.key==='Enter'){if(open&&sug.i>=0){e.preventDefault();wxSelect(sug.items[sug.i]);}}
  else if(e.key==='Escape'){if(!$('wx-sug').hidden){e.preventDefault();e.stopPropagation();sugClose();}}
});
document.addEventListener('mousedown',function(e){var f=$('wx-form');if(f&&!f.contains(e.target))sugClose();});
$('wx-form').addEventListener('submit',function(e){e.preventDefault();wxSearch($('wx-q').value);});
$('wx-back').addEventListener('click',function(){showPage('main');});
$('wx-refresh').addEventListener('click',function(){if(wx.loc&&!wx.cLoad)wxFetch();});

$('open-signin').addEventListener('click',function(e){doAct('signin',e.currentTarget);});

/* ---------- render ---------- */
function renderAll(){
  var w=compute(weekStart(new Date()));
  homeEd.update(w);
  updateSheet();
  renderWeekly();
  renderDoneEntry();renderMissionEntry();syncNav();renderFlights();renderHubEntry();renderMods();if(page==='library')renderLibrary();if(page==='equipment')renderEquipment();if(page==='weather')renderWeather();
  if(page==='done')renderDone();
  if(page==='missions')renderMissions();
  if(sheet.open&&sheet.mode==='mission')renderMdoc();
  syncSettings();
  $('fresh').classList.toggle('loading',!data.at);
  $('fresh').textContent=data.at?'Linear read at '+data.at.toLocaleTimeString([],{hour:'numeric',minute:'2-digit'}):'Reading Linear…';
}

document.addEventListener('visibilitychange',function(){if(!document.hidden&&data.at&&Date.now()-data.at.getTime()>5*60000)load();});
initFlights();
renderAll();
initStore().then(function(){load();});
setInterval(function(){if(!document.hidden)load();},5*60000);
})();
