// ============================================================================
// QuantAI — Universal Cross-App MCP Orchestrator, Fail-Closed Consent Gate,
//           & QuantRouter Reasoning Bridge
// ============================================================================
//
// Zero runtime dependencies — uses Node 24 built-in `fetch` and `node:crypto`.
//
// CAPABILITIES:
//   1. Connects to ANY Quant app over live HTTP `GET <baseUrl>/mcp` to
//      dynamically discover typed tools (`registerServer`, `discoverTools`),
//      seamlessly normalizing `{ tools: [...] }`, `{ result: { tools: [...] } }`,
//      and bare array catalog shapes.
//   2. Executes `read` and non-gated `write` tools directly via live HTTP
//      `POST <baseUrl>/mcp/invoke`.
//   3. Fail-Closed Consent Gate: `destructive` tools (and any tool with
//      `approvalRequired: true`) NEVER execute directly — they emit an
//      HMAC-SHA256 signed, time-limited `ApprovalCard` (`PENDING_APPROVAL`),
//      trigger an immediate `URGENT_APPROVAL` push via `OpenClawDaemon`, and
//      execute remote HTTP `POST <baseUrl>/mcp/invoke` (passing
//      `approvalGrantId`) ONLY after explicit owner `approve(approvalId, ownerId)`.
//      Cross-owner approval/rejection is strictly blocked (403 FORBIDDEN).
//   4. Optional `QuantRouter` Client Bridge (`reasonWithRouter`) invoking live
//      `POST <routerUrl>/v1/chat/completions` with `x-quant-owner-id` so Quanty
//      automatically inherits BYO subscription pools + Quant Credits fallback.

import { createHmac, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import { createQuantAiError } from './errors.js';
import type { HermesMemoryAndSkills } from './hermes-brain.js';
import type { OpenClawDaemon } from './openclaw-daemon.js';

export type McpToolCategory = 'read' | 'write' | 'destructive';

export type FetchLike = (
  input: string | URL,
  init?: RequestInit,
) => Promise<Response>;

export interface DiscoveredMcpTool {
  readonly name: string;
  readonly serverId: string;
  readonly serverBaseUrl: string;
  readonly serviceName: string;
  readonly description: string;
  readonly category: McpToolCategory;
  readonly approvalRequired: boolean;
  readonly inputSchema: Readonly<Record<string, unknown>>;
  readonly requiredScopes?: readonly string[];
  readonly estimatedCredits?: number;
}

export interface RegisteredMcpServer {
  readonly serverId: string;
  readonly name: string;
  readonly serviceName: string;
  readonly baseUrl: string;
  readonly protocolVersion?: string;
  readonly toolCount: number;
  readonly registeredAt: string;
  readonly lastDiscoveredAt?: string;
}

export interface RegisterServerInput {
  readonly serverId?: string;
  readonly name?: string;
  readonly baseUrl: string;
  readonly headers?: Record<string, string>;
  readonly autoDiscover?: boolean;
}

export interface RegisterServerResult {
  readonly server: RegisteredMcpServer;
  readonly tools: readonly DiscoveredMcpTool[];
}

export type ApprovalStatus = 'PENDING_APPROVAL' | 'APPROVED' | 'REJECTED' | 'EXPIRED';

export interface ApprovalCard {
  readonly approvalId: string;
  readonly ownerId: string;
  readonly serverId: string;
  readonly serverBaseUrl: string;
  readonly serviceName: string;
  readonly toolName: string;
  readonly category: McpToolCategory;
  readonly approvalRequired: boolean;
  readonly arguments: Readonly<Record<string, unknown>>;
  readonly summary: string;
  readonly reason?: string;
  readonly status: ApprovalStatus;
  readonly createdAt: string;
  readonly expiresAt: string;
  readonly signature: string;
  readonly decidedAt?: string;
  readonly decidedBy?: string;
  readonly rejectionReason?: string;
  readonly approvalGrantId?: string;
  readonly executionResult?: unknown;
}

export interface ExecuteToolInput {
  readonly ownerId: string;
  readonly toolName: string;
  readonly arguments?: Record<string, unknown>;
  readonly serverId?: string;
  readonly subagentId?: string;
  readonly reason?: string;
}

export type ExecuteToolResult =
  | {
      readonly status: 'EXECUTED';
      readonly toolName: string;
      readonly serverId: string;
      readonly serviceName: string;
      readonly category: McpToolCategory;
      readonly remoteStatus: number;
      readonly result: unknown;
      readonly executedAt: string;
    }
  | {
      readonly status: 'PENDING_APPROVAL';
      readonly approvalCard: ApprovalCard;
    };

export interface ApproveToolResult {
  readonly status: 'EXECUTED';
  readonly approvalCard: ApprovalCard;
  readonly approvalGrantId: string;
  readonly remoteStatus: number;
  readonly result: unknown;
  readonly executedAt: string;
}

export interface RouterChatMessage {
  readonly role: 'system' | 'user' | 'assistant' | 'tool';
  readonly content: string;
}

export interface ReasonWithRouterInput {
  readonly ownerId: string;
  readonly messages: readonly RouterChatMessage[];
  readonly model?: string;
  readonly routerUrl?: string;
  readonly temperature?: number;
  readonly maxTokens?: number;
  readonly allowQuantFallback?: boolean;
  readonly requestId?: string;
  readonly includeMemoryContext?: boolean;
  readonly includeSkillContext?: boolean;
}

export interface QuantRouterRoutingMetadata {
  readonly provider?: string;
  readonly accountId?: string;
  readonly billingMode?: string;
  readonly failoverAttempts?: number;
  readonly reservationId?: string;
}

export interface ReasonWithRouterResult {
  readonly model: string;
  readonly content: string;
  readonly completion: Record<string, unknown>;
  readonly routing: QuantRouterRoutingMetadata;
}

export interface QuantyMcpOrchestratorOptions {
  /** Connected OpenClaw daemon for URGENT_APPROVAL pushes & routine audit logs */
  readonly daemon?: OpenClawDaemon;
  /** Optional Hermes brain for memory/skill context enrichment in reasonWithRouter */
  readonly brain?: HermesMemoryAndSkills;
  /** Optional default QuantRouter base URL (e.g. http://127.0.0.1:4003) */
  readonly routerUrl?: string;
  /** Pluggable fetch implementation (defaults to Node 24 global `fetch`) */
  readonly fetchImpl?: FetchLike;
  /** Clock provider for deterministic testing */
  readonly now?: () => Date;
  /** ApprovalCard validity window in ms (default: 5 minutes) */
  readonly approvalTtlMs?: number;
  /** HMAC signing key for ApprovalCards (defaults to cryptographically random 32-byte key) */
  readonly signingSecret?: string | Buffer;
}

interface InternalServerRecord {
  serverId: string;
  name: string;
  serviceName: string;
  baseUrl: string;
  headers: Record<string, string>;
  protocolVersion?: string;
  registeredAt: string;
  lastDiscoveredAt?: string;
  tools: Map<string, DiscoveredMcpTool>;
}

interface MutableApprovalCard {
  approvalId: string;
  ownerId: string;
  serverId: string;
  serverBaseUrl: string;
  serviceName: string;
  toolName: string;
  category: McpToolCategory;
  approvalRequired: boolean;
  arguments: Record<string, unknown>;
  summary: string;
  reason?: string;
  status: ApprovalStatus;
  createdAt: string;
  expiresAt: string;
  signature: string;
  decidedAt?: string;
  decidedBy?: string;
  rejectionReason?: string;
  approvalGrantId?: string;
  executionResult?: unknown;
}

function assertNonEmpty(value: string | undefined, fieldName: string): string {
  const trimmed = typeof value === 'string' ? value.trim() : '';
  if (trimmed.length === 0) {
    throw createQuantAiError(`${fieldName} must be a non-empty string`, 400, 'INVALID_REQUEST');
  }
  return trimmed;
}

function normalizeBaseUrl(rawUrl: string): string {
  const trimmed = assertNonEmpty(rawUrl, 'baseUrl');
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw createQuantAiError(`Invalid server baseUrl "${trimmed}"`, 400, 'INVALID_REQUEST');
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw createQuantAiError(
      `Unsupported URL protocol "${parsed.protocol}"; expected http: or https:`,
      400,
      'INVALID_REQUEST',
    );
  }
  return trimmed.replace(/\/+$/, '');
}

