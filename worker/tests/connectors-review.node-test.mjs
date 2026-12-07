// Independent security review tests for Connectors slice A (d0e372f): negative crypto cases,
// fail-closed KEK handling, IDOR on delete/audit, rate limit, CSRF, size limits, and log hygiene.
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
const TOK = { uA: 'reviewA'.padEnd(40, 'a'), uB: 'reviewB'.padEnd(40, 'b') };
const KEK = randomBytes(32).toString('base64');
const KEY_A = 'qm_live_' + 'A'.repeat(16) + 'secretAAAAtail';
const KEY_B = 'qm_live_' + 'B'.repeat(16) + 'secretBBBBtail';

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
  db.exec(migration);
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
    headers: { ...(who ? { cookie: `__Host-qs=${TOK[who]}` } : {}), 'x-quanty': '1', 'content-type': 'application/json', ...(init.headers || {}) },
  }), env, ctx);
  const put = (who, key, headers) => call(who, '/api/connectors/quantmail', { method: 'PUT', body: JSON.stringify({ key }), headers });
  return { db, env, call, put };
}

// Captures console output so a test can assert no key material is ever logged.
async function capture(fn) {
  const out = [];
  const saved = {};
  for (const m of ['log', 'info', 'warn', 'error', 'debug']) {
    saved[m] = console[m];
    console[m] = (...a) => out.push(a.map(String).join(' '));
  }
  try { await fn(); } finally { Object.assign(console, saved); }
  return out.join('\n');
}

const flip = (b64, i) => { const b = Buffer.from(b64, 'base64'); b[i] ^= 1; return b.toString('base64'); };

test('review: cross-user decrypt fails even with the same KEK and connector', async () => {
  const env = { CONNECTOR_KEK: KEK };
  const e = await C.encryptSecret(env, 'uA', 'quantmail', KEY_A);
  for (const other of ['uB', 'ua', 'uA ', 'uA|quantmail', 'user:uA']) {
    assert.equal(await C.decryptSecret(env, other, 'quantmail', e), null, other);
  }
});

test('review: swapped AAD (connector, version) fails', async () => {
  const env = { CONNECTOR_KEK: KEK };
  const e = await C.encryptSecret(env, 'uA', 'quantmail', KEY_A);
  assert.equal(await C.decryptSecret(env, 'uA', 'quantgit', e), null, 'other connector');
  assert.equal(await C.decryptSecret(env, 'uA', 'quantmail', { ...e, keyVersion: 2 }), null, 'version 2');
  assert.equal(await C.decryptSecret(env, 'uA', 'quantmail', { ciphertext: e.ciphertext, iv: e.iv, key_version: 0 }), null, 'version 0');
  // Rows swapped between two users in D1 do not decrypt for either.
  const { db, env: env2, put } = setup();
  await put('uA', KEY_A);
  await put('uB', KEY_B);
  const rows = Object.fromEntries(db.prepare('SELECT user_id, ciphertext, iv FROM connector_tokens').all().map((r) => [r.user_id, r]));
  const upd = db.prepare('UPDATE connector_tokens SET ciphertext = ?, iv = ? WHERE user_id = ?');
  upd.run(rows.uB.ciphertext, rows.uB.iv, 'uA');
  upd.run(rows.uA.ciphertext, rows.uA.iv, 'uB');
  assert.equal(await C.loadConnectorToken(env2, 'uA', 'quantmail'), null);
  assert.equal(await C.loadConnectorToken(env2, 'uB', 'quantmail'), null);
});

