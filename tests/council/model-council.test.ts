import { describe, expect, it } from 'vitest';
import { runModelCouncil } from '../../src/council/model-council.js';

describe('Phase 4 G2 — Model Council Engine', () => {
  it('rejects councils with fewer than 2 distinct model families', async () => {
    await expect(
      runModelCouncil({
        question: 'Should we ship?',
        budgetUsd: 1,
        members: [
          { modelAlias: 'quant-fast', modelFamily: 'deepseek', estimatedCostUsd: 0.01 },
          { modelAlias: 'quant-reason', modelFamily: 'deepseek', estimatedCostUsd: 0.02 },
        ],
        invoke: async (m) => ({
          modelAlias: m.modelAlias,
          modelFamily: m.modelFamily,
          verdict: 'yes',
          answer: 'yes',
          provenanceRef: 'trace-1',
          costUsd: m.estimatedCostUsd,
        }),
      }),
    ).rejects.toMatchObject({ code: 'INSUFFICIENT_MODEL_FAMILIES' });
  });

  it('surfaces contradictions honestly without faking consensus and requires provenance', async () => {
    const res = await runModelCouncil({
      question: 'Adopt microVM immediately?',
      budgetUsd: 1,
      members: [
        { modelAlias: 'quant-reason', modelFamily: 'deepseek', estimatedCostUsd: 0.02 },
        { modelAlias: 'quant-fast', modelFamily: 'google', estimatedCostUsd: 0.02 },
        { modelAlias: 'quant-code', modelFamily: 'anthropic', estimatedCostUsd: 0.03 },
      ],
      invoke: async (m) => ({
        modelAlias: m.modelAlias,
        modelFamily: m.modelFamily,
        verdict: m.modelFamily === 'anthropic' ? 'no' : 'yes',
        answer: `Answer from ${m.modelFamily}`,
        provenanceRef: `prov:${m.modelFamily}`,
        costUsd: m.estimatedCostUsd,
      }),
    });

    expect(res.consensus.reached).toBe(false);
    expect(res.consensus.verdict).toBe('split');
    expect(res.contradictions.length).toBe(2);
    expect(res.capHit).toBe(false);

    await expect(
      runModelCouncil({
        question: 'Missing provenance check',
        budgetUsd: 1,
        members: [
          { modelAlias: 'm1', modelFamily: 'deepseek', estimatedCostUsd: 0.01 },
          { modelAlias: 'm2', modelFamily: 'google', estimatedCostUsd: 0.01 },
        ],
        invoke: async (m) => ({
          modelAlias: m.modelAlias,
          modelFamily: m.modelFamily,
          verdict: 'yes',
          answer: 'yes',
          provenanceRef: '',
          costUsd: 0.01,
        }),
      }),
    ).rejects.toMatchObject({ code: 'PROVENANCE_REQUIRED' });
  });

  it('halts cleanly on budget cap returning partial result with capHit=true', async () => {
    const res = await runModelCouncil({
      question: 'Budget cap test',
      budgetUsd: 0.03,
      members: [
        { modelAlias: 'quant-fast', modelFamily: 'deepseek', estimatedCostUsd: 0.02 },
        { modelAlias: 'quant-reason', modelFamily: 'google', estimatedCostUsd: 0.02 },
      ],
      invoke: async (m) => ({
        modelAlias: m.modelAlias,
        modelFamily: m.modelFamily,
        verdict: 'yes',
        answer: 'yes',
        provenanceRef: `prov:${m.modelFamily}`,
        costUsd: m.estimatedCostUsd,
      }),
    });

    expect(res.capHit).toBe(true);
    expect(res.responses).toHaveLength(1);
    expect(res.totalCostUsd).toBe(0.02);
    expect(res.consensus.reached).toBe(false);

    // Actual response cost exceeding estimate also triggers budget cap
    const actualOverrun = await runModelCouncil({
      question: 'Actual overrun test',
      budgetUsd: 0.03,
      members: [
        { modelAlias: 'quant-fast', modelFamily: 'deepseek', estimatedCostUsd: 0.01 },
        { modelAlias: 'quant-reason', modelFamily: 'google', estimatedCostUsd: 0.01 },
      ],
      invoke: async (m) => ({
        modelAlias: m.modelAlias,
        modelFamily: m.modelFamily,
        verdict: 'yes',
        answer: 'yes',
        provenanceRef: `prov:${m.modelFamily}`,
        costUsd: 0.025, // 2nd call would push to 0.05 > 0.03
      }),
    });
    expect(actualOverrun.capHit).toBe(true);
    expect(actualOverrun.responses).toHaveLength(1);
    expect(actualOverrun.totalCostUsd).toBe(0.025);
  });
});
