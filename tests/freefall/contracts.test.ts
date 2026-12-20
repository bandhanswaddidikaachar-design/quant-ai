import { describe, expect, it } from 'vitest';
import {
  BlackBoxLog,
  FREEFALL_EVENT_TYPES,
  GENESIS_HASH,
  canonicalJson,
  createBlackBoxLog,
  deserializeFreeFallEvent,
  deserializeFreeFallRun,
  digestPayload,
  parseBlackBoxJsonl,
  replayBlackBox,
  serializeBlackBoxJsonl,
  serializeFreeFallEvent,
  serializeFreeFallRun,
  serializeSseFrame,
  serializeSseStream,
  toFlightPathTimelineEvent,
  validateFreeFallRun,
  verifyBlackBoxChain,
  type BlackBoxRecord,
  type FreeFallRun,
} from '../../src/freefall/contracts.js';

const CAPS = { maxTokens: 1000, maxSpendUsd: 1.5, maxSteps: 10, maxWallClockMs: 60_000 };

function baseRun(overrides: Partial<FreeFallRun> = {}): FreeFallRun {
  return validateFreeFallRun({
    runId: 'run-1',
    tenantId: 'tenant-a',
    ownerId: 'owner-1',
    goal: 'Reconcile Q3 invoices',
    dropZone: 'cloud_workspace',
    tier: 'workspace',
    modelTier: 'mantle',
    status: 'created',
    caps: CAPS,
    createdAt: 1_700_000_000_000,
    ...overrides,
  });
}

