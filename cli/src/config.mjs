// OpenCode V2 config handling: locate, parse (JSON/JSONC), merge the
// Quantrinity provider in, and write back atomically with a backup.
// Reference: https://opencode.ai/docs/providers/ (Custom provider) and
// https://opencode.ai/docs/config/ (file locations, `update` key).

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { KEY_ENV, containsKeyLike } from './key.mjs';

export const SCHEMA_URL = 'https://opencode.ai/config.json';
export const PROVIDER_ID = 'quantrinity';
export const PROVIDER_PACKAGE = '@opencode/ai/providers/openai-compatible';
export const DEFAULT_BASE = 'https://ai.quantrinity.in';
export const DEFAULT_MODEL = `${PROVIDER_ID}/quanty-code`;

export const MODELS = Object.freeze({
  'quanty-pro': { name: 'Quanty Pro' },
  'quanty-fast': { name: 'Quanty Fast' },
  'quanty-think': { name: 'Quanty Think' },
  'quanty-code': { name: 'Quanty Code' },
  'quanty-open': { name: 'Quanty Open' },
  'quanty-vision': { name: 'Quanty Vision' },
});

// API origin override from the environment. QUANTI_BASE_URL is the
// pre-rebrand name and is still read when QUANTY_BASE_URL is not set.
export function baseUrlFromEnv(env) {
  return env.QUANTY_BASE_URL || env.QUANTI_BASE_URL;
}

const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]', '::1']);

export function isPlainObject(v) {
  return v !== null && typeof v === 'object' && !Array.isArray(v);
}

// Turns QUANTY_BASE_URL (or --base-url) into the provider baseURL ending in /v1.
// Only https is accepted, except for loopback hosts used in local testing.
export function normalizeBaseUrl(input) {
  const raw = (input ?? '').trim() || DEFAULT_BASE;
  let url;
  try {
    url = new URL(raw);
  } catch {
    throw new Error(`Base URL is not a valid URL: ${raw}`);
  }
  const local = LOCAL_HOSTS.has(url.hostname);
  if (url.protocol !== 'https:' && !(local && url.protocol === 'http:')) {
    throw new Error(`Base URL must use https (http is allowed only for localhost): ${raw}`);
  }
  if (url.username || url.password) throw new Error('Base URL must not contain credentials');
  if (url.search || url.hash) throw new Error('Base URL must not contain a query string or fragment');
  let p = url.pathname.replace(/\/+$/, '');
  if (!p.endsWith('/v1')) p += '/v1';
  return `${url.protocol}//${url.host}${p}`;
}

export function defaultConfigDir({ homedir = os.homedir() } = {}) {
  // OpenCode reads the global config from ~/.config/opencode on every OS.
  return path.join(homedir, '.config', 'opencode');
}

// Picks the file to edit. An explicit path wins. Otherwise an existing
// opencode.jsonc is preferred, then opencode.json (created if missing).
// When both exist we stop: we cannot tell which one the user relies on.
export function resolveConfigPath({ override, dir, exists = fs.existsSync } = {}) {
  if (override) return path.resolve(override);
  const jsonc = path.join(dir, 'opencode.jsonc');
  const json = path.join(dir, 'opencode.json');
  const hasJsonc = exists(jsonc);
  const hasJson = exists(json);
  if (hasJsonc && hasJson) {
    throw new Error(
      `Both ${json} and ${jsonc} exist. Pass --config <file> to choose the one to update.`,
    );
  }
  return hasJsonc ? jsonc : json;
}

// Removes // and /* */ comments and trailing commas, leaving strings intact.
export function stripJsonc(text) {
  let s = String(text);
  if (s.charCodeAt(0) === 0xfeff) s = s.slice(1);
  let out = '';
  let inStr = false;
  for (let i = 0; i < s.length; ) {
    const c = s[i];
    if (inStr) {
      out += c;
      if (c === '\\') {
        out += s[i + 1] ?? '';
        i += 2;
        continue;
      }
      if (c === '"') inStr = false;
      i++;
      continue;
    }
    if (c === '"') {
      inStr = true;
      out += c;
      i++;
      continue;
    }
    if (c === '/' && s[i + 1] === '/') {
      while (i < s.length && s[i] !== '\n') i++;
      continue;
    }
    if (c === '/' && s[i + 1] === '*') {
      const end = s.indexOf('*/', i + 2);
      if (end === -1) throw new Error('Unterminated block comment');
      out += ' ';
      i = end + 2;
      continue;
    }
    out += c;
    i++;
  }
  return removeTrailingCommas(out);
}

function removeTrailingCommas(s) {
  let out = '';
  let inStr = false;
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (inStr) {
      out += c;
      if (c === '\\') {
        out += s[i + 1] ?? '';
        i++;
      } else if (c === '"') inStr = false;
      continue;
    }
    if (c === '"') {
      inStr = true;
      out += c;
      continue;
    }
    if (c === ',') {
      let j = i + 1;
      while (j < s.length && /\s/.test(s[j])) j++;
      if (s[j] === '}' || s[j] === ']') continue;
    }
    out += c;
  }
  return out;
}

