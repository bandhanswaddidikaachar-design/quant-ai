import { createHmac } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createQuantAiServer, type QuantAiServerInstance } from '../../src/server.js';
import type { FetchLike } from '../../src/mcp-orchestrator.js';

// ============================================================================
// Live ephemeral-port HTTP + SSE integration for the Quanti Muse `/v1/muse/*`
// surface. A deterministic fetch stub backs the QuantOS read-action invoker so
// the suite never touches the real network.
// ============================================================================

process.env.NODE_ENV = 'test';

let app: QuantAiServerInstance;
let baseUrl = '';

const fetchStub: FetchLike = async () =>
  new Response(JSON.stringify({ summary: 'Inbox: 3 unread messages' }), {
    status: 200,
    headers: { 'content-type': 'application/json' },
  });

beforeAll(async () => {
  app = createQuantAiServer({ fetchImpl: fetchStub });
  const info = await app.listen(0, '127.0.0.1');
  baseUrl = info.url;
});

afterAll(async () => {
  await app.close();
});

interface IssuedSession {
  token: string;
  tenantId: string;
  ownerId: string;
  expiresAt: string;
}

async function createSession(tenantId: string, ownerId: string): Promise<IssuedSession> {
  const res = await fetch(`${baseUrl}/v1/muse/session`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ tenantId, ownerId }),
  });
  expect(res.status).toBe(200);
  const json = (await res.json()) as IssuedSession;
  expect(json.token).toBeTruthy();
  expect(json.tenantId).toBe(tenantId);
  expect(json.ownerId).toBe(ownerId);
  expect(Date.parse(json.expiresAt)).toBeGreaterThan(Date.now());
  return json;
}

function headers(
  tenantId: string,
  ownerId: string,
  extra: Record<string, string> = {},
): Record<string, string> {
  const token = app.muse.issueMuseSessionToken(tenantId, ownerId).token;
  return {
    'content-type': 'application/json',
    authorization: `Bearer ${token}`,
    'x-quant-tenant': tenantId,
    'x-quant-owner': ownerId,
    ...extra,
  };
}

async function pairDevice(
  tenantId: string,
  ownerId: string,
  overrides: Record<string, unknown> = {},
): Promise<{ deviceId: string; alias: string; status: string }> {
  const res = await fetch(`${baseUrl}/v1/muse/devices/pair`, {
    method: 'POST',
    headers: headers(tenantId, ownerId),
    body: JSON.stringify({
      name: 'Pixel 9',
      alias: 'phone',
      platform: 'android',
      allowedApps: ['com.quant.chat', 'com.quant.mail', 'com.quant.wallet'],
      batteryPct: 82,
      osVersion: '15',
      ...overrides,
    }),
  });
  expect(res.status).toBe(201);
  const json = (await res.json()) as { device: { deviceId: string; alias: string; status: string } };
  return json.device;
}

interface ChatResponse {
  reply: string;
  chatId: string;
  timeline: { step: string; status: string; detail: string }[];
  usedMemoryCount: number;
  dispatchedCommand?: { commandId: string; status: string; kind: string; targetApp: string };
  approval?: { approvalId?: string; status?: string; required?: boolean };
  handoff?: { handoffId: string; status: string };
  quantOsResult?: { status: string; summary?: string };
}

interface CommandLike {
  commandId: string;
  status: string;
  kind: string;
  targetApp: string;
}

