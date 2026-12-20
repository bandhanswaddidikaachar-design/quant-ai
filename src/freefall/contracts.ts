// ============================================================================
// Quanty Free Fall — FF-01 Core Contracts (clean-room, MIT)
// ----------------------------------------------------------------------------
// Pure, zero-external-dependency schemas + hand-written validators for runs,
// steps, SSE events, Flight Path timeline entries, and the hash-chained Black
// Box event log. Real crypto comes from `node:crypto` (SHA-256 only here; HMAC
// approval tickets live in `policy-gate.ts`).
// ============================================================================

import { createHash } from 'node:crypto';

// ----------------------------------------------------------------------------
// Errors
// ----------------------------------------------------------------------------

export type FreeFallErrorCode =
  | 'INVALID_CONTRACT'
  | 'INVALID_TRANSITION'
  | 'POLICY_DENIED'
  | 'UNKNOWN_TOOL'
  | 'TICKET_INVALID'
  | 'TICKET_EXPIRED'
  | 'TICKET_REPLAYED'
  | 'TICKET_FORBIDDEN'
  | 'TICKET_REVOKED'
  | 'BUDGET_EXHAUSTED'
  | 'RUN_NOT_ACTIVE'
  | 'INVALID_CLOCK';

export class FreeFallError extends Error {
  public readonly code: FreeFallErrorCode;
  public readonly statusCode: number;
  public readonly details?: Readonly<Record<string, unknown>>;

  constructor(
    code: FreeFallErrorCode,
    message: string,
    statusCode: number,
    details?: Record<string, unknown>,
  ) {
    super(message);
    this.name = 'FreeFallError';
    this.code = code;
    this.statusCode = statusCode;
    if (details !== undefined) {
      this.details = Object.freeze({ ...details });
    }
  }
}

// ----------------------------------------------------------------------------
// Enumerations (allowlists)
// ----------------------------------------------------------------------------

export const PERMISSION_TIERS = ['read_only', 'workspace', 'destructive'] as const;
export type PermissionTier = (typeof PERMISSION_TIERS)[number];

export const RISK_CLASSES = ['read', 'write', 'destructive'] as const;
export type RiskClass = (typeof RISK_CLASSES)[number];

export const ACTION_KINDS = [
  'read',
  'write',
  'delete',
  'send',
  'purchase',
  'permission_change',
  'install',
  'publish',
] as const;
export type ActionKind = (typeof ACTION_KINDS)[number];

export const DESTRUCTIVE_ACTION_KINDS: ReadonlySet<ActionKind> = new Set<ActionKind>([
  'delete',
  'send',
  'purchase',
  'permission_change',
  'install',
  'publish',
]);

export const DROP_ZONES = ['cloud_workspace', 'browser', 'quantos_apps', 'paired_device'] as const;
export type DropZone = (typeof DROP_ZONES)[number];

export const MODEL_TIERS = ['crust', 'mantle', 'core'] as const;
export type ModelTier = (typeof MODEL_TIERS)[number];

export const RUN_STATUSES = [
  'created',
  'running',
  'paused',
  'completed',
  'failed',
  'killed',
] as const;
export type RunStatus = (typeof RUN_STATUSES)[number];

export const TERMINAL_RUN_STATUSES: ReadonlySet<RunStatus> = new Set<RunStatus>([
  'completed',
  'failed',
  'killed',
]);

export const STEP_STATUSES = [
  'queued',
  'running',
  'done',
  'failed',
  'skipped',
  'blocked_on_approval',
] as const;
export type StepStatus = (typeof STEP_STATUSES)[number];

export const STEP_KINDS = ['plan', 'tool_call', 'approval', 'artifact', 'steer', 'note'] as const;
export type StepKind = (typeof STEP_KINDS)[number];

export const APPROVAL_SCOPES = ['once', 'run'] as const;
export type FreeFallApprovalScope = (typeof APPROVAL_SCOPES)[number];

/** SSE / Black Box event vocabulary (v1). */
export const FREEFALL_EVENT_TYPES = [
  'run.created',
  'run.started',
  'step.started',
  'step.live',
  'approval.requested',
  'approval.resolved',
  'run.paused',
  'run.resumed',
  'run.steered',
  'budget.warning',
  'budget.exhausted',
  'run.completed',
  'run.failed',
  'run.killed',
] as const;
export type FreeFallEventType = (typeof FREEFALL_EVENT_TYPES)[number];

export const FREEFALL_EVENT_TYPE_SET: ReadonlySet<string> = new Set<string>(FREEFALL_EVENT_TYPES);

export const FLIGHT_PATH_CATEGORIES = ['run', 'step', 'approval', 'steer', 'budget'] as const;
export type FlightPathCategory = (typeof FLIGHT_PATH_CATEGORIES)[number];

// ----------------------------------------------------------------------------
// Schema interfaces
// ----------------------------------------------------------------------------

