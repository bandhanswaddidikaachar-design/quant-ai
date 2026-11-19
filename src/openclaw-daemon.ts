// ============================================================================
// QuantAI — OpenClaw Always-On Daemon, Anti-Fatigue Notification Router,
//           & Controlled Subagent Spawner
//           (Modeled on openclaw/openclaw, MIT License)
// ============================================================================
//
// CAPABILITIES:
//   1. Persistent recurring HEARTBEAT scheduler (`registerHeartbeat`, `tick`)
//      for autonomous background jobs (inbox triage, missed-call summary,
//      CI failure watch, custom routines).
//   2. Anti-Fatigue Notification Router (`emitEvent`, `flushDigest`,
//      `getNotifications`):
//      - ROUTINE         -> activity log ONLY (0 push alerts)
//      - DIGEST          -> queued & consolidated into 1 digest push via flushDigest
//      - URGENT_APPROVAL -> immediate push alert (1 urgent push)
//   3. Controlled Subagent Spawning (`spawnSubagent`) strictly enforcing
//      `maxDepth = 2` and non-escalating child tool allowlist subset.

import { randomUUID } from 'node:crypto';
import { createQuantAiError } from './errors.js';

export type NotificationTier = 'ROUTINE' | 'DIGEST' | 'URGENT_APPROVAL';

export interface NotificationEvent {
  readonly eventId: string;
  readonly ownerId: string;
  readonly tier: NotificationTier;
  readonly source: string;
  readonly title: string;
  readonly summary: string;
  readonly approvalId?: string;
  readonly metadata?: Readonly<Record<string, unknown>>;
  readonly createdAt: string;
}

export interface ActivityLogEntry {
  readonly eventId: string;
  readonly ownerId: string;
  readonly tier: NotificationTier;
  readonly source: string;
  readonly title: string;
  readonly summary: string;
  readonly pushed: boolean;
  readonly approvalId?: string;
  readonly createdAt: string;
}

export interface PushNotification {
  readonly pushId: string;
  readonly ownerId: string;
  readonly kind: 'DIGEST_BUNDLE' | 'URGENT_APPROVAL';
  readonly priority: 'normal' | 'urgent';
  readonly title: string;
  readonly summary: string;
  readonly itemCount: number;
  readonly items: readonly NotificationEvent[];
  readonly approvalId?: string;
  readonly createdAt: string;
}

export interface NotificationStats {
  readonly totalEvents: number;
  readonly routineCount: number;
  readonly digestQueuedCount: number;
  readonly digestFlushedCount: number;
  readonly urgentPushCount: number;
  readonly totalPushAlerts: number;
}

export interface OwnerNotificationSnapshot {
  readonly ownerId: string;
  readonly activityLog: readonly ActivityLogEntry[];
  readonly pendingDigest: readonly NotificationEvent[];
  readonly pushAlerts: readonly PushNotification[];
  readonly stats: NotificationStats;
}

export interface EmitEventInput {
  readonly ownerId: string;
  readonly tier: NotificationTier;
  readonly source: string;
  readonly title: string;
  readonly summary: string;
  readonly approvalId?: string;
  readonly metadata?: Record<string, unknown>;
}

export interface EmitEventResult {
  readonly event: NotificationEvent;
  readonly pushed: boolean;
  readonly pushNotification?: PushNotification;
}

export interface HeartbeatHandlerResult {
  readonly summary: string;
  readonly title?: string;
  readonly tier?: NotificationTier;
  readonly approvalId?: string;
  readonly metadata?: Record<string, unknown>;
  readonly silent?: boolean;
}

export type HeartbeatHandler = (
  job: HeartbeatJob,
  now: Date,
) => Promise<HeartbeatHandlerResult> | HeartbeatHandlerResult;

export interface HeartbeatJob {
  readonly id: string;
  readonly ownerId: string;
  readonly name: string;
  readonly kind: string;
  readonly intervalMs: number;
  readonly notificationTier: NotificationTier;
  readonly enabled: boolean;
  readonly payload?: Readonly<Record<string, unknown>>;
  readonly createdAt: string;
  readonly lastRunAt?: string;
  readonly nextRunAt: string;
  readonly runCount: number;
  readonly lastStatus?: 'ok' | 'error';
  readonly lastSummary?: string;
}

