// ============================================================================
// Quanty Free Fall — FF-03 Budget Watchdog, State Machine & Ripcord
// ----------------------------------------------------------------------------
// Pure logic:
//   - Budget caps (maxTokens, maxSpendUsd, maxSteps, maxWallClockMs) with
//     80% / 95% warnings and 100% breach detection.
//   - Validated run state machine:
//       created -> running -> paused <-> running -> completed | failed | killed
//       (killed is reachable from every non-terminal state; terminal states
//       have no outgoing transitions).
//   - FreeFallRunCore ties state + budget + hash-chained Black Box events,
//     auto-kills on budget breach, and offers an idempotent Ripcord that
//     revokes all outstanding approval tickets for the run.
// ============================================================================

import {
  BlackBoxLog,
  FreeFallError,
  RUN_STATUSES,
  TERMINAL_RUN_STATUSES,
  validateBudgetCaps,
  validateUsage,
  type BlackBoxRecord,
  type FreeFallBudgetCaps,
  type FreeFallUsage,
  type ReplayOutcome,
  type RunStatus,
} from './contracts.js';

// ----------------------------------------------------------------------------
// Budget watchdog
// ----------------------------------------------------------------------------

export interface BudgetBreach {
  readonly metric: 'tokens' | 'spendUsd' | 'steps' | 'wallClockMs';
  readonly limit: number;
  readonly used: number;
}

export interface BudgetStatus {
  readonly level: 'ok' | 'warning' | 'exhausted';
  readonly ratio: number;
  readonly warning80: boolean;
  readonly warning95: boolean;
  readonly exhausted: boolean;
  readonly breaches: readonly BudgetBreach[];
  readonly usage: FreeFallUsage;
}

export interface BudgetRemaining {
  readonly tokens: number;
  readonly spendUsd: number;
  readonly steps: number;
  readonly wallClockMs: number;
}

export interface BudgetWatchdogOptions {
  readonly now?: () => number;
}

export interface BudgetWatchdogState {
  readonly tokens: number;
  readonly spendUsd: number;
  readonly steps: number;
  readonly startedAt: number | null;
}

export class BudgetWatchdog {
  public readonly caps: FreeFallBudgetCaps;
  private readonly now: () => number;
  private tokens = 0;
  private spendUsd = 0;
  private steps = 0;
  private startedAt: number | null = null;

  constructor(caps: FreeFallBudgetCaps, options: BudgetWatchdogOptions = {}) {
    this.caps = validateBudgetCaps(caps);
    this.now = options.now ?? (() => Date.now());
  }

  public start(atMs?: number): number {
    if (this.startedAt !== null) {
      throw new FreeFallError('INVALID_TRANSITION', 'Budget watchdog has already started', 409);
    }
    const startedAt = atMs ?? this.now();
    if (typeof startedAt !== 'number' || !Number.isFinite(startedAt)) {
      throw new FreeFallError('INVALID_CLOCK', 'start timestamp must be finite', 500);
    }
    this.startedAt = startedAt;
    return startedAt;
  }

  public isStarted(): boolean {
    return this.startedAt !== null;
  }

  public snapshotState(): BudgetWatchdogState {
    return Object.freeze({
      tokens: this.tokens,
      spendUsd: this.spendUsd,
      steps: this.steps,
      startedAt: this.startedAt,
    });
  }

  public restoreState(state: BudgetWatchdogState): void {
    if (state === null || typeof state !== 'object') {
      throw new FreeFallError('INVALID_CONTRACT', 'Budget watchdog state must be an object', 400);
    }
    const { tokens, spendUsd, steps, startedAt } = state;
    if (typeof tokens !== 'number' || !Number.isInteger(tokens) || tokens < 0) {
      throw new FreeFallError('INVALID_CONTRACT', 'Budget watchdog tokens state is invalid', 400);
    }
    if (typeof spendUsd !== 'number' || !Number.isFinite(spendUsd) || spendUsd < 0) {
      throw new FreeFallError('INVALID_CONTRACT', 'Budget watchdog spendUsd state is invalid', 400);
    }
    if (typeof steps !== 'number' || !Number.isInteger(steps) || steps < 0) {
      throw new FreeFallError('INVALID_CONTRACT', 'Budget watchdog steps state is invalid', 400);
    }
    if (startedAt !== null && (typeof startedAt !== 'number' || !Number.isFinite(startedAt))) {
      throw new FreeFallError('INVALID_CONTRACT', 'Budget watchdog startedAt state is invalid', 400);
    }
    this.tokens = tokens;
    this.spendUsd = spendUsd;
    this.steps = steps;
    this.startedAt = startedAt;
  }

