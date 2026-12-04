import { addDays, localParts } from '../lifeLogic.ts';
import type { SessionKey } from '../viking/data.ts';
import { HUGINN } from './config.ts';
import { band } from './readiness.ts';
import type { DayPlanRow, Forecast, ShiftRow } from './types.ts';

const C = HUGINN.forecast;
const HOUR = 3600000;

export type ForecastArgs = {
  date: string;
  tz: string;
  todayScore: number;
  last7: number[];
  hrvLast7: number[];
  /** Resting HR of the last 7 days (oldest first, days without a value left out). */
  rhrLast7: number[];
  /** Sleep hours of the last 7 days (oldest first, days without a value left out). */
  sleepLast7: number[];
  plans: DayPlanRow[];
  shifts: ShiftRow[];
  sleepNeedH: number;
  todayLoad: { gym: SessionKey | null; hardRide: boolean; deload: boolean };
};

const mean = (v: number[]) => v.reduce((a, b) => a + b, 0) / v.length;

/** Least-squares slope of values against their index. */
function slope(v: number[]): number {
  const n = v.length;
  const mx = (n - 1) / 2;
  const my = mean(v);
  let num = 0;
  let den = 0;
  v.forEach((y, i) => { num += (i - mx) * (y - my); den += (i - mx) ** 2; });
  return num / den;
}

/**
 * Tonight's planned sleep, from THE SYSTEM's planDay rows: row D+1's main sleep (its bedAt is the
 * bedtime before D+1's wakeAt) plus the nap stored on row D (a nap before tonight's shift).
 * Either row missing → null (no sleep adjustment).
 */
function plannedSleepH(date: string, plans: DayPlanRow[]): number | null {
  const today = plans.find((p) => p.date === date);
  const next = plans.find((p) => p.date === addDays(date, 1));
  if (!today || !next?.bedAt || !next.wakeAt) return null;
  let h = (Date.parse(next.wakeAt) - Date.parse(next.bedAt)) / HOUR;
  if (today.napFrom && today.napTo) h += (Date.parse(today.napTo) - Date.parse(today.napFrom)) / HOUR;
  return Number.isFinite(h) ? h : null;
}

/** Adjustment for a 7-day trend: least-squares slope over ≥ minPoints values. */
function trend(values: number[], c: { minPoints: number; up: number; down: number }, upWhy: string, downWhy: string): { v: number; why: string } | null {
  if (values.length < c.minPoints) return null;
  const s = slope(values);
  return s > 0 ? { v: c.up, why: upWhy } : s < 0 ? { v: c.down, why: downWhy } : null;
}

export function forecast(a: ForecastArgs): Forecast {
  const base = a.last7.length ? C.baseWeights.today * a.todayScore + C.baseWeights.week * mean(a.last7) : a.todayScore;
  const adj: Array<{ v: number; why: string }> = [];

  for (const t of [
    trend(a.hrvLast7, C.hrv, C.words.hrvUp, C.words.hrvDown),
    trend(a.rhrLast7, C.rhr, C.words.rhrUp, C.words.rhrDown),
    trend(a.sleepLast7, C.sleep, C.words.sleepUp, C.words.sleepDown),
  ]) if (t) adj.push(t);

  const slept = plannedSleepH(a.date, a.plans);
  if (slept !== null && slept < a.sleepNeedH) adj.push({ v: (a.sleepNeedH - slept) * C.sleepPerHourShort, why: C.words.shortSleep });

  const f = a.todayLoad.deload ? C.load.deloadFactor : 1;
  if (a.todayLoad.gym) {
    const legs = a.todayLoad.gym === 'LA' || a.todayLoad.gym === 'LB';
    adj.push({ v: (legs ? C.load.legs : C.load.upper) * f, why: legs ? C.words.legs : C.words.upper });
  }
  if (a.todayLoad.hardRide) adj.push({ v: C.load.hardRide * f, why: C.words.hardRide });

  if (a.shifts.some((s) => s.kind === 'night' && localParts(new Date(s.startsAt), a.tz).date === a.date)) {
    adj.push({ v: C.nightShift, why: C.words.nightShift });
  }

  const score = Math.min(100, Math.max(0, Math.round(base + adj.reduce((t, x) => t + x.v, 0))));
  const why = adj.length
    ? [...adj].sort((x, y) => Math.abs(y.v) - Math.abs(x.v)).slice(0, C.whyMax).map((x) => x.why).join(' + ')
    : C.steady;
  return { forDate: addDays(a.date, 1), score, band: band(score), why };
}
