import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  DEFAULT_MODEL,
  MODELS,
  PROVIDER_PACKAGE,
  configsEqual,
  hasComments,
  mergeConfig,
  normalizeBaseUrl,
  parseConfigText,
  readConfig,
  resolveConfigPath,
  stripJsonc,
  writeConfig,
} from '../src/config.mjs';

const BASE = 'https://ai.quantrinity.in/v1';
const KEY = 'qk_live_abcdefghijklmnopqrstWXYZ';

function tmpDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'quanty-code-test-'));
}

test('normalizeBaseUrl appends /v1 and enforces https', () => {
  assert.equal(normalizeBaseUrl(undefined), BASE);
  assert.equal(normalizeBaseUrl(''), BASE);
  assert.equal(normalizeBaseUrl('https://ai.quantrinity.in'), BASE);
  assert.equal(normalizeBaseUrl('https://ai.quantrinity.in/'), BASE);
  assert.equal(normalizeBaseUrl('https://ai.quantrinity.in/v1/'), BASE);
  assert.equal(normalizeBaseUrl('http://localhost:8787'), 'http://localhost:8787/v1');
  assert.equal(normalizeBaseUrl('http://127.0.0.1:8787/v1'), 'http://127.0.0.1:8787/v1');
  assert.throws(() => normalizeBaseUrl('http://ai.quantrinity.in'), /https/);
  assert.throws(() => normalizeBaseUrl('ftp://x.example'), /https/);
  assert.throws(() => normalizeBaseUrl('not a url'), /valid URL/);
  assert.throws(() => normalizeBaseUrl('https://u:p@x.example'), /credentials/);
  assert.throws(() => normalizeBaseUrl('https://x.example/?a=1'), /query/);
});

test('stripJsonc removes comments and trailing commas but keeps strings', () => {
  const text = `\uFEFF{
    // line comment
    "a": "http://x // not a comment", /* block */
    "b": [1, 2,],
    "c": "quote \\" , }",
  }`;
  assert.deepEqual(JSON.parse(stripJsonc(text)), {
    a: 'http://x // not a comment',
    b: [1, 2],
    c: 'quote " , }',
  });
  assert.throws(() => stripJsonc('{ /* open'), /Unterminated/);
});

test('parseConfigText handles empty files and rejects non-objects', () => {
  assert.deepEqual(parseConfigText('  \n'), {});
  assert.throws(() => parseConfigText('[]'), /JSON object/);
  assert.throws(() => parseConfigText('{ bad'), /Cannot parse/);
});

test('hasComments detects JSONC comments', () => {
  assert.equal(hasComments('{"a": 1}'), false);
  assert.equal(hasComments('{"a": 1 // x\n}'), true);
});

test('resolveConfigPath prefers override, then jsonc, then json', () => {
  const dir = path.join('home', '.config', 'opencode');
  const none = () => false;
  assert.equal(resolveConfigPath({ dir, exists: none }), path.join(dir, 'opencode.json'));
  const onlyJsonc = (p) => p.endsWith('.jsonc');
  assert.equal(resolveConfigPath({ dir, exists: onlyJsonc }), path.join(dir, 'opencode.jsonc'));
  assert.throws(() => resolveConfigPath({ dir, exists: () => true }), /Both/);
  assert.equal(resolveConfigPath({ override: 'x.json', dir, exists: () => true }), path.resolve('x.json'));
});

test('mergeConfig builds the provider on an empty config', () => {
  const { config, warnings } = mergeConfig({}, { baseURL: BASE });
  assert.deepEqual(warnings, []);
  assert.equal(config.$schema, 'https://opencode.ai/config.json');
  const p = config.providers.quantrinity;
  assert.equal(p.package, PROVIDER_PACKAGE);
  assert.deepEqual(p.env, ['QUANTRINITY_API_KEY']);
  assert.equal(p.settings.baseURL, BASE);
  assert.deepEqual(Object.keys(p.models), [
    'quanty-pro',
    'quanty-fast',
    'quanty-think',
    'quanty-code',
    'quanty-open',
    'quanty-vision',
  ]);
  assert.deepEqual(Object.keys(p.models), Object.keys(MODELS));
  assert.equal(config.model, DEFAULT_MODEL);
  assert.equal(config.update, 'disable');
  assert.ok(!JSON.stringify(config).includes('qk_live_'));
});

