import { test } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import {
  buildChildEnv,
  buildCmdInvocation,
  launch,
  needsCmdShell,
  passwordWarnings,
} from '../src/launcher.mjs';
import { findExecutable } from '../src/which.mjs';
import { parseVersion } from '../src/version.mjs';

const KEY = 'qk_live_abcdefghijklmnopqrstWXYZ';
const okVersion = () => parseVersion('1.18.22');

function sink() {
  const chunks = [];
  return { write: (s) => chunks.push(String(s)), text: () => chunks.join('') };
}

function fakeSpawn({ code = 0, signal = null, error } = {}) {
  const calls = [];
  const spawn = (command, args, options) => {
    calls.push({ command, args, options });
    const child = new EventEmitter();
    setImmediate(() => {
      if (error) child.emit('error', error);
      else child.emit('exit', code, signal);
    });
    return child;
  };
  return { spawn, calls };
}

test('launch forwards args, inherits stdio and returns the child exit code', async () => {
  const { spawn, calls } = fakeSpawn({ code: 3 });
  const stderr = sink();
  const code = await launch(['run', 'hello'], {
    env: { QUANTRINITY_API_KEY: KEY, PATH: '/bin' },
    platform: 'linux',
    spawn,
    find: () => '/usr/bin/opencode', getVersion: okVersion,
    stderr,
  });
  assert.equal(code, 3);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].command, '/usr/bin/opencode');
  assert.deepEqual(calls[0].args, ['run', 'hello']);
  assert.equal(calls[0].options.stdio, 'inherit');
  assert.equal(calls[0].options.env.QUANTRINITY_API_KEY, KEY);
  assert.equal(calls[0].options.env.OPENCODE_DISABLE_AUTOUPDATE, '1');
  assert.equal(stderr.text(), '');
});

test('launch maps signals to 128+n and spawn errors to 1', async () => {
  const deps = { env: { QUANTRINITY_API_KEY: KEY }, platform: 'linux', find: () => '/x/opencode', getVersion: okVersion, stderr: sink() };
  assert.equal(await launch([], { ...deps, spawn: fakeSpawn({ code: null, signal: 'SIGTERM' }).spawn }), 143);
  const err = sink();
  assert.equal(await launch([], { ...deps, stderr: err, spawn: fakeSpawn({ error: new Error('EACCES') }).spawn }), 1);
  assert.match(err.text(), /EACCES/);
});

test('launch refuses server mode before checking anything else', async () => {
  const { spawn, calls } = fakeSpawn();
  const stderr = sink();
  const code = await launch(['serve'], { env: {}, platform: 'linux', spawn, find: () => '/x', stderr });
  assert.equal(code, 2);
  assert.equal(calls.length, 0);
  assert.match(stderr.text(), /refused/);
});

test('launch requires a valid key and never prints it', async () => {
  const { spawn, calls } = fakeSpawn();
  const stderr = sink();
  assert.equal(await launch([], { env: {}, platform: 'linux', spawn, find: () => '/x', stderr }), 1);
  assert.match(stderr.text(), /not set/);
  const bad = sink();
  const badKey = 'qk_live_short-secret';
  assert.equal(
    await launch([], { env: { QUANTRINITY_API_KEY: badKey }, platform: 'linux', spawn, find: () => '/x', stderr: bad }),
    1,
  );
  assert.ok(!bad.text().includes(badKey));
  assert.equal(calls.length, 0);
});

test('launch reports a missing opencode with 127', async () => {
  const stderr = sink();
  const code = await launch([], {
    env: { QUANTRINITY_API_KEY: KEY },
    platform: 'linux',
    spawn: fakeSpawn().spawn,
    find: () => null,
    stderr,
  });
  assert.equal(code, 127);
  assert.match(stderr.text(), /not found/);
});

test('launch warns on a short server password', async () => {
  const stderr = sink();
  await launch([], {
    env: { QUANTRINITY_API_KEY: KEY, OPENCODE_SERVER_PASSWORD: 'tiny' },
    platform: 'linux',
    spawn: fakeSpawn().spawn,
    find: () => '/x/opencode', getVersion: okVersion,
    stderr,
  });
  assert.match(stderr.text(), /shorter than 16/);
  assert.ok(!stderr.text().includes('tiny'));
});

test('launch runs Windows .cmd shims through cmd.exe with quoted args', async () => {
  const { spawn, calls } = fakeSpawn();
  await launch(['run', 'fix the bug'], {
    env: { QUANTRINITY_API_KEY: KEY, ComSpec: 'C:\\Windows\\system32\\cmd.exe' },
    platform: 'win32',
    spawn,
    find: () => 'C:\\npm\\opencode.cmd', getVersion: okVersion,
    stderr: sink(),
  });
  assert.equal(calls[0].command, 'C:\\Windows\\system32\\cmd.exe');
  assert.deepEqual(calls[0].args, ['/d', '/s', '/c', '""C:\\npm\\opencode.cmd" "run" "fix the bug""']);
  assert.equal(calls[0].options.windowsVerbatimArguments, true);
});

