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
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createQuantAiError, QuantAiError } from './errors.js';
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
import { resolveSafePath } from './tools/safety/index.js';
import { compactSession, RuntimeContractError, type SessionMessage } from './runtime/contracts.js';
import { KnowledgeError, KnowledgeNotebookService, type NotebookCaller, type NotebookScope, type NotebookSourceDoc } from './knowledge/notebook-service.js';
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

export function createQuantAiServer(options: QuantAiServerOptions = {}): QuantAiServerInstance {
  const now = options.now ?? (() => new Date());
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
  const knowledge = new KnowledgeNotebookService({ now: () => now().getTime() });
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
        const body = await readJsonBody(req);
        const notebookId = typeof body.notebookId === 'string' ? body.notebookId : '';
        const scope = body.scope as NotebookScope;
        if (!notebookId || !scope) {
          throw createQuantAiError('notebookId and scope are required', 400, 'INVALID_REQUEST');
        }
        const created = knowledge.createNotebook({
          notebookId,
          scope,
          freshnessTtlMs: typeof body.freshnessTtlMs === 'number' ? body.freshnessTtlMs : undefined,
        });
        sendJson(res, 201, { notebookId: created });
        return;
      }

      // POST /v1/knowledge/notebooks/:id/documents
      const nbDocMatch = /^\/v1\/knowledge\/notebooks\/([^/]+)\/documents$/.exec(pathname);
      if (method === 'POST' && nbDocMatch && nbDocMatch[1]) {
        const notebookId = decodeURIComponent(nbDocMatch[1]);
        const body = await readJsonBody(req);
        knowledge.ingestDocument(notebookId, body.caller as NotebookCaller, body.doc as NotebookSourceDoc);
        sendJson(res, 201, { ok: true, notebookId });
        return;
      }

      // POST /v1/knowledge/notebooks/:id/query
      const nbQueryMatch = /^\/v1\/knowledge\/notebooks\/([^/]+)\/query$/.exec(pathname);
      if (method === 'POST' && nbQueryMatch && nbQueryMatch[1]) {
        const notebookId = decodeURIComponent(nbQueryMatch[1]);
        const body = await readJsonBody(req);
        const term = typeof body.term === 'string' ? body.term : '';
        const answer = knowledge.query(notebookId, body.caller as NotebookCaller, term);
        sendJson(res, 200, answer);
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
      if (err instanceof RuntimeContractError || err instanceof KnowledgeError || err instanceof OperatorError) {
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
    listen(port = Number(process.env.PORT ?? 4240), host = '127.0.0.1') {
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
      for (const sse of museSseConnections) {
        try {
          sse.end();
        } catch {
          // Already closed by the client.
        }
      }
      museSseConnections.clear();
      return new Promise((resolve, reject) => {
        if (!server.listening) {
          resolve();
          return;
        }
        server.close((err) => (err ? reject(err) : resolve()));
        server.closeAllConnections?.();
      });
    },
  };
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
    })
    .catch((err) => {
      console.error('[quant-ai] failed to start:', err);
      process.exitCode = 1;
    });
}
