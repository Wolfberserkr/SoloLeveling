import { describe, expect, it } from 'vitest';
import { forecast } from '../supabase/functions/_shared/huginn/forecast.ts';
import type { DayPlanRow, ShiftRow } from '../supabase/functions/_shared/huginn/types.ts';

const TZ = 'America/Aruba'; // UTC-4
const plans = (sleepH = 8): DayPlanRow[] => {
  const bed = Date.parse('2026-12-04T23:00:00-04:00');
  return [
    { date: '2026-12-04', wakeAt: null, bedAt: new Date(bed).toISOString(), napFrom: null, napTo: null, shiftKind: null },
    { date: '2026-12-05', wakeAt: new Date(bed + sleepH * 3600000).toISOString(), bedAt: null, napFrom: null, napTo: null, shiftKind: null },
  ];
};
const night: ShiftRow = { startsAt: '2026-12-04T21:00:00-04:00', endsAt: '2026-12-05T05:00:00-04:00', kind: 'night' };
const rest = { gym: null, hardRide: false, deload: false };
const base = {
  date: '2026-12-04', tz: TZ, todayScore: 70, last7: Array(7).fill(70), hrvLast7: [60, 60, 60, 60, 60, 60, 60],
  plans: plans(), shifts: [] as ShiftRow[], sleepNeedH: 8, todayLoad: rest,
};

describe('forecast', () => {
  it('is steady on a flat rest day', () => {
    const f = forecast(base);
    expect(f.score).toBeGreaterThanOrEqual(68);
    expect(f.score).toBeLessThanOrEqual(72);
    expect(f.why).toBe('steady');
    expect(f.forDate).toBe('2026-12-05');
  });
  it('legs + night shift drops the score', () => {
    const f = forecast({ ...base, shifts: [night], todayLoad: { ...rest, gym: 'LA' } });
    expect(f.score).toBeLessThanOrEqual(60);
    expect(f.why).toContain('night shift');
    expect(f.why).toContain('legs');
  });
  it('short planned sleep drops the score', () => {
    expect(forecast({ ...base, plans: plans(5) }).score).toBeLessThanOrEqual(52);
  });
  it('deload halves the load adjustment', () => {
    expect(forecast({ ...base, todayLoad: { ...rest, gym: 'LA' } }).score).toBe(62);
    expect(forecast({ ...base, todayLoad: { gym: 'LA', hardRide: false, deload: true } }).score).toBe(66);
  });
  it('HRV trend and missing plan rows', () => {
    expect(forecast({ ...base, hrvLast7: [50, 55, 60, 65] }).score).toBe(73);
    expect(forecast({ ...base, hrvLast7: [65, 60, 55] }).why).toBe('HRV trending down');
    expect(forecast({ ...base, plans: [] }).why).toBe('steady');
  });
  it('ignores night shifts starting on other days', () => {
    const other = { ...night, startsAt: '2026-12-05T21:00:00-04:00' };
    expect(forecast({ ...base, shifts: [other] }).why).toBe('steady');
  });
});