export interface RegisterHeartbeatInput {
  readonly id?: string;
  readonly ownerId: string;
  readonly name: string;
  readonly kind?: string;
  readonly intervalMs: number;
  readonly notificationTier?: NotificationTier;
  readonly payload?: Record<string, unknown>;
  readonly enabled?: boolean;
  readonly runImmediately?: boolean;
}

export interface HeartbeatExecutionResult {
  readonly heartbeatId: string;
  readonly ownerId: string;
  readonly name: string;
  readonly kind: string;
  readonly status: 'ok' | 'error';
  readonly summary: string;
  readonly tier: NotificationTier;
  readonly pushed: boolean;
  readonly executedAt: string;
  readonly nextRunAt: string;
}

export interface HeartbeatTickResult {
  readonly tickedAt: string;
  readonly evaluatedCount: number;
  readonly executedCount: number;
  readonly results: readonly HeartbeatExecutionResult[];
}

export interface SubagentRecord {
  readonly subagentId: string;
  readonly ownerId: string;
  readonly name: string;
  readonly task: string;
  readonly parentId?: string;
  readonly depth: number;
  readonly maxDepth: number;
  readonly allowedTools: readonly string[];
  readonly status: 'active' | 'terminated';
  readonly createdAt: string;
  readonly terminatedAt?: string;
}

export interface SpawnSubagentInput {
  readonly ownerId: string;
  readonly name: string;
  readonly task: string;
  readonly parentId?: string;
  /** Depth of the caller when spawning without a registered `parentId` (default 0 = root agent). */
  readonly parentDepth?: number;
  /** Parent tool allowlist when spawning from root (enforces subset check even from depth 0). */
  readonly parentAllowedTools?: readonly string[];
  /** Explicit allowlist requested for the spawned child subagent. */
  readonly allowedTools: readonly string[];
}

export interface OpenClawDaemonOptions {
  /** Clock provider for deterministic testing */
  readonly now?: () => Date;
  /** Hard ceiling on subagent nesting depth (default & recommended max: 2) */
  readonly maxSubagentDepth?: number;
  /** Optional push alert delivery hook (WebSocket / mobile push / Tauri tray) */
  readonly onPushAlert?: (alert: PushNotification) => void;
}

interface MutableHeartbeatJob {
  id: string;
  ownerId: string;
  name: string;
  kind: string;
  intervalMs: number;
  notificationTier: NotificationTier;
  enabled: boolean;
  payload?: Record<string, unknown>;
  createdAt: string;
  lastRunAt?: string;
  nextRunAt: string;
  runCount: number;
  lastStatus?: 'ok' | 'error';
  lastSummary?: string;
  handler?: HeartbeatHandler;
}

interface MutableOwnerNotificationState {
  activityLog: ActivityLogEntry[];
  pendingDigest: NotificationEvent[];
  pushAlerts: PushNotification[];
  routineCount: number;
  digestFlushedCount: number;
  urgentPushCount: number;
}

interface MutableSubagentRecord {
  subagentId: string;
  ownerId: string;
  name: string;
  task: string;
  parentId?: string;
  depth: number;
  maxDepth: number;
  allowedTools: string[];
  status: 'active' | 'terminated';
  createdAt: string;
  terminatedAt?: string;
}

const VALID_TIERS: ReadonlySet<string> = new Set<NotificationTier>([
  'ROUTINE',
  'DIGEST',
  'URGENT_APPROVAL',
]);

function assertNonEmpty(value: string | undefined, fieldName: string): string {
  const trimmed = typeof value === 'string' ? value.trim() : '';
  if (trimmed.length === 0) {
    throw createQuantAiError(`${fieldName} must be a non-empty string`, 400, 'INVALID_REQUEST');
  }
  return trimmed;
}

function normalizeTools(tools: readonly string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const t of tools) {
    if (typeof t !== 'string') continue;
    const trimmed = t.trim();
    if (trimmed.length === 0) continue;
    if (!seen.has(trimmed)) {
      seen.add(trimmed);
      out.push(trimmed);
    }
  }
  return out;
}

function freezeHeartbeat(job: MutableHeartbeatJob): HeartbeatJob {
  return Object.freeze({
    id: job.id,
    ownerId: job.ownerId,
    name: job.name,
    kind: job.kind,
    intervalMs: job.intervalMs,
    notificationTier: job.notificationTier,
    enabled: job.enabled,
    ...(job.payload !== undefined ? { payload: Object.freeze({ ...job.payload }) } : {}),
    createdAt: job.createdAt,
    ...(job.lastRunAt !== undefined ? { lastRunAt: job.lastRunAt } : {}),
    nextRunAt: job.nextRunAt,
    runCount: job.runCount,
    ...(job.lastStatus !== undefined ? { lastStatus: job.lastStatus } : {}),
    ...(job.lastSummary !== undefined ? { lastSummary: job.lastSummary } : {}),
  });
}

