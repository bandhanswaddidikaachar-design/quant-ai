// Connectors Hub: encrypted per-user connector tokens, audit log, pending write actions.
// Uploaded as a second Worker module by scripts/deploy.mjs and imported by worker.js.
// No imports: keep this file self-contained so node tests can load it directly.

const enc = new TextEncoder();
const dec = new TextDecoder();

export const CONNECTORS = Object.freeze({
  quantmail: { name: 'QuantMail', keyRe: /^qm_live_[A-Za-z0-9_-]{20,200}$/, scope: 'mail.read mail.draft mail.send' },
});

export class ConnectorError extends Error {
  constructor(status, code, message) { super(message); this.status = status; this.code = code; }
}

function toB64(u8) {
  let s = '';
  for (let i = 0; i < u8.length; i += 0x8000) s += String.fromCharCode.apply(null, u8.subarray(i, i + 0x8000));
  return btoa(s);
}
function fromB64(b64) {
  const bin = atob(b64);
  const u = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) u[i] = bin.charCodeAt(i);
  return u;
}

// ---------- crypto ----------
// CONNECTOR_KEK is a Worker secret: 32 random bytes, base64. It never leaves the Worker.
// Each user gets their own AES-256-GCM key: HKDF-SHA-256(KEK, salt, info = "user:<id>").
// AAD binds the ciphertext to (user, connector, version), so a row moved to another user or
// connector fails authentication instead of decrypting.
const KEY_VERSION = 1;
const HKDF_SALT = enc.encode('quanty-connector-kek-v1');
let kekCache = null; // { raw: string, key: CryptoKey }

async function kekKey(env) {
  const raw = typeof env?.CONNECTOR_KEK === 'string' ? env.CONNECTOR_KEK.trim() : '';
  if (kekCache && kekCache.raw === raw) return kekCache.key;
  let bytes = null;
  try { bytes = raw ? fromB64(raw) : null; } catch { bytes = null; }
  if (!bytes || bytes.length !== 32) throw new ConnectorError(503, 'CONNECTORS_UNAVAILABLE', 'Connectors are not configured on this server.');
  const key = await crypto.subtle.importKey('raw', bytes, 'HKDF', false, ['deriveKey']);
  kekCache = { raw, key };
  return key;
}

async function userKey(env, userId) {
  if (typeof userId !== 'string' || !userId) throw new ConnectorError(400, 'BAD_USER', 'Missing user.');
  return crypto.subtle.deriveKey(
    { name: 'HKDF', hash: 'SHA-256', salt: HKDF_SALT, info: enc.encode('user:' + userId) },
    await kekKey(env),
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt', 'decrypt'],
  );
}

const aad = (userId, connector, v) => enc.encode(`${userId}|${connector}|v${v}`);

export async function encryptSecret(env, userId, connector, plaintext) {
  if (typeof plaintext !== 'string' || !plaintext) throw new ConnectorError(400, 'BAD_SECRET', 'Missing key.');
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ct = await crypto.subtle.encrypt(
    { name: 'AES-GCM', iv, additionalData: aad(userId, connector, KEY_VERSION) },
    await userKey(env, userId),
    enc.encode(plaintext),
  );
  return { ciphertext: toB64(new Uint8Array(ct)), iv: toB64(iv), keyVersion: KEY_VERSION };
}

// Returns the plaintext, or null when the row does not authenticate (wrong user, connector, KEK or tampered).
export async function decryptSecret(env, userId, connector, row) {
  if (!row || typeof row.ciphertext !== 'string' || typeof row.iv !== 'string') return null;
  const v = row.key_version ?? row.keyVersion ?? KEY_VERSION;
  const key = await userKey(env, userId);
  try {
    const pt = await crypto.subtle.decrypt(
      { name: 'AES-GCM', iv: fromB64(row.iv), additionalData: aad(userId, connector, v) },
      key,
      fromB64(row.ciphertext),
    );
    return dec.decode(pt);
  } catch {
    return null;
  }
}

// ---------- storage ----------
const hintOf = (secret) => secret.slice(0, 8) + '…' + secret.slice(-4);

export function connectorInfo(connector) {
  return Object.prototype.hasOwnProperty.call(CONNECTORS, connector) ? CONNECTORS[connector] : null;
}

