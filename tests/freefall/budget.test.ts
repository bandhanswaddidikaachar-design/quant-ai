import { describe, expect, it, vi } from 'vitest';
import {
  FreeFallError,
  type FreeFallBudgetCaps,
} from '../../src/freefall/contracts.js';
import {
  BudgetWatchdog,
  FreeFallRunCore,
  RunStateMachine,
  canTransitionRun,
  createFreeFallRunCore,
  isTerminalRunStatus,
} from '../../src/freefall/budget.js';
import { FreeFallApprovalTicketService } from '../../src/freefall/policy-gate.js';

const CAPS: FreeFallBudgetCaps = {
  maxTokens: 1000,
  maxSpendUsd: 1.5,
  maxSteps: 4,
  maxWallClockMs: 60_000,
};

function capture(fn: () => unknown): FreeFallError {
  try {
    fn();
  } catch (error) {
    if (error instanceof FreeFallError) return error;
    throw error;
  }
  throw new Error('Expected FreeFallError');
}

function makeClock(start = 10_000) {
  let current = start;
  return {
    now: () => current,
    advance: (delta: number) => {
      current += delta;
    },
  };
}

describe('Free Fall FF-03 — budget watchdog', () => {
  it('reports ok, 80/95 warnings, and breaches at 100%', () => {
    const watchdog = new BudgetWatchdog(CAPS, { now: () => 1_000 });
    watchdog.start(1_000);
    expect(watchdog.check().level).toBe('ok');

    const warn80 = watchdog.recordUsage({ tokens: 800 });
    expect(warn80.level).toBe('warning');
    expect(warn80.warning80).toBe(true);
    expect(warn80.warning95).toBe(false);

    const warn95 = watchdog.recordUsage({ tokens: 150 });
    expect(warn95.warning95).toBe(true);
    expect(warn95.ratio).toBeCloseTo(0.95, 6);

    const breach = watchdog.recordUsage({ tokens: 50 });
    expect(breach.level).toBe('exhausted');
    expect(breach.exhausted).toBe(true);
    expect(breach.breaches).toEqual([{ metric: 'tokens', limit: 1000, used: 1000 }]);
    expect(watchdog.remaining().tokens).toBe(0);
  });

  it('detects spend, steps, and wall-clock breaches', () => {
    const clock = makeClock(0);
    const watchdog = new BudgetWatchdog(CAPS, { now: clock.now });
    watchdog.start();
    expect(watchdog.recordUsage({ spendUsd: 1.5 }).breaches[0]).toEqual({
      metric: 'spendUsd',
      limit: 1.5,
      used: 1.5,
    });

    const steps = new BudgetWatchdog(CAPS, { now: clock.now });
    steps.start();
    expect(steps.recordUsage({ steps: 4 }).breaches[0]).toEqual({
      metric: 'steps',
      limit: 4,
      used: 4,
    });

    const wall = new BudgetWatchdog(CAPS, { now: clock.now });
    wall.start();
    clock.advance(60_000);
    expect(wall.check(clock.now()).breaches[0]).toEqual({
      metric: 'wallClockMs',
      limit: 60_000,
      used: 60_000,
    });
    expect(wall.remaining().wallClockMs).toBe(0);
  });

  it('rejects invalid caps and negative deltas', () => {
    expect(() => new BudgetWatchdog({ ...CAPS, maxSteps: 0 })).toThrowError(/maxSteps/);
    expect(() => new BudgetWatchdog({ ...CAPS, maxWallClockMs: -1 })).toThrowError(/maxWallClockMs/);
    const watchdog = new BudgetWatchdog(CAPS);
    expect(() => watchdog.recordUsage({ tokens: -1 })).toThrowError(/tokens delta/);
    expect(() => watchdog.recordUsage({ spendUsd: Number.NaN })).toThrowError(/spendUsd delta/);
    expect(capture(() => watchdog.recordUsage({ steps: 1.5 })).code).toBe('INVALID_CONTRACT');
  });
});

