import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createQuantAiServer, type QuantAiServerInstance } from '../../src/server.js';

describe('Wave 48A — Knowledge Notebooks live authenticated HTTP routes', () => {
  let app: QuantAiServerInstance;
  let baseUrl = '';
  let tokenA = '';
  let tokenA2 = '';
  let tokenB = '';

  beforeAll(async () => {
    app = createQuantAiServer();
    const info = await app.listen(0, '127.0.0.1');
    baseUrl = info.url;
    tokenA = app.muse.issueMuseSessionToken('tenant-k', 'user-1').token;
    tokenA2 = app.muse.issueMuseSessionToken('tenant-k', 'user-2').token;
    tokenB = app.muse.issueMuseSessionToken('tenant-other', 'user-9').token;
  });

  afterAll(async () => {
    await app.close();
  });

  function call(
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

  const doc = {
    docId: 'd1',
    fileName: 'q1-report.pdf',
    fetchedAtMs: Date.now(),
    pages: [{ page: 2, paragraphs: ['Intro paragraph.', 'Revenue grew 24% YoY.'] }],
  };

  it('requires a valid session token', async () => {
    expect((await call('/v1/knowledge/notebooks')).status).toBe(401);
    expect((await call('/v1/knowledge/notebooks', { token: 'nope' })).status).toBe(401);
    expect(
      (await call('/v1/knowledge/notebooks', {
        body: { notebookId: 'x', scope: { workspaceId: 'ws', visibility: 'personal' } },
      })).status,
    ).toBe(401);
  });

  it('creates, lists, gets, ingests and queries a personal notebook scoped by token identity', async () => {
    const created = await call('/v1/knowledge/notebooks', {
      token: tokenA,
      body: {
        notebookId: 'nb-live-auth-1',
        scope: { workspaceId: 'ws-main', visibility: 'personal' },
      },
    });
    expect(created.status).toBe(201);
    expect(await created.json()).toEqual({ notebookId: 'nb-live-auth-1' });

    const duplicate = await call('/v1/knowledge/notebooks', {
      token: tokenA,
      body: {
        notebookId: 'nb-live-auth-1',
        scope: { workspaceId: 'ws-main', visibility: 'personal' },
      },
    });
    expect(duplicate.status).toBe(409);

    const list = await call('/v1/knowledge/notebooks?workspaceId=ws-main', { token: tokenA });
    expect(list.status).toBe(200);
    const listBody = (await list.json()) as {
      notebooks: Array<{ notebookId: string; documentCount: number; scope: { tenantId: string; userId: string } }>;
      count: number;
    };
    expect(listBody.count).toBe(1);
    expect(listBody.notebooks[0]).toMatchObject({
      notebookId: 'nb-live-auth-1',
      documentCount: 0,
      scope: { tenantId: 'tenant-k', userId: 'user-1' },
    });

    const one = await call('/v1/knowledge/notebooks/nb-live-auth-1?workspaceId=ws-main', { token: tokenA });
    expect(one.status).toBe(200);
    expect(((await one.json()) as { notebook: { notebookId: string } }).notebook.notebookId).toBe('nb-live-auth-1');

    const ingest = await call('/v1/knowledge/notebooks/nb-live-auth-1/documents', {
      token: tokenA,
      body: { workspaceId: 'ws-main', doc },
    });
    expect(ingest.status).toBe(201);

    const docs = await call('/v1/knowledge/notebooks/nb-live-auth-1/documents?workspaceId=ws-main', { token: tokenA });
    expect(docs.status).toBe(200);
    expect(((await docs.json()) as { count: number }).count).toBe(1);

    const query = await call('/v1/knowledge/notebooks/nb-live-auth-1/query', {
      token: tokenA,
      body: { workspaceId: 'ws-main', term: 'Revenue' },
    });
    expect(query.status).toBe(200);
    const answer = (await query.json()) as {
      unanswerable: boolean;
      citations: Array<{ docId: string; page: number; paragraph: number }>;
    };
    expect(answer.unanswerable).toBe(false);
    expect(answer.citations[0]).toMatchObject({ docId: 'd1', page: 2, paragraph: 2 });
  });

  it('isolates tenants, users and workspaces', async () => {
    // Different tenant cannot see or query tenant-k's notebook.
    const crossTenant = await call('/v1/knowledge/notebooks/nb-live-auth-1/query?workspaceId=ws-main', {
      token: tokenB,
      body: { workspaceId: 'ws-main', term: 'Revenue' },
    });
    expect(crossTenant.status).toBe(404);
    expect((await crossTenant.json()) as { error: { code: string } }).toMatchObject({
      error: { code: 'NOTEBOOK_NOT_FOUND' },
    });

    // Same tenant, different user: personal notebook is denied and hidden from list.
    const otherUserQuery = await call('/v1/knowledge/notebooks/nb-live-auth-1/query?workspaceId=ws-main', {
      token: tokenA2,
      body: { workspaceId: 'ws-main', term: 'Revenue' },
    });
    expect(otherUserQuery.status).toBe(403);
    const otherList = (await (
      await call('/v1/knowledge/notebooks?workspaceId=ws-main', { token: tokenA2 })
    ).json()) as { count: number };
    expect(otherList.count).toBe(0);

    // Same tenant/user but different workspace is denied.
    const crossWorkspace = await call('/v1/knowledge/notebooks/nb-live-auth-1/query', {
      token: tokenA,
      body: { workspaceId: 'ws-other', term: 'Revenue' },
    });
    expect(crossWorkspace.status).toBe(403);
  });

  it('rejects asserted identity/scope that disagrees with the session', async () => {
    const badScopeTenant = await call('/v1/knowledge/notebooks', {
      token: tokenA,
      body: {
        notebookId: 'nb-bad-1',
        scope: { tenantId: 'tenant-other', userId: 'user-1', workspaceId: 'ws-main', visibility: 'personal' },
      },
    });
    expect(badScopeTenant.status).toBe(403);

    const badScopeUser = await call('/v1/knowledge/notebooks', {
      token: tokenA,
      body: {
        notebookId: 'nb-bad-2',
        scope: { tenantId: 'tenant-k', userId: 'user-2', workspaceId: 'ws-main', visibility: 'personal' },
      },
    });
    expect(badScopeUser.status).toBe(403);

    const badCaller = await call('/v1/knowledge/notebooks/nb-live-auth-1/query', {
      token: tokenA,
      body: {
        workspaceId: 'ws-main',
        caller: { tenantId: 'tenant-k', userId: 'user-2', workspaceId: 'ws-main' },
        term: 'Revenue',
      },
    });
    expect(badCaller.status).toBe(403);
  });

  it('validates scope and supports org notebooks with org visibility', async () => {
    const noOrg = await call('/v1/knowledge/notebooks', {
      token: tokenA,
      body: { notebookId: 'nb-bad-org', scope: { workspaceId: 'ws-main', visibility: 'org' } },
    });
    expect(noOrg.status).toBe(400);

    const badVisibility = await call('/v1/knowledge/notebooks', {
      token: tokenA,
      body: { notebookId: 'nb-bad-vis', scope: { workspaceId: 'ws-main', visibility: 'public' } },
    });
    expect(badVisibility.status).toBe(400);

    const orgCreate = await call('/v1/knowledge/notebooks', {
      token: tokenA,
      body: {
        notebookId: 'nb-org-1',
        scope: { workspaceId: 'ws-main', visibility: 'org', orgId: 'org-1' },
      },
    });
    expect(orgCreate.status).toBe(201);

    // Another user in the same org+workspace can list and query the org notebook.
    const orgList = (await (
      await call('/v1/knowledge/notebooks?workspaceId=ws-main&orgId=org-1', { token: tokenA2 })
    ).json()) as { notebooks: Array<{ notebookId: string }>; count: number };
    expect(orgList.notebooks.some((n) => n.notebookId === 'nb-org-1')).toBe(true);

    const orgIngest = await call('/v1/knowledge/notebooks/nb-org-1/documents', {
      token: tokenA,
      body: { workspaceId: 'ws-main', orgId: 'org-1', doc: { ...doc, docId: 'org-doc' } },
    });
    expect(orgIngest.status).toBe(201);
    const orgQuery = await call('/v1/knowledge/notebooks/nb-org-1/query', {
      token: tokenA2,
      body: { workspaceId: 'ws-main', orgId: 'org-1', term: 'Revenue' },
    });
    expect(orgQuery.status).toBe(200);
    expect(((await orgQuery.json()) as { unanswerable: boolean }).unanswerable).toBe(false);

    // Without matching orgId, access is denied.
    const noOrgQuery = await call('/v1/knowledge/notebooks/nb-org-1/query', {
      token: tokenA2,
      body: { workspaceId: 'ws-main', workspaceId2: 'x', term: 'Revenue' },
    });
    expect(noOrgQuery.status).toBe(403);
  });
});
