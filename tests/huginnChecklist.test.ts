import { describe, expect, it } from 'vitest';
import { buildChecklist, isoWeek, tickWrites } from '../supabase/functions/_shared/huginn/checklist.ts';
import type { DayPlanRow, HuginnInput, TaskRow } from '../supabase/functions/_shared/huginn/types.ts';
import { SUPPS } from '../supabase/functions/_shared/viking/data.ts';
import { emptyData } from '../supabase/functions/_shared/viking/logic.ts';

const D = '2026-12-04';
const plan = (date: string, wakeAt: string): DayPlanRow => ({ date, wakeAt, bedAt: null, napFrom: null, napTo: null, shiftKind: null });
const task = (o: Partial<TaskRow>): TaskRow => ({ id: 't', title: 'T', list: 'l', dueOn: null, doneAt: null, skippedAt: null, recur: null, ...o });
const mk = (o: Partial<HuginnInput> = {}): HuginnInput => ({
  tz: 'America/Aruba', now: new Date('2026-12-04T18:00:00Z'), sleepNeedH: 8, stepTarget: 8000, health: [], plans: [], shifts: [], tasks: [],
  viking: emptyData(), planCurrent: null, ...o,
});
const find = (i: HuginnInput, id: string, date = D) => buildChecklist(i, date).find((x) => x.id === id);

