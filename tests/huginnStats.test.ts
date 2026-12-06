import { describe, expect, it } from 'vitest';
import { diffEvents, eventText } from '../supabase/functions/_shared/huginn/events.ts';
import { insightsFor } from '../supabase/functions/_shared/huginn/insights.ts';
import { replay } from '../supabase/functions/_shared/huginn/replay.ts';
import { STATS, type ComputeResult, type DayRow, type HealthDay, type HuginnInput, type ShiftRow, type StatKey, type TaskRow } from '../supabase/functions/_shared/huginn/types.ts';
import { grantsFor, levelFor, xpForLevel } from '../supabase/functions/_shared/huginn/xp.ts';
import { addDays } from '../supabase/functions/_shared/lifeLogic.ts';
import type { SessionKey } from '../supabase/functions/_shared/viking/data.ts';
import { emptyData, type VikingData } from '../supabase/functions/_shared/viking/logic.ts';

const TZ = 'America/Aruba'; // UTC-4, no DST
/** Local noon on `date` in Aruba. */
const noon = (date: string) => new Date(`${date}T16:00:00Z`);
const mk = (o: Partial<HuginnInput> = {}): HuginnInput => ({
  tz: TZ, now: noon('2026-12-04'), sleepNeedH: 8, stepTarget: 8000, health: [], plans: [], shifts: [], tasks: [],
  viking: emptyData(), planCurrent: null, ...o,
});
const gym = (v: VikingData, date: string, session: SessionKey = 'UA', entries: Array<{ ex: string; sets: Array<{ kg: number; reps: number }> }> = []) => {
  v.workouts[`w-${date}`] = { date, session, week: 1, phase: '1', deload: false, entries, savedAt: 1 };
};
const stat = (r: ComputeResult, s: StatKey) => r.stats.find((x) => x.stat === s)!;
const rows = (r: ComputeResult, s: StatKey, source?: string) => r.xp.filter((x) => x.stat === s && (!source || x.source === source));
const emptyDay = (date: string): DayRow => ({ date, readiness: null, forecast: null, checklist: [], metrics: null });

describe('level curve', () => {
  it('xpForLevel and levelFor', () => {
    expect(xpForLevel(1, 25)).toBe(0);
    expect(xpForLevel(2, 25)).toBe(100);
    expect(levelFor(99, 25)).toBe(1);
    expect(levelFor(100, 25)).toBe(2);
    expect(levelFor(480, 25)).toBe(4);
    expect(levelFor(0, 25)).toBe(1);
    expect(levelFor(-5, 25)).toBe(1);
    expect(levelFor(1e12, 25)).toBe(100);
    for (let n = 1; n <= 100; n++) expect(levelFor(xpForLevel(n, 25), 25)).toBe(n);
  });
});

