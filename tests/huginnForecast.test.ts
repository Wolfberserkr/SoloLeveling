import { describe, expect, it } from 'vitest';
import { forecast } from '../supabase/functions/_shared/huginn/forecast.ts';
import type { DayPlanRow, ShiftRow } from '../supabase/functions/_shared/huginn/types.ts';
import { DEFAULT_PREFS, planDay, type LifePrefs, type Shift } from '../supabase/functions/_shared/lifeLogic.ts';

const TZ = 'America/Aruba'; // UTC-4
const D = '2026-12-04';

/** life_day_plan rows exactly as THE SYSTEM's planDay writes them (row D's bedAt is the night BEFORE D). */
function plansFor(days: Array<{ date: string; shift?: Shift; prev?: Shift }>, prefs: LifePrefs = DEFAULT_PREFS): DayPlanRow[] {
  return days.map(({ date, shift, prev }) => {
    const p = planDay(date, shift, prev, prefs, TZ);
    return {
      date, wakeAt: p.wakeAt.toISOString(), bedAt: p.bedAt.toISOString(),
      napFrom: p.napFrom?.toISOString() ?? null, napTo: p.napTo?.toISOString() ?? null, shiftKind: p.kind,
    };
  });
}
const offDays = (prefs: LifePrefs = DEFAULT_PREFS) => plansFor([{ date: '2026-12-03' }, { date: D }, { date: '2026-12-05' }], prefs);

const nightShift: Shift = { startsAt: new Date('2026-12-04T21:00:00-04:00'), endsAt: new Date('2026-12-05T05:00:00-04:00') };
const night: ShiftRow = { startsAt: nightShift.startsAt.toISOString(), endsAt: nightShift.endsAt.toISOString(), kind: 'night' };
const rest = { gym: null, hardRide: false, deload: false };
const flat = (v: number) => Array(7).fill(v);
const base = {
  date: D, tz: TZ, todayScore: 70, last7: flat(70), hrvLast7: flat(60), rhrLast7: flat(55), sleepLast7: flat(8),
  plans: offDays(), shifts: [] as ShiftRow[], sleepNeedH: 8, todayLoad: rest,
};

describe('forecast', () => {
  it('is steady on a flat rest day (real planDay rows: 8 h planned tonight)', () => {
    const f = forecast(base);
    expect(f.score).toBe(70);
    expect(f.why).toBe('steady');
    expect(f.forDate).toBe('2026-12-05');
  });
  it('legs + night shift drops the score', () => {
    const f = forecast({ ...base, shifts: [night], todayLoad: { ...rest, gym: 'LA' } });
    expect(f.score).toBeLessThanOrEqual(60);
    expect(f.why).toContain('night shift');
    expect(f.why).toContain('legs');
  });
  it('reads tonight\'s sleep from row D+1 (bedAt → wakeAt): 5 h planned vs 8 h need → −18', () => {
    const plans = offDays({ ...DEFAULT_PREFS, sleepHours: 5 });
    const f = forecast({ ...base, plans });
    expect(f.score).toBe(52);
    expect(f.why).toBe('short sleep planned');
  });
  it('adds the nap stored on row D before tonight\'s night shift', () => {
    // D: first night (nap 15:00–17:30 on D's row). D+1: anchor sleep 06:00–11:00 after the shift.
    const plans = plansFor([{ date: D, shift: nightShift }, { date: '2026-12-05', prev: nightShift }]);
    expect(plans[0].napFrom).not.toBeNull();
    const f = forecast({ ...base, plans, shifts: [night] });
    // 5 h + 2.5 h nap = 7.5 h → 0.5 h short → −3; night shift −5.
    expect(f.score).toBe(62);
    expect(f.why).toBe('night shift + short sleep planned');
  });
  it('a missing row D or D+1 → no sleep adjustment', () => {
    const plans = offDays({ ...DEFAULT_PREFS, sleepHours: 5 });
    expect(forecast({ ...base, plans: [] }).why).toBe('steady');
    expect(forecast({ ...base, plans: plans.filter((p) => p.date !== '2026-12-05') }).why).toBe('steady');
    expect(forecast({ ...base, plans: plans.filter((p) => p.date !== D) }).why).toBe('steady');
  });
  it('deload halves the load adjustment', () => {
    expect(forecast({ ...base, todayLoad: { ...rest, gym: 'LA' } }).score).toBe(62);
    expect(forecast({ ...base, todayLoad: { gym: 'LA', hardRide: false, deload: true } }).score).toBe(66);
  });
  it('HRV trend', () => {
    expect(forecast({ ...base, hrvLast7: [50, 55, 60, 65] }).score).toBe(73);
    expect(forecast({ ...base, hrvLast7: [65, 60, 55] }).why).toBe('HRV trending down');
    expect(forecast({ ...base, hrvLast7: [65, 60] }).why).toBe('steady');
  });
  it('resting HR trend: rising → −2, falling → +2 (≥ 3 points)', () => {
    const up = forecast({ ...base, rhrLast7: [52, 54, 56] });
    expect(up.score).toBe(68);
    expect(up.why).toBe('resting HR rising');
    const down = forecast({ ...base, rhrLast7: [56, 54, 52] });
    expect(down.score).toBe(72);
    expect(down.why).toBe('resting HR falling');
    expect(forecast({ ...base, rhrLast7: [56, 52] }).why).toBe('steady');
  });
  it('sleep-hours trend: rising → +2, falling → −2 (≥ 3 points)', () => {
    const down = forecast({ ...base, sleepLast7: [8, 7, 6] });
    expect(down.score).toBe(68);
    expect(down.why).toBe('sleep trending down');
    const up = forecast({ ...base, sleepLast7: [6, 7, 8] });
    expect(up.score).toBe(72);
    expect(up.why).toBe('sleep trending up');
    expect(forecast({ ...base, sleepLast7: [8, 6] }).why).toBe('steady');
  });
  it('ignores night shifts starting on other days', () => {
    const other = { ...night, startsAt: '2026-12-05T21:00:00-04:00' };
    expect(forecast({ ...base, shifts: [other] }).why).toBe('steady');
  });
});
