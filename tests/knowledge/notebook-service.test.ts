import { describe, expect, it } from 'vitest';
import { KnowledgeNotebookService } from '../../src/knowledge/notebook-service.js';

describe('Phase 4 H2 — QuantKnowledge Notebook Service', () => {
  it('keys notebooks per tenant, enforces workspace & org scope, labels staleness, builds compare matrix, and cascades deletion', () => {
    let clock = 1_000_000_000;
    const svc = new KnowledgeNotebookService({ now: () => clock });
    const owner = { tenantId: 't1', userId: 'u-alice', workspaceId: 'ws-res', orgId: 'org-1' };
    const otherWorkspace = { tenantId: 't1', userId: 'u-alice', workspaceId: 'ws-personal', orgId: 'org-1' };
    const otherUser = { tenantId: 't1', userId: 'u-bob', workspaceId: 'ws-res', orgId: 'org-1' };
    const tenantB = { tenantId: 't2', userId: 'u-eve', workspaceId: 'ws-res', orgId: 'org-2' };

    svc.createNotebook({
      notebookId: 'nb-shared-id',
      scope: { tenantId: 't1', userId: 'u-alice', workspaceId: 'ws-res', visibility: 'personal' },
      freshnessTtlMs: 1000,
    });

    // Tenant B creating the same notebookId does NOT overwrite Tenant A's notebook
    svc.createNotebook({
      notebookId: 'nb-shared-id',
      scope: { tenantId: 't2', userId: 'u-eve', workspaceId: 'ws-res', visibility: 'personal' },
    });

    // Org notebook without orgId is rejected
    expect(() =>
      svc.createNotebook({
        notebookId: 'nb-bad-org',
        scope: { tenantId: 't1', userId: 'u-alice', workspaceId: 'ws-res', visibility: 'org' },
      }),
    ).toThrowError(/non-empty orgId/i);

    svc.ingestDocument('nb-shared-id', owner, {
      docId: 'doc-1',
      fileName: 'q1-report.pdf',
      fetchedAtMs: clock,
      pages: [{ page: 2, paragraphs: ['Intro paragraph.', 'Revenue grew 24% YoY.'] }],
    });
    svc.ingestDocument('nb-shared-id', owner, {
      docId: 'doc-2',
      fileName: 'q2-report.pdf',
      fetchedAtMs: clock - 5000,
      pages: [{ page: 1, paragraphs: ['Revenue grew 31% YoY in Q2.'] }],
    });

    // Personal isolation & workspace isolation
    expect(() => svc.query('nb-shared-id', otherUser, 'Revenue')).toThrowError(/Personal notebook/i);
    expect(() => svc.query('nb-shared-id', otherWorkspace, 'Revenue')).toThrowError(/Cross-workspace/i);
    expect(svc.query('nb-shared-id', tenantB, 'Revenue').unanswerable).toBe(true);

    const ans = svc.query('nb-shared-id', owner, 'Revenue');
    expect(ans.unanswerable).toBe(false);
    expect(ans.citations).toHaveLength(2);
    expect(ans.citations[0]).toMatchObject({ docId: 'doc-1', page: 2, paragraph: 2, freshness: 'fresh' });
    expect(ans.citations[1]).toMatchObject({ docId: 'doc-2', page: 1, paragraph: 1, freshness: 'stale' });
    expect(svc.cachedEntryCount('nb-shared-id', owner)).toBe(1);

    const matrix = svc.compareDocuments('nb-shared-id', owner, ['Revenue', 'UnmentionedTopic']);
    expect(matrix[0]?.byDocument['doc-1']?.page).toBe(2);
    expect(matrix[0]?.byDocument['doc-2']?.page).toBe(1);
    expect(matrix[1]?.byDocument['doc-1']).toBeNull();

    expect(svc.deleteDocument('nb-shared-id', owner, 'doc-1')).toBe(true);
    expect(svc.cachedEntryCount('nb-shared-id', owner)).toBe(0);
    expect(svc.query('nb-shared-id', owner, '24%').unanswerable).toBe(true);
  });
});
