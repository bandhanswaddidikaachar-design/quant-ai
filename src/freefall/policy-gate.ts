// ============================================================================
// Quanty Free Fall — FF-02 Policy Gate + Server-Side HMAC Approval Tickets
// ----------------------------------------------------------------------------
// Fail-closed policy plane:
//   - Permission tiers: read_only | workspace | destructive
//   - Lexical path policy (protects .git, .env, ~/.ssh, traversal, absolute)
//   - Command allowlist policy (enum binary + subcommand allowlists)
//   - Deny-by-default tool gate (unknown tool / tier / risk / action denied)
//   - Server-side single-use HMAC-SHA256 approval tickets (node:crypto):
//       ticketId + expiry + payload digest + nonce + keyId, timing-safe verify,
//       replay rejected, revoke support for Ripcord. Client booleans never
//       accepted; denial errors never echo the payload digest.
// ============================================================================

import { createHmac, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import { validateRelativePath } from '../tools/safety/path-policy.js';
import {
  ACTION_KINDS,
  APPROVAL_SCOPES,
  DESTRUCTIVE_ACTION_KINDS,
  FreeFallError,
  PERMISSION_TIERS,
  RISK_CLASSES,
  SHA256_HEX_PATTERN,
  digestPayload,
  type ActionKind,
  type FreeFallApprovalScope,
  type PermissionTier,
  type RiskClass,
} from './contracts.js';

// ----------------------------------------------------------------------------
// Small local guards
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

function isActionKind(value: unknown): value is ActionKind {
  return typeof value === 'string' && (ACTION_KINDS as readonly string[]).includes(value);
}

function isRiskClass(value: unknown): value is RiskClass {
  return typeof value === 'string' && (RISK_CLASSES as readonly string[]).includes(value);
}

function isPermissionTier(value: unknown): value is PermissionTier {
  return typeof value === 'string' && (PERMISSION_TIERS as readonly string[]).includes(value);
}

function isApprovalScope(value: unknown): value is FreeFallApprovalScope {
  return typeof value === 'string' && (APPROVAL_SCOPES as readonly string[]).includes(value);
}

function safeEqualHex(expectedHex: string, receivedHex: string): boolean {
  if (typeof receivedHex !== 'string' || !/^[0-9a-f]+$/i.test(receivedHex) || receivedHex.length % 2 !== 0) {
    return false;
  }
  const expected = Buffer.from(expectedHex, 'hex');
  const received = Buffer.from(receivedHex, 'hex');
  if (expected.length !== received.length) return false;
  return timingSafeEqual(expected, received);
}

// ----------------------------------------------------------------------------
// Path policy
// ----------------------------------------------------------------------------

export type PathPolicyDecision =
  | { readonly ok: true; readonly normalized: string }
  | { readonly ok: false; readonly code: string; readonly reason: string };

const PROTECTED_SEGMENTS: ReadonlySet<string> = new Set([
  '.git',
  '.ssh',
  '.aws',
  '.gnupg',
  '.kube',
  '.npmrc',
  '.netrc',
  '.git-credentials',
  '.docker',
  '.azure',
]);

const PROTECTED_BASENAMES: ReadonlySet<string> = new Set([
  'id_rsa',
  'id_dsa',
  'id_ecdsa',
  'id_ed25519',
  '.env',
  '.env.local',
  '.env.production',
  '.env.staging',
  '.env.development',
]);

function isProtectedSegment(segment: string): boolean {
  const lower = segment.toLowerCase();
  if (PROTECTED_SEGMENTS.has(lower)) return true;
  if (PROTECTED_BASENAMES.has(lower)) return true;
  if (lower.startsWith('.env.')) return true;
  if (lower === 'secrets' || lower === 'private') return true;
  return false;
}

/**
 * Purely lexical workspace path policy. Never touches the filesystem.
 * Rejects traversal, absolute/UNC/drive/`~` paths, NUL/control chars, Windows
 * reserved names, and protected credential/VCS paths.
 */
export function checkPathPolicy(input: unknown): PathPolicyDecision {
  if (!isNonEmptyString(input)) {
    return { ok: false, code: 'PATH_INVALID', reason: 'path must be a non-empty string' };
  }
  if (input.length > 1024) {
    return { ok: false, code: 'PATH_TOO_LONG', reason: 'path exceeds 1024 characters' };
  }
  if (input === '~' || input.startsWith('~/') || input.startsWith('~\\') || /^~[A-Za-z0-9]/.test(input)) {
    return { ok: false, code: 'PATH_HOME_FORBIDDEN', reason: 'home-directory (~) paths are not allowed' };
  }
  const lowerRaw = input.toLowerCase();
  if (
    lowerRaw.startsWith('/etc/') ||
    lowerRaw === '/etc' ||
    lowerRaw.startsWith('/proc/') ||
    lowerRaw === '/proc' ||
    lowerRaw.startsWith('/root/') ||
    lowerRaw.includes('/.ssh/') ||
    lowerRaw.endsWith('/.ssh') ||
    lowerRaw.includes('/.git/') ||
    lowerRaw.endsWith('/.git') ||
    lowerRaw.includes('/.env') ||
    lowerRaw.includes('/etc/passwd') ||
    lowerRaw.includes('/etc/shadow')
  ) {
    return { ok: false, code: 'PATH_PROTECTED', reason: 'path targets a protected system or credential location' };
  }
  const lexical = validateRelativePath(input);
  if (!lexical.ok) {
    return { ok: false, code: `PATH_${lexical.code}`, reason: lexical.detail };
  }
  for (const segment of lexical.segments) {
    if (isProtectedSegment(segment)) {
      return {
        ok: false,
        code: 'PATH_PROTECTED',
        reason: `protected path segment "${segment}" is not allowed`,
      };
    }
  }
  return { ok: true, normalized: lexical.normalized };
}

// ----------------------------------------------------------------------------
// Command policy
// ----------------------------------------------------------------------------

export type CommandPolicyDecision =
  | { readonly ok: true; readonly binary: string; readonly args: readonly string[] }
  | { readonly ok: false; readonly code: string; readonly reason: string };

const ALLOWED_BINARIES: ReadonlySet<string> = new Set([
  'ls',
  'cat',
  'pwd',
  'echo',
  'head',
  'tail',
  'wc',
  'grep',
  'sort',
  'uniq',
  'cut',
  'tr',
  'diff',
  'mkdir',
  'touch',
  'cp',
  'mv',
  'jq',
  'node',
  'npm',
  'pnpm',
  'pytest',
  'tsc',
  'vitest',
  'git',
]);

const SHELL_METACHARACTER_PATTERN = /[;&|`$<>(){}\\\n\r\t\0]/;

const GIT_READONLY_SUBCOMMANDS: ReadonlySet<string> = new Set([
  'status',
  'diff',
  'log',
  'show',
  'rev-parse',
  'ls-files',
  'blame',
  'describe',
  'branch',
]);

const NPM_ALLOWED_SUBCOMMANDS: ReadonlySet<string> = new Set(['test', 'ls', 'list', 'run']);
const NPM_ALLOWED_SCRIPTS: ReadonlySet<string> = new Set(['test', 'build', 'typecheck', 'lint']);

const DANGEROUS_BINARIES: ReadonlySet<string> = new Set([
  'rm',
  'rmdir',
  'del',
  'sudo',
  'su',
  'curl',
  'wget',
  'nc',
  'netcat',
  'ssh',
  'scp',
  'sftp',
  'rsync',
  'dd',
  'mkfs',
  'mount',
  'umount',
  'chmod',
  'chown',
  'chgrp',
  'kill',
  'killall',
  'shutdown',
  'reboot',
  'powershell',
  'pwsh',
  'cmd',
  'bash',
  'sh',
  'zsh',
  'eval',
  'exec',
  'sed',
  'awk',
  'perl',
  'python',
  'python3',
]);

function isUnsafeCommandArg(arg: string): boolean {
  if (arg.length === 0) return false;
  if (arg === '~' || arg.startsWith('~/') || arg.startsWith('~\\')) return true;
  if (/^[A-Za-z]:[\\/]/.test(arg)) return true;
  if (arg.startsWith('/') || arg.startsWith('\\')) return true;
  const slashed = arg.replace(/\\/g, '/');
  const segments = slashed.split('/');
  for (const segment of segments) {
    if (segment === '..') return true;
  }
  const lower = slashed.toLowerCase();
  if (lower.includes('.git/') || lower.endsWith('/.git') || lower === '.git') return true;
  for (const segment of segments) {
    if (isProtectedSegment(segment)) return true;
  }
  return false;
}

/**
 * Command policy: strict binary allowlist + subcommand rules + shell
 * metacharacter rejection + protected argument scan. Deny-by-default.
 */
export function checkCommandPolicy(command: unknown): CommandPolicyDecision {
  if (!isNonEmptyString(command)) {
    return { ok: false, code: 'COMMAND_INVALID', reason: 'command must be a non-empty string' };
  }
  if (command.length > 2048) {
    return { ok: false, code: 'COMMAND_TOO_LONG', reason: 'command exceeds 2048 characters' };
  }
  if (SHELL_METACHARACTER_PATTERN.test(command)) {
    return { ok: false, code: 'COMMAND_SHELL_META', reason: 'shell metacharacters are not allowed' };
  }
  if (command.includes('`')) {
    return { ok: false, code: 'COMMAND_SHELL_META', reason: 'shell metacharacters are not allowed' };
  }
  const tokens = command.trim().split(/\s+/);
  const binary = tokens[0];
  if (!isNonEmptyString(binary)) {
    return { ok: false, code: 'COMMAND_INVALID', reason: 'command must have a binary' };
  }
  if (binary.includes('=') || binary.includes('/')) {
    return { ok: false, code: 'COMMAND_NOT_ALLOWED', reason: 'env assignments and path binaries are not allowed' };
  }
  if (DANGEROUS_BINARIES.has(binary)) {
    return { ok: false, code: 'COMMAND_DENIED', reason: `binary "${binary}" is not allowed` };
  }
  if (!ALLOWED_BINARIES.has(binary)) {
    return { ok: false, code: 'COMMAND_NOT_ALLOWED', reason: `binary "${binary}" is not in the allowlist` };
  }
  const args = tokens.slice(1);
  for (const arg of args) {
    if (arg.startsWith('~')) {
      return { ok: false, code: 'COMMAND_PROTECTED_ARG', reason: 'home-directory arguments are not allowed' };
    }
  }
  for (const arg of args) {
    if (isUnsafeCommandArg(arg)) {
      return {
        ok: false,
        code: 'COMMAND_PROTECTED_ARG',
        reason: 'argument targets an absolute, traversal, or protected path',
      };
    }
  }

  if (binary === 'git') {
    const sub = args[0];
    if (!isNonEmptyString(sub) || !GIT_READONLY_SUBCOMMANDS.has(sub)) {
      return { ok: false, code: 'COMMAND_GIT_NOT_ALLOWED', reason: 'only read-only git subcommands are allowed' };
    }
    if (sub === 'branch') {
      for (const arg of args.slice(1)) {
        if (arg.startsWith('-') && arg !== '--list' && arg !== '-a' && arg !== '-v' && arg !== '--show-current') {
          return { ok: false, code: 'COMMAND_GIT_NOT_ALLOWED', reason: 'mutating git branch flags are not allowed' };
        }
      }
    }
  }

  if (binary === 'npm' || binary === 'pnpm') {
    const sub = args[0];
    if (!isNonEmptyString(sub) || !NPM_ALLOWED_SUBCOMMANDS.has(sub)) {
      return { ok: false, code: 'COMMAND_PKG_NOT_ALLOWED', reason: 'only read/test package-manager subcommands are allowed' };
    }
    if (sub === 'run') {
      const script = args[1];
      if (!isNonEmptyString(script) || !NPM_ALLOWED_SCRIPTS.has(script)) {
        return { ok: false, code: 'COMMAND_PKG_NOT_ALLOWED', reason: 'package script is not in the allowlist' };
      }
    }
  }

  if (binary === 'node') {
    for (const arg of args) {
      if (arg === '-e' || arg === '--eval' || arg === '-p' || arg === '--print' || arg.startsWith('--eval=')) {
        return { ok: false, code: 'COMMAND_NODE_INLINE_EVAL', reason: 'inline node evaluation is not allowed' };
      }
      if (arg.startsWith('-')) continue;
      if (!/\.(?:mjs|cjs|js)$/i.test(arg)) {
        return { ok: false, code: 'COMMAND_NODE_NOT_ALLOWED', reason: 'node may only execute workspace .js/.mjs/.cjs scripts' };
      }
    }
  }

  return { ok: true, binary, args };
}

