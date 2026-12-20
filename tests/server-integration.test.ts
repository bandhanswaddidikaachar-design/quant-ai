import os from 'node:os';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createQuantAiServer, type QuantAiServerInstance } from '../src/server.js';

describe('Wave 5D — QuantAI Live HTTP Server Integration (safety, compaction, knowledge, operator)', () => {
  let app: QuantAiServerInstance;
  let baseUrl = '';

  beforeAll(async () => {
    app = createQuantAiServer();
    const info = await app.listen(0, '127.0.0.1');
    baseUrl = info.url;
  });

  afterAll(async () => {
    await app.close();
  });

  it('POST /v1/safety/resolve-path denies traversal with 403 and allows safe relative paths', async () => {
    const bad = await fetch(`${baseUrl}/v1/safety/resolve-path`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ rootDir: os.tmpdir(), path: '../etc/passwd' }),
    });
    expect(bad.status).toBe(403);
    const badJson = (await bad.json()) as { ok: boolean; code: string };
    expect(badJson.ok).toBe(false);
    expect(badJson.code).toBe('TRAVERSAL');

    const ok = await fetch(`${baseUrl}/v1/safety/resolve-path`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ rootDir: os.tmpdir(), path: 'safe-sub/file.txt' }),
    });
    expect(ok.status).toBe(200);
    const okJson = (await ok.json()) as { ok: boolean };
    expect(okJson.ok).toBe(true);
  });

  it('POST /v1/runtime/compact preserves pinned messages within token budget', async () => {
    const res = await fetch(`${baseUrl}/v1/runtime/compact`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        budgetTokens: 50,
        messages: [
          { id: 'sys', role: 'system', content: 'pin me', pinned: true, tokenCount: 20 },
          { id: 'old', role: 'user', content: 'old turn', tokenCount: 25 },
          { id: 'new', role: 'assistant', content: 'recent turn', tokenCount: 25 },
        ],
      }),
    });
    expect(res.status).toBe(200);
    const body = (await res.json()) as { keptMessages: { id: string }[]; summary: { sourceMessageIds: string[] } };
    expect(body.keptMessages.map((m) => m.id)).toEqual(['sys', 'new']);
    expect(body.summary.sourceMessageIds).toEqual(['old']);
  });

  it('serves tenant-scoped Knowledge Notebook create/ingest/query and enforces Operator domain allowlist', async () => {
    const caller = { tenantId: 't-http', userId: 'u-1', workspaceId: 'ws-main' };
    const notebookSession = app.muse.issueMuseSessionToken(caller.tenantId, caller.userId);
    const authHeaders = { authorization: `Bearer ${notebookSession.token}`, 'content-type': 'application/json' };
    const createNb = await fetch(`${baseUrl}/v1/knowledge/notebooks`, {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({
        notebookId: 'nb-live-1',
        scope: { ...caller, visibility: 'personal' },
      }),
    });
    expect(createNb.status).toBe(201);

    const ingest = await fetch(`${baseUrl}/v1/knowledge/notebooks/nb-live-1/documents`, {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({
        caller,
        doc: {
          docId: 'd1',
          fileName: 'spec.md',
          fetchedAtMs: Date.now(),
          pages: [{ page: 1, paragraphs: ['All egress routes via ai.quantrinity.in.'] }],
        },
      }),
    });
    expect(ingest.status).toBe(201);

    const query = await fetch(`${baseUrl}/v1/knowledge/notebooks/nb-live-1/query`, {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({ caller, term: 'quantrinity' }),
    });
    expect(query.status).toBe(200);
    const qBody = (await query.json()) as { unanswerable: boolean; citations: { page: number }[] };
    expect(qBody.unanswerable).toBe(false);
    expect(qBody.citations[0]?.page).toBe(1);

    // Operator session + third-party domain block over HTTP
    const opSess = await fetch(`${baseUrl}/v1/operator/sessions`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ surface: 'browser-qa', tenantId: 't-http', userId: 'u-1' }),
    });
    expect(opSess.status).toBe(201);
    const { session } = (await opSess.json()) as { session: { sessionId: string } };

    const denied = await fetch(`${baseUrl}/v1/operator/actions`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        sessionId: session.sessionId,
        tenantId: 't-http',
        targetAppOrWindow: 'Browser',
        targetUrl: 'https://external.example.com/',
        kind: 'navigate',
        detail: 'blocked third party',
      }),
    });
    expect(denied.status).toBe(403);
  });
});