  public elapsedMs(nowMs?: number): number {
    if (this.startedAt === null) return 0;
    const now = nowMs ?? this.now();
    if (!Number.isFinite(now)) {
      throw new FreeFallError('INVALID_CLOCK', 'Clock returned a non-finite timestamp', 500);
    }
    return Math.max(0, now - this.startedAt);
  }

  public snapshot(nowMs?: number): FreeFallUsage {
    return validateUsage({
      tokens: this.tokens,
      spendUsd: this.spendUsd,
      steps: this.steps,
      elapsedMs: this.elapsedMs(nowMs),
    });
  }

  public recordUsage(
    delta: Partial<Pick<FreeFallUsage, 'tokens' | 'spendUsd' | 'steps'>>,
    nowMs?: number,
  ): BudgetStatus {
    if (delta === null || typeof delta !== 'object') {
      throw new FreeFallError('INVALID_CONTRACT', 'Usage delta must be an object', 400);
    }
    if (delta.tokens !== undefined) {
      if (!Number.isFinite(delta.tokens) || !Number.isInteger(delta.tokens) || delta.tokens < 0) {
        throw new FreeFallError('INVALID_CONTRACT', 'tokens delta must be a non-negative integer', 400);
      }
      this.tokens += delta.tokens;
    }
    if (delta.spendUsd !== undefined) {
      if (!Number.isFinite(delta.spendUsd) || delta.spendUsd < 0) {
        throw new FreeFallError('INVALID_CONTRACT', 'spendUsd delta must be a non-negative finite number', 400);
      }
      this.spendUsd = Number((this.spendUsd + delta.spendUsd).toFixed(6));
    }
    if (delta.steps !== undefined) {
      if (!Number.isFinite(delta.steps) || !Number.isInteger(delta.steps) || delta.steps < 0) {
        throw new FreeFallError('INVALID_CONTRACT', 'steps delta must be a non-negative integer', 400);
      }
      this.steps += delta.steps;
    }
    return this.check(nowMs);
  }

  public check(nowMs?: number): BudgetStatus {
    const elapsed = this.elapsedMs(nowMs);
    const breaches: BudgetBreach[] = [];
    const ratios: number[] = [];

    const tokensRatio = this.tokens / this.caps.maxTokens;
    ratios.push(tokensRatio);
    if (this.tokens >= this.caps.maxTokens) {
      breaches.push({ metric: 'tokens', limit: this.caps.maxTokens, used: this.tokens });
    }

    const spendRatio = this.spendUsd / this.caps.maxSpendUsd;
    ratios.push(spendRatio);
    if (this.spendUsd >= this.caps.maxSpendUsd) {
      breaches.push({ metric: 'spendUsd', limit: this.caps.maxSpendUsd, used: this.spendUsd });
    }

    const stepsRatio = this.steps / this.caps.maxSteps;
    ratios.push(stepsRatio);
    if (this.steps >= this.caps.maxSteps) {
      breaches.push({ metric: 'steps', limit: this.caps.maxSteps, used: this.steps });
    }

    const wallClockRatio = elapsed / this.caps.maxWallClockMs;
    ratios.push(wallClockRatio);
    if (elapsed >= this.caps.maxWallClockMs) {
      breaches.push({
        metric: 'wallClockMs',
        limit: this.caps.maxWallClockMs,
        used: elapsed,
      });
    }

    const ratio = ratios.reduce((max, value) => (value > max ? value : max), 0);
    const exhausted = breaches.length > 0;
    const warning95 = !exhausted && ratio >= 0.95;
    const warning80 = !exhausted && ratio >= 0.8;
    const level: BudgetStatus['level'] = exhausted ? 'exhausted' : warning80 ? 'warning' : 'ok';

    return Object.freeze({
      level,
      ratio,
      warning80,
      warning95,
      exhausted,
      breaches: Object.freeze(breaches.map((breach) => Object.freeze(breach))),
      usage: this.snapshot(nowMs),
    });
  }