function freezeSubagent(rec: MutableSubagentRecord): SubagentRecord {
  return Object.freeze({
    subagentId: rec.subagentId,
    ownerId: rec.ownerId,
    name: rec.name,
    task: rec.task,
    ...(rec.parentId !== undefined ? { parentId: rec.parentId } : {}),
    depth: rec.depth,
    maxDepth: rec.maxDepth,
    allowedTools: Object.freeze([...rec.allowedTools]),
    status: rec.status,
    createdAt: rec.createdAt,
    ...(rec.terminatedAt !== undefined ? { terminatedAt: rec.terminatedAt } : {}),
  });
}

/**
 * OpenClawDaemon — Always-On Heartbeat Scheduler, Anti-Fatigue Notification
 * Router, and Privilege-Bounded Subagent Controller.
 */
export class OpenClawDaemon {
  private readonly now: () => Date;
  public readonly maxSubagentDepth: number;
  private readonly onPushAlert?: (alert: PushNotification) => void;

  private readonly heartbeats = new Map<string, MutableHeartbeatJob>();
  private readonly notificationsByOwner = new Map<string, MutableOwnerNotificationState>();
  private readonly subagents = new Map<string, MutableSubagentRecord>();
  private loopTimer?: ReturnType<typeof setInterval>;

  constructor(options: OpenClawDaemonOptions = {}) {
    this.now = options.now ?? (() => new Date());
    const depth = options.maxSubagentDepth ?? 2;
    if (!Number.isInteger(depth) || depth < 1 || depth > 2) {
      throw createQuantAiError(
        'maxSubagentDepth must be an integer between 1 and 2 (QuantOS safety ceiling)',
        400,
        'INVALID_REQUEST',
      );
    }
    this.maxSubagentDepth = depth;
    this.onPushAlert = options.onPushAlert;
  }

  private getOwnerNotificationState(ownerId: string, create = false): MutableOwnerNotificationState | undefined {
    let state = this.notificationsByOwner.get(ownerId);
    if (!state && create) {
      state = {
        activityLog: [],
        pendingDigest: [],
        pushAlerts: [],
        routineCount: 0,
        digestFlushedCount: 0,
        urgentPushCount: 0,
      };
      this.notificationsByOwner.set(ownerId, state);
    }
    return state;
  }

  // ==========================================================================
  // 1. Anti-Fatigue Notification Router
  // ==========================================================================

  public emitEvent(input: EmitEventInput): EmitEventResult {
    const ownerId = assertNonEmpty(input.ownerId, 'ownerId');
    const source = assertNonEmpty(input.source, 'source');
    const title = assertNonEmpty(input.title, 'title');
    const summary = assertNonEmpty(input.summary, 'summary');

    if (!VALID_TIERS.has(input.tier)) {
      throw createQuantAiError(`Invalid notification tier "${String(input.tier)}"`, 400, 'INVALID_REQUEST');
    }

    const state = this.getOwnerNotificationState(ownerId, true)!;
    const createdAt = this.now().toISOString();
    const event: NotificationEvent = Object.freeze({
      eventId: `evt_${randomUUID()}`,
      ownerId,
      tier: input.tier,
      source,
      title,
      summary,
      ...(input.approvalId !== undefined ? { approvalId: input.approvalId } : {}),
      ...(input.metadata !== undefined ? { metadata: Object.freeze({ ...input.metadata }) } : {}),
      createdAt,
    });

    if (input.tier === 'ROUTINE') {
      // Logged silently to activity log — ZERO push alerts!
      state.routineCount += 1;
      state.activityLog.push(
        Object.freeze({
          eventId: event.eventId,
          ownerId,
          tier: 'ROUTINE',
          source,
          title,
          summary,
          pushed: false,
          createdAt,
        }),
      );
      return { event, pushed: false };
    }

    if (input.tier === 'DIGEST') {
      // Queued for consolidated digest — ZERO immediate push spam!
      state.pendingDigest.push(event);
      state.activityLog.push(
        Object.freeze({
          eventId: event.eventId,
          ownerId,
          tier: 'DIGEST',
          source,
          title,
          summary,
          pushed: false,
          createdAt,
        }),
      );
      return { event, pushed: false };
    }

    // URGENT_APPROVAL -> immediate push alert!
    state.urgentPushCount += 1;
    const pushNotification: PushNotification = Object.freeze({
      pushId: `push_${randomUUID()}`,
      ownerId,
      kind: 'URGENT_APPROVAL',
      priority: 'urgent',
      title,
      summary,
      itemCount: 1,
      items: Object.freeze([event]),
      ...(event.approvalId !== undefined ? { approvalId: event.approvalId } : {}),
      createdAt,
    });

    state.pushAlerts.push(pushNotification);
    state.activityLog.push(
      Object.freeze({
        eventId: event.eventId,
        ownerId,
        tier: 'URGENT_APPROVAL',
        source,
        title,
        summary,
        pushed: true,
        ...(event.approvalId !== undefined ? { approvalId: event.approvalId } : {}),
        createdAt,
      }),
    );

    this.onPushAlert?.(pushNotification);
    return { event, pushed: true, pushNotification };
  }

