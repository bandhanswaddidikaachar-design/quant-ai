// node:test suite for Quanty P1 fixes:
// - Zero CSP inline style attributes
// - GET /api/session returning 200 { authenticated: false | true } while GET /api/me remains 401
// - No empty-src <img> tags
// - Continue with QuantMail SSO CTA + >=44px mobile touch targets + ecosystem links
// - Obsidian Dark (#090A0E / #111318 / #1C1F26) default when quanty.theme is unset
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

const pub = (f) => readFileSync(new URL('../public/' + f, import.meta.url), 'utf8');
const html = pub('index.html');
const css = pub('app.css');
const boot = pub('boot.js');
const app = pub('app.js');
const manifest = JSON.parse(pub('manifest.webmanifest'));

globalThis.__ASSETS = {
  '/index.html': { t: 'text/html; charset=utf-8', b: html },
  '/app.css': { t: 'text/css; charset=utf-8', b: css },
  '/boot.js': { t: 'text/javascript; charset=utf-8', b: boot },
  '/app.js': { t: 'text/javascript; charset=utf-8', b: app },
};
globalThis.__BUILD = 'test-p1';
await import('../public/md.js');
const { default: worker } = await import('../src/worker.js');

const schema = readFileSync(new URL('../schema.sql', import.meta.url), 'utf8');
const sha = (s) => createHash('sha256').update(s).digest('hex');

function makeEnv() {
  const db = new DatabaseSync(':memory:');
  db.exec(schema);
  class Stmt {
    constructor(sql, params = []) { this.sql = sql; this.params = params; }
    bind(...p) { return new Stmt(this.sql, p); }
    async first(col) {
      const r = db.prepare(this.sql).get(...this.params);
      if (r === undefined) return null;
      return col ? r[col] : { ...r };
    }
    async all() { return { success: true, meta: {}, results: db.prepare(this.sql).all(...this.params).map((r) => ({ ...r })) }; }
    async run() {
      const r = db.prepare(this.sql).run(...this.params);
      return { success: true, meta: { changes: Number(r.changes) } };
    }
  }
  const t = Date.now();
  const tok = 'session_tok_'.padEnd(40, 'x');
  db.prepare("INSERT INTO users (id, quantmail_user_id, handle, email, display_name, settings, created_at, updated_at) VALUES ('u_1', 'qm_1', 'alice', 'alice@quantmail.in', 'Alice', '{\"defaultModel\":\"pro\"}', ?, ?)")
    .run(t, t);
  db.prepare('INSERT INTO sessions (token_hash, user_id, created_at, expires_at) VALUES (?, ?, ?, ?)')
    .run(sha(tok), 'u_1', t, t + 86_400_000);
  return { env: { DB: { prepare: (s) => new Stmt(s), async batch(xs) { const o = []; for (const x of xs) o.push(await x.run()); return o; } } }, tok };
}

test('GET /api/session returns 200 { authenticated: false } when unauthenticated, while /api/me stays 401', async () => {
  const { env, tok } = makeEnv();
  const ctx = { waitUntil() {} };

  const anonSess = await worker.fetch(new Request('https://ai.quantrinity.in/api/session'), env, ctx);
  assert.equal(anonSess.status, 200);
  assert.equal(anonSess.headers.get('cache-control'), 'no-store');
  assert.deepEqual(await anonSess.json(), { authenticated: false });

  const anonMe = await worker.fetch(new Request('https://ai.quantrinity.in/api/me'), env, ctx);
  assert.equal(anonMe.status, 401);

  const authedSess = await worker.fetch(
    new Request('https://ai.quantrinity.in/api/session', { headers: { cookie: `__Host-qs=${tok}` } }),
    env,
    ctx,
  );
  assert.equal(authedSess.status, 200);
  const body = await authedSess.json();
  assert.equal(body.authenticated, true);
  assert.equal(body.user.handle, 'alice');
  assert.deepEqual(body.settings, { defaultModel: 'pro' });
});

test('CSP hygiene: index.html has zero inline style attributes and zero empty-src img elements', () => {
  assert.ok(!/\sstyle\s*=/i.test(html), 'index.html must not contain inline style attributes');
  assert.ok(!/<style[\s>]/i.test(html), 'index.html must not contain <style> blocks');
  const imgs = [...html.matchAll(/<img\b[^>]*>/gi)].map((m) => m[0]);
  assert.ok(imgs.length >= 5);
  for (const tag of imgs) {
    const src = tag.match(/\ssrc="([^"]*)"/i);
    assert.ok(src && src[1].length > 0, 'img tag must have non-empty src: ' + tag);
  }
  assert.match(app, /if \(src && \/\^image\\\/\/\.test\(a\.type \|\| ''\)\)/);
  assert.doesNotMatch(app, /E\.lbImg\.removeAttribute\('src'\)/);
});

test('SSO CTA, >=44px touch targets, and ecosystem footer links', () => {
  assert.match(html, /<a id="lgOidc" class="btn wide" href="\/api\/auth\/oidc\/start">Continue with QuantMail<\/a>/);
  assert.ok(!html.includes('Continue with QuantID'));
  for (const [label, url] of [
    ['QuantMail', 'https://quantmail.in'],
    ['QuantGit', 'https://git.quantrinity.in'],
    ['QuantZing', 'https://quantzing.quantrinity.in'],
    ['QuantCooks', 'https://cooks.quantrinity.in'],
  ]) {
    assert.ok(html.includes(`href="${url}"`), `missing ecosystem url ${url}`);
    assert.ok(html.includes(`>${label}</a>`), `missing ecosystem label ${label}`);
  }
  assert.match(css, /\.btn\.wide\{[^}]*min-height:44px/);
  assert.match(css, /\.login-foot a\{[^}]*min-height:44px/);
  assert.match(css, /\.login-eco a\{[^}]*min-height:44px/);
});

test('Obsidian Dark default (#090A0E / #111318 / #1C1F26) with Light and System options preserved', () => {
  assert.match(html, /<meta name="theme-color" content="#090A0E" id="themeColor">/);
  assert.equal(manifest.background_color, '#090A0E');
  assert.equal(manifest.theme_color, '#090A0E');
  assert.match(css, /--bg:#090A0E;--bg2:#111318;--bg3:#1C1F26/);
  assert.match(css, /@media \(prefers-color-scheme:light\)\{\s*:root\[data-theme=system\]\{/);
  assert.match(css, /:root\[data-theme=light\]\{/);
  assert.match(html, /<option value="dark">Dark<\/option>/);
  assert.match(html, /<option value="light">Light<\/option>/);
  assert.match(html, /<option value="system">System<\/option>/);

  // Verify boot.js behavior across unset, light, dark, and system
  const runBoot = (stored) => {
    const attrs = {};
    const store = new Map(stored ? [['quanty.theme', stored]] : []);
    vm.runInNewContext(boot, {
      localStorage: { getItem: (k) => (store.has(k) ? store.get(k) : null) },
      document: { documentElement: { setAttribute: (k, v) => { attrs[k] = v; } } },
    });
    return attrs['data-theme'];
  };
  assert.equal(runBoot(null), 'dark');
  assert.equal(runBoot('dark'), 'dark');
  assert.equal(runBoot('light'), 'light');
  assert.equal(runBoot('system'), 'system');

  assert.match(app, /api\('\/api\/session'\)/);
  assert.doesNotMatch(app, /api\('\/api\/me'\)/);
  assert.match(app, /'#090A0E'/);
});
