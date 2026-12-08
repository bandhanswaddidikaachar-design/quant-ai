// Artifact panel (W19/W20/W26): static checks on the shipped HTML/CSS/JS.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const html = readFileSync(new URL('../public/index.html', import.meta.url), 'utf8');
const app = readFileSync(new URL('../public/app.js', import.meta.url), 'utf8');
const css = readFileSync(new URL('../public/app.css', import.meta.url), 'utf8');

test('artifact panel markup: tabs, panels and download control exist', () => {
  assert.match(html, /role="tablist"/);
  assert.match(html, /role="tab"/);
  assert.ok(html.includes('id="pvTabPreview"'));
  assert.ok(html.includes('id="pvTabCode"'));
  assert.ok(html.includes('id="pvFrame"'));
  assert.ok(html.includes('id="pvCode"'));
  assert.ok(html.includes('aria-controls="pvFrame"'));
  assert.ok(html.includes('aria-controls="pvCode"'));
  assert.match(html, /id="pvDownload"[^>]*aria-label="Download"/);
});

test('artifact panel code: highlighted code view, safe HTML, tabs and download', () => {
  assert.match(app, /MD\.highlight\(/);
  assert.match(app, /URL\.revokeObjectURL/);
  assert.match(app, /quanty-artifact\./);
  assert.match(app, /openPreview\(code\.textContent,\s*box\.dataset\.lang\)/);
  assert.match(app, /ArrowRight/);
  assert.match(app, /ArrowLeft/);
  assert.doesNotMatch(app, /\.innerHTML\s*=\s*S\.pvCode/);
  assert.doesNotMatch(app, /\.innerHTML\s*=\s*(?:code|source)\b/);
});

test('artifact panel styles: code view, segmented tabs and narrow header', () => {
  assert.ok(css.includes('.pv-code'));
  assert.ok(css.includes('.pv-tab'));
  assert.match(css, /max-width:420px/);
});