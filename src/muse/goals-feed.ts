// ============================================================================
// Quanti Muse — Background Autonomous Goals & Morning Briefing Feed
// ============================================================================
//
// Clean-room MIT implementation (original QuantOS code — no third-party or
// copyleft sources). Zero runtime dependencies: `node:crypto` only.
//
// Design:
//   - Goals are backed by `OpenClawDaemon` recurring heartbeat jobs so they
//     keep running on schedule while the web/mobile apps are closed.
//   - Every stored goal and feed record is partitioned by BOTH `tenantId` and
//     `ownerId`. The daemon itself is always addressed with the composite
//     `scopedOwner = `${tenantId}::${ownerId}`` identity.
//   - Any lookup that resolves to a record held by another tenant/owner is a
//     hard `403 FORBIDDEN`; a missing record is `404 NOT_FOUND`.

import { randomUUID } from 'node:crypto';
import { QuantAiError, createQuantAiError } from '../errors.js';
import type {
  HeartbeatHandlerResult,
  NotificationTier,
  OpenClawDaemon,
} from '../openclaw-daemon.js';

export type GoalStatus = 'active' | 'paused' | 'completed';

export type FeedCategory =
  | 'morning_brief'
  | 'goal_update'
  | 'mail_digest'
  | 'git_ci'
  | 'social'
  | 'approval';

export type FeedPriority = 'normal' | 'high';

