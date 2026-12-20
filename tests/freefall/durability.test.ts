import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, afterEach, describe, expect, it } from 'vitest';
import { createQuantAiServer, type QuantAiServerInstance } from '../../src/server.js';
import { verifyBlackBoxChain, type BlackBoxRecord } from '../../src/freefall/contracts.js';
import { QUANT_AI_STATE_FILE } from '../../src/persistence.js';

const CAPS = { maxTokens: 1000, maxSpendUsd: 1.5, maxSteps: 10, maxWallClockMs: 60_000 };

interface RunSnapshot {
  runId: string;
  status: string;
  rootHash: string;
  eventCount: number;
}

interface TicketShape {
  ticketId: string;
  runId: string;
  nonce: string;
  signature: string;
  expiresAt: number;
}

interface TestClient {
  readonly app: QuantAiServerInstance;
  readonly baseUrl: string;
  token(tenantId: string, ownerId: string): string;
  call(
    pathName: string,
    opts?: { method?: string; token?: string; body?: unknown; headers?: Record<string, string> },
  ): Promise<Response>;
}

async function startApp(options: Parameters<typeof createQuantAiServer>[0] = {}): Promise<TestClient> {
  const app = createQuantAiServer(options);
  const info = await app.listen(0, '127.0.0.1');
  const baseUrl = info.url;
  return {
    app,
    baseUrl,
    token(tenantId, ownerId) {
      return app.muse.issueMuseSessionToken(tenantId, ownerId).token;
    },
    call(pathName, opts = {}) {
      const headers: Record<string, string> = { ...(opts.headers ?? {}) };
      if (opts.token !== undefined) headers.authorization = `Bearer ${opts.token}`;
      if (opts.body !== undefined) headers['content-type'] = 'application/json';
      return fetch(`${baseUrl}${pathName}`, {
        method: opts.method ?? (opts.body === undefined ? 'GET' : 'POST'),
        headers,
        body: opts.body === undefined ? undefined : JSON.stringify(opts.body),
      });
    },
  };
}

const createdDirs: string[] = [];
const originalDataDir = process.env.QUANT_AI_DATA_DIR;
const originalTicketSecret = process.env.QUANT_FREEFALL_TICKET_SECRET;

function useTempDataDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'quant-ai-durability-'));
  createdDirs.push(dir);
  process.env.QUANT_AI_DATA_DIR = dir;
  process.env.QUANT_FREEFALL_TICKET_SECRET = 'wave48b-durability-ticket-secret';
  return dir;
}

afterEach(() => {
  if (originalDataDir === undefined) delete process.env.QUANT_AI_DATA_DIR;
  else process.env.QUANT_AI_DATA_DIR = originalDataDir;
  if (originalTicketSecret === undefined) delete process.env.QUANT_FREEFALL_TICKET_SECRET;
  else process.env.QUANT_FREEFALL_TICKET_SECRET = originalTicketSecret;
});

afterAll(() => {
  for (const dir of createdDirs) {
    try {
      fs.rmSync(dir, { recursive: true, force: true });
    } catch {
      // Best-effort cleanup.
    }
  }
});

