import { describe, expect, it } from 'vitest';
import {
  TenantSpillStore,
  TeamGoalCoordinator,
  compactSession,
} from '../../src/runtime/contracts.js';

describe('Phase 4 G1 — Quanty Runtime Contracts (dsh seams)', () => {
  it('compacts deterministically within budget while preserving pinned messages and sourceMessageIds', () => {
    const msgs = [
      { id: 'm1', role: 'system' as const, content: 'Always enforce tenancy', pinned: true, tokenCount: 20 },
      { id: 'm2', role: 'user' as const, content: 'old question one', tokenCount: 30 },
      { id: 'm3', role: 'assistant' as const, content: 'old answer one', tokenCount: 30 },
      { id: 'm4', role: 'user' as const, content: 'recent question', tokenCount: 25 },
      { id: 'm5', role: 'assistant' as const, content: 'recent answer', tokenCount: 25 },
    ];

    const run1 = compactSession(msgs, 80);
    const run2 = compactSession(msgs, 80);

    expect(run1).toEqual(run2); // deterministic
    expect(run1.keptMessages.map((m) => m.id)).toEqual(['m1', 'm4', 'm5']);
    expect(run1.totalTokens).toBe(70);
    expect(run1.summary?.sourceMessageIds).toEqual(['m2', 'm3']);
    expect(run1.summary?.digest).toMatch(/^[0-9a-f]{64}$/);
  });

  it('enforces tenant-scoped spill TTL, restore validation, and hard deletion', () => {
    let clock = 10_000;
    const store = new TenantSpillStore({ now: () => clock });
    const saved = store.put({
      tenantId: 'tenant-a',
      workspaceId: 'ws-coding',
      payload: 'large tool output',
      ttlMs: 5_000,
    });

    expect(store.restore({ spillId: saved.spillId, tenantId: 'tenant-a', workspaceId: 'ws-coding' }).payload).toBe(
      'large tool output',
    );
    expect(() =>
      store.restore({ spillId: saved.spillId, tenantId: 'tenant-b', workspaceId: 'ws-coding' }),
    ).toThrowError(/Cross-tenant/i);
    expect(() =>
      store.restore({ spillId: saved.spillId, tenantId: 'tenant-a', workspaceId: 'ws-personal' }),
    ).toThrowError(/Cross-tenant/i);

    clock += 6_000;
    expect(() =>
      store.restore({ spillId: saved.spillId, tenantId: 'tenant-a', workspaceId: 'ws-coding' }),
    ).toThrowError(/expired/i);

    const saved2 = store.put({ tenantId: 'tenant-a', workspaceId: 'ws-coding', payload: 'p2', ttlMs: 5_000 });
    expect(store.delete({ spillId: saved2.spillId, tenantId: 'tenant-a' })).toBe(true);
    expect(() =>
      store.restore({ spillId: saved2.spillId, tenantId: 'tenant-a', workspaceId: 'ws-coding' }),
    ).toThrowError(/not found/i);
  });

  it('requires explicit stopCondition on goals and stops team before exceeding budget', () => {
    const coord = new TeamGoalCoordinator();
    expect(() =>
      coord.createGoal({
        tenantId: 't1',
        workspaceId: 'w1',
        objective: 'Build feature',
        planSteps: ['step1'],
        stopCondition: '   ',
        maxBudgetUsd: 1,
      }),
    ).toThrowError(/stopCondition/i);

    const goal = coord.createGoal({
      tenantId: 't1',
      workspaceId: 'w1',
      objective: 'Ship Phase 4',
      planSteps: ['s1', 's2'],
      stopCondition: 'All unit tests green',
      maxBudgetUsd: 0.5,
    });
    expect(coord.recordTeamSpend(goal.goalId, 't1', 0.3).spentUsd).toBe(0.3);
    expect(() => coord.recordTeamSpend(goal.goalId, 't1', 0.25)).toThrowError(/exceeds goal budget/i);
  });
});