// ----------------------------------------------------------------------------
// Tool manifest + policy gate
// ----------------------------------------------------------------------------

export interface ToolManifest {
  readonly toolName: string;
  readonly risk: RiskClass;
  readonly actionKind: ActionKind;
  readonly description?: string;
}

export type PolicyTargetKind = 'path' | 'command' | 'url' | 'app' | 'device' | 'none';

export interface PolicyTarget {
  readonly kind: PolicyTargetKind;
  readonly value?: string;
}

export interface PolicyEvaluationInput {
  readonly tier: PermissionTier;
  readonly risk: RiskClass;
  readonly actionKind: ActionKind;
  readonly toolName: string;
  readonly target?: PolicyTarget;
  readonly manifest?: ToolManifest;
}

export type GateDecision =
  | { readonly decision: 'allow'; readonly reason: string; readonly normalizedTarget?: string }
  | { readonly decision: 'deny'; readonly code: string; readonly reason: string }
  | {
      readonly decision: 'needs_ticket';
      readonly reason: string;
      readonly risk: RiskClass;
      readonly actionKind: ActionKind;
      readonly toolName: string;
      readonly target?: string;
    };

function deny(code: string, reason: string): GateDecision {
  return { decision: 'deny', code, reason };
}

function isPrivateHost(hostname: string): boolean {
  const host = hostname.toLowerCase().replace(/^\[|\]$/g, '');
  if (host === 'localhost' || host === '::1' || host.endsWith('.internal') || host.endsWith('.local')) {
    return true;
  }
  if (host === '169.254.169.254' || host.startsWith('169.254.')) return true;
  const ipv4 = host.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  if (ipv4 !== null) {
    const first = Number(ipv4[1]);
    const second = Number(ipv4[2]);
    if (first === 127 || first === 10 || first === 0) return true;
    if (first === 192 && second === 168) return true;
    if (first === 172 && second >= 16 && second <= 31) return true;
    if (first === 169 && second === 254) return true;
  }
  return false;
}

