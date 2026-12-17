// node:test suite for GET /admin/users (service-token or admin-session auth). Run: node --test worker/tests/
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
const OPS_TOKEN = 'ops-token_' + 'S'.repeat(40);
const ADMIN_TOK = 'adminTok'.padEnd(40, 'a');
const USER_TOK = 'userTok'.padEnd(40, 'u');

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
      .run(id, 'qm_' + id, 'handle_' + id, email, 'Name ' + id, '{"secret":"never-return"}', created, created);
  };
  const addSession = (tok, id, created = t) => db.prepare('INSERT INTO sessions (token_hash, user_id, created_at, expires_at) VALUES (?, ?, ?, ?)')
    .run(sha(tok), id, created, t + DAY);
  const addKey = (id, userId, revoked = null) => db.prepare("INSERT INTO api_keys (id, user_id, name, prefix, key_hash, created_at, revoked_at) VALUES (?, ?, 'k', 'qk_live_ab', ?, ?, ?)")
    .run(id, userId, sha('secret-' + id), t, revoked);
  return { DB: d1(db), db, addUser, addSession, addKey, ...env };
}

async function call(env, path, headers = {}) {
  return worker.fetch(new Request('https://ai.quantrinity.in' + path, { method: 'GET', headers }), env, { waitUntil() {} });
}

test('/admin/users: missing auth, wrong token and unset secret are 401', async () => {
  const env = setup({ QUANTY_OPS_TOKEN: OPS_TOKEN, ADMIN_EMAILS: 'admin@x.test' });
  env.addUser('u1', { email: 'admin@x.test' });
  env.addUser('u2', { email: 'user@x.test' });

  for (const [label, headers] of [
    ['no auth', {}],
    ['wrong bearer', { authorization: 'Bearer ' + 'x'.repeat(48) }],
    ['different length token', { authorization: 'Bearer short' }],
    ['bare token', { authorization: OPS_TOKEN }],
    ['basic scheme', { authorization: 'Basic ' + OPS_TOKEN }],
    ['empty bearer', { authorization: 'Bearer ' }],
  ]) {
    const res = await call(env, '/admin/users?limit=50', headers);
    assert.equal(res.status, 401, label);
    assert.deepEqual(await res.json(), { error: 'unauthorized' }, label);
  }

  // Service token env unset/empty: a Bearer header matches nothing.
  for (const extra of [{}, { QUANTY_OPS_TOKEN: '' }]) {
    const e2 = setup(extra);
    e2.addUser('u1');
    const res = await call(e2, '/admin/users', { authorization: 'Bearer ' + OPS_TOKEN });
    assert.equal(res.status, 401, JSON.stringify(extra));
  }

  // Signed-in non-admin session is still rejected.
  const nonAdmin = await call(env, '/admin/users', { cookie: '__Host-qs=' + USER_TOK });
  assert.equal(nonAdmin.status, 401);
});

test('/admin/users: valid service Bearer returns users with counts and no secrets', async () => {
  const env = setup({ QUANTY_OPS_TOKEN: OPS_TOKEN });
  const t = Date.now();
  env.addUser('u_old', { email: 'old@x.test', created: t - 3 * DAY });
  env.addUser('u_new', { email: 'new@x.test', created: t - 1000 });
  env.addKey('k1', 'u_new');
  env.addKey('k2', 'u_new');
  env.addKey('k3', 'u_new', t); // revoked, must not count
  env.addKey('k4', 'u_old');

  const res = await call(env, '/admin/users?limit=50', { authorization: 'Bearer ' + OPS_TOKEN });
  assert.equal(res.status, 200);
  assert.equal(res.headers.get('cache-control'), 'no-store');
  const body = await res.json();
  assert.deepEqual(Object.keys(body), ['users']);
  assert.equal(body.users.length, 2);
  assert.equal(body.users[0].id, 'u_new');
  assert.equal(body.users[1].id, 'u_old');
  assert.deepEqual(Object.keys(body.users[0]).sort(), ['api_keys', 'created_at', 'display_name', 'email', 'handle', 'id']);
  assert.deepEqual(body.users[0], {
    id: 'u_new', handle: 'handle_u_new', email: 'new@x.test', display_name: 'Name u_new',
    created_at: t - 1000, api_keys: 2,
  });
  assert.equal(body.users[1].api_keys, 1);
  const raw = JSON.stringify(body);
  assert.ok(!raw.includes('never-return'), 'settings must not leak');
  assert.ok(!raw.includes('key_hash') && !raw.includes(sha('secret-k1')), 'key hashes must not leak');
});

test('/admin/users: admin session works without service token; non-admin session does not', async () => {
  const env = setup({ QUANTY_OPS_TOKEN: OPS_TOKEN, ADMIN_EMAILS: 'admin@x.test' });
  env.addUser('uA', { email: 'Admin@X.test' });
  env.addUser('uB', { email: 'b@x.test' });
  env.addSession(ADMIN_TOK, 'uA');
  env.addSession(USER_TOK, 'uB');

  const admin = await call(env, '/admin/users', { cookie: '__Host-qs=' + ADMIN_TOK });
  assert.equal(admin.status, 200);
  assert.equal((await admin.json()).users.length, 2);

  const nonAdmin = await call(env, '/admin/users', { cookie: '__Host-qs=' + USER_TOK });
  assert.equal(nonAdmin.status, 401);

  // Admin session works even when the service-token secret is not configured.
  const noSecret = setup({ ADMIN_EMAILS: 'admin@x.test' });
  noSecret.addUser('uA', { email: 'admin@x.test' });
  noSecret.addSession(ADMIN_TOK, 'uA');
  const res = await call(noSecret, '/admin/users', { cookie: '__Host-qs=' + ADMIN_TOK });
  assert.equal(res.status, 200);
});

test('/admin/users: limit defaults to 50, clamps to 200, invalid values default to 50', async () => {
  const env = setup({ QUANTY_OPS_TOKEN: OPS_TOKEN });
  env.db.exec('BEGIN');
  const t = Date.now();
  for (let i = 0; i < 205; i++) env.addUser('u' + String(i).padStart(3, '0'), { created: t + i });
  env.db.exec('COMMIT');
  const auth = { authorization: 'Bearer ' + OPS_TOKEN };

  const def = await call(env, '/admin/users', auth);
  assert.equal(def.status, 200);
  assert.equal((await def.json()).users.length, 50);

  for (const q of ['limit=0', 'limit=abc', 'limit=-5', 'limit=1.5x']) {
    const res = await call(env, '/admin/users?' + q, auth);
    assert.equal(res.status, 200, q);
    assert.equal((await res.json()).users.length, 50, q);
  }

  const two = await call(env, '/admin/users?limit=2', auth);
  assert.equal(two.status, 200);
  const twoBody = await two.json();
  assert.equal(twoBody.users.length, 2);
  assert.equal(twoBody.users[0].id, 'u204', 'ordered by created_at DESC');

  const big = await call(env, '/admin/users?limit=500', auth);
  assert.equal(big.status, 200);
  const bigBody = await big.json();
  assert.ok(bigBody.users.length <= 200);
  assert.equal(bigBody.users.length, 200);

  const max = await call(env, '/admin/users?limit=200', auth);
  assert.equal((await max.json()).users.length, 200);
});
