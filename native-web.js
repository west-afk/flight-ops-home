'use strict';
// The phone web app's stand-in for the desktop app's background process. It gives the page the same
// window.native functions (Linear, shared storage, weather and airspace, updates), but runs them in the
// browser: Linear through its MCP server with your own key, weather straight from public US services,
// and the FAA restriction list from a copy published next to the app.
(function () {
  var VERSION = "3.7.0";
  var NOTES = "A fresh, darker look with the Geist font everywhere, flatter cards and a wider layout. The burger menu is now a normal dropdown that names the page you are on, and the playful animations are replaced by short, quiet ones.\r\n\r\nWeather & Airspace now has a forecast graph in the style of the NWS hourly ";
  var MCP_URL = 'https://mcp.linear.app/mcp';
  var KEY_STORE = 'foh.lk';

  function fail(code, message) { return new Error(code + '|' + message); }
  function rethrow(e) {
    var m = String((e && e.message) || e || '');
    if (/^[a-z_]+\|/.test(m)) throw e;
    throw fail((e && e.code) || 'error', m || 'Something went wrong.');
  }

  /* ---------- the Linear key, encrypted with a key this browser cannot export ---------- */
  function idb() {
    return new Promise(function (res, rej) {
      if (!window.indexedDB) { rej(new Error('no idb')); return; }
      var r = indexedDB.open('foh', 1);
      r.onupgradeneeded = function () { r.result.createObjectStore('k'); };
      r.onsuccess = function () { res(r.result); };
      r.onerror = function () { rej(r.error); };
    });
  }
  function idbDo(mode, fn) {
    return idb().then(function (db) {
      return new Promise(function (res, rej) {
        var tx = db.transaction('k', mode), st = tx.objectStore('k'), out = fn(st);
        tx.oncomplete = function () { res(out && 'result' in out ? out.result : undefined); db.close(); };
        tx.onerror = function () { rej(tx.error); db.close(); };
      });
    });
  }
  async function wrapKey() {
    var k = await idbDo('readonly', function (st) { return st.get('wrap'); });
    if (k) return k;
    k = await crypto.subtle.generateKey({ name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
    await idbDo('readwrite', function (st) { st.put(k, 'wrap'); });
    return k;
  }
  function b64(u8) { var s = ''; for (var i = 0; i < u8.length; i++) s += String.fromCharCode(u8[i]); return btoa(s); }
  function unb64(s) { var b = atob(s), u = new Uint8Array(b.length); for (var i = 0; i < b.length; i++) u[i] = b.charCodeAt(i); return u; }
  async function saveKey(k) {
    try {
      var wk = await wrapKey(), iv = crypto.getRandomValues(new Uint8Array(12));
      var ct = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv: iv }, wk, new TextEncoder().encode(k)));
      localStorage.setItem(KEY_STORE, 'v1:' + b64(iv) + ':' + b64(ct));
    } catch (e) { localStorage.setItem(KEY_STORE, 'p:' + k); }
  }
  async function loadKey() {
    var v = null;
    try { v = localStorage.getItem(KEY_STORE); } catch (e) { return null; }
    if (!v) return null;
    if (v.indexOf('p:') === 0) return v.slice(2);
    try {
      var p = v.split(':'), wk = await wrapKey();
      var pt = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: unb64(p[1]) }, wk, unb64(p[2]));
      return new TextDecoder().decode(pt);
    } catch (e) { return null; }
  }
  function wipeKey() { try { localStorage.removeItem(KEY_STORE); } catch (e) { /* nothing stored */ } }

  /* ---------- Linear through its MCP server ---------- */
  var apiKey = null, session = null, proto = '2025-06-18', ready = null, rpcId = 0;
  function classify(status, text) {
    if (status === 401 || status === 403) return fail('needs_reauth', 'Linear rejected the key. Check that it is a valid personal API key.');
    if (status === 429) return fail('rate_limited', 'Linear is busy. Try again in a minute.');
    return fail('upstream_error', 'Linear answered ' + status + (text ? ': ' + String(text).slice(0, 160) : '.'));
  }
  function readMessages(ct, text) {
    if (/event-stream/i.test(ct)) {
      var msgs = [];
      String(text).split(/\r?\n\r?\n/).forEach(function (ev) {
        var data = ev.split(/\r?\n/).filter(function (l) { return l.indexOf('data:') === 0; }).map(function (l) { return l.slice(5).replace(/^ /, ''); }).join('\n');
        if (data) { try { msgs.push(JSON.parse(data)); } catch (e) { /* keep-alive or partial line */ } }
      });
      return msgs;
    }
    var t = String(text || '').trim();
    if (!t) return [];
    var j = JSON.parse(t);
    return Array.isArray(j) ? j : [j];
  }
  async function post(msg) {
    if (!apiKey) throw fail('needs_reauth', 'Not signed in to Linear.');
    var head = { 'Authorization': 'Bearer ' + apiKey, 'Content-Type': 'application/json', 'Accept': 'application/json, text/event-stream' };
    if (msg.method !== 'initialize') head['MCP-Protocol-Version'] = proto;
    if (session) head['Mcp-Session-Id'] = session;
    var r;
    try { r = await fetch(MCP_URL, { method: 'POST', headers: head, body: JSON.stringify(msg), cache: 'no-store' }); }
    catch (e) { throw fail('server_unavailable', 'Could not reach Linear. Check the internet connection.'); }
    var sid = r.headers.get('mcp-session-id');
    if (sid) session = sid;
    if (r.status === 404 && session) { session = null; ready = null; throw fail('session_expired', 'The Linear session ended.'); }
    if (!r.ok && r.status !== 202) { var tx = ''; try { tx = await r.text(); } catch (e) { /* no body */ } throw classify(r.status, tx); }
    if (msg.id == null) return null;
    var list = readMessages(r.headers.get('content-type') || '', await r.text());
    var hit = list.filter(function (m) { return m && m.id === msg.id; })[0];
    if (!hit) throw fail('upstream_error', 'Linear sent an answer I could not read.');
    if (hit.error) {
      var em = String(hit.error.message || 'Linear reported an error.');
      if (/unauthori[sz]ed|invalid[_ ]token|forbidden/i.test(em)) throw fail('needs_reauth', 'Linear rejected the key. Check that it is a valid personal API key.');
      throw fail('tool_error', em);
    }
    return hit.result;
  }
  function init() {
    if (ready) return ready;
    ready = (async function () {
      session = null;
      var res = await post({ jsonrpc: '2.0', id: ++rpcId, method: 'initialize', params: { protocolVersion: proto, capabilities: {}, clientInfo: { name: 'flight-operations-home-web', version: VERSION } } });
      if (res && res.protocolVersion) proto = res.protocolVersion;
      await post({ jsonrpc: '2.0', method: 'notifications/initialized' });
    })();
    ready.catch(function () { ready = null; });
    return ready;
  }
  async function rpc(method, params, retried) {
    await init();
    try { return await post({ jsonrpc: '2.0', id: ++rpcId, method: method, params: params }); }
    catch (e) {
      var m = String(e.message);
      if (!retried && (/^session_expired\|/.test(m) || /^upstream_error\|Linear answered 400/.test(m))) { ready = null; session = null; return rpc(method, params, true); }
      throw e;
    }
  }
  function textOf(result) {
    return ((result && result.content) || []).filter(function (c) { return c && c.type === 'text'; }).map(function (c) { return c.text; }).join('\n');
  }
  async function callTool(name, args) {
    var result = await rpc('tools/call', { name: name, arguments: args || {} });
    var text = textOf(result);
    if (result && result.isError) {
      if (/unauthori[sz]ed|invalid[_ ]token|forbidden/i.test(text)) throw fail('needs_reauth', 'Linear rejected the key. Check that it is a valid personal API key.');
      throw fail('tool_error', text || 'Linear reported an error.');
    }
    return text;
  }
  async function json(name, args) {
    var t = await callTool(name, args);
    try { return JSON.parse(t); } catch (e) { throw fail('upstream_error', 'Linear returned something unexpected.'); }
  }
  var REQUIRED = ['list_documents', 'get_document', 'save_document', 'list_issues', 'save_issue'];
  async function whoami() {
    var name = null, last = null;
    var tries = [['get_user', { query: 'me' }], ['list_teams', { limit: 1 }]];
    for (var i = 0; i < tries.length; i++) {
      try { var r = await json(tries[i][0], tries[i][1]); name = (r && (r.name || r.displayName)) || 'Linear user'; last = null; break; }
      catch (e) { last = e; if (/^(needs_reauth|server_unavailable)\|/.test(e.message)) throw e; }
    }
    if (last) throw last;
    try {
      var listed = await rpc('tools/list', {});
      var have = ((listed && listed.tools) || []).map(function (t) { return t.name; });
      var missing = REQUIRED.filter(function (t) { return have.indexOf(t) < 0; });
      if (missing.length) throw fail('missing_tools', 'This Linear key cannot use: ' + missing.join(', ') + '. Create a key with full access and try again.');
    } catch (e) { if (/^missing_tools\|/.test(e.message)) throw e; }
    return name;
  }

  /* ---------- shared storage: one Linear document, the same one the desktop app uses ---------- */
  var TITLE = 'Wargaming Log Data (app storage)', INITIATIVE = 'I-9';
  var HEAD = '# Wargaming Log data\n\nStored by the Flight Test Wargaming Log app. Please do not edit this page by hand.\n\n';
  var docId = null, docPromise = null, chain = Promise.resolve();
  function render(d) { return HEAD + '```json\n' + JSON.stringify(d) + '\n```\n'; }
  function parse(content) {
    var m = /```json\s*\n([\s\S]*?)\n```/.exec(content || '');
    if (!m) return { config: {}, weeks: {} };
    try {
      var d = JSON.parse(m[1]);
      return { config: d.config && typeof d.config === 'object' ? d.config : {}, weeks: d.weeks && typeof d.weeks === 'object' ? d.weeks : {} };
    } catch (e) { return { config: {}, weeks: {} }; }
  }
  function storeReset() { docId = null; docPromise = null; }
  function ensureDoc() {
    if (docId) return Promise.resolve(docId);
    if (!docPromise) {
      docPromise = (async function () {
        var res = await json('list_documents', { initiativeId: INITIATIVE, query: 'Wargaming Log Data', limit: 50, fields: ['title', 'createdAt'] });
        var found = (res.documents || []).filter(function (d) { return d.title === TITLE; })
          .sort(function (a, b) { return String(a.createdAt).localeCompare(String(b.createdAt)) || String(a.id).localeCompare(String(b.id)); });
        if (found.length) { docId = found[0].id; return docId; }
        var created = await json('save_document', { title: TITLE, initiative: INITIATIVE, content: render({ config: {}, weeks: {} }) });
        docId = created.id;
        return docId;
      })().finally(function () { docPromise = null; });
    }
    return docPromise;
  }
  async function readData() { var id = await ensureDoc(); var doc = await json('get_document', { id: id }); return parse(doc.content); }
  function setData(p, obj) {
    var job = chain.then(async function () {
      var d = await readData();
      if (p === 'config/main') d.config = obj;
      else if (/^weeks\/\d{4}-\d{2}-\d{2}$/.test(p)) d.weeks[p.slice(6)] = obj;
      else throw fail('invalid_argument', 'Unknown storage path.');
      var body = render(d);
      if (body.length > 900000) throw fail('invalid_argument', 'The log is too large to save.');
      await json('save_document', { id: await ensureDoc(), content: body });
      return { ok: true };
    });
    chain = job.catch(function () {});
    return job;
  }

  /* ---------- updates: the app shell is always fetched fresh, and an open app notices a new version ---------- */
  var upCbs = [], upState = { status: 'idle' };
  function push(s) { upState = s; upCbs.forEach(function (f) { try { f(s); } catch (e) { /* page side */ } }); }
  async function checkUpdates(quiet) {
    if (!quiet) push({ status: 'checking' });
    try {
      var r = await fetch('version.json?t=' + Date.now(), { cache: 'no-store' });
      var j = await r.json();
      if (j && j.version && j.version !== VERSION) push({ status: 'ready', next: j.version, notes: String(j.notes || '').slice(0, 200) });
      else if (!quiet) push({ status: 'current' });
    } catch (e) { if (!quiet) push({ status: 'error' }); }
    return upState;
  }
  document.addEventListener('visibilitychange', function () { if (!document.hidden) checkUpdates(true); });
  setInterval(function () { if (!document.hidden) checkUpdates(true); }, 30 * 60000);

  /* ---------- the functions the page and bridge call ---------- */
  var A = function () { return window.FOHAir; };
  window.native = {
    authStatus: async function () { if (!apiKey) apiKey = await loadKey(); return { connected: !!apiKey }; },
    connect: async function (key) {
      var k = String(key || '').trim();
      if (!k) throw fail('bad_key', 'Paste your Linear API key first.');
      apiKey = k; session = null; ready = null;
      try { var who = await whoami(); await saveKey(k); storeReset(); return { connected: true, name: who }; }
      catch (e) { apiKey = null; session = null; ready = null; rethrow(e); }
    },
    disconnect: async function () { wipeKey(); apiKey = null; session = null; ready = null; storeReset(); return { connected: false }; },
    callTool: function (tool, input) { return callTool(String(tool), input || {}).catch(rethrow); },
    dataLoad: function () { return readData().catch(rethrow); },
    dataSet: function (p, obj) { return setData(String(p), obj).catch(rethrow); },
    wxSearch: function (q) { return A().search(q).catch(rethrow); },
    wxSuggest: function (q) { return A().suggest(q).catch(rethrow); },
    wxConditions: function (lat, lon) { return A().conditions(lat, lon).catch(rethrow); },
    wxAirspace: function (lat, lon, st) { return A().airspace(lat, lon, st).catch(rethrow); },
    info: async function () { return { version: VERSION, platform: 'web', packaged: true, notes: NOTES, appImage: false }; },
    installLauncher: async function () { throw fail('unsupported', 'Not needed on the phone.'); },
    checkUpdates: function () { return checkUpdates(false); },
    installUpdate: function () { location.reload(); },
    onUpdate: function (cb) { upCbs.push(cb); }
  };

  /* ---------- offline start and fresh updates ---------- */
  if ('serviceWorker' in navigator && (location.protocol === 'https:' || location.hostname === 'localhost')) {
    window.addEventListener('load', function () { navigator.serviceWorker.register('sw.js').catch(function () { /* runs without it */ }); });
  }

  /* ---------- how to install it on an iPhone ---------- */
  var ios = /iPhone|iPad|iPod/.test(navigator.userAgent) || (/Macintosh/.test(navigator.userAgent) && navigator.maxTouchPoints > 1);
  var standalone = window.navigator.standalone === true || (window.matchMedia && matchMedia('(display-mode: standalone)').matches);
  if (standalone) document.documentElement.classList.add('standalone');
  if (ios && !standalone) {
    window.addEventListener('load', function () {
      try { if (localStorage.getItem('foh.installhint') === 'no') return; } catch (e) { /* show it */ }
      var d = document.createElement('div');
      d.className = 'installhint'; d.setAttribute('role', 'note');
      d.innerHTML = '<div><b>Install on your iPhone</b><span>Tap the Share button, then <b>Add to Home Screen</b>. It then opens like an app.</span></div><button type="button" aria-label="Dismiss">×</button>';
      d.querySelector('button').addEventListener('click', function () { d.remove(); try { localStorage.setItem('foh.installhint', 'no'); } catch (e) { /* fine */ } });
      document.body.appendChild(d);
    });
  }
})();
