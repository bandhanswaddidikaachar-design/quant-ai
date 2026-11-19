import {
  createServer,
  type IncomingMessage,
  type RequestListener,
  type Server,
} from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, describe, expect, it } from 'vitest';
import {
  createQuantAiServer,
  HermesMemoryAndSkills,
  OpenClawDaemon,
  QuantAiError,
  QuantyMcpOrchestrator,
  type QuantAiServerInstance,
} from '../src/index.js';

interface EphemeralServerHandle {
  readonly server: Server;
  readonly url: string;
  close(): Promise<void>;
}

async function startEphemeralServer(handler: RequestListener): Promise<EphemeralServerHandle> {
  const server = createServer(handler);
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      server.off('error', reject);
      resolve();
    });
  });
  const addr = server.address() as AddressInfo;
  return {
    server,
    url: `http://127.0.0.1:${addr.port}`,
    close: () =>
      new Promise<void>((resolve, reject) => {
        server.close((err) => (err ? reject(err) : resolve()));
      }),
  };
}

async function readBodyJson(req: import('node:http').IncomingMessage): Promise<Record<string, unknown>> {
  const chunks: Buffer[] = [];
  for await (const chunk of req) {
    chunks.push(typeof chunk === 'string' ? Buffer.from(chunk, 'utf8') : chunk);
  }
  const raw = Buffer.concat(chunks).toString('utf8').trim();
  return raw.length > 0 ? (JSON.parse(raw) as Record<string, unknown>) : {};
}

