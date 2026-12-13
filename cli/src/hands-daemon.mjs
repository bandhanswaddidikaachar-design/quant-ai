// Quanty Hands — Desktop Hands Companion daemon (100% clean-room, MIT).
// Zero external runtime dependencies (Node 24 built-ins only). Pairs this
// machine with the Quanti Muse relay, heartbeats presence, and executes queued
// commands fail-closed: safe mode only runs a fixed read-only allowlist and
// shell_write stays disabled unless --allow-shell-write is passed.

import os from 'node:os';
import fs from 'node:fs';
import path from 'node:path';
import { exec } from 'node:child_process';

export const DESKTOP_CAPABILITIES = Object.freeze([
  'read_tree',
  'screenshot',
  'shell_read',
  'open_app',
  'tap',
  'type',
]);

export const SAFE_READ_COMMANDS = Object.freeze([
  'pwd',
  'hostname',
  'uptime',
  'whoami',
  'date',
  'uname',
  'ls',
  'dir',
]);

const SAFE_READ_SET = new Set(SAFE_READ_COMMANDS);
const SHELL_INJECTION = /[;&|><`$()\n\r\0]/;
const DEFAULT_POLL_INTERVAL_MS = 2_000;

export class HandsDaemonError extends Error {
  constructor(message, status = 0, code = 'HANDS_ERROR', cause) {
    super(message, cause === undefined ? undefined : { cause });
    this.name = 'HandsDaemonError';
    this.status = status;
    this.code = code;
  }
}

function requireNonEmptyString(value, field) {
  if (typeof value !== 'string' || value.trim() === '') {
    throw new HandsDaemonError(`${field} must be a non-empty string`, 0, 'INVALID_CONFIG');
  }
  return value.trim();
}

function defaultOsVersion() {
  const base = `${os.type()} ${os.release()} (${os.arch()})`;
  try {
    const version = os.version();
    return typeof version === 'string' && version.trim() !== '' ? `${base} — ${version}` : base;
  } catch {
    return base;
  }
}

function normalizeApiOrigin(input) {
  const raw = typeof input === 'string' ? input.trim() : '';
  if (raw === '') throw new HandsDaemonError('baseUrl is required', 0, 'INVALID_CONFIG');
  let url;
  try {
    url = new URL(raw);
  } catch {
    throw new HandsDaemonError(`baseUrl is not a valid URL: ${raw}`, 0, 'INVALID_CONFIG');
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') {
    throw new HandsDaemonError('baseUrl must use http or https', 0, 'INVALID_CONFIG');
  }
  if (url.username !== '' || url.password !== '') {
    throw new HandsDaemonError('baseUrl must not contain credentials', 0, 'INVALID_CONFIG');
  }
  if (url.search !== '' || url.hash !== '') {
    throw new HandsDaemonError('baseUrl must not contain a query or fragment', 0, 'INVALID_CONFIG');
  }
  let pathname = url.pathname.replace(/\/+$/, '');
  if (pathname.endsWith('/v1')) pathname = pathname.slice(0, -3);
  return `${url.protocol}//${url.host}${pathname}`;
}

function positiveInteger(value, field, fallback) {
  if (value === undefined) return fallback;
  const parsed = typeof value === 'number' ? value : Number(value);
  if (!Number.isFinite(parsed) || parsed <= 0) {
    throw new HandsDaemonError(`${field} must be a positive number`, 0, 'INVALID_CONFIG');
  }
  return Math.floor(parsed);
}

function extractCommands(payload) {
  if (Array.isArray(payload)) return payload;
  if (payload !== null && typeof payload === 'object') {
    if (Array.isArray(payload.commands)) return payload.commands;
    if (payload.data !== null && typeof payload.data === 'object' && Array.isArray(payload.data.commands)) {
      return payload.data.commands;
    }
  }
  return [];
}

function truncate(value, limit = 512) {
  const text = String(value ?? '');
  return text.length <= limit ? text : `${text.slice(0, limit)}…`;
}

function defaultExec(command) {
  return new Promise((resolve, reject) => {
    exec(
      command,
      { timeout: 15_000, maxBuffer: 1024 * 1024, windowsHide: true },
      (error, stdout, stderr) => {
        if (error) {
          error.stdout = stdout;
          error.stderr = stderr;
          reject(error);
          return;
        }
        resolve({ stdout: String(stdout ?? ''), stderr: String(stderr ?? '') });
      },
    );
  });
}

