import { createHash, randomUUID } from 'node:crypto';

export type RuntimeErrorCode =
  | 'TENANT_SCOPE_MISMATCH'
  | 'SPILL_EXPIRED'
  | 'SPILL_NOT_FOUND'
  | 'TEAM_BUDGET_EXCEEDED'
  | 'GOAL_STOP_CONDITION_REQUIRED'
  | 'INVALID_BUDGET';

export class RuntimeContractError extends Error {
  public readonly code: RuntimeErrorCode;

  constructor(code: RuntimeErrorCode, message: string) {
    super(message);
    this.name = 'RuntimeContractError';
    this.code = code;
  }
}

/** First-party plugin contract mirroring `deepseek-harness` (`dsh`) capability seams (SPEC §5.2). */
export interface QuantPlugin {
  readonly id: string;
  readonly version: string;
  readonly capabilities: readonly string[];
  activate(ctx: PluginContext): Promise<void>;
  deactivate(): Promise<void>;
}

export interface PluginContext {
  readonly tenantId: string;
  readonly workspaceId: string;
  readonly v1BaseUrl: string;
  readonly emitEvent: (event: string, payload: Record<string, unknown>) => void;
}

export interface SessionMessage {
  readonly id: string;
  readonly role: 'system' | 'user' | 'assistant' | 'tool';
  readonly content: string;
  readonly pinned?: boolean;
  readonly tokenCount?: number;
}

export interface CompactionSummary {
  readonly summaryText: string;
  readonly sourceMessageIds: readonly string[];
  readonly digest: string;
}

export interface CompactionResult {
  readonly keptMessages: readonly SessionMessage[];
  readonly summary: CompactionSummary | null;
  readonly totalTokens: number;
  readonly budgetTokens: number;
}

export function estimateMessageTokens(msg: SessionMessage): number {
  if (typeof msg.tokenCount === 'number' && msg.tokenCount >= 0) return msg.tokenCount;
  return Math.max(1, Math.ceil(Buffer.byteLength(msg.content, 'utf8') / 4) + 4);
}

/**
 * Deterministic context compaction (SPEC §5.2–§5.4, PLAN §5.1 G1):
 * - Always preserves pinned messages.
 * - Keeps most recent unpinned messages fitting within `budgetTokens`.
 * - Compacts older unpinned messages deterministically and records exact `sourceMessageIds`.
 */
export function compactSession(
  messages: readonly SessionMessage[],
  budgetTokens: number,
): CompactionResult {
  if (!Number.isInteger(budgetTokens) || budgetTokens < 16) {
    throw new RuntimeContractError('INVALID_BUDGET', 'budgetTokens must be an integer >= 16');
  }

  const pinned = messages.filter((m) => m.pinned === true);
  const unpinned = messages.filter((m) => m.pinned !== true);

  let used = pinned.reduce((acc, m) => acc + estimateMessageTokens(m), 0);
  const keptUnpinned: SessionMessage[] = [];
  const compacted: SessionMessage[] = [];

  for (let i = unpinned.length - 1; i >= 0; i -= 1) {
    const msg = unpinned[i]!;
    const cost = estimateMessageTokens(msg);
    if (used + cost <= budgetTokens) {
      keptUnpinned.unshift(msg);
      used += cost;
    } else {
      compacted.unshift(msg);
    }
  }

  let summary: CompactionSummary | null = null;
  if (compacted.length > 0) {
    const sourceMessageIds = compacted.map((m) => m.id);
    const summaryText = compacted
      .map((m) => `[${m.role}:${m.id}] ${m.content.slice(0, 80)}`)
      .join(' | ');
    const digest = createHash('sha256')
      .update(JSON.stringify({ sourceMessageIds, summaryText }))
      .digest('hex');
    summary = { summaryText, sourceMessageIds, digest };
  }

  // Reconstruct chronological order of kept messages
  const keptIds = new Set([...pinned.map((m) => m.id), ...keptUnpinned.map((m) => m.id)]);
  const keptMessages = messages.filter((m) => keptIds.has(m.id));
  const totalTokens = keptMessages.reduce((acc, m) => acc + estimateMessageTokens(m), 0);

  return { keptMessages, summary, totalTokens, budgetTokens };
}

export interface SpillEntry {
  readonly spillId: string;
  readonly tenantId: string;
  readonly workspaceId: string;
  readonly payload: string;
  readonly sha256: string;
  readonly expiresAtMs: number;
}

/**
 * Tenant-scoped spill store with TTL, re-validated restore, and hard deletion.
 */
export class TenantSpillStore {
  private readonly entries = new Map<string, SpillEntry>();
  private readonly now: () => number;

  constructor(options: { now?: () => number } = {}) {
    this.now = options.now ?? (() => Date.now());
  }

