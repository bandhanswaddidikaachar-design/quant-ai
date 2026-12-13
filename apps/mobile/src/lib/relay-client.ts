/**
 * Typed Quanti Muse relay client (100% clean-room, MIT).
 *
 * Covers the mobile companion surface: state, chat, device pairing and command
 * dispatch, approvals, human hand-offs, real-time voice sessions, and the
 * editable Markdown brain files.
 */

export type DevicePlatform = 'android' | 'ios' | 'desktop' | 'browser';
export type DeviceStatus = 'online' | 'busy' | 'handoff_waiting_user' | 'offline';
export type ApprovalScope = 'once' | 'this_chat' | 'always';

export type HandsActionKind =
  | 'tap'
  | 'double_tap'
  | 'long_press'
  | 'swipe'
  | 'type'
  | 'back'
  | 'home'
  | 'recents'
  | 'open_app'
  | 'screenshot'
  | 'read_tree'
  | 'scroll'
  | 'shell_read'
  | 'shell_write'
  | 'delete'
  | 'send'
  | 'purchase'
  | 'pay'
  | 'permission_change'
  | 'install';

export interface NodeBounds {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface AccessibilityNode {
  id: string;
  text?: string;
  contentDesc?: string;
  className?: string;
  bounds: NodeBounds;
  clickable?: boolean;
  editable?: boolean;
  isPassword?: boolean;
  sensitive?: boolean;
}

export interface TapRipple {
  x: number;
  y: number;
  label?: string;
  at: number;
}

export interface DeviceFrameSnapshot {
  deviceId: string;
  width: number;
  height: number;
  capturedAt: number;
  activeApp: string;
  activeWindow?: string;
  imageDataUrl?: string;
  tree: AccessibilityNode[];
  lastTap?: TapRipple;
}

export interface PairedDevice {
  deviceId: string;
  tenantId: string;
  ownerId: string;
  name: string;
  alias: string;
  platform: DevicePlatform;
  status: DeviceStatus;
  batteryPct?: number;
  osVersion?: string;
  allowedApps: string[];
  capabilities: string[];
  pairedAt: number;
  lastHeartbeatAt: number;
  latestFrame?: DeviceFrameSnapshot;
}

export type HandsCommandStatus =
  | 'queued'
  | 'pending_approval'
  | 'handoff_waiting_user'
  | 'running'
  | 'completed'
  | 'denied'
  | 'failed';

export interface HandsCommand {
  commandId: string;
  tenantId: string;
  ownerId: string;
  deviceId: string;
  chatId?: string;
  sourceSurface: string;
  kind: HandsActionKind;
  targetApp: string;
  detail: string;
  params?: Record<string, unknown>;
  status: HandsCommandStatus;
  approvalId?: string;
  handoffId?: string;
  result?: unknown;
  error?: string;
  createdAt: number;
  updatedAt: number;
}

export type MuseApprovalStatus = 'pending' | 'approved' | 'denied' | 'expired';

export interface MuseApprovalRecord {
  approvalId: string;
  tenantId: string;
  ownerId: string;
  deviceId: string;
  commandId: string;
  chatId?: string;
  kind: HandsActionKind;
  targetApp: string;
  detail: string;
  reason: string;
  status: MuseApprovalStatus;
  scope?: ApprovalScope;
  signature: string;
  createdAt: number;
  expiresAt: number;
  decidedAt?: number;
}

export interface UserHandoffRecord {
  handoffId: string;
  tenantId: string;
  ownerId: string;
  deviceId: string;
  commandId: string;
  reason: string;
  detectedLabel: string;
  status: 'waiting_user' | 'resumed' | 'cancelled';
  createdAt: number;
  resumedAt?: number;
}

export type VoiceSessionState = 'listening' | 'thinking' | 'speaking' | 'interrupted' | 'closed';

export interface VoiceTurn {
  turnId: string;
  role: 'user' | 'assistant';
  transcript: string;
  language: string;
  targetDeviceAlias?: string;
  interrupted: boolean;
  watermark?: string;
  watermarkSha256?: string;
  latencyMs?: number;
  createdAt: string;
}

export interface VoiceSession {
  sessionId: string;
  tenantId: string;
  ownerId: string;
  state: VoiceSessionState;
  asrEngine: string;
  ttsEngine: string;
  voiceId: string;
  language: string;
  retainMicAudio: boolean;
  bargeInCount: number;
  turns: VoiceTurn[];
  createdAt: string;
  updatedAt: string;
  closedAt?: string;
  lastInterruptReason?: string;
}

export interface DetectedDeviceCommand {
  alias: string;
  instruction: string;
}

export type MarkdownBrainFileName = 'SOUL.md' | 'USER.md' | 'MEMORY.md' | 'GOALS.md';

export interface MarkdownBrainFile {
  name: MarkdownBrainFileName;
  content: string;
  version: number;
  updatedAt: string;
  sha256: string;
}

export interface AgentPersona {
  name: string;
  tagline: string;
  avatarPreset: string;
  accentColor: string;
  voiceId: string;
  language: string;
  proactivity: string;
  updatedAt: string;
}

export interface MuseState {
  devices: PairedDevice[];
  approvals: MuseApprovalRecord[];
  handoffs: UserHandoffRecord[];
  voiceSessions: VoiceSession[];
  persona?: AgentPersona;
}

// ---------------------------------------------------------------------------
// Request / response shapes
// ---------------------------------------------------------------------------

export interface SendChatInput {
  message: string;
  chatId?: string;
  deviceAlias?: string;
}

export interface ChatReply {
  message: string;
  chatId?: string;
  detectedDeviceCommand?: DetectedDeviceCommand;
}

export interface PairDeviceInput {
  name: string;
  alias: string;
  platform: DevicePlatform;
  allowedApps?: string[];
  capabilities?: string[];
  batteryPct?: number;
  osVersion?: string;
}

export interface DispatchCommandInput {
  kind: HandsActionKind;
  targetApp: string;
  detail: string;
  chatId?: string;
  sourceSurface?: string;
  params?: Record<string, unknown>;
  sensitiveHint?: boolean;
}

export interface DispatchCommandResult {
  command: HandsCommand;
  approval?: MuseApprovalRecord;
  handoff?: UserHandoffRecord;
}

export interface DecideApprovalInput {
  decision: 'approve' | 'deny';
  scope?: ApprovalScope;
}

export interface DecideApprovalResult {
  approval: MuseApprovalRecord;
  command: HandsCommand;
}

export interface ResumeHandoffInput {
  action?: 'resume' | 'cancel';
}

export interface ResumeHandoffResult {
  handoff: UserHandoffRecord;
  command: HandsCommand;
}

export interface StartVoiceSessionInput {
  asrEngine?: string;
  ttsEngine?: string;
  voiceId?: string;
  language?: string;
  retainMicAudio?: boolean;
}

export interface SubmitVoiceTurnInput {
  transcript: string;
  language?: string;
}

export interface SubmitVoiceTurnResult {
  session: VoiceSession;
  userTurn: VoiceTurn;
  assistantTurn: VoiceTurn;
  detectedDeviceCommand?: DetectedDeviceCommand;
}

export interface InterruptVoiceSessionInput {
  reason?: string;
}

// ---------------------------------------------------------------------------
// Transport
// ---------------------------------------------------------------------------

export interface FetchResponse {
  ok: boolean;
  status: number;
  json(): Promise<unknown>;
  text(): Promise<string>;
}

export type FetchLike = (
  url: string,
  init?: { method?: string; headers?: Record<string, string>; body?: string },
) => Promise<FetchResponse>;

export interface RelayClientOptions {
  baseUrl: string;
  tenantId: string;
  ownerId: string;
  getAccessToken?: () => string | null | Promise<string | null>;
  fetchImpl?: FetchLike;
}

export class RelayError extends Error {
  readonly status: number;
  readonly detail: string;

