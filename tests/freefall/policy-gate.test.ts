import { describe, expect, it } from 'vitest';
import { FreeFallError } from '../../src/freefall/contracts.js';
import {
  FreeFallApprovalTicketService,
  PolicyGate,
  checkCommandPolicy,
  checkPathPolicy,
  evaluatePolicy,
  type ApprovalTicket,
  type IssueApprovalTicketInput,
  type TicketExpectation,
  type ToolManifest,
} from '../../src/freefall/policy-gate.js';

function capture(fn: () => unknown): FreeFallError {
  try {
    fn();
  } catch (error) {
    if (error instanceof FreeFallError) return error;
    throw error;
  }
  throw new Error('Expected FreeFallError');
}

const manifest: ToolManifest = {
  toolName: 'mail.send',
  risk: 'destructive',
  actionKind: 'send',
};
const writeManifest: ToolManifest = {
  toolName: 'file.write',
  risk: 'write',
  actionKind: 'write',
};
const readManifest: ToolManifest = {
  toolName: 'drive.read',
  risk: 'read',
  actionKind: 'read',
};

function ticketInput(overrides: Partial<IssueApprovalTicketInput> = {}): IssueApprovalTicketInput {
  return {
    runId: 'run-1',
    stepId: 'step-7',
    tenantId: 'tenant-a',
    ownerId: 'owner-1',
    actionKind: 'send',
    toolName: 'mail.send',
    target: 'mailto:ap@vendor.example',
    payload: { to: 'ap@vendor.example', subject: 'Invoice', amount: 48200 },
    riskTier: 'destructive',
    scope: 'once',
    ...overrides,
  };
}

function expectation(overrides: Partial<TicketExpectation> = {}): TicketExpectation {
  return {
    tenantId: 'tenant-a',
    ownerId: 'owner-1',
    runId: 'run-1',
    stepId: 'step-7',
    actionKind: 'send',
    toolName: 'mail.send',
    target: 'mailto:ap@vendor.example',
    payloadDigestSha256: FreeFallApprovalTicketService.digestPayload({
      to: 'ap@vendor.example',
      subject: 'Invoice',
      amount: 48200,
    }),
    ...overrides,
  };
}

describe('Free Fall FF-02 — path & command policy', () => {
  it('allows workspace-relative paths and rejects traversal/protected locations', () => {
    expect(checkPathPolicy('reports/q3/invoices.csv')).toEqual({
      ok: true,
      normalized: 'reports/q3/invoices.csv',
    });
    expect(checkPathPolicy('.gitignore')).toEqual({ ok: true, normalized: '.gitignore' });

    for (const bad of [
      '../secrets.txt',
      'a/../../etc/passwd',
      '.git/config',
      'repo/.git/HEAD',
      '.env',
      '.env.local',
      'config/.env.production',
      '~/.ssh/id_rsa',
      '/etc/passwd',
      'C:\\Users\\me\\secret.txt',
      '%2e%2e/secret',
      'keys/id_rsa',
      'private/notes.txt',
      'a\\..\\b',
      '',
    ]) {
      const decision = checkPathPolicy(bad);
      expect(decision.ok, `expected ${JSON.stringify(bad)} to be denied`).toBe(false);
    }
  });

  it('enforces binary/subcommand allowlists and shell-metachar rejection', () => {
    expect(checkCommandPolicy('ls reports')).toMatchObject({ ok: true, binary: 'ls' });
    expect(checkCommandPolicy('git status --short')).toMatchObject({ ok: true, binary: 'git' });
    expect(checkCommandPolicy('npm test')).toMatchObject({ ok: true, binary: 'npm' });

    for (const bad of [
      'rm -rf /',
      'sudo ls',
      'curl https://evil.example',
      'git push origin main',
      'git branch -D main',
      'npm publish',
      'npm install',
      'ls; rm -rf /',
      'ls && cat /etc/passwd',
      'ls | grep x',
      'echo $(whoami)',
      'echo `id`',
      'cat .env',
      'cat ../secret',
      'cat ~/.ssh/id_rsa',
      'node -e "process.exit(1)"',
      'node --eval=1',
      'python -c 1',
      'FOO=bar ls',
      '/bin/ls',
      'unknown-binary --flag',
      '',
    ]) {
      const decision = checkCommandPolicy(bad);
      expect(decision.ok, `expected ${JSON.stringify(bad)} to be denied`).toBe(false);
    }
  });
});

