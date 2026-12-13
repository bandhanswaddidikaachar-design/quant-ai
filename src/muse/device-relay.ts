// ============================================================================
// Quanti Muse — Multi-Device Hands Relay (100% clean-room, MIT)
// ----------------------------------------------------------------------------
// Zero external runtime dependencies. Tenant + owner isolation is enforced on
// every lookup and mutation. Destructive actions are gated behind single-use,
// HMAC-SHA256 signed approvals. Sensitive screens (passwords / OTP / CAPTCHA)
// are automatically paused into a human hand-off until the user resumes.
// ============================================================================

import { createHmac, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import { EventEmitter } from 'node:events';
import { QuantAiError } from '../errors.js';

// ----------------------------------------------------------------------------
// Public types
// ----------------------------------------------------------------------------

export type DevicePlatform = 'android' | 'ios' | 'desktop' | 'browser';

export type DeviceStatus = 'online' | 'busy' | 'handoff_waiting_user' | 'offline';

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

export type ApprovalScope = 'once' | 'this_chat' | 'always';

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
  sensitiveLabel?: string;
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
  tree: readonly AccessibilityNode[];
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
  allowedApps: readonly string[];
  capabilities: readonly string[];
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

export interface MuseRelayEvent {
  eventId: string;
  tenantId: string;
  ownerId: string;
  type: string;
  payload: Readonly<Record<string, unknown>>;
  createdAt: number;
}

// ----------------------------------------------------------------------------
// Input / result types
// ----------------------------------------------------------------------------

export interface PairDeviceInput {
  tenantId: string;
  ownerId: string;
  name: string;
  alias: string;
  platform: DevicePlatform;
  allowedApps?: readonly string[];
  capabilities?: readonly string[];
  batteryPct?: number;
  osVersion?: string;
}

export interface HeartbeatInput {
  tenantId: string;
  ownerId: string;
  deviceId: string;
  batteryPct?: number;
  status?: DeviceStatus;
  activeApp?: string;
}

export interface UpdateFrameInput {
  tenantId: string;
  ownerId: string;
  deviceId: string;
  width: number;
  height: number;
  activeApp: string;
  activeWindow?: string;
  imageDataUrl?: string;
  tree?: readonly AccessibilityNode[];
  lastTap?: TapRipple;
}

export interface DispatchCommandInput {
  tenantId: string;
  ownerId: string;
  deviceId: string;
  chatId?: string;
  sourceSurface?: string;
  kind: HandsActionKind;
  targetApp: string;
  detail: string;
  params?: Record<string, unknown>;
  sensitiveHint?: boolean;
}

export interface DispatchCommandResult {
  command: HandsCommand;
  approval?: MuseApprovalRecord;
  handoff?: UserHandoffRecord;
}

export interface CommandResultFrameInput {
  width: number;
  height: number;
  activeApp: string;
  activeWindow?: string;
  imageDataUrl?: string;
  tree?: readonly AccessibilityNode[];
  lastTap?: TapRipple;
}

export interface ReportCommandResultInput {
  tenantId: string;
  ownerId: string;
  deviceId: string;
  commandId: string;
  ok: boolean;
  result?: unknown;
  error?: string;
  frame?: CommandResultFrameInput;
}

export interface DecideApprovalInput {
  tenantId: string;
  ownerId: string;
  approvalId: string;
  decision: 'approve' | 'deny';
  scope?: ApprovalScope;
}

export interface DecideApprovalResult {
  approval: MuseApprovalRecord;
  command: HandsCommand;
}

export interface ResumeHandoffInput {
  tenantId: string;
  ownerId: string;
  handoffId: string;
  action?: 'resume' | 'cancel';
}

export interface ResumeHandoffResult {
  handoff: UserHandoffRecord;
  command: HandsCommand;
}

export interface QuantiDeviceRelayOptions {
  now?: () => Date;
  signingSecret?: string | Buffer;
  approvalTtlMs?: number;
}

// ----------------------------------------------------------------------------
// Constants
// ----------------------------------------------------------------------------

const ACTION_KINDS: ReadonlySet<string> = new Set<string>([
  'tap',
  'double_tap',
  'long_press',
  'swipe',
  'type',
  'back',
  'home',
  'recents',
  'open_app',
  'screenshot',
  'read_tree',
  'scroll',
  'shell_read',
  'shell_write',
  'delete',
  'send',
  'purchase',
  'pay',
  'permission_change',
  'install',
]);

const DESTRUCTIVE_KINDS: ReadonlySet<string> = new Set<string>([
  'delete',
  'send',
  'purchase',
  'pay',
  'permission_change',
  'install',
  'shell_write',
]);

const DEVICE_PLATFORMS: ReadonlySet<string> = new Set<string>([
  'android',
  'ios',
  'desktop',
  'browser',
]);

const DEVICE_STATUSES: ReadonlySet<string> = new Set<string>([
  'online',
  'busy',
  'handoff_waiting_user',
  'offline',
]);

const MENTION_ALIASES: ReadonlyMap<string, string> = new Map<string, string>([
  ['phone', 'phone'],
  ['iphone', 'iphone'],
  ['android', 'android'],
  ['pc', 'pc'],
  ['mac', 'mac'],
  ['browser', 'browser'],
]);

const ALIAS_PLATFORMS: Readonly<Record<string, readonly DevicePlatform[]>> = {
  phone: ['ios', 'android'],
  iphone: ['ios'],
  android: ['android'],
  pc: ['desktop'],
  mac: ['desktop'],
  desktop: ['desktop'],
  browser: ['browser'],
};

const DEFAULT_APPROVAL_TTL_MS = 120_000;
const MAX_RECENT_EVENTS = 500;
const MAX_COMMANDS_PER_OWNER = 500;
const MAX_DEVICES_PER_OWNER = 25;
const REDACTED_SENSITIVE_DETAIL = '[REDACTED: sensitive input — handed off to user]';

const SENSITIVE_PATTERN = /password|passcode|otp|verification code|one[- ]time code|captcha|cvv|\bpin\b/i;
const SENSITIVE_ID_PATTERN = /(?:^|[_:\-./])(password|passcode|pwd|otp|verification|captcha|cvv|pin|secret|token)(?:$|[_:\-./0-9])/i;

// ----------------------------------------------------------------------------
// Pure helpers
// ----------------------------------------------------------------------------

/**
 * Parses a leading device mention such as `@Phone ...`, `@PC ...`, `@Mac ...`,
 * `@Browser ...`, `@iPhone ...` or `@Android ...` (case-insensitive).
 */
export function parseDeviceMention(message: string): { alias: string | null; cleanedMessage: string } {
  const match = /^\s*@([A-Za-z]+)\b\s*/.exec(message);
  if (match === null) {
    return { alias: null, cleanedMessage: message };
  }
  const word = (match[1] ?? '').toLowerCase();
  const alias = MENTION_ALIASES.get(word);
  if (alias === undefined) {
    return { alias: null, cleanedMessage: message };
  }
  return { alias, cleanedMessage: message.slice(match[0].length) };
}

export interface ApprovalSignatureFields {
  approvalId: string;
  tenantId: string;
  ownerId: string;
  deviceId: string;
  commandId: string;
  chatId?: string;
  kind: HandsActionKind;
  targetApp: string;
  detail: string;
  expiresAt: number;
}

/**
 * Deterministic HMAC-SHA256 over the approval's immutable identifying fields.
 * Exposed so callers (and tests) can verify the server-issued signature without
 * ever reading the signing secret back out of the relay.
 */
export function computeApprovalSignature(
  secret: string | Buffer,
  fields: ApprovalSignatureFields,
): string {
  const key = typeof secret === 'string' ? Buffer.from(secret, 'utf8') : secret;
  const canonical = JSON.stringify([
    fields.approvalId,
    fields.tenantId,
    fields.ownerId,
    fields.deviceId,
    fields.commandId,
    fields.chatId ?? '',
    fields.kind,
    fields.targetApp,
    fields.detail,
    fields.expiresAt,
  ]);
  return createHmac('sha256', key).update(canonical, 'utf8').digest('hex');
}

function assertIdentity(tenantId: string, ownerId: string): void {
  if (typeof tenantId !== 'string' || tenantId.trim() === '') {
    throw new QuantAiError('tenantId is required', 400, 'INVALID_REQUEST');
  }
  if (typeof ownerId !== 'string' || ownerId.trim() === '') {
    throw new QuantAiError('ownerId is required', 400, 'INVALID_REQUEST');
  }
}

function safeEqualHex(a: string, b: string): boolean {
  if (!/^[0-9a-f]+$/i.test(a) || !/^[0-9a-f]+$/i.test(b)) return false;
  const left = Buffer.from(a, 'hex');
  const right = Buffer.from(b, 'hex');
  if (left.length === 0 || left.length !== right.length) return false;
  return timingSafeEqual(left, right);
}

function nodeTextLooksSensitive(value: string | undefined): boolean {
  return typeof value === 'string' && value !== '' && SENSITIVE_PATTERN.test(value);
}

/**
 * Server-side sensitive detection used during frame normalization. A node is
 * sensitive when it is flagged as a password, when a hardened client already
 * flagged it sensitive, or when its text/contentDescription looks like a
 * password / OTP / CAPTCHA / CVV / PIN. This keeps the relay safe even when an
 * unhardened companion client emits raw secrets.
 */
export function isSensitiveNode(node: AccessibilityNode): boolean {
  if (node.isPassword === true || node.sensitive === true) return true;
  if (typeof node.id === 'string' && node.id !== '' && (SENSITIVE_PATTERN.test(node.id) || SENSITIVE_ID_PATTERN.test(node.id))) {
    return true;
  }
  return nodeTextLooksSensitive(node.text) || nodeTextLooksSensitive(node.contentDesc);
}

function cloneNode(node: AccessibilityNode): AccessibilityNode {
  const copy: AccessibilityNode = {
    ...node,
    bounds: { ...node.bounds },
  };
  if (isSensitiveNode(node)) {
    const label = classifySensitiveLabel(node);
    copy.id = 'redacted-sensitive';
    copy.text = '';
    copy.contentDesc = '';
    copy.sensitive = true;
    if (label !== null) copy.sensitiveLabel = label;
  }
  return copy;
}

const SENSITIVE_PARAM_KEYS: ReadonlySet<string> = new Set<string>([
  'text',
  'value',
  'password',
  'otp',
]);

function stripSensitiveParams(
  params: Record<string, unknown> | undefined,
): Record<string, unknown> | undefined {
  if (params === undefined) return undefined;
  const stripped: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(params)) {
    if (SENSITIVE_PARAM_KEYS.has(key.toLowerCase())) continue;
    stripped[key] = value;
  }
  return stripped;
}

