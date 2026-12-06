import { describe, expect, it } from 'vitest';
import {
  applyWrites, chunks, writeInsights, dayRows, daysToWrite, eventRows, inputFromRows, insertedEvents, prevFromRows, statRows, xpUpserts, type MergeDoc, type SourceRows,
} from '../supabase/functions/_shared/huginn/store.ts';
import type { ComputeResult, HuginnEvent, XpRow } from '../supabase/functions/_shared/huginn/types.ts';

const NOW = new Date('2026-12-04T16:00:00Z');
const U = 'user-1';

const src = (o: Partial<SourceRows> = {}): SourceRows => ({
  profile: { timezone: 'America/Aruba', prefs: {} }, health: [], plans: [], shifts: [], tasks: [], docs: [], ...o,
});

describe('inputFromRows', () => {
  it('timezone and sleep need come from life_profile, with safe defaults', () => {
    expect(inputFromRows(src({ profile: { timezone: 'Not/AZone', prefs: { sleepHours: 7.5 } } }), NOW)).toMatchObject({ tz: 'America/Aruba', sleepNeedH: 7.5, now: NOW });
    expect(inputFromRows(src({ profile: { timezone: 'Europe/Amsterdam', prefs: null } }), NOW)).toMatchObject({ tz: 'Europe/Amsterdam', sleepNeedH: 8 });
  });

  it('step target comes from the owner\'s stepTarget setting, 8000 by default', () => {
    expect(inputFromRows(src({ profile: { timezone: 'America/Aruba', prefs: { stepTarget: 10000 } } }), NOW).stepTarget).toBe(10000);
    expect(inputFromRows(src({ profile: { timezone: 'America/Aruba', prefs: null } }), NOW).stepTarget).toBe(8000);
  });

  it('maps life_health data to HealthDay, keeping only finite numbers and hrvStatus', () => {
    const input = inputFromRows(src({
      health: [{ local_date: '2026-12-04', data: { hrv: 24, rhr: 67, sleepH: 5.73, sleepScore: 68, bodyBattery: 31, sleepStress: 25, hrvStatus: 'LOW', steps: 9000, readiness: 'x' } },
        { local_date: '2026-12-03', data: { hrv: 'n/a', sleepH: null, steps: '9000' } }],
    }), NOW);
    expect(input.health).toEqual([
      { date: '2026-12-03' },
      { date: '2026-12-04', hrv: 24, rhr: 67, sleepH: 5.73, sleepScore: 68, bodyBattery: 31, sleepStress: 25, steps: 9000, hrvStatus: 'LOW' },
    ]);
  });

  it('maps life_health respiration (breaths per minute during sleep) to resp', () => {
    const input = inputFromRows(src({ health: [{ local_date: '2026-12-04', data: { respiration: 14.2, rhr: 52 } }, { local_date: '2026-12-05', data: { respiration: 'x' } }] }), NOW);
    expect(input.health).toEqual([{ date: '2026-12-04', rhr: 52, resp: 14.2 }, { date: '2026-12-05' }]);
  });

  it('maps life_day_plan rows with ISO timestamps', () => {
    const input = inputFromRows(src({
      plans: [{ local_date: '2026-12-04', wake_at: '2026-12-04T17:00:00+00:00', bed_at: null, nap_from: null, nap_to: null, shift_kind: 'Night' }],
    }), NOW);
    expect(input.plans).toEqual([{ date: '2026-12-04', wakeAt: '2026-12-04T17:00:00.000Z', bedAt: null, napFrom: null, napTo: null, shiftKind: 'Night' }]);
  });

  it('classifies shifts by local start hour (the roster label is free text)', () => {
    const input = inputFromRows(src({
      shifts: [
        { starts_at: '2026-12-05T01:00:00+00:00', ends_at: '2026-12-05T09:00:00+00:00', kind: 'Shift' }, // 21:00 Aruba
        { starts_at: '2026-12-06T10:00:00+00:00', ends_at: '2026-12-06T18:00:00+00:00', kind: 'Night?' }, // 06:00 Aruba
      ],
    }), NOW);
    expect(input.shifts.map((s) => s.kind)).toEqual(['night', 'morning']);
    expect(input.shifts[0]).toEqual({ startsAt: '2026-12-05T01:00:00.000Z', endsAt: '2026-12-05T09:00:00.000Z', kind: 'night' });
  });

  it('maps life_tasks rows', () => {
    const input = inputFromRows(src({
      tasks: [{ id: 't1', title: 'Bank', list: 'Errands', due_on: '2026-12-04', done_at: '2026-12-04T15:00:00+00:00', skipped_at: null, recur: null }],
    }), NOW);
    expect(input.tasks).toEqual([{ id: 't1', title: 'Bank', list: 'Errands', dueOn: '2026-12-04', doneAt: '2026-12-04T15:00:00.000Z', skippedAt: null, recur: null }]);
  });

  it('places viking_docs into VikingData and takes plan/current', () => {
    const current = { builtAt: 'x', date: '2026-12-04', week: 3, phase: '1', deload: false, cycleDay: 2, hash: 'h', days: [], suggestions: [] };
    const input = inputFromRows(src({
      docs: [
        { coll: 'settings', doc_id: 'settings', data: { startDate: '2026-11-01' } },
        { coll: 'weights', doc_id: '2026-12-01', data: { date: '2026-12-01', kg: 99.4 } },
        { coll: 'plan', doc_id: 'current', data: current },
        { coll: 'plan', doc_id: 'state', data: { x: 1 } },
        { coll: 'garmin_in', doc_id: '123', data: {} },
      ],
    }), NOW);
    expect(input.viking.settings).toEqual({ startDate: '2026-11-01' });
    expect(input.viking.weights).toEqual({ '2026-12-01': { date: '2026-12-01', kg: 99.4 } });
    expect(input.planCurrent).toEqual(current);
    expect(Object.keys(input.viking)).not.toContain('garmin_in');
    expect(Object.keys(input.viking)).not.toContain('plan');
  });

  it('no plan/current → planCurrent null', () => {
    expect(inputFromRows(src(), NOW).planCurrent).toBeNull();
  });

  it('builds fresh arrays on every call (dayOf memoizes per plans array)', () => {
    const rows = src({ plans: [{ local_date: '2026-12-04', wake_at: null, bed_at: null, nap_from: null, nap_to: null, shift_kind: null }] });
    const a = inputFromRows(rows, NOW), b = inputFromRows(rows, NOW);
    expect(a.plans).not.toBe(b.plans);
    expect(a.plans).toEqual(b.plans);
  });
});