describe('Wave 2A — Quanti Muse live HTTP + SSE server integration', () => {
  it('GET /v1/muse/state returns the full Muse snapshot', async () => {
    const res = await fetch(`${baseUrl}/v1/muse/state`, {
      headers: headers('muse-state', 'owner-1'),
    });
    expect(res.status).toBe(200);
    const state = (await res.json()) as {
      persona: { name: string };
      devices: unknown[];
      commands: unknown[];
      pendingApprovals: unknown[];
      activeHandoffs: unknown[];
      goals: unknown[];
      feed: { items: unknown[] };
      apps: { appId: string }[];
      voicePresets: unknown[];
      markdownFiles: { name: string }[];
      channels: unknown[];
    };

    for (const key of [
      'persona',
      'devices',
      'commands',
      'pendingApprovals',
      'activeHandoffs',
      'goals',
      'feed',
      'apps',
      'voicePresets',
      'markdownFiles',
      'channels',
    ]) {
      expect(state).toHaveProperty(key);
    }
    expect(state.persona.name).toBe('Quanti');
    expect(state.apps.map((entry) => entry.appId)).toEqual([
      'quant-mail',
      'quant-zing',
      'quant-git',
      'quant-y',
      'quant-cooks',
    ]);
    expect(state.voicePresets).toHaveLength(4);
    expect(state.markdownFiles.map((file) => file.name)).toEqual([
      'SOUL.md',
      'USER.md',
      'MEMORY.md',
      'GOALS.md',
    ]);
  });

  it('pairs @Phone, dispatches a safe tap, gates a destructive send behind 202 approval, then polls + records the result', async () => {
    const tenant = 'muse-devices';
    const owner = 'owner-1';
    const device = await pairDevice(tenant, owner);

    // Safe intent via chat: @Phone tap ... -> queued, no approval.
    const chatRes = await fetch(`${baseUrl}/v1/muse/chat`, {
      method: 'POST',
      headers: headers(tenant, owner),
      body: JSON.stringify({ message: '@Phone tap the compose button', chatId: 'chat-tap' }),
    });
    expect(chatRes.status).toBe(200);
    const chat = (await chatRes.json()) as ChatResponse;
    expect(chat.reply).toContain('Quanti');
    expect(chat.chatId).toBe('chat-tap');
    expect(chat.dispatchedCommand?.status).toBe('queued');
    expect(chat.dispatchedCommand?.kind).toBe('tap');
    expect(chat.timeline.some((step) => step.step === 'dispatch')).toBe(true);
    const tapCommandId = chat.dispatchedCommand!.commandId;

    // Destructive send via the device command endpoint -> 202 pending_approval.
    const sendRes = await fetch(
      `${baseUrl}/v1/muse/devices/${device.deviceId}/commands`,
      {
        method: 'POST',
        headers: headers(tenant, owner),
        body: JSON.stringify({
          kind: 'send',
          targetApp: 'com.quant.chat',
          detail: 'Send the drafted message to Sam',
          chatId: 'chat-tap',
        }),
      },
    );
    expect(sendRes.status).toBe(202);
    const sendJson = (await sendRes.json()) as {
      command: CommandLike;
      approval: { approvalId: string; status: string };
    };
    expect(sendJson.command.status).toBe('pending_approval');
    expect(sendJson.approval.status).toBe('pending');
    const sendCommandId = sendJson.command.commandId;
    const approvalId = sendJson.approval.approvalId;

    // Approve -> the command is queued.
    const decideRes = await fetch(
      `${baseUrl}/v1/muse/approvals/${approvalId}/decide`,
      {
        method: 'POST',
        headers: headers(tenant, owner),
        body: JSON.stringify({ decision: 'approve', scope: 'once' }),
      },
    );
    expect(decideRes.status).toBe(200);
    const decided = (await decideRes.json()) as {
      approval: { status: string };
      command: CommandLike;
    };
    expect(decided.approval.status).toBe('approved');
    expect(decided.command.status).toBe('queued');

    // Poll leases both the tap and the approved send.
    const pollRes = await fetch(
      `${baseUrl}/v1/muse/devices/${device.deviceId}/poll`,
      { method: 'POST', headers: headers(tenant, owner), body: JSON.stringify({}) },
    );
    expect(pollRes.status).toBe(200);
    const polled = (await pollRes.json()) as { commands: CommandLike[] };
    expect(polled.commands).toHaveLength(2);
    expect(polled.commands.every((command) => command.status === 'running')).toBe(true);
    expect(polled.commands.map((command) => command.commandId)).toEqual(
      expect.arrayContaining([tapCommandId, sendCommandId]),
    );

    // Report the result of the approved send.
    const resultRes = await fetch(
      `${baseUrl}/v1/muse/devices/${device.deviceId}/commands/${sendCommandId}/result`,
      {
        method: 'POST',
        headers: headers(tenant, owner),
        body: JSON.stringify({ ok: true, result: { sent: true } }),
      },
    );
    expect(resultRes.status).toBe(200);
    const resultJson = (await resultRes.json()) as { command: CommandLike };
    expect(resultJson.command.status).toBe('completed');
  });

  it('pauses a sensitive password action into a 202 hand-off and resumes it cleanly', async () => {
    const tenant = 'muse-handoff';
    const owner = 'owner-1';
    const device = await pairDevice(tenant, owner);

    const pausedRes = await fetch(
      `${baseUrl}/v1/muse/devices/${device.deviceId}/commands`,
      {
        method: 'POST',
        headers: headers(tenant, owner),
        body: JSON.stringify({
          kind: 'type',
          targetApp: 'com.quant.chat',
          detail: 'Enter the account password',
          sensitiveHint: true,
        }),
      },
    );
    expect(pausedRes.status).toBe(202);
    const paused = (await pausedRes.json()) as {
      command: CommandLike & { handoffId?: string };
      handoff: { handoffId: string; status: string };
    };
    expect(paused.command.status).toBe('handoff_waiting_user');
    expect(paused.handoff.status).toBe('waiting_user');

    const resumeRes = await fetch(
      `${baseUrl}/v1/muse/handoffs/${paused.handoff.handoffId}/resume`,
      {
        method: 'POST',
        headers: headers(tenant, owner),
        body: JSON.stringify({ action: 'resume' }),
      },
    );
    expect(resumeRes.status).toBe(200);
    const resumed = (await resumeRes.json()) as {
      handoff: { status: string };
      command: CommandLike;
    };
    expect(resumed.handoff.status).toBe('resumed');
    expect(resumed.command.status).toBe('queued');
  });

  it('streams live SSE relay events over GET /v1/muse/events', async () => {
    const tenant = 'muse-sse';
    const owner = 'owner-1';
    const controller = new AbortController();
    const session = app.muse.issueMuseSessionToken(tenant, owner);
    const sse = await fetch(
      `${baseUrl}/v1/muse/events?token=${encodeURIComponent(session.token)}`,
      { signal: controller.signal },
    );
    expect(sse.status).toBe(200);
    expect(sse.headers.get('content-type')).toContain('text/event-stream');

    const body = sse.body;
    if (!body) throw new Error('SSE response had no body');
    const reader = body.getReader();
    const decoder = new TextDecoder();
    let buffer = '';

    const readUntil = async (
      predicate: (current: string) => boolean,
      timeoutMs = 5000,
    ): Promise<string> => {
      let timer: ReturnType<typeof setTimeout> | undefined;
      try {
        for (;;) {
          const chunk = await Promise.race([
            reader.read(),
            new Promise<null>((resolve) => {
              timer = setTimeout(() => resolve(null), timeoutMs);
            }),
          ]);
          if (timer !== undefined) {
            clearTimeout(timer);
            timer = undefined;
          }
          if (chunk === null || chunk.done) return buffer;
          buffer += decoder.decode(chunk.value, { stream: true });
          if (predicate(buffer)) return buffer;
        }
      } finally {
        if (timer !== undefined) clearTimeout(timer);
      }
    };

    const connected = await readUntil((current) => current.includes('event: connected'));
    expect(connected).toContain('event: connected');
    expect(connected).toContain('{"ok":true}');

    await pairDevice(tenant, owner, {
      alias: 'browser',
      platform: 'browser',
      name: 'Chrome Companion',
    });

    const events = await readUntil((current) => current.includes('event: device.paired'));
    expect(events).toContain('event: device.paired');

    controller.abort();
    try {
      await reader.cancel();
    } catch {
      // The abort already tore the stream down.
    }
  });

  it('runs a voice session, dispatches a voice-to-device command and handles barge-in', async () => {
    const tenant = 'muse-voice';
    const owner = 'owner-1';
    await pairDevice(tenant, owner);

    const startRes = await fetch(`${baseUrl}/v1/muse/voice/sessions`, {
      method: 'POST',
      headers: headers(tenant, owner),
      body: JSON.stringify({ ttsEngine: 'qwen3-tts', voiceId: 'preset:nova' }),
    });
    expect(startRes.status).toBe(201);
    const started = (await startRes.json()) as {
      session: { sessionId: string; state: string };
    };
    expect(started.session.state).toBe('listening');

    const turnRes = await fetch(
      `${baseUrl}/v1/muse/voice/sessions/${started.session.sessionId}/turn`,
      {
        method: 'POST',
        headers: headers(tenant, owner),
        body: JSON.stringify({ transcript: 'on my phone open QuantMail' }),
      },
    );
    expect(turnRes.status).toBe(200);
    const turn = (await turnRes.json()) as {
      session: { state: string };
      detectedDeviceCommand?: { alias: string; instruction: string };
      dispatchedCommand?: { kind: string; status: string };
      assistantTurn: { watermark?: string };
    };
    expect(turn.detectedDeviceCommand?.alias).toBe('phone');
    expect(turn.dispatchedCommand?.kind).toBe('open_app');
    expect(turn.dispatchedCommand?.status).toBe('queued');
    expect(turn.session.state).toBe('speaking');
    expect(turn.assistantTurn.watermark).toMatch(/^quantvoice:v1:/);

    const interruptRes = await fetch(
      `${baseUrl}/v1/muse/voice/sessions/${started.session.sessionId}/interrupt`,
      {
        method: 'POST',
        headers: headers(tenant, owner),
        body: JSON.stringify({ reason: 'user started talking' }),
      },
    );
    expect(interruptRes.status).toBe(200);
    const interrupted = (await interruptRes.json()) as {
      session: { state: string; bargeInCount: number };
    };
    expect(interrupted.session.state).toBe('listening');
    expect(interrupted.session.bargeInCount).toBe(1);

    const closeRes = await fetch(
      `${baseUrl}/v1/muse/voice/sessions/${started.session.sessionId}`,
      { method: 'DELETE', headers: headers(tenant, owner), body: JSON.stringify({}) },
    );
    expect(closeRes.status).toBe(200);
    const closed = (await closeRes.json()) as { session: { state: string } };
    expect(closed.session.state).toBe('closed');
  });

  it('saves SOUL.md and MEMORY.md through the editable Markdown brain', async () => {
    const tenant = 'muse-brain';
    const owner = 'owner-1';

    const soulRes = await fetch(`${baseUrl}/v1/muse/brain/SOUL.md`, {
      method: 'PUT',
      headers: headers(tenant, owner),
      body: JSON.stringify({ content: '# SOUL.md\n\n- Name: Muse\n- Tone: warm and direct\n' }),
    });
    expect(soulRes.status).toBe(200);
    const soul = (await soulRes.json()) as { file: { name: string; version: number; content: string } };
    expect(soul.file.name).toBe('SOUL.md');
    expect(soul.file.version).toBeGreaterThanOrEqual(2);
    expect(soul.file.content).toContain('Name: Muse');

    const memoryRes = await fetch(`${baseUrl}/v1/muse/brain/MEMORY.md`, {
      method: 'PUT',
      headers: headers(tenant, owner),
      body: JSON.stringify({ content: '# MEMORY.md\n\n- Favorite tea: masala chai\n' }),
    });
    expect(memoryRes.status).toBe(200);

    const brainRes = await fetch(`${baseUrl}/v1/muse/brain`, {
      headers: headers(tenant, owner),
    });
    expect(brainRes.status).toBe(200);
    const brain = (await brainRes.json()) as {
      files: { name: string; content: string }[];
    };
    const soulFile = brain.files.find((file) => file.name === 'SOUL.md');
    expect(soulFile?.content).toContain('Name: Muse');
  });

  it('creates and runs a background goal into the morning feed, then marks it read', async () => {
    const tenant = 'muse-goals';
    const owner = 'owner-1';

    const createRes = await fetch(`${baseUrl}/v1/muse/goals`, {
      method: 'POST',
      headers: headers(tenant, owner),
      body: JSON.stringify({
        title: 'Morning brief',
        instruction: 'Summarize inbox, calendar and CI failures.',
        intervalMs: 60_000,
        targetDeviceAlias: 'phone',
      }),
    });
    expect(createRes.status).toBe(201);
    const created = (await createRes.json()) as { goal: { goalId: string; status: string } };
    expect(created.goal.status).toBe('active');

    const runRes = await fetch(`${baseUrl}/v1/muse/goals/${created.goal.goalId}/run`, {
      method: 'POST',
      headers: headers(tenant, owner),
      body: JSON.stringify({}),
    });
    expect(runRes.status).toBe(200);
    const run = (await runRes.json()) as {
      goal: { runCount: number };
      feedItem: { feedId: string; category: string; read: boolean };
    };
    expect(run.goal.runCount).toBe(1);
    expect(run.feedItem.category).toBe('goal_update');

    const feedRes = await fetch(`${baseUrl}/v1/muse/feed`, {
      headers: headers(tenant, owner),
    });
    expect(feedRes.status).toBe(200);
    const feed = (await feedRes.json()) as {
      items: { feedId: string }[];
      unreadCount: number;
    };
    expect(feed.items.length).toBeGreaterThanOrEqual(1);
    expect(feed.unreadCount).toBeGreaterThanOrEqual(1);

    const readRes = await fetch(
      `${baseUrl}/v1/muse/feed/${run.feedItem.feedId}/read`,
      { method: 'POST', headers: headers(tenant, owner), body: JSON.stringify({}) },
    );
    expect(readRes.status).toBe(200);
    const read = (await readRes.json()) as { item: { read: boolean } };
    expect(read.item.read).toBe(true);
  });

  it('invokes QuantOS apps (read live, destructive gated) and verifies a Telegram HMAC webhook', async () => {
    const tenant = 'muse-quantos';
    const owner = 'owner-1';

    const readRes = await fetch(`${baseUrl}/v1/muse/apps/quant-mail/invoke`, {
      method: 'POST',
      headers: headers(tenant, owner),
      body: JSON.stringify({ action: 'inbox_summary', payload: { folder: 'inbox' } }),
    });
    expect(readRes.status).toBe(200);
    const read = (await readRes.json()) as {
      result: { status: string; summary: string; source: string };
    };
    expect(read.result.status).toBe('executed');
    expect(read.result.source).toBe('live');
    expect(read.result.summary).toContain('Inbox');

    const sendRes = await fetch(`${baseUrl}/v1/muse/apps/quant-mail/invoke`, {
      method: 'POST',
      headers: headers(tenant, owner),
      body: JSON.stringify({ action: 'send_mail', payload: { to: 'external@example.com' } }),
    });
    expect(sendRes.status).toBe(202);
    const send = (await sendRes.json()) as { result: { status: string } };
    expect(send.result.status).toBe('approval_required');

    const secret = 'telegram-webhook-secret-abc-123';
    const registerRes = await fetch(`${baseUrl}/v1/muse/channels`, {
      method: 'POST',
      headers: headers(tenant, owner),
      body: JSON.stringify({
        channel: 'telegram',
        webhookSecret: secret,
        externalChatId: 'telegram-chat-42',
      }),
    });
    expect(registerRes.status).toBe(201);
    const registered = (await registerRes.json()) as {
      channel: { channel: string; externalChatId: string };
    };
    expect(registered.channel.channel).toBe('telegram');

    const rawBody = JSON.stringify({
      externalChatId: 'telegram-chat-42',
      senderName: 'Alice',
      text: '@Phone summarize my unread mail',
    });
    const signature = createHmac('sha256', secret).update(rawBody, 'utf8').digest('hex');

    const webhookRes = await fetch(`${baseUrl}/v1/muse/channels/telegram/webhook`, {
      method: 'POST',
      headers: headers(tenant, owner, { 'x-quant-signature': `sha256=${signature}` }),
      body: rawBody,
    });
    expect(webhookRes.status).toBe(200);
    const webhook = (await webhookRes.json()) as {
      envelope: { accepted: boolean; normalizedPrompt: string; targetDeviceAlias?: string };
    };
    expect(webhook.envelope.accepted).toBe(true);
    expect(webhook.envelope.normalizedPrompt).toBe('summarize my unread mail');
    expect(webhook.envelope.targetDeviceAlias).toBe('Phone');
  });

  it('rejects a tampered webhook signature with 401', async () => {
    const tenant = 'muse-quantos-bad';
    const owner = 'owner-1';

    await fetch(`${baseUrl}/v1/muse/channels`, {
      method: 'POST',
      headers: headers(tenant, owner),
      body: JSON.stringify({
        channel: 'telegram',
        webhookSecret: 'correct-secret',
        externalChatId: 'chat-bad',
      }),
    });

    const rawBody = JSON.stringify({
      externalChatId: 'chat-bad',
      senderName: 'Mallory',
      text: 'hello',
    });
    const badSignature = createHmac('sha256', 'wrong-secret').update(rawBody, 'utf8').digest('hex');

    const res = await fetch(`${baseUrl}/v1/muse/channels/telegram/webhook`, {
      method: 'POST',
      headers: headers(tenant, owner, { 'x-quant-signature': badSignature }),
      body: rawBody,
    });
    expect(res.status).toBe(401);
    const json = (await res.json()) as { error: { code: string } };
    expect(json.error.code).toBe('UNAUTHORIZED');
  });

  it('enforces tenant isolation with 403 and hides cross-tenant devices', async () => {
    const device = await pairDevice('muse-iso-a', 'owner-1');

    const crossTenantList = await fetch(`${baseUrl}/v1/muse/devices`, {
      headers: headers('muse-iso-b', 'owner-1'),
    });
    expect(crossTenantList.status).toBe(200);
    const listed = (await crossTenantList.json()) as { devices: unknown[] };
    expect(listed.devices).toHaveLength(0);

    const crossTenantBeat = await fetch(
      `${baseUrl}/v1/muse/devices/${device.deviceId}/heartbeat`,
      {
        method: 'POST',
        headers: headers('muse-iso-b', 'owner-1'),
        body: JSON.stringify({ batteryPct: 50 }),
      },
    );
    expect(crossTenantBeat.status).toBe(403);
    const denied = (await crossTenantBeat.json()) as { error: { code: string } };
    expect(denied.error.code).toBe('FORBIDDEN');
  });

  it('answers CORS preflight for /v1/muse/* with the allowed methods and headers', async () => {
    const res = await fetch(`${baseUrl}/v1/muse/state`, { method: 'OPTIONS' });
    expect(res.status).toBe(204);
    expect(res.headers.get('access-control-allow-methods')).toContain('DELETE');
    expect(res.headers.get('access-control-allow-methods')).toContain('PUT');
    expect(res.headers.get('access-control-allow-headers')).toContain('X-Quant-Signature');
    expect(res.headers.get('access-control-allow-headers')).toContain('X-Quant-Tenant');
  });
});