  public remaining(nowMs?: number): BudgetRemaining {
    const elapsed = this.elapsedMs(nowMs);
    return Object.freeze({
      tokens: Math.max(0, this.caps.maxTokens - this.tokens),
      spendUsd: Math.max(0, Number((this.caps.maxSpendUsd - this.spendUsd).toFixed(6))),
      steps: Math.max(0, this.caps.maxSteps - this.steps),
      wallClockMs: Math.max(0, this.caps.maxWallClockMs - elapsed),
    });
  }
}

export function createBudgetWatchdog(
  caps: FreeFallBudgetCaps,
  options?: BudgetWatchdogOptions,
): BudgetWatchdog {
  return new BudgetWatchdog(caps, options);
}

// ----------------------------------------------------------------------------
// State machine
// ----------------------------------------------------------------------------

const ALLOWED_TRANSITIONS: Readonly<Record<RunStatus, readonly RunStatus[]>> = Object.freeze({
  created: Object.freeze(['running', 'killed'] as const),
  running: Object.freeze(['paused', 'completed', 'failed', 'killed'] as const),
  paused: Object.freeze(['running', 'killed'] as const),
  completed: Object.freeze([] as const),
  failed: Object.freeze([] as const),
  killed: Object.freeze([] as const),
});

export function isTerminalRunStatus(status: RunStatus): boolean {
  return TERMINAL_RUN_STATUSES.has(status);
}

export function canTransitionRun(from: RunStatus, to: RunStatus): boolean {
  if (!(RUN_STATUSES as readonly string[]).includes(from)) return false;
  if (!(RUN_STATUSES as readonly string[]).includes(to)) return false;
  return ALLOWED_TRANSITIONS[from].includes(to);
}

export function assertRunTransition(from: RunStatus, to: RunStatus): void {
  if (!canTransitionRun(from, to)) {
    throw new FreeFallError(
      'INVALID_TRANSITION',
      `Illegal run state transition "${String(from)}" -> "${String(to)}"`,
      409,
      { from, to },
    );
  }
}

export class RunStateMachine {
  private current: RunStatus;
  private readonly trail: RunStatus[];

  constructor(initial: RunStatus = 'created', history?: readonly RunStatus[]) {
    if (!(RUN_STATUSES as readonly string[]).includes(initial)) {
      throw new FreeFallError('INVALID_TRANSITION', `Unknown initial state "${String(initial)}"`, 409);
    }
    if (history !== undefined) {
      if (!Array.isArray(history) || history.length === 0) {
        throw new FreeFallError('INVALID_TRANSITION', 'Run state history must be non-empty', 409);
      }
      for (const status of history) {
        if (!(RUN_STATUSES as readonly string[]).includes(status)) {
          throw new FreeFallError('INVALID_TRANSITION', `Unknown state "${String(status)}" in history`, 409);
        }
      }
      if (history[history.length - 1] !== initial) {
        throw new FreeFallError('INVALID_TRANSITION', 'Run state history does not end in the current state', 409);
      }
      this.current = initial;
      this.trail = [...history];
      return;
    }
    this.current = initial;
    this.trail = [initial];
  }

  public get state(): RunStatus {
    return this.current;
  }

  public get history(): readonly RunStatus[] {
    return Object.freeze([...this.trail]);
  }

  public isTerminal(): boolean {
    return isTerminalRunStatus(this.current);
  }

  public canTransition(to: RunStatus): boolean {
    return canTransitionRun(this.current, to);
  }

  public transition(to: RunStatus): RunStatus {
    assertRunTransition(this.current, to);
    this.current = to;
    this.trail.push(to);
    return this.current;
  }
}

// ----------------------------------------------------------------------------
// Run core: state + budget + Black Box + Ripcord
// ----------------------------------------------------------------------------

export interface TicketRevoker {
  revokeAllForRun(runId: string): number;
}

export interface FreeFallRunCoreSnapshot {
  readonly events: readonly BlackBoxRecord[];
  readonly state: RunStatus;
  readonly stateHistory: readonly RunStatus[];
  readonly watchdog: BudgetWatchdogState;
  readonly killInfo: KillInfo | null;
  readonly warned80: boolean;
  readonly warned95: boolean;
}

export interface FreeFallRunCoreOptions {
  readonly runId: string;
  readonly tenantId: string;
  readonly ownerId: string;
  readonly caps: FreeFallBudgetCaps;
  readonly now?: () => number;
  readonly ticketRevoker?: TicketRevoker;
  /** Restore a persisted run instead of creating a fresh one. */
  readonly restore?: FreeFallRunCoreSnapshot;
}