  /**
   * Bundles ALL queued `DIGEST` events for `ownerId` into ONE consolidated
   * digest notification. Returns `null` (0 pushes) if queue is empty.
   */
  public flushDigest(
    ownerId: string,
    options: { label?: string } = {},
  ): PushNotification | null {
    const validatedOwner = assertNonEmpty(ownerId, 'ownerId');
    const state = this.getOwnerNotificationState(validatedOwner);
    if (!state || state.pendingDigest.length === 0) {
      return null;
    }

    const items = state.pendingDigest.splice(0, state.pendingDigest.length);
    const label = options.label?.trim() || 'Quanty Digest';
    const createdAt = this.now().toISOString();
    const summaryLines = items.map((item, idx) => `${idx + 1}. [${item.source}] ${item.title}: ${item.summary}`);

    const digestPush: PushNotification = Object.freeze({
      pushId: `digest_${randomUUID()}`,
      ownerId: validatedOwner,
      kind: 'DIGEST_BUNDLE',
      priority: 'normal',
      title: `${label} (${items.length} ${items.length === 1 ? 'update' : 'updates'})`,
      summary: summaryLines.join('\n'),
      itemCount: items.length,
      items: Object.freeze(items),
      createdAt,
    });

    state.digestFlushedCount += 1;
    state.pushAlerts.push(digestPush);
    this.onPushAlert?.(digestPush);
    return digestPush;
  }

  public getNotifications(ownerId: string): OwnerNotificationSnapshot {
    const validatedOwner = assertNonEmpty(ownerId, 'ownerId');
    const state = this.getOwnerNotificationState(validatedOwner);
    if (!state) {
      return Object.freeze({
        ownerId: validatedOwner,
        activityLog: Object.freeze([]),
        pendingDigest: Object.freeze([]),
        pushAlerts: Object.freeze([]),
        stats: Object.freeze({
          totalEvents: 0,
          routineCount: 0,
          digestQueuedCount: 0,
          digestFlushedCount: 0,
          urgentPushCount: 0,
          totalPushAlerts: 0,
        }),
      });
    }

    return Object.freeze({
      ownerId: validatedOwner,
      activityLog: Object.freeze([...state.activityLog]),
      pendingDigest: Object.freeze([...state.pendingDigest]),
      pushAlerts: Object.freeze([...state.pushAlerts]),
      stats: Object.freeze({
        totalEvents: state.activityLog.length,
        routineCount: state.routineCount,
        digestQueuedCount: state.pendingDigest.length,
        digestFlushedCount: state.digestFlushedCount,
        urgentPushCount: state.urgentPushCount,
        totalPushAlerts: state.pushAlerts.length,
      }),
    });
  }

  // ==========================================================================
  // 2. Persistent Recurring HEARTBEAT Scheduler
  // ==========================================================================

