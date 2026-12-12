// node:test suite for S1-04 QuantID OIDC PKCE (S256) in quant-ai/worker.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';

globalThis.__ASSETS = {};
globalThis.__BUILD = 'test-oidc';
await import('../public/md.js');
const { default: worker } = await import('../src/worker.js');

const schema = readFileSync(new URL('../schema.sql', import.meta.url), 'utf8');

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
      try { const out = []; for (const s of stmts) out.push(await s.run()); db.exec('COMMIT'); return out; }
      catch (e) { db.exec('ROLLBACK'); throw e; }
    },
  };
}

function makeEnv(extra = {}) {
  const db = new DatabaseSync(':memory:');
  db.exec(schema);
  return { DB: d1(db), QUANTID_CLIENT_ID: 'quanty-ai', QUANTID_ISSUER: 'https://id.quantmail.in/oidc', ...extra };
}

test('S1-04: /api/auth/oidc/start fails closed with 503 when QUANTID_CLIENT_ID is unset', async () => {
  const env = makeEnv({ QUANTID_CLIENT_ID: '' });
  const res = await worker.fetch(new Request('https://ai.quantrinity.in/api/auth/oidc/start'), env, { waitUntil() {} });
  assert.equal(res.status, 503);
  const body = await res.json();
  assert.equal(body.error.code, 'OIDC_NOT_CONFIGURED');
});

test('S1-04: full OIDC PKCE S256 start -> callback exchange creates __Host-qs session and rejects state mismatch', async () => {
  const env = makeEnv();
  const startRes = await worker.fetch(new Request('https://ai.quantrinity.in/api/auth/oidc/start'), env, { waitUntil() {} });
  assert.equal(startRes.status, 302);
  const loc = new URL(startRes.headers.get('location'));
  assert.equal(loc.origin + loc.pathname, 'https://id.quantmail.in/oidc/auth');
  assert.equal(loc.searchParams.get('client_id'), 'quanty-ai');
  assert.equal(loc.searchParams.get('response_type'), 'code');
  assert.equal(loc.searchParams.get('code_challenge_method'), 'S256');
  const state = loc.searchParams.get('state');
  const challenge = loc.searchParams.get('code_challenge');
  assert.ok(state && challenge);

  const setCookie = startRes.headers.get('set-cookie') || '';
  const match = setCookie.match(/__Host-qoidc=([^;]+)/);
  assert.ok(match);
  const [cookieState, verifier] = match[1].split('.');
  assert.equal(cookieState, state);
  const expectedChallenge = createHash('sha256').update(verifier).digest('base64url');
  assert.equal(challenge, expectedChallenge);

  // State mismatch fails closed with 400
  const badStateRes = await worker.fetch(
    new Request('https://ai.quantrinity.in/auth/callback?code=abc&state=wrong', {
      headers: { cookie: `__Host-qoidc=${match[1]}` },
    }),
    env,
    { waitUntil() {} },
  );
  assert.equal(badStateRes.status, 400);

  // Valid callback exchanges code + verifier and creates session
  const origFetch = globalThis.fetch;
  let capturedVerifier = '';
  globalThis.fetch = async (u, init) => {
    const s = String(u);
    if (s === 'https://id.quantmail.in/oidc/token') {
      const form = new URLSearchParams(String(init.body));
      capturedVerifier = form.get('code_verifier') || '';
      return new Response(JSON.stringify({ access_token: 'oidc_tok_123' }), { status: 200, headers: { 'content-type': 'application/json' } });
    }
    if (s === 'https://id.quantmail.in/oidc/me') {
      return new Response(
        JSON.stringify({ sub: 'qm_user_99', email: 'alice@quantmail.in', preferred_username: 'alice', name: 'Alice Quant' }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      );
    }
    throw new Error(`unexpected fetch: ${s}`);
  };
  try {
    const cbRes = await worker.fetch(
      new Request(`https://ai.quantrinity.in/auth/callback?code=auth_code_1&state=${encodeURIComponent(state)}`, {
        headers: { cookie: `__Host-qoidc=${match[1]}` },
      }),
      env,
      { waitUntil() {} },
    );
    assert.equal(cbRes.status, 302);
    assert.equal(cbRes.headers.get('location'), '/');
    assert.equal(capturedVerifier, verifier);
    const cookies = cbRes.headers.getSetCookie ? cbRes.headers.getSetCookie().join(' | ') : (cbRes.headers.get('set-cookie') || '');
    assert.ok(cookies.includes('__Host-qs='));
    assert.ok(cookies.includes('__Host-qoidc=;'));

    const qsMatch = cookies.match(/__Host-qs=([^;]+)/);
    const meRes = await worker.fetch(
      new Request('https://ai.quantrinity.in/api/me', { headers: { cookie: `__Host-qs=${qsMatch[1]}` } }),
      env,
      { waitUntil() {} },
    );
    assert.equal(meRes.status, 200);
    const me = await meRes.json();
    assert.equal(me.user.email, 'alice@quantmail.in');
  } finally {
    globalThis.fetch = origFetch;
  }
});

test('S1-04: QUANTID_OIDC_ONLY=1 retires password proxy with 410 OIDC_REQUIRED', async () => {
  const env = makeEnv({ QUANTID_OIDC_ONLY: '1' });
  const res = await worker.fetch(
    new Request('https://ai.quantrinity.in/api/auth/login', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-quanty': '1', origin: 'https://ai.quantrinity.in' },
      body: JSON.stringify({ identifier: 'alice@quantmail.in', password: 'secret' }),
    }),
    env,
    { waitUntil() {} },
  );
  assert.equal(res.status, 410);
  const body = await res.json();
  assert.equal(body.error.code, 'OIDC_REQUIRED');
});
