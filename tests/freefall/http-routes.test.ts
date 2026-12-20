import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createQuantAiServer, type QuantAiServerInstance } from '../../src/server.js';
import { verifyBlackBoxChain, type BlackBoxRecord } from '../../src/freefall/contracts.js';

const CAPS = { maxTokens: 1000, maxSpendUsd: 1.5, maxSteps: 10, maxWallClockMs: 60_000 };

interface RunSnapshot {
  runId: string;
  tenantId: string;
  ownerId: string;
  status: string;
  tier: string;
  goal: string;
  usage: { neurons?: number; tokens?: number };
  rootHash: string;
  eventCount: number;
}

interface TicketShape {
  ticketId: string;
  runId: string;
  stepId: string;
  tenantId: string;
  ownerId: string;
  nonce: string;
  signature: string;
  expiresAt: number;
  keyId: string;
}

describe('Wave 48A — Free Fall FF-01..03 live HTTP + SSE routes', () => {
  let app: QuantAiServerInstance;
  let baseUrl = '';
  let tokenA = '';
  let tokenB = '';

  beforeAll(async () => {
    app = createQuantAiServer({ freefallTicketSecret: 'wave48a-freefall-test-secret' });
    const info = await app.listen(0, '127.0.0.1');
    baseUrl = info.url;
    tokenA = app.muse.issueMuseSessionToken('tenant-a', 'owner-a').token;
    tokenB = app.muse.issueMuseSessionToken('tenant-b', 'owner-b').token;
  });

  afterAll(async () => {
    await app.close();
  });

  function req(
    path: string,
    opts: { method?: string; token?: string; body?: unknown; headers?: Record<string, string> } = {},
  ): Promise<Response> {
    const headers: Record<string, string> = { ...(opts.headers ?? {}) };
    if (opts.token !== undefined) headers.authorization = `Bearer ${opts.token}`;
    if (opts.body !== undefined) headers['content-type'] = 'application/json';
    return fetch(`${baseUrl}${path}`, {
      method: opts.method ?? (opts.body === undefined ? 'GET' : 'POST'),
      headers,
      body: opts.body === undefined ? undefined : JSON.stringify(opts.body),
    });
  }

  async function createRun(
    token: string,
    overrides: Record<string, unknown> = {},
  ): Promise<RunSnapshot> {
    const res = await req('/v1/freefall/runs', {
      token,
      body: {
        goal: 'Reconcile Q3 invoices',
        tier: 'workspace',
        dropZone: 'cloud_workspace',
        modelTier: 'mantle',
        caps: CAPS,
        ...overrides,
      },
    });
    expect(res.status).toBe(201);
    return ((await res.json()) as { run: RunSnapshot }).run;
  }

  it('requires a valid session token on every freefall route', async () => {
    for (const [method, path] of [
      ['POST', '/v1/freefall/runs'],
      ['GET', '/v1/freefall/runs'],
      ['POST', '/v1/freefall/tickets/issue'],
      ['POST', '/v1/freefall/tickets/consume'],
      ['GET', '/v1/freefall/runs/ffr_missing'],
    ] as const) {
      const missing = await req(path, { method, ...(method === 'POST' ? { body: {} } : {}) });
      expect(missing.status, `${method} ${path} missing token`).toBe(401);
      const bad = await req(path, {
        method,
        token: 'not-a-valid-token',
        ...(method === 'POST' ? { body: {} } : {}),
      });
      expect(bad.status, `${method} ${path} bad token`).toBe(401);
    }
  });

  it('validates create-run contracts and enforces the policy gate fail-closed', async () => {
    const invalidBodies = [
      { goal: '', tier: 'workspace', dropZone: 'browser', caps: CAPS },
      { goal: 'x', tier: 'superuser', dropZone: 'browser', caps: CAPS },
      { goal: 'x', tier: 'workspace', dropZone: 'mars', caps: CAPS },
      { goal: 'x', tier: 'workspace', dropZone: 'browser', caps: { ...CAPS, maxTokens: 0 } },
      { goal: 'x', tier: 'workspace', dropZone: 'browser' },
    ];
    for (const body of invalidBodies) {
      const res = await req('/v1/freefall/runs', { token: tokenA, body });
      expect(res.status).toBe(400);
      expect((await res.json()) as { error: { code: string } }).toMatchObject({
        error: { code: 'INVALID_CONTRACT' },
      });
    }

    const denied = await req('/v1/freefall/runs', {
      token: tokenA,
      body: {
        goal: 'Send invoice email',
        tier: 'read_only',
        dropZone: 'quantos_apps',
        caps: CAPS,
        action: { toolName: 'mail.send', risk: 'destructive', actionKind: 'send', target: 'mailto:ap@vendor.example' },
      },
    });
    expect(denied.status).toBe(403);
    expect((await denied.json()) as { error: { code: string } }).toMatchObject({
      error: { code: 'POLICY_DENIED' },
    });

    const unknownTool = await req('/v1/freefall/runs', {
      token: tokenA,
      body: {
        goal: 'Unknown tool',
        tier: 'destructive',
        dropZone: 'browser',
        caps: CAPS,
        action: { toolName: 'totally.unknown', risk: 'read', actionKind: 'read' },
      },
    });
    expect(unknownTool.status).toBe(403);
    expect((await unknownTool.json()) as { error: { code: string } }).toMatchObject({
      error: { code: 'POLICY_DENIED' },
    });
  });

  it('creates a running run, returns state, lists only own runs and enforces isolation', async () => {
    const created = await createRun(tokenA, { goal: 'Run A' });
    expect(created.status).toBe('running');
    expect(created.tenantId).toBe('tenant-a');
    expect(created.ownerId).toBe('owner-a');
    expect(created.rootHash).toMatch(/^[0-9a-f]{64}$/);
    expect(created.eventCount).toBeGreaterThanOrEqual(2);

    const fetched = await req(`/v1/freefall/runs/${created.runId}`, { token: tokenA });
    expect(fetched.status).toBe(200);
    expect(((await fetched.json()) as { run: RunSnapshot }).run.runId).toBe(created.runId);

    const listA = (await (await req('/v1/freefall/runs', { token: tokenA })).json()) as {
      runs: RunSnapshot[];
      count: number;
    };
    expect(listA.runs.some((r) => r.runId === created.runId)).toBe(true);
    expect(listA.count).toBe(listA.runs.length);

    const listB = (await (await req('/v1/freefall/runs', { token: tokenB })).json()) as {
      runs: RunSnapshot[];
    };
    expect(listB.runs.some((r) => r.runId === created.runId)).toBe(false);

    const crossTenant = await req(`/v1/freefall/runs/${created.runId}`, { token: tokenB });
    expect(crossTenant.status).toBe(403);
    const crossBlackbox = await req(`/v1/freefall/runs/${created.runId}/blackbox`, { token: tokenB });
    expect(crossBlackbox.status).toBe(403);
    const crossPause = await req(`/v1/freefall/runs/${created.runId}/pause`, {
      token: tokenB,
      body: { reason: 'steal' },
    });
    expect(crossPause.status).toBe(403);

    // Asserted identity mismatch against the token is rejected.
    const mismatch = await req('/v1/freefall/runs', {
      token: tokenA,
      headers: { 'x-quant-tenant': 'tenant-b' },
      body: { goal: 'x', tier: 'workspace', dropZone: 'browser', caps: CAPS },
    });
    expect(mismatch.status).toBe(403);
  });

  it('runs pause/resume/steer/ripcord transitions through the state machine', async () => {
    const run = await createRun(tokenA);
    const pause = await req(`/v1/freefall/runs/${run.runId}/pause`, {
      token: tokenA,
      body: { reason: 'user paused' },
    });
    expect(pause.status).toBe(200);
    expect(((await pause.json()) as { run: RunSnapshot }).run.status).toBe('paused');

    const pauseAgain = await req(`/v1/freefall/runs/${run.runId}/pause`, { token: tokenA, body: {} });
    expect(pauseAgain.status).toBe(409);
    expect((await pauseAgain.json()) as { error: { code: string } }).toMatchObject({
      error: { code: 'INVALID_TRANSITION' },
    });

    const steer = await req(`/v1/freefall/runs/${run.runId}/steer`, {
      token: tokenA,
      body: { instruction: 'Focus on Q3 only' },
    });
    expect(steer.status).toBe(200);
    expect((await steer.json()) as { event: { type: string } }).toMatchObject({
      event: { type: 'run.steered' },
    });

    const resume = await req(`/v1/freefall/runs/${run.runId}/resume`, {
      token: tokenA,
      body: { note: 'continue' },
    });
    expect(resume.status).toBe(200);
    expect(((await resume.json()) as { run: RunSnapshot }).run.status).toBe('running');

    const emptySteer = await req(`/v1/freefall/runs/${run.runId}/steer`, {
      token: tokenA,
      body: { instruction: '   ' },
    });
    expect(emptySteer.status).toBe(400);

    const ripcord = await req(`/v1/freefall/runs/${run.runId}/ripcord`, {
      token: tokenA,
      body: { reason: 'CEO stop' },
    });
    expect(ripcord.status).toBe(200);
    const ripBody = (await ripcord.json()) as {
      run: RunSnapshot;
      killed: boolean;
      alreadyKilled: boolean;
      killInfo: { reason: string; initiator: string; ticketsRevoked: number };
    };
    expect(ripBody.killed).toBe(true);
    expect(ripBody.alreadyKilled).toBe(false);
    expect(ripBody.run.status).toBe('killed');
    expect(ripBody.killInfo.reason).toBe('CEO stop');

    // Idempotent ripcord does not emit a duplicate kill event.
    const again = await req(`/v1/freefall/runs/${run.runId}/ripcord`, { token: tokenA, body: {} });
    expect(again.status).toBe(200);
    const againBody = (await again.json()) as { alreadyKilled: boolean; run: RunSnapshot };
    expect(againBody.alreadyKilled).toBe(true);
    expect(againBody.run.eventCount).toBe(ripBody.run.eventCount);

    const pausedTerminal = await req(`/v1/freefall/runs/${run.runId}/resume`, {
      token: tokenA,
      body: {},
    });
    expect(pausedTerminal.status).toBe(409);
  });

  it('issues server-side HMAC tickets, consumes once, and rejects booleans/tampering', async () => {
    const run = await createRun(tokenA, { tier: 'workspace' });
    const issued = await req('/v1/freefall/tickets/issue', {
      token: tokenA,
      body: {
        runId: run.runId,
        stepId: 'step-1',
        actionKind: 'send',
        toolName: 'mail.send',
        target: 'mailto:ap@vendor.example',
        payload: { to: 'ap@vendor.example', subject: 'Invoice' },
        scope: 'once',
      },
    });
    expect(issued.status).toBe(201);
    const issuedBody = (await issued.json()) as {
      ticket: TicketShape;
      publicTicket: Record<string, unknown>;
    };
    expect(issuedBody.ticket.ticketId).toMatch(/^fft_/);
    expect(issuedBody.ticket.signature).toMatch(/^[0-9a-f]{64}$/);
    expect(issuedBody.ticket.nonce).toMatch(/^[0-9a-f]{48}$/);
    expect(issuedBody.ticket.tenantId).toBe('tenant-a');
    expect(issuedBody.ticket.ownerId).toBe('owner-a');
    expect(issuedBody.ticket.runId).toBe(run.runId);
    expect(issuedBody.ticket.keyId).toBe('k1');
    expect('signature' in issuedBody.publicTicket).toBe(false);

    const ok = await req('/v1/freefall/tickets/consume', {
      token: tokenA,
      body: { ticket: issuedBody.ticket },
    });
    expect(ok.status).toBe(200);
    const okBody = (await ok.json()) as { ok: boolean; consumed: boolean; runId: string; ticket: { ticketId: string } };
    expect(okBody).toMatchObject({ ok: true, consumed: true, runId: run.runId });
    expect(okBody.ticket.ticketId).toBe(issuedBody.ticket.ticketId);

    const replay = await req('/v1/freefall/tickets/consume', {
      token: tokenA,
      body: { ticket: issuedBody.ticket },
    });
    expect(replay.status).toBe(409);
    expect((await replay.json()) as { error: { code: string } }).toMatchObject({
      error: { code: 'TICKET_REPLAYED' },
    });

    // Client booleans are never accepted.
    for (const body of [{ approved: true }, { ticket: true }, { ticket: false }]) {
      const res = await req('/v1/freefall/tickets/consume', { token: tokenA, body });
      expect(res.status).toBe(400);
      expect((await res.json()) as { error: { code: string } }).toMatchObject({
        error: { code: 'TICKET_INVALID' },
      });
    }

    // Tampered signature is rejected as invalid.
    const second = await req('/v1/freefall/tickets/issue', {
      token: tokenA,
      body: {
        runId: run.runId,
        stepId: 'step-2',
        actionKind: 'send',
        toolName: 'mail.send',
        target: 'mailto:ap@vendor.example',
      },
    });
    const secondTicket = ((await second.json()) as { ticket: TicketShape }).ticket;
    const tampered = await req('/v1/freefall/tickets/consume', {
      token: tokenA,
      body: { ticket: { ...secondTicket, signature: '0'.repeat(64) } },
    });
    expect(tampered.status).toBe(400);
    expect((await tampered.json()) as { error: { code: string } }).toMatchObject({
      error: { code: 'TICKET_INVALID' },
    });
  });

  it('enforces policy gate and cross-tenant isolation on ticket issue/consume', async () => {
    const readOnlyRun = await createRun(tokenA, { tier: 'read_only' });
    const denied = await req('/v1/freefall/tickets/issue', {
      token: tokenA,
      body: {
        runId: readOnlyRun.runId,
        stepId: 's1',
        actionKind: 'send',
        toolName: 'mail.send',
        riskTier: 'destructive',
        target: 'mailto:x@y.z',
      },
    });
    expect(denied.status).toBe(403);
    expect((await denied.json()) as { error: { code: string } }).toMatchObject({
      error: { code: 'POLICY_DENIED' },
    });

    const workspaceRun = await createRun(tokenA, { tier: 'workspace' });
    const traversal = await req('/v1/freefall/tickets/issue', {
      token: tokenA,
      body: {
        runId: workspaceRun.runId,
        stepId: 's1',
        actionKind: 'write',
        toolName: 'file.write',
        riskTier: 'write',
        target: '../secrets.txt',
        targetKind: 'path',
      },
    });
    expect(traversal.status).toBe(403);
    expect((await traversal.json()) as { error: { code: string; details?: { policyCode?: string } } }).toMatchObject({
      error: { code: 'POLICY_DENIED', details: { policyCode: 'PATH_TRAVERSAL' } },
    });

    const issued = await req('/v1/freefall/tickets/issue', {
      token: tokenA,
      body: {
        runId: workspaceRun.runId,
        stepId: 's1',
        actionKind: 'send',
        toolName: 'mail.send',
        target: 'mailto:ap@vendor.example',
      },
    });
    expect(issued.status).toBe(201);
    const ticket = ((await issued.json()) as { ticket: TicketShape }).ticket;

    // Tenant B cannot consume Tenant A's ticket (403) nor issue for A's run.
    const crossConsume = await req('/v1/freefall/tickets/consume', {
      token: tokenB,
      body: { ticket },
    });
    expect(crossConsume.status).toBe(403);
    expect((await crossConsume.json()) as { error: { code: string } }).toMatchObject({
      error: { code: 'TICKET_FORBIDDEN' },
    });
    const crossIssue = await req('/v1/freefall/tickets/issue', {
      token: tokenB,
      body: {
        runId: workspaceRun.runId,
        stepId: 's1',
        actionKind: 'send',
        toolName: 'mail.send',
        target: 'mailto:ap@vendor.example',
      },
    });
    expect(crossIssue.status).toBe(403);

    // Ticket is still usable by its owner after the failed cross-tenant attempt.
    const ownConsume = await req('/v1/freefall/tickets/consume', { token: tokenA, body: { ticket } });
    expect(ownConsume.status).toBe(200);
  });

  it('ripcord revokes all active tickets and appends a hash-chained Black Box kill event', async () => {
    const run = await createRun(tokenA, { tier: 'destructive' });
    const tickets = [];
    for (const stepId of ['s1', 's2']) {
      const res = await req('/v1/freefall/tickets/issue', {
        token: tokenA,
        body: {
          runId: run.runId,
          stepId,
          actionKind: 'delete',
          toolName: 'file.delete',
          riskTier: 'destructive',
          target: `reports/${stepId}.csv`,
        },
      });
      expect(res.status).toBe(201);
      tickets.push(((await res.json()) as { ticket: TicketShape }).ticket);
    }

    const rip = await req(`/v1/freefall/runs/${run.runId}/ripcord`, {
      token: tokenA,
      body: { reason: 'emergency' },
    });
    expect(rip.status).toBe(200);
    const ripBody = (await rip.json()) as { ticketsRevoked: number; killInfo: { ticketsRevoked: number } };
    expect(ripBody.ticketsRevoked).toBe(2);
    expect(ripBody.killInfo.ticketsRevoked).toBe(2);

    for (const ticket of tickets) {
      const res = await req('/v1/freefall/tickets/consume', { token: tokenA, body: { ticket } });
      expect(res.status).toBe(403);
      expect((await res.json()) as { error: { code: string } }).toMatchObject({
        error: { code: 'TICKET_REVOKED' },
      });
    }

    const bb = await req(`/v1/freefall/runs/${run.runId}/blackbox`, { token: tokenA });
    expect(bb.status).toBe(200);
    const bbBody = (await bb.json()) as {
      runId: string;
      count: number;
      rootHash: string;
      jsonl: string;
      records: BlackBoxRecord[];
      verification: { ok: boolean; rootHash: string; length: number };
    };
    expect(bbBody.runId).toBe(run.runId);
    expect(bbBody.verification.ok).toBe(true);
    expect(bbBody.verification.rootHash).toBe(bbBody.rootHash);
    expect(bbBody.count).toBe(bbBody.records.length);
    expect(bbBody.jsonl.split('\n')).toHaveLength(bbBody.count);
    expect(bbBody.records.at(-1)?.type).toBe('run.killed');
    expect(bbBody.records.at(-1)?.payload.reason).toBe('emergency');

    // Tamper detection: modifying a record breaks verifyBlackBoxChain.
    const tampered = bbBody.records.map((record, index) =>
      index === 0 ? { ...record, payload: { ...record.payload, tampered: true } } : record,
    );
    expect(verifyBlackBoxChain(tampered).ok).toBe(false);
  });

  it('expires tickets with 410 after their TTL', async () => {
    let clock = 1_800_000_000_000;
    const clocked = createQuantAiServer({
      now: () => new Date(clock),
      freefallTicketSecret: 'expiry-secret',
    });
    const info = await clocked.listen(0, '127.0.0.1');
    try {
      const token = clocked.muse.issueMuseSessionToken('tenant-t', 'owner-t').token;
      const call = (path: string, body?: unknown) =>
        fetch(`${info.url}${path}`, {
          method: body === undefined ? 'GET' : 'POST',
          headers: {
            authorization: `Bearer ${token}`,
            ...(body !== undefined ? { 'content-type': 'application/json' } : {}),
          },
          body: body === undefined ? undefined : JSON.stringify(body),
        });
      const created = (await (await call('/v1/freefall/runs', {
        goal: 'TTL run',
        tier: 'workspace',
        dropZone: 'browser',
        caps: CAPS,
      })).json()) as { run: RunSnapshot };
      const issuedRes = await call('/v1/freefall/tickets/issue', {
        runId: created.run.runId,
        stepId: 's1',
        actionKind: 'send',
        toolName: 'mail.send',
        target: 'mailto:ap@vendor.example',
        ttlMs: 5_000,
      });
      expect(issuedRes.status).toBe(201);
      const ticket = ((await issuedRes.json()) as { ticket: TicketShape }).ticket;

      clock += 10_000;
      const expired = await call('/v1/freefall/tickets/consume', { ticket });
      expect(expired.status).toBe(410);
      expect((await expired.json()) as { error: { code: string } }).toMatchObject({
        error: { code: 'TICKET_EXPIRED' },
      });
    } finally {
      await clocked.close();
    }
  });

  it('streams live SSE timeline frames, heartbeats, and closes on ripcord/terminal', async () => {
    const run = await createRun(tokenA);
    const controller = new AbortController();
    const streamRes = await fetch(`${baseUrl}/v1/freefall/runs/${run.runId}/events`, {
      headers: { authorization: `Bearer ${tokenA}` },
      signal: controller.signal,
    });
    expect(streamRes.status).toBe(200);
    expect(streamRes.headers.get('content-type')).toMatch(/^text\/event-stream/);
    expect(streamRes.headers.get('cache-control')).toMatch(/no-cache/);

    const textPromise = streamRes.text();
    await req(`/v1/freefall/runs/${run.runId}/pause`, { token: tokenA, body: { reason: 'stream test' } });
    await req(`/v1/freefall/runs/${run.runId}/ripcord`, { token: tokenA, body: { reason: 'stream stop' } });

    const text = await Promise.race([
      textPromise,
      new Promise<string>((_, reject) => setTimeout(() => reject(new Error('SSE stream did not close')), 5000)),
    ]);
    expect(text).toContain('event: run.created');
    expect(text).toContain('event: run.started');
    expect(text).toContain('event: run.paused');
    expect(text).toContain('event: run.killed');
    expect(text).toMatch(/id: \d+/);
    // Replay terminal run: closes immediately with the full timeline.
    const terminalText = await (
      await fetch(`${baseUrl}/v1/freefall/runs/${run.runId}/events?token=${encodeURIComponent(tokenA)}`)
    ).text();
    expect(terminalText).toContain('event: run.killed');
    expect(terminalText).toContain('event: run.paused');
    controller.abort();
  });
});