export class QuantiDesktopHandsDaemon {
  constructor(options = {}) {
    if (options === null || typeof options !== 'object') {
      throw new HandsDaemonError('options must be an object', 0, 'INVALID_CONFIG');
    }

    this.baseUrl = normalizeApiOrigin(options.baseUrl ?? options.url);
    this.tenantId = requireNonEmptyString(options.tenantId, 'tenantId');
    this.ownerId = requireNonEmptyString(options.ownerId, 'ownerId');
    this.name = typeof options.name === 'string' && options.name.trim() !== ''
      ? options.name.trim()
      : `Quanty Hands (${os.hostname()})`;
    this.alias = (typeof options.alias === 'string' && options.alias.trim() !== ''
      ? options.alias.trim()
      : process.platform === 'darwin' ? 'mac' : 'pc').toLowerCase();
    this.osVersion = typeof options.osVersion === 'string' && options.osVersion.trim() !== ''
      ? options.osVersion.trim()
      : defaultOsVersion();
    this.capabilities = Array.isArray(options.capabilities)
      ? options.capabilities.map(String)
      : [...DESKTOP_CAPABILITIES];
    this.pollIntervalMs = positiveInteger(options.pollIntervalMs, 'pollIntervalMs', DEFAULT_POLL_INTERVAL_MS);
    this.allowShellWrite = options.allowShellWrite === true;
    this.token = typeof options.token === 'string' && options.token.trim() !== '' ? options.token.trim() : null;
    this.now = typeof options.now === 'function' ? options.now : () => new Date();
    this.fetchImpl = options.fetchImpl ?? globalThis.fetch;
    if (typeof this.fetchImpl !== 'function') {
      throw new HandsDaemonError('fetchImpl must be a function', 0, 'INVALID_CONFIG');
    }
    this.execImpl = options.execImpl ?? defaultExec;
    if (typeof this.execImpl !== 'function') {
      throw new HandsDaemonError('execImpl must be a function', 0, 'INVALID_CONFIG');
    }
    this.deviceId = typeof options.deviceId === 'string' && options.deviceId.trim() !== ''
      ? options.deviceId.trim()
      : null;
    this.onError = typeof options.onError === 'function' ? options.onError : () => {};

    this.lastPair = null;
    this.lastHeartbeat = null;
    this.timer = null;
    this.stopped = true;
    this.ticking = false;
  }

  _headers() {
    const headers = {
      accept: 'application/json',
      'content-type': 'application/json',
      'x-quant-tenant-id': this.tenantId,
      'x-quant-owner-id': this.ownerId,
    };
    if (this.token !== null) headers.authorization = `Bearer ${this.token}`;
    return headers;
  }

  async _post(pathname, body) {
    const url = `${this.baseUrl}${pathname}`;
    let response;
    try {
      response = await this.fetchImpl(url, {
        method: 'POST',
        headers: this._headers(),
        body: JSON.stringify(body),
      });
    } catch (err) {
      const detail = err instanceof Error ? err.message : String(err);
      throw new HandsDaemonError(`Request to ${pathname} failed: ${detail}`, 0, 'NETWORK_ERROR', err);
    }
    if (response === null || typeof response !== 'object' || typeof response.ok !== 'boolean') {
      throw new HandsDaemonError(`Request to ${pathname} returned an invalid response`, 0, 'INVALID_RESPONSE');
    }
    if (!response.ok) {
      let detail = '';
      try {
        detail = await response.text();
      } catch {
        detail = '';
      }
      const suffix = detail.trim() === '' ? '' : `: ${truncate(detail)}`;
      throw new HandsDaemonError(
        `POST ${pathname} failed with HTTP ${response.status}${suffix}`,
        response.status,
        'HTTP_ERROR',
      );
    }
    if (response.status === 204) return {};
    try {
      return await response.json();
    } catch (err) {
      throw new HandsDaemonError(`POST ${pathname} returned invalid JSON`, 0, 'INVALID_RESPONSE', err);
    }
  }