test('review: tampered ciphertext, tag, IV or malformed base64 gives null, not a throw', async () => {
  const env = { CONNECTOR_KEK: KEK };
  const e = await C.encryptSecret(env, 'uA', 'quantmail', KEY_A);
  const ctLen = Buffer.from(e.ciphertext, 'base64').length;
  const cases = {
    'first byte': { ...e, ciphertext: flip(e.ciphertext, 0) },
    'last tag byte': { ...e, ciphertext: flip(e.ciphertext, ctLen - 1) },
    'truncated tag': { ...e, ciphertext: Buffer.from(e.ciphertext, 'base64').subarray(0, ctLen - 1).toString('base64') },
    'tag only': { ...e, ciphertext: Buffer.from(e.ciphertext, 'base64').subarray(ctLen - 16).toString('base64') },
    'iv flipped': { ...e, iv: flip(e.iv, 0) },
    'iv short': { ...e, iv: Buffer.alloc(8).toString('base64') },
    'iv empty': { ...e, iv: '' },
    'ct empty': { ...e, ciphertext: '' },
    'ct not base64': { ...e, ciphertext: '!!!not*base64' },
    'iv not base64': { ...e, iv: '%%%' },
    'ct not string': { ...e, ciphertext: 123 },
  };
  for (const [name, row] of Object.entries(cases)) {
    assert.equal(await C.decryptSecret(env, 'uA', 'quantmail', row), null, name);
  }
  assert.equal(await C.decryptSecret(env, 'uA', 'quantmail', null), null, 'null row');
});

test('review: missing or bad KEK gives 503 with a generic body and no key in body or logs', async () => {
  for (const k of [undefined, null, '', '   ', 'not base64 !!', randomBytes(31).toString('base64'), randomBytes(33).toString('base64'), randomBytes(64).toString('base64'), 42]) {
    const { put, db } = setup({ CONNECTOR_KEK: k });
    let r;
    const logs = await capture(async () => { r = await put('uA', KEY_A); });
    assert.equal(r.status, 503, String(k));
    const body = await r.text();
    assert.match(body, /CONNECTORS_UNAVAILABLE/);
    assert.ok(!body.includes(KEY_A) && !body.includes('secretAAAA'), 'body leaks key');
    assert.ok(!/at .*connectors\.js/.test(body), 'body leaks a stack');
    assert.ok(!logs.includes('secretAAAA'), 'logs leak key');
    assert.equal(db.prepare('SELECT COUNT(*) n FROM connector_tokens').get().n, 0, 'nothing stored without a KEK');
  }
});

test('review: KEK removed after a successful use still fails closed (no stale cache)', async () => {
  const { env, put } = setup();
  assert.equal((await put('uA', KEY_A)).status, 200);
  assert.equal(await C.loadConnectorToken(env, 'uA', 'quantmail'), KEY_A);
  await assert.rejects(C.loadConnectorToken({ ...env, CONNECTOR_KEK: undefined }, 'uA', 'quantmail'), (e) => e.status === 503);
  await assert.rejects(C.loadConnectorToken({ ...env, CONNECTOR_KEK: 'short' }, 'uA', 'quantmail'), (e) => e.status === 503);
  // A different valid KEK authenticates nothing.
  assert.equal(await C.loadConnectorToken({ ...env, CONNECTOR_KEK: randomBytes(32).toString('base64') }, 'uA', 'quantmail'), null);
});

test('review: IDOR, user B delete does not touch user A token, pending actions or audit', async () => {
  const { db, put, call } = setup();
  await put('uA', KEY_A);
  db.prepare("INSERT INTO tool_actions (id, user_id, connector, tool, args, status, created_at, expires_at) VALUES ('ta_a', 'uA', 'quantmail', 'mail_send', '{}', 'pending', 1, 9e15)").run();
  const r = await call('uB', '/api/connectors/quantmail', { method: 'DELETE' });
  assert.equal(r.status, 200);
  assert.deepEqual(await r.json(), { ok: true, removed: false });
  assert.equal(db.prepare("SELECT COUNT(*) n FROM connector_tokens WHERE user_id = 'uA'").get().n, 1);
  assert.equal(db.prepare("SELECT status FROM tool_actions WHERE id = 'ta_a'").get().status, 'pending');
  assert.equal(db.prepare("SELECT COUNT(*) n FROM connector_audit WHERE user_id = 'uB'").get().n, 0, 'no audit row for a no-op delete');
  const auditA = (await (await call('uA', '/api/connectors/audit')).json()).audit;
  assert.deepEqual(auditA.map((a) => a.action), ['connect']);
  // B's audit never lists A's rows, whatever the limit.
  assert.equal((await (await call('uB', '/api/connectors/audit?limit=200')).json()).audit.length, 0);
});

