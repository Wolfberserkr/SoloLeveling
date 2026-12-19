import { describe, expect, it } from 'vitest';
import { hashKey, widgetReply, type WidgetStore } from '../supabase/functions/_shared/viking/widget.ts';
import type { PlanCurrent } from '../supabase/functions/_shared/viking/planner.ts';

const KEY = 'k'.repeat(43);
const plan: PlanCurrent = {
  builtAt: '2026-12-19T10:00:00Z', date: '2026-12-19', week: 9, phase: '2', deload: false, cycleDay: 1, hash: 'h',
  days: [
    { date: '2026-12-19', cycleDay: 1, kind: 'gym', session: 'UA' },
    { date: '2026-12-20', cycleDay: 2, kind: 'rest' },
  ],
  suggestions: [],
};

function store(user: string | null, p: PlanCurrent | null) {
  const calls: string[] = [];
  const s: WidgetStore = {
    userByHash: async (h) => { calls.push(`user:${h}`); return user; },
    plan: async (u) => { calls.push(`plan:${u}`); return p; },
  };
  return { s, calls };
}

describe('watch-widget', () => {
  it('hashes a key to lowercase hex sha-256', async () => {
    expect(await hashKey('abc')).toBe('ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');
  });

  it('refuses a missing or short key without touching the store', async () => {
    const { s, calls } = store('u1', plan);
    expect((await widgetReply(null, s)).status).toBe(401);
    expect((await widgetReply('x'.repeat(31), s)).status).toBe(401);
    expect(calls).toHaveLength(0);
  });

  it('refuses an unknown key', async () => {
    const { s, calls } = store(null, plan);
    expect((await widgetReply(KEY, s)).status).toBe(401);
    expect(calls).toEqual([`user:${await hashKey(KEY)}`]);
  });

  it("returns the cards of the key owner's plan", async () => {
    const { s, calls } = store('u1', plan);
    const r = await widgetReply(KEY, s);
    expect(r.status).toBe(200);
    if (r.status !== 200) return;
    expect(r.body.cards).toHaveLength(1);
    expect(r.body.builtAt).toBe(plan.builtAt);
    expect(calls).toContain('plan:u1');
  });

  it('returns no cards when the owner has no plan', async () => {
    const { s } = store('u1', null);
    expect(await widgetReply(KEY, s)).toEqual({ status: 200, body: { builtAt: null, cards: [] } });
  });
});