export interface FreeFallBudgetCaps {
  readonly maxTokens: number;
  readonly maxSpendUsd: number;
  readonly maxSteps: number;
  readonly maxWallClockMs: number;
}

export interface FreeFallUsage {
  readonly tokens: number;
  readonly spendUsd: number;
  readonly steps: number;
  readonly elapsedMs: number;
}

export interface FreeFallRun {
  readonly runId: string;
  readonly tenantId: string;
  readonly ownerId: string;
  readonly goal: string;
  readonly dropZone: DropZone;
  readonly tier: PermissionTier;
  readonly modelTier: ModelTier;
  readonly status: RunStatus;
  readonly caps: FreeFallBudgetCaps;
  readonly createdAt: number;
  readonly startedAt?: number;
  readonly endedAt?: number;
  readonly parentRunId?: string;
}

export interface FreeFallStep {
  readonly stepId: string;
  readonly runId: string;
  readonly parentStepId?: string;
  readonly seq: number;
  readonly kind: StepKind;
  readonly title: string;
  readonly status: StepStatus;
  readonly risk: RiskClass;
  readonly toolName?: string;
  readonly target?: string;
  readonly payloadDigestSha256?: string;
  readonly inputTokens?: number;
  readonly outputTokens?: number;
  readonly spendUsd?: number;
  readonly startedAt?: number;
  readonly endedAt?: number;
  readonly errorCode?: string;
}

export type FreeFallEventPayload = Readonly<Record<string, unknown>>;

export interface FreeFallEvent<P extends FreeFallEventPayload = FreeFallEventPayload> {
  readonly seq: number;
  readonly runId: string;
  readonly ts: number;
  readonly type: FreeFallEventType;
  readonly payload: P;
}

export interface BlackBoxRecord<P extends FreeFallEventPayload = FreeFallEventPayload>
  extends FreeFallEvent<P> {
  readonly prevHash: string;
  readonly hash: string;
}

export const GENESIS_HASH = '0'.repeat(64);
export const SHA256_HEX_PATTERN = /^[0-9a-f]{64}$/;

// ----------------------------------------------------------------------------
// Low-level guards
// ----------------------------------------------------------------------------

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0;
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

function isNonNegativeFinite(value: unknown): value is number {
  return isFiniteNumber(value) && value >= 0;
}

function isNonNegativeInteger(value: unknown): value is number {
  return isFiniteNumber(value) && Number.isInteger(value) && value >= 0;
}

function invalid(message: string, path?: string): never {
  throw new FreeFallError(
    'INVALID_CONTRACT',
    path !== undefined ? `${path}: ${message}` : message,
    400,
    path !== undefined ? { path } : undefined,
  );
}

export function assertPermissionTier(value: unknown, path = 'tier'): PermissionTier {
  if (typeof value !== 'string' || !(PERMISSION_TIERS as readonly string[]).includes(value)) {
    return invalid(`must be one of ${PERMISSION_TIERS.join(', ')}`, path);
  }
  return value as PermissionTier;
}

export function assertRiskClass(value: unknown, path = 'risk'): RiskClass {
  if (typeof value !== 'string' || !(RISK_CLASSES as readonly string[]).includes(value)) {
    return invalid(`must be one of ${RISK_CLASSES.join(', ')}`, path);
  }
  return value as RiskClass;
}

export function assertActionKind(value: unknown, path = 'actionKind'): ActionKind {
  if (typeof value !== 'string' || !(ACTION_KINDS as readonly string[]).includes(value)) {
    return invalid(`must be one of ${ACTION_KINDS.join(', ')}`, path);
  }
  return value as ActionKind;
}

export function assertDropZone(value: unknown, path = 'dropZone'): DropZone {
  if (typeof value !== 'string' || !(DROP_ZONES as readonly string[]).includes(value)) {
    return invalid(`must be one of ${DROP_ZONES.join(', ')}`, path);
  }
  return value as DropZone;
}

export function assertModelTier(value: unknown, path = 'modelTier'): ModelTier {
  if (typeof value !== 'string' || !(MODEL_TIERS as readonly string[]).includes(value)) {
    return invalid(`must be one of ${MODEL_TIERS.join(', ')}`, path);
  }
  return value as ModelTier;
}

export function assertRunStatus(value: unknown, path = 'status'): RunStatus {
  if (typeof value !== 'string' || !(RUN_STATUSES as readonly string[]).includes(value)) {
    return invalid(`must be one of ${RUN_STATUSES.join(', ')}`, path);
  }
  return value as RunStatus;
}

export function assertStepStatus(value: unknown, path = 'status'): StepStatus {
  if (typeof value !== 'string' || !(STEP_STATUSES as readonly string[]).includes(value)) {
    return invalid(`must be one of ${STEP_STATUSES.join(', ')}`, path);
  }
  return value as StepStatus;
}

