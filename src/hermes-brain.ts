// ============================================================================
// QuantAI — Hermes Memory & Self-Growing Skill Curator
//           (Modeled on NousResearch/hermes-agent, MIT License)
// ============================================================================
//
// CAPABILITIES:
//   1. Strict per-user tenant-isolated memory store (`ownerId` partitioning —
//      ZERO cross-tenant data or IDF statistics leakage).
//   2. Hybrid TF-IDF + token-overlap + tag/topic boost + recency decay recall.
//   3. Explicit user Forget (`forget`) with hard deletion & pointer cleanup.
//   4. Contradiction & supersede tracking via explicit `supersedesId` or
//      canonical `topicKey` replacement (strictly within the same `ownerId`).
//   5. Self-Growing Skill Curator (`learnSkill`, `matchSkills`,
//      `recordSkillOutcome`) with auto-generated Markdown specs and automatic
//      success-boosted ranking.

import { randomUUID } from 'node:crypto';
import { createQuantAiError } from './errors.js';

export type MemoryCategory =
  | 'fact'
  | 'preference'
  | 'episode'
  | 'procedure'
  | 'contact'
  | 'project';

export type MemoryStatus = 'active' | 'superseded';

export interface MemoryRecord {
  readonly id: string;
  readonly ownerId: string;
  readonly content: string;
  readonly category: MemoryCategory;
  readonly tags: readonly string[];
  readonly topicKey?: string;
  readonly importance: number;
  readonly source?: string;
  readonly status: MemoryStatus;
  readonly supersedesId?: string;
  readonly supersededById?: string;
  readonly supersededReason?: string;
  readonly recallCount: number;
  readonly createdAt: string;
  readonly updatedAt: string;
  readonly lastRecalledAt?: string;
  readonly metadata?: Readonly<Record<string, unknown>>;
}

export interface RememberInput {
  readonly ownerId: string;
  readonly content: string;
  readonly category?: MemoryCategory;
  readonly tags?: readonly string[];
  readonly topicKey?: string;
  readonly importance?: number;
  readonly source?: string;
  readonly supersedesId?: string;
  readonly supersededReason?: string;
  readonly metadata?: Record<string, unknown>;
}

export interface RecallInput {
  readonly ownerId: string;
  readonly query: string;
  readonly limit?: number;
  readonly category?: MemoryCategory;
  readonly tags?: readonly string[];
  readonly includeSuperseded?: boolean;
  readonly minScore?: number;
}

export interface RecallScoreBreakdown {
  readonly tfidf: number;
  readonly overlap: number;
  readonly tagBoost: number;
  readonly recency: number;
  readonly importance: number;
}

export interface RecallResult {
  readonly memory: MemoryRecord;
  readonly score: number;
  readonly matchedTerms: readonly string[];
  readonly breakdown: RecallScoreBreakdown;
}

export interface SkillRecord {
  readonly id: string;
  readonly ownerId: string;
  readonly name: string;
  readonly description: string;
  readonly triggers: readonly string[];
  readonly steps: readonly string[];
  readonly toolNames: readonly string[];
  readonly successCount: number;
  readonly failureCount: number;
  readonly version: number;
  readonly markdownSpec: string;
  readonly createdAt: string;
  readonly updatedAt: string;
  readonly lastUsedAt?: string;
}

export interface LearnSkillInput {
  readonly ownerId?: string;
  readonly id?: string;
  readonly name: string;
  readonly description?: string;
  readonly triggers: readonly string[];
  readonly steps: readonly string[];
  readonly toolNames?: readonly string[];
  readonly markdownSpec?: string;
  readonly successCount?: number;
  readonly succeeded?: boolean;
}

export interface MatchSkillsInput {
  readonly ownerId?: string;
  readonly query: string;
  readonly limit?: number;
  readonly toolFilter?: readonly string[];
}

export interface SkillMatchResult {
  readonly skill: SkillRecord;
  readonly score: number;
  readonly baseRelevance: number;
  readonly successMultiplier: number;
  readonly matchedTriggers: readonly string[];
}

export interface HermesMemoryAndSkillsOptions {
  /** Clock provider for deterministic testing (default: () => new Date()) */
  readonly now?: () => Date;
  /** Recency decay half-life in hours (default: 168h = 7 days) */
  readonly recencyHalfLifeHours?: number;
}

