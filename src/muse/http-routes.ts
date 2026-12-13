// ============================================================================
// Quanti Muse — Clean HTTP + SSE Route Handler for `/v1/muse/*`
// ============================================================================
//
// Zero runtime dependencies (`node:http`, `node:crypto` only). Every route is
// strictly tenant/owner scoped by an HMAC-SHA256 signed session token:
//
//   POST /v1/muse/session  -> mints { token, tenantId, ownerId, expiresAt }
//   All other /v1/muse/*   -> Authorization: Bearer <token> (or ?token= on SSE)
//
// The verified token is the ONLY source of (tenantId, ownerId). Client-asserted
// tenant/owner headers or body fields that disagree with the token are rejected
// with 403. Destructive device actions and destructive QuantOS app actions fail
// closed behind approvals. Sensitive screens (password / OTP / CAPTCHA) pause
// into a human hand-off. SSE connections are tracked so the server can end them
// on shutdown, guaranteeing ephemeral-port tests never hang.

import { createHmac, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { createQuantAiError, QuantAiError } from '../errors.js';
import type { HermesMemoryAndSkills } from '../hermes-brain.js';
import type { NotificationTier } from '../openclaw-daemon.js';
import {
  QuantiDeviceRelay,
  parseDeviceMention,
  type AccessibilityNode,
  type ApprovalScope,
  type CommandResultFrameInput,
  type DevicePlatform,
  type DeviceStatus,
  type DispatchCommandResult,
  type HandsActionKind,
  type MuseApprovalStatus,
  type PairedDevice,
  type TapRipple,
} from './device-relay.js';
import { QuantiVoiceHub } from './voice-session.js';
import {
  QuantiPersonaMemoryStore,
  type AgentPersonaPatch,
  type MarkdownBrainFileName,
} from './persona-memory.js';
import { QuantiGoalsAndFeed } from './goals-feed.js';
import {
  QuantOsBridge,
  listQuantOsApps,
  type ChatChannel,
} from './quantos-bridge.js';

// ----------------------------------------------------------------------------
// Public surface
// ----------------------------------------------------------------------------

export interface MuseRouteDeps {
  readonly deviceRelay: QuantiDeviceRelay;
  readonly voiceHub: QuantiVoiceHub;
  readonly personaMemory: QuantiPersonaMemoryStore;
  readonly goalsFeed: QuantiGoalsAndFeed;
  readonly quantOsBridge: QuantOsBridge;
  readonly brain: HermesMemoryAndSkills;
}

export interface MuseRouteContext {
  readonly method: string;
  readonly pathname: string;
  readonly url: URL;
  /** Tracked by `createQuantAiServer` and force-ended on `close()`. */
  readonly sseConnections?: Set<ServerResponse>;
}

export interface MuseTimelineStep {
  readonly step: string;
  readonly status: string;
  readonly detail: string;
}

const MUSE_ALLOWED_EXACT_ORIGINS: ReadonlySet<string> = new Set([
  'https://ai.quantrinity.in',
  'https://quantmail.in',
]);

const MAX_BODY_BYTES = 4 * 1024 * 1024;

// ----------------------------------------------------------------------------
// Scoped CORS — never `*`; only first-party web origins and loopback dev
// ----------------------------------------------------------------------------

/** True for the explicit first-party origins plus loopback dev servers. */
export function isAllowedMuseOrigin(origin: string | undefined): boolean {
  if (typeof origin !== 'string' || origin.trim().length === 0) return false;
  const value = origin.trim();
  if (MUSE_ALLOWED_EXACT_ORIGINS.has(value)) return true;
  if (/^https:\/\/[a-z0-9-]+(?:\.[a-z0-9-]+)*\.quantrinity\.in$/i.test(value)) return true;
  if (/^http:\/\/(?:(?:127\.0\.0\.1)|(?:localhost))(?::\d+)?$/i.test(value)) return true;
  return false;
}

/**
 * Builds the `/v1/muse/*` CORS response headers for one request. The
 * `Access-Control-Allow-Origin` header is only emitted for an allowed origin;
 * a missing or disallowed origin gets no ACAO at all. `Vary: Origin` is always
 * present so shared caches never reuse one origin's response for another.
 */
export function museCorsHeaders(req: IncomingMessage): Record<string, string> {
  const origin = headerValue(req, 'origin');
  const headers: Record<string, string> = {
    'access-control-allow-methods': 'GET, POST, PUT, DELETE, OPTIONS',
    'access-control-allow-headers':
      'Content-Type, Authorization, X-Quant-Tenant, X-Quant-Owner, X-Quant-Signature',
    'access-control-max-age': '600',
    vary: 'Origin',
  };
  if (origin !== undefined && isAllowedMuseOrigin(origin)) {
    headers['access-control-allow-origin'] = origin;
  }
  return headers;
}

// ----------------------------------------------------------------------------
// Signed session tokens (HMAC-SHA256 over base64url `{ tenantId, ownerId, iat, exp }`)
// ----------------------------------------------------------------------------

const SESSION_TOKEN_TTL_MS = 12 * 60 * 60 * 1000;

const MUSE_SESSION_SECRET: Buffer = (() => {
  const fromEnv = process.env.QUANT_MUSE_SESSION_SECRET;
  if (typeof fromEnv === 'string' && fromEnv.trim().length > 0) {
    return Buffer.from(fromEnv, 'utf8');
  }
  return randomBytes(32);
})();

export interface MuseSessionClaims {
  readonly tenantId: string;
  readonly ownerId: string;
  readonly iat: number;
  readonly exp: number;
}

export interface MintedMuseSessionToken {
  readonly token: string;
  readonly tenantId: string;
  readonly ownerId: string;
  readonly expiresAt: string;
}

function signSessionPayload(payloadB64: string): string {
  return createHmac('sha256', MUSE_SESSION_SECRET).update(payloadB64, 'utf8').digest('base64url');
}

/** Mints an HMAC-SHA256 signed session token bound to (tenantId, ownerId). */
export function mintMuseSessionToken(
  tenantId: string,
  ownerId: string,
  now: () => number = Date.now,
): MintedMuseSessionToken {
  const scopedTenant = typeof tenantId === 'string' ? tenantId.trim() : '';
  const scopedOwner = typeof ownerId === 'string' ? ownerId.trim() : '';
  if (scopedTenant.length === 0) {
    throw createQuantAiError('tenantId must be a non-empty string', 400, 'INVALID_REQUEST');
  }
  if (scopedOwner.length === 0) {
    throw createQuantAiError('ownerId must be a non-empty string', 400, 'INVALID_REQUEST');
  }
  const iat = Math.floor(now() / 1000);
  const exp = iat + Math.floor(SESSION_TOKEN_TTL_MS / 1000);
  const payloadB64 = Buffer.from(
    JSON.stringify({ tenantId: scopedTenant, ownerId: scopedOwner, iat, exp }),
    'utf8',
  ).toString('base64url');
  const token = `${payloadB64}.${signSessionPayload(payloadB64)}`;
  return Object.freeze({
    token,
    tenantId: scopedTenant,
    ownerId: scopedOwner,
    expiresAt: new Date(exp * 1000).toISOString(),
  });
}

/**
 * Verifies an HMAC-SHA256 session token with `timingSafeEqual`. Returns `null`
 * for a malformed, forged, or expired token.
 */
export function verifyMuseSessionToken(
  token: string,
  now: () => number = Date.now,
): MuseSessionClaims | null {
  if (typeof token !== 'string') return null;
  const dot = token.indexOf('.');
  if (dot <= 0 || dot === token.length - 1) return null;
  const payloadB64 = token.slice(0, dot);
  const receivedSig = token.slice(dot + 1);

  const expected = Buffer.from(signSessionPayload(payloadB64), 'utf8');
  const received = Buffer.from(receivedSig, 'utf8');
  if (expected.length !== received.length) return null;
  if (!timingSafeEqual(expected, received)) return null;

  let parsed: unknown;
  try {
    parsed = JSON.parse(Buffer.from(payloadB64, 'base64url').toString('utf8'));
  } catch {
    return null;
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) return null;

  const record = parsed as Record<string, unknown>;
  const tenantId = typeof record.tenantId === 'string' ? record.tenantId.trim() : '';
  const ownerId = typeof record.ownerId === 'string' ? record.ownerId.trim() : '';
  const iat = record.iat;
  const exp = record.exp;
  if (tenantId.length === 0 || ownerId.length === 0) return null;
  if (typeof iat !== 'number' || !Number.isFinite(iat)) return null;
  if (typeof exp !== 'number' || !Number.isFinite(exp)) return null;
  if (Math.floor(now() / 1000) >= exp) return null;

  return Object.freeze({ tenantId, ownerId, iat, exp });
}

function safeEqualString(expected: string, received: string): boolean {
  const a = Buffer.from(expected, 'utf8');
  const b = Buffer.from(received, 'utf8');
  if (a.length !== b.length) return false;
  return timingSafeEqual(a, b);
}

const LOOPBACK_ADDRESSES: ReadonlySet<string> = new Set([
  '127.0.0.1',
  '::1',
  '::ffff:127.0.0.1',
]);

function isLoopbackRequest(req: IncomingMessage): boolean {
  const address = req.socket.remoteAddress;
  return typeof address === 'string' && LOOPBACK_ADDRESSES.has(address);
}

function bearerToken(req: IncomingMessage): string | undefined {
  const header = headerValue(req, 'authorization');
  if (header === undefined) return undefined;
  const match = /^Bearer\s+(\S+)$/i.exec(header);
  return match?.[1];
}

function isProduction(): boolean {
  return process.env.NODE_ENV === 'production';
}

/** Per-response CORS headers, applied by every JSON helper without threading req. */
const museCorsByResponse = new WeakMap<ServerResponse, Record<string, string>>();

const SENSITIVE_MESSAGE = /password|passcode|otp|verification code|one[- ]time code|captcha|\bcvv\b|\bpin\b/i;

interface QuantOsMention {
  readonly pattern: RegExp;
  readonly appId: 'quant-mail' | 'quant-zing' | 'quant-git' | 'quant-y' | 'quant-cooks';
  readonly readAction: string;
  readonly destructiveAction?: string;
}

const QUANT_OS_MENTIONS: readonly QuantOsMention[] = Object.freeze([
  {
    pattern: /quantmail|quant\s*mail|quant-mail/i,
    appId: 'quant-mail',
    readAction: 'inbox_summary',
    destructiveAction: 'send_mail',
  },
  {
    pattern: /quantzing|quant\s*zing|quant-zing/i,
    appId: 'quant-zing',
    readAction: 'feed_digest',
    destructiveAction: 'post_update',
  },
  {
    pattern: /quantgit|quant\s*git|quant-git/i,
    appId: 'quant-git',
    readAction: 'ci_status',
  },
  {
    pattern: /quantcooks|quant\s*cooks|quant-cooks/i,
    appId: 'quant-cooks',
    readAction: 'list_projects',
  },
  {
    pattern: /quanty\b|quant-y|deep\s+research/i,
    appId: 'quant-y',
    readAction: 'deep_research',
  },
]);

const DESTRUCTIVE_INTENT = /\bsend\b|\bpost\b|publish|tweet|\breply\b|\bmail\s+to\b/i;

// ----------------------------------------------------------------------------
// HTTP helpers
// ----------------------------------------------------------------------------

function sendMuseJson(
  res: ServerResponse,
  statusCode: number,
  body: unknown,
  extraHeaders: Record<string, string> = {},
): void {
  const payload = JSON.stringify(body);
  res.writeHead(statusCode, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': Buffer.byteLength(payload),
    'cache-control': 'no-store',
    ...(museCorsByResponse.get(res) ?? {}),
    ...extraHeaders,
  });
  res.end(payload);
}

