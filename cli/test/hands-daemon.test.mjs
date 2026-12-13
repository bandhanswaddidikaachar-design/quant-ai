import { test } from 'node:test';
import assert from 'node:assert/strict';
import { QuantiDesktopHandsDaemon, DESKTOP_CAPABILITIES } from '../src/hands-daemon.mjs';

function jsonResponse(body, status = 200) {
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: { get: (name) => (String(name).toLowerCase() === 'content-type' ? 'application/json' : null) },
    async json() {
      return body;
    },
    async text() {
      return JSON.stringify(body);
    },
  };
}

function baseOptions(overrides = {}) {
  return {
    baseUrl: 'https://ai.example.test',
    tenantId: 'tenant_1',
    ownerId: 'owner_1',
    name: 'Test PC',
    alias: 'pc',
    fetchImpl: async () => {
      throw new Error('fetch not configured for this test');
    },
    execImpl: async () => {
      throw new Error('exec must not run');
    },
    now: () => new Date('2026-01-02T03:04:05.000Z'),
    ...overrides,
  };
}

test('pair() posts desktop capabilities and stores the device id', async () => {
  let pairBody;
  let pairUrl;
  let pairMethod;
  const fetchImpl = async (url, init) => {
    pairUrl = url;
    pairMethod = init?.method;
    pairBody = JSON.parse(init.body);
    return jsonResponse({ device: { deviceId: 'dev_pc_1', platform: 'desktop', alias: 'pc' } });
  };

  const daemon = new QuantiDesktopHandsDaemon(baseOptions({ fetchImpl }));
  const device = await daemon.pair();

  assert.equal(pairUrl, 'https://ai.example.test/v1/muse/devices/pair');
  assert.equal(pairMethod, 'POST');
  assert.equal(device.deviceId, 'dev_pc_1');
  assert.equal(daemon.deviceId, 'dev_pc_1');
  assert.equal(pairBody.platform, 'desktop');
  assert.equal(pairBody.alias, 'pc');
  assert.equal(pairBody.name, 'Test PC');
  assert.equal(pairBody.tenantId, 'tenant_1');
  assert.equal(pairBody.ownerId, 'owner_1');
  assert.equal(typeof pairBody.osVersion, 'string');
  assert.deepEqual(pairBody.capabilities, [...DESKTOP_CAPABILITIES]);
});

test('sendHeartbeat() posts to the paired device endpoint', async () => {
  const calls = [];
  const fetchImpl = async (url, init) => {
    calls.push({ url, method: init?.method, body: JSON.parse(init.body) });
    return jsonResponse({ device: { deviceId: 'dev_pc_1' } });
  };

  const daemon = new QuantiDesktopHandsDaemon(baseOptions({ fetchImpl, deviceId: 'dev_pc_1' }));
  await daemon.sendHeartbeat();

  assert.equal(calls.length, 1);
  assert.equal(calls[0].method, 'POST');
  assert.equal(calls[0].url, 'https://ai.example.test/v1/muse/devices/dev_pc_1/heartbeat');
  assert.equal(calls[0].body.deviceId, 'dev_pc_1');
  assert.equal(calls[0].body.tenantId, 'tenant_1');
  assert.equal(calls[0].body.ownerId, 'owner_1');
  assert.equal(calls[0].body.status, 'online');
});

test('unpaired daemons fail closed before polling', async () => {
  const daemon = new QuantiDesktopHandsDaemon(baseOptions());
  await assert.rejects(() => daemon.sendHeartbeat(), /not paired/i);
  await assert.rejects(() => daemon.pollAndExecuteOnce(), /not paired/i);
});

