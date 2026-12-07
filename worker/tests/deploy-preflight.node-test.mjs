// node:test suite for the deploy preflight (R3-3 in the parity ledger): required secrets and the
// --no-admins delete are checked before the upload, and any failure stops the deploy.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { preflight, PreflightError } from '../scripts/deploy-preflight.mjs';

const API = 'https://api.test/accounts/a/workers/scripts/quanti';
const withAdmins = { bindings: [{ type: 'secret_text', name: 'ADMIN_EMAILS', text: 'x' }] };
const noAdminsMeta = { bindings: [{ type: 'ai', name: 'AI' }] };

function fakeCf(routes) {
  const calls = [];
  const cf = async (method, url) => {
    calls.push(`${method} ${url.slice(API.length) || '/'}`);
    const r = routes[`${method} ${url.slice(API.length)}`];
    if (!r) throw new Error('unexpected ' + method + ' ' + url);
    const [status, j] = r;
    return { status, ok: status >= 200 && status < 300 && j?.success !== false, j };
  };
  return { cf, calls };
}
const secrets = (...names) => [200, { success: true, result: names.map((name) => ({ name, type: 'secret_text' })) }];

test('passes when CONNECTOR_KEK exists and ADMIN_EMAILS is bound', async () => {
  const { cf, calls } = fakeCf({ 'GET /secrets': secrets('CONNECTOR_KEK', 'ADMIN_EMAILS') });
  const log = await preflight({ cf, api: API, noAdmins: false, metadata: withAdmins });
  assert.deepEqual(calls, ['GET /secrets']);
  assert.match(log.join('\n'), /CONNECTOR_KEK/);
});

test('refuses when CONNECTOR_KEK is missing', async () => {
  const { cf } = fakeCf({ 'GET /secrets': secrets('ADMIN_EMAILS') });
  await assert.rejects(preflight({ cf, api: API, noAdmins: false, metadata: withAdmins }), (e) => e instanceof PreflightError && /CONNECTOR_KEK/.test(e.message));
});

test('refuses when the secrets list cannot be read', async () => {
  for (const r of [[403, { success: false, errors: [{ code: 10000, message: 'Authentication error' }] }], [200, { success: true, result: null }]]) {
    const { cf } = fakeCf({ 'GET /secrets': r });
    await assert.rejects(preflight({ cf, api: API, noAdmins: false, metadata: withAdmins }), PreflightError);
  }
});

test('--no-admins deletes ADMIN_EMAILS before the upload and refuses if the delete fails', async () => {
  let f = fakeCf({ 'GET /secrets': secrets('CONNECTOR_KEK', 'ADMIN_EMAILS'), 'DELETE /secrets/ADMIN_EMAILS': [200, { success: true }] });
  await preflight({ cf: f.cf, api: API, noAdmins: true, metadata: noAdminsMeta });
  assert.deepEqual(f.calls, ['GET /secrets', 'DELETE /secrets/ADMIN_EMAILS']);

  f = fakeCf({ 'GET /secrets': secrets('CONNECTOR_KEK', 'ADMIN_EMAILS'), 'DELETE /secrets/ADMIN_EMAILS': [404, { success: false }] });
  await preflight({ cf: f.cf, api: API, noAdmins: true, metadata: noAdminsMeta });

  f = fakeCf({ 'GET /secrets': secrets('CONNECTOR_KEK', 'ADMIN_EMAILS'), 'DELETE /secrets/ADMIN_EMAILS': [500, { success: false, errors: [{ code: 1, message: 'down' }] }] });
  await assert.rejects(preflight({ cf: f.cf, api: API, noAdmins: true, metadata: noAdminsMeta }), (e) => e instanceof PreflightError && /Nothing was uploaded/.test(e.message));

  f = fakeCf({ 'GET /secrets': secrets('CONNECTOR_KEK') });
  await preflight({ cf: f.cf, api: API, noAdmins: true, metadata: noAdminsMeta });
  assert.deepEqual(f.calls, ['GET /secrets'], 'no delete when there is nothing to delete');
});

test('refuses inconsistent admin options', async () => {
  const { cf } = fakeCf({ 'GET /secrets': secrets('CONNECTOR_KEK') });
  await assert.rejects(preflight({ cf, api: API, noAdmins: true, metadata: withAdmins }), PreflightError);
  await assert.rejects(preflight({ cf, api: API, noAdmins: false, metadata: noAdminsMeta }), PreflightError);
});

test('deploy.mjs runs the preflight before the upload and after --dry exits', () => {
  const src = readFileSync(new URL('../scripts/deploy.mjs', import.meta.url), 'utf8');
  const dry = src.indexOf('if (DRY) process.exit(0)');
  const pre = src.indexOf('await preflight(');
  const put = src.indexOf("cf('PUT', API, form)");
  assert.ok(dry > 0 && pre > dry && put > pre, 'order: dry exit, preflight, upload');
  assert.ok(!/cf\('DELETE'/.test(src.slice(put)), 'no secret delete after the upload');
});