export function assertStepKind(value: unknown, path = 'kind'): StepKind {
  if (typeof value !== 'string' || !(STEP_KINDS as readonly string[]).includes(value)) {
    return invalid(`must be one of ${STEP_KINDS.join(', ')}`, path);
  }
  return value as StepKind;
}

export function assertEventType(value: unknown, path = 'type'): FreeFallEventType {
  if (typeof value !== 'string' || !FREEFALL_EVENT_TYPE_SET.has(value)) {
    return invalid(`must be a Free Fall event type`, path);
  }
  return value as FreeFallEventType;
}

export function assertApprovalScope(value: unknown, path = 'scope'): FreeFallApprovalScope {
  if (typeof value !== 'string' || !(APPROVAL_SCOPES as readonly string[]).includes(value)) {
    return invalid(`must be one of ${APPROVAL_SCOPES.join(', ')}`, path);
  }
  return value as FreeFallApprovalScope;
}

// ----------------------------------------------------------------------------
// Validators
// ----------------------------------------------------------------------------

export function validateBudgetCaps(value: unknown, path = 'caps'): FreeFallBudgetCaps {
  if (!isPlainRecord(value)) return invalid('must be an object', path);
  const maxTokens = value.maxTokens;
  const maxSpendUsd = value.maxSpendUsd;
  const maxSteps = value.maxSteps;
  const maxWallClockMs = value.maxWallClockMs;
  if (!isFiniteNumber(maxTokens) || !Number.isInteger(maxTokens) || maxTokens <= 0) {
    return invalid('maxTokens must be a positive integer', `${path}.maxTokens`);
  }
  if (!isFiniteNumber(maxSpendUsd) || maxSpendUsd <= 0) {
    return invalid('maxSpendUsd must be a positive finite number', `${path}.maxSpendUsd`);
  }
  if (!isFiniteNumber(maxSteps) || !Number.isInteger(maxSteps) || maxSteps <= 0) {
    return invalid('maxSteps must be a positive integer', `${path}.maxSteps`);
  }
  if (!isFiniteNumber(maxWallClockMs) || maxWallClockMs <= 0) {
    return invalid('maxWallClockMs must be a positive finite number', `${path}.maxWallClockMs`);
  }
  return Object.freeze({ maxTokens, maxSpendUsd, maxSteps, maxWallClockMs });
}

export function validateUsage(value: unknown, path = 'usage'): FreeFallUsage {
  if (!isPlainRecord(value)) return invalid('must be an object', path);
  const tokens = value.tokens;
  const spendUsd = value.spendUsd;
  const steps = value.steps;
  const elapsedMs = value.elapsedMs;
  if (!isNonNegativeInteger(tokens)) {
    return invalid('tokens must be a non-negative integer', `${path}.tokens`);
  }
  if (!isNonNegativeFinite(spendUsd)) {
    return invalid('spendUsd must be a non-negative finite number', `${path}.spendUsd`);
  }
  if (!isNonNegativeInteger(steps)) {
    return invalid('steps must be a non-negative integer', `${path}.steps`);
  }
  if (!isNonNegativeFinite(elapsedMs)) {
    return invalid('elapsedMs must be a non-negative finite number', `${path}.elapsedMs`);
  }
  return Object.freeze({ tokens, spendUsd, steps, elapsedMs });
}

function assertOptionalNumber(
  record: Record<string, unknown>,
  field: string,
  path: string,
): number | undefined {
  const value = record[field];
  if (value === undefined) return undefined;
  if (!isNonNegativeFinite(value)) return invalid('must be a non-negative finite number', `${path}.${field}`);
  return value;
}

function assertOptionalString(
  record: Record<string, unknown>,
  field: string,
  path: string,
): string | undefined {
  const value = record[field];
  if (value === undefined) return undefined;
  if (typeof value !== 'string') return invalid('must be a string', `${path}.${field}`);
  return value;
}

export function validateFreeFallRun(value: unknown): FreeFallRun {
  if (!isPlainRecord(value)) return invalid('run must be an object', 'run');
  if (!isNonEmptyString(value.runId)) return invalid('must be a non-empty string', 'run.runId');
  if (!isNonEmptyString(value.tenantId)) return invalid('must be a non-empty string', 'run.tenantId');
  if (!isNonEmptyString(value.ownerId)) return invalid('must be a non-empty string', 'run.ownerId');
  if (!isNonEmptyString(value.goal)) return invalid('must be a non-empty string', 'run.goal');
  const dropZone = assertDropZone(value.dropZone, 'run.dropZone');
  const tier = assertPermissionTier(value.tier, 'run.tier');
  const modelTier = assertModelTier(value.modelTier, 'run.modelTier');
  const status = assertRunStatus(value.status, 'run.status');
  const caps = validateBudgetCaps(value.caps, 'run.caps');
  if (!isNonNegativeFinite(value.createdAt)) {
    return invalid('must be a non-negative finite timestamp', 'run.createdAt');
  }
  const startedAt = assertOptionalNumber(value, 'startedAt', 'run');
  const endedAt = assertOptionalNumber(value, 'endedAt', 'run');
  const parentRunId = assertOptionalString(value, 'parentRunId', 'run');
  if (startedAt !== undefined && startedAt < value.createdAt) {
    return invalid('startedAt must not precede createdAt', 'run.startedAt');
  }
  if (endedAt !== undefined && startedAt !== undefined && endedAt < startedAt) {
    return invalid('endedAt must not precede startedAt', 'run.endedAt');
  }
  const run: FreeFallRun = {
    runId: value.runId,
    tenantId: value.tenantId,
    ownerId: value.ownerId,
    goal: value.goal,
    dropZone,
    tier,
    modelTier,
    status,
    caps,
    createdAt: value.createdAt,
    ...(startedAt !== undefined ? { startedAt } : {}),
    ...(endedAt !== undefined ? { endedAt } : {}),
    ...(parentRunId !== undefined ? { parentRunId } : {}),
  };
  return Object.freeze(run);
}