describe('Free Fall FF-03 — state machine', () => {
  it('allows only validated transitions and rejects illegal ones with 409', () => {
    expect(canTransitionRun('created', 'running')).toBe(true);
    expect(canTransitionRun('running', 'paused')).toBe(true);
    expect(canTransitionRun('paused', 'running')).toBe(true);
    expect(canTransitionRun('running', 'completed')).toBe(true);
    expect(canTransitionRun('created', 'completed')).toBe(false);
    expect(canTransitionRun('paused', 'completed')).toBe(false);
    expect(canTransitionRun('completed', 'running')).toBe(false);
    expect(canTransitionRun('killed', 'running')).toBe(false);
    expect(isTerminalRunStatus('completed')).toBe(true);
    expect(isTerminalRunStatus('killed')).toBe(true);
    expect(isTerminalRunStatus('paused')).toBe(false);

    const machine = new RunStateMachine();
    expect(machine.state).toBe('created');
    machine.transition('running');
    machine.transition('paused');
    machine.transition('running');
    machine.transition('completed');
    expect(machine.history).toEqual(['created', 'running', 'paused', 'running', 'completed']);
    expect(machine.isTerminal()).toBe(true);

    const illegal = capture(() => machine.transition('running'));
    expect(illegal.code).toBe('INVALID_TRANSITION');
    expect(illegal.statusCode).toBe(409);

    const illegalFromCreated = capture(() => new RunStateMachine().transition('completed'));
    expect(illegalFromCreated.code).toBe('INVALID_TRANSITION');
  });
});