describe('replay: strength', () => {
  it('spec pin: four weeks of 3 gym sessions per week → Strength level 4–6', () => {
    const viking = emptyData();
    for (let w = 0; w < 4; w++) for (const d of [0, 2, 4]) gym(viking, addDays('2026-11-02', w * 7 + d));
    const r = replay(mk({ viking, now: noon('2026-11-29') }));
    expect(stat(r, 'str').xp).toBe(480);
    expect(stat(r, 'str').level).toBeGreaterThanOrEqual(4);
    expect(stat(r, 'str').level).toBeLessThanOrEqual(6);
    expect(r.today).toBe('2026-11-29');
    expect(r.days[0].date).toBe('2026-11-02');
    expect(r.days.at(-1)!.date).toBe('2026-11-29');
    for (const s of STATS.filter((x) => x !== 'str')) expect(stat(r, s).xp).toBe(0);
    expect(r.overall).toEqual({ xp: 480, level: levelFor(480, 150) });
  });
  it('idle 7 days → no decay; idle 10 days → start × 0.99³; never below level 1', () => {
    const viking = emptyData();
    for (const d of ['2026-11-01', '2026-11-03', '2026-11-05']) gym(viking, d);
    const at7 = replay(mk({ viking, now: noon('2026-11-12') }));
    expect(stat(at7, 'str').xp).toBe(120);
    expect(rows(at7, 'str', 'decay')).toEqual([]);
    expect(stat(at7, 'str').fading).toBe(false);
    const at10 = replay(mk({ viking, now: noon('2026-11-15') }));
    expect(Math.abs(stat(at10, 'str').xp - 120 * 0.99 ** 3)).toBeLessThanOrEqual(0.01);
    expect(rows(at10, 'str', 'decay').map((x) => x.date)).toEqual(['2026-11-13', '2026-11-14', '2026-11-15']);
    expect(rows(at10, 'str', 'decay').every((x) => x.amount < 0)).toBe(true);
    expect(stat(at10, 'str').fading).toBe(true);
    expect(stat(at10, 'str').lastXpDate).toBe('2026-11-05');
    const late = replay(mk({ viking, now: noon('2027-11-01') }));
    expect(stat(late, 'str').level).toBe(1);
    expect(stat(late, 'str').xp).toBeGreaterThanOrEqual(0);
  });
  it('PR XP only when a main lift beats its previous best; first appearance earns none', () => {
    const viking = emptyData();
    gym(viking, '2026-11-01', 'UA', [{ ex: 'bench', sets: [{ kg: 80, reps: 5 }] }, { ex: 'dbsp', sets: [{ kg: 20, reps: 8 }] }]);
    gym(viking, '2026-11-03', 'UA', [{ ex: 'bench', sets: [{ kg: 80, reps: 5 }] }, { ex: 'dbsp', sets: [{ kg: 30, reps: 8 }] }]);
    gym(viking, '2026-11-05', 'UA', [{ ex: 'bench', sets: [{ kg: 82.5, reps: 5 }] }]);
    const r = replay(mk({ viking, now: noon('2026-11-06') }));
    expect(rows(r, 'str', 'pr')).toEqual([{ date: '2026-11-05', stat: 'str', amount: 20, source: 'pr', ref: 'bench:2026-11-05' }]);
    expect(rows(r, 'str', 'gym').map((x) => x.ref)).toEqual(['w-2026-11-01', 'w-2026-11-03', 'w-2026-11-05']);
  });
});

describe('replay: physique', () => {
  it('idle 13 days → no decay; 16 days → decays', () => {
    const viking = emptyData();
    viking.weights['2026-11-02'] = { date: '2026-11-02', kg: 100 };
    const at13 = replay(mk({ viking, now: noon('2026-11-15') }));
    expect(stat(at13, 'phy').xp).toBe(25);
    expect(rows(at13, 'phy', 'decay')).toEqual([]);
    const at16 = replay(mk({ viking, now: noon('2026-11-18') }));
    expect(rows(at16, 'phy', 'decay')).toHaveLength(2);
    expect(stat(at16, 'phy').xp).toBeLessThan(25);
  });
  it('waist entries: +10 once per ISO week, ref = the ISO week; replay starts at the first waist entry', () => {
    const viking = emptyData();
    for (const d of ['2026-11-10', '2026-11-12', '2026-11-17']) viking.waist[d] = { date: d, cm: 100 };
    const r = replay(mk({ viking, now: noon('2026-11-20') }));
    expect(r.days[0].date).toBe('2026-11-10');
    expect(rows(r, 'phy', 'waist')).toEqual([
      { date: '2026-11-10', stat: 'phy', amount: 10, source: 'waist', ref: '2026-W46' },
      { date: '2026-11-17', stat: 'phy', amount: 10, source: 'waist', ref: '2026-W47' },
    ]);
    expect(stat(r, 'phy').xp).toBe(20);
  });
  it('weigh-in once per ISO week, toward the band, checkpoint met once', () => {
    const viking = emptyData();
    viking.settings = { startDate: '2026-08-03', startWeight: 102, phaseMode: 'auto', kcalAdjust: 0 }; // Monday; wk 13 = 26 Oct–1 Nov
    for (const [d, kg] of [['2026-10-12', 99], ['2026-10-14', 98.5], ['2026-10-21', 98], ['2026-10-28', 96.5], ['2026-10-29', 96]] as const) {
      viking.weights[d] = { date: d, kg };
    }
    const r = replay(mk({ viking, now: noon('2026-11-04') }));
    expect(rows(r, 'phy', 'weigh_in').map((x) => [x.date, x.ref])).toEqual([
      ['2026-10-12', '2026-W42'], ['2026-10-21', '2026-W43'], ['2026-10-28', '2026-W44'],
    ]);
    // W43 Sunday: 98 vs 98.5 → closer to Month 3 (95–97); W44 Sunday: Month 3 met, 96 vs 98 → closer to Month 6 (90–92).
    expect(rows(r, 'phy', 'toward').map((x) => [x.date, x.ref])).toEqual([['2026-10-25', '2026-W43'], ['2026-11-01', '2026-W44']]);
    expect(rows(r, 'phy', 'checkpoint')).toEqual([{ date: '2026-10-28', stat: 'phy', amount: 100, source: 'checkpoint', ref: 'Month 3' }]);
  });
});