  public registerHeartbeat(
    input: RegisterHeartbeatInput,
    handler?: HeartbeatHandler,
  ): HeartbeatJob {
    const ownerId = assertNonEmpty(input.ownerId, 'ownerId');
    const name = assertNonEmpty(input.name, 'name');
    if (
      typeof input.intervalMs !== 'number' ||
      !Number.isFinite(input.intervalMs) ||
      input.intervalMs < 100
    ) {
      throw createQuantAiError('intervalMs must be a number >= 100 ms', 400, 'INVALID_REQUEST');
    }

    const notificationTier: NotificationTier = input.notificationTier ?? 'ROUTINE';
    if (!VALID_TIERS.has(notificationTier)) {
      throw createQuantAiError(
        `Invalid notificationTier "${String(notificationTier)}"`,
        400,
        'INVALID_REQUEST',
      );
    }

    const id = input.id?.trim() || `hb_${randomUUID()}`;
    const nowDate = this.now();
    const createdAt = nowDate.toISOString();
    const nextRunMs = input.runImmediately
      ? nowDate.getTime()
      : nowDate.getTime() + Math.floor(input.intervalMs);

    const job: MutableHeartbeatJob = {
      id,
      ownerId,
      name,
      kind: input.kind?.trim() || 'custom',
      intervalMs: Math.floor(input.intervalMs),
      notificationTier,
      enabled: input.enabled ?? true,
      ...(input.payload !== undefined ? { payload: { ...input.payload } } : {}),
      createdAt,
      nextRunAt: new Date(nextRunMs).toISOString(),
      runCount: 0,
      ...(handler !== undefined ? { handler } : {}),
    };

    this.heartbeats.set(id, job);
    return freezeHeartbeat(job);
  }

  public getHeartbeat(heartbeatId: string): HeartbeatJob | undefined {
    const job = this.heartbeats.get(heartbeatId);
    return job ? freezeHeartbeat(job) : undefined;
  }

  public listHeartbeats(ownerId?: string): HeartbeatJob[] {
    const all = Array.from(this.heartbeats.values());
    const filtered = ownerId ? all.filter((h) => h.ownerId === ownerId) : all;
    return filtered.map(freezeHeartbeat);
  }

  public setHeartbeatEnabled(ownerId: string, heartbeatId: string, enabled: boolean): HeartbeatJob {
    const validatedOwner = assertNonEmpty(ownerId, 'ownerId');
    const job = this.heartbeats.get(heartbeatId);
    if (!job) {
      throw createQuantAiError(`Heartbeat "${heartbeatId}" not found`, 404, 'NOT_FOUND');
    }
    if (job.ownerId !== validatedOwner) {
      throw createQuantAiError('Cannot modify another owner\'s heartbeat job', 403, 'FORBIDDEN');
    }
    job.enabled = enabled;
    return freezeHeartbeat(job);
  }

  public removeHeartbeat(ownerId: string, heartbeatId: string): boolean {
    const validatedOwner = assertNonEmpty(ownerId, 'ownerId');
    const job = this.heartbeats.get(heartbeatId);
    if (!job || job.ownerId !== validatedOwner) return false;
    return this.heartbeats.delete(heartbeatId);
  }

  public async tick(
    options: { now?: Date; ownerId?: string; force?: boolean } = {},
  ): Promise<HeartbeatTickResult> {
    const currentNow = options.now ?? this.now();
    const currentMs = currentNow.getTime();
    const tickedAt = currentNow.toISOString();

    const candidates = Array.from(this.heartbeats.values()).filter((job) => {
      if (!job.enabled) return false;
      if (options.ownerId !== undefined && job.ownerId !== options.ownerId) return false;
      return true;
    });

    const results: HeartbeatExecutionResult[] = [];

    for (const job of candidates) {
      const dueMs = Date.parse(job.nextRunAt);
      if (!options.force && dueMs > currentMs) {
        continue;
      }

      const nextRunAt = new Date(currentMs + job.intervalMs).toISOString();
      job.lastRunAt = tickedAt;
      job.nextRunAt = nextRunAt;
      job.runCount += 1;

      try {
        const handlerResult = job.handler
          ? await job.handler(freezeHeartbeat(job), currentNow)
          : buildDefaultHeartbeatSummary(job);

        const effectiveTier = handlerResult.tier ?? job.notificationTier;
        let pushed = false;

        if (!handlerResult.silent) {
          const emitted = this.emitEvent({
            ownerId: job.ownerId,
            tier: effectiveTier,
            source: `heartbeat:${job.kind}`,
            title: handlerResult.title ?? job.name,
            summary: handlerResult.summary,
            ...(handlerResult.approvalId !== undefined
              ? { approvalId: handlerResult.approvalId }
              : {}),
            metadata: {
              heartbeatId: job.id,
              kind: job.kind,
              runCount: job.runCount,
              ...(handlerResult.metadata ?? {}),
            },
          });
          pushed = emitted.pushed;
        }

        job.lastStatus = 'ok';
        job.lastSummary = handlerResult.summary;

        results.push({
          heartbeatId: job.id,
          ownerId: job.ownerId,
          name: job.name,
          kind: job.kind,
          status: 'ok',
          summary: handlerResult.summary,
          tier: effectiveTier,
          pushed,
          executedAt: tickedAt,
          nextRunAt,
        });
      } catch (err) {
        const errMsg = err instanceof Error ? err.message : 'Heartbeat execution error';
        job.lastStatus = 'error';
        job.lastSummary = errMsg;

        const emitted = this.emitEvent({
          ownerId: job.ownerId,
          tier: 'DIGEST',
          source: `heartbeat:${job.kind}`,
          title: `Heartbeat failed: ${job.name}`,
          summary: errMsg,
          metadata: { heartbeatId: job.id, kind: job.kind, runCount: job.runCount },
        });

        results.push({
          heartbeatId: job.id,
          ownerId: job.ownerId,
          name: job.name,
          kind: job.kind,
          status: 'error',
          summary: errMsg,
          tier: 'DIGEST',
          pushed: emitted.pushed,
          executedAt: tickedAt,
          nextRunAt,
        });
      }
    }

    return {
      tickedAt,
      evaluatedCount: candidates.length,
      executedCount: results.length,
      results,
    };
  }

