import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createQuantAiServer, type QuantAiServerInstance } from '../../src/server.js';
import type {
  CouncilMemberResponse,
  CouncilMemberSpec,
} from '../../src/council/model-council.js';

const CAPS = { maxTokens: 1000, maxSpendUsd: 1.5, maxSteps: 10, maxWallClockMs: 60_000 };

describe('Wave 48A — Model Council live HTTP route', () => {
  let app: QuantAiServerInstance;
  let baseUrl = '';
  let token = '';
  let alwaysYes = true;
  let omitProvenance = false;
  let invocations: Array<{ modelAlias: string; modelFamily: string; question: string; ownerId: string }> = [];

  beforeAll(async () => {
    invocations = [];
    app = createQuantAiServer({
      councilInvoke: async (
        member: CouncilMemberSpec,
        question: string,
        context: { tenantId: string; ownerId: string },
      ): Promise<CouncilMemberResponse> => {
        invocations.push({
          modelAlias: member.modelAlias,
          modelFamily: member.modelFamily,
          question,
          ownerId: context.ownerId,
        });
        const verdict: CouncilMemberResponse['verdict'] =
          member.modelFamily === 'anthropic' && !alwaysYes ? 'no' : 'yes';
        return {
          modelAlias: member.modelAlias,
          modelFamily: member.modelFamily,
          verdict,
          answer: `Answer from ${member.modelFamily}`,
          provenanceRef: omitProvenance ? '' : `prov:${member.modelFamily}:${member.modelAlias}`,
          costUsd: member.estimatedCostUsd,
        };
      },
    });
    const info = await app.listen(0, '127.0.0.1');
    baseUrl = info.url;
    token = app.muse.issueMuseSessionToken('tenant-c', 'owner-c').token;
  });

  afterAll(async () => {
    await app.close();
  });

  function deliberate(body: unknown, authToken: string | null = token): Promise<Response> {
    const headers: Record<string, string> = { 'content-type': 'application/json' };
    if (authToken !== null) headers.authorization = `Bearer ${authToken}`;
    return fetch(`${baseUrl}/v1/council/deliberate`, {
      method: 'POST',
      headers,
      body: JSON.stringify(body),
    });
  }

  const members = [
    { modelAlias: 'quant-reason', modelFamily: 'deepseek', estimatedCostUsd: 0.02 },
    { modelAlias: 'quant-fast', modelFamily: 'google', estimatedCostUsd: 0.02 },
    { modelAlias: 'quant-code', modelFamily: 'anthropic', estimatedCostUsd: 0.03 },
  ];

  it('requires an authenticated session token', async () => {
    const missing = await deliberate({ question: 'Ship?', budgetUsd: 1, members }, null);
    expect(missing.status).toBe(401);
    const invalid = await deliberate({ question: 'Ship?', budgetUsd: 1, members }, 'bad.token');
    expect(invalid.status).toBe(401);
    expect(invocations).toHaveLength(0);
  });

  it('rejects single-family faux councils and invalid budgets/members', async () => {
    const sameFamily = await deliberate({
      question: 'Ship?',
      budgetUsd: 1,
      members: [
        { modelAlias: 'a', modelFamily: 'deepseek', estimatedCostUsd: 0.01 },
        { modelAlias: 'b', modelFamily: 'deepseek', estimatedCostUsd: 0.01 },
      ],
    });
    expect(sameFamily.status).toBe(400);
    expect((await sameFamily.json()) as { error: { code: string } }).toMatchObject({
      error: { code: 'INSUFFICIENT_MODEL_FAMILIES' },
    });

    for (const bad of [
      { question: 'x', budgetUsd: 0, members },
      { question: 'x', budgetUsd: -1, members },
      { question: 'x', budgetUsd: 1, members: [members[0]] },
      { question: '', budgetUsd: 1, members },
      { question: 'x', budgetUsd: 1, members: [{ modelAlias: 'a', modelFamily: 'deepseek', estimatedCostUsd: -1 }] },
    ]) {
      const res = await deliberate(bad);
      expect(res.status).toBe(400);
    }
    expect(invocations).toHaveLength(0);
  });

  it('surfaces contradictions honestly and includes provenance refs', async () => {
    alwaysYes = false;
    const res = await deliberate({ question: 'Adopt microVM immediately?', budgetUsd: 1, members });
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      question: string;
      digest: string;
      familiesConsulted: string[];
      responses: CouncilMemberResponse[];
      consensus: { reached: boolean; verdict: string; provenanceRefs: string[] };
      contradictions: Array<{ modelA: string; modelB: string; detail: string }>;
      totalCostUsd: number;
      budgetUsd: number;
      capHit: boolean;
    };
    expect(body.question).toBe('Adopt microVM immediately?');
    expect(body.digest).toMatch(/^[0-9a-f]{64}$/);
    expect(body.familiesConsulted.sort()).toEqual(['anthropic', 'deepseek', 'google']);
    expect(body.consensus.reached).toBe(false);
    expect(body.consensus.verdict).toBe('split');
    expect(body.contradictions).toHaveLength(2);
    expect(body.totalCostUsd).toBeCloseTo(0.07, 6);
    expect(body.budgetUsd).toBe(1);
    expect(body.capHit).toBe(false);
    expect(body.consensus.provenanceRefs).toEqual(body.responses.map((r) => r.provenanceRef));
    expect(invocations).toHaveLength(3);
    expect(invocations[0]).toMatchObject({ question: 'Adopt microVM immediately?', ownerId: 'owner-c' });
    alwaysYes = true;
  });

  it('halts on budget cap and returns a partial result with capHit=true', async () => {
    invocations = [];
    const res = await deliberate({
      question: 'Budget cap test',
      budgetUsd: 0.03,
      members: [
        { modelAlias: 'quant-fast', modelFamily: 'deepseek', estimatedCostUsd: 0.02 },
        { modelAlias: 'quant-reason', modelFamily: 'google', estimatedCostUsd: 0.02 },
      ],
    });
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      capHit: boolean;
      responses: unknown[];
      totalCostUsd: number;
      consensus: { reached: boolean };
    };
    expect(body.capHit).toBe(true);
    expect(body.responses).toHaveLength(1);
    expect(body.totalCostUsd).toBeCloseTo(0.02, 6);
    expect(body.consensus.reached).toBe(false);
    expect(invocations).toHaveLength(1);
  });

  it('requires provenanceRef on every member response', async () => {
    omitProvenance = true;
    const res = await deliberate({ question: 'Provenance test', budgetUsd: 1, members });
    expect(res.status).toBe(400);
    expect((await res.json()) as { error: { code: string } }).toMatchObject({
      error: { code: 'PROVENANCE_REQUIRED' },
    });
    omitProvenance = false;
  });

  it('rejects tenant/owner assertions that disagree with the session', async () => {
    const res = await fetch(`${baseUrl}/v1/council/deliberate`, {
      method: 'POST',
      headers: {
        authorization: `Bearer ${token}`,
        'content-type': 'application/json',
        'x-quant-tenant': 'tenant-other',
      },
      body: JSON.stringify({ question: 'Ship?', budgetUsd: 1, members }),
    });
    expect(res.status).toBe(403);
  });
});

// Keeps the shared CAPS constant used across test files without an unused warning.
void CAPS;