interface MutableMemoryRecord {
  id: string;
  ownerId: string;
  content: string;
  category: MemoryCategory;
  tags: string[];
  topicKey?: string;
  importance: number;
  source?: string;
  status: MemoryStatus;
  supersedesId?: string;
  supersededById?: string;
  supersededReason?: string;
  recallCount: number;
  createdAt: string;
  updatedAt: string;
  lastRecalledAt?: string;
  metadata?: Record<string, unknown>;
}

interface MutableSkillRecord {
  id: string;
  ownerId: string;
  name: string;
  description: string;
  triggers: string[];
  steps: string[];
  toolNames: string[];
  successCount: number;
  failureCount: number;
  version: number;
  markdownSpec: string;
  createdAt: string;
  updatedAt: string;
  lastUsedAt?: string;
}

const VALID_CATEGORIES: ReadonlySet<string> = new Set<MemoryCategory>([
  'fact',
  'preference',
  'episode',
  'procedure',
  'contact',
  'project',
]);

const STOP_WORDS: ReadonlySet<string> = new Set([
  'a',
  'an',
  'and',
  'are',
  'as',
  'at',
  'be',
  'by',
  'for',
  'from',
  'has',
  'have',
  'in',
  'is',
  'it',
  'of',
  'on',
  'or',
  'that',
  'the',
  'this',
  'to',
  'was',
  'were',
  'will',
  'with',
]);

function assertOwnerId(ownerId: string | undefined, fallback?: string): string {
  const candidate = (ownerId ?? fallback ?? '').trim();
  if (candidate.length === 0) {
    throw createQuantAiError('ownerId must be a non-empty string', 400, 'INVALID_REQUEST');
  }
  return candidate;
}

function normalizeToken(raw: string): string {
  let token = raw.toLowerCase().trim();
  if (token.length > 5 && token.endsWith('ing')) {
    token = token.slice(0, -3);
  } else if (token.length > 4 && token.endsWith('ed')) {
    token = token.slice(0, -2);
  } else if (token.length > 4 && token.endsWith('es')) {
    token = token.slice(0, -2);
  } else if (token.length > 3 && token.endsWith('s') && !token.endsWith('ss')) {
    token = token.slice(0, -1);
  }
  return token;
}

export function tokenizeText(text: string): string[] {
  const rawTokens = text
    .toLowerCase()
    .replace(/[^a-z0-9_@-]+/g, ' ')
    .split(/\s+/)
    .filter((t) => t.length >= 2);

  const result: string[] = [];
  for (const raw of rawTokens) {
    if (STOP_WORDS.has(raw)) continue;
    const stemmed = normalizeToken(raw);
    if (stemmed.length >= 2 && !STOP_WORDS.has(stemmed)) {
      result.push(stemmed);
    }
  }
  return result;
}

function dedupeStrings(values: readonly string[] | undefined): string[] {
  if (!values || values.length === 0) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const v of values) {
    const trimmed = v.trim();
    if (trimmed.length === 0) continue;
    const key = trimmed.toLowerCase();
    if (!seen.has(key)) {
      seen.add(key);
      out.push(trimmed);
    }
  }
  return out;
}

function buildSkillMarkdownSpec(skill: {
  name: string;
  description: string;
  triggers: readonly string[];
  steps: readonly string[];
  toolNames: readonly string[];
  version: number;
}): string {
  const lines: string[] = [
    `# ${skill.name}`,
    '',
    skill.description.length > 0 ? skill.description : `Reusable Quanty skill (v${skill.version}).`,
    '',
    '## Triggers',
    ...(skill.triggers.length > 0 ? skill.triggers.map((t) => `- ${t}`) : ['- (manual)']),
    '',
    '## Tools',
    ...(skill.toolNames.length > 0 ? skill.toolNames.map((t) => `- \`${t}\``) : ['- (none)']),
    '',
    '## Steps',
    ...(skill.steps.length > 0
      ? skill.steps.map((s, idx) => `${idx + 1}. ${s}`)
      : ['1. Execute skill workflow.']),
  ];
  return lines.join('\n');
}