export interface AutonomousGoal {
  readonly goalId: string;
  readonly tenantId: string;
  readonly ownerId: string;
  readonly title: string;
  readonly instruction: string;
  readonly scheduleLabel: string;
  readonly intervalMs: number;
  readonly targetDeviceAlias?: string;
  readonly notificationTier: NotificationTier;
  readonly heartbeatJobId: string;
  readonly status: GoalStatus;
  readonly runCount: number;
  readonly lastSummary?: string;
  readonly lastRunAt?: string;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface MorningFeedItem {
  readonly feedId: string;
  readonly tenantId: string;
  readonly ownerId: string;
  readonly goalId?: string;
  readonly category: FeedCategory;
  readonly title: string;
  readonly summary: string;
  readonly sourceApp: string;
  readonly priority: FeedPriority;
  readonly read: boolean;
  readonly createdAt: string;
}

export interface CreateGoalInput {
  readonly tenantId: string;
  readonly ownerId: string;
  readonly title: string;
  readonly instruction: string;
  readonly scheduleLabel?: string;
  readonly intervalMs: number;
  readonly targetDeviceAlias?: string;
  readonly notificationTier?: NotificationTier;
}

export interface PublishFeedItemInput {
  readonly tenantId: string;
  readonly ownerId: string;
  readonly goalId?: string;
  readonly category: FeedCategory;
  readonly title: string;
  readonly summary: string;
  readonly sourceApp: string;
  readonly priority?: FeedPriority;
}

export interface MorningFeedOptions {
  readonly unreadOnly?: boolean;
  readonly limit?: number;
}

export interface MorningFeedResult {
  readonly items: MorningFeedItem[];
  readonly unreadCount: number;
  readonly digestGeneratedAt: string;
}

export type GoalExecutor = (goal: AutonomousGoal) => Promise<string> | string;

export interface RunGoalNowResult {
  readonly goal: AutonomousGoal;
  readonly feedItem: MorningFeedItem;
}

export interface QuantiGoalsAndFeedOptions {
  /** Clock provider for deterministic testing. */
  readonly now?: () => Date;
}

const GOAL_STATUSES: ReadonlySet<string> = new Set<GoalStatus>([
  'active',
  'paused',
  'completed',
]);

const FEED_CATEGORIES: ReadonlySet<string> = new Set<FeedCategory>([
  'morning_brief',
  'goal_update',
  'mail_digest',
  'git_ci',
  'social',
  'approval',
]);

const FEED_PRIORITIES: ReadonlySet<string> = new Set<FeedPriority>([
  'normal',
  'high',
]);

const NOTIFICATION_TIERS: ReadonlySet<string> = new Set<NotificationTier>([
  'ROUTINE',
  'DIGEST',
  'URGENT_APPROVAL',
]);

const MIN_INTERVAL_MS = 1_000;
const DEFAULT_FEED_LIMIT = 100;
const MAX_ACTIVE_GOALS_PER_OWNER = 50;

interface MutableGoal {
  goalId: string;
  tenantId: string;
  ownerId: string;
  title: string;
  instruction: string;
  scheduleLabel: string;
  intervalMs: number;
  targetDeviceAlias?: string;
  notificationTier: NotificationTier;
  heartbeatJobId: string;
  status: GoalStatus;
  runCount: number;
  lastSummary?: string;
  lastRunAt?: string;
  createdAt: string;
  updatedAt: string;
  seq: number;
}

interface MutableFeedItem {
  feedId: string;
  tenantId: string;
  ownerId: string;
  goalId?: string;
  category: FeedCategory;
  title: string;
  summary: string;
  sourceApp: string;
  priority: FeedPriority;
  read: boolean;
  createdAt: string;
  seq: number;
}

function assertNonEmpty(value: string | undefined, fieldName: string): string {
  const trimmed = typeof value === 'string' ? value.trim() : '';
  if (trimmed.length === 0) {
    throw createQuantAiError(`${fieldName} must be a non-empty string`, 400, 'INVALID_REQUEST');
  }
  return trimmed;
}

function scopedOwnerKey(tenantId: string, ownerId: string): string {
  return `${tenantId}::${ownerId}`;
}

function formatScheduleLabel(intervalMs: number): string {
  if (intervalMs % 3_600_000 === 0) {
    return `Every ${intervalMs / 3_600_000}h`;
  }
  if (intervalMs % 60_000 === 0) {
    return `Every ${intervalMs / 60_000}m`;
  }
  if (intervalMs % 1_000 === 0) {
    return `Every ${intervalMs / 1_000}s`;
  }
  return `Every ${intervalMs}ms`;
}

function snapshotGoal(goal: MutableGoal): AutonomousGoal {
  return Object.freeze({
    goalId: goal.goalId,
    tenantId: goal.tenantId,
    ownerId: goal.ownerId,
    title: goal.title,
    instruction: goal.instruction,
    scheduleLabel: goal.scheduleLabel,
    intervalMs: goal.intervalMs,
    ...(goal.targetDeviceAlias !== undefined
      ? { targetDeviceAlias: goal.targetDeviceAlias }
      : {}),
    notificationTier: goal.notificationTier,
    heartbeatJobId: goal.heartbeatJobId,
    status: goal.status,
    runCount: goal.runCount,
    ...(goal.lastSummary !== undefined ? { lastSummary: goal.lastSummary } : {}),
    ...(goal.lastRunAt !== undefined ? { lastRunAt: goal.lastRunAt } : {}),
    createdAt: goal.createdAt,
    updatedAt: goal.updatedAt,
  });
}

function snapshotFeedItem(item: MutableFeedItem): MorningFeedItem {
  return Object.freeze({
    feedId: item.feedId,
    tenantId: item.tenantId,
    ownerId: item.ownerId,
    ...(item.goalId !== undefined ? { goalId: item.goalId } : {}),
    category: item.category,
    title: item.title,
    summary: item.summary,
    sourceApp: item.sourceApp,
    priority: item.priority,
    read: item.read,
    createdAt: item.createdAt,
  });
}

/**
 * Background autonomous goals plus the Morning Briefing Feed.
 *
 * Goals execute through `OpenClawDaemon` heartbeats, so they keep running even
 * when the user closes web/mobile. Manual `runGoalNow` is available for an
 * immediate execution and testability.
 */
export class QuantiGoalsAndFeed {
  private readonly daemon: OpenClawDaemon;
  private readonly now: () => Date;

  private readonly goals = new Map<string, MutableGoal>();
  private readonly feed = new Map<string, MutableFeedItem>();
  private goalSeq = 0;
  private feedSeq = 0;

  constructor(daemon: OpenClawDaemon, options: QuantiGoalsAndFeedOptions = {}) {
    this.daemon = daemon;
    this.now = options.now ?? (() => new Date());
  }

  // ==========================================================================
  // 1. Autonomous Goals (persisted as recurring daemon heartbeats)
  // ==========================================================================

