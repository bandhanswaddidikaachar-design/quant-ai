// node:test suite for the admin gate, GET /api/admin/stats and the /admin page. Run: node --test worker/tests/
// Named *.node-test.mjs so the repo-root `vitest run` default include does not pick it up.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

const pub = (f) => readFileSync(new URL('../public/' + f, import.meta.url), 'utf8');
globalThis.__ASSETS = {
  '/admin.html': { t: 'text/html; charset=utf-8', b: pub('admin.html') },
  '/admin.js': { t: 'text/javascript; charset=utf-8', b: pub('admin.js') },
  '/admin.css': { t: 'text/css; charset=utf-8', b: pub('admin.css') },
};
globalThis.__BUILD = 'test';
const { default: worker } = await import('../src/worker.js');

const schema = readFileSync(new URL('../schema.sql', import.meta.url), 'utf8');
const sha = (s) => createHash('sha256').update(s).digest('hex');
const DAY = 86_400_000;
const TOK = { uA: 'tokenA'.padEnd(40, 'a'), uB: 'tokenB'.padEnd(40, 'b') };

// Minimal D1 shim over node:sqlite (same shape as share.node-test.mjs).
function d1(db) {
  class Stmt {
    constructor(sql, params = []) { this.sql = sql; this.params = params; }
    bind(...p) { return new Stmt(this.sql, p); }
    async first(col) {
      const r = db.prepare(this.sql).get(...this.params);
      if (r === undefined) return null;
      return col ? r[col] : { ...r };
    }
    async all() { return { success: true, meta: {}, results: db.prepare(this.sql).all(...this.params).map((r) => ({ ...r })) }; }
    async run() {
      const r = db.prepare(this.sql).run(...this.params);
      return { success: true, meta: { changes: Number(r.changes), last_row_id: Number(r.lastInsertRowid) } };
    }
  }
  return {
    prepare: (sql) => new Stmt(sql),
    async batch(stmts) { const out = []; for (const s of stmts) out.push(await s.run()); return out; },
  };
}