test('mergeConfig keeps user settings and other providers', () => {
  const existing = {
    $schema: 'https://example.invalid/schema.json',
    model: 'openai/gpt-x',
    update: 'notify',
    theme: 'dark',
    providers: {
      openai: { settings: { baseURL: 'https://proxy.example/v1' } },
      quantrinity: {
        name: 'My provider',
        env: ['OTHER_KEY'],
        headers: { 'X-Team': 'core' },
        settings: { baseURL: 'https://old.example/v1', chunkTimeout: 1000 },
        // Pre-rebrand model id: the user's entry must survive untouched.
        models: { 'quanti-code': { name: 'Custom', limit: { context: 100 } }, extra: {} },
      },
    },
  };
  const snapshot = structuredClone(existing);
  const { config, warnings } = mergeConfig(existing, { baseURL: BASE });
  assert.deepEqual(existing, snapshot, 'input is not mutated');
  assert.equal(config.$schema, 'https://example.invalid/schema.json');
  assert.equal(config.model, 'openai/gpt-x');
  assert.equal(config.update, 'notify');
  assert.equal(config.theme, 'dark');
  assert.deepEqual(config.providers.openai, existing.providers.openai);
  const p = config.providers.quantrinity;
  assert.equal(p.name, 'My provider');
  assert.deepEqual(p.env, ['OTHER_KEY', 'QUANTRINITY_API_KEY']);
  assert.deepEqual(p.headers, { 'X-Team': 'core' });
  assert.equal(p.settings.baseURL, BASE);
  assert.equal(p.settings.chunkTimeout, 1000);
  assert.deepEqual(p.models['quanti-code'], { name: 'Custom', limit: { context: 100 } });
  assert.deepEqual(p.models.extra, {});
  assert.deepEqual(p.models['quanty-code'], { name: 'Quanty Code' });
  assert.ok(p.models['quanty-vision']);
  assert.ok(warnings.some((w) => /Default model stays/.test(w)));
});

test('mergeConfig --set-default-model overrides the model', () => {
  const { config } = mergeConfig({ model: 'openai/gpt-x' }, { baseURL: BASE, setDefaultModel: true });
  assert.equal(config.model, DEFAULT_MODEL);
});

test('mergeConfig warns about risky or legacy settings', () => {
  const { warnings } = mergeConfig(
    {
      update: 'auto',
      provider: { old: {} },
      providers: { quantrinity: { package: 'other-pkg', settings: { apiKey: KEY } } },
    },
    { baseURL: BASE },
  );
  const all = warnings.join('\n');
  assert.match(all, /"auto"/);
  assert.match(all, /1\.x/);
  assert.match(all, /other-pkg/);
  assert.match(all, /literal Quantrinity key/);
  assert.ok(!all.includes(KEY), 'warnings never print the key');
});

test('mergeConfig rejects malformed sections', () => {
  assert.throws(() => mergeConfig([], { baseURL: BASE }), /object/);
  assert.throws(() => mergeConfig({ providers: [] }, { baseURL: BASE }), /providers/);
  assert.throws(() => mergeConfig({ providers: { quantrinity: 'x' } }, { baseURL: BASE }), /quantrinity/);
  assert.throws(
    () => mergeConfig({ providers: { quantrinity: { models: [] } } }, { baseURL: BASE }),
    /models/,
  );
});

test('mergeConfig is idempotent', () => {
  const once = mergeConfig({}, { baseURL: BASE }).config;
  const twice = mergeConfig(once, { baseURL: BASE }).config;
  assert.equal(configsEqual(once, twice), true);
});

test('writeConfig creates the file, then backs up on rewrite', () => {
  const dir = tmpDir();
  try {
    const file = path.join(dir, 'nested', 'opencode.json');
    const first = writeConfig(file, { a: 1 });
    assert.equal(first.backup, null);
    assert.deepEqual(readConfig(file).config, { a: 1 });

    const second = writeConfig(file, { a: 2 }, { now: new Date('2026-12-06T10:20:30Z') });
    assert.equal(path.basename(second.backup), 'opencode.json.bak-20261206-102030');
    assert.deepEqual(JSON.parse(fs.readFileSync(second.backup, 'utf8')), { a: 1 });
    assert.deepEqual(readConfig(file).config, { a: 2 });

    const leftovers = fs.readdirSync(path.dirname(file)).filter((f) => f.includes('.tmp-'));
    assert.deepEqual(leftovers, []);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('readConfig reports a missing file', () => {
  const dir = tmpDir();
  try {
    assert.deepEqual(readConfig(path.join(dir, 'none.json')), { exists: false, config: {}, text: '' });
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