describe('grantsFor', () => {
  it('endurance: z2 minutes, half easy minutes, ride XP, improved benchmark', () => {
    const viking = emptyData();
    const D = '2026-11-10';
    viking.rides.a = { date: D, type: 'easy', minutes: 60, z2: 50 };
    viking.rides.b = { date: D, type: 'easy', minutes: 40 };
    viking.rides.c = { date: D, type: 'hard', minutes: 50 };
    viking.benchmarks.x = { date: D, bench: 'climb', sec: 250, source: 'manual', savedAt: 1 };
    viking.benchmarks.y = { date: D, bench: 'cadence', rpm: 68, source: 'manual', savedAt: 1 };
    const g = grantsFor(mk({ viking }), D, emptyDay(D)).filter((x) => x.stat === 'end');
    const by = (s: string) => g.filter((x) => x.source === s).map((x) => [x.ref, x.amount]);
    expect(by('z2')).toEqual([['a', 50], ['b', 20]]);
    expect(by('ride')).toEqual([['a', 15], ['b', 15], ['c', 15]]);
    expect(by('bench')).toEqual([['x', 40]]); // 250 s < base 257 s; cadence 68 is further from 80–90 than base 70
  });
  it('recovery: sleep, HRV vs baseline, calm sleep', () => {
    const D = '2026-11-30';
    const health: HealthDay[] = [];
    for (let i = 20; i >= 1; i--) health.push({ date: addDays(D, -i), hrv: 50 });
    health.push({ date: D, hrv: 55, sleepH: 8, sleepStress: 15 });
    const g = grantsFor(mk({ health }), D, emptyDay(D)).filter((x) => x.stat === 'rec');
    expect(g.map((x) => [x.source, x.amount, x.ref])).toEqual([['sleep', 15, D], ['hrv', 10, D], ['calm_sleep', 5, D]]);
    const few = grantsFor(mk({ health: health.slice(-5) }), D, emptyDay(D)).filter((x) => x.source === 'hrv');
    expect(few).toEqual([]);
  });
  it('recovery: HRV status BALANCED earns the HRV XP even below the mean or without a baseline', () => {
    const D = '2026-11-30';
    const health: HealthDay[] = [];
    for (let i = 20; i >= 1; i--) health.push({ date: addDays(D, -i), hrv: 50 });
    const hrvXp = (h: HealthDay[]) => grantsFor(mk({ health: h }), D, emptyDay(D)).filter((x) => x.source === 'hrv').map((x) => [x.amount, x.ref]);
    expect(hrvXp([...health, { date: D, hrv: 45, hrvStatus: 'BALANCED' }])).toEqual([[10, D]]);
    expect(hrvXp([...health, { date: D, hrv: 45, hrvStatus: 'UNBALANCED' }])).toEqual([]);
    expect(hrvXp([{ date: D, hrv: 45, hrvStatus: 'BALANCED' }])).toEqual([[10, D]]);
    expect(hrvXp([{ date: D, hrv: 45, hrvStatus: 'LOW' }])).toEqual([]);
  });
  it('order: task done counts on its wake-to-wake day', () => {
    const plans = [
      { date: '2026-12-03', wakeAt: '2026-12-03T17:00:00Z', bedAt: null, napFrom: null, napTo: null, shiftKind: null },
      { date: '2026-12-04', wakeAt: '2026-12-04T17:00:00Z', bedAt: null, napFrom: null, napTo: null, shiftKind: null },
    ];
    const tasks: TaskRow[] = [{ id: 't1', title: 'T', list: 'l', dueOn: null, doneAt: '2026-12-04T05:00:00Z', skippedAt: null, recur: null }];
    expect(grantsFor(mk({ plans, tasks }), '2026-12-03', emptyDay('2026-12-03')).filter((x) => x.stat === 'ord'))
      .toEqual([{ date: '2026-12-03', stat: 'ord', amount: 10, source: 'task', ref: 't1' }]);
    expect(grantsFor(mk({ plans, tasks }), '2026-12-04', emptyDay('2026-12-04')).filter((x) => x.stat === 'ord')).toEqual([]);
  });
  it('discipline: cycle done ticks, checklist ≥ 80 %, deload week without a hard ride', () => {
    const viking = emptyData();
    viking.settings = { startDate: '2026-10-05', startWeight: 102, phaseMode: 'auto', kcalAdjust: 0 }; // wk 6 = 9–15 Nov
    viking.cycle.c1 = { date: '2026-11-15', day: 3, status: 'done', savedAt: 1 };
    viking.cycle.c2 = { date: '2026-11-15', day: 4, status: 'skip', savedAt: 2 };
    const day: DayRow = { ...emptyDay('2026-11-15'), checklist: Array.from({ length: 5 }, (_, i) => ({ id: `i${i}`, group: 'fuel' as const, label: '', done: i < 4, auto: false, tappable: true })) };
    const g = grantsFor(mk({ viking }), '2026-11-15', day).filter((x) => x.stat === 'dis');
    expect(g.map((x) => [x.source, x.amount, x.ref])).toEqual([['cycle', 20, 'c1'], ['checklist', 10, '2026-11-15'], ['deload', 15, 'wk6']]);
    viking.rides.h = { date: '2026-11-11', type: 'hard', minutes: 50 };
    expect(grantsFor(mk({ viking }), '2026-11-15', emptyDay('2026-11-15')).filter((x) => x.source === 'deload')).toEqual([]);
    expect(grantsFor(mk({ viking }), '2026-11-14', emptyDay('2026-11-14')).filter((x) => x.source === 'deload')).toEqual([]);
  });
});