function checkUrlTarget(value: string): GateDecision | null {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return deny('TARGET_INVALID_URL', 'target URL is not valid');
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') {
    return deny('TARGET_INVALID_URL', 'target URL protocol is not allowed');
  }
  if (isPrivateHost(url.hostname)) {
    return deny('TARGET_SSRF_BLOCKED', 'target URL points at a private, loopback, or metadata host');
  }
  return null;
}

function validateTarget(
  target: PolicyTarget | undefined,
): { ok: true; normalizedTarget?: string } | { ok: false; decision: GateDecision } {
  if (target === undefined) return { ok: true };
  if (!isPlainRecord(target)) {
    return { ok: false, decision: deny('TARGET_INVALID', 'target must be an object') };
  }
  const kind = target.kind;
  if (kind === 'none') return { ok: true };
  if (kind === 'path') {
    const pathDecision = checkPathPolicy(target.value);
    if (!pathDecision.ok) return { ok: false, decision: deny(pathDecision.code, pathDecision.reason) };
    return { ok: true, normalizedTarget: pathDecision.normalized };
  }
  if (kind === 'command') {
    const commandDecision = checkCommandPolicy(target.value);
    if (!commandDecision.ok) return { ok: false, decision: deny(commandDecision.code, commandDecision.reason) };
    return { ok: true, normalizedTarget: target.value };
  }
  if (kind === 'url') {
    if (!isNonEmptyString(target.value)) {
      return { ok: false, decision: deny('TARGET_INVALID', 'URL target requires a value') };
    }
    const urlFailure = checkUrlTarget(target.value);
    if (urlFailure !== null) return { ok: false, decision: urlFailure };
    return { ok: true, normalizedTarget: target.value };
  }
  if (kind === 'app' || kind === 'device') {
    if (!isNonEmptyString(target.value)) {
      return { ok: false, decision: deny('TARGET_INVALID', `${kind} target requires a value`) };
    }
    return { ok: true, normalizedTarget: target.value };
  }
  return { ok: false, decision: deny('TARGET_INVALID', 'unknown target kind') };
}