function cloneTree(tree: readonly AccessibilityNode[]): AccessibilityNode[] {
  return tree.map((node) => cloneNode(node));
}

function cloneTap(tap: TapRipple): TapRipple {
  return { ...tap };
}

function cloneFrame(frame: DeviceFrameSnapshot): DeviceFrameSnapshot {
  const copy: DeviceFrameSnapshot = {
    deviceId: frame.deviceId,
    width: frame.width,
    height: frame.height,
    capturedAt: frame.capturedAt,
    activeApp: frame.activeApp,
    tree: cloneTree(frame.tree),
  };
  if (frame.activeWindow !== undefined) copy.activeWindow = frame.activeWindow;
  if (frame.imageDataUrl !== undefined) copy.imageDataUrl = frame.imageDataUrl;
  if (frame.lastTap !== undefined) copy.lastTap = cloneTap(frame.lastTap);
  return copy;
}

function cloneDevice(device: PairedDevice): PairedDevice {
  const copy: PairedDevice = {
    deviceId: device.deviceId,
    tenantId: device.tenantId,
    ownerId: device.ownerId,
    name: device.name,
    alias: device.alias,
    platform: device.platform,
    status: device.status,
    allowedApps: [...device.allowedApps],
    capabilities: [...device.capabilities],
    pairedAt: device.pairedAt,
    lastHeartbeatAt: device.lastHeartbeatAt,
  };
  if (device.batteryPct !== undefined) copy.batteryPct = device.batteryPct;
  if (device.osVersion !== undefined) copy.osVersion = device.osVersion;
  if (device.latestFrame !== undefined) copy.latestFrame = cloneFrame(device.latestFrame);
  return copy;
}