export interface KillInfo {
  readonly reason: string;
  readonly initiator: string;
  readonly killedAt: number;
  readonly ticketsRevoked: number;
  readonly breaches?: readonly BudgetBreach[];
}

export interface BudgetUpdateResult {
  readonly status: BudgetStatus;
  readonly killed: boolean;
  readonly breach?: BudgetBreach;
}

export interface StepStartInput {
  readonly stepId: string;
  readonly title: string;
  readonly kind?: string;
  readonly risk?: string;
  readonly toolName?: string;
  readonly tokens?: number;
  readonly spendUsd?: number;
}

function assertNonEmpty(value: unknown, field: string): string {
  if (typeof value !== 'string' || value.trim().length === 0) {
    throw new FreeFallError('INVALID_CONTRACT', `${field} must be a non-empty string`, 400);
  }
  return value;
}

/**
 * Pure run core for FF-03. Every state change emits a hash-chained Black Box
 * event; budget breaches auto-kill and revoke outstanding tickets via the
 * optional `ticketRevoker` (e.g. `FreeFallApprovalTicketService`).
 */
export class FreeFallRunCore {
  public readonly runId: string;
  public readonly tenantId: string;
  public readonly ownerId: string;
  public readonly watchdog: BudgetWatchdog;
  public readonly log: BlackBoxLog;

  private readonly now: () => number;
  private readonly machine: RunStateMachine;
  private readonly ticketRevoker?: TicketRevoker;
  private warned80 = false;
  private warned95 = false;
  private killState: KillInfo | null = null;

  constructor(options: FreeFallRunCoreOptions) {
    if (options === null || typeof options !== 'object') {
      throw new FreeFallError('INVALID_CONTRACT', 'Run core options are required', 400);
    }
    this.now = options.now ?? (() => Date.now());
    this.runId = assertNonEmpty(options.runId, 'runId');
    this.tenantId = assertNonEmpty(options.tenantId, 'tenantId');
    this.ownerId = assertNonEmpty(options.ownerId, 'ownerId');
    const caps = validateBudgetCaps(options.caps);
    if (options.ticketRevoker !== undefined) {
      if (typeof options.ticketRevoker.revokeAllForRun !== 'function') {
        throw new FreeFallError('INVALID_CONTRACT', 'ticketRevoker.revokeAllForRun must be a function', 400);
      }
      this.ticketRevoker = options.ticketRevoker;
    }
    this.watchdog = new BudgetWatchdog(caps, { now: this.now });
    if (options.restore !== undefined) {
      const snapshot = options.restore;
      if (snapshot === null || typeof snapshot !== 'object') {
        throw new FreeFallError('INVALID_CONTRACT', 'Run core restore snapshot must be an object', 400);
      }
      this.log = new BlackBoxLog(this.runId, {
        now: this.now,
        records: Array.isArray(snapshot.events) ? snapshot.events : [],
      });
      if (this.log.length === 0) {
        throw new FreeFallError('INVALID_CONTRACT', 'Run core restore snapshot has no events', 400);
      }
      this.machine = new RunStateMachine(snapshot.state, snapshot.stateHistory);
      this.watchdog.restoreState(snapshot.watchdog);
      this.warned80 = snapshot.warned80 === true;
      this.warned95 = snapshot.warned95 === true;
      if (snapshot.killInfo !== undefined && snapshot.killInfo !== null) {
        const info = snapshot.killInfo;
        if (info === null || typeof info !== 'object' || !assertNonEmpty(info.reason, 'killInfo.reason')) {
          throw new FreeFallError('INVALID_CONTRACT', 'Run core restore killInfo is invalid', 400);
        }
        this.killState = Object.freeze({ ...info });
      }
    } else {
      this.machine = new RunStateMachine('created');
      this.log = new BlackBoxLog(this.runId, { now: this.now });
      this.log.append('run.created', {
        runId: this.runId,
        tenantId: this.tenantId,
        ownerId: this.ownerId,
        caps: { ...caps },
        status: 'created',
      });
    }
  }

  /** Serializable snapshot used by the durable store (events + state + budget). */
  public snapshot(): FreeFallRunCoreSnapshot {
    return {
      events: this.log.records(),
      state: this.machine.state,
      stateHistory: this.machine.history,
      watchdog: this.watchdog.snapshotState(),
      killInfo: this.killState,
      warned80: this.warned80,
      warned95: this.warned95,
    };
  }

