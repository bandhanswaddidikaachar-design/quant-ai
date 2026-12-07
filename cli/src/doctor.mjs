// `quanty doctor`: checks the local setup without changing anything.

import { spawnSync as nodeSpawnSync } from 'node:child_process';
import { KEY_ENV, isValidKey, maskKey, redact } from './key.mjs';
import { findExecutable } from './which.mjs';
import { buildCmdInvocation, needsCmdShell, passwordWarnings } from './launcher.mjs';
import { PROVIDER_ID, baseUrlFromEnv, normalizeBaseUrl, readConfig } from './config.mjs';
import { MIN_OPENCODE, compareVersions, isUnsafeOpencode, parseVersion } from './version.mjs';

export const MIN_NODE_MAJOR = 20;
const ONLINE_TIMEOUT_MS = 10_000;

export { MIN_OPENCODE, compareVersions, isUnsafeOpencode, parseVersion };

export function opencodeVersion(bin, { spawnSync = nodeSpawnSync, platform = process.platform, env = process.env } = {}) {
  let command = bin;
  let args = ['--version'];
  const options = { encoding: 'utf8', timeout: 10_000, windowsHide: true };
  if (needsCmdShell(bin, platform)) {
    const inv = buildCmdInvocation(bin, args, env);
    command = inv.command;
    args = inv.args;
    options.windowsVerbatimArguments = true;
  }
  const res = spawnSync(command, args, options);
  if (res.error || res.status !== 0) return null;
  return parseVersion(`${res.stdout ?? ''}\n${res.stderr ?? ''}`);
}

// Calls GET <base>/v1/models with the key. Errors never contain the key.
export async function checkOnline(baseURL, key, { fetchImpl = globalThis.fetch } = {}) {
  if (typeof fetchImpl !== 'function') return { ok: false, detail: 'fetch is not available in this Node version' };
  try {
    const res = await fetchImpl(`${baseURL}/models`, {
      method: 'GET',
      headers: { Authorization: `Bearer ${key}`, Accept: 'application/json' },
      signal: AbortSignal.timeout(ONLINE_TIMEOUT_MS),
      redirect: 'error',
    });
    if (res.status === 401 || res.status === 403) {
      return { ok: false, detail: `the API rejected the key (HTTP ${res.status})` };
    }
    if (!res.ok) return { ok: false, detail: `HTTP ${res.status} from ${baseURL}/models` };
    let body;
    try {
      body = await res.json();
    } catch {
      return { ok: false, detail: 'the response was not JSON' };
    }
    const ids = Array.isArray(body?.data) ? body.data.map((m) => m?.id).filter((id) => typeof id === 'string') : [];
    return { ok: true, detail: `${ids.length} model(s) available`, ids };
  } catch (err) {
    const msg = err?.name === 'TimeoutError' ? `no response within ${ONLINE_TIMEOUT_MS / 1000}s` : err?.message ?? String(err);
    return { ok: false, detail: redact(msg, key) };
  }
}

// Returns { checks: [{status, label, detail}], ok }.
// status is "ok", "warn" or "fail"; any "fail" makes ok false.
export async function runDoctor(opts = {}) {
  const {
    env = process.env,
    platform = process.platform,
    nodeVersion = process.versions.node,
    configPath,
    online = false,
    find = (name) => findExecutable(name, { env, platform }),
    getVersion = (bin) => opencodeVersion(bin, { platform, env }),
    read = (file) => readConfig(file),
    fetchImpl,
  } = opts;
  const checks = [];
  const add = (status, label, detail) => checks.push({ status, label, detail });

  const nodeMajor = Number(String(nodeVersion).split('.')[0]);
  if (nodeMajor >= MIN_NODE_MAJOR) add('ok', 'Node.js', `v${nodeVersion}`);
  else add('fail', 'Node.js', `v${nodeVersion}; version ${MIN_NODE_MAJOR} or newer is required`);

  const bin = find('opencode');
  if (!bin) {
    add('fail', 'OpenCode', 'not found on PATH. Install it from https://opencode.ai/docs/');
  } else {
    const v = getVersion(bin);
    if (!v) add('warn', 'OpenCode', `${bin} (version unknown; ${MIN_OPENCODE.raw} or newer is required)`);
    else if (isUnsafeOpencode(v)) {
      add('fail', 'OpenCode', `${v.raw} at ${bin} has known security issues. Upgrade to ${MIN_OPENCODE.raw} or newer.`);
    } else if (v.major < 2) {
      add('warn', 'OpenCode', `${v.raw} at ${bin}. Quanty Code writes OpenCode 2.x config; upgrade OpenCode for the provider to load.`);
    } else add('ok', 'OpenCode', `${v.raw} at ${bin}`);
  }

  const key = env[KEY_ENV];
  if (!key) add('fail', KEY_ENV, 'not set');
  else if (!isValidKey(key)) add('fail', KEY_ENV, `${maskKey(key)}; expected qk_live_ followed by at least 20 characters`);
  else add('ok', KEY_ENV, maskKey(key));

  let baseURL = null;
  try {
    baseURL = normalizeBaseUrl(baseUrlFromEnv(env));
    add('ok', 'API base URL', baseURL);
  } catch (err) {
    add('fail', 'API base URL', err.message);
  }

  if (configPath) {
    try {
      const { exists, config } = read(configPath);
      const provider = config?.providers?.[PROVIDER_ID];
      if (!exists) add('warn', 'OpenCode config', `${configPath} does not exist. Run "quanty setup".`);
      else if (!provider) add('warn', 'OpenCode config', `${configPath} has no "${PROVIDER_ID}" provider. Run "quanty setup".`);
      else {
        const cfgBase = provider?.settings?.baseURL;
        if (baseURL && cfgBase !== baseURL) {
          add('warn', 'OpenCode config', `${configPath} points to ${cfgBase}, but the current base URL is ${baseURL}. Run "quanty setup" again.`);
        } else add('ok', 'OpenCode config', configPath);
      }
    } catch (err) {
      add('fail', 'OpenCode config', err.message);
    }
  }

  for (const w of passwordWarnings(env)) add('warn', 'Server password', w);

  if (online) {
    if (!isValidKey(key) || !baseURL) add('fail', 'API reachability', 'skipped: key or base URL is invalid');
    else {
      const res = await checkOnline(baseURL, key, { fetchImpl });
      add(res.ok ? 'ok' : 'fail', 'API reachability', res.detail);
    }
  }

  return { checks, ok: !checks.some((c) => c.status === 'fail') };
}

export function formatChecks(checks) {
  const tag = { ok: '[ok]  ', warn: '[warn]', fail: '[fail]' };
  return checks.map((c) => `${tag[c.status]} ${c.label}: ${c.detail}`).join('\n');
}
