// node:test suite for the Wave 48A shared-key quota blackout fix:
// signed per-actor attribution for the Bifrost gateway, fallback_eligible 429
// metadata, service gateway ceiling override, and /healthz.
// Run: node --test worker/tests/actor-quota.node-test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { createHash, createHmac } from 'node:crypto';
import { readFileSync } from 'node:fs';

globalThis.__ASSETS = {};
globalThis.__BUILD = 'test-actor-quota';
const { default: worker } = await import('../src/worker.js');

const BASE = 'https://ai.quantrinity.in';
const sha = (s) => createHash('sha256').update(s).digest('hex');
const today = () => new Date().toISOString().slice(0, 10);
const ACTOR_SECRET = 'actor-hmac-secret-for-tests';

function makeD1() {
  const db = new DatabaseSync(':memory:');
  db.exec('PRAGMA foreign_keys = ON');
  db.exec(readFileSync(new URL('../schema.sql', import.meta.url), 'utf8'));
  db.exec(readFileSync(new URL('../migrations/0001_api_keys.sql', import.meta.url), 'utf8'));
  class Stmt {
    constructor(sql, args = []) { this.sql = sql; this.args = args; }
    bind(...a) { return new Stmt(this.sql, a); }
    async first() { const r = db.prepare(this.sql).get(...this.args); return r === undefined ? null : { ...r }; }
    async all() { return { success: true, results: db.prepare(this.sql).all(...this.args).map((r) => ({ ...r })) }; }
    async run() { const r = db.prepare(this.sql).run(...this.args); return { success: true, meta: { changes: Number(r.changes) } }; }
  }
  return {
    db,
    prepare: (sql) => new Stmt(sql),
    async batch(stmts) {
      db.exec('BEGIN');
      try { const out = []; for (const s of stmts) out.push(await s.run()); db.exec('COMMIT'); return out; } catch (e) { db.exec('ROLLBACK'); throw e; }
    },
  };
}

function makeAI() {
  const ai = {
    calls: [],
    async run(id, params) {
      ai.calls.push({ id, params });
      return { choices: [{ index: 0, message: { role: 'assistant', content: 'ok' }, finish_reason: 'stop' }], usage: { prompt_tokens: 4, completion_tokens: 2, total_tokens: 6 } };
    },
  };
  return ai;
}

function setup() {
  const DB = makeD1();
  const AI = makeAI();
  const env = { DB, AI, MEDIA: {} };
  const pending = [];
  const ctx = { waitUntil: (p) => pending.push(Promise.resolve(p).catch(() => {})), passThroughOnException() {} };
  const settle = async () => { while (pending.length) await Promise.all(pending.splice(0)); };
  const fetchW = (path, init = {}) => worker.fetch(new Request(BASE + path, init), env, ctx);

  function addUser(id) {
    const t = Date.now();
    DB.db.prepare("INSERT INTO users (id, quantmail_user_id, handle, email, display_name, settings, created_at, updated_at) VALUES (?, ?, ?, ?, ?, '{}', ?, ?)")
      .run(id, 'qm_' + id, id, id + '@quantmail.in', id, t, t);
    const token = 'tok_' + id + '_'.repeat(30);
    DB.db.prepare('INSERT INTO sessions (token_hash, user_id, created_at, expires_at) VALUES (?, ?, ?, ?)').run(sha(token), id, t, t + 86400000);
    return { id, cookie: `__Host-qs=${token}` };
  }
  async function newKey(user) {
    const res = await fetchW('/api/keys', {
      method: 'POST',
      headers: { cookie: user.cookie, 'x-quanty': '1', 'content-type': 'application/json' },
      body: JSON.stringify({ name: 'k' }),
    });
    assert.equal(res.status, 201);
    return (await res.json()).key;
  }
  function v1(key, path, { body, headers = {}, method = body === undefined ? 'GET' : 'POST' } = {}) {
    const h = { ...headers };
    if (key) h.authorization = 'Bearer ' + key;
    if (body !== undefined) h['content-type'] = 'application/json';
    return fetchW(path, { method, headers: h, body: body === undefined ? undefined : JSON.stringify(body) });
  }
  const chat = (key, headers = {}) => v1(key, '/v1/chat/completions', {
    headers,
    body: { model: 'quanty-mantle', messages: [{ role: 'user', content: 'Hi' }] },
  });
  const counter = (k) => { const r = DB.db.prepare('SELECT n FROM counters WHERE k = ?').get(k); return r ? r.n : 0; };
  const setCounter = (k, n) => DB.db.prepare('INSERT INTO counters (k, n, expires_at) VALUES (?, ?, ?) ON CONFLICT(k) DO UPDATE SET n = excluded.n').run(k, n, Date.now() + 3600000);
  return { env, DB, AI, settle, fetchW, v1, chat, addUser, newKey, counter, setCounter };
}