  public get state(): RunStatus {
    return this.machine.state;
  }

  public get stateHistory(): readonly RunStatus[] {
    return this.machine.history;
  }

  public get isKilled(): boolean {
    return this.machine.state === 'killed';
  }

  public get killInfo(): KillInfo | null {
    return this.killState;
  }

  public start(): RunStatus {
    const state = this.machine.transition('running');
    const startedAt = this.now();
    if (!Number.isFinite(startedAt)) {
      throw new FreeFallError('INVALID_CLOCK', 'Clock returned a non-finite timestamp', 500);
    }
    this.watchdog.start(startedAt);
    this.log.append('run.started', { startedAt });
    return state;
  }

  public pause(reason?: string): RunStatus {
    const state = this.machine.transition('paused');
    this.log.append('run.paused', reason !== undefined ? { reason } : {});
    return state;
  }

  public resume(note?: string): RunStatus {
    if (this.machine.state !== 'paused') {
      throw new FreeFallError(
        'INVALID_TRANSITION',
        `Illegal run state transition "${this.machine.state}" -> "running"`,
        409,
        { from: this.machine.state, to: 'running' },
      );
    }
    const status = this.watchdog.check();
    if (status.exhausted) {
      this.autoKill(status);
      throw new FreeFallError('BUDGET_EXHAUSTED', 'Run budget exhausted; run was killed', 409);
    }
    const state = this.machine.transition('running');
    this.log.append('run.resumed', note !== undefined ? { note } : {});
    return state;
  }

  /** Non-blocking mid-run instruction (allowed while running or paused). */
  public steer(instruction: string): BlackBoxRecord {
    const text = assertNonEmpty(instruction, 'instruction').trim();
    const state = this.machine.state;
    if (state !== 'running' && state !== 'paused') {
      throw new FreeFallError('RUN_NOT_ACTIVE', `Cannot steer a run in state "${state}"`, 409);
    }
    return this.log.append('run.steered', { instruction: text });
  }

  public recordUsage(
    delta: Partial<Pick<FreeFallUsage, 'tokens' | 'spendUsd' | 'steps'>>,
  ): BudgetUpdateResult {
    this.requireRunning('recordUsage');
    const status = this.watchdog.recordUsage(delta);
    return this.handleBudgetStatus(status);
  }

  public recordStep(input: StepStartInput): BudgetUpdateResult & { readonly record: BlackBoxRecord } {
    this.requireRunning('recordStep');
    if (input === null || typeof input !== 'object') {
      throw new FreeFallError('INVALID_CONTRACT', 'Step input must be an object', 400);
    }
    const stepId = assertNonEmpty(input.stepId, 'stepId');
    const title = assertNonEmpty(input.title, 'title');
    const payload: Record<string, unknown> = { stepId, title };
    if (input.kind !== undefined) payload.kind = input.kind;
    if (input.risk !== undefined) payload.risk = input.risk;
    if (input.toolName !== undefined) payload.toolName = input.toolName;
    const record = this.log.append('step.started', payload);
    const status = this.watchdog.recordUsage({
      steps: 1,
      tokens: input.tokens ?? 0,
      spendUsd: input.spendUsd ?? 0,
    });
    const result = this.handleBudgetStatus(status);
    return { ...result, record };
  }

  public emitStepLive(stepId: string, note?: string): BlackBoxRecord {
    this.requireRunning('emitStepLive');
    const id = assertNonEmpty(stepId, 'stepId');
    const payload: Record<string, unknown> = { stepId: id };
    if (note !== undefined) payload.note = note;
    return this.log.append('step.live', payload);
  }

  /** Re-check the wall clock + usage caps (watchdog tick). */
  public tick(nowMs?: number): BudgetUpdateResult {
    const status = this.watchdog.check(nowMs);
    if (this.machine.isTerminal() || this.machine.state === 'created') {
      return { status, killed: false };
    }
    return this.handleBudgetStatus(status);
  }

  public complete(summary?: string): RunStatus {
    this.requireRunning('complete');
    const state = this.machine.transition('completed');
    const payload: Record<string, unknown> = { endedAt: this.now() };
    if (summary !== undefined) payload.summary = summary;
    this.log.append('run.completed', payload);
    return state;
  }