describe('Free Fall FF-02 — policy gate decisions', () => {
  it('fails closed on unknown tools and malformed inputs', () => {
    const unknown = evaluatePolicy({
      tier: 'workspace',
      risk: 'read',
      actionKind: 'read',
      toolName: 'mystery.tool',
    });
    expect(unknown).toMatchObject({ decision: 'deny', code: 'UNKNOWN_TOOL' });

    const gate = new PolicyGate([readManifest]);
    expect(gate.evaluate({ tier: 'workspace', risk: 'read', actionKind: 'read', toolName: 'mystery.tool' }))
      .toMatchObject({ decision: 'deny', code: 'UNKNOWN_TOOL' });
    expect(gate.evaluate({ tier: 'workspace', risk: 'read', actionKind: 'read', toolName: 'drive.read' }))
      .toMatchObject({ decision: 'allow' });

    expect(
      evaluatePolicy({
        tier: 'root' as never,
        risk: 'read',
        actionKind: 'read',
        toolName: 'drive.read',
        manifest: readManifest,
      }),
    ).toMatchObject({ decision: 'deny', code: 'INVALID_TIER' });
    expect(
      evaluatePolicy({
        tier: 'workspace',
        risk: 'write',
        actionKind: 'read',
        toolName: 'drive.read',
        manifest: readManifest,
      }),
    ).toMatchObject({ decision: 'deny', code: 'MANIFEST_MISMATCH' });
  });

  it('enforces tiers: read_only denies writes, workspace needs ticket for destructive', () => {
    expect(
      evaluatePolicy({
        tier: 'read_only',
        risk: 'read',
        actionKind: 'read',
        toolName: 'drive.read',
        target: { kind: 'path', value: 'invoices/q3.csv' },
        manifest: readManifest,
      }),
    ).toMatchObject({ decision: 'allow', normalizedTarget: 'invoices/q3.csv' });

    expect(
      evaluatePolicy({
        tier: 'read_only',
        risk: 'write',
        actionKind: 'write',
        toolName: 'file.write',
        manifest: writeManifest,
      }),
    ).toMatchObject({ decision: 'deny', code: 'TIER_FORBIDDEN' });

    expect(
      evaluatePolicy({
        tier: 'workspace',
        risk: 'write',
        actionKind: 'write',
        toolName: 'file.write',
        manifest: writeManifest,
      }),
    ).toMatchObject({ decision: 'allow' });

    expect(
      evaluatePolicy({
        tier: 'workspace',
        risk: 'destructive',
        actionKind: 'send',
        toolName: 'mail.send',
        manifest,
      }),
    ).toMatchObject({ decision: 'needs_ticket', risk: 'destructive', actionKind: 'send' });

    expect(
      evaluatePolicy({
        tier: 'destructive',
        risk: 'destructive',
        actionKind: 'delete',
        toolName: 'mail.send',
        manifest: { toolName: 'mail.send', risk: 'destructive', actionKind: 'delete' },
      }),
    ).toMatchObject({ decision: 'needs_ticket' });
  });

  it('blocks protected paths and SSRF targets even at higher tiers', () => {
    expect(
      evaluatePolicy({
        tier: 'destructive',
        risk: 'write',
        actionKind: 'write',
        toolName: 'file.write',
        target: { kind: 'path', value: '.git/config' },
        manifest: writeManifest,
      }),
    ).toMatchObject({ decision: 'deny', code: 'PATH_PROTECTED' });

    expect(
      evaluatePolicy({
        tier: 'workspace',
        risk: 'write',
        actionKind: 'write',
        toolName: 'file.write',
        target: { kind: 'command', value: 'rm -rf /' },
        manifest: writeManifest,
      }),
    ).toMatchObject({ decision: 'deny', code: 'COMMAND_DENIED' });

    expect(
      evaluatePolicy({
        tier: 'workspace',
        risk: 'write',
        actionKind: 'write',
        toolName: 'file.write',
        target: { kind: 'url', value: 'http://169.254.169.254/latest/meta-data' },
        manifest: writeManifest,
      }),
    ).toMatchObject({ decision: 'deny', code: 'TARGET_SSRF_BLOCKED' });
  });
});

