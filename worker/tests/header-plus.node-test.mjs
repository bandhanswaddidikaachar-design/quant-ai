// node:test suite for G6 (header actions) and G2 (the composer "+" menu).
// Static checks only: the app is vanilla JS served as static assets.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const html = readFileSync(new URL('../public/index.html', import.meta.url), 'utf8');
const app = readFileSync(new URL('../public/app.js', import.meta.url), 'utf8');
const css = readFileSync(new URL('../public/app.css', import.meta.url), 'utf8');

test('G2/G6 markup: header actions and the composer plus menu exist', () => {
  assert.match(html, /<button id="plusBtn"[^>]*aria-haspopup="menu"/);
  assert.match(html, /<button id="plusBtn"[^>]*aria-controls="plusMenu"/);
  assert.match(html, /<div id="plusMenu" class="menu plus-menu" role="menu" hidden>/);
  assert.match(html, /<div id="modePills" class="mode-pills"><\/div>/);
  assert.match(html, /<button id="chatMore"[^>]*aria-haspopup="menu"/);
  assert.match(html, /<button id="chatMore"[^>]*aria-expanded="false"/);

  const share = html.match(/<button id="shareTop"[\s\S]*?<\/button>/);
  assert.ok(share, 'shareTop button exists');
  assert.match(share[0], /class="lbl"/);
  assert.match(share[0], />Share</);
  assert.match(share[0], /aria-label="Share chat"/);

  assert.ok(html.indexOf('id="plusBtn"') < html.indexOf('id="fileInput"'), 'file input stays in the composer');
});

test('G2 markup: the old attach/think/image buttons are gone', () => {
  for (const id of ['attachBtn', 'thinkBtn', 'imageBtn']) {
    assert.ok(!html.includes(`id="${id}"`), `index.html still has #${id}`);
    assert.ok(!new RegExp(`\\b${id}\\b`).test(app), `app.js still references ${id}`);
  }
});

test('G6: syncShareBtn also toggles #chatMore, and the header menu skips Rename/Share', () => {
  const sync = app.slice(app.indexOf('function syncShareBtn'), app.indexOf('function newChat'));
  assert.match(sync, /shareTop'\)\.hidden/);
  assert.match(sync, /E\.chatMore\.hidden/);

  const om = app.slice(app.indexOf('function openConvMenu'), app.indexOf('function showCtx'));
  assert.match(om, /function openConvMenu\(c, anchor, opts\)/);
  assert.match(om, /const header = !!\(opts && opts\.header\)/);
  assert.match(om, /if \(!header\) item\('edit', 'Rename'/);
  assert.match(om, /if \(!header\) item\('share', 'Share'/);
  assert.match(om, /item\('pin'/);
  assert.match(om, /item\('trash', 'Delete'/);
  assert.match(om, /classList\.toggle\('sheet'/);
  assert.match(om, /showCtx\(anchor, sheet\)/);
  assert.match(app, /openConvMenu\(c, E\.chatMore, \{ header: true \}\)/);
});

test('G2: the plus-menu builder uses the connectors API and never innerHTML', () => {
  const start = app.indexOf('function renderPlusMenu');
  const end = app.indexOf('E.plusBtn.addEventListener', start);
  assert.ok(start > -1 && end > start, 'renderPlusMenu found');
  const body = app.slice(start, end);
  assert.match(body, /\/api\/connectors/);
  assert.match(body, /S\.connCache/);
  assert.match(body, /60000/);
  assert.match(body, /Could not load connectors/);
  assert.match(body, /'QuantMail'/);
  assert.match(body, /role.*menuitemcheckbox|menuitemcheckbox/);
  assert.match(body, /aria-checked/);
  assert.ok(!body.includes('innerHTML'), 'plus menu builder must not assign innerHTML');
  assert.ok(!body.includes('insertAdjacentHTML'), 'plus menu builder must not inject HTML');
});

test('G2: mode pills and keyboard wiring are present', () => {
  assert.match(app, /function renderModePills/);
  assert.match(app, /Turn off Image/);
  assert.match(app, /Turn off Think longer/);
  assert.match(app, /function openPlusMenu/);
  assert.match(app, /function plusItems/);
  const menuKeys = app.slice(app.indexOf("E.plusMenu.addEventListener('keydown'"), app.indexOf("E.plusMenu.addEventListener('keydown'") + 900);
  for (const key of ['ArrowDown', 'ArrowUp', 'Home', 'End', 'Escape', 'Tab']) assert.ok(menuKeys.includes(key), key);
  const globalEscape = app.slice(app.indexOf("if (e.key === 'Escape')"));
  assert.match(globalEscape, /E\.plusMenu\.hidden/);
});

test('G2: per-chat connector toggle reaches the server and resets per chat', () => {
  const body = app.slice(app.indexOf('function renderPlusMenu'), app.indexOf('E.plusBtn.addEventListener'));
  assert.match(body, /S\.connOff = !S\.connOff/);
  assert.match(body, /On for this chat/);
  assert.match(body, /Manage connectors/);
  assert.match(app, /if \(S\.connOff\) body\.connectors = false;/);
  assert.match(app, /Connectors off/);
  const nc = app.slice(app.indexOf('function newChat'), app.indexOf('async function openConv'));
  assert.match(nc, /S\.connOff = false/);
  const oc = app.slice(app.indexOf('async function openConv'), app.indexOf('async function openConv') + 400);
  assert.match(oc, /S\.connOff = false/);
  const worker = readFileSync(new URL('../src/worker.js', import.meta.url), 'utf8');
  assert.match(worker, /if \(canTools && body\.connectors !== false\)/);
});

test('G6/G2: CSS has the header pill, plus menu, pills, sheet and 600px rules', () => {
  for (const sel of ['.share-top', '.plus-menu', '.mode-pill', '.ctx-menu.sheet']) assert.ok(css.includes(sel), sel);
  const media = css.slice(css.indexOf('@media (max-width:600px)'));
  assert.match(media, /\.share-top\s*\{[^}]*width:36px/);
  assert.match(media, /\.share-top \.lbl\s*\{[^}]*display:none/);
  assert.match(media, /\.plus-menu button\s*\{[^}]*min-height:44px/);
  assert.match(media, /\.ctx-menu\.sheet\s*\{[^}]*bottom:0/);
  assert.match(media, /border-radius:16px 16px 0 0/);
  assert.match(media, /env\(safe-area-inset-bottom\)/);
});