describe('xpUpserts', () => {
  const g = (o: Partial<XpRow>): XpRow => ({ date: '2026-12-04', stat: 'str', amount: 40, source: 'gym', ref: 'w1', ...o });

  it('sums rows that share a key', () => {
    expect(xpUpserts(U, [g({}), g({ amount: 5 })], [])).toEqual([
      { user_id: U, local_date: '2026-12-04', stat: 'str', amount: 45, source: 'gym', ref: 'w1' },
    ]);
  });

  it('zeroes stored rows missing from this run, never drops them; unchanged and already-zero rows are skipped', () => {
    const out = xpUpserts(U, [g({}), g({ ref: 'w2', amount: 40 })], [
      { local_date: '2026-12-04', stat: 'str', source: 'gym', ref: 'w1', amount: 40 },
      { local_date: '2026-12-04', stat: 'str', source: 'gym', ref: 'w2', amount: 20 },
      { local_date: '2026-12-02', stat: 'ord', source: 'task', ref: 't9', amount: 10 },
      { local_date: '2026-12-01', stat: 'ord', source: 'task', ref: 't8', amount: 0 },
    ]);
    expect(out).toEqual([
      { user_id: U, local_date: '2026-12-04', stat: 'str', amount: 40, source: 'gym', ref: 'w2' },
      { user_id: U, local_date: '2026-12-02', stat: 'ord', amount: 0, source: 'task', ref: 't9' },
    ]);
  });

  it('a zeroed row that comes back is written again', () => {
    expect(xpUpserts(U, [g({})], [{ local_date: '2026-12-04', stat: 'str', source: 'gym', ref: 'w1', amount: 0 }])).toEqual([
      { user_id: U, local_date: '2026-12-04', stat: 'str', amount: 40, source: 'gym', ref: 'w1' },
    ]);
  });

  it('stored numeric amounts as strings are handled', () => {
    expect(xpUpserts(U, [], [{ local_date: '2026-12-02', stat: 'ord', source: 'task', ref: 't9', amount: '10' }])).toHaveLength(1);
    expect(xpUpserts(U, [], [{ local_date: '2026-12-02', stat: 'ord', source: 'task', ref: 't9', amount: '0' }])).toHaveLength(0);
  });
});