/**
 * Pure policy evaluation. Deny-by-default: unknown tier/risk/action/manifest/
 * target kinds all fail closed. Destructive risk or destructive action kinds
 * always require a server-issued approval ticket (never allowed implicitly).
 */
export function evaluatePolicy(input: PolicyEvaluationInput): GateDecision {
  if (!isPlainRecord(input)) return deny('INVALID_INPUT', 'policy input must be an object');
  if (!isPermissionTier(input.tier)) return deny('INVALID_TIER', 'unknown permission tier');
  if (!isRiskClass(input.risk)) return deny('INVALID_RISK', 'unknown risk class');
  if (!isActionKind(input.actionKind)) return deny('INVALID_ACTION_KIND', 'unknown action kind');
  if (!isNonEmptyString(input.toolName)) return deny('UNKNOWN_TOOL', 'toolName is required');
  const manifest = input.manifest;
  if (manifest === undefined) {
    return deny('UNKNOWN_TOOL', `tool "${input.toolName}" has no registered manifest`);
  }
  if (
    !isPlainRecord(manifest) ||
    !isNonEmptyString(manifest.toolName) ||
    !isRiskClass(manifest.risk) ||
    !isActionKind(manifest.actionKind)
  ) {
    return deny('INVALID_MANIFEST', 'tool manifest is malformed');
  }
  if (manifest.toolName !== input.toolName) {
    return deny('MANIFEST_MISMATCH', 'manifest toolName does not match the requested tool');
  }
  if (manifest.risk !== input.risk) {
    return deny('MANIFEST_MISMATCH', 'declared risk does not match the tool manifest');
  }
  if (manifest.actionKind !== input.actionKind) {
    return deny('MANIFEST_MISMATCH', 'declared action kind does not match the tool manifest');
  }

  const targetCheck = validateTarget(input.target);
  if (!targetCheck.ok) return targetCheck.decision;
  const normalizedTarget = targetCheck.normalizedTarget;

  const destructiveAction =
    input.risk === 'destructive' || DESTRUCTIVE_ACTION_KINDS.has(input.actionKind);

  if (input.tier === 'read_only') {
    if (input.risk !== 'read' || input.actionKind !== 'read') {
      return deny('TIER_FORBIDDEN', 'read_only tier only permits read actions');
    }
    return {
      decision: 'allow',
      reason: 'read action permitted for read_only tier',
      ...(normalizedTarget !== undefined ? { normalizedTarget } : {}),
    };
  }

  if (input.tier === 'workspace') {
    if (destructiveAction) {
      return {
        decision: 'needs_ticket',
        reason: 'destructive action requires a server-issued approval ticket',
        risk: input.risk,
        actionKind: input.actionKind,
        toolName: input.toolName,
        ...(normalizedTarget !== undefined ? { target: normalizedTarget } : {}),
      };
    }
    if (input.risk === 'read' || input.risk === 'write') {
      return {
        decision: 'allow',
        reason: `${input.risk} action permitted in workspace tier`,
        ...(normalizedTarget !== undefined ? { normalizedTarget } : {}),
      };
    }
    return deny('DENY_DEFAULT', 'action denied by default');
  }

  if (input.tier === 'destructive') {
    if (destructiveAction) {
      return {
        decision: 'needs_ticket',
        reason: 'destructive action requires a server-issued approval ticket',
        risk: input.risk,
        actionKind: input.actionKind,
        toolName: input.toolName,
        ...(normalizedTarget !== undefined ? { target: normalizedTarget } : {}),
      };
    }
    if (input.risk === 'read' || input.risk === 'write') {
      return {
        decision: 'allow',
        reason: `${input.risk} action permitted in destructive tier`,
        ...(normalizedTarget !== undefined ? { normalizedTarget } : {}),
      };
    }
    return deny('DENY_DEFAULT', 'action denied by default');
  }

  return deny('INVALID_TIER', 'unknown permission tier');
}

/** Registry-backed gate: tools must be registered before they can be allowed. */
export class PolicyGate {
  private readonly manifests = new Map<string, ToolManifest>();

  constructor(manifests: readonly ToolManifest[] = []) {
    for (const manifest of manifests) this.registerTool(manifest);
  }

  public registerTool(manifest: ToolManifest): void {
    if (
      !isPlainRecord(manifest) ||
      !isNonEmptyString(manifest.toolName) ||
      !isRiskClass(manifest.risk) ||
      !isActionKind(manifest.actionKind)
    ) {
      throw new FreeFallError('POLICY_DENIED', 'Invalid tool manifest', 400);
    }
    this.manifests.set(manifest.toolName, Object.freeze({ ...manifest }));
  }