function rich(): HuginnInput {
  const viking = emptyData();
  viking.settings = { startDate: '2026-09-07', startWeight: 102, phaseMode: 'auto', kcalAdjust: 0 };
  const health: HealthDay[] = [];
  const start = '2026-09-07';
  for (let i = 0; i < 88; i++) {
    const d = addDays(start, i);
    health.push({ date: d, hrv: 50 + (i % 7), rhr: 55 - (i % 3), sleepH: 6 + (i % 4), sleepScore: 70 + (i % 10), bodyBattery: 60 + (i % 20), sleepStress: 10 + (i % 25) });
    if (i % 2 === 0) gym(viking, d, (['UA', 'LA', 'UB', 'LB'] as const)[(i / 2) % 4], [{ ex: 'bench', sets: [{ kg: 70 + i / 4, reps: 5 }] }, { ex: 'squat', sets: [{ kg: 100 + (i % 6), reps: 5 }] }]);
    else viking.rides[`r${i}`] = { date: d, type: i % 3 ? 'easy' : 'hard', minutes: 45 + i, ...(i % 5 ? {} : { z2: 30 }) };
    if (i % 3 === 0) viking.weights[d] = { date: d, kg: 101 - i / 10 };
    if (i % 4 === 0) viking.cycle[`c${i}`] = { date: d, day: (i % 8) + 1, status: 'done', savedAt: i };
    if (i % 10 === 0) viking.benchmarks[`b${i}`] = { date: d, bench: 'climb', sec: 260 - i / 2, source: 'manual', savedAt: i };
  }
  const tasks: TaskRow[] = Array.from({ length: 30 }, (_, i) => ({
    id: `t${i}`, title: `Task ${i}`, list: 'l', dueOn: addDays(start, i * 2), doneAt: i % 3 ? `${addDays(start, i * 2 + 1)}T15:00:00Z` : null, skippedAt: null, recur: null,
  }));
  return mk({ viking, health, tasks, now: noon('2026-12-04') });
}

describe('replay: day rows', () => {
  it('forecast uses the planned session when nothing is logged today', () => {
    const health: HealthDay[] = [{ date: '2026-12-04', hrv: 60, rhr: 50, sleepH: 8, sleepScore: 80, bodyBattery: 70 }];
    const planCurrent = { deload: false, days: [{ date: '2026-12-04', cycleDay: 2, kind: 'gym', session: 'LA' }] } as never;
    const r = replay(mk({ health, planCurrent }));
    expect(r.days).toHaveLength(1);
    expect(r.days[0].forecast!.why).toContain('heavy legs today');
    expect(r.days[0].metrics).toEqual({ hrv: 60, rhr: 50, sleepH: 8, bodyBattery: 70 });
    const viking = emptyData();
    viking.rides.r = { date: '2026-12-04', type: 'easy', minutes: 40 };
    expect(replay(mk({ health, planCurrent, viking })).days[0].forecast!.why).toBe('steady');
  });
  it('forecast gets the last-7 resting HR and sleep-hours series', () => {
    const days = ['2026-12-02', '2026-12-03', '2026-12-04'];
    const rhr = replay(mk({ health: days.map((date, i) => ({ date, rhr: 52 + 2 * i })) }));
    expect(rhr.days.at(-1)!.forecast!.why).toBe('resting HR rising');
    const sleep = replay(mk({ health: days.map((date, i) => ({ date, sleepH: 8 - i })) }));
    expect(sleep.days.at(-1)!.forecast!.why).toBe('sleep trending down');
  });
});