  public createGoal(input: CreateGoalInput): AutonomousGoal {
    const tenantId = assertNonEmpty(input.tenantId, 'tenantId');
    const ownerId = assertNonEmpty(input.ownerId, 'ownerId');
    const title = assertNonEmpty(input.title, 'title');
    const instruction = assertNonEmpty(input.instruction, 'instruction');

    if (
      typeof input.intervalMs !== 'number' ||
      !Number.isFinite(input.intervalMs) ||
      input.intervalMs < MIN_INTERVAL_MS
    ) {
      throw createQuantAiError(
        `intervalMs must be a finite number >= ${MIN_INTERVAL_MS} ms`,
        400,
        'INVALID_REQUEST',
      );
    }
    const intervalMs = Math.floor(input.intervalMs);

    const notificationTier: NotificationTier = input.notificationTier ?? 'DIGEST';
    if (!NOTIFICATION_TIERS.has(notificationTier)) {
      throw createQuantAiError(
        `Invalid notificationTier "${String(notificationTier)}"`,
        400,
        'INVALID_REQUEST',
      );
    }

    const targetDeviceAlias = input.targetDeviceAlias?.trim();
    if (input.targetDeviceAlias !== undefined && (!targetDeviceAlias || targetDeviceAlias.length === 0)) {
      throw createQuantAiError(
        'targetDeviceAlias must be a non-empty string when provided',
        400,
        'INVALID_REQUEST',
      );
    }

    let activeGoalCount = 0;
    for (const existing of this.goals.values()) {
      if (
        existing.tenantId === tenantId &&
        existing.ownerId === ownerId &&
        existing.status === 'active'
      ) {
        activeGoalCount += 1;
      }
    }
    if (activeGoalCount >= MAX_ACTIVE_GOALS_PER_OWNER) {
      throw createQuantAiError(
        `Active goal limit reached (${MAX_ACTIVE_GOALS_PER_OWNER} per tenant/owner)`,
        400,
        'INVALID_REQUEST',
      );
    }

    const goalId = `goal_${randomUUID()}`;
    const scopedOwner = scopedOwnerKey(tenantId, ownerId);
    const nowDate = this.now();
    const nowIso = nowDate.toISOString();

    // Register the recurring heartbeat FIRST so the goal records the real job id.
    // The handler closes over (tenantId, ownerId, goalId) and re-reads the live
    // goal on every tick, so pause/resume/complete is honoured at run time.
    const heartbeat = this.daemon.registerHeartbeat(
      {
        ownerId: scopedOwner,
        name: title,
        kind: 'autonomous_goal',
        intervalMs,
        notificationTier,
        payload: { tenantId, ownerId, goalId },
      },
      async (): Promise<HeartbeatHandlerResult> => {
        const liveGoal = this.goals.get(goalId);
        if (!liveGoal || liveGoal.tenantId !== tenantId || liveGoal.ownerId !== ownerId) {
          return {
            summary: `Goal "${title}" was removed; scheduled run skipped.`,
            title,
            silent: true,
          };
        }
        if (liveGoal.status !== 'active') {
          return {
            summary: `Goal "${liveGoal.title}" is ${liveGoal.status}; scheduled run skipped.`,
            title: liveGoal.title,
            silent: true,
          };
        }

        const run = await this.runGoalNow(tenantId, ownerId, goalId);
        // We already emitted the anti-fatigue notification inside runGoalNow.
        return {
          summary: run.feedItem.summary,
          title: run.feedItem.title,
          silent: true,
        };
      },
    );

    const mutable: MutableGoal = {
      goalId,
      tenantId,
      ownerId,
      title,
      instruction,
      scheduleLabel: input.scheduleLabel?.trim() || formatScheduleLabel(intervalMs),
      intervalMs,
      ...(targetDeviceAlias !== undefined ? { targetDeviceAlias } : {}),
      notificationTier,
      heartbeatJobId: heartbeat.id,
      status: 'active',
      runCount: 0,
      createdAt: nowIso,
      updatedAt: nowIso,
      seq: this.goalSeq++,
    };

    this.goals.set(goalId, mutable);
    return snapshotGoal(mutable);
  }

  public listGoals(tenantId: string, ownerId: string): AutonomousGoal[] {
    const scopedTenant = assertNonEmpty(tenantId, 'tenantId');
    const scopedOwner = assertNonEmpty(ownerId, 'ownerId');
    const matching: MutableGoal[] = [];

    for (const goal of this.goals.values()) {
      if (goal.tenantId === scopedTenant && goal.ownerId === scopedOwner) {
        matching.push(goal);
      }
    }

    matching.sort((a, b) => b.seq - a.seq);
    return matching.map(snapshotGoal);
  }