function freezeMemory(record: MutableMemoryRecord): MemoryRecord {
  return Object.freeze({
    id: record.id,
    ownerId: record.ownerId,
    content: record.content,
    category: record.category,
    tags: Object.freeze([...record.tags]),
    ...(record.topicKey !== undefined ? { topicKey: record.topicKey } : {}),
    importance: record.importance,
    ...(record.source !== undefined ? { source: record.source } : {}),
    status: record.status,
    ...(record.supersedesId !== undefined ? { supersedesId: record.supersedesId } : {}),
    ...(record.supersededById !== undefined ? { supersededById: record.supersededById } : {}),
    ...(record.supersededReason !== undefined ? { supersededReason: record.supersededReason } : {}),
    recallCount: record.recallCount,
    createdAt: record.createdAt,
    updatedAt: record.updatedAt,
    ...(record.lastRecalledAt !== undefined ? { lastRecalledAt: record.lastRecalledAt } : {}),
    ...(record.metadata !== undefined ? { metadata: Object.freeze({ ...record.metadata }) } : {}),
  });
}

function freezeSkill(record: MutableSkillRecord): SkillRecord {
  return Object.freeze({
    id: record.id,
    ownerId: record.ownerId,
    name: record.name,
    description: record.description,
    triggers: Object.freeze([...record.triggers]),
    steps: Object.freeze([...record.steps]),
    toolNames: Object.freeze([...record.toolNames]),
    successCount: record.successCount,
    failureCount: record.failureCount,
    version: record.version,
    markdownSpec: record.markdownSpec,
    createdAt: record.createdAt,
    updatedAt: record.updatedAt,
    ...(record.lastUsedAt !== undefined ? { lastUsedAt: record.lastUsedAt } : {}),
  });
}

/**
 * HermesMemoryAndSkills — strict per-tenant personal memory & self-growing
 * modular skill curator for Quanty Personal AI OS.
 */
export class HermesMemoryAndSkills {
  private readonly now: () => Date;
  private readonly recencyHalfLifeHours: number;

  // Strictly partitioned by ownerId first — guarantees zero cross-tenant bleed.
  private readonly memoriesByOwner = new Map<string, Map<string, MutableMemoryRecord>>();
  private readonly skillsByOwner = new Map<string, Map<string, MutableSkillRecord>>();

  constructor(options: HermesMemoryAndSkillsOptions = {}) {
    this.now = options.now ?? (() => new Date());
    this.recencyHalfLifeHours = options.recencyHalfLifeHours ?? 168;
  }

  private getOwnerMemoryBucket(ownerId: string, create = false): Map<string, MutableMemoryRecord> | undefined {
    let bucket = this.memoriesByOwner.get(ownerId);
    if (!bucket && create) {
      bucket = new Map<string, MutableMemoryRecord>();
      this.memoriesByOwner.set(ownerId, bucket);
    }
    return bucket;
  }

  private getOwnerSkillBucket(ownerId: string, create = false): Map<string, MutableSkillRecord> | undefined {
    let bucket = this.skillsByOwner.get(ownerId);
    if (!bucket && create) {
      bucket = new Map<string, MutableSkillRecord>();
      this.skillsByOwner.set(ownerId, bucket);
    }
    return bucket;
  }

  // ==========================================================================
  // 1. Tenant-Isolated Memory Store + Contradiction/Supersede Tracking
  // ==========================================================================

