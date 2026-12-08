// node:test suite for share links, export and clear-all. Run: node --test worker/tests/
// Named *.node-test.mjs so the repo-root `vitest run` default include does not pick it up.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';

globalThis.__ASSETS = {};
globalThis.__BUILD = 'test';
await import('../public/md.js'); // the bundle prepends md.js, which defines globalThis.QuantyMD
const { default: worker } = await import('../src/worker.js');

const schema = readFileSync(new URL('../schema.sql', import.meta.url), 'utf8');
const sha = (s) => createHash('sha256').update(s).digest('hex');
const TOK = { uA: 'tokenA'.padEnd(40, 'a'), uB: 'tokenB'.padEnd(40, 'b') };

// Minimal D1 shim over node:sqlite.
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

// Minimal R2 shim with key-based cursors, like the real API.
function r2(keys = []) {
  const m = new Map(keys.map((k) => [k, 'x']));
  return {
    map: m,
    async put(k, v) { m.set(k, v); },
    async get(k) { return m.has(k) ? { body: m.get(k) } : null; },
    async head(k) { return m.has(k) ? { key: k } : null; },
    async delete(k) { for (const x of [].concat(k)) m.delete(x); },
    async list({ prefix = '', cursor, limit = 1000 } = {}) {
      const all = [...m.keys()].filter((k) => k.startsWith(prefix) && (!cursor || k > cursor)).sort();
      const page = all.slice(0, limit);
      const truncated = all.length > limit;
      return { objects: page.map((key) => ({ key })), truncated, cursor: truncated ? page[page.length - 1] : undefined };
    },
  };
}

