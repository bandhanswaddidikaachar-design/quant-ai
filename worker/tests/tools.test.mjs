// Tests for tool calling and the context budget on /v1/chat/completions.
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
const sha = (s) => createHash('sha256').update(s).digest('hex');
const today = () => new Date().toISOString().slice(0, 10);
const PNG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';
const ID = {
  pro: '@cf/deepseek-ai/deepseek-v4.1-flash-1017',
  fast: '@cf/meta/llama-4-scout-17b-16e-instruct',
  code: '@cf/qwen/qwen3.8-27b',
  vision: '@cf/google/gemma-4-26b-a4b-it',
};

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

const toStream = (events) => {
  const lines = events.map((e) => `data: ${JSON.stringify(e)}\n\n`).concat(['data: [DONE]\n\n']);
  let i = 0;
  return new ReadableStream({ pull(c) { if (i >= lines.length) c.close(); else c.enqueue(new TextEncoder().encode(lines[i++])); } });
};

// Workers AI stand-in. `reply` is the non-streaming result; `events` (if set) is always returned as an SSE stream.
function makeAI() {
  const ai = {
    calls: [], fail: new Set(), events: null,
    reply: { choices: [{ index: 0, message: { role: 'assistant', content: 'plain answer' }, finish_reason: 'stop' }], usage: { prompt_tokens: 11, completion_tokens: 5, total_tokens: 16 } },
    async run(id, params) {
      ai.calls.push({ id, params });
      if (ai.fail.has(id)) throw new Error('model down');
      if (ai.events) return toStream(ai.events);
      if (params.stream) return toStream([{ choices: [{ index: 0, delta: { content: 'streamed' } }] }, { choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] }]);
      return ai.reply;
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
    const res = await fetchW('/api/keys', { method: 'POST', headers: { cookie: user.cookie, 'x-quanty': '1', 'content-type': 'application/json' }, body: JSON.stringify({ name: 't' }) });
    assert.equal(res.status, 201);
    return (await res.json()).key;
  }
  const chat = (key, body) => fetchW('/v1/chat/completions', { method: 'POST', headers: { authorization: 'Bearer ' + key, 'content-type': 'application/json' }, body: JSON.stringify(body) });
  const counter = (k) => { const r = DB.db.prepare('SELECT n FROM counters WHERE k = ?').get(k); return r ? r.n : 0; };
  return { env, AI, settle, addUser, newKey, chat, counter };
}

async function keyed() {
  const t = setup();
  t.key = await t.newKey(t.addUser('alice'));
  return t;
}

function sse(text) {
  return text.split('\n\n').filter(Boolean).map((s) => {
    assert.ok(s.startsWith('data: '), s);
    const p = s.slice(6);
    return p === '[DONE]' ? '[DONE]' : JSON.parse(p);
  });
}

const WEATHER = { type: 'function', function: { name: 'get_weather', description: 'Weather for a city', parameters: { type: 'object', properties: { city: { type: 'string' } }, required: ['city'] } } };
const ask = (extra = {}) => ({ model: 'quanty-code', messages: [{ role: 'user', content: 'Weather in Paris?' }], tools: [WEATHER], ...extra });
const toolReply = (calls, content = null, usage = { prompt_tokens: 40, completion_tokens: 9, total_tokens: 49 }) => ({
  choices: [{ index: 0, message: { role: 'assistant', content, tool_calls: calls }, finish_reason: 'tool_calls' }], usage,
});

