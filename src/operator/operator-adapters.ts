import { randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';

export type OperatorSurface = 'android' | 'desktop' | 'browser-qa';

export type OperatorErrorCode =
  | 'OPERATOR_SESSION_EXPIRED'
  | 'OPERATOR_TENANT_MISMATCH'
  | 'OPERATOR_CONFIRMATION_REQUIRED'
  | 'OPERATOR_UNAUTHORIZED_APP'
  | 'OPERATOR_THIRD_PARTY_FORBIDDEN'
  | 'OPERATOR_TARGET_REQUIRED';

export class OperatorError extends Error {
  public readonly code: OperatorErrorCode;

  constructor(code: OperatorErrorCode, message: string) {
    super(message);
    this.name = 'OperatorError';
    this.code = code;
  }
}

export interface OperatorSession {
  readonly sessionId: string;
  readonly surface: OperatorSurface;
  readonly engineRef: 'zai-org/Open-AutoGLM' | 'stepfun-ai/gelab-zero' | 'browser-use/browser-use';
  readonly license: 'Apache-2.0' | 'MIT';
  readonly tenantId: string;
  readonly userId: string;
  readonly recordingEnabled: true;
  readonly allowedApps?: readonly string[];
  readonly allowedHosts?: readonly string[];
  readonly expiresAtMs: number;
}

export interface OperatorActionInput {
  readonly sessionId: string;
  readonly tenantId: string;
  readonly targetAppOrWindow: string;
  readonly targetUrl?: string;
  readonly kind: 'tap' | 'type' | 'navigate' | 'delete' | 'purchase' | 'send' | 'permission_change';
  readonly detail: string;
  readonly confirmationId?: string;
  readonly confirmationToken?: string;
}

export interface OperatorActionAudit {
  readonly actionId: string;
  readonly sessionId: string;
  readonly surface: OperatorSurface;
  readonly targetAppOrWindow: string;
  readonly kind: OperatorActionInput['kind'];
  readonly detail: string;
  readonly recordedAtMs: number;
}

interface PendingConfirmation {
  readonly confirmationId: string;
  readonly confirmationToken: string;
  readonly sessionId: string;
  readonly tenantId: string;
  readonly approverId: string;
  readonly targetAppOrWindow: string;
  readonly kind: OperatorActionInput['kind'];
  readonly detail: string;
  readonly expiresAtMs: number;
  used: boolean;
}

const DESTRUCTIVE_KINDS = new Set<OperatorActionInput['kind']>([
  'delete',
  'purchase',
  'send',
  'permission_change',
]);

const DEFAULT_OWNED_BROWSER_QA_HOSTS = new Set([
  'quantrinity.in',
  'quantmail.in',
]);

function isOwnedStagingHost(hostname: string, allowlist: ReadonlySet<string>): boolean {
  const h = hostname.trim().toLowerCase();
  for (const allowed of allowlist) {
    if (h === allowed || h.endsWith(`.${allowed}`)) return true;
  }
  return false;
}

function constantTimeEquals(a: string | undefined, b: string): boolean {
  if (typeof a !== 'string') return false;
  const ba = Buffer.from(a, 'utf8');
  const bb = Buffer.from(b, 'utf8');
  return ba.length === bb.length && timingSafeEqual(ba, bb);
}

/**
 * First-party Operator Controller (SPEC §9.3, PLAN §6.1 I2):
 * - Android (`Open-AutoGLM`): requires explicit non-empty `allowedApps`, recording always ON.
 * - Desktop (`gelab-zero`): visible target window declared on every action.
 * - Browser QA (`browser-use`): strictly owned QuantOS domains (loopback disallowed by default).
 * - Destructive actions require server-issued, single-use random confirmation nonce from an approver.
 */
export class QuantOperatorController {
  private readonly sessions = new Map<string, OperatorSession>();
  private readonly pendingConfirmations = new Map<string, PendingConfirmation>();
  private readonly audit: OperatorActionAudit[] = [];
  private readonly now: () => number;

  constructor(options: { now?: () => number } = {}) {
    this.now = options.now ?? (() => Date.now());
  }

  openSession(params: {
    surface: OperatorSurface;
    tenantId: string;
    userId: string;
    ttlMs?: number;
    allowedApps?: readonly string[];
    allowedHosts?: readonly string[];
  }): OperatorSession {
    if (params.surface === 'android' && (!params.allowedApps || params.allowedApps.length === 0)) {
      throw new OperatorError(
        'OPERATOR_UNAUTHORIZED_APP',
        'Android operator sessions require an explicit non-empty allowedApps allowlist',
      );
    }

    const engineMap: Record<OperatorSurface, { ref: OperatorSession['engineRef']; license: OperatorSession['license'] }> = {
      android: { ref: 'zai-org/Open-AutoGLM', license: 'Apache-2.0' },
      desktop: { ref: 'stepfun-ai/gelab-zero', license: 'MIT' },
      'browser-qa': { ref: 'browser-use/browser-use', license: 'MIT' },
    };
    const meta = engineMap[params.surface];
    const session: OperatorSession = {
      sessionId: `op_${randomUUID()}`,
      surface: params.surface,
      engineRef: meta.ref,
      license: meta.license,
      tenantId: params.tenantId,
      userId: params.userId,
      recordingEnabled: true,
      allowedApps: params.allowedApps ? [...params.allowedApps] : undefined,
      allowedHosts: params.allowedHosts ? [...params.allowedHosts] : undefined,
      expiresAtMs: this.now() + (params.ttlMs ?? 300_000),
    };
    this.sessions.set(session.sessionId, session);
    return session;
  }

  /**
   * Server-side out-of-band confirmation nonce issued after explicit human prompt.
   * Single-use, non-deterministic, bound to session + tenant + approver + target + kind + detail.
   */
  issueConfirmation(params: {
    sessionId: string;
    tenantId: string;
    approverId: string;
    targetAppOrWindow: string;
    kind: OperatorActionInput['kind'];
    detail: string;
    ttlMs?: number;
  }): { readonly confirmationId: string; readonly confirmationToken: string } {
    const session = this.sessions.get(params.sessionId);
    if (!session || session.expiresAtMs <= this.now()) {
      throw new OperatorError('OPERATOR_SESSION_EXPIRED', `Operator session "${params.sessionId}" is missing or expired`);
    }
    if (session.tenantId !== params.tenantId) {
      throw new OperatorError('OPERATOR_TENANT_MISMATCH', 'Cross-tenant confirmation issuance denied');
    }
    const confirmationId = `opconf_${randomUUID()}`;
    const confirmationToken = randomBytes(32).toString('hex');
    this.pendingConfirmations.set(confirmationId, {
      confirmationId,
      confirmationToken,
      sessionId: params.sessionId,
      tenantId: params.tenantId,
      approverId: params.approverId,
      targetAppOrWindow: params.targetAppOrWindow,
      kind: params.kind,
      detail: params.detail,
      expiresAtMs: this.now() + (params.ttlMs ?? 60_000),
      used: false,
    });
    return { confirmationId, confirmationToken };
  }

  performAction(input: OperatorActionInput): OperatorActionAudit {
    const session = this.sessions.get(input.sessionId);
    if (!session || session.expiresAtMs <= this.now()) {
      throw new OperatorError('OPERATOR_SESSION_EXPIRED', `Operator session "${input.sessionId}" is missing or expired`);
    }
    if (session.tenantId !== input.tenantId) {
      throw new OperatorError('OPERATOR_TENANT_MISMATCH', 'Cross-tenant operator control is forbidden');
    }
    if (!input.targetAppOrWindow || input.targetAppOrWindow.trim() === '') {
      throw new OperatorError('OPERATOR_TARGET_REQUIRED', 'Operator must state the target app/window before acting');
    }

    if (session.surface === 'android' && (!session.allowedApps || !session.allowedApps.includes(input.targetAppOrWindow))) {
      throw new OperatorError(
        'OPERATOR_UNAUTHORIZED_APP',
        `Android app "${input.targetAppOrWindow}" is not in the session authorized app allowlist`,
      );
    }

    if (session.surface === 'browser-qa') {
      if (!input.targetUrl) {
        throw new OperatorError('OPERATOR_TARGET_REQUIRED', 'Browser QA action requires targetUrl');
      }
      let hostname = '';
      try {
        hostname = new URL(input.targetUrl).hostname;
      } catch {
        throw new OperatorError('OPERATOR_THIRD_PARTY_FORBIDDEN', `Invalid URL "${input.targetUrl}"`);
      }
      const allowlist = session.allowedHosts
        ? new Set(session.allowedHosts.map((h) => h.toLowerCase()))
        : DEFAULT_OWNED_BROWSER_QA_HOSTS;
      if (!isOwnedStagingHost(hostname, allowlist)) {
        throw new OperatorError(
          'OPERATOR_THIRD_PARTY_FORBIDDEN',
          `Browser QA operator is restricted to owned/staging sites; "${hostname}" is forbidden`,
        );
      }
    }

    if (DESTRUCTIVE_KINDS.has(input.kind)) {
      const pending = input.confirmationId ? this.pendingConfirmations.get(input.confirmationId) : undefined;
      const valid =
        pending !== undefined &&
        !pending.used &&
        pending.expiresAtMs > this.now() &&
        pending.sessionId === input.sessionId &&
        pending.tenantId === input.tenantId &&
        pending.targetAppOrWindow === input.targetAppOrWindow &&
        pending.kind === input.kind &&
        pending.detail === input.detail &&
        constantTimeEquals(input.confirmationToken, pending.confirmationToken);

      if (!valid) {
        throw new OperatorError(
          'OPERATOR_CONFIRMATION_REQUIRED',
          `Destructive operator action "${input.kind}" on "${input.targetAppOrWindow}" requires a valid single-use server confirmation`,
        );
      }
      pending.used = true;
      this.pendingConfirmations.delete(input.confirmationId!);
    }

    const record: OperatorActionAudit = {
      actionId: `act_${randomUUID()}`,
      sessionId: session.sessionId,
      surface: session.surface,
      targetAppOrWindow: input.targetAppOrWindow,
      kind: input.kind,
      detail: input.detail,
      recordedAtMs: this.now(),
    };
    this.audit.push(record);
    return record;
  }

  getAuditLog(sessionId: string, tenantId: string): readonly OperatorActionAudit[] {
    const session = this.sessions.get(sessionId);
    if (!session || session.tenantId !== tenantId) {
      throw new OperatorError('OPERATOR_TENANT_MISMATCH', 'Cannot read audit log for foreign or unknown session');
    }
    return this.audit.filter((a) => a.sessionId === sessionId);
  }
}