describe('replay: determinism', () => {
  it('replay twice → deep-equal, unique ledger keys', () => {
    const input = rich();
    const a = replay(input);
    const b = replay(input);
    expect(a).toEqual(b);
    expect(JSON.stringify(a)).toBe(JSON.stringify(b));
    const keys = a.xp.map((x) => `${x.date}|${x.stat}|${x.source}|${x.ref}`);
    expect(new Set(keys).size).toBe(keys.length);
    for (const s of STATS) expect(stat(a, s).xp).toBeGreaterThan(0);
    expect(a.overall.xp).toBeCloseTo(a.stats.reduce((t, s) => t + s.xp, 0), 2);
    expect(a.days.at(-1)!.date).toBe('2026-12-04');
    const withHealth = a.days.find((d) => d.date === '2026-11-20')!;
    expect(withHealth.readiness).not.toBeNull();
    expect(withHealth.forecast).not.toBeNull();
    expect(withHealth.metrics).toMatchObject({ hrv: expect.any(Number), rhr: expect.any(Number) });
    expect(a.days.find((d) => d.date === '2026-12-04')!.readiness).toBeNull();
  });
  it('nextLevelEta: a date ahead with recent XP, null with none in the last 14 days', () => {
    const a = replay(rich()); // last gym session 2 Dec
    const eta = stat(a, 'str').nextLevelEta;
    expect(eta).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    expect(eta! > '2026-12-04').toBe(true);
    const viking = emptyData();
    gym(viking, '2026-11-01');
    const idle = replay(mk({ viking, now: noon('2026-11-20') }));
    expect(stat(idle, 'str').nextLevelEta).toBeNull();
  });
});

