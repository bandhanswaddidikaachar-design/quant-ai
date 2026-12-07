// node:test suite for DELETE /api/account. Run: node --test worker/tests/
// Named *.node-test.mjs so the repo-root `vitest run` default include does not pick it up.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';

globalThis.__ASSETS = {};
globalThis.__BUILD = 'test';
await import('../public/md.js'); // the bundle prepends md.js, which defines globalThis.QuantiMD
const { default: worker } = await import('../src/worker.js');

const schema = readFileSync(new URL('../schema.sql', import.meta.url), 'utf8');
const sha = (s) => createHash('sha256').update(s).digest('hex');
// "u_a" vs "uxa": "_" is a LIKE wildcard, so a LIKE 'u:u_a:%' delete would also hit uxa's counters.
const A = 'u_a', B = 'uxa';
const TOK = { [A]: 'tokenA'.padEnd(40, 'a'), [B]: 'tokenB'.padEnd(40, 'b') };
const KEY = { [A]: 'qk_live_' + 'A'.repeat(43), [B]: 'qk_live_' + 'B'.repeat(43) };
const EMAIL = { [A]: 'Alice@Example.TEST', [B]: 'bob@x.test' };
const CLEARED = '__Host-qs=; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=0';
const DAY = new Date().toISOString().slice(0, 10);

// Minimal D1 shim over node:sqlite; batch() is a transaction like D1's.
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
    async batch(stmts) {
      db.exec('BEGIN');
      try {
        const out = [];
        for (const s of stmts) out.push(await s.run());
        db.exec('COMMIT');
        return out;
      } catch (e) { db.exec('ROLLBACK'); throw e; }
    },
  };
}

// Minimal R2 shim with key-based cursors; records every list() prefix.
function r2(keys = []) {
  const m = new Map(keys.map((k) => [k, 'x']));
  const prefixes = [];
  return {
    map: m,
    prefixes,
    async put(k, v) { m.set(k, v); },
    async get(k) { return m.has(k) ? { body: m.get(k) } : null; },
    async delete(k) { for (const x of [].concat(k)) m.delete(x); },
    async list({ prefix = '', cursor, limit = 1000 } = {}) {
      prefixes.push(prefix);
      const all = [...m.keys()].filter((k) => k.startsWith(prefix) && (!cursor || k > cursor)).sort();
      const page = all.slice(0, limit);
      const truncated = all.length > limit;
      return { objects: page.map((key) => ({ key })), truncated, cursor: truncated ? page[page.length - 1] : undefined };
    },
  };
}

function setup(env = {}) {
  const db = new DatabaseSync(':memory:');
  db.exec('PRAGMA foreign_keys = ON');
  db.exec(schema);
  const t = Date.now() - 60_000;
  const exp = Date.now() + 86_400_000;
  for (const id of [A, B]) {
    db.prepare("INSERT INTO users (id, quantmail_user_id, handle, email, display_name, settings, created_at, updated_at) VALUES (?, ?, ?, ?, ?, '{}', ?, ?)")
      .run(id, 'qm_' + id, 'h' + id, EMAIL[id], 'User ' + id, t, t);
    db.prepare('INSERT INTO sessions (token_hash, user_id, created_at, expires_at) VALUES (?, ?, ?, ?)').run(sha(TOK[id]), id, t, exp);
    db.prepare('INSERT INTO sessions (token_hash, user_id, created_at, expires_at) VALUES (?, ?, ?, ?)').run(sha('other-device-' + id), id, t, exp);
    db.prepare("INSERT INTO conversations (id, user_id, title, model, pinned, created_at, updated_at) VALUES (?, ?, 'T', 'pro', 0, ?, ?)").run('c' + id, id, t, t);
    db.prepare("INSERT INTO messages (id, conversation_id, role, content, model, created_at) VALUES (?, ?, 'user', 'hi', 'pro', ?)").run('m1' + id, 'c' + id, t);
    db.prepare("INSERT INTO messages (id, conversation_id, role, content, model, created_at) VALUES (?, ?, 'assistant', 'yo', 'pro', ?)").run('m2' + id, 'c' + id, t);
    db.prepare("INSERT INTO api_keys (id, user_id, name, prefix, key_hash, created_at) VALUES (?, ?, 'k', 'qk_live_x', ?, ?)").run('k_' + id, id, sha(KEY[id]), t);
    db.prepare('INSERT INTO shares (token_hash, conversation_id, user_id, created_at) VALUES (?, ?, ?, ?)').run('sh' + id, 'c' + id, id, t);
    for (const s of ['msgs', 'neurons', 'uploads']) db.prepare('INSERT INTO counters (k, n, expires_at) VALUES (?, 3, ?)').run(`u:${id}:${DAY}:${s}`, exp);
  }
  db.prepare('INSERT INTO counters (k, n, expires_at) VALUES (?, 9, ?)').run(`g:${DAY}:neurons`, exp);
  db.prepare('INSERT INTO counters (k, n, expires_at) VALUES (?, 1, ?)').run('login:ip:1.2.3.4:1', exp);
  // 1005 files for A forces a second R2 list page; u/u_ab/ shares A's key prefix without the slash.
  const media = [...Array.from({ length: 1005 }, (_, i) => `u/${A}/f${String(i).padStart(4, '0')}`), `u/${B}/keep`, 'u/u_ab/keep'];
  const MEDIA = r2(media);
  return { db, env: { DB: d1(db), MEDIA, ...env }, count: (sql, ...p) => db.prepare(sql).get(...p).n };
}

