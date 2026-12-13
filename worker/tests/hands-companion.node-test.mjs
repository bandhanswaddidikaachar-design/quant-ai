// node:test suite for D1-backed Quanti Hands Companion API & UI in worker/.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';

const pub = (f) => readFileSync(new URL('../public/' + f, import.meta.url), 'utf8');
const html = pub('index.html');
const app = pub('app.js');
const css = pub('app.css');
const schema = readFileSync(new URL('../schema.sql', import.meta.url), 'utf8');
const migration = readFileSync(new URL('../migrations/0009_hands_companion.sql', import.meta.url), 'utf8');

globalThis.__ASSETS = {
  '/index.html': { t: 'text/html; charset=utf-8', b: html },
  '/app.css': { t: 'text/css; charset=utf-8', b: css },
  '/app.js': { t: 'text/javascript; charset=utf-8', b: app },
};
globalThis.__BUILD = 'test-hands';
await import('../public/md.js');
const { default: worker } = await import('../src/worker.js');

const sha = (s) => createHash('sha256').update(s).digest('hex');
const TOK = { uA: 'handsA'.padEnd(40, 'a'), uB: 'handsB'.padEnd(40, 'b') };

function makeD1(db) {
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

function setup() {
  const db = new DatabaseSync(':memory:');
  db.exec('PRAGMA foreign_keys = ON');
  db.exec(schema);
  db.exec(migration); // verifies idempotency on top of schema.sql
  const t = Date.now() - 60_000;
  for (const id of ['uA', 'uB']) {
    db.prepare("INSERT INTO users (id, quantmail_user_id, handle, email, display_name, settings, created_at, updated_at) VALUES (?, ?, ?, ?, ?, '{}', ?, ?)")
      .run(id, 'qm_' + id, id.toLowerCase(), id + '@x.test', 'User ' + id, t, t);
    db.prepare('INSERT INTO sessions (token_hash, user_id, created_at, expires_at) VALUES (?, ?, ?, ?)')
      .run(sha(TOK[id]), id, t, Date.now() + 86_400_000);
  }
  const env = {
    DB: makeD1(db),
    MEDIA: { async list() { return { objects: [], truncated: false }; }, async delete() {} },
  };
  async function call(method, path, { as, body, csrf = true, headers = {} } = {}) {
    const h = { ...headers };
    if (as) h.cookie = `__Host-qs=${TOK[as]}`;
    if (method !== 'GET' && method !== 'HEAD' && csrf) h['x-quanty'] = '1';
    let b;
    if (body !== undefined) { h['content-type'] = 'application/json'; b = JSON.stringify(body); }
    const ctx = { pending: [], waitUntil(p) { this.pending.push(p); } };
    const res = await worker.fetch(new Request('https://ai.quantrinity.in' + path, { method, headers: h, body: b }), env, ctx);
    await Promise.all(ctx.pending);
    const text = await res.text();
    let data = null;
    try { data = JSON.parse(text); } catch { /* non-json */ }
    return { status: res.status, data, text };
  }
  return { db, env, call };
}

test('anonymous requests to all /api/hands/* routes fail closed with 401; mutations require CSRF header', async () => {
  const { call } = setup();
  const routes = [
    ['GET', '/api/hands/overview', undefined],
    ['PUT', '/api/hands/persona', { agentName: 'Quanty' }],
    ['POST', '/api/hands/devices/pair', { name: 'Phone', platform: 'android', allowedPackages: [] }],
    ['DELETE', '/api/hands/devices/hd_1', undefined],
    ['POST', '/api/hands/goals', { title: 'Inbox triage' }],
    ['PATCH', '/api/hands/goals/hg_1', { status: 'paused' }],
    ['DELETE', '/api/hands/goals/hg_1', undefined],
    ['POST', '/api/hands/approvals/ha_1/decide', { decision: 'approve' }],
  ];
  for (const [m, p, body] of routes) {
    const r = await call(m, p, { body });
    assert.equal(r.status, 401, `anon ${m} ${p}`);
  }
  const noCsrf = await call('PUT', '/api/hands/persona', { as: 'uA', body: { agentName: 'Nova' }, csrf: false });
  assert.equal(noCsrf.status, 403);
  assert.equal(noCsrf.data.error.code, 'CSRF');
});

test('persona update, device pairing/revocation, goal CRUD, and approval fail-closed decisions', async () => {
  const { db, call } = setup();

  // Default overview
  let ov = await call('GET', '/api/hands/overview', { as: 'uA' });
  assert.equal(ov.status, 200);
  assert.equal(ov.data.persona.agentName, 'Quanty');
  assert.equal(ov.data.persona.voiceId, 'warm');
  assert.equal(ov.data.persona.proactiveMode, false);
  assert.deepEqual(ov.data.devices, []);
  assert.deepEqual(ov.data.goals, []);
  assert.deepEqual(ov.data.approvals, []);

  // Persona update + validation
  assert.equal((await call('PUT', '/api/hands/persona', { as: 'uA', body: { voiceId: 'evil-gpl' } })).status, 400);
  assert.equal((await call('PUT', '/api/hands/persona', { as: 'uA', body: { agentName: '   ' } })).status, 400);
  const pRes = await call('PUT', '/api/hands/persona', {
    as: 'uA',
    body: { agentName: 'Quanty Ops', voiceId: 'crisp', rolePrompt: 'Assist safely.', proactiveMode: true },
  });
  assert.equal(pRes.status, 200);
  assert.equal(pRes.data.persona.agentName, 'Quanty Ops');
  assert.equal(pRes.data.persona.voiceId, 'crisp');
  assert.equal(pRes.data.persona.rolePrompt, 'Assist safely.');
  assert.equal(pRes.data.persona.proactiveMode, true);

  // Pair devices (android, desktop, ios) + invalid inputs
  assert.equal((await call('POST', '/api/hands/devices/pair', { as: 'uA', body: { name: 'Bad', platform: 'toaster' } })).status, 400);
  assert.equal((await call('POST', '/api/hands/devices/pair', { as: 'uA', body: { name: 'Bad', platform: 'android', allowedPackages: ['bad pkg!'] } })).status, 400);

  const phone = await call('POST', '/api/hands/devices/pair', {
    as: 'uA',
    body: { name: 'Pixel 9', platform: 'android', allowedPackages: ['in.quantrinity.mail', 'com.whatsapp', 'in.quantrinity.mail'] },
  });
  assert.equal(phone.status, 201);
  assert.match(phone.data.device.id, /^hd_[a-f0-9]{23}$/);
  assert.match(phone.data.device.pairingCode, /^[A-Z2-9]{6}$/);
  assert.deepEqual(phone.data.device.allowedPackages, ['in.quantrinity.mail', 'com.whatsapp']);

  const desk = await call('POST', '/api/hands/devices/pair', {
    as: 'uA',
    body: { name: 'Workstation', platform: 'desktop', allowedPackages: [] },
  });
  assert.equal(desk.status, 201);

  // Goals CRUD
  const g1 = await call('POST', '/api/hands/goals', { as: 'uA', body: { title: 'Summarize mail', schedule: 'every 30m' } });
  assert.equal(g1.status, 201);
  assert.equal(g1.data.goal.status, 'active');
  const gid = g1.data.goal.id;

  const gPatch = await call('PATCH', `/api/hands/goals/${gid}`, { as: 'uA', body: { status: 'paused', title: 'Summarize QuantMail' } });
  assert.equal(gPatch.status, 200);
  assert.equal(gPatch.data.goal.status, 'paused');
  assert.equal(gPatch.data.goal.title, 'Summarize QuantMail');

  // Seed pending approval for uA
  const t = Date.now();
  db.prepare("INSERT INTO hands_approvals (id, user_id, device_id, action_kind, summary, status, created_at) VALUES ('ha_1', 'uA', ?, 'send', 'Send message via QuantMail', 'pending', ?)")
    .run(phone.data.device.id, t);
  db.prepare("INSERT INTO hands_approvals (id, user_id, device_id, action_kind, summary, status, created_at) VALUES ('ha_2', 'uA', ?, 'shell_write', 'Write config file', 'pending', ?)")
    .run(desk.data.device.id, t + 1);

  // Bad decision rejected fail-closed
  assert.equal((await call('POST', '/api/hands/approvals/ha_1/decide', { as: 'uA', body: { decision: 'maybe' } })).status, 400);

  // Approve ha_1 and deny ha_2; second decision fails with 409 ALREADY_DECIDED
  const ap1 = await call('POST', '/api/hands/approvals/ha_1/decide', { as: 'uA', body: { decision: 'approve' } });
  assert.equal(ap1.status, 200);
  assert.equal(ap1.data.approval.status, 'approved');
  assert.ok(ap1.data.approval.decidedAt > 0);
  const ap1Again = await call('POST', '/api/hands/approvals/ha_1/decide', { as: 'uA', body: { decision: 'deny' } });
  assert.equal(ap1Again.status, 409);
  assert.equal(ap1Again.data.error.code, 'ALREADY_DECIDED');

  const ap2 = await call('POST', '/api/hands/approvals/ha_2/decide', { as: 'uA', body: { decision: 'deny' } });
  assert.equal(ap2.status, 200);
  assert.equal(ap2.data.approval.status, 'denied');

  // Revoke phone device immediately
  const rev = await call('DELETE', `/api/hands/devices/${phone.data.device.id}`, { as: 'uA' });
  assert.equal(rev.status, 200);
  assert.equal((await call('DELETE', `/api/hands/devices/${phone.data.device.id}`, { as: 'uA' })).status, 404);

  // Delete goal
  assert.equal((await call('DELETE', `/api/hands/goals/${gid}`, { as: 'uA' })).status, 200);
  assert.equal((await call('DELETE', `/api/hands/goals/${gid}`, { as: 'uA' })).status, 404);

  // Final overview check
  ov = await call('GET', '/api/hands/overview', { as: 'uA' });
  assert.equal(ov.data.devices.length, 1);
  assert.equal(ov.data.devices[0].id, desk.data.device.id);
  assert.equal(ov.data.goals.length, 0);
  assert.equal(ov.data.approvals.length, 2);
});

test('strict tenant isolation across two users and account delete cleanup', async () => {
  const { db, call } = setup();
  const dA = (await call('POST', '/api/hands/devices/pair', { as: 'uA', body: { name: 'A Phone', platform: 'android', allowedPackages: ['a.b'] } })).data.device.id;
  const gA = (await call('POST', '/api/hands/goals', { as: 'uA', body: { title: 'A Goal' } })).data.goal.id;
  db.prepare("INSERT INTO hands_approvals (id, user_id, device_id, action_kind, summary, status, created_at) VALUES ('ha_a', 'uA', ?, 'tap', 'Tap OK', 'pending', ?)")
    .run(dA, Date.now());
  await call('PUT', '/api/hands/persona', { as: 'uA', body: { agentName: 'SecretAgent' } });

  // uB sees nothing of uA and gets 404 on every cross-user mutation
  const ovB = await call('GET', '/api/hands/overview', { as: 'uB' });
  assert.equal(ovB.data.persona.agentName, 'Quanty');
  assert.equal(ovB.data.devices.length, 0);
  assert.equal(ovB.data.goals.length, 0);
  assert.equal(ovB.data.approvals.length, 0);

  assert.equal((await call('DELETE', `/api/hands/devices/${dA}`, { as: 'uB' })).status, 404);
  assert.equal((await call('PATCH', `/api/hands/goals/${gA}`, { as: 'uB', body: { status: 'paused' } })).status, 404);
  assert.equal((await call('DELETE', `/api/hands/goals/${gA}`, { as: 'uB' })).status, 404);
  assert.equal((await call('POST', '/api/hands/approvals/ha_a/decide', { as: 'uB', body: { decision: 'approve' } })).status, 404);

  // Also add data for uB, delete uA's account, verify uA's hands_* rows are gone and uB's remain
  await call('POST', '/api/hands/devices/pair', { as: 'uB', body: { name: 'B Desk', platform: 'desktop', allowedPackages: [] } });
  assert.equal((await call('DELETE', '/api/account', { as: 'uA', body: { confirm: 'uA@x.test' } })).status, 200);
  for (const tbl of ['hands_persona', 'hands_devices', 'hands_goals', 'hands_approvals']) {
    assert.equal(db.prepare(`SELECT COUNT(*) AS n FROM ${tbl} WHERE user_id = 'uA'`).get().n, 0, `${tbl} cleaned for uA`);
  }
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM hands_devices WHERE user_id = 'uB'").get().n, 1);
});

test('UI & CSP compliance: Hands & Devices tab, zero inline style=, updated QuantZing link, no innerHTML', () => {
  assert.ok(!/\sstyle\s*=/i.test(html), 'index.html must remain free of inline style attributes');
  assert.match(html, /id="stTab-hands"[^>]*data-tab="hands"/);
  assert.match(html, />Hands &amp; Devices</);
  for (const id of ['stHandsAgentName', 'stHandsVoice', 'stHandsRolePrompt', 'stHandsProactive', 'stHandsDevName', 'stHandsDevPlatform', 'stHandsDevPackages', 'stHandsPairBtn', 'stHandsDevices', 'stHandsGoalTitle', 'stHandsGoalSchedule', 'stHandsGoalAdd', 'stHandsGoals', 'stHandsApprovals']) {
    assert.ok(html.includes(`id="${id}"`), `index.html missing #${id}`);
  }
  assert.ok(html.includes('href="https://quantzing.quantrinity.in"'), 'QuantZing footer link updated');
  assert.ok(!html.includes('href="https://quantzing.in"'), 'old quantzing.in link removed');

  const handsSection = app.slice(app.indexOf('// ---------- hands & devices'), app.indexOf('// ---------- tool status'));
  assert.match(handsSection, /\/api\/hands\/overview/);
  assert.match(handsSection, /\/api\/hands\/persona/);
  assert.match(handsSection, /\/api\/hands\/devices\/pair/);
  assert.match(handsSection, /\/api\/hands\/goals/);
  assert.match(handsSection, /\/decide/);
  assert.ok(!handsSection.includes('innerHTML'), 'Hands UI must not use innerHTML');
  assert.ok(!handsSection.includes('insertAdjacentHTML'), 'Hands UI must not use insertAdjacentHTML');
});
