import { describe, expect, it } from 'vitest';
import { QuantOperatorController } from '../../src/operator/operator-adapters.js';

describe('Phase 5 I2 — QuantOperator Adapters (Open-AutoGLM, gelab-zero, browser-use QA-only)', () => {
  it('restricts browser-use strictly to owned QuantOS domains (blocks third-party & loopback by default)', () => {
    const ctrl = new QuantOperatorController();
    const session = ctrl.openSession({ surface: 'browser-qa', tenantId: 't1', userId: 'u1' });

    const ok = ctrl.performAction({
      sessionId: session.sessionId,
      tenantId: 't1',
      targetAppOrWindow: 'Chromium-QA',
      targetUrl: 'https://ai.quantrinity.in/health',
      kind: 'navigate',
      detail: 'open health check',
    });
    expect(ok.surface).toBe('browser-qa');

    for (const forbiddenUrl of ['https://bank.example.com/login', 'http://127.0.0.1:8080/admin']) {
      expect(() =>
        ctrl.performAction({
          sessionId: session.sessionId,
          tenantId: 't1',
          targetAppOrWindow: 'Chromium-QA',
          targetUrl: forbiddenUrl,
          kind: 'navigate',
          detail: 'blocked site',
        }),
      ).toThrowError(/restricted to owned\/staging sites/i);
    }
  });

  it('requires Android allowedApps, enforces single-use server confirmation nonces, tenant-scoped audit reads, and session expiry', () => {
    let clock = 50_000;
    const ctrl = new QuantOperatorController({ now: () => clock });

    // Android without allowedApps fails closed
    expect(() => ctrl.openSession({ surface: 'android', tenantId: 't1', userId: 'u1' })).toThrowError(
      /allowedApps allowlist/i,
    );

    const session = ctrl.openSession({
      surface: 'android',
      tenantId: 't1',
      userId: 'u1',
      ttlMs: 1_000,
      allowedApps: ['in.quantrinity.zing', 'in.quantmail.app'],
    });
    expect(session.recordingEnabled).toBe(true);

    // Unauthorized app blocked
    expect(() =>
      ctrl.performAction({
        sessionId: session.sessionId,
        tenantId: 't1',
        targetAppOrWindow: 'com.thirdparty.wallet',
        kind: 'tap',
        detail: 'tap button',
      }),
    ).toThrowError(/authorized app allowlist/i);

    // Destructive send blocked without server-issued confirmation
    expect(() =>
      ctrl.performAction({
        sessionId: session.sessionId,
        tenantId: 't1',
        targetAppOrWindow: 'in.quantmail.app',
        kind: 'send',
        detail: 'send email draft-1',
      }),
    ).toThrowError(/single-use server confirmation/i);

    // Server-issued confirmation works ONCE; replay fails
    const issued = ctrl.issueConfirmation({
      sessionId: session.sessionId,
      tenantId: 't1',
      approverId: 'owner@quantrinity.in',
      targetAppOrWindow: 'in.quantmail.app',
      kind: 'send',
      detail: 'send email draft-1',
    });

    const done = ctrl.performAction({
      sessionId: session.sessionId,
      tenantId: 't1',
      targetAppOrWindow: 'in.quantmail.app',
      kind: 'send',
      detail: 'send email draft-1',
      confirmationId: issued.confirmationId,
      confirmationToken: issued.confirmationToken,
    });
    expect(done.kind).toBe('send');

    expect(() =>
      ctrl.performAction({
        sessionId: session.sessionId,
        tenantId: 't1',
        targetAppOrWindow: 'in.quantmail.app',
        kind: 'send',
        detail: 'send email draft-1',
        confirmationId: issued.confirmationId,
        confirmationToken: issued.confirmationToken,
      }),
    ).toThrowError(/single-use server confirmation/i);

    // Audit log is tenant-scoped
    expect(ctrl.getAuditLog(session.sessionId, 't1')).toHaveLength(1);
    expect(() => ctrl.getAuditLog(session.sessionId, 't-other')).toThrowError(/foreign or unknown session/i);

    // Session expires after TTL
    clock += 2_000;
    expect(() =>
      ctrl.performAction({
        sessionId: session.sessionId,
        tenantId: 't1',
        targetAppOrWindow: 'in.quantmail.app',
        kind: 'tap',
        detail: 'late tap',
      }),
    ).toThrowError(/expired/i);
  });
});
