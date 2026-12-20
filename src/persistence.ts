// ============================================================================
// QuantAI — Durable persistence layer (node:sqlite, zero runtime deps)
// ----------------------------------------------------------------------------
// All durable state lives in one SQLite database under QUANT_AI_DATA_DIR
// (`quant-ai-state.sqlite`). When no data dir is configured the store opens an
// in-memory SQLite database, preserving isolated ephemeral behavior for tests
// and local studio runs.
//
// Namespaces:
//   freefall_run       -> key runId          -> PersistedFreeFallRunState
//   freefall_tickets   -> key "v1"           -> FreeFallTicketServiceState
//   knowledge_notebook -> key tenant::notebookId -> PersistedNotebookState
// ============================================================================

import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import type { FreeFallTicketPersistence, FreeFallTicketServiceState } from './freefall/policy-gate.js';
import type { FreeFallRunPersistence, PersistedFreeFallRunState } from './freefall/http-routes.js';
import type { NotebookStatePersistence, PersistedNotebookState } from './knowledge/notebook-service.js';

const DDL = `
CREATE TABLE IF NOT EXISTS quant_ai_state (
  namespace TEXT NOT NULL,
  key TEXT NOT NULL,
  value TEXT NOT NULL,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (namespace, key)
);
`;

export const QUANT_AI_STATE_FILE = 'quant-ai-state.sqlite';

const NS_RUNS = 'freefall_run';
const NS_TICKETS = 'freefall_tickets';
const NS_NOTEBOOKS = 'knowledge_notebook';
const TICKETS_KEY = 'v1';

export interface QuantAiDataStoreOptions {
  /** Explicit data directory; defaults to env QUANT_AI_DATA_DIR. Empty -> in-memory. */
  readonly dataDir?: string;
}

interface StateRow {
  readonly key: string;
  readonly value: string;
}

export class QuantAiDataStore {
  /** Resolved on-disk data dir, or null when running in-memory. */
  public readonly dataDir: string | null;
  /** SQLite database path, or ':memory:'. */
  public readonly dbPath: string;

  private readonly db: DatabaseSync;
  private closed = false;

  constructor(options: QuantAiDataStoreOptions = {}) {
    const configuredRaw = options.dataDir !== undefined ? options.dataDir : process.env.QUANT_AI_DATA_DIR;
    const configured = typeof configuredRaw === 'string' ? configuredRaw.trim() : '';
    if (configured.length > 0) {
      this.dataDir = path.resolve(configured);
      fs.mkdirSync(this.dataDir, { recursive: true, mode: 0o700 });
      this.dbPath = path.join(this.dataDir, QUANT_AI_STATE_FILE);
    } else {
      this.dataDir = null;
      this.dbPath = ':memory:';
    }

    this.db = new DatabaseSync(this.dbPath);
    if (this.dataDir !== null) {
      this.db.exec('PRAGMA journal_mode = DELETE; PRAGMA synchronous = FULL; PRAGMA busy_timeout = 5000;');
    }
    this.db.exec(DDL);
  }

  private assertOpen(): void {
    if (this.closed) {
      throw new Error('QuantAiDataStore is closed');
    }
  }

  public get<T>(namespace: string, key: string): T | undefined {
    this.assertOpen();
    const statement = this.db.prepare('SELECT value FROM quant_ai_state WHERE namespace = ? AND key = ?');
    const row = statement.get(namespace, key) as { readonly value?: unknown } | undefined;
    if (row === undefined || typeof row.value !== 'string') return undefined;
    return JSON.parse(row.value) as T;
  }

  public list<T>(namespace: string): Array<{ readonly key: string; readonly value: T }> {
    this.assertOpen();
    const statement = this.db.prepare('SELECT key, value FROM quant_ai_state WHERE namespace = ? ORDER BY key');
    const rows = statement.all(namespace) as unknown as StateRow[];
    return rows.map((row) => ({ key: row.key, value: JSON.parse(row.value) as T }));
  }

  public set(namespace: string, key: string, value: unknown): void {
    this.assertOpen();
    const statement = this.db.prepare(
      `INSERT INTO quant_ai_state (namespace, key, value, updated_at)
       VALUES (?, ?, ?, ?)
       ON CONFLICT(namespace, key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
    );
    statement.run(namespace, key, JSON.stringify(value), Date.now());
  }

  public delete(namespace: string, key: string): void {
    this.assertOpen();
    const statement = this.db.prepare('DELETE FROM quant_ai_state WHERE namespace = ? AND key = ?');
    statement.run(namespace, key);
  }

  // -- FreeFall runs ---------------------------------------------------------

  public loadRuns(): readonly PersistedFreeFallRunState[] {
    return this.list<PersistedFreeFallRunState>(NS_RUNS).map((row) => row.value);
  }

  public saveRun(run: PersistedFreeFallRunState): void {
    this.set(NS_RUNS, run.runId, run);
  }

  // -- FreeFall tickets (pending, consumed ids/nonces, revocations) ----------

  public loadTicketState(): FreeFallTicketServiceState | undefined {
    return this.get<FreeFallTicketServiceState>(NS_TICKETS, TICKETS_KEY);
  }

  public saveTicketState(state: FreeFallTicketServiceState): void {
    this.set(NS_TICKETS, TICKETS_KEY, state);
  }

  // -- Knowledge notebooks + documents ---------------------------------------

  public loadNotebooks(): readonly PersistedNotebookState[] {
    return this.list<PersistedNotebookState>(NS_NOTEBOOKS).map((row) => row.value);
  }

  public saveNotebooks(notebooks: readonly PersistedNotebookState[]): void {
    this.assertOpen();
    this.db.exec('BEGIN IMMEDIATE');
    try {
      this.db.prepare('DELETE FROM quant_ai_state WHERE namespace = ?').run(NS_NOTEBOOKS);
      for (const notebook of notebooks) {
        const key = `${notebook.scope.tenantId}::${notebook.notebookId}`;
        this.db
          .prepare(
            `INSERT INTO quant_ai_state (namespace, key, value, updated_at)
             VALUES (?, ?, ?, ?)`,
          )
          .run(NS_NOTEBOOKS, key, JSON.stringify(notebook), Date.now());
      }
      this.db.exec('COMMIT');
    } catch (err) {
      try {
        this.db.exec('ROLLBACK');
      } catch {
        // Transaction already aborted.
      }
      throw err;
    }
  }

  public close(): void {
    if (this.closed) return;
    this.closed = true;
    this.db.close();
  }

  /** Adapter for FreeFall HTTP run storage. */
  public freeFallRunPersistence(): FreeFallRunPersistence {
    return {
      list: () => this.loadRuns(),
      save: (run) => this.saveRun(run),
    };
  }

  /** Adapter for the FreeFall approval ticket service. */
  public freeFallTicketPersistence(): FreeFallTicketPersistence {
    return {
      load: () => this.loadTicketState(),
      save: (state) => this.saveTicketState(state),
    };
  }

  /** Adapter for the Knowledge Notebook service. */
  public notebookPersistence(): NotebookStatePersistence {
    return {
      load: () => this.loadNotebooks(),
      save: (notebooks) => this.saveNotebooks(notebooks),
    };
  }
}
