// Tests for the developer API: /api/keys (session) and /v1 (Bearer API key).
// Run: node --test worker/tests/
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';

globalThis.__ASSETS = {};
globalThis.__BUILD = 'test';
const { default: worker } = await import('../src/worker.js');

const BASE = 'https://ai.quantrinity.in';
const KEY_RE = /^qk_live_[A-Za-z0-9_-]{43}$/;
const sha = (s) => createHash('sha256').update(s).digest('hex');
const today = () => new Date().toISOString().slice(0, 10);
const PNG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';

// D1 stand-in backed by node:sqlite.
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
      try {
        const out = [];
        for (const s of stmts) out.push(await s.run());
        db.exec('COMMIT');
        return out;
      } catch (e) { db.exec('ROLLBACK'); throw e; }
    },
  };
}

// Workers AI stand-in. Records calls; emits OpenAI-style SSE or a plain object.
function makeAI() {
  const ai = {
    calls: [], fail: new Set(), mode: 'stream', text: ['Hello', ' world'], reasoning: [], finish: 'stop',
    usage: { prompt_tokens: 7, completion_tokens: 3, total_tokens: 10 }, breakAfter: null,
    async run(id, params) {
      ai.calls.push({ id, params });
      if (ai.fail.has(id)) throw new Error('model down');
      if (ai.mode === 'object') return { response: ai.text.join(''), usage: ai.usage };
      const events = [
        ...ai.reasoning.map((r) => ({ choices: [{ index: 0, delta: { reasoning_content: r } }] })),
        ...ai.text.map((t) => ({ choices: [{ index: 0, delta: { content: t } }] })),
        { choices: [{ index: 0, delta: {}, finish_reason: ai.finish }], usage: ai.usage },
      ];
      const lines = events.map((e) => `data: ${JSON.stringify(e)}\n\n`).concat(['data: [DONE]\n\n']);
      const breakAfter = ai.breakAfter;
      let i = 0;
      return new ReadableStream({
        pull(c) {
          if (breakAfter != null && i === breakAfter) { c.error(new Error('boom')); return; }
          if (i >= lines.length) { c.close(); return; }
          c.enqueue(new TextEncoder().encode(lines[i++]));
        },
      });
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
  // Session-authenticated call to /api/* (same headers as the web app).
  function api(user, path, { method = 'GET', body, csrf = true } = {}) {
    const headers = {};
    if (user) headers.cookie = user.cookie;
    if (method !== 'GET' && csrf) headers['x-quanty'] = '1';
    if (body !== undefined) headers['content-type'] = 'application/json';
    return fetchW(path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
  }
  // Bearer-authenticated call to /v1/*.
  function v1(key, path, { body, method = body === undefined ? 'GET' : 'POST', headers = {} } = {}) {
    const h = { ...headers };
    if (key) h.authorization = 'Bearer ' + key;
    if (body !== undefined) h['content-type'] = 'application/json';
    return fetchW(path, { method, headers: h, body: body === undefined ? undefined : typeof body === 'string' ? body : JSON.stringify(body) });
  }
  async function newKey(user, name = 'test') {
    const res = await api(user, '/api/keys', { method: 'POST', body: { name } });
    assert.equal(res.status, 201);
    return res.json();
  }
  const counter = (k) => { const r = DB.db.prepare('SELECT n FROM counters WHERE k = ?').get(k); return r ? r.n : 0; };
  const setCounter = (k, n) => DB.db.prepare('INSERT INTO counters (k, n, expires_at) VALUES (?, ?, ?) ON CONFLICT(k) DO UPDATE SET n = excluded.n').run(k, n, Date.now() + 3600000);
  const rows = (table) => DB.db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get().n;
  return { env, DB, AI, settle, fetchW, addUser, api, v1, newKey, counter, setCounter, rows };
}

function sse(text) {
  return text.split('\n\n').filter(Boolean).map((s) => {
    assert.ok(s.startsWith('data: '), 'SSE frame starts with data: ' + s);
    const p = s.slice(6);
    return p === '[DONE]' ? '[DONE]' : JSON.parse(p);
  });
}
const chatBody = (extra = {}) => ({ model: 'quanty-fast', messages: [{ role: 'user', content: 'Hi' }], ...extra });

// ---------- /api/keys ----------
test('create, list and revoke API keys', async () => {
  const t = setup();
  const alice = t.addUser('alice');
  const created = await t.newKey(alice, '  My   script  ');
  assert.match(created.key, KEY_RE);
  assert.equal(created.apiKey.name, 'My script');
  assert.equal(created.apiKey.prefix, created.key.slice(0, 12));
  assert.match(created.apiKey.id, /^k_[a-f0-9]{24}$/);

  const stored = t.DB.db.prepare('SELECT * FROM api_keys').all();
  assert.equal(stored.length, 1);
  assert.equal(stored[0].key_hash, sha(created.key));
  assert.ok(!JSON.stringify(stored).includes(created.key), 'plaintext key is not stored');

  const list = await (await t.api(alice, '/api/keys')).json();
  assert.equal(list.keys.length, 1);
  assert.deepEqual(Object.keys(list.keys[0]).sort(), ['createdAt', 'id', 'lastUsedAt', 'name', 'prefix']);
  assert.ok(!JSON.stringify(list).includes(created.key));

  const del = await t.api(alice, '/api/keys/' + created.apiKey.id, { method: 'DELETE' });
  assert.equal(del.status, 200);
  assert.equal((await (await t.api(alice, '/api/keys')).json()).keys.length, 0);
  assert.equal((await t.api(alice, '/api/keys/' + created.apiKey.id, { method: 'DELETE' })).status, 404);
  assert.equal((await t.v1(created.key, '/v1/models')).status, 401, 'revoked key is rejected');
});

test('default key name and empty body', async () => {
  const t = setup();
  const alice = t.addUser('alice');
  const res = await t.api(alice, '/api/keys', { method: 'POST', body: {} });
  assert.equal(res.status, 201);
  assert.equal((await res.json()).apiKey.name, 'API key');
});

test('key routes need a session and the CSRF header', async () => {
  const t = setup();
  const alice = t.addUser('alice');
  assert.equal((await t.api(null, '/api/keys')).status, 401);
  assert.equal((await t.api(alice, '/api/keys', { method: 'POST', body: {}, csrf: false })).status, 403);
  const { key } = await t.newKey(alice);
  const bearerOnly = await t.fetchW('/api/keys', { headers: { authorization: 'Bearer ' + key } });
  assert.equal(bearerOnly.status, 401, 'API keys do not authenticate /api routes');
});

test('at most 10 active keys; revoking frees a slot', async () => {
  const t = setup();
  const alice = t.addUser('alice');
  const ids = [];
  for (let i = 0; i < 10; i++) ids.push((await t.newKey(alice, 'k' + i)).apiKey.id);
  const over = await t.api(alice, '/api/keys', { method: 'POST', body: { name: 'eleven' } });
  assert.equal(over.status, 409);
  assert.equal((await over.json()).error.code, 'KEY_LIMIT');
  await t.api(alice, '/api/keys/' + ids[0], { method: 'DELETE' });
  await t.newKey(alice, 'again');
});

test('users cannot see or revoke each other\'s keys', async () => {
  const t = setup();
  const alice = t.addUser('alice');
  const bob = t.addUser('bob');
  const a = await t.newKey(alice);
  assert.equal((await (await t.api(bob, '/api/keys')).json()).keys.length, 0);
  assert.equal((await t.api(bob, '/api/keys/' + a.apiKey.id, { method: 'DELETE' })).status, 404);
  assert.equal((await t.v1(a.key, '/v1/models')).status, 200, 'key still works');
});

// ---------- /v1 auth, CORS, models ----------
test('/v1 rejects missing, malformed, unknown and cookie-only auth', async () => {
  const t = setup();
  const alice = t.addUser('alice');
  for (const res of [
    await t.v1(null, '/v1/models'),
    await t.v1('sk-not-ours', '/v1/models'),
    await t.v1('qk_live_' + 'A'.repeat(43), '/v1/models'),
    await t.fetchW('/v1/models', { headers: { cookie: alice.cookie } }),
  ]) {
    assert.equal(res.status, 401);
    assert.equal(res.headers.get('access-control-allow-origin'), '*');
    const body = await res.json();
    assert.equal(body.error.type, 'invalid_request_error');
    assert.equal(body.error.code, 'invalid_api_key');
    assert.ok('param' in body.error);
  }
});

test('OPTIONS preflight needs no auth', async () => {
  const t = setup();
  const res = await t.fetchW('/v1/chat/completions', { method: 'OPTIONS', headers: { origin: 'https://example.com', 'access-control-request-headers': 'authorization, content-type, x-stainless-os' } });
  assert.equal(res.status, 204);
  assert.equal(res.headers.get('access-control-allow-origin'), '*');
  assert.match(res.headers.get('access-control-allow-methods'), /POST/);
  assert.match(res.headers.get('access-control-allow-headers'), /x-stainless-os/);
  assert.equal(res.headers.get('access-control-allow-credentials'), null);
});

test('GET /v1/models and /v1/models/:id', async () => {
  const t = setup();
  const { key } = await t.newKey(t.addUser('alice'));
  const res = await t.v1(key, '/v1/models');
  assert.equal(res.status, 200);
  assert.ok(res.headers.get('x-request-id'));
  const list = await res.json();
  assert.equal(list.object, 'list');
  assert.deepEqual(list.data.map((m) => m.id), ['quant-crust', 'quant-mantle', 'quant-core']);
  for (const m of list.data) assert.deepEqual(Object.keys(m).sort(), ['created', 'id', 'object', 'owned_by']);
  assert.ok(!/deepseek|llama|glm|qwen|gpt-oss|gemma|@cf\//i.test(JSON.stringify(list)), 'no upstream model names in /v1/models');

  const tier = await t.v1(key, '/v1/models/quant-crust');
  assert.equal(tier.status, 200);
  assert.equal((await tier.json()).id, 'quant-crust');
  const one = await t.v1(key, '/v1/models/quanty-think');
  assert.equal(one.status, 200);
  assert.equal((await one.json()).id, 'quanty-think');
  for (const bad of ['constructor', '__proto__', 'gpt-4o']) {
    const r = await t.v1(key, '/v1/models/' + bad);
    assert.equal(r.status, 404);
    assert.equal((await r.json()).error.code, 'model_not_found');
  }
});

test('Crust/Mantle/Core tiers map to internal models and hide engine names', async () => {
  const t = setup();
  const alice = t.addUser('alice');
  const { key } = await t.newKey(alice);
  const masked = /deepseek|llama|glm|qwen|gpt-oss|gemma|@cf\//i;
  const cases = [
    ['quant-crust', '@cf/meta/llama-4-scout-17b-16e-instruct'],
    ['quant-mantle', '@cf/deepseek-ai/deepseek-v4.1-flash-1017'],
    ['quant-core', '@cf/zai-org/glm-5.3'],
  ];
  for (const [model, upstream] of cases) {
    const one = await t.v1(key, '/v1/models/' + model);
    assert.equal(one.status, 200, model);
    const obj = await one.json();
    assert.equal(obj.id, model);
    assert.ok(!masked.test(JSON.stringify(obj)), model + ' masked');
    const res = await t.v1(key, '/v1/chat/completions', { body: chatBody({ model }) });
    assert.equal(res.status, 200, model);
    const body = await res.json();
    assert.equal(body.model, model);
    assert.equal(t.AI.calls.at(-1).id, upstream, model + ' upstream');
    assert.ok(!masked.test(JSON.stringify(body)), model + ' response masked');
  }
  // Mantle follows Pro's thinking toggle; Core uses the premium counter.
  await t.v1(key, '/v1/chat/completions', { body: chatBody({ model: 'quant-mantle', reasoning_effort: 'high' }) });
  assert.deepEqual(t.AI.calls.at(-1).params.chat_template_kwargs, { thinking: true });
  assert.equal(t.counter(`u:alice:${today()}:premium`), 1);

  const mr = await t.api(alice, '/api/models');
  assert.equal(mr.status, 200);
  const models = (await mr.json()).models;
  assert.deepEqual(models.map((m) => m.key), ['crust', 'mantle', 'core']);
  assert.deepEqual(models.map((m) => m.name), ['Crust', 'Mantle', 'Core']);
  assert.ok(!masked.test(JSON.stringify(models)), 'web model list masked');
});

test('unknown /v1 path is 404 and wrong method is 405', async () => {
  const t = setup();
  const { key } = await t.newKey(t.addUser('alice'));
  const r1 = await t.v1(key, '/v1/embeddings', { method: 'POST', body: {} });
  assert.equal(r1.status, 404);
  assert.equal((await r1.json()).error.code, 'not_found');
  const r2 = await t.v1(key, '/v1/chat/completions');
  assert.equal(r2.status, 405);
  assert.equal((await t.v1(key, '/v1/models', { method: 'POST', body: {} })).status, 405);
});

test('last_used_at is set, then throttled to once a minute', async () => {
  const t = setup();
  const { key, apiKey } = await t.newKey(t.addUser('alice'));
  const get = () => t.DB.db.prepare('SELECT last_used_at FROM api_keys WHERE id = ?').get(apiKey.id).last_used_at;
  assert.equal(get(), null);
  await t.v1(key, '/v1/models');
  await t.settle();
  assert.ok(get() > 0);
  const recent = Date.now() - 30000;
  t.DB.db.prepare('UPDATE api_keys SET last_used_at = ? WHERE id = ?').run(recent, apiKey.id);
  await t.v1(key, '/v1/models');
  await t.settle();
  assert.equal(get(), recent);
  const old = Date.now() - 120000;
  t.DB.db.prepare('UPDATE api_keys SET last_used_at = ? WHERE id = ?').run(old, apiKey.id);
  await t.v1(key, '/v1/models');
  await t.settle();
  assert.ok(get() > old + 60000);
});

test('per-key rate limit: 60 requests per minute', async () => {
  const t = setup();
  const { key, apiKey } = await t.newKey(t.addUser('alice'));
  const min = Math.floor(Date.now() / 60000);
  t.setCounter(`k:${apiKey.id}:${min}`, 60);
  t.setCounter(`k:${apiKey.id}:${min + 1}`, 60);
  const res = await t.v1(key, '/v1/models');
  assert.equal(res.status, 429);
  const retry = Number(res.headers.get('retry-after'));
  assert.ok(retry >= 1 && retry <= 60);
  const body = await res.json();
  assert.equal(body.error.type, 'rate_limit_error');
  assert.equal(body.error.code, 'rate_limit_exceeded');
});

// ---------- /v1/chat/completions ----------
test('non-stream completion: shape, passthrough and no history', async () => {
  const t = setup();
  const alice = t.addUser('alice');
  const { key } = await t.newKey(alice);
  t.AI.mode = 'object';
  t.AI.text = ['<think>plan</think>\n\n  The answer.  '];
  const res = await t.v1(key, '/v1/chat/completions', {
    body: {
      model: 'quanty-fast', temperature: 0.2, top_p: 0.9, max_tokens: 100000, stop: ['x'],
      messages: [{ role: 'developer', content: 'Be terse.' }, { role: 'user', content: [{ type: 'text', text: 'a' }, { type: 'text', text: 'b' }] }],
    },
  });
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.match(body.id, /^chatcmpl-/);
  assert.equal(body.object, 'chat.completion');
  assert.equal(body.model, 'quanty-fast');
  assert.equal(typeof body.created, 'number');
  assert.equal(body.choices.length, 1);
  assert.deepEqual(body.choices[0].message, { role: 'assistant', content: 'The answer.', reasoning_content: 'plan' });
  assert.equal(body.choices[0].finish_reason, 'stop');
  assert.deepEqual(body.usage, { prompt_tokens: 7, completion_tokens: 3, total_tokens: 10 });

  assert.equal(t.AI.calls.length, 1);
  const call = t.AI.calls[0];
  assert.equal(call.id, '@cf/meta/llama-4-scout-17b-16e-instruct');
  assert.deepEqual(call.params.messages, [{ role: 'system', content: 'Be terse.' }, { role: 'user', content: 'a\nb' }]);
  assert.equal(call.params.max_tokens, 4096, 'clamped to model max');
  assert.equal(call.params.temperature, 0.2);
  assert.equal(call.params.top_p, 0.9);
  assert.equal(call.params.tools, undefined);

  await t.settle();
  assert.equal(t.rows('conversations'), 0);
  assert.equal(t.rows('messages'), 0);
  const uk = `u:alice:${today()}`;
  assert.equal(t.counter(`${uk}:msgs`), 1);
  assert.ok(t.counter(`${uk}:neurons`) > 0);
  assert.equal(t.counter(`g:${today()}:neurons`), t.counter(`${uk}:neurons`));
});

test('streaming completion: chunks, reasoning, usage and [DONE]', async () => {
  const t = setup();
  const { key } = await t.newKey(t.addUser('alice'));
  t.AI.text = ['\n Hel', 'lo'];
  t.AI.reasoning = ['think'];
  const res = await t.v1(key, '/v1/chat/completions', { body: chatBody({ model: 'quanty-pro', stream: true, stream_options: { include_usage: true }, reasoning_effort: 'high' }) });
  assert.equal(res.status, 200);
  assert.match(res.headers.get('content-type'), /^text\/event-stream/);
  assert.equal(res.headers.get('access-control-allow-origin'), '*');
  const ev = sse(await res.text());
  assert.equal(ev.at(-1), '[DONE]');
  const chunks = ev.slice(0, -1);
  for (const c of chunks) { assert.equal(c.object, 'chat.completion.chunk'); assert.equal(c.model, 'quanty-pro'); assert.equal(c.id, chunks[0].id); }
  assert.deepEqual(chunks[0].choices[0].delta, { role: 'assistant', content: '' });
  const text = chunks.map((c) => (c.choices[0] && c.choices[0].delta.content) || '').join('');
  assert.equal(text, 'Hello');
  assert.ok(chunks.some((c) => c.choices[0] && c.choices[0].delta.reasoning_content === 'think'));
  const fin = chunks.filter((c) => c.choices[0] && c.choices[0].finish_reason);
  assert.equal(fin.length, 1);
  assert.equal(fin[0].choices[0].finish_reason, 'stop');
  const last = chunks.at(-1);
  assert.deepEqual(last.choices, []);
  assert.deepEqual(last.usage, { prompt_tokens: 7, completion_tokens: 3, total_tokens: 10 });
  assert.deepEqual(t.AI.calls[0].params.chat_template_kwargs, { thinking: true });
  await t.settle();
  assert.ok(t.counter(`u:alice:${today()}:neurons`) > 0);
});

test('stream without include_usage has no usage chunk; length finish is reported', async () => {
  const t = setup();
  const { key } = await t.newKey(t.addUser('alice'));
  t.AI.finish = 'length';
  const ev = sse(await (await t.v1(key, '/v1/chat/completions', { body: chatBody({ stream: true, max_tokens: 3 }) })).text());
  assert.ok(!ev.some((c) => c !== '[DONE]' && c.usage));
  assert.ok(ev.some((c) => c !== '[DONE]' && c.choices[0] && c.choices[0].finish_reason === 'length'));
  assert.equal(t.AI.calls[0].params.max_tokens, 3);
  assert.equal(t.AI.calls[0].params.chat_template_kwargs, undefined);
});

test('upstream error mid-stream sends an error event then [DONE]', async () => {
  const t = setup();
  const { key } = await t.newKey(t.addUser('alice'));
  t.AI.breakAfter = 1;
  const ev = sse(await (await t.v1(key, '/v1/chat/completions', { body: chatBody({ stream: true }) })).text());
  assert.equal(ev.at(-1), '[DONE]');
  assert.equal(ev.at(-2).error.code, 'upstream_error');
});

test('upstream error without streaming is a 502', async () => {
  const t = setup();
  const { key } = await t.newKey(t.addUser('alice'));
  t.AI.breakAfter = 1;
  const res = await t.v1(key, '/v1/chat/completions', { body: chatBody() });
  assert.equal(res.status, 502);
  assert.equal((await res.json()).error.type, 'server_error');
});

test('falls back to another model when the requested one fails', async () => {
  const t = setup();
  const { key } = await t.newKey(t.addUser('alice'));
  t.AI.fail.add('@cf/zai-org/glm-5.3');
  const res = await t.v1(key, '/v1/chat/completions', { body: chatBody({ model: 'quanty-think' }) });
  assert.equal(res.status, 200);
  assert.equal((await res.json()).model, 'quanty-pro');
  assert.deepEqual(t.AI.calls.map((c) => c.id), ['@cf/zai-org/glm-5.3', '@cf/deepseek-ai/deepseek-v4.1-flash-1017']);
});

test('all models failing returns 502 upstream_error', async () => {
  const t = setup();
  const { key } = await t.newKey(t.addUser('alice'));
  t.AI.run = async () => { throw new Error('down'); };
  const res = await t.v1(key, '/v1/chat/completions', { body: chatBody() });
  assert.equal(res.status, 502);
  const body = await res.json();
  assert.equal(body.error.code, 'upstream_error');
  assert.equal(body.error.type, 'server_error');
});

test('images route a non-vision model to quanty-fast', async () => {
  const t = setup();
  const { key } = await t.newKey(t.addUser('alice'));
  const res = await t.v1(key, '/v1/chat/completions', {
    body: { model: 'quanty-pro', messages: [{ role: 'user', content: [{ type: 'text', text: 'What is this?' }, { type: 'image_url', image_url: { url: PNG } }] }] },
  });
  assert.equal(res.status, 200);
  assert.equal((await res.json()).model, 'quanty-fast');
  const call = t.AI.calls[0];
  assert.equal(call.id, '@cf/meta/llama-4-scout-17b-16e-instruct');
  assert.deepEqual(call.params.messages[0].content, [{ type: 'text', text: 'What is this?' }, { type: 'image_url', image_url: { url: PNG } }]);
});

test('validation errors are 400/404 and do not use quota', async () => {
  const t = setup();
  const { key } = await t.newKey(t.addUser('alice'));
  const big = 'data:image/png;base64,' + 'A'.repeat(7 * 1024 * 1024);
  const cases = [
    [{ messages: [{ role: 'user', content: 'x' }] }, 400, 'model', null],
    [{ model: 5, messages: [{ role: 'user', content: 'x' }] }, 400, 'model', null],
    [{ model: 'gpt-4o', messages: [{ role: 'user', content: 'x' }] }, 404, 'model', 'model_not_found'],
    [{ model: 'constructor', messages: [{ role: 'user', content: 'x' }] }, 404, 'model', 'model_not_found'],
    [chatBody({ messages: [] }), 400, 'messages', null],
    [chatBody({ messages: 'hi' }), 400, 'messages', null],
    [chatBody({ messages: [{ role: 'system', content: 'only system' }] }), 400, 'messages', null],
    [chatBody({ messages: [{ role: 'function', name: 'f', content: 'x' }] }), 400, 'messages[0].role', 'unsupported_role'],
    [chatBody({ messages: [{ role: 'user', content: 'x' }, { role: 'tool', content: 'x' }] }), 400, 'messages[1].tool_call_id', null],
    [chatBody({ messages: [{ role: 'wizard', content: 'x' }] }), 400, 'messages[0].role', null],
    [chatBody({ messages: [{ role: 'user', content: 42 }] }), 400, 'messages[0].content', null],
    [chatBody({ messages: [{ role: 'user', content: [{ type: 'audio' }] }] }), 400, 'messages[0].content[0].type', null],
    [chatBody({ messages: [{ role: 'user', content: 'x'.repeat(450000) }] }), 400, 'messages', 'context_length_exceeded'],
    [chatBody({ messages: Array.from({ length: 201 }, () => ({ role: 'user', content: 'x' })) }), 400, 'messages', null],
    [chatBody({ temperature: 3 }), 400, 'temperature', null],
    [chatBody({ temperature: '1' }), 400, 'temperature', null],
    [chatBody({ top_p: 0 }), 400, 'top_p', null],
    [chatBody({ max_tokens: 0 }), 400, 'max_tokens', null],
    [chatBody({ max_completion_tokens: 1.5 }), 400, 'max_completion_tokens', null],
    [chatBody({ n: 2 }), 400, 'n', null],
    [chatBody({ stream: 'yes' }), 400, 'stream', null],
    [chatBody({ reasoning_effort: 'max' }), 400, 'reasoning_effort', null],
    [chatBody({ messages: [{ role: 'user', content: [{ type: 'image_url', image_url: { url: 'https://example.com/a.png' } }] }] }), 400, 'messages[0].content[0].image_url', 'invalid_image'],
    [chatBody({ messages: [{ role: 'user', content: [{ type: 'image_url', image_url: { url: 'data:image/svg+xml;base64,PHN2Zz4=' } }] }] }), 400, 'messages[0].content[0].image_url', 'invalid_image'],
    [chatBody({ messages: [{ role: 'user', content: [{ type: 'image_url', image_url: { url: 'data:image/png;base64,@@@' } }] }] }), 400, 'messages[0].content[0].image_url', 'invalid_image'],
    [chatBody({ messages: [{ role: 'user', content: [{ type: 'image_url', image_url: { url: big } }] }] }), 400, 'messages[0].content[0].image_url', 'image_too_large'],
    [chatBody({ messages: [{ role: 'user', content: Array.from({ length: 5 }, () => ({ type: 'image_url', image_url: { url: PNG } })) }] }), 400, 'messages[0].content[4]', 'too_many_images'],
    [chatBody({ messages: [{ role: 'assistant', content: [{ type: 'image_url', image_url: { url: PNG } }] }, { role: 'user', content: 'x' }] }), 400, 'messages[0].content[0]', 'invalid_image'],
  ];
  for (const [body, status, param, code] of cases) {
    const res = await t.v1(key, '/v1/chat/completions', { body });
    const out = await res.json();
    assert.equal(res.status, status, JSON.stringify(out));
    assert.equal(out.error.param, param, JSON.stringify(out));
    if (code) assert.equal(out.error.code, code);
    assert.equal(out.error.type, 'invalid_request_error');
  }
  for (const raw of ['{not json', '[1,2]', 'null']) {
    const res = await t.v1(key, '/v1/chat/completions', { body: raw });
    assert.equal(res.status, 400);
    assert.equal((await res.json()).error.code, 'invalid_json');
  }
  assert.equal(t.AI.calls.length, 0);
  assert.equal(t.counter(`u:alice:${today()}:msgs`), 0);
});

test('assistant message with null content is accepted', async () => {
  const t = setup();
  const { key } = await t.newKey(t.addUser('alice'));
  const res = await t.v1(key, '/v1/chat/completions', { body: chatBody({ messages: [{ role: 'user', content: 'a' }, { role: 'assistant', content: null }, { role: 'user', content: 'b' }] }) });
  assert.equal(res.status, 200);
  assert.equal(t.AI.calls[0].params.messages[1].content, '');
});

test('daily, premium and capacity limits are shared with web chat', async () => {
  const t = setup();
  const { key } = await t.newKey(t.addUser('alice'));
  const uk = `u:alice:${today()}`;

  t.setCounter(`${uk}:msgs`, 200);
  let res = await t.v1(key, '/v1/chat/completions', { body: chatBody() });
  assert.equal(res.status, 429);
  assert.ok(Number(res.headers.get('retry-after')) > 0);
  assert.equal((await res.json()).error.code, 'daily_limit_exceeded');

  t.setCounter(`${uk}:msgs`, 0);
  t.setCounter(`${uk}:premium`, 25);
  res = await t.v1(key, '/v1/chat/completions', { body: chatBody({ model: 'quanty-think' }) });
  assert.equal(res.status, 429);
  assert.equal((await res.json()).error.code, 'premium_limit_exceeded');

  t.setCounter(`${uk}:neurons`, 30000);
  res = await t.v1(key, '/v1/chat/completions', { body: chatBody() });
  assert.equal(res.status, 429);
  assert.equal((await res.json()).error.code, 'daily_limit_exceeded');

  t.setCounter(`g:${today()}:neurons`, 1500000);
  res = await t.v1(key, '/v1/chat/completions', { body: chatBody() });
  assert.equal(res.status, 503);
  const body = await res.json();
  assert.equal(body.error.code, 'capacity');
  assert.equal(body.error.type, 'server_error');
  assert.equal(t.AI.calls.length, 0);
});

// ---------- regression ----------
test('web /api/chat still works with a session and injects the system prompt', async () => {
  const t = setup();
  const alice = t.addUser('alice');
  const res = await t.api(alice, '/api/chat', { method: 'POST', body: { content: 'hi', model: 'fast' } });
  assert.equal(res.status, 200);
  const ev = sse(await res.text());
  assert.equal(ev[0].t, 'meta');
  assert.equal(ev.filter((e) => e.t === 'c').map((e) => e.v).join(''), 'Hello world');
  assert.ok(ev.some((e) => e.t === 'done'));
  await t.settle();
  assert.equal(t.rows('conversations'), 1);
  assert.equal(t.rows('messages'), 2);
  assert.equal(t.AI.calls[0].params.messages[0].role, 'system');
  assert.equal(t.counter(`u:alice:${today()}:msgs`), 1);
});

// ---------- rebrand compatibility ----------
test('pre-rebrand quanti-* model ids are accepted and normalised to quanty-*', async () => {
  const t = setup();
  const { key } = await t.newKey(t.addUser('alice'));
  const one = await t.v1(key, '/v1/models/quanti-think');
  assert.equal(one.status, 200);
  assert.equal((await one.json()).id, 'quanty-think');
  for (const model of ['quanti-fast', 'quanty-fast', 'fast']) {
    const res = await t.v1(key, '/v1/chat/completions', { body: chatBody({ model }) });
    assert.equal(res.status, 200, model);
    assert.equal((await res.json()).model, 'quanty-fast', model);
  }
  for (const bad of ['quanti-', 'quanti-gpt', 'quanty-constructor', 'quanti-__proto__']) {
    const res = await t.v1(key, '/v1/chat/completions', { body: chatBody({ model: bad }) });
    assert.equal(res.status, 404, bad);
    assert.equal((await res.json()).error.code, 'model_not_found', bad);
  }
});

test('web settings and chat accept prefixed model ids and store bare keys', async () => {
  const t = setup();
  const alice = t.addUser('alice');
  const put = await t.api(alice, '/api/settings', { method: 'PUT', body: { defaultModel: 'quanti-code' } });
  assert.equal(put.status, 200);
  assert.equal((await put.json()).settings.defaultModel, 'code');
  const res = await t.api(alice, '/api/chat', { method: 'POST', body: { content: 'hi', model: 'quanty-think' } });
  assert.equal(res.status, 200);
  await res.text();
  await t.settle();
  // calls[0] is the chat model; later calls are the background title generation.
  assert.equal(t.AI.calls[0].id, '@cf/zai-org/glm-5.3');
  assert.deepEqual(t.DB.db.prepare('SELECT DISTINCT model FROM messages').all().map((r) => r.model), ['think']);
});

test('CSRF accepts x-quanty and the legacy x-quanti header, and nothing else', async () => {
  const t = setup();
  const alice = t.addUser('alice');
  const post = (headers) => t.fetchW('/api/keys', {
    method: 'POST',
    headers: { cookie: alice.cookie, 'content-type': 'application/json', ...headers },
    body: JSON.stringify({ name: 'k' }),
  });
  assert.equal((await post({ 'x-quanty': '1' })).status, 201);
  assert.equal((await post({ 'x-quanti': '1' })).status, 201);
  for (const h of [{}, { 'x-quanty': '0' }, { 'x-quanti': 'true' }, { 'x-quanty': '1', origin: 'https://evil.example' }]) {
    const r = await post(h);
    assert.equal(r.status, 403, JSON.stringify(h));
    assert.equal((await r.json()).error.code, 'CSRF');
  }
});

test('health and static routing are unchanged', async () => {
  const t = setup();
  const res = await t.fetchW('/health');
  // service id is kept as 'quanti-ai' on purpose (external monitoring may match it).
  assert.deepEqual(await res.json(), { ok: true, service: 'quanti-ai', build: 'test' });
  assert.equal((await t.fetchW('/v1x')).status, 404);
});
