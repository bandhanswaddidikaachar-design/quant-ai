import { test } from 'node:test';
import assert from 'node:assert/strict';
import { containsKeyLike, isValidKey, maskKey, redact } from '../src/key.mjs';

const KEY = 'qk_live_abcdefghijklmnopqrstWXYZ';

test('isValidKey accepts the qk_live_ shape only', () => {
  assert.equal(isValidKey(KEY), true);
  assert.equal(isValidKey('qk_live_short'), false);
  assert.equal(isValidKey('sk-abcdefghijklmnopqrstuvwxyz'), false);
  assert.equal(isValidKey(`${KEY} `), false);
  assert.equal(isValidKey(`${KEY}\n`), false);
  assert.equal(isValidKey(undefined), false);
});

test('maskKey shows prefix and last 4 only', () => {
  assert.equal(maskKey(KEY), 'qk_live_...WXYZ');
  assert.equal(maskKey(''), '(not set)');
  const bad = maskKey('not-a-key-secret');
  assert.ok(!bad.includes('secret'));
  assert.match(bad, /16 chars/);
});

test('redact removes every occurrence of the key', () => {
  const out = redact(`a ${KEY} b ${KEY}`, KEY);
  assert.ok(!out.includes(KEY));
  assert.equal(out, 'a qk_live_...WXYZ b qk_live_...WXYZ');
});

test('containsKeyLike finds embedded keys', () => {
  assert.equal(containsKeyLike(`{"apiKey":"${KEY}"}`), true);
  assert.equal(containsKeyLike('{"env":["QUANTRINITY_API_KEY"]}'), false);
});