test('launch rejects cmd metacharacters for .cmd shims', async () => {
  for (const arg of ['a"b', '%PATH%', 'x!y', 'a^b', 'a\nb']) {
    const { spawn, calls } = fakeSpawn();
    const stderr = sink();
    const code = await launch(['run', arg], {
      env: { QUANTRINITY_API_KEY: KEY },
      platform: 'win32',
      spawn,
      find: () => 'C:\\npm\\opencode.cmd', getVersion: okVersion,
      stderr,
    });
    assert.equal(code, 2, JSON.stringify(arg));
    assert.equal(calls.length, 0);
  }
});

test('native .exe on Windows is spawned directly', async () => {
  const { spawn, calls } = fakeSpawn();
  await launch(['run', 'a"b'], {
    env: { QUANTRINITY_API_KEY: KEY },
    platform: 'win32',
    spawn,
    find: () => 'C:\\bin\\opencode.exe', getVersion: okVersion,
    stderr: sink(),
  });
  assert.equal(calls[0].command, 'C:\\bin\\opencode.exe');
  assert.deepEqual(calls[0].args, ['run', 'a"b']);
  assert.equal(calls[0].options.windowsVerbatimArguments, undefined);
});

test('launch refuses OpenCode older than 1.18.22 and warns when the version is unknown', async () => {
  const deps = { env: { QUANTRINITY_API_KEY: KEY }, platform: 'linux', find: () => '/x/opencode' };
  for (const old of ['1.0.215', '1.1.9', '1.18.21']) {
    const { spawn, calls } = fakeSpawn();
    const stderr = sink();
    const code = await launch([], { ...deps, spawn, stderr, getVersion: () => parseVersion(old) });
    assert.equal(code, 2, old);
    assert.equal(calls.length, 0, old);
    assert.match(stderr.text(), /1\.18\.22 or newer/);
  }
  const ok = fakeSpawn();
  assert.equal(await launch([], { ...deps, spawn: ok.spawn, stderr: sink(), getVersion: () => parseVersion('2.0.0') }), 0);
  assert.equal(ok.calls.length, 1);

  const unknown = fakeSpawn();
  const warn = sink();
  assert.equal(await launch([], { ...deps, spawn: unknown.spawn, stderr: warn, getVersion: () => null }), 0);
  assert.equal(unknown.calls.length, 1);
  assert.match(warn.text(), /could not read the OpenCode version/);

  const throws = fakeSpawn();
  await launch([], { ...deps, spawn: throws.spawn, stderr: sink(), getVersion: () => { throw new Error('boom'); } });
  assert.equal(throws.calls.length, 1);
});

test('helpers', () => {
  assert.equal(needsCmdShell('x.CMD', 'win32'), true);
  assert.equal(needsCmdShell('x.bat', 'win32'), true);
  assert.equal(needsCmdShell('x.exe', 'win32'), false);
  assert.equal(needsCmdShell('x.cmd', 'linux'), false);
  assert.equal(buildChildEnv({ OPENCODE_DISABLE_AUTOUPDATE: '0' }).OPENCODE_DISABLE_AUTOUPDATE, '0');
  assert.deepEqual(passwordWarnings({ OPENCODE_PASSWORD: 'x'.repeat(16) }), []);
  assert.equal(passwordWarnings({ OPENCODE_PASSWORD: 'short', OPENCODE_SERVER_PASSWORD: 'short' }).length, 2);
  assert.equal(buildCmdInvocation('a.cmd', [], {}).command, 'cmd.exe');
});

test('findExecutable prefers .exe over .cmd and honours PATH order', () => {
  const files = new Set(['C:\\a\\opencode.cmd', 'C:\\a\\opencode.exe', 'C:\\b\\opencode.exe']);
  const found = findExecutable('opencode', {
    env: { Path: 'C:\\a;C:\\b', PATHEXT: '.COM;.EXE;.BAT;.CMD' },
    platform: 'win32',
    isFile: (p) => files.has(p),
  });
  assert.equal(found, 'C:\\a\\opencode.exe');

  const cmdOnly = findExecutable('opencode', {
    env: { PATH: '"C:\\npm"' },
    platform: 'win32',
    isFile: (p) => p === 'C:\\npm\\opencode.cmd',
  });
  assert.equal(cmdOnly, 'C:\\npm\\opencode.cmd');

  const posix = findExecutable('opencode', {
    env: { PATH: '/usr/local/bin:/usr/bin' },
    platform: 'linux',
    isFile: (p) => p === '/usr/bin/opencode',
  });
  assert.equal(posix, '/usr/bin/opencode');
  assert.equal(findExecutable('opencode', { env: {}, platform: 'linux', isFile: () => true }), null);
});
