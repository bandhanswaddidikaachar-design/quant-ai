import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const html = readFileSync(new URL('../public/index.html', import.meta.url), 'utf8');
const app = readFileSync(new URL('../public/app.js', import.meta.url), 'utf8');
const css = readFileSync(new URL('../public/app.css', import.meta.url), 'utf8');

test('Wave 3 UI: strict CSP hygiene + Crust/Mantle/Core tiers + @mention popover + Ctrl+K cmdDlg + sbStatus', () => {
  assert.ok(!/\sstyle\s*=/i.test(html), 'index.html must contain zero inline style= attributes');
  assert.ok(!/<script(?![^>]*\ssrc=)/i.test(html), 'index.html must contain zero inline <script> blocks');

  for (const id of ['mentionMenu', 'cmdDlg', 'cmdInput', 'cmdList', 'cmdClose', 'sbStatus', 'sbUsageBtn', 'sbHandsBtn']) {
    assert.ok(html.includes(`id="${id}"`), `index.html missing #${id}`);
  }
  assert.ok(html.includes('Crust · Mantle · Core Tiers'));

  assert.match(app, /Crust · Fast everyday/);
  assert.match(app, /Mantle · Balanced, Code & Vision/);
  assert.match(app, /Core · Deep Reasoning & Research/);
  assert.match(app, /@QuantMail/);
  assert.match(app, /@QuantGit/);
  assert.match(app, /@QuantiHands/);
  assert.match(app, /openCmdDlg/);
  assert.match(app, /loadSidebarStatus/);

  assert.match(css, /\.login-caps/);
  assert.match(css, /\.cmd-dlg/);
  assert.match(css, /\.mention-menu/);
  assert.match(css, /\.sb-status/);

  // Users only see the Crust/Mantle/Core tiers; no upstream engine names in public assets.
  for (const [name, text] of [['index.html', html], ['app.js', app], ['app.css', css]]) {
    assert.ok(!/deepseek|llama|glm|qwen|gpt-oss|gemma|@cf\//i.test(text), `${name} must not expose upstream model names`);
    assert.ok(!/Quanty (Pro|Fast|Think|Code|Open|Vision)/.test(text), `${name} must not expose legacy model names`);
  }
  assert.ok(html.includes('<code>quant-crust</code>') && html.includes('<code>quant-mantle</code>') && html.includes('<code>quant-core</code>'));
});