describe('Wave 48B — durable FreeFall / Notebook restart persistence', () => {
  it('persists runs, blackbox chain, notebooks/documents and consumed-ticket replay across restart', async () => {
    const dataDir = useTempDataDir();
    const first = await startApp();
    const token = first.token('tenant-persist', 'owner-persist');
    const tokenOther = first.token('tenant-intruder', 'owner-intruder');

    // FreeFall run + ticket issue + consume.
    const runRes = await first.call('/v1/freefall/runs', {
      token,
      body: {
        goal: 'Persist this run across restart',
        tier: 'workspace',
        dropZone: 'cloud_workspace',
        caps: CAPS,
      },
    });
    expect(runRes.status).toBe(201);
    const run = ((await runRes.json()) as { run: RunSnapshot }).run;

    const issueRes = await first.call('/v1/freefall/tickets/issue', {
      token,
      body: {
        runId: run.runId,
        stepId: 'step-persist-1',
        actionKind: 'send',
        toolName: 'mail.send',
        target: 'mailto:ap@vendor.example',
        payload: { to: 'ap@vendor.example', subject: 'Persist' },
        ttlMs: 60_000,
      },
    });
    expect(issueRes.status).toBe(201);
    const ticket = ((await issueRes.json()) as { ticket: TicketShape }).ticket;

    const consumeRes = await first.call('/v1/freefall/tickets/consume', {
      token,
      body: { ticket },
    });
    expect(consumeRes.status).toBe(200);

    // Notebook + document.
    const nbRes = await first.call('/v1/knowledge/notebooks', {
      token,
      body: {
        notebookId: 'nb-durable-1',
        scope: { workspaceId: 'ws-durable', visibility: 'personal' },
      },
    });
    expect(nbRes.status).toBe(201);
    const docRes = await first.call('/v1/knowledge/notebooks/nb-durable-1/documents', {
      token,
      body: {
        workspaceId: 'ws-durable',
        doc: {
          docId: 'doc-durable-1',
          fileName: 'durable.pdf',
          fetchedAtMs: Date.now(),
          pages: [{ page: 1, paragraphs: ['Durability survives process restart.'] }],
        },
      },
    });
    expect(docRes.status).toBe(201);

    // Restart: close the first server/DB, then build a completely new instance
    // from the same QUANT_AI_DATA_DIR.
    await first.app.close();
    expect(fs.existsSync(path.join(dataDir, QUANT_AI_STATE_FILE))).toBe(true);

    const second = await startApp();
    const token2 = second.token('tenant-persist', 'owner-persist');
    const token2Other = second.token('tenant-intruder', 'owner-intruder');

    const nbGet = await second.call(
      '/v1/knowledge/notebooks/nb-durable-1?workspaceId=ws-durable',
      { token: token2 },
    );
    expect(nbGet.status).toBe(200);
    expect(((await nbGet.json()) as { notebook: { notebookId: string; documentCount: number } }).notebook)
      .toMatchObject({ notebookId: 'nb-durable-1', documentCount: 1 });

    const docsList = await second.call(
      '/v1/knowledge/notebooks/nb-durable-1/documents?workspaceId=ws-durable',
      { token: token2 },
    );
    expect(docsList.status).toBe(200);
    const docsBody = (await docsList.json()) as { count: number; documents: Array<{ docId: string }> };
    expect(docsBody.count).toBe(1);
    expect(docsBody.documents[0]?.docId).toBe('doc-durable-1');

    const runGet = await second.call(`/v1/freefall/runs/${run.runId}`, { token: token2 });
    expect(runGet.status).toBe(200);
    const restoredRun = ((await runGet.json()) as { run: RunSnapshot }).run;
    expect(restoredRun.runId).toBe(run.runId);
    expect(restoredRun.status).toBe('running');
    expect(restoredRun.rootHash).toBe(run.rootHash);
    expect(restoredRun.eventCount).toBe(run.eventCount);

    const bbRes = await second.call(`/v1/freefall/runs/${run.runId}/blackbox`, { token: token2 });
    expect(bbRes.status).toBe(200);
    const bbBody = (await bbRes.json()) as {
      rootHash: string;
      records: BlackBoxRecord[];
      verification: { ok: boolean; rootHash: string; length: number };
    };
    expect(bbBody.verification.ok).toBe(true);
    expect(bbBody.verification.rootHash).toBe(bbBody.rootHash);
    expect(verifyBlackBoxChain(bbBody.records).ok).toBe(true);
    expect(bbBody.records.some((r) => r.type === 'run.created')).toBe(true);
    expect(bbBody.records.some((r) => r.type === 'run.started')).toBe(true);

    // Consumed ticket replay cache/nonces persisted across restart -> 409.
    const replay = await second.call('/v1/freefall/tickets/consume', {
      token: token2,
      body: { ticket },
    });
    expect(replay.status).toBe(409);
    expect((await replay.json()) as { error: { code: string } }).toMatchObject({
      error: { code: 'TICKET_REPLAYED' },
    });

    // Cross-tenant consume stays 403, boolean approved:true stays 400.
    const freshIssue = await second.call('/v1/freefall/tickets/issue', {
      token: token2,
      body: {
        runId: run.runId,
        stepId: 'step-persist-2',
        actionKind: 'send',
        toolName: 'mail.send',
        target: 'mailto:ap@vendor.example',
        ttlMs: 60_000,
      },
    });
    expect(freshIssue.status).toBe(201);
    const freshTicket = ((await freshIssue.json()) as { ticket: TicketShape }).ticket;

    const crossTenant = await second.call('/v1/freefall/tickets/consume', {
      token: token2Other,
      body: { ticket: freshTicket },
    });
    expect(crossTenant.status).toBe(403);
    expect((await crossTenant.json()) as { error: { code: string } }).toMatchObject({
      error: { code: 'TICKET_FORBIDDEN' },
    });

    const booleanApproval = await second.call('/v1/freefall/tickets/consume', {
      token: token2,
      body: { approved: true },
    });
    expect(booleanApproval.status).toBe(400);
    expect((await booleanApproval.json()) as { error: { code: string } }).toMatchObject({
      error: { code: 'TICKET_INVALID' },
    });

    // Sanity: unused intruder token variable still valid session.
    expect(tokenOther.length).toBeGreaterThan(0);
    await second.app.close();
  });

  it('keeps ticket expiry (410) and ripcord revocations (403) after restart', async () => {
    useTempDataDir();
    let clock = 1_800_000_000_000;
    const first = await startApp({ now: () => new Date(clock) });
    const token = first.token('tenant-expiry', 'owner-expiry');

    const runA = ((await (
      await first.call('/v1/freefall/runs', {
        token,
        body: { goal: 'Expiry run', tier: 'workspace', dropZone: 'cloud_workspace', caps: CAPS },
      })
    ).json()) as { run: RunSnapshot }).run;
    const issueA = await first.call('/v1/freefall/tickets/issue', {
      token,
      body: {
        runId: runA.runId,
        stepId: 's-exp',
        actionKind: 'send',
        toolName: 'mail.send',
        target: 'mailto:ap@vendor.example',
        ttlMs: 5_000,
      },
    });
    expect(issueA.status).toBe(201);
    const ticketA = ((await issueA.json()) as { ticket: TicketShape }).ticket;

    const runB = ((await (
      await first.call('/v1/freefall/runs', {
        token,
        body: { goal: 'Revoked run', tier: 'workspace', dropZone: 'cloud_workspace', caps: CAPS },
      })
    ).json()) as { run: RunSnapshot }).run;
    const issueB = await first.call('/v1/freefall/tickets/issue', {
      token,
      body: {
        runId: runB.runId,
        stepId: 's-rev',
        actionKind: 'send',
        toolName: 'mail.send',
        target: 'mailto:ap@vendor.example',
        ttlMs: 60_000,
      },
    });
    expect(issueB.status).toBe(201);
    const ticketB = ((await issueB.json()) as { ticket: TicketShape }).ticket;
    const ripcord = await first.call(`/v1/freefall/runs/${runB.runId}/ripcord`, {
      token,
      body: { reason: 'persisted revoke' },
    });
    expect(ripcord.status).toBe(200);

    await first.app.close();
    clock += 10_000;

    const second = await startApp({ now: () => new Date(clock) });
    const token2 = second.token('tenant-expiry', 'owner-expiry');

    const expired = await second.call('/v1/freefall/tickets/consume', {
      token: token2,
      body: { ticket: ticketA },
    });
    expect(expired.status).toBe(410);
    expect((await expired.json()) as { error: { code: string } }).toMatchObject({
      error: { code: 'TICKET_EXPIRED' },
    });

    const revoked = await second.call('/v1/freefall/tickets/consume', {
      token: token2,
      body: { ticket: ticketB },
    });
    expect(revoked.status).toBe(403);
    expect((await revoked.json()) as { error: { code: string } }).toMatchObject({
      error: { code: 'TICKET_REVOKED' },
    });

    const killedRun = await second.call(`/v1/freefall/runs/${runB.runId}`, { token: token2 });
    expect(killedRun.status).toBe(200);
    expect(((await killedRun.json()) as { run: RunSnapshot }).run.status).toBe('killed');

    await second.app.close();
  });
});