function setup(mediaKeys = []) {
  const db = new DatabaseSync(':memory:');
  db.exec('PRAGMA foreign_keys = ON');
  db.exec(schema);
  const t = Date.now() - 60_000;
  for (const id of ['uA', 'uB']) {
    db.prepare('INSERT INTO users (id, quantmail_user_id, handle, email, display_name, settings, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
      .run(id, 'qm_' + id, id.toLowerCase(), id + '@x.test', 'User ' + id, '{"tone":"brief"}', t, t);
    db.prepare('INSERT INTO sessions (token_hash, user_id, created_at, expires_at) VALUES (?, ?, ?, ?)').run(sha(TOK[id]), id, t, Date.now() + 86_400_000);
  }
  let n = 0;
  const conv = (id, user, title = 'Chat ' + id) => {
    db.prepare('INSERT INTO conversations (id, user_id, title, model, pinned, created_at, updated_at) VALUES (?, ?, ?, ?, 0, ?, ?)').run(id, user, title, 'pro', t, t);
    return id;
  };
  const msg = (cid, role, content, { at = t + ++n, attachments = null } = {}) => {
    db.prepare('INSERT INTO messages (id, conversation_id, role, content, model, attachments, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
      .run('m_' + cid + '_' + ++n, cid, role, content, 'pro', attachments && JSON.stringify(attachments), at);
  };
  const env = { DB: d1(db), MEDIA: r2(mediaKeys) };
  return { db, env, conv, msg, count: (sql, ...p) => db.prepare(sql).get(...p).n };
}

async function call(env, method, path, { as, body, csrf = true } = {}) {
  const headers = {};
  if (as) headers.cookie = `__Host-qs=${TOK[as]}`;
  if (method !== 'GET' && method !== 'HEAD' && csrf) headers['x-quanty'] = '1';
  let b;
  if (body !== undefined) { headers['content-type'] = 'application/json'; b = JSON.stringify(body); }
  const ctx = { pending: [], waitUntil(p) { this.pending.push(p); } };
  const res = await worker.fetch(new Request('https://q.test' + path, { method, headers, body: b }), env, ctx);
  await Promise.all(ctx.pending);
  return res;
}
const tokenOf = (url) => new URL(url).pathname.slice(3);

test('owner creates a link; the public page renders an escaped read-only snapshot', async () => {
  const { env, conv, msg } = setup();
  const c = conv('c_a1', 'uA', '<b>Plan</b>');
  msg(c, 'user', 'hi <script>alert(1)</script>');
  msg(c, 'assistant', 'Sure **bold** <img src=x onerror=alert(1)>\n\n```js\nconsole.log(1)\n```');
  msg(c, 'user', 'see file', { attachments: [{ key: 'u/uA/f1', name: 'secret.pdf', type: 'application/pdf', size: 10 }] });

  const res = await call(env, 'POST', `/api/conversations/${c}/share`, { as: 'uA', body: {} });
  assert.equal(res.status, 201);
  const { url, createdAt } = await res.json();
  assert.match(url, /^https:\/\/q\.test\/s\/[A-Za-z0-9_-]{32}$/);
  assert.equal(typeof createdAt, 'number');

  // Added after the link was created: not part of the snapshot.
  msg(c, 'assistant', 'LATER MESSAGE', { at: Date.now() + 10_000 });

  const page = await call(env, 'GET', new URL(url).pathname);
  assert.equal(page.status, 200);
  assert.match(page.headers.get('content-security-policy'), /default-src 'none'/);
  assert.match(page.headers.get('content-security-policy'), /frame-ancestors 'none'/);
  assert.equal(page.headers.get('x-robots-tag'), 'noindex, nofollow');
  assert.equal(page.headers.get('referrer-policy'), 'no-referrer');
  assert.equal(page.headers.get('cache-control'), 'no-store');
  const html = await page.text();
  assert.ok(!html.includes('<script>alert'), 'user text is escaped');
  assert.ok(html.includes('&lt;script&gt;alert(1)&lt;/script&gt;'));
  assert.ok(!/<img src=x/i.test(html), 'assistant HTML is escaped');
  assert.ok(html.includes('&lt;b&gt;Plan&lt;/b&gt;'), 'title is escaped');
  assert.ok(html.includes('<strong>bold</strong>'), 'markdown is rendered');
  assert.ok(html.replace(/<[^>]+>/g, '').includes('console.log(1)'));
  assert.ok(!html.includes('code-acts') && !html.includes('<button'), 'no app-only buttons');
  assert.ok(html.includes('File attached (not shared)'));
  assert.ok(!html.includes('secret.pdf') && !html.includes('u/uA/'), 'attachment names and keys are not leaked');
  assert.ok(!html.includes('LATER MESSAGE'), 'snapshot excludes later messages');
  assert.ok(!html.includes('uA@x.test'), 'owner email is not leaked');

  const st = await (await call(env, 'GET', `/api/conversations/${c}/share`, { as: 'uA' })).json();
  assert.deepEqual(st, { active: true, createdAt });
});

test('share endpoints return 404 for another user\'s chat', async () => {
  const { env, conv, count } = setup();
  const c = conv('c_a2', 'uA');
  for (const method of ['POST', 'GET', 'DELETE']) {
    const res = await call(env, method, `/api/conversations/${c}/share`, { as: 'uB', body: method === 'POST' ? {} : undefined });
    assert.equal(res.status, 404, method);
  }
  assert.equal(count('SELECT COUNT(*) AS n FROM shares'), 0);
});

test('revoked, replaced, unknown and malformed tokens all return 404', async () => {
  const { env, conv } = setup();
  const c = conv('c_a3', 'uA');
  const first = (await (await call(env, 'POST', `/api/conversations/${c}/share`, { as: 'uA', body: {} })).json()).url;
  const second = (await (await call(env, 'POST', `/api/conversations/${c}/share`, { as: 'uA', body: {} })).json()).url;
  assert.notEqual(first, second);
  assert.equal((await call(env, 'GET', '/s/' + tokenOf(first))).status, 404, 'a new link replaces the old one');
  assert.equal((await call(env, 'GET', '/s/' + tokenOf(second))).status, 200);

  const rv = await call(env, 'DELETE', `/api/conversations/${c}/share`, { as: 'uA' });
  assert.deepEqual(await rv.json(), { ok: true, revoked: 1 });
  const gone = await call(env, 'GET', '/s/' + tokenOf(second));
  assert.equal(gone.status, 404);
  assert.match(await gone.text(), /This link is not available/);
  assert.deepEqual(await (await call(env, 'GET', `/api/conversations/${c}/share`, { as: 'uA' })).json(), { active: false, createdAt: null });

  assert.equal((await call(env, 'GET', '/s/' + 'A'.repeat(32))).status, 404);
  assert.equal((await call(env, 'GET', '/s/short')).status, 404);
  assert.equal((await call(env, 'GET', '/s/' + '%3Cx%3E'.repeat(4))).status, 404);
});

test('deleting a chat removes its share link', async () => {
  const { env, conv, count } = setup();
  const c = conv('c_a4', 'uA');
  const { url } = await (await call(env, 'POST', `/api/conversations/${c}/share`, { as: 'uA', body: {} })).json();
  assert.equal((await call(env, 'DELETE', `/api/conversations/${c}`, { as: 'uA' })).status, 200);
  assert.equal(count('SELECT COUNT(*) AS n FROM shares'), 0, 'FK cascade');
  assert.equal((await call(env, 'GET', '/s/' + tokenOf(url))).status, 404);
});

test('mutating requests need the CSRF header and a session', async () => {
  const { env, conv } = setup();
  const c = conv('c_a5', 'uA');
  assert.equal((await call(env, 'POST', `/api/conversations/${c}/share`, { as: 'uA', body: {}, csrf: false })).status, 403);
  assert.equal((await call(env, 'DELETE', '/api/conversations', { as: 'uA', body: { confirm: 'DELETE' }, csrf: false })).status, 403);
  assert.equal((await call(env, 'POST', `/api/conversations/${c}/share`, { body: {} })).status, 401);
  assert.equal((await call(env, 'GET', '/api/export')).status, 401);
});

test('export returns only the caller\'s data without storage keys', async () => {
  const { env, conv, msg } = setup();
  const a = conv('c_a6', 'uA', 'Mine');
  msg(a, 'user', 'hello');
  msg(a, 'assistant', 'hi there', { attachments: [{ key: 'u/uA/img1', name: 'pic.jpg', type: 'image/jpeg', size: 5, generated: true }] });
  msg(conv('c_b6', 'uB', 'Theirs'), 'user', 'other user secret');

  const res = await call(env, 'GET', '/api/export', { as: 'uA' });
  assert.equal(res.status, 200);
  assert.match(res.headers.get('content-disposition'), /^attachment; filename="quanty-export-\d{4}-\d{2}-\d{2}\.json"$/);
  assert.equal(res.headers.get('cache-control'), 'no-store');
  const text = await res.text();
  const data = JSON.parse(text);
  assert.equal(data.account.handle, 'ua');
  assert.deepEqual(data.settings, { tone: 'brief' });
  assert.equal(data.conversations.length, 1);
  assert.equal(data.conversations[0].title, 'Mine');
  assert.deepEqual(data.conversations[0].messages.map((m) => m.role), ['user', 'assistant']);
  assert.deepEqual(data.conversations[0].messages[1].attachments, [{ name: 'pic.jpg', type: 'image/jpeg', size: 5, generated: true }]);
  assert.ok(!text.includes('other user secret') && !text.includes('u/uA/'));
});

test('clear-all needs typed confirmation and only touches the caller\'s data', async () => {
  const keys = ['u/uB/keep1', 'u/uB/keep2'];
  for (let i = 0; i < 1205; i++) keys.push(`u/uA/f${String(i).padStart(5, '0')}`); // spans two R2 list pages
  const { env, conv, msg, count } = setup(keys);
  const a1 = conv('c_a7', 'uA');
  const a2 = conv('c_a8', 'uA');
  msg(a1, 'user', 'x');
  msg(a2, 'user', 'y');
  const b = conv('c_b7', 'uB');
  msg(b, 'user', 'z');
  await call(env, 'POST', `/api/conversations/${a1}/share`, { as: 'uA', body: {} });
  const bShare = (await (await call(env, 'POST', `/api/conversations/${b}/share`, { as: 'uB', body: {} })).json()).url;

  const bad = await call(env, 'DELETE', '/api/conversations', { as: 'uA', body: { confirm: 'delete' } });
  assert.equal(bad.status, 400);
  assert.equal((await bad.json()).error.code, 'CONFIRM_REQUIRED');
  assert.equal(count('SELECT COUNT(*) AS n FROM conversations'), 3);

  const res = await call(env, 'DELETE', '/api/conversations', { as: 'uA', body: { confirm: 'DELETE' } });
  assert.deepEqual(await res.json(), { ok: true, deleted: 2 });
  assert.equal(count('SELECT COUNT(*) AS n FROM conversations WHERE user_id = ?', 'uA'), 0);
  assert.equal(count('SELECT COUNT(*) AS n FROM messages m JOIN conversations c ON c.id = m.conversation_id WHERE c.user_id = ?', 'uA'), 0);
  assert.equal(count('SELECT COUNT(*) AS n FROM shares WHERE user_id = ?', 'uA'), 0);
  assert.equal(count('SELECT COUNT(*) AS n FROM conversations WHERE user_id = ?', 'uB'), 1);
  assert.equal(count('SELECT COUNT(*) AS n FROM messages WHERE conversation_id = ?', b), 1);
  assert.deepEqual([...env.MEDIA.map.keys()].sort(), ['u/uB/keep1', 'u/uB/keep2']);
  assert.equal((await call(env, 'GET', '/s/' + tokenOf(bShare))).status, 200, 'other user\'s link still works');
});