test('non-stream tool call round trip', async () => {
  const t = await keyed();
  t.AI.reply = toolReply([{ id: 'call_abc', type: 'function', function: { name: 'get_weather', arguments: '{"city":"Paris"}' } }]);
  const res = await t.chat(t.key, ask({ tool_choice: 'auto', parallel_tool_calls: true }));
  assert.equal(res.status, 200);
  assert.equal(res.headers.get('x-quanty-routed-model'), null, 'requested model served, no routing header');
  const body = await res.json();
  assert.equal(body.model, 'quanty-code');
  const ch = body.choices[0];
  assert.equal(ch.finish_reason, 'tool_calls');
  assert.equal(ch.message.content, null);
  assert.deepEqual(ch.message.tool_calls, [{ id: 'call_abc', type: 'function', function: { name: 'get_weather', arguments: '{"city":"Paris"}' } }]);
  assert.deepEqual(body.usage, { prompt_tokens: 40, completion_tokens: 9, total_tokens: 49 });

  const call = t.AI.calls[0];
  assert.equal(call.id, ID.code);
  assert.equal(call.params.stream, false);
  assert.deepEqual(call.params.tools, [WEATHER]);
  assert.equal(call.params.tool_choice, 'auto');
  assert.equal(call.params.parallel_tool_calls, true);

  // Second turn: send the tool result back.
  t.AI.reply = { choices: [{ index: 0, message: { role: 'assistant', content: 'It is 18C in Paris.' }, finish_reason: 'stop' }], usage: { prompt_tokens: 60, completion_tokens: 8, total_tokens: 68 } };
  const res2 = await t.chat(t.key, ask({
    messages: [
      { role: 'user', content: 'Weather in Paris?' },
      { role: 'assistant', content: null, tool_calls: ch.message.tool_calls },
      { role: 'tool', tool_call_id: 'call_abc', content: '{"temp":18}' },
    ],
  }));
  assert.equal(res2.status, 200);
  const b2 = await res2.json();
  assert.equal(b2.choices[0].finish_reason, 'stop');
  assert.equal(b2.choices[0].message.content, 'It is 18C in Paris.');
  assert.equal(b2.choices[0].message.tool_calls, undefined);
  assert.deepEqual(t.AI.calls[1].params.messages.slice(1), [
    { role: 'assistant', content: '', tool_calls: [{ id: 'call_abc', type: 'function', function: { name: 'get_weather', arguments: '{"city":"Paris"}' } }] },
    { role: 'tool', tool_call_id: 'call_abc', content: '{"temp":18}' },
  ]);
});

test('tool result message without tools in the request is accepted and routed to a tool model', async () => {
  const t = await keyed();
  const res = await t.chat(t.key, {
    model: 'quanty-fast',
    messages: [
      { role: 'user', content: 'x' },
      { role: 'assistant', tool_calls: [{ id: 'c1', type: 'function', function: { name: 'lookup', arguments: { q: 1 } } }] },
      { role: 'tool', tool_call_id: 'c1', content: [{ type: 'text', text: 'result' }] },
    ],
  });
  assert.equal(res.status, 200);
  assert.equal(res.headers.get('x-quanty-routed-model'), 'quanty-code');
  const call = t.AI.calls[0];
  assert.equal(call.id, ID.code);
  assert.equal(call.params.tools, undefined);
  assert.equal(call.params.messages[1].tool_calls[0].function.arguments, '{"q":1}', 'object arguments are stringified');
  assert.deepEqual(call.params.messages[2], { role: 'tool', tool_call_id: 'c1', content: 'result' });
});

test('missing ids are generated; legacy top-level tool_calls with object arguments are normalised', async () => {
  const t = await keyed();
  t.AI.reply = { response: '', tool_calls: [{ name: 'get_weather', arguments: { city: 'Oslo' } }, { name: 'get_weather', arguments: { city: 'Rome' } }] };
  const body = await (await t.chat(t.key, ask())).json();
  const tc = body.choices[0].message.tool_calls;
  assert.equal(tc.length, 2);
  for (const c of tc) { assert.match(c.id, /^call_[0-9a-f]{24}$/); assert.equal(c.type, 'function'); }
  assert.notEqual(tc[0].id, tc[1].id);
  assert.deepEqual(tc.map((c) => c.function.arguments), ['{"city":"Oslo"}', '{"city":"Rome"}']);
  assert.equal(body.choices[0].finish_reason, 'tool_calls');
});

test('parallel_tool_calls false keeps only the first call', async () => {
  const t = await keyed();
  t.AI.reply = toolReply([
    { id: 'a', type: 'function', function: { name: 'get_weather', arguments: '{"city":"A"}' } },
    { id: 'b', type: 'function', function: { name: 'get_weather', arguments: '{"city":"B"}' } },
  ]);
  const body = await (await t.chat(t.key, ask({ parallel_tool_calls: false }))).json();
  assert.deepEqual(body.choices[0].message.tool_calls.map((c) => c.id), ['a']);
  assert.equal(t.AI.calls[0].params.parallel_tool_calls, false);
});

