#!/usr/bin/env node
// Bundles worker/src/worker.js with worker/public/* and uploads it as the `quanti` Worker.
// Usage: node scripts/deploy.mjs [--dry] [--no-admins]
// Token: $env:CF_API_TOKEN, or the file named by $env:CF_TOKEN_FILE
//        (default C:\antigravity\quant-os\.secrets\quanti-cf-deploy.token). Never printed.
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync, mkdirSync, readdirSync, existsSync } from 'node:fs';
import { deflateSync } from 'node:zlib';
import { dirname, join, extname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { preflight, PreflightError } from './deploy-preflight.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const ACCOUNT = '9af698848a5edd00e756c3a2c908ec8d';
const SCRIPT = 'quanti';
const DRY = process.argv.includes('--dry');

const TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.txt': 'text/plain; charset=utf-8',
};

// ---------- PNG icon rendering (matches public/icon.svg) ----------
const CRC = new Uint32Array(256).map((_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});
function crc32(buf) {
  let c = 0xffffffff;
  for (const b of buf) c = CRC[(c ^ b) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}
function chunk(type, data) {
  const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
  const td = Buffer.concat([Buffer.from(type, 'ascii'), data]);
  const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(td));
  return Buffer.concat([len, td, crc]);
}
function encodePng(size, rgba) {
  const raw = Buffer.alloc((size * 4 + 1) * size);
  for (let y = 0; y < size; y++) {
    raw[y * (size * 4 + 1)] = 0;
    rgba.copy(raw, y * (size * 4 + 1) + 1, y * size * 4, (y + 1) * size * 4);
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0); ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 8; ihdr[9] = 6; ihdr[10] = 0; ihdr[11] = 0; ihdr[12] = 0;
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr), chunk('IDAT', deflateSync(raw, { level: 9 })), chunk('IEND', Buffer.alloc(0)),
  ]);
}
function inRoundRect(x, y, r) {
  if (r <= 0) return x >= 0 && y >= 0 && x <= 512 && y <= 512;
  const cx = Math.min(Math.max(x, r), 512 - r), cy = Math.min(Math.max(y, r), 512 - r);
  return x >= 0 && y >= 0 && x <= 512 && y <= 512 && (x - cx) ** 2 + (y - cy) ** 2 <= r * r;
}
function onGlyph(x, y) {
  const d = Math.hypot(x - 246, y - 240);
  if (Math.abs(d - 104) <= 22) return true;
  const ax = 302, ay = 296, bx = 372, by = 366;
  const t = Math.max(0, Math.min(1, ((x - ax) * (bx - ax) + (y - ay) * (by - ay)) / ((bx - ax) ** 2 + (by - ay) ** 2)));
  return Math.hypot(x - (ax + t * (bx - ax)), y - (ay + t * (by - ay))) <= 24;
}
// maskable: full-bleed background, glyph scaled to 80% so it stays inside the safe zone
function renderIcon(size, maskable) {
  const out = Buffer.alloc(size * size * 4);
  const SS = 4, s = 512 / size, g0 = [0x8b, 0x6c, 0xff], g1 = [0x22, 0xd3, 0xee];
  for (let py = 0; py < size; py++) {
    for (let px = 0; px < size; px++) {
      let r = 0, g = 0, b = 0, a = 0;
      for (let sy = 0; sy < SS; sy++) {
        for (let sx = 0; sx < SS; sx++) {
          const x = (px + (sx + 0.5) / SS) * s, y = (py + (sy + 0.5) / SS) * s;
          if (!inRoundRect(x, y, maskable ? 0 : 112)) continue;
          const gx = maskable ? (x - 256) / 0.8 + 256 : x, gy = maskable ? (y - 256) / 0.8 + 256 : y;
          let c;
          if (onGlyph(gx, gy)) c = [255, 255, 255];
          else { const t = Math.max(0, Math.min(1, (x + y) / 1024)); c = g0.map((v, i) => v + (g1[i] - v) * t); }
          r += c[0]; g += c[1]; b += c[2]; a += 1;
        }
      }
      const i = (py * size + px) * 4, n = SS * SS;
      if (a) { out[i] = Math.round(r / a); out[i + 1] = Math.round(g / a); out[i + 2] = Math.round(b / a); }
      out[i + 3] = Math.round((a / n) * 255);
    }
  }
  return encodePng(size, out);
}

// ---------- bundle ----------
const pub = join(ROOT, 'public');
const files = new Map();
for (const name of readdirSync(pub)) files.set('/' + name, readFileSync(join(pub, name)));
files.set('/icon-192.png', renderIcon(192, false));
files.set('/icon-512.png', renderIcon(512, false));
files.set('/icon-maskable-512.png', renderIcon(512, true));

const workerSrc = readFileSync(join(ROOT, 'src', 'worker.js'), 'utf8');
// Extra ES modules that worker.js imports ("./name.js"). Explicit allowlist: a stray file in src/
// must never ship. Add new modules here.
const MODULES = ['connectors.js', 'tools.js'];
const modules = MODULES.map((n) => [n, readFileSync(join(ROOT, 'src', n), 'utf8')]);
for (const n of readdirSync(join(ROOT, 'src'))) {
  if (n.endsWith('.js') && n !== 'worker.js' && !MODULES.includes(n)) console.warn(`deploy: src/${n} is not in MODULES and will not be uploaded`);
}
const h = createHash('sha256').update(workerSrc);
for (const [n, src] of modules) h.update(n).update(src);
for (const [p, b] of [...files].sort(([a], [c]) => (a < c ? -1 : 1))) h.update(p).update(b);
const BUILD = h.digest('hex').slice(0, 12);

