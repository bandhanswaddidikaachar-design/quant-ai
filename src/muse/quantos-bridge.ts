// ============================================================================
// Quanti Muse — Deep QuantOS Cross-App Bridge & Chat Channel Connectors
// ============================================================================
//
// Clean-room MIT implementation (original QuantOS code — no third-party or
// copyleft sources). Zero runtime dependencies: `node:crypto` only.
//
// Safety contract:
//   - `read` / `write` actions may execute directly against the live QuantOS
//     endpoint. Read actions degrade to a safe offline summary instead of
//     throwing when the upstream is unreachable.
//   - `destructive` actions ALWAYS fail closed with `approval_required`. The
//     bridge issues a server-side, single-use, TTL'd, HMAC-SHA256 signed
//     approval ticket; execution happens only through `confirmAndInvokeAction`,
//     which is bound to `(tenantId, ownerId)`. There is no client-asserted
//     boolean bypass.
//   - Channel bridges persist only a SHA-256 hash of the webhook secret in the
//     public config. Raw secret material is retained in memory solely to verify
//     HMAC-SHA256 webhook signatures and is never returned by any method.
//   - Inbound webhook signatures are compared with `timingSafeEqual`.

import { createHash, createHmac, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import { createQuantAiError } from '../errors.js';

export type QuantOsActionRisk = 'read' | 'write' | 'destructive';

export type QuantOsAppId =
  | 'quant-mail'
  | 'quant-zing'
  | 'quant-git'
  | 'quant-y'
  | 'quant-cooks';

export interface QuantOsActionDefinition {
  readonly action: string;
  readonly risk: QuantOsActionRisk;
  readonly approvalRequired: boolean;
  readonly description: string;
}

export interface QuantOsAppDefinition {
  readonly appId: QuantOsAppId;
  readonly name: string;
  readonly baseUrl: string;
  readonly authMode: 'QuantID OIDC PKCE';
  readonly capabilities: readonly string[];
  readonly actions: readonly QuantOsActionDefinition[];
}

export type ChatChannel = 'telegram' | 'quantchat' | 'quantmail';

export interface ChannelBridgeConfig {
  readonly bridgeId: string;
  readonly tenantId: string;
  readonly ownerId: string;
  readonly channel: ChatChannel;
  /** SHA-256 hex digest of the webhook secret. Raw secret is NEVER exposed. */
  readonly webhookSecretHash: string;
  readonly externalChatId: string;
  readonly enabled: boolean;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface RegisterChannelBridgeInput {
  readonly tenantId: string;
  readonly ownerId: string;
  readonly channel: ChatChannel;
  readonly webhookSecret: string;
  readonly externalChatId: string;
  readonly enabled?: boolean;
}

export interface InboundChannelMessageInput {
  readonly tenantId: string;
  readonly ownerId: string;
  readonly channel: ChatChannel;
  readonly externalChatId: string;
  readonly senderName: string;
  readonly text: string;
  readonly signature: string;
  readonly rawBody: string;
}

export interface InboundChannelMessageRecord {
  readonly messageId: string;
  readonly bridgeId: string;
  readonly tenantId: string;
  readonly ownerId: string;
  readonly channel: ChatChannel;
  readonly externalChatId: string;
  readonly senderName: string;
  readonly text: string;
  readonly normalizedPrompt: string;
  readonly targetDeviceAlias?: string;
  readonly receivedAt: string;
}

export interface ChannelDispatchEnvelope {
  readonly accepted: true;
  readonly messageId: string;
  readonly channel: ChatChannel;
  readonly normalizedPrompt: string;
  readonly targetDeviceAlias?: string;
}

export interface InvokeQuantOsActionInput {
  readonly tenantId: string;
  readonly ownerId: string;
  readonly appId: QuantOsAppId | string;
  readonly action: string;
  readonly payload?: Record<string, unknown>;
}

export interface QuantOsActionExecutedResult {
  readonly status: 'executed';
  readonly appId: QuantOsAppId;
  readonly action: string;
  readonly risk: QuantOsActionRisk;
  readonly source: 'live' | 'fallback';
  readonly summary: string;
  readonly data: unknown;
  readonly executedAt: string;
}

export interface QuantOsApprovalRequiredResult {
  readonly status: 'approval_required';
  readonly appId: QuantOsAppId;
  readonly action: string;
  readonly approvalTicketId: string;
  readonly expiresAt: string;
  readonly approvalReason: string;
}

export type QuantOsApprovalTicketStatus = 'pending' | 'consumed' | 'expired';

export interface QuantOsApprovalTicket {
  readonly approvalTicketId: string;
  readonly tenantId: string;
  readonly ownerId: string;
  readonly appId: QuantOsAppId;
  readonly action: string;
  readonly paramsSha256: string;
  readonly status: QuantOsApprovalTicketStatus;
  readonly signature: string;
  readonly createdAt: string;
  readonly expiresAt: string;
}

/** Public shape of an approval ticket: the HMAC `signature` is never exposed. */
export type QuantOsSanitizedApprovalTicket = Omit<QuantOsApprovalTicket, 'signature'>;

export interface ConfirmAndInvokeActionInput {
  readonly tenantId: string;
  readonly ownerId: string;
  readonly approvalTicketId: string;
  readonly params?: Record<string, unknown>;
}

export type InvokeQuantOsActionResult =
  | QuantOsActionExecutedResult
  | QuantOsApprovalRequiredResult;

export interface ListInboundMessagesOptions {
  readonly channel?: ChatChannel;
  readonly externalChatId?: string;
  readonly limit?: number;
}

export type QuantOsFetchLike = (
  input: string | URL,
  init?: RequestInit,
) => Promise<Response>;

export interface QuantOsBridgeOptions {
  readonly now?: () => Date;
  readonly fetchImpl?: QuantOsFetchLike;
  /** Per-request timeout in ms (default 5000). */
  readonly requestTimeoutMs?: number;
  /** HMAC signing secret for server-issued approval tickets. */
  readonly signingSecret?: string | Buffer;
  /** Approval ticket lifetime in ms (default 5 minutes). */
  readonly approvalTtlMs?: number;
}

const CHANNELS: ReadonlySet<string> = new Set<ChatChannel>([
  'telegram',
  'quantchat',
  'quantmail',
]);

const DEFAULT_REQUEST_TIMEOUT_MS = 5_000;
const DEFAULT_INBOUND_LIMIT = 100;
const DEFAULT_APPROVAL_TTL_MS = 300_000;

interface MutableChannelBridge {
  bridgeId: string;
  tenantId: string;
  ownerId: string;
  channel: ChatChannel;
  webhookSecretHash: string;
  externalChatId: string;
  enabled: boolean;
  createdAt: string;
  updatedAt: string;
}

interface MutableInboundMessage extends InboundChannelMessageRecord {
  seq: number;
}

interface MutableApprovalTicket {
  approvalTicketId: string;
  tenantId: string;
  ownerId: string;
  appId: QuantOsAppId;
  action: string;
  paramsSha256: string;
  status: QuantOsApprovalTicketStatus;
  signature: string;
  createdAt: string;
  expiresAt: string;
  payload: Record<string, unknown>;
}

function sortKeysDeep(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sortKeysDeep);
  if (value !== null && typeof value === 'object') {
    const source = value as Record<string, unknown>;
    const sorted: Record<string, unknown> = {};
    for (const key of Object.keys(source).sort()) {
      sorted[key] = sortKeysDeep(source[key]);
    }
    return sorted;
  }
  return value;
}

/** Deterministic SHA-256 of an action's params (key order is normalised). */
function hashParams(params: Record<string, unknown> | undefined): string {
  const canonical = JSON.stringify(sortKeysDeep(params ?? {}));
  return createHash('sha256').update(canonical, 'utf8').digest('hex');
}

function assertNonEmpty(value: string | undefined, fieldName: string): string {
  const trimmed = typeof value === 'string' ? value.trim() : '';
  if (trimmed.length === 0) {
    throw createQuantAiError(`${fieldName} must be a non-empty string`, 400, 'INVALID_REQUEST');
  }
  return trimmed;
}

function freezeApp(app: QuantOsAppDefinition): QuantOsAppDefinition {
  return Object.freeze({
    appId: app.appId,
    name: app.name,
    baseUrl: app.baseUrl,
    authMode: app.authMode,
    capabilities: Object.freeze([...app.capabilities]),
    actions: Object.freeze(
      app.actions.map((action) =>
        Object.freeze({
          action: action.action,
          risk: action.risk,
          approvalRequired: action.approvalRequired,
          description: action.description,
        }),
      ),
    ),
  });
}

function defineApp(app: QuantOsAppDefinition): QuantOsAppDefinition {
  return freezeApp(app);
}

const QUANTOS_APPS: readonly QuantOsAppDefinition[] = Object.freeze([
  defineApp({
    appId: 'quant-mail',
    name: 'QuantMail',
    baseUrl: 'https://api.quantmail.in',
    authMode: 'QuantID OIDC PKCE',
    capabilities: ['Inbox summary', 'Mail search', 'Reply drafting', 'Mail sending'],
    actions: [
      { action: 'inbox_summary', risk: 'read', approvalRequired: false, description: 'Summarize the inbox.' },
      { action: 'search_mail', risk: 'read', approvalRequired: false, description: 'Search mail threads.' },
      { action: 'draft_reply', risk: 'write', approvalRequired: false, description: 'Draft a reply without sending.' },
      { action: 'send_mail', risk: 'destructive', approvalRequired: true, description: 'Send mail to external recipients.' },
    ],
  }),
  defineApp({
    appId: 'quant-zing',
    name: 'QuantZing',
    baseUrl: 'https://quantzing.quantrinity.in',
    authMode: 'QuantID OIDC PKCE',
    capabilities: ['Social feed digest', 'Public posting'],
    actions: [
      { action: 'feed_digest', risk: 'read', approvalRequired: false, description: 'Digest the social feed.' },
      { action: 'post_update', risk: 'destructive', approvalRequired: true, description: 'Publish a public update.' },
    ],
  }),
  defineApp({
    appId: 'quant-git',
    name: 'QuantGit',
    baseUrl: 'https://git.quantrinity.in',
    authMode: 'QuantID OIDC PKCE',
    capabilities: ['Repository listing', 'CI status', 'Issue tracking'],
    actions: [
      { action: 'list_repos', risk: 'read', approvalRequired: false, description: 'List repositories.' },
      { action: 'ci_status', risk: 'read', approvalRequired: false, description: 'Read pipeline status.' },
      { action: 'create_issue', risk: 'write', approvalRequired: false, description: 'Create a tracked issue.' },
    ],
  }),
  defineApp({
    appId: 'quant-y',
    name: 'QuantY Search',
    baseUrl: 'https://search.quantrinity.in',
    authMode: 'QuantID OIDC PKCE',
    capabilities: ['Deep research'],
    actions: [
      { action: 'deep_research', risk: 'read', approvalRequired: false, description: 'Run multi-source deep research.' },
    ],
  }),
  defineApp({
    appId: 'quant-cooks',
    name: 'QuantCooks',
    baseUrl: 'https://cooks.quantrinity.in',
    authMode: 'QuantID OIDC PKCE',
    capabilities: ['Project listing', 'Render export'],
    actions: [
      { action: 'list_projects', risk: 'read', approvalRequired: false, description: 'List cook projects.' },
      { action: 'export_render', risk: 'write', approvalRequired: false, description: 'Export a rendered project.' },
    ],
  }),
]);

const QUANTOS_APP_BY_ID: ReadonlyMap<string, QuantOsAppDefinition> = new Map(
  QUANTOS_APPS.map((app) => [app.appId, app]),
);

/** Returns the five integrated first-party QuantOS apps and their actions. */
export function listQuantOsApps(): readonly QuantOsAppDefinition[] {
  return QUANTOS_APPS;
}

function channelBridgeKey(
  tenantId: string,
  ownerId: string,
  channel: ChatChannel,
  externalChatId: string,
): string {
  return `${tenantId}::${ownerId}::${channel}::${externalChatId}`;
}

function snapshotBridge(bridge: MutableChannelBridge): ChannelBridgeConfig {
  return Object.freeze({
    bridgeId: bridge.bridgeId,
    tenantId: bridge.tenantId,
    ownerId: bridge.ownerId,
    channel: bridge.channel,
    webhookSecretHash: bridge.webhookSecretHash,
    externalChatId: bridge.externalChatId,
    enabled: bridge.enabled,
    createdAt: bridge.createdAt,
    updatedAt: bridge.updatedAt,
  });
}

function snapshotInbound(message: MutableInboundMessage): InboundChannelMessageRecord {
  return Object.freeze({
    messageId: message.messageId,
    bridgeId: message.bridgeId,
    tenantId: message.tenantId,
    ownerId: message.ownerId,
    channel: message.channel,
    externalChatId: message.externalChatId,
    senderName: message.senderName,
    text: message.text,
    normalizedPrompt: message.normalizedPrompt,
    ...(message.targetDeviceAlias !== undefined
      ? { targetDeviceAlias: message.targetDeviceAlias }
      : {}),
    receivedAt: message.receivedAt,
  });
}

function snapshotApprovalTicket(ticket: MutableApprovalTicket): QuantOsSanitizedApprovalTicket {
  return Object.freeze({
    approvalTicketId: ticket.approvalTicketId,
    tenantId: ticket.tenantId,
    ownerId: ticket.ownerId,
    appId: ticket.appId,
    action: ticket.action,
    paramsSha256: ticket.paramsSha256,
    status: ticket.status,
    createdAt: ticket.createdAt,
    expiresAt: ticket.expiresAt,
  });
}

function normalizeSignature(signature: string): string {
  const trimmed = signature.trim();
  const prefix = 'sha256=';
  if (trimmed.toLowerCase().startsWith(prefix)) {
    return trimmed.slice(prefix.length).trim();
  }
  return trimmed;
}

function safeEqualHex(expectedHex: string, receivedHex: string): boolean {
  if (!/^[0-9a-f]+$/i.test(receivedHex) || receivedHex.length % 2 !== 0) {
    return false;
  }
  const expected = Buffer.from(expectedHex, 'hex');
  const received = Buffer.from(receivedHex, 'hex');
  if (expected.length !== received.length) {
    return false;
  }
  return timingSafeEqual(expected, received);
}

function parseMention(text: string): { prompt: string; targetDeviceAlias?: string } {
  const mention = text.match(/(^|\s)@([A-Za-z0-9_.-]+)(?=\s|$)/);
  const alias = mention?.[2];
  let prompt = text;
  if (mention !== null && mention.index !== undefined) {
    prompt = `${text.slice(0, mention.index)}${text.slice(mention.index + mention[0].length)}`;
  }
  const normalized = prompt.replace(/\s+/g, ' ').trim();

  if (alias !== undefined && alias.length > 0) {
    return { prompt: normalized, targetDeviceAlias: alias };
  }
  return { prompt: normalized };
}

/**
 * QuantOS cross-app action invoker plus chat channel bridge registry.
 */
export class QuantOsBridge {
  private readonly now: () => Date;
  private readonly fetchImpl: QuantOsFetchLike;
  private readonly requestTimeoutMs: number;
  private readonly signingSecret: Buffer;
  private readonly approvalTtlMs: number;

  private readonly bridges = new Map<string, MutableChannelBridge>();
  private readonly bridgeSecrets = new Map<string, string>();
  private readonly inbound = new Map<string, MutableInboundMessage>();
  private readonly approvalTickets = new Map<string, MutableApprovalTicket>();
  private inboundSeq = 0;

  constructor(options: QuantOsBridgeOptions = {}) {
    this.now = options.now ?? (() => new Date());
    this.fetchImpl =
      options.fetchImpl ??
      ((input, init) => {
        if (typeof globalThis.fetch !== 'function') {
          return Promise.reject(new Error('global fetch is unavailable'));
        }
        return globalThis.fetch(input, init);
      });

    const timeout = options.requestTimeoutMs ?? DEFAULT_REQUEST_TIMEOUT_MS;
    if (!Number.isFinite(timeout) || timeout <= 0) {
      throw createQuantAiError(
        'requestTimeoutMs must be a positive number',
        400,
        'INVALID_REQUEST',
      );
    }
    this.requestTimeoutMs = Math.max(1, Math.floor(timeout));

    const secret = options.signingSecret;
    if (typeof secret === 'string' && secret !== '') {
      this.signingSecret = Buffer.from(secret, 'utf8');
    } else if (Buffer.isBuffer(secret) && secret.length > 0) {
      this.signingSecret = Buffer.from(secret);
    } else {
      this.signingSecret = randomBytes(32);
    }

    const ttl = options.approvalTtlMs;
    this.approvalTtlMs =
      typeof ttl === 'number' && Number.isFinite(ttl) && ttl > 0
        ? ttl
        : DEFAULT_APPROVAL_TTL_MS;
  }

  // ==========================================================================
  // 1. Cross-App Action Invoker
  // ==========================================================================

  /** Alias for `invokeAction` (kept for call-site ergonomics). */
  public invoke(input: InvokeQuantOsActionInput): Promise<InvokeQuantOsActionResult> {
    return this.invokeAction(input);
  }

  public async invokeAction(
    input: InvokeQuantOsActionInput,
  ): Promise<InvokeQuantOsActionResult> {
    const tenantId = assertNonEmpty(input.tenantId, 'tenantId');
    const ownerId = assertNonEmpty(input.ownerId, 'ownerId');
    const actionName = assertNonEmpty(input.action, 'action');

    const app = QUANTOS_APP_BY_ID.get(input.appId);
    if (!app) {
      throw createQuantAiError(
        `Unknown QuantOS app "${String(input.appId)}"`,
        400,
        'INVALID_REQUEST',
      );
    }

    const action = app.actions.find((candidate) => candidate.action === actionName);
    if (!action) {
      throw createQuantAiError(
        `QuantOS app "${app.appId}" does not expose action "${actionName}"`,
        400,
        'INVALID_REQUEST',
      );
    }

    if (action.risk === 'destructive') {
      const ticket = this.createApprovalTicket({
        tenantId,
        ownerId,
        app,
        action,
        payload: input.payload ?? {},
      });
      return Object.freeze({
        status: 'approval_required' as const,
        appId: app.appId,
        action: action.action,
        approvalTicketId: ticket.approvalTicketId,
        expiresAt: ticket.expiresAt,
        approvalReason: `${app.name} action "${action.action}" is destructive and requires explicit owner approval; confirm with approval ticket ${ticket.approvalTicketId}.`,
      });
    }

    return this.executeAction(app, action, tenantId, ownerId, input.payload ?? {});
  }

  /**
   * Confirms a server-issued approval ticket and executes the action it is
   * bound to. Single-use: the ticket is marked `consumed` BEFORE the action
   * runs, so a replay always fails closed.
   */
  public async confirmAndInvokeAction(
    input: ConfirmAndInvokeActionInput,
  ): Promise<QuantOsActionExecutedResult> {
    const tenantId = assertNonEmpty(input.tenantId, 'tenantId');
    const ownerId = assertNonEmpty(input.ownerId, 'ownerId');
    const approvalTicketId = assertNonEmpty(input.approvalTicketId, 'approvalTicketId');

    const ticket = this.approvalTickets.get(approvalTicketId);
    if (!ticket) {
      throw createQuantAiError('Approval ticket not found', 404, 'NOT_FOUND');
    }
    if (ticket.tenantId !== tenantId || ticket.ownerId !== ownerId) {
      throw createQuantAiError(
        'Cross-tenant approval ticket access is forbidden',
        403,
        'FORBIDDEN',
      );
    }
    if (ticket.status === 'consumed') {
      throw createQuantAiError(
        'Approval ticket has already been used',
        409,
        'APPROVAL_ALREADY_DECIDED',
      );
    }
    if (ticket.status === 'expired') {
      throw createQuantAiError('Approval ticket has expired', 410, 'APPROVAL_EXPIRED');
    }
    if (ticket.status !== 'pending') {
      throw createQuantAiError('Approval ticket is not pending', 409, 'CONFLICT');
    }

    const nowMs = this.now().getTime();
    if (nowMs > Date.parse(ticket.expiresAt)) {
      ticket.status = 'expired';
      throw createQuantAiError('Approval ticket has expired', 410, 'APPROVAL_EXPIRED');
    }

    const expected = this.computeTicketSignature(ticket);
    if (!safeEqualHex(expected, ticket.signature)) {
      throw createQuantAiError('Approval ticket could not be verified', 400, 'INVALID_REQUEST');
    }

    if (input.params !== undefined) {
      if (hashParams(input.params) !== ticket.paramsSha256) {
        throw createQuantAiError(
          'Approval ticket params do not match the approved request',
          400,
          'INVALID_REQUEST',
        );
      }
    }

    const app = QUANTOS_APP_BY_ID.get(ticket.appId);
    if (!app) {
      throw createQuantAiError(
        `Unknown QuantOS app "${String(ticket.appId)}"`,
        400,
        'INVALID_REQUEST',
      );
    }
    const action = app.actions.find((candidate) => candidate.action === ticket.action);
    if (!action) {
      throw createQuantAiError(
        `QuantOS app "${app.appId}" does not expose action "${ticket.action}"`,
        400,
        'INVALID_REQUEST',
      );
    }

    // Consume BEFORE executing so a replay can never run the action twice.
    ticket.status = 'consumed';

    return this.executeAction(app, action, tenantId, ownerId, ticket.payload);
  }

  public listPendingApprovalTickets(
    tenantId: string,
    ownerId: string,
  ): QuantOsSanitizedApprovalTicket[] {
    const scopedTenant = assertNonEmpty(tenantId, 'tenantId');
    const scopedOwner = assertNonEmpty(ownerId, 'ownerId');

    const matching: QuantOsSanitizedApprovalTicket[] = [];
    for (const ticket of this.approvalTickets.values()) {
      if (
        ticket.tenantId === scopedTenant &&
        ticket.ownerId === scopedOwner &&
        ticket.status === 'pending'
      ) {
        matching.push(snapshotApprovalTicket(ticket));
      }
    }
    return matching;
  }

  private createApprovalTicket(input: {
    tenantId: string;
    ownerId: string;
    app: QuantOsAppDefinition;
    action: QuantOsActionDefinition;
    payload: Record<string, unknown>;
  }): QuantOsApprovalTicket {
    const nowDate = this.now();
    const createdAt = nowDate.toISOString();
    const expiresAt = new Date(nowDate.getTime() + this.approvalTtlMs).toISOString();
    const payload = { ...input.payload };

    const ticket: MutableApprovalTicket = {
      approvalTicketId: `qoa_${randomUUID()}`,
      tenantId: input.tenantId,
      ownerId: input.ownerId,
      appId: input.app.appId,
      action: input.action.action,
      paramsSha256: hashParams(payload),
      status: 'pending',
      signature: '',
      createdAt,
      expiresAt,
      payload,
    };
    ticket.signature = this.computeTicketSignature(ticket);
    this.approvalTickets.set(ticket.approvalTicketId, ticket);

    return Object.freeze({
      approvalTicketId: ticket.approvalTicketId,
      tenantId: ticket.tenantId,
      ownerId: ticket.ownerId,
      appId: ticket.appId,
      action: ticket.action,
      paramsSha256: ticket.paramsSha256,
      status: ticket.status,
      signature: ticket.signature,
      createdAt: ticket.createdAt,
      expiresAt: ticket.expiresAt,
    });
  }

  private computeTicketSignature(ticket: {
    approvalTicketId: string;
    tenantId: string;
    ownerId: string;
    appId: QuantOsAppId;
    action: string;
    paramsSha256: string;
    createdAt: string;
    expiresAt: string;
  }): string {
    const canonical = JSON.stringify([
      'quantos-approval:v1',
      ticket.approvalTicketId,
      ticket.tenantId,
      ticket.ownerId,
      ticket.appId,
      ticket.action,
      ticket.paramsSha256,
      ticket.createdAt,
      ticket.expiresAt,
    ]);
    return createHmac('sha256', this.signingSecret).update(canonical, 'utf8').digest('hex');
  }

  private async executeAction(
    app: QuantOsAppDefinition,
    action: QuantOsActionDefinition,
    tenantId: string,
    ownerId: string,
    payload: Record<string, unknown>,
  ): Promise<QuantOsActionExecutedResult> {
    const endpoint = `${app.baseUrl}/mcp/invoke`;
    const body = JSON.stringify({
      appId: app.appId,
      action: action.action,
      tenantId,
      ownerId,
      arguments: payload,
    });

    let response: Response;
    try {
      response = await this.fetchImpl(endpoint, {
        method: 'POST',
        headers: {
          accept: 'application/json',
          'content-type': 'application/json',
          'x-quant-tenant-id': tenantId,
          'x-quant-owner-id': ownerId,
          'x-quant-app-id': app.appId,
        },
        body,
        signal: AbortSignal.timeout(this.requestTimeoutMs),
      });
    } catch (err) {
      return this.handleTransportFailure(app, action, err, 'network_error');
    }

    let rawText: string;
    try {
      rawText = await response.text();
    } catch (err) {
      return this.handleTransportFailure(app, action, err, 'unreadable_response');
    }

    let data: unknown = rawText;
    if (rawText.trim().length > 0) {
      try {
        data = JSON.parse(rawText) as unknown;
      } catch {
        data = rawText;
      }
    }

    if (!response.ok) {
      return this.handleTransportFailure(
        app,
        action,
        new Error(`HTTP ${response.status}`),
        `http_${response.status}`,
      );
    }

    const executedAt = this.now().toISOString();
    const summary =
      typeof data === 'object' && data !== null && !Array.isArray(data)
        ? this.pickSummary(data as Record<string, unknown>, app, action, response.status)
        : `${app.name} ${action.action} completed (HTTP ${response.status}).`;

    return Object.freeze({
      status: 'executed' as const,
      appId: app.appId,
      action: action.action,
      risk: action.risk,
      source: 'live' as const,
      summary,
      data,
      executedAt,
    });
  }

  // ==========================================================================
  // 2. Chat Channel Bridges
  // ==========================================================================

  public registerChannelBridge(input: RegisterChannelBridgeInput): ChannelBridgeConfig {
    const tenantId = assertNonEmpty(input.tenantId, 'tenantId');
    const ownerId = assertNonEmpty(input.ownerId, 'ownerId');
    const externalChatId = assertNonEmpty(input.externalChatId, 'externalChatId');

    if (!CHANNELS.has(input.channel)) {
      throw createQuantAiError(
        `Unsupported chat channel "${String(input.channel)}"`,
        400,
        'INVALID_REQUEST',
      );
    }

    if (typeof input.webhookSecret !== 'string' || input.webhookSecret.trim().length === 0) {
      throw createQuantAiError(
        'webhookSecret must be a non-empty string',
        400,
        'INVALID_REQUEST',
      );
    }

    const secret = input.webhookSecret;
    const hash = createHash('sha256').update(secret, 'utf8').digest('hex');
    const key = channelBridgeKey(tenantId, ownerId, input.channel, externalChatId);
    const nowIso = this.now().toISOString();

    // Raw secret is held only in a private, non-serialized map for HMAC
    // verification. Configs expose the SHA-256 hash and nothing else.
    this.bridgeSecrets.set(key, secret);

    const existing = this.bridges.get(key);
    if (existing) {
      existing.webhookSecretHash = hash;
      existing.enabled = input.enabled ?? existing.enabled;
      existing.updatedAt = nowIso;
      return snapshotBridge(existing);
    }

    const bridge: MutableChannelBridge = {
      bridgeId: `bridge_${randomUUID()}`,
      tenantId,
      ownerId,
      channel: input.channel,
      webhookSecretHash: hash,
      externalChatId,
      enabled: input.enabled ?? true,
      createdAt: nowIso,
      updatedAt: nowIso,
    };

    this.bridges.set(key, bridge);
    return snapshotBridge(bridge);
  }

  public listChannelBridges(tenantId: string, ownerId: string): ChannelBridgeConfig[] {
    const scopedTenant = assertNonEmpty(tenantId, 'tenantId');
    const scopedOwner = assertNonEmpty(ownerId, 'ownerId');

    const matching: MutableChannelBridge[] = [];
    for (const bridge of this.bridges.values()) {
      if (bridge.tenantId === scopedTenant && bridge.ownerId === scopedOwner) {
        matching.push(bridge);
      }
    }

    return matching.map(snapshotBridge);
  }

  public handleInboundChannelMessage(
    input: InboundChannelMessageInput,
  ): ChannelDispatchEnvelope {
    const tenantId = assertNonEmpty(input.tenantId, 'tenantId');
    const ownerId = assertNonEmpty(input.ownerId, 'ownerId');
    const externalChatId = assertNonEmpty(input.externalChatId, 'externalChatId');
    const senderName = assertNonEmpty(input.senderName, 'senderName');
    const text = assertNonEmpty(input.text, 'text');

    if (!CHANNELS.has(input.channel)) {
      throw createQuantAiError(
        `Unsupported chat channel "${String(input.channel)}"`,
        400,
        'INVALID_REQUEST',
      );
    }

    const key = channelBridgeKey(tenantId, ownerId, input.channel, externalChatId);
    const bridge = this.bridges.get(key);
    if (!bridge) {
      // Distinguish "this chat belongs to another tenant/owner" (hard 403) from
      // "no such bridge anywhere" (404) so cross-tenant probes never succeed.
      for (const candidate of this.bridges.values()) {
        if (
          candidate.channel === input.channel &&
          candidate.externalChatId === externalChatId
        ) {
          throw createQuantAiError(
            'Cross-tenant channel bridge access is forbidden',
            403,
            'FORBIDDEN',
          );
        }
      }
      throw createQuantAiError(
        `No ${input.channel} bridge is registered for this chat`,
        404,
        'NOT_FOUND',
      );
    }
    if (!bridge.enabled) {
      throw createQuantAiError(
        `${input.channel} bridge is disabled`,
        403,
        'FORBIDDEN',
      );
    }

    const secret = this.bridgeSecrets.get(key);
    if (secret === undefined) {
      throw createQuantAiError(
        `${input.channel} bridge secret is unavailable`,
        500,
        'INTERNAL_ERROR',
      );
    }

    const receivedSignature = normalizeSignature(input.signature);
    const expectedSignature = createHmac('sha256', secret)
      .update(input.rawBody, 'utf8')
      .digest('hex');

    if (!safeEqualHex(expectedSignature, receivedSignature)) {
      throw createQuantAiError(
        'Invalid channel webhook signature',
        401,
        'UNAUTHORIZED',
      );
    }

    const { prompt, targetDeviceAlias } = parseMention(text);
    const messageId = `msg_${randomUUID()}`;
    const receivedAt = this.now().toISOString();

    const record: MutableInboundMessage = {
      messageId,
      bridgeId: bridge.bridgeId,
      tenantId,
      ownerId,
      channel: input.channel,
      externalChatId,
      senderName,
      text,
      normalizedPrompt: prompt,
      ...(targetDeviceAlias !== undefined ? { targetDeviceAlias } : {}),
      receivedAt,
      seq: this.inboundSeq++,
    };

    this.inbound.set(messageId, record);

    return Object.freeze({
      accepted: true as const,
      messageId,
      channel: input.channel,
      normalizedPrompt: prompt,
      ...(targetDeviceAlias !== undefined ? { targetDeviceAlias } : {}),
    });
  }

  public listInboundMessages(
    tenantId: string,
    ownerId: string,
    options: ListInboundMessagesOptions = {},
  ): InboundChannelMessageRecord[] {
    const scopedTenant = assertNonEmpty(tenantId, 'tenantId');
    const scopedOwner = assertNonEmpty(ownerId, 'ownerId');

    let limit = DEFAULT_INBOUND_LIMIT;
    if (options.limit !== undefined) {
      if (!Number.isInteger(options.limit) || options.limit <= 0) {
        throw createQuantAiError(
          'limit must be a positive integer',
          400,
          'INVALID_REQUEST',
        );
      }
      limit = options.limit;
    }

    const matching: MutableInboundMessage[] = [];
    for (const message of this.inbound.values()) {
      if (message.tenantId !== scopedTenant || message.ownerId !== scopedOwner) {
        continue;
      }
      if (options.channel !== undefined && message.channel !== options.channel) {
        continue;
      }
      if (
        options.externalChatId !== undefined &&
        message.externalChatId !== options.externalChatId
      ) {
        continue;
      }
      matching.push(message);
    }

    matching.sort((a, b) => b.seq - a.seq);
    return matching.slice(0, limit).map(snapshotInbound);
  }

  // ==========================================================================
  // Internal helpers
  // ==========================================================================

  private handleTransportFailure(
    app: QuantOsAppDefinition,
    action: QuantOsActionDefinition,
    err: unknown,
    reason: string,
  ): QuantOsActionExecutedResult {
    if (action.risk !== 'read') {
      throw createQuantAiError(
        `${app.name} ${action.action} failed: ${err instanceof Error ? err.message : reason}`,
        502,
        'UPSTREAM_ERROR',
        { appId: app.appId, action: action.action, reason },
      );
    }

    return Object.freeze({
      status: 'executed' as const,
      appId: app.appId,
      action: action.action,
      risk: 'read' as const,
      source: 'fallback' as const,
      summary: `${app.name} is unreachable; ${action.action} returned a safe offline fallback summary (${reason}).`,
      data: Object.freeze({
        offline: true,
        appId: app.appId,
        action: action.action,
        reason,
      }),
      executedAt: this.now().toISOString(),
    });
  }

  private pickSummary(
    data: Record<string, unknown>,
    app: QuantOsAppDefinition,
    action: QuantOsActionDefinition,
    status: number,
  ): string {
    const summary = data['summary'];
    if (typeof summary === 'string' && summary.trim().length > 0) {
      return summary.trim();
    }
    return `${app.name} ${action.action} completed (HTTP ${status}).`;
  }
}