// Throws unless `secret` is a well-formed key for `connector`; returns the trimmed key.
export function validateConnectorKey(connector, secret) {
  const info = connectorInfo(connector);
  if (!info) throw new ConnectorError(404, 'UNKNOWN_CONNECTOR', 'Unknown connector.');
  if (typeof secret !== 'string' || !info.keyRe.test(secret.trim())) throw new ConnectorError(400, 'BAD_KEY', `That does not look like a ${info.name} key.`);
  return secret.trim();
}

export async function saveConnectorToken(env, userId, connector, secret) {
  const s = validateConnectorKey(connector, secret);
  const info = connectorInfo(connector);
  const e = await encryptSecret(env, userId, connector, s);
  const t = Date.now();
  // Replacing the key also cancels pending actions, as disconnect does, so a send prepared under the
  // old key (or another QuantMail account) is never run with the new one.
  await env.DB.batch([
    env.DB.prepare(
      `INSERT INTO connector_tokens (user_id, connector, ciphertext, iv, key_version, hint, scope, status, created_at, updated_at)
       VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, 'active', ?8, ?8)
       ON CONFLICT(user_id, connector) DO UPDATE SET ciphertext = ?3, iv = ?4, key_version = ?5, hint = ?6, scope = ?7, status = 'active', updated_at = ?8`,
    ).bind(userId, connector, e.ciphertext, e.iv, e.keyVersion, hintOf(s), info.scope, t),
    env.DB.prepare("UPDATE tool_actions SET status = 'cancelled', decided_at = ?3 WHERE user_id = ?1 AND connector = ?2 AND status = 'pending'")
      .bind(userId, connector, t),
  ]);
  return { connector, hint: hintOf(s), scope: info.scope, status: 'active' };
}

// Plaintext key for server-side use only. Never return it to a client.
export async function loadConnectorToken(env, userId, connector) {
  const row = await env.DB.prepare('SELECT ciphertext, iv, key_version, status FROM connector_tokens WHERE user_id = ?1 AND connector = ?2')
    .bind(userId, connector).first();
  if (!row || row.status !== 'active') return null;
  return decryptSecret(env, userId, connector, row);
}

export async function deleteConnectorToken(env, userId, connector) {
  // One batch, so pending actions are never left behind for a connector that is gone.
  const [r] = await env.DB.batch([
    env.DB.prepare('DELETE FROM connector_tokens WHERE user_id = ?1 AND connector = ?2').bind(userId, connector),
    env.DB.prepare("UPDATE tool_actions SET status = 'cancelled', decided_at = ?3 WHERE user_id = ?1 AND connector = ?2 AND status = 'pending'")
      .bind(userId, connector, Date.now()),
  ]);
  return (r.meta?.changes || 0) > 0;
}

export async function listConnectors(env, userId) {
  const { results } = await env.DB.prepare('SELECT connector, hint, scope, status, created_at, updated_at, last_used_at FROM connector_tokens WHERE user_id = ?1')
    .bind(userId).all();
  const byId = new Map(results.map((r) => [r.connector, r]));
  return Object.entries(CONNECTORS).map(([id, c]) => {
    const r = byId.get(id);
    return {
      id, name: c.name, scope: c.scope,
      connected: !!r && r.status === 'active',
      status: r ? r.status : 'disconnected',
      hint: r ? r.hint : null,
      connectedAt: r ? r.created_at : null,
      lastUsedAt: r ? r.last_used_at : null,
    };
  });
}

const AUDIT_DETAIL_MAX = 300;
export async function audit(env, userId, connector, action, { tool = '', status = 'ok', detail = '' } = {}) {
  await env.DB.prepare('INSERT INTO connector_audit (id, user_id, connector, action, tool, status, detail, created_at) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)')
    .bind('ca_' + crypto.randomUUID().replace(/-/g, ''), userId, connector, action, tool, status, String(detail).slice(0, AUDIT_DETAIL_MAX), Date.now()).run();
}

export async function listAudit(env, userId, limit = 50) {
  const v = Number(limit);
  const n = Number.isFinite(v) ? Math.max(1, Math.min(200, Math.trunc(v))) : 50;
  const { results } = await env.DB.prepare('SELECT id, connector, action, tool, status, detail, created_at FROM connector_audit WHERE user_id = ?1 ORDER BY created_at DESC LIMIT ?2')
    .bind(userId, n).all();
  return results.map((r) => ({ id: r.id, connector: r.connector, action: r.action, tool: r.tool, status: r.status, detail: r.detail, at: r.created_at }));
}