  constructor(message: string, status = 0, detail = '') {
    super(message);
    this.name = 'RelayError';
    this.status = status;
    this.detail = detail;
  }
}

export function normalizeRelayOrigin(input: string): string {
  const raw = typeof input === 'string' ? input.trim() : '';
  if (raw === '') throw new RelayError('Relay baseUrl is required.', 0);
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new RelayError(`Invalid relay URL: ${raw}`, 0);
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') {
    throw new RelayError('Relay URL must use http or https.', 0);
  }
  let pathname = url.pathname.replace(/\/+$/, '');
  if (pathname.endsWith('/v1')) pathname = pathname.slice(0, -3);
  return `${url.protocol}//${url.host}${pathname}`;
}

function asRecord(value: unknown): Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

function asArray<T>(value: unknown): T[] {
  return Array.isArray(value) ? (value as T[]) : [];
}

export function normalizeMuseState(payload: unknown): MuseState {
  const outer = asRecord(payload);
  const root = outer.state !== undefined ? asRecord(outer.state) : outer;
  const state: MuseState = {
    devices: asArray<PairedDevice>(root.devices),
    approvals: asArray<MuseApprovalRecord>(root.approvals),
    handoffs: asArray<UserHandoffRecord>(root.handoffs),
    voiceSessions: asArray<VoiceSession>(root.voiceSessions ?? root.voice_sessions),
  };
  if (root.persona !== undefined) state.persona = root.persona as AgentPersona;
  return state;
}