test('streamed tool calls: SSE chunks synthesized from a non-streamed upstream result', async () => {
  const t = await keyed();
  t.AI.reply = toolReply([{ id: 'call_1', type: 'function', function: { name: 'get_weather', arguments: '{"city":"Paris"}' } }], 'Checking.');
  const res = await t.chat(t.key, ask({ stream: true, stream_options: { include_usage: true } }));
  assert.equal(res.status, 200);
  assert.match(res.headers.get('content-type'), /^text\/event-stream/);
  assert.equal(t.AI.calls[0].params.stream, false);
  const ev = sse(await res.text());
  assert.equal(ev.at(-1), '[DONE]');
  const chunks = ev.slice(0, -1);
  assert.deepEqual(chunks[0].choices[0].delta, { role: 'assistant', content: '' });
  assert.ok(chunks.some((c) => c.choices[0] && c.choices[0].delta.content === 'Checking.'));
  const tcChunks = chunks.filter((c) => c.choices[0] && c.choices[0].delta.tool_calls);
  assert.equal(tcChunks.length, 1);
  assert.deepEqual(tcChunks[0].choices[0].delta.tool_calls, [{ index: 0, id: 'call_1', type: 'function', function: { name: 'get_weather', arguments: '{"city":"Paris"}' } }]);
  const fin = chunks.filter((c) => c.choices[0] && c.choices[0].finish_reason);
  assert.equal(fin.length, 1);
  assert.equal(fin[0].choices[0].finish_reason, 'tool_calls');
  assert.ok(chunks.indexOf(fin[0]) > chunks.indexOf(tcChunks[0]));
  assert.deepEqual(chunks.at(-1).usage, { prompt_tokens: 40, completion_tokens: 9, total_tokens: 49 });
});

test('streamed delta.tool_calls from upstream are forwarded as fragments', async () => {
  const t = await keyed();
  t.AI.events = [
    { choices: [{ index: 0, delta: { tool_calls: [{ index: 0, id: 'call_s', type: 'function', function: { name: 'get_weather', arguments: '' } }] } }] },
    { choices: [{ index: 0, delta: { tool_calls: [{ index: 0, function: { arguments: '{"city":' } }] } }] },
    { choices: [{ index: 0, delta: { tool_calls: [{ index: 0, function: { arguments: '"Paris"}' } }] } }] },
    { choices: [{ index: 0, delta: { tool_calls: [{ index: 1, function: { name: 'get_weather', arguments: '{"city":"Lyon"}' } }] } }] },
    { choices: [{ index: 0, delta: {}, finish_reason: 'tool_calls' }] },
  ];
  const ev = sse(await (await t.chat(t.key, ask({ stream: true }))).text());
  const deltas = ev.filter((c) => c !== '[DONE]' && c.choices[0] && c.choices[0].delta.tool_calls).flatMap((c) => c.choices[0].delta.tool_calls);
  assert.deepEqual(deltas[0], { index: 0, id: 'call_s', type: 'function', function: { name: 'get_weather', arguments: '' } });
  const args = (i) => deltas.filter((d) => d.index === i).map((d) => d.function.arguments).join('');
  assert.equal(args(0), '{"city":"Paris"}');
  assert.equal(args(1), '{"city":"Lyon"}');
  const second = deltas.find((d) => d.index === 1);
  assert.match(second.id, /^call_/);
  assert.equal(second.function.name, 'get_weather');
  assert.ok(ev.some((c) => c !== '[DONE]' && c.choices[0] && c.choices[0].finish_reason === 'tool_calls'));
  // Non-stream request on the same upstream shape assembles the same calls.
  const body = await (await t.chat(t.key, ask())).json();
  assert.deepEqual(body.choices[0].message.tool_calls.map((c) => [c.function.name, c.function.arguments]), [['get_weather', '{"city":"Paris"}'], ['get_weather', '{"city":"Lyon"}']]);
});

test('tool_choice none sends no tools upstream and does not reroute', async () => {
  const t = await keyed();
  const res = await t.chat(t.key, ask({ model: 'quanty-fast', tool_choice: 'none' }));
  assert.equal(res.status, 200);
  assert.equal(res.headers.get('x-quanty-routed-model'), null);
  const body = await res.json();
  assert.equal(body.model, 'quanty-fast');
  assert.equal(body.choices[0].message.content, 'streamed');
  assert.equal(body.choices[0].finish_reason, 'stop');
  const call = t.AI.calls[0];
  assert.equal(call.id, ID.fast);
  assert.equal(call.params.tools, undefined);
  assert.equal(call.params.tool_choice, undefined);
  assert.equal(call.params.stream, true);
});