  public startLoop(pollIntervalMs = 5_000): void {
    if (this.loopTimer) return;
    const interval = Math.max(100, Math.floor(pollIntervalMs));
    this.loopTimer = setInterval(() => {
      void this.tick();
    }, interval);
    this.loopTimer.unref();
  }

  public stopLoop(): void {
    if (!this.loopTimer) return;
    clearInterval(this.loopTimer);
    this.loopTimer = undefined;
  }

  // ==========================================================================
  // 3. Controlled Subagent Spawning (maxDepth = 2 + strict allowlist subset)
  // ==========================================================================

  public spawnSubagent(input: SpawnSubagentInput): SubagentRecord {
    const ownerId = assertNonEmpty(input.ownerId, 'ownerId');
    const name = assertNonEmpty(input.name, 'name');
    const task = assertNonEmpty(input.task, 'task');

    if (!Array.isArray(input.allowedTools)) {
      throw createQuantAiError('allowedTools must be an array of tool names', 400, 'INVALID_REQUEST');
    }

    const requestedTools = normalizeTools(input.allowedTools);
    let parentDepth = input.parentDepth ?? 0;
    let effectiveParentTools: readonly string[] | undefined = input.parentAllowedTools
      ? normalizeTools(input.parentAllowedTools)
      : undefined;

    if (input.parentId !== undefined) {
      const parent = this.subagents.get(input.parentId);
      if (!parent) {
        throw createQuantAiError(
          `Parent subagent "${input.parentId}" not found`,
          404,
          'NOT_FOUND',
        );
      }
      if (parent.ownerId !== ownerId) {
        throw createQuantAiError(
          'Cross-tenant subagent spawning is forbidden',
          403,
          'FORBIDDEN',
        );
      }
      if (parent.status !== 'active') {
        throw createQuantAiError(
          `Parent subagent "${input.parentId}" is terminated and cannot spawn children`,
          409,
          'CONFLICT',
        );
      }
      parentDepth = parent.depth;
      effectiveParentTools = parent.allowedTools;
    } else if (!Number.isInteger(parentDepth) || parentDepth < 0) {
      throw createQuantAiError('parentDepth must be a non-negative integer', 400, 'INVALID_REQUEST');
    }

    const childDepth = parentDepth + 1;
    if (childDepth > this.maxSubagentDepth) {
      throw createQuantAiError(
        `Subagent nesting depth ${childDepth} exceeds maxDepth=${this.maxSubagentDepth}`,
        403,
        'SUBAGENT_DEPTH_EXCEEDED',
        {
          parentDepth,
          requestedDepth: childDepth,
          maxDepth: this.maxSubagentDepth,
        },
      );
    }

    // Strict privilege non-escalation check: child tools MUST be a subset of parent tools!
    if (effectiveParentTools !== undefined) {
      const parentToolSet = new Set(effectiveParentTools);
      const escalatedTools = requestedTools.filter((tool) => !parentToolSet.has(tool));
      if (escalatedTools.length > 0) {
        throw createQuantAiError(
          `Privilege escalation denied: child requested tool(s) not held by parent: ${escalatedTools.join(', ')}`,
          403,
          'SUBAGENT_PRIVILEGE_ESCALATION',
          {
            escalatedTools,
            parentAllowedTools: effectiveParentTools,
            requestedTools,
          },
        );
      }
    }

    const subagent: MutableSubagentRecord = {
      subagentId: `sub_${randomUUID()}`,
      ownerId,
      name,
      task,
      ...(input.parentId !== undefined ? { parentId: input.parentId } : {}),
      depth: childDepth,
      maxDepth: this.maxSubagentDepth,
      allowedTools: requestedTools,
      status: 'active',
      createdAt: this.now().toISOString(),
    };

    this.subagents.set(subagent.subagentId, subagent);

    this.emitEvent({
      ownerId,
      tier: 'ROUTINE',
      source: 'openclaw:subagent',
      title: `Spawned subagent "${name}" (depth ${childDepth}/${this.maxSubagentDepth})`,
      summary: `Task: ${task}; tools=[${requestedTools.join(', ')}]`,
      metadata: {
        subagentId: subagent.subagentId,
        parentId: subagent.parentId,
        depth: childDepth,
      },
    });

    return freezeSubagent(subagent);
  }