export class RelayClient {
  private readonly baseUrl: string;
  private readonly tenantId: string;
  private readonly ownerId: string;
  private readonly getAccessToken?: () => string | null | Promise<string | null>;
  private readonly fetchImpl: FetchLike;

  constructor(options: RelayClientOptions) {
    this.baseUrl = normalizeRelayOrigin(options.baseUrl);
    if (typeof options.tenantId !== 'string' || options.tenantId.trim() === '') {
      throw new RelayError('tenantId is required.', 0);
    }
    if (typeof options.ownerId !== 'string' || options.ownerId.trim() === '') {
      throw new RelayError('ownerId is required.', 0);
    }
    this.tenantId = options.tenantId.trim();
    this.ownerId = options.ownerId.trim();
    this.getAccessToken = options.getAccessToken;
    const globalFetch = (globalThis as { fetch?: FetchLike }).fetch;
    if (typeof options.fetchImpl !== 'function' && typeof globalFetch !== 'function') {
      throw new RelayError('No fetch implementation is available.', 0);
    }
    this.fetchImpl = options.fetchImpl ?? (globalFetch as FetchLike);
  }

  private async request<T>(
    method: 'GET' | 'POST',
    path: string,
    options: { query?: Record<string, string | undefined>; body?: unknown } = {},
  ): Promise<T> {
    const search = new URLSearchParams();
    for (const [key, value] of Object.entries(options.query ?? {})) {
      if (typeof value === 'string' && value !== '') search.append(key, value);
    }
    const queryString = search.toString();
    const url = `${this.baseUrl}${path}${queryString === '' ? '' : `?${queryString}`}`;

    const headers: Record<string, string> = {
      accept: 'application/json',
      'x-quant-tenant-id': this.tenantId,
      'x-quant-owner-id': this.ownerId,
    };
    if (options.body !== undefined) headers['content-type'] = 'application/json';
    const token = this.getAccessToken ? await this.getAccessToken() : null;
    if (typeof token === 'string' && token !== '') headers.authorization = `Bearer ${token}`;

    let response: FetchResponse;
    try {
      response = await this.fetchImpl(url, {
        method,
        headers,
        ...(options.body === undefined ? {} : { body: JSON.stringify(options.body) }),
      });
    } catch (err) {
      const detail = err instanceof Error ? err.message : String(err);
      throw new RelayError(`Relay request to ${path} failed: ${detail}`, 0);
    }

    if (!response.ok) {
      let detail = '';
      try {
        detail = await response.text();
      } catch {
        detail = '';
      }
      throw new RelayError(
        `Relay ${method} ${path} failed with HTTP ${response.status}`,
        response.status,
        detail,
      );
    }

    if (response.status === 204) return undefined as T;
    return (await response.json()) as T;
  }

  // -- State & chat ---------------------------------------------------------

  async getState(): Promise<MuseState> {
    const payload = await this.request<unknown>('GET', '/v1/muse/state', {
      query: { tenantId: this.tenantId, ownerId: this.ownerId },
    });
    return normalizeMuseState(payload);
  }

