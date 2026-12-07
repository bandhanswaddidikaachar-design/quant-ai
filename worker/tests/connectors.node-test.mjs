// node:test suite for the Connectors Hub storage layer (slice A): AES-GCM token encryption,
// per-user isolation, API routes, audit log and account-delete cleanup. Run: node --test worker/tests/
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { createHash, randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';

globalThis.__ASSETS = {};
globalThis.__BUILD = 'test';
await import('../public/md.js');
const { default: worker } = await import('../src/worker.js');
const C = await import('../src/connectors.js');

const schema = readFileSync(new URL('../schema.sql', import.meta.url), 'utf8');
const migration = readFileSync(new URL('../migrations/0006_connectors.sql', import.meta.url), 'utf8');
const sha = (s) => createHash('sha256').update(s).digest('hex');
const TOK = { uA: 'tokenA'.padEnd(40, 'a'), uB: 'tokenB'.padEnd(40, 'b') };
const KEK = randomBytes(32).toString('base64');
const QM_KEY = 'qm_live_' + 'Z'.repeat(32);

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
      try { const out = []; for (const s of stmts) out.push(await s.run()); db.exec('COMMIT'); return out; } catch (e) { db.exec('ROLLBACK'); throw e; }
    },
  };
}

function setup(extraEnv = {}) {
  const db = new DatabaseSync(':memory:');
  db.exec('PRAGMA foreign_keys = ON');
  db.exec(schema);
  db.exec(migration); // must be idempotent on top of schema.sql
  const t = Date.now() - 60_000;
  for (const id of ['uA', 'uB']) {
    db.prepare('INSERT INTO users (id, quantmail_user_id, handle, email, display_name, settings, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
      .run(id, 'qm_' + id, id.toLowerCase(), id + '@x.test', 'User ' + id, '{}', t, t);
    db.prepare('INSERT INTO sessions (token_hash, user_id, created_at, expires_at) VALUES (?, ?, ?, ?)').run(sha(TOK[id]), id, t, Date.now() + 86_400_000);
  }
  const env = { DB: d1(db), CONNECTOR_KEK: KEK, MEDIA: { async list() { return { objects: [], truncated: false }; }, async delete() {} }, ...extraEnv };
  const ctx = { waitUntil() {} };
  const call = (who, path, init = {}) => worker.fetch(new Request('https://ai.test' + path, {
    ...init,
    headers: { cookie: `__Host-qs=${TOK[who]}`, 'x-quanty': '1', 'content-type': 'application/json', ...(init.headers || {}) },
  }), env, ctx);
  return { db, env, call };
}

test('encrypt/decrypt round-trips and uses a fresh IV each time', async () => {
  const env = { CONNECTOR_KEK: KEK };
  const a = await C.encryptSecret(env, 'uA', 'quantmail', QM_KEY);
  const b = await C.encryptSecret(env, 'uA', 'quantmail', QM_KEY);
  assert.notEqual(a.iv, b.iv);
  assert.notEqual(a.ciphertext, b.ciphertext);
  assert.ok(!a.ciphertext.includes('qm_live_'));
  assert.equal(await C.decryptSecret(env, 'uA', 'quantmail', a), QM_KEY);
  assert.equal(await C.decryptSecret(env, 'uA', 'quantmail', b), QM_KEY);
});

test('ciphertext is bound to user, connector and KEK', async () => {
  const env = { CONNECTOR_KEK: KEK };
  const e = await C.encryptSecret(env, 'uA', 'quantmail', QM_KEY);
  assert.equal(await C.decryptSecret(env, 'uB', 'quantmail', e), null, 'other user');
  assert.equal(await C.decryptSecret(env, 'uA', 'quantgit', e), null, 'other connector');
  assert.equal(await C.decryptSecret({ CONNECTOR_KEK: randomBytes(32).toString('base64') }, 'uA', 'quantmail', e), null, 'other KEK');
  const bytes = Buffer.from(e.ciphertext, 'base64'); bytes[0] ^= 1;
  assert.equal(await C.decryptSecret(env, 'uA', 'quantmail', { ...e, ciphertext: bytes.toString('base64') }), null, 'tampered');
});

test('missing or malformed KEK fails closed with 503', async () => {
  for (const k of [undefined, '', 'short', randomBytes(16).toString('base64')]) {
    await assert.rejects(C.encryptSecret({ CONNECTOR_KEK: k }, 'uA', 'quantmail', QM_KEY), (e) => e.status === 503);
  }
  const { call } = setup({ CONNECTOR_KEK: undefined });
  const r = await call('uA', '/api/connectors/quantmail', { method: 'PUT', body: JSON.stringify({ key: QM_KEY }) });
  assert.equal(r.status, 503);
});

test('connect stores only ciphertext, list shows a hint, never the key', async () => {
  const { db, call } = setup();
  const r = await call('uA', '/api/connectors/quantmail', { method: 'PUT', body: JSON.stringify({ key: QM_KEY }) });
  assert.equal(r.status, 200);
  const body = await r.text();
  assert.ok(!body.includes(QM_KEY));
  const row = db.prepare('SELECT * FROM connector_tokens WHERE user_id = ?').get('uA');
  assert.ok(!JSON.stringify(row).includes(QM_KEY));
  assert.equal(row.iv.length, 16); // 12 bytes base64
  const list = await (await call('uA', '/api/connectors')).json();
  const qm = list.connectors.find((c) => c.id === 'quantmail');
  assert.equal(qm.connected, true);
  assert.ok(qm.hint.startsWith('qm_live_') && qm.hint.length < 20);
  assert.ok(!JSON.stringify(list).includes(QM_KEY));
});

test('per-user isolation: B sees nothing of A, a copied row does not decrypt for B', async () => {
  const { db, env, call } = setup();
  await call('uA', '/api/connectors/quantmail', { method: 'PUT', body: JSON.stringify({ key: QM_KEY }) });
  const listB = await (await call('uB', '/api/connectors')).json();
  assert.equal(listB.connectors.find((c) => c.id === 'quantmail').connected, false);
  assert.equal((await (await call('uB', '/api/connectors/audit')).json()).audit.length, 0);
  assert.equal(await C.loadConnectorToken(env, 'uB', 'quantmail'), null);
  db.prepare('INSERT INTO connector_tokens (user_id, connector, ciphertext, iv, key_version, hint, scope, status, created_at, updated_at) SELECT ?, connector, ciphertext, iv, key_version, hint, scope, status, created_at, updated_at FROM connector_tokens WHERE user_id = ?').run('uB', 'uA');
  assert.equal(await C.loadConnectorToken(env, 'uB', 'quantmail'), null);
  assert.equal(await C.loadConnectorToken(env, 'uA', 'quantmail'), QM_KEY);
});

test('rejects bad keys, unknown connectors and missing CSRF header', async () => {
  const { call } = setup();
  for (const key of ['', 'qk_live_' + 'A'.repeat(43), 'qm_live_short', 'qm_live_' + 'A'.repeat(30) + ' x']) {
    const r = await call('uA', '/api/connectors/quantmail', { method: 'PUT', body: JSON.stringify({ key }) });
    assert.equal(r.status, 400, key);
  }
  assert.equal((await call('uA', '/api/connectors/nope', { method: 'PUT', body: '{}' })).status, 404);
  assert.equal((await call('uA', '/api/connectors/quantmail', { method: 'PUT', body: JSON.stringify({ key: QM_KEY }), headers: { 'x-quanty': '' } })).status, 403);
  assert.equal((await worker.fetch(new Request('https://ai.test/api/connectors'), {}, {})).status, 401);
});

test('disconnect removes the token, cancels pending actions and is audited', async () => {
  const { db, call } = setup();
  await call('uA', '/api/connectors/quantmail', { method: 'PUT', body: JSON.stringify({ key: QM_KEY }) });
  db.prepare("INSERT INTO tool_actions (id, user_id, connector, tool, args, status, created_at, expires_at) VALUES ('ta_1', 'uA', 'quantmail', 'mail_send', '{}', 'pending', 1, 9e15)").run();
  const r = await call('uA', '/api/connectors/quantmail', { method: 'DELETE' });
  assert.deepEqual(await r.json(), { ok: true, removed: true });
  assert.equal(db.prepare('SELECT COUNT(*) n FROM connector_tokens').get().n, 0);
  assert.equal(db.prepare("SELECT status FROM tool_actions WHERE id = 'ta_1'").get().status, 'cancelled');
  const audit = (await (await call('uA', '/api/connectors/audit')).json()).audit;
  assert.deepEqual(audit.map((a) => a.action).sort(), ['connect', 'disconnect']);
  assert.ok(!JSON.stringify(audit).includes(QM_KEY));
});

test('account delete removes connector rows', async () => {
  const { db, call } = setup();
  await call('uA', '/api/connectors/quantmail', { method: 'PUT', body: JSON.stringify({ key: QM_KEY }) });
  await call('uB', '/api/connectors/quantmail', { method: 'PUT', body: JSON.stringify({ key: QM_KEY }) });
  const r = await call('uA', '/api/account', { method: 'DELETE', body: JSON.stringify({ confirm: 'uA@x.test' }) });
  assert.equal(r.status, 200);
  for (const t of ['connector_tokens', 'connector_audit']) {
    assert.equal(db.prepare(`SELECT COUNT(*) n FROM ${t} WHERE user_id = 'uA'`).get().n, 0, t);
    assert.ok(db.prepare(`SELECT COUNT(*) n FROM ${t} WHERE user_id = 'uB'`).get().n > 0, t);
  }
});
