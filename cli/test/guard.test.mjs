import { test } from 'node:test';
import assert from 'node:assert/strict';
import { serverModeReason } from '../src/guard.mjs';

test('allows normal client use', () => {
  for (const args of [
    [],
    ['run', 'explain this repo'],
    ['run', 'how do I serve a web page?'],
    ['mini'],
    ['--standalone'],
    ['--server', 'http://localhost:4096'],
    ['--model', 'quantrinity/quanti-code'],
    ['./my-project'],
    ['debug', 'paths', 'config'],
    ['pair'],
  ]) {
    assert.equal(serverModeReason(args), null, JSON.stringify(args));
  }
});

test('refuses server commands', () => {
  for (const cmd of ['serve', 'web', 'acp']) {
    assert.match(serverModeReason([cmd]), /server/);
    assert.notEqual(serverModeReason(['--standalone', cmd]), null);
  }
});

test('refuses network flags anywhere, including after run', () => {
  for (const args of [
    ['--port', '4096'],
    ['--port=4096'],
    ['--hostname', '0.0.0.0'],
    ['--mdns'],
    ['--mdns-domain=x.local'],
    ['--cors', '*'],
    ['run', 'hi', '--port', '1'],
  ]) {
    assert.notEqual(serverModeReason(args), null, JSON.stringify(args));
  }
});

test('refuses remote pairing', () => {
  assert.match(serverModeReason(['pair', '--remote']), /remote/);
  assert.notEqual(serverModeReason(['run', 'x', '--remote']), null);
});

test('fails closed on ambiguous positionals', () => {
  assert.notEqual(serverModeReason(['./proj', 'serve']), null);
  assert.notEqual(serverModeReason(['--model', 'quantrinity/quanti-code', 'web']), null);
  assert.equal(serverModeReason(['./proj']), null);
  assert.notEqual(serverModeReason('serve'), null);
  assert.notEqual(serverModeReason([1]), null);
});
