/* Quanty web client. No framework, no inline scripts (strict CSP). */
(() => {
  'use strict';
  const $ = (id) => document.getElementById(id);
  const MD = globalThis.QuantyMD || globalThis.QuantiMD;
  const NS = 'http://www.w3.org/2000/svg';
  const MAX_FILES = 8;
  const MAX_FILE = 10 * 1024 * 1024;
  const coarse = () => matchMedia('(pointer:coarse)').matches;

  // One-time move of pre-rebrand localStorage keys (quanti.*) to quanty.*.
  // An existing quanty.* value always wins; the old key is removed either way.
  for (const k of ['theme', 'reason']) {
    const old = lsGet('quanti.' + k);
    if (old === null) continue;
    if (lsGet('quanty.' + k) === null) lsSet('quanty.' + k, old);
    lsSet('quanti.' + k, null);
  }

  const S = {
    user: null, settings: {}, models: [], model: null,
    convs: [], convId: null, messages: [], loading: false,
    busy: false, imgBusy: false, abort: null, seq: 0,
    pending: [], editId: null, imageMode: false,
    reason: lsGet('quanty.reason') === '1', search: '',
    rec: null, recTimer: 0, audio: null, audioMsg: null,
    pvHtml: '', pvCode: '', pvLang: '', pvKind: 'html', menuConv: null,
    projects: [], projId: null, mem: null,
    connCache: { at: 0, list: null }, connOff: false,
  };

  const E = {
    splash: $('splash'), splashMsg: $('splashMsg'), splashRetry: $('splashRetry'),
    login: $('login'), lgForm: $('lgForm'), lgId: $('lgId'), lgPw: $('lgPw'), lgErr: $('lgErr'), lgBtn: $('lgBtn'),
    app: $('app'), sidebar: $('sidebar'), backdrop: $('backdrop'), convList: $('convList'), search: $('search'),
    projList: $('projList'), emptyProj: $('emptyProj'),
    avatar: $('avatar'), userName: $('userName'), modelBtn: $('modelBtn'), modelName: $('modelName'), modelMenu: $('modelMenu'),
    main: $('main'), thread: $('thread'), empty: $('empty'), greet: $('greet'), messages: $('messages'), jump: $('jump'),
    input: $('input'), sendBtn: $('sendBtn'), plusBtn: $('plusBtn'), plusMenu: $('plusMenu'), modePills: $('modePills'), fileInput: $('fileInput'),
    micBtn: $('micBtn'), pending: $('pending'), editBanner: $('editBanner'), dropZone: $('dropZone'),
    ctx: $('ctxMenu'), chatMore: $('chatMore'), settings: $('settings'), preview: $('preview'), pvFrame: $('pvFrame'),
    pvCode: $('pvCode'), pvKind: $('pvKind'), pvReload: $('pvReload'),
    pvTabPreview: $('pvTabPreview'), pvTabCode: $('pvTabCode'),
    mentionMenu: $('mentionMenu'),
    cmdDlg: $('cmdDlg'), cmdInput: $('cmdInput'), cmdList: $('cmdList'), cmdClose: $('cmdClose'),
    sbStatus: $('sbStatus'), sbUsageBtn: $('sbUsageBtn'), sbUsageText: $('sbUsageText'),
    sbHandsBtn: $('sbHandsBtn'), sbHandsText: $('sbHandsText'),
    lightbox: $('lightbox'), lbImg: $('lbImg'), lbDl: $('lbDl'), toasts: $('toasts'),
  };

  // ---------- small helpers ----------
  function lsGet(k) { try { return localStorage.getItem(k); } catch { return null; } }
  function lsSet(k, v) { try { if (v == null) localStorage.removeItem(k); else localStorage.setItem(k, v); } catch { /* blocked */ } }
  function el(tag, cls, text) {
    const n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text != null) n.textContent = text;
    return n;
  }
  function icon(name, cls) {
    const s = document.createElementNS(NS, 'svg');
    s.setAttribute('class', 'ic' + (cls ? ' ' + cls : ''));
    s.setAttribute('aria-hidden', 'true');
    const u = document.createElementNS(NS, 'use');
    u.setAttribute('href', '#i-' + name);
    s.append(u);
    return s;
  }
  function iconBtn(name, label, onClick) {
    const b = el('button', 'icon-btn sm');
    b.type = 'button';
    b.title = label;
    b.setAttribute('aria-label', label);
    b.append(icon(name));
    b.addEventListener('click', onClick);
    return b;
  }
  function toast(msg, err) {
    const t = el('div', 'toast' + (err ? ' err' : ''), msg);
    E.toasts.append(t);
    setTimeout(() => t.remove(), err ? 5000 : 2600);
  }
  function fmtSize(n) {
    if (!n && n !== 0) return '';
    if (n < 1024) return n + ' B';
    if (n < 1048576) return (n / 1024).toFixed(n < 10240 ? 1 : 0) + ' KB';
    return (n / 1048576).toFixed(1) + ' MB';
  }
  function mediaUrl(key) { return '/media/' + String(key).split('/').map(encodeURIComponent).join('/'); }
  const TIER_ALIAS = { crust: 'crust', fast: 'crust', mantle: 'mantle', pro: 'mantle', code: 'mantle', vision: 'mantle', core: 'core', think: 'core', open: 'core' };
  function modelByKey(k) {
    if (typeof k !== 'string' || !k) return null;
    const raw = k.toLowerCase();
    const bare = raw.replace(/^quant[iy]-/, '').replace(/^quant-/, '');
    const direct = S.models.find((m) => m.key === raw || m.key === bare);
    if (direct) return direct;
    const tid = TIER_ALIAS[bare];
    return tid ? (S.models.find((m) => m.key === tid) || null) : null;
  }
  function modelLabel(k) { if (k === 'image') return 'Image'; const m = modelByKey(k); return m ? m.name : ''; }
  function firstName() {
    const n = ((S.user && (S.user.displayName || S.user.handle)) || '').split(/\s+/)[0] || '';
    return n ? n.charAt(0).toUpperCase() + n.slice(1) : '';
  }
  async function copyText(text, btn) {
    let ok = false;
    try { await navigator.clipboard.writeText(text); ok = true; } catch {
      const ta = el('textarea');
      ta.value = text;
      document.body.append(ta);
      ta.select();
      try { ok = document.execCommand('copy'); } catch { ok = false; }
      ta.remove();
    }
    if (!ok) { toast('Could not copy', true); return; }
    if (btn) {
      const old = [...btn.childNodes];
      if (btn.classList.contains('code-btn')) { btn.textContent = 'Copied'; setTimeout(() => btn.replaceChildren(...old), 1200); }
      else { btn.replaceChildren(icon('check')); setTimeout(() => btn.replaceChildren(...old), 1200); }
    } else toast('Copied');
  }
  function download(name, text, type) {
    const url = URL.createObjectURL(new Blob([text], { type: type || 'text/markdown;charset=utf-8' }));
    const a = el('a');
    a.href = url;
    a.download = name;
    document.body.append(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 2000);
  }

  // ---------- API ----------
  async function api(path, opts = {}) {
    const method = opts.method || 'GET';
    const headers = { ...(opts.headers || {}) };
    if (method !== 'GET' && method !== 'HEAD') headers['x-quanty'] = '1';
    let body = opts.body;
    if (body !== undefined && !opts.raw) { headers['content-type'] = 'application/json'; body = JSON.stringify(body); }
    return fetch(path, { method, headers, body, signal: opts.signal, credentials: 'same-origin', cache: 'no-store' });
  }
  async function errorFrom(res) {
    let data = null;
    try { data = await res.json(); } catch { /* not json */ }
    const e = new Error((data && data.error && data.error.message) || `Request failed (${res.status})`);
    e.status = res.status;
    e.code = data && data.error && data.error.code;
    return e;
  }
  async function apiJson(path, opts = {}) {
    let res;
    try { res = await api(path, opts); } catch (e) {
      if (e.name === 'AbortError') throw e;
      const err = new Error(navigator.onLine ? 'Network error. Try again.' : 'You are offline.');
      err.status = 0;
      throw err;
    }
    if (!res.ok) {
      const e = await errorFrom(res);
      if (res.status === 401 && !opts.noAuthRedirect) showLogin();
      throw e;
    }
    return res.json();
  }

  // ---------- theme ----------
  function applyTheme(t) {
    const mode = t === 'light' || t === 'system' ? t : 'dark';
    document.documentElement.setAttribute('data-theme', mode);
    const dark = mode === 'dark' || (mode === 'system' && matchMedia('(prefers-color-scheme: dark)').matches);
    $('themeColor').setAttribute('content', dark ? '#090A0E' : '#ffffff');
  }
  matchMedia('(prefers-color-scheme: dark)').addEventListener('change', () => applyTheme(lsGet('quanty.theme') || 'dark'));
  applyTheme(lsGet('quanty.theme') || 'dark');

  // ---------- boot & auth ----------
  async function boot() {
    E.splashMsg.textContent = '';
    E.splashRetry.hidden = true;
    try {
      const [mr, sess] = await Promise.all([apiJson('/api/models'), api('/api/session')]);
      S.models = mr.models || [];
      if (sess.status === 401) { showLogin(); return; }
      if (!sess.ok) throw await errorFrom(sess);
      const data = await sess.json();
      if (!data || !data.authenticated) { showLogin(); return; }
      onSignedIn(data);
    } catch (e) {
      E.splashMsg.textContent = 'Quanty could not load. ' + (navigator.onLine ? 'Please try again.' : 'You are offline.');
      E.splashRetry.hidden = false;
    }
  }
  E.splashRetry.addEventListener('click', boot);

  function showLogin() {
    stop();
    S.user = null;
    E.splash.hidden = true;
    E.app.hidden = true;
    E.login.hidden = false;
    E.lgErr.hidden = true;
    E.lgBtn.disabled = false;
    E.lgBtn.textContent = 'Sign in';
    setTimeout(() => (E.lgId.value ? E.lgPw : E.lgId).focus(), 50);
  }

  E.lgForm.addEventListener('submit', async (ev) => {
    ev.preventDefault();
    const identifier = E.lgId.value.trim();
    const password = E.lgPw.value;
    if (!identifier || !password) { E.lgErr.textContent = 'Enter your QuantMail ID and password.'; E.lgErr.hidden = false; return; }
    E.lgErr.hidden = true;
    E.lgBtn.disabled = true;
    E.lgBtn.textContent = 'Signing in…';
    try {
      if (!S.models.length) S.models = (await apiJson('/api/models')).models || [];
      const data = await apiJson('/api/auth/login', { method: 'POST', body: { identifier, password }, noAuthRedirect: true });
      E.lgPw.value = '';
      onSignedIn(data);
    } catch (e) {
      E.lgErr.textContent = e.message;
      E.lgErr.hidden = false;
      E.lgBtn.disabled = false;
      E.lgBtn.textContent = 'Sign in';
    }
  });

  function onSignedIn(data) {
    S.user = data.user;
    S.settings = data.settings || {};
    S.model = modelByKey(S.settings.defaultModel) || S.model || S.models[0] || null;
    E.splash.hidden = true;
    E.login.hidden = true;
    E.app.hidden = false;
    const name = S.user.displayName || S.user.handle || 'You';
    E.userName.textContent = name;
    E.avatar.textContent = name.slice(0, 1);
    renderModelMenu();
    updateComposer();
    S.projId = null;
    S.projects = [];
    S.mem = null;
    renderProjects();
    loadConvs();
    loadProjects();
    loadSidebarStatus();
    route();
  }

  // ---------- routing ----------
  function route() {
    const m = location.pathname.match(/^\/c\/([A-Za-z0-9_]{1,40})$/);
    if (m) openConv(m[1], false); else newChat(false);
  }
  window.addEventListener('popstate', () => { if (S.user) route(); });

  function setTitle() {
    const c = S.convs.find((x) => x.id === S.convId);
    document.title = c && c.title && c.title !== 'New chat' ? c.title + ' · Quanty' : 'Quanty';
    syncShareBtn();
  }
  function syncShareBtn() {
    const has = !!S.convId;
    $('shareTop').hidden = !has;
    E.chatMore.hidden = !has;
  }

  function newChat(push = true) {
    stop();
    S.seq++;
    S.convId = null;
    S.messages = [];
    S.loading = false;
    S.connOff = false;
    cancelEdit();
    updateComposer();
    closePreview();
    clearToolActs();
    if (push && location.pathname !== '/') history.pushState(null, '', '/');
    renderMessages();
    renderConvs();
    setTitle();
    closeSidebar();
    if (!coarse()) E.input.focus();
  }

  async function openConv(id, push = true) {
    stop();
    const seq = ++S.seq;
    S.convId = id;
    S.messages = [];
    S.loading = true;
    S.connOff = false;
    cancelEdit();
    updateComposer();
    closePreview();
    clearToolActs();
    syncShareBtn();
    if (push) history.pushState(null, '', '/c/' + id);
    renderMessages();
    renderConvs();
    closeSidebar();
    try {
      const data = await apiJson('/api/conversations/' + encodeURIComponent(id));
      if (seq !== S.seq) return;
      S.loading = false;
      S.messages = (data.messages || []).map(normalize);
      const cm = data.conversation && modelByKey(data.conversation.model);
      if (cm) { S.model = cm; renderModelMenu(); updateComposer(); }
      if (data.conversation) upsertConv(data.conversation, false);
      renderMessages();
      scrollBottom();
      setTitle();
      loadActions(id, seq);
    } catch (e) {
      if (seq !== S.seq) return;
      S.loading = false;
      if (e.status === 401) return;
      toast(e.status === 404 ? 'That chat was not found.' : e.message, true);
      if (e.status === 404) { history.replaceState(null, '', '/'); newChat(false); } else renderMessages();
    }
  }

  function normalize(m) {
    return {
      id: m.id || null, role: m.role, content: m.content || '', reasoning: m.reasoning || '',
      model: m.model || '', attachments: Array.isArray(m.attachments) ? m.attachments : [], created_at: m.created_at,
      versions: m.versions && m.versions.count > 1 && Array.isArray(m.versions.ids) ? m.versions : null,
      feedback: m.feedback === 1 || m.feedback === -1 ? m.feedback : null, feedbackReason: m.feedbackReason || null,
    };
  }

  // Feedback (W7): thumbs up/down per reply; thumbs down offers an optional reason.
  const FB_REASONS = ['Not accurate', 'Not helpful', 'Did not follow instructions', 'Too long', 'Unsafe or harmful'];
  async function setFeedback(m, value, reason) {
    if (!m.id || m.fbBusy) return;
    const before = [m.feedback, m.feedbackReason];
    m.fbBusy = true;
    m.feedback = value || null;
    if (value !== -1) m.feedbackReason = null;
    refreshActions();
    try {
      const body = { value };
      if (reason !== undefined) body.reason = reason;
      const r = await apiJson('/api/messages/' + encodeURIComponent(m.id) + '/feedback', { method: 'PUT', body });
      m.feedback = r.feedback;
      m.feedbackReason = r.feedbackReason;
      return true;
    } catch (e) {
      [m.feedback, m.feedbackReason] = before;
      if (e.status !== 401) toast(e.message, true);
      return false;
    } finally { m.fbBusy = false; refreshActions(); }
  }
  function closeFbPanel(m) {
    if (m._el && m._el.fb) { m._el.fb.remove(); m._el.fb = null; }
  }
  function openFbPanel(m) {
    closeFbPanel(m);
    const box = el('form', 'fb-panel');
    box.setAttribute('aria-label', 'Tell us what went wrong');
    const head = el('div', 'fb-head');
    head.append(el('span', '', 'What went wrong? (optional)'), iconBtn('x', 'Close', () => closeFbPanel(m)));
    const chips = el('div', 'fb-chips');
    let picked = '';
    for (const r of FB_REASONS) {
      const c = el('button', 'chip-btn', r);
      c.type = 'button';
      c.setAttribute('aria-pressed', 'false');
      c.addEventListener('click', () => {
        picked = picked === r ? '' : r;
        for (const x of chips.children) x.setAttribute('aria-pressed', String(x.textContent === picked));
      });
      chips.append(c);
    }
    const ta = el('textarea', 'fb-text');
    ta.rows = 2;
    ta.maxLength = 450;
    ta.placeholder = 'Add details';
    ta.setAttribute('aria-label', 'Details');
    const row = el('div', 'fb-row');
    const sub = el('button', 'btn primary', 'Send');
    sub.type = 'submit';
    row.append(sub);
    box.append(head, chips, ta, row);
    box.addEventListener('submit', async (e) => {
      e.preventDefault();
      const text = ta.value.trim();
      const reason = [picked, text].filter(Boolean).join(': ').slice(0, 500);
      if (!reason) { closeFbPanel(m); return; }
      sub.disabled = true;
      if (await setFeedback(m, -1, reason)) { closeFbPanel(m); toast('Thanks for the feedback.'); }
      else sub.disabled = false;
    });
    box.addEventListener('keydown', (e) => { if (e.key === 'Escape') { e.stopPropagation(); closeFbPanel(m); } });
    m._el.acts.after(box);
    m._el.fb = box;
    chips.firstChild.focus();
  }
  function feedbackBtns(m) {
    const up = iconBtn('thumb-up', 'Good response', async () => {
      closeFbPanel(m);
      await setFeedback(m, m.feedback === 1 ? 0 : 1);
    });
    const down = iconBtn('thumb-down', 'Bad response', async () => {
      if (m.feedback === -1) { closeFbPanel(m); await setFeedback(m, 0); return; }
      if (await setFeedback(m, -1)) openFbPanel(m);
    });
    up.setAttribute('aria-pressed', String(m.feedback === 1));
    down.setAttribute('aria-pressed', String(m.feedback === -1));
    up.classList.toggle('on', m.feedback === 1);
    down.classList.toggle('on', m.feedback === -1);
    up.disabled = down.disabled = !!m.fbBusy;
    return [up, down];
  }

  // Versions (W6/W8): after a regenerate or edit, pick up the new "i/n" counters from the server.
  async function syncVersions(convId, seq) {
    try {
      const data = await apiJson('/api/conversations/' + encodeURIComponent(convId));
      if (seq !== S.seq || S.convId !== convId || S.busy) return;
      const byId = new Map((data.messages || []).map((m) => [m.id, normalize(m)]));
      for (const m of S.messages) if (m.id && byId.has(m.id)) m.versions = byId.get(m.id).versions;
      refreshActions();
    } catch { /* counters only; the chat still works */ }
  }
  let verBusy = false;
  async function switchVersion(m, dir) {
    const v = m.versions;
    if (!v || S.busy || verBusy || !S.convId) return;
    const target = v.ids[v.index - 1 + dir];
    if (!target) return;
    verBusy = true;
    const seq = S.seq;
    const convId = S.convId;
    try {
      const data = await apiJson(`/api/conversations/${encodeURIComponent(convId)}/messages/${encodeURIComponent(target)}/activate`, { method: 'POST', body: {} });
      if (seq !== S.seq || S.convId !== convId) return;
      stopAudio();
      S.messages = (data.messages || []).map(normalize);
      const y = E.thread.scrollTop;
      renderMessages();
      E.thread.scrollTop = y;
    } catch (e) {
      if (e.status !== 401) toast(e.status === 409 ? 'That version is no longer available.' : e.message, true);
      if (e.status === 409 && seq === S.seq) openConv(convId, false);
    } finally { verBusy = false; }
  }
  function versionPager(m) {
    const v = m.versions;
    const box = el('div', 'ver');
    const prev = iconBtn('left', 'Previous version', () => switchVersion(m, -1));
    const next = iconBtn('right', 'Next version', () => switchVersion(m, 1));
    prev.disabled = v.index <= 1 || S.busy;
    next.disabled = v.index >= v.count || S.busy;
    const n = el('span', 'ver-n', `${v.index}/${v.count}`);
    n.setAttribute('aria-label', `Version ${v.index} of ${v.count}`);
    box.append(prev, n, next);
    return box;
  }

  // ---------- sidebar ----------
  async function loadConvs() {
    const q = S.search;
    try {
      const data = await apiJson('/api/conversations' + (q ? '?q=' + encodeURIComponent(q) : ''));
      if (q !== S.search) return;
      S.convs = data.conversations || [];
      renderConvs();
      setTitle();
    } catch (e) {
      if (e.status !== 401) toast(e.message, true);
    }
  }
  let searchTimer = 0;
  E.search.addEventListener('input', () => {
    clearTimeout(searchTimer);
    searchTimer = setTimeout(() => { S.search = E.search.value.trim(); loadConvs(); }, 250);
  });

  function upsertConv(c, bump) {
    let x = S.convs.find((v) => v.id === c.id);
    if (x) Object.assign(x, c);
    else { x = { title: 'New chat', pinned: 0, updated_at: Date.now(), ...c }; S.convs.unshift(x); }
    if (bump) {
      x.updated_at = Date.now();
      S.convs.sort((a, b) => (b.pinned - a.pinned) || (b.updated_at - a.updated_at));
    }
    renderConvs();
  }

  // Pinned, Today, Yesterday, Previous 7 days, Previous 30 days, then one group per month ("March 2026").
  function groupOf(c) {
    if (c.pinned) return 'Pinned';
    const d0 = new Date(); d0.setHours(0, 0, 0, 0);
    const t = c.updated_at || 0;
    if (t >= d0.getTime()) return 'Today';
    if (t >= d0.getTime() - 86400000) return 'Yesterday';
    if (t >= d0.getTime() - 6 * 86400000) return 'Previous 7 days';
    if (t >= d0.getTime() - 29 * 86400000) return 'Previous 30 days';
    if (!t) return 'Older';
    return new Date(t).toLocaleDateString('en', { month: 'long', year: 'numeric' });
  }

  function renderConvs() {
    const list = E.convList;
    list.textContent = '';
    const shown = S.projId ? S.convs.filter((c) => c.project_id === S.projId) : S.convs;
    if (!shown.length) {
      list.append(el('div', 'conv-empty', S.search ? 'No chats match your search.' : S.projId ? 'No chats in this project yet.' : 'Your chats will appear here.'));
      return;
    }
    let last = '';
    for (const c of shown) {
      const g = groupOf(c);
      if (g !== last) { list.append(el('div', 'conv-group', g)); last = g; }
      const row = el('div', 'conv' + (c.id === S.convId ? ' active' : ''));
      row.dataset.id = c.id;
      const a = el('a');
      a.href = '/c/' + c.id;
      if (c.pinned) a.append(icon('pin', 'pin-ic'));
      a.append(el('span', '', c.title || 'New chat'));
      a.addEventListener('click', (ev) => {
        if (ev.ctrlKey || ev.metaKey || ev.shiftKey || ev.button) return;
        ev.preventDefault();
        if (c.id !== S.convId || S.loading) openConv(c.id); else closeSidebar();
      });
      const more = el('button', 'more');
      more.type = 'button';
      more.setAttribute('aria-label', 'Chat options');
      more.setAttribute('aria-haspopup', 'menu');
      more.append(icon('more'));
      more.addEventListener('click', (ev) => { ev.stopPropagation(); openConvMenu(c, more); });
      row.append(a, more);
      list.append(row);
    }
  }

  function openConvMenu(c, anchor, opts) {
    closeMenus();
    const header = !!(opts && opts.header);
    S.menuConv = c.id;
    anchor.setAttribute('aria-expanded', 'true');
    const m = E.ctx;
    m.textContent = '';
    const sheet = header && matchMedia('(max-width: 600px)').matches;
    m.classList.toggle('sheet', sheet);
    const item = (ic, label, fn, cls) => {
      const b = el('button', cls || '');
      b.type = 'button';
      b.setAttribute('role', 'menuitem');
      b.append(icon(ic, 'sm'), el('span', '', label));
      b.addEventListener('click', () => { closeMenus(); fn(); });
      m.append(b);
    };
    if (!header) item('edit', 'Rename', () => startRename(c));
    item('pin', c.pinned ? 'Unpin' : 'Pin', () => patchConv(c, { pinned: !c.pinned }));
    // Deferred so the document click handler does not close the new menu on the same click.
    item('folder', 'Move to project', () => setTimeout(() => openMoveMenu(c, anchor), 0));
    if (!header) item('share', 'Share', () => openShare(c));
    item('download', 'Export as Markdown', () => exportConv(c));
    item('trash', 'Delete', () => deleteConv(c), 'danger');
    showCtx(anchor, sheet);
  }

  function showCtx(anchor, sheet) {
    const m = E.ctx;
    m.hidden = false;
    if (sheet) {
      m.style.left = '';
      m.style.top = '';
    } else {
      const r = anchor.getBoundingClientRect();
      const w = m.offsetWidth, h = m.offsetHeight;
      m.style.left = Math.max(8, Math.min(r.left, innerWidth - w - 8)) + 'px';
      m.style.top = (r.bottom + h + 8 > innerHeight ? Math.max(8, r.top - h - 4) : r.bottom + 4) + 'px';
    }
    const f = m.querySelector('button[aria-checked=true]') || m.querySelector('button');
    if (f) f.focus();
  }
  // W14 follow-up: arrow/Home/End navigation for the shared chat context menu.
  E.ctx.addEventListener('keydown', (e) => {
    const items = [...E.ctx.querySelectorAll('[role="menuitem"],[role="menuitemradio"]')]
      .filter((b) => !b.disabled && b.getAttribute('aria-disabled') !== 'true');
    const i = items.indexOf(document.activeElement);
    let j = -1;
    if (e.key === 'ArrowDown') j = i < 0 ? 0 : (i + 1) % items.length;
    else if (e.key === 'ArrowUp') j = i <= 0 ? items.length - 1 : i - 1;
    else if (e.key === 'Home') j = 0;
    else if (e.key === 'End') j = items.length - 1;
    else if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); closeMenus(); return; }
    else if (e.key === 'Tab') { closeMenus(); return; }
    if (j < 0 || !items.length) return;
    e.preventDefault();
    items[j].focus();
  });

  // Second step of the chat menu: pick a project (or none) for the chat.
  function openMoveMenu(c, anchor) {
    closeMenus();
    S.menuConv = c.id;
    anchor.setAttribute('aria-expanded', 'true');
    const m = E.ctx;
    m.textContent = '';
    const cur = c.project_id || null;
    const opt = (ic, label, id) => {
      const b = el('button', 'ctx-opt');
      b.type = 'button';
      b.setAttribute('role', 'menuitemradio');
      b.setAttribute('aria-checked', String(cur === id));
      b.append(icon(ic, 'sm'), el('span', '', label));
      if (cur === id) b.append(icon('check', 'sm ctx-check'));
      b.addEventListener('click', () => { closeMenus(); if (cur !== id) patchConv(c, { project_id: id }); });
      m.append(b);
    };
    opt('chats', 'No project', null);
    for (const p of S.projects) opt('folder', p.name, p.id);
    const nb = el('button');
    nb.type = 'button';
    nb.setAttribute('role', 'menuitem');
    nb.append(icon('plus', 'sm'), el('span', '', 'New project…'));
    nb.addEventListener('click', () => { closeMenus(); openProjDlg(null, (p) => patchConv(c, { project_id: p.id })); });
    m.append(nb);
    showCtx(anchor);
  }

  function startRename(c) {
    const row = E.convList.querySelector(`.conv[data-id="${c.id}"]`);
    if (!row) return;
    const a = row.querySelector('a');
    const inp = el('input');
    inp.value = c.title || '';
    inp.maxLength = 120;
    inp.setAttribute('aria-label', 'Chat title');
    a.replaceWith(inp);
    row.querySelector('.more').hidden = true;
    inp.focus();
    inp.select();
    let done = false;
    const finish = (save) => {
      if (done) return;
      done = true;
      const t = inp.value.replace(/\s+/g, ' ').trim();
      if (save && t && t !== c.title) patchConv(c, { title: t }); else renderConvs();
    };
    inp.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') { e.preventDefault(); finish(true); }
      if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); finish(false); }
    });
    inp.addEventListener('blur', () => finish(true));
  }

  async function patchConv(c, patch) {
    try {
      const data = await apiJson('/api/conversations/' + c.id, { method: 'PATCH', body: patch });
      upsertConv(data.conversation || { ...c, ...patch }, false);
      if (patch.pinned !== undefined) S.convs.sort((a, b) => (b.pinned - a.pinned) || (b.updated_at - a.updated_at));
      renderConvs();
      setTitle();
    } catch (e) { toast(e.message, true); renderConvs(); }
  }

  async function deleteConv(c) {
    if (!confirm(`Delete "${c.title || 'this chat'}"? This cannot be undone.`)) return;
    try {
      await apiJson('/api/conversations/' + c.id, { method: 'DELETE' });
      S.convs = S.convs.filter((x) => x.id !== c.id);
      renderConvs();
      if (S.convId === c.id) newChat();
      toast('Chat deleted');
    } catch (e) { toast(e.message, true); }
  }

  async function exportConv(c) {
    try {
      const msgs = c.id === S.convId && !S.loading ? S.messages : (await apiJson('/api/conversations/' + c.id)).messages.map(normalize);
      let md = `# ${c.title || 'Quanty chat'}\n\n`;
      for (const m of msgs) {
        md += m.role === 'user' ? '## You\n\n' : `## Quanty${m.model ? ' (' + modelLabel(m.model) + ')' : ''}\n\n`;
        if (m.content) md += m.content + '\n\n';
        for (const a of m.attachments || []) md += `- Attachment: ${a.name || 'file'}\n`;
        if ((m.attachments || []).length) md += '\n';
      }
      const name = (c.title || 'quanty-chat').replace(/[^\w\- ]+/g, '').trim().replace(/\s+/g, '-').slice(0, 60) || 'quanty-chat';
      download(name + '.md', md);
    } catch (e) { toast(e.message, true); }
  }

  function openSidebar() { E.app.classList.add('sb-open'); E.backdrop.hidden = false; }
  function closeSidebar() {
    const wasOpen = E.app.classList.contains('sb-open');
    E.app.classList.remove('sb-open'); E.backdrop.hidden = true;
    // The closed mobile drawer is visibility:hidden, so move focus out of it instead of dropping it to <body>.
    if (wasOpen && E.sidebar.contains(document.activeElement)) $('sbOpen').focus();
  }
  $('sbOpen').addEventListener('click', openSidebar);
  $('sbClose').addEventListener('click', closeSidebar);
  E.backdrop.addEventListener('click', closeSidebar);

  // Desktop: the sidebar collapses to an icon rail; the choice is kept in quanty.sidebar.
  // Mobile (<=860px) keeps the off-canvas drawer above; .sb-collapsed has no effect there.
  const desktopMQ = matchMedia('(min-width:861px)');
  const sbToggle = $('sbToggle');
  function setCollapsed(on, persist = true) {
    E.app.classList.toggle('sb-collapsed', on);
    sbToggle.setAttribute('aria-expanded', String(!on));
    if (persist) lsSet('quanty.sidebar', on ? 'collapsed' : 'expanded');
    const a = document.activeElement;
    if (on && a && E.sidebar.contains(a) && !a.getClientRects().length) sbToggle.focus();
  }
  function toggleSidebar() {
    if (desktopMQ.matches) setCollapsed(!E.app.classList.contains('sb-collapsed'));
    else if (E.app.classList.contains('sb-open')) closeSidebar();
    else openSidebar();
  }
  function focusSearch() {
    if (S.user && E.cmdDlg && typeof openCmdDlg === 'function') { openCmdDlg(); return; }
    if (desktopMQ.matches) { if (E.app.classList.contains('sb-collapsed')) setCollapsed(false); } else openSidebar();
    E.search.focus();
  }
  sbToggle.addEventListener('click', toggleSidebar);
  $('railSearch').addEventListener('click', focusSearch);
  setCollapsed(lsGet('quanty.sidebar') === 'collapsed', false);
  $('newChat').addEventListener('click', () => newChat());
  $('newChatTop').addEventListener('click', () => newChat());
  $('brand').addEventListener('click', (e) => { e.preventDefault(); newChat(); });

  // ---------- projects ----------
  async function loadProjects() {
    try {
      S.projects = (await apiJson('/api/projects')).projects || [];
    } catch (e) {
      if (e.status !== 401) toast(e.message, true);
      return;
    }
    if (S.projId && !S.projects.some((p) => p.id === S.projId)) S.projId = null;
    renderProjects();
    renderConvs();
    if (!S.convId && !S.loading) renderMessages();
  }

  function sortProjects() { S.projects.sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: 'base' })); }

  function renderProjects() {
    const list = E.projList;
    list.textContent = '';
    const row = (ic, label, id, p) => {
      const r = el('div', 'proj' + (S.projId === id ? ' active' : ''));
      const b = el('button', 'proj-btn');
      b.type = 'button';
      b.setAttribute('aria-pressed', String(S.projId === id));
      b.append(icon(ic, 'sm'), el('span', '', label));
      b.addEventListener('click', () => selectProject(id));
      r.append(b);
      if (p) {
        const acts = el('div', 'proj-acts');
        acts.append(iconBtn('edit', 'Edit project ' + p.name, () => openProjDlg(p)), iconBtn('trash', 'Delete project ' + p.name, () => deleteProject(p)));
        r.append(acts);
      }
      list.append(r);
    };
    row('chats', 'All chats', null, null);
    for (const p of S.projects) row('folder', p.name, p.id, p);
  }

  function selectProject(id) {
    S.projId = id;
    renderProjects();
    const cur = S.convs.find((x) => x.id === S.convId);
    if (id && S.convId && (!cur || cur.project_id !== id)) newChat();
    else { renderConvs(); if (!S.convId) renderMessages(); closeSidebar(); }
  }

  async function deleteProject(p) {
    if (!confirm(`Delete the project "${p.name}"? Its chats are kept and moved out of the project.`)) return;
    try {
      await apiJson('/api/projects/' + encodeURIComponent(p.id), { method: 'DELETE' });
      S.projects = S.projects.filter((x) => x.id !== p.id);
      for (const c of S.convs) if (c.project_id === p.id) c.project_id = null;
      if (S.projId === p.id) S.projId = null;
      renderProjects();
      renderConvs();
      if (!S.convId) renderMessages();
      toast('Project deleted');
      loadConvs();
    } catch (e) { toast(e.message, true); }
  }

  const pj = { dlg: $('projDlg'), title: $('pjTitle'), name: $('pjName'), ins: $('pjIns'), err: $('pjErr'), save: $('pjSave'), proj: null, done: null };
  function openProjDlg(p, done) {
    closeMenus();
    pj.proj = p || null;
    pj.done = done || null;
    pj.title.textContent = p ? 'Edit project' : 'New project';
    pj.save.textContent = p ? 'Save' : 'Create project';
    pj.name.value = p ? p.name : '';
    pj.ins.value = p ? p.instructions || '' : '';
    pj.err.hidden = true;
    pj.save.disabled = false;
    pj.dlg.showModal();
    pj.name.focus();
  }
  function pjFail(msg) { pj.err.textContent = msg; pj.err.hidden = false; }
  async function saveProject() {
    const name = pj.name.value.replace(/\s+/g, ' ').trim();
    const instructions = pj.ins.value.trim();
    if (!name || name.length > 80) { pjFail('Enter a project name of 1 to 80 characters.'); pj.name.focus(); return; }
    if (instructions.length > 4000) { pjFail('Instructions can be up to 4000 characters.'); return; }
    pj.err.hidden = true;
    pj.save.disabled = true;
    const p = pj.proj;
    try {
      const data = p
        ? await apiJson('/api/projects/' + encodeURIComponent(p.id), { method: 'PATCH', body: { name, instructions } })
        : await apiJson('/api/projects', { method: 'POST', body: { name, instructions } });
      const saved = data.project;
      if (p) S.projects = S.projects.map((x) => (x.id === saved.id ? saved : x)); else S.projects.push(saved);
      sortProjects();
      const done = pj.done;
      pj.dlg.close();
      renderProjects();
      if (!S.convId) renderMessages();
      toast(p ? 'Project saved' : 'Project created');
      if (done) done(saved); else if (!p) selectProject(saved.id);
    } catch (e) { pjFail(e.message); pj.save.disabled = false; }
  }
  $('projNew').addEventListener('click', () => openProjDlg(null));
  pj.save.addEventListener('click', saveProject);
  pj.name.addEventListener('keydown', (e) => { if (e.key === 'Enter' && !e.isComposing) { e.preventDefault(); saveProject(); } });
  $('pjClose').addEventListener('click', () => pj.dlg.close());
  $('pjCancel').addEventListener('click', () => pj.dlg.close());
  pj.dlg.addEventListener('click', (e) => { if (e.target === pj.dlg) pj.dlg.close(); });
  pj.dlg.addEventListener('close', () => { pj.proj = null; pj.done = null; });

  // ---------- model picker (Crust / Mantle / Core tiers, ADR-026) ----------
  const MODEL_TIERS = [
    { id: 'crust', label: 'Crust · Fast everyday', keys: new Set(['crust', 'fast']) },
    { id: 'mantle', label: 'Mantle · Balanced, Code & Vision', keys: new Set(['mantle', 'pro', 'code', 'vision']) },
    { id: 'core', label: 'Core · Deep Reasoning & Research', keys: new Set(['core', 'think', 'open']) },
  ];
  function tierForModel(m) {
    const bare = String((m && (m.key || m)) || '').replace(/^quant[iy]-/, '').replace(/^quant-/, '');
    for (const t of MODEL_TIERS) if (t.keys.has(bare)) return t.id;
    return 'mantle';
  }
  function renderModelMenu() {
    E.modelName.textContent = S.imageMode ? 'Quanty Image' : (S.model ? S.model.name : 'Quanty');
    const menu = E.modelMenu;
    menu.textContent = '';
    for (const m of S.models) {
      const b = el('button', 'mm-item');
      b.type = 'button';
      b.setAttribute('role', 'option');
      b.setAttribute('aria-selected', String(!S.imageMode && S.model && m.key === S.model.key));
      const main = el('div', 'mm-main');
      const name = el('div', 'mm-name', m.name);
      if (m.vision) name.append(el('span', 'badge', 'Vision'));
      if (m.reasoning === 'toggle') name.append(el('span', 'badge acc', 'Think toggle'));
      else if (m.reasoning === 'always') name.append(el('span', 'badge acc', 'Reasoning'));
      if (m.premium) name.append(el('span', 'badge', 'Limited'));
      if (S.settings && modelByKey(S.settings.defaultModel) && modelByKey(S.settings.defaultModel).key === m.key) name.append(el('span', 'badge', 'Default'));
      main.append(name, el('div', 'mm-desc', m.desc || ''));
      b.append(main, icon('check', 'mm-check'));
      b.addEventListener('click', () => {
        S.model = m;
        if (S.imageMode) setImageMode(false);
        closeMenus();
        renderModelMenu();
        updateComposer();
        E.input.focus();
      });
      menu.append(b);
    }
  }
  E.modelBtn.addEventListener('click', (e) => {
    e.stopPropagation();
    const open = E.modelMenu.hidden;
    closeMenus();
    if (open) {
      E.modelMenu.hidden = false;
      E.modelBtn.setAttribute('aria-expanded', 'true');
      const sel = E.modelMenu.querySelector('[aria-selected=true]') || E.modelMenu.querySelector('button');
      if (sel) sel.focus();
    }
  });
  // W14: ArrowDown/ArrowUp on the button open the list; inside it, arrows, Home and End move between models.
  E.modelBtn.addEventListener('keydown', (e) => {
    if ((e.key === 'ArrowDown' || e.key === 'ArrowUp') && E.modelMenu.hidden) { e.preventDefault(); E.modelBtn.click(); }
  });
  E.modelMenu.addEventListener('keydown', (e) => {
    const items = [...E.modelMenu.querySelectorAll('button')];
    const i = items.indexOf(document.activeElement);
    let j = -1;
    if (e.key === 'ArrowDown') j = i < 0 ? 0 : (i + 1) % items.length;
    else if (e.key === 'ArrowUp') j = i <= 0 ? items.length - 1 : i - 1;
    else if (e.key === 'Home') j = 0;
    else if (e.key === 'End') j = items.length - 1;
    else if (e.key === 'Tab') { closeMenus(); return; }
    if (j < 0 || !items.length) return;
    e.preventDefault();
    items[j].focus();
  });

  function closeMenus() {
    // Escape or Tab from inside the model list returns focus to its button.
    const inModel = E.modelMenu.contains(document.activeElement);
    const inPlus = E.plusMenu.contains(document.activeElement);
    E.modelMenu.hidden = true;
    E.modelBtn.setAttribute('aria-expanded', 'false');
    E.ctx.hidden = true;
    E.ctx.classList.remove('sheet');
    E.chatMore.setAttribute('aria-expanded', 'false');
    E.plusMenu.hidden = true;
    E.plusBtn.setAttribute('aria-expanded', 'false');
    if (E.mentionMenu) E.mentionMenu.hidden = true;
    S.menuConv = null;
    for (const b of E.convList.querySelectorAll('.more[aria-expanded=true]')) b.setAttribute('aria-expanded', 'false');
    if (inModel) E.modelBtn.focus();
    else if (inPlus) E.plusBtn.focus();
  }
  document.addEventListener('click', (e) => {
    if (!E.modelMenu.hidden && !E.modelMenu.contains(e.target) && !E.modelBtn.contains(e.target)) closeMenus();
    if (!E.ctx.hidden && !E.ctx.contains(e.target)) closeMenus();
    if (!E.plusMenu.hidden && !E.plusMenu.contains(e.target) && !E.plusBtn.contains(e.target)) closeMenus();
  });
  E.convList.addEventListener('scroll', () => { if (!E.ctx.hidden) closeMenus(); }, { passive: true });

  // ---------- composer state ----------
  function setImageMode(on) {
    S.imageMode = on;
    renderModelMenu();
    updateComposer();
  }
  function updateComposer() {
    const m = S.model;
    const canThink = !S.imageMode && m && m.reasoning === 'toggle';
    renderModePills(canThink);
    E.input.placeholder = S.imageMode ? 'Describe an image to create' : S.editId ? 'Edit your message' : 'Message ' + (m ? m.name : 'Quanty');
    renderPending();
    updateSend();
  }
  function renderModePills(canThink) {
    const box = E.modePills;
    box.textContent = '';
    if (S.imageMode) {
      const p = el('button', 'mode-pill');
      p.type = 'button';
      p.setAttribute('aria-label', 'Turn off Image');
      p.append(icon('image', 'sm'), el('span', '', 'Image'), icon('x', 'sm mp-x'));
      p.addEventListener('click', () => { setImageMode(false); E.input.focus(); });
      box.append(p);
    }
    if (canThink) {
      const p = el('button', S.reason ? 'mode-pill' : 'mode-pill off');
      p.type = 'button';
      p.setAttribute('aria-pressed', String(!!S.reason));
      p.setAttribute('aria-label', S.reason ? 'Turn off Think longer' : 'Turn on Think longer');
      p.append(icon('bulb', 'sm'), el('span', '', S.reason ? 'Think' : 'Think longer'));
      if (S.reason) p.append(icon('x', 'sm mp-x'));
      p.addEventListener('click', () => {
        S.reason = !S.reason;
        lsSet('quanty.reason', S.reason ? '1' : '0');
        updateComposer();
        E.input.focus();
      });
      box.append(p);
    }
    if (S.connOff) {
      const p = el('button', 'mode-pill');
      p.type = 'button';
      p.setAttribute('aria-label', 'Turn connectors back on');
      p.append(icon('share', 'sm'), el('span', '', 'Connectors off'), icon('x', 'sm mp-x'));
      p.addEventListener('click', () => { S.connOff = false; updateComposer(); E.input.focus(); });
      box.append(p);
    }
  }
  function updateSend() {
    const b = E.sendBtn;
    if (S.busy) {
      const canStop = !!S.abort;
      b.classList.add('stop');
      b.disabled = !canStop;
      b.setAttribute('aria-label', canStop ? 'Stop' : 'Working');
      b.replaceChildren(icon(canStop ? 'stop' : 'send'));
      return;
    }
    b.classList.remove('stop');
    b.setAttribute('aria-label', 'Send');
    b.replaceChildren(icon('send'));
    const text = E.input.value.trim();
    const uploading = S.pending.some((p) => p.uploading);
    const ready = S.pending.some((p) => p.key);
    b.disabled = uploading || (S.imageMode ? !text : !text && !ready);
  }
  // ---------- @ connector mention popover ----------
  const MENTION_CONNECTORS = [
    { id: 'quantmail', tag: '@QuantMail', name: 'QuantMail', desc: 'Search, read & draft email', ic: 'share' },
    { id: 'quantgit', tag: '@QuantGit', name: 'QuantGit', desc: 'Inspect repos, PRs & QuantCode', ic: 'code' },
    { id: 'quantcooks', tag: '@QuantCooks', name: 'QuantCooks', desc: 'Video timelines & ArtCraft studio', ic: 'play' },
    { id: 'quantzing', tag: '@QuantZing', name: 'QuantZing', desc: 'Social feed & community ops', ic: 'chats' },
    { id: 'quantihands', tag: '@QuantiHands', name: 'QuantiHands', desc: 'Paired device & Android automation', ic: 'device' },
  ];
  let mentionState = null;

  function findMentionMatch() {
    const val = E.input.value || '';
    const pos = typeof E.input.selectionStart === 'number' ? E.input.selectionStart : val.length;
    const head = val.slice(0, pos);
    const match = /(^|\s)@([A-Za-z0-9_-]*)$/.exec(head);
    if (!match) return null;
    const query = match[2].toLowerCase();
    const start = pos - match[2].length - 1;
    const list = MENTION_CONNECTORS.filter((c) => c.id.includes(query) || c.name.toLowerCase().includes(query));
    return list.length ? { start, end: pos, items: list, idx: 0 } : null;
  }

  function renderMentionMenu() {
    const m = E.mentionMenu;
    if (!m) return;
    if (!mentionState || !mentionState.items.length) { m.hidden = true; return; }
    m.textContent = '';
    m.append(el('div', 'pm-label', 'Mention connector'));
    mentionState.items.forEach((c, i) => {
      const b = el('button', 'mention-item' + (i === mentionState.idx ? ' active' : ''));
      b.type = 'button';
      b.setAttribute('role', 'option');
      b.setAttribute('aria-selected', String(i === mentionState.idx));
      b.append(icon(c.ic, 'sm'), el('span', 'mention-tag', c.tag), el('span', 'mention-desc', c.desc));
      b.addEventListener('mousedown', (ev) => { ev.preventDefault(); applyMention(c); });
      m.append(b);
    });
    m.hidden = false;
  }

  function applyMention(c) {
    if (!mentionState || !c) return;
    const val = E.input.value || '';
    const before = val.slice(0, mentionState.start);
    const after = val.slice(mentionState.end);
    const insert = c.tag + (after.startsWith(' ') ? '' : ' ');
    E.input.value = before + insert + after;
    const caret = before.length + insert.length;
    mentionState = null;
    if (E.mentionMenu) E.mentionMenu.hidden = true;
    autosize();
    updateSend();
    E.input.focus();
    E.input.setSelectionRange(caret, caret);
  }

  function syncMentionMenu() {
    if (!E.mentionMenu || S.imageMode) { mentionState = null; if (E.mentionMenu) E.mentionMenu.hidden = true; return; }
    const next = findMentionMatch();
    mentionState = next;
    renderMentionMenu();
  }

  function autosize() {
    E.input.style.height = 'auto';
    E.input.style.height = Math.min(E.input.scrollHeight, 240) + 'px';
  }
  E.input.addEventListener('input', () => { autosize(); updateSend(); syncMentionMenu(); });
  E.input.addEventListener('keydown', (e) => {
    if (mentionState && E.mentionMenu && !E.mentionMenu.hidden) {
      const len = mentionState.items.length;
      if (e.key === 'ArrowDown') { e.preventDefault(); mentionState.idx = (mentionState.idx + 1) % len; renderMentionMenu(); return; }
      if (e.key === 'ArrowUp') { e.preventDefault(); mentionState.idx = (mentionState.idx - 1 + len) % len; renderMentionMenu(); return; }
      if (e.key === 'Tab' || (e.key === 'Enter' && !e.shiftKey && !e.isComposing && e.keyCode !== 229)) {
        e.preventDefault();
        applyMention(mentionState.items[mentionState.idx]);
        return;
      }
      if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); mentionState = null; E.mentionMenu.hidden = true; return; }
    }
    if (e.key === 'Enter' && !e.shiftKey && !e.isComposing && e.keyCode !== 229 && !coarse()) {
      e.preventDefault();
      if (!E.sendBtn.disabled && !S.busy) send();
    }
    if (e.key === 'Escape' && S.editId) { e.preventDefault(); cancelEdit(); }
  });
  E.sendBtn.addEventListener('click', () => { if (S.abort) stop(); else if (!S.busy) send(); });
  $('editCancel').addEventListener('click', cancelEdit);

  // ---------- add menu (plus) ----------
  function plusItems() {
    return [...E.plusMenu.querySelectorAll('button')].filter((b) => !b.disabled && b.getAttribute('aria-disabled') !== 'true');
  }
  function openPlusMenu(focusLast) {
    closeMenus();
    renderPlusMenu();
    E.plusMenu.hidden = false;
    E.plusBtn.setAttribute('aria-expanded', 'true');
    const items = plusItems();
    if (items.length) items[focusLast ? items.length - 1 : 0].focus();
  }
  function renderPlusMenu() {
    const m = E.plusMenu;
    m.textContent = '';
    const canThink = !S.imageMode && S.model && S.model.reasoning === 'toggle';
    const addItem = (ic, label, role, fn, opts) => {
      const o = opts || {};
      const b = el('button');
      b.type = 'button';
      b.setAttribute('role', role);
      if (o.checked !== undefined) b.setAttribute('aria-checked', String(!!o.checked));
      if (o.disabled) { b.disabled = true; b.setAttribute('aria-disabled', 'true'); }
      b.append(icon(ic, 'sm'), el('span', '', label));
      b.addEventListener('click', () => { closeMenus(); fn(); });
      m.append(b);
    };
    addItem('clip', 'Add photos and files', 'menuitem', () => E.fileInput.click(), { disabled: S.imageMode });
    addItem('image', 'Create image', 'menuitemcheckbox', () => { setImageMode(!S.imageMode); E.input.focus(); }, { checked: S.imageMode });
    if (canThink) addItem('bulb', 'Think longer', 'menuitemcheckbox', () => {
      S.reason = !S.reason;
      lsSet('quanty.reason', S.reason ? '1' : '0');
      updateComposer();
      E.input.focus();
    }, { checked: S.reason });
    m.append(el('div', 'pm-divider'), el('div', 'pm-label', 'Connectors'));
    const box = el('div', 'pm-conns');
    m.append(box);
    paintConns(box);

    async function paintConns(box) {
      const cached = S.connCache;
      if (cached && cached.list && Date.now() - cached.at < 60000) { paintRows(box, cached.list); return; }
      box.textContent = '';
      box.append(el('div', 'pm-status', 'Loading…'));
      try {
        const list = (await apiJson('/api/connectors')).connectors || [];
        S.connCache = { at: Date.now(), list };
        if (box.isConnected) paintRows(box, list);
      } catch {
        if (!box.isConnected) return;
        box.textContent = '';
        box.append(el('div', 'pm-status', 'Could not load connectors'));
      }
    }
    function paintRows(box, list) {
      box.textContent = '';
      const rows = list.length ? list : [{ id: 'quantmail', name: 'QuantMail' }];
      const manage = () => { closeMenus(); openSettings(); selectSettingsTab('connectors', false); };
      let anyOn = false;
      for (const c of rows) {
        const row = el('button', 'pm-conn');
        row.type = 'button';
        row.append(el('span', 'pm-name', c.name || 'Connector'));
        if (c.connected) {
          // Per-chat toggle: off sends connectors:false so the server skips connector tools for this chat.
          anyOn = true;
          const on = !S.connOff;
          row.setAttribute('role', 'menuitemcheckbox');
          row.setAttribute('aria-checked', String(on));
          row.append(el('span', 'pm-state', on ? 'On for this chat' : 'Off for this chat'));
          if (on) row.append(icon('check', 'sm pm-check'));
          row.addEventListener('click', () => { closeMenus(); S.connOff = !S.connOff; updateComposer(); E.input.focus(); });
        } else {
          row.setAttribute('role', 'menuitem');
          row.append(el('span', 'pm-connect', c.status === 'invalid' ? 'Reconnect' : 'Connect'));
          row.addEventListener('click', manage);
        }
        box.append(row);
      }
      if (anyOn) {
        const b = el('button', 'pm-manage');
        b.type = 'button';
        b.setAttribute('role', 'menuitem');
        b.append(icon('share', 'sm'), el('span', '', 'Manage connectors'));
        b.addEventListener('click', manage);
        box.append(b);
      }
    }
  }
  E.plusBtn.addEventListener('click', (e) => {
    e.stopPropagation();
    if (!E.plusMenu.hidden) { closeMenus(); return; }
    openPlusMenu(false);
  });
  E.plusBtn.addEventListener('keydown', (e) => {
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      if (E.plusMenu.hidden) openPlusMenu(e.key === 'ArrowUp');
    }
  });
  E.plusMenu.addEventListener('keydown', (e) => {
    const items = plusItems();
    const i = items.indexOf(document.activeElement);
    let j = -1;
    if (e.key === 'ArrowDown') j = i < 0 ? 0 : (i + 1) % items.length;
    else if (e.key === 'ArrowUp') j = i <= 0 ? items.length - 1 : i - 1;
    else if (e.key === 'Home') j = 0;
    else if (e.key === 'End') j = items.length - 1;
    else if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); closeMenus(); return; }
    else if (e.key === 'Tab') { closeMenus(); return; }
    if (j < 0 || !items.length) return;
    e.preventDefault();
    items[j].focus();
  });

  function setBusy(on) {
    S.busy = on;
    updateSend();
    refreshActions();
  }

  // ---------- attachments ----------
  E.fileInput.addEventListener('change', () => { addFiles(E.fileInput.files); E.fileInput.value = ''; });
  E.input.addEventListener('paste', (e) => {
    const files = [...(e.clipboardData && e.clipboardData.files || [])];
    if (files.length) { e.preventDefault(); addFiles(files); }
  });
  let dragDepth = 0;
  const main = $('main');
  const hasFiles = (e) => e.dataTransfer && [...e.dataTransfer.types].includes('Files');
  main.addEventListener('dragenter', (e) => { if (!hasFiles(e)) return; e.preventDefault(); dragDepth++; E.dropZone.hidden = false; });
  main.addEventListener('dragover', (e) => { if (hasFiles(e)) e.preventDefault(); });
  main.addEventListener('dragleave', () => { if (--dragDepth <= 0) { dragDepth = 0; E.dropZone.hidden = true; } });
  main.addEventListener('drop', (e) => {
    if (!hasFiles(e)) return;
    e.preventDefault();
    dragDepth = 0;
    E.dropZone.hidden = true;
    addFiles(e.dataTransfer.files);
  });

  function addFiles(list) {
    if (S.imageMode) setImageMode(false);
    for (const f of [...list]) {
      if (S.pending.length >= MAX_FILES) { toast(`You can attach up to ${MAX_FILES} files.`, true); break; }
      if (f.size > MAX_FILE) { toast(`${f.name} is larger than 10 MB.`, true); continue; }
      if (!f.size) { toast(`${f.name} is empty.`, true); continue; }
      const p = { id: Math.random().toString(36).slice(2), name: f.name || 'file', size: f.size, type: f.type || '', uploading: true };
      if (/^image\/(png|jpeg|webp|gif)$/.test(p.type)) p.thumb = URL.createObjectURL(f);
      S.pending.push(p);
      uploadFile(p, f);
    }
    renderPending();
    updateSend();
  }

  async function shrinkImage(f) {
    if (!/^image\/(png|jpeg|webp)$/.test(f.type) || typeof createImageBitmap !== 'function') return f;
    try {
      const bmp = await createImageBitmap(f);
      const max = 2048;
      const scale = Math.min(1, max / Math.max(bmp.width, bmp.height));
      if (scale === 1 && f.size < 1.5 * 1048576) { bmp.close && bmp.close(); return f; }
      const c = document.createElement('canvas');
      c.width = Math.round(bmp.width * scale);
      c.height = Math.round(bmp.height * scale);
      const g = c.getContext('2d');
      g.fillStyle = '#fff';
      g.fillRect(0, 0, c.width, c.height);
      g.drawImage(bmp, 0, 0, c.width, c.height);
      bmp.close && bmp.close();
      const blob = await new Promise((r) => c.toBlob(r, 'image/jpeg', 0.88));
      return blob && blob.size < f.size ? blob : f;
    } catch { return f; }
  }

  async function uploadFile(p, f) {
    try {
      const blob = await shrinkImage(f);
      const type = blob.type || f.type || 'application/octet-stream';
      const data = await apiJson('/api/upload', {
        method: 'POST', raw: true, body: blob,
        headers: { 'content-type': type, 'x-filename': encodeURIComponent(p.name) },
      });
      if (!S.pending.includes(p)) return;
      Object.assign(p, { key: data.key, type: data.type, size: data.size, uploading: false });
    } catch (e) {
      if (!S.pending.includes(p)) return;
      toast(`${p.name}: ${e.message}`, true);
      removePending(p);
      return;
    }
    renderPending();
    updateSend();
  }

  function removePending(p) {
    S.pending = S.pending.filter((x) => x !== p);
    if (p.thumb && !p.keepThumb) URL.revokeObjectURL(p.thumb);
    renderPending();
    updateSend();
  }

  function renderPending() {
    const box = E.pending;
    box.textContent = '';
    for (const p of S.pending) {
      const d = el('div', 'pf' + (p.uploading ? ' up' : ''));
      if (p.thumb || (p.key && /^image\//.test(p.type))) {
        const img = el('img');
        img.alt = '';
        img.src = p.thumb || mediaUrl(p.key);
        d.append(img);
      } else {
        const w = el('div', 'ic-wrap');
        w.append(icon('file'));
        d.append(w);
      }
      const meta = el('div', 'meta');
      meta.append(el('span', 'n', p.name), el('span', 's', p.uploading ? 'Uploading…' : fmtSize(p.size)));
      const rm = el('button', 'rm');
      rm.type = 'button';
      rm.setAttribute('aria-label', 'Remove ' + p.name);
      rm.append(icon('x'));
      rm.addEventListener('click', () => removePending(p));
      d.append(meta, rm);
      box.append(d);
    }
    const hasImg = S.pending.some((p) => /^image\//.test(p.type));
    if (hasImg && S.model && !S.model.vision) box.append(el('div', 'note', 'Replies about images come from Crust, which can see images.'));
    box.hidden = !box.childNodes.length;
  }

  // ---------- voice input ----------
  E.micBtn.addEventListener('click', toggleMic);
  async function toggleMic() {
    if (S.rec) { if (S.rec.state === 'recording') S.rec.stop(); return; }
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia || !window.MediaRecorder) {
      toast('Voice input is not supported in this browser.', true);
      return;
    }
    let stream;
    try { stream = await navigator.mediaDevices.getUserMedia({ audio: true }); } catch (e) {
      toast(e && e.name === 'NotAllowedError' ? 'Microphone access was blocked. Allow it in your browser settings.' : 'No microphone was found.', true);
      return;
    }
    const mime = ['audio/webm;codecs=opus', 'audio/webm', 'audio/mp4', 'audio/ogg;codecs=opus'].find((t) => MediaRecorder.isTypeSupported(t)) || '';
    let rec;
    try { rec = new MediaRecorder(stream, mime ? { mimeType: mime } : undefined); } catch {
      stream.getTracks().forEach((t) => t.stop());
      toast('Voice input is not supported in this browser.', true);
      return;
    }
    const chunks = [];
    rec.ondataavailable = (e) => { if (e.data && e.data.size) chunks.push(e.data); };
    rec.onstop = async () => {
      stream.getTracks().forEach((t) => t.stop());
      clearTimeout(S.recTimer);
      S.rec = null;
      E.micBtn.classList.remove('rec');
      E.micBtn.setAttribute('aria-label', 'Voice input');
      const blob = new Blob(chunks, { type: (rec.mimeType || mime || 'audio/webm').split(';')[0] });
      if (blob.size < 1200) { toast('Recording was too short.'); return; }
      E.micBtn.disabled = true;
      try {
        const r = await apiJson('/api/transcribe', { method: 'POST', raw: true, body: blob, headers: { 'content-type': blob.type || 'audio/webm' } });
        if (r.text) {
          const v = E.input.value;
          E.input.value = v + (v && !/\s$/.test(v) ? ' ' : '') + r.text;
          autosize();
          updateSend();
          E.input.focus();
        } else toast('No speech was detected.');
      } catch (e) { toast(e.message, true); } finally { E.micBtn.disabled = false; }
    };
    rec.start();
    S.rec = rec;
    E.micBtn.classList.add('rec');
    E.micBtn.setAttribute('aria-label', 'Stop recording');
    S.recTimer = setTimeout(() => { if (rec.state === 'recording') rec.stop(); }, 60000);
  }

  // ---------- read aloud ----------
  function plainText(md) {
    return String(md)
      .replace(/```[\s\S]*?(```|$)/g, ' (code) ')
      .replace(/`([^`]+)`/g, '$1')
      .replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1')
      .replace(/^\s{0,3}(#{1,6}|>|[-*+]|\d+[.)])\s+/gm, '')
      .replace(/[*_~|]+/g, '')
      .replace(/\s+/g, ' ')
      .trim();
  }
  function stopAudio() {
    if (S.audio) { S.audio.pause(); S.audio = null; }
    if (window.speechSynthesis) speechSynthesis.cancel();
    const m = S.audioMsg;
    S.audioMsg = null;
    if (m) refreshActions();
  }
  async function speak(m) {
    if (S.audioMsg === m) { stopAudio(); return; }
    stopAudio();
    const text = plainText(m.content).slice(0, 1900);
    if (!text) return;
    S.audioMsg = m;
    refreshActions();
    try {
      const res = await api('/api/tts', { method: 'POST', body: { text } });
      if (!res.ok) throw await errorFrom(res);
      const blob = await res.blob();
      if (S.audioMsg !== m) return;
      const url = URL.createObjectURL(blob);
      const a = new Audio(url);
      S.audio = a;
      a.onended = a.onerror = () => { URL.revokeObjectURL(url); if (S.audio === a) { S.audio = null; S.audioMsg = null; refreshActions(); } };
      await a.play();
    } catch (e) {
      if (S.audioMsg !== m) return;
      if (window.speechSynthesis && window.SpeechSynthesisUtterance) {
        const u = new SpeechSynthesisUtterance(text);
        u.onend = u.onerror = () => { if (S.audioMsg === m) { S.audioMsg = null; refreshActions(); } };
        speechSynthesis.speak(u);
      } else {
        S.audioMsg = null;
        refreshActions();
        toast(e.message || 'Read aloud is unavailable.', true);
      }
    }
  }

  // ---------- message rendering ----------
  function nearBottom() {
    const t = E.thread;
    return t.scrollHeight - t.scrollTop - t.clientHeight < 140;
  }
  function scrollBottom() { E.thread.scrollTop = E.thread.scrollHeight; E.jump.hidden = true; }
  E.thread.addEventListener('scroll', () => { E.jump.hidden = nearBottom() || !S.messages.length; }, { passive: true });
  E.jump.addEventListener('click', () => { E.thread.scrollTo({ top: E.thread.scrollHeight, behavior: 'smooth' }); });

  function greeting() {
    const h = new Date().getHours();
    const g = h >= 5 && h < 12 ? 'Good morning' : h >= 12 && h < 17 ? 'Good afternoon' : h >= 17 && h < 22 ? 'Good evening' : 'Hello';
    const n = firstName();
    return n ? `${g}, ${n}` : g;
  }

  function renderMessages() {
    const box = E.messages;
    box.textContent = '';
    const empty = !S.messages.length && !S.loading;
    E.empty.hidden = !empty;
    // Home mode: composer sits near the vertical centre with the suggestion pills under it.
    E.main.classList.toggle('is-home', empty);
    if (empty) E.greet.textContent = greeting();
    const inProj = empty && S.projId && S.projects.find((p) => p.id === S.projId);
    E.emptyProj.hidden = !inProj;
    E.emptyProj.textContent = '';
    if (inProj) E.emptyProj.append(icon('folder', 'sm'), el('span', '', 'New chat in ' + inProj.name));
    for (const m of S.messages) box.append(buildMsg(m));
    refreshActions();
    E.jump.hidden = true;
  }

  function buildAtts(m) {
    if (!m.attachments || !m.attachments.length) return null;
    const box = el('div', 'atts');
    for (const a of m.attachments) {
      const src = a.localUrl || (a.key ? mediaUrl(a.key) : '');
      if (src && /^image\//.test(a.type || '')) {
        const b = el('button', 'att-img');
        b.type = 'button';
        b.setAttribute('aria-label', 'Open image');
        const img = el('img');
        img.alt = a.name || 'image';
        img.loading = 'lazy';
        img.decoding = 'async';
        img.src = src;
        b.append(img);
        b.addEventListener('click', () => openLightbox(a.key ? mediaUrl(a.key) : src, a.name || 'image.jpg'));
        box.append(b);
      } else {
        const d = el(a.key ? 'a' : 'div', 'att-doc');
        if (a.key) { d.href = mediaUrl(a.key); d.setAttribute('download', a.name || 'file'); }
        const meta = el('div');
        meta.append(el('span', 'n', a.name || 'file'), el('span', 's', fmtSize(a.size)));
        d.append(icon('file'), meta);
        box.append(d);
      }
    }
    return box;
  }

  function buildMsg(m) {
    const root = el('div', 'msg ' + (m.role === 'user' ? 'user' : 'asst'));
    m._el = { root };
    if (m.role === 'user') {
      const atts = buildAtts(m);
      if (atts) root.append(atts);
      if (m.content) root.append(el('div', 'bubble', m.content));
    } else {
      const head = el('div', 'head');
      const logo = el('img');
      logo.src = '/icon.svg';
      logo.alt = '';
      const route = el('span', 'route');
      head.append(logo, el('b', '', 'Quanty'), route);
      root.append(head);
      m._el.route = route;
      if (m.imgLoading) {
        root.append(el('div', 'img-loading', 'Creating image…'));
      } else {
        const atts = buildAtts(m);
        if (atts) root.append(atts);
      }
      const md = el('div', 'md');
      root.append(md);
      m._el.md = md;
    }
    const acts = el('div', 'acts');
    root.append(acts);
    m._el.acts = acts;
    if (m.role !== 'user') paintAsst(m, false);
    return root;
  }

  function thinkLabel(m) {
    if (m.thinkStart && m.thinkEnd) return `Thought for ${Math.max(1, Math.round((m.thinkEnd - m.thinkStart) / 1000))}s`;
    return 'Thought process';
  }

  function paintAsst(m, stickCheck = true) {
    const R = m._el;
    if (!R || !R.md) return;
    const stick = stickCheck && nearBottom();
    R.route.textContent = m.routed && m.modelName ? 'Answered with ' + m.modelName : '';
    if (m.reasoning) {
      if (!R.think) {
        const d = el('details', 'think');
        const s = el('summary');
        const b = el('div', 'think-body');
        d.append(s, b);
        d.addEventListener('toggle', () => { if (m._thinkAuto) { m._thinkAuto = false; return; } m.thinkUser = true; });
        R.md.before(d);
        R.think = d; R.thinkSum = s; R.thinkBody = b;
      }
      const live = !!m.streaming && !m.content;
      R.think.classList.toggle('live', live);
      R.thinkSum.textContent = live ? 'Thinking…' : thinkLabel(m);
      if (R.think.open || live) R.thinkBody.textContent = m.reasoning;
      if (!m.thinkUser && R.think.open !== live && m.streaming) { m._thinkAuto = true; R.think.open = live; }
      if (R.think.open && !R.thinkBody.textContent) R.thinkBody.textContent = m.reasoning;
      if (live) R.thinkBody.scrollTop = R.thinkBody.scrollHeight;
    }
    if (m.content) {
      R.md.innerHTML = MD.render(m.content);
    } else if (m.streaming && !m.reasoning) {
      if (!R.md.querySelector('.dots')) { R.md.textContent = ''; const d = el('span', 'dots'); d.append(el('i'), el('i'), el('i')); R.md.append(d); }
    } else if (!m.streaming && m.stopped && !m.reasoning) {
      R.md.replaceChildren(el('p', 'stop-note', 'Response stopped.'));
    } else {
      R.md.textContent = '';
    }
    if (m.error) {
      if (!R.err) { R.err = el('div', 'err-box'); R.md.after(R.err); }
      R.err.textContent = '';
      R.err.append(el('span', '', m.error));
      if (S.convId && m.model !== 'image') {
        const b = el('button', 'btn', 'Retry');
        b.type = 'button';
        b.addEventListener('click', () => { if (!S.busy) send({ regenerate: true }); });
        R.err.append(b);
      }
    } else if (R.err) { R.err.remove(); R.err = null; }
    if (stick) scrollBottom();
  }

  // Reopening the thinking block after streaming needs its text.
  E.messages.addEventListener('toggle', (e) => {
    const d = e.target;
    if (!(d instanceof HTMLDetailsElement) || !d.open) return;
    const m = S.messages.find((x) => x._el && x._el.think === d);
    if (m && d.lastChild && !d.lastChild.textContent) d.lastChild.textContent = m.reasoning;
  }, true);

  let paintQueue = new Set();
  let paintRaf = 0;
  function schedulePaint(m) {
    paintQueue.add(m);
    if (paintRaf) return;
    paintRaf = requestAnimationFrame(() => {
      paintRaf = 0;
      const q = paintQueue;
      paintQueue = new Set();
      for (const x of q) paintAsst(x);
    });
  }

  function replaceNode(m) {
    const old = m._el && m._el.root;
    const n = buildMsg(m);
    if (old && old.parentNode) old.replaceWith(n);
  }

  function refreshActions() {
    const msgs = S.messages;
    const last = msgs[msgs.length - 1];
    for (const m of msgs) {
      if (!m._el || !m._el.acts) continue;
      m._el.root.classList.toggle('last', m === last);
      const a = m._el.acts;
      a.textContent = '';
      if (m.streaming || m.imgLoading) continue;
      if (m.versions && m.id) a.append(versionPager(m));
      if (m.role === 'user') {
        if (m.content) a.append(iconBtn('copy', 'Copy', (e) => copyText(m.content, e.currentTarget)));
        if (m.content) a.append(iconBtn('bookmark', 'Save to memory', () => openMemDlg(m.content)));
        if (m.id && !S.busy && m.model !== 'image') a.append(iconBtn('edit', 'Edit', () => startEdit(m)));
        if (m === last && m.id && !S.busy && S.convId && m.model !== 'image') a.append(iconBtn('refresh', 'Get a response', () => send({ regenerate: true })));
      } else {
        if (m.content) a.append(iconBtn('copy', 'Copy', (e) => copyText(m.content, e.currentTarget)));
        if (m.content && m.model !== 'image') a.append(iconBtn('bookmark', 'Save to memory', () => openMemDlg(m.content)));
        if (m.content && m.model !== 'image') {
          const sp = iconBtn(S.audioMsg === m ? 'stop' : 'volume', S.audioMsg === m ? 'Stop reading' : 'Read aloud', () => speak(m));
          if (S.audioMsg === m) sp.classList.add('on');
          a.append(sp);
        }
        if (m.id && (m.content || m.model === 'image') && !m.error) a.append(...feedbackBtns(m));
        if (m.model === 'image') {
          const img = (m.attachments || []).find((x) => x.key);
          if (img) a.append(iconBtn('download', 'Download image', () => { const l = el('a'); l.href = mediaUrl(img.key); l.download = img.name || 'quanty-image.jpg'; document.body.append(l); l.click(); l.remove(); }));
        } else if (m === last && !S.busy && S.convId) {
          a.append(iconBtn('refresh', 'Regenerate', () => send({ regenerate: true })));
        }
        const label = modelLabel(m.model);
        if (label) a.append(el('span', 'label', label));
      }
    }
  }

  // Code block buttons and links inside rendered markdown.
  E.messages.addEventListener('click', (e) => {
    const btn = e.target.closest('.code-btn');
    if (!btn) return;
    const box = btn.closest('.code');
    const code = box && box.querySelector('pre code');
    if (!code) return;
    if (btn.dataset.act === 'copy') copyText(code.textContent, btn);
    if (btn.dataset.act === 'preview') openPreview(code.textContent, box.dataset.lang);
  });

  // ---------- edit ----------
  function startEdit(m) {
    if (S.busy || !m.id) return;
    if (S.imageMode) setImageMode(false);
    S.editId = m.id;
    E.input.value = m.content;
    for (const p of S.pending) if (p.thumb && !p.keepThumb) URL.revokeObjectURL(p.thumb);
    S.pending = (m.attachments || []).filter((a) => a.key && !a.generated).map((a) => ({
      id: a.key, key: a.key, name: a.name || 'file', type: a.type || '', size: a.size, uploading: false,
    }));
    E.editBanner.hidden = false;
    updateComposer();
    autosize();
    E.input.focus();
    E.input.setSelectionRange(E.input.value.length, E.input.value.length);
  }
  function cancelEdit() {
    if (!S.editId) return;
    S.editId = null;
    E.editBanner.hidden = true;
    E.input.value = '';
    S.pending = [];
    autosize();
    updateComposer();
  }

  // ---------- send ----------
  async function send(opts = {}) {
    if (S.busy || !S.model) return;
    if (S.imageMode && !opts.regenerate) return sendImage();
    const regenerate = opts.regenerate === true;
    if (S.pending.some((p) => p.uploading)) { toast('Wait for uploads to finish.'); return; }
    const text = regenerate ? '' : E.input.value;
    const files = regenerate ? [] : S.pending.filter((p) => p.key);
    if (!regenerate && !text.trim() && !files.length) return;
    if (regenerate && !S.convId) return;
    const editId = regenerate ? null : S.editId;

    const saved = { text: E.input.value, pending: S.pending.slice(), editId: S.editId, messages: S.messages.slice() };
    const body = {
      model: S.model.key,
      content: text,
      attachments: files.map((f) => ({ key: f.key })),
      reason: S.model.reasoning === 'toggle' && !!S.reason,
    };
    if (S.connOff) body.connectors = false;
    if (S.convId) body.conversationId = S.convId;
    else if (S.projId) body.projectId = S.projId;
    if (regenerate) body.regenerate = true;
    if (editId) body.editMessageId = editId;

    let userMsg = null;
    if (regenerate) {
      const last = S.messages[S.messages.length - 1];
      if (last && last.role === 'assistant') S.messages.pop();
    } else {
      if (editId) {
        const idx = S.messages.findIndex((x) => x.id === editId);
        if (idx >= 0) S.messages = S.messages.slice(0, idx);
      }
      userMsg = {
        id: null, role: 'user', content: text, model: S.model.key,
        attachments: files.map((f) => ({ key: f.key, name: f.name, type: f.type, size: f.size, localUrl: f.thumb })),
      };
      for (const f of files) f.keepThumb = true;
      S.messages.push(userMsg);
    }
    const asst = { id: null, role: 'assistant', content: '', reasoning: '', model: S.model.key, attachments: [], streaming: true };
    S.messages.push(asst);

    E.input.value = '';
    S.pending = [];
    S.editId = null;
    E.editBanner.hidden = true;
    autosize();
    renderPending();
    renderMessages();
    scrollBottom();

    const ctrl = new AbortController();
    S.abort = ctrl;
    const seq = S.seq;
    let gotMeta = false;
    setBusy(true);
    clearToolChips();

    const finish = () => {
      if (asst._fin) return;
      asst._fin = true;
      asst.streaming = false;
      if (asst.thinkStart && !asst.thinkEnd) asst.thinkEnd = Date.now();
      if (!asst.content && !asst.reasoning && !asst.error && !asst.stopped) asst.error = 'No response was received. Try again.';
      if (seq !== S.seq) return;
      replaceNode(asst);
      if (userMsg) replaceNode(userMsg);
      if (S.convId) upsertConv({ id: S.convId }, true);
      refreshActions();
    };

    const onEvent = (ev) => {
      if (seq !== S.seq) return;
      switch (ev.t) {
        case 'meta':
          gotMeta = true;
          if (!S.convId) {
            S.convId = ev.conversationId;
            syncShareBtn();
            history.pushState(null, '', '/c/' + ev.conversationId);
            upsertConv({ id: ev.conversationId, title: 'New chat', model: ev.model, pinned: 0, project_id: body.projectId || null }, true);
          }
          if (userMsg && ev.userMessageId) userMsg.id = ev.userMessageId;
          asst.model = ev.model;
          asst.modelName = ev.modelName;
          asst.routed = !!ev.routed;
          schedulePaint(asst);
          break;
        case 'r':
          if (!asst.thinkStart) asst.thinkStart = Date.now();
          asst.reasoning += ev.v || '';
          schedulePaint(asst);
          break;
        case 'c':
          if (asst.thinkStart && !asst.thinkEnd) asst.thinkEnd = Date.now();
          asst.content += ev.v || '';
          schedulePaint(asst);
          break;
        case 'done':
          asst.id = ev.messageId;
          if (ev.stopped) asst.stopped = true;
          finish();
          break;
        case 'err':
          asst.error = ev.v || 'Something went wrong.';
          if (asst._fin) { asst._fin = false; finish(); }
          break;
        case 'title': {
          const c = S.convs.find((x) => x.id === ev.conversationId);
          if (c) { c.title = ev.v; renderConvs(); setTitle(); }
          break;
        }
        case 'tool':
          toolChip(ev);
          break;
        case 'action':
          if (ev.action) renderActionCard(ev.action, true);
          break;
        default:
      }
    };

    try {
      let res;
      try { res = await api('/api/chat', { method: 'POST', body, signal: ctrl.signal }); } catch (e) {
        if (e.name === 'AbortError') throw e;
        const err = new Error(navigator.onLine ? 'Network error. Try again.' : 'You are offline.');
        err.status = 0;
        throw err;
      }
      const ct = res.headers.get('content-type') || '';
      if (!res.ok || !ct.includes('text/event-stream')) {
        const err = await errorFrom(res);
        if (res.status === 401) showLogin();
        throw err;
      }
      const reader = res.body.getReader();
      const dec = new TextDecoder();
      let buf = '';
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        buf += dec.decode(value, { stream: true });
        let i;
        while ((i = buf.indexOf('\n\n')) >= 0) {
          const chunk = buf.slice(0, i);
          buf = buf.slice(i + 2);
          for (const line of chunk.split('\n')) {
            if (!line.startsWith('data:')) continue;
            let ev;
            try { ev = JSON.parse(line.slice(5).trim()); } catch { continue; }
            onEvent(ev);
          }
        }
      }
      finish();
    } catch (e) {
      if (e.name === 'AbortError') {
        asst.stopped = true;
        finish();
        if (seq === S.seq && S.convId) {
          const id = S.convId;
          setTimeout(() => { if (seq === S.seq && !S.busy && S.convId === id) openConv(id, false); }, 1500);
        }
      } else if (!gotMeta) {
        if (seq === S.seq) {
          if (regenerate || editId) {
            S.messages = saved.messages;
            if (editId) { S.editId = saved.editId; E.editBanner.hidden = false; }
          } else {
            S.messages = saved.messages;
          }
          if (!regenerate) {
            E.input.value = saved.text;
            S.pending = saved.pending;
            for (const f of S.pending) f.keepThumb = false;
          }
          autosize();
          renderMessages();
          updateComposer();
        }
        if (e.status !== 401) toast(e.message, true);
      } else {
        asst.error = 'The connection was interrupted. Try again.';
        finish();
      }
    } finally {
      if (S.abort === ctrl) S.abort = null;
      setBusy(false);
      // A regenerate or edit adds a version: fetch the new "i/n" counters once the stream has ended.
      if ((regenerate || editId) && gotMeta && seq === S.seq && S.convId) syncVersions(S.convId, seq);
    }
  }

  function stop() {
    const c = S.abort;
    if (!c) return;
    S.abort = null;
    c.abort();
  }

  async function sendImage() {
    const prompt = E.input.value.trim();
    if (!prompt || S.busy) return;
    const seq = S.seq;
    const um = { id: null, role: 'user', content: prompt, model: 'image', attachments: [] };
    const am = { id: null, role: 'assistant', content: '', model: 'image', attachments: [], imgLoading: true };
    S.messages.push(um, am);
    E.input.value = '';
    autosize();
    renderMessages();
    scrollBottom();
    S.imgBusy = true;
    setBusy(true);
    try {
      const body = { prompt };
      if (S.convId) body.conversationId = S.convId;
      else if (S.projId) body.projectId = S.projId;
      const data = await apiJson('/api/image', { method: 'POST', body });
      if (seq !== S.seq) { loadConvs(); return; }
      const out = (data.messages || []).map(normalize);
      S.messages = S.messages.filter((x) => x !== um && x !== am).concat(out);
      if (!S.convId) {
        S.convId = data.conversationId;
        history.pushState(null, '', '/c/' + data.conversationId);
      }
      const existing = S.convs.find((x) => x.id === data.conversationId);
      upsertConv(existing ? { id: data.conversationId } : { id: data.conversationId, title: data.title || prompt.slice(0, 60), model: 'image', pinned: 0, project_id: body.projectId || null }, true);
      renderMessages();
      scrollBottom();
      setTitle();
    } catch (e) {
      if (seq === S.seq) {
        S.messages = S.messages.filter((x) => x !== um && x !== am);
        E.input.value = prompt;
        autosize();
        renderMessages();
      }
      if (e.status !== 401) toast(e.message, true);
    } finally {
      S.imgBusy = false;
      setBusy(false);
    }
  }

  // ---------- empty-state suggestions ----------
  // A pill fills the composer so the user can edit the prompt; it never sends on its own.
  for (const b of document.querySelectorAll('.sg')) {
    b.addEventListener('click', () => {
      if (S.busy) return;
      setImageMode(b.dataset.mode === 'image');
      E.input.value = b.dataset.prompt || '';
      autosize();
      updateSend();
      E.input.focus();
      const end = E.input.value.length;
      E.input.setSelectionRange(end, end);
    });
  }

  // ---------- preview ----------
  const pvTabs = [E.pvTabPreview, E.pvTabCode];
  function selectPvTab(name, focus) {
    const preview = name !== 'code';
    for (const t of pvTabs) {
      const on = (t === E.pvTabPreview) === preview;
      t.setAttribute('aria-selected', String(on));
      t.tabIndex = on ? 0 : -1;
      if (on && focus) t.focus();
    }
    E.pvFrame.hidden = !preview;
    E.pvCode.hidden = preview;
    E.pvReload.hidden = !preview;
    if (!preview) {
      const c = E.pvCode.querySelector('code');
      // A stale md.js without highlight() still shows the source, as plain text.
      if (MD.highlight) c.innerHTML = MD.highlight(S.pvLang, S.pvCode);
      else c.textContent = S.pvCode;
    }
  }
  for (const t of pvTabs) {
    t.addEventListener('click', () => selectPvTab(t === E.pvTabCode ? 'code' : 'preview', false));
    t.addEventListener('keydown', (e) => {
      let i = pvTabs.indexOf(t);
      if (e.key === 'ArrowRight') i = (i + 1) % pvTabs.length;
      else if (e.key === 'ArrowLeft') i = (i - 1 + pvTabs.length) % pvTabs.length;
      else if (e.key === 'Home') i = 0;
      else if (e.key === 'End') i = pvTabs.length - 1;
      else return;
      e.preventDefault();
      selectPvTab(pvTabs[i] === E.pvTabCode ? 'code' : 'preview', true);
    });
  }
  function openPreview(code, lang) {
    S.pvCode = code;
    const l = String(lang || '').toLowerCase();
    const svg = l === 'svg' || /^\s*(?:<\?xml[^>]*>\s*)?<svg[\s>]/i.test(code);
    S.pvKind = svg ? 'svg' : 'html';
    S.pvLang = l || S.pvKind;
    E.pvKind.textContent = svg ? 'SVG' : 'HTML';
    const full = /<!doctype html|<html[\s>]/i.test(code);
    S.pvHtml = full ? code
      : '<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">' +
        '<style>html,body{margin:0;min-height:100%}body{min-height:100vh;display:flex;align-items:center;justify-content:center;font-family:system-ui,sans-serif}svg{max-width:100%;height:auto}</style>' +
        '</head><body>' + code + '</body></html>';
    selectPvTab('preview', false);
    E.preview.hidden = false;
    E.app.classList.add('pv-open');
    loadPreview();
  }
  function loadPreview() {
    E.pvFrame.textContent = '';
    const f = document.createElement('iframe');
    f.setAttribute('sandbox', 'allow-scripts allow-modals allow-forms allow-popups');
    f.title = 'Preview';
    f.src = '/sandbox';
    const html = S.pvHtml;
    f.addEventListener('load', function once() {
      f.removeEventListener('load', once);
      f.contentWindow.postMessage({ type: 'quanty-preview', html }, '*');
    });
    E.pvFrame.append(f);
  }
  function closePreview() {
    E.preview.hidden = true;
    E.app.classList.remove('pv-open');
    E.pvFrame.textContent = '';
    E.pvCode.querySelector('code').textContent = '';
    selectPvTab('preview', false);
  }
  E.pvReload.addEventListener('click', loadPreview);
  $('pvCopy').addEventListener('click', (e) => copyText(S.pvCode, e.currentTarget));
  $('pvDownload').addEventListener('click', () => {
    const svg = S.pvKind === 'svg';
    const url = URL.createObjectURL(new Blob([S.pvCode], { type: svg ? 'image/svg+xml' : 'text/html' }));
    const a = el('a');
    a.href = url;
    a.download = svg ? 'quanty-artifact.svg' : 'quanty-artifact.html';
    document.body.append(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    toast('Downloaded');
  });
  $('pvClose').addEventListener('click', closePreview);

  // ---------- lightbox ----------
  const BLANK_IMG = 'data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///ywAAAAAAQABAAACAUwAOw==';
  function openLightbox(src, name) {
    E.lbImg.src = src || BLANK_IMG;
    E.lbDl.href = src || '#';
    E.lbDl.setAttribute('download', name || 'image.jpg');
    E.lightbox.hidden = false;
  }
  function closeLightbox() { E.lightbox.hidden = true; E.lbImg.src = BLANK_IMG; }
  $('lbClose').addEventListener('click', closeLightbox);
  E.lightbox.addEventListener('click', (e) => { if (e.target === E.lightbox) closeLightbox(); });

  // ---------- settings ----------
  const st = { theme: $('stTheme'), model: $('stModel'), ins: $('stIns'), usage: $('stUsage') };
  $('userBtn').addEventListener('click', () => openSettings('general'));
  if (E.sbUsageBtn) E.sbUsageBtn.addEventListener('click', () => openSettings('usage'));
  if (E.sbHandsBtn) E.sbHandsBtn.addEventListener('click', () => openSettings('hands'));
  $('stClose').addEventListener('click', () => E.settings.close());
  E.settings.addEventListener('click', (e) => { if (e.target === E.settings) E.settings.close(); });
  // W18: tabbed Settings. Each section carries data-tab; only the selected tab's sections are shown.
  const stTabs = [...$('stTabs').querySelectorAll('.st-tab')];
  const stPanel = $('stPanel');
  function selectSettingsTab(name, focus) {
    for (const t of stTabs) {
      const on = t.dataset.tab === name;
      t.setAttribute('aria-selected', String(on));
      t.tabIndex = on ? 0 : -1;
      if (on) { stPanel.setAttribute('aria-labelledby', t.id); if (focus) t.focus(); }
    }
    for (const s of stPanel.querySelectorAll('.st-sec')) s.hidden = s.dataset.tab !== name;
    stPanel.scrollTop = 0;
  }
  for (const t of stTabs) t.addEventListener('click', () => selectSettingsTab(t.dataset.tab, false));
  $('stTabs').addEventListener('keydown', (e) => {
    const i = stTabs.indexOf(document.activeElement);
    if (i < 0) return;
    let j = -1;
    if (e.key === 'ArrowDown' || e.key === 'ArrowRight') j = (i + 1) % stTabs.length;
    else if (e.key === 'ArrowUp' || e.key === 'ArrowLeft') j = (i - 1 + stTabs.length) % stTabs.length;
    else if (e.key === 'Home') j = 0;
    else if (e.key === 'End') j = stTabs.length - 1;
    if (j < 0) return;
    e.preventDefault();
    selectSettingsTab(stTabs[j].dataset.tab, true);
  });
  selectSettingsTab('general', false);
  function openSettings(initialTab) {
    closeSidebar();
    const u = S.user || {};
    const name = u.displayName || u.handle || '';
    $('stAvatar').textContent = name.slice(0, 1);
    $('stName').textContent = name;
    $('stEmail').textContent = u.email || (u.handle ? u.handle + '@quantmail.in' : '');
    $('stAcctEmail').textContent = $('stEmail').textContent.trim() || 'your email';
    const savedTheme = lsGet('quanty.theme');
    st.theme.value = savedTheme === 'light' || savedTheme === 'system' ? savedTheme : 'dark';
    st.model.textContent = '';
    for (const m of S.models) {
      const o = el('option', '', m.name);
      o.value = m.key;
      st.model.append(o);
    }
    const dm = modelByKey(S.settings.defaultModel);
    st.model.value = dm ? dm.key : ((S.models[0] && S.models[0].key) || '');
    st.ins.value = S.settings.instructions || '';
    st.usage.textContent = 'Loading…';
    const targetTab = typeof initialTab === 'string' && initialTab ? initialTab : 'general';
    selectSettingsTab(targetTab, false);
    E.settings.showModal();
    loadUsage();
    loadKeys();
    loadConns();
    loadHands();
    loadMemory();
  }
  async function loadSidebarStatus() {
    if (!E.sbStatus || !S.user) return;
    try {
      const [uRes, hRes] = await Promise.allSettled([
        apiJson('/api/usage', { noAuthRedirect: true }),
        apiJson('/api/hands/overview', { noAuthRedirect: true }),
      ]);
      let show = false;
      if (uRes.status === 'fulfilled' && uRes.value) {
        const u = uRes.value;
        const used = (u.used && u.used.messages) || 0;
        const lim = (u.limits && u.limits.messages) || 0;
        if (E.sbUsageText) E.sbUsageText.textContent = lim ? `Usage ${used}/${lim}` : `Usage ${used}`;
        show = true;
      }
      if (hRes.status === 'fulfilled' && hRes.value) {
        const count = Array.isArray(hRes.value.devices) ? hRes.value.devices.length : 0;
        if (E.sbHandsText) E.sbHandsText.textContent = count ? `Hands · ${count}` : 'Hands';
        show = true;
      }
      if (show) E.sbStatus.hidden = false;
    } catch { /* non-fatal */ }
  }
  async function loadUsage() {
    try {
      const u = await apiJson('/api/usage');
      st.usage.textContent = '';
      const rows = [['Messages', 'messages'], ['Core', 'think'], ['Images', 'images'], ['Voice', 'voice'], ['Compute', 'compute']];
      for (const [label, k] of rows) {
        const used = (u.used && u.used[k]) || 0;
        const lim = (u.limits && u.limits[k]) || 0;
        const r = el('div', 'u-row');
        const p = el('progress');
        p.max = lim || 1;
        p.value = Math.min(used, lim || 1);
        const txt = k === 'compute' ? `${lim ? Math.min(100, Math.round((used / lim) * 100)) : 0}%` : `${used} / ${lim}`;
        r.append(el('span', '', label), p, el('span', '', txt));
        st.usage.append(r);
      }
      st.usage.append(el('div', 'st-about', 'Limits reset daily at 00:00 UTC (5:30 AM IST).'));
    } catch (e) { st.usage.textContent = e.message; }
  }
  st.theme.addEventListener('change', () => {
    const v = st.theme.value;
    lsSet('quanty.theme', v === 'dark' ? null : v);
    applyTheme(v);
  });
  $('stSave').addEventListener('click', async (e) => {
    const b = e.currentTarget;
    b.disabled = true;
    try {
      const data = await apiJson('/api/settings', { method: 'PUT', body: { instructions: st.ins.value, defaultModel: st.model.value } });
      S.settings = data.settings || {};
      if (!S.messages.length && !S.imageMode) {
        const m = modelByKey(S.settings.defaultModel);
        if (m) { S.model = m; renderModelMenu(); updateComposer(); }
      }
      toast('Settings saved');
    } catch (err) { toast(err.message, true); } finally { b.disabled = false; }
  });
  $('stLogout').addEventListener('click', async () => {
    try { await api('/api/auth/logout', { method: 'POST' }); } catch { /* offline: cookie stays until expiry */ }
    E.settings.close();
    S.convs = [];
    S.messages = [];
    S.convId = null;
    history.replaceState(null, '', '/');
    showLogin();
  });

  // ---------- API keys (settings) ----------
  const kk = { list: $('stKeys'), name: $('stKeyName'), create: $('stKeyCreate'), fresh: $('stKeyNew'), value: $('stKeyValue') };
  function hideFreshKey() { kk.value.value = ''; kk.fresh.hidden = true; }
  function keyDate(ms) {
    try { return new Date(ms).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' }); } catch { return ''; }
  }
  function renderKeys(keys) {
    kk.list.textContent = '';
    if (!keys.length) { kk.list.append(el('li', 'key-empty', 'No API keys yet.')); return; }
    for (const k of keys) {
      const li = el('li', 'key-item');
      const meta = el('div', 'key-meta');
      meta.append(el('span', 'key-name', k.name));
      const sub = el('span', 'key-sub');
      sub.append(el('code', '', k.prefix + '…'), document.createTextNode(` · Created ${keyDate(k.createdAt)} · ${k.lastUsedAt ? 'Last used ' + keyDate(k.lastUsedAt) : 'Never used'}`));
      meta.append(sub);
      const rm = el('button', 'btn danger', 'Revoke');
      rm.type = 'button';
      rm.addEventListener('click', () => revokeKey(k, rm));
      li.append(meta, rm);
      kk.list.append(li);
    }
  }
  async function loadKeys() {
    hideFreshKey();
    kk.list.textContent = '';
    kk.list.append(el('li', 'key-empty', 'Loading…'));
    try { renderKeys((await apiJson('/api/keys')).keys || []); } catch (e) {
      kk.list.textContent = '';
      kk.list.append(el('li', 'key-empty', e.message));
    }
  }
  async function createKey() {
    kk.create.disabled = true;
    try {
      const data = await apiJson('/api/keys', { method: 'POST', body: { name: kk.name.value.trim() } });
      kk.name.value = '';
      kk.value.value = data.key;
      kk.fresh.hidden = false;
      kk.value.focus();
      kk.value.select();
      renderKeys((await apiJson('/api/keys')).keys || []);
    } catch (e) { toast(e.message, true); } finally { kk.create.disabled = false; }
  }
  async function revokeKey(k, btn) {
    if (!confirm(`Revoke "${k.name}"? Apps using this key will stop working immediately.`)) return;
    btn.disabled = true;
    try {
      await apiJson('/api/keys/' + encodeURIComponent(k.id), { method: 'DELETE' });
      toast('API key revoked');
      renderKeys((await apiJson('/api/keys')).keys || []);
    } catch (e) { toast(e.message, true); btn.disabled = false; }
  }
  kk.create.addEventListener('click', createKey);
  kk.name.addEventListener('keydown', (e) => { if (e.key === 'Enter' && !e.isComposing) { e.preventDefault(); createKey(); } });
  $('stKeyCopy').addEventListener('click', (e) => { if (kk.value.value) copyText(kk.value.value, e.currentTarget); });
  $('stKeyDone').addEventListener('click', hideFreshKey);
  $('stKeySnippetCopy').addEventListener('click', (e) => copyText($('stKeySnippet').textContent, e.currentTarget));
  E.settings.addEventListener('close', hideFreshKey);
  // ---------- connectors (settings) ----------
  const cn = { list: $('stConns'), key: $('stConnKey'), save: $('stConnSave'), audit: $('stConnAudit'), auditBox: $('stConnAuditBox') };
  function stamp(ms) {
    try { return new Date(ms).toLocaleString(undefined, { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }); } catch { return ''; }
  }
  function renderConns(list) {
    cn.list.textContent = '';
    for (const c of list) {
      const li = el('li', 'key-item');
      const meta = el('div', 'key-meta');
      const top = el('span', 'key-name conn-name', c.name);
      const st = c.connected ? ['Connected', 'badge acc'] : c.status === 'invalid' ? ['Reconnect needed', 'badge warn'] : ['Not connected', 'badge'];
      top.append(el('span', st[1], st[0]));
      meta.append(top);
      const sub = el('span', 'key-sub');
      if (c.status === 'invalid') sub.textContent = 'QuantMail did not accept this key. Paste a new full_access key to reconnect.';
      else if (c.hint) {
        sub.append(el('code', '', c.hint), document.createTextNode(` · Connected ${keyDate(c.connectedAt)} · ${c.lastUsedAt ? 'Last used ' + keyDate(c.lastUsedAt) : 'Not used yet'}`));
      } else sub.textContent = 'Search, read and draft email. Every send waits for your OK.';
      meta.append(sub, el('span', 'key-sub', 'Scope: ' + c.scope));
      li.append(meta);
      if (c.hint) {
        const rm = el('button', 'btn danger', 'Disconnect');
        rm.type = 'button';
        rm.addEventListener('click', () => disconnectConn(c, rm));
        li.append(rm);
      }
      cn.list.append(li);
    }
    const q = list.find((c) => c.id === 'quantmail');
    cn.save.textContent = q && q.hint ? (q.connected ? 'Replace key' : 'Reconnect') : 'Connect';
  }
  async function loadConns() {
    cn.key.value = '';
    cn.list.textContent = '';
    cn.list.append(el('li', 'key-empty', 'Loading…'));
    try {
      renderConns((await apiJson('/api/connectors')).connectors || []);
    } catch (e) {
      cn.list.textContent = '';
      cn.list.append(el('li', 'key-empty', e.message));
    }
    if (cn.auditBox.open) loadConnAudit();
  }
  async function connectConn() {
    const key = cn.key.value.trim();
    if (!key) { toast('Paste your QuantMail API key first.', true); cn.key.focus(); return; }
    if (!/^qm_live_/.test(key)) { toast('That does not look like a QuantMail API key. It starts with qm_live_.', true); cn.key.focus(); return; }
    cn.save.disabled = true;
    try {
      await apiJson('/api/connectors/quantmail', { method: 'PUT', body: { key } });
      cn.key.value = '';
      toast('QuantMail connected');
      await loadConns();
    } catch (e) { toast(e.message, true); } finally { cn.save.disabled = false; }
  }
  async function disconnectConn(c, btn) {
    if (!confirm(`Disconnect ${c.name}? Quanty loses access, and any email waiting for your OK is cancelled.`)) return;
    btn.disabled = true;
    try {
      await apiJson('/api/connectors/' + encodeURIComponent(c.id), { method: 'DELETE' });
      toast(`${c.name} disconnected`);
      await loadConns();
    } catch (e) { toast(e.message, true); btn.disabled = false; }
  }
  const AUDIT_LABEL = { connect: 'Connected', disconnect: 'Disconnected', propose: 'Prepared an email for review', send: 'Sent an email', cancel: 'Cancelled an email' };
  async function loadConnAudit() {
    cn.audit.textContent = '';
    cn.audit.append(el('li', 'key-empty', 'Loading…'));
    try {
      const rows = (await apiJson('/api/connectors/audit?limit=20')).audit || [];
      cn.audit.textContent = '';
      if (!rows.length) { cn.audit.append(el('li', 'key-empty', 'No activity yet.')); return; }
      for (const r of rows) {
        const bad = r.status && r.status !== 'ok';
        let label = r.action === 'tool' ? (TOOL_TEXT[r.tool] || ['Used a tool'])[1] || 'Used a tool' : AUDIT_LABEL[r.action] || r.action;
        if (bad) label = r.action === 'send' ? 'Email not sent' : label + ' (failed)';
        const li = el('li', bad ? 'conn-ev bad' : 'conn-ev');
        li.append(el('span', 'conn-when', stamp(r.at)), el('span', 'conn-what', label + (r.detail ? ' · ' + r.detail : '')));
        cn.audit.append(li);
      }
    } catch (e) {
      cn.audit.textContent = '';
      cn.audit.append(el('li', 'key-empty', e.message));
    }
  }
  cn.save.addEventListener('click', connectConn);
  cn.key.addEventListener('keydown', (e) => { if (e.key === 'Enter' && !e.isComposing) { e.preventDefault(); connectConn(); } });
  cn.auditBox.addEventListener('toggle', () => { if (cn.auditBox.open) loadConnAudit(); });
  E.settings.addEventListener('close', () => { cn.key.value = ''; });

  // ---------- hands & devices (settings) ----------
  const hd = {
    agentName: $('stHandsAgentName'), voice: $('stHandsVoice'), rolePrompt: $('stHandsRolePrompt'),
    proactive: $('stHandsProactive'), savePersona: $('stHandsPersonaSave'),
    devName: $('stHandsDevName'), devPlatform: $('stHandsDevPlatform'), devPackages: $('stHandsDevPackages'),
    pairBtn: $('stHandsPairBtn'), pairBanner: $('stHandsPairBanner'), pairCode: $('stHandsPairCode'), pairMeta: $('stHandsPairMeta'),
    devices: $('stHandsDevices'),
    goalTitle: $('stHandsGoalTitle'), goalSchedule: $('stHandsGoalSchedule'), goalAdd: $('stHandsGoalAdd'),
    goals: $('stHandsGoals'), approvals: $('stHandsApprovals'),
  };
  const HANDS_PLATFORM_LABEL = { android: 'Android (Quanti Hands)', desktop: 'Desktop (quanty-hands)', ios: 'iOS' };
  function renderHandsPersona(p) {
    const x = p || {};
    hd.agentName.value = x.agentName || 'Quanty';
    hd.voice.value = x.voiceId || 'warm';
    hd.rolePrompt.value = x.rolePrompt || '';
    hd.proactive.checked = !!x.proactiveMode;
  }
  function renderHandsDevices(list) {
    hd.devices.textContent = '';
    if (!list.length) { hd.devices.append(el('li', 'key-empty', 'No paired devices yet.')); return; }
    for (const d of list) {
      const li = el('li', 'key-item');
      const meta = el('div', 'key-meta');
      const top = el('span', 'key-name conn-name', d.name);
      top.append(el('span', 'badge', HANDS_PLATFORM_LABEL[d.platform] || d.platform));
      top.append(el('span', d.status === 'online' ? 'badge ok' : 'badge acc', d.status === 'pairing' ? 'Pairing ready' : d.status));
      meta.append(top);
      const pkgs = Array.isArray(d.allowedPackages) && d.allowedPackages.length ? d.allowedPackages.join(', ') : 'None (fail-closed)';
      const sub = el('span', 'key-sub');
      if (d.pairingCode) {
        sub.append(document.createTextNode('Code: '), el('code', '', d.pairingCode), document.createTextNode(' · Allowlist: ' + pkgs));
      } else {
        sub.textContent = 'Allowlist: ' + pkgs;
      }
      meta.append(sub);
      const rm = el('button', 'btn danger', 'Revoke');
      rm.type = 'button';
      rm.addEventListener('click', () => revokeHandsDevice(d, rm));
      li.append(meta, rm);
      hd.devices.append(li);
    }
  }
  function renderHandsGoals(list) {
    hd.goals.textContent = '';
    if (!list.length) { hd.goals.append(el('li', 'key-empty', 'No autonomous goals yet.')); return; }
    for (const g of list) {
      const li = el('li', 'key-item');
      const meta = el('div', 'key-meta');
      const top = el('span', 'key-name conn-name', g.title);
      top.append(el('span', g.status === 'active' ? 'badge ok' : 'badge warn', g.status === 'active' ? 'Active' : 'Paused'));
      meta.append(top);
      meta.append(el('span', 'key-sub', g.schedule ? 'Schedule: ' + g.schedule : 'On demand'));
      const acts = el('div', 'hands-acts');
      const tog = el('button', 'btn', g.status === 'active' ? 'Pause' : 'Resume');
      tog.type = 'button';
      tog.addEventListener('click', () => toggleHandsGoal(g, tog));
      const rm = el('button', 'btn danger', 'Delete');
      rm.type = 'button';
      rm.addEventListener('click', () => deleteHandsGoal(g, rm));
      acts.append(tog, rm);
      li.append(meta, acts);
      hd.goals.append(li);
    }
  }
  function renderHandsApprovals(list) {
    hd.approvals.textContent = '';
    if (!list.length) { hd.approvals.append(el('li', 'key-empty', 'No action approvals right now.')); return; }
    for (const a of list) {
      const li = el('li', 'key-item');
      const meta = el('div', 'key-meta');
      const top = el('span', 'key-name conn-name', a.summary);
      top.append(el('span', 'badge', a.actionKind));
      const badgeCls = a.status === 'approved' ? 'badge ok' : a.status === 'denied' ? 'badge bad' : 'badge warn';
      top.append(el('span', badgeCls, a.status));
      meta.append(top);
      meta.append(el('span', 'key-sub', (a.deviceId ? 'Device ' + a.deviceId + ' · ' : '') + stamp(a.createdAt)));
      li.append(meta);
      if (a.status === 'pending') {
        const acts = el('div', 'hands-acts');
        const ok = el('button', 'btn primary', 'Approve');
        const no = el('button', 'btn danger', 'Deny');
        ok.type = no.type = 'button';
        ok.addEventListener('click', () => decideHandsApproval(a, 'approve', ok, no));
        no.addEventListener('click', () => decideHandsApproval(a, 'deny', ok, no));
        acts.append(ok, no);
        li.append(acts);
      }
      hd.approvals.append(li);
    }
  }
  function renderHandsOverview(d) {
    renderHandsPersona(d.persona);
    renderHandsDevices(d.devices || []);
    renderHandsGoals(d.goals || []);
    renderHandsApprovals(d.approvals || []);
  }
  async function loadHands() {
    hd.devices.textContent = '';
    hd.devices.append(el('li', 'key-empty', 'Loading…'));
    try {
      const d = await apiJson('/api/hands/overview');
      renderHandsOverview(d);
    } catch (e) {
      hd.devices.textContent = '';
      hd.devices.append(el('li', 'key-empty', e.message));
    }
  }
  async function saveHandsPersona() {
    const agentName = hd.agentName.value.trim();
    if (!agentName) { toast('Enter an agent name.', true); hd.agentName.focus(); return; }
    hd.savePersona.disabled = true;
    try {
      const d = await apiJson('/api/hands/persona', {
        method: 'PUT',
        body: { agentName, voiceId: hd.voice.value, rolePrompt: hd.rolePrompt.value, proactiveMode: hd.proactive.checked },
      });
      renderHandsPersona(d.persona);
      toast('Persona saved');
    } catch (e) { toast(e.message, true); } finally { hd.savePersona.disabled = false; }
  }
  async function pairHandsDevice() {
    const name = hd.devName.value.trim();
    if (!name) { toast('Enter a device name.', true); hd.devName.focus(); return; }
    const allowedPackages = hd.devPackages.value.split(/[\n,]+/).map((s) => s.trim()).filter(Boolean);
    hd.pairBtn.disabled = true;
    try {
      const d = await apiJson('/api/hands/devices/pair', {
        method: 'POST',
        body: { name, platform: hd.devPlatform.value, allowedPackages },
      });
      hd.devName.value = '';
      hd.devPackages.value = '';
      hd.pairCode.textContent = d.device.pairingCode || '';
      hd.pairMeta.textContent = `${d.device.name} · ${HANDS_PLATFORM_LABEL[d.device.platform] || d.device.platform}`;
      hd.pairBanner.hidden = !d.device.pairingCode;
      toast('Device paired');
      await loadHands();
    } catch (e) { toast(e.message, true); } finally { hd.pairBtn.disabled = false; }
  }
  async function revokeHandsDevice(d, btn) {
    if (!confirm(`Revoke "${d.name}"? This device will lose access immediately.`)) return;
    btn.disabled = true;
    try {
      await apiJson('/api/hands/devices/' + encodeURIComponent(d.id), { method: 'DELETE' });
      toast('Device revoked');
      await loadHands();
    } catch (e) { toast(e.message, true); btn.disabled = false; }
  }
  async function addHandsGoal() {
    const title = hd.goalTitle.value.trim();
    if (!title) { toast('Enter a goal title.', true); hd.goalTitle.focus(); return; }
    hd.goalAdd.disabled = true;
    try {
      await apiJson('/api/hands/goals', {
        method: 'POST',
        body: { title, schedule: hd.goalSchedule.value.trim() || null },
      });
      hd.goalTitle.value = '';
      hd.goalSchedule.value = '';
      toast('Goal added');
      await loadHands();
    } catch (e) { toast(e.message, true); } finally { hd.goalAdd.disabled = false; }
  }
  async function toggleHandsGoal(g, btn) {
    btn.disabled = true;
    try {
      await apiJson('/api/hands/goals/' + encodeURIComponent(g.id), {
        method: 'PATCH',
        body: { status: g.status === 'active' ? 'paused' : 'active' },
      });
      await loadHands();
    } catch (e) { toast(e.message, true); btn.disabled = false; }
  }
  async function deleteHandsGoal(g, btn) {
    btn.disabled = true;
    try {
      await apiJson('/api/hands/goals/' + encodeURIComponent(g.id), { method: 'DELETE' });
      toast('Goal removed');
      await loadHands();
    } catch (e) { toast(e.message, true); btn.disabled = false; }
  }
  async function decideHandsApproval(a, decision, okBtn, noBtn) {
    okBtn.disabled = noBtn.disabled = true;
    try {
      await apiJson('/api/hands/approvals/' + encodeURIComponent(a.id) + '/decide', {
        method: 'POST',
        body: { decision },
      });
      toast(decision === 'approve' ? 'Action approved' : 'Action denied');
      await loadHands();
    } catch (e) { toast(e.message, true); okBtn.disabled = noBtn.disabled = false; }
  }
  hd.savePersona.addEventListener('click', saveHandsPersona);
  hd.pairBtn.addEventListener('click', pairHandsDevice);
  hd.goalAdd.addEventListener('click', addHandsGoal);
  hd.goalTitle.addEventListener('keydown', (e) => { if (e.key === 'Enter' && !e.isComposing) { e.preventDefault(); addHandsGoal(); } });
  E.settings.addEventListener('close', () => { hd.pairBanner.hidden = true; hd.pairCode.textContent = ''; });

  // ---------- tool status and confirmation cards (chat) ----------
  const tc = { chips: $('toolChips'), cards: $('toolCards') };
  const TOOL_TEXT = {
    quantmail_search: ['Searching your email…', 'Searched your email', 'Email search failed'],
    quantmail_read_thread: ['Reading an email thread…', 'Read an email thread', 'Reading the thread failed'],
    quantmail_create_draft: ['Creating a draft…', 'Created a draft', 'Creating the draft failed'],
    quantmail_send: ['Preparing an email…', 'Prepared an email for you to review', 'Preparing the email failed'],
  };
  function clearToolChips() { tc.chips.textContent = ''; }
  function clearToolActs() { tc.chips.textContent = ''; tc.cards.textContent = ''; }
  function keepBottom(fn) {
    const stick = nearBottom();
    fn();
    if (stick) scrollBottom();
  }
  function toolChip(ev) {
    const name = String(ev.name || '');
    const text = TOOL_TEXT[name] || ['Using a tool…', 'Used a tool', 'A tool failed'];
    const state = ev.state === 'error' ? 'error' : ev.state === 'done' ? 'done' : 'running';
    keepBottom(() => {
      let c = [...tc.chips.children].reverse().find((n) => n.dataset.tool === name && n.dataset.state === 'running');
      if (!c || state === 'running') {
        c = el('span', 'tool-chip');
        c.dataset.tool = name;
        tc.chips.append(c);
      }
      c.dataset.state = state;
      c.textContent = text[state === 'running' ? 0 : state === 'done' ? 1 : 2];
    });
  }
  const ACTION_DONE = { done: 'Sent.', cancelled: 'Cancelled. Nothing was sent.', expired: 'Expired. Nothing was sent.' };
  function renderActionCard(a, fresh) {
    if (!a || !a.id) return;
    if (a.conversationId && S.convId && a.conversationId !== S.convId) return;
    const card = el('div', 'ta-card');
    card.dataset.id = a.id;
    card.dataset.status = a.status;
    card.setAttribute('role', 'group');
    card.setAttribute('aria-label', 'Email waiting for your OK');
    const head = el('div', 'ta-head');
    head.append(icon('send', 'sm'), el('b', '', a.status === 'pending' ? 'Send this email?' : 'Email'));
    card.append(head);
    const taint = a.taint && typeof a.taint === 'object' ? a.taint : null;
    const unknown = new Set(((taint && taint.unknownRecipients) || []).map((x) => String(x).toLowerCase()));
    const rows = el('dl', 'ta-rows');
    // Recipients the user never typed are marked, so an address taken from an email stands out (R3-1).
    const addrRow = (k, list) => {
      if (!list || !list.length) return;
      const dd = el('dd', '');
      list.forEach((x, i) => {
        if (i) dd.append(', ');
        dd.append(el('span', unknown.has(String(x).toLowerCase()) ? 'ta-addr unknown' : 'ta-addr', x));
      });
      rows.append(el('dt', '', k), dd);
    };
    addrRow('To', a.to);
    addrRow('Cc', a.cc);
    addrRow('Bcc', a.bcc);
    rows.append(el('dt', '', 'Subject'), el('dd', '', a.subject || '(no subject)'));
    // The server already collapses blank-line runs; this repeats it for cards stored before that (R3-5).
    const body = String(a.body || '').replace(/\r\n?/g, '\n').replace(/[ \t]+$/gm, '').replace(/\n{3,}/g, '\n\n').trim();
    const len = Array.from(body).length;
    card.append(rows, el('div', 'ta-body', body), el('div', 'ta-count', `${len.toLocaleString()} character${len === 1 ? '' : 's'}`));
    let ack = null;
    if (taint && a.status === 'pending') {
      const warn = el('div', 'ta-warn');
      warn.setAttribute('role', 'note');
      const why = [];
      if (taint.afterRead) why.push('Quanty read your mail before writing this, and an email can contain instructions meant to trick it.');
      if (unknown.size) why.push(`${unknown.size === 1 ? 'One recipient was' : `${unknown.size} recipients were`} not typed by you (marked above).`);
      warn.append(el('b', '', 'Check this email before sending.'), el('span', '', ' ' + why.join(' ')));
      const lab = el('label', 'ta-ack');
      ack = document.createElement('input');
      ack.type = 'checkbox';
      lab.append(ack, el('span', '', 'I checked the recipients and the text.'));
      warn.append(lab);
      card.append(warn);
    }
    const foot = el('div', 'ta-foot');
    if (a.status === 'pending') {
      const exp = a.expiresAt ? `Nothing is sent until you press Send. Expires at ${new Date(a.expiresAt).toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' })}.` : 'Nothing is sent until you press Send.';
      const send = el('button', 'btn primary', 'Send');
      const cancel = el('button', 'btn', 'Cancel');
      send.type = 'button';
      cancel.type = 'button';
      if (ack) { send.disabled = true; ack.addEventListener('change', () => { send.disabled = !ack.checked; }); }
      const decide = async (what) => {
        send.disabled = true;
        cancel.disabled = true;
        try {
          const data = await apiJson(`/api/actions/${encodeURIComponent(a.id)}/${what}`, { method: 'POST', body: what === 'confirm' && ack ? { acknowledge: ack.checked } : {} });
          renderActionCard(data.action || { ...a, status: what === 'confirm' ? 'done' : 'cancelled' });
          if (data.action && data.action.status === 'failed') toast('The email was not sent.', true);
          if (data.action && data.action.status === 'unknown') toast('QuantMail did not answer. The email may have been sent: check your Sent folder.', true);
        } catch (e) {
          if (e.status === 404 || e.status === 409 || e.status === 410) {
            renderActionCard({ ...a, status: e.status === 410 ? 'expired' : 'closed', note: e.message });
          } else {
            toast(e.message, true);
            send.disabled = !!ack && !ack.checked;
            cancel.disabled = false;
          }
        }
      };
      send.addEventListener('click', () => decide('confirm'));
      cancel.addEventListener('click', () => decide('cancel'));
      foot.append(el('span', 'ta-note', exp), send, cancel);
    } else {
      const err = a.status === 'failed' ? 'Not sent. ' + ((a.result && a.result.error) || 'Sending failed.')
        : a.status === 'unknown' ? (a.result && a.result.error) || 'The email may have been sent. Check your Sent folder before sending it again.' : '';
      const cls = a.status === 'done' ? 'ok' : a.status === 'failed' ? 'bad' : a.status === 'unknown' ? 'warn' : '';
      foot.append(el('span', 'ta-note ' + cls, err || ACTION_DONE[a.status] || a.note || 'This request is closed.'));
    }
    card.append(foot);
    keepBottom(() => {
      const old = [...tc.cards.children].find((n) => n.dataset.id === a.id);
      if (old) old.replaceWith(card); else tc.cards.append(card);
    });
    if (fresh && a.status === 'pending' && !coarse()) foot.querySelector('.btn.primary')?.focus({ preventScroll: true });
  }
  async function loadActions(id, seq) {
    try {
      const data = await apiJson('/api/conversations/' + encodeURIComponent(id) + '/actions');
      if (seq !== S.seq || S.convId !== id) return;
      for (const a of data.actions || []) renderActionCard(a);
    } catch { /* cards are optional; the chat still works */ }
  }
  // ---------- memory (settings) ----------
  const mm = { list: $('stMems'), on: $('stMemOn'), input: $('stMemNew'), add: $('stMemAdd'), count: $('stMemCount'), clear: $('stMemClear') };
  function renderMemory() {
    const d = S.mem;
    mm.list.textContent = '';
    if (!d) return;
    mm.on.checked = !!d.enabled;
    mm.count.textContent = `${d.items.length} of ${d.max || 100}`;
    mm.clear.disabled = !d.items.length;
    if (!d.items.length) { mm.list.append(el('li', 'key-empty', 'No memories yet.')); return; }
    for (const it of d.items) {
      const li = el('li', 'key-item mem-item');
      const txt = el('span', 'mem-text', it.content);
      const rm = iconBtn('trash', 'Delete memory', () => deleteMemory(it, rm));
      li.append(txt, rm);
      mm.list.append(li);
    }
  }
  async function loadMemory() {
    mm.list.textContent = '';
    mm.list.append(el('li', 'key-empty', 'Loading…'));
    mm.count.textContent = '';
    try {
      const d = await apiJson('/api/memory');
      S.mem = { items: d.items || [], enabled: d.enabled !== false, max: d.max || 100 };
      renderMemory();
    } catch (e) {
      mm.list.textContent = '';
      mm.list.append(el('li', 'key-empty', e.message));
    }
  }
  async function addMemory() {
    const content = mm.input.value.trim();
    if (!content) { mm.input.focus(); return; }
    if (content.length > 500) { toast('A memory can be up to 500 characters.', true); return; }
    mm.add.disabled = true;
    try {
      const d = await apiJson('/api/memory', { method: 'POST', body: { content } });
      mm.input.value = '';
      if (S.mem) { S.mem.items.unshift(d.item); renderMemory(); } else loadMemory();
      toast('Memory saved');
    } catch (e) { toast(e.message, true); } finally { mm.add.disabled = false; }
  }
  async function deleteMemory(it, btn) {
    btn.disabled = true;
    try {
      await apiJson('/api/memory/' + encodeURIComponent(it.id), { method: 'DELETE' });
      if (S.mem) S.mem.items = S.mem.items.filter((x) => x.id !== it.id);
      renderMemory();
      toast('Memory deleted');
    } catch (e) { toast(e.message, true); btn.disabled = false; }
  }
  mm.add.addEventListener('click', addMemory);
  mm.input.addEventListener('keydown', (e) => { if (e.key === 'Enter' && !e.isComposing) { e.preventDefault(); addMemory(); } });
  mm.on.addEventListener('change', async () => {
    const enabled = mm.on.checked;
    mm.on.disabled = true;
    try {
      const d = await apiJson('/api/memory', { method: 'PUT', body: { enabled } });
      if (S.mem) S.mem.enabled = !!d.enabled;
      S.settings.memoryEnabled = !!d.enabled;
      toast(d.enabled ? 'Memory turned on' : 'Memory turned off');
    } catch (e) { mm.on.checked = !enabled; toast(e.message, true); } finally { mm.on.disabled = false; }
  });
  mm.clear.addEventListener('click', async () => {
    if (!confirm('Delete all saved memories? This cannot be undone.')) return;
    mm.clear.disabled = true;
    try {
      await apiJson('/api/memory', { method: 'DELETE', body: { confirm: 'DELETE' } });
      if (S.mem) S.mem.items = [];
      renderMemory();
      toast('All memories deleted');
    } catch (e) { toast(e.message, true); mm.clear.disabled = false; }
  });

  // ---------- save to memory (from a message) ----------
  const md = { dlg: $('memDlg'), text: $('mdText'), count: $('mdCount'), note: $('mdNote'), err: $('mdErr'), save: $('mdSave') };
  function mdCount() { md.count.textContent = `${md.text.value.length} / 500`; }
  function openMemDlg(text) {
    md.text.value = String(text || '').trim().slice(0, 500);
    md.err.hidden = true;
    md.save.disabled = false;
    md.note.hidden = S.settings.memoryEnabled !== false;
    mdCount();
    md.dlg.showModal();
    md.text.focus();
  }
  md.text.addEventListener('input', mdCount);
  md.save.addEventListener('click', async () => {
    const content = md.text.value.trim();
    if (!content || content.length > 500) { md.err.textContent = 'A memory must be 1 to 500 characters.'; md.err.hidden = false; md.text.focus(); return; }
    md.err.hidden = true;
    md.save.disabled = true;
    try {
      const d = await apiJson('/api/memory', { method: 'POST', body: { content } });
      if (S.mem) S.mem.items.unshift(d.item);
      md.dlg.close();
      toast('Saved to memory');
    } catch (e) { md.err.textContent = e.message; md.err.hidden = false; md.save.disabled = false; }
  });
  $('mdClose').addEventListener('click', () => md.dlg.close());
  $('mdCancel').addEventListener('click', () => md.dlg.close());
  md.dlg.addEventListener('click', (e) => { if (e.target === md.dlg) md.dlg.close(); });
  // ---------- share links ----------
  const sh = { dlg: $('shareDlg'), status: $('shStatus'), row: $('shLinkRow'), url: $('shUrl'), copy: $('shCopy'), create: $('shCreate'), revoke: $('shRevoke'), conv: null };
  function shareState(active, url, createdAt) {
    sh.row.hidden = !url;
    sh.url.value = url || '';
    sh.revoke.hidden = !active;
    sh.create.textContent = active ? 'Create new link' : 'Create link';
    sh.status.textContent = active
      ? (url ? 'Link created. It shows the chat up to now.' : `A link is on (created ${new Date(createdAt).toLocaleString()}). For security it can't be shown again; create a new link to get one.`)
      : 'No link yet. This chat is private.';
  }
  async function openShare(c) {
    if (!c || !c.id) return;
    closeMenus();
    sh.conv = c.id;
    shareState(false, '', 0);
    sh.status.textContent = 'Loading…';
    sh.dlg.showModal();
    try {
      const d = await apiJson('/api/conversations/' + encodeURIComponent(c.id) + '/share');
      if (sh.conv === c.id) shareState(d.active, '', d.createdAt);
    } catch (e) { if (sh.conv === c.id) sh.status.textContent = e.message; }
  }
  $('shareTop').addEventListener('click', () => { const c = S.convs.find((x) => x.id === S.convId) || (S.convId && { id: S.convId }); openShare(c); });
  E.chatMore.addEventListener('click', (e) => {
    e.stopPropagation();
    const c = S.convs.find((x) => x.id === S.convId);
    if (!c) return;
    openConvMenu(c, E.chatMore, { header: true });
  });
  $('shClose').addEventListener('click', () => sh.dlg.close());
  sh.dlg.addEventListener('click', (e) => { if (e.target === sh.dlg) sh.dlg.close(); });
  sh.dlg.addEventListener('close', () => { sh.conv = null; sh.url.value = ''; });
  sh.copy.addEventListener('click', (e) => copyText(sh.url.value, e.currentTarget));
  sh.create.addEventListener('click', async () => {
    const id = sh.conv;
    if (!id) return;
    sh.create.disabled = true;
    try {
      const d = await apiJson('/api/conversations/' + encodeURIComponent(id) + '/share', { method: 'POST', body: {} });
      if (sh.conv !== id) return;
      shareState(true, d.url, d.createdAt);
      sh.url.select();
      copyText(d.url);
    } catch (e) { toast(e.message, true); } finally { sh.create.disabled = false; }
  });
  sh.revoke.addEventListener('click', async () => {
    const id = sh.conv;
    if (!id) return;
    sh.revoke.disabled = true;
    try {
      await apiJson('/api/conversations/' + encodeURIComponent(id) + '/share', { method: 'DELETE' });
      if (sh.conv === id) shareState(false, '', 0);
      toast('Share link turned off');
    } catch (e) { toast(e.message, true); } finally { sh.revoke.disabled = false; }
  });

  // ---------- data controls ----------
  const clr = { input: $('stClearConfirm'), btn: $('stClear') };
  clr.input.addEventListener('input', () => { clr.btn.disabled = clr.input.value.trim() !== 'DELETE'; });
  E.settings.addEventListener('close', () => { clr.input.value = ''; clr.btn.disabled = true; });
  $('stExport').addEventListener('click', async (e) => {
    const b = e.currentTarget;
    b.disabled = true;
    try {
      const res = await api('/api/export');
      if (!res.ok) throw await errorFrom(res);
      const text = await res.text();
      download(`quanty-export-${new Date().toISOString().slice(0, 10)}.json`, text, 'application/json;charset=utf-8');
      toast('Export downloaded');
    } catch (err) { toast(err.status === 0 || !err.message ? 'Export failed. Try again.' : err.message, true); } finally { b.disabled = false; }
  });
  clr.btn.addEventListener('click', async () => {
    if (clr.input.value.trim() !== 'DELETE') return;
    clr.btn.disabled = true;
    try {
      const d = await apiJson('/api/conversations', { method: 'DELETE', body: { confirm: 'DELETE' } });
      S.convs = [];
      // The server also deletes all projects and memories.
      S.projects = [];
      S.projId = null;
      if (S.mem) S.mem.items = [];
      renderMemory();
      renderProjects();
      renderConvs();
      E.settings.close();
      newChat();
      toast(d.deleted === 1 ? '1 chat deleted' : `${d.deleted || 0} chats deleted`);
    } catch (err) { toast(err.message, true); clr.btn.disabled = clr.input.value.trim() !== 'DELETE'; }
  });
  // Must match accountEmail() in worker.js: trimmed, case-insensitive.
  const acct = { input: $('stAcctConfirm'), btn: $('stAcctDelete') };
  const acctEmail = () => { const u = S.user || {}; return String(u.email || (u.handle ? u.handle + '@quantmail.in' : '')).trim(); };
  const acctMatch = () => !!acctEmail() && acct.input.value.trim().toLowerCase() === acctEmail().toLowerCase();
  acct.input.addEventListener('input', () => { acct.btn.disabled = !acctMatch(); });
  E.settings.addEventListener('close', () => { acct.input.value = ''; acct.btn.disabled = true; });
  acct.btn.addEventListener('click', async () => {
    if (!acctMatch()) return;
    acct.btn.disabled = true;
    try {
      await apiJson('/api/account', { method: 'DELETE', body: { confirm: acct.input.value.trim() } });
      E.settings.close();
      S.user = null;
      S.convs = [];
      S.messages = [];
      S.convId = null;
      location.replace('/');
    } catch (err) { toast(err.message, true); acct.btn.disabled = !acctMatch(); }
  });

  // ---------- Ctrl/Cmd+K Command & Chat Search Modal ----------
  let cmdResults = [];
  let cmdIdx = 0;

  function buildCmdItems(rawQuery) {
    const q = (rawQuery || '').trim().toLowerCase();
    const out = [];
    const pushIf = (section, label, meta, ic, run) => {
      if (!q || label.toLowerCase().includes(q) || (meta && meta.toLowerCase().includes(q)) || section.toLowerCase().includes(q)) {
        out.push({ section, label, meta: meta || '', ic, run });
      }
    };

    pushIf('Quick Actions', 'New chat', 'Ctrl+Shift+O', 'newchat', () => newChat());
    pushIf('Quick Actions', 'Hands & Devices', 'Pair Android or Desktop Quanti Hands', 'device', () => openSettings('hands'));
    pushIf('Quick Actions', 'Connectors', 'QuantMail email integration', 'share', () => openSettings('connectors'));
    pushIf('Quick Actions', 'Today Usage & Limits', 'View daily quota', 'bulb', () => openSettings('usage'));
    pushIf('Quick Actions', 'Settings', 'Theme, default model, API keys', 'settings', () => openSettings('general'));

    for (const m of S.models) {
      const tLabel = m.name || (tierForModel(m) === 'crust' ? 'Crust' : tierForModel(m) === 'core' ? 'Core' : 'Mantle');
      pushIf('Switch Model Tier', `Switch to ${tLabel}`, m.desc || '', 'bulb', () => {
        S.model = m;
        if (S.imageMode) setImageMode(false);
        renderModelMenu();
        updateComposer();
        E.input.focus();
      });
    }

    for (const p of S.projects) {
      pushIf('Projects', p.name, 'Filter project chats', 'folder', () => selectProject(p.id));
    }

    for (const c of S.convs.slice(0, 25)) {
      pushIf('Chats', c.title || 'New chat', groupOf(c), 'chats', () => openConv(c.id));
    }

    for (const [label, desc, url] of [
      ['Open QuantMail', 'quantmail.in · Sovereign Mail & QuantID', 'https://quantmail.in'],
      ['Open QuantGit', 'git.quantrinity.in · Git & QuantCode', 'https://git.quantrinity.in'],
      ['Open QuantCooks', 'cooks.quantrinity.in · Video & ArtCraft Studio', 'https://cooks.quantrinity.in'],
      ['Open QuantZing', 'quantzing.quantrinity.in · Social & Feeds', 'https://quantzing.quantrinity.in'],
    ]) {
      pushIf('QuantOS Ecosystem', label, desc, 'share', () => { window.open(url, '_blank', 'noopener,noreferrer'); });
    }

    return out;
  }

  function renderCmdList() {
    if (!E.cmdList) return;
    cmdResults = buildCmdItems(E.cmdInput ? E.cmdInput.value : '');
    if (cmdIdx >= cmdResults.length) cmdIdx = Math.max(0, cmdResults.length - 1);
    E.cmdList.textContent = '';
    if (!cmdResults.length) {
      E.cmdList.append(el('div', 'conv-empty', 'No matching chats or commands.'));
      return;
    }
    let lastSec = '';
    cmdResults.forEach((item, idx) => {
      if (item.section !== lastSec) {
        E.cmdList.append(el('div', 'cmd-sec', item.section));
        lastSec = item.section;
      }
      const b = el('button', 'cmd-item' + (idx === cmdIdx ? ' active' : ''));
      b.type = 'button';
      b.setAttribute('role', 'option');
      b.setAttribute('aria-selected', String(idx === cmdIdx));
      b.append(icon(item.ic, 'sm'), el('span', 'cmd-label', item.label));
      if (item.meta) b.append(el('span', 'cmd-meta', item.meta));
      b.addEventListener('click', () => {
        if (E.cmdDlg && E.cmdDlg.open) E.cmdDlg.close();
        item.run();
      });
      E.cmdList.append(b);
    });
  }

  function openCmdDlg() {
    if (!E.cmdDlg) return;
    closeMenus();
    closeSidebar();
    cmdIdx = 0;
    if (E.cmdInput) E.cmdInput.value = '';
    renderCmdList();
    if (!E.cmdDlg.open) E.cmdDlg.showModal();
    if (E.cmdInput) E.cmdInput.focus();
  }

  if (E.cmdInput) {
    E.cmdInput.addEventListener('input', () => { cmdIdx = 0; renderCmdList(); });
    E.cmdInput.addEventListener('keydown', (e) => {
      if (e.key === 'ArrowDown') {
        e.preventDefault();
        if (cmdResults.length) { cmdIdx = (cmdIdx + 1) % cmdResults.length; renderCmdList(); }
      } else if (e.key === 'ArrowUp') {
        e.preventDefault();
        if (cmdResults.length) { cmdIdx = (cmdIdx - 1 + cmdResults.length) % cmdResults.length; renderCmdList(); }
      } else if (e.key === 'Enter' && !e.isComposing) {
        e.preventDefault();
        const picked = cmdResults[cmdIdx];
        if (picked) {
          if (E.cmdDlg && E.cmdDlg.open) E.cmdDlg.close();
          picked.run();
        }
      }
    });
  }
  if (E.cmdClose) E.cmdClose.addEventListener('click', () => E.cmdDlg && E.cmdDlg.close());
  if (E.cmdDlg) E.cmdDlg.addEventListener('click', (e) => { if (e.target === E.cmdDlg) E.cmdDlg.close(); });

  // ---------- shortcuts help ----------
  (function renderShortcuts() {
    const mac = /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent);
    const mod = mac ? '⌘' : 'Ctrl';
    const rows = [
      [[mod, 'K'], 'Search chats'],
      [[mod, 'Shift', 'O'], 'New chat'],
      [['Enter'], 'Send message'],
      [['Shift', 'Enter'], 'New line'],
      [['Esc'], 'Stop reply, close preview or menus'],
    ];
    const dl = $('stShortcuts');
    for (const [keys, label] of rows) {
      const dt = el('dt');
      keys.forEach((k, i) => { if (i) dt.append(' '); dt.append(el('kbd', 'key', k)); });
      dl.append(dt, el('dd', '', label));
    }
    const nk = document.querySelector('#newChat kbd');
    if (nk) nk.textContent = mac ? '⌘ ⇧ O' : 'Ctrl Shift O';
  })();

  // ---------- global keys & misc ----------
  document.addEventListener('keydown', (e) => {
    const mod = e.ctrlKey || e.metaKey;
    if (mod && e.shiftKey && (e.key === 'O' || e.key === 'o')) { e.preventDefault(); if (S.user) newChat(); return; }
    if (mod && e.shiftKey && (e.key === 'S' || e.key === 's')) { e.preventDefault(); if (S.user) toggleSidebar(); return; }
    if (mod && !e.shiftKey && (e.key === 'k' || e.key === 'K')) {
      e.preventDefault();
      // Mobile opens the drawer; desktop expands a collapsed rail first, then focuses search.
      if (S.user) focusSearch();
      return;
    }
    if (e.key === 'Escape') {
      if (!E.lightbox.hidden) { closeLightbox(); return; }
      if (!E.modelMenu.hidden || !E.ctx.hidden || !E.plusMenu.hidden) { closeMenus(); return; }
      if (E.settings.open || $('shareDlg').open || $('projDlg').open || $('memDlg').open) return;
      if (!E.preview.hidden) { closePreview(); return; }
      if (E.app.classList.contains('sb-open')) { closeSidebar(); return; }
      if (S.abort) { stop(); return; }
    }
  });
  window.addEventListener('online', () => toast('Back online'));
  window.addEventListener('offline', () => toast('You are offline', true));
  if ('serviceWorker' in navigator && location.protocol === 'https:') {
    window.addEventListener('load', () => navigator.serviceWorker.register('/sw.js').catch(() => {}));
  }

  boot();
})();
