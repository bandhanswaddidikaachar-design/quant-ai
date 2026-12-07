import { test } from 'node:test';
import assert from 'node:assert/strict';
import { checkOnline, formatChecks, opencodeVersion, parseVersion, runDoctor } from '../src/doctor.mjs';

const KEY = 'qk_live_abcdefghijklmnopqrstWXYZ';
const BASE = 'https://ai.quantrinity.in/v1';

function jsonResponse(status, body) {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => body,
  };
}

function baseOpts(overrides = {}) {
  return {
    env: { QUANTRINITY_API_KEY: KEY },
    platform: 'linux',
    nodeVersion: '24.7.0',
    find: () => '/usr/bin/opencode',
    getVersion: () => parseVersion('2.3.1'),
    configPath: '/home/u/.config/opencode/opencode.json',
    read: () => ({ exists: true, config: { providers: { quantrinity: { settings: { baseURL: BASE } } } } }),
    ...overrides,
  };
}

const status = (r, label) => r.checks.find((c) => c.label === label)?.status;

test('parseVersion reads semver from command output', () => {
  assert.deepEqual(parseVersion('opencode 2.3.1\n'), { major: 2, minor: 3, patch: 1, raw: '2.3.1' });
  assert.equal(parseVersion('unknown'), null);
});

test('opencodeVersion uses spawnSync and handles failures', () => {
  const calls = [];
  const ok = opencodeVersion('/usr/bin/opencode', {
    platform: 'linux',
    spawnSync: (cmd, args) => {
      calls.push([cmd, args]);
      return { status: 0, stdout: '2.0.4\n', stderr: '' };
    },
  });
  assert.equal(ok.raw, '2.0.4');
  assert.deepEqual(calls[0], ['/usr/bin/opencode', ['--version']]);
  assert.equal(opencodeVersion('x', { platform: 'linux', spawnSync: () => ({ status: 1 }) }), null);
  assert.equal(opencodeVersion('x', { platform: 'linux', spawnSync: () => ({ error: new Error('ENOENT') }) }), null);

  let seen;
  opencodeVersion('C:\\npm\\opencode.cmd', {
    platform: 'win32',
    env: {},
    spawnSync: (cmd, args, opts) => {
      seen = { cmd, args, opts };
      return { status: 0, stdout: '2.0.0' };
    },
  });
  assert.equal(seen.cmd, 'cmd.exe');
  assert.equal(seen.opts.windowsVerbatimArguments, true);
});

test('runDoctor passes on a complete setup', async () => {
  const r = await runDoctor(baseOpts());
  assert.equal(r.ok, true, formatChecks(r.checks));
  assert.ok(r.checks.every((c) => c.status === 'ok'));
  const text = formatChecks(r.checks);
  assert.ok(!text.includes(KEY));
  assert.match(text, /qk_live_\.\.\.WXYZ/);
});

test('runDoctor fails on old Node, missing OpenCode, missing or invalid key', async () => {
  assert.equal(status(await runDoctor(baseOpts({ nodeVersion: '18.19.0' })), 'Node.js'), 'fail');
  assert.equal(status(await runDoctor(baseOpts({ find: () => null })), 'OpenCode'), 'fail');

  const noKey = await runDoctor(baseOpts({ env: {} }));
  assert.equal(noKey.ok, false);
  assert.equal(status(noKey, 'QUANTRINITY_API_KEY'), 'fail');

  const badKey = await runDoctor(baseOpts({ env: { QUANTRINITY_API_KEY: 'qk_live_tooShort' } }));
  assert.equal(badKey.ok, false);
  assert.ok(!formatChecks(badKey.checks).includes('tooShort'));
});

test('runDoctor fails OpenCode older than 1.18.22', async () => {
  for (const old of ['1.0.9', '1.0.215', '1.1.9', '1.18.21']) {
    const r = await runDoctor(baseOpts({ getVersion: () => parseVersion(old) }));
    assert.equal(status(r, 'OpenCode'), 'fail', old);
    assert.equal(r.ok, false, old);
  }
});

