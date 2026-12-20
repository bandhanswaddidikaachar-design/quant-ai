import { createHash } from 'node:crypto';

export type KnowledgeErrorCode = 'SCOPE_DENIED' | 'NOTEBOOK_NOT_FOUND' | 'NOTEBOOK_EXISTS' | 'INVALID_SCOPE';

export class KnowledgeError extends Error {
  public readonly code: KnowledgeErrorCode;

  constructor(code: KnowledgeErrorCode, message: string) {
    super(message);
    this.name = 'KnowledgeError';
    this.code = code;
  }
}

export interface NotebookScope {
  readonly tenantId: string;
  readonly userId: string;
  readonly workspaceId: string;
  readonly visibility: 'personal' | 'org';
  readonly orgId?: string;
}

export interface NotebookCaller {
  readonly tenantId: string;
  readonly userId: string;
  readonly workspaceId: string;
  readonly orgId?: string;
}

export interface NotebookSourceDoc {
  readonly docId: string;
  readonly fileName: string;
  readonly fetchedAtMs: number;
  readonly pages: readonly { readonly page: number; readonly paragraphs: readonly string[] }[];
}

export interface PageParagraphCitation {
  readonly docId: string;
  readonly fileName: string;
  readonly page: number;
  readonly paragraph: number;
  readonly excerpt: string;
  readonly sha256: string;
  readonly freshness: 'fresh' | 'stale';
}

export interface CompareMatrixRow {
  readonly topic: string;
  readonly byDocument: Readonly<Record<string, PageParagraphCitation | null>>;
}

export interface NotebookSummary {
  readonly notebookId: string;
  readonly scope: NotebookScope;
  readonly freshnessTtlMs: number;
  readonly documentCount: number;
  readonly cachedEntries: number;
}

interface StoredNotebook {
  readonly notebookId: string;
  readonly scope: NotebookScope;
  readonly freshnessTtlMs: number;
  readonly docs: Map<string, NotebookSourceDoc>;
  readonly derivedCache: Map<string, unknown>;
}

export interface PersistedNotebookState {
  readonly notebookId: string;
  readonly scope: NotebookScope;
  readonly freshnessTtlMs: number;
  readonly docs: readonly NotebookSourceDoc[];
}

export interface NotebookStatePersistence {
  load(): readonly PersistedNotebookState[];
  save(notebooks: readonly PersistedNotebookState[]): void;
}

function publicScope(scope: NotebookScope): NotebookScope {
  return Object.freeze({ ...scope });
}

/**
 * First-party QuantKnowledge Notebook service (SPEC §8.4, PLAN §5.2 H2):
 * - Notebooks keyed strictly by `(tenantId, notebookId)` so no tenant can overwrite another.
 * - Enforces tenantId + workspaceId + personal/org visibility (non-empty orgId required for org).
 * - Multi-document comparison returns a claim/source matrix; deletion cascades caches.
 */
export class KnowledgeNotebookService {
  private readonly notebooks = new Map<string, StoredNotebook>();
  private readonly now: () => number;
  private readonly persistence?: NotebookStatePersistence;

  constructor(options: { now?: () => number; persistence?: NotebookStatePersistence } = {}) {
    this.now = options.now ?? (() => Date.now());
    this.persistence = options.persistence;
    for (const persisted of this.persistence?.load() ?? []) {
      if (
        persisted === null ||
        typeof persisted !== 'object' ||
        typeof persisted.notebookId !== 'string' ||
        persisted.scope === null ||
        typeof persisted.scope !== 'object' ||
        typeof persisted.scope.tenantId !== 'string' ||
        typeof persisted.scope.userId !== 'string' ||
        typeof persisted.scope.workspaceId !== 'string'
      ) {
        throw new KnowledgeError('INVALID_SCOPE', 'Persisted notebook state is invalid');
      }
      const docs = new Map<string, NotebookSourceDoc>();
      for (const doc of Array.isArray(persisted.docs) ? persisted.docs : []) {
        if (doc !== null && typeof doc === 'object' && typeof doc.docId === 'string') {
          docs.set(doc.docId, doc);
        }
      }
      this.notebooks.set(this.keyOf(persisted.scope.tenantId, persisted.notebookId), {
        notebookId: persisted.notebookId,
        scope: persisted.scope,
        freshnessTtlMs:
          typeof persisted.freshnessTtlMs === 'number' && Number.isFinite(persisted.freshnessTtlMs)
            ? persisted.freshnessTtlMs
            : 7 * 24 * 60 * 60 * 1000,
        docs,
        derivedCache: new Map(),
      });
    }
  }