test('review: connector routes require a session', async () => {
  const { call } = setup();
  for (const [method, path] of [['GET', '/api/connectors'], ['GET', '/api/connectors/audit'], ['PUT', '/api/connectors/quantmail'], ['DELETE', '/api/connectors/quantmail']]) {
    const r = await call(null, path, { method, body: method === 'PUT' ? JSON.stringify({ key: KEY_A }) : undefined });
    assert.equal(r.status, 401, `${method} ${path}`);
  }
  const bad = await worker.fetch(new Request('https://ai.test/api/connectors', { headers: { cookie: '__Host-qs=' + 'x'.repeat(40) } }), setup().env, { waitUntil() {} });
  assert.equal(bad.status, 401, 'unknown session token');
});

test('review: CSRF, cross-origin and missing header are refused for PUT and DELETE', async () => {
  const { db, put, call } = setup();
  assert.equal((await put('uA', KEY_A, { origin: 'https://evil.test' })).status, 403);
  assert.equal((await put('uA', KEY_A, { 'x-quanty': '0' })).status, 403);
  await put('uA', KEY_A);
  assert.equal((await call('uA', '/api/connectors/quantmail', { method: 'DELETE', headers: { 'x-quanty': '' } })).status, 403);
  assert.equal((await call('uA', '/api/connectors/quantmail', { method: 'DELETE', headers: { origin: 'https://evil.test' } })).status, 403);
  assert.equal(db.prepare("SELECT COUNT(*) n FROM connector_tokens WHERE user_id = 'uA'").get().n, 1);
  // Form-encoded bodies (simple CORS requests) are refused even with the header.
  assert.equal((await put('uA', KEY_A, { 'content-type': 'text/plain' })).status, 415);
});

test('review: connector allowlist ignores prototype names and unknown ids', async () => {
  const { call } = setup();
  for (const id of ['constructor', 'hasownproperty', 'tostring', 'audit', 'quantgit', 'a'.repeat(21)]) {
    const r = await call('uA', '/api/connectors/' + id, { method: 'PUT', body: JSON.stringify({ key: KEY_A }) });
    assert.equal(r.status, 404, id);
  }
  assert.equal(C.connectorInfo('constructor'), null);
  assert.equal(C.connectorInfo('__proto__'), null);
});

test('review: key format and size limits', async () => {
  const { put, call, db } = setup();
  for (const key of ['qm_live_' + 'A'.repeat(201), 'qm_live_' + 'A'.repeat(19), 'QM_LIVE_' + 'A'.repeat(30), 'qm_live_' + 'A'.repeat(15) + '\n' + 'A'.repeat(15), 'qm_live_' + 'A'.repeat(29) + '<', 'xqm_live_' + 'A'.repeat(30)]) {
    assert.equal((await put('uA', key)).status, 400, JSON.stringify(key).slice(0, 40));
  }
  assert.equal(db.prepare('SELECT COUNT(*) n FROM connector_tokens').get().n, 0);
  // Surrounding whitespace from a paste is trimmed before validation and storage (connectors.js:99-100).
  const { put: put2, env: env2 } = setup();
  assert.equal((await put2('uA', '  ' + KEY_A + '\n')).status, 200);
  assert.equal(await C.loadConnectorToken(env2, 'uA', 'quantmail'), KEY_A);
  for (const body of [JSON.stringify({ key: ['qm_live_' + 'A'.repeat(30)] }), JSON.stringify({ key: { toString: 1 } }), '[]', 'null']) {
    const r = await call('uA', '/api/connectors/quantmail', { method: 'PUT', body });
    assert.equal(r.status, 400, body);
  }
  const big = await call('uA', '/api/connectors/quantmail', { method: 'PUT', body: JSON.stringify({ key: 'qm_live_' + 'A'.repeat(2100) }) });
  assert.equal(big.status, 413);
  assert.equal(db.prepare('SELECT COUNT(*) n FROM connector_tokens').get().n, 0);
});

test('review: 30/day connect rate limit is per user and enforced', async () => {
  const { put } = setup();
  for (let i = 0; i < 30; i++) assert.equal((await put('uA', KEY_A)).status, 200, 'connect ' + (i + 1));
  const r = await put('uA', KEY_A);
  assert.equal(r.status, 429);
  assert.match(await r.text(), /DAILY_LIMIT/);
  assert.equal((await put('uB', KEY_B)).status, 200, 'other user is not limited');
});

