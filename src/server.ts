// ============================================================================
// QuantAI (Quanty Personal AI OS) — Production Node 24 HTTP Server
// Default Port: 4240
// ============================================================================
//
// Zero runtime dependencies — uses built-in node:http, node:crypto, & fetch.
// Exports `createQuantAiServer` returning `{ server, brain, daemon,
// orchestrator, listen, close }` for live deployment and ephemeral port 0 tests.

import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createQuantAiError, QuantAiError } from './errors.js';
import {
  CouncilError,
  runModelCouncil,
  type CouncilMemberResponse,
  type CouncilMemberSpec,
} from './council/model-council.js';
import {
  createFreeFallHttpRoutes,
  isFreeFallPath,
} from './freefall/http-routes.js';
import { FreeFallError } from './freefall/contracts.js';
import { authenticateQuantSession } from './session-auth.js';
import {
  HermesMemoryAndSkills,
  type HermesMemoryAndSkillsOptions,
  type MemoryCategory,
} from './hermes-brain.js';
import {
  QuantyMcpOrchestrator,
  type ApprovalStatus,
  type FetchLike,
  type McpToolCategory,
  type RouterChatMessage,
} from './mcp-orchestrator.js';
import {
  OpenClawDaemon,
  type NotificationTier,
  type OpenClawDaemonOptions,
} from './openclaw-daemon.js';
import { renderQuantAiHtml } from './quant-ai-ui.js';
import { QuantAiDataStore } from './persistence.js';
import { resolveSafePath } from './tools/safety/index.js';
import { compactSession, RuntimeContractError, type SessionMessage } from './runtime/contracts.js';
import { KnowledgeError, KnowledgeNotebookService, type NotebookCaller, type NotebookSourceDoc } from './knowledge/notebook-service.js';
import { OperatorError, QuantOperatorController, type OperatorActionInput, type OperatorSurface } from './operator/operator-adapters.js';
import { QuantiDeviceRelay } from './muse/device-relay.js';
import { QuantiVoiceHub } from './muse/voice-session.js';
import { QuantiPersonaMemoryStore } from './muse/persona-memory.js';
import { QuantiGoalsAndFeed } from './muse/goals-feed.js';
import { QuantOsBridge } from './muse/quantos-bridge.js';
import {
  handleMuseRoute,
  mintMuseSessionToken,
  museCorsHeaders,
  type MintedMuseSessionToken,
  type MuseRouteDeps,
} from './muse/http-routes.js';

export interface McpToolDescriptor {
  readonly name: string;
  readonly description: string;
  readonly category: McpToolCategory;
  readonly approvalRequired: boolean;
  readonly inputSchema: Readonly<Record<string, unknown>>;
}

export const QUANT_AI_MCP_TOOLS: readonly McpToolDescriptor[] = Object.freeze([
  {
    name: 'quant_ai_recall_memory',
    description:
      'Perform tenant-isolated hybrid TF-IDF + recency semantic recall across the user personal memory store.',
    category: 'read',
    approvalRequired: false,
    inputSchema: {
      type: 'object',
      required: ['ownerId', 'query'],
      properties: {
        ownerId: { type: 'string' },
        query: { type: 'string' },
        limit: { type: 'integer', minimum: 1 },
        includeSuperseded: { type: 'boolean' },
      },
    },
  },
  {
    name: 'quant_ai_match_skills',
    description:
      'Match self-growing Hermes procedural skills ranked automatically by relevance and execution success count.',
    category: 'read',
    approvalRequired: false,
    inputSchema: {
      type: 'object',
      required: ['query'],
      properties: {
        ownerId: { type: 'string' },
        query: { type: 'string' },
        limit: { type: 'integer', minimum: 1 },
      },
    },
  },
  {
    name: 'quant_ai_remember',
    description:
      'Store a tenant-isolated personal memory with automatic topicKey contradiction/supersede tracking.',
    category: 'write',
    approvalRequired: false,
    inputSchema: {
      type: 'object',
      required: ['ownerId', 'content'],
      properties: {
        ownerId: { type: 'string' },
        content: { type: 'string' },
        category: {
          type: 'string',
          enum: ['fact', 'preference', 'episode', 'procedure', 'contact', 'project'],
        },
        tags: { type: 'array', items: { type: 'string' } },
        topicKey: { type: 'string' },
        importance: { type: 'number', minimum: 0, maximum: 1 },
      },
    },
  },
  {
    name: 'quant_ai_register_heartbeat',
    description:
      'Register a persistent recurring OpenClaw background heartbeat job with anti-fatigue notification routing.',
    category: 'write',
    approvalRequired: false,
    inputSchema: {
      type: 'object',
      required: ['ownerId', 'name', 'intervalMs'],
      properties: {
        ownerId: { type: 'string' },
        name: { type: 'string' },
        kind: { type: 'string' },
        intervalMs: { type: 'integer', minimum: 100 },
        notificationTier: { type: 'string', enum: ['ROUTINE', 'DIGEST', 'URGENT_APPROVAL'] },
      },
    },
  },
  {
    name: 'quant_ai_forget_memory',
    description:
      'Permanently delete a personal memory record from the owner isolated memory store (irreversible).',
    category: 'destructive',
    approvalRequired: true,
    inputSchema: {
      type: 'object',
      required: ['ownerId', 'memoryId'],
      properties: {
        ownerId: { type: 'string' },
        memoryId: { type: 'string' },
      },
    },
  },
]);

export interface CouncilInvokeContext {
  readonly tenantId: string;
  readonly ownerId: string;
}

export type CouncilInvoke = (
  member: CouncilMemberSpec,
  question: string,
  context: CouncilInvokeContext,
) => Promise<CouncilMemberResponse>;

export interface QuantAiServerOptions {
  readonly brain?: HermesMemoryAndSkills;
  readonly daemon?: OpenClawDaemon;
  readonly orchestrator?: QuantyMcpOrchestrator;
  readonly now?: () => Date;
  readonly routerUrl?: string;
  readonly fetchImpl?: FetchLike;
  readonly approvalTtlMs?: number;
  readonly signingSecret?: string | Buffer;
  readonly brainOptions?: HermesMemoryAndSkillsOptions;
  readonly daemonOptions?: OpenClawDaemonOptions;
  /** Injectable model invocation for POST /v1/council/deliberate (tests / BYO routers). */
  readonly councilInvoke?: CouncilInvoke;
  /** Injectable Free Fall ticket signing secret (defaults to env / per-process key). */
  readonly freefallTicketSecret?: string | Buffer;
  /** Durable data directory (defaults to env QUANT_AI_DATA_DIR; empty -> in-memory). */
  readonly dataDir?: string;
  /** Injectable durable store (takes precedence over dataDir). */
  readonly dataStore?: QuantAiDataStore;
}