export function validateFreeFallStep(value: unknown): FreeFallStep {
  if (!isPlainRecord(value)) return invalid('step must be an object', 'step');
  if (!isNonEmptyString(value.stepId)) return invalid('must be a non-empty string', 'step.stepId');
  if (!isNonEmptyString(value.runId)) return invalid('must be a non-empty string', 'step.runId');
  if (!isNonNegativeInteger(value.seq)) return invalid('must be a non-negative integer', 'step.seq');
  const kind = assertStepKind(value.kind, 'step.kind');
  if (!isNonEmptyString(value.title)) return invalid('must be a non-empty string', 'step.title');
  const status = assertStepStatus(value.status, 'step.status');
  const risk = assertRiskClass(value.risk, 'step.risk');
  const parentStepId = assertOptionalString(value, 'parentStepId', 'step');
  const toolName = assertOptionalString(value, 'toolName', 'step');
  const target = assertOptionalString(value, 'target', 'step');
  const payloadDigestSha256 = assertOptionalString(value, 'payloadDigestSha256', 'step');
  if (payloadDigestSha256 !== undefined && !SHA256_HEX_PATTERN.test(payloadDigestSha256)) {
    return invalid('must be a lowercase 64-hex SHA-256 digest', 'step.payloadDigestSha256');
  }
  const inputTokens = assertOptionalNumber(value, 'inputTokens', 'step');
  const outputTokens = assertOptionalNumber(value, 'outputTokens', 'step');
  const spendUsd = assertOptionalNumber(value, 'spendUsd', 'step');
  if (inputTokens !== undefined && !Number.isInteger(inputTokens)) {
    return invalid('must be an integer', 'step.inputTokens');
  }
  if (outputTokens !== undefined && !Number.isInteger(outputTokens)) {
    return invalid('must be an integer', 'step.outputTokens');
  }
  const startedAt = assertOptionalNumber(value, 'startedAt', 'step');
  const endedAt = assertOptionalNumber(value, 'endedAt', 'step');
  if (endedAt !== undefined && startedAt !== undefined && endedAt < startedAt) {
    return invalid('endedAt must not precede startedAt', 'step.endedAt');
  }
  const errorCode = assertOptionalString(value, 'errorCode', 'step');
  const step: FreeFallStep = {
    stepId: value.stepId,
    runId: value.runId,
    seq: value.seq,
    kind,
    title: value.title,
    status,
    risk,
    ...(parentStepId !== undefined ? { parentStepId } : {}),
    ...(toolName !== undefined ? { toolName } : {}),
    ...(target !== undefined ? { target } : {}),
    ...(payloadDigestSha256 !== undefined ? { payloadDigestSha256 } : {}),
    ...(inputTokens !== undefined ? { inputTokens } : {}),
    ...(outputTokens !== undefined ? { outputTokens } : {}),
    ...(spendUsd !== undefined ? { spendUsd } : {}),
    ...(startedAt !== undefined ? { startedAt } : {}),
    ...(endedAt !== undefined ? { endedAt } : {}),
    ...(errorCode !== undefined ? { errorCode } : {}),
  };
  return Object.freeze(step);
}

export function validateFreeFallEvent(value: unknown): FreeFallEvent {
  if (!isPlainRecord(value)) return invalid('event must be an object', 'event');
  if (!isNonNegativeInteger(value.seq)) return invalid('must be a non-negative integer', 'event.seq');
  if (!isNonEmptyString(value.runId)) return invalid('must be a non-empty string', 'event.runId');
  if (!isFiniteNumber(value.ts) || value.ts < 0) {
    return invalid('must be a non-negative finite timestamp', 'event.ts');
  }
  const type = assertEventType(value.type, 'event.type');
  if (!isPlainRecord(value.payload)) return invalid('must be an object', 'event.payload');
  const event: FreeFallEvent = {
    seq: value.seq,
    runId: value.runId,
    ts: value.ts,
    type,
    payload: Object.freeze({ ...value.payload }),
  };
  return Object.freeze(event);
}