// uA (email Admin@X.test) and uB (b@x.test) are signed in. uC signed in 3 days ago; uD has no session but chatted 2 days ago.
function setup(env = {}) {
  const db = new DatabaseSync(':memory:');
  db.exec('PRAGMA foreign_keys = ON');
  db.exec(schema);
  const t = Date.now();
  const user = (id, email, created) => db.prepare('INSERT INTO users (id, quantmail_user_id, handle, email, display_name, settings, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
    .run(id, 'qm_' + id, 'handle_' + id, email, 'Name ' + id, '{}', created, created);
  const session = (tok, id, created) => db.prepare('INSERT INTO sessions (token_hash, user_id, created_at, expires_at) VALUES (?, ?, ?, ?)').run(sha(tok), id, created, t + DAY);
  user('uA', 'Admin@X.test', t - 60_000);
  user('uB', 'b@x.test', t - 60_000);
  user('uC', 'c@x.test', t - 3 * DAY);
  user('uD', 'd@x.test', t - 30 * DAY);
  session(TOK.uA, 'uA', t - 60_000);
  session(TOK.uB, 'uB', t - 60_000);
  session('tokenC'.padEnd(40, 'c'), 'uC', t - 3 * DAY);
  const conv = (id, u, at) => db.prepare("INSERT INTO conversations (id, user_id, title, model, pinned, created_at, updated_at) VALUES (?, ?, 'Secret title', 'pro', 0, ?, ?)").run(id, u, at, at);
  let n = 0;
  const msg = (cid, role, at) => db.prepare("INSERT INTO messages (id, conversation_id, role, content, model, created_at) VALUES (?, ?, ?, 'SECRET MESSAGE BODY', 'pro', ?)").run('m' + ++n, cid, role, at);
  conv('cA', 'uA', t - 60_000);
  msg('cA', 'user', t - 60_000);
  msg('cA', 'assistant', t - 50_000);
  conv('cD', 'uD', t - 20 * DAY);
  msg('cD', 'user', t - 2 * DAY);
  msg('cD', 'user', t - 10 * DAY);
  msg('cD', 'user', t - 20 * DAY); // outside the 14-day histogram
  const key = (id, revoked) => db.prepare("INSERT INTO api_keys (id, user_id, name, prefix, key_hash, created_at, revoked_at) VALUES (?, 'uA', 'k', 'qk_live_ab', ?, ?, ?)").run(id, sha(id), t, revoked);
  key('k1', null);
  key('k2', t);
  db.prepare("INSERT INTO shares (token_hash, conversation_id, user_id, created_at, revoked_at) VALUES ('h1', 'cA', 'uA', ?, NULL), ('h2', 'cA', 'uA', ?, ?)").run(t, t, t);
  return { DB: d1(db), ...env };
}

async function call(env, method, path, { as, headers = {} } = {}) {
  const h = { ...headers };
  if (as) h.cookie = `__Host-qs=${TOK[as]}`;
  const ctx = { waitUntil() {} };
  return worker.fetch(new Request('https://q.test' + path, { method, headers: h }), env, ctx);
}
const ADMIN = { ADMIN_EMAILS: 'admin@x.test' };

async function assertApi404(res, msg) {
  assert.equal(res.status, 404, msg);
  assert.equal((await res.json()).error.code, 'NOT_FOUND', msg);
}
async function assertPage404(res, msg) {
  assert.equal(res.status, 404, msg);
  assert.equal(await res.text(), 'Not found', msg);
}

test('ADMIN_EMAILS unset or empty: nobody is admin', async () => {
  for (const extra of [{}, { ADMIN_EMAILS: '' }, { ADMIN_EMAILS: ' , ,' }]) {
    const env = setup(extra);
    await assertApi404(await call(env, 'GET', '/api/admin/stats', { as: 'uA' }), JSON.stringify(extra));
    await assertPage404(await call(env, 'GET', '/admin', { as: 'uA' }), JSON.stringify(extra));
  }
});

test('signed-in non-admin gets 404 on every admin route', async () => {
  const env = setup(ADMIN);
  await assertApi404(await call(env, 'GET', '/api/admin/stats', { as: 'uB' }));
  await assertApi404(await call(env, 'GET', '/api/admin', { as: 'uB' }));
  await assertPage404(await call(env, 'GET', '/admin', { as: 'uB' }));
  await assertPage404(await call(env, 'GET', '/admin.js', { as: 'uB' }));
  await assertPage404(await call(env, 'GET', '/admin.css', { as: 'uB' }));
});

test('anonymous callers get 404, not 401 or 403, for any method', async () => {
  const env = setup(ADMIN);
  await assertApi404(await call(env, 'GET', '/api/admin/stats'));
  await assertApi404(await call(env, 'POST', '/api/admin/stats'), 'no CSRF header');
  await assertApi404(await call(env, 'DELETE', '/api/admin/stats', { headers: { 'x-quanty': '1' } }));
  await assertApi404(await call(env, 'GET', '/api/admin/stats', { headers: { cookie: '__Host-qs=' + 'z'.repeat(40) } }), 'unknown session');
  await assertPage404(await call(env, 'GET', '/admin'));
  assert.equal((await call(env, 'GET', '/api/me')).status, 401, 'other API routes still return 401');
});

test('admin gets aggregate stats with no-store and no PII', async () => {
  const env = setup(ADMIN);
  const res = await call(env, 'GET', '/api/admin/stats', { as: 'uA' });
  assert.equal(res.status, 200);
  assert.equal(res.headers.get('cache-control'), 'no-store');
  assert.match(res.headers.get('content-type'), /^application\/json/);
  const text = await res.text();
  const s = JSON.parse(text);
  assert.deepEqual(Object.keys(s).sort(), ['apiKeys', 'conversations', 'generatedAt', 'messages', 'messagesPerDay', 'shares', 'users']);
  assert.deepEqual(s.users, { total: 4, new24h: 2, new7d: 3, active24h: 2, active7d: 4 });
  assert.deepEqual(s.conversations, { total: 2 });
  assert.deepEqual(s.messages, { total: 5, last24h: 2 });
  assert.deepEqual(s.apiKeys, { active: 1, total: 2 });
  assert.deepEqual(s.shares, { active: 1, total: 2 });

  assert.equal(s.messagesPerDay.length, 14);
  assert.equal(s.messagesPerDay.at(-1).date, new Date().toISOString().slice(0, 10));
  for (let i = 1; i < 14; i++) {
    assert.equal(Date.parse(s.messagesPerDay[i].date) - Date.parse(s.messagesPerDay[i - 1].date), DAY, 'consecutive days');
  }
  assert.equal(s.messagesPerDay.reduce((a, d) => a + d.messages, 0), 4, '20-day-old message excluded');
  for (const d of s.messagesPerDay) assert.deepEqual(Object.keys(d).sort(), ['date', 'messages']);

  for (const pii of ['@x.test', '@X.test', 'handle_', 'Name u', 'SECRET', 'Secret title', 'uA', 'uB', 'uD', 'qm_', 'cA', 'qk_live']) {
    assert.ok(!text.includes(pii), `response must not contain ${pii}`);
  }
});

test('admin match is trimmed and case-insensitive, and exact', async () => {
  const ok = setup({ ADMIN_EMAILS: ' other@x.test ,  ADMIN@x.TEST  ' });
  assert.equal((await call(ok, 'GET', '/api/admin/stats', { as: 'uA' })).status, 200);
  assert.equal((await call(ok, 'GET', '/api/admin/stats', { as: 'uB' })).status, 404);
  for (const list of ['admin@x.test.evil', 'x.test', 'admin', 'admin@x.test;b@x.test']) {
    const env = setup({ ADMIN_EMAILS: list });
    assert.equal((await call(env, 'GET', '/api/admin/stats', { as: 'uA' })).status, 404, list);
  }
});

test('admin: unknown admin path and non-GET methods are 404', async () => {
  const env = setup(ADMIN);
  await assertApi404(await call(env, 'GET', '/api/admin/users', { as: 'uA' }));
  await assertApi404(await call(env, 'POST', '/api/admin/stats', { as: 'uA', headers: { 'x-quanty': '1' } }));
});

test('/admin page headers for an admin; /admin.html is never served', async () => {
  const env = setup(ADMIN);
  const res = await call(env, 'GET', '/admin', { as: 'uA' });
  assert.equal(res.status, 200);
  assert.match(res.headers.get('content-type'), /^text\/html/);
  const csp = res.headers.get('content-security-policy');
  for (const d of ["default-src 'none'", "script-src 'self'", "style-src 'self'", "connect-src 'self'", "frame-ancestors 'none'"]) {
    assert.ok(csp.includes(d), `CSP has ${d}`);
  }
  assert.ok(!csp.includes('unsafe-inline') && !csp.includes('unsafe-eval'));
  assert.equal(res.headers.get('x-frame-options'), 'DENY');
  assert.equal(res.headers.get('x-robots-tag'), 'noindex, nofollow');
  assert.match(res.headers.get('cache-control'), /no-store/);
  assert.equal(res.headers.get('x-content-type-options'), 'nosniff');
  const html = await res.text();
  assert.match(html, /<meta name="robots" content="noindex,nofollow">/);
  assert.match(html, /<script src="\/admin\.js" defer><\/script>/);
  assert.ok(!html.includes('<script>') && !/\sstyle=/.test(html) && !html.includes('<style'), 'no inline script or style');

  const js = await call(env, 'GET', '/admin.js', { as: 'uA' });
  assert.equal(js.status, 200);
  assert.match(js.headers.get('content-type'), /^text\/javascript/);
  assert.match(js.headers.get('cache-control'), /no-store/);
  assert.match(await js.text(), /\/api\/admin\/stats/);
  assert.equal((await call(env, 'GET', '/admin.css', { as: 'uA' })).status, 200);
  await assertPage404(await call(env, 'GET', '/admin.html', { as: 'uA' }));
});

test('service worker does not intercept /admin or /api/admin', () => {
  const listeners = {};
  const self = { location: { origin: 'https://q.test' }, addEventListener: (t, f) => { listeners[t] = f; } };
  vm.runInNewContext(pub('sw.js'), { self, URL, caches: {}, fetch: () => new Promise(() => {}), Request, Response });
  const intercepted = (path, mode = 'navigate') => {
    let hit = false;
    listeners.fetch({ request: { method: 'GET', url: 'https://q.test' + path, mode }, respondWith() { hit = true; } });
    return hit;
  };
  for (const p of ['/admin', '/admin/', '/admin.js', '/admin.css', '/api/admin/stats']) {
    assert.equal(intercepted(p), false, p);
    assert.equal(intercepted(p, 'cors'), false, p);
  }
  assert.equal(intercepted('/'), true, 'app shell is still handled');
});

test('service worker activate drops old quanty-* and pre-rebrand quanti-* caches only', async () => {
  const listeners = {};
  const deleted = [];
  const caches = {
    keys: async () => ['quanti-b1', 'quanty-b2', 'quanty-__BUILD__', 'other-app'],
    delete: async (k) => { deleted.push(k); return true; },
  };
  const self = { location: { origin: 'https://q.test' }, addEventListener: (t, f) => { listeners[t] = f; }, clients: { claim: async () => {} } };
  vm.runInNewContext(pub('sw.js'), { self, URL, caches, fetch: () => new Promise(() => {}), Request, Response });
  let done;
  listeners.activate({ waitUntil(p) { done = p; } });
  await done;
  assert.deepEqual(deleted.sort(), ['quanti-b1', 'quanty-b2']);
});