  async pair() {
    const body = await this._post('/v1/muse/devices/pair', {
      tenantId: this.tenantId,
      ownerId: this.ownerId,
      name: this.name,
      alias: this.alias,
      platform: 'desktop',
      osVersion: this.osVersion,
      capabilities: this.capabilities,
    });
    const device = body !== null && typeof body === 'object' && body.device !== null && typeof body.device === 'object'
      ? body.device
      : body;
    const deviceId = device !== null && typeof device === 'object' ? device.deviceId : undefined;
    if (typeof deviceId !== 'string' || deviceId.trim() === '') {
      throw new HandsDaemonError('Pair response did not include a deviceId', 0, 'INVALID_RESPONSE');
    }
    this.deviceId = deviceId;
    this.lastPair = device;
    return device;
  }

  async sendHeartbeat() {
    const deviceId = this._requireDeviceId();
    const body = await this._post(`/v1/muse/devices/${encodeURIComponent(deviceId)}/heartbeat`, {
      tenantId: this.tenantId,
      ownerId: this.ownerId,
      deviceId,
      status: 'online',
      activeApp: 'desktop',
    });
    const device = body !== null && typeof body === 'object' && body.device !== null && typeof body.device === 'object'
      ? body.device
      : body;
    this.lastHeartbeat = device;
    return device;
  }

  async pollAndExecuteOnce() {
    const deviceId = this._requireDeviceId();
    const body = await this._post(`/v1/muse/devices/${encodeURIComponent(deviceId)}/poll`, {
      tenantId: this.tenantId,
      ownerId: this.ownerId,
      deviceId,
    });
    const outcomes = [];
    for (const command of extractCommands(body)) {
      const outcome = await this.executeCommand(command);
      await this._reportResult(deviceId, command, outcome);
      outcomes.push({
        commandId: command?.commandId ?? null,
        kind: command?.kind ?? null,
        ok: outcome.ok,
        ...(outcome.ok ? { result: outcome.result } : { error: outcome.error }),
      });
    }
    return outcomes;
  }