  public hasTool(toolName: string): boolean {
    return this.manifests.has(toolName);
  }

  public evaluate(input: Omit<PolicyEvaluationInput, 'manifest'>): GateDecision {
    const manifest = isNonEmptyString(input.toolName) ? this.manifests.get(input.toolName) : undefined;
    return evaluatePolicy({ ...input, ...(manifest !== undefined ? { manifest } : {}) });
  }
}

// ----------------------------------------------------------------------------
// Approval tickets (server-side, single-use HMAC-SHA256)
// ----------------------------------------------------------------------------

export const DEFAULT_TICKET_TTL_MS = 120_000;
export const MAX_TICKET_TTL_MS = 300_000;

export interface ApprovalTicket {
  readonly ticketId: string;
  readonly runId: string;
  readonly stepId: string;
  readonly tenantId: string;
  readonly ownerId: string;
  readonly actionKind: ActionKind;
  readonly toolName: string;
  readonly target: string;
  readonly payloadDigestSha256: string;
  readonly riskTier: RiskClass;
  readonly scope: FreeFallApprovalScope;
  readonly nonce: string;
  readonly issuedAt: number;
  readonly expiresAt: number;
  readonly keyId: string;
  readonly signature: string;
}

/** Client-facing ticket view: signature and nonce are never exposed. */
export type PublicApprovalTicket = Omit<ApprovalTicket, 'signature' | 'nonce'>;

export interface IssueApprovalTicketInput {
  readonly runId: string;
  readonly stepId: string;
  readonly tenantId: string;
  readonly ownerId: string;
  readonly actionKind: ActionKind;
  readonly toolName: string;
  readonly target: string;
  readonly riskTier: RiskClass;
  readonly scope?: FreeFallApprovalScope;
  readonly payload?: unknown;
  readonly payloadDigestSha256?: string;
  readonly ttlMs?: number;
}

export interface TicketExpectation {
  readonly tenantId: string;
  readonly ownerId: string;
  readonly runId: string;
  readonly stepId?: string;
  readonly actionKind?: ActionKind;
  readonly toolName?: string;
  readonly target?: string;
  readonly payloadDigestSha256?: string;
}

export interface FreeFallTicketServiceState {
  readonly pending: readonly ApprovalTicket[];
  readonly runTickets: Readonly<Record<string, readonly string[]>>;
  readonly consumed: readonly string[];
  readonly consumedNonces: readonly string[];
  readonly revoked: readonly string[];
  readonly revokedRuns: readonly string[];
}

export interface FreeFallTicketPersistence {
  load(): FreeFallTicketServiceState | undefined;
  save(state: FreeFallTicketServiceState): void;
}

export interface FreeFallApprovalTicketServiceOptions {
  /** Map of keyId -> HMAC secret (supports rotation). */
  readonly keys?: Readonly<Record<string, string | Buffer>>;
  /** Convenience single key (assigned to keyId `k1`). */
  readonly signingKey?: string | Buffer;
  readonly activeKeyId?: string;
  readonly now?: () => number;
  readonly defaultTtlMs?: number;
  readonly maxTtlMs?: number;
  /** Optional durable backing for pending/consumed/nonces/revocations. */
  readonly persistence?: FreeFallTicketPersistence;
}

function computeTicketSignature(key: Buffer, ticket: ApprovalTicket): string {
  const canonical = JSON.stringify([
    'freefall-approval:v1',
    ticket.keyId,
    ticket.ticketId,
    ticket.runId,
    ticket.stepId,
    ticket.tenantId,
    ticket.ownerId,
    ticket.actionKind,
    ticket.toolName,
    ticket.target,
    ticket.payloadDigestSha256,
    ticket.riskTier,
    ticket.scope,
    ticket.nonce,
    ticket.issuedAt,
    ticket.expiresAt,
  ]);
  return createHmac('sha256', key).update(canonical, 'utf8').digest('hex');
}

function ticketInvalid(message: string, code: 'TICKET_INVALID' | 'TICKET_EXPIRED' | 'TICKET_REPLAYED' | 'TICKET_FORBIDDEN' | 'TICKET_REVOKED' = 'TICKET_INVALID', statusCode = 400): never {
  throw new FreeFallError(code, message, statusCode);
}

function requireTicketString(input: Record<string, unknown>, field: string): string {
  const value = input[field];
  if (!isNonEmptyString(value)) ticketInvalid(`Approval ticket field "${field}" is invalid`);
  return value;
}