describe('QuantAI — Hermes Memory & Self-Growing Skill Curator', () => {
  it('enforces strict cross-tenant memory isolation, hybrid TF-IDF + recency recall, supersede tracking, and explicit forget', () => {
    let clockMs = Date.parse('2026-05-01T08:00:00.000Z');
    const brain = new HermesMemoryAndSkills({
      now: () => new Date(clockMs),
      recencyHalfLifeHours: 48,
    });

    // Store overlapping-topic sensitive memories for Alice and Bob
    const aliceSecret = brain.remember({
      ownerId: 'owner-alice',
      content: 'Alice prefers quiet morning calendar blocks before 11am IST for deep architecture work.',
      category: 'preference',
      tags: ['calendar', 'focus'],
      topicKey: 'morning_schedule',
      importance: 0.9,
    });

    const bobSecret = brain.remember({
      ownerId: 'owner-bob',
      content: 'Bob payroll bank routing secret code is 994411 and morning calendar blocks are open.',
      category: 'fact',
      tags: ['calendar', 'payroll'],
      importance: 1.0,
    });

    // Strict tenant isolation: Alice NEVER sees Bob's data, Bob NEVER sees Alice's data
    const aliceRecall = brain.recall({
      ownerId: 'owner-alice',
      query: 'payroll bank secret calendar morning',
    });
    expect(aliceRecall.length).toBe(1);
    expect(aliceRecall[0]?.memory.id).toBe(aliceSecret.id);
    expect(aliceRecall.some((r) => r.memory.ownerId === 'owner-bob')).toBe(false);

    const bobRecall = brain.recall({
      ownerId: 'owner-bob',
      query: 'architecture work calendar morning',
    });
    expect(bobRecall.length).toBe(1);
    expect(bobRecall[0]?.memory.id).toBe(bobSecret.id);
    expect(bobRecall.some((r) => r.memory.ownerId === 'owner-alice')).toBe(false);

    // Hybrid TF-IDF + recency ranking:
    // Older relevant memory vs newer equally relevant memory -> newer ranks higher!
    const oldDeploymentNote = brain.remember({
      ownerId: 'owner-alice',
      content: 'OCI ARM64 production cluster deployment uses Caddy reverse proxy.',
      category: 'project',
      tags: ['infra'],
      importance: 0.6,
    });

    // Advance clock by 5 days
    clockMs += 5 * 24 * 60 * 60 * 1000;

    const recentDeploymentNote = brain.remember({
      ownerId: 'owner-alice',
      content: 'OCI ARM64 production cluster deployment uses Caddy reverse proxy with Coraza WAF.',
      category: 'project',
      tags: ['infra'],
      importance: 0.6,
    });

    const deployRecall = brain.recall({
      ownerId: 'owner-alice',
      query: 'OCI ARM64 production cluster deployment Caddy',
    });
    expect(deployRecall.length).toBe(2);
    expect(deployRecall[0]?.memory.id).toBe(recentDeploymentNote.id);
    expect(deployRecall[1]?.memory.id).toBe(oldDeploymentNote.id);
    expect(deployRecall[0]!.breakdown.recency).toBeGreaterThan(deployRecall[1]!.breakdown.recency);

    // Contradiction / supersede tracking via canonical topicKey
    clockMs += 60 * 60 * 1000;
    const updatedSchedule = brain.remember({
      ownerId: 'owner-alice',
      content: 'Alice shifted deep work focus blocks to afternoons after 2pm IST.',
      category: 'preference',
      tags: ['calendar', 'focus'],
      topicKey: 'morning_schedule',
      importance: 0.9,
    });

    expect(updatedSchedule.supersedesId).toBe(aliceSecret.id);
    const oldAfterSupersede = brain.getMemory('owner-alice', aliceSecret.id);
    expect(oldAfterSupersede?.status).toBe('superseded');
    expect(oldAfterSupersede?.supersededById).toBe(updatedSchedule.id);

    // Default recall excludes superseded memory, returning only the active truth
    const activeScheduleRecall = brain.recall({
      ownerId: 'owner-alice',
      query: 'focus blocks IST calendar',
    });
    expect(activeScheduleRecall.length).toBe(1);
    expect(activeScheduleRecall[0]?.memory.id).toBe(updatedSchedule.id);

    // Full supersede chain is preserved for audit/inspection
    const chain = brain.getSupersedeChain('owner-alice', updatedSchedule.id);
    expect(chain.map((m) => m.id)).toEqual([aliceSecret.id, updatedSchedule.id]);

    // Cross-tenant supersede attempt MUST fail closed (404)
    expect(() =>
      brain.remember({
        ownerId: 'owner-bob',
        content: 'Trying to overwrite Alice memory',
        supersedesId: updatedSchedule.id,
      }),
    ).toThrow(QuantAiError);

    // Explicit Forget: Bob cannot forget Alice's memory!
    expect(brain.forget('owner-bob', updatedSchedule.id)).toBe(false);
    expect(brain.getMemory('owner-alice', updatedSchedule.id)).toBeDefined();

    // Alice forgets her own memory -> permanently removed
    expect(brain.forget('owner-alice', updatedSchedule.id)).toBe(true);
    expect(brain.getMemory('owner-alice', updatedSchedule.id)).toBeUndefined();
    const afterForgetRecall = brain.recall({
      ownerId: 'owner-alice',
      query: 'afternoons after 2pm IST focus blocks',
    });
    expect(afterForgetRecall.length).toBe(0);
  });

  it('curates self-growing Hermes skills with Markdown specs and automatically ranks higher-success skills first', () => {
    const brain = new HermesMemoryAndSkills();

    const basicTriage = brain.learnSkill({
      ownerId: 'owner-alice',
      name: 'Inbox Basic Triage',
      description: 'Scan unread messages and label newsletters.',
      triggers: ['triage inbox', 'sort unread emails'],
      steps: ['Fetch unread messages', 'Apply newsletter label'],
      toolNames: ['quant_mail_list_inbox'],
      successCount: 1,
    });

    const vipTriage = brain.learnSkill({
      ownerId: 'owner-alice',
      name: 'Inbox VIP Escalation Triage',
      description: 'Scan unread messages, highlight VIP threads, and draft concise replies.',
      triggers: ['triage inbox', 'sort unread emails'],
      steps: ['Fetch unread messages', 'Rank VIP senders', 'Draft replies'],
      toolNames: ['quant_mail_list_inbox', 'quant_mail_create_draft'],
      successCount: 1,
    });

    // Auto-generated structured Markdown spec
    expect(vipTriage.markdownSpec).toContain('# Inbox VIP Escalation Triage');
    expect(vipTriage.markdownSpec).toContain('## Triggers');
    expect(vipTriage.markdownSpec).toContain('`quant_mail_list_inbox`');

    // Reinforce VIP triage through repeated successful executions & skill evolution
    brain.recordSkillOutcome('owner-alice', vipTriage.id, true);
    brain.recordSkillOutcome('owner-alice', vipTriage.id, true);
    const evolvedVip = brain.learnSkill({
      ownerId: 'owner-alice',
      name: 'Inbox VIP Escalation Triage',
      triggers: ['morning inbox check'],
      steps: ['Queue non-urgent items for digest'],
      toolNames: ['quant_mail_list_inbox'],
    });
    expect(evolvedVip.version).toBe(2);
    expect(evolvedVip.successCount).toBe(4);
    expect(evolvedVip.triggers).toContain('morning inbox check');

    // Match skills: higher-success skill MUST rank #1 above basicTriage!
    const matches = brain.matchSkills({
      ownerId: 'owner-alice',
      query: 'triage inbox and sort unread emails',
    });
    expect(matches.length).toBe(2);
    expect(matches[0]?.skill.id).toBe(vipTriage.id);
    expect(matches[1]?.skill.id).toBe(basicTriage.id);
    expect(matches[0]!.score).toBeGreaterThan(matches[1]!.score);

    // Tenant isolation for skills: Bob sees zero of Alice's skills
    expect(brain.matchSkills({ ownerId: 'owner-bob', query: 'triage inbox' })).toEqual([]);
  });
});