export interface QuantAiMuseServices {
  readonly deviceRelay: QuantiDeviceRelay;
  readonly voiceHub: QuantiVoiceHub;
  readonly personaMemory: QuantiPersonaMemoryStore;
  readonly goalsFeed: QuantiGoalsAndFeed;
  readonly quantOsBridge: QuantOsBridge;
  /** Mints an HMAC-SHA256 signed agent-room session token for (tenantId, ownerId). */
  issueMuseSessionToken(tenantId: string, ownerId: string): MintedMuseSessionToken;
}

export interface QuantAiServerInstance {
  readonly server: Server;
  readonly brain: HermesMemoryAndSkills;
  readonly daemon: OpenClawDaemon;
  readonly orchestrator: QuantyMcpOrchestrator;
  readonly muse: QuantAiMuseServices;
  readonly dataStore: QuantAiDataStore;
  listen(port?: number, host?: string): Promise<{ port: number; host: string; url: string }>;
  close(): Promise<void>;
}

const MAX_BODY_BYTES = 2 * 1024 * 1024; // 2 MiB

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

/**
 * MCP Streamable HTTP (2025-03-26) chunked JSON response helper.
 */
function sendChunkedJson(res: ServerResponse, statusCode: number, body: unknown): void {
  const payload = JSON.stringify(body);
  res.writeHead(statusCode, {
    'content-type': 'application/json; charset=utf-8',
    'transfer-encoding': 'chunked',
    'cache-control': 'no-store',
  });
  res.write(payload);
  res.end();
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

function resolveOwnerId(
  req: IncomingMessage,
  parsedUrl: URL,
  body?: Record<string, unknown>,
  required = true,
): string | undefined {
  const fromBody =
    typeof body?.ownerId === 'string' && body.ownerId.trim().length > 0
      ? body.ownerId.trim()
      : undefined;
  const headerVal = req.headers['x-quant-owner-id'];
  const fromHeader =
    typeof headerVal === 'string' && headerVal.trim().length > 0 ? headerVal.trim() : undefined;
  const queryVal = parsedUrl.searchParams.get('ownerId');
  const fromQuery = queryVal && queryVal.trim().length > 0 ? queryVal.trim() : undefined;

  const ownerId = fromBody ?? fromHeader ?? fromQuery;
  if (!ownerId && required) {
    throw createQuantAiError(
      'ownerId is required (provide body.ownerId, x-quant-owner-id header, or ?ownerId=)',
      400,
      'INVALID_REQUEST',
    );
  }
  return ownerId;
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function firstNonEmptyString(...values: readonly (string | undefined | null)[]): string | undefined {
  for (const value of values) {
    if (typeof value === 'string' && value.trim().length > 0) return value.trim();
  }
  return undefined;
}

function headerString(req: IncomingMessage, name: string): string | undefined {
  const raw = req.headers[name];
  if (Array.isArray(raw)) {
    const first = raw[0];
    return typeof first === 'string' && first.trim().length > 0 ? first.trim() : undefined;
  }
  return typeof raw === 'string' && raw.trim().length > 0 ? raw.trim() : undefined;
}

/**
 * Builds the NotebookCaller from the verified session (tenantId/userId) plus
 * non-identity workspace/org selectors from body/query/headers. An asserted
 * caller.tenantId / caller.userId that disagrees with the token is rejected.
 */
function buildNotebookCaller(
  claims: { readonly tenantId: string; readonly ownerId: string },
  req: IncomingMessage,
  url: URL,
  source: Record<string, unknown>,
): NotebookCaller {
  const assertedCaller = isPlainRecord(source.caller) ? source.caller : {};
  const assertedTenant = typeof assertedCaller.tenantId === 'string' && assertedCaller.tenantId.trim().length > 0
    ? assertedCaller.tenantId.trim()
    : undefined;
  const assertedUser = typeof assertedCaller.userId === 'string' && assertedCaller.userId.trim().length > 0
    ? assertedCaller.userId.trim()
    : undefined;
  if (assertedTenant !== undefined && assertedTenant !== claims.tenantId) {
    throw createQuantAiError('Notebook caller tenant does not match the authenticated session', 403, 'FORBIDDEN');
  }
  if (assertedUser !== undefined && assertedUser !== claims.ownerId) {
    throw createQuantAiError('Notebook caller user does not match the authenticated session', 403, 'FORBIDDEN');
  }
  const workspaceId =
    firstNonEmptyString(
      typeof source.workspaceId === 'string' ? source.workspaceId : undefined,
      typeof assertedCaller.workspaceId === 'string' ? assertedCaller.workspaceId : undefined,
      url.searchParams.get('workspaceId'),
      headerString(req, 'x-quant-workspace-id'),
    ) ?? 'default';
  const orgId = firstNonEmptyString(
    typeof source.orgId === 'string' ? source.orgId : undefined,
    typeof assertedCaller.orgId === 'string' ? assertedCaller.orgId : undefined,
    url.searchParams.get('orgId'),
    headerString(req, 'x-quant-org-id'),
  );
  return {
    tenantId: claims.tenantId,
    userId: claims.ownerId,
    workspaceId,
    ...(orgId !== undefined ? { orgId } : {}),
  };
}

export function createQuantAiServer(options: QuantAiServerOptions = {}): QuantAiServerInstance {
  const now = options.now ?? (() => new Date());
  const dataStore =
    options.dataStore ??
    new QuantAiDataStore(options.dataDir !== undefined ? { dataDir: options.dataDir } : {});
  const brain =
    options.brain ??
    new HermesMemoryAndSkills({
      now,
      ...options.brainOptions,
    });
  const daemon =
    options.daemon ??
    new OpenClawDaemon({
      now,
      ...options.daemonOptions,
    });
  const orchestrator =
    options.orchestrator ??
    new QuantyMcpOrchestrator({
      daemon,
      brain,
      now,
      routerUrl: options.routerUrl,
      fetchImpl: options.fetchImpl,
      approvalTtlMs: options.approvalTtlMs,
      signingSecret: options.signingSecret,
    });
  const knowledge = new KnowledgeNotebookService({
    now: () => now().getTime(),
    persistence: dataStore.notebookPersistence(),
  });
  const operator = new QuantOperatorController({ now: () => now().getTime() });

  // ---------------------------------------------------------------------------
  // Quanti Muse domain services (device relay, voice, persona, goals, QuantOS)
  // ---------------------------------------------------------------------------
  const deviceRelay = new QuantiDeviceRelay({
    now,
    ...(options.signingSecret !== undefined ? { signingSecret: options.signingSecret } : {}),
    ...(options.approvalTtlMs !== undefined ? { approvalTtlMs: options.approvalTtlMs } : {}),
  });
  const voiceHub = new QuantiVoiceHub({ now });
  const personaMemory = new QuantiPersonaMemoryStore(brain, { now });
  const goalsFeed = new QuantiGoalsAndFeed(daemon, { now });
  const quantOsBridge = new QuantOsBridge({
    now,
    ...(options.fetchImpl !== undefined ? { fetchImpl: options.fetchImpl } : {}),
  });
  const muse: QuantAiMuseServices = {
    deviceRelay,
    voiceHub,
    personaMemory,
    goalsFeed,
    quantOsBridge,
    issueMuseSessionToken: (tenantId, ownerId) => mintMuseSessionToken(tenantId, ownerId),
  };
  const museDeps: MuseRouteDeps = { ...muse, brain };
  const museSseConnections = new Set<ServerResponse>();

  // ---------------------------------------------------------------------------
  // Free Fall FF-01..03 live HTTP + SSE routes
  // ---------------------------------------------------------------------------
  const freefallSseConnections = new Set<ServerResponse>();
  const freefall = createFreeFallHttpRoutes({
    now: () => now().getTime(),
    sseConnections: freefallSseConnections,
    runPersistence: dataStore.freeFallRunPersistence(),
    ticketPersistence: dataStore.freeFallTicketPersistence(),
    ...(options.freefallTicketSecret !== undefined ? { ticketSecret: options.freefallTicketSecret } : {}),
  });

  // ---------------------------------------------------------------------------
  // Model Council invocation (injectable; defaults to QuantRouter live call)
  // ---------------------------------------------------------------------------
  const defaultCouncilInvoke: CouncilInvoke = async (member, question, context) => {
    const extended = member as CouncilMemberSpec & { readonly model?: string };
    const requestId = `council_${randomUUID()}`;
    const result = await orchestrator.reasonWithRouter({
      ownerId: `${context.tenantId}::${context.ownerId}`,
      model: extended.model ?? member.modelAlias,
      messages: [{ role: 'user', content: question }],
      allowQuantFallback: true,
      requestId,
    });
    const raw = result.content.trim();
    let verdict: 'yes' | 'no' | 'abstain' = 'abstain';
    try {
      const parsed = JSON.parse(raw) as unknown;
      if (
        typeof parsed === 'object' &&
        parsed !== null &&
        !Array.isArray(parsed) &&
        typeof (parsed as Record<string, unknown>).verdict === 'string'
      ) {
        const v = ((parsed as Record<string, unknown>).verdict as string).trim().toLowerCase();
        if (v === 'yes' || v === 'no' || v === 'abstain') verdict = v;
      }
    } catch {
      const match = /\b(yes|no|abstain)\b/i.exec(raw);
      if (match?.[1] !== undefined) {
        const v = match[1].toLowerCase();
        if (v === 'yes' || v === 'no' || v === 'abstain') verdict = v;
      }
    }
    const provenanceRef = `quantrouter:${result.model}:${result.routing?.reservationId ?? result.routing?.provider ?? requestId}`;
    return {
      modelAlias: member.modelAlias,
      modelFamily: member.modelFamily,
      verdict,
      answer: raw,
      provenanceRef,
      costUsd: member.estimatedCostUsd,
    };
  };
  const councilInvoke = options.councilInvoke ?? defaultCouncilInvoke;

  const server = createServer(async (req, res) => {
    try {
      const method = req.method ?? 'GET';
      const parsedUrl = new URL(req.url ?? '/', 'http://localhost');
      const pathname = parsedUrl.pathname;

      // ----------------------------------------------------------------------
      // GET / — Standalone Quanty AI OS Luxury Obsidian Web UI
      // ----------------------------------------------------------------------
      if ((method === 'GET' || method === 'HEAD') && (pathname === '/' || pathname === '')) {
        const html = renderQuantAiHtml();
        res.writeHead(200, {
          'content-type': 'text/html; charset=utf-8',
          'cache-control': 'no-store',
          'x-powered-by': 'QuantAI/3.0',
        });
        if (method === 'HEAD') res.end();
        else { res.write(html); res.end(); }
        return;
      }

      // ----------------------------------------------------------------------
      // GET /health
      // ----------------------------------------------------------------------
      if (method === 'GET' && pathname === '/health') {
        sendJson(res, 200, {
          status: 'ok',
          service: 'quant-ai',
          version: '3.0.0',
          summary: {
            connectedServers: orchestrator.listServers().length,
            discoveredTools: orchestrator.listTools().length,
            pendingApprovals: orchestrator.getPendingApprovalCount(),
            activeHeartbeats: daemon.listHeartbeats().filter((h) => h.enabled).length,
          },
          timestamp: now().toISOString(),
        });
        return;
      }

      // ----------------------------------------------------------------------
      // GET /mcp
      // ----------------------------------------------------------------------
      if (method === 'GET' && pathname === '/mcp') {
        sendChunkedJson(res, 200, {
          service: 'quant-ai',
          protocolVersion: '2025-03-26',
          tools: QUANT_AI_MCP_TOOLS,
        });
        return;
      }

      // ----------------------------------------------------------------------
      // POST /mcp/invoke (self-hosted QuantAI MCP execution endpoint)
      // ----------------------------------------------------------------------
      if (method === 'POST' && pathname === '/mcp/invoke') {
        const body = await readJsonBody(req);
        const toolName = (body.toolName ?? body.name) as string | undefined;
        const args =
          typeof body.arguments === 'object' &&
          body.arguments !== null &&
          !Array.isArray(body.arguments)
            ? (body.arguments as Record<string, unknown>)
            : {};
        const headerOwner = resolveOwnerId(req, parsedUrl, body, false);
        const ownerId = (typeof args.ownerId === 'string' ? args.ownerId : undefined) ?? headerOwner;

        if (toolName === 'quant_ai_recall_memory') {
          if (!ownerId) {
            throw createQuantAiError('ownerId is required', 400, 'INVALID_REQUEST');
          }
          const results = brain.recall({
            ownerId,
            query: String(args.query ?? ''),
            limit: typeof args.limit === 'number' ? args.limit : undefined,
            includeSuperseded: Boolean(args.includeSuperseded),
          });
          sendJson(res, 200, { ok: true, toolName, results });
          return;
        }

        if (toolName === 'quant_ai_match_skills') {
          const matches = brain.matchSkills({
            ownerId: ownerId ?? 'default',
            query: String(args.query ?? ''),
            limit: typeof args.limit === 'number' ? args.limit : undefined,
          });
          sendJson(res, 200, { ok: true, toolName, matches });
          return;
        }

        if (toolName === 'quant_ai_remember') {
          if (!ownerId) {
            throw createQuantAiError('ownerId is required', 400, 'INVALID_REQUEST');
          }
          const memory = brain.remember({
            ownerId,
            content: String(args.content ?? ''),
            category: args.category as MemoryCategory | undefined,
            tags: Array.isArray(args.tags) ? (args.tags as string[]) : undefined,
            topicKey: typeof args.topicKey === 'string' ? args.topicKey : undefined,
            importance: typeof args.importance === 'number' ? args.importance : undefined,
          });
          sendJson(res, 200, { ok: true, toolName, memory });
          return;
        }

        if (toolName === 'quant_ai_register_heartbeat') {
          if (!ownerId) {
            throw createQuantAiError('ownerId is required', 400, 'INVALID_REQUEST');
          }
          const heartbeat = daemon.registerHeartbeat({
            ownerId,
            name: String(args.name ?? ''),
            kind: typeof args.kind === 'string' ? args.kind : undefined,
            intervalMs: Number(args.intervalMs),
            notificationTier: args.notificationTier as NotificationTier | undefined,
          });
          sendJson(res, 200, { ok: true, toolName, heartbeat });
          return;
        }

        if (toolName === 'quant_ai_forget_memory') {
          if (!ownerId) {
            throw createQuantAiError('ownerId is required', 400, 'INVALID_REQUEST');
          }
          const approvalGrantId =
            (typeof body.approvalGrantId === 'string' ? body.approvalGrantId : undefined) ??
            (typeof req.headers['x-quant-approval-grant-id'] === 'string'
              ? req.headers['x-quant-approval-grant-id']
              : undefined);
          if (!approvalGrantId) {
            throw createQuantAiError(
              'Destructive tool quant_ai_forget_memory requires approvalGrantId',
              403,
              'FORBIDDEN',
            );
          }
          const forgotten = brain.forget(ownerId, String(args.memoryId ?? ''));
          sendJson(res, 200, { ok: true, toolName, forgotten, approvalGrantId });
          return;
        }

        throw createQuantAiError(
          `Unknown QuantAI MCP tool "${String(toolName ?? '')}"`,
          404,
          'NOT_FOUND',
        );
      }

      // ----------------------------------------------------------------------
      // POST /v1/mcp/servers — register Quant service & run live GET /mcp discovery
      // ----------------------------------------------------------------------
      if (method === 'POST' && pathname === '/v1/mcp/servers') {
        const body = await readJsonBody(req);
        const result = await orchestrator.registerServer({
          serverId: body.serverId as string | undefined,
          name: body.name as string | undefined,
          baseUrl: body.baseUrl as string,
          headers:
            typeof body.headers === 'object' &&
            body.headers !== null &&
            !Array.isArray(body.headers)
              ? (body.headers as Record<string, string>)
              : undefined,
          autoDiscover: typeof body.autoDiscover === 'boolean' ? body.autoDiscover : true,
        });
        sendJson(res, 201, result);
        return;
      }

      // ----------------------------------------------------------------------
      // GET /v1/mcp/tools — aggregated catalog across all connected Quant services
      // ----------------------------------------------------------------------
      if (method === 'GET' && pathname === '/v1/mcp/tools') {
        const serverId = parsedUrl.searchParams.get('serverId') ?? undefined;
        const rawCategory = parsedUrl.searchParams.get('category') ?? undefined;
        const category =
          rawCategory === 'read' || rawCategory === 'write' || rawCategory === 'destructive'
            ? rawCategory
            : undefined;
        const tools = orchestrator.listTools({ serverId, category });
        sendJson(res, 200, {
          tools,
          count: tools.length,
          servers: orchestrator.listServers(),
        });
        return;
      }

      // ----------------------------------------------------------------------
      // POST /v1/agent/execute-tool — executes read/write OR returns 202 ApprovalCard
      // ----------------------------------------------------------------------
      if (method === 'POST' && pathname === '/v1/agent/execute-tool') {
        const body = await readJsonBody(req);
        const ownerId = resolveOwnerId(req, parsedUrl, body, true)!;
        const toolName = (body.toolName ?? body.name) as string;
        const args =
          typeof body.arguments === 'object' &&
          body.arguments !== null &&
          !Array.isArray(body.arguments)
            ? (body.arguments as Record<string, unknown>)
            : typeof body.args === 'object' && body.args !== null && !Array.isArray(body.args)
              ? (body.args as Record<string, unknown>)
              : {};

        const result = await orchestrator.executeTool({
          ownerId,
          toolName,
          arguments: args,
          serverId: body.serverId as string | undefined,
          subagentId: body.subagentId as string | undefined,
          reason: body.reason as string | undefined,
        });

        if (result.status === 'PENDING_APPROVAL') {
          sendJson(res, 202, result);
          return;
        }

        sendJson(res, 200, result);
        return;
      }

      // ----------------------------------------------------------------------
      // POST /v1/agent/reason — QuantRouter client bridge (BYO + Credits fallback)
      // ----------------------------------------------------------------------
      if (method === 'POST' && pathname === '/v1/agent/reason') {
        const body = await readJsonBody(req);
        const ownerId = resolveOwnerId(req, parsedUrl, body, true)!;
        const result = await orchestrator.reasonWithRouter({
          ownerId,
          messages: body.messages as RouterChatMessage[],
          model: body.model as string | undefined,
          routerUrl: body.routerUrl as string | undefined,
          temperature: body.temperature as number | undefined,
          maxTokens: (body.maxTokens ?? body.max_tokens) as number | undefined,
          allowQuantFallback:
            typeof body.allowQuantFallback === 'boolean'
              ? body.allowQuantFallback
              : typeof body.allow_quant_fallback === 'boolean'
                ? body.allow_quant_fallback
                : undefined,
          requestId: (req.headers['x-request-id'] as string | undefined) ?? undefined,
          includeMemoryContext: Boolean(body.includeMemoryContext),
          includeSkillContext: Boolean(body.includeSkillContext),
        });
        sendJson(res, 200, result);
        return;
      }

      // ----------------------------------------------------------------------
      // GET /v1/approvals — list approval cards strictly for ownerId
      // ----------------------------------------------------------------------
      if (method === 'GET' && pathname === '/v1/approvals') {
        const ownerId = resolveOwnerId(req, parsedUrl, undefined, true)!;
        const statusParam = parsedUrl.searchParams.get('status') ?? undefined;
        const status =
          statusParam === 'PENDING_APPROVAL' ||
          statusParam === 'APPROVED' ||
          statusParam === 'REJECTED' ||
          statusParam === 'EXPIRED'
            ? (statusParam as ApprovalStatus)
            : undefined;
        const approvals = orchestrator.listApprovals(ownerId, status);
        sendJson(res, 200, { ownerId, approvals, count: approvals.length });
        return;
      }

      // ----------------------------------------------------------------------
      // POST /v1/approvals/:approvalId/approve
      // ----------------------------------------------------------------------
      const approveMatch = /^\/v1\/approvals\/([^/]+)\/approve$/.exec(pathname);
      if (method === 'POST' && approveMatch && approveMatch[1]) {
        const approvalId = decodeURIComponent(approveMatch[1]);
        const body = await readJsonBody(req);
        const ownerId = resolveOwnerId(req, parsedUrl, body, true)!;
        const result = await orchestrator.approve(approvalId, ownerId);
        sendJson(res, 200, result);
        return;
      }

      // ----------------------------------------------------------------------
      // POST /v1/approvals/:approvalId/reject
      // ----------------------------------------------------------------------
      const rejectMatch = /^\/v1\/approvals\/([^/]+)\/reject$/.exec(pathname);
      if (method === 'POST' && rejectMatch && rejectMatch[1]) {
        const approvalId = decodeURIComponent(rejectMatch[1]);
        const body = await readJsonBody(req);
        const ownerId = resolveOwnerId(req, parsedUrl, body, true)!;
        const approvalCard = orchestrator.reject(
          approvalId,
          ownerId,
          typeof body.reason === 'string' ? body.reason : undefined,
        );
        sendJson(res, 200, { status: 'REJECTED', approvalCard });
        return;
      }

      // ----------------------------------------------------------------------
      // POST /v1/memory
      // ----------------------------------------------------------------------
      if (method === 'POST' && pathname === '/v1/memory') {
        const body = await readJsonBody(req);
        const ownerId = resolveOwnerId(req, parsedUrl, body, true)!;
        const memory = brain.remember({
          ownerId,
          content: body.content as string,
          category: body.category as MemoryCategory | undefined,
          tags: Array.isArray(body.tags) ? (body.tags as string[]) : undefined,
          topicKey: body.topicKey as string | undefined,
          importance: body.importance as number | undefined,
          source: body.source as string | undefined,
          supersedesId: body.supersedesId as string | undefined,
          supersededReason: body.supersededReason as string | undefined,
          metadata:
            typeof body.metadata === 'object' &&
            body.metadata !== null &&
            !Array.isArray(body.metadata)
              ? (body.metadata as Record<string, unknown>)
              : undefined,
        });
        sendJson(res, 201, { memory });
        return;
      }

      // ----------------------------------------------------------------------
      // GET /v1/memory/recall
      // ----------------------------------------------------------------------
      if (method === 'GET' && pathname === '/v1/memory/recall') {
        const ownerId = resolveOwnerId(req, parsedUrl, undefined, true)!;
        const query =
          parsedUrl.searchParams.get('q') ?? parsedUrl.searchParams.get('query') ?? '';
        const limitRaw = parsedUrl.searchParams.get('limit');
        const limit = limitRaw !== null ? Number(limitRaw) : undefined;
        const includeSuperseded = parsedUrl.searchParams.get('includeSuperseded') === 'true';
        const categoryParam = parsedUrl.searchParams.get('category') ?? undefined;
        const tagsParam = parsedUrl.searchParams.get('tags');
        const tags = tagsParam ? tagsParam.split(',').filter(Boolean) : undefined;

        const results = brain.recall({
          ownerId,
          query,
          limit,
          includeSuperseded,
          category: categoryParam as MemoryCategory | undefined,
          tags,
        });
        sendJson(res, 200, { ownerId, query, results, count: results.length });
        return;
      }

      // ----------------------------------------------------------------------
      // DELETE /v1/memory/:id
      // ----------------------------------------------------------------------
      const deleteMemoryMatch = /^\/v1\/memory\/([^/]+)$/.exec(pathname);
      if (method === 'DELETE' && deleteMemoryMatch && deleteMemoryMatch[1]) {
        const memoryId = decodeURIComponent(deleteMemoryMatch[1]);
        const body = await readJsonBody(req);
        const ownerId = resolveOwnerId(req, parsedUrl, body, true)!;
        const forgotten = brain.forget(ownerId, memoryId);
        if (!forgotten) {
          throw createQuantAiError(
            `Memory "${memoryId}" not found for owner "${ownerId}"`,
            404,
            'NOT_FOUND',
          );
        }
        sendJson(res, 200, { forgotten: true, id: memoryId, ownerId });
        return;
      }

      // ----------------------------------------------------------------------
      // POST /v1/skills
      // ----------------------------------------------------------------------
      if (method === 'POST' && pathname === '/v1/skills') {
        const body = await readJsonBody(req);
        const ownerId = resolveOwnerId(req, parsedUrl, body, false) ?? 'default';
        const skill = brain.learnSkill({
          ownerId,
          id: body.id as string | undefined,
          name: body.name as string,
          description: body.description as string | undefined,
          triggers: body.triggers as string[],
          steps: body.steps as string[],
          toolNames: Array.isArray(body.toolNames) ? (body.toolNames as string[]) : undefined,
          markdownSpec: body.markdownSpec as string | undefined,
          successCount: typeof body.successCount === 'number' ? body.successCount : undefined,
          succeeded: typeof body.succeeded === 'boolean' ? body.succeeded : undefined,
        });
        sendJson(res, 201, { skill });
        return;
      }

      // ----------------------------------------------------------------------
      // GET /v1/skills
      // ----------------------------------------------------------------------
      if (method === 'GET' && pathname === '/v1/skills') {
        const ownerId = resolveOwnerId(req, parsedUrl, undefined, false) ?? 'default';
        const query = parsedUrl.searchParams.get('q') ?? parsedUrl.searchParams.get('query');
        const limitRaw = parsedUrl.searchParams.get('limit');
        const limit = limitRaw !== null ? Number(limitRaw) : undefined;

        if (query !== null && query.trim().length > 0) {
          const matches = brain.matchSkills({ ownerId, query, limit });
          sendJson(res, 200, {
            ownerId,
            query,
            skills: matches.map((m) => m.skill),
            matches,
            count: matches.length,
          });
          return;
        }

        const skills = brain.listSkills(ownerId);
        sendJson(res, 200, { ownerId, skills, count: skills.length });
        return;
      }

      // ----------------------------------------------------------------------
      // POST /v1/heartbeats
      // ----------------------------------------------------------------------
      if (method === 'POST' && pathname === '/v1/heartbeats') {
        const body = await readJsonBody(req);
        const ownerId = resolveOwnerId(req, parsedUrl, body, true)!;
        const heartbeat = daemon.registerHeartbeat({
          id: body.id as string | undefined,
          ownerId,
          name: body.name as string,
          kind: body.kind as string | undefined,
          intervalMs: body.intervalMs as number,
          notificationTier: body.notificationTier as NotificationTier | undefined,
          payload:
            typeof body.payload === 'object' &&
            body.payload !== null &&
            !Array.isArray(body.payload)
              ? (body.payload as Record<string, unknown>)
              : undefined,
          enabled: typeof body.enabled === 'boolean' ? body.enabled : undefined,
          runImmediately: typeof body.runImmediately === 'boolean' ? body.runImmediately : undefined,
        });
        sendJson(res, 201, { heartbeat });
        return;
      }

      // ----------------------------------------------------------------------
      // POST /v1/heartbeats/tick
      // ----------------------------------------------------------------------
      if (method === 'POST' && pathname === '/v1/heartbeats/tick') {
        const body = await readJsonBody(req);
        const tickNow =
          typeof body.now === 'string' && !Number.isNaN(Date.parse(body.now))
            ? new Date(body.now)
            : undefined;
        const ownerId = resolveOwnerId(req, parsedUrl, body, false);
        const force = typeof body.force === 'boolean' ? body.force : undefined;
        const report = await daemon.tick({ now: tickNow, ownerId, force });
        sendJson(res, 200, report);
        return;
      }

      // ----------------------------------------------------------------------
      // GET /v1/notifications/:ownerId
      // ----------------------------------------------------------------------
      const notifGetMatch = /^\/v1\/notifications\/([^/]+)$/.exec(pathname);
      if (method === 'GET' && notifGetMatch && notifGetMatch[1]) {
        const ownerId = decodeURIComponent(notifGetMatch[1]);
        const snapshot = daemon.getNotifications(ownerId);
        sendJson(res, 200, snapshot);
        return;
      }

      // ----------------------------------------------------------------------
      // POST /v1/notifications/:ownerId/flush-digest
      // ----------------------------------------------------------------------
      const notifFlushMatch = /^\/v1\/notifications\/([^/]+)\/flush-digest$/.exec(pathname);
      if (method === 'POST' && notifFlushMatch && notifFlushMatch[1]) {
        const ownerId = decodeURIComponent(notifFlushMatch[1]);
        const body = await readJsonBody(req);
        const digest = daemon.flushDigest(ownerId, {
          label: typeof body.label === 'string' ? body.label : undefined,
        });
        const snapshot = daemon.getNotifications(ownerId);
        sendJson(res, 200, {
          ownerId,
          flushed: digest !== null,
          digest,
          stats: snapshot.stats,
        });
        return;
      }

      // ----------------------------------------------------------------------
      // POST /v1/safety/resolve-path — Root-bounded fs-safe lexical + symlink check
      // ----------------------------------------------------------------------
      if (method === 'POST' && pathname === '/v1/safety/resolve-path') {
        const body = await readJsonBody(req);
        const rootDir = typeof body.rootDir === 'string' ? body.rootDir : '';
        const inputPath = typeof body.path === 'string' ? body.path : '';
        if (!rootDir) {
          throw createQuantAiError('rootDir is required', 400, 'INVALID_REQUEST');
        }
        const decision = resolveSafePath(rootDir, inputPath);
        sendJson(res, decision.ok ? 200 : 403, decision);
        return;
      }

      // ----------------------------------------------------------------------
      // POST /v1/runtime/compact — Deterministic session compaction (dsh seam)
      // ----------------------------------------------------------------------
      if (method === 'POST' && pathname === '/v1/runtime/compact') {
        const body = await readJsonBody(req);
        const messages = Array.isArray(body.messages) ? (body.messages as SessionMessage[]) : [];
        const budgetTokens = typeof body.budgetTokens === 'number' ? body.budgetTokens : 0;
        const result = compactSession(messages, budgetTokens);
        sendJson(res, 200, result);
        return;
      }

      // ----------------------------------------------------------------------
      // POST /v1/knowledge/notebooks — Create tenant/workspace-scoped notebook
      // ----------------------------------------------------------------------
      if (method === 'POST' && pathname === '/v1/knowledge/notebooks') {
        authenticateQuantSession(req, parsedUrl);
        const body = await readJsonBody(req);
        const claims = authenticateQuantSession(req, parsedUrl, { body });
        const notebookId = typeof body.notebookId === 'string' ? body.notebookId.trim() : '';
        if (!notebookId) {
          throw createQuantAiError('notebookId is required', 400, 'INVALID_REQUEST');
        }
        if (!isPlainRecord(body.scope)) {
          throw createQuantAiError('scope is required', 400, 'INVALID_REQUEST');
        }
        const rawScope = body.scope;
        const assertedTenant = typeof rawScope.tenantId === 'string' ? rawScope.tenantId.trim() : undefined;
        const assertedUser = typeof rawScope.userId === 'string' ? rawScope.userId.trim() : undefined;
        if (assertedTenant !== undefined && assertedTenant.length > 0 && assertedTenant !== claims.tenantId) {
          throw createQuantAiError('Notebook scope tenant does not match the authenticated session', 403, 'FORBIDDEN');
        }
        if (assertedUser !== undefined && assertedUser.length > 0 && assertedUser !== claims.ownerId) {
          throw createQuantAiError('Notebook scope user does not match the authenticated session', 403, 'FORBIDDEN');
        }
        const workspaceId = typeof rawScope.workspaceId === 'string' ? rawScope.workspaceId.trim() : '';
        if (!workspaceId) {
          throw createQuantAiError('scope.workspaceId is required', 400, 'INVALID_REQUEST');
        }
        const visibility = rawScope.visibility;
        if (visibility !== 'personal' && visibility !== 'org') {
          throw createQuantAiError('scope.visibility must be "personal" or "org"', 400, 'INVALID_REQUEST');
        }
        const orgIdRaw = typeof rawScope.orgId === 'string' ? rawScope.orgId.trim() : undefined;
        const created = knowledge.createNotebook({
          notebookId,
          scope: {
            tenantId: claims.tenantId,
            userId: claims.ownerId,
            workspaceId,
            visibility,
            ...(orgIdRaw !== undefined && orgIdRaw.length > 0 ? { orgId: orgIdRaw } : {}),
          },
          freshnessTtlMs: typeof body.freshnessTtlMs === 'number' ? body.freshnessTtlMs : undefined,
        });
        sendJson(res, 201, { notebookId: created });
        return;
      }

      // ----------------------------------------------------------------------
      // GET /v1/knowledge/notebooks — List accessible notebooks for caller
      // ----------------------------------------------------------------------
      if (method === 'GET' && pathname === '/v1/knowledge/notebooks') {
        const claims = authenticateQuantSession(req, parsedUrl);
        const caller = buildNotebookCaller(claims, req, parsedUrl, {});
        const notebooks = knowledge.listNotebooks(caller);
        sendJson(res, 200, { caller, notebooks, count: notebooks.length });
        return;
      }

      // ----------------------------------------------------------------------
      // GET /v1/knowledge/notebooks/:id — Get one notebook summary
      // ----------------------------------------------------------------------
      const nbGetMatch = /^\/v1\/knowledge\/notebooks\/([^/]+)$/.exec(pathname);
      if (method === 'GET' && nbGetMatch && nbGetMatch[1]) {
        const notebookId = decodeURIComponent(nbGetMatch[1]);
        const claims = authenticateQuantSession(req, parsedUrl);
        const caller = buildNotebookCaller(claims, req, parsedUrl, {});
        const notebook = knowledge.getNotebook(notebookId, caller);
        sendJson(res, 200, { notebook });
        return;
      }

      // GET /v1/knowledge/notebooks/:id/documents
      const nbDocsListMatch = /^\/v1\/knowledge\/notebooks\/([^/]+)\/documents$/.exec(pathname);
      if (method === 'GET' && nbDocsListMatch && nbDocsListMatch[1]) {
        const notebookId = decodeURIComponent(nbDocsListMatch[1]);
        const claims = authenticateQuantSession(req, parsedUrl);
        const caller = buildNotebookCaller(claims, req, parsedUrl, {});
        const documents = knowledge.listDocuments(notebookId, caller);
        sendJson(res, 200, { notebookId, documents, count: documents.length });
        return;
      }

      // POST /v1/knowledge/notebooks/:id/documents
      const nbDocMatch = /^\/v1\/knowledge\/notebooks\/([^/]+)\/documents$/.exec(pathname);
      if (method === 'POST' && nbDocMatch && nbDocMatch[1]) {
        const notebookId = decodeURIComponent(nbDocMatch[1]);
        authenticateQuantSession(req, parsedUrl);
        const body = await readJsonBody(req);
        const claims = authenticateQuantSession(req, parsedUrl, { body });
        const caller = buildNotebookCaller(claims, req, parsedUrl, body);
        if (!isPlainRecord(body.doc)) {
          throw createQuantAiError('doc is required', 400, 'INVALID_REQUEST');
        }
        knowledge.ingestDocument(notebookId, caller, body.doc as unknown as NotebookSourceDoc);
        sendJson(res, 201, { ok: true, notebookId });
        return;
      }

      // POST /v1/knowledge/notebooks/:id/query
      const nbQueryMatch = /^\/v1\/knowledge\/notebooks\/([^/]+)\/query$/.exec(pathname);
      if (method === 'POST' && nbQueryMatch && nbQueryMatch[1]) {
        const notebookId = decodeURIComponent(nbQueryMatch[1]);
        authenticateQuantSession(req, parsedUrl);
        const body = await readJsonBody(req);
        const claims = authenticateQuantSession(req, parsedUrl, { body });
        const caller = buildNotebookCaller(claims, req, parsedUrl, body);
        const term = typeof body.term === 'string' ? body.term : '';
        const answer = knowledge.query(notebookId, caller, term);
        sendJson(res, 200, answer);
        return;
      }

      // ----------------------------------------------------------------------
      // POST /v1/council/deliberate — Model Council (>=2 families, contradictions, budget cap)
      // ----------------------------------------------------------------------
      if (method === 'POST' && pathname === '/v1/council/deliberate') {
        authenticateQuantSession(req, parsedUrl);
        const body = await readJsonBody(req);
        const claims = authenticateQuantSession(req, parsedUrl, { body });
        const question = typeof body.question === 'string' ? body.question.trim() : '';
        if (question.length === 0) {
          throw createQuantAiError('question is required', 400, 'INVALID_REQUEST');
        }
        const budgetUsdRaw = body.budgetUsd ?? body.budget;
        if (typeof budgetUsdRaw !== 'number' || !Number.isFinite(budgetUsdRaw) || budgetUsdRaw <= 0) {
          throw new CouncilError('INVALID_BUDGET', 'budgetUsd must be a positive finite number');
        }
        if (!Array.isArray(body.members) || body.members.length < 2 || body.members.length > 12) {
          throw new CouncilError(
            'INSUFFICIENT_MODEL_FAMILIES',
            'Model Council requires between 2 and 12 members across at least 2 distinct model families',
          );
        }
        const members: Array<CouncilMemberSpec & { readonly model?: string }> = [];
        for (const [index, rawMember] of body.members.entries()) {
          if (!isPlainRecord(rawMember)) {
            throw createQuantAiError(`members[${index}] must be an object`, 400, 'INVALID_REQUEST');
          }
          const modelAlias = typeof rawMember.modelAlias === 'string' ? rawMember.modelAlias.trim() : '';
          const modelFamily = typeof rawMember.modelFamily === 'string' ? rawMember.modelFamily.trim() : '';
          const estimatedCostUsd = rawMember.estimatedCostUsd;
          if (!modelAlias || !modelFamily) {
            throw createQuantAiError(`members[${index}] requires modelAlias and modelFamily`, 400, 'INVALID_REQUEST');
          }
          if (typeof estimatedCostUsd !== 'number' || !Number.isFinite(estimatedCostUsd) || estimatedCostUsd < 0) {
            throw createQuantAiError(`members[${index}].estimatedCostUsd must be a non-negative finite number`, 400, 'INVALID_REQUEST');
          }
          const model = typeof rawMember.model === 'string' && rawMember.model.trim().length > 0
            ? rawMember.model.trim()
            : undefined;
          members.push({
            modelAlias,
            modelFamily,
            estimatedCostUsd,
            ...(model !== undefined ? { model } : {}),
          });
        }
        const result = await runModelCouncil({
          question,
          members,
          budgetUsd: budgetUsdRaw,
          invoke: (member, q) =>
            councilInvoke(member, q, { tenantId: claims.tenantId, ownerId: claims.ownerId }),
        });
        sendJson(res, 200, result);
        return;
      }

      // ----------------------------------------------------------------------
      // /v1/freefall/* — Free Fall FF-01..03 live HTTP + SSE routes
      // ----------------------------------------------------------------------
      if (isFreeFallPath(pathname)) {
        await freefall.handle(req, res, { method, pathname, url: parsedUrl });
        return;
      }

      // POST /v1/operator/sessions
      if (method === 'POST' && pathname === '/v1/operator/sessions') {
        const body = await readJsonBody(req);
        const session = operator.openSession({
          surface: body.surface as OperatorSurface,
          tenantId: String(body.tenantId ?? ''),
          userId: String(body.userId ?? ''),
          ttlMs: typeof body.ttlMs === 'number' ? body.ttlMs : undefined,
          allowedApps: Array.isArray(body.allowedApps) ? (body.allowedApps as string[]) : undefined,
          allowedHosts: Array.isArray(body.allowedHosts) ? (body.allowedHosts as string[]) : undefined,
        });
        sendJson(res, 201, { session });
        return;
      }

      // POST /v1/operator/actions
      if (method === 'POST' && pathname === '/v1/operator/actions') {
        const body = await readJsonBody(req);
        const record = operator.performAction(body as unknown as OperatorActionInput);
        sendJson(res, 200, { action: record });
        return;
      }

      // ----------------------------------------------------------------------
      // /v1/muse/* — Quanti Muse HTTP + SSE surface (delegated domain handler)
      // ----------------------------------------------------------------------
      if (pathname === '/v1/muse' || pathname.startsWith('/v1/muse/')) {
        if (method === 'OPTIONS') {
          res.writeHead(204, museCorsHeaders(req));
          res.end();
          return;
        }
        const handled = await handleMuseRoute(museDeps, req, res, {
          method,
          pathname,
          url: parsedUrl,
          sseConnections: museSseConnections,
        });
        if (handled) return;
      }

      sendJson(res, 404, {
        error: { code: 'NOT_FOUND', message: `Route not found: ${method} ${pathname}` },
      });
    } catch (err) {
      if (err instanceof QuantAiError) {
        sendJson(res, err.statusCode, {
          error: {
            code: err.code,
            message: err.message,
            ...(err.details ? { details: err.details } : {}),
          },
        });
        return;
      }
      if (err instanceof CouncilError) {
        sendJson(res, 400, { error: { code: err.code, message: err.message } });
        return;
      }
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
      if (err instanceof KnowledgeError) {
        const status =
          err.code === 'NOTEBOOK_NOT_FOUND'
            ? 404
            : err.code === 'NOTEBOOK_EXISTS'
              ? 409
              : err.code === 'INVALID_SCOPE'
                ? 400
                : 403;
        sendJson(res, status, { error: { code: err.code, message: err.message } });
        return;
      }
      if (err instanceof RuntimeContractError || err instanceof OperatorError) {
        const status = err.code.includes('NOT_FOUND') ? 404 : err.code.includes('INVALID') ? 400 : 403;
        sendJson(res, status, { error: { code: err.code, message: err.message } });
        return;
      }
      sendJson(res, 500, {
        error: {
          code: 'INTERNAL_ERROR',
          message: err instanceof Error ? err.message : 'Unexpected QuantAI server error',
        },
      });
    }
  });

  return {
    server,
    brain,
    daemon,
    orchestrator,
    muse,
    dataStore,
    listen(port = resolveDefaultPort(), host = '127.0.0.1') {
      return new Promise((resolve, reject) => {
        server.once('error', reject);
        server.listen(port, host, () => {
          server.off('error', reject);
          const addr = server.address() as AddressInfo;
          const resolvedHost = addr.address === '::' ? '127.0.0.1' : addr.address;
          resolve({
            port: addr.port,
            host: resolvedHost,
            url: `http://${resolvedHost}:${addr.port}`,
          });
        });
      });
    },
    close() {
      daemon.stopLoop();
      freefall.close();
      for (const sse of museSseConnections) {
        try {
          sse.end();
        } catch {
          // Already closed by the client.
        }
      }
      museSseConnections.clear();
      for (const sse of freefallSseConnections) {
        try {
          sse.end();
        } catch {
          // Already closed by the client.
        }
      }
      freefallSseConnections.clear();
      return new Promise((resolve, reject) => {
        if (!server.listening) {
          dataStore.close();
          resolve();
          return;
        }
        server.close((err) => {
          dataStore.close();
          if (err) reject(err);
          else resolve();
        });
        server.closeAllConnections?.();
      });
    },
  };
}

function resolveDefaultPort(): number {
  const raw = process.env.QUANT_AI_PORT?.trim() || process.env.PORT?.trim() || '';
  if (raw.length === 0) return 9130;
  const parsed = Number(raw);
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : 9130;
}

const isDirectMain =
  process.argv[1] !== undefined &&
  path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));

if (isDirectMain) {
  const app = createQuantAiServer();
  app
    .listen()
    .then(({ url }) => {
      console.log(`[quant-ai] Quanty Personal AI OS listening on ${url}`);
      const shutdown = (): void => {
        app
          .close()
          .catch(() => undefined)
          .finally(() => {
            process.exit(0);
          });
      };
      process.once('SIGTERM', shutdown);
      process.once('SIGINT', shutdown);
    })
    .catch((err) => {
      console.error('[quant-ai] failed to start:', err);
      try {
        app.dataStore.close();
      } catch {
        // Already closed.
      }
      process.exitCode = 1;
    });
}