function parseTicketShape(input: unknown): ApprovalTicket {
  if (typeof input === 'boolean') {
    ticketInvalid('Approval ticket object required; a client boolean approval is never accepted');
  }
  if (!isPlainRecord(input)) {
    ticketInvalid('Approval ticket object required');
  }
  const ticketId = requireTicketString(input, 'ticketId');
  const runId = requireTicketString(input, 'runId');
  const stepId = requireTicketString(input, 'stepId');
  const tenantId = requireTicketString(input, 'tenantId');
  const ownerId = requireTicketString(input, 'ownerId');
  const toolName = requireTicketString(input, 'toolName');
  const target = requireTicketString(input, 'target');
  const nonce = requireTicketString(input, 'nonce');
  const keyId = requireTicketString(input, 'keyId');

  const actionKind = input.actionKind;
  if (!isActionKind(actionKind)) ticketInvalid('Approval ticket actionKind is invalid');
  const riskTier = input.riskTier;
  if (!isRiskClass(riskTier)) ticketInvalid('Approval ticket riskTier is invalid');
  const scope = input.scope;
  if (!isApprovalScope(scope)) ticketInvalid('Approval ticket scope is invalid');
  const payloadDigestSha256 = input.payloadDigestSha256;
  if (typeof payloadDigestSha256 !== 'string' || !SHA256_HEX_PATTERN.test(payloadDigestSha256)) {
    ticketInvalid('Approval ticket payload digest is invalid');
  }
  const issuedAt = input.issuedAt;
  const expiresAt = input.expiresAt;
  if (!isFiniteNumber(issuedAt) || !isFiniteNumber(expiresAt)) {
    ticketInvalid('Approval ticket timestamps are invalid');
  }
  if (expiresAt <= issuedAt) ticketInvalid('Approval ticket expiry is invalid');
  const signature = input.signature;
  if (typeof signature !== 'string' || !SHA256_HEX_PATTERN.test(signature)) {
    ticketInvalid('Approval ticket signature is invalid');
  }
  return {
    ticketId,
    runId,
    stepId,
    tenantId,
    ownerId,
    actionKind,
    toolName,
    target,
    payloadDigestSha256,
    riskTier,
    scope,
    nonce,
    issuedAt,
    expiresAt,
    keyId,
    signature,
  };
}

/**
 * Server-side approval ticket service. Tickets are issued only here, verified
 * with timing-safe HMAC comparison, bound to tenant/owner/run/step/action/
 * payload digest, single-use, TTL'd, key-rotatable, and revocable on Ripcord.
 */
export class FreeFallApprovalTicketService {
  private readonly keys = new Map<string, Buffer>();
  private readonly activeKeyId: string;
  private readonly now: () => number;
  private readonly defaultTtlMs: number;
  private readonly maxTtlMs: number;

  private readonly pending = new Map<string, ApprovalTicket>();
  private readonly runTickets = new Map<string, Set<string>>();
  private readonly consumed = new Set<string>();
  private readonly consumedNonces = new Set<string>();
  private readonly revoked = new Set<string>();
  private readonly revokedRuns = new Set<string>();
  private readonly persistence?: FreeFallTicketPersistence;

  constructor(options: FreeFallApprovalTicketServiceOptions = {}) {
    this.now = options.now ?? (() => Date.now());
    this.persistence = options.persistence;
    this.defaultTtlMs = options.defaultTtlMs ?? DEFAULT_TICKET_TTL_MS;
    this.maxTtlMs = options.maxTtlMs ?? MAX_TICKET_TTL_MS;
    if (!isFiniteNumber(this.defaultTtlMs) || this.defaultTtlMs <= 0) {
      throw new FreeFallError('TICKET_INVALID', 'defaultTtlMs must be a positive number', 400);
    }
    if (!isFiniteNumber(this.maxTtlMs) || this.maxTtlMs <= 0) {
      throw new FreeFallError('TICKET_INVALID', 'maxTtlMs must be a positive number', 400);
    }
    if (this.defaultTtlMs > this.maxTtlMs) {
      throw new FreeFallError('TICKET_INVALID', 'defaultTtlMs cannot exceed maxTtlMs', 400);
    }

    const sourceKeys: Record<string, string | Buffer> = {};
    if (options.keys !== undefined) {
      for (const [keyId, key] of Object.entries(options.keys)) {
        sourceKeys[keyId] = key;
      }
    }
    if (options.signingKey !== undefined) {
      sourceKeys[options.activeKeyId ?? 'k1'] = options.signingKey;
    }
    for (const [keyId, key] of Object.entries(sourceKeys)) {
      if (!isNonEmptyString(keyId)) {
        throw new FreeFallError('TICKET_INVALID', 'keyId must be non-empty', 400);
      }
      const buffer = typeof key === 'string' ? Buffer.from(key, 'utf8') : Buffer.from(key);
      if (buffer.length === 0) {
        throw new FreeFallError('TICKET_INVALID', 'signing key must be non-empty', 400);
      }
      this.keys.set(keyId, buffer);
    }
    if (this.keys.size === 0) {
      this.keys.set('k1', randomBytes(32));
    }
    const requestedActive = options.activeKeyId ?? [...this.keys.keys()][0]!;
    if (!this.keys.has(requestedActive)) {
      throw new FreeFallError('TICKET_INVALID', 'activeKeyId is not present in keys', 400);
    }
    this.activeKeyId = requestedActive;
    const restored = this.persistence?.load();
    if (restored !== undefined) this.restoreState(restored);
  }