describe('QuantAI — OpenClaw Daemon, Anti-Fatigue Router & Controlled Subagents', () => {
  it('enforces Anti-Fatigue Notification routing: 20 routine = 0 pushes, 5 digest = 1 consolidated digest, 1 approval = 1 urgent push', () => {
    const pushedCallbacks: string[] = [];
    const daemon = new OpenClawDaemon({
      onPushAlert: (alert) => pushedCallbacks.push(alert.kind),
    });

    // 1. Emit 20 ROUTINE events -> ZERO push alerts!
    for (let i = 1; i <= 20; i += 1) {
      const res = daemon.emitEvent({
        ownerId: 'owner-alice',
        tier: 'ROUTINE',
        source: 'heartbeat:inbox_triage',
        title: `Archived newsletter #${i}`,
        summary: `Silently filed routine notification #${i}.`,
      });
      expect(res.pushed).toBe(false);
    }

    let snapshot = daemon.getNotifications('owner-alice');
    expect(snapshot.activityLog.length).toBe(20);
    expect(snapshot.pushAlerts.length).toBe(0);
    expect(snapshot.stats.routineCount).toBe(20);
    expect(snapshot.stats.totalPushAlerts).toBe(0);

    // 2. Emit 5 DIGEST events -> STILL 0 immediate pushes, buffered into pendingDigest!
    for (let i = 1; i <= 5; i += 1) {
      const res = daemon.emitEvent({
        ownerId: 'owner-alice',
        tier: 'DIGEST',
        source: 'heartbeat:missed_call_summary',
        title: `Missed call summary #${i}`,
        summary: `Screened caller #${i} and captured voicemail transcript.`,
      });
      expect(res.pushed).toBe(false);
    }

    snapshot = daemon.getNotifications('owner-alice');
    expect(snapshot.pendingDigest.length).toBe(5);
    expect(snapshot.pushAlerts.length).toBe(0);

    // Flush digest -> EXACTLY 1 consolidated digest notification bundling all 5 items!
    const digest = daemon.flushDigest('owner-alice', { label: 'Morning Digest' });
    expect(digest).not.toBeNull();
    expect(digest!.kind).toBe('DIGEST_BUNDLE');
    expect(digest!.itemCount).toBe(5);
    expect(digest!.items.length).toBe(5);

    // Second flush when queue is empty produces NULL (no empty spam digest!)
    expect(daemon.flushDigest('owner-alice')).toBeNull();

    snapshot = daemon.getNotifications('owner-alice');
    expect(snapshot.pendingDigest.length).toBe(0);
    expect(snapshot.pushAlerts.length).toBe(1);
    expect(snapshot.stats.digestFlushedCount).toBe(1);

    // 3. Emit 1 URGENT_APPROVAL event -> IMMEDIATE urgent push alert!
    const urgentRes = daemon.emitEvent({
      ownerId: 'owner-alice',
      tier: 'URGENT_APPROVAL',
      source: 'mcp:quant-mail',
      title: 'Approval Required: quant_mail_purge_folder',
      summary: 'Confirm permanent deletion of 142 spam messages.',
      approvalId: 'appr_demo_1',
    });
    expect(urgentRes.pushed).toBe(true);
    expect(urgentRes.pushNotification?.kind).toBe('URGENT_APPROVAL');
    expect(urgentRes.pushNotification?.priority).toBe('urgent');

    snapshot = daemon.getNotifications('owner-alice');
    expect(snapshot.activityLog.length).toBe(26); // 20 routine + 5 digest + 1 urgent
    expect(snapshot.stats.urgentPushCount).toBe(1);
    expect(snapshot.stats.totalPushAlerts).toBe(2); // 1 consolidated digest + 1 urgent push
    expect(pushedCallbacks).toEqual(['DIGEST_BUNDLE', 'URGENT_APPROVAL']);
  });

  it('executes recurring HEARTBEAT jobs on schedule and routes results cleanly', async () => {
    let clockMs = Date.parse('2026-05-01T09:00:00.000Z');
    const daemon = new OpenClawDaemon({ now: () => new Date(clockMs) });

    const hbInbox = daemon.registerHeartbeat(
      {
        ownerId: 'owner-alice',
        name: 'Inbox Triage',
        kind: 'inbox_triage',
        intervalMs: 60_000,
        notificationTier: 'ROUTINE',
      },
      async () => ({ summary: 'Triaged 8 unread emails silently.' }),
    );

    const hbCi = daemon.registerHeartbeat(
      {
        ownerId: 'owner-alice',
        name: 'CI Failure Watch',
        kind: 'ci_failure_watch',
        intervalMs: 120_000,
        notificationTier: 'DIGEST',
      },
      async () => ({ summary: '1 flaky CI job detected on quant-mail PR #42.' }),
    );

    // Immediately at T+0 neither job is due
    const tick0 = await daemon.tick();
    expect(tick0.executedCount).toBe(0);

    // Advance T+60s -> only Inbox Triage is due
    clockMs += 60_000;
    const tick1 = await daemon.tick();
    expect(tick1.executedCount).toBe(1);
    expect(tick1.results[0]?.heartbeatId).toBe(hbInbox.id);
    expect(tick1.results[0]?.pushed).toBe(false);

    // Advance another T+60s (T+120s total) -> BOTH jobs are due!
    clockMs += 60_000;
    const tick2 = await daemon.tick();
    expect(tick2.executedCount).toBe(2);
    expect(daemon.getHeartbeat(hbInbox.id)?.runCount).toBe(2);
    expect(daemon.getHeartbeat(hbCi.id)?.runCount).toBe(1);

    const notif = daemon.getNotifications('owner-alice');
    expect(notif.stats.routineCount).toBe(2);
    expect(notif.pendingDigest.length).toBe(1);
    expect(notif.pushAlerts.length).toBe(0);
  });

  it('enforces maxDepth = 2 and strict non-escalating child tool allowlists on subagent spawning', () => {
    const daemon = new OpenClawDaemon({ maxSubagentDepth: 2 });

    // Depth 1 child from root (depth 0) with subset of root tools
    const child = daemon.spawnSubagent({
      ownerId: 'owner-alice',
      name: 'Inbox Researcher',
      task: 'Summarize unread investor threads',
      parentAllowedTools: ['quant_mail_list_inbox', 'quant_mail_create_draft', 'quant_calendar_list'],
      allowedTools: ['quant_mail_list_inbox', 'quant_calendar_list'],
    });
    expect(child.depth).toBe(1);
    expect(child.allowedTools).toEqual(['quant_mail_list_inbox', 'quant_calendar_list']);

    // Depth 2 grandchild with strict subset of child's tools -> ALLOWED
    const grandchild = daemon.spawnSubagent({
      ownerId: 'owner-alice',
      name: 'Calendar Checker',
      task: 'Inspect afternoon slot conflicts',
      parentId: child.subagentId,
      allowedTools: ['quant_calendar_list'],
    });
    expect(grandchild.depth).toBe(2);

    // Depth 3 great-grandchild -> FAIL CLOSED (SUBAGENT_DEPTH_EXCEEDED, 403)
    let depthError: unknown;
    try {
      daemon.spawnSubagent({
        ownerId: 'owner-alice',
        name: 'Too Deep Subagent',
        task: 'Should be blocked',
        parentId: grandchild.subagentId,
        allowedTools: ['quant_calendar_list'],
      });
    } catch (err) {
      depthError = err;
    }
    expect(depthError).toBeInstanceOf(QuantAiError);
    expect((depthError as QuantAiError).code).toBe('SUBAGENT_DEPTH_EXCEEDED');
    expect((depthError as QuantAiError).statusCode).toBe(403);

    // Privilege escalation: child does NOT hold `quant_mail_purge_folder` or `quant_mail_create_draft`
    let escalationError: unknown;
    try {
      daemon.spawnSubagent({
        ownerId: 'owner-alice',
        name: 'Escalating Subagent',
        task: 'Attempt to escalate tool permissions',
        parentId: child.subagentId,
        allowedTools: ['quant_mail_list_inbox', 'quant_mail_purge_folder'],
      });
    } catch (err) {
      escalationError = err;
    }
    expect(escalationError).toBeInstanceOf(QuantAiError);
    expect((escalationError as QuantAiError).code).toBe('SUBAGENT_PRIVILEGE_ESCALATION');
    expect((escalationError as QuantAiError).statusCode).toBe(403);

    // Cross-tenant parent reference MUST fail closed (403)
    expect(() =>
      daemon.spawnSubagent({
        ownerId: 'owner-bob',
        name: 'Cross-Tenant Hijack',
        task: 'Should fail',
        parentId: child.subagentId,
        allowedTools: ['quant_calendar_list'],
      }),
    ).toThrow(QuantAiError);
  });
});

