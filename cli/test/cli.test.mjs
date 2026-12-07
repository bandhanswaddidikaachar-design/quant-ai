import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { main } from '../src/cli.mjs';

const KEY = 'qk_live_abcdefghijklmnopqrstWXYZ';

function sink() {
  const chunks = [];
  return { write: (s) => chunks.push(String(s)), text: () => chunks.join('') };
}

function io(overrides = {}) {
  const stdout = sink();
  const stderr = sink();
  const launched = [];
  return {
    stdout,
    stderr,
    launched,
    deps: {
      stdout,
      stderr,
      stdin: { isTTY: false },
      env: { QUANTRINITY_API_KEY: KEY },
      platform: 'linux',
      launch: async (args) => {
        launched.push(args);
        return 0;
      },
      ...overrides,
    },
  };
}

function tmpDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'quanty-code-cli-'));
}

test('--help and --version', async () => {
  const a = io();
  assert.equal(await main(['--help'], a.deps), 0);
  assert.match(a.stdout.text(), /quanty setup/);
  assert.match(a.stdout.text(), /quanti-code is still installed as an alias/);
  const b = io();
  assert.equal(await main(['--version'], b.deps), 0);
  assert.match(b.stdout.text(), /^quanty \d+\.\d+\.\d+/);
});

test('package.json keeps quanti-code as a bin alias of quanty', () => {
  const pkg = JSON.parse(fs.readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
  assert.equal(pkg.bin.quanty, 'bin/quanty.mjs');
  assert.equal(pkg.bin['quanti-code'], 'bin/quanty.mjs');
  assert.ok(fs.existsSync(new URL('../bin/quanty.mjs', import.meta.url)));
});

test('unknown args and "--" are forwarded to the launcher', async () => {
  const a = io();
  await main([], a.deps);
  await main(['run', 'hi'], a.deps);
  await main(['--', 'setup'], a.deps);
  assert.deepEqual(a.launched, [[], ['run', 'hi'], ['setup']]);
});

test('setup --dry-run prints the config and writes nothing', async () => {
  const dir = tmpDir();
  try {
    const file = path.join(dir, 'opencode.json');
    const a = io();
    assert.equal(await main(['setup', '--dry-run', '--config', file], a.deps), 0);
    assert.equal(fs.existsSync(file), false);
    assert.match(a.stdout.text(), /"baseURL": "https:\/\/ai\.quantrinity\.in\/v1"/);
    assert.match(a.stdout.text(), /qk_live_\.\.\.WXYZ/);
    assert.ok(!a.stdout.text().includes(KEY));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('setup refuses to write without --yes when not in a terminal', async () => {
  const dir = tmpDir();
  try {
    const file = path.join(dir, 'opencode.json');
    const a = io();
    assert.equal(await main(['setup', '--config', file], a.deps), 1);
    assert.equal(fs.existsSync(file), false);
    assert.match(a.stderr.text(), /--yes/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('setup --yes writes, backs up, is idempotent and never stores the key', async () => {
  const dir = tmpDir();
  try {
    const file = path.join(dir, 'opencode.jsonc');
    fs.writeFileSync(file, '{\n  // mine\n  "theme": "dark",\n}\n');
    const a = io();
    assert.equal(await main(['setup', '--yes', '--config', file], a.deps), 0);
    const written = fs.readFileSync(file, 'utf8');
    const cfg = JSON.parse(written);
    assert.equal(cfg.theme, 'dark');
    assert.equal(cfg.providers.quantrinity.settings.baseURL, 'https://ai.quantrinity.in/v1');
    assert.ok(!written.includes(KEY));
    assert.match(a.stderr.text(), /comments/);
    const backups = fs.readdirSync(dir).filter((f) => f.includes('.bak-'));
    assert.equal(backups.length, 1);
    assert.match(fs.readFileSync(path.join(dir, backups[0]), 'utf8'), /\/\/ mine/);

    const b = io();
    assert.equal(await main(['setup', '--yes', '--config', file], b.deps), 0);
    assert.match(b.stdout.text(), /already up to date/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('setup uses QUANTY_BASE_URL and --base-url, and rejects plain http', async () => {
  const dir = tmpDir();
  try {
    const file = path.join(dir, 'opencode.json');
    const a = io({ env: { QUANTRINITY_API_KEY: KEY, QUANTY_BASE_URL: 'http://localhost:8787' } });
    await main(['setup', '--dry-run', '--config', file], a.deps);
    assert.match(a.stdout.text(), /http:\/\/localhost:8787\/v1/);

    const b = io();
    await main(['setup', '--dry-run', '--config', file, '--base-url', 'https://staging.example/'], b.deps);
    assert.match(b.stdout.text(), /https:\/\/staging\.example\/v1/);

    const c = io();
    assert.equal(await main(['setup', '--dry-run', '--config', file, '--base-url', 'http://x.example'], c.deps), 1);
    assert.match(c.stderr.text(), /https/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('setup falls back to the pre-rebrand QUANTI_BASE_URL; QUANTY_BASE_URL wins when both are set', async () => {
  const dir = tmpDir();
  try {
    const file = path.join(dir, 'opencode.json');
    const a = io({ env: { QUANTRINITY_API_KEY: KEY, QUANTI_BASE_URL: 'http://localhost:8787' } });
    await main(['setup', '--dry-run', '--config', file], a.deps);
    assert.match(a.stdout.text(), /http:\/\/localhost:8787\/v1/);

    const b = io({ env: { QUANTRINITY_API_KEY: KEY, QUANTY_BASE_URL: 'https://new.example', QUANTI_BASE_URL: 'https://old.example' } });
    await main(['setup', '--dry-run', '--config', file], b.deps);
    assert.match(b.stdout.text(), /https:\/\/new\.example\/v1/);
    assert.ok(!b.stdout.text().includes('old.example'));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('setup prints key instructions when the key is missing', async () => {
  const dir = tmpDir();
  try {
    const file = path.join(dir, 'opencode.json');
    const a = io({ env: {}, platform: 'win32' });
    await main(['setup', '--dry-run', '--config', file], a.deps);
    assert.match(a.stdout.text(), /SetEnvironmentVariable/);
    const b = io({ env: {} });
    await main(['setup', '--dry-run', '--config', file], b.deps);
    assert.match(b.stdout.text(), /export QUANTRINITY_API_KEY/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('setup rejects unknown options', async () => {
  const a = io();
  assert.equal(await main(['setup', '--key', KEY], a.deps), 1);
  assert.ok(!a.stderr.text().includes(KEY));
});

test('doctor passes options through and sets the exit code', async () => {
  const seen = [];
  const a = io({
    resolveConfig: () => '/tmp/opencode.json',
    doctor: async (opts) => {
      seen.push(opts);
      return { ok: true, checks: [{ status: 'ok', label: 'Node.js', detail: 'v24' }] };
    },
  });
  assert.equal(await main(['doctor', '--online'], a.deps), 0);
  assert.equal(seen[0].online, true);
  assert.equal(seen[0].configPath, '/tmp/opencode.json');
  assert.match(a.stdout.text(), /\[ok\]/);

  const b = io({
    resolveConfig: () => '/tmp/opencode.json',
    doctor: async () => ({ ok: false, checks: [{ status: 'fail', label: 'X', detail: 'y' }] }),
  });
  assert.equal(await main(['doctor'], b.deps), 1);
});