function cloneCommand(command: HandsCommand): HandsCommand {
  const copy: HandsCommand = {
    commandId: command.commandId,
    tenantId: command.tenantId,
    ownerId: command.ownerId,
    deviceId: command.deviceId,
    sourceSurface: command.sourceSurface,
    kind: command.kind,
    targetApp: command.targetApp,
    detail: command.detail,
    status: command.status,
    createdAt: command.createdAt,
    updatedAt: command.updatedAt,
  };
  if (command.chatId !== undefined) copy.chatId = command.chatId;
  if (command.params !== undefined) copy.params = { ...command.params };
  if (command.approvalId !== undefined) copy.approvalId = command.approvalId;
  if (command.handoffId !== undefined) copy.handoffId = command.handoffId;
  if (command.result !== undefined) copy.result = command.result;
  if (command.error !== undefined) copy.error = command.error;
  return copy;
}

function cloneApproval(approval: MuseApprovalRecord): MuseApprovalRecord {
  const copy: MuseApprovalRecord = {
    approvalId: approval.approvalId,
    tenantId: approval.tenantId,
    ownerId: approval.ownerId,
    deviceId: approval.deviceId,
    commandId: approval.commandId,
    kind: approval.kind,
    targetApp: approval.targetApp,
    detail: approval.detail,
    reason: approval.reason,
    status: approval.status,
    signature: approval.signature,
    createdAt: approval.createdAt,
    expiresAt: approval.expiresAt,
  };
  if (approval.chatId !== undefined) copy.chatId = approval.chatId;
  if (approval.scope !== undefined) copy.scope = approval.scope;
  if (approval.decidedAt !== undefined) copy.decidedAt = approval.decidedAt;
  return copy;
}

function cloneHandoff(handoff: UserHandoffRecord): UserHandoffRecord {
  const copy: UserHandoffRecord = {
    handoffId: handoff.handoffId,
    tenantId: handoff.tenantId,
    ownerId: handoff.ownerId,
    deviceId: handoff.deviceId,
    commandId: handoff.commandId,
    reason: handoff.reason,
    detectedLabel: handoff.detectedLabel,
    status: handoff.status,
    createdAt: handoff.createdAt,
  };
  if (handoff.resumedAt !== undefined) copy.resumedAt = handoff.resumedAt;
  return copy;
}

function newerDevice(a: PairedDevice, b: PairedDevice): PairedDevice {
  if (a.lastHeartbeatAt !== b.lastHeartbeatAt) {
    return a.lastHeartbeatAt > b.lastHeartbeatAt ? a : b;
  }
  if (a.pairedAt !== b.pairedAt) {
    return a.pairedAt > b.pairedAt ? a : b;
  }
  return a.deviceId < b.deviceId ? a : b;
}

function byCreatedAt<T extends { createdAt: number }>(a: T, b: T): number {
  return a.createdAt - b.createdAt;
}

function classifySensitiveLabel(node: AccessibilityNode): string | null {
  if (typeof node.sensitiveLabel === 'string' && node.sensitiveLabel !== '') {
    return node.sensitiveLabel;
  }
  const haystack = [node.text, node.contentDesc, node.id].filter(
    (part): part is string => typeof part === 'string' && part !== '',
  ).join(' ');
  if (haystack === '') return null;
  if (/captcha/i.test(haystack)) return 'captcha challenge';
  if (/verification|one[- ]time|otp/i.test(haystack)) return 'one-time code field';
  if (/password|passcode|pwd/i.test(haystack)) return 'password field';
  if (/cvv|card security code/i.test(haystack)) return 'card security code field';
  if (/(?:^|[_:\-./\s])pin(?:$|[_:\-./\s0-9])/i.test(haystack)) return 'PIN field';
  return null;
}

interface ChatScopedGrant {
  tenantId: string;
  ownerId: string;
  deviceId: string;
  chatId: string;
  kind: HandsActionKind;
  targetApp: string;
}

interface AlwaysScopedGrant {
  tenantId: string;
  ownerId: string;
  deviceId: string;
  kind: HandsActionKind;
}

// ----------------------------------------------------------------------------
// Relay
// ----------------------------------------------------------------------------

/**
 * Quanti Muse device relay: the tenant-scoped control plane between the personal
 * agent and the user's paired Android / iOS / desktop / browser companions.
 */
export class QuantiDeviceRelay {
  private readonly devices = new Map<string, PairedDevice>();
  private readonly commands = new Map<string, HandsCommand>();
  private readonly approvals = new Map<string, MuseApprovalRecord>();
  private readonly handoffs = new Map<string, UserHandoffRecord>();
  private readonly chatGrants: ChatScopedGrant[] = [];
  private readonly alwaysGrants: AlwaysScopedGrant[] = [];
  private readonly events = new Map<string, MuseRelayEvent[]>();
  private readonly emitter = new EventEmitter();
  private readonly nowDate: () => Date;
  private readonly signingSecret: Buffer;
  private readonly approvalTtlMs: number;