async function call(env, method, path, { as, body, csrf = true, headers = {} } = {}) {
  const h = { ...headers };
  if (as) h.cookie = `__Host-qs=${TOK[as]}`;
  if (method !== 'GET' && method !== 'HEAD' && csrf) h['x-quanty'] = '1';
  let b;
  if (body !== undefined) { h['content-type'] = 'application/json'; b = JSON.stringify(body); }
  const ctx = { pending: [], waitUntil(p) { this.pending.push(p); } };
  const res = await worker.fetch(new Request('https://q.test' + path, { method, headers: h, body: b }), env, ctx);
  await Promise.all(ctx.pending);
  return res;
}
const del = (env, as, confirm, opts = {}) => call(env, 'DELETE', '/api/account', { as, body: confirm === undefined ? {} : { confirm }, ...opts });

function rowsOf(count, id) {
  return {
    users: count('SELECT COUNT(*) AS n FROM users WHERE id = ?', id),
    sessions: count('SELECT COUNT(*) AS n FROM sessions WHERE user_id = ?', id),
    conversations: count('SELECT COUNT(*) AS n FROM conversations WHERE user_id = ?', id),
    messages: count('SELECT COUNT(*) AS n FROM messages WHERE conversation_id = ?', 'c' + id),
    api_keys: count('SELECT COUNT(*) AS n FROM api_keys WHERE user_id = ?', id),
    shares: count('SELECT COUNT(*) AS n FROM shares WHERE user_id = ?', id),
    counters: count("SELECT COUNT(*) AS n FROM counters WHERE substr(k, 1, ?) = ? AND k NOT LIKE '%:acctdel'", `u:${id}:`.length, `u:${id}:`),
  };
}
const FULL = { users: 1, sessions: 2, conversations: 1, messages: 2, api_keys: 1, shares: 1, counters: 3 };
const EMPTY = { users: 0, sessions: 0, conversations: 0, messages: 0, api_keys: 0, shares: 0, counters: 0 };

test('wrong or missing confirm is 400 CONFIRM_MISMATCH and deletes nothing', async () => {
  const { db, env, count } = setup();
  for (const confirm of [undefined, '', 'DELETE', 'bob@x.test', 'alice@example.test.evil', 'alice@example', 123, null]) {
    db.prepare("DELETE FROM counters WHERE k LIKE '%:acctdel'").run(); // keep the daily limit out of this test
    const res = await del(env, A, confirm);
    assert.equal(res.status, 400, JSON.stringify(confirm));
    assert.equal((await res.json()).error.code, 'CONFIRM_MISMATCH');
    assert.equal(res.headers.get('set-cookie'), null);
  }
  assert.deepEqual(rowsOf(count, A), FULL);
  assert.equal(env.MEDIA.map.size, 1007);
  assert.equal((await call(env, 'GET', '/api/me', { as: A })).status, 200);
});

