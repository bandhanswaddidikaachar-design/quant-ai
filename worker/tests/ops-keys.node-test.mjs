// node:test suite for /admin/users/:id/keys (service-token or admin-session auth). Run: node --test worker/tests/*.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';

globalThis.__ASSETS = {};
globalThis.__BUILD = 'test';
const { default: worker } = await import('../src/worker.js');

const schema = readFileSync(new URL('../schema.sql', import.meta.url), 'utf8');
const sha = (s) => createHash('sha256').update(s).digest('hex');
const DAY = 86_400_000;
const OPS_TOKEN = 'ops-token_' + 'K'.repeat(40);
const ADMIN_TOK = 'adminTok'.padEnd(40, 'a');
const USER_TOK = 'userTok'.padEnd(40, 'u');
const KEY_RE = /^qk_live_[A-Za-z0-9_-]{43}$/;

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

function setup(env = {}) {
  const db = new DatabaseSync(':memory:');
  db.exec('PRAGMA foreign_keys = ON');
  db.exec(schema);
  const t = Date.now();
  const addUser = (id, { email = id + '@x.test', created = t } = {}) => {
    db.prepare('INSERT INTO users (id, quantmail_user_id, handle, email, display_name, settings, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
      .run(id, 'qm_' + id, 'handle_' + id, email, 'Name ' + id, '{}', created, created);
  };
  const addSession = (tok, id, created = t) => db.prepare('INSERT INTO sessions (token_hash, user_id, created_at, expires_at) VALUES (?, ?, ?, ?)')
    .run(sha(tok), id, created, t + DAY);
  const addKey = (id, userId, { created = t, revoked = null } = {}) => db.prepare("INSERT INTO api_keys (id, user_id, name, prefix, key_hash, created_at, revoked_at) VALUES (?, ?, 'k', 'qk_live_ab', ?, ?, ?)")
    .run(id, userId, sha('secret-' + id), created, revoked);
  return { DB: d1(db), db, addUser, addSession, addKey, ...env };
}

async function call(env, method, path, { headers = {}, body } = {}) {
  const init = { method, headers };
  if (body !== undefined) {
    init.headers = { 'content-type': 'application/json', ...headers };
    init.body = JSON.stringify(body);
  }
  return worker.fetch(new Request('https://ai.quantrinity.in' + path, init), env, { waitUntil() {} });
}

const auth = { authorization: 'Bearer ' + OPS_TOKEN };

test('/admin/users/:id/keys: auth 401 for missing/wrong token, non-admin session; admin session works', async () => {
  const env = setup({ QUANTY_OPS_TOKEN: OPS_TOKEN, ADMIN_EMAILS: 'admin@x.test' });
  env.addUser('u1', { email: 'admin@x.test' });
  env.addUser('u2', { email: 'user@x.test' });
  env.addSession(ADMIN_TOK, 'u1');
  env.addSession(USER_TOK, 'u2');

  for (const [method, path, body] of [
    ['GET', '/admin/users/u1/keys'],
    ['POST', '/admin/users/u1/keys', { name: 'x' }],
    ['DELETE', '/admin/users/u1/keys/k_abc'],
  ]) {
    for (const headers of [{}, { authorization: 'Bearer ' + 'x'.repeat(48) }, { cookie: '__Host-qs=' + USER_TOK }]) {
      const res = await call(env, method, path, { headers, body });
      assert.equal(res.status, 401, `${method} ${path}`);
      assert.deepEqual(await res.json(), { error: 'unauthorized' });
    }
  }

  const viaAdmin = await call(env, 'GET', '/admin/users/u1/keys', { headers: { cookie: '__Host-qs=' + ADMIN_TOK } });
  assert.equal(viaAdmin.status, 200);

  const noSecret = setup({ ADMIN_EMAILS: 'admin@x.test' });
  noSecret.addUser('u1', { email: 'admin@x.test' });
  noSecret.addSession(ADMIN_TOK, 'u1');
  const res = await call(noSecret, 'GET', '/admin/users/u1/keys', { headers: { cookie: '__Host-qs=' + ADMIN_TOK } });
  assert.equal(res.status, 200);
});

test('/admin/users/:id/keys: create returns raw key once, stores only hash, list shows prefix only', async () => {
  const env = setup({ QUANTY_OPS_TOKEN: OPS_TOKEN });
  env.addUser('u1');

  const created = await call(env, 'POST', '/admin/users/u1/keys', { headers: auth, body: { name: '  Laptop   key  ' } });
  assert.equal(created.status, 201, await created.clone().text());
  assert.equal(created.headers.get('cache-control'), 'no-store');
  const body = await created.json();
  assert.deepEqual(Object.keys(body).sort(), ['id', 'key', 'name', 'prefix']);
  assert.match(body.key, KEY_RE);
  assert.equal(body.name, 'Laptop key');
  assert.equal(body.prefix, body.key.slice(0, 12));
  assert.match(body.id, /^k_[a-f0-9]{24}$/);

  const row = env.db.prepare('SELECT key_hash FROM api_keys WHERE id = ?').get(body.id);
  assert.equal(row.key_hash, sha(body.key));
  assert.equal(row.key_hash.includes(body.key), false);

  const listed = await call(env, 'GET', '/admin/users/u1/keys', { headers: auth });
  assert.equal(listed.status, 200);
  assert.equal(listed.headers.get('cache-control'), 'no-store');
  const listText = await listed.text();
  assert.ok(!listText.includes(body.key), 'raw key must not appear in list');
  assert.ok(!listText.includes(sha(body.key)), 'hash must not appear in list');
  assert.ok(!listText.includes('key_hash'), 'key_hash field must not appear');
  const list = JSON.parse(listText);
  assert.deepEqual(Object.keys(list), ['keys']);
  assert.deepEqual(Object.keys(list.keys[0]).sort(), ['created_at', 'id', 'last_used_at', 'name', 'prefix', 'revoked']);
  assert.deepEqual(list.keys[0], {
    id: body.id,
    name: 'Laptop key',
    prefix: body.prefix,
    created_at: list.keys[0].created_at,
    last_used_at: null,
    revoked: false,
  });

  const def = await call(env, 'POST', '/admin/users/u1/keys', { headers: auth, body: {} });
  assert.equal(def.status, 201);
  assert.equal((await def.json()).name, 'admin-issued');
});

test('/admin/users/:id/keys: list is newest first and includes revoked flag', async () => {
  const env = setup({ QUANTY_OPS_TOKEN: OPS_TOKEN });
  env.addUser('u1');
  const base = Date.now() - 5000;
  env.addKey('k_old', 'u1', { created: base });
  env.addKey('k_mid', 'u1', { created: base + 1000, revoked: base + 2000 });
  env.addKey('k_new', 'u1', { created: base + 3000 });

  const res = await call(env, 'GET', '/admin/users/u1/keys', { headers: auth });
  assert.equal(res.status, 200);
  const { keys } = await res.json();
  assert.deepEqual(keys.map((k) => k.id), ['k_new', 'k_mid', 'k_old']);
  assert.deepEqual(keys.map((k) => k.revoked), [false, true, false]);
});

test('/admin/users/:id/keys: revoke sets revoked_at, removes from active, unknown key/user 404', async () => {
  const env = setup({ QUANTY_OPS_TOKEN: OPS_TOKEN });
  env.addUser('u1');
  const created = await call(env, 'POST', '/admin/users/u1/keys', { headers: auth, body: { name: 'temp' } });
  const key = await created.json();

  const revoked = await call(env, 'DELETE', `/admin/users/u1/keys/${key.id}`, { headers: auth });
  assert.equal(revoked.status, 200);
  assert.deepEqual(await revoked.json(), { ok: true });
  const row = env.db.prepare('SELECT revoked_at FROM api_keys WHERE id = ?').get(key.id);
  assert.ok(row.revoked_at > 0);

  const again = await call(env, 'DELETE', `/admin/users/u1/keys/${key.id}`, { headers: auth });
  assert.equal(again.status, 404);

  const listed = await call(env, 'GET', '/admin/users/u1/keys', { headers: auth });
  const { keys } = await listed.json();
  assert.equal(keys.length, 1);
  assert.equal(keys[0].revoked, true);

  for (const [method, path, body] of [
    ['GET', '/admin/users/u_missing/keys'],
    ['POST', '/admin/users/u_missing/keys', { name: 'x' }],
    ['DELETE', '/admin/users/u_missing/keys/k_nope'],
    ['DELETE', '/admin/users/u1/keys/k_nope'],
  ]) {
    const res = await call(env, method, path, { headers: auth, body });
    assert.equal(res.status, 404, `${method} ${path}`);
  }
});

test('/admin/users/:id/keys: validates name and keeps MAX_ACTIVE_KEYS cap', async () => {
  const env = setup({ QUANTY_OPS_TOKEN: OPS_TOKEN });
  env.addUser('u1');

  const tooLong = await call(env, 'POST', '/admin/users/u1/keys', { headers: auth, body: { name: 'x'.repeat(65) } });
  assert.equal(tooLong.status, 400);

  for (let i = 0; i < 10; i++) {
    const res = await call(env, 'POST', '/admin/users/u1/keys', { headers: auth, body: { name: 'k' + i } });
    assert.equal(res.status, 201, `key ${i}`);
  }
  const capped = await call(env, 'POST', '/admin/users/u1/keys', { headers: auth, body: { name: 'overflow' } });
  assert.equal(capped.status, 409);
  assert.equal((await capped.json()).error.code, 'KEY_LIMIT');

  const { keys } = await (await call(env, 'GET', '/admin/users/u1/keys', { headers: auth })).json();
  const one = await call(env, 'DELETE', `/admin/users/u1/keys/${keys[0].id}`, { headers: auth });
  assert.equal(one.status, 200);
  const after = await call(env, 'POST', '/admin/users/u1/keys', { headers: auth, body: { name: 'replacement' } });
  assert.equal(after.status, 201);
});
