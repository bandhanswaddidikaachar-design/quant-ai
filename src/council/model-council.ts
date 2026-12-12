import { createHash } from 'node:crypto';

export type CouncilErrorCode = 'INSUFFICIENT_MODEL_FAMILIES' | 'PROVENANCE_REQUIRED' | 'INVALID_BUDGET';

export class CouncilError extends Error {
  public readonly code: CouncilErrorCode;

  constructor(code: CouncilErrorCode, message: string) {
    super(message);
    this.name = 'CouncilError';
    this.code = code;
  }
}

export interface CouncilMemberSpec {
  readonly modelAlias: string;
  readonly modelFamily: string; // e.g. 'deepseek' | 'anthropic' | 'google' | 'openai'
  readonly estimatedCostUsd: number;
}

export interface CouncilMemberResponse {
  readonly modelAlias: string;
  readonly modelFamily: string;
  readonly verdict: 'yes' | 'no' | 'abstain';
  readonly answer: string;
  readonly provenanceRef: string;
  readonly costUsd: number;
}

export interface CouncilResult {
  readonly question: string;
  readonly digest: string;
  readonly familiesConsulted: readonly string[];
  readonly responses: readonly CouncilMemberResponse[];
  readonly consensus: {
    readonly reached: boolean;
    readonly verdict: 'yes' | 'no' | 'split';
    readonly provenanceRefs: readonly string[];
  };
  readonly contradictions: readonly {
    readonly modelA: string;
    readonly modelB: string;
    readonly detail: string;
  }[];
  readonly totalCostUsd: number;
  readonly budgetUsd: number;
  readonly capHit: boolean;
}

/**
 * First-party Model Council engine (SPEC §5.9, PLAN §5.1 G2):
 * - Requires >= 2 distinct model families (rejects single-family faux councils).
 * - Never averages away disagreements: explicitly lists contradictions.
 * - Enforces hard budget cap: stops before overspending and returns partial with `capHit: true`.
 * - Requires non-empty provenanceRef on every member response before consensus is rendered.
 */
export async function runModelCouncil(params: {
  question: string;
  members: readonly CouncilMemberSpec[];
  budgetUsd: number;
  invoke: (member: CouncilMemberSpec, question: string) => Promise<CouncilMemberResponse>;
}): Promise<CouncilResult> {
  if (!Number.isFinite(params.budgetUsd) || params.budgetUsd <= 0) {
    throw new CouncilError('INVALID_BUDGET', 'budgetUsd must be positive');
  }
  const uniqueFamilies = new Set(params.members.map((m) => m.modelFamily.trim().toLowerCase()).filter(Boolean));
  if (uniqueFamilies.size < 2) {
    throw new CouncilError(
      'INSUFFICIENT_MODEL_FAMILIES',
      `Model Council requires at least 2 distinct model families (got ${uniqueFamilies.size})`,
    );
  }

  const responses: CouncilMemberResponse[] = [];
  let spent = 0;
  let capHit = false;

  for (const member of params.members) {
    if (!Number.isFinite(member.estimatedCostUsd) || member.estimatedCostUsd < 0) {
      throw new CouncilError('INVALID_BUDGET', `Member ${member.modelAlias} has invalid estimatedCostUsd`);
    }
    if (spent + member.estimatedCostUsd > params.budgetUsd) {
      capHit = true;
      break;
    }
    const res = await params.invoke(member, params.question);
    if (!Number.isFinite(res.costUsd) || res.costUsd < 0) {
      throw new CouncilError('INVALID_BUDGET', `Member ${member.modelAlias} returned invalid costUsd`);
    }
    if (res.modelFamily.trim().toLowerCase() !== member.modelFamily.trim().toLowerCase()) {
      throw new CouncilError(
        'INSUFFICIENT_MODEL_FAMILIES',
        `Member ${member.modelAlias} response family "${res.modelFamily}" does not match spec "${member.modelFamily}"`,
      );
    }
    if (!res.provenanceRef || res.provenanceRef.trim() === '') {
      throw new CouncilError(
        'PROVENANCE_REQUIRED',
        `Council member ${member.modelAlias} omitted required provenanceRef`,
      );
    }
    if (spent + res.costUsd > params.budgetUsd) {
      capHit = true;
      break;
    }
    responses.push(res);
    spent = Number((spent + res.costUsd).toFixed(6));
  }

  const contradictions: Array<{ modelA: string; modelB: string; detail: string }> = [];
  for (let i = 0; i < responses.length; i += 1) {
    for (let j = i + 1; j < responses.length; j += 1) {
      const a = responses[i]!;
      const b = responses[j]!;
      if (a.verdict !== 'abstain' && b.verdict !== 'abstain' && a.verdict !== b.verdict) {
        contradictions.push({
          modelA: `${a.modelAlias} (${a.modelFamily})`,
          modelB: `${b.modelAlias} (${b.modelFamily})`,
          detail: `Disagreement: ${a.verdict} vs ${b.verdict}`,
        });
      }
    }
  }

  const nonAbstain = responses.filter((r) => r.verdict !== 'abstain');
  const consultedFamilies = [...new Set(responses.map((r) => r.modelFamily))];
  const allAgree =
    nonAbstain.length >= 2 &&
    consultedFamilies.length >= 2 &&
    contradictions.length === 0 &&
    nonAbstain.every((r) => r.verdict === nonAbstain[0]!.verdict);

  const verdict: 'yes' | 'no' | 'split' = allAgree ? nonAbstain[0]!.verdict as 'yes' | 'no' : 'split';
  const digest = createHash('sha256')
    .update(
      JSON.stringify({
        question: params.question,
        responses: responses.map((r) => [r.modelAlias, r.modelFamily, r.verdict, r.provenanceRef]),
        capHit,
      }),
    )
    .digest('hex');

  return {
    question: params.question,
    digest,
    familiesConsulted: consultedFamilies,
    responses,
    consensus: {
      reached: allAgree,
      verdict,
      provenanceRefs: responses.map((r) => r.provenanceRef),
    },
    contradictions,
    totalCostUsd: spent,
    budgetUsd: params.budgetUsd,
    capHit,
  };
}