  constructor(options: QuantiDeviceRelayOptions = {}) {
    this.nowDate = options.now ?? (() => new Date());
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
      typeof ttl === 'number' && Number.isFinite(ttl) && ttl > 0 ? ttl : DEFAULT_APPROVAL_TTL_MS;
    this.emitter.setMaxListeners(0);
  }

  // -- internal helpers -------------------------------------------------------

  private nowMs(): number {
    return this.nowDate().getTime();
  }

  private channelKey(tenantId: string, ownerId: string): string {
    return `${tenantId}::${ownerId}`;
  }

  private emitEvent(
    tenantId: string,
    ownerId: string,
    type: string,
    payload: Record<string, unknown>,
  ): MuseRelayEvent {
    const event: MuseRelayEvent = {
      eventId: `evt_${randomUUID()}`,
      tenantId,
      ownerId,
      type,
      payload: Object.freeze({ ...payload }),
      createdAt: this.nowMs(),
    };
    const key = this.channelKey(tenantId, ownerId);
    const log = this.events.get(key) ?? [];
    log.push(event);
    if (log.length > MAX_RECENT_EVENTS) {
      log.splice(0, log.length - MAX_RECENT_EVENTS);
    }
    this.events.set(key, log);
    this.emitter.emit(key, event);
    return event;
  }

  private requireDevice(tenantId: string, ownerId: string, deviceId: string): PairedDevice {
    assertIdentity(tenantId, ownerId);
    const device = this.devices.get(deviceId);
    if (device === undefined) {
      throw new QuantAiError('Device not found', 404, 'NOT_FOUND');
    }
    if (device.tenantId !== tenantId || device.ownerId !== ownerId) {
      throw new QuantAiError('Cross-tenant device access is forbidden', 403, 'FORBIDDEN');
    }
    return device;
  }

  private requireCommand(tenantId: string, ownerId: string, commandId: string): HandsCommand {
    const command = this.commands.get(commandId);
    if (command === undefined) {
      throw new QuantAiError('Command not found', 404, 'NOT_FOUND');
    }
    if (command.tenantId !== tenantId || command.ownerId !== ownerId) {
      throw new QuantAiError('Cross-tenant command access is forbidden', 403, 'FORBIDDEN');
    }
    return command;
  }

  private detectSensitive(
    device: PairedDevice,
    sensitiveHint: boolean | undefined,
  ): { reason: string; detectedLabel: string } | null {
    if (sensitiveHint === true) {
      return {
        reason: 'Caller flagged this command as sensitive input',
        detectedLabel: 'sensitive input',
      };
    }
    const tree = device.latestFrame?.tree ?? [];
    for (const node of tree) {
      const label = classifySensitiveLabel(node);
      if (node.isPassword === true || node.sensitive === true) {
        return {
          reason: 'Password or sensitive field discovered on the active screen',
          detectedLabel: label ?? 'password field',
        };
      }
      if (label !== null) {
        return {
          reason: 'Password, one-time code, or CAPTCHA field discovered on the active screen',
          detectedLabel: label,
        };
      }
    }
    return null;
  }

  private hasActiveGrant(input: {
    tenantId: string;
    ownerId: string;
    deviceId: string;
    chatId?: string;
    kind: HandsActionKind;
    targetApp: string;
  }): boolean {
    if (input.chatId !== undefined) {
      for (const grant of this.chatGrants) {
        if (
          grant.tenantId === input.tenantId &&
          grant.ownerId === input.ownerId &&
          grant.deviceId === input.deviceId &&
          grant.chatId === input.chatId &&
          grant.kind === input.kind &&
          grant.targetApp === input.targetApp
        ) {
          return true;
        }
      }
    }
    for (const grant of this.alwaysGrants) {
      if (
        grant.tenantId === input.tenantId &&
        grant.ownerId === input.ownerId &&
        grant.deviceId === input.deviceId &&
        grant.kind === input.kind
      ) {
        return true;
      }
    }
    return false;
  }

  private applyFrame(device: PairedDevice, input: CommandResultFrameInput | UpdateFrameInput): DeviceFrameSnapshot {
    const previous = device.latestFrame;
    const snapshot: DeviceFrameSnapshot = {
      deviceId: device.deviceId,
      width: input.width,
      height: input.height,
      capturedAt: this.nowMs(),
      activeApp: input.activeApp,
      tree: input.tree !== undefined
        ? cloneTree(input.tree)
        : previous !== undefined
          ? cloneTree(previous.tree)
          : [],
    };
    if (input.activeWindow !== undefined) snapshot.activeWindow = input.activeWindow;
    if (input.imageDataUrl !== undefined) snapshot.imageDataUrl = input.imageDataUrl;
    if (input.lastTap !== undefined) {
      snapshot.lastTap = cloneTap(input.lastTap);
    } else if (previous?.lastTap !== undefined) {
      snapshot.lastTap = cloneTap(previous.lastTap);
    }
    device.latestFrame = snapshot;
    device.lastHeartbeatAt = snapshot.capturedAt;
    this.emitEvent(device.tenantId, device.ownerId, 'device.frame', {
      deviceId: device.deviceId,
      activeApp: snapshot.activeApp,
      capturedAt: snapshot.capturedAt,
      nodeCount: snapshot.tree.length,
    });
    return cloneFrame(snapshot);
  }

  private anyRunningCommands(deviceId: string): boolean {
    for (const command of this.commands.values()) {
      if (command.deviceId === deviceId && command.status === 'running') return true;
    }
    return false;
  }

  private settleDeviceStatus(device: PairedDevice): void {
    if (this.anyRunningCommands(device.deviceId)) {
      device.status = 'busy';
      return;
    }
    device.status = device.status === 'offline' ? 'offline' : 'online';
  }