test('L4: malformed keys are rejected before the daily connect counter is bumped', async () => {
  const { put, db } = setup();
  for (let i = 0; i < 40; i++) assert.equal((await put('uA', 'not-a-key-' + i)).status, 400, 'bad paste ' + (i + 1));
  const bumped = db.prepare("SELECT COALESCE(SUM(n), 0) n FROM counters WHERE k LIKE 'u:uA:%:conn'").get().n;
  assert.equal(bumped, 0, 'bad pastes must not count');
  for (let i = 0; i < 30; i++) assert.equal((await put('uA', KEY_A)).status, 200, 'connect ' + (i + 1));
  assert.equal((await put('uA', KEY_A)).status, 429);
  assert.equal((await put('uA', 'still-bad')).status, 400, 'a malformed key reports 400 even when limited');
});

test('review: GET responses expose only status, scope and a masked hint', async () => {
  const { put, call } = setup();
  const saved = await (await put('uA', KEY_A)).text();
  const list = await (await call('uA', '/api/connectors')).text();
  const audit = await (await call('uA', '/api/connectors/audit?limit=abc')).text();
  for (const [name, body] of [['PUT', saved], ['GET', list], ['audit', audit]]) {
    assert.ok(!body.includes(KEY_A), name + ' leaks key');
    assert.ok(!body.includes('secretAAAA'), name + ' leaks key middle');
    assert.ok(!/ciphertext|"iv"|key_version/.test(body), name + ' leaks storage fields');
  }
  const qm = JSON.parse(list).connectors.find((c) => c.id === 'quantmail');
  assert.equal(qm.hint, 'qm_live_…tail');
  assert.equal(JSON.parse(audit).audit.length, 1, 'non-numeric limit is clamped, not an error');
});

test('review: no key material is logged across connect, list, load and disconnect', async () => {
  const { env, put, call } = setup();
  const logs = await capture(async () => {
    await put('uA', KEY_A);
    await call('uA', '/api/connectors');
    await C.loadConnectorToken(env, 'uA', 'quantmail');
    await call('uA', '/api/connectors/quantmail', { method: 'DELETE' });
  });
  assert.ok(!logs.includes('secretAAAA'), 'logs leak key');
});

test('review: account delete also removes tool_actions and the connect counter', async () => {
  const { db, put, call } = setup();
  await put('uA', KEY_A);
  await put('uB', KEY_B);
  for (const u of ['uA', 'uB']) {
    db.prepare("INSERT INTO tool_actions (id, user_id, connector, tool, args, status, created_at, expires_at) VALUES (?, ?, 'quantmail', 'mail_send', '{}', 'pending', 1, 9e15)").run('ta_' + u, u);
  }
  const r = await call('uA', '/api/account', { method: 'DELETE', body: JSON.stringify({ confirm: 'uA@x.test' }) });
  assert.equal(r.status, 200);
  for (const t of ['connector_tokens', 'connector_audit', 'tool_actions']) {
    assert.equal(db.prepare(`SELECT COUNT(*) n FROM ${t} WHERE user_id = 'uA'`).get().n, 0, t + ' uA');
    assert.equal(db.prepare(`SELECT COUNT(*) n FROM ${t} WHERE user_id = 'uB'`).get().n, 1, t + ' uB');
  }
  assert.equal(db.prepare("SELECT COUNT(*) n FROM counters WHERE k LIKE 'u:uA:%'").get().n, 0);
});

test('review: migration has no plaintext token column and is user-scoped', () => {
  const cols = (t) => { const db = new DatabaseSync(':memory:'); db.exec(schema); db.exec(migration); return db.prepare(`PRAGMA table_info(${t})`).all().map((c) => c.name); };
  const tokenCols = cols('connector_tokens');
  for (const bad of ['token', 'secret', 'plaintext', 'api_key', 'key', 'value']) assert.ok(!tokenCols.includes(bad), bad);
  for (const t of ['connector_tokens', 'tool_actions', 'connector_audit']) assert.ok(cols(t).includes('user_id'), t);
});