  public updateGoalStatus(
    tenantId: string,
    ownerId: string,
    goalId: string,
    status: GoalStatus,
  ): AutonomousGoal {
    const scopedTenant = assertNonEmpty(tenantId, 'tenantId');
    const scopedOwner = assertNonEmpty(ownerId, 'ownerId');
    const scopedGoalId = assertNonEmpty(goalId, 'goalId');

    if (!GOAL_STATUSES.has(status)) {
      throw createQuantAiError(
        `Invalid goal status "${String(status)}"`,
        400,
        'INVALID_REQUEST',
      );
    }

    const goal = this.requireGoal(scopedTenant, scopedOwner, scopedGoalId);
    goal.status = status;
    goal.updatedAt = this.now().toISOString();

    const daemonOwner = scopedOwnerKey(scopedTenant, scopedOwner);
    try {
      this.daemon.setHeartbeatEnabled(daemonOwner, goal.heartbeatJobId, status === 'active');
    } catch (err) {
      // The heartbeat may have been removed externally. The handler also
      // re-checks `status`, so the goal still cannot run while paused/completed.
      if (err instanceof QuantAiError && err.statusCode === 404) {
        return snapshotGoal(goal);
      }
      throw err;
    }

    return snapshotGoal(goal);
  }

  public async runGoalNow(
    tenantId: string,
    ownerId: string,
    goalId: string,
    executor?: GoalExecutor,
  ): Promise<RunGoalNowResult> {
    const scopedTenant = assertNonEmpty(tenantId, 'tenantId');
    const scopedOwner = assertNonEmpty(ownerId, 'ownerId');
    const scopedGoalId = assertNonEmpty(goalId, 'goalId');

    const goal = this.requireGoal(scopedTenant, scopedOwner, scopedGoalId);
    if (goal.status !== 'active') {
      throw createQuantAiError(
        `Goal "${goal.goalId}" cannot run while status is "${goal.status}"`,
        409,
        'CONFLICT',
      );
    }

    const runNumber = goal.runCount + 1;
    const defaultSummary = `${goal.title}: completed autonomous run #${runNumber}. ${goal.instruction}`;
    const rawSummary = executor ? await executor(snapshotGoal(goal)) : defaultSummary;
    const summary =
      typeof rawSummary === 'string' && rawSummary.trim().length > 0
        ? rawSummary.trim()
        : defaultSummary;

    const nowIso = this.now().toISOString();
    goal.runCount = runNumber;
    goal.lastSummary = summary;
    goal.lastRunAt = nowIso;
    goal.updatedAt = nowIso;

    // Anti-fatigue notification through the daemon router: ROUTINE logs only,
    // DIGEST queues one consolidated push, URGENT_APPROVAL pushes immediately.
    this.daemon.emitEvent({
      ownerId: scopedOwnerKey(scopedTenant, scopedOwner),
      tier: goal.notificationTier,
      source: `muse:goal:${goal.goalId}`,
      title: `Goal update: ${goal.title}`,
      summary,
      metadata: {
        tenantId: scopedTenant,
        ownerId: scopedOwner,
        goalId: goal.goalId,
        heartbeatJobId: goal.heartbeatJobId,
        runCount: goal.runCount,
        ...(goal.targetDeviceAlias !== undefined
          ? { targetDeviceAlias: goal.targetDeviceAlias }
          : {}),
      },
    });

    const feedItem = this.insertFeedItem({
      tenantId: scopedTenant,
      ownerId: scopedOwner,
      goalId: goal.goalId,
      category: 'goal_update',
      title: `Goal update: ${goal.title}`,
      summary,
      sourceApp: 'quanti-muse',
      priority: goal.notificationTier === 'URGENT_APPROVAL' ? 'high' : 'normal',
    });

    return { goal: snapshotGoal(goal), feedItem };
  }

  // ==========================================================================
  // 2. Morning Briefing Feed
  // ==========================================================================