function actorHeaders(sub, secret, ts = String(Math.floor(Date.now() / 1000))) {
  const sig = createHmac('sha256', secret).update(`${sub}|${ts}`).digest('hex');
  return { 'x-quant-actor-sub': sub, 'x-quant-actor-ts': ts, 'x-quant-actor-sig': sig };
}

async function gatewaySetup() {
  const t = setup();
  t.env.QUANT_ACTOR_HMAC_SECRET = ACTOR_SECRET;
  t.gateway = t.addUser('quanty-app-key');
  t.key = await t.newKey(t.gateway);
  return t;
}

test('/healthz returns 200 {ok:true, service:quanty-ai} while /health is preserved', async () => {
  const t = setup();
  const res = await t.fetchW('/healthz');
  assert.equal(res.status, 200);
  assert.deepEqual(await res.json(), { ok: true, service: 'quanty-ai' });
  const legacy = await t.fetchW('/health');
  assert.equal(legacy.status, 200);
  assert.equal((await legacy.json()).service, 'quanti-ai');
});

test('shared gateway key ignores unsigned/spoofed actor headers and buckets under the gateway user', async () => {
  const t = await gatewaySetup();
  const day = today();

  for (const spoof of [
    { 'x-quant-actor-sub': 'alice' },
    { 'x-quant-actor-sub': 'alice', 'x-quant-actor-ts': String(Math.floor(Date.now() / 1000)), 'x-quant-actor-sig': '0'.repeat(64) },
  ]) {
    const res = await t.chat(t.key, spoof);
    assert.equal(res.status, 200, JSON.stringify(spoof));
    await res.text();
    await t.settle();
  }

  assert.equal(t.counter(`u:quanty-app-key:${day}:msgs`), 2);
  assert.ok(t.counter(`u:quanty-app-key:${day}:neurons`) > 0);
  assert.equal(t.counter(`u:actor:alice:${day}:msgs`), 0, 'spoofed actor bucket must stay empty');
  assert.ok(t.counter(`svc:${day}:neurons`) > 0, 'service ceiling counter tracks gateway traffic');
});

test('shared gateway key is not blacked out at the old 30k user cap (service ceiling applies)', async () => {
  const t = await gatewaySetup();
  const day = today();
  t.setCounter(`u:quanty-app-key:${day}:neurons`, 30000);
  const res = await t.chat(t.key, { 'x-quant-actor-sub': 'alice' });
  assert.equal(res.status, 200);
  await res.text();
  await t.settle();
  assert.ok(t.counter(`u:quanty-app-key:${day}:neurons`) > 30000);
});

test('valid signed actor gets its own per-sub bucket; actor A limit does not block actor B', async () => {
  const t = await gatewaySetup();
  const day = today();

  const first = await t.chat(t.key, actorHeaders('actor-a', ACTOR_SECRET));
  assert.equal(first.status, 200);
  await first.text();
  await t.settle();
  assert.equal(t.counter(`u:actor:actor-a:${day}:msgs`), 1);
  assert.ok(t.counter(`u:actor:actor-a:${day}:neurons`) > 0);
  assert.ok(t.counter(`svc:${day}:neurons`) > 0);
  assert.equal(t.counter(`u:quanty-app-key:${day}:msgs`), 0, 'attributed traffic does not consume the gateway user bucket');

  t.setCounter(`u:actor:actor-a:${day}:neurons`, 30000);
  const limited = await t.chat(t.key, actorHeaders('actor-a', ACTOR_SECRET));
  assert.equal(limited.status, 429);
  const body = await limited.json();
  assert.equal(body.error.code, 'daily_limit_exceeded');
  assert.equal(body.error.metadata.fallback_eligible, true);
  assert.equal(body.fallback_eligible, true);
  assert.equal(limited.headers.get('x-quant-fallback-eligible'), 'true');

  const other = await t.chat(t.key, actorHeaders('actor-b', ACTOR_SECRET));
  assert.equal(other.status, 200, 'actor B is unaffected by actor A hitting its limit');
  await other.text();
  await t.settle();
  assert.equal(t.counter(`u:actor:actor-b:${day}:msgs`), 1);
  assert.ok(t.counter(`u:actor:actor-b:${day}:neurons`) > 0);
});