  private persist(): void {
    if (this.persistence === undefined) return;
    this.persistence.save(
      [...this.notebooks.values()].map((nb) => ({
        notebookId: nb.notebookId,
        scope: nb.scope,
        freshnessTtlMs: nb.freshnessTtlMs,
        docs: [...nb.docs.values()],
      })),
    );
  }

  private keyOf(tenantId: string, notebookId: string): string {
    return `${tenantId}::${notebookId}`;
  }

  createNotebook(params: { notebookId: string; scope: NotebookScope; freshnessTtlMs?: number }): string {
    if (!params.scope.tenantId || !params.scope.userId || !params.scope.workspaceId) {
      throw new KnowledgeError('INVALID_SCOPE', 'tenantId, userId, and workspaceId are mandatory');
    }
    if (params.scope.visibility === 'org' && (!params.scope.orgId || params.scope.orgId.trim() === '')) {
      throw new KnowledgeError('INVALID_SCOPE', 'org visibility requires a non-empty orgId');
    }
    const key = this.keyOf(params.scope.tenantId, params.notebookId);
    if (this.notebooks.has(key)) {
      throw new KnowledgeError('NOTEBOOK_EXISTS', `Notebook "${params.notebookId}" already exists for tenant`);
    }
    this.notebooks.set(key, {
      notebookId: params.notebookId,
      scope: params.scope,
      freshnessTtlMs: params.freshnessTtlMs ?? 7 * 24 * 60 * 60 * 1000,
      docs: new Map(),
      derivedCache: new Map(),
    });
    this.persist();
    return params.notebookId;
  }

  private assertAccess(notebookId: string, caller: NotebookCaller): StoredNotebook {
    const nb = this.notebooks.get(this.keyOf(caller.tenantId, notebookId));
    if (!nb) throw new KnowledgeError('NOTEBOOK_NOT_FOUND', `Notebook "${notebookId}" not found for tenant`);
    if (nb.scope.workspaceId !== caller.workspaceId) {
      throw new KnowledgeError('SCOPE_DENIED', 'Cross-workspace notebook access denied');
    }
    if (nb.scope.visibility === 'personal' && nb.scope.userId !== caller.userId) {
      throw new KnowledgeError('SCOPE_DENIED', 'Personal notebook cannot be read by another user or org query');
    }
    if (nb.scope.visibility === 'org' && (!caller.orgId || nb.scope.orgId !== caller.orgId)) {
      throw new KnowledgeError('SCOPE_DENIED', 'Org notebook requires matching non-empty orgId');
    }
    return nb;
  }

  ingestDocument(notebookId: string, caller: NotebookCaller, doc: NotebookSourceDoc): void {
    const nb = this.assertAccess(notebookId, caller);
    nb.docs.set(doc.docId, doc);
    nb.derivedCache.clear();
    this.persist();
  }