  async sendChat(input: SendChatInput): Promise<ChatReply> {
    const payload = await this.request<unknown>('POST', '/v1/muse/chat', {
      body: { tenantId: this.tenantId, ownerId: this.ownerId, ...input },
    });
    const root = asRecord(payload);
    const reply: ChatReply = {
      message: typeof root.message === 'string'
        ? root.message
        : typeof root.reply === 'string'
          ? root.reply
          : '',
    };
    if (typeof root.chatId === 'string') reply.chatId = root.chatId;
    if (root.detectedDeviceCommand !== undefined) {
      reply.detectedDeviceCommand = root.detectedDeviceCommand as DetectedDeviceCommand;
    }
    return reply;
  }

  // -- Devices & hands ------------------------------------------------------

  async pairDevice(input: PairDeviceInput): Promise<PairedDevice> {
    const payload = await this.request<unknown>('POST', '/v1/muse/devices/pair', {
      body: { tenantId: this.tenantId, ownerId: this.ownerId, ...input },
    });
    const root = asRecord(payload);
    return (root.device !== undefined ? root.device : payload) as PairedDevice;
  }

  async dispatchCommand(deviceId: string, input: DispatchCommandInput): Promise<DispatchCommandResult> {
    const payload = await this.request<unknown>(
      'POST',
      `/v1/muse/devices/${encodeURIComponent(deviceId)}/commands`,
      { body: { tenantId: this.tenantId, ownerId: this.ownerId, ...input } },
    );
    return payload as DispatchCommandResult;
  }

  async decideApproval(approvalId: string, input: DecideApprovalInput): Promise<DecideApprovalResult> {
    const payload = await this.request<unknown>(
      'POST',
      `/v1/muse/approvals/${encodeURIComponent(approvalId)}/decide`,
      { body: { tenantId: this.tenantId, ownerId: this.ownerId, ...input } },
    );
    return payload as DecideApprovalResult;
  }

  async resumeHandoff(handoffId: string, input: ResumeHandoffInput = {}): Promise<ResumeHandoffResult> {
    const payload = await this.request<unknown>(
      'POST',
      `/v1/muse/handoffs/${encodeURIComponent(handoffId)}/resume`,
      { body: { tenantId: this.tenantId, ownerId: this.ownerId, ...input } },
    );
    return payload as ResumeHandoffResult;
  }

  // -- Voice ----------------------------------------------------------------

  async startVoiceSession(input: StartVoiceSessionInput = {}): Promise<VoiceSession> {
    const payload = await this.request<unknown>('POST', '/v1/muse/voice/sessions', {
      body: { tenantId: this.tenantId, ownerId: this.ownerId, ...input },
    });
    const root = asRecord(payload);
    return (root.session !== undefined ? root.session : payload) as VoiceSession;
  }

  async submitVoiceTurn(sessionId: string, input: SubmitVoiceTurnInput): Promise<SubmitVoiceTurnResult> {
    const payload = await this.request<unknown>(
      'POST',
      `/v1/muse/voice/sessions/${encodeURIComponent(sessionId)}/turn`,
      { body: { tenantId: this.tenantId, ownerId: this.ownerId, ...input } },
    );
    return payload as SubmitVoiceTurnResult;
  }

  async interruptVoiceSession(
    sessionId: string,
    input: InterruptVoiceSessionInput = {},
  ): Promise<VoiceSession> {
    const payload = await this.request<unknown>(
      'POST',
      `/v1/muse/voice/sessions/${encodeURIComponent(sessionId)}/interrupt`,
      { body: { tenantId: this.tenantId, ownerId: this.ownerId, ...input } },
    );
    const root = asRecord(payload);
    return (root.session !== undefined ? root.session : payload) as VoiceSession;
  }

  // -- Brain ----------------------------------------------------------------

  async getBrainFile(fileName: MarkdownBrainFileName): Promise<MarkdownBrainFile> {
    const payload = await this.request<unknown>(
      'GET',
      `/v1/muse/brain/${encodeURIComponent(fileName)}`,
      { query: { tenantId: this.tenantId, ownerId: this.ownerId } },
    );
    const root = asRecord(payload);
    return (root.file !== undefined ? root.file : payload) as MarkdownBrainFile;
  }
}
