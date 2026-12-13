import { createHash, createHmac } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { QuantAiError } from '../../src/errors.js';
import { OpenClawDaemon } from '../../src/openclaw-daemon.js';
import { QuantiGoalsAndFeed } from '../../src/muse/goals-feed.js';
import {
  listQuantOsApps,
  QuantOsBridge,
  type QuantOsFetchLike,
} from '../../src/muse/quantos-bridge.js';

const BASE_MS = Date.parse('2026-12-13T02:30:00.000Z');

interface GoalsRig {
  readonly feed: QuantiGoalsAndFeed;
  readonly daemon: OpenClawDaemon;
  readonly clock: () => Date;
  advance(ms: number): void;
}

function makeGoalsRig(): GoalsRig {
  let nowMs = BASE_MS;
  const clock = (): Date => new Date(nowMs);
  const daemon = new OpenClawDaemon({ now: clock });
  const feed = new QuantiGoalsAndFeed(daemon, { now: clock });
  return {
    feed,
    daemon,
    clock,
    advance(ms: number): void {
      nowMs += ms;
    },
  };
}

interface CapturedCall {
  readonly url: string;
  readonly init?: RequestInit;
}

interface BridgeRig {
  readonly bridge: QuantOsBridge;
  readonly calls: CapturedCall[];
}

function makeBridgeRig(
  handler: (input: string | URL, init?: RequestInit) => Promise<Response>,
): BridgeRig {
  const calls: CapturedCall[] = [];
  const fetchImpl: QuantOsFetchLike = async (input, init) => {
    calls.push({ url: String(input), ...(init !== undefined ? { init } : {}) });
    return handler(input, init);
  };
  const bridge = new QuantOsBridge({
    now: () => new Date(BASE_MS),
    fetchImpl,
    requestTimeoutMs: 2_000,
  });
  return { bridge, calls };
}