  private restoreState(state: FreeFallTicketServiceState): void {
    if (state === null || typeof state !== 'object') return;
    for (const ticket of Array.isArray(state.pending) ? state.pending : []) {
      if (isPlainRecord(ticket) && isNonEmptyString(ticket.ticketId)) {
        this.pending.set(ticket.ticketId, ticket as unknown as ApprovalTicket);
      }
    }
    if (isPlainRecord(state.runTickets)) {
      for (const [runId, ids] of Object.entries(state.runTickets)) {
        if (!isNonEmptyString(runId) || !Array.isArray(ids)) continue;
        const set = new Set<string>();
        for (const id of ids) if (isNonEmptyString(id)) set.add(id);
        this.runTickets.set(runId, set);
      }
    }
    for (const id of Array.isArray(state.consumed) ? state.consumed : []) {
      if (isNonEmptyString(id)) this.consumed.add(id);
    }
    for (const nonce of Array.isArray(state.consumedNonces) ? state.consumedNonces : []) {
      if (isNonEmptyString(nonce)) this.consumedNonces.add(nonce);
    }
    for (const id of Array.isArray(state.revoked) ? state.revoked : []) {
      if (isNonEmptyString(id)) this.revoked.add(id);
    }
    for (const runId of Array.isArray(state.revokedRuns) ? state.revokedRuns : []) {
      if (isNonEmptyString(runId)) this.revokedRuns.add(runId);
    }
  }

  private snapshotState(): FreeFallTicketServiceState {
    const runTickets: Record<string, readonly string[]> = {};
    for (const [runId, ids] of this.runTickets) runTickets[runId] = [...ids];
    return {
      pending: [...this.pending.values()],
      runTickets,
      consumed: [...this.consumed],
      consumedNonces: [...this.consumedNonces],
      revoked: [...this.revoked],
      revokedRuns: [...this.revokedRuns],
    };
  }

  private persistState(): void {
    this.persistence?.save(this.snapshotState());
  }

  public static digestPayload(payload: unknown): string {
    return digestPayload(payload);
  }

  public issue(input: IssueApprovalTicketInput): ApprovalTicket {
    if (!isPlainRecord(input)) {
      throw new FreeFallError('TICKET_INVALID', 'Ticket request must be an object', 400);
    }
    const requiredStrings = [
      'runId',
      'stepId',
      'tenantId',
      'ownerId',
      'toolName',
      'target',
    ] as const;
    for (const field of requiredStrings) {
      if (!isNonEmptyString(input[field])) {
        throw new FreeFallError('TICKET_INVALID', `Ticket field "${field}" is required`, 400);
      }
    }
    if (!isActionKind(input.actionKind)) {
      throw new FreeFallError('TICKET_INVALID', 'Ticket actionKind is invalid', 400);
    }
    if (!isRiskClass(input.riskTier)) {
      throw new FreeFallError('TICKET_INVALID', 'Ticket riskTier is invalid', 400);
    }
    if (input.riskTier === 'destructive' && !DESTRUCTIVE_ACTION_KINDS.has(input.actionKind)) {
      // Destructive risk with a non-destructive actionKind is still allowed to
      // be ticketed, but only for known action kinds (checked above).
    }
    const scope: FreeFallApprovalScope = input.scope === undefined ? 'once' : input.scope;
    if (!isApprovalScope(scope)) {
      throw new FreeFallError('TICKET_INVALID', 'Ticket scope is invalid', 400);
    }
    if (input.target.length > 2048) {
      throw new FreeFallError('TICKET_INVALID', 'Ticket target exceeds 2048 characters', 400);
    }

    let payloadDigestSha256: string;
    if (input.payload !== undefined) {
      payloadDigestSha256 = digestPayload(input.payload);
      if (
        input.payloadDigestSha256 !== undefined &&
        (typeof input.payloadDigestSha256 !== 'string' ||
          !SHA256_HEX_PATTERN.test(input.payloadDigestSha256) ||
          input.payloadDigestSha256 !== payloadDigestSha256)
      ) {
        throw new FreeFallError('TICKET_INVALID', 'payloadDigestSha256 does not match payload', 400);
      }
    } else if (typeof input.payloadDigestSha256 === 'string' && SHA256_HEX_PATTERN.test(input.payloadDigestSha256)) {
      payloadDigestSha256 = input.payloadDigestSha256;
    } else {
      throw new FreeFallError('TICKET_INVALID', 'payload or payloadDigestSha256 is required', 400);
    }

    const ttlMs = input.ttlMs ?? this.defaultTtlMs;
    if (!isFiniteNumber(ttlMs) || ttlMs <= 0 || ttlMs > this.maxTtlMs) {
      throw new FreeFallError(
        'TICKET_INVALID',
        `ttlMs must be a positive number no greater than ${this.maxTtlMs}`,
        400,
      );
    }

    const issuedAt = this.now();
    if (!isFiniteNumber(issuedAt)) {
      throw new FreeFallError('INVALID_CLOCK', 'Clock returned a non-finite timestamp', 500);
    }
    const expiresAt = issuedAt + ttlMs;
    const unsigned: ApprovalTicket = {
      ticketId: `fft_${randomUUID()}`,
      runId: input.runId,
      stepId: input.stepId,
      tenantId: input.tenantId,
      ownerId: input.ownerId,
      actionKind: input.actionKind,
      toolName: input.toolName,
      target: input.target,
      payloadDigestSha256,
      riskTier: input.riskTier,
      scope,
      nonce: randomBytes(24).toString('hex'),
      issuedAt,
      expiresAt,
      keyId: this.activeKeyId,
      signature: '',
    };
    const key = this.keys.get(this.activeKeyId)!;
    const ticket: ApprovalTicket = Object.freeze({
      ...unsigned,
      signature: computeTicketSignature(key, unsigned),
    });
    this.pending.set(ticket.ticketId, ticket);
    let runSet = this.runTickets.get(ticket.runId);
    if (runSet === undefined) {
      runSet = new Set<string>();
      this.runTickets.set(ticket.runId, runSet);
    }
    runSet.add(ticket.ticketId);
    this.persistState();
    return ticket;
  }

