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

function plannedSleepH(date: string, plans: DayPlanRow[]): number | null {
  const bed = plans.find((p) => p.date === date)?.bedAt;
  const next = plans.find((p) => p.date === addDays(date, 1));
  if (!bed || !next?.wakeAt) return null;
  let h = (Date.parse(next.wakeAt) - Date.parse(bed)) / HOUR;
  if (next.napFrom && next.napTo) h += (Date.parse(next.napTo) - Date.parse(next.napFrom)) / HOUR;
  return Number.isFinite(h) ? h : null;
}

export function forecast(a: ForecastArgs): Forecast {
  const base = a.last7.length ? C.baseWeights.today * a.todayScore + C.baseWeights.week * mean(a.last7) : a.todayScore;
  const adj: Array<{ v: number; why: string }> = [];

  if (a.hrvLast7.length >= C.hrv.minPoints) {
    const s = slope(a.hrvLast7);
    if (s > 0) adj.push({ v: C.hrv.up, why: C.words.hrvUp });
    else if (s < 0) adj.push({ v: C.hrv.down, why: C.words.hrvDown });
  }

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
