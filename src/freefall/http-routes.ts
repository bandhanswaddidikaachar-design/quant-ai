// ============================================================================
// Quanty Free Fall — Live HTTP + SSE Routes (`/v1/freefall/*`)
// ----------------------------------------------------------------------------
// Mounts FF-01 contracts, FF-02 policy gate + HMAC approval tickets, and
// FF-03 budget watchdog / state machine / Ripcord over the QuantAI HTTP server.
//
// Authentication: HMAC-SHA256 session tokens (same token as `/v1/muse/*`);
// (tenantId, ownerId) come ONLY from the verified token. Every run and ticket
// route is tenant/owner isolated.
//
// Ticket signing key: `QUANT_FREEFALL_TICKET_SECRET` (env) or the injected
// `ticketSecret`. When neither is configured a random per-process key is used
// (safe for single-process dev/tests; production multi-instance deployments
// MUST set the env var so tickets verify across processes).
// ============================================================================

import { randomBytes, randomUUID } from 'node:crypto';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { createQuantAiError, QuantAiError } from '../errors.js';
import { authenticateQuantSession } from '../session-auth.js';
import {
  DESTRUCTIVE_ACTION_KINDS,
  FreeFallError,
  assertActionKind,
  assertApprovalScope,
  assertDropZone,
  assertModelTier,
  assertPermissionTier,
  assertRiskClass,
  serializeSseFrame,
  validateBudgetCaps,
  validateFreeFallRun,
  verifyBlackBoxChain,
  type ActionKind,
  type BlackBoxRecord,
  type DropZone,
  type FreeFallApprovalScope,
  type FreeFallBudgetCaps,
  type FreeFallEventType,
  type ModelTier,
  type PermissionTier,
  type RiskClass,
  type RunStatus,
} from './contracts.js';
import { FreeFallRunCore, isTerminalRunStatus, type FreeFallRunCoreSnapshot } from './budget.js';
import {
  FreeFallApprovalTicketService,
  PolicyGate,
  type FreeFallTicketPersistence,
  type GateDecision,
  type PolicyTarget,
  type PolicyTargetKind,
  type ToolManifest,
} from './policy-gate.js';

const MAX_BODY_BYTES = 2 * 1024 * 1024;
const DEFAULT_HEARTBEAT_MS = 15_000;

const TERMINAL_EVENT_TYPES: ReadonlySet<FreeFallEventType> = new Set<FreeFallEventType>([
  'run.completed',
  'run.failed',
  'run.killed',
]);

/** Common tool manifests known to the server-side policy gate. Deny-by-default. */
export const DEFAULT_FREEFALL_TOOL_MANIFESTS: readonly ToolManifest[] = Object.freeze([
  Object.freeze({ toolName: 'mail.read', risk: 'read' as const, actionKind: 'read' as const }),
  Object.freeze({ toolName: 'mail.send', risk: 'destructive' as const, actionKind: 'send' as const }),
  Object.freeze({ toolName: 'mail.delete', risk: 'destructive' as const, actionKind: 'delete' as const }),
  Object.freeze({ toolName: 'drive.read', risk: 'read' as const, actionKind: 'read' as const }),
  Object.freeze({ toolName: 'file.read', risk: 'read' as const, actionKind: 'read' as const }),
  Object.freeze({ toolName: 'file.write', risk: 'write' as const, actionKind: 'write' as const }),
  Object.freeze({ toolName: 'file.delete', risk: 'destructive' as const, actionKind: 'delete' as const }),
  Object.freeze({ toolName: 'browser.read', risk: 'read' as const, actionKind: 'read' as const }),
  Object.freeze({ toolName: 'browser.navigate', risk: 'read' as const, actionKind: 'read' as const }),
  Object.freeze({ toolName: 'browser.click', risk: 'write' as const, actionKind: 'write' as const }),
  Object.freeze({ toolName: 'device.tap', risk: 'write' as const, actionKind: 'write' as const }),
  Object.freeze({ toolName: 'device.type', risk: 'write' as const, actionKind: 'write' as const }),
  Object.freeze({ toolName: 'device.send', risk: 'destructive' as const, actionKind: 'send' as const }),
  Object.freeze({ toolName: 'app.install', risk: 'destructive' as const, actionKind: 'install' as const }),
  Object.freeze({ toolName: 'app.publish', risk: 'destructive' as const, actionKind: 'publish' as const }),
  Object.freeze({ toolName: 'purchase.create', risk: 'destructive' as const, actionKind: 'purchase' as const }),
  Object.freeze({ toolName: 'permission.change', risk: 'destructive' as const, actionKind: 'permission_change' as const }),
  Object.freeze({ toolName: 'command.run', risk: 'destructive' as const, actionKind: 'write' as const }),
  Object.freeze({ toolName: 'http.fetch', risk: 'read' as const, actionKind: 'read' as const }),
]);