  public verify(ticketInput: unknown, expected: TicketExpectation): ApprovalTicket {
    const ticket = parseTicketShape(ticketInput);
    if (!isPlainRecord(expected)) {
      ticketInvalid('Ticket expectation is invalid');
    }
    const key = this.keys.get(ticket.keyId);
    if (key === undefined) {
      ticketInvalid('Approval ticket was signed with an unknown key');
    }
    const expectedSignature = computeTicketSignature(key, ticket);
    if (!safeEqualHex(expectedSignature, ticket.signature)) {
      ticketInvalid('Approval ticket signature is invalid');
    }
    if (this.revoked.has(ticket.ticketId) || this.revokedRuns.has(ticket.runId)) {
      ticketInvalid('Approval ticket has been revoked', 'TICKET_REVOKED', 403);
    }
    if (this.consumed.has(ticket.ticketId) || this.consumedNonces.has(ticket.nonce)) {
      ticketInvalid('Approval ticket has already been used', 'TICKET_REPLAYED', 409);
    }
    const nowMs = this.now();
    if (!isFiniteNumber(nowMs)) {
      throw new FreeFallError('INVALID_CLOCK', 'Clock returned a non-finite timestamp', 500);
    }
    if (nowMs >= ticket.expiresAt) {
      ticketInvalid('Approval ticket has expired', 'TICKET_EXPIRED', 410);
    }
    if (ticket.tenantId !== expected.tenantId || ticket.ownerId !== expected.ownerId) {
      ticketInvalid('Approval ticket does not belong to this tenant/owner', 'TICKET_FORBIDDEN', 403);
    }
    if (ticket.runId !== expected.runId) {
      ticketInvalid('Approval ticket is bound to a different run', 'TICKET_FORBIDDEN', 403);
    }
    if (
      (expected.stepId !== undefined && ticket.stepId !== expected.stepId) ||
      (expected.actionKind !== undefined && ticket.actionKind !== expected.actionKind) ||
      (expected.toolName !== undefined && ticket.toolName !== expected.toolName) ||
      (expected.target !== undefined && ticket.target !== expected.target) ||
      (expected.payloadDigestSha256 !== undefined &&
        ticket.payloadDigestSha256 !== expected.payloadDigestSha256)
    ) {
      ticketInvalid('Approval ticket does not match the requested action');
    }
    return ticket;
  }

  /**
   * Verify + consume atomically. A consumed ticket can never be used again
   * (replay is rejected with 409).
   */
  public consume(ticketInput: unknown, expected: TicketExpectation): ApprovalTicket {
    const ticket = this.verify(ticketInput, expected);
    this.pending.delete(ticket.ticketId);
    this.consumed.add(ticket.ticketId);
    this.consumedNonces.add(ticket.nonce);
    this.persistState();
    return ticket;
  }

  public revoke(ticketId: string): boolean {
    if (!isNonEmptyString(ticketId)) return false;
    this.pending.delete(ticketId);
    const existed = this.revoked.has(ticketId) || this.runTicketsHas(ticketId);
    this.revoked.add(ticketId);
    this.persistState();
    return existed;
  }

  /** Ripcord: revoke every outstanding ticket for a run. */
  public revokeAllForRun(runId: string): number {
    if (!isNonEmptyString(runId)) return 0;
    this.revokedRuns.add(runId);
    const ids = this.runTickets.get(runId);
    if (ids === undefined) {
      this.persistState();
      return 0;
    }
    let count = 0;
    for (const id of ids) {
      this.pending.delete(id);
      this.revoked.add(id);
      count += 1;
    }
    this.persistState();
    return count;
  }

  public isRevoked(ticketId: string): boolean {
    return this.revoked.has(ticketId);
  }

  public listPending(tenantId: string, ownerId: string): PublicApprovalTicket[] {
    const out: PublicApprovalTicket[] = [];
    for (const ticket of this.pending.values()) {
      if (ticket.tenantId === tenantId && ticket.ownerId === ownerId) {
        out.push(this.publicView(ticket));
      }
    }
    return out;
  }

  public publicView(ticket: ApprovalTicket): PublicApprovalTicket {
    return Object.freeze({
      ticketId: ticket.ticketId,
      runId: ticket.runId,
      stepId: ticket.stepId,
      tenantId: ticket.tenantId,
      ownerId: ticket.ownerId,
      actionKind: ticket.actionKind,
      toolName: ticket.toolName,
      target: ticket.target,
      payloadDigestSha256: ticket.payloadDigestSha256,
      riskTier: ticket.riskTier,
      scope: ticket.scope,
      issuedAt: ticket.issuedAt,
      expiresAt: ticket.expiresAt,
      keyId: ticket.keyId,
    });
  }

  private runTicketsHas(ticketId: string): boolean {
    for (const ids of this.runTickets.values()) {
      if (ids.has(ticketId)) return true;
    }
    return false;
  }
}

export function createFreeFallApprovalTicketService(
  options?: FreeFallApprovalTicketServiceOptions,
): FreeFallApprovalTicketService {
  return new FreeFallApprovalTicketService(options);
}