export function parseConfigText(text, file = 'config') {
  if (String(text).trim() === '') return {};
  let value;
  try {
    value = JSON.parse(stripJsonc(text));
  } catch (err) {
    throw new Error(`Cannot parse ${file}: ${err.message}`);
  }
  if (!isPlainObject(value)) throw new Error(`${file} must contain a JSON object`);
  return value;
}

export function readConfig(file, { fsImpl = fs } = {}) {
  if (!fsImpl.existsSync(file)) return { exists: false, config: {}, text: '' };
  const text = fsImpl.readFileSync(file, 'utf8');
  return { exists: true, config: parseConfigText(text, file), text };
}

// Merges the Quantrinity provider into an existing config object.
// Keeps everything the user already set; only fills or corrects what the
// provider needs to work. Never writes the API key.
export function mergeConfig(existing, { baseURL, setDefaultModel = false } = {}) {
  if (!isPlainObject(existing)) throw new Error('Config must be a JSON object');
  const warnings = [];
  const cfg = structuredClone(existing);

  if (cfg.$schema === undefined) cfg.$schema = SCHEMA_URL;
  if (cfg.provider !== undefined) {
    warnings.push(
      'Config has an OpenCode 1.x "provider" key. Quanty Code writes the 2.x "providers" key; remove the old key if OpenCode reports it.',
    );
  }

  if (cfg.providers === undefined) cfg.providers = {};
  if (!isPlainObject(cfg.providers)) throw new Error('"providers" in the config is not an object');

  const current = cfg.providers[PROVIDER_ID];
  if (current !== undefined && !isPlainObject(current)) {
    throw new Error(`"providers.${PROVIDER_ID}" in the config is not an object`);
  }
  const p = current ?? {};

  if (p.name === undefined) p.name = 'Quantrinity';
  if (!Array.isArray(p.env)) p.env = [KEY_ENV];
  else if (!p.env.includes(KEY_ENV)) p.env = [...p.env, KEY_ENV];
  if (p.package !== undefined && p.package !== PROVIDER_PACKAGE) {
    warnings.push(`Replacing providers.${PROVIDER_ID}.package "${p.package}" with "${PROVIDER_PACKAGE}".`);
  }
  p.package = PROVIDER_PACKAGE;

  if (p.settings !== undefined && !isPlainObject(p.settings)) {
    throw new Error(`"providers.${PROVIDER_ID}.settings" in the config is not an object`);
  }
  p.settings = p.settings ?? {};
  p.settings.baseURL = baseURL;

  if (p.models !== undefined && !isPlainObject(p.models)) {
    throw new Error(`"providers.${PROVIDER_ID}.models" in the config is not an object`);
  }
  p.models = p.models ?? {};
  for (const [id, defaults] of Object.entries(MODELS)) {
    const m = p.models[id];
    p.models[id] = isPlainObject(m) ? { ...defaults, ...m } : { ...defaults };
  }
  cfg.providers[PROVIDER_ID] = p;

  if (cfg.model === undefined || setDefaultModel) {
    cfg.model = DEFAULT_MODEL;
  } else if (cfg.model !== DEFAULT_MODEL) {
    warnings.push(
      `Default model stays "${cfg.model}". Pass --set-default-model to use ${DEFAULT_MODEL}, or pick it with /models.`,
    );
  }

  if (cfg.update === undefined) cfg.update = 'disable';
  else if (cfg.update === 'auto') {
    warnings.push('"update" is "auto": OpenCode will update itself without asking. Consider "notify" or "disable".');
  }

  if (containsKeyLike(JSON.stringify(cfg))) {
    warnings.push(
      `The config contains what looks like a literal Quantrinity key. Remove it and use the ${KEY_ENV} environment variable instead.`,
    );
  }

  return { config: cfg, warnings };
}

export function configsEqual(a, b) {
  return JSON.stringify(a) === JSON.stringify(b);
}

export function serializeConfig(cfg) {
  return `${JSON.stringify(cfg, null, 2)}\n`;
}

function timestamp(now) {
  return now.toISOString().replace(/[-:]/g, '').replace(/\..*$/, '').replace('T', '-');
}

// Writes atomically (temp file + rename) and keeps a timestamped backup of
// the previous file next to it.
export function writeConfig(file, cfg, { fsImpl = fs, now = new Date() } = {}) {
  const dir = path.dirname(file);
  fsImpl.mkdirSync(dir, { recursive: true });
  let backup = null;
  if (fsImpl.existsSync(file)) {
    backup = `${file}.bak-${timestamp(now)}`;
    fsImpl.copyFileSync(file, backup);
  }
  const tmp = `${file}.tmp-${process.pid}-${Date.now()}`;
  try {
    fsImpl.writeFileSync(tmp, serializeConfig(cfg), { encoding: 'utf8', mode: 0o600 });
    fsImpl.renameSync(tmp, file);
  } catch (err) {
    try {
      fsImpl.rmSync(tmp, { force: true });
    } catch {
      // ignore cleanup failure
    }
    throw err;
  }
  return { backup };
}

export function hasComments(text) {
  return stripJsonc(text).replace(/\s/g, '') !== String(text).replace(/^\uFEFF/, '').replace(/\s/g, '');
}