export interface PersistedFreeFallRunState {
  readonly runId: string;
  readonly tenantId: string;
  readonly ownerId: string;
  readonly goal: string;
  readonly dropZone: DropZone;
  readonly tier: PermissionTier;
  readonly modelTier: ModelTier;
  readonly caps: FreeFallBudgetCaps;
  readonly createdAt: number;
  readonly core: FreeFallRunCoreSnapshot;
}

export interface FreeFallRunPersistence {
  list(): readonly PersistedFreeFallRunState[];
  save(run: PersistedFreeFallRunState): void;
}

export interface FreeFallHttpRoutesOptions {
  readonly now?: () => number;
  readonly ticketSecret?: string | Buffer;
  readonly toolManifests?: readonly ToolManifest[];
  readonly heartbeatMs?: number;
  readonly defaultTicketTtlMs?: number;
  readonly maxTicketTtlMs?: number;
  /** Tracked SSE responses so server.close() can end them. */
  readonly sseConnections?: Set<ServerResponse>;
  /** Durable run/blackbox storage. */
  readonly runPersistence?: FreeFallRunPersistence;
  /** Durable ticket pending/consumed/nonces/revocations storage. */
  readonly ticketPersistence?: FreeFallTicketPersistence;
}

export interface FreeFallRouteContext {
  readonly method: string;
  readonly pathname: string;
  readonly url: URL;
}

export interface FreeFallHttpRoutes {
  handle(req: IncomingMessage, res: ServerResponse, ctx: FreeFallRouteContext): Promise<boolean>;
  close(): void;
  readonly tickets: FreeFallApprovalTicketService;
  readonly policyGate: PolicyGate;
}

interface StoredRun {
  readonly runId: string;
  readonly tenantId: string;
  readonly ownerId: string;
  readonly goal: string;
  readonly dropZone: DropZone;
  readonly tier: PermissionTier;
  readonly modelTier: ModelTier;
  readonly caps: FreeFallBudgetCaps;
  readonly createdAt: number;
  readonly core: FreeFallRunCore;
  readonly subscribers: Set<(record: BlackBoxRecord) => void>;
  published: number;
}

// ----------------------------------------------------------------------------
// Local HTTP helpers
// ----------------------------------------------------------------------------

function sendJson(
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
    ...extraHeaders,
  });
  res.end(payload);
}

async function readJsonBody(req: IncomingMessage): Promise<Record<string, unknown>> {
  const chunks: Buffer[] = [];
  let totalBytes = 0;
  for await (const chunk of req) {
    const buf = typeof chunk === 'string' ? Buffer.from(chunk, 'utf8') : chunk;
    totalBytes += buf.length;
    if (totalBytes > MAX_BODY_BYTES) {
      throw createQuantAiError('Request payload exceeds 2 MiB limit', 413, 'INVALID_REQUEST');
    }
    chunks.push(buf);
  }
  if (chunks.length === 0) return {};
  const raw = Buffer.concat(chunks).toString('utf8').trim();
  if (raw.length === 0) return {};
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw createQuantAiError('Request body must be valid JSON', 400, 'INVALID_REQUEST');
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    throw createQuantAiError('Request body must be a JSON object', 400, 'INVALID_REQUEST');
  }
  return parsed as Record<string, unknown>;
}