describe('QuantAI — Live HTTP MCP Discovery, Fail-Closed Consent Gate & Server API', () => {
  const cleanups: Array<() => Promise<void>> = [];

  afterEach(async () => {
    while (cleanups.length > 0) {
      const fn = cleanups.pop();
      if (fn) await fn();
    }
  });

  it('performs live HTTP MCP discovery, runs safe tools, blocks destructive tools behind signed ApprovalCards, rejects cross-owner 403, and executes remotely with approvalGrantId upon owner approval', async () => {
    // 1. Spin up a REAL ephemeral local QuantMail MCP service
    const remoteInvocations: Array<{
      toolName: string;
      ownerId: string | undefined;
      approvalGrantId: string | undefined;
      headerGrantId: string | undefined;
      arguments: Record<string, unknown>;
    }> = [];

    const mockMailMcp = await startEphemeralServer(async (req, res) => {
      const url = new URL(req.url ?? '/', 'http://127.0.0.1');
      if (req.method === 'GET' && url.pathname === '/mcp') {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(
          JSON.stringify({
            service: 'quant-mail',
            protocolVersion: '2025-03-26',
            tools: [
              {
                name: 'quant_mail_list_inbox',
                description: 'List latest inbox messages.',
                category: 'read',
                approvalRequired: false,
                inputSchema: { type: 'object', properties: { limit: { type: 'integer' } } },
              },
              {
                name: 'quant_mail_create_draft',
                description: 'Save a reply draft in Drafts folder.',
                category: 'write',
                approvalRequired: false,
                inputSchema: { type: 'object', properties: { subject: { type: 'string' } } },
              },
              {
                name: 'quant_mail_purge_folder',
                description: 'Permanently delete every email inside a folder.',
                category: 'destructive',
                approvalRequired: true,
                inputSchema: {
                  type: 'object',
                  required: ['folder'],
                  properties: { folder: { type: 'string' } },
                },
              },
            ],
          }),
        );
        return;
      }

      if (req.method === 'POST' && url.pathname === '/mcp/invoke') {
        const body = await readBodyJson(req);
        const toolName = String(body.toolName ?? body.name ?? '');
        const ownerId =
          typeof body.ownerId === 'string'
            ? body.ownerId
            : (req.headers['x-quant-owner-id'] as string | undefined);
        const approvalGrantId =
          typeof body.approvalGrantId === 'string' ? body.approvalGrantId : undefined;
        const headerGrantId = req.headers['x-quant-approval-grant-id'] as string | undefined;
        const args = (body.arguments ?? {}) as Record<string, unknown>;

        remoteInvocations.push({
          toolName,
          ownerId,
          approvalGrantId,
          headerGrantId,
          arguments: args,
        });

        if (toolName === 'quant_mail_list_inbox') {
          res.writeHead(200, { 'content-type': 'application/json' });
          res.end(JSON.stringify({ messages: [{ id: 'msg-1', subject: 'Welcome to QuantOS v3' }] }));
          return;
        }

        if (toolName === 'quant_mail_purge_folder') {
          if (!approvalGrantId) {
            res.writeHead(403, { 'content-type': 'application/json' });
            res.end(JSON.stringify({ error: 'Missing approvalGrantId' }));
            return;
          }
          res.writeHead(200, { 'content-type': 'application/json' });
          res.end(
            JSON.stringify({
              purged: true,
              folder: args.folder,
              deletedCount: 42,
              receivedGrantId: approvalGrantId,
            }),
          );
          return;
        }

        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ ok: true, toolName }));
        return;
      }

      res.writeHead(404);
      res.end();
    });
    cleanups.push(() => mockMailMcp.close());

    // 2. Spin up a second ephemeral MCP service using `core-sdk` shape (`riskLevel` + `requiresApprovalCard`)
    const mockDriveMcp = await startEphemeralServer((req, res) => {
      if (req.method === 'GET' && req.url === '/mcp') {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(
          JSON.stringify({
            service: 'quant-drive',
            tools: [
              {
                name: 'quant_drive_share_public_link',
                description: 'Create an external public share link for a private vault file.',
                riskLevel: 'write',
                requiresApprovalCard: true,
                inputSchema: { type: 'object', properties: { fileId: { type: 'string' } } },
              },
            ],
          }),
        );
        return;
      }
      res.writeHead(404);
      res.end();
    });
    cleanups.push(() => mockDriveMcp.close());

    // 3. Spin up the REAL QuantAI HTTP Server on ephemeral port 0
    const aiServer: QuantAiServerInstance = createQuantAiServer({
      signingSecret: 'test-hmac-secret-quant-ai-v3',
    });
    const { url: aiUrl } = await aiServer.listen(0, '127.0.0.1');
    cleanups.push(() => aiServer.close());

    // Health & self /mcp check
    const healthRes = await fetch(`${aiUrl}/health`);
    expect(healthRes.status).toBe(200);
    const healthJson = (await healthRes.json()) as { status: string; service: string };
    expect(healthJson.status).toBe('ok');
    expect(healthJson.service).toBe('quant-ai');

    const selfMcpRes = await fetch(`${aiUrl}/mcp`);
    expect(selfMcpRes.status).toBe(200);
    const selfMcpJson = (await selfMcpRes.json()) as { service: string; tools: unknown[] };
    expect(selfMcpJson.service).toBe('quant-ai');
    expect(selfMcpJson.tools.length).toBeGreaterThanOrEqual(5);

    // Register BOTH live MCP services via POST /v1/mcp/servers
    const regMailRes = await fetch(`${aiUrl}/v1/mcp/servers`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ serverId: 'quant-mail', baseUrl: mockMailMcp.url }),
    });
    expect(regMailRes.status).toBe(201);
    const regMailBody = (await regMailRes.json()) as { tools: Array<{ name: string }> };
    expect(regMailBody.tools.map((t) => t.name)).toEqual([
      'quant_mail_list_inbox',
      'quant_mail_create_draft',
      'quant_mail_purge_folder',
    ]);

    const regDriveRes = await fetch(`${aiUrl}/v1/mcp/servers`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ serverId: 'quant-drive', baseUrl: mockDriveMcp.url }),
    });
    expect(regDriveRes.status).toBe(201);

    // Verify aggregated GET /v1/mcp/tools catalog across both services
    const catalogRes = await fetch(`${aiUrl}/v1/mcp/tools`);
    expect(catalogRes.status).toBe(200);
    const catalogJson = (await catalogRes.json()) as {
      count: number;
      tools: Array<{ name: string; category: string; approvalRequired: boolean }>;
    };
    expect(catalogJson.count).toBe(4);
    const shareTool = catalogJson.tools.find((t) => t.name === 'quant_drive_share_public_link');
    expect(shareTool?.category).toBe('write');
    expect(shareTool?.approvalRequired).toBe(true);

    // Execute safe `read` tool directly -> HTTP 200, live remote execution
    const readExecRes = await fetch(`${aiUrl}/v1/agent/execute-tool`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-quant-owner-id': 'owner-alice',
      },
      body: JSON.stringify({
        toolName: 'quant_mail_list_inbox',
        arguments: { limit: 10 },
      }),
    });
    expect(readExecRes.status).toBe(200);
    const readExecJson = (await readExecRes.json()) as {
      status: string;
      result: { messages: Array<{ subject: string }> };
    };
    expect(readExecJson.status).toBe('EXECUTED');
    expect(readExecJson.result.messages[0]?.subject).toBe('Welcome to QuantOS v3');
    expect(remoteInvocations.length).toBe(1);

    // Execute `destructive` tool -> MUST NOT call remote server, MUST return 202 + signed ApprovalCard!
    const destructiveExecRes = await fetch(`${aiUrl}/v1/agent/execute-tool`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        ownerId: 'owner-alice',
        toolName: 'quant_mail_purge_folder',
        arguments: { folder: 'Spam' },
        reason: 'User asked to clean out spam folder',
      }),
    });
    expect(destructiveExecRes.status).toBe(202);
    const pendingJson = (await destructiveExecRes.json()) as {
      status: string;
      approvalCard: {
        approvalId: string;
        ownerId: string;
        status: string;
        signature: string;
        expiresAt: string;
        toolName: string;
      };
    };
    expect(pendingJson.status).toBe('PENDING_APPROVAL');
    expect(pendingJson.approvalCard.status).toBe('PENDING_APPROVAL');
    expect(pendingJson.approvalCard.ownerId).toBe('owner-alice');
    expect(pendingJson.approvalCard.signature).toMatch(/^[a-f0-9]{64}$/);
    expect(aiServer.orchestrator.verifyApprovalSignature(pendingJson.approvalCard as never)).toBe(true);

    // Remote server MUST still have ZERO destructive calls!
    expect(remoteInvocations.filter((i) => i.toolName === 'quant_mail_purge_folder').length).toBe(0);

    // Urgent push alert fired immediately for owner-alice
    const notifRes = await fetch(`${aiUrl}/v1/notifications/owner-alice`);
    expect(notifRes.status).toBe(200);
    const notifJson = (await notifRes.json()) as {
      pushAlerts: Array<{ kind: string; approvalId?: string }>;
      stats: { urgentPushCount: number };
    };
    expect(notifJson.stats.urgentPushCount).toBe(1);
    expect(notifJson.pushAlerts[0]?.kind).toBe('URGENT_APPROVAL');
    expect(notifJson.pushAlerts[0]?.approvalId).toBe(pendingJson.approvalCard.approvalId);

    // Cross-owner attack: owner-bob tries to approve owner-alice's ApprovalCard -> 403 FORBIDDEN!
    const bobApproveRes = await fetch(
      `${aiUrl}/v1/approvals/${pendingJson.approvalCard.approvalId}/approve`,
      {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ ownerId: 'owner-bob' }),
      },
    );
    expect(bobApproveRes.status).toBe(403);
    expect(remoteInvocations.filter((i) => i.toolName === 'quant_mail_purge_folder').length).toBe(0);

    // Cross-owner attack: owner-bob tries to reject owner-alice's ApprovalCard -> 403 FORBIDDEN!
    const bobRejectRes = await fetch(
      `${aiUrl}/v1/approvals/${pendingJson.approvalCard.approvalId}/reject`,
      {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ ownerId: 'owner-bob', reason: 'hijack' }),
      },
    );
    expect(bobRejectRes.status).toBe(403);

    // Legitimate owner approval: owner-alice approves -> executes remote POST /mcp/invoke with approvalGrantId!
    const aliceApproveRes = await fetch(
      `${aiUrl}/v1/approvals/${pendingJson.approvalCard.approvalId}/approve`,
      {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ ownerId: 'owner-alice' }),
      },
    );
    expect(aliceApproveRes.status).toBe(200);
    const approveJson = (await aliceApproveRes.json()) as {
      status: string;
      approvalGrantId: string;
      approvalCard: { status: string; decidedBy: string; approvalGrantId: string };
      result: { purged: boolean; deletedCount: number; receivedGrantId: string };
    };
    expect(approveJson.status).toBe('EXECUTED');
    expect(approveJson.approvalGrantId).toMatch(/^grant_/);
    expect(approveJson.approvalCard.status).toBe('APPROVED');
    expect(approveJson.approvalCard.decidedBy).toBe('owner-alice');
    expect(approveJson.result.purged).toBe(true);
    expect(approveJson.result.deletedCount).toBe(42);
    expect(approveJson.result.receivedGrantId).toBe(approveJson.approvalGrantId);

    const purgeCalls = remoteInvocations.filter((i) => i.toolName === 'quant_mail_purge_folder');
    expect(purgeCalls.length).toBe(1);
    expect(purgeCalls[0]?.approvalGrantId).toBe(approveJson.approvalGrantId);
    expect(purgeCalls[0]?.headerGrantId).toBe(approveJson.approvalGrantId);
    expect(purgeCalls[0]?.ownerId).toBe('owner-alice');

    // Replay protection: approving the same card a second time fails with 409 CONFLICT!
    const replayRes = await fetch(
      `${aiUrl}/v1/approvals/${pendingJson.approvalCard.approvalId}/approve`,
      {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ ownerId: 'owner-alice' }),
      },
    );
    expect(replayRes.status).toBe(409);
    expect(remoteInvocations.filter((i) => i.toolName === 'quant_mail_purge_folder').length).toBe(1);

    // Rejection flow: create another destructive approval card, reject it, confirm 0 remote invocations
    const secondDestructive = await fetch(`${aiUrl}/v1/agent/execute-tool`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        ownerId: 'owner-alice',
        toolName: 'quant_mail_purge_folder',
        arguments: { folder: 'Archive' },
      }),
    });
    expect(secondDestructive.status).toBe(202);
    const secondPending = (await secondDestructive.json()) as {
      approvalCard: { approvalId: string };
    };

    const rejectRes = await fetch(
      `${aiUrl}/v1/approvals/${secondPending.approvalCard.approvalId}/reject`,
      {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ ownerId: 'owner-alice', reason: 'Keep Archive intact' }),
      },
    );
    expect(rejectRes.status).toBe(200);
    const rejectJson = (await rejectRes.json()) as {
      status: string;
      approvalCard: { status: string; rejectionReason: string };
    };
    expect(rejectJson.status).toBe('REJECTED');
    expect(rejectJson.approvalCard.rejectionReason).toBe('Keep Archive intact');
    expect(remoteInvocations.filter((i) => i.toolName === 'quant_mail_purge_folder').length).toBe(1);
  });

  it('rejects expired ApprovalCards (410) and enforces subagent tool allowlists during MCP execution', async () => {
    let clockMs = Date.parse('2026-05-01T10:00:00.000Z');
    const mockMcp = await startEphemeralServer((req, res) => {
      if (req.method === 'GET' && req.url === '/mcp') {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(
          JSON.stringify({
            service: 'quant-pay',
            tools: [
              {
                name: 'quant_pay_get_wallet',
                description: 'Read wallet balance.',
                category: 'read',
                approvalRequired: false,
              },
              {
                name: 'quant_pay_transfer',
                description: 'Transfer credits.',
                category: 'destructive',
                approvalRequired: true,
              },
            ],
          }),
        );
        return;
      }
      if (req.method === 'POST' && req.url === '/mcp/invoke') {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ balance: 1500 }));
        return;
      }
      res.writeHead(404);
      res.end();
    });
    cleanups.push(() => mockMcp.close());

    const daemon = new OpenClawDaemon({ now: () => new Date(clockMs) });
    const orchestrator = new QuantyMcpOrchestrator({
      daemon,
      now: () => new Date(clockMs),
      approvalTtlMs: 30_000,
    });
    await orchestrator.registerServer({ serverId: 'quant-pay', baseUrl: mockMcp.url });

    // Subagent only allowed to call read wallet, NOT transfer
    const readerAgent = daemon.spawnSubagent({
      ownerId: 'owner-alice',
      name: 'Wallet Reader',
      task: 'Check balance',
      allowedTools: ['quant_pay_get_wallet'],
    });

    const allowedRead = await orchestrator.executeTool({
      ownerId: 'owner-alice',
      toolName: 'quant_pay_get_wallet',
      subagentId: readerAgent.subagentId,
    });
    expect(allowedRead.status).toBe('EXECUTED');

    await expect(
      orchestrator.executeTool({
        ownerId: 'owner-alice',
        toolName: 'quant_pay_transfer',
        subagentId: readerAgent.subagentId,
      }),
    ).rejects.toMatchObject({
      code: 'SUBAGENT_PRIVILEGE_ESCALATION',
      statusCode: 403,
    });

    // Expiry check on ApprovalCard
    const pending = await orchestrator.executeTool({
      ownerId: 'owner-alice',
      toolName: 'quant_pay_transfer',
      arguments: { amount: 500 },
    });
    expect(pending.status).toBe('PENDING_APPROVAL');
    if (pending.status !== 'PENDING_APPROVAL') throw new Error('expected pending');

    // Advance clock past 30s TTL
    clockMs += 35_000;
    await expect(
      orchestrator.approve(pending.approvalCard.approvalId, 'owner-alice'),
    ).rejects.toMatchObject({
      code: 'APPROVAL_EXPIRED',
      statusCode: 410,
    });
  });

  it('connects to live QuantRouter over HTTP with x-quant-owner-id and serves all memory, skills, heartbeat, and notification HTTP routes', async () => {
    // Ephemeral QuantRouter server verifying x-quant-owner-id + BYO/Credits routing headers
    let capturedOwnerHeader: string | undefined;
    let capturedMessages: Array<{ role: string; content: string }> = [];

    const mockRouter = await startEphemeralServer(async (req, res) => {
      if (req.method === 'POST' && req.url === '/v1/chat/completions') {
        capturedOwnerHeader = req.headers['x-quant-owner-id'] as string | undefined;
        const body = await readBodyJson(req);
        capturedMessages = (body.messages ?? []) as Array<{ role: string; content: string }>;
        res.writeHead(200, {
          'content-type': 'application/json',
          'x-quant-provider': 'gemini',
          'x-quant-account-id': 'byo-alice-gemini-1',
          'x-quant-billing-mode': 'byo',
          'x-quant-failover-attempts': '0',
        });
        res.end(
          JSON.stringify({
            id: 'chatcmpl-test-1',
            model: body.model,
            choices: [
              {
                index: 0,
                message: {
                  role: 'assistant',
                  content: 'Grounded response using Alice BYO Gemini subscription.',
                },
                finish_reason: 'stop',
              },
            ],
          }),
        );
        return;
      }
      res.writeHead(404);
      res.end();
    });
    cleanups.push(() => mockRouter.close());

    const aiServer = createQuantAiServer({ routerUrl: mockRouter.url });
    const { url } = await aiServer.listen(0, '127.0.0.1');
    cleanups.push(() => aiServer.close());

    // 1. Memory HTTP endpoints: POST /v1/memory -> GET /v1/memory/recall -> DELETE /v1/memory/:id
    const memCreate = await fetch(`${url}/v1/memory`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        ownerId: 'owner-alice',
        content: 'Alice deploys QuantOS on Oracle Cloud ARM64 Ampere nodes.',
        category: 'project',
        tags: ['oci', 'arm64'],
      }),
    });
    expect(memCreate.status).toBe(201);
    const { memory } = (await memCreate.json()) as { memory: { id: string } };

    const memRecall = await fetch(
      `${url}/v1/memory/recall?ownerId=owner-alice&q=${encodeURIComponent('Oracle Cloud ARM64')}`,
    );
    expect(memRecall.status).toBe(200);
    const recallBody = (await memRecall.json()) as { count: number; results: Array<{ memory: { id: string } }> };
    expect(recallBody.count).toBe(1);
    expect(recallBody.results[0]?.memory.id).toBe(memory.id);

    // 2. Skills HTTP endpoints: POST /v1/skills -> GET /v1/skills
    const skillCreate = await fetch(`${url}/v1/skills`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        ownerId: 'owner-alice',
        name: 'OCI Deploy Checklist',
        triggers: ['deploy oracle cloud', 'arm64 rollout'],
        steps: ['Run license firewall', 'Build containers for arm64'],
        toolNames: ['quant_cloud_deploy'],
      }),
    });
    expect(skillCreate.status).toBe(201);

    const skillMatchRes = await fetch(
      `${url}/v1/skills?ownerId=owner-alice&q=${encodeURIComponent('deploy oracle cloud')}`,
    );
    expect(skillMatchRes.status).toBe(200);
    const skillMatchJson = (await skillMatchRes.json()) as { count: number; skills: Array<{ name: string }> };
    expect(skillMatchJson.count).toBe(1);
    expect(skillMatchJson.skills[0]?.name).toBe('OCI Deploy Checklist');

    // 3. QuantRouter Client Bridge via POST /v1/agent/reason (with memory + skill context injection)
    const reasonRes = await fetch(`${url}/v1/agent/reason`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-quant-owner-id': 'owner-alice' },
      body: JSON.stringify({
        model: 'quant/auto-fast',
        includeMemoryContext: true,
        includeSkillContext: true,
        messages: [{ role: 'user', content: 'How should I deploy oracle cloud ARM64?' }],
      }),
    });
    expect(reasonRes.status).toBe(200);
    const reasonJson = (await reasonRes.json()) as {
      content: string;
      routing: { provider: string; billingMode: string; accountId: string };
    };
    expect(capturedOwnerHeader).toBe('owner-alice');
    expect(capturedMessages[0]?.role).toBe('system');
    expect(capturedMessages[0]?.content).toContain('Oracle Cloud ARM64');
    expect(capturedMessages[0]?.content).toContain('OCI Deploy Checklist');
    expect(reasonJson.routing.provider).toBe('gemini');
    expect(reasonJson.routing.billingMode).toBe('byo');
    expect(reasonJson.routing.accountId).toBe('byo-alice-gemini-1');

    // 4. DELETE /v1/memory/:id (cross-owner blocked 404, owner succeeds 200)
    const bobDelete = await fetch(`${url}/v1/memory/${memory.id}?ownerId=owner-bob`, {
      method: 'DELETE',
    });
    expect(bobDelete.status).toBe(404);

    const aliceDelete = await fetch(`${url}/v1/memory/${memory.id}`, {
      method: 'DELETE',
      headers: { 'x-quant-owner-id': 'owner-alice' },
    });
    expect(aliceDelete.status).toBe(200);

    // 5. Heartbeats + Anti-fatigue digest flush HTTP endpoints
    const hbRes = await fetch(`${url}/v1/heartbeats`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        ownerId: 'owner-alice',
        name: 'Missed Call Digest',
        kind: 'missed_call_summary',
        intervalMs: 60_000,
        notificationTier: 'DIGEST',
        runImmediately: true,
      }),
    });
    expect(hbRes.status).toBe(201);

    const tickRes = await fetch(`${url}/v1/heartbeats/tick`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ ownerId: 'owner-alice', force: true }),
    });
    expect(tickRes.status).toBe(200);
    const tickJson = (await tickRes.json()) as { executedCount: number };
    expect(tickJson.executedCount).toBe(1);

    const flushRes = await fetch(`${url}/v1/notifications/owner-alice/flush-digest`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ label: 'Evening Digest' }),
    });
    expect(flushRes.status).toBe(200);
    const flushJson = (await flushRes.json()) as {
      flushed: boolean;
      digest: { kind: string; itemCount: number };
      stats: { totalPushAlerts: number };
    };
    expect(flushJson.flushed).toBe(true);
    expect(flushJson.digest.kind).toBe('DIGEST_BUNDLE');
    expect(flushJson.digest.itemCount).toBe(1);
    expect(flushJson.stats.totalPushAlerts).toBe(1);
  });
});
