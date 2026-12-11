import { describe, expect, it } from 'vitest';
import { dailyLoads, formLabel, formLine } from '../supabase/functions/_shared/sleipnir/load.ts';

const addDays = (d: string, n: number) => {
  const t = new Date(`${d}T00:00:00Z`);
  t.setUTCDate(t.getUTCDate() + n);
  return t.toISOString().slice(0, 10);
};

describe('dailyLoads', () => {
  it('converges to a constant load', () => {
    const from = '2026-01-01';
    const rides = Array.from({ length: 200 }, (_, i) => ({ date: addDays(from, i), load: 100 }));
    const days = dailyLoads(rides, [], from, addDays(from, 199));
    expect(days).toHaveLength(200);
    const last = days[199];
    expect(Math.abs(last.ctl - 100)).toBeLessThan(1);
    expect(Math.abs(last.form)).toBeLessThan(1);
  });

  it('applies one EWMA step on day 0', () => {
    const [d0] = dailyLoads([{ date: '2026-12-01', load: 140 }], [], '2026-12-01', '2026-12-01');
    expect(d0).toMatchObject({ date: '2026-12-01', rideLoad: 140, gymLoad: 0, load: 140, atl: 20, ctl: 3.3 });
  });

  it('fills a gap with decaying entries', () => {
    const days = dailyLoads([{ date: '2026-12-01', load: 140 }], [], '2026-12-01', '2026-12-11');
    expect(days).toHaveLength(11);
    const gap = days.slice(1);
    expect(gap).toHaveLength(10);
    expect(gap.every((d) => d.load === 0)).toBe(true);
    for (let i = 1; i < days.length; i++) {
      expect(days[i].atl).toBeLessThan(days[i - 1].atl);
      expect(days[i].ctl).toBeLessThanOrEqual(days[i - 1].ctl);
    }
    expect(days.map((d) => d.date)[10]).toBe('2026-12-11');
  });

  it('counts each gym workout as a fixed load', () => {
    const [d] = dailyLoads([], [{ date: '2026-12-01' }, { date: '2026-12-01' }], '2026-12-01', '2026-12-01');
    expect(d.gymLoad).toBe(120);
    expect(d.load).toBe(120);
  });

  it('sums rides on a day and ignores null loads and dates outside the window', () => {
    const [d] = dailyLoads(
      [{ date: '2026-12-01', load: 50 }, { date: '2026-12-01', load: 30 }, { date: '2026-12-01', load: null }, { date: '2026-11-01', load: 999 }],
      [], '2026-12-01', '2026-12-01');
    expect(d.rideLoad).toBe(80);
  });
});

describe('form', () => {
  it('labels the boundaries', () => {
    expect(formLabel(6)).toBe('fresh');
    expect(formLabel(5)).toBe('productive');
    expect(formLabel(-30)).toBe('productive');
    expect(formLabel(-30.1)).toBe('overreaching');
  });

  it('writes a line with a real minus sign', () => {
    const line = formLine({ date: '2026-12-01', rideLoad: 0, gymLoad: 0, load: 0, ctl: 50, atl: 63.2, form: -13.2 });
    expect(line).toBe('Form −13 (productive)');
    expect(formLine({ date: '2026-12-01', rideLoad: 0, gymLoad: 0, load: 0, ctl: 50, atl: 40, form: 10 })).toBe('Form 10 (fresh)');
  });
});