describe('diffEvents', () => {
  const base = (): { result: ComputeResult; input: HuginnInput } => {
    const viking = emptyData();
    for (let w = 0; w < 4; w++) for (const d of [0, 2, 4]) gym(viking, addDays('2026-11-02', w * 7 + d));
    const input = mk({ viking, now: noon('2026-11-29') });
    return { result: replay(input), input };
  };
  it('first run → no events', () => {
    const { result, input } = base();
    expect(diffEvents(null, null, result, input)).toEqual([]);
  });
  it('one level below for str → exactly one level_up', () => {
    const { result, input } = base();
    const prev = result.stats.map((s) => (s.stat === 'str' ? { ...s, level: s.level - 1 } : s));
    const ev = diffEvents(prev, result.overall.level, result, input);
    expect(ev).toEqual([{ kind: 'level_up', stat: 'str', date: '2026-11-29', payload: { level: stat(result, 'str').level }, sendAfter: input.now.toISOString() }]);
  });
  it('overall level up and fading', () => {
    const viking = emptyData();
    for (const d of ['2026-11-01', '2026-11-03', '2026-11-05']) gym(viking, d);
    const input = mk({ viking, now: noon('2026-11-15') });
    const result = replay(input);
    const prev = result.stats.map((s) => ({ ...s, fading: false }));
    const ev = diffEvents(prev, result.overall.level - 1, result, input);
    expect(ev.map((e) => [e.kind, e.stat, e.payload])).toEqual([
      ['overall_level_up', null, { level: result.overall.level }],
      ['fading', 'str', { idleDays: 10 }],
    ]);
  });
  const lowResult = (): ComputeResult => ({
    today: '2026-12-04',
    days: [{ ...emptyDay('2026-12-04'), forecast: { forDate: '2026-12-05', score: 45, band: 'low', why: 'night shift + heavy legs today' } }],
    xp: [],
    stats: STATS.map((s) => ({ stat: s, xp: 0, level: 1, lastXpDate: null, fading: false, nextLevelEta: null })),
    overall: { xp: 0, level: 1 },
  });
  const low = { kind: 'low_forecast', stat: null, date: '2026-12-04', payload: { score: 45, why: 'night shift + heavy legs today' } };
  it('low forecast is judged at send time: a morning run raises nothing', () => {
    const result = lowResult();
    expect(diffEvents(result.stats, 1, result, mk({ now: new Date('2026-12-04T14:00:00Z') }))).toEqual([]); // 10:00 local
    expect(diffEvents(result.stats, 1, result, mk({ now: new Date('2026-12-04T23:29:00Z') }))).toEqual([]); // 19:29 local
  });
  it('low forecast from 30 min before 20:00 local → sendAfter 20:00', () => {
    const result = lowResult();
    const ev = diffEvents(result.stats, 1, result, mk({ now: new Date('2026-12-04T23:45:00Z') })); // 19:45 local
    expect(ev).toEqual([{ ...low, sendAfter: '2026-12-05T00:00:00.000Z' }]);
    const late = diffEvents(result.stats, 1, result, mk({ now: new Date('2026-12-05T01:30:00Z') }));
    expect(late[0].sendAfter).toBe('2026-12-05T01:30:00.000Z');
  });
  it('low forecast 2 h before a night shift when that is earlier', () => {
    const result = lowResult();
    const night: ShiftRow = { startsAt: '2026-12-04T21:00:00-04:00', endsAt: '2026-12-05T05:00:00-04:00', kind: 'night' };
    expect(diffEvents(result.stats, 1, result, mk({ now: new Date('2026-12-04T22:00:00Z'), shifts: [night] }))).toEqual([]); // 18:00 local
    const ev = diffEvents(result.stats, 1, result, mk({ now: new Date('2026-12-04T22:30:00Z'), shifts: [night] })); // 18:30 local
    expect(ev).toEqual([{ ...low, sendAfter: '2026-12-04T23:00:00.000Z' }]);
  });
  it('forecast at threshold → no event', () => {
    const result = lowResult();
    result.days[0].forecast!.score = 50;
    expect(diffEvents(result.stats, 1, result, mk({ now: new Date('2026-12-04T23:45:00Z') }))).toEqual([]);
  });
  const sick = (): HealthDay[] => {
    const h: HealthDay[] = [];
    for (let i = 30; i >= 1; i--) h.push({ date: addDays('2026-12-04', -i), rhr: 52, hrv: 60, resp: 14 });
    h.push({ date: '2026-12-04', rhr: 59, hrv: 47, resp: 15.4 });
    return h;
  };
  it('possible illness → one illness_watch for the day, after any planned sleep', () => {
    const result = lowResult();
    result.days[0].forecast = null;
    const now = new Date('2026-12-04T14:00:00Z');
    const ev = diffEvents(result.stats, 1, result, mk({ health: sick(), now }));
    expect(ev).toEqual([{
      kind: 'illness_watch', stat: null, date: '2026-12-04', sendAfter: now.toISOString(),
      payload: { signs: [
        { metric: 'rhr', delta: 7, text: 'resting HR +7 bpm' }, { metric: 'hrv', delta: -22, text: 'HRV -22%' }, { metric: 'resp', delta: 1.4, text: 'breathing +1.4/min' },
      ] },
    }]);
    const plans = [{ date: '2026-12-04', wakeAt: '2026-12-04T15:00:00Z', bedAt: '2026-12-04T07:00:00Z', napFrom: null, napTo: null, shiftKind: 'off' }];
    expect(diffEvents(result.stats, 1, result, mk({ health: sick(), plans, now }))[0].sendAfter).toBe('2026-12-04T15:00:00.000Z');
    expect(diffEvents(null, null, result, mk({ health: sick(), now }))).toEqual([]); // first run
    const well = sick().map((h) => (h.date === '2026-12-04' ? { ...h, rhr: 52, hrv: 60, resp: 14 } : h));
    expect(diffEvents(result.stats, 1, result, mk({ health: well, now }))).toEqual([]);
  });
  it('illness_watch is keyed by the health day judged, so the next day re-check of the same reading reuses its key', () => {
    const result = lowResult();
    result.days[0].forecast = null;
    result.today = '2026-12-05'; // 00:30 local on D+1, before that day's health row is in
    const ev = diffEvents(result.stats, 1, result, mk({ health: sick(), now: new Date('2026-12-05T04:30:00Z') }));
    expect(ev.map((e) => [e.kind, e.date])).toEqual([['illness_watch', '2026-12-04']]);
  });
  it('insightsFor bundles the illness check, heat and patterns for the stored row', () => {
    const result = lowResult();
    const ins = insightsFor(mk({ health: sick(), now: new Date('2026-12-04T14:00:00Z') }), result);
    expect(ins.illness.status).toBe('watch');
    expect(ins.heat).toMatchObject({ level: 0, status: 'low' });
    expect(ins.patterns).toEqual([]);
  });

  it('quiet hours: level-up, overall and fading during a planned sleep wait for that wake', () => {
    const viking = emptyData();
    for (const d of ['2026-11-01', '2026-11-03', '2026-11-05']) gym(viking, d);
    const result = replay(mk({ viking, now: noon('2026-11-15') }));
    const prev = result.stats.map((s) => (s.stat === 'str' ? { ...s, level: s.level - 1, fading: false } : s));
    const plans = [
      { date: '2026-11-15', wakeAt: '2026-11-15T11:30:00Z', bedAt: '2026-11-15T03:30:00Z', napFrom: null, napTo: null, shiftKind: 'off' },
      { date: '2026-11-16', wakeAt: '2026-11-16T11:30:00Z', bedAt: '2026-11-16T03:30:00Z', napFrom: null, napTo: null, shiftKind: 'off' },
    ];
    const asleep = diffEvents(prev, result.overall.level - 1, result, mk({ viking, plans, now: new Date('2026-11-16T05:00:00Z') }));
    expect(asleep.map((e) => [e.kind, e.sendAfter])).toEqual([
      ['level_up', '2026-11-16T11:30:00.000Z'], ['overall_level_up', '2026-11-16T11:30:00.000Z'], ['fading', '2026-11-16T11:30:00.000Z'],
    ]);
    const awake = diffEvents(prev, result.overall.level - 1, result, mk({ viking, plans, now: new Date('2026-11-15T16:00:00Z') }));
    expect(awake.every((e) => e.sendAfter === '2026-11-15T16:00:00.000Z')).toBe(true);
    expect(awake).toHaveLength(3);
  });
});