// ----------------------------------------------------------------------------
// Canonical JSON + serializers
// ----------------------------------------------------------------------------

/**
 * Deterministic JSON: object keys sorted recursively, non-finite numbers
 * rejected, `undefined` object entries dropped (mirrors JSON.stringify).
 */
export function canonicalJson(value: unknown): string {
  return serializeCanonical(value, 'value');
}

function serializeCanonical(value: unknown, path: string): string {
  if (value === null) return 'null';
  const kind = typeof value;
  if (kind === 'string') return JSON.stringify(value);
  if (kind === 'boolean') return value === true ? 'true' : 'false';
  if (kind === 'number') {
    if (!Number.isFinite(value)) return invalid('non-finite number cannot be canonicalized', path);
    return JSON.stringify(value);
  }
  if (kind === 'undefined') return invalid('undefined cannot be canonicalized', path);
  if (kind === 'bigint' || kind === 'symbol' || kind === 'function') {
    return invalid(`${kind} cannot be canonicalized`, path);
  }
  if (Array.isArray(value)) {
    const items = value.map((item, index) => serializeCanonical(item, `${path}[${index}]`));
    return `[${items.join(',')}]`;
  }
  if (isPlainRecord(value)) {
    const keys = Object.keys(value).sort();
    const parts: string[] = [];
    for (const key of keys) {
      const entry = value[key];
      if (entry === undefined) continue;
      parts.push(`${JSON.stringify(key)}:${serializeCanonical(entry, `${path}.${key}`)}`);
    }
    return `{${parts.join(',')}}`;
  }
  return invalid('unsupported value type', path);
}

/** Deterministic SHA-256 of any canonicalizable payload. */
export function digestPayload(payload: unknown): string {
  return createHash('sha256').update(canonicalJson(payload), 'utf8').digest('hex');
}

export function serializeFreeFallRun(run: FreeFallRun): string {
  return canonicalJson(validateFreeFallRun(run));
}

export function deserializeFreeFallRun(json: string): FreeFallRun {
  if (typeof json !== 'string') return invalid('serialized run must be a string', 'json');
  let parsed: unknown;
  try {
    parsed = JSON.parse(json);
  } catch {
    return invalid('serialized run is not valid JSON', 'json');
  }
  return validateFreeFallRun(parsed);
}

export function serializeFreeFallStep(step: FreeFallStep): string {
  return canonicalJson(validateFreeFallStep(step));
}

export function deserializeFreeFallStep(json: string): FreeFallStep {
  if (typeof json !== 'string') return invalid('serialized step must be a string', 'json');
  let parsed: unknown;
  try {
    parsed = JSON.parse(json);
  } catch {
    return invalid('serialized step is not valid JSON', 'json');
  }
  return validateFreeFallStep(parsed);
}

export function serializeFreeFallEvent(event: FreeFallEvent): string {
  return canonicalJson(validateFreeFallEvent(event));
}

export function deserializeFreeFallEvent(json: string): FreeFallEvent {
  if (typeof json !== 'string') return invalid('serialized event must be a string', 'json');
  let parsed: unknown;
  try {
    parsed = JSON.parse(json);
  } catch {
    return invalid('serialized event is not valid JSON', 'json');
  }
  return validateFreeFallEvent(parsed);
}

// ----------------------------------------------------------------------------
// Hash chaining / Black Box
// ----------------------------------------------------------------------------

function eventHashMaterial(
  prevHash: string,
  body: { seq: number; runId: string; ts: number; type: FreeFallEventType; payload: Record<string, unknown> },
): string {
  return `${prevHash}\n${canonicalJson({
    seq: body.seq,
    runId: body.runId,
    ts: body.ts,
    type: body.type,
    payload: body.payload,
  })}`;
}

export function computeEventHash(
  prevHash: string,
  body: { seq: number; runId: string; ts: number; type: FreeFallEventType; payload: FreeFallEventPayload },
): string {
  if (!SHA256_HEX_PATTERN.test(prevHash)) {
    return invalid('prevHash must be a lowercase 64-hex digest', 'prevHash');
  }
  return createHash('sha256')
    .update(eventHashMaterial(prevHash, { ...body, payload: { ...body.payload } }), 'utf8')
    .digest('hex');
}

export function appendBlackBoxEvent(
  chain: readonly BlackBoxRecord[],
  event: FreeFallEvent,
): BlackBoxRecord {
  const validated = validateFreeFallEvent(event);
  const expectedSeq = chain.length === 0 ? 0 : chain[chain.length - 1]!.seq + 1;
  if (validated.seq !== expectedSeq) {
    return invalid(`seq must be ${expectedSeq} to append to this chain`, 'event.seq');
  }
  const last = chain[chain.length - 1];
  if (last !== undefined && last.runId !== validated.runId) {
    return invalid('event.runId does not match the chain runId', 'event.runId');
  }
  const prevHash = last?.hash ?? GENESIS_HASH;
  const hash = computeEventHash(prevHash, validated);
  return Object.freeze({
    seq: validated.seq,
    runId: validated.runId,
    ts: validated.ts,
    type: validated.type,
    payload: validated.payload,
    prevHash,
    hash,
  });
}