  query(notebookId: string, caller: NotebookCaller, term: string): {
    readonly unanswerable: boolean;
    readonly citations: readonly PageParagraphCitation[];
  } {
    const nb = this.assertAccess(notebookId, caller);
    const needle = term.toLowerCase();
    const citations: PageParagraphCitation[] = [];

    for (const doc of nb.docs.values()) {
      const freshness: 'fresh' | 'stale' =
        this.now() - doc.fetchedAtMs > nb.freshnessTtlMs ? 'stale' : 'fresh';
      for (const p of doc.pages) {
        p.paragraphs.forEach((para, idx) => {
          if (para.toLowerCase().includes(needle)) {
            citations.push({
              docId: doc.docId,
              fileName: doc.fileName,
              page: p.page,
              paragraph: idx + 1,
              excerpt: para,
              sha256: createHash('sha256').update(para, 'utf8').digest('hex'),
              freshness,
            });
          }
        });
      }
    }

    const res = { unanswerable: citations.length === 0, citations };
    nb.derivedCache.set(`q:${needle}`, res);
    return res;
  }

  compareDocuments(
    notebookId: string,
    caller: NotebookCaller,
    topics: readonly string[],
  ): readonly CompareMatrixRow[] {
    const nb = this.assertAccess(notebookId, caller);
    return topics.map((topic) => {
      const byDocument: Record<string, PageParagraphCitation | null> = {};
      for (const doc of nb.docs.values()) {
        const freshness: 'fresh' | 'stale' =
          this.now() - doc.fetchedAtMs > nb.freshnessTtlMs ? 'stale' : 'fresh';
        let found: PageParagraphCitation | null = null;
        for (const p of doc.pages) {
          for (let i = 0; i < p.paragraphs.length; i += 1) {
            const para = p.paragraphs[i]!;
            if (para.toLowerCase().includes(topic.toLowerCase())) {
              found = {
                docId: doc.docId,
                fileName: doc.fileName,
                page: p.page,
                paragraph: i + 1,
                excerpt: para,
                sha256: createHash('sha256').update(para, 'utf8').digest('hex'),
                freshness,
              };
              break;
            }
          }
          if (found) break;
        }
        byDocument[doc.docId] = found;
      }
      return { topic, byDocument };
    });
  }

  deleteDocument(notebookId: string, caller: NotebookCaller, docId: string): boolean {
    const nb = this.assertAccess(notebookId, caller);
    const removed = nb.docs.delete(docId);
    nb.derivedCache.clear();
    if (removed) this.persist();
    return removed;
  }

  cachedEntryCount(notebookId: string, caller: NotebookCaller): number {
    const nb = this.assertAccess(notebookId, caller);
    return nb.derivedCache.size;
  }

  private canAccess(nb: StoredNotebook, caller: NotebookCaller): boolean {
    if (nb.scope.tenantId !== caller.tenantId) return false;
    if (nb.scope.workspaceId !== caller.workspaceId) return false;
    if (nb.scope.visibility === 'personal') return nb.scope.userId === caller.userId;
    return Boolean(caller.orgId) && nb.scope.orgId === caller.orgId;
  }

  private summaryOf(nb: StoredNotebook): NotebookSummary {
    return Object.freeze({
      notebookId: nb.notebookId,
      scope: publicScope(nb.scope),
      freshnessTtlMs: nb.freshnessTtlMs,
      documentCount: nb.docs.size,
      cachedEntries: nb.derivedCache.size,
    });
  }

  /** Lists notebooks the caller is allowed to access (tenant + workspace + visibility). */
  listNotebooks(caller: NotebookCaller): readonly NotebookSummary[] {
    const out: NotebookSummary[] = [];
    for (const nb of this.notebooks.values()) {
      if (this.canAccess(nb, caller)) out.push(this.summaryOf(nb));
    }
    return Object.freeze(out);
  }

  /** Returns one notebook summary if the caller is allowed to access it. */
  getNotebook(notebookId: string, caller: NotebookCaller): NotebookSummary {
    const nb = this.assertAccess(notebookId, caller);
    return this.summaryOf(nb);
  }

  /** Lists source documents in a notebook, newest metadata as stored. */
  listDocuments(notebookId: string, caller: NotebookCaller): readonly NotebookSourceDoc[] {
    const nb = this.assertAccess(notebookId, caller);
    return Object.freeze([...nb.docs.values()]);
  }
}