  public fail(errorCode: string, message?: string): RunStatus {
    this.requireRunning('fail');
    const code = assertNonEmpty(errorCode, 'errorCode');
    const state = this.machine.transition('failed');
    const payload: Record<string, unknown> = { errorCode: code, endedAt: this.now() };
    if (message !== undefined) payload.message = message;
    this.log.append('run.failed', payload);
    return state;
  }

  /**
   * Ripcord kill switch. Idempotent: calling it again on an already-killed run
   * returns the original kill info without emitting a duplicate event.
   */
  public ripcord(
    initiator: string,
    reason?: string,
  ): { readonly killed: true; readonly alreadyKilled: boolean; readonly killInfo: KillInfo | null } {
    const actor = assertNonEmpty(initiator, 'initiator');
    if (this.machine.state === 'killed') {
      return { killed: true, alreadyKilled: true, killInfo: this.killState };
    }
    if (this.machine.isTerminal()) {
      throw new FreeFallError(
        'INVALID_TRANSITION',
        `Cannot ripcord a run in terminal state "${this.machine.state}"`,
        409,
        { from: this.machine.state, to: 'killed' },
      );
    }
    const killedAt = this.now();
    this.machine.transition('killed');
    const ticketsRevoked = this.ticketRevoker?.revokeAllForRun(this.runId) ?? 0;
    const info: KillInfo = Object.freeze({
      reason: reason ?? 'ripcord',
      initiator: actor,
      killedAt,
      ticketsRevoked,
    });
    this.killState = info;
    this.log.append('run.killed', {
      reason: info.reason,
      initiator: actor,
      ticketsRevoked,
    });
    return { killed: true, alreadyKilled: false, killInfo: info };
  }

  /** Gate check helpers must call before executing tools or consuming tickets. */
  public assertCanAct(): void {
    if (this.machine.state !== 'running') {
      throw new FreeFallError(
        'RUN_NOT_ACTIVE',
        `Run is not active (state: "${this.machine.state}")`,
        409,
        { state: this.machine.state },
      );
    }
  }

  public events(): readonly BlackBoxRecord[] {
    return this.log.records();
  }

  public rootHash(): string {
    return this.log.rootHash();
  }

  public verify(): ReturnType<BlackBoxLog['verify']> {
    return this.log.verify();
  }

  public replay(): ReplayOutcome {
    return this.log.replay();
  }

  public serialize(): string {
    return this.log.serialize();
  }

  private requireRunning(operation: string): void {
    if (this.machine.state !== 'running') {
      throw new FreeFallError(
        'RUN_NOT_ACTIVE',
        `Cannot ${operation} while run is in state "${this.machine.state}"`,
        409,
        { state: this.machine.state },
      );
    }
  }

  private handleBudgetStatus(status: BudgetStatus): BudgetUpdateResult {
    if (status.exhausted) {
      if (this.machine.state === 'running' || this.machine.state === 'paused') {
        this.autoKill(status);
        return { status, killed: true, breach: status.breaches[0] };
      }
      return { status, killed: false };
    }
    if (status.warning95 && !this.warned95) {
      this.warned95 = true;
      this.warned80 = true;
      this.log.append('budget.warning', {
        ratio: status.ratio,
        threshold: 0.95,
        usage: { ...status.usage },
      });
    } else if (status.warning80 && !this.warned80) {
      this.warned80 = true;
      this.log.append('budget.warning', {
        ratio: status.ratio,
        threshold: 0.8,
        usage: { ...status.usage },
      });
    }
    return { status, killed: false };
  }

  private autoKill(status: BudgetStatus): void {
    const killedAt = this.now();
    const breaches = status.breaches.map((breach) => ({ ...breach }));
    this.log.append('budget.exhausted', {
      ratio: status.ratio,
      breaches,
      usage: { ...status.usage },
    });
    this.machine.transition('killed');
    const ticketsRevoked = this.ticketRevoker?.revokeAllForRun(this.runId) ?? 0;
    const info: KillInfo = Object.freeze({
      reason: 'budget_exhausted',
      initiator: 'watchdog',
      killedAt,
      ticketsRevoked,
      breaches: Object.freeze(breaches),
    });
    this.killState = info;
    this.log.append('run.killed', {
      reason: info.reason,
      initiator: 'watchdog',
      ticketsRevoked,
      breaches,
    });
  }
}

export function createFreeFallRunCore(options: FreeFallRunCoreOptions): FreeFallRunCore {
  return new FreeFallRunCore(options);
}