describe('eventText', () => {
  it('writes the illness warning as plain text', () => {
    const e = { kind: 'illness_watch' as const, stat: null, date: '2026-12-04', sendAfter: '2026-12-04T14:00:00.000Z',
      payload: { signs: [{ metric: 'rhr', delta: 7, text: 'resting HR +7 bpm' }, { metric: 'hrv', delta: -22, text: 'HRV -22%' }] } };
    expect(eventText(e)).toBe('Possible illness: resting HR +7 bpm, HRV -22% vs your normal. Rest, drink more, keep training easy today.');
  });
  it('formats Telegram HTML', () => {
    const at = '2026-12-04T14:00:00.000Z';
    expect(eventText({ kind: 'level_up', stat: 'str', date: '2026-12-04', payload: { level: 12 }, sendAfter: at })).toBe('🛡 <b>Strength reached level 12</b>');
    expect(eventText({ kind: 'low_forecast', stat: null, date: '2026-12-04', payload: { score: 48, why: 'night shift + heavy legs today' }, sendAfter: at }))
      .toBe('🌙 <b>Tomorrow ≈ 48</b> · night shift + heavy legs today');
    expect(eventText({ kind: 'fading', stat: 'end', date: '2026-12-04', payload: { idleDays: 8 }, sendAfter: at })).toBe('🍂 <b>Endurance is fading</b> · no rides for 8 days');
    expect(eventText({ kind: 'overall_level_up', stat: null, date: '2026-12-04', payload: { level: 7 }, sendAfter: at })).toContain('<b>Overall level 7</b>');
    expect(eventText({ kind: 'low_forecast', stat: null, date: '2026-12-04', payload: { score: 40, why: 'a < b & c' }, sendAfter: at })).toContain('a &lt; b &amp; c');
  });

  it('an unknown kind (e.g. a row from a newer version) gets a safe generic line', () => {
    const ev = { kind: 'streak<x>', stat: null, date: '2026-12-04', payload: {}, sendAfter: '2026-12-04T14:00:00.000Z' } as unknown as Parameters<typeof eventText>[0];
    const text = eventText(ev);
    expect(typeof text).toBe('string');
    expect(text).toContain('Huginn');
    expect(text).not.toContain('undefined');
    expect(text).not.toContain('<x>');
  });
});