test('premium 429 includes fallback_eligible metadata and per-actor premium fairness', async () => {
  const t = await gatewaySetup();
  const day = today();
  t.setCounter(`u:actor:actor-p:${day}:premium`, 25);
  const res = await t.v1(t.key, '/v1/chat/completions', {
    headers: actorHeaders('actor-p', ACTOR_SECRET),
    body: { model: 'quanty-core', messages: [{ role: 'user', content: 'Hi' }] },
  });
  assert.equal(res.status, 429);
  const body = await res.json();
  assert.equal(body.error.code, 'premium_limit_exceeded');
  assert.equal(body.error.metadata.fallback_eligible, true);
  assert.equal(body.fallback_eligible, true);
});

test('missing actor secret, old timestamps and non-gateway keys are never trusted', async () => {
  const t = await gatewaySetup();
  const day = today();

  // Old timestamp outside the +/-300s window: ignored.
  const oldTs = String(Math.floor(Date.now() / 1000) - 400);
  let res = await t.chat(t.key, actorHeaders('actor-old', ACTOR_SECRET, oldTs));
  assert.equal(res.status, 200);
  await res.text();
  await t.settle();
  assert.equal(t.counter(`u:actor:actor-old:${day}:msgs`), 0);
  assert.equal(t.counter(`u:quanty-app-key:${day}:msgs`), 1);

  // Secret env missing: signed header is ignored.
  delete t.env.QUANT_ACTOR_HMAC_SECRET;
  res = await t.chat(t.key, actorHeaders('actor-nosecret', ACTOR_SECRET));
  assert.equal(res.status, 200);
  await res.text();
  await t.settle();
  assert.equal(t.counter(`u:actor:actor-nosecret:${day}:msgs`), 0);
  assert.equal(t.counter(`u:quanty-app-key:${day}:msgs`), 2);

  // A normal user API key cannot attribute actors even with a valid signature.
  t.env.QUANT_ACTOR_HMAC_SECRET = ACTOR_SECRET;
  const alice = t.addUser('alice-user');
  const aliceKey = await t.newKey(alice);
  res = await t.chat(aliceKey, actorHeaders('actor-spoof', ACTOR_SECRET));
  assert.equal(res.status, 200);
  await res.text();
  await t.settle();
  assert.equal(t.counter(`u:actor:actor-spoof:${day}:msgs`), 0);
  assert.equal(t.counter(`u:alice-user:${day}:msgs`), 1);
});

test('env service key authenticates gateway traffic and supports signed actors', async () => {
  const t = setup();
  const day = today();
  const SVC_KEY = 'qk_svc_' + 'S'.repeat(40);
  t.env.QUANT_GATEWAY_SERVICE_KEY = SVC_KEY;
  t.env.BIFROST_ACTOR_SECRET = ACTOR_SECRET;

  const models = await t.v1(SVC_KEY, '/v1/models');
  assert.equal(models.status, 200);

  const res = await t.chat(SVC_KEY, actorHeaders('svc-actor', ACTOR_SECRET));
  assert.equal(res.status, 200);
  await res.text();
  await t.settle();
  assert.equal(t.counter(`u:actor:svc-actor:${day}:msgs`), 1);
  assert.ok(t.counter(`u:actor:svc-actor:${day}:neurons`) > 0);
  assert.ok(t.counter(`svc:${day}:neurons`) > 0);
  assert.equal(t.counter(`u:quanty-app-key:${day}:msgs`), 0);
});

test('SERVICE_GATEWAY_NEURONS_DAY env override raises/lowers the gateway ceiling', async () => {
  const t = await gatewaySetup();
  const day = today();

  t.env.SERVICE_GATEWAY_NEURONS_DAY = '100';
  t.setCounter(`svc:${day}:neurons`, 100);
  let res = await t.chat(t.key, actorHeaders('actor-ceiling', ACTOR_SECRET));
  assert.equal(res.status, 429);
  let body = await res.json();
  assert.equal(body.error.code, 'service_limit_exceeded');
  assert.equal(body.error.metadata.fallback_eligible, true);

  t.env.SERVICE_GATEWAY_NEURONS_DAY = '200';
  res = await t.chat(t.key, actorHeaders('actor-ceiling', ACTOR_SECRET));
  assert.equal(res.status, 200);
  await res.text();
  await t.settle();
  assert.ok(t.counter(`svc:${day}:neurons`) > 100);
});