  private pruneCommandsForOwner(tenantId: string, ownerId: string): void {
    const owned: HandsCommand[] = [];
    for (const command of this.commands.values()) {
      if (command.tenantId === tenantId && command.ownerId === ownerId) {
        owned.push(command);
      }
    }
    if (owned.length <= MAX_COMMANDS_PER_OWNER) return;
    owned.sort((a, b) => {
      const delta = a.createdAt - b.createdAt;
      if (delta !== 0) return delta;
      return a.commandId < b.commandId ? -1 : a.commandId > b.commandId ? 1 : 0;
    });
    const excess = owned.length - MAX_COMMANDS_PER_OWNER;
    for (let index = 0; index < excess; index += 1) {
      const oldest = owned[index];
      if (oldest !== undefined) this.commands.delete(oldest.commandId);
    }
  }

  // -- pairing / presence -----------------------------------------------------

  pairDevice(input: PairDeviceInput): PairedDevice {
    assertIdentity(input.tenantId, input.ownerId);
    if (typeof input.name !== 'string' || input.name.trim() === '') {
      throw new QuantAiError('Device name is required', 400, 'INVALID_REQUEST');
    }
    const alias = typeof input.alias === 'string' ? input.alias.trim().toLowerCase() : '';
    if (alias === '') {
      throw new QuantAiError('Device alias is required', 400, 'INVALID_REQUEST');
    }
    if (!DEVICE_PLATFORMS.has(input.platform)) {
      throw new QuantAiError('Unsupported device platform', 400, 'INVALID_REQUEST');
    }
    const allowedApps = input.allowedApps !== undefined ? [...input.allowedApps] : [];
    if (input.platform === 'android' && allowedApps.length === 0) {
      throw new QuantAiError(
        'Android devices require an explicit non-empty allowedApps allowlist',
        400,
        'INVALID_REQUEST',
      );
    }

    let ownedDevices = 0;
    for (const existing of this.devices.values()) {
      if (existing.tenantId === input.tenantId && existing.ownerId === input.ownerId) {
        ownedDevices += 1;
      }
    }
    if (ownedDevices >= MAX_DEVICES_PER_OWNER) {
      throw new QuantAiError(
        `Paired device limit reached (${MAX_DEVICES_PER_OWNER} per tenant/owner)`,
        400,
        'INVALID_REQUEST',
      );
    }

    const now = this.nowMs();
    const device: PairedDevice = {
      deviceId: `dev_${randomUUID()}`,
      tenantId: input.tenantId,
      ownerId: input.ownerId,
      name: input.name,
      alias,
      platform: input.platform,
      status: 'online',
      allowedApps,
      capabilities: input.capabilities !== undefined ? [...input.capabilities] : [],
      pairedAt: now,
      lastHeartbeatAt: now,
    };
    if (input.batteryPct !== undefined) device.batteryPct = input.batteryPct;
    if (input.osVersion !== undefined) device.osVersion = input.osVersion;

    this.devices.set(device.deviceId, device);
    this.emitEvent(input.tenantId, input.ownerId, 'device.paired', {
      deviceId: device.deviceId,
      alias: device.alias,
      platform: device.platform,
      name: device.name,
    });
    return cloneDevice(device);
  }

  heartbeat(input: HeartbeatInput): PairedDevice {
    const device = this.requireDevice(input.tenantId, input.ownerId, input.deviceId);
    if (input.status !== undefined && !DEVICE_STATUSES.has(input.status)) {
      throw new QuantAiError('Unsupported device status', 400, 'INVALID_REQUEST');
    }
    if (input.status !== undefined) {
      device.status = input.status;
    }
    if (input.batteryPct !== undefined) {
      device.batteryPct = input.batteryPct;
    }
    device.lastHeartbeatAt = this.nowMs();
    if (input.activeApp !== undefined && device.latestFrame !== undefined) {
      device.latestFrame.activeApp = input.activeApp;
    }
    this.emitEvent(device.tenantId, device.ownerId, 'device.heartbeat', {
      deviceId: device.deviceId,
      status: device.status,
      batteryPct: device.batteryPct ?? null,
    });
    return cloneDevice(device);
  }

  updateFrame(input: UpdateFrameInput): DeviceFrameSnapshot {
    const device = this.requireDevice(input.tenantId, input.ownerId, input.deviceId);
    if (!(input.width > 0) || !(input.height > 0)) {
      throw new QuantAiError('Frame width and height must be positive', 400, 'INVALID_REQUEST');
    }
    if (typeof input.activeApp !== 'string' || input.activeApp.trim() === '') {
      throw new QuantAiError('activeApp is required', 400, 'INVALID_REQUEST');
    }
    return this.applyFrame(device, input);
  }

  listDevices(tenantId: string, ownerId: string): PairedDevice[] {
    assertIdentity(tenantId, ownerId);
    const result: PairedDevice[] = [];
    for (const device of this.devices.values()) {
      if (device.tenantId === tenantId && device.ownerId === ownerId) {
        result.push(cloneDevice(device));
      }
    }
    result.sort((a, b) => {
      if (a.pairedAt !== b.pairedAt) return a.pairedAt - b.pairedAt;
      return a.deviceId < b.deviceId ? -1 : a.deviceId > b.deviceId ? 1 : 0;
    });
    return result;
  }