describe('huginn checklist', () => {
  it('training item from plan, done by workout doc', () => {
    const viking = emptyData();
    viking.workouts.w = { date: D, session: 'UA', week: 1, phase: '1', deload: false, entries: [], savedAt: 1 };
    const planCurrent = { days: [{ date: D, cycleDay: 1, kind: 'gym', session: 'UA' }] } as never;
    expect(find(mk({ viking, planCurrent }), `train:${D}`)).toMatchObject({ label: 'Upper A', done: true, auto: true, tappable: false });
  });
  it('omits training on rest days and falls back to docs without a plan day', () => {
    const planCurrent = { days: [{ date: D, cycleDay: 1, kind: 'rest' }] } as never;
    expect(find(mk({ planCurrent }), `train:${D}`)).toBeUndefined();
    const viking = emptyData();
    viking.rides.r = { date: D, type: 'easy', minutes: 45 };
    expect(find(mk({ viking }), `train:${D}`)).toMatchObject({ label: 'easy · 45 min', done: true });
  });
  it('protein done from ticked items', () => {
    const viking = emptyData();
    viking.nutrition[D] = { date: D, items: { m1: true, shake: true, m2: true, bowl: true } };
    expect(find(mk({ viking }), 'fuel:protein')).toMatchObject({ done: true, tappable: false });
    expect(find(mk(), 'fuel:protein')!.done).toBe(false);
  });
  it('task done 05:00Z on night-shift plans belongs to 12-04, not 12-05', () => {
    const plans = [plan('2026-12-04', '2026-12-04T17:00:00Z'), plan('2026-12-05', '2026-12-05T17:00:00Z')];
    const tasks = [task({ id: 'abc', doneAt: '2026-12-05T05:00:00Z' })];
    expect(find(mk({ plans, tasks }), 'task:abc')!.done).toBe(true);
    expect(find(mk({ plans, tasks }), 'task:abc', '2026-12-05')).toBeUndefined();
  });
  it('orders and filters tasks', () => {
    const tasks = [task({ id: 'a', title: 'B', dueOn: D }), task({ id: 'b', title: 'Z', dueOn: '2026-12-01' }),
      task({ id: 'c', title: 'S', dueOn: D, skippedAt: 'x' }), task({ id: 'd', title: 'F', dueOn: '2026-12-09' })];
    const ids = buildChecklist(mk({ tasks }), D).filter((i) => i.group === 'tasks').map((i) => i.id);
    expect(ids).toEqual(['task:b', 'task:a']);
  });
  it('weigh-in per ISO week', () => {
    expect(isoWeek('2026-12-04')).toBe('2026-W49');
    expect(isoWeek('2027-01-01')).toBe('2026-W53');
    const viking = emptyData();
    viking.weights.x = { date: '2026-12-02', kg: 90 };
    expect(find(mk({ viking }), 'weigh:2026-W49')).toMatchObject({ done: true, auto: true, tappable: true });
    expect(find(mk({ viking }), 'weigh:2026-W49', '2026-12-01')!.done).toBe(false);
  });
  it('tick writes', () => {
    const now = new Date('2026-12-04T18:00:00Z');
    expect(tickWrites('fuel:water', true, D, now, mk())).toEqual([{ kind: 'viking', coll: 'nutrition', docId: D, patch: { date: D, water: 3.5 } }]);
    const s = tickWrites('fuel:supps', true, D, now, mk())[0] as unknown as { coll: string; patch: { supps: Record<string, boolean> } };
    expect(s.coll).toBe('recovery');
    expect(Object.keys(s.patch.supps)).toEqual(SUPPS.map(([k]) => k));
    expect(Object.values(s.patch.supps).every(Boolean)).toBe(true);
    const viking = emptyData();
    viking.nutrition[D] = { date: D, items: { m1: true } };
    expect(tickWrites('fuel:shake', true, D, now, mk({ viking }))[0]).toMatchObject({ patch: { items: { m1: true, shake: true } } });
    const tasks = [task({ id: 'abc', dueOn: D })];
    expect(tickWrites('task:abc', true, D, now, mk({ tasks }))).toEqual([{ kind: 'task', id: 'abc', doneAt: now.toISOString() }]);
  });
  it('throws on bad ticks', () => {
    const now = new Date('2026-12-04T18:00:00Z');
    expect(() => tickWrites('fuel:protein', true, D, now, mk())).toThrow();
    expect(() => tickWrites('weigh:2026-W49', true, D, now, mk())).toThrow();
    const tasks = [task({ id: 'abc', dueOn: D, doneAt: '2026-12-03T15:00:00Z' })];
    expect(() => tickWrites('task:abc', false, D, now, mk({ tasks }))).toThrow();
  });
  it('unticking a task that was never done says so', () => {
    const now = new Date('2026-12-04T18:00:00Z');
    const tasks = [task({ id: 'abc', dueOn: D })];
    expect(() => tickWrites('task:abc', false, D, now, mk({ tasks }))).toThrow('task is not done');
  });
  it('water untick takes one target off, keeping the rest of a typed amount', () => {
    const now = new Date('2026-12-04T18:00:00Z');
    const water = (w: number | undefined) => {
      const viking = emptyData();
      viking.nutrition[D] = { date: D, ...(w === undefined ? {} : { water: w }) };
      return (tickWrites('fuel:water', false, D, now, mk({ viking }))[0] as unknown as { patch: { water: number } }).patch.water;
    };
    expect(water(5.2)).toBe(1.7);
    expect(water(3.5)).toBe(0);
    expect(water(2)).toBe(0);
    expect(water(undefined)).toBe(0);
    expect(tickWrites('fuel:water', false, D, now, mk())).toEqual([{ kind: 'viking', coll: 'nutrition', docId: D, patch: { date: D, water: 0 } }]);
  });
  it('supps tick keeps keys THE SYSTEM stores beyond SUPPS', () => {
    const now = new Date('2026-12-04T18:00:00Z');
    const viking = emptyData();
    viking.recovery[D] = { date: D, supps: { creatine: false, ashwa: true } };
    const patch = (tickWrites('fuel:supps', true, D, now, mk({ viking }))[0] as unknown as { patch: { supps: Record<string, boolean> } }).patch;
    expect(patch.supps.ashwa).toBe(true);
    expect(SUPPS.every(([k]) => patch.supps[k] === true)).toBe(true);
    const off = (tickWrites('fuel:supps', false, D, now, mk({ viking }))[0] as unknown as { patch: { supps: Record<string, boolean> } }).patch;
    expect(off.supps).toEqual({ ashwa: true, ...Object.fromEntries(SUPPS.map(([k]) => [k, false])) });
  });

  describe('steps', () => {
    const S = '2026-12-05';
    const withSteps = (steps?: number, date = S) => mk({ health: [steps === undefined ? { date } : { date, steps }] });
    it('stepsItem', () => {
      expect(find(withSteps(1664), `steps:${S}`, S)).toEqual({
        id: `steps:${S}`, group: 'training', label: 'Steps 1,664 / 8,000', done: false, auto: true, tappable: false,
      });
    });
    it('labelUsesOwnerTarget', () => {
      const i = mk({ stepTarget: 10000, health: [{ date: S, steps: 8500 }] });
      expect(find(i, `steps:${S}`, S)).toMatchObject({ label: 'Steps 8,500 / 10,000', done: false });
    });
    it('exactlyTargetIsDone', () => expect(find(withSteps(8000), `steps:${S}`, S)!.done).toBe(true));
    it('labelRoundsAndGroups', () => expect(find(withSteps(12345.6), `steps:${S}`, S)!.label).toBe('Steps 12,346 / 8,000'));
    it('noItemBeforeSince', () => {
      const ids = buildChecklist(withSteps(9000, '2026-12-04'), '2026-12-04').map((i) => i.id);
      expect(ids.some((id) => id.startsWith('steps:'))).toBe(false);
    });
    it('noItemWithoutSteps', () => {
      expect(find(mk(), `steps:${S}`, S)).toBeUndefined();
      expect(find(withSteps(undefined), `steps:${S}`, S)).toBeUndefined();
    });
    it('orderAfterTraining', () => {
      const viking = emptyData();
      viking.rides.r = { date: S, type: 'easy', minutes: 45 };
      const ids = buildChecklist(mk({ viking, health: [{ date: S, steps: 500 }] }), S).map((i) => i.id);
      expect(ids.slice(0, 3)).toEqual([`train:${S}`, `steps:${S}`, 'fuel:' + ids[2].slice(5)]);
      expect(ids[2].startsWith('fuel:')).toBe(true);
    });
    it('stepsNotTappable', () => {
      expect(() => tickWrites(`steps:${S}`, true, S, new Date('2026-12-05T18:00:00Z'), withSteps(100))).toThrow(/not tappable/);
    });
  });
});