test('tools on a model without tool support are routed, with x-quanty-routed-model', async () => {
  const t = await keyed();
  let res = await t.chat(t.key, ask({ model: 'quanty-fast' }));
  assert.equal(res.status, 200);
  assert.equal(res.headers.get('x-quanty-routed-model'), 'quanty-code');
  assert.match(res.headers.get('access-control-expose-headers'), /x-quanty-routed-model/);
  assert.equal((await res.json()).model, 'quanty-code');
  assert.equal(t.AI.calls.at(-1).id, ID.code);

  res = await t.chat(t.key, ask({ model: 'quanty-open' }));
  assert.equal(res.headers.get('x-quanty-routed-model'), 'quanty-code');

  // Images plus tools need a model with both.
  res = await t.chat(t.key, ask({ model: 'quanty-fast', messages: [{ role: 'user', content: [{ type: 'text', text: 'what?' }, { type: 'image_url', image_url: { url: PNG } }] }] }));
  assert.equal(res.status, 200);
  assert.equal(res.headers.get('x-quanty-routed-model'), 'quanty-vision');
  assert.equal(t.AI.calls.at(-1).id, ID.vision);

  // Fallback after a failure stays on tool-capable models.
  t.AI.fail.add(ID.code);
  const n = t.AI.calls.length;
  res = await t.chat(t.key, ask());
  assert.equal(res.status, 200);
  assert.equal(res.headers.get('x-quanty-routed-model'), 'quanty-pro');
  assert.deepEqual(t.AI.calls.slice(n).map((c) => c.id), [ID.code, ID.pro]);
});

test('tools_unsupported when no model can call tools', async () => {
  const t = await keyed();
  t.env.V1_TOOL_MODELS = '';
  let res = await t.chat(t.key, ask());
  assert.equal(res.status, 400);
  let err = (await res.json()).error;
  assert.deepEqual([err.type, err.code, err.param], ['invalid_request_error', 'tools_unsupported', 'tools']);

  res = await t.chat(t.key, { model: 'quanty-pro', messages: [{ role: 'user', content: 'x' }, { role: 'assistant', tool_calls: [{ id: 'c', type: 'function', function: { name: 'f', arguments: '{}' } }] }, { role: 'tool', tool_call_id: 'c', content: 'r' }] });
  assert.equal(res.status, 400);
  err = (await res.json()).error;
  assert.deepEqual([err.code, err.param], ['tools_unsupported', 'messages']);

  // Only code may call tools, and it has no vision.
  t.env.V1_TOOL_MODELS = 'code';
  res = await t.chat(t.key, ask({ messages: [{ role: 'user', content: [{ type: 'image_url', image_url: { url: PNG } }] }] }));
  assert.equal(res.status, 400);
  assert.equal((await res.json()).error.code, 'tools_unsupported');

  assert.equal(t.AI.calls.length, 0);
  assert.equal(t.counter(`u:alice:${today()}:msgs`), 0);
});

test('invalid tool definitions and tool messages are 400 and use no quota', async () => {
  const t = await keyed();
  const fn = (f) => ({ type: 'function', function: { name: 'ok', ...f } });
  const many = Array.from({ length: 129 }, (_, i) => fn({ name: 't' + i }));
  const huge = [fn({ description: 'd'.repeat(200001) })];
  const cases = [
    [ask({ tools: [fn({ name: 'bad name' })] }), 'tools[0].function.name', 'invalid_tool_name'],
    [ask({ tools: [fn({ name: 'x'.repeat(65) })] }), 'tools[0].function.name', 'invalid_tool_name'],
    [ask({ tools: [fn({}), fn({})] }), 'tools[1].function.name', 'invalid_tool_name'],
    [ask({ tools: [{ type: 'function' }] }), 'tools[0].function', null],
    [ask({ tools: [{ type: 'retrieval', function: { name: 'x' } }] }), 'tools[0].type', null],
    [ask({ tools: [fn({ parameters: [] })] }), 'tools[0].function.parameters', null],
    [ask({ tools: [fn({ parameters: 'object' })] }), 'tools[0].function.parameters', null],
    [ask({ tools: {} }), 'tools', null],
    [ask({ tools: many }), 'tools', null],
    [ask({ tools: huge }), 'tools', null],
    [ask({ tool_choice: 'always' }), 'tool_choice', null],
    [ask({ tool_choice: { type: 'function', function: { name: 'nope' } } }), 'tool_choice', null],
    [ask({ tools: undefined, tool_choice: 'required' }), 'tool_choice', null],
    [ask({ parallel_tool_calls: 'yes' }), 'parallel_tool_calls', null],
    [ask({ messages: [{ role: 'user', content: 'x' }, { role: 'tool', tool_call_id: 'zzz', content: 'r' }] }), 'messages[1].tool_call_id', null],
    [ask({ messages: [{ role: 'user', content: 'x' }, { role: 'assistant', tool_calls: [{ id: 'c', type: 'function', function: { name: 'f' } }] }, { role: 'tool', tool_call_id: 'c', content: 5 }] }), 'messages[2].content', null],
    [ask({ messages: [{ role: 'user', content: 'x' }, { role: 'assistant', tool_calls: [{ type: 'function', function: { name: 'f' } }] }] }), 'messages[1].tool_calls[0].id', null],
    [ask({ messages: [{ role: 'user', content: 'x' }, { role: 'assistant', tool_calls: [{ id: 'c', function: { name: 'bad name' } }] }] }), 'messages[1].tool_calls[0].function.name', null],
    [ask({ messages: [{ role: 'user', content: 'x', tool_calls: [] }] }), 'messages[0].tool_calls', null],
  ];
  for (const [body, param, code] of cases) {
    const res = await t.chat(t.key, body);
    const out = await res.json();
    assert.equal(res.status, 400, JSON.stringify(out));
    assert.equal(out.error.type, 'invalid_request_error');
    assert.equal(out.error.param, param, JSON.stringify(out));
    if (code) assert.equal(out.error.code, code);
  }
  // An empty tools array is the same as no tools.
  const res = await t.chat(t.key, ask({ model: 'quanty-fast', tools: [] }));
  assert.equal(res.status, 200);
  assert.equal(t.AI.calls.length, 1);
  assert.equal(t.AI.calls[0].params.tools, undefined);
  assert.equal(t.counter(`u:alice:${today()}:msgs`), 1);
});