test('pollAndExecuteOnce executes safe reads and refuses unauthorized shell_write', async () => {
  const execCalls = [];
  const resultPosts = [];

  const fetchImpl = async (url, init) => {
    if (url.endsWith('/v1/muse/devices/dev_pc_1/poll')) {
      return jsonResponse({
        commands: [
          { commandId: 'cmd_read', kind: 'shell_read', detail: 'pwd' },
          { commandId: 'cmd_write', kind: 'shell_write', detail: 'rm -rf /' },
        ],
      });
    }
    if (url.includes('/commands/') && url.endsWith('/result')) {
      const body = JSON.parse(init.body);
      resultPosts.push({ url, body });
      return jsonResponse({ ok: true });
    }
    throw new Error(`unexpected url ${url}`);
  };

  const daemon = new QuantiDesktopHandsDaemon(
    baseOptions({
      fetchImpl,
      deviceId: 'dev_pc_1',
      execImpl: async (command) => {
        execCalls.push(command);
        return { stdout: '', stderr: '' };
      },
    }),
  );

  const outcomes = await daemon.pollAndExecuteOnce();

  assert.equal(outcomes.length, 2);
  assert.equal(outcomes[0].commandId, 'cmd_read');
  assert.equal(outcomes[0].ok, true);
  assert.equal(outcomes[0].result.stdout, process.cwd());
  assert.equal(outcomes[1].commandId, 'cmd_write');
  assert.equal(outcomes[1].ok, false);
  assert.match(outcomes[1].error, /allow-shell-write|disabled/i);

  // The unauthorized shell_write must never reach the exec implementation.
  assert.deepEqual(execCalls, []);

  assert.equal(resultPosts.length, 2);
  const readPost = resultPosts.find((post) => post.body.commandId === 'cmd_read');
  const writePost = resultPosts.find((post) => post.body.commandId === 'cmd_write');
  assert.equal(readPost.body.ok, true);
  assert.match(readPost.url, /\/v1\/muse\/devices\/dev_pc_1\/commands\/cmd_read\/result$/);
  assert.equal(writePost.body.ok, false);
  assert.match(writePost.body.error, /allow-shell-write|disabled/i);
});

test('allowShellWrite executes shell_write via the injected exec implementation', async () => {
  const execCalls = [];
  const fetchImpl = async (url, init) => {
    if (url.endsWith('/poll')) return jsonResponse([{ commandId: 'cmd_ok', kind: 'shell_write', detail: 'echo hi' }]);
    if (url.endsWith('/result')) {
      assert.equal(JSON.parse(init.body).ok, true);
      return jsonResponse({ ok: true });
    }
    throw new Error(`unexpected url ${url}`);
  };

  const daemon = new QuantiDesktopHandsDaemon(
    baseOptions({
      fetchImpl,
      deviceId: 'dev_pc_1',
      allowShellWrite: true,
      execImpl: async (command) => {
        execCalls.push(command);
        return { stdout: 'hi\n', stderr: '' };
      },
    }),
  );

  const outcomes = await daemon.pollAndExecuteOnce();
  assert.equal(outcomes.length, 1);
  assert.equal(outcomes[0].ok, true);
  assert.equal(outcomes[0].result.stdout, 'hi\n');
  assert.deepEqual(execCalls, ['echo hi']);
});

test('safe mode refuses non-allowlisted and injection-style shell_read commands', async () => {
  const daemon = new QuantiDesktopHandsDaemon(
    baseOptions({ fetchImpl: async () => jsonResponse([]), deviceId: 'dev_pc_1' }),
  );

  const denied = await daemon.executeCommand({ commandId: 'cmd_rm', kind: 'shell_read', detail: 'rm -rf /' });
  assert.equal(denied.ok, false);
  assert.match(denied.error, /safe allowlist/i);

  const injected = await daemon.executeCommand({ commandId: 'cmd_inj', kind: 'shell_read', detail: 'pwd; rm -rf /' });
  assert.equal(injected.ok, false);
  assert.match(injected.error, /metacharacters/i);

  const traversal = await daemon.executeCommand({ commandId: 'cmd_ls', kind: 'shell_read', detail: 'ls ../..' });
  assert.equal(traversal.ok, false);
  assert.match(traversal.error, /outside the working directory/i);

  const ok = await daemon.executeCommand({ commandId: 'cmd_pwd', kind: 'shell_read', detail: 'pwd' });
  assert.equal(ok.ok, true);
  assert.equal(ok.result.stdout, process.cwd());
});

test('read_tree returns a safe, non-sensitive desktop listing', async () => {
  const daemon = new QuantiDesktopHandsDaemon(
    baseOptions({ fetchImpl: async () => jsonResponse([]), deviceId: 'dev_pc_1' }),
  );
  const outcome = await daemon.executeCommand({ commandId: 'cmd_tree', kind: 'read_tree', detail: '' });
  assert.equal(outcome.ok, true);
  assert.equal(outcome.result.nodeCount, outcome.result.tree.length);
  for (const node of outcome.result.tree) {
    assert.equal(node.sensitive, false);
    assert.equal(node.isPassword, false);
  }
});
