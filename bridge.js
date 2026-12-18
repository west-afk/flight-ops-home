'use strict';
// Gives the page the same three services it gets on claude.ai (Linear tools, shared storage, user),
// but backed by the desktop app. Also adds sign-in, the update banner and an app group in Settings.
(function () {
  var N = window.native;
  var connected = false;
  var waiters = [];
  // A viewer chose not to connect: they get the weather and airspace pages, and no Linear data.
  var VIEW_KEY = 'foh-viewer';
  var viewer = false;
  try { viewer = localStorage.getItem(VIEW_KEY) === '1'; } catch (e) { /* storage blocked: ask every time */ }

  function el(tag, attrs) {
    var e = document.createElement(tag);
    if (attrs) for (var k in attrs) {
      if (k === 'class') e.className = attrs[k];
      else if (k === 'text') e.textContent = attrs[k];
      else e.setAttribute(k, attrs[k]);
    }
    for (var i = 2; i < arguments.length; i++) {
      var c = arguments[i];
      if (c == null) continue;
      e.appendChild(typeof c === 'string' ? document.createTextNode(c) : c);
    }
    return e;
  }

  function decode(e) {
    var m = String((e && e.message) || e);
    var r = /(?:^|Error: )([a-z_]+)\|([\s\S]*)$/.exec(m);
    var err = new Error(r ? r[2] : m);
    err.code = r ? r[1] : 'error';
    return err;
  }
  async function ipc(fn) {
    try { return await fn(); } catch (e) { throw decode(e); }
  }

  function whenConnected() {
    return connected || viewer ? Promise.resolve() : new Promise(function (r) { waiters.push(r); });
  }
  function release() {
    var w = waiters; waiters = [];
    w.forEach(function (r) { r(); });
  }
  function chooseViewer() {
    viewer = true;
    try { localStorage.setItem(VIEW_KEY, '1'); } catch (e) { /* remembered for this visit only */ }
    if (ov) { ov.hidden = true; keyIn.value = ''; }
    release();
  }
  function connectFromViewer() {
    try { localStorage.removeItem(VIEW_KEY); } catch (e) { /* ignore */ }
    location.reload();
  }
  function markConnected() {
    connected = true;
    release();
  }

  /* ---------- Linear tools ---------- */
  var mcp = {
    callTool: async function (server, tool, input) {
      try {
        var text = await ipc(function () { return N.callTool(tool, input || {}); });
        return { payload: text };
      } catch (e) {
        if (e.code === 'needs_reauth') { connected = false; showConnect('Linear rejected the saved key. Paste a new one.'); }
        throw e;
      }
    }
  };

  /* ---------- shared storage ---------- */
  var cache = { config: null, weeks: {} };
  var lastJson = '';
  var subs = [];
  var polling = false;
  function fire() { subs.slice().forEach(function (f) { try { f(); } catch (e) { /* subscriber errors stay local */ } }); }
  async function refresh() {
    var d = await ipc(function () { return N.dataLoad(); });
    var j = JSON.stringify(d);
    if (j !== lastJson) { lastJson = j; cache = { config: d.config && Object.keys(d.config).length ? d.config : null, weeks: d.weeks || {} }; fire(); }
  }
  function startPolling() {
    if (polling) return; polling = true;
    setInterval(function () { if (!document.hidden && connected) refresh().catch(function () {}); }, 45000);
  }
  function snapDoc(v) { return { exists: v != null, data: function () { return v; } }; }
  function subscribe(f, errcb) {
    subs.push(f);
    refresh().then(function () { f(); }, function (e) { if (errcb) errcb(e); else f(); });
    startPolling();
  }
  var db = {
    doc: function (path) {
      return {
        set: async function (obj) {
          await ipc(function () { return N.dataSet(path, obj); });
          if (path === 'config/main') cache.config = obj; else cache.weeks[path.slice(6)] = obj;
          lastJson = JSON.stringify({ config: cache.config || {}, weeks: cache.weeks });
          fire();
        },
        onSnapshot: function (cb, errcb) {
          subscribe(function () { cb(snapDoc(path === 'config/main' ? cache.config : cache.weeks[path.slice(6)] || null)); }, errcb);
        }
      };
    },
    collection: function (name) {
      return {
        onSnapshot: function (cb, errcb) {
          subscribe(function () {
            var docs = Object.keys(cache.weeks).map(function (k) { var v = cache.weeks[k]; return { id: k, data: function () { return v; } }; });
            cb({ docs: docs });
          }, errcb);
        }
      };
    }
  };
  var user = { canEdit: async function () { return true; }, isOwner: async function () { return true; } };

  window.claude = {
    use: async function (name) {
      if (name !== 'mcp' && name !== 'db' && name !== 'user') return null;
      await whenConnected();
      if (viewer && !connected) return null;
      return name === 'mcp' ? mcp : name === 'db' ? db : user;
    }
  };

  /* ---------- sign-in screen ---------- */
  var ov = null, keyIn, errEl, goBtn;
  function buildConnect() {
    keyIn = el('input', { type: 'password', class: 'fld', id: 'ln-key', placeholder: 'Personal API key', autocomplete: 'new-password', spellcheck: 'false', 'aria-label': 'Linear personal API key' });
    errEl = el('div', { class: 's bad', style: 'padding:0 16px;min-height:20px' });
    goBtn = el('button', { type: 'button', class: 'primary', text: 'Connect' });
    goBtn.addEventListener('click', submit);
    var viewBtn = el('button', { type: 'button', class: 'linkbtn', style: 'display:block;margin:14px auto 0;font-size:15px;font-weight:600', text: 'I\u2019m not an editor' });
    viewBtn.addEventListener('click', chooseViewer);
    var viewNote = el('div', { class: 's mut', style: 'text-align:center;padding:4px 16px 0;font-size:13px', text: 'Look around without a key: Weather & Airspace works fully. The log, Mission Notes and reports live in Linear, so they stay empty. You can connect later in Settings.' });
    keyIn.addEventListener('keydown', function (e) { if (e.key === 'Enter') { e.preventDefault(); submit(); } });
    document.head.appendChild(el('style', { text: '#ln-key:-webkit-autofill{-webkit-box-shadow:0 0 0 100px var(--card) inset;-webkit-text-fill-color:var(--ink)}' }));
    ov = el('div', { class: 'overlay', id: 'connect-ov', hidden: '' },
      el('div', { class: 'sheet', role: 'dialog', 'aria-modal': 'true', 'aria-labelledby': 'connect-title' },
        el('div', { class: 'sheet-head', style: 'grid-template-columns:1fr' }, el('h3', { id: 'connect-title', text: 'Connect to Linear' })),
        el('div', { class: 'sheet-body' },
          el('div', { class: 's mut', style: 'padding:0 16px 16px;font-size:15px;line-height:1.45', text: 'Editors: paste a personal API key so the log can read and update your Linear workspace. In Linear, open Settings, then Security and access, then Personal API keys, and create a new key. The key is stored encrypted on this device and is only ever sent to Linear.' }),
          el('div', { class: 'group' }, el('div', { class: 'row' }, el('label', { for: 'ln-key', class: 'grow' }, keyIn))),
          el('div', { style: 'height:10px' }), errEl, el('div', { style: 'height:8px' }), goBtn, viewBtn, viewNote)));
    document.body.appendChild(ov);
  }
  function showConnect(msg) {
    if (!ov) buildConnect();
    errEl.textContent = msg || '';
    keyIn.value = '';
    ov.hidden = false;
    setTimeout(function () { keyIn.focus(); }, 50);
  }
  async function submit() {
    var k = keyIn.value.trim();
    if (!k) { errEl.textContent = 'Paste your Linear API key first.'; return; }
    goBtn.disabled = true; errEl.textContent = '';
    try {
      await ipc(function () { return N.connect(k); });
      ov.hidden = true; keyIn.value = '';
      lastJson = '';
      markConnected();
    } catch (e) {
      errEl.textContent = e.message || 'Could not connect.';
    } finally { goBtn.disabled = false; }
  }

  /* ---------- update banner ---------- */
  var bar = null, upState = { status: 'idle' }, settingsStatus = null, info = { version: '' };
  function ensureBar() {
    if (bar) return bar;
    var style = el('style', { text: '.upbar{position:fixed;top:0;left:0;right:0;z-index:90;display:flex;gap:12px;align-items:center;justify-content:center;padding:10px 16px;background:var(--blue);color:#fff;font-size:15px}.upbar button{background:rgba(255,255,255,.22);color:#fff;border-radius:99px;padding:4px 14px;font-weight:600}' });
    document.head.appendChild(style);
    bar = el('div', { class: 'upbar', role: 'status', hidden: '' });
    document.body.appendChild(bar);
    return bar;
  }
  function describe(s) {
    if (s.status === 'checking') return 'Checking for updates…';
    if (s.status === 'downloading') return 'Downloading update' + (s.next ? ' ' + s.next : '') + (typeof s.percent === 'number' ? ' (' + s.percent + '%)' : '') + '…';
    if (s.status === 'ready') return 'Update ' + (s.next || '') + ' is ready. Restart to finish.';
    if (s.status === 'current') return 'You have the latest version.';
    if (s.status === 'error') return 'Could not check for updates.';
    if (s.status === 'unavailable') return 'Updates install themselves when you open the app.';
    return '';
  }
  function onUpdate(s) {
    upState = s;
    var b = ensureBar();
    if (s.status === 'ready') {
      b.textContent = '';
      var btn = el('button', { type: 'button', text: 'Restart to update' });
      btn.addEventListener('click', function () { N.installUpdate(); });
      b.appendChild(el('span', { text: 'A new version' + (s.next ? ' (' + s.next + ')' : '') + ' is ready.' + (s.notes ? ' ' + s.notes : '') }));
      b.appendChild(btn);
      b.hidden = false;
    } else b.hidden = true;
    document.documentElement.classList.toggle('has-upbar', !b.hidden);
    if (settingsStatus) settingsStatus.textContent = describe(s);
  }
  N.onUpdate(onUpdate);

  /* ---------- Settings group (used by the page) ---------- */
  window.appBridge = {
    get viewer() { return viewer && !connected; },
    connect: connectFromViewer,
    settingsGroup: function () {
      settingsStatus = el('div', { class: 's', text: describe(upState) });
      var chk = el('button', { type: 'button', class: 'linkbtn', text: 'Check for updates' });
      chk.addEventListener('click', function () { N.checkUpdates().catch(function () {}); });
      var isViewer = viewer && !connected;
      var out = el('button', { type: 'button', class: 'linkbtn', text: isViewer ? 'Connect to Linear' : 'Sign out' });
      if (isViewer) out.addEventListener('click', connectFromViewer);
      else out.addEventListener('click', async function () {
        await ipc(function () { return N.disconnect(); }).catch(function () {});
        connected = false; lastJson = '';
        showConnect('');
      });
      var ver = el('div', { class: 't', text: 'Version ' + info.version });
      var wn = el('div', { class: 's', text: info.notes ? 'What\'s new: ' + info.notes : '' });
      N.info().then(function (i) { info = i; ver.textContent = 'Version ' + i.version; wn.textContent = i.notes ? 'What\'s new: ' + i.notes : ''; });
      N.info().then(function (i) {
        if (i.platform !== 'linux' || !i.appImage || !pinHost) return;
        var pinSt = el('div', { class: 's', text: 'Adds the app to your applications menu, so you can pin it to the taskbar and it shows the right icon.' });
        var pinBtn = el('button', { type: 'button', class: 'linkbtn', text: 'Add to menu' });
        pinBtn.addEventListener('click', async function () {
          try { await ipc(function () { return N.installLauncher(); }); pinSt.textContent = 'Done. Open your applications menu, find Flight Operations Home, and pin it.'; pinSt.className = 's ok'; pinBtn.disabled = true; }
          catch (e) { pinSt.textContent = e.message || 'Could not add it.'; pinSt.className = 's bad'; }
        });
        pinHost.appendChild(el('div', { class: 'row' }, el('div', { class: 'grow' }, el('div', { class: 't', text: 'Pin to taskbar' }), pinSt), pinBtn));
      });
      var pinHost = el('div');
      var grp = el('div', { class: 'group' },
        el('div', { class: 'row' }, el('div', { class: 'grow' }, ver, wn, settingsStatus), chk),
        el('div', { class: 'row' }, el('div', { class: 'grow' }, el('div', { class: 't', text: 'Linear account' }), el('div', { class: 's', text: isViewer ? 'Not connected. You are viewing without Linear.' : 'Connected with a personal API key stored on this device.' })), out));
      grp.appendChild(pinHost);
      return grp;
    }
  };

  /* ---------- start ---------- */
  N.authStatus().then(function (s) {
    if (s && s.connected) { viewer = false; try { localStorage.removeItem(VIEW_KEY); } catch (e) { /* ignore */ } markConnected(); }
    else if (viewer) release();
    else showConnect('');
  }, function () { showConnect('Could not start. Please restart the app.'); });
})();
