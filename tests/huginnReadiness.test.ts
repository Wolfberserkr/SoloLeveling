import { describe, expect, it } from 'vitest';
import { baseline, band, loadPoints, readiness, trainingLoad } from '../supabase/functions/_shared/huginn/readiness.ts';
import { addDays } from '../supabase/functions/_shared/lifeLogic.ts';
import { emptyData } from '../supabase/functions/_shared/viking/logic.ts';
import type { HealthDay } from '../supabase/functions/_shared/huginn/types.ts';

const TODAY = '2026-12-04';
const history = (n: number): HealthDay[] =>
  Array.from({ length: n }, (_, i) => ({ date: addDays(TODAY, -(i + 1)), hrv: i % 2 ? 26 : 30, rhr: i % 2 ? 60 : 64 }));
const base30 = baseline(history(30), TODAY);
const good = { date: TODAY, hrv: 30, rhr: 60, sleepH: 8, sleepScore: 85, bodyBattery: 85, sleepStress: 10 };

describe('huginn readiness', () => {
  it('rates the owner 4 Dec row low and mentions sleep', () => {
    const r = readiness({ date: TODAY, hrv: 24, rhr: 67, sleepH: 5.73, sleepScore: 68, bodyBattery: 31, sleepStress: 25 }, base30, 8, 0)!;
    expect(r.band).toBe('low');
    expect(r.why.some((w) => /sleep/.test(w))).toBe(true);
    expect(r.why).toContain('short sleep (5.7 h of 8)');
  });
  it('is ready with strong inputs', () => {
    const r = readiness(good, base30, 8, 0)!;
    expect(r.score).toBeGreaterThanOrEqual(75);
    expect(r.band).toBe('ready');
    expect(r.calibrating).toBe(false);
    expect(r.why.join('|')).not.toMatch(/short sleep/);
  });
  it('caps at 60 on UNBALANCED HRV status', () => {
    expect(readiness({ ...good, hrvStatus: 'UNBALANCED' }, base30, 8, 0)!.score).toBeLessThanOrEqual(60);
  });
  it('caps at 74 on high sleep stress', () => {
    expect(readiness({ ...good, sleepStress: 32 }, base30, 8, 0)!.score).toBeLessThanOrEqual(74);
  });
  it('applies the load penalty, max 15', () => {
    const a = readiness(good, base30, 8, 0)!.score;
    expect(Math.abs(readiness(good, base30, 8, 8)!.score - 71.5)).toBeLessThanOrEqual(0.5);
    expect(readiness(good, base30, 8, 40)!.score).toBeLessThanOrEqual(a - 14);
  });
  it('handles missing inputs', () => {
    const r = readiness({ date: TODAY, sleepH: 7, bodyBattery: 70 }, base30, 8, 0)!;
    expect(Number.isFinite(r.score)).toBe(true);
    expect(r.why.some((w) => /no HRV/.test(w))).toBe(true);
    expect(readiness(undefined, base30, 8, 0)).toBeNull();
    expect(readiness({ date: TODAY }, base30, 8, 0)).toBeNull();
  });
  it('is calibrating with 10 days of history', () => {
    expect(readiness(good, baseline(history(10), TODAY), 8, 0)!.calibrating).toBe(true);
  });
  it('does not divide by zero with a flat baseline', () => {
    const flat = baseline(Array.from({ length: 30 }, (_, i) => ({ date: addDays(TODAY, -(i + 1)), hrv: 28, rhr: 62 })), TODAY);
    expect(Number.isFinite(readiness(good, flat, 8, 0)!.score)).toBe(true);
  });
  it('bands', () => {
    expect([band(75), band(74), band(50), band(49)]).toEqual(['ready', 'moderate', 'moderate', 'low']);
  });
  it('trainingLoad sums gym yesterday and hard ride 2 days ago', () => {
    const v = emptyData();
    v.workouts.a = { date: '2026-12-03', session: 'A', week: 1, phase: 'base', deload: false, entries: [], savedAt: 0 } as never;
    v.rides.b = { date: '2026-12-02', type: 'hard', minutes: 60 };
    expect(trainingLoad(v, TODAY)).toBe(12);
  });
  it('ride load > 150 adds +4 yesterday / +2 two days ago on top of the ride type', () => {
    const v = emptyData();
    v.rides.a = { date: '2026-12-03', type: 'easy', minutes: 90, load: 160 } as never;
    expect(trainingLoad(v, TODAY)).toBe(3 + 4);
    v.rides.b = { date: '2026-12-02', type: 'hard', minutes: 60, load: 220 } as never;
    expect(trainingLoad(v, TODAY)).toBe(3 + 4 + 4 + 2);
    v.rides.c = { date: '2026-12-02', type: 'easy', minutes: 30, load: 150 } as never;
    expect(trainingLoad(v, TODAY)).toBe(3 + 4 + 4 + 2 + 1.5);
  });
  it('loadPoints splits out yesterday', () => {
    const v = emptyData();
    v.workouts.a = { date: '2026-12-02', session: 'UA', week: 1, phase: '1', deload: false, entries: [], savedAt: 0 } as never;
    v.rides.b = { date: '2026-12-02', type: 'hard', minutes: 60 };
    v.rides.c = { date: '2026-12-03', type: 'easy', minutes: 40 };
    expect(loadPoints(v, TODAY)).toEqual({ total: 4 + 4 + 3, yesterday: 3 });
  });
  it('"heavy training yesterday" only when yesterday alone reaches the heavy threshold', () => {
    expect(readiness(good, base30, 8, 8, 8)!.why).toContain('heavy training yesterday');
    const twoDaysAgo = readiness(good, base30, 8, 8, 0)!.why;
    expect(twoDaysAgo).toContain('recent training load');
    expect(twoDaysAgo).not.toContain('heavy training yesterday');
    expect(readiness(good, base30, 8, 11, 3)!.why).toContain('recent training load');
  });
});