  resolveDeviceByAlias(tenantId: string, ownerId: string, alias: string): PairedDevice | null {
    assertIdentity(tenantId, ownerId);
    const normalized = typeof alias === 'string' ? alias.trim().toLowerCase().replace(/^@/, '') : '';
    if (normalized === '') return null;

    const owned: PairedDevice[] = [];
    for (const device of this.devices.values()) {
      if (device.tenantId === tenantId && device.ownerId === ownerId) {
        owned.push(device);
      }
    }

    const exact = owned.filter((device) => device.alias === normalized);
    if (exact.length > 0) {
      return cloneDevice(exact.reduce((best, current) => newerDevice(best, current)));
    }

    const platforms = ALIAS_PLATFORMS[normalized];
    if (platforms === undefined) return null;
    const fallback = owned.filter((device) => platforms.includes(device.platform));
    if (fallback.length === 0) return null;
    return cloneDevice(fallback.reduce((best, current) => newerDevice(best, current)));
  }

  // -- command dispatch -------------------------------------------------------

  dispatchCommand(input: DispatchCommandInput): DispatchCommandResult {
    const device = this.requireDevice(input.tenantId, input.ownerId, input.deviceId);
    assertIdentity(input.tenantId, input.ownerId);
    if (!ACTION_KINDS.has(input.kind)) {
      throw new QuantAiError('Unsupported action kind', 400, 'INVALID_REQUEST');
    }
    if (typeof input.detail !== 'string') {
      throw new QuantAiError('detail must be a string', 400, 'INVALID_REQUEST');
    }
    if (typeof input.targetApp !== 'string') {
      throw new QuantAiError('targetApp must be a string', 400, 'INVALID_REQUEST');
    }

    if (device.platform === 'android') {
      if (device.allowedApps.length === 0) {
        throw new QuantAiError(
          'Android devices require an explicit non-empty allowedApps allowlist',
          403,
          'FORBIDDEN',
        );
      }
      if (input.targetApp !== '' && !device.allowedApps.includes(input.targetApp)) {
        throw new QuantAiError(
          `Android app "${input.targetApp}" is not in the device allowlist`,
          403,
          'FORBIDDEN',
        );
      }
    }

    const now = this.nowMs();

    // 1) Sensitive screens always win. Detect BEFORE the command is persisted so
    //    no password / OTP secret ever enters command history or event logs.
    const sensitive = this.detectSensitive(device, input.sensitiveHint);

    const command: HandsCommand = {
      commandId: `cmd_${randomUUID()}`,
      tenantId: input.tenantId,
      ownerId: input.ownerId,
      deviceId: device.deviceId,
      sourceSurface: input.sourceSurface ?? 'unknown',
      kind: input.kind,
      targetApp: input.targetApp,
      detail: sensitive !== null ? REDACTED_SENSITIVE_DETAIL : input.detail,
      status: 'queued',
      createdAt: now,
      updatedAt: now,
    };
    if (input.chatId !== undefined) command.chatId = input.chatId;
    if (sensitive === null && input.params !== undefined) {
      const sanitized = stripSensitiveParams(input.params);
      if (sanitized !== undefined) command.params = sanitized;
    }
    this.commands.set(command.commandId, command);
    this.pruneCommandsForOwner(input.tenantId, input.ownerId);

    if (sensitive !== null) {
      const handoffId = `hof_${randomUUID()}`;
      command.status = 'handoff_waiting_user';
      command.handoffId = handoffId;
      command.updatedAt = now;
      const handoff: UserHandoffRecord = {
        handoffId,
        tenantId: input.tenantId,
        ownerId: input.ownerId,
        deviceId: device.deviceId,
        commandId: command.commandId,
        reason: sensitive.reason,
        detectedLabel: sensitive.detectedLabel,
        status: 'waiting_user',
        createdAt: now,
      };
      this.handoffs.set(handoffId, handoff);
      device.status = 'handoff_waiting_user';
      this.emitEvent(input.tenantId, input.ownerId, 'handoff.required', {
        handoffId,
        commandId: command.commandId,
        deviceId: device.deviceId,
        detectedLabel: sensitive.detectedLabel,
      });
      return { command: cloneCommand(command), handoff: cloneHandoff(handoff) };
    }

    // 2) Destructive actions require an approval unless a scoped grant exists.
    if (DESTRUCTIVE_KINDS.has(input.kind) && !this.hasActiveGrant({
      tenantId: input.tenantId,
      ownerId: input.ownerId,
      deviceId: device.deviceId,
      chatId: input.chatId,
      kind: input.kind,
      targetApp: input.targetApp,
    })) {
      const approvalId = `apv_${randomUUID()}.${randomBytes(16).toString('hex')}`;
      const expiresAt = now + this.approvalTtlMs;
      const approval: MuseApprovalRecord = {
        approvalId,
        tenantId: input.tenantId,
        ownerId: input.ownerId,
        deviceId: device.deviceId,
        commandId: command.commandId,
        kind: input.kind,
        targetApp: input.targetApp,
        detail: input.detail,
        reason: `Destructive action "${input.kind}" requires explicit user approval`,
        status: 'pending',
        signature: '',
        createdAt: now,
        expiresAt,
      };
      if (input.chatId !== undefined) approval.chatId = input.chatId;
      approval.signature = computeApprovalSignature(this.signingSecret, approval);
      this.approvals.set(approvalId, approval);
      command.status = 'pending_approval';
      command.approvalId = approvalId;
      command.updatedAt = now;
      if (device.status !== 'offline') device.status = 'busy';
      this.emitEvent(input.tenantId, input.ownerId, 'command.pending_approval', {
        commandId: command.commandId,
        deviceId: device.deviceId,
        approvalId,
        kind: command.kind,
        targetApp: command.targetApp,
      });
      return { command: cloneCommand(command), approval: cloneApproval(approval) };
    }

    // 3) Safe (or pre-approved) action: queue for the companion to pull.
    this.emitEvent(input.tenantId, input.ownerId, 'command.queued', {
      commandId: command.commandId,
      deviceId: device.deviceId,
      kind: command.kind,
      targetApp: command.targetApp,
    });
    return { command: cloneCommand(command) };
  }