export type BlackBoxVerificationFailureCode =
  | 'INVALID_RECORD'
  | 'SEQ_MISMATCH'
  | 'RUN_ID_MISMATCH'
  | 'PREV_HASH_MISMATCH'
  | 'HASH_MISMATCH';

export type BlackBoxVerification =
  | { readonly ok: true; readonly rootHash: string; readonly length: number }
  | {
      readonly ok: false;
      readonly index: number;
      readonly code: BlackBoxVerificationFailureCode;
      readonly message: string;
      readonly expected?: string;
      readonly actual?: string;
    };

export function verifyBlackBoxChain(records: readonly BlackBoxRecord[]): BlackBoxVerification {
  let prevHash = GENESIS_HASH;
  let runId: string | null = null;
  for (let index = 0; index < records.length; index += 1) {
    const record = records[index] as unknown;
    if (!isPlainRecord(record)) {
      return { ok: false, index, code: 'INVALID_RECORD', message: 'record is not an object' };
    }
    try {
      validateFreeFallEvent({
        seq: record.seq,
        runId: record.runId,
        ts: record.ts,
        type: record.type,
        payload: record.payload,
      });
    } catch (error) {
      return {
        ok: false,
        index,
        code: 'INVALID_RECORD',
        message: error instanceof Error ? error.message : 'invalid record',
      };
    }
    const seq = record.seq as number;
    const recordRunId = record.runId as string;
    if (seq !== index) {
      return {
        ok: false,
        index,
        code: 'SEQ_MISMATCH',
        message: `expected seq ${index}`,
        expected: String(index),
        actual: String(seq),
      };
    }
    if (runId === null) {
      runId = recordRunId;
    } else if (recordRunId !== runId) {
      return {
        ok: false,
        index,
        code: 'RUN_ID_MISMATCH',
        message: 'runId changed mid-chain',
        expected: runId,
        actual: recordRunId,
      };
    }
    if (typeof record.prevHash !== 'string' || record.prevHash !== prevHash) {
      return {
        ok: false,
        index,
        code: 'PREV_HASH_MISMATCH',
        message: 'prevHash does not link to the previous record',
        expected: prevHash,
        actual: typeof record.prevHash === 'string' ? record.prevHash : String(record.prevHash),
      };
    }
    if (typeof record.hash !== 'string' || !SHA256_HEX_PATTERN.test(record.hash)) {
      return {
        ok: false,
        index,
        code: 'HASH_MISMATCH',
        message: 'hash is not a lowercase 64-hex digest',
      };
    }
    const expectedHash = computeEventHash(prevHash, {
      seq,
      runId: recordRunId,
      ts: record.ts as number,
      type: record.type as FreeFallEventType,
      payload: record.payload as Record<string, unknown>,
    });
    if (record.hash !== expectedHash) {
      return {
        ok: false,
        index,
        code: 'HASH_MISMATCH',
        message: 'hash does not match record content',
        expected: expectedHash,
        actual: record.hash,
      };
    }
    prevHash = expectedHash;
  }
  return { ok: true, rootHash: prevHash, length: records.length };
}

export interface ReplayStepState {
  readonly stepId: string;
  readonly title: string;
  readonly status: StepStatus;
  readonly lastNote?: string;
}

export interface ReplayResult {
  readonly ok: true;
  readonly runId: string | null;
  readonly rootHash: string;
  readonly eventCount: number;
  readonly finalStatus: RunStatus | 'unknown';
  readonly eventTypes: readonly FreeFallEventType[];
  readonly steps: readonly ReplayStepState[];
  readonly steers: readonly string[];
  readonly events: readonly FreeFallEvent[];
}

export type ReplayOutcome =
  | ReplayResult
  | { readonly ok: false; readonly verification: BlackBoxVerification };

/**
 * Deterministic replay: verifies the hash chain, then folds the event stream
 * into the same timeline/state summary every time.
 */