test('runDoctor warns on safe OpenCode 1.x, unknown version, and config problems', async () => {
  assert.equal(status(await runDoctor(baseOpts({ getVersion: () => parseVersion('1.18.22') })), 'OpenCode'), 'warn');
  assert.equal(status(await runDoctor(baseOpts({ getVersion: () => null })), 'OpenCode'), 'warn');
  assert.equal(
    status(await runDoctor(baseOpts({ read: () => ({ exists: false, config: {} }) })), 'OpenCode config'),
    'warn',
  );
  assert.equal(
    status(await runDoctor(baseOpts({ read: () => ({ exists: true, config: {} }) })), 'OpenCode config'),
    'warn',
  );
  const stale = await runDoctor(
    baseOpts({
      read: () => ({ exists: true, config: { providers: { quantrinity: { settings: { baseURL: 'https://old/v1' } } } } }),
    }),
  );
  assert.equal(status(stale, 'OpenCode config'), 'warn');
  const broken = await runDoctor(
    baseOpts({
      read: () => {
        throw new Error('Cannot parse x');
      },
    }),
  );
  assert.equal(status(broken, 'OpenCode config'), 'fail');
});

test('runDoctor checks base URL and password env', async () => {
  const badBase = await runDoctor(baseOpts({ env: { QUANTRINITY_API_KEY: KEY, QUANTY_BASE_URL: 'http://evil.example' } }));
  assert.equal(status(badBase, 'API base URL'), 'fail');
  const legacyBase = await runDoctor(baseOpts({ env: { QUANTRINITY_API_KEY: KEY, QUANTI_BASE_URL: 'http://evil.example' } }));
  assert.equal(status(legacyBase, 'API base URL'), 'fail', 'pre-rebrand QUANTI_BASE_URL is still read');
  const weak = await runDoctor(baseOpts({ env: { QUANTRINITY_API_KEY: KEY, OPENCODE_SERVER_PASSWORD: 'short' } }));
  assert.equal(status(weak, 'Server password'), 'warn');
  assert.ok(!formatChecks(weak.checks).includes('short '));
});

test('runDoctor --online calls GET /v1/models with the bearer key (mocked)', async () => {
  const calls = [];
  const fetchImpl = async (url, init) => {
    calls.push({ url, init });
    return jsonResponse(200, { object: 'list', data: [{ id: 'quanty-pro' }, { id: 'quanty-code' }] });
  };
  const r = await runDoctor(baseOpts({ online: true, fetchImpl }));
  assert.equal(r.ok, true);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, `${BASE}/models`);
  assert.equal(calls[0].init.method, 'GET');
  assert.equal(calls[0].init.headers.Authorization, `Bearer ${KEY}`);
  assert.ok(calls[0].init.signal);
  assert.match(formatChecks(r.checks), /2 model\(s\)/);
});

test('runDoctor never calls fetch without --online', async () => {
  let called = false;
  await runDoctor(baseOpts({ fetchImpl: async () => { called = true; } }));
  assert.equal(called, false);
});

test('checkOnline reports auth errors, HTTP errors and network errors without the key', async () => {
  const denied = await checkOnline(BASE, KEY, { fetchImpl: async () => jsonResponse(401, {}) });
  assert.equal(denied.ok, false);
  assert.match(denied.detail, /rejected the key/);

  const down = await checkOnline(BASE, KEY, { fetchImpl: async () => jsonResponse(503, {}) });
  assert.match(down.detail, /HTTP 503/);

  const notJson = await checkOnline(BASE, KEY, {
    fetchImpl: async () => ({ ok: true, status: 200, json: async () => { throw new Error('x'); } }),
  });
  assert.match(notJson.detail, /not JSON/);

  const leaky = await checkOnline(BASE, KEY, {
    fetchImpl: async () => {
      throw new Error(`connect failed for Bearer ${KEY}`);
    },
  });
  assert.equal(leaky.ok, false);
  assert.ok(!leaky.detail.includes(KEY));

  const timeout = await checkOnline(BASE, KEY, {
    fetchImpl: async () => {
      const e = new Error('aborted');
      e.name = 'TimeoutError';
      throw e;
    },
  });
  assert.match(timeout.detail, /no response/);
});

test('online check is skipped when the key is invalid', async () => {
  let called = false;
  const r = await runDoctor(
    baseOpts({ env: {}, online: true, fetchImpl: async () => { called = true; } }),
  );
  assert.equal(called, false);
  assert.equal(status(r, 'API reachability'), 'fail');
});