  public remember(input: RememberInput): MemoryRecord {
    const ownerId = assertOwnerId(input.ownerId);
    const content = typeof input.content === 'string' ? input.content.trim() : '';
    if (content.length === 0) {
      throw createQuantAiError('Memory content must be a non-empty string', 400, 'INVALID_REQUEST');
    }

    const category: MemoryCategory = input.category ?? 'fact';
    if (!VALID_CATEGORIES.has(category)) {
      throw createQuantAiError(`Invalid memory category "${String(category)}"`, 400, 'INVALID_REQUEST');
    }

    const importance = input.importance ?? 0.6;
    if (typeof importance !== 'number' || Number.isNaN(importance) || importance < 0 || importance > 1) {
      throw createQuantAiError('importance must be a number between 0 and 1', 400, 'INVALID_REQUEST');
    }

    const topicKey =
      typeof input.topicKey === 'string' && input.topicKey.trim().length > 0
        ? input.topicKey.trim().toLowerCase()
        : undefined;

    const bucket = this.getOwnerMemoryBucket(ownerId, true)!;
    const timestamp = this.now().toISOString();
    const id = `mem_${randomUUID()}`;

    const toSupersede: MutableMemoryRecord[] = [];

    // Explicit supersede (strictly validated within the SAME ownerId bucket!)
    if (input.supersedesId !== undefined) {
      const targetId = input.supersedesId.trim();
      const target = bucket.get(targetId);
      if (!target) {
        throw createQuantAiError(
          `Memory "${targetId}" not found for owner "${ownerId}"`,
          404,
          'NOT_FOUND',
        );
      }
      toSupersede.push(target);
    }

    // Automatic contradiction / supersede detection on matching canonical topicKey
    if (topicKey !== undefined) {
      const normalizedNew = content.toLowerCase();
      for (const existing of bucket.values()) {
        if (
          existing.status === 'active' &&
          existing.topicKey === topicKey &&
          existing.content.toLowerCase() !== normalizedNew &&
          !toSupersede.includes(existing)
        ) {
          toSupersede.push(existing);
        }
      }
    }

    const primarySuperseded = toSupersede[0];
    const record: MutableMemoryRecord = {
      id,
      ownerId,
      content,
      category,
      tags: dedupeStrings(input.tags),
      ...(topicKey !== undefined ? { topicKey } : {}),
      importance,
      ...(input.source !== undefined && input.source.trim().length > 0
        ? { source: input.source.trim() }
        : {}),
      status: 'active',
      ...(primarySuperseded !== undefined ? { supersedesId: primarySuperseded.id } : {}),
      recallCount: 0,
      createdAt: timestamp,
      updatedAt: timestamp,
      ...(input.metadata !== undefined ? { metadata: { ...input.metadata } } : {}),
    };

    for (const old of toSupersede) {
      old.status = 'superseded';
      old.supersededById = id;
      old.supersededReason =
        input.supersededReason?.trim() ||
        (topicKey !== undefined
          ? `Contradicted/superseded by newer memory on topicKey "${topicKey}"`
          : 'Explicitly superseded by newer memory');
      old.updatedAt = timestamp;
    }

    bucket.set(id, record);
    return freezeMemory(record);
  }

  public supersede(
    ownerId: string,
    targetMemoryId: string,
    newContent: string,
    options: Omit<RememberInput, 'ownerId' | 'content' | 'supersedesId'> = {},
  ): MemoryRecord {
    const validatedOwner = assertOwnerId(ownerId);
    const existing = this.getOwnerMemoryBucket(validatedOwner)?.get(targetMemoryId);
    if (!existing) {
      throw createQuantAiError(
        `Memory "${targetMemoryId}" not found for owner "${validatedOwner}"`,
        404,
        'NOT_FOUND',
      );
    }

    return this.remember({
      ownerId: validatedOwner,
      content: newContent,
      category: options.category ?? existing.category,
      tags: options.tags ?? existing.tags,
      topicKey: options.topicKey ?? existing.topicKey,
      importance: options.importance ?? existing.importance,
      source: options.source ?? existing.source,
      supersedesId: targetMemoryId,
      supersededReason: options.supersededReason ?? 'Contradicted by updated user knowledge',
      metadata: options.metadata,
    });
  }

  public getMemory(ownerId: string, memoryId: string): MemoryRecord | undefined {
    const validatedOwner = assertOwnerId(ownerId);
    const record = this.getOwnerMemoryBucket(validatedOwner)?.get(memoryId);
    return record ? freezeMemory(record) : undefined;
  }