export function replayBlackBox(records: readonly BlackBoxRecord[]): ReplayOutcome {
  const verification = verifyBlackBoxChain(records);
  if (!verification.ok) return { ok: false, verification };

  let finalStatus: RunStatus | 'unknown' = 'unknown';
  const stepOrder: string[] = [];
  const steps = new Map<string, { stepId: string; title: string; status: StepStatus; lastNote?: string }>();
  const steers: string[] = [];
  const eventTypes: FreeFallEventType[] = [];
  const events: FreeFallEvent[] = [];

  for (const record of records) {
    eventTypes.push(record.type);
    events.push({
      seq: record.seq,
      runId: record.runId,
      ts: record.ts,
      type: record.type,
      payload: record.payload,
    });
    const payload = record.payload;
    switch (record.type) {
      case 'run.created':
        finalStatus = 'created';
        break;
      case 'run.started':
        finalStatus = 'running';
        break;
      case 'step.started': {
        const stepId = typeof payload.stepId === 'string' ? payload.stepId : `step-${record.seq}`;
        const title = typeof payload.title === 'string' ? payload.title : stepId;
        if (!steps.has(stepId)) stepOrder.push(stepId);
        steps.set(stepId, { stepId, title, status: 'running' });
        break;
      }
      case 'step.live': {
        const stepId = typeof payload.stepId === 'string' ? payload.stepId : '';
        const note = typeof payload.note === 'string' ? payload.note : undefined;
        const existing = steps.get(stepId);
        if (existing !== undefined) {
          steps.set(stepId, {
            stepId: existing.stepId,
            title: existing.title,
            status: existing.status,
            ...(note !== undefined ? { lastNote: note } : {}),
          });
        }
        break;
      }
      case 'run.paused':
        finalStatus = 'paused';
        break;
      case 'run.resumed':
        finalStatus = 'running';
        break;
      case 'run.steered': {
        const instruction = typeof payload.instruction === 'string' ? payload.instruction : '';
        if (instruction.length > 0) steers.push(instruction);
        break;
      }
      case 'run.completed':
        finalStatus = 'completed';
        break;
      case 'run.failed':
        finalStatus = 'failed';
        break;
      case 'run.killed':
        finalStatus = 'killed';
        break;
      case 'approval.requested':
      case 'approval.resolved':
      case 'budget.warning':
      case 'budget.exhausted':
        break;
      default:
        break;
    }
  }

  return {
    ok: true,
    runId: records[0]?.runId ?? null,
    rootHash: verification.rootHash,
    eventCount: records.length,
    finalStatus,
    eventTypes,
    steps: stepOrder.map((id) => {
      const step = steps.get(id)!;
      return {
        stepId: step.stepId,
        title: step.title,
        status: step.status,
        ...(step.lastNote !== undefined ? { lastNote: step.lastNote } : {}),
      };
    }),
    steers,
    events,
  };
}

export interface BlackBoxLogOptions {
  readonly now?: () => number;
  readonly records?: readonly BlackBoxRecord[];
}

/**
 * Append-only, hash-chained event log for one run. Sequence numbers start at
 * 0 and increment by one; the chain can be replayed or verified at any time.
 */
export class BlackBoxLog {
  public readonly runId: string;
  private readonly now: () => number;
  private readonly entries: BlackBoxRecord[];

  constructor(runId: string, options: BlackBoxLogOptions = {}) {
    if (!isNonEmptyString(runId)) invalid('runId must be a non-empty string', 'runId');
    this.runId = runId;
    this.now = options.now ?? (() => Date.now());
    this.entries = [];
    if (options.records !== undefined) {
      const verification = verifyBlackBoxChain(options.records);
      if (!verification.ok) {
        throw new FreeFallError(
          'INVALID_CONTRACT',
          `Cannot resume Black Box log: ${verification.message} at index ${verification.index}`,
          400,
        );
      }
      for (const record of options.records) {
        if (record.runId !== runId) {
          throw new FreeFallError('INVALID_CONTRACT', 'Black Box records belong to a different run', 400);
        }
        this.entries.push(record);
      }
    }
  }

  public append(
    type: FreeFallEventType,
    payload: FreeFallEventPayload = {},
    ts?: number,
  ): BlackBoxRecord {
    assertEventType(type, 'event.type');
    if (!isPlainRecord(payload)) invalid('payload must be an object', 'event.payload');
    const timestamp = ts ?? this.now();
    if (!isNonNegativeFinite(timestamp)) {
      invalid('ts must be a non-negative finite timestamp', 'event.ts');
    }
    const last = this.entries[this.entries.length - 1];
    const event: FreeFallEvent = {
      seq: last === undefined ? 0 : last.seq + 1,
      runId: this.runId,
      ts: timestamp,
      type,
      payload: Object.freeze({ ...payload }),
    };
    const record = appendBlackBoxEvent(this.entries, event);
    this.entries.push(record);
    return record;
  }

  public records(): readonly BlackBoxRecord[] {
    return Object.freeze([...this.entries]);
  }

  public events(): readonly FreeFallEvent[] {
    return Object.freeze(
      this.entries.map((record) => ({
        seq: record.seq,
        runId: record.runId,
        ts: record.ts,
        type: record.type,
        payload: record.payload,
      })),
    );
  }

  public get length(): number {
    return this.entries.length;
  }

  public last(): BlackBoxRecord | undefined {
    return this.entries[this.entries.length - 1];
  }