function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== 'object') {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map((item) => canonicalJson(item)).join(',')}]`;
  }
  const obj = value as Record<string, unknown>;
  const keys = Object.keys(obj).sort();
  return `{${keys.map((k) => `${JSON.stringify(k)}:${canonicalJson(obj[k])}`).join(',')}}`;
}

function normalizeCategory(raw: Record<string, unknown>): McpToolCategory {
  const candidate = raw.category ?? raw.riskLevel ?? raw.kind;
  if (candidate === 'read' || candidate === 'write' || candidate === 'destructive') {
    return candidate;
  }
  // Fail-closed: unknown or missing risk categorization is treated as destructive!
  return 'destructive';
}

function normalizeApprovalRequired(raw: Record<string, unknown>, category: McpToolCategory): boolean {
  if (category === 'destructive') return true;
  if (
    raw.approvalRequired === true ||
    raw.requiresApprovalCard === true ||
    raw.requiresApproval === true
  ) {
    return true;
  }
  return false;
}

function extractRawCatalog(payload: unknown): {
  serviceName?: string;
  protocolVersion?: string;
  rawTools: unknown[];
} {
  if (Array.isArray(payload)) {
    return { rawTools: payload };
  }
  if (typeof payload !== 'object' || payload === null) {
    throw createQuantAiError(
      'Remote /mcp endpoint returned non-object/non-array JSON payload',
      502,
      'UPSTREAM_ERROR',
    );
  }

  const obj = payload as Record<string, unknown>;
  const serviceName =
    typeof obj.service === 'string'
      ? obj.service
      : typeof obj.name === 'string'
        ? obj.name
        : typeof obj.app === 'string'
          ? obj.app
          : undefined;
  const protocolVersion =
    typeof obj.protocolVersion === 'string' ? obj.protocolVersion : undefined;

  if (Array.isArray(obj.tools)) {
    return { serviceName, protocolVersion, rawTools: obj.tools };
  }

  if (
    typeof obj.result === 'object' &&
    obj.result !== null &&
    Array.isArray((obj.result as Record<string, unknown>).tools)
  ) {
    const resultObj = obj.result as Record<string, unknown>;
    return {
      serviceName:
        serviceName ?? (typeof resultObj.service === 'string' ? resultObj.service : undefined),
      protocolVersion:
        protocolVersion ??
        (typeof resultObj.protocolVersion === 'string' ? resultObj.protocolVersion : undefined),
      rawTools: resultObj.tools as unknown[],
    };
  }

  throw createQuantAiError(
    'Remote /mcp payload does not contain a recognized `tools` array',
    502,
    'UPSTREAM_ERROR',
  );
}

function freezeServer(rec: InternalServerRecord): RegisteredMcpServer {
  return Object.freeze({
    serverId: rec.serverId,
    name: rec.name,
    serviceName: rec.serviceName,
    baseUrl: rec.baseUrl,
    ...(rec.protocolVersion !== undefined ? { protocolVersion: rec.protocolVersion } : {}),
    toolCount: rec.tools.size,
    registeredAt: rec.registeredAt,
    ...(rec.lastDiscoveredAt !== undefined ? { lastDiscoveredAt: rec.lastDiscoveredAt } : {}),
  });
}

function freezeApprovalCard(card: MutableApprovalCard): ApprovalCard {
  return Object.freeze({
    approvalId: card.approvalId,
    ownerId: card.ownerId,
    serverId: card.serverId,
    serverBaseUrl: card.serverBaseUrl,
    serviceName: card.serviceName,
    toolName: card.toolName,
    category: card.category,
    approvalRequired: card.approvalRequired,
    arguments: Object.freeze({ ...card.arguments }),
    summary: card.summary,
    ...(card.reason !== undefined ? { reason: card.reason } : {}),
    status: card.status,
    createdAt: card.createdAt,
    expiresAt: card.expiresAt,
    signature: card.signature,
    ...(card.decidedAt !== undefined ? { decidedAt: card.decidedAt } : {}),
    ...(card.decidedBy !== undefined ? { decidedBy: card.decidedBy } : {}),
    ...(card.rejectionReason !== undefined ? { rejectionReason: card.rejectionReason } : {}),
    ...(card.approvalGrantId !== undefined ? { approvalGrantId: card.approvalGrantId } : {}),
    ...(card.executionResult !== undefined ? { executionResult: card.executionResult } : {}),
  });
}

/**
 * QuantyMcpOrchestrator — Universal Cross-App MCP Client, Fail-Closed Consent
 * Gate, and QuantRouter Reasoning Bridge.
 */
export class QuantyMcpOrchestrator {
  private readonly daemon?: OpenClawDaemon;
  private readonly brain?: HermesMemoryAndSkills;
  private readonly defaultRouterUrl?: string;
  private readonly fetchImpl: FetchLike;
  private readonly now: () => Date;
  private readonly approvalTtlMs: number;
  private readonly signingKey: Buffer;

  private readonly servers = new Map<string, InternalServerRecord>();
  private readonly approvals = new Map<string, MutableApprovalCard>();

  constructor(options: QuantyMcpOrchestratorOptions = {}) {
    this.daemon = options.daemon;
    this.brain = options.brain;
    this.defaultRouterUrl = options.routerUrl
      ? normalizeBaseUrl(options.routerUrl)
      : process.env.QUANT_ROUTER_URL
        ? normalizeBaseUrl(process.env.QUANT_ROUTER_URL)
        : undefined;
    this.fetchImpl = options.fetchImpl ?? ((input, init) => globalThis.fetch(input, init));
    this.now = options.now ?? (() => new Date());
    this.approvalTtlMs = options.approvalTtlMs ?? 5 * 60 * 1000;
    this.signingKey =
      options.signingSecret !== undefined
        ? Buffer.isBuffer(options.signingSecret)
          ? options.signingSecret
          : Buffer.from(options.signingSecret, 'utf8')
        : randomBytes(32);
  }

  // ==========================================================================
  // 1. Live HTTP MCP Server Registration & Dynamic Tool Discovery
  // ==========================================================================

  public async registerServer(input: RegisterServerInput): Promise<RegisterServerResult> {
    const baseUrl = normalizeBaseUrl(input.baseUrl);
    const parsed = new URL(baseUrl);
    const defaultId = `srv_${parsed.hostname.replace(/[^a-z0-9]/gi, '_')}_${parsed.port || (parsed.protocol === 'https:' ? '443' : '80')}`;
    const serverId = input.serverId?.trim() || defaultId;
    const name = input.name?.trim() || serverId;

    const record: InternalServerRecord = {
      serverId,
      name,
      serviceName: name,
      baseUrl,
      headers: input.headers ? { ...input.headers } : {},
      registeredAt: this.now().toISOString(),
      tools: new Map<string, DiscoveredMcpTool>(),
    };

    this.servers.set(serverId, record);

    const autoDiscover = input.autoDiscover ?? true;
    const tools = autoDiscover ? await this.discoverTools(serverId) : [];

    return {
      server: freezeServer(record),
      tools,
    };
  }

  public async discoverTools(serverId?: string): Promise<DiscoveredMcpTool[]> {
    const targets: InternalServerRecord[] = [];
    if (serverId !== undefined) {
      const server = this.servers.get(serverId);
      if (!server) {
        throw createQuantAiError(`MCP server "${serverId}" is not registered`, 404, 'NOT_FOUND');
      }
      targets.push(server);
    } else {
      targets.push(...this.servers.values());
    }

    const discoveredAll: DiscoveredMcpTool[] = [];

    for (const server of targets) {
      const mcpUrl = `${server.baseUrl}/mcp`;
      let response: Response;
      try {
        response = await this.fetchImpl(mcpUrl, {
          method: 'GET',
          headers: {
            accept: 'application/json',
            ...server.headers,
          },
        });
      } catch (err) {
        throw createQuantAiError(
          `Failed to connect to MCP server "${server.serverId}" at ${mcpUrl}: ${
            err instanceof Error ? err.message : 'network error'
          }`,
          502,
          'UPSTREAM_ERROR',
          { serverId: server.serverId, url: mcpUrl },
        );
      }

      if (!response.ok) {
        throw createQuantAiError(
          `MCP discovery GET ${mcpUrl} returned HTTP ${response.status}`,
          502,
          'UPSTREAM_ERROR',
          { serverId: server.serverId, status: response.status, url: mcpUrl },
        );
      }

      let payload: unknown;
      try {
        payload = await response.json();
      } catch {
        throw createQuantAiError(
          `MCP discovery GET ${mcpUrl} returned invalid JSON`,
          502,
          'UPSTREAM_ERROR',
          { serverId: server.serverId, url: mcpUrl },
        );
      }

      const catalog = extractRawCatalog(payload);
      if (catalog.serviceName) {
        server.serviceName = catalog.serviceName;
      }
      if (catalog.protocolVersion) {
        server.protocolVersion = catalog.protocolVersion;
      }

      const nextTools = new Map<string, DiscoveredMcpTool>();
      for (const entry of catalog.rawTools) {
        if (typeof entry !== 'object' || entry === null || Array.isArray(entry)) continue;
        const raw = entry as Record<string, unknown>;
        const toolName = typeof raw.name === 'string' ? raw.name.trim() : '';
        if (toolName.length === 0) continue;

        const category = normalizeCategory(raw);
        const approvalRequired = normalizeApprovalRequired(raw, category);
        const inputSchema =
          typeof raw.inputSchema === 'object' &&
          raw.inputSchema !== null &&
          !Array.isArray(raw.inputSchema)
            ? (raw.inputSchema as Record<string, unknown>)
            : { type: 'object', properties: {} };

        const requiredScopes = Array.isArray(raw.requiredScopes)
          ? raw.requiredScopes.filter((s): s is string => typeof s === 'string')
          : undefined;

        const estimatedCredits =
          typeof raw.estimatedCredits === 'number' && Number.isFinite(raw.estimatedCredits)
            ? raw.estimatedCredits
            : undefined;

        const tool: DiscoveredMcpTool = Object.freeze({
          name: toolName,
          serverId: server.serverId,
          serverBaseUrl: server.baseUrl,
          serviceName: server.serviceName,
          description:
            typeof raw.description === 'string' && raw.description.trim().length > 0
              ? raw.description.trim()
              : `${server.serviceName} tool ${toolName}`,
          category,
          approvalRequired,
          inputSchema: Object.freeze({ ...inputSchema }),
          ...(requiredScopes !== undefined ? { requiredScopes: Object.freeze(requiredScopes) } : {}),
          ...(estimatedCredits !== undefined ? { estimatedCredits } : {}),
        });

        nextTools.set(toolName, tool);
        discoveredAll.push(tool);
      }

      server.tools = nextTools;
      server.lastDiscoveredAt = this.now().toISOString();
    }

    return discoveredAll;
  }

  public listServers(): RegisteredMcpServer[] {
    return Array.from(this.servers.values()).map(freezeServer);
  }

  public listTools(filter: { serverId?: string; category?: McpToolCategory } = {}): DiscoveredMcpTool[] {
    const out: DiscoveredMcpTool[] = [];
    for (const server of this.servers.values()) {
      if (filter.serverId && server.serverId !== filter.serverId) continue;
      for (const tool of server.tools.values()) {
        if (filter.category && tool.category !== filter.category) continue;
        out.push(tool);
      }
    }
    return out;
  }

  public getTool(toolName: string, serverId?: string): DiscoveredMcpTool | undefined {
    if (serverId !== undefined) {
      return this.servers.get(serverId)?.tools.get(toolName);
    }
    for (const server of this.servers.values()) {
      const found = server.tools.get(toolName);
      if (found) return found;
    }
    return undefined;
  }

  // ==========================================================================
  // 2. Tool Execution + Fail-Closed Destructive Consent Gate
  // ==========================================================================

  public async executeTool(input: ExecuteToolInput): Promise<ExecuteToolResult> {
    const ownerId = assertNonEmpty(input.ownerId, 'ownerId');
    const toolName = assertNonEmpty(input.toolName, 'toolName');
    const args = input.arguments ? { ...input.arguments } : {};

    // Enforce subagent tool allowlist ceiling if invoked on behalf of a subagent
    if (input.subagentId !== undefined) {
      if (!this.daemon) {
        throw createQuantAiError(
          'Subagent verification unavailable (daemon not configured)',
          403,
          'FORBIDDEN',
        );
      }
      this.daemon.assertSubagentToolAllowed(ownerId, input.subagentId, toolName);
    }

    const tool = this.getTool(toolName, input.serverId);
    if (!tool) {
      throw createQuantAiError(
        `MCP tool "${toolName}" is not discovered on any connected Quant server`,
        404,
        'NOT_FOUND',
        { toolName, ...(input.serverId ? { serverId: input.serverId } : {}) },
      );
    }

    const server = this.servers.get(tool.serverId);
    if (!server) {
      throw createQuantAiError(`MCP server "${tool.serverId}" is not registered`, 404, 'NOT_FOUND');
    }

    // Fail-Closed Consent Gate: NEVER directly invoke destructive or approval-gated tools!
    const requiresConsent = tool.category === 'destructive' || tool.approvalRequired === true;
    if (requiresConsent) {
      const nowMs = this.now().getTime();
      const approvalId = `appr_${randomUUID()}`;
      const createdAt = new Date(nowMs).toISOString();
      const expiresAt = new Date(nowMs + this.approvalTtlMs).toISOString();
      const summary = `[${tool.category.toUpperCase()}] ${tool.serviceName}.${tool.name}: ${tool.description}`;

      const signature = this.signApprovalPayload({
        approvalId,
        ownerId,
        serverId: tool.serverId,
        toolName: tool.name,
        arguments: args,
        expiresAt,
      });

      const card: MutableApprovalCard = {
        approvalId,
        ownerId,
        serverId: tool.serverId,
        serverBaseUrl: tool.serverBaseUrl,
        serviceName: tool.serviceName,
        toolName: tool.name,
        category: tool.category,
        approvalRequired: true,
        arguments: args,
        summary,
        ...(input.reason !== undefined && input.reason.trim().length > 0
          ? { reason: input.reason.trim() }
          : {}),
        status: 'PENDING_APPROVAL',
        createdAt,
        expiresAt,
        signature,
      };

      this.approvals.set(approvalId, card);

      // Fire immediate URGENT_APPROVAL push alert so the user can approve/reject
      this.daemon?.emitEvent({
        ownerId,
        tier: 'URGENT_APPROVAL',
        source: `mcp:${tool.serviceName}`,
        title: `Approval Required: ${tool.name}`,
        summary,
        approvalId,
        metadata: {
          serverId: tool.serverId,
          toolName: tool.name,
          category: tool.category,
          expiresAt,
        },
      });

      return {
        status: 'PENDING_APPROVAL',
        approvalCard: freezeApprovalCard(card),
      };
    }

    // Safe `read` or non-gated `write` -> execute directly over live HTTP
    const invocation = await this.invokeRemoteMcp(server, {
      toolName: tool.name,
      ownerId,
      arguments: args,
    });

    this.daemon?.emitEvent({
      ownerId,
      tier: 'ROUTINE',
      source: `mcp:${tool.serviceName}`,
      title: `Executed ${tool.name}`,
      summary: `Completed ${tool.category} MCP tool "${tool.name}" on ${tool.serviceName}.`,
      metadata: { serverId: tool.serverId, toolName: tool.name, category: tool.category },
    });

    return {
      status: 'EXECUTED',
      toolName: tool.name,
      serverId: tool.serverId,
      serviceName: tool.serviceName,
      category: tool.category,
      remoteStatus: invocation.status,
      result: invocation.result,
      executedAt: invocation.executedAt,
    };
  }

  public async approve(approvalId: string, ownerId: string): Promise<ApproveToolResult> {
    const validatedId = assertNonEmpty(approvalId, 'approvalId');
    const validatedOwner = assertNonEmpty(ownerId, 'ownerId');

    const card = this.approvals.get(validatedId);
    if (!card) {
      throw createQuantAiError(`ApprovalCard "${validatedId}" not found`, 404, 'NOT_FOUND');
    }

    // Strict owner isolation (fail-closed — another tenant can NEVER approve!)
    if (card.ownerId !== validatedOwner) {
      throw createQuantAiError(
        'Forbidden: cannot approve an ApprovalCard owned by another user',
        403,
        'FORBIDDEN',
        { approvalId: validatedId },
      );
    }

    // Cryptographic integrity check
    if (!this.verifyApprovalSignature(card)) {
      throw createQuantAiError(
        'ApprovalCard signature verification failed (tamper detected)',
        403,
        'FORBIDDEN',
        { approvalId: validatedId },
      );
    }

    if (card.status === 'EXPIRED') {
      throw createQuantAiError(
        `ApprovalCard "${validatedId}" has expired`,
        410,
        'APPROVAL_EXPIRED',
      );
    }

    if (card.status !== 'PENDING_APPROVAL') {
      throw createQuantAiError(
        `ApprovalCard "${validatedId}" was already ${card.status.toLowerCase()}`,
        409,
        'APPROVAL_ALREADY_DECIDED',
        { status: card.status },
      );
    }

    const nowMs = this.now().getTime();
    if (nowMs >= Date.parse(card.expiresAt)) {
      card.status = 'EXPIRED';
      throw createQuantAiError(
        `ApprovalCard "${validatedId}" expired at ${card.expiresAt}`,
        410,
        'APPROVAL_EXPIRED',
        { expiresAt: card.expiresAt },
      );
    }

    const server = this.servers.get(card.serverId);
    if (!server) {
      throw createQuantAiError(
        `MCP server "${card.serverId}" is no longer registered`,
        404,
        'NOT_FOUND',
      );
    }

    const approvalGrantId = `grant_${randomUUID()}`;
    const approvedAt = new Date(nowMs).toISOString();
    const grantSignature = createHmac('sha256', this.signingKey)
      .update(
        `grant|${approvalGrantId}|${card.approvalId}|${card.ownerId}|${card.toolName}|${approvedAt}`,
      )
      .digest('hex');

    const invocation = await this.invokeRemoteMcp(server, {
      toolName: card.toolName,
      ownerId: card.ownerId,
      arguments: card.arguments,
      approvalGrantId,
      approvalId: card.approvalId,
      approvalGrant: {
        approvalGrantId,
        approvalId: card.approvalId,
        toolName: card.toolName,
        approvedBy: validatedOwner,
        approvedAt,
        expiresAt: card.expiresAt,
        signature: grantSignature,
      },
    });

    card.status = 'APPROVED';
    card.decidedAt = approvedAt;
    card.decidedBy = validatedOwner;
    card.approvalGrantId = approvalGrantId;
    card.executionResult = invocation.result;

    this.daemon?.emitEvent({
      ownerId: card.ownerId,
      tier: 'ROUTINE',
      source: `mcp:${card.serviceName}`,
      title: `Approved & executed ${card.toolName}`,
      summary: `Executed gated tool "${card.toolName}" with grant ${approvalGrantId}.`,
      approvalId: card.approvalId,
      metadata: { approvalGrantId, toolName: card.toolName, serverId: card.serverId },
    });

    return {
      status: 'EXECUTED',
      approvalCard: freezeApprovalCard(card),
      approvalGrantId,
      remoteStatus: invocation.status,
      result: invocation.result,
      executedAt: invocation.executedAt,
    };
  }

  public reject(approvalId: string, ownerId: string, reason?: string): ApprovalCard {
    const validatedId = assertNonEmpty(approvalId, 'approvalId');
    const validatedOwner = assertNonEmpty(ownerId, 'ownerId');

    const card = this.approvals.get(validatedId);
    if (!card) {
      throw createQuantAiError(`ApprovalCard "${validatedId}" not found`, 404, 'NOT_FOUND');
    }

    // Strict owner isolation
    if (card.ownerId !== validatedOwner) {
      throw createQuantAiError(
        'Forbidden: cannot reject an ApprovalCard owned by another user',
        403,
        'FORBIDDEN',
        { approvalId: validatedId },
      );
    }

    if (card.status === 'EXPIRED') {
      throw createQuantAiError(
        `ApprovalCard "${validatedId}" has expired`,
        410,
        'APPROVAL_EXPIRED',
      );
    }

    if (card.status !== 'PENDING_APPROVAL') {
      throw createQuantAiError(
        `ApprovalCard "${validatedId}" was already ${card.status.toLowerCase()}`,
        409,
        'APPROVAL_ALREADY_DECIDED',
        { status: card.status },
      );
    }

    const nowMs = this.now().getTime();
    if (nowMs >= Date.parse(card.expiresAt)) {
      card.status = 'EXPIRED';
      throw createQuantAiError(
        `ApprovalCard "${validatedId}" expired at ${card.expiresAt}`,
        410,
        'APPROVAL_EXPIRED',
      );
    }

    card.status = 'REJECTED';
    card.decidedAt = new Date(nowMs).toISOString();
    card.decidedBy = validatedOwner;
    if (reason !== undefined && reason.trim().length > 0) {
      card.rejectionReason = reason.trim();
    }

    this.daemon?.emitEvent({
      ownerId: card.ownerId,
      tier: 'ROUTINE',
      source: `mcp:${card.serviceName}`,
      title: `Rejected ${card.toolName}`,
      summary: card.rejectionReason
        ? `User rejected "${card.toolName}": ${card.rejectionReason}`
        : `User rejected "${card.toolName}".`,
      approvalId: card.approvalId,
    });

    return freezeApprovalCard(card);
  }

  public getApproval(approvalId: string, ownerId: string): ApprovalCard | undefined {
    const validatedOwner = assertNonEmpty(ownerId, 'ownerId');
    const card = this.approvals.get(approvalId);
    if (!card || card.ownerId !== validatedOwner) return undefined;
    return freezeApprovalCard(card);
  }

  public listApprovals(ownerId: string, status?: ApprovalStatus): ApprovalCard[] {
    const validatedOwner = assertNonEmpty(ownerId, 'ownerId');
    const out: ApprovalCard[] = [];
    for (const card of this.approvals.values()) {
      if (card.ownerId !== validatedOwner) continue;
      if (status && card.status !== status) continue;
      out.push(freezeApprovalCard(card));
    }
    return out.sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt));
  }

  public getPendingApprovalCount(): number {
    let count = 0;
    for (const card of this.approvals.values()) {
      if (card.status === 'PENDING_APPROVAL') count += 1;
    }
    return count;
  }

  public verifyApprovalSignature(card: Pick<
    ApprovalCard,
    'approvalId' | 'ownerId' | 'serverId' | 'toolName' | 'arguments' | 'expiresAt' | 'signature'
  >): boolean {
    const expectedHex = this.signApprovalPayload({
      approvalId: card.approvalId,
      ownerId: card.ownerId,
      serverId: card.serverId,
      toolName: card.toolName,
      arguments: card.arguments,
      expiresAt: card.expiresAt,
    });
    const a = Buffer.from(expectedHex, 'hex');
    const b = Buffer.from(card.signature, 'hex');
    if (a.length !== b.length) return false;
    return timingSafeEqual(a, b);
  }

  private signApprovalPayload(payload: {
    approvalId: string;
    ownerId: string;
    serverId: string;
    toolName: string;
    arguments: Readonly<Record<string, unknown>>;
    expiresAt: string;
  }): string {
    const serialized = [
      'quant-ai-approval-v1',
      payload.approvalId,
      payload.ownerId,
      payload.serverId,
      payload.toolName,
      canonicalJson(payload.arguments),
      payload.expiresAt,
    ].join('|');

    return createHmac('sha256', this.signingKey).update(serialized).digest('hex');
  }

  private async invokeRemoteMcp(
    server: InternalServerRecord,
    payload: {
      toolName: string;
      ownerId: string;
      arguments: Record<string, unknown>;
      approvalGrantId?: string;
      approvalId?: string;
      approvalGrant?: Record<string, unknown>;
    },
  ): Promise<{ status: number; result: unknown; executedAt: string }> {
    const invokeUrl = `${server.baseUrl}/mcp/invoke`;
    const body = {
      toolName: payload.toolName,
      name: payload.toolName,
      ownerId: payload.ownerId,
      arguments: payload.arguments,
      ...(payload.approvalGrantId !== undefined
        ? { approvalGrantId: payload.approvalGrantId }
        : {}),
      ...(payload.approvalId !== undefined ? { approvalId: payload.approvalId } : {}),
      ...(payload.approvalGrant !== undefined ? { approvalGrant: payload.approvalGrant } : {}),
    };

    const headers: Record<string, string> = {
      'content-type': 'application/json',
      accept: 'application/json',
      'x-quant-owner-id': payload.ownerId,
      ...server.headers,
    };

    if (payload.approvalGrantId) {
      headers['x-quant-approval-grant-id'] = payload.approvalGrantId;
    }
    if (payload.approvalId) {
      headers['x-quant-approval-id'] = payload.approvalId;
    }

    let response: Response;
    try {
      response = await this.fetchImpl(invokeUrl, {
        method: 'POST',
        headers,
        body: JSON.stringify(body),
      });
    } catch (err) {
      throw createQuantAiError(
        `Failed to invoke MCP tool "${payload.toolName}" at ${invokeUrl}: ${
          err instanceof Error ? err.message : 'network error'
        }`,
        502,
        'UPSTREAM_ERROR',
        { serverId: server.serverId, toolName: payload.toolName, url: invokeUrl },
      );
    }

    const rawText = await response.text();
    let parsedBody: unknown = rawText;
    if (rawText.length > 0) {
      try {
        parsedBody = JSON.parse(rawText);
      } catch {
        parsedBody = rawText;
      }
    } else {
      parsedBody = null;
    }

    if (!response.ok) {
      throw createQuantAiError(
        `Remote MCP invoke POST ${invokeUrl} failed with HTTP ${response.status}`,
        502,
        'UPSTREAM_ERROR',
        {
          serverId: server.serverId,
          toolName: payload.toolName,
          remoteStatus: response.status,
          remoteBody: parsedBody,
        },
      );
    }

    return {
      status: response.status,
      result: parsedBody,
      executedAt: this.now().toISOString(),
    };
  }

  // ==========================================================================
  // 3. QuantRouter Client Bridge (BYO Subscriptions + Quant Credits Fallback)
  // ==========================================================================

  public async reasonWithRouter(input: ReasonWithRouterInput): Promise<ReasonWithRouterResult> {
    const ownerId = assertNonEmpty(input.ownerId, 'ownerId');
    if (!Array.isArray(input.messages) || input.messages.length === 0) {
      throw createQuantAiError('messages must be a non-empty array', 400, 'INVALID_REQUEST');
    }

    const baseRouterUrl = input.routerUrl
      ? normalizeBaseUrl(input.routerUrl)
      : this.defaultRouterUrl;
    if (!baseRouterUrl) {
      throw createQuantAiError(
        'QuantRouter URL is not configured (pass routerUrl or set QUANT_ROUTER_URL)',
        400,
        'INVALID_REQUEST',
      );
    }

    const model = input.model?.trim() || 'quant/auto-fast';
    const outboundMessages: RouterChatMessage[] = [...input.messages];

    // Optional tenant-isolated Hermes memory & skill context injection
    if (this.brain && (input.includeMemoryContext || input.includeSkillContext)) {
      const latestUserMessage = [...input.messages]
        .reverse()
        .find((m) => m.role === 'user')?.content;

      if (latestUserMessage) {
        const contextBlocks: string[] = [];
        if (input.includeMemoryContext) {
          const memories = this.brain.recall({ ownerId, query: latestUserMessage, limit: 5 });
          if (memories.length > 0) {
            contextBlocks.push(
              'Relevant User Memories:\n' +
                memories.map((r) => `- [${r.memory.category}] ${r.memory.content}`).join('\n'),
            );
          }
        }
        if (input.includeSkillContext) {
          const skills = this.brain.matchSkills({ ownerId, query: latestUserMessage, limit: 3 });
          if (skills.length > 0) {
            contextBlocks.push(
              'Matching Learned Skills:\n' +
                skills
                  .map((s) => `- ${s.skill.name} (successes=${s.skill.successCount}): ${s.skill.steps.join(' -> ')}`)
                  .join('\n'),
            );
          }
        }
        if (contextBlocks.length > 0) {
          outboundMessages.unshift({
            role: 'system',
            content: contextBlocks.join('\n\n'),
          });
        }
      }
    }

    const completionsUrl = `${baseRouterUrl}/v1/chat/completions`;
    const routerVirtualKey = process.env.QUANT_ROUTER_VIRTUAL_KEY?.trim();
    const routerApiKey = process.env.QUANT_ROUTER_API_KEY?.trim();
    const requestHeaders: Record<string, string> = {
      'content-type': 'application/json',
      accept: 'application/json',
      'x-quant-owner-id': ownerId,
      ...(input.requestId ? { 'x-request-id': input.requestId } : {}),
      ...(routerVirtualKey && routerVirtualKey.length > 0 ? { 'x-bf-vk': routerVirtualKey } : {}),
      ...(routerApiKey && routerApiKey.length > 0 ? { authorization: `Bearer ${routerApiKey}` } : {}),
    };
    const actorSecret = process.env.QUANT_ACTOR_HMAC_SECRET?.trim();
    if (actorSecret && actorSecret.length > 0) {
      const sub = ownerId.replace(/[^A-Za-z0-9._:@-]/g, '_').slice(0, 128);
      if (sub.length > 0) {
        const ts = String(Math.floor(this.now().getTime() / 1000));
        const sig = createHmac('sha256', actorSecret).update(`${sub}|${ts}`, 'utf8').digest('hex');
        // Direct headers for a direct worker/QuantRouter hop; x-bf-eh-* for Bifrost
        // (Bifrost strips the x-bf-eh- prefix and forwards to the provider).
        requestHeaders['x-quant-actor-sub'] = sub;
        requestHeaders['x-quant-actor-ts'] = ts;
        requestHeaders['x-quant-actor-sig'] = sig;
        requestHeaders['x-bf-eh-x-quant-actor-sub'] = sub;
        requestHeaders['x-bf-eh-x-quant-actor-ts'] = ts;
        requestHeaders['x-bf-eh-x-quant-actor-sig'] = sig;
      }
    }

    const requestBody: Record<string, unknown> = {
      model,
      messages: outboundMessages,
      ...(input.temperature !== undefined ? { temperature: input.temperature } : {}),
      ...(input.maxTokens !== undefined ? { max_tokens: input.maxTokens } : {}),
      ...(input.allowQuantFallback !== undefined
        ? { allow_quant_fallback: input.allowQuantFallback }
        : {}),
    };

    let response: Response;
    try {
      response = await this.fetchImpl(completionsUrl, {
        method: 'POST',
        headers: requestHeaders,
        body: JSON.stringify(requestBody),
      });
    } catch (err) {
      throw createQuantAiError(
        `Failed to reach QuantRouter at ${completionsUrl}: ${
          err instanceof Error ? err.message : 'network error'
        }`,
        502,
        'UPSTREAM_ERROR',
      );
    }

    let completion: Record<string, unknown>;
    try {
      const parsed = (await response.json()) as unknown;
      if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
        throw new Error('non-object');
      }
      completion = parsed as Record<string, unknown>;
    } catch {
      throw createQuantAiError(
        `QuantRouter returned invalid JSON (HTTP ${response.status})`,
        502,
        'UPSTREAM_ERROR',
      );
    }

    if (!response.ok) {
      throw createQuantAiError(
        `QuantRouter returned HTTP ${response.status}`,
        502,
        'UPSTREAM_ERROR',
        { status: response.status, error: completion },
      );
    }

    const choices = Array.isArray(completion.choices) ? completion.choices : [];
    const firstChoice = choices[0] as Record<string, unknown> | undefined;
    const messageObj =
      firstChoice && typeof firstChoice.message === 'object' && firstChoice.message !== null
        ? (firstChoice.message as Record<string, unknown>)
        : undefined;
    const content = typeof messageObj?.content === 'string' ? messageObj.content : '';

    const failoverRaw = response.headers.get('x-quant-failover-attempts');
    const provider = response.headers.get('x-quant-provider') ?? undefined;
    const accountId = response.headers.get('x-quant-account-id') ?? undefined;
    const billingMode = response.headers.get('x-quant-billing-mode') ?? undefined;
    const reservationId = response.headers.get('x-quant-reservation-id') ?? undefined;

    return {
      model: typeof completion.model === 'string' ? completion.model : model,
      content,
      completion,
      routing: {
        ...(provider !== undefined ? { provider } : {}),
        ...(accountId !== undefined ? { accountId } : {}),
        ...(billingMode !== undefined ? { billingMode } : {}),
        ...(failoverRaw !== null && !Number.isNaN(Number(failoverRaw))
          ? { failoverAttempts: Number(failoverRaw) }
          : {}),
        ...(reservationId !== undefined ? { reservationId } : {}),
      },
    };
  }
}