  put(params: { tenantId: string; workspaceId: string; payload: string; ttlMs: number }): SpillEntry {
    if (!params.tenantId || !params.workspaceId) {
      throw new RuntimeContractError('TENANT_SCOPE_MISMATCH', 'tenantId and workspaceId are required');
    }
    if (!Number.isFinite(params.ttlMs) || params.ttlMs <= 0) {
      throw new RuntimeContractError('INVALID_BUDGET', 'ttlMs must be a positive finite number');
    }
    if (Buffer.byteLength(params.payload, 'utf8') > 1_048_576) {
      throw new RuntimeContractError('INVALID_BUDGET', 'spill payload exceeds 1 MiB cap');
    }
    const spillId = `spill_${randomUUID()}`;
    const entry: SpillEntry = {
      spillId,
      tenantId: params.tenantId,
      workspaceId: params.workspaceId,
      payload: params.payload,
      sha256: createHash('sha256').update(params.payload, 'utf8').digest('hex'),
      expiresAtMs: this.now() + params.ttlMs,
    };
    this.entries.set(spillId, entry);
    return entry;
  }

  restore(params: { spillId: string; tenantId: string; workspaceId: string }): SpillEntry {
    const entry = this.entries.get(params.spillId);
    if (!entry) {
      throw new RuntimeContractError('SPILL_NOT_FOUND', `Spill "${params.spillId}" not found`);
    }
    if (entry.tenantId !== params.tenantId || entry.workspaceId !== params.workspaceId) {
      throw new RuntimeContractError('TENANT_SCOPE_MISMATCH', 'Cross-tenant or cross-workspace spill restore denied');
    }
    if (entry.expiresAtMs <= this.now()) {
      this.entries.delete(params.spillId);
      throw new RuntimeContractError('SPILL_EXPIRED', `Spill "${params.spillId}" expired`);
    }
    return entry;
  }

  delete(params: { spillId: string; tenantId: string; workspaceId?: string }): boolean {
    const entry = this.entries.get(params.spillId);
    if (!entry) return false;
    if (
      entry.tenantId !== params.tenantId ||
      (params.workspaceId !== undefined && entry.workspaceId !== params.workspaceId)
    ) {
      throw new RuntimeContractError('TENANT_SCOPE_MISMATCH', 'Cannot delete another tenant or workspace spill');
    }
    return this.entries.delete(params.spillId);
  }
}

export interface GoalRecord {
  readonly goalId: string;
  readonly tenantId: string;
  readonly workspaceId: string;
  readonly objective: string;
  readonly planSteps: readonly string[];
  readonly stopCondition: string;
  readonly maxBudgetUsd: number;
  readonly spentUsd: number;
  readonly status: 'ACTIVE' | 'COMPLETED' | 'STOPPED_BUDGET';
}

export class TeamGoalCoordinator {
  private readonly goals = new Map<string, GoalRecord>();

  createGoal(input: {
    tenantId: string;
    workspaceId: string;
    objective: string;
    planSteps: readonly string[];
    stopCondition: string;
    maxBudgetUsd: number;
  }): GoalRecord {
    if (!input.stopCondition.trim()) {
      throw new RuntimeContractError('GOAL_STOP_CONDITION_REQUIRED', 'Every durable goal requires an explicit stopCondition');
    }
    if (!Number.isFinite(input.maxBudgetUsd) || input.maxBudgetUsd <= 0) {
      throw new RuntimeContractError('INVALID_BUDGET', 'maxBudgetUsd must be positive');
    }
    const goal: GoalRecord = {
      goalId: `goal_${randomUUID()}`,
      tenantId: input.tenantId,
      workspaceId: input.workspaceId,
      objective: input.objective,
      planSteps: [...input.planSteps],
      stopCondition: input.stopCondition,
      maxBudgetUsd: input.maxBudgetUsd,
      spentUsd: 0,
      status: 'ACTIVE',
    };
    this.goals.set(goal.goalId, goal);
    return goal;
  }

  recordTeamSpend(goalId: string, tenantId: string, deltaUsd: number): GoalRecord {
    if (!Number.isFinite(deltaUsd) || deltaUsd < 0) {
      throw new RuntimeContractError('INVALID_BUDGET', 'deltaUsd must be a non-negative finite number');
    }
    const goal = this.goals.get(goalId);
    if (!goal || goal.tenantId !== tenantId) {
      throw new RuntimeContractError('TENANT_SCOPE_MISMATCH', `Goal ${goalId} not found for tenant ${tenantId}`);
    }
    const nextSpent = Number((goal.spentUsd + deltaUsd).toFixed(6));
    if (nextSpent > goal.maxBudgetUsd) {
      const stopped: GoalRecord = { ...goal, status: 'STOPPED_BUDGET' };
      this.goals.set(goalId, stopped);
      throw new RuntimeContractError(
        'TEAM_BUDGET_EXCEEDED',
        `Team spend $${nextSpent} exceeds goal budget $${goal.maxBudgetUsd}`,
      );
    }
    const updated: GoalRecord = { ...goal, spentUsd: nextSpent };
    this.goals.set(goalId, updated);
    return updated;
  }
}