const assets = {};
for (const [p, buf] of files) {
  const ext = extname(p);
  const t = TYPES[ext];
  if (!t) throw new Error(`No content type for ${p}`);
  if (t.startsWith('image/png')) assets[p] = { t, b: buf.toString('base64'), b64: true };
  else {
    let text = buf.toString('utf8');
    if (p === '/sw.js') text = text.replaceAll('__BUILD__', BUILD);
    assets[p] = { t, b: text };
  }
}
// md.js is also evaluated in the Worker so /s/:token pages render markdown server-side (it sets globalThis.QuantyMD).
const mdSrc = files.get('/md.js').toString('utf8');
const bundle = `${mdSrc}\nconst __ASSETS = ${JSON.stringify(assets)};\nconst __BUILD = ${JSON.stringify(BUILD)};\n${workerSrc}`;

const dist = join(ROOT, 'dist');
mkdirSync(dist, { recursive: true });
writeFileSync(join(dist, 'worker.js'), bundle);
for (const [n, src] of modules) writeFileSync(join(dist, n), src);
for (const p of ['/icon-192.png', '/icon-512.png', '/icon-maskable-512.png']) writeFileSync(join(dist, p.slice(1)), files.get(p));
console.log(`build ${BUILD}: ${files.size} assets, bundle ${(bundle.length / 1024).toFixed(1)} KiB -> dist/worker.js`);
if (DRY) process.exit(0);

// ---------- upload ----------
const tokenFile = process.env.CF_TOKEN_FILE || 'C:\\antigravity\\quant-os\\.secrets\\quanti-cf-deploy.token';
const token = (process.env.CF_API_TOKEN || (existsSync(tokenFile) ? readFileSync(tokenFile, 'utf8') : '')).trim();
if (!token) { console.error('No Cloudflare API token found.'); process.exit(1); }

// Admin allowlist for /admin and /api/admin (comma-separated emails). Kept out of the repo:
// read from $ADMIN_EMAILS or the local secrets file. keep_bindings would silently keep a previously
// deployed list, so an empty list aborts unless --no-admins is passed; that flag deletes the secret
// in the preflight, before the upload.
const adminFile = process.env.ADMIN_EMAILS_FILE || 'C:\\antigravity\\quant-os\\.secrets\\quanti-admin-emails.txt';
const adminEmails = (process.env.ADMIN_EMAILS || (existsSync(adminFile) ? readFileSync(adminFile, 'utf8') : '')).trim();
const noAdmins = process.argv.includes('--no-admins');
if (!adminEmails && !noAdmins) {
  console.error('ADMIN_EMAILS not set. Refusing to deploy: the previously deployed admin list would stay live. Pass --no-admins to remove all admins.');
  process.exit(1);
}
if (adminEmails && noAdmins) { console.error('--no-admins given but ADMIN_EMAILS is set.'); process.exit(1); }

const API = `https://api.cloudflare.com/client/v4/accounts/${ACCOUNT}/workers/scripts/${SCRIPT}`;
const metadata = {
  main_module: 'worker.js',
  compatibility_date: '2025-11-01',
  observability: { enabled: true },
  // Keep secrets set outside this script (e.g. CONNECTOR_KEK via the secrets API). Bindings listed
  // below still override a kept binding of the same name.
  keep_bindings: ['secret_text'],
  bindings: [
    { type: 'ai', name: 'AI' },
    { type: 'd1', name: 'DB', id: '2d00a90f-a3c3-44b9-8ef2-775439e7b05d' },
    { type: 'r2_bucket', name: 'MEDIA', bucket_name: 'quanti-media' },
    { type: 'plain_text', name: 'QUANTMAIL_API', text: 'https://api.quantmail.in' },
    { type: 'plain_text', name: 'QUANTID_ISSUER', text: 'https://id.quantmail.in/oidc' },
    { type: 'plain_text', name: 'QUANTID_CLIENT_ID', text: 'quanty' },
    ...(adminEmails ? [{ type: 'secret_text', name: 'ADMIN_EMAILS', text: adminEmails }] : []),
  ],
};
const form = new FormData();
form.append('metadata', new Blob([JSON.stringify(metadata)], { type: 'application/json' }));
form.append('worker.js', new Blob([bundle], { type: 'application/javascript+module' }), 'worker.js');
for (const [n, src] of modules) form.append(n, new Blob([src], { type: 'application/javascript+module' }), n);

async function cf(method, url, body, headers = {}) {
  const res = await fetch(url, { method, body, headers: { authorization: `Bearer ${token}`, ...headers } });
  let j = null;
  try { j = await res.json(); } catch { /* non-JSON */ }
  return { status: res.status, ok: res.ok && j?.success !== false, j };
}
const errs = (j) => (j?.errors || []).map((e) => `${e.code}: ${e.message}`).join('; ');

// Required secrets and the --no-admins delete are checked before anything is uploaded.
try {
  for (const line of await preflight({ cf, api: API, noAdmins, metadata })) console.log('preflight: ' + line);
} catch (e) {
  if (!(e instanceof PreflightError)) throw e;
  console.error('preflight failed: ' + e.message);
  process.exit(1);
}

const up = await cf('PUT', API, form);
if (!up.ok) { console.error(`upload failed (${up.status}) ${errs(up.j)}`); process.exit(1); }
console.log(`uploaded: status ${up.status}, id ${up.j.result?.id}, etag ${up.j.result?.etag}`);

const sd = await cf('POST', `${API}/subdomain`, JSON.stringify({ enabled: true, previews_enabled: false }), { 'content-type': 'application/json' });
console.log(sd.ok ? 'workers.dev route enabled: https://quanti.quantrinity.workers.dev' : `subdomain enable failed (${sd.status}) ${errs(sd.j)}`);
