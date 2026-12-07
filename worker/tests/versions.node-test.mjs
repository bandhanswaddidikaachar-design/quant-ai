// node:test suite for W6/W8: response versions (regenerate) and edit branches. Run: node --test worker/tests/
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';

globalThis.__ASSETS = {};
globalThis.__BUILD = 'test';
await import('../public/md.js');
const { default: worker } = await import('../src/worker.js');

const schema = readFileSync(new URL('../schema.sql', import.meta.url), 'utf8');
const sha = (s) => createHash('sha256').update(s).digest('hex');
const TOK = { uA: 'tokenA'.padEnd(40, 'a'), uB: 'tokenB'.padEnd(40, 'b') };

// Minimal D1 shim over node:sqlite (same as memory-projects.node-test.mjs).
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

function r2() {
  const m = new Map();
  return {
    async put(k, v) { m.set(k, v); },
    async get(k) { return m.has(k) ? { body: m.get(k) } : null; },
    async head(k) { return m.has(k) ? { key: k } : null; },
    async delete(k) { for (const x of [].concat(k)) m.delete(x); },
    async list({ prefix = '' } = {}) { return { objects: [...m.keys()].filter((k) => k.startsWith(prefix)).map((key) => ({ key })), truncated: false }; },
  };
}

// Workers AI mock: each reply is numbered so versions can be told apart.
function ai() {
  let n = 0;
  return { fail: false, async run() { if (this.fail) throw new Error('model down'); return { response: 'Reply ' + ++n }; } };
}