function sendMuseError(res: ServerResponse, err: unknown): void {
  if (err instanceof QuantAiError) {
    sendMuseJson(res, err.statusCode, {
      error: {
        code: err.code,
        message: err.message,
        ...(err.details !== undefined ? { details: err.details } : {}),
      },
    });
    return;
  }
  sendMuseJson(res, 500, {
    error: {
      code: 'INTERNAL_ERROR',
      message: 'Internal Muse server error',
    },
  });
}

async function readRawBody(req: IncomingMessage): Promise<string> {
  const chunks: Buffer[] = [];
  let totalBytes = 0;
  for await (const chunk of req) {
    const buf = typeof chunk === 'string' ? Buffer.from(chunk, 'utf8') : chunk;
    totalBytes += buf.length;
    if (totalBytes > MAX_BODY_BYTES) {
      throw createQuantAiError('Request payload exceeds 4 MiB limit', 413, 'INVALID_REQUEST');
    }
    chunks.push(buf);
  }
  return Buffer.concat(chunks).toString('utf8');
}

function parseJsonObject(raw: string): Record<string, unknown> {
  const trimmed = raw.trim();
  if (trimmed.length === 0) return {};
  let parsed: unknown;
  try {
    parsed = JSON.parse(trimmed);
  } catch {
    throw createQuantAiError('Request body must be valid JSON', 400, 'INVALID_REQUEST');
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    throw createQuantAiError('Request body must be a JSON object', 400, 'INVALID_REQUEST');
  }
  return parsed as Record<string, unknown>;
}