describe('Free Fall FF-01 — contracts, SSE, Black Box', () => {
  it('validates and serializes runs deterministically', () => {
    const run = baseRun();
    const first = serializeFreeFallRun(run);
    const second = serializeFreeFallRun(run);
    expect(first).toBe(second);
    expect(deserializeFreeFallRun(first)).toEqual(run);
    expect(canonicalJson({ b: 1, a: { d: 4, c: 3 } })).toBe('{"a":{"c":3,"d":4},"b":1}');
    expect(digestPayload({ b: 1, a: 2 })).toBe(digestPayload({ a: 2, b: 1 }));
  });

  it('rejects malformed runs, steps, events, and unknown event names', () => {
    expect(() => baseRun({ tier: 'root' as never })).toThrowError(/tier/);
    expect(() => baseRun({ dropZone: 'mars' as never })).toThrowError(/dropZone/);
    expect(() => baseRun({ modelTier: 'gpt' as never })).toThrowError(/modelTier/);
    expect(() => baseRun({ status: 'cancelled' as never })).toThrowError(/status/);
    expect(() => baseRun({ goal: '   ' })).toThrowError(/goal/);
    expect(() => baseRun({ caps: { ...CAPS, maxTokens: 0 } })).toThrowError(/maxTokens/);
    expect(() => baseRun({ caps: { ...CAPS, maxSpendUsd: Number.NaN } })).toThrowError(/maxSpendUsd/);
    expect(() =>
      serializeFreeFallEvent({
        seq: 0,
        runId: 'run-1',
        ts: 1,
        type: 'run.hacked' as never,
        payload: {},
      }),
    ).toThrowError(/event type/);
    const evt = serializeFreeFallEvent({
      seq: 1,
      runId: 'run-1',
      ts: 10,
      type: 'step.started',
      payload: { stepId: 's1', title: 'Read invoices' },
    });
    expect(deserializeFreeFallEvent(evt)).toMatchObject({ seq: 1, type: 'step.started' });
  });

  it('exposes the required SSE event vocabulary', () => {
    for (const type of [
      'run.created',
      'step.started',
      'step.live',
      'approval.requested',
      'approval.resolved',
      'run.paused',
      'run.steered',
      'run.completed',
      'run.failed',
      'run.killed',
    ]) {
      expect(FREEFALL_EVENT_TYPES).toContain(type);
    }
  });

  it('builds a hash chain whose genesis links, seq increments, and verify passes', () => {
    const log = createBlackBoxLog('run-1', { now: () => 1000 });
    const first = log.append('run.created', { runId: 'run-1' });
    const second = log.append('run.started', { startedAt: 1000 });
    const third = log.append('step.started', { stepId: 's1', title: 'Read' });

    expect(first.seq).toBe(0);
    expect(first.prevHash).toBe(GENESIS_HASH);
    expect(second.seq).toBe(1);
    expect(second.prevHash).toBe(first.hash);
    expect(third.seq).toBe(2);
    expect(third.hash).toMatch(/^[0-9a-f]{64}$/);
    expect(log.rootHash()).toBe(third.hash);

    const verification = verifyBlackBoxChain(log.records());
    expect(verification).toEqual({ ok: true, rootHash: third.hash, length: 3 });
    expect(log.verify().ok).toBe(true);
  });

  it('detects tampered payloads, broken prevHash links, seq gaps, and invalid chains', () => {
    const log = new BlackBoxLog('run-1', { now: () => 5 });
    log.append('run.created', { runId: 'run-1' });
    log.append('step.started', { stepId: 's1', title: 'Read' });
    log.append('run.completed', { endedAt: 5 });
    const records = [...log.records()];

    const tampered = records.map((record, index) =>
      index === 1
        ? {
            ...record,
            payload: { stepId: 's1', title: 'Read (tampered)' },
          }
        : record,
    );
    const tamperedResult = verifyBlackBoxChain(tampered);
    expect(tamperedResult.ok).toBe(false);
    if (!tamperedResult.ok) {
      expect(tamperedResult.index).toBe(1);
      expect(tamperedResult.code).toBe('HASH_MISMATCH');
    }

    const brokenLink = records.map((record, index) =>
      index === 2 ? { ...record, prevHash: GENESIS_HASH } : record,
    );
    const linkResult = verifyBlackBoxChain(brokenLink);
    expect(linkResult.ok).toBe(false);
    if (!linkResult.ok) {
      expect(linkResult.index).toBe(2);
      expect(linkResult.code).toBe('PREV_HASH_MISMATCH');
    }

    const withGap = [records[0]!, records[2]!];
    const gapResult = verifyBlackBoxChain(withGap);
    expect(gapResult.ok).toBe(false);
    if (!gapResult.ok) expect(gapResult.code).toBe('SEQ_MISMATCH');

    expect(replayBlackBox(tampered).ok).toBe(false);
    expect(() => serializeBlackBoxJsonl(tampered)).toThrowError(/invalid Black Box chain/i);
  });

  it('round-trips JSONL and replays deterministically', () => {
    const log = new BlackBoxLog('run-42', { now: () => 100 });
    log.append('run.created', { runId: 'run-42' });
    log.append('run.started', { startedAt: 100 });
    log.append('step.started', { stepId: 's1', title: 'Plan' });
    log.append('step.live', { stepId: 's1', note: 'reading invoice' });
    log.append('run.paused', { reason: 'approval' });
    log.append('run.steered', { instruction: 'skip old invoices' });
    log.append('run.resumed', {});
    log.append('run.completed', { summary: 'done' });

    const jsonl = serializeBlackBoxJsonl(log.records());
    const parsed = parseBlackBoxJsonl(jsonl);
    expect(parsed).toEqual(log.records());

    const replayA = replayBlackBox(parsed);
    const replayB = replayBlackBox(log.records());
    expect(replayA).toEqual(replayB);
    expect(replayA.ok).toBe(true);
    if (replayA.ok) {
      expect(replayA.runId).toBe('run-42');
      expect(replayA.finalStatus).toBe('completed');
      expect(replayA.eventCount).toBe(8);
      expect(replayA.steers).toEqual(['skip old invoices']);
      expect(replayA.steps).toEqual([
        { stepId: 's1', title: 'Plan', status: 'running', lastNote: 'reading invoice' },
      ]);
      expect(replayA.rootHash).toBe(log.rootHash());
    }
    
    // Invalid JSONL is rejected on parse.
    expect(() => parseBlackBoxJsonl('not-json')).toThrowError(/not valid JSON/);
  });

  it('serializes SSE frames with event name, id, and canonical data', () => {
    const log = new BlackBoxLog('run-1', { now: () => 7 });
    const record = log.append('run.created', { z: 1, a: 2 });
    const frame = serializeSseFrame(record);
    expect(frame).toContain('event: run.created\n');
    expect(frame).toContain('id: 0\n');
    expect(frame.startsWith('event: run.created\nid: 0\ndata: ')).toBe(true);
    expect(frame.endsWith('\n\n')).toBe(true);
    const dataLine = frame.split('\n')[2]!;
    expect(dataLine.slice('data: '.length)).toBe(canonicalJson(record));
    expect(serializeSseStream(log.records())).toBe(frame);

    const timeline = toFlightPathTimelineEvent(record);
    expect(timeline.category).toBe('run');
    const stepRecord = log.append('step.started', { stepId: 's1', title: 'Draft mail' });
    expect(toFlightPathTimelineEvent(stepRecord)).toMatchObject({
      category: 'step',
      label: 'Step: Draft mail',
    });
  });

  it('replay derives killed/failed terminal states', () => {
    const killed = new BlackBoxLog('run-k', { now: () => 1 });
    killed.append('run.created', {});
    killed.append('run.started', {});
    killed.append('budget.exhausted', { ratio: 1 });
    killed.append('run.killed', { reason: 'budget_exhausted' });
    const replay = replayBlackBox(killed.records());
    expect(replay.ok).toBe(true);
    if (replay.ok) expect(replay.finalStatus).toBe('killed');

    const records = killed.records();
    expect((records[0] as BlackBoxRecord).payload).toEqual({});
  });
});