  pollQueuedCommands(tenantId: string, ownerId: string, deviceId: string): HandsCommand[] {
    const device = this.requireDevice(tenantId, ownerId, deviceId);
    const now = this.nowMs();
    const claimed: HandsCommand[] = [];
    for (const command of this.commands.values()) {
      if (
        command.tenantId === tenantId &&
        command.ownerId === ownerId &&
        command.deviceId === deviceId &&
        command.status === 'queued'
      ) {
        command.status = 'running';
        command.updatedAt = now;
        claimed.push(command);
      }
    }
    if (claimed.length > 0 && device.status !== 'offline') {
      device.status = 'busy';
      for (const command of claimed) {
        this.emitEvent(tenantId, ownerId, 'command.running', {
          commandId: command.commandId,
          deviceId,
          kind: command.kind,
        });
      }
    }
    claimed.sort((a, b) => {
      const delta = byCreatedAt(a, b);
      if (delta !== 0) return delta;
      return a.commandId < b.commandId ? -1 : a.commandId > b.commandId ? 1 : 0;
    });
    return claimed.map((command) => cloneCommand(command));
  }

  reportCommandResult(input: ReportCommandResultInput): HandsCommand {
    const device = this.requireDevice(input.tenantId, input.ownerId, input.deviceId);
    const command = this.requireCommand(input.tenantId, input.ownerId, input.commandId);
    if (command.deviceId !== input.deviceId) {
      throw new QuantAiError('Command does not belong to this device', 400, 'INVALID_REQUEST');
    }
    if (command.status !== 'running') {
      throw new QuantAiError('Command is not currently running', 409, 'CONFLICT');
    }

    const now = this.nowMs();
    command.status = input.ok ? 'completed' : 'failed';
    command.updatedAt = now;
    if (input.ok) {
      if (input.result !== undefined) command.result = input.result;
    } else {
      command.error = input.error !== undefined && input.error !== ''
        ? input.error
        : 'Command failed on the device';
    }
    if (input.frame !== undefined) {
      this.applyFrame(device, input.frame);
    }
    this.settleDeviceStatus(device);
    this.emitEvent(input.tenantId, input.ownerId, input.ok ? 'command.completed' : 'command.failed', {
      commandId: command.commandId,
      deviceId: device.deviceId,
      kind: command.kind,
    });
    return cloneCommand(command);
  }

  listCommands(tenantId: string, ownerId: string, deviceId?: string): HandsCommand[] {
    assertIdentity(tenantId, ownerId);
    const result: HandsCommand[] = [];
    for (const command of this.commands.values()) {
      if (command.tenantId !== tenantId || command.ownerId !== ownerId) continue;
      if (deviceId !== undefined && command.deviceId !== deviceId) continue;
      result.push(cloneCommand(command));
    }
    result.sort((a, b) => {
      const delta = byCreatedAt(a, b);
      if (delta !== 0) return delta;
      return a.commandId < b.commandId ? -1 : a.commandId > b.commandId ? 1 : 0;
    });
    return result;
  }

  // -- approvals --------------------------------------------------------------

  listApprovals(
    tenantId: string,
    ownerId: string,
    status?: MuseApprovalRecord['status'],
  ): MuseApprovalRecord[] {
    assertIdentity(tenantId, ownerId);
    const result: MuseApprovalRecord[] = [];
    for (const approval of this.approvals.values()) {
      if (approval.tenantId !== tenantId || approval.ownerId !== ownerId) continue;
      if (status !== undefined && approval.status !== status) continue;
      result.push(cloneApproval(approval));
    }
    result.sort((a, b) => {
      const delta = byCreatedAt(a, b);
      if (delta !== 0) return delta;
      return a.approvalId < b.approvalId ? -1 : a.approvalId > b.approvalId ? 1 : 0;
    });
    return result;
  }

  decideApproval(input: DecideApprovalInput): DecideApprovalResult {
    assertIdentity(input.tenantId, input.ownerId);
    if (input.decision !== 'approve' && input.decision !== 'deny') {
      throw new QuantAiError('decision must be "approve" or "deny"', 400, 'INVALID_REQUEST');
    }
    if (input.scope !== undefined && input.scope !== 'once' && input.scope !== 'this_chat' && input.scope !== 'always') {
      throw new QuantAiError('Unsupported approval scope', 400, 'INVALID_REQUEST');
    }

    const approval = this.approvals.get(input.approvalId);
    if (approval === undefined) {
      throw new QuantAiError('Approval record not found', 404, 'NOT_FOUND');
    }
    if (approval.tenantId !== input.tenantId || approval.ownerId !== input.ownerId) {
      throw new QuantAiError('Cross-tenant approval access is forbidden', 403, 'FORBIDDEN');
    }

    const expected = computeApprovalSignature(this.signingSecret, approval);
    if (!safeEqualHex(expected, approval.signature)) {
      throw new QuantAiError('Approval token could not be verified', 400, 'INVALID_REQUEST');
    }

    if (approval.status === 'expired') {
      throw new QuantAiError('Approval has expired', 410, 'APPROVAL_EXPIRED');
    }
    if (approval.status !== 'pending') {
      throw new QuantAiError('Approval has already been decided', 409, 'APPROVAL_ALREADY_DECIDED');
    }
    const now = this.nowMs();
    if (now > approval.expiresAt) {
      approval.status = 'expired';
      this.emitEvent(input.tenantId, input.ownerId, 'approval.expired', {
        approvalId: approval.approvalId,
        commandId: approval.commandId,
      });
      throw new QuantAiError('Approval has expired', 410, 'APPROVAL_EXPIRED');
    }

    const command = this.requireCommand(input.tenantId, input.ownerId, approval.commandId);
    if (command.status !== 'pending_approval') {
      throw new QuantAiError('Command is not awaiting approval', 409, 'CONFLICT');
    }
    const device = this.requireDevice(input.tenantId, input.ownerId, approval.deviceId);

    approval.decidedAt = now;

    if (input.decision === 'deny') {
      approval.status = 'denied';
      command.status = 'denied';
      command.updatedAt = now;
      device.status = device.status === 'offline' ? 'offline' : 'online';
      this.emitEvent(input.tenantId, input.ownerId, 'approval.decided', {
        approvalId: approval.approvalId,
        commandId: command.commandId,
        decision: 'deny',
      });
      return { approval: cloneApproval(approval), command: cloneCommand(command) };
    }

    const scope: ApprovalScope = input.scope ?? 'once';
    approval.status = 'approved';
    approval.scope = scope;
    command.status = 'queued';
    command.updatedAt = now;
    device.status = device.status === 'offline' ? 'offline' : 'online';

    if (scope === 'this_chat' && approval.chatId !== undefined) {
      this.chatGrants.push({
        tenantId: approval.tenantId,
        ownerId: approval.ownerId,
        deviceId: approval.deviceId,
        chatId: approval.chatId,
        kind: approval.kind,
        targetApp: approval.targetApp,
      });
    } else if (scope === 'always') {
      this.alwaysGrants.push({
        tenantId: approval.tenantId,
        ownerId: approval.ownerId,
        deviceId: approval.deviceId,
        kind: approval.kind,
      });
    }

    this.emitEvent(input.tenantId, input.ownerId, 'approval.decided', {
      approvalId: approval.approvalId,
      commandId: command.commandId,
      decision: 'approve',
      scope,
    });
    return { approval: cloneApproval(approval), command: cloneCommand(command) };
  }