describe('Free Fall FF-03 — run core, watchdog auto-kill, Ripcord', () => {
  it('runs the happy path with steer, pause/resume, and a verified Black Box chain', () => {
    const clock = makeClock();
    const core = createFreeFallRunCore({
      runId: 'run-happy',
      tenantId: 'tenant-a',
      ownerId: 'owner-1',
      caps: CAPS,
      now: clock.now,
    });
    expect(core.state).toBe('created');
    core.start();
    expect(core.state).toBe('running');

    core.recordStep({ stepId: 's1', title: 'Plan', kind: 'plan', risk: 'read', tokens: 100, spendUsd: 0.05 });
    core.emitStepLive('s1', 'reading invoices');
    core.steer('skip old invoices');
    core.pause('canopy');
    clock.advance(1_500);
    core.resume('handover note');
    core.recordStep({ stepId: 's2', title: 'Draft', kind: 'tool_call', risk: 'write', tokens: 200, spendUsd: 0.1 });
    core.complete('landed');

    expect(core.state).toBe('completed');
    expect(core.killInfo).toBeNull();
    expect(core.verify().ok).toBe(true);
    const replay = core.replay();
    expect(replay.ok).toBe(true);
    if (replay.ok) {
      expect(replay.finalStatus).toBe('completed');
      expect(replay.steers).toEqual(['skip old invoices']);
      expect(replay.steps.map((step) => step.stepId)).toEqual(['s1', 's2']);
    }
    expect(core.serialize()).toBe(core.serialize());

    // Terminal run cannot act, steer, or be killed.
    expect(capture(() => core.recordStep({ stepId: 's3', title: 'late' })).code).toBe('RUN_NOT_ACTIVE');
    expect(capture(() => core.steer('too late')).code).toBe('RUN_NOT_ACTIVE');
    expect(capture(() => core.ripcord('owner-1')).code).toBe('INVALID_TRANSITION');
  });

  it('auto-kills on spend/token breach, revokes tickets, and blocks further work', () => {
    const tickets = new FreeFallApprovalTicketService({ signingKey: 'secret', now: () => 10_000 });
    const pending = tickets.issue({
      runId: 'run-over',
      stepId: 's1',
      tenantId: 'tenant-a',
      ownerId: 'owner-1',
      actionKind: 'send',
      toolName: 'mail.send',
      target: 'mailto:a@b.c',
      payload: { hi: 1 },
      riskTier: 'destructive',
    });
    const revokeSpy = vi.spyOn(tickets, 'revokeAllForRun');
    const core = createFreeFallRunCore({
      runId: 'run-over',
      tenantId: 'tenant-a',
      ownerId: 'owner-1',
      caps: CAPS,
      now: () => 10_000,
      ticketRevoker: tickets,
    });
    core.start();
    const events: string[] = [];
    const warning = core.recordUsage({ tokens: 800 });
    expect(warning.killed).toBe(false);
    expect(core.events().some((e) => e.type === 'budget.warning')).toBe(true);

    const result = core.recordUsage({ spendUsd: 2 });
    expect(result.killed).toBe(true);
    expect(result.breach?.metric).toBe('spendUsd');
    expect(core.state).toBe('killed');
    expect(core.isKilled).toBe(true);
    expect(core.killInfo).toMatchObject({ reason: 'budget_exhausted', initiator: 'watchdog' });
    expect(revokeSpy).toHaveBeenCalledWith('run-over');
    expect(capture(() => tickets.verify(pending, {
      tenantId: 'tenant-a',
      ownerId: 'owner-1',
      runId: 'run-over',
    })).code).toBe('TICKET_REVOKED');

    for (const event of core.events()) events.push(event.type);
    expect(events).toContain('budget.exhausted');
    expect(events.filter((t) => t === 'run.killed')).toHaveLength(1);
    expect(core.events().at(-1)?.payload).toMatchObject({ reason: 'budget_exhausted' });

    expect(capture(() => core.recordStep({ stepId: 's2', title: 'nope' })).code).toBe('RUN_NOT_ACTIVE');
    expect(capture(() => core.complete()).code).toBe('RUN_NOT_ACTIVE');
    expect(capture(() => core.assertCanAct()).code).toBe('RUN_NOT_ACTIVE');
    expect(core.verify().ok).toBe(true);
    const replay = core.replay();
    expect(replay.ok && replay.finalStatus).toBe('killed');
  });

  it('auto-kills on wall-clock deadline during tick or resume', () => {
    const clock = makeClock(0);
    const core = new FreeFallRunCore({
      runId: 'run-wall',
      tenantId: 't',
      ownerId: 'o',
      caps: { ...CAPS, maxWallClockMs: 1_000 },
      now: clock.now,
    });
    core.start();
    clock.advance(999);
    expect(core.tick().killed).toBe(false);
    clock.advance(1);
    const result = core.tick();
    expect(result.killed).toBe(true);
    expect(result.breach?.metric).toBe('wallClockMs');
    expect(core.state).toBe('killed');
  });

  it('auto-kills paused run whose wall clock expired on resume', () => {
    const clock = makeClock(0);
    const core = new FreeFallRunCore({
      runId: 'run-pause-wall',
      tenantId: 't',
      ownerId: 'o',
      caps: { ...CAPS, maxWallClockMs: 1_000 },
      now: clock.now,
    });
    core.start();
    core.pause();
    clock.advance(1_000);
    const resumeError = capture(() => core.resume());
    expect(resumeError.code).toBe('BUDGET_EXHAUSTED');
    expect(core.state).toBe('killed');
  });

  it('Ripcord is idempotent, revokes tickets, and emits one run.killed', () => {
    const revoke = vi.fn(() => 2);
    const core = new FreeFallRunCore({
      runId: 'run-kill',
      tenantId: 't',
      ownerId: 'o',
      caps: CAPS,
      now: () => 5_000,
      ticketRevoker: { revokeAllForRun: revoke },
    });
    core.start();
    core.recordStep({ stepId: 's1', title: 'work' });

    const first = core.ripcord('owner-1', 'user pressed ripcord');
    expect(first.killed).toBe(true);
    expect(first.alreadyKilled).toBe(false);
    expect(first.killInfo).toMatchObject({
      reason: 'user pressed ripcord',
      initiator: 'owner-1',
      ticketsRevoked: 2,
    });
    expect(core.state).toBe('killed');

    const second = core.ripcord('owner-1');
    expect(second.alreadyKilled).toBe(true);
    expect(second.killInfo).toEqual(first.killInfo);
    expect(revoke).toHaveBeenCalledTimes(1);
    expect(core.events().filter((e) => e.type === 'run.killed')).toHaveLength(1);
    expect(core.verify().ok).toBe(true);
    expect(capture(() => core.assertCanAct()).code).toBe('RUN_NOT_ACTIVE');
    expect(capture(() => core.pause()).code).toBe('INVALID_TRANSITION');
  });

  it('warns once at 95% and does not double-emit warnings', () => {
    const core = new FreeFallRunCore({
      runId: 'run-warn',
      tenantId: 't',
      ownerId: 'o',
      caps: { ...CAPS, maxTokens: 100 },
      now: () => 1,
    });
    core.start();
    core.recordUsage({ tokens: 80 });
    core.recordUsage({ tokens: 5 });
    core.recordUsage({ tokens: 5 });
    const warnings = core.events().filter((e) => e.type === 'budget.warning');
    expect(warnings.length).toBe(1);
    expect(warnings[0]?.payload.threshold).toBe(0.8);
  });
});