const result: ComputeResult = {
  today: '2026-12-04',
  days: [{ date: '2026-12-04', readiness: null, forecast: null, checklist: [], metrics: { hrv: 24 } }],
  xp: [],
  stats: [
    { stat: 'str', xp: 480, level: 4, lastXpDate: '2026-12-04', fading: false, nextLevelEta: '2026-12-10' },
    { stat: 'end', xp: 0, level: 1, lastXpDate: null, fading: false, nextLevelEta: null },
    { stat: 'rec', xp: 0, level: 1, lastXpDate: null, fading: false, nextLevelEta: null },
    { stat: 'dis', xp: 0, level: 1, lastXpDate: '2026-11-20', fading: true, nextLevelEta: null },
    { stat: 'phy', xp: 0, level: 1, lastXpDate: null, fading: false, nextLevelEta: null },
    { stat: 'ord', xp: 0, level: 1, lastXpDate: null, fading: false, nextLevelEta: null },
  ],
  overall: { xp: 480, level: 2 },
};
const AT = '2026-12-04T16:00:00.000Z';

describe('statRows / dayRows', () => {
  it('six stats plus the overall "all" row', () => {
    const rows = statRows(U, result, AT);
    expect(rows).toHaveLength(7);
    expect(rows[0]).toEqual({ user_id: U, stat: 'str', xp: 480, level: 4, last_xp_date: '2026-12-04', fading: false, next_level_eta: '2026-12-10', updated_at: AT });
    expect(rows[6]).toEqual({ user_id: U, stat: 'all', xp: 480, level: 2, last_xp_date: '2026-12-04', fading: false, next_level_eta: null, updated_at: AT });
  });

  it('day rows in column shape', () => {
    expect(dayRows(U, result, AT)).toEqual([
      { user_id: U, local_date: '2026-12-04', readiness: null, forecast: null, checklist: [], metrics: { hrv: 24 }, updated_at: AT },
    ]);
  });
});

describe('daysToWrite', () => {
  const days = ['2026-11-01', '2026-11-04', '2026-11-05', '2026-11-20', '2026-12-04']
    .map((date) => ({ date, readiness: null, forecast: null, checklist: [], metrics: null }));
  it('later runs write only the last 30 days (today and the 29 before)', () => {
    expect(daysToWrite(days, '2026-12-04', false).map((d) => d.date)).toEqual(['2026-11-05', '2026-11-20', '2026-12-04']);
  });
  it('first run (no stored huginn_stats rows) writes every day', () => {
    expect(daysToWrite(days, '2026-12-04', true)).toEqual(days);
  });
});

describe('prevFromRows', () => {
  it('no stored rows → first run (null, null)', () => {
    expect(prevFromRows([])).toEqual({ prev: null, prevOverallLevel: null });
  });

  it('maps stored rows back to StatState and the overall level', () => {
    const back = prevFromRows(statRows(U, result, AT).map((r) => ({ ...r, xp: String(r.xp) })));
    expect(back.prev).toEqual(result.stats);
    expect(back.prevOverallLevel).toBe(2);
  });

  it('no "all" row → overall level null', () => {
    expect(prevFromRows(statRows(U, result, AT).slice(0, 6)).prevOverallLevel).toBeNull();
  });
});