test('context_length_exceeded counts tool definitions and tool results', async () => {
  const t = await keyed();
  // quanty-code: 262144 ctx, 8192 max tokens. 880000 chars is about 251429 tokens, which fits.
  const long = 'x'.repeat(880000);
  let res = await t.chat(t.key, { model: 'quanty-code', messages: [{ role: 'user', content: long }] });
  assert.equal(res.status, 200);

  const bigTool = { type: 'function', function: { name: 'big', description: 'd'.repeat(150000), parameters: { type: 'object', properties: {} } } };
  res = await t.chat(t.key, { model: 'quanty-code', messages: [{ role: 'user', content: long }], tools: [bigTool] });
  assert.equal(res.status, 400);
  let err = (await res.json()).error;
  assert.deepEqual([err.type, err.code, err.param], ['invalid_request_error', 'context_length_exceeded', 'messages']);

  res = await t.chat(t.key, {
    model: 'quanty-code',
    messages: [
      { role: 'user', content: long },
      { role: 'assistant', tool_calls: [{ id: 'c', type: 'function', function: { name: 'f', arguments: '{}' } }] },
      { role: 'tool', tool_call_id: 'c', content: 'y'.repeat(150000) },
    ],
  });
  assert.equal(res.status, 400);
  assert.equal((await res.json()).error.code, 'context_length_exceeded');

  // Lowering max_tokens frees room for the reply.
  res = await t.chat(t.key, { model: 'quanty-code', messages: [{ role: 'user', content: 'x'.repeat(905000) }] });
  assert.equal(res.status, 400);
  res = await t.chat(t.key, { model: 'quanty-code', max_tokens: 100, messages: [{ role: 'user', content: 'x'.repeat(905000) }] });
  assert.equal(res.status, 200);
  assert.equal(t.AI.calls.length, 2);
});

test('usage is estimated when upstream returns none, including tool call arguments', async () => {
  const t = await keyed();
  const args = '{"city":"' + 'P'.repeat(60) + '"}';
  t.AI.reply = { choices: [{ index: 0, message: { role: 'assistant', content: '', tool_calls: [{ id: 'c', type: 'function', function: { name: 'get_weather', arguments: args } }] }, finish_reason: 'tool_calls' }] };
  const body = await (await t.chat(t.key, ask())).json();
  const u = body.usage;
  assert.ok(u.prompt_tokens > Math.ceil(JSON.stringify([WEATHER]).length / 3.5), 'prompt estimate includes tool definitions');
  assert.equal(u.completion_tokens, Math.ceil(('get_weather' + args).length / 3.5));
  assert.equal(u.total_tokens, u.prompt_tokens + u.completion_tokens);
  await t.settle();
  assert.ok(t.counter(`u:alice:${today()}:neurons`) > 0);

  // Streaming with include_usage reports the same estimate.
  const ev = sse(await (await t.chat(t.key, ask({ stream: true, stream_options: { include_usage: true } }))).text());
  assert.deepEqual(ev.at(-2).usage, u);
});