  public listMemories(
    ownerId: string,
    options: { includeSuperseded?: boolean; category?: MemoryCategory } = {},
  ): MemoryRecord[] {
    const validatedOwner = assertOwnerId(ownerId);
    const bucket = this.getOwnerMemoryBucket(validatedOwner);
    if (!bucket) return [];

    const out: MemoryRecord[] = [];
    for (const record of bucket.values()) {
      if (!options.includeSuperseded && record.status !== 'active') continue;
      if (options.category && record.category !== options.category) continue;
      out.push(freezeMemory(record));
    }
    return out.sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt));
  }

  public getSupersedeChain(ownerId: string, memoryId: string): MemoryRecord[] {
    const validatedOwner = assertOwnerId(ownerId);
    const bucket = this.getOwnerMemoryBucket(validatedOwner);
    if (!bucket) return [];

    let cursor = bucket.get(memoryId);
    if (!cursor) return [];

    // Walk backward to the earliest ancestor in the chain
    const visited = new Set<string>();
    while (cursor.supersedesId && !visited.has(cursor.id)) {
      visited.add(cursor.id);
      const prev = bucket.get(cursor.supersedesId);
      if (!prev) break;
      cursor = prev;
    }

    // Walk forward from oldest to newest
    const chain: MemoryRecord[] = [];
    const seenForward = new Set<string>();
    let forward: MutableMemoryRecord | undefined = cursor;
    while (forward && !seenForward.has(forward.id)) {
      seenForward.add(forward.id);
      chain.push(freezeMemory(forward));
      forward = forward.supersededById ? bucket.get(forward.supersededById) : undefined;
    }
    return chain;
  }

  /**
   * Hybrid TF-IDF + token-overlap + recency recall strictly scoped to `ownerId`.
   */
  public recall(input: RecallInput): RecallResult[] {
    const ownerId = assertOwnerId(input.ownerId);
    const bucket = this.getOwnerMemoryBucket(ownerId);
    if (!bucket || bucket.size === 0) return [];

    const limit = input.limit ?? 10;
    if (!Number.isInteger(limit) || limit < 1) {
      throw createQuantAiError('limit must be a positive integer', 400, 'INVALID_REQUEST');
    }

    const filterTags = new Set((input.tags ?? []).map((t) => t.trim().toLowerCase()).filter(Boolean));
    const candidates: MutableMemoryRecord[] = [];
    for (const record of bucket.values()) {
      if (!input.includeSuperseded && record.status !== 'active') continue;
      if (input.category && record.category !== input.category) continue;
      if (filterTags.size > 0) {
        const recordTagSet = new Set(record.tags.map((t) => t.toLowerCase()));
        let hasAll = true;
        for (const reqTag of filterTags) {
          if (!recordTagSet.has(reqTag)) {
            hasAll = false;
            break;
          }
        }
        if (!hasAll) continue;
      }
      candidates.push(record);
    }

    if (candidates.length === 0) return [];

    const nowMs = this.now().getTime();
    const queryText = (input.query ?? '').trim();
    const queryTokens = tokenizeText(queryText);

    // If empty query, rank by recency + importance
    if (queryTokens.length === 0) {
      const ranked = candidates
        .map((record) => {
          const recency = this.computeRecencyScore(record.updatedAt, nowMs);
          const score = roundScore(0.7 * recency + 0.3 * record.importance);
          return {
            record,
            score,
            matchedTerms: [] as string[],
            breakdown: {
              tfidf: 0,
              overlap: 0,
              tagBoost: 0,
              recency: roundScore(recency),
              importance: roundScore(record.importance),
            },
          };
        })
        .sort((a, b) => b.score - a.score)
        .slice(0, limit);

      return this.finalizeRecallResults(ranked, nowMs);
    }

    // Build strictly per-tenant document tokens & document frequencies (ZERO cross-tenant IDF leak!)
    const docTokenLists = candidates.map((rec) => {
      const combined = [
        rec.content,
        rec.tags.join(' '),
        rec.topicKey ?? '',
        rec.category,
      ].join(' ');
      return tokenizeText(combined);
    });

    const docCount = candidates.length;
    const df = new Map<string, number>();
    for (const tokens of docTokenLists) {
      const unique = new Set(tokens);
      for (const term of unique) {
        df.set(term, (df.get(term) ?? 0) + 1);
      }
    }

    const idf = (term: string): number => Math.log((docCount + 1) / ((df.get(term) ?? 0) + 1)) + 1;

    // Query TF-IDF vector
    const queryTf = new Map<string, number>();
    for (const t of queryTokens) {
      queryTf.set(t, (queryTf.get(t) ?? 0) + 1);
    }
    const queryVec = new Map<string, number>();
    let queryNormSq = 0;
    for (const [term, count] of queryTf.entries()) {
      const weight = (1 + Math.log(count)) * idf(term);
      queryVec.set(term, weight);
      queryNormSq += weight * weight;
    }
    const queryNorm = Math.sqrt(queryNormSq) || 1;
    const uniqueQueryTerms = Array.from(queryTf.keys());
    const minScore = input.minScore ?? 0.01;

    const scored: Array<{
      record: MutableMemoryRecord;
      score: number;
      matchedTerms: string[];
      breakdown: RecallScoreBreakdown;
    }> = [];

    for (let i = 0; i < candidates.length; i += 1) {
      const record = candidates[i]!;
      const docTokens = docTokenLists[i]!;

      const docTf = new Map<string, number>();
      for (const t of docTokens) {
        docTf.set(t, (docTf.get(t) ?? 0) + 1);
      }

      let dot = 0;
      let docNormSq = 0;
      for (const [term, count] of docTf.entries()) {
        const w = (1 + Math.log(count)) * idf(term);
        docNormSq += w * w;
        const qw = queryVec.get(term);
        if (qw !== undefined) {
          dot += qw * w;
        }
      }
      const docNorm = Math.sqrt(docNormSq) || 1;
      const tfidf = dot / (queryNorm * docNorm);

      // Token overlap (exact or prefix match for morphological resilience)
      const matchedTerms: string[] = [];
      for (const qTerm of uniqueQueryTerms) {
        if (docTf.has(qTerm)) {
          matchedTerms.push(qTerm);
          continue;
        }
        if (qTerm.length >= 4) {
          let prefixMatched = false;
          for (const dTerm of docTf.keys()) {
            if (dTerm.startsWith(qTerm) || qTerm.startsWith(dTerm)) {
              prefixMatched = true;
              break;
            }
          }
          if (prefixMatched) {
            matchedTerms.push(qTerm);
          }
        }
      }
      const overlap = uniqueQueryTerms.length > 0 ? matchedTerms.length / uniqueQueryTerms.length : 0;

      // Exact tag / topicKey match boost
      const queryLower = queryText.toLowerCase();
      let tagBoost = 0;
      if (record.topicKey && queryLower.includes(record.topicKey)) {
        tagBoost += 0.15;
      }
      for (const tag of record.tags) {
        if (queryLower.includes(tag.toLowerCase())) {
          tagBoost += 0.1;
          break;
        }
      }

      const lexical = Math.min(1, 0.65 * tfidf + 0.35 * overlap + tagBoost);
      if (lexical <= 0) {
        // Never return completely unrelated memories for a non-empty semantic query
        continue;
      }

      const recency = this.computeRecencyScore(record.updatedAt, nowMs);
      const combinedScore = roundScore(
        0.72 * lexical + 0.18 * recency + 0.1 * record.importance,
      );

      if (combinedScore < minScore) continue;

      scored.push({
        record,
        score: combinedScore,
        matchedTerms,
        breakdown: {
          tfidf: roundScore(tfidf),
          overlap: roundScore(overlap),
          tagBoost: roundScore(tagBoost),
          recency: roundScore(recency),
          importance: roundScore(record.importance),
        },
      });
    }

    scored.sort((a, b) => {
      if (b.score !== a.score) return b.score - a.score;
      return Date.parse(b.record.updatedAt) - Date.parse(a.record.updatedAt);
    });

    return this.finalizeRecallResults(scored.slice(0, limit), nowMs);
  }

  private finalizeRecallResults(
    items: Array<{
      record: MutableMemoryRecord;
      score: number;
      matchedTerms: string[];
      breakdown: RecallScoreBreakdown;
    }>,
    nowMs: number,
  ): RecallResult[] {
    const recalledIso = new Date(nowMs).toISOString();
    return items.map((item) => {
      item.record.recallCount += 1;
      item.record.lastRecalledAt = recalledIso;
      return {
        memory: freezeMemory(item.record),
        score: item.score,
        matchedTerms: Object.freeze([...item.matchedTerms]),
        breakdown: item.breakdown,
      };
    });
  }

  private computeRecencyScore(isoTimestamp: string, nowMs: number): number {
    const tsMs = Date.parse(isoTimestamp);
    if (Number.isNaN(tsMs)) return 0.5;
    const ageHours = Math.max(0, (nowMs - tsMs) / (1000 * 60 * 60));
    return Math.exp((-Math.LN2 * ageHours) / this.recencyHalfLifeHours);
  }

  /**
   * Explicit user Forget — permanently deletes a memory ONLY from `ownerId`'s
   * isolated store. Cannot read or delete another tenant's memory.
   */
  public forget(ownerId: string, memoryId: string): boolean {
    const validatedOwner = assertOwnerId(ownerId);
    const bucket = this.getOwnerMemoryBucket(validatedOwner);
    if (!bucket) return false;

    const target = bucket.get(memoryId);
    if (!target) return false;

    // Clean up supersede links inside this owner's bucket only
    if (target.supersedesId) {
      const prev = bucket.get(target.supersedesId);
      if (prev && prev.supersededById === memoryId) {
        delete prev.supersededById;
      }
    }
    if (target.supersededById) {
      const next = bucket.get(target.supersededById);
      if (next && next.supersedesId === memoryId) {
        delete next.supersedesId;
      }
    }

    bucket.delete(memoryId);
    return true;
  }

  public forgetAll(ownerId: string): number {
    const validatedOwner = assertOwnerId(ownerId);
    const bucket = this.getOwnerMemoryBucket(validatedOwner);
    if (!bucket) return 0;
    const count = bucket.size;
    bucket.clear();
    return count;
  }

  // ==========================================================================
  // 2. Self-Growing Skill Curator
  // ==========================================================================

  public learnSkill(input: LearnSkillInput): SkillRecord {
    const ownerId = assertOwnerId(input.ownerId, 'default');
    const name = typeof input.name === 'string' ? input.name.trim() : '';
    if (name.length === 0) {
      throw createQuantAiError('Skill name must be a non-empty string', 400, 'INVALID_REQUEST');
    }

    const triggers = dedupeStrings(input.triggers);
    if (triggers.length === 0) {
      throw createQuantAiError('Skill must include at least one trigger', 400, 'INVALID_REQUEST');
    }

    const steps = dedupeStrings(input.steps);
    if (steps.length === 0) {
      throw createQuantAiError('Skill must include at least one step', 400, 'INVALID_REQUEST');
    }

    const toolNames = dedupeStrings(input.toolNames);
    const description = (input.description ?? '').trim();
    const bucket = this.getOwnerSkillBucket(ownerId, true)!;
    const timestamp = this.now().toISOString();

    // Find existing skill by explicit id OR normalized name within this ownerId
    let existing: MutableSkillRecord | undefined;
    if (input.id) {
      existing = bucket.get(input.id.trim());
    }
    if (!existing) {
      const normName = name.toLowerCase();
      for (const s of bucket.values()) {
        if (s.name.toLowerCase() === normName) {
          existing = s;
          break;
        }
      }
    }

    if (existing) {
      existing.version += 1;
      if (description.length > 0) {
        existing.description = description;
      }
      existing.triggers = dedupeStrings([...existing.triggers, ...triggers]);
      existing.steps = dedupeStrings([...existing.steps, ...steps]);
      existing.toolNames = dedupeStrings([...existing.toolNames, ...toolNames]);

      if (input.succeeded === false) {
        existing.failureCount += 1;
      } else {
        existing.successCount += input.successCount ?? 1;
      }

      existing.markdownSpec =
        input.markdownSpec?.trim() ||
        buildSkillMarkdownSpec({
          name: existing.name,
          description: existing.description,
          triggers: existing.triggers,
          steps: existing.steps,
          toolNames: existing.toolNames,
          version: existing.version,
        });
      existing.updatedAt = timestamp;
      existing.lastUsedAt = timestamp;
      return freezeSkill(existing);
    }

    const id = input.id?.trim() || `skill_${randomUUID()}`;
    const initialSuccess =
      input.successCount !== undefined
        ? Math.max(0, Math.floor(input.successCount))
        : input.succeeded === false
          ? 0
          : 1;
    const initialFailure = input.succeeded === false ? 1 : 0;

    const record: MutableSkillRecord = {
      id,
      ownerId,
      name,
      description: description.length > 0 ? description : `Self-curated Quanty skill: ${name}`,
      triggers,
      steps,
      toolNames,
      successCount: initialSuccess,
      failureCount: initialFailure,
      version: 1,
      markdownSpec:
        input.markdownSpec?.trim() ||
        buildSkillMarkdownSpec({
          name,
          description: description.length > 0 ? description : `Self-curated Quanty skill: ${name}`,
          triggers,
          steps,
          toolNames,
          version: 1,
        }),
      createdAt: timestamp,
      updatedAt: timestamp,
      lastUsedAt: timestamp,
    };

    bucket.set(id, record);
    return freezeSkill(record);
  }

  public recordSkillOutcome(ownerId: string, skillId: string, succeeded: boolean): SkillRecord {
    const validatedOwner = assertOwnerId(ownerId, 'default');
    const skill = this.getOwnerSkillBucket(validatedOwner)?.get(skillId);
    if (!skill) {
      throw createQuantAiError(
        `Skill "${skillId}" not found for owner "${validatedOwner}"`,
        404,
        'NOT_FOUND',
      );
    }

    const timestamp = this.now().toISOString();
    if (succeeded) {
      skill.successCount += 1;
    } else {
      skill.failureCount += 1;
    }
    skill.updatedAt = timestamp;
    skill.lastUsedAt = timestamp;
    return freezeSkill(skill);
  }

  public getSkill(ownerId: string, skillId: string): SkillRecord | undefined {
    const validatedOwner = assertOwnerId(ownerId, 'default');
    const skill = this.getOwnerSkillBucket(validatedOwner)?.get(skillId);
    return skill ? freezeSkill(skill) : undefined;
  }

  public listSkills(ownerId = 'default'): SkillRecord[] {
    const validatedOwner = assertOwnerId(ownerId, 'default');
    const bucket = this.getOwnerSkillBucket(validatedOwner);
    if (!bucket) return [];
    return Array.from(bucket.values())
      .map(freezeSkill)
      .sort((a, b) => {
        if (b.successCount !== a.successCount) return b.successCount - a.successCount;
        return Date.parse(b.updatedAt) - Date.parse(a.updatedAt);
      });
  }

  /**
   * Match skills against a user intent/query. Skills with higher `successCount`
   * and higher reliability automatically rank higher!
   */
  public matchSkills(input: MatchSkillsInput): SkillMatchResult[] {
    const ownerId = assertOwnerId(input.ownerId, 'default');
    const bucket = this.getOwnerSkillBucket(ownerId);
    if (!bucket || bucket.size === 0) return [];

    const limit = input.limit ?? 5;
    if (!Number.isInteger(limit) || limit < 1) {
      throw createQuantAiError('limit must be a positive integer', 400, 'INVALID_REQUEST');
    }

    const queryRaw = (input.query ?? '').trim().toLowerCase();
    const queryTokens = tokenizeText(queryRaw);
    const queryTokenSet = new Set(queryTokens);
    const allowedTools = input.toolFilter ? new Set(input.toolFilter) : undefined;

    const results: SkillMatchResult[] = [];

    for (const skill of bucket.values()) {
      if (allowedTools && skill.toolNames.length > 0) {
        const allAllowed = skill.toolNames.every((t) => allowedTools.has(t));
        if (!allAllowed) continue;
      }

      const matchedTriggers: string[] = [];
      let triggerScore = 0;

      for (const trigger of skill.triggers) {
        const triggerLower = trigger.toLowerCase();
        const triggerTokens = tokenizeText(triggerLower);
        if (queryRaw.length > 0 && (queryRaw.includes(triggerLower) || triggerLower.includes(queryRaw))) {
          matchedTriggers.push(trigger);
          triggerScore = Math.max(triggerScore, 1.0);
          continue;
        }
        if (triggerTokens.length > 0 && queryTokenSet.size > 0) {
          let hits = 0;
          for (const tok of triggerTokens) {
            if (queryTokenSet.has(tok)) hits += 1;
          }
          const coverage = hits / triggerTokens.length;
          if (coverage > 0) {
            matchedTriggers.push(trigger);
            triggerScore = Math.max(triggerScore, 0.85 * coverage);
          }
        }
      }

      // Lexical overlap across skill name, description, toolNames, steps
      const bodyTokens = new Set(
        tokenizeText([skill.name, skill.description, ...skill.toolNames, ...skill.steps].join(' ')),
      );
      let bodyHits = 0;
      for (const qTok of queryTokenSet) {
        if (bodyTokens.has(qTok)) bodyHits += 1;
      }
      const lexicalScore = queryTokenSet.size > 0 ? bodyHits / queryTokenSet.size : 0;

      const baseRelevance = Math.min(1, 0.65 * triggerScore + 0.35 * lexicalScore);
      if (queryRaw.length > 0 && baseRelevance <= 0) {
        continue;
      }

      const effectiveBase = queryRaw.length === 0 ? 1 : baseRelevance;
      const successMultiplier = 1 + 0.45 * Math.log1p(skill.successCount);
      const reliability = (skill.successCount + 1) / (skill.successCount + skill.failureCount + 2);
      const score = roundScore(effectiveBase * successMultiplier * (0.5 + 0.5 * reliability));

      results.push({
        skill: freezeSkill(skill),
        score,
        baseRelevance: roundScore(effectiveBase),
        successMultiplier: roundScore(successMultiplier),
        matchedTriggers: Object.freeze(matchedTriggers),
      });
    }

    results.sort((a, b) => {
      if (b.score !== a.score) return b.score - a.score;
      if (b.skill.successCount !== a.skill.successCount) {
        return b.skill.successCount - a.skill.successCount;
      }
      return Date.parse(b.skill.updatedAt) - Date.parse(a.skill.updatedAt);
    });

    return results.slice(0, limit);
  }
}

function roundScore(value: number): number {
  return Math.round(value * 10_000) / 10_000;
}