  public rootHash(): string {
    return this.entries[this.entries.length - 1]?.hash ?? GENESIS_HASH;
  }

  public verify(): BlackBoxVerification {
    return verifyBlackBoxChain(this.entries);
  }

  public serialize(): string {
    return serializeBlackBoxJsonl(this.entries);
  }

  public replay(): ReplayOutcome {
    return replayBlackBox(this.entries);
  }
}

export function createBlackBoxLog(runId: string, options?: BlackBoxLogOptions): BlackBoxLog {
  return new BlackBoxLog(runId, options);
}

export function serializeBlackBoxJsonl(records: readonly BlackBoxRecord[]): string {
  const verification = verifyBlackBoxChain(records);
  if (!verification.ok) {
    throw new FreeFallError(
      'INVALID_CONTRACT',
      `Cannot serialize invalid Black Box chain: ${verification.message} at index ${verification.index}`,
      400,
    );
  }
  return records.map((record) => canonicalJson(record)).join('\n');
}

export function parseBlackBoxJsonl(jsonl: string): BlackBoxRecord[] {
  if (typeof jsonl !== 'string') return invalid('Black Box JSONL must be a string', 'jsonl');
  const lines = jsonl.split('\n').filter((line) => line.trim().length > 0);
  const records: BlackBoxRecord[] = [];
  for (let i = 0; i < lines.length; i += 1) {
    let parsed: unknown;
    try {
      parsed = JSON.parse(lines[i]!);
    } catch {
      return invalid(`line ${i + 1} is not valid JSON`, 'jsonl');
    }
    if (!isPlainRecord(parsed)) return invalid(`line ${i + 1} is not an object`, 'jsonl');
    if (typeof parsed.prevHash !== 'string' || !SHA256_HEX_PATTERN.test(parsed.prevHash)) {
      return invalid(`line ${i + 1} has an invalid prevHash`, 'jsonl');
    }
    if (typeof parsed.hash !== 'string' || !SHA256_HEX_PATTERN.test(parsed.hash)) {
      return invalid(`line ${i + 1} has an invalid hash`, 'jsonl');
    }
    const event = validateFreeFallEvent(parsed);
    records.push(
      Object.freeze({
        ...event,
        prevHash: parsed.prevHash,
        hash: parsed.hash,
      }),
    );
  }
  const verification = verifyBlackBoxChain(records);
  if (!verification.ok) {
    throw new FreeFallError(
      'INVALID_CONTRACT',
      `Black Box chain verification failed: ${verification.message} at index ${verification.index}`,
      400,
    );
  }
  return records;
}

// ----------------------------------------------------------------------------
// SSE + Flight Path timeline helpers
// ----------------------------------------------------------------------------

export function getTimelineCategory(type: FreeFallEventType): FlightPathCategory {
  if (type.startsWith('step.')) return 'step';
  if (type.startsWith('approval.')) return 'approval';
  if (type === 'run.steered') return 'steer';
  if (type.startsWith('budget.')) return 'budget';
  return 'run';
}

export interface FlightPathTimelineEvent {
  readonly seq: number;
  readonly ts: number;
  readonly type: FreeFallEventType;
  readonly category: FlightPathCategory;
  readonly label: string;
}

export function toFlightPathTimelineEvent(record: BlackBoxRecord): FlightPathTimelineEvent {
  const payload = record.payload;
  let label: string = record.type;
  if (record.type === 'step.started' && typeof payload.title === 'string') {
    label = `Step: ${payload.title}`;
  } else if (record.type === 'approval.requested' && typeof payload.toolName === 'string') {
    label = `Approval: ${payload.toolName}`;
  } else if (record.type === 'run.steered' && typeof payload.instruction === 'string') {
    label = `Steer: ${payload.instruction.slice(0, 80)}`;
  } else if (record.type === 'run.killed' && typeof payload.reason === 'string') {
    label = `Killed: ${payload.reason}`;
  }
  return Object.freeze({
    seq: record.seq,
    ts: record.ts,
    type: record.type,
    category: getTimelineCategory(record.type),
    label,
  });
}

/** SSE frame: `event: <type>\nid: <seq>\ndata: <canonical record JSON>\n\n` */
export function serializeSseFrame(record: BlackBoxRecord): string {
  if (!isPlainRecord(record)) return invalid('SSE record must be an object', 'record');
  const event = validateFreeFallEvent(record);
  hexHash(record.prevHash, 'prevHash');
  hexHash(record.hash, 'hash');
  return `event: ${event.type}\nid: ${event.seq}\ndata: ${canonicalJson(record)}\n\n`;
}

function hexHash(value: unknown, path: string): string {
  if (typeof value !== 'string' || !SHA256_HEX_PATTERN.test(value)) {
    return invalid('must be a lowercase 64-hex digest', path);
  }
  return value;
}

export function serializeSseStream(records: readonly BlackBoxRecord[]): string {
  return records.map((record) => serializeSseFrame(record)).join('');
}