function sendError(res: ServerResponse, err: unknown): void {
  if (err instanceof FreeFallError) {
    sendJson(res, err.statusCode, {
      error: {
        code: err.code,
        message: err.message,
        ...(err.details !== undefined ? { details: err.details } : {}),
      },
    });
    return;
  }
  if (err instanceof QuantAiError) {
    sendJson(res, err.statusCode, {
      error: {
        code: err.code,
        message: err.message,
        ...(err.details !== undefined ? { details: err.details } : {}),
      },
    });
    return;
  }
  sendJson(res, 500, {
    error: { code: 'INTERNAL_ERROR', message: 'Internal Free Fall server error' },
  });
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function decodeSegment(value: string): string {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

// ----------------------------------------------------------------------------
// Policy helpers
// ----------------------------------------------------------------------------

function inferTargetKind(target: string): PolicyTargetKind {
  if (/^https?:\/\//i.test(target)) return 'url';
  if (/^(?:[a-z][a-z0-9+.-]*:)/i.test(target) && !/^[A-Za-z]:[\\/]/.test(target)) {
    // e.g. mailto:... — not a filesystem path or URL the policy inspects.
    return 'none';
  }
  if (target.includes('/') || target.includes('\\') || target.startsWith('.') || /\.[A-Za-z0-9]{1,8}$/.test(target)) {
    return 'path';
  }
  return 'none';
}

function policyTargetFrom(target: unknown, kindHint: unknown): PolicyTarget | undefined {
  if (target === undefined || target === null) return undefined;
  if (isRecord(target)) {
    if (typeof target.kind === 'string') {
      return {
        kind: target.kind as PolicyTargetKind,
        ...(typeof target.value === 'string' ? { value: target.value } : {}),
      };
    }
    return undefined;
  }
  if (typeof target === 'string') {
    const kind = typeof kindHint === 'string' && kindHint.trim().length > 0
      ? (kindHint.trim() as PolicyTargetKind)
      : inferTargetKind(target);
    return { kind, value: target };
  }
  return undefined;
}

function evaluateAction(params: {
  readonly tier: PermissionTier;
  readonly risk: RiskClass;
  readonly actionKind: ActionKind;
  readonly toolName: string;
  readonly target?: PolicyTarget;
  readonly gate: PolicyGate;
}): GateDecision {
  // PolicyGate.evaluate resolves the registered manifest server-side; an
  // unknown tool or mismatched risk/actionKind is denied by evaluatePolicy.
  return params.gate.evaluate({
    tier: params.tier,
    risk: params.risk,
    actionKind: params.actionKind,
    toolName: params.toolName,
    ...(params.target !== undefined ? { target: params.target } : {}),
  });
}

// ----------------------------------------------------------------------------
// Factory
// ----------------------------------------------------------------------------

export function createFreeFallHttpRoutes(options: FreeFallHttpRoutesOptions = {}): FreeFallHttpRoutes {
  const nowMs = options.now ?? (() => Date.now());
  const heartbeatMs = options.heartbeatMs ?? DEFAULT_HEARTBEAT_MS;

  let ticketSecret: string | Buffer;
  if (options.ticketSecret !== undefined) {
    ticketSecret = options.ticketSecret;
  } else {
    const fromEnv = process.env.QUANT_FREEFALL_TICKET_SECRET;
    ticketSecret =
      typeof fromEnv === 'string' && fromEnv.trim().length > 0
        ? fromEnv.trim()
        : randomBytes(32);
  }

  const tickets = new FreeFallApprovalTicketService({
    signingKey: ticketSecret,
    activeKeyId: 'k1',
    now: nowMs,
    ...(options.ticketPersistence !== undefined ? { persistence: options.ticketPersistence } : {}),
    ...(options.defaultTicketTtlMs !== undefined ? { defaultTtlMs: options.defaultTicketTtlMs } : {}),
    ...(options.maxTicketTtlMs !== undefined ? { maxTtlMs: options.maxTicketTtlMs } : {}),
  });

  const policyGate = new PolicyGate([
    ...DEFAULT_FREEFALL_TOOL_MANIFESTS,
    ...(options.toolManifests ?? []),
  ]);

  const runs = new Map<string, StoredRun>();
  const sseCleanups = new Set<() => void>();

  function persistRun(stored: StoredRun): void {
    options.runPersistence?.save({
      runId: stored.runId,
      tenantId: stored.tenantId,
      ownerId: stored.ownerId,
      goal: stored.goal,
      dropZone: stored.dropZone,
      tier: stored.tier,
      modelTier: stored.modelTier,
      caps: stored.caps,
      createdAt: stored.createdAt,
      core: stored.core.snapshot(),
    });
  }

  function restoreRun(persisted: PersistedFreeFallRunState): StoredRun {
    if (persisted === null || typeof persisted !== 'object') {
      throw new FreeFallError('INVALID_CONTRACT', 'Persisted FreeFall run is malformed', 500);
    }
    const run = validateFreeFallRun({
      runId: persisted.runId,
      tenantId: persisted.tenantId,
      ownerId: persisted.ownerId,
      goal: persisted.goal,
      dropZone: persisted.dropZone,
      tier: persisted.tier,
      modelTier: persisted.modelTier,
      status: persisted.core?.state,
      caps: persisted.caps,
      createdAt: persisted.createdAt,
    });
    const core = new FreeFallRunCore({
      runId: run.runId,
      tenantId: run.tenantId,
      ownerId: run.ownerId,
      caps: run.caps,
      now: nowMs,
      ticketRevoker: tickets,
      restore: persisted.core,
    });
    return {
      runId: run.runId,
      tenantId: run.tenantId,
      ownerId: run.ownerId,
      goal: run.goal,
      dropZone: run.dropZone,
      tier: run.tier,
      modelTier: run.modelTier,
      caps: run.caps,
      createdAt: run.createdAt,
      core,
      subscribers: new Set(),
      published: core.events().length,
    };
  }

  for (const persisted of options.runPersistence?.list() ?? []) {
    const restored = restoreRun(persisted);
    runs.set(restored.runId, restored);
  }

  function publishEvents(stored: StoredRun): void {
    const events = stored.core.events();
    for (let i = stored.published; i < events.length; i += 1) {
      const record = events[i];
      if (record === undefined) continue;
      for (const subscriber of [...stored.subscribers]) {
        subscriber(record);
      }
    }
    stored.published = events.length;
  }

  function requireRun(runId: string, tenantId: string, ownerId: string): StoredRun {
    const stored = runs.get(runId);
    if (stored === undefined) {
      throw createQuantAiError(`FreeFall run "${runId}" not found`, 404, 'NOT_FOUND');
    }
    if (stored.tenantId !== tenantId || stored.ownerId !== ownerId) {
      throw createQuantAiError('FreeFall run belongs to another tenant/owner', 403, 'FORBIDDEN');
    }
    return stored;
  }

  function runSnapshot(stored: StoredRun): Record<string, unknown> {
    const status: RunStatus = stored.core.state;
    const budget = stored.core.watchdog.check();
    let startedAt: number | undefined;
    let endedAt: number | undefined;
    for (const event of stored.core.events()) {
      if (event.type === 'run.started') startedAt = event.ts;
      if (event.type === 'run.completed' || event.type === 'run.failed' || event.type === 'run.killed') {
        endedAt = event.ts;
      }
    }
    return {
      runId: stored.runId,
      tenantId: stored.tenantId,
      ownerId: stored.ownerId,
      goal: stored.goal,
      dropZone: stored.dropZone,
      tier: stored.tier,
      modelTier: stored.modelTier,
      status,
      caps: stored.caps,
      createdAt: stored.createdAt,
      ...(startedAt !== undefined ? { startedAt } : {}),
      ...(endedAt !== undefined ? { endedAt } : {}),
      usage: budget.usage,
      budget,
      rootHash: stored.core.rootHash(),
      eventCount: stored.core.events().length,
      killInfo: stored.core.killInfo,
    };
  }

  function openEventStream(
    stored: StoredRun,
    req: IncomingMessage,
    res: ServerResponse,
  ): void {
    res.writeHead(200, {
      'content-type': 'text/event-stream; charset=utf-8',
      'cache-control': 'no-cache, no-transform',
      connection: 'keep-alive',
      'x-accel-buffering': 'no',
    });
    res.flushHeaders?.();

    const existing = stored.core.events();
    for (const record of existing) {
      res.write(serializeSseFrame(record));
    }

    if (isTerminalRunStatus(stored.core.state)) {
      res.end();
      return;
    }

    let closed = false;
    let heartbeat: ReturnType<typeof setInterval> | null = null;
    const cleanup = (endResponse: boolean): void => {
      if (closed) return;
      closed = true;
      stored.subscribers.delete(subscriber);
      if (heartbeat !== null) {
        clearInterval(heartbeat);
        heartbeat = null;
      }
      sseCleanups.delete(closeFromOutside);
      options.sseConnections?.delete(res);
      if (endResponse) {
        try {
          res.end();
        } catch {
          // Already ended by the client.
        }
      }
    };
    const closeFromOutside = (): void => cleanup(true);
    const subscriber = (record: BlackBoxRecord): void => {
      if (closed) return;
      try {
        res.write(serializeSseFrame(record));
      } catch {
        cleanup(false);
        return;
      }
      if (TERMINAL_EVENT_TYPES.has(record.type)) {
        cleanup(true);
      }
    };

    stored.subscribers.add(subscriber);
    sseCleanups.add(closeFromOutside);
    options.sseConnections?.add(res);

    heartbeat = setInterval(() => {
      if (closed) return;
      try {
        res.write(': keepalive\n\n');
      } catch {
        cleanup(false);
      }
    }, heartbeatMs);
    heartbeat.unref?.();

    req.on('close', () => cleanup(false));
    res.on('close', () => cleanup(false));
  }

  async function dispatch(
    req: IncomingMessage,
    res: ServerResponse,
    ctx: FreeFallRouteContext,
  ): Promise<boolean> {
    const { method, pathname, url } = ctx;

    // -- Exact collection routes -------------------------------------------
    const isRunsCollection = pathname === '/v1/freefall/runs';
    const isTicketIssue = pathname === '/v1/freefall/tickets/issue';
    const isTicketConsume = pathname === '/v1/freefall/tickets/consume';
    const runActionMatch = /^\/v1\/freefall\/runs\/([^/]+)\/(pause|resume|steer|ripcord)$/.exec(pathname);
    const runEventsMatch = /^\/v1\/freefall\/runs\/([^/]+)\/events$/.exec(pathname);
    const runBlackboxMatch = /^\/v1\/freefall\/runs\/([^/]+)\/blackbox$/.exec(pathname);
    const runItemMatch = /^\/v1\/freefall\/runs\/([^/]+)$/.exec(pathname);

    if (
      !isRunsCollection &&
      !isTicketIssue &&
      !isTicketConsume &&
      !runActionMatch &&
      !runEventsMatch &&
      !runBlackboxMatch &&
      !runItemMatch
    ) {
      return false;
    }

    // -- POST /v1/freefall/runs — create run --------------------------------
    if (isRunsCollection && method === 'POST') {
      const initialClaims = authenticateQuantSession(req, url);
      const body = await readJsonBody(req);
      const claims = authenticateQuantSession(req, url, { body });
      void initialClaims;
      const runId = `ffr_${randomUUID()}`;
      const createdAt = nowMs();
      const goalRaw = body.goal;
      if (typeof goalRaw !== 'string' || goalRaw.trim().length === 0) {
        throw new FreeFallError('INVALID_CONTRACT', 'goal must be a non-empty string', 400, { path: 'goal' });
      }
      const tier = assertPermissionTier(body.tier ?? body.permissionTier, 'tier');
      const dropZone = assertDropZone(body.dropZone, 'dropZone');
      const modelTier: ModelTier =
        body.modelTier === undefined ? 'mantle' : assertModelTier(body.modelTier, 'modelTier');
      const caps = validateBudgetCaps(body.caps ?? body.budgetCaps, 'caps');
      const parentRunId =
        typeof body.parentRunId === 'string' && body.parentRunId.trim().length > 0
          ? body.parentRunId.trim()
          : undefined;
      const run = validateFreeFallRun({
        runId,
        tenantId: claims.tenantId,
        ownerId: claims.ownerId,
        goal: goalRaw.trim(),
        dropZone,
        tier,
        modelTier,
        status: 'created',
        caps,
        createdAt,
        ...(parentRunId !== undefined ? { parentRunId } : {}),
      });

      // Optional initial action policy evaluation (fail-closed).
      if (body.action !== undefined || body.toolName !== undefined) {
        const action = isRecord(body.action) ? body.action : body;
        const toolName = typeof action.toolName === 'string' ? action.toolName : '';
        const risk = assertRiskClass(action.risk ?? action.riskTier, 'risk');
        const actionKind = assertActionKind(action.actionKind, 'actionKind');
        const target = policyTargetFrom(action.target, action.targetKind);
        const decision = evaluateAction({
          tier,
          risk,
          actionKind,
          toolName,
          ...(target !== undefined ? { target } : {}),
          gate: policyGate,
        });
        if (decision.decision === 'deny') {
          throw new FreeFallError('POLICY_DENIED', decision.reason, 403, { policyCode: decision.code });
        }
      }

      const core = new FreeFallRunCore({
        runId,
        tenantId: claims.tenantId,
        ownerId: claims.ownerId,
        caps,
        now: nowMs,
        ticketRevoker: tickets,
      });
      const stored: StoredRun = {
        runId,
        tenantId: claims.tenantId,
        ownerId: claims.ownerId,
        goal: run.goal,
        dropZone: run.dropZone,
        tier: run.tier,
        modelTier: run.modelTier,
        caps: run.caps,
        createdAt,
        core,
        subscribers: new Set(),
        published: 0,
      };
      runs.set(runId, stored);
      if (body.autoStart !== false) {
        core.start();
      }
      publishEvents(stored);
      persistRun(stored);
      sendJson(res, 201, { run: runSnapshot(stored) });
      return true;
    }

    // -- GET /v1/freefall/runs — list runs for owner ------------------------
    if (isRunsCollection && method === 'GET') {
      const claims = authenticateQuantSession(req, url);
      const statusFilter = url.searchParams.get('status');
      const list = [...runs.values()]
        .filter((stored) => stored.tenantId === claims.tenantId && stored.ownerId === claims.ownerId)
        .filter((stored) => statusFilter === null || stored.core.state === statusFilter)
        .map((stored) => runSnapshot(stored));
      sendJson(res, 200, { runs: list, count: list.length });
      return true;
    }

    if (isRunsCollection) {
      sendJson(res, 405, { error: { code: 'METHOD_NOT_ALLOWED', message: `Method ${method} is not allowed` } });
      return true;
    }

    // -- POST /v1/freefall/tickets/issue ------------------------------------
    if (isTicketIssue && method === 'POST') {
      authenticateQuantSession(req, url);
      const body = await readJsonBody(req);
      const claims = authenticateQuantSession(req, url, { body });
      const runId = typeof body.runId === 'string' ? body.runId.trim() : '';
      if (runId.length === 0) {
        throw new FreeFallError('INVALID_CONTRACT', 'runId is required', 400, { path: 'runId' });
      }
      const stored = requireRun(runId, claims.tenantId, claims.ownerId);
      if (isTerminalRunStatus(stored.core.state)) {
        throw new FreeFallError('RUN_NOT_ACTIVE', 'Cannot issue an approval ticket for a terminal run', 409);
      }
      const stepId = typeof body.stepId === 'string' ? body.stepId.trim() : '';
      if (stepId.length === 0) {
        throw new FreeFallError('INVALID_CONTRACT', 'stepId is required', 400, { path: 'stepId' });
      }
      const toolName = typeof body.toolName === 'string' ? body.toolName.trim() : '';
      if (toolName.length === 0) {
        throw new FreeFallError('INVALID_CONTRACT', 'toolName is required', 400, { path: 'toolName' });
      }
      const actionKind = assertActionKind(body.actionKind, 'actionKind');
      const targetRaw = body.target;
      const targetStr = typeof targetRaw === 'string'
        ? targetRaw.trim()
        : isRecord(targetRaw) && typeof targetRaw.value === 'string'
          ? targetRaw.value.trim()
          : '';
      if (targetStr.length === 0) {
        throw new FreeFallError('INVALID_CONTRACT', 'target is required', 400, { path: 'target' });
      }
      const rawRisk = body.riskTier ?? body.risk;
      const riskTier: RiskClass =
        rawRisk === undefined
          ? DESTRUCTIVE_ACTION_KINDS.has(actionKind)
            ? 'destructive'
            : actionKind === 'read'
              ? 'read'
              : 'write'
          : assertRiskClass(rawRisk, 'riskTier');
      const scope: FreeFallApprovalScope =
        body.scope === undefined ? 'once' : assertApprovalScope(body.scope, 'scope');

      const target = policyTargetFrom(targetRaw, body.targetKind);
      const decision = evaluateAction({
        tier: stored.tier,
        risk: riskTier,
        actionKind,
        toolName,
        ...(target !== undefined ? { target } : {}),
        gate: policyGate,
      });
      if (decision.decision === 'deny') {
        throw new FreeFallError('POLICY_DENIED', decision.reason, 403, { policyCode: decision.code });
      }

      if (body.ttlMs !== undefined && typeof body.ttlMs !== 'number') {
        throw new FreeFallError('INVALID_CONTRACT', 'ttlMs must be a number', 400, { path: 'ttlMs' });
      }
      const hasPayload = body.payload !== undefined;
      const hasDigest = typeof body.payloadDigestSha256 === 'string';
      if (!hasPayload && !hasDigest) {
        // Deterministic default binding when the caller omits a payload.
      }
      const ticket = tickets.issue({
        runId,
        stepId,
        tenantId: claims.tenantId,
        ownerId: claims.ownerId,
        actionKind,
        toolName,
        target: targetStr,
        riskTier,
        scope,
        ...(hasPayload
          ? { payload: body.payload }
          : hasDigest
            ? { payloadDigestSha256: body.payloadDigestSha256 as string }
            : { payload: { runId, stepId, toolName, target: targetStr, actionKind } }),
        ...(body.ttlMs !== undefined ? { ttlMs: body.ttlMs } : {}),
      });
      sendJson(res, 201, {
        ticket,
        publicTicket: tickets.publicView(ticket),
        decision: decision.decision,
      });
      return true;
    }

    // -- POST /v1/freefall/tickets/consume ----------------------------------
    if (isTicketConsume && method === 'POST') {
      authenticateQuantSession(req, url);
      const body = await readJsonBody(req);
      const claims = authenticateQuantSession(req, url, { body });
      // A client boolean (`approved: true`) is never a ticket: pass it through
      // to the ticket service, which rejects booleans with TICKET_INVALID.
      const ticketInput: unknown = body.ticket !== undefined ? body.ticket : body;
      const expectedRunId =
        typeof body.runId === 'string' && body.runId.trim().length > 0
          ? body.runId.trim()
          : isRecord(ticketInput) && typeof ticketInput.runId === 'string'
            ? ticketInput.runId
            : '';
      const consumed = tickets.consume(ticketInput, {
        tenantId: claims.tenantId,
        ownerId: claims.ownerId,
        runId: expectedRunId,
        ...(typeof body.stepId === 'string' && body.stepId.trim().length > 0 ? { stepId: body.stepId.trim() } : {}),
        ...(typeof body.actionKind === 'string' && body.actionKind.trim().length > 0
          ? { actionKind: body.actionKind.trim() as ActionKind }
          : {}),
        ...(typeof body.toolName === 'string' && body.toolName.trim().length > 0 ? { toolName: body.toolName.trim() } : {}),
        ...(typeof body.target === 'string' && body.target.trim().length > 0 ? { target: body.target.trim() } : {}),
        ...(typeof body.payloadDigestSha256 === 'string' && body.payloadDigestSha256.trim().length > 0
          ? { payloadDigestSha256: body.payloadDigestSha256.trim() }
          : {}),
      });
      const stored = runs.get(consumed.runId);
      if (stored === undefined) {
        throw createQuantAiError(`FreeFall run "${consumed.runId}" not found`, 404, 'NOT_FOUND');
      }
      if (stored.tenantId !== claims.tenantId || stored.ownerId !== claims.ownerId) {
        throw createQuantAiError('FreeFall run belongs to another tenant/owner', 403, 'FORBIDDEN');
      }
      sendJson(res, 200, {
        ok: true,
        consumed: true,
        runId: consumed.runId,
        ticket: tickets.publicView(consumed),
        consumedAt: nowMs(),
      });
      return true;
    }

    if (isTicketIssue || isTicketConsume) {
      sendJson(res, 405, { error: { code: 'METHOD_NOT_ALLOWED', message: `Method ${method} is not allowed` } });
      return true;
    }

    // -- GET /v1/freefall/runs/:id/events (SSE) -----------------------------
    if (runEventsMatch !== null && runEventsMatch[1] !== undefined) {
      if (method !== 'GET') {
        sendJson(res, 405, { error: { code: 'METHOD_NOT_ALLOWED', message: `Method ${method} is not allowed` } });
        return true;
      }
      const runId = decodeSegment(runEventsMatch[1]);
      const claims = authenticateQuantSession(req, url, { allowQueryToken: true });
      const stored = requireRun(runId, claims.tenantId, claims.ownerId);
      publishEvents(stored);
      openEventStream(stored, req, res);
      return true;
    }

    // -- GET /v1/freefall/runs/:id/blackbox ---------------------------------
    if (runBlackboxMatch !== null && runBlackboxMatch[1] !== undefined) {
      if (method !== 'GET') {
        sendJson(res, 405, { error: { code: 'METHOD_NOT_ALLOWED', message: `Method ${method} is not allowed` } });
        return true;
      }
      const runId = decodeSegment(runBlackboxMatch[1]);
      const claims = authenticateQuantSession(req, url);
      const stored = requireRun(runId, claims.tenantId, claims.ownerId);
      publishEvents(stored);
      const records = stored.core.events();
      const verification = verifyBlackBoxChain(records);
      sendJson(res, 200, {
        runId,
        count: records.length,
        rootHash: stored.core.rootHash(),
        jsonl: stored.core.serialize(),
        records,
        verification,
      });
      return true;
    }

    // -- POST /v1/freefall/runs/:id/{pause,resume,steer,ripcord} ------------
    if (runActionMatch !== null && runActionMatch[1] !== undefined && runActionMatch[2] !== undefined) {
      const action = runActionMatch[2];
      if (method !== 'POST') {
        sendJson(res, 405, { error: { code: 'METHOD_NOT_ALLOWED', message: `Method ${method} is not allowed` } });
        return true;
      }
      const runId = decodeSegment(runActionMatch[1]);
      authenticateQuantSession(req, url);
      const body = await readJsonBody(req);
      const claims = authenticateQuantSession(req, url, { body });
      const stored = requireRun(runId, claims.tenantId, claims.ownerId);
      let extra: Record<string, unknown> = {};
      try {
        if (action === 'pause') {
          const reason = typeof body.reason === 'string' && body.reason.trim().length > 0 ? body.reason.trim() : undefined;
          stored.core.pause(reason);
        } else if (action === 'resume') {
          const note = typeof body.note === 'string' && body.note.trim().length > 0 ? body.note.trim() : undefined;
          stored.core.resume(note);
        } else if (action === 'steer') {
          const instruction = typeof body.instruction === 'string' ? body.instruction.trim() : '';
          if (instruction.length === 0) {
            throw new FreeFallError('INVALID_CONTRACT', 'instruction is required', 400, { path: 'instruction' });
          }
          const record = stored.core.steer(instruction);
          extra = { event: record };
        } else {
          const reason = typeof body.reason === 'string' && body.reason.trim().length > 0 ? body.reason.trim() : undefined;
          const result = stored.core.ripcord(`owner:${claims.ownerId}`, reason);
          extra = {
            killed: result.killed,
            alreadyKilled: result.alreadyKilled,
            killInfo: result.killInfo,
            ticketsRevoked: result.killInfo?.ticketsRevoked ?? 0,
          };
        }
      } finally {
        publishEvents(stored);
        persistRun(stored);
      }
      sendJson(res, 200, { run: runSnapshot(stored), ...extra });
      return true;
    }

    // -- GET /v1/freefall/runs/:id ------------------------------------------
    if (runItemMatch !== null && runItemMatch[1] !== undefined) {
      if (method !== 'GET') {
        sendJson(res, 405, { error: { code: 'METHOD_NOT_ALLOWED', message: `Method ${method} is not allowed` } });
        return true;
      }
      const runId = decodeSegment(runItemMatch[1]);
      const claims = authenticateQuantSession(req, url);
      const stored = requireRun(runId, claims.tenantId, claims.ownerId);
      publishEvents(stored);
      sendJson(res, 200, { run: runSnapshot(stored) });
      return true;
    }

    return false;
  }

  return {
    async handle(req, res, ctx) {
      try {
        const handled = await dispatch(req, res, ctx);
        if (!handled) {
          sendJson(res, 404, {
            error: { code: 'NOT_FOUND', message: `Route not found: ${ctx.method} ${ctx.pathname}` },
          });
          return true;
        }
        return true;
      } catch (err) {
        if (!res.headersSent) {
          sendError(res, err);
        } else {
          try {
            res.end();
          } catch {
            // Connection already gone.
          }
        }
        return true;
      }
    },
    close() {
      for (const cleanup of [...sseCleanups]) {
        try {
          cleanup();
        } catch {
          // Best-effort close.
        }
      }
      sseCleanups.clear();
      for (const stored of runs.values()) {
        stored.subscribers.clear();
      }
    },
    tickets,
    policyGate,
  };
}

export function isFreeFallPath(pathname: string): boolean {
  return pathname === '/v1/freefall' || pathname.startsWith('/v1/freefall/');
}