test('unauthenticated is 401, CSRF header and same origin are required', async () => {
  const { env, count } = setup();
  const anon = await del(env, undefined, EMAIL[A]);
  assert.equal(anon.status, 401);
  assert.equal((await anon.json()).error.code, 'UNAUTHENTICATED');
  const noCsrf = await del(env, A, EMAIL[A], { csrf: false });
  assert.equal(noCsrf.status, 403);
  assert.equal((await noCsrf.json()).error.code, 'CSRF');
  const xo = await del(env, A, EMAIL[A], { headers: { origin: 'https://evil.test' } });
  assert.equal(xo.status, 403);
  assert.deepEqual(rowsOf(count, A), FULL);
});

test('trimmed, case-insensitive email deletes only the caller, purges u/<id>/ and clears the cookie', async () => {
  const { env, count } = setup({ ADMIN_EMAILS: 'bob@x.test' });
  const res = await del(env, A, '  alice@EXAMPLE.test ');
  assert.equal(res.status, 200);
  assert.deepEqual(await res.json(), { ok: true });
  assert.equal(res.headers.get('set-cookie'), CLEARED);
  const lo = await call(env, 'POST', '/api/auth/logout', { as: B });
  assert.equal(res.headers.get('set-cookie'), lo.headers.get('set-cookie'), 'same cookie attributes as logout');

  assert.deepEqual(rowsOf(count, A), EMPTY);
  const bAfterLogout = { ...FULL, sessions: 1 };
  assert.deepEqual(rowsOf(count, B), bAfterLogout, 'other user intact (minus the session logout removed)');
  assert.equal(count('SELECT COUNT(*) AS n FROM counters WHERE k = ?', `g:${DAY}:neurons`), 1, 'global counters kept');
  assert.equal(count("SELECT COUNT(*) AS n FROM counters WHERE k LIKE 'login:%'"), 1, 'login counters kept');

  assert.ok(env.MEDIA.prefixes.length >= 2, 'paginated');
  assert.ok(env.MEDIA.prefixes.every((p) => p === `u/${A}/`), 'only the caller prefix is listed');
  assert.deepEqual([...env.MEDIA.map.keys()].sort(), ['u/u_ab/keep', `u/${B}/keep`]);
});

test('after deletion the old session and API key give 401; admin stats still work', async () => {
  const { env } = setup({ ADMIN_EMAILS: 'bob@x.test' });
  const auth = (id) => ({ headers: { authorization: 'Bearer ' + KEY[id] } });
  assert.equal((await call(env, 'GET', '/v1/models', auth(A))).status, 200, 'key works before');
  assert.equal((await del(env, A, EMAIL[A])).status, 200);

  assert.equal((await call(env, 'GET', '/api/me', { as: A })).status, 401);
  assert.equal((await call(env, 'GET', '/api/conversations', { as: A })).status, 401);
  assert.equal((await del(env, A, EMAIL[A])).status, 401, 'cannot repeat');
  const v1 = await call(env, 'GET', '/v1/models', auth(A));
  assert.equal(v1.status, 401);
  assert.equal((await v1.json()).error.code, 'invalid_api_key');
  assert.equal((await call(env, 'GET', '/v1/models', auth(B))).status, 200, 'other user key still works');

  const stats = await call(env, 'GET', '/api/admin/stats', { as: B });
  assert.equal(stats.status, 200);
  const s = await stats.json();
  assert.equal(s.users.total, 1);
  assert.equal(s.conversations.total, 1);
  assert.equal(s.messages.total, 2);
  assert.deepEqual(s.apiKeys, { active: 1, total: 1 });
  assert.deepEqual(s.shares, { active: 1, total: 1 });
});

test('rate limit: 5 attempts per user per day, then 429 even with the right email', async () => {
  const { env, count } = setup();
  for (let i = 0; i < 5; i++) assert.equal((await del(env, A, 'nope@x.test')).status, 400, 'attempt ' + (i + 1));
  const res = await del(env, A, EMAIL[A]);
  assert.equal(res.status, 429);
  assert.equal((await res.json()).error.code, 'DAILY_LIMIT');
  assert.deepEqual(rowsOf(count, A), FULL);
  assert.equal((await del(env, B, EMAIL[B])).status, 200, 'limit is per user');
});

test('user without an email confirms with handle@quantmail.in', async () => {
  const { db, env, count } = setup();
  db.prepare('UPDATE users SET email = NULL WHERE id = ?').run(A);
  assert.equal((await del(env, A, '')).status, 400);
  assert.equal((await del(env, A, 'Hu_a@QuantMail.in')).status, 200);
  assert.deepEqual(rowsOf(count, A), EMPTY);
});