  // -- hand-offs --------------------------------------------------------------

  listHandoffs(tenantId: string, ownerId: string): UserHandoffRecord[] {
    assertIdentity(tenantId, ownerId);
    const result: UserHandoffRecord[] = [];
    for (const handoff of this.handoffs.values()) {
      if (handoff.tenantId === tenantId && handoff.ownerId === ownerId) {
        result.push(cloneHandoff(handoff));
      }
    }
    result.sort((a, b) => {
      const delta = byCreatedAt(a, b);
      if (delta !== 0) return delta;
      return a.handoffId < b.handoffId ? -1 : a.handoffId > b.handoffId ? 1 : 0;
    });
    return result;
  }

  resumeHandoff(input: ResumeHandoffInput): ResumeHandoffResult {
    assertIdentity(input.tenantId, input.ownerId);
    const action = input.action ?? 'resume';
    if (action !== 'resume' && action !== 'cancel') {
      throw new QuantAiError('action must be "resume" or "cancel"', 400, 'INVALID_REQUEST');
    }
    const handoff = this.handoffs.get(input.handoffId);
    if (handoff === undefined) {
      throw new QuantAiError('Hand-off record not found', 404, 'NOT_FOUND');
    }
    if (handoff.tenantId !== input.tenantId || handoff.ownerId !== input.ownerId) {
      throw new QuantAiError('Cross-tenant hand-off access is forbidden', 403, 'FORBIDDEN');
    }

    const command = this.requireCommand(input.tenantId, input.ownerId, handoff.commandId);
    const device = this.requireDevice(input.tenantId, input.ownerId, handoff.deviceId);

    if (handoff.status !== 'waiting_user') {
      throw new QuantAiError('Hand-off has already been resolved', 409, 'CONFLICT');
    }
    if (command.status !== 'handoff_waiting_user') {
      throw new QuantAiError('Command is not waiting for a hand-off', 409, 'CONFLICT');
    }

    const now = this.nowMs();
    handoff.resumedAt = now;
    if (action === 'resume') {
      handoff.status = 'resumed';
      command.status = 'queued';
      command.updatedAt = now;
      device.status = device.status === 'offline' ? 'offline' : 'online';
      this.emitEvent(input.tenantId, input.ownerId, 'handoff.resumed', {
        handoffId: handoff.handoffId,
        commandId: command.commandId,
        deviceId: device.deviceId,
      });
    } else {
      handoff.status = 'cancelled';
      command.status = 'denied';
      command.error = 'Hand-off cancelled by the user';
      command.updatedAt = now;
      device.status = device.status === 'offline' ? 'offline' : 'online';
      this.emitEvent(input.tenantId, input.ownerId, 'handoff.cancelled', {
        handoffId: handoff.handoffId,
        commandId: command.commandId,
        deviceId: device.deviceId,
      });
    }

    return { handoff: cloneHandoff(handoff), command: cloneCommand(command) };
  }

  // -- events -----------------------------------------------------------------

  subscribe(
    tenantId: string,
    ownerId: string,
    listener: (event: MuseRelayEvent) => void,
  ): () => void {
    assertIdentity(tenantId, ownerId);
    const key = this.channelKey(tenantId, ownerId);
    const wrapped = (event: MuseRelayEvent): void => {
      try {
        listener(event);
      } catch {
        // A misbehaving SSE listener must never break the relay.
      }
    };
    this.emitter.on(key, wrapped);
    return () => {
      this.emitter.off(key, wrapped);
    };
  }

  getRecentEvents(tenantId: string, ownerId: string, limit?: number): MuseRelayEvent[] {
    assertIdentity(tenantId, ownerId);
    const requested = limit !== undefined && Number.isFinite(limit) ? Math.floor(limit) : 50;
    const bounded = Math.min(MAX_RECENT_EVENTS, Math.max(1, requested));
    const log = this.events.get(this.channelKey(tenantId, ownerId)) ?? [];
    return log.slice(Math.max(0, log.length - bounded)).map((event) => ({
      ...event,
      payload: Object.freeze({ ...event.payload }),
    }));
  }
}