function headerValue(req: IncomingMessage, name: string): string | undefined {
  const raw = req.headers[name];
  if (Array.isArray(raw)) {
    const first = raw[0];
    return typeof first === 'string' && first.trim().length > 0 ? first.trim() : undefined;
  }
  return typeof raw === 'string' && raw.trim().length > 0 ? raw.trim() : undefined;
}

function bodyString(body: Record<string, unknown>, key: string): string | undefined {
  const value = body[key];
  return typeof value === 'string' && value.trim().length > 0 ? value.trim() : undefined;
}

function firstNonEmpty(...values: readonly (string | undefined)[]): string | undefined {
  for (const value of values) {
    if (typeof value === 'string' && value.trim().length > 0) return value.trim();
  }
  return undefined;
}

function resolveTenantId(body: Record<string, unknown>, url: URL, req: IncomingMessage): string {
  return (
    firstNonEmpty(
      bodyString(body, 'tenantId'),
      url.searchParams.get('tenantId') ?? undefined,
      headerValue(req, 'x-quant-tenant'),
      headerValue(req, 'x-quant-tenant-id'),
    ) ?? 'default-tenant'
  );
}

function resolveOwnerId(body: Record<string, unknown>, url: URL, req: IncomingMessage): string {
  return (
    firstNonEmpty(
      bodyString(body, 'ownerId'),
      url.searchParams.get('ownerId') ?? undefined,
      headerValue(req, 'x-quant-owner'),
      headerValue(req, 'x-quant-owner-id'),
    ) ?? 'default-owner'
  );
}

// ----------------------------------------------------------------------------
// Chat helpers
// ----------------------------------------------------------------------------

function inferHandsAction(text: string): HandsActionKind {
  const t = text.toLowerCase();
  if (/\b(delete|remove|erase|hatao)\b/.test(t)) return 'delete';
  if (/\b(pay|purchase|buy|checkout|transfer)\b/.test(t)) return 'pay';
  if (/\b(send|bhejo|bhej|message|reply)\b/.test(t)) return 'send';
  if (/\b(type|write|enter|likho|fill)\b/.test(t)) return 'type';
  if (/\b(screenshot|capture|screen\s*shot)\b/.test(t)) return 'screenshot';
  if (/\b(open|launch|start|kholo|khol)\b/.test(t)) return 'open_app';
  if (/\b(tap|click|press|touch|select)\b/.test(t)) return 'tap';
  return 'tap';
}

function inferTargetApp(text: string, device: PairedDevice): string {
  const t = text.toLowerCase();
  const mapping: readonly [RegExp, string][] = [
    [/quantmail|\bmail\b|inbox|email/, 'com.quant.mail'],
    [/quantzing|\bzing\b|social/, 'com.quant.zing'],
    [/quantgit|\bgit\b/, 'com.quant.git'],
    [/wallet|\bpay\b|bank/, 'com.quant.wallet'],
    [/\bchat\b|\bmessage\b|sms/, 'com.quant.chat'],
    [/\bnotes?\b/, 'com.quant.notes'],
  ];

  const android = device.platform === 'android';
  for (const [pattern, pkg] of mapping) {
    if (!pattern.test(t)) continue;
    if (!android || device.allowedApps.includes(pkg)) return pkg;
  }

  const active = device.latestFrame?.activeApp;
  if (active !== undefined && (!android || device.allowedApps.includes(active))) {
    return active;
  }
  const firstAllowed = device.allowedApps[0];
  return firstAllowed ?? active ?? '';
}

function findQuantOsMention(text: string): QuantOsMention | undefined {
  for (const mention of QUANT_OS_MENTIONS) {
    if (mention.pattern.test(text)) return mention;
  }
  return undefined;
}

function describeAction(kind: HandsActionKind): string {
  switch (kind) {
    case 'open_app':
      return 'opening the app';
    case 'type':
      return 'typing that in';
    case 'send':
      return 'sending it';
    case 'delete':
      return 'deleting it';
    case 'pay':
      return 'preparing the payment';
    case 'screenshot':
      return 'capturing the screen';
    case 'tap':
      return 'tapping that';
    default:
      return `running ${kind}`;
  }
}

// ----------------------------------------------------------------------------
// Main handler
// ----------------------------------------------------------------------------

export function isMusePath(pathname: string): boolean {
  return pathname === '/v1/muse' || pathname.startsWith('/v1/muse/');
}

/**
 * Delegates a `/v1/muse/*` request to the Muse domain services. Returns `true`
 * when the route was handled (including a written error response) and `false`
 * only when the path is not a Muse path.
 */
export async function handleMuseRoute(
  deps: MuseRouteDeps,
  req: IncomingMessage,
  res: ServerResponse,
  ctx: MuseRouteContext,
): Promise<boolean> {
  if (!isMusePath(ctx.pathname)) return false;

  museCorsByResponse.set(res, museCorsHeaders(req));

  try {
    const handled = await dispatchMuseRoute(deps, req, res, ctx);
    if (!handled) {
      sendMuseJson(res, 404, {
        error: { code: 'NOT_FOUND', message: `Route not found: ${ctx.method} ${ctx.pathname}` },
      });
    }
    return true;
  } catch (err) {
    if (!res.headersSent) {
      sendMuseError(res, err);
    } else {
      try {
        res.end();
      } catch {
        // Connection already gone.
      }
    }
    return true;
  }
}