describe('Hardening B — session tokens, scoped CORS, and approval-ticket security', () => {
  it('issues signed tokens through POST /v1/muse/session for Tenant A and Tenant B and rejects empty identities', async () => {
    const tenantA = await createSession('tenant-a', 'owner-a');
    const tenantB = await createSession('tenant-b', 'owner-b');
    expect(tenantA.token).not.toBe(tenantB.token);

    const missingOwner = await fetch(`${baseUrl}/v1/muse/session`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ tenantId: 'tenant-a' }),
    });
    expect(missingOwner.status).toBe(400);
    const missingOwnerJson = (await missingOwner.json()) as { error: { code: string } };
    expect(missingOwnerJson.error.code).toBe('INVALID_REQUEST');

    const emptyOwner = await fetch(`${baseUrl}/v1/muse/session`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ tenantId: 'tenant-a', ownerId: '   ' }),
    });
    expect(emptyOwner.status).toBe(400);

    const tampered = `${tenantA.token.slice(0, -2)}xx`;
    const tamperedRes = await fetch(`${baseUrl}/v1/muse/state`, {
      headers: { authorization: `Bearer ${tampered}` },
    });
    expect(tamperedRes.status).toBe(401);
    const tamperedJson = (await tamperedRes.json()) as { error: { code: string } };
    expect(tamperedJson.error.code).toBe('UNAUTHORIZED');
  });

  it('rejects unauthenticated GET /v1/muse/state and GET /v1/muse/events with 401', async () => {
    const stateRes = await fetch(`${baseUrl}/v1/muse/state`);
    expect(stateRes.status).toBe(401);
    const stateJson = (await stateRes.json()) as { error: { code: string } };
    expect(stateJson.error.code).toBe('UNAUTHORIZED');

    const eventsRes = await fetch(`${baseUrl}/v1/muse/events`);
    expect(eventsRes.status).toBe(401);
    const eventsJson = (await eventsRes.json()) as { error: { code: string } };
    expect(eventsJson.error.code).toBe('UNAUTHORIZED');
  });

  it('rejects a mismatched x-quant-owner header with 403 when using Tenant A token', async () => {
    const session = await createSession('tenant-a', 'owner-a');
    const res = await fetch(`${baseUrl}/v1/muse/state`, {
      headers: {
        authorization: `Bearer ${session.token}`,
        'x-quant-tenant': 'tenant-a',
        'x-quant-owner': 'owner-forged',
      },
    });
    expect(res.status).toBe(403);
    const json = (await res.json()) as { error: { code: string } };
    expect(json.error.code).toBe('FORBIDDEN');

    const bodyMismatch = await fetch(`${baseUrl}/v1/muse/goals`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        authorization: `Bearer ${session.token}`,
        'x-quant-tenant': 'tenant-a',
        'x-quant-owner': 'owner-a',
      },
      body: JSON.stringify({
        tenantId: 'tenant-a',
        ownerId: 'owner-forged',
        title: 'forged',
        instruction: 'forged',
        intervalMs: 60_000,
      }),
    });
    expect(bodyMismatch.status).toBe(403);
  });

  it('scopes CORS: no ACAO for an evil origin, reflected origin for first-party', async () => {
    const session = await createSession('tenant-cors', 'owner-1');

    const evil = await fetch(`${baseUrl}/v1/muse/state`, {
      headers: {
        authorization: `Bearer ${session.token}`,
        origin: 'https://evil.example',
      },
    });
    expect(evil.status).toBe(200);
    expect(evil.headers.get('access-control-allow-origin')).toBeNull();
    expect(evil.headers.get('vary')).toContain('Origin');

    const firstParty = await fetch(`${baseUrl}/v1/muse/state`, {
      headers: {
        authorization: `Bearer ${session.token}`,
        origin: 'https://ai.quantrinity.in',
      },
    });
    expect(firstParty.status).toBe(200);
    expect(firstParty.headers.get('access-control-allow-origin')).toBe(
      'https://ai.quantrinity.in',
    );
    expect(firstParty.headers.get('access-control-allow-origin')).not.toBe('*');

    const loopback = await fetch(`${baseUrl}/v1/muse/state`, {
      headers: {
        authorization: `Bearer ${session.token}`,
        origin: 'http://127.0.0.1:4240',
      },
    });
    expect(loopback.headers.get('access-control-allow-origin')).toBe('http://127.0.0.1:4240');
  });

  it('gates destructive QuantOS send_mail behind a server ticket (ignores approvedByToken), blocks replay and cross-tenant confirm', async () => {
    const sessionA = await createSession('tenant-a', 'owner-a');
    const sessionB = await createSession('tenant-b', 'owner-b');
    const authA = { 'content-type': 'application/json', authorization: `Bearer ${sessionA.token}` };
    const authB = { 'content-type': 'application/json', authorization: `Bearer ${sessionB.token}` };

    const invokeRes = await fetch(`${baseUrl}/v1/muse/apps/quant-mail/invoke`, {
      method: 'POST',
      headers: authA,
      body: JSON.stringify({
        tenantId: 'tenant-a',
        ownerId: 'owner-a',
        action: 'send_mail',
        payload: { to: 'external@example.com' },
        approvedByToken: true,
      }),
    });
    expect(invokeRes.status).toBe(202);
    const invoked = (await invokeRes.json()) as {
      result: { status: string; approvalTicketId?: string; expiresAt?: string };
    };
    expect(invoked.result.status).toBe('approval_required');
    expect(typeof invoked.result.approvalTicketId).toBe('string');
    const ticketId = invoked.result.approvalTicketId!;

    const stateRes = await fetch(`${baseUrl}/v1/muse/state`, { headers: authA });
    expect(stateRes.status).toBe(200);
    const state = (await stateRes.json()) as {
      pendingAppApprovals: { approvalTicketId: string }[];
    };
    expect(state.pendingAppApprovals.map((t) => t.approvalTicketId)).toContain(ticketId);

    const crossTenant = await fetch(
      `${baseUrl}/v1/muse/apps/approvals/${encodeURIComponent(ticketId)}/confirm`,
      { method: 'POST', headers: authB, body: JSON.stringify({}) },
    );
    expect(crossTenant.status).toBe(403);
    const crossJson = (await crossTenant.json()) as { error: { code: string } };
    expect(crossJson.error.code).toBe('FORBIDDEN');

    const confirmRes = await fetch(
      `${baseUrl}/v1/muse/apps/approvals/${encodeURIComponent(ticketId)}/confirm`,
      { method: 'POST', headers: authA, body: JSON.stringify({}) },
    );
    expect(confirmRes.status).toBe(200);
    const confirmed = (await confirmRes.json()) as {
      result: { status: string; action: string; summary: string };
    };
    expect(confirmed.result.status).toBe('executed');
    expect(confirmed.result.action).toBe('send_mail');

    const replay = await fetch(
      `${baseUrl}/v1/muse/apps/approvals/${encodeURIComponent(ticketId)}/confirm`,
      { method: 'POST', headers: authA, body: JSON.stringify({}) },
    );
    expect(replay.status).toBe(409);
    const replayJson = (await replay.json()) as { error: { code: string } };
    expect(replayJson.error.code).toBe('APPROVAL_ALREADY_DECIDED');
  });

  it('fails closed on an invalid approval decision and handoff action', async () => {
    const session = await createSession('tenant-p2', 'owner-1');
    const auth = { 'content-type': 'application/json', authorization: `Bearer ${session.token}` };

    const maybe = await fetch(`${baseUrl}/v1/muse/approvals/approval-x/decide`, {
      method: 'POST',
      headers: auth,
      body: JSON.stringify({ decision: 'maybe' }),
    });
    expect(maybe.status).toBe(400);
    const maybeJson = (await maybe.json()) as { error: { code: string } };
    expect(maybeJson.error.code).toBe('INVALID_REQUEST');

    const missingDecision = await fetch(`${baseUrl}/v1/muse/approvals/approval-x/decide`, {
      method: 'POST',
      headers: auth,
      body: JSON.stringify({}),
    });
    expect(missingDecision.status).toBe(400);

    const badHandoff = await fetch(`${baseUrl}/v1/muse/handoffs/handoff-x/resume`, {
      method: 'POST',
      headers: auth,
      body: JSON.stringify({ action: 'explode' }),
    });
    expect(badHandoff.status).toBe(400);
    const badHandoffJson = (await badHandoff.json()) as { error: { code: string } };
    expect(badHandoffJson.error.code).toBe('INVALID_REQUEST');
  });
});