  public publishFeedItem(input: PublishFeedItemInput): MorningFeedItem {
    const tenantId = assertNonEmpty(input.tenantId, 'tenantId');
    const ownerId = assertNonEmpty(input.ownerId, 'ownerId');
    const title = assertNonEmpty(input.title, 'title');
    const summary = assertNonEmpty(input.summary, 'summary');
    const sourceApp = assertNonEmpty(input.sourceApp, 'sourceApp');

    if (!FEED_CATEGORIES.has(input.category)) {
      throw createQuantAiError(
        `Invalid feed category "${String(input.category)}"`,
        400,
        'INVALID_REQUEST',
      );
    }

    const priority: FeedPriority = input.priority ?? 'normal';
    if (!FEED_PRIORITIES.has(priority)) {
      throw createQuantAiError(
        `Invalid feed priority "${String(priority)}"`,
        400,
        'INVALID_REQUEST',
      );
    }

    let goalId: string | undefined;
    if (input.goalId !== undefined) {
      goalId = assertNonEmpty(input.goalId, 'goalId');
      // Referencing a goal is itself a scoped lookup: cross-tenant refs are 403.
      this.requireGoal(tenantId, ownerId, goalId);
    }

    return this.insertFeedItem({
      tenantId,
      ownerId,
      ...(goalId !== undefined ? { goalId } : {}),
      category: input.category,
      title,
      summary,
      sourceApp,
      priority,
    });
  }

  public getMorningFeed(
    tenantId: string,
    ownerId: string,
    options: MorningFeedOptions = {},
  ): MorningFeedResult {
    const scopedTenant = assertNonEmpty(tenantId, 'tenantId');
    const scopedOwner = assertNonEmpty(ownerId, 'ownerId');

    let limit = DEFAULT_FEED_LIMIT;
    if (options.limit !== undefined) {
      if (!Number.isInteger(options.limit) || options.limit <= 0) {
        throw createQuantAiError(
          'limit must be a positive integer',
          400,
          'INVALID_REQUEST',
        );
      }
      limit = options.limit;
    }

    const all: MutableFeedItem[] = [];
    for (const item of this.feed.values()) {
      if (item.tenantId === scopedTenant && item.ownerId === scopedOwner) {
        all.push(item);
      }
    }

    const unreadCount = all.filter((item) => !item.read).length;
    const visible = options.unreadOnly === true
      ? all.filter((item) => !item.read)
      : all;

    visible.sort((a, b) => b.seq - a.seq);

    return {
      items: visible.slice(0, limit).map(snapshotFeedItem),
      unreadCount,
      digestGeneratedAt: this.now().toISOString(),
    };
  }

  public markFeedRead(tenantId: string, ownerId: string, feedId: string): MorningFeedItem {
    const scopedTenant = assertNonEmpty(tenantId, 'tenantId');
    const scopedOwner = assertNonEmpty(ownerId, 'ownerId');
    const scopedFeedId = assertNonEmpty(feedId, 'feedId');

    const item = this.feed.get(scopedFeedId);
    if (!item) {
      throw createQuantAiError(
        `Feed item "${scopedFeedId}" not found`,
        404,
        'NOT_FOUND',
      );
    }
    if (item.tenantId !== scopedTenant || item.ownerId !== scopedOwner) {
      throw createQuantAiError(
        'Cross-tenant Morning Feed access is forbidden',
        403,
        'FORBIDDEN',
      );
    }

    item.read = true;
    return snapshotFeedItem(item);
  }

  // ==========================================================================
  // Internal helpers
  // ==========================================================================

  private requireGoal(tenantId: string, ownerId: string, goalId: string): MutableGoal {
    const goal = this.goals.get(goalId);
    if (!goal) {
      throw createQuantAiError(`Goal "${goalId}" not found`, 404, 'NOT_FOUND');
    }
    if (goal.tenantId !== tenantId || goal.ownerId !== ownerId) {
      throw createQuantAiError(
        'Cross-tenant goal access is forbidden',
        403,
        'FORBIDDEN',
      );
    }
    return goal;
  }

  private insertFeedItem(input: {
    readonly tenantId: string;
    readonly ownerId: string;
    readonly goalId?: string;
    readonly category: FeedCategory;
    readonly title: string;
    readonly summary: string;
    readonly sourceApp: string;
    readonly priority: FeedPriority;
  }): MorningFeedItem {
    const item: MutableFeedItem = {
      feedId: `feed_${randomUUID()}`,
      tenantId: input.tenantId,
      ownerId: input.ownerId,
      ...(input.goalId !== undefined ? { goalId: input.goalId } : {}),
      category: input.category,
      title: input.title,
      summary: input.summary,
      sourceApp: input.sourceApp,
      priority: input.priority,
      read: false,
      createdAt: this.now().toISOString(),
      seq: this.feedSeq++,
    };

    this.feed.set(item.feedId, item);
    return snapshotFeedItem(item);
  }
}