  // Always resolves with { ok, result } or { ok: false, error } so a hostile or
  // malformed command can never throw out of the polling loop.
  async executeCommand(command) {
    const commandId = command !== null && typeof command === 'object' ? command.commandId : undefined;
    if (typeof commandId !== 'string' || commandId.trim() === '') {
      return { ok: false, error: 'Command is missing a commandId' };
    }
    const kind = typeof command.kind === 'string' ? command.kind : '';
    const detail = typeof command.detail === 'string' ? command.detail : '';
    try {
      return { ok: true, result: await this._perform(kind, detail) };
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : String(err) };
    }
  }

  async _perform(kind, detail) {
    switch (kind) {
      case 'shell_read':
        return this._runSafeRead(detail);
      case 'shell_write': {
        if (!this.allowShellWrite) {
          throw new Error(
            'shell_write is disabled: start the daemon with --allow-shell-write to permit write commands',
          );
        }
        if (detail.trim() === '') throw new Error('shell_write command is empty');
        const out = await this.execImpl(detail);
        return {
          command: detail,
          stdout: typeof out?.stdout === 'string' ? out.stdout : '',
          stderr: typeof out?.stderr === 'string' ? out.stderr : '',
        };
      }
      case 'read_tree':
        return this._readDesktopTree();
      case 'screenshot':
        throw new Error('desktop screenshot requires a screen-capture helper and is not enabled in this build');
      case 'tap':
      case 'type':
      case 'open_app':
        throw new Error(
          `desktop ${kind} is disabled in safe mode; only shell_read and read_tree are executed automatically`,
        );
      default:
        throw new Error(`unsupported command kind "${String(kind)}"`);
    }
  }

  _runSafeRead(detail) {
    const trimmed = detail.trim();
    if (trimmed === '') throw new Error('shell_read command is empty');
    if (SHELL_INJECTION.test(trimmed)) {
      throw new Error('shell_read command contains disallowed shell metacharacters');
    }
    const parts = trimmed.split(/\s+/);
    const command = (parts[0] ?? '').toLowerCase();
    if (!SAFE_READ_SET.has(command)) {
      throw new Error(
        `shell_read command "${command}" is not in the safe allowlist (${SAFE_READ_COMMANDS.join(', ')})`,
      );
    }
    switch (command) {
      case 'pwd':
        return { command: trimmed, stdout: process.cwd() };
      case 'hostname':
        return { command: trimmed, stdout: os.hostname() };
      case 'uptime': {
        const seconds = Math.floor(os.uptime());
        return { command: trimmed, stdout: `${seconds} seconds`, uptimeSeconds: seconds };
      }
      case 'whoami': {
        let username;
        try {
          username = os.userInfo().username;
        } catch {
          username = process.env.USERNAME ?? process.env.USER ?? 'unknown';
        }
        return { command: trimmed, stdout: username };
      }
      case 'date':
        return { command: trimmed, stdout: this.now().toISOString() };
      case 'uname':
        return { command: trimmed, stdout: `${os.type()} ${os.release()} ${os.arch()}` };
      case 'ls':
      case 'dir':
        return this._listDirectory(parts.slice(1));
      default:
        throw new Error(`shell_read command "${command}" is not implemented`);
    }
  }

  _listDirectory(args) {
    if (args.some((arg) => arg.startsWith('-'))) {
      throw new Error('ls/dir flags are not supported in safe mode');
    }
    if (args.length > 1) throw new Error('ls/dir accepts at most one path argument');
    const target = args[0] ?? '.';
    if (SHELL_INJECTION.test(target)) {
      throw new Error('directory path contains disallowed metacharacters');
    }
    const root = process.cwd();
    const resolved = path.resolve(root, target);
    const relative = path.relative(root, resolved);
    if (relative === '..' || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative)) {
      throw new Error('directory outside the working directory is not allowed');
    }
    let stat;
    try {
      stat = fs.statSync(resolved);
    } catch {
      throw new Error(`directory not found: ${target}`);
    }
    if (!stat.isDirectory()) throw new Error(`not a directory: ${target}`);
    const entries = fs
      .readdirSync(resolved, { withFileTypes: true })
      .slice(0, 500)
      .map((entry) => ({
        name: entry.name,
        type: entry.isDirectory()
          ? 'dir'
          : entry.isFile()
            ? 'file'
            : entry.isSymbolicLink()
              ? 'symlink'
              : 'other',
      }));
    return { command: `ls ${target}`.trim(), cwd: root, path: resolved, entries };
  }

  _readDesktopTree() {
    const listing = this._listDirectory([]);
    const tree = listing.entries.map((entry, index) => ({
      id: `fs:${index}:${entry.name}`,
      text: entry.name,
      contentDesc: entry.type,
      className: entry.type === 'dir' ? 'directory' : 'file',
      bounds: { x: 0, y: 0, width: 0, height: 0 },
      clickable: false,
      editable: false,
      isPassword: false,
      sensitive: false,
    }));
    return { root: listing.path, nodeCount: tree.length, tree };
  }

  async _reportResult(deviceId, command, outcome) {
    const commandId = command?.commandId;
    if (typeof commandId !== 'string' || commandId.trim() === '') return;
    const payload = {
      tenantId: this.tenantId,
      ownerId: this.ownerId,
      deviceId,
      commandId,
      ok: outcome.ok,
    };
    if (outcome.ok) {
      if (outcome.result !== undefined) payload.result = outcome.result;
    } else {
      payload.error = outcome.error ?? 'Command failed on the desktop daemon';
    }
    await this._post(
      `/v1/muse/devices/${encodeURIComponent(deviceId)}/commands/${encodeURIComponent(commandId)}/result`,
      payload,
    );
  }

  _requireDeviceId() {
    if (typeof this.deviceId !== 'string' || this.deviceId.trim() === '') {
      throw new HandsDaemonError('Daemon is not paired yet: call pair() before polling', 0, 'NOT_PAIRED');
    }
    return this.deviceId;
  }

  // Pairs if needed, runs the first heartbeat + poll, then schedules the loop.
  async start() {
    if (!this.stopped) return this;
    this.stopped = false;
    try {
      if (!this.deviceId) await this.pair();
      await this.sendHeartbeat();
      await this.pollAndExecuteOnce();
    } catch (err) {
      this.stopped = true;
      throw err;
    }
    this._schedule();
    return this;
  }

  stop() {
    this.stopped = true;
    if (this.timer !== null) {
      clearTimeout(this.timer);
      this.timer = null;
    }
  }

  _schedule() {
    if (this.stopped) return;
    this.timer = setTimeout(() => {
      this.timer = null;
      this._tick()
        .catch((err) => {
          try {
            this.onError(err);
          } catch {
            // An error handler must never break the polling loop.
          }
        })
        .finally(() => this._schedule());
    }, this.pollIntervalMs);
  }

  async _tick() {
    if (this.ticking || this.stopped) return;
    this.ticking = true;
    try {
      await this.sendHeartbeat();
      await this.pollAndExecuteOnce();
    } finally {
      this.ticking = false;
    }
  }
}