function jsonResponse(payload: unknown, status = 200): Response {
  return new Response(JSON.stringify(payload), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

function captureQuantError(fn: () => unknown): QuantAiError {
  try {
    fn();
  } catch (err) {
    if (err instanceof QuantAiError) return err;
    throw err;
  }
  throw new Error('Expected a QuantAiError to be thrown');
}

function sign(secret: string, rawBody: string): string {
  return createHmac('sha256', secret).update(rawBody, 'utf8').digest('hex');
}

// ============================================================================
// Part 1 — Background Autonomous Goals & Morning Briefing Feed
// ============================================================================

describe('QuantiGoalsAndFeed — autonomous goals & morning feed', () => {
  it('creates a daemon-backed goal, runs it into the feed, marks items read, and enforces tenant/owner isolation', async () => {
    const rig = makeGoalsRig();
    const { feed, daemon } = rig;

    const goal = feed.createGoal({
      tenantId: 'tenant-alpha',
      ownerId: 'owner-alice',
      title: 'Morning brief',
      instruction: 'Summarize calendar, inbox, and CI failures.',
      scheduleLabel: 'Every morning 8:00 AM',
      intervalMs: 60 * 60 * 1_000,
      targetDeviceAlias: 'Phone',
      notificationTier: 'DIGEST',
    });

    expect(goal.goalId).toMatch(/^goal_/);
    expect(goal.status).toBe('active');
    expect(goal.runCount).toBe(0);
    expect(goal.heartbeatJobId).toMatch(/^hb_/);
    expect(goal.createdAt).toBe(new Date(BASE_MS).toISOString());

    const heartbeats = daemon.listHeartbeats('tenant-alpha::owner-alice');
    expect(heartbeats).toHaveLength(1);
    expect(heartbeats[0]?.id).toBe(goal.heartbeatJobId);
    expect(heartbeats[0]?.payload).toMatchObject({
      tenantId: 'tenant-alpha',
      ownerId: 'owner-alice',
      goalId: goal.goalId,
    });

    expect(feed.listGoals('tenant-alpha', 'owner-alice')).toHaveLength(1);
    expect(feed.listGoals('tenant-beta', 'owner-alice')).toHaveLength(0);
    expect(feed.listGoals('tenant-alpha', 'owner-bob')).toHaveLength(0);

    const run = await feed.runGoalNow(
      'tenant-alpha',
      'owner-alice',
      goal.goalId,
      (liveGoal) => `Brief for ${liveGoal.title}: 4 unread mails, 2 CI failures.`,
    );

    expect(run.goal.runCount).toBe(1);
    expect(run.goal.lastSummary).toBe('Brief for Morning brief: 4 unread mails, 2 CI failures.');
    expect(run.goal.lastRunAt).toBe(new Date(BASE_MS).toISOString());
    expect(run.feedItem).toMatchObject({
      tenantId: 'tenant-alpha',
      ownerId: 'owner-alice',
      goalId: goal.goalId,
      category: 'goal_update',
      sourceApp: 'quanti-muse',
      priority: 'normal',
      read: false,
    });

    const ownerNotifications = daemon.getNotifications('tenant-alpha::owner-alice');
    expect(ownerNotifications.pendingDigest).toHaveLength(1);
    expect(ownerNotifications.pushAlerts).toHaveLength(0);
    expect(ownerNotifications.stats.routineCount).toBe(0);

    const morning = feed.getMorningFeed('tenant-alpha', 'owner-alice');
    expect(morning.items).toHaveLength(1);
    expect(morning.unreadCount).toBe(1);
    expect(morning.digestGeneratedAt).toBe(new Date(BASE_MS).toISOString());
    expect(morning.items[0]?.feedId).toBe(run.feedItem.feedId);

    const readItem = feed.markFeedRead('tenant-alpha', 'owner-alice', run.feedItem.feedId);
    expect(readItem.read).toBe(true);
    expect(feed.getMorningFeed('tenant-alpha', 'owner-alice').unreadCount).toBe(0);

    const unreadOnly = feed.getMorningFeed('tenant-alpha', 'owner-alice', { unreadOnly: true });
    expect(unreadOnly.items).toHaveLength(0);
    expect(unreadOnly.unreadCount).toBe(0);

    // Cross-tenant / cross-owner reads are forbidden, never empty-success.
    const forbiddenFeed = captureQuantError(() =>
      feed.markFeedRead('tenant-beta', 'owner-alice', run.feedItem.feedId),
    );
    expect(forbiddenFeed.statusCode).toBe(403);
    expect(forbiddenFeed.code).toBe('FORBIDDEN');

    await expect(
      feed.runGoalNow('tenant-beta', 'owner-alice', goal.goalId),
    ).rejects.toMatchObject({ statusCode: 403, code: 'FORBIDDEN' });

    const forbiddenStatus = captureQuantError(() =>
      feed.updateGoalStatus('tenant-alpha', 'owner-bob', goal.goalId, 'paused'),
    );
    expect(forbiddenStatus.statusCode).toBe(403);
    expect(forbiddenStatus.code).toBe('FORBIDDEN');

    const forbiddenPublish = captureQuantError(() =>
      feed.publishFeedItem({
        tenantId: 'tenant-beta',
        ownerId: 'owner-alice',
        goalId: goal.goalId,
        category: 'goal_update',
        title: 'Injected',
        summary: 'Should never be accepted',
        sourceApp: 'attacker',
      }),
    );
    expect(forbiddenPublish.statusCode).toBe(403);
    expect(forbiddenPublish.code).toBe('FORBIDDEN');

    // A different tenant's feed is completely empty.
    const otherTenantFeed = feed.getMorningFeed('tenant-beta', 'owner-alice');
    expect(otherTenantFeed.items).toHaveLength(0);
    expect(otherTenantFeed.unreadCount).toBe(0);
  });

  it('orders the morning feed newest-first, honours limit/unreadOnly, and validates feed input', async () => {
    const rig = makeGoalsRig();
    const { feed } = rig;

    const goal = feed.createGoal({
      tenantId: 'tenant-alpha',
      ownerId: 'owner-alice',
      title: 'CI watch',
      instruction: 'Check pipelines.',
      intervalMs: 30 * 60 * 1_000,
    });
    expect(goal.scheduleLabel).toBe('Every 30m');

    await feed.runGoalNow('tenant-alpha', 'owner-alice', goal.goalId);

    feed.publishFeedItem({
      tenantId: 'tenant-alpha',
      ownerId: 'owner-alice',
      category: 'mail_digest',
      title: 'Mail digest',
      summary: '3 newsletters, 1 invoice.',
      sourceApp: 'quant-mail',
    });

    feed.publishFeedItem({
      tenantId: 'tenant-alpha',
      ownerId: 'owner-alice',
      category: 'approval',
      title: 'Send mail approval',
      summary: 'Approve outbound reply.',
      sourceApp: 'quant-mail',
      priority: 'high',
    });

    const all = feed.getMorningFeed('tenant-alpha', 'owner-alice');
    expect(all.items).toHaveLength(3);
    expect(all.unreadCount).toBe(3);
    expect(all.items.map((item) => item.category)).toEqual([
      'approval',
      'mail_digest',
      'goal_update',
    ]);

    const limited = feed.getMorningFeed('tenant-alpha', 'owner-alice', { limit: 2 });
    expect(limited.items).toHaveLength(2);
    expect(limited.unreadCount).toBe(3);
    expect(limited.items[0]?.priority).toBe('high');

    const unread = feed.getMorningFeed('tenant-alpha', 'owner-alice', { unreadOnly: true });
    expect(unread.items).toHaveLength(3);

    const badLimit = captureQuantError(() =>
      feed.getMorningFeed('tenant-alpha', 'owner-alice', { limit: 0 }),
    );
    expect(badLimit.statusCode).toBe(400);
    expect(badLimit.code).toBe('INVALID_REQUEST');

    const badCategory = captureQuantError(() =>
      feed.publishFeedItem({
        tenantId: 'tenant-alpha',
        ownerId: 'owner-alice',
        category: 'not-a-category' as unknown as 'morning_brief',
        title: 'Bad',
        summary: 'Bad',
        sourceApp: 'quanti-muse',
      }),
    );
    expect(badCategory.statusCode).toBe(400);
    expect(badCategory.code).toBe('INVALID_REQUEST');

    const missingGoal = captureQuantError(() =>
      feed.publishFeedItem({
        tenantId: 'tenant-alpha',
        ownerId: 'owner-alice',
        goalId: 'goal_does_not_exist',
        category: 'goal_update',
        title: 'Ghost',
        summary: 'Ghost',
        sourceApp: 'quanti-muse',
      }),
    );
    expect(missingGoal.statusCode).toBe(404);
    expect(missingGoal.code).toBe('NOT_FOUND');
  });

  it('rejects goal intervals below 1000ms', () => {
    const rig = makeGoalsRig();
    const { feed } = rig;

    const tooFast = captureQuantError(() =>
      feed.createGoal({
        tenantId: 'tenant-alpha',
        ownerId: 'owner-alice',
        title: 'Too fast',
        instruction: 'Run every half-second.',
        intervalMs: 500,
      }),
    );
    expect(tooFast.statusCode).toBe(400);
    expect(tooFast.code).toBe('INVALID_REQUEST');

    const lowest = feed.createGoal({
      tenantId: 'tenant-alpha',
      ownerId: 'owner-alice',
      title: 'Minimum cadence',
      instruction: 'Run every second.',
      intervalMs: 1_000,
    });
    expect(lowest.intervalMs).toBe(1_000);
  });

  it('pauses/resumes the daemon heartbeat and runs goals on schedule while apps are closed', async () => {
    const rig = makeGoalsRig();
    const { feed, daemon } = rig;

    const goal = feed.createGoal({
      tenantId: 'tenant-alpha',
      ownerId: 'owner-alice',
      title: 'Inbox triage',
      instruction: 'Triage unread mail.',
      intervalMs: 30 * 60 * 1_000,
      notificationTier: 'ROUTINE',
    });

    const paused = feed.updateGoalStatus('tenant-alpha', 'owner-alice', goal.goalId, 'paused');
    expect(paused.status).toBe('paused');
    expect(daemon.getHeartbeat(goal.heartbeatJobId)?.enabled).toBe(false);

    rig.advance(31 * 60 * 1_000);
    const skippedTick = await daemon.tick({ force: true });
    expect(skippedTick.executedCount).toBe(0);
    expect(feed.listGoals('tenant-alpha', 'owner-alice')[0]?.runCount).toBe(0);

    const resumed = feed.updateGoalStatus('tenant-alpha', 'owner-alice', goal.goalId, 'active');
    expect(resumed.status).toBe('active');
    expect(daemon.getHeartbeat(goal.heartbeatJobId)?.enabled).toBe(true);

    const scheduledTick = await daemon.tick({ force: true });
    expect(scheduledTick.executedCount).toBe(1);
    expect(scheduledTick.results[0]?.heartbeatId).toBe(goal.heartbeatJobId);

    const afterSchedule = feed.listGoals('tenant-alpha', 'owner-alice')[0];
    expect(afterSchedule?.runCount).toBe(1);
    expect(afterSchedule?.lastSummary).toBeDefined();

    const scheduledFeed = feed.getMorningFeed('tenant-alpha', 'owner-alice');
    expect(scheduledFeed.items).toHaveLength(1);
    expect(scheduledFeed.items[0]?.category).toBe('goal_update');
    expect(scheduledFeed.unreadCount).toBe(1);

    // ROUTINE goals log only — no queued digest, no push alerts.
    const notifications = daemon.getNotifications('tenant-alpha::owner-alice');
    expect(notifications.stats.routineCount).toBe(1);
    expect(notifications.pendingDigest).toHaveLength(0);
    expect(notifications.pushAlerts).toHaveLength(0);

    const completed = feed.updateGoalStatus(
      'tenant-alpha',
      'owner-alice',
      goal.goalId,
      'completed',
    );
    expect(completed.status).toBe('completed');
    expect(daemon.getHeartbeat(goal.heartbeatJobId)?.enabled).toBe(false);

    await expect(
      feed.runGoalNow('tenant-alpha', 'owner-alice', goal.goalId),
    ).rejects.toMatchObject({ statusCode: 409, code: 'CONFLICT' });
  });
});

// ============================================================================
// Part 2 — QuantOS Cross-App Bridge
// ============================================================================

describe('QuantOsBridge — first-party QuantOS app registry & invoker', () => {
  it('lists all five QuantOS apps with live URLs, QuantID OIDC PKCE auth, and approval flags', () => {
    const apps = listQuantOsApps();

    expect(apps.map((app) => app.appId)).toEqual([
      'quant-mail',
      'quant-zing',
      'quant-git',
      'quant-y',
      'quant-cooks',
    ]);

    expect(apps.map((app) => app.baseUrl)).toEqual([
      'https://api.quantmail.in',
      'https://quantzing.quantrinity.in',
      'https://git.quantrinity.in',
      'https://search.quantrinity.in',
      'https://cooks.quantrinity.in',
    ]);

    for (const app of apps) {
      expect(app.authMode).toBe('QuantID OIDC PKCE');
      expect(app.capabilities.length).toBeGreaterThan(0);
      expect(app.actions.length).toBeGreaterThan(0);
    }

    const mail = apps.find((app) => app.appId === 'quant-mail');
    expect(mail?.actions.map((action) => action.action)).toEqual([
      'inbox_summary',
      'search_mail',
      'draft_reply',
      'send_mail',
    ]);
    expect(mail?.actions.find((action) => action.action === 'send_mail')).toMatchObject({
      risk: 'destructive',
      approvalRequired: true,
    });

    const zing = apps.find((app) => app.appId === 'quant-zing');
    expect(zing?.actions.find((action) => action.action === 'post_update')).toMatchObject({
      risk: 'destructive',
      approvalRequired: true,
    });

    const git = apps.find((app) => app.appId === 'quant-git');
    expect(git?.actions.find((action) => action.action === 'list_repos')).toMatchObject({
      risk: 'read',
      approvalRequired: false,
    });
    expect(git?.actions.find((action) => action.action === 'create_issue')).toMatchObject({
      risk: 'write',
      approvalRequired: false,
    });
  });

  it('executes read actions through the injected fetch without touching the network', async () => {
    const rig = makeBridgeRig(async () =>
      jsonResponse({ summary: 'Inbox: 4 unread messages', messages: 4 }),
    );

    const result = await rig.bridge.invokeAction({
      tenantId: 'tenant-alpha',
      ownerId: 'owner-alice',
      appId: 'quant-mail',
      action: 'inbox_summary',
      payload: { folder: 'inbox' },
    });

    expect(result.status).toBe('executed');
    if (result.status !== 'executed') throw new Error('unreachable');
    expect(result.source).toBe('live');
    expect(result.risk).toBe('read');
    expect(result.summary).toBe('Inbox: 4 unread messages');
    expect(rig.calls).toHaveLength(1);
    expect(rig.calls[0]?.url).toBe('https://api.quantmail.in/mcp/invoke');

    const sentBody = JSON.parse(String(rig.calls[0]?.init?.body)) as Record<string, unknown>;
    expect(sentBody).toMatchObject({
      appId: 'quant-mail',
      action: 'inbox_summary',
      tenantId: 'tenant-alpha',
      ownerId: 'owner-alice',
      arguments: { folder: 'inbox' },
    });
  });

  it('degrades read actions to a safe offline summary when the upstream is unreachable', async () => {
    const rig = makeBridgeRig(async () => {
      throw new Error('ECONNREFUSED');
    });

    const result = await rig.bridge.invokeAction({
      tenantId: 'tenant-alpha',
      ownerId: 'owner-alice',
      appId: 'quant-git',
      action: 'ci_status',
    });

    expect(result.status).toBe('executed');
    if (result.status !== 'executed') throw new Error('unreachable');
    expect(result.source).toBe('fallback');
    expect(result.summary.toLowerCase()).toContain('unreachable');
    expect(result.summary.toLowerCase()).toContain('offline');
    expect(result.data).toMatchObject({ offline: true, reason: 'network_error' });
  });

  it('fails destructive actions closed with approval_required unless explicitly approved', async () => {
    const rig = makeBridgeRig(async () => jsonResponse({ messageId: 'sent-1' }));

    const sendResult = await rig.bridge.invokeAction({
      tenantId: 'tenant-alpha',
      ownerId: 'owner-alice',
      appId: 'quant-mail',
      action: 'send_mail',
      payload: { to: 'external@example.com', body: 'Hello' },
    });

    expect(sendResult).toMatchObject({
      status: 'approval_required',
      appId: 'quant-mail',
      action: 'send_mail',
    });
    if (sendResult.status !== 'approval_required') throw new Error('unreachable');
    expect(sendResult.approvalTicketId).toMatch(/^qoa_/);
    expect(typeof sendResult.expiresAt).toBe('string');
    expect(sendResult.approvalReason).toMatch(/destructive/i);
    expect(Object.keys(sendResult).sort()).toEqual([
      'action',
      'appId',
      'approvalReason',
      'approvalTicketId',
      'expiresAt',
      'status',
    ]);
    expect('signature' in sendResult).toBe(false);
    expect(rig.calls).toHaveLength(0);

    const postResult = await rig.bridge.invokeAction({
      tenantId: 'tenant-alpha',
      ownerId: 'owner-alice',
      appId: 'quant-zing',
      action: 'post_update',
      payload: { text: 'Launch day!' },
    });
    expect(postResult.status).toBe('approval_required');
    expect(rig.calls).toHaveLength(0);
  });

  it('confirms a server-issued approval ticket exactly once and executes the bound action', async () => {
    const rig = makeBridgeRig(async () => jsonResponse({ messageId: 'sent-1', ok: true }));

    const request = await rig.bridge.invokeAction({
      tenantId: 'tenant-alpha',
      ownerId: 'owner-alice',
      appId: 'quant-mail',
      action: 'send_mail',
      payload: { to: 'external@example.com' },
    });
    if (request.status !== 'approval_required') throw new Error('expected approval_required');
    expect(request.approvalTicketId).toMatch(/^qoa_/);
    expect(rig.calls).toHaveLength(0);

    const pending = rig.bridge.listPendingApprovalTickets('tenant-alpha', 'owner-alice');
    expect(pending).toHaveLength(1);
    expect(pending[0]?.approvalTicketId).toBe(request.approvalTicketId);
    expect(pending[0]).not.toHaveProperty('signature');
    expect(rig.bridge.listPendingApprovalTickets('tenant-beta', 'owner-alice')).toHaveLength(0);

    // Cross-tenant confirmation is forbidden and leaves the ticket pending.
    await expect(
      rig.bridge.confirmAndInvokeAction({
        tenantId: 'tenant-beta',
        ownerId: 'owner-alice',
        approvalTicketId: request.approvalTicketId,
      }),
    ).rejects.toMatchObject({ statusCode: 403, code: 'FORBIDDEN' });
    expect(rig.calls).toHaveLength(0);

    const executed = await rig.bridge.confirmAndInvokeAction({
      tenantId: 'tenant-alpha',
      ownerId: 'owner-alice',
      approvalTicketId: request.approvalTicketId,
    });
    expect(executed.status).toBe('executed');
    expect(executed.appId).toBe('quant-mail');
    expect(executed.action).toBe('send_mail');
    expect(rig.calls).toHaveLength(1);
    expect(rig.calls[0]?.url).toBe('https://api.quantmail.in/mcp/invoke');
    expect(rig.bridge.listPendingApprovalTickets('tenant-alpha', 'owner-alice')).toHaveLength(0);

    // Replay of the same ticket fails closed and never calls upstream again.
    await expect(
      rig.bridge.confirmAndInvokeAction({
        tenantId: 'tenant-alpha',
        ownerId: 'owner-alice',
        approvalTicketId: request.approvalTicketId,
      }),
    ).rejects.toMatchObject({ statusCode: 409, code: 'APPROVAL_ALREADY_DECIDED' });
    expect(rig.calls).toHaveLength(1);
  });

  it('rejects unknown approval tickets and params that do not match the approved request', async () => {
    const rig = makeBridgeRig(async () => jsonResponse({ ok: true }));

    await expect(
      rig.bridge.confirmAndInvokeAction({
        tenantId: 'tenant-alpha',
        ownerId: 'owner-alice',
        approvalTicketId: 'qoa_does_not_exist',
      }),
    ).rejects.toMatchObject({ statusCode: 404, code: 'NOT_FOUND' });

    const request = await rig.bridge.invokeAction({
      tenantId: 'tenant-alpha',
      ownerId: 'owner-alice',
      appId: 'quant-zing',
      action: 'post_update',
      payload: { text: 'Launch day!' },
    });
    if (request.status !== 'approval_required') throw new Error('expected approval_required');

    await expect(
      rig.bridge.confirmAndInvokeAction({
        tenantId: 'tenant-alpha',
        ownerId: 'owner-alice',
        approvalTicketId: request.approvalTicketId,
        params: { text: 'Tampered' },
      }),
    ).rejects.toMatchObject({ statusCode: 400, code: 'INVALID_REQUEST' });
    expect(rig.calls).toHaveLength(0);
  });

  it('executes write actions directly without an approval ticket', async () => {
    const rig = makeBridgeRig(async () => jsonResponse({ issueId: 'issue-1', ok: true }));

    const issue = await rig.bridge.invokeAction({
      tenantId: 'tenant-alpha',
      ownerId: 'owner-alice',
      appId: 'quant-git',
      action: 'create_issue',
      payload: { title: 'Flaky test' },
    });
    expect(issue.status).toBe('executed');
    if (issue.status !== 'executed') throw new Error('unreachable');
    expect(issue.risk).toBe('write');
    expect(rig.calls).toHaveLength(1);
  });

  it('rejects unknown apps/actions and missing tenant scope', async () => {
    const rig = makeBridgeRig(async () => jsonResponse({}));

    await expect(
      rig.bridge.invokeAction({
        tenantId: 'tenant-alpha',
        ownerId: 'owner-alice',
        appId: 'quant-unknown',
        action: 'whatever',
      }),
    ).rejects.toMatchObject({ statusCode: 400, code: 'INVALID_REQUEST' });

    await expect(
      rig.bridge.invokeAction({
        tenantId: 'tenant-alpha',
        ownerId: 'owner-alice',
        appId: 'quant-y',
        action: 'send_mail',
      }),
    ).rejects.toMatchObject({ statusCode: 400, code: 'INVALID_REQUEST' });

    await expect(
      rig.bridge.invokeAction({
        tenantId: '',
        ownerId: 'owner-alice',
        appId: 'quant-y',
        action: 'deep_research',
      }),
    ).rejects.toMatchObject({ statusCode: 400, code: 'INVALID_REQUEST' });
  });
});

// ============================================================================
// Part 3 — Chat Channel Bridges (secret hashing + HMAC webhooks)
// ============================================================================

describe('QuantOsBridge — chat channel bridges', () => {
  const TELEGRAM_SECRET = 'telegram-webhook-secret-abc-123';
  const QUANTCHAT_SECRET = 'quantchat-webhook-secret-xyz-789';

  it('registers bridges storing only a SHA-256 hash, never leaking the raw secret', () => {
    const { bridge } = makeBridgeRig(async () => jsonResponse({}));

    const config = bridge.registerChannelBridge({
      tenantId: 'tenant-alpha',
      ownerId: 'owner-alice',
      channel: 'telegram',
      webhookSecret: TELEGRAM_SECRET,
      externalChatId: 'telegram-chat-42',
    });

    const expectedHash = createHash('sha256').update(TELEGRAM_SECRET, 'utf8').digest('hex');
    expect(config.webhookSecretHash).toBe(expectedHash);
    expect(config.webhookSecretHash).toMatch(/^[0-9a-f]{64}$/);
    expect('webhookSecret' in config).toBe(false);
    expect(JSON.stringify(config)).not.toContain(TELEGRAM_SECRET);

    const listed = bridge.listChannelBridges('tenant-alpha', 'owner-alice');
    expect(listed).toHaveLength(1);
    expect(listed[0]?.bridgeId).toBe(config.bridgeId);
    expect('webhookSecret' in (listed[0] ?? {})).toBe(false);
    expect(JSON.stringify(listed)).not.toContain(TELEGRAM_SECRET);

    // Bridges are strictly tenant/owner scoped.
    expect(bridge.listChannelBridges('tenant-beta', 'owner-alice')).toHaveLength(0);
    expect(bridge.listChannelBridges('tenant-alpha', 'owner-bob')).toHaveLength(0);

    // Re-registering the same chat rotates the secret hash but keeps the bridge id.
    const rotated = bridge.registerChannelBridge({
      tenantId: 'tenant-alpha',
      ownerId: 'owner-alice',
      channel: 'telegram',
      webhookSecret: 'rotated-secret-456',
      externalChatId: 'telegram-chat-42',
    });
    expect(rotated.bridgeId).toBe(config.bridgeId);
    expect(rotated.webhookSecretHash).not.toBe(expectedHash);
  });

  it('accepts a valid HMAC-SHA256 Telegram webhook and parses the @Phone mention', () => {
    const { bridge } = makeBridgeRig(async () => jsonResponse({}));
    bridge.registerChannelBridge({
      tenantId: 'tenant-alpha',
      ownerId: 'owner-alice',
      channel: 'telegram',
      webhookSecret: TELEGRAM_SECRET,
      externalChatId: 'telegram-chat-42',
    });

    const text = '@Phone summarize my unread mail';
    const rawBody = JSON.stringify({ update_id: 1, message: { text } });
    const signature = sign(TELEGRAM_SECRET, rawBody);

    const envelope = bridge.handleInboundChannelMessage({
      tenantId: 'tenant-alpha',
      ownerId: 'owner-alice',
      channel: 'telegram',
      externalChatId: 'telegram-chat-42',
      senderName: 'Alice',
      text,
      signature: `sha256=${signature}`,
      rawBody,
    });

    expect(envelope.accepted).toBe(true);
    expect(envelope.messageId).toMatch(/^msg_/);
    expect(envelope.channel).toBe('telegram');
    expect(envelope.normalizedPrompt).toBe('summarize my unread mail');
    expect(envelope.targetDeviceAlias).toBe('Phone');

    const inbound = bridge.listInboundMessages('tenant-alpha', 'owner-alice');
    expect(inbound).toHaveLength(1);
    expect(inbound[0]).toMatchObject({
      messageId: envelope.messageId,
      channel: 'telegram',
      externalChatId: 'telegram-chat-42',
      senderName: 'Alice',
      normalizedPrompt: 'summarize my unread mail',
      targetDeviceAlias: 'Phone',
    });
  });

  it('accepts a valid QuantChat webhook with a mid-text @Phone mention', () => {
    const { bridge } = makeBridgeRig(async () => jsonResponse({}));
    bridge.registerChannelBridge({
      tenantId: 'tenant-alpha',
      ownerId: 'owner-alice',
      channel: 'quantchat',
      webhookSecret: QUANTCHAT_SECRET,
      externalChatId: 'quantchat-room-9',
    });

    const text = 'please @Phone show CI status';
    const rawBody = JSON.stringify({ event: 'message.created', text });
    const signature = sign(QUANTCHAT_SECRET, rawBody);

    const envelope = bridge.handleInboundChannelMessage({
      tenantId: 'tenant-alpha',
      ownerId: 'owner-alice',
      channel: 'quantchat',
      externalChatId: 'quantchat-room-9',
      senderName: 'Bob',
      text,
      signature,
      rawBody,
    });

    expect(envelope.channel).toBe('quantchat');
    expect(envelope.normalizedPrompt).toBe('please show CI status');
    expect(envelope.targetDeviceAlias).toBe('Phone');
    expect(bridge.listInboundMessages('tenant-alpha', 'owner-alice')).toHaveLength(1);
  });

  it('rejects tampered signatures and bodies with 401 UNAUTHORIZED and records nothing', () => {
    const { bridge } = makeBridgeRig(async () => jsonResponse({}));
    bridge.registerChannelBridge({
      tenantId: 'tenant-alpha',
      ownerId: 'owner-alice',
      channel: 'telegram',
      webhookSecret: TELEGRAM_SECRET,
      externalChatId: 'telegram-chat-42',
    });

    const text = '@Phone check mail';
    const rawBody = JSON.stringify({ update_id: 2, message: { text } });

    const wrongSecretSignature = sign('attacker-secret', rawBody);
    const tamperedSignatureError = captureQuantError(() =>
      bridge.handleInboundChannelMessage({
        tenantId: 'tenant-alpha',
        ownerId: 'owner-alice',
        channel: 'telegram',
        externalChatId: 'telegram-chat-42',
        senderName: 'Mallory',
        text,
        signature: wrongSecretSignature,
        rawBody,
      }),
    );
    expect(tamperedSignatureError.statusCode).toBe(401);
    expect(tamperedSignatureError.code).toBe('UNAUTHORIZED');

    const validForOtherBody = sign(TELEGRAM_SECRET, JSON.stringify({ update_id: 999 }));
    const tamperedBodyError = captureQuantError(() =>
      bridge.handleInboundChannelMessage({
        tenantId: 'tenant-alpha',
        ownerId: 'owner-alice',
        channel: 'telegram',
        externalChatId: 'telegram-chat-42',
        senderName: 'Mallory',
        text,
        signature: validForOtherBody,
        rawBody,
      }),
    );
    expect(tamperedBodyError.statusCode).toBe(401);
    expect(tamperedBodyError.code).toBe('UNAUTHORIZED');

    expect(bridge.listInboundMessages('tenant-alpha', 'owner-alice')).toHaveLength(0);
  });

  it('rejects disabled bridges, unknown bridges, and cross-tenant webhook calls', () => {
    const { bridge } = makeBridgeRig(async () => jsonResponse({}));
    bridge.registerChannelBridge({
      tenantId: 'tenant-alpha',
      ownerId: 'owner-alice',
      channel: 'quantmail',
      webhookSecret: 'quantmail-secret',
      externalChatId: 'inbox-thread-1',
      enabled: false,
    });

    const text = 'summarize thread';
    const rawBody = JSON.stringify({ threadId: 'inbox-thread-1', text });
    const signature = sign('quantmail-secret', rawBody);

    const disabledError = captureQuantError(() =>
      bridge.handleInboundChannelMessage({
        tenantId: 'tenant-alpha',
        ownerId: 'owner-alice',
        channel: 'quantmail',
        externalChatId: 'inbox-thread-1',
        senderName: 'Alice',
        text,
        signature,
        rawBody,
      }),
    );
    expect(disabledError.statusCode).toBe(403);
    expect(disabledError.code).toBe('FORBIDDEN');

    const unknownError = captureQuantError(() =>
      bridge.handleInboundChannelMessage({
        tenantId: 'tenant-alpha',
        ownerId: 'owner-alice',
        channel: 'quantmail',
        externalChatId: 'not-registered',
        senderName: 'Alice',
        text,
        signature,
        rawBody,
      }),
    );
    expect(unknownError.statusCode).toBe(404);
    expect(unknownError.code).toBe('NOT_FOUND');

    // Same owner id under a different tenant must not resolve the bridge.
    const crossTenantError = captureQuantError(() =>
      bridge.handleInboundChannelMessage({
        tenantId: 'tenant-beta',
        ownerId: 'owner-alice',
        channel: 'quantmail',
        externalChatId: 'inbox-thread-1',
        senderName: 'Alice',
        text,
        signature,
        rawBody,
      }),
    );
    expect(crossTenantError.statusCode).toBe(403);
    expect(crossTenantError.code).toBe('FORBIDDEN');

    expect(bridge.listInboundMessages('tenant-alpha', 'owner-alice')).toHaveLength(0);
    expect(bridge.listInboundMessages('tenant-beta', 'owner-alice')).toHaveLength(0);
  });
});