describe('events', () => {
  const evs: HuginnEvent[] = [
    { kind: 'level_up', stat: 'str', date: '2026-12-04', payload: { level: 4 }, sendAfter: AT },
    { kind: 'low_forecast', stat: null, date: '2026-12-04', payload: { score: 45, why: 'steady' }, sendAfter: '2026-12-05T00:00:00.000Z' },
  ];

  it('event rows store a null stat as "" (ruling R1)', () => {
    expect(eventRows(U, evs)).toEqual([
      { user_id: U, kind: 'level_up', stat: 'str', local_date: '2026-12-04', payload: { level: 4 }, send_after: AT },
      { user_id: U, kind: 'low_forecast', stat: '', local_date: '2026-12-04', payload: { score: 45, why: 'steady' }, send_after: '2026-12-05T00:00:00.000Z' },
    ]);
  });

  it('insertedEvents keeps only the events the insert returned', () => {
    expect(insertedEvents(evs, [{ kind: 'low_forecast', stat: '', local_date: '2026-12-04' }])).toEqual([evs[1]]);
    expect(insertedEvents(evs, [])).toEqual([]);
  });
});

describe('chunks', () => {
  it('splits into batches', () => {
    expect(chunks([1, 2, 3, 4, 5], 2)).toEqual([[1, 2], [3, 4], [5]]);
    expect(chunks([], 2)).toEqual([]);
  });
});

describe('applyWrites', () => {
  it('viking patches go through the compare-and-set merge (insert when missing); tasks update done_at + updated_at for the owner', async () => {
    const merges: unknown[][] = [];
    const merge: MergeDoc = async (...args) => { merges.push(args); return true; };
    const calls: Array<{ table: string; update: Record<string, unknown>; eq: Array<[string, unknown]> }> = [];
    const db = {
      from(table: string) {
        return {
          update(update: Record<string, unknown>) {
            const call = { table, update, eq: [] as Array<[string, unknown]> };
            calls.push(call);
            const chain = { eq(col: string, v: unknown) { call.eq.push([col, v]); return Object.assign(Promise.resolve({ error: null }), chain); } };
            return chain;
          },
          upsert() { throw new Error('tick writes must not upsert viking_docs directly'); },
        };
      },
    };
    await applyWrites(db, U, [
      { kind: 'viking', coll: 'nutrition', docId: '2026-12-04', patch: { date: '2026-12-04', water: 3.5 } },
      { kind: 'task', id: 't1', doneAt: '2026-12-04T16:00:00.000Z' },
    ], merge);
    expect(merges).toEqual([[db, U, 'nutrition', '2026-12-04', { date: '2026-12-04', water: 3.5 }, true]]);
    expect(calls).toHaveLength(1);
    expect(calls[0].table).toBe('life_tasks');
    expect(calls[0].update.done_at).toBe('2026-12-04T16:00:00.000Z');
    expect(typeof calls[0].update.updated_at).toBe('string');
    expect(calls[0].eq).toEqual([['id', 't1'], ['user_id', U]]);
  });
});

describe('writeInsights', () => {
  const row = { user_id: U, data: {}, computed_at: NOW.toISOString() };
  const dbWith = (error: { message: string } | null, seen: unknown[]) => ({
    from(table: string) { return { upsert(r: unknown, o: unknown) { seen.push([table, r, o]); return Promise.resolve({ error }); } }; },
  });
  it('upserts the one insights row per owner', async () => {
    const seen: unknown[] = [];
    expect(await writeInsights(dbWith(null, seen), row)).toBe(true);
    expect(seen).toEqual([['huginn_insights', [row], { onConflict: 'user_id' }]]);
  });
  it('a failed write (say the table is not migrated yet) is logged, not thrown: events and stats are already saved', async () => {
    const logged: unknown[] = [];
    const orig = console.error;
    console.error = (...a: unknown[]) => { logged.push(a.join(' ')); };
    try {
      expect(await writeInsights(dbWith({ message: 'relation "huginn_insights" does not exist' }, []), row)).toBe(false);
    } finally { console.error = orig; }
    expect(logged).toEqual(['huginn_insights upsert failed: relation "huginn_insights" does not exist']);
  });
});