  public getSubagent(ownerId: string, subagentId: string): SubagentRecord | undefined {
    const validatedOwner = assertNonEmpty(ownerId, 'ownerId');
    const rec = this.subagents.get(subagentId);
    if (!rec || rec.ownerId !== validatedOwner) return undefined;
    return freezeSubagent(rec);
  }

  public listSubagents(ownerId: string): SubagentRecord[] {
    const validatedOwner = assertNonEmpty(ownerId, 'ownerId');
    const out: SubagentRecord[] = [];
    for (const rec of this.subagents.values()) {
      if (rec.ownerId === validatedOwner) {
        out.push(freezeSubagent(rec));
      }
    }
    return out;
  }

  public terminateSubagent(ownerId: string, subagentId: string): SubagentRecord {
    const validatedOwner = assertNonEmpty(ownerId, 'ownerId');
    const rec = this.subagents.get(subagentId);
    if (!rec) {
      throw createQuantAiError(`Subagent "${subagentId}" not found`, 404, 'NOT_FOUND');
    }
    if (rec.ownerId !== validatedOwner) {
      throw createQuantAiError('Cannot terminate another owner\'s subagent', 403, 'FORBIDDEN');
    }
    rec.status = 'terminated';
    rec.terminatedAt = this.now().toISOString();
    return freezeSubagent(rec);
  }

  public assertSubagentToolAllowed(ownerId: string, subagentId: string, toolName: string): void {
    const validatedOwner = assertNonEmpty(ownerId, 'ownerId');
    const rec = this.subagents.get(subagentId);
    if (!rec) {
      throw createQuantAiError(`Subagent "${subagentId}" not found`, 404, 'NOT_FOUND');
    }
    if (rec.ownerId !== validatedOwner) {
      throw createQuantAiError('Subagent does not belong to owner', 403, 'FORBIDDEN');
    }
    if (rec.status !== 'active') {
      throw createQuantAiError(`Subagent "${subagentId}" is terminated`, 403, 'FORBIDDEN');
    }
    if (!rec.allowedTools.includes(toolName)) {
      throw createQuantAiError(
        `Subagent "${subagentId}" is not permitted to invoke tool "${toolName}"`,
        403,
        'SUBAGENT_PRIVILEGE_ESCALATION',
        { subagentId, toolName, allowedTools: rec.allowedTools },
      );
    }
  }
}

function buildDefaultHeartbeatSummary(job: MutableHeartbeatJob): HeartbeatHandlerResult {
  switch (job.kind) {
    case 'inbox_triage':
      return {
        title: `Inbox Triage (${job.name})`,
        summary: `Completed scheduled inbox triage pass #${job.runCount}.`,
      };
    case 'missed_call_summary':
      return {
        title: `Missed Call Summary (${job.name})`,
        summary: `Compiled scheduled missed-call screening summary #${job.runCount}.`,
      };
    case 'ci_failure_watch':
      return {
        title: `CI Failure Watch (${job.name})`,
        summary: `Checked repository pipelines on watch pass #${job.runCount}.`,
      };
    default:
      return {
        title: job.name,
        summary: `Executed recurring heartbeat "${job.name}" (run #${job.runCount}).`,
      };
  }
}