describe('Free Fall FF-02 — HMAC approval tickets', () => {
  it('issues, verifies (timing-safe), and consumes a ticket once', () => {
    const service = new FreeFallApprovalTicketService({ signingKey: 'unit-test-secret', now: () => 1_000 });
    const ticket = service.issue(ticketInput());
    expect(ticket.ticketId).toMatch(/^fft_/);
    expect(ticket.nonce).toMatch(/^[0-9a-f]{48}$/);
    expect(ticket.signature).toMatch(/^[0-9a-f]{64}$/);
    expect(ticket.keyId).toBe('k1');
    expect(ticket.expiresAt - ticket.issuedAt).toBe(120_000);

    expect(service.verify(ticket, expectation()).ticketId).toBe(ticket.ticketId);
    expect(service.consume(ticket, expectation()).ticketId).toBe(ticket.ticketId);

    const replay = capture(() => service.consume(ticket, expectation()));
    expect(replay.code).toBe('TICKET_REPLAYED');
    expect(replay.statusCode).toBe(409);

    const replayVerify = capture(() => service.verify(ticket, expectation()));
    expect(replayVerify.code).toBe('TICKET_REPLAYED');
  });

  it('rejects expired, revoked, forged, and tampered tickets', () => {
    let clock = 1_000;
    const service = new FreeFallApprovalTicketService({ signingKey: 'secret', now: () => clock });
    const ticket = service.issue(ticketInput({ ttlMs: 5_000 }));

    // Forged signature (wrong key).
    const other = new FreeFallApprovalTicketService({ signingKey: 'other-secret', now: () => clock });
    const forged = capture(() => other.verify(ticket, expectation()));
    expect(forged.code).toBe('TICKET_INVALID');

    // Tampered field breaks HMAC.
    const tampered: ApprovalTicket = { ...ticket, target: 'mailto:attacker@evil.example' };
    const tamperedError = capture(() => service.verify(tampered, expectation()));
    expect(tamperedError.code).toBe('TICKET_INVALID');

    // Wrong action digest in expectation is rejected without echoing the digest.
    const wrongDigest = FreeFallApprovalTicketService.digestPayload({ to: 'other@example.com' });
    const mismatch = capture(() =>
      service.verify(ticket, expectation({ payloadDigestSha256: wrongDigest })),
    );
    expect(mismatch.code).toBe('TICKET_INVALID');
    expect(mismatch.message).not.toContain(wrongDigest);
    expect(mismatch.message).not.toContain(ticket.payloadDigestSha256);

    // Wrong actionKind/tool/target/step are rejected.
    expect(capture(() => service.verify(ticket, expectation({ actionKind: 'delete' }))).code).toBe(
      'TICKET_INVALID',
    );
    expect(capture(() => service.verify(ticket, expectation({ target: 'mailto:x@y.z' }))).code).toBe(
      'TICKET_INVALID',
    );

    // Cross-tenant / cross-owner / wrong run are forbidden.
    expect(capture(() => service.verify(ticket, expectation({ tenantId: 'tenant-b' }))).code).toBe(
      'TICKET_FORBIDDEN',
    );
    expect(capture(() => service.verify(ticket, expectation({ ownerId: 'owner-2' }))).code).toBe(
      'TICKET_FORBIDDEN',
    );
    expect(capture(() => service.verify(ticket, expectation({ runId: 'run-2' }))).code).toBe(
      'TICKET_FORBIDDEN',
    );

    // Expiry.
    clock += 5_000;
    const expired = capture(() => service.verify(ticket, expectation()));
    expect(expired.code).toBe('TICKET_EXPIRED');
    expect(expired.statusCode).toBe(410);
  });

  it('never accepts a client boolean or trivially forged ticket object', () => {
    const service = new FreeFallApprovalTicketService({ signingKey: 'secret', now: () => 1_000 });
    for (const bad of [true, false, null, undefined, 'ticket', { approved: true }]) {
      const error = capture(() => service.consume(bad, expectation()));
      expect(error.code).toBe('TICKET_INVALID');
    }
    const missingSig = service.issue(ticketInput());
    const stripped = { ...missingSig, signature: '' };
    expect(capture(() => service.consume(stripped, expectation())).code).toBe('TICKET_INVALID');
  });

  it('supports key rotation by keyId and rejects unknown keys', () => {
    let clock = 1_000;
    const service = new FreeFallApprovalTicketService({
      keys: { k1: 'first-secret', k2: 'second-secret' },
      activeKeyId: 'k1',
      now: () => clock,
    });
    const oldTicket = service.issue(ticketInput());
    const rotated = new FreeFallApprovalTicketService({
      keys: { k1: 'first-secret', k2: 'second-secret' },
      activeKeyId: 'k2',
      now: () => clock,
    });
    const newTicket = rotated.issue(ticketInput());
    expect(oldTicket.keyId).toBe('k1');
    expect(newTicket.keyId).toBe('k2');
    expect(rotated.verify(oldTicket, expectation()).keyId).toBe('k1');
    expect(rotated.consume(newTicket, expectation()).keyId).toBe('k2');

    const unknownKey = { ...oldTicket, keyId: 'k9' };
    expect(capture(() => rotated.verify(unknownKey, expectation())).code).toBe('TICKET_INVALID');

    // Rotated service without k1 cannot verify old tickets.
    const onlyNew = new FreeFallApprovalTicketService({
      keys: { k2: 'second-secret' },
      activeKeyId: 'k2',
      now: () => clock,
    });
    expect(capture(() => onlyNew.verify(oldTicket, expectation())).code).toBe('TICKET_INVALID');
    clock += 1;
  });

  it('enforces TTL bounds, revokes on Ripcord, and hides signature in public view', () => {
    let clock = 2_000;
    const service = new FreeFallApprovalTicketService({ signingKey: 'secret', now: () => clock });
    expect(capture(() => service.issue(ticketInput({ ttlMs: 300_001 }))).code).toBe('TICKET_INVALID');
    expect(capture(() => service.issue(ticketInput({ ttlMs: 0 }))).code).toBe('TICKET_INVALID');
    const a = service.issue(ticketInput({ scope: 'run' }));
    const b = service.issue(ticketInput({ stepId: 'step-8' }));
    expect(service.listPending('tenant-a', 'owner-1')).toHaveLength(2);
    expect(service.revokeAllForRun('run-1')).toBe(2);
    expect(capture(() => service.verify(a, expectation())).code).toBe('TICKET_REVOKED');
    expect(capture(() => service.verify(b, expectation({ stepId: 'step-8' }))).code).toBe('TICKET_REVOKED');
    expect(service.listPending('tenant-a', 'owner-1')).toHaveLength(0);

    const view = service.publicView(a);
    expect('signature' in view).toBe(false);
    expect('nonce' in view).toBe(false);
    expect(view.ticketId).toBe(a.ticketId);
    clock += 1;
  });
});