async function dispatchMuseRoute(
  deps: MuseRouteDeps,
  req: IncomingMessage,
  res: ServerResponse,
  ctx: MuseRouteContext,
): Promise<boolean> {
  const { method, pathname, url } = ctx;
  const { deviceRelay, voiceHub, personaMemory, goalsFeed, quantOsBridge, brain } = deps;

  const hasBody = method === 'POST' || method === 'PUT' || method === 'PATCH' || method === 'DELETE';
  const rawBody = hasBody ? await readRawBody(req) : '';
  const body: Record<string, unknown> = hasBody ? parseJsonObject(rawBody) : {};

  // -- POST /v1/muse/session -------------------------------------------------
  if (method === 'POST' && pathname === '/v1/muse/session') {
    const requestedTenant = bodyString(body, 'tenantId');
    const requestedOwner = bodyString(body, 'ownerId');
    if (requestedTenant === undefined || requestedOwner === undefined) {
      throw createQuantAiError(
        'tenantId and ownerId must be non-empty strings',
        400,
        'INVALID_REQUEST',
      );
    }

    if (isProduction()) {
      // Fail closed: no bootstrap secret configured or a mismatched bearer
      // secret can never mint a session in production.
      const bootstrapSecret = process.env.QUANT_MUSE_BOOTSTRAP_SECRET;
      const presented = bearerToken(req);
      if (
        typeof bootstrapSecret !== 'string' ||
        bootstrapSecret.trim().length === 0 ||
        presented === undefined ||
        !safeEqualString(bootstrapSecret.trim(), presented)
      ) {
        throw createQuantAiError('Session bootstrap authorization failed', 401, 'UNAUTHORIZED');
      }
    } else if (!isLoopbackRequest(req)) {
      throw createQuantAiError(
        'Session minting is limited to loopback in studio mode',
        403,
        'FORBIDDEN',
      );
    }

    sendMuseJson(res, 200, mintMuseSessionToken(requestedTenant, requestedOwner));
    return true;
  }

  const isChannelWebhook =
    method === 'POST' && /^\/v1\/muse\/channels\/[^/]+\/webhook$/.test(pathname);

  let tenantId: string;
  let ownerId: string;

  if (isChannelWebhook) {
    // Webhook authenticity is enforced by the per-bridge HMAC-SHA256 signature.
    tenantId = resolveTenantId(body, url, req);
    ownerId = resolveOwnerId(body, url, req);
  } else {
    const isSseEvents = method === 'GET' && pathname === '/v1/muse/events';
    const token =
      bearerToken(req) ??
      (isSseEvents ? url.searchParams.get('token') ?? undefined : undefined);
    if (token === undefined || token.length === 0) {
      throw createQuantAiError('Missing session token', 401, 'UNAUTHORIZED');
    }
    const claims = verifyMuseSessionToken(token);
    if (claims === null) {
      throw createQuantAiError('Invalid or expired session token', 401, 'UNAUTHORIZED');
    }
    tenantId = claims.tenantId;
    ownerId = claims.ownerId;

    const assertedTenant = firstNonEmpty(
      bodyString(body, 'tenantId'),
      url.searchParams.get('tenantId') ?? undefined,
      headerValue(req, 'x-quant-tenant'),
      headerValue(req, 'x-quant-tenant-id'),
    );
    if (assertedTenant !== undefined && assertedTenant !== tenantId) {
      throw createQuantAiError(
        'Tenant does not match the authenticated session',
        403,
        'FORBIDDEN',
      );
    }

    const assertedOwner = firstNonEmpty(
      bodyString(body, 'ownerId'),
      url.searchParams.get('ownerId') ?? undefined,
      headerValue(req, 'x-quant-owner'),
      headerValue(req, 'x-quant-owner-id'),
    );
    if (assertedOwner !== undefined && assertedOwner !== ownerId) {
      throw createQuantAiError(
        'Owner does not match the authenticated session',
        403,
        'FORBIDDEN',
      );
    }
  }

  // -- GET /v1/muse/state -----------------------------------------------------
  if (method === 'GET' && pathname === '/v1/muse/state') {
    sendMuseJson(res, 200, {
      persona: personaMemory.getPersona(tenantId, ownerId),
      devices: deviceRelay.listDevices(tenantId, ownerId),
      commands: deviceRelay.listCommands(tenantId, ownerId),
      pendingApprovals: deviceRelay.listApprovals(tenantId, ownerId, 'pending'),
      activeHandoffs: deviceRelay
        .listHandoffs(tenantId, ownerId)
        .filter((handoff) => handoff.status === 'waiting_user'),
      goals: goalsFeed.listGoals(tenantId, ownerId),
      feed: goalsFeed.getMorningFeed(tenantId, ownerId),
      apps: listQuantOsApps(),
      voicePresets: voiceHub.listVoicePresets(),
      markdownFiles: personaMemory.listMarkdownFiles(tenantId, ownerId),
      channels: quantOsBridge.listChannelBridges(tenantId, ownerId),
      pendingAppApprovals: quantOsBridge.listPendingApprovalTickets(tenantId, ownerId),
    });
    return true;
  }

  // -- GET /v1/muse/events (SSE) ---------------------------------------------
  if (method === 'GET' && pathname === '/v1/muse/events') {
    res.writeHead(200, {
      ...museCorsHeaders(req),
      'content-type': 'text/event-stream; charset=utf-8',
      'cache-control': 'no-cache',
      connection: 'keep-alive',
      'x-accel-buffering': 'no',
    });
    res.flushHeaders?.();
    res.write('event: connected\ndata: {"ok":true}\n\n');

    ctx.sseConnections?.add(res);
    let closed = false;
    const unsubscribe = deviceRelay.subscribe(tenantId, ownerId, (event) => {
      if (closed) return;
      try {
        res.write(`event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`);
      } catch {
        // Client vanished; cleanup runs from the close handlers below.
      }
    });
    const cleanup = (): void => {
      if (closed) return;
      closed = true;
      unsubscribe();
      ctx.sseConnections?.delete(res);
      try {
        res.end();
      } catch {
        // Already ended.
      }
    };
    req.on('close', cleanup);
    res.on('close', cleanup);
    return true;
  }

  // -- POST /v1/muse/chat -----------------------------------------------------
  if (method === 'POST' && pathname === '/v1/muse/chat') {
    const message = typeof body.message === 'string' ? body.message : '';
    if (message.trim().length === 0) {
      throw createQuantAiError('message is required', 400, 'INVALID_REQUEST');
    }
    const chatId = bodyString(body, 'chatId') ?? `chat_${randomUUID()}`;
    const sourceSurface = bodyString(body, 'sourceSurface') ?? 'chat';
    const { alias, cleanedMessage } = parseDeviceMention(message);
    const query = cleanedMessage.trim().length > 0 ? cleanedMessage.trim() : message.trim();

    personaMemory.buildSystemPromptContext(tenantId, ownerId, query);
    const persona = personaMemory.getPersona(tenantId, ownerId);
    const recalled = brain.recall({
      ownerId: `${tenantId}::${ownerId}`,
      query,
      limit: 5,
    });

    const timeline: MuseTimelineStep[] = [
      {
        step: 'memory',
        status: 'done',
        detail: `Recalled ${recalled.length} memory item(s)`,
      },
    ];

    let dispatched: DispatchCommandResult | undefined;
    let quantOsResult: unknown;
    let approvalNotice: unknown;
    let quantOsReply: string | undefined;

    if (alias !== null) {
      const device = deviceRelay.resolveDeviceByAlias(tenantId, ownerId, alias);
      if (device !== null) {
        const action = inferHandsAction(cleanedMessage);
        const targetApp = inferTargetApp(cleanedMessage, device);
        const sensitiveHint = SENSITIVE_MESSAGE.test(message);
        dispatched = deviceRelay.dispatchCommand({
          tenantId,
          ownerId,
          deviceId: device.deviceId,
          chatId,
          sourceSurface,
          kind: action,
          targetApp,
          detail: cleanedMessage.trim().length > 0 ? cleanedMessage.trim() : alias,
          ...(sensitiveHint ? { sensitiveHint: true } : {}),
        });
        timeline.push({
          step: 'dispatch',
          status: dispatched.command.status,
          detail: `${action} on ${device.alias}`,
        });
      } else {
        timeline.push({
          step: 'device',
          status: 'not_found',
          detail: `No paired device matching @${alias}`,
        });
      }
    } else {
      const mention = findQuantOsMention(message);
      if (mention !== undefined) {
        const wantsDestructive =
          mention.destructiveAction !== undefined && DESTRUCTIVE_INTENT.test(message);
        const action = wantsDestructive ? mention.destructiveAction! : mention.readAction;
        const result = await quantOsBridge.invokeAction({
          tenantId,
          ownerId,
          appId: mention.appId,
          action,
          ...(typeof body.payload === 'object' && body.payload !== null && !Array.isArray(body.payload)
            ? { payload: body.payload as Record<string, unknown> }
            : {}),
        });
        quantOsResult = result;
        timeline.push({
          step: 'quantos',
          status: result.status,
          detail: `${mention.appId}.${action}`,
        });
        if (result.status === 'approval_required') {
          approvalNotice = {
            required: true,
            appId: result.appId,
            action: result.action,
            reason: result.approvalReason,
          };
          quantOsReply = `${persona.name}: ${result.appId} "${result.action}" needs your approval before I proceed.`;
        } else {
          quantOsReply = `${persona.name}: ${result.summary}`;
        }
      }
    }

    let reply: string;
    if (dispatched !== undefined) {
      const command = dispatched.command;
      if (dispatched.handoff !== undefined) {
        reply = `${persona.name}: I've paused for you — ${dispatched.handoff.reason} (${dispatched.handoff.detectedLabel}). Resume the hand-off when you're ready.`;
      } else if (dispatched.approval !== undefined) {
        reply = `${persona.name}: That ${command.kind.replace(/_/g, ' ')} on ${command.targetApp || 'your device'} needs your OK first. Approve it and I'll continue.`;
      } else {
        reply = `${persona.name}: On it — ${describeAction(command.kind)} on ${command.targetApp || 'your device'}.`;
      }
    } else if (quantOsReply !== undefined) {
      reply = quantOsReply;
    } else if (alias !== null) {
      reply = `${persona.name}: I couldn't find a paired device for @${alias}. Pair it first and I'll take it from there.`;
    } else {
      reply = `${persona.name}: ${recalled.length > 0 ? `I'm with you. I still remember ${recalled.length} thing(s) about this.` : "I'm here and ready."}`;
    }

    timeline.push({ step: 'reply', status: 'done', detail: 'Reply composed' });

    sendMuseJson(res, 200, {
      reply,
      chatId,
      timeline,
      ...(dispatched !== undefined
        ? {
            dispatchedCommand: dispatched.command,
            ...(dispatched.approval !== undefined ? { approval: dispatched.approval } : {}),
            ...(dispatched.handoff !== undefined ? { handoff: dispatched.handoff } : {}),
          }
        : {}),
      ...(approvalNotice !== undefined ? { approval: approvalNotice } : {}),
      ...(quantOsResult !== undefined ? { quantOsResult } : {}),
      usedMemoryCount: recalled.length,
    });
    return true;
  }

  // -- Devices: pair / list ---------------------------------------------------
  if (method === 'POST' && pathname === '/v1/muse/devices/pair') {
    const device = deviceRelay.pairDevice({
      tenantId,
      ownerId,
      name: String(body.name ?? ''),
      alias: String(body.alias ?? ''),
      platform: body.platform as DevicePlatform,
      ...(Array.isArray(body.allowedApps)
        ? { allowedApps: body.allowedApps.filter((app): app is string => typeof app === 'string') }
        : {}),
      ...(Array.isArray(body.capabilities)
        ? {
            capabilities: body.capabilities.filter(
              (cap): cap is string => typeof cap === 'string',
            ),
          }
        : {}),
      ...(typeof body.batteryPct === 'number' ? { batteryPct: body.batteryPct } : {}),
      ...(typeof body.osVersion === 'string' ? { osVersion: body.osVersion } : {}),
    });
    sendMuseJson(res, 201, { device });
    return true;
  }

  if (method === 'GET' && pathname === '/v1/muse/devices') {
    sendMuseJson(res, 200, { devices: deviceRelay.listDevices(tenantId, ownerId) });
    return true;
  }

  // -- Devices: heartbeat / frame --------------------------------------------
  const heartbeatMatch = /^\/v1\/muse\/devices\/([^/]+)\/heartbeat$/.exec(pathname);
  if (method === 'POST' && heartbeatMatch?.[1] !== undefined) {
    const device = deviceRelay.heartbeat({
      tenantId,
      ownerId,
      deviceId: decodeURIComponent(heartbeatMatch[1]),
      ...(typeof body.batteryPct === 'number' ? { batteryPct: body.batteryPct } : {}),
      ...(typeof body.status === 'string' ? { status: body.status as DeviceStatus } : {}),
      ...(typeof body.activeApp === 'string' ? { activeApp: body.activeApp } : {}),
    });
    sendMuseJson(res, 200, { device });
    return true;
  }

  const frameMatch = /^\/v1\/muse\/devices\/([^/]+)\/frame$/.exec(pathname);
  if (method === 'POST' && frameMatch?.[1] !== undefined) {
    const frame = deviceRelay.updateFrame({
      tenantId,
      ownerId,
      deviceId: decodeURIComponent(frameMatch[1]),
      width: Number(body.width),
      height: Number(body.height),
      activeApp: String(body.activeApp ?? ''),
      ...(typeof body.activeWindow === 'string' ? { activeWindow: body.activeWindow } : {}),
      ...(typeof body.imageDataUrl === 'string' ? { imageDataUrl: body.imageDataUrl } : {}),
      ...(Array.isArray(body.tree) ? { tree: body.tree as AccessibilityNode[] } : {}),
      ...(typeof body.lastTap === 'object' && body.lastTap !== null
        ? { lastTap: body.lastTap as TapRipple }
        : {}),
    });
    sendMuseJson(res, 200, { frame });
    return true;
  }

  // -- Devices: commands / poll / result -------------------------------------
  const commandsMatch = /^\/v1\/muse\/devices\/([^/]+)\/commands$/.exec(pathname);
  if (method === 'GET' && commandsMatch?.[1] !== undefined) {
    const commands = deviceRelay.listCommands(
      tenantId,
      ownerId,
      decodeURIComponent(commandsMatch[1]),
    );
    sendMuseJson(res, 200, { commands });
    return true;
  }
  if (method === 'POST' && commandsMatch?.[1] !== undefined) {
    const chatId = bodyString(body, 'chatId');
    const sourceSurface = bodyString(body, 'sourceSurface');
    const dispatched = deviceRelay.dispatchCommand({
      tenantId,
      ownerId,
      deviceId: decodeURIComponent(commandsMatch[1]),
      ...(chatId !== undefined ? { chatId } : {}),
      ...(sourceSurface !== undefined ? { sourceSurface } : {}),
      kind: body.kind as HandsActionKind,
      targetApp: String(body.targetApp ?? ''),
      detail: String(body.detail ?? ''),
      ...(typeof body.params === 'object' && body.params !== null && !Array.isArray(body.params)
        ? { params: body.params as Record<string, unknown> }
        : {}),
      ...(body.sensitiveHint === true ? { sensitiveHint: true } : {}),
    });
    const statusCode =
      dispatched.command.status === 'pending_approval' ||
      dispatched.command.status === 'handoff_waiting_user'
        ? 202
        : 201;
    sendMuseJson(res, statusCode, {
      command: dispatched.command,
      ...(dispatched.approval !== undefined ? { approval: dispatched.approval } : {}),
      ...(dispatched.handoff !== undefined ? { handoff: dispatched.handoff } : {}),
    });
    return true;
  }

  const pollMatch = /^\/v1\/muse\/devices\/([^/]+)\/poll$/.exec(pathname);
  if (method === 'POST' && pollMatch?.[1] !== undefined) {
    const commands = deviceRelay.pollQueuedCommands(
      tenantId,
      ownerId,
      decodeURIComponent(pollMatch[1]),
    );
    sendMuseJson(res, 200, { commands });
    return true;
  }

  const resultMatch = /^\/v1\/muse\/devices\/([^/]+)\/commands\/([^/]+)\/result$/.exec(pathname);
  if (method === 'POST' && resultMatch?.[1] !== undefined && resultMatch[2] !== undefined) {
    const command = deviceRelay.reportCommandResult({
      tenantId,
      ownerId,
      deviceId: decodeURIComponent(resultMatch[1]),
      commandId: decodeURIComponent(resultMatch[2]),
      ok: body.ok === true,
      ...(body.result !== undefined ? { result: body.result } : {}),
      ...(typeof body.error === 'string' ? { error: body.error } : {}),
      ...(typeof body.frame === 'object' && body.frame !== null && !Array.isArray(body.frame)
        ? { frame: body.frame as CommandResultFrameInput }
        : {}),
    });
    sendMuseJson(res, 200, { command });
    return true;
  }

  // -- Approvals --------------------------------------------------------------
  if (method === 'GET' && pathname === '/v1/muse/approvals') {
    const statusParam = url.searchParams.get('status');
    sendMuseJson(res, 200, {
      approvals: deviceRelay.listApprovals(
        tenantId,
        ownerId,
        statusParam !== null ? (statusParam as MuseApprovalStatus) : undefined,
      ),
    });
    return true;
  }

  const decideMatch = /^\/v1\/muse\/approvals\/([^/]+)\/decide$/.exec(pathname);
  if (method === 'POST' && decideMatch?.[1] !== undefined) {
    if (body.decision !== 'approve' && body.decision !== 'deny') {
      throw createQuantAiError(
        "decision must be 'approve' or 'deny'",
        400,
        'INVALID_REQUEST',
      );
    }
    const decided = deviceRelay.decideApproval({
      tenantId,
      ownerId,
      approvalId: decodeURIComponent(decideMatch[1]),
      decision: body.decision,
      ...(typeof body.scope === 'string' ? { scope: body.scope as ApprovalScope } : {}),
    });
    sendMuseJson(res, 200, { approval: decided.approval, command: decided.command });
    return true;
  }

  // -- Hand-offs --------------------------------------------------------------
  if (method === 'GET' && pathname === '/v1/muse/handoffs') {
    sendMuseJson(res, 200, { handoffs: deviceRelay.listHandoffs(tenantId, ownerId) });
    return true;
  }

  const resumeMatch = /^\/v1\/muse\/handoffs\/([^/]+)\/resume$/.exec(pathname);
  if (method === 'POST' && resumeMatch?.[1] !== undefined) {
    if (body.action !== 'resume' && body.action !== 'cancel') {
      throw createQuantAiError(
        "action must be 'resume' or 'cancel'",
        400,
        'INVALID_REQUEST',
      );
    }
    const resumed = deviceRelay.resumeHandoff({
      tenantId,
      ownerId,
      handoffId: decodeURIComponent(resumeMatch[1]),
      action: body.action,
    });
    sendMuseJson(res, 200, { handoff: resumed.handoff, command: resumed.command });
    return true;
  }

  // -- Voice sessions ---------------------------------------------------------
  if (method === 'POST' && pathname === '/v1/muse/voice/sessions') {
    const session = voiceHub.startSession({
      tenantId,
      ownerId,
      ...(typeof body.asrEngine === 'string' ? { asrEngine: body.asrEngine } : {}),
      ...(typeof body.ttsEngine === 'string' ? { ttsEngine: body.ttsEngine } : {}),
      ...(typeof body.voiceId === 'string' ? { voiceId: body.voiceId } : {}),
      ...(typeof body.language === 'string' ? { language: body.language } : {}),
      ...(typeof body.retainMicAudio === 'boolean' ? { retainMicAudio: body.retainMicAudio } : {}),
    });
    sendMuseJson(res, 201, { session });
    return true;
  }

  const voiceTurnMatch = /^\/v1\/muse\/voice\/sessions\/([^/]+)\/turn$/.exec(pathname);
  if (method === 'POST' && voiceTurnMatch?.[1] !== undefined) {
    const sessionId = decodeURIComponent(voiceTurnMatch[1]);
    const transcript = typeof body.transcript === 'string' ? body.transcript : '';
    if (transcript.trim().length === 0) {
      throw createQuantAiError('transcript is required', 400, 'INVALID_REQUEST');
    }
    const persona = personaMemory.getPersona(tenantId, ownerId);
    const holder: { result?: DispatchCommandResult } = {};

    const turn = await voiceHub.submitUserTurn({
      tenantId,
      ownerId,
      sessionId,
      transcript,
      ...(typeof body.language === 'string' ? { language: body.language } : {}),
      replyGenerator: (context) => {
        const detected = context.detectedDeviceCommand;
        if (detected !== undefined) {
          const device = deviceRelay.resolveDeviceByAlias(tenantId, ownerId, detected.alias);
          if (device !== null) {
            const action = inferHandsAction(detected.instruction);
            const targetApp = inferTargetApp(detected.instruction, device);
            const sensitiveHint = SENSITIVE_MESSAGE.test(context.transcript);
            holder.result = deviceRelay.dispatchCommand({
              tenantId,
              ownerId,
              deviceId: device.deviceId,
              sourceSurface: 'voice',
              kind: action,
              targetApp,
              detail: detected.instruction,
              ...(sensitiveHint ? { sensitiveHint: true } : {}),
            });
            if (holder.result.handoff !== undefined) {
              return `${persona.name}: I've paused for you to handle the ${holder.result.handoff.detectedLabel}.`;
            }
            if (holder.result.approval !== undefined) {
              return `${persona.name}: ${action.replace(/_/g, ' ')} on ${device.alias} needs your approval first.`;
            }
            return `${persona.name}: ${describeAction(action)} on ${device.alias}.`;
          }
          return `${persona.name}: I couldn't find a paired ${detected.alias}.`;
        }
        personaMemory.buildSystemPromptContext(tenantId, ownerId, context.transcript);
        return `${persona.name}: Got it.`;
      },
    });

    const dispatched = holder.result;
    sendMuseJson(res, 200, {
      session: turn.session,
      userTurn: turn.userTurn,
      assistantTurn: turn.assistantTurn,
      ...(turn.detectedDeviceCommand !== undefined
        ? { detectedDeviceCommand: turn.detectedDeviceCommand }
        : {}),
      ...(dispatched !== undefined
        ? {
            dispatchedCommand: dispatched.command,
            ...(dispatched.approval !== undefined ? { approval: dispatched.approval } : {}),
            ...(dispatched.handoff !== undefined ? { handoff: dispatched.handoff } : {}),
          }
        : {}),
    });
    return true;
  }

  const voiceInterruptMatch = /^\/v1\/muse\/voice\/sessions\/([^/]+)\/interrupt$/.exec(pathname);
  if (method === 'POST' && voiceInterruptMatch?.[1] !== undefined) {
    const session = voiceHub.interruptSession({
      tenantId,
      ownerId,
      sessionId: decodeURIComponent(voiceInterruptMatch[1]),
      ...(typeof body.reason === 'string' ? { reason: body.reason } : {}),
    });
    sendMuseJson(res, 200, { session });
    return true;
  }

  const voiceDeleteMatch = /^\/v1\/muse\/voice\/sessions\/([^/]+)$/.exec(pathname);
  if (method === 'DELETE' && voiceDeleteMatch?.[1] !== undefined) {
    const session = voiceHub.closeSession(
      tenantId,
      ownerId,
      decodeURIComponent(voiceDeleteMatch[1]),
    );
    sendMuseJson(res, 200, { session });
    return true;
  }

  // -- Persona ----------------------------------------------------------------
  if (method === 'GET' && pathname === '/v1/muse/persona') {
    sendMuseJson(res, 200, { persona: personaMemory.getPersona(tenantId, ownerId) });
    return true;
  }

  if (method === 'PUT' && pathname === '/v1/muse/persona') {
    const persona = personaMemory.updatePersona(tenantId, ownerId, body as AgentPersonaPatch);
    sendMuseJson(res, 200, { persona });
    return true;
  }

  // -- Markdown brain ---------------------------------------------------------
  if (method === 'GET' && pathname === '/v1/muse/brain') {
    sendMuseJson(res, 200, { files: personaMemory.listMarkdownFiles(tenantId, ownerId) });
    return true;
  }

  const brainFileMatch = /^\/v1\/muse\/brain\/([^/]+)$/.exec(pathname);
  if (method === 'PUT' && brainFileMatch?.[1] !== undefined) {
    const file = personaMemory.saveMarkdownFile(
      tenantId,
      ownerId,
      decodeURIComponent(brainFileMatch[1]) as MarkdownBrainFileName,
      String(body.content ?? ''),
    );
    sendMuseJson(res, 200, { file });
    return true;
  }

  // -- Goals ------------------------------------------------------------------
  if (method === 'GET' && pathname === '/v1/muse/goals') {
    sendMuseJson(res, 200, { goals: goalsFeed.listGoals(tenantId, ownerId) });
    return true;
  }

  if (method === 'POST' && pathname === '/v1/muse/goals') {
    const goal = goalsFeed.createGoal({
      tenantId,
      ownerId,
      title: String(body.title ?? ''),
      instruction: String(body.instruction ?? ''),
      intervalMs: Number(body.intervalMs),
      ...(typeof body.scheduleLabel === 'string' ? { scheduleLabel: body.scheduleLabel } : {}),
      ...(typeof body.targetDeviceAlias === 'string'
        ? { targetDeviceAlias: body.targetDeviceAlias }
        : {}),
      ...(typeof body.notificationTier === 'string'
        ? { notificationTier: body.notificationTier as NotificationTier }
        : {}),
    });
    sendMuseJson(res, 201, { goal });
    return true;
  }

  const goalRunMatch = /^\/v1\/muse\/goals\/([^/]+)\/run$/.exec(pathname);
  if (method === 'POST' && goalRunMatch?.[1] !== undefined) {
    const run = await goalsFeed.runGoalNow(
      tenantId,
      ownerId,
      decodeURIComponent(goalRunMatch[1]),
    );
    sendMuseJson(res, 200, { goal: run.goal, feedItem: run.feedItem });
    return true;
  }

  // -- Morning feed -----------------------------------------------------------
  if (method === 'GET' && pathname === '/v1/muse/feed') {
    const unreadOnly = url.searchParams.get('unreadOnly') === 'true';
    const limitRaw = url.searchParams.get('limit');
    const limit = limitRaw !== null ? Number(limitRaw) : undefined;
    const feed = goalsFeed.getMorningFeed(tenantId, ownerId, {
      unreadOnly,
      ...(limit !== undefined ? { limit } : {}),
    });
    sendMuseJson(res, 200, {
      items: feed.items,
      unreadCount: feed.unreadCount,
      digestGeneratedAt: feed.digestGeneratedAt,
    });
    return true;
  }

  const feedReadMatch = /^\/v1\/muse\/feed\/([^/]+)\/read$/.exec(pathname);
  if (method === 'POST' && feedReadMatch?.[1] !== undefined) {
    const item = goalsFeed.markFeedRead(
      tenantId,
      ownerId,
      decodeURIComponent(feedReadMatch[1]),
    );
    sendMuseJson(res, 200, { item });
    return true;
  }

  // -- QuantOS apps -----------------------------------------------------------
  if (method === 'GET' && pathname === '/v1/muse/apps') {
    sendMuseJson(res, 200, { apps: listQuantOsApps() });
    return true;
  }

  const appConfirmMatch = /^\/v1\/muse\/apps\/approvals\/([^/]+)\/confirm$/.exec(pathname);
  if (method === 'POST' && appConfirmMatch?.[1] !== undefined) {
    const result = await quantOsBridge.confirmAndInvokeAction({
      tenantId,
      ownerId,
      approvalTicketId: decodeURIComponent(appConfirmMatch[1]),
      ...(typeof body.params === 'object' && body.params !== null && !Array.isArray(body.params)
        ? { params: body.params as Record<string, unknown> }
        : {}),
    });
    sendMuseJson(res, 200, { result });
    return true;
  }

  const appInvokeMatch = /^\/v1\/muse\/apps\/([^/]+)\/invoke$/.exec(pathname);
  if (method === 'POST' && appInvokeMatch?.[1] !== undefined) {
    const result = await quantOsBridge.invokeAction({
      tenantId,
      ownerId,
      appId: decodeURIComponent(appInvokeMatch[1]),
      action: String(body.action ?? ''),
      ...(typeof body.payload === 'object' && body.payload !== null && !Array.isArray(body.payload)
        ? { payload: body.payload as Record<string, unknown> }
        : {}),
    });
    sendMuseJson(res, result.status === 'approval_required' ? 202 : 200, { result });
    return true;
  }

  // -- Chat channels ----------------------------------------------------------
  if (method === 'GET' && pathname === '/v1/muse/channels') {
    sendMuseJson(res, 200, { channels: quantOsBridge.listChannelBridges(tenantId, ownerId) });
    return true;
  }

  if (method === 'POST' && pathname === '/v1/muse/channels') {
    const channel = quantOsBridge.registerChannelBridge({
      tenantId,
      ownerId,
      channel: body.channel as ChatChannel,
      webhookSecret: String(body.webhookSecret ?? ''),
      externalChatId: String(body.externalChatId ?? ''),
      ...(typeof body.enabled === 'boolean' ? { enabled: body.enabled } : {}),
    });
    sendMuseJson(res, 201, { channel });
    return true;
  }

  const webhookMatch = /^\/v1\/muse\/channels\/([^/]+)\/webhook$/.exec(pathname);
  if (method === 'POST' && webhookMatch?.[1] !== undefined) {
    const headerSignature = headerValue(req, 'x-quant-signature');
    const signature = headerSignature ?? bodyString(body, 'signature') ?? '';
    const envelope = quantOsBridge.handleInboundChannelMessage({
      tenantId,
      ownerId,
      channel: decodeURIComponent(webhookMatch[1]) as ChatChannel,
      externalChatId: String(body.externalChatId ?? ''),
      senderName: String(body.senderName ?? ''),
      text: String(body.text ?? ''),
      signature,
      rawBody,
    });
    sendMuseJson(res, 200, { envelope });
    return true;
  }

  return false;
}