function setup() {
  const db = new DatabaseSync(':memory:');
  db.exec('PRAGMA foreign_keys = ON');
  db.exec(schema);
  const t = Date.now() - 60_000;
  for (const id of ['uA', 'uB']) {
    db.prepare('INSERT INTO users (id, quantmail_user_id, handle, email, display_name, settings, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
      .run(id, 'qm_' + id, id.toLowerCase(), id + '@x.test', 'User ' + id, '{}', t, t);
    db.prepare('INSERT INTO sessions (token_hash, user_id, created_at, expires_at) VALUES (?, ?, ?, ?)').run(sha(TOK[id]), id, t, Date.now() + 86_400_000);
  }
  const conv = (id, user) => {
    db.prepare('INSERT INTO conversations (id, user_id, title, model, pinned, project_id, created_at, updated_at) VALUES (?, ?, ?, ?, 0, NULL, ?, ?)').run(id, user, 'Chat ' + id, 'fast', t, t);
    return id;
  };
  const env = { DB: d1(db), MEDIA: r2(), AI: ai() };
  return { db, env, conv, t };
}

async function call(env, method, path, { as, body } = {}) {
  const headers = {};
  if (as) headers.cookie = `__Host-qs=${TOK[as]}`;
  if (method !== 'GET' && method !== 'HEAD') headers['x-quanty'] = '1';
  let b;
  if (body !== undefined) { headers['content-type'] = 'application/json'; b = JSON.stringify(body); }
  const ctx = { pending: [], waitUntil(p) { this.pending.push(p); } };
  const res = await worker.fetch(new Request('https://q.test' + path, { method, headers, body: b }), env, ctx);
  const [text] = await Promise.all([res.text(), ...ctx.pending]);
  let data = null;
  try { data = JSON.parse(text); } catch { /* SSE or empty */ }
  return { status: res.status, data, text };
}

const chat = (env, body) => call(env, 'POST', '/api/chat', { as: 'uA', body: { conversationId: 'c1', model: 'fast', ...body } });
const visible = async (env, id = 'c1') => (await call(env, 'GET', '/api/conversations/' + id, { as: 'uA' })).data.messages;
const activate = (env, mid, as = 'uA', conv = 'c1') => call(env, 'POST', `/api/conversations/${conv}/messages/${mid}/activate`, { as, body: {} });
const brief = (ms) => ms.map((m) => [m.role, m.content, m.versions ? `${m.versions.index}/${m.versions.count}` : null]);

test('regenerate keeps the old reply as a version and the pager switches between them', async () => {
  const { env, db, conv } = setup();
  conv('c1', 'uA');
  assert.equal((await chat(env, { content: 'zebra' })).status, 200);
  assert.deepEqual(brief(await visible(env)), [['user', 'zebra', null], ['assistant', 'Reply 1', null]]);

  await chat(env, { regenerate: true });
  let ms = await visible(env);
  assert.deepEqual(brief(ms), [['user', 'zebra', null], ['assistant', 'Reply 2', '2/2']]);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM messages').get().n, 3, 'nothing was deleted');

  const [old] = ms[1].versions.ids;
  let r = await activate(env, old);
  assert.equal(r.status, 200);
  assert.deepEqual(brief(r.data.messages), [['user', 'zebra', null], ['assistant', 'Reply 1', '1/2']]);

  // The model sees only the visible path: a follow-up hangs off Reply 1.
  await chat(env, { content: 'more' });
  ms = await visible(env);
  assert.deepEqual(brief(ms), [['user', 'zebra', null], ['assistant', 'Reply 1', '1/2'], ['user', 'more', null], ['assistant', 'Reply 3', null]]);

  // Switching to Reply 2 hides the branch that grew under Reply 1; switching back restores it.
  r = await activate(env, ms[1].versions.ids[1]);
  assert.deepEqual(brief(r.data.messages), [['user', 'zebra', null], ['assistant', 'Reply 2', '2/2']]);
  r = await activate(env, old);
  assert.deepEqual(brief(r.data.messages), [['user', 'zebra', null], ['assistant', 'Reply 1', '1/2'], ['user', 'more', null], ['assistant', 'Reply 3', null]]);
});

test('editing a message creates a branch; old branch, search and export behave', async () => {
  const { env, conv } = setup();
  conv('c1', 'uA');
  await chat(env, { content: 'zebra' });
  const [u1] = await visible(env);

  let r = await chat(env, { content: 'giraffe', editMessageId: u1.id });
  assert.equal(r.status, 200);
  let ms = await visible(env);
  assert.deepEqual(brief(ms), [['user', 'giraffe', '2/2'], ['assistant', 'Reply 2', null]]);

  // Search covers only what the user sees.
  let s = await call(env, 'GET', '/api/conversations?q=zebra', { as: 'uA' });
  assert.equal(s.data.conversations.length, 0);
  s = await call(env, 'GET', '/api/conversations?q=giraffe', { as: 'uA' });
  assert.equal(s.data.conversations.length, 1);

  // Hidden messages cannot be edited.
  r = await chat(env, { content: 'lion', editMessageId: u1.id });
  assert.equal(r.status, 404);

  r = await activate(env, u1.id);
  assert.deepEqual(brief(r.data.messages), [['user', 'zebra', '1/2'], ['assistant', 'Reply 1', null]]);

  const ex = await call(env, 'GET', '/api/export', { as: 'uA' });
  const msgs = JSON.parse(ex.text).conversations[0].messages;
  assert.equal(msgs.length, 4, 'export keeps every version');
  assert.deepEqual(msgs.filter((m) => m.hiddenVersion).map((m) => m.content), ['giraffe', 'Reply 2']);
});

test('activate: owner only, unknown ids 404, visible version is a no-op', async () => {
  const { env, conv } = setup();
  conv('c1', 'uA');
  conv('cB', 'uB');
  await chat(env, { content: 'zebra' });
  await chat(env, { regenerate: true });
  const ms = await visible(env);
  const [old, cur] = ms[1].versions.ids;

  assert.equal((await activate(env, old, 'uB')).status, 404, 'other user');
  assert.equal((await activate(env, old, 'uB', 'cB')).status, 404, 'message from another chat');
  assert.equal((await activate(env, 'm_nope')).status, 404);
  assert.equal((await call(env, 'POST', `/api/conversations/c1/messages/${old}/activate`, {})).status, 401);

  const r = await activate(env, cur);
  assert.equal(r.status, 200);
  assert.deepEqual(brief(r.data.messages), [['user', 'zebra', null], ['assistant', 'Reply 2', '2/2']]);
});

test('a failed regenerate shows the previous reply again', async () => {
  const { env, conv } = setup();
  conv('c1', 'uA');
  await chat(env, { content: 'zebra' });
  env.AI.fail = true;
  const r = await chat(env, { regenerate: true });
  assert.match(r.text, /"t":"err"/);
  assert.deepEqual(brief(await visible(env)), [['user', 'zebra', null], ['assistant', 'Reply 1', null]]);
});

test('legacy chats without parent_id get versions after the first regenerate', async () => {
  const { env, db, conv, t } = setup();
  conv('c1', 'uA');
  const ins = db.prepare('INSERT INTO messages (id, conversation_id, role, content, model, created_at) VALUES (?, ?, ?, ?, ?, ?)');
  ins.run('m_l1', 'c1', 'user', 'old q', 'fast', t + 1);
  ins.run('m_l2', 'c1', 'assistant', 'old a', 'fast', t + 2);
  ins.run('m_l3', 'c1', 'user', 'old q2', 'fast', t + 3);
  ins.run('m_l4', 'c1', 'assistant', 'old a2', 'fast', t + 4);
  assert.deepEqual(brief(await visible(env)).map((x) => x[2]), [null, null, null, null]);

  await chat(env, { regenerate: true });
  assert.deepEqual(brief(await visible(env)), [['user', 'old q', null], ['assistant', 'old a', null], ['user', 'old q2', null], ['assistant', 'Reply 1', '2/2']]);
  const rows = db.prepare('SELECT id, parent_id FROM messages WHERE id LIKE ? ORDER BY id').all('m_l%').map((r) => [r.id, r.parent_id]);
  assert.deepEqual(rows, [['m_l1', ''], ['m_l2', 'm_l1'], ['m_l3', 'm_l2'], ['m_l4', 'm_l3']]);

  // Editing the first message hides the whole old path and starts a new one.
  await chat(env, { content: 'new q', editMessageId: 'm_l1' });
  assert.deepEqual(brief(await visible(env)), [['user', 'new q', '2/2'], ['assistant', 'Reply 2', null]]);
  const r = await activate(env, 'm_l1');
  assert.deepEqual(brief(r.data.messages), [['user', 'old q', '1/2'], ['assistant', 'old a', null], ['user', 'old q2', null], ['assistant', 'Reply 1', '2/2']]);
});

test('migration 0007 backfills parents in order', async () => {
  const db = new DatabaseSync(':memory:');
  db.exec(`CREATE TABLE messages (id TEXT PRIMARY KEY, conversation_id TEXT NOT NULL, role TEXT NOT NULL, content TEXT NOT NULL, reasoning TEXT, model TEXT, attachments TEXT, created_at INTEGER NOT NULL);`);
  const ins = db.prepare('INSERT INTO messages (id, conversation_id, role, content, created_at) VALUES (?, ?, ?, ?, ?)');
  ins.run('a1', 'cA', 'user', 'x', 10);
  ins.run('a2', 'cA', 'assistant', 'y', 10);
  ins.run('b1', 'cB', 'user', 'x', 5);
  ins.run('a3', 'cA', 'user', 'z', 30);
  db.exec(readFileSync(new URL('../migrations/0007_versions.sql', import.meta.url), 'utf8'));
  const rows = db.prepare('SELECT id, parent_id, hidden FROM messages ORDER BY id').all().map((r) => [r.id, r.parent_id, r.hidden]);
  assert.deepEqual(rows, [['a1', '', 0], ['a2', 'a1', 0], ['a3', 'a2', 0], ['b1', '', 0]]);
});

// ---------- W7 feedback (shares the harness above) ----------
const rate = (env, mid, body, as = 'uA') => call(env, 'PUT', `/api/messages/${mid}/feedback`, { as, body });

test('feedback: thumbs up/down, reason kept with thumbs down, clear, export', async () => {
  const { env, db, conv } = setup();
  conv('c1', 'uA');
  await chat(env, { content: 'zebra' });
  const [u, a] = await visible(env);
  assert.equal(a.feedback, null);

  let r = await rate(env, a.id, { value: 1 });
  assert.deepEqual([r.status, r.data], [200, { feedback: 1, feedbackReason: null }]);
  r = await rate(env, a.id, { value: -1, reason: '  Not accurate:\u0000 wrong\tdate ' + 'x'.repeat(600) });
  assert.equal(r.status, 200);
  assert.equal(r.data.feedbackReason.length, 500);
  assert.ok(r.data.feedbackReason.startsWith('Not accurate: wrong date x'));
  r = await rate(env, a.id, { value: -1 });
  assert.ok(r.data.feedbackReason.startsWith('Not accurate'), 'thumbs down again keeps the reason');
  let [, a2] = await visible(env);
  assert.equal(a2.feedback, -1);
  assert.ok(a2.feedbackReason.startsWith('Not accurate'));
  assert.equal(a2.feedback_reason, undefined);

  const ex = JSON.parse((await call(env, 'GET', '/api/export', { as: 'uA' })).text).conversations[0].messages;
  assert.equal(ex[1].feedback, 'down');
  assert.ok(ex[1].feedbackReason.startsWith('Not accurate'));
  assert.equal(ex[0].feedback, undefined);

  r = await rate(env, a.id, { value: 0 });
  assert.deepEqual(r.data, { feedback: null, feedbackReason: null });
  const row = db.prepare('SELECT feedback, feedback_reason, feedback_at FROM messages WHERE id = ?').get(a.id);
  assert.deepEqual({ ...row }, { feedback: null, feedback_reason: null, feedback_at: null });

  assert.equal((await rate(env, u.id, { value: 1 })).status, 400, 'user messages cannot be rated');
  assert.equal((await rate(env, a.id, { value: 2 })).status, 400);
  assert.equal((await rate(env, a.id, { value: -1, reason: 5 })).status, 400);
  assert.equal((await rate(env, a.id, { value: 1 }, 'uB')).status, 404, 'other user');
  assert.equal((await rate(env, 'm_nope', { value: 1 })).status, 404);
  assert.equal((await call(env, 'PUT', `/api/messages/${a.id}/feedback`, { body: { value: 1 } })).status, 401);
});

test('feedback: daily limit and removal with the chat', async () => {
  const { env, db, conv } = setup();
  conv('c1', 'uA');
  await chat(env, { content: 'zebra' });
  const [, a] = await visible(env);
  db.prepare('INSERT INTO counters (k, n, expires_at) VALUES (?, ?, ?)').run(`u:uA:${new Date().toISOString().slice(0, 10)}:feedback`, 500, Date.now() + 86_400_000);
  assert.equal((await rate(env, a.id, { value: 1 })).status, 429);
  assert.equal(db.prepare('SELECT feedback FROM messages WHERE id = ?').get(a.id).feedback, null);

  db.prepare('DELETE FROM counters').run();
  assert.equal((await rate(env, a.id, { value: -1, reason: 'Too long' })).status, 200);
  assert.equal((await call(env, 'DELETE', '/api/conversations/c1', { as: 'uA' })).status, 200);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM messages WHERE feedback IS NOT NULL').get().n, 0);
});

test('feedback (qa-r3): invisible, bidi and separator characters are stripped from the reason', async () => {
  const { env, conv } = setup();
  conv('c1', 'uA');
  await chat(env, { content: 'zebra' });
  const [, a] = await visible(env);
  let r = await rate(env, a.id, { value: -1, reason: '\ufeffWrong\u202e date\u200b\u2028here\u2029\u2066x\u2069 \u00ad' });
  assert.equal(r.data.feedbackReason, 'Wrong date here x');
  r = await rate(env, a.id, { value: -1, reason: 'family \u{1F468}\u200d\u{1F469} ok\u200d' });
  assert.equal(r.data.feedbackReason, 'family \u{1F468}\u200d\u{1F469} ok', 'ZWJ inside an emoji stays, a stray one goes');
  r = await rate(env, a.id, { value: -1, reason: '\u200b\u202e\u2028 ' });
  assert.equal(r.data.feedbackReason, null, 'only invisible characters is no reason');
});

test('feedback (qa-r3): a hidden version cannot be rated and does not use the quota', async () => {
  const { env, db, conv } = setup();
  conv('c1', 'uA');
  await chat(env, { content: 'zebra' });
  const [, a] = await visible(env);
  db.prepare('UPDATE messages SET hidden = 1 WHERE id = ?').run(a.id);
  const r = await rate(env, a.id, { value: -1, reason: 'stale tab' });
  assert.equal(r.status, 409);
  assert.equal(r.data.error.code, 'HIDDEN_VERSION');
  assert.equal(db.prepare('SELECT feedback FROM messages WHERE id = ?').get(a.id).feedback, null);
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM counters WHERE k LIKE '%:feedback'").get().n, 0);
});

// ---------- review (qa-r2) ----------
// Hold the first model call until release(), so a second request can run while the first is generating.
function gateFirstCall(env, outcome) {
  const base = env.AI.run.bind(env.AI);
  let release, started;
  const gate = new Promise((r) => { release = r; });
  const hit = new Promise((r) => { started = r; });
  let first = true;
  env.AI.run = async (...a) => {
    if (!first) return base(...a);
    first = false;
    started();
    await gate;
    if (outcome === 'fail') throw new Error('model down');
    return { response: 'Slow reply' };
  };
  return { release, hit };
}

test('feedback on another user\'s message is 404 and changes nothing', async () => {
  const { env, db, conv } = setup();
  conv('c1', 'uA');
  await chat(env, { content: 'zebra' });
  const [, a] = await visible(env);
  assert.equal((await rate(env, a.id, { value: -1, reason: 'x' }, 'uB')).status, 404);
  assert.equal(db.prepare('SELECT feedback FROM messages WHERE id = ?').get(a.id).feedback, null);
});

test('editMessageId together with regenerate is rejected and hides nothing', async () => {
  const { env, conv } = setup();
  conv('c1', 'uA');
  await chat(env, { content: 'zebra' });
  const [u] = await visible(env);
  assert.equal((await chat(env, { regenerate: true, editMessageId: u.id, content: 'x' })).status, 400);
  assert.deepEqual(brief(await visible(env)), [['user', 'zebra', null], ['assistant', 'Reply 1', null]]);
});

test('share page shows only the visible version', async () => {
  const { env, conv } = setup();
  conv('c1', 'uA');
  await chat(env, { content: 'zebra' });
  await chat(env, { regenerate: true });
  const s = await call(env, 'POST', '/api/conversations/c1/share', { as: 'uA', body: {} });
  assert.equal(s.status, 201);
  const page = await call(env, 'GET', new URL(s.data.url).pathname);
  assert.equal(page.status, 200);
  assert.match(page.text, /Reply 2/);
  assert.doesNotMatch(page.text, /Reply 1/);
});

test('concurrent regenerates leave one visible reply', async () => {
  const { env, conv } = setup();
  conv('c1', 'uA');
  await chat(env, { content: 'zebra' });
  const g = gateFirstCall(env, 'ok');
  const slow = chat(env, { regenerate: true });
  await g.hit;
  assert.equal((await chat(env, { regenerate: true })).status, 200);
  g.release();
  await slow;
  const ms = await visible(env);
  assert.equal(ms.filter((m) => m.role === 'assistant').length, 1);
  assert.deepEqual(brief(ms).map((x) => x.slice(0, 2)), [['user', 'zebra'], ['assistant', 'Slow reply']]);
});

test('a failed regenerate does not restore its reply over a newer one', async () => {
  const { env, conv } = setup();
  conv('c1', 'uA');
  await chat(env, { content: 'zebra' });
  const g = gateFirstCall(env, 'fail');
  const slow = chat(env, { regenerate: true });
  await g.hit;
  assert.equal((await chat(env, { regenerate: true })).status, 200);
  env.AI.fail = true; // the fallback model must fail too
  g.release();
  assert.match((await slow).text, /"t":"err"/);
  const ms = await visible(env);
  assert.equal(ms.filter((m) => m.role === 'assistant').length, 1);
  assert.doesNotMatch(JSON.stringify(brief(ms)), /Reply 1/);
});
