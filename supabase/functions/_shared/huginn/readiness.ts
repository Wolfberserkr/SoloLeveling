import { addDays } from '../lifeLogic.ts';
import type { RideDoc, VikingData } from '../viking/logic.ts';
import { HUGINN } from './config.ts';
import type { Band, HealthDay, Readiness } from './types.ts';

const C = HUGINN.readiness;

type Stat = { mean: number; sd: number };
export type Baseline = { hrv: Stat | null; rhr: Stat | null; days: number };

const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));

function stat(values: number[]): Stat | null {
  if (!values.length) return null;
  const mean = values.reduce((a, b) => a + b, 0) / values.length;
  const sd = Math.sqrt(values.reduce((a, b) => a + (b - mean) ** 2, 0) / values.length);
  return { mean, sd };
}

/** Baseline over the 30 days before `date` (excluding it). */
export function baseline(history: HealthDay[], date: string): Baseline {
  const from = addDays(date, -C.baselineDays);
  const rows = history.filter((h) => h.date >= from && h.date < date);
  const hrv = rows.filter((h) => typeof h.hrv === 'number').map((h) => h.hrv as number);
  const rhr = rows.filter((h) => typeof h.rhr === 'number').map((h) => h.rhr as number);
  const days = rows.filter((h) => typeof h.hrv === 'number' || typeof h.rhr === 'number').length;
  return { hrv: stat(hrv), rhr: stat(rhr), days };
}

const rideLoad = (r: RideDoc): number | null => {
  const v = (r as RideDoc & { load?: unknown }).load;
  return typeof v === 'number' && Number.isFinite(v) ? v : null;
};

/** Load points for the 2 days before `date`, and the share from yesterday alone. */
export function loadPoints(viking: VikingData, date: string): { total: number; yesterday: number } {
  const d1 = addDays(date, -1);
  const d2 = addDays(date, -2);
  let total = 0;
  let yesterday = 0;
  const add = (d: string, v: { yesterday: number; twoDaysAgo: number }) => {
    if (d === d1) { total += v.yesterday; yesterday += v.yesterday; } else total += v.twoDaysAgo;
  };
  for (const w of Object.values(viking.workouts)) if (w.date === d1 || w.date === d2) add(w.date, C.load.gym);
  for (const r of Object.values(viking.rides)) {
    if (r.date !== d1 && r.date !== d2) continue;
    add(r.date, r.type === 'hard' ? C.load.hardRide : C.load.easyRide);
    const load = rideLoad(r);
    if (load !== null && load > C.load.rideLoad.over) add(r.date, C.load.rideLoad);
  }
  return { total, yesterday };
}

/** Load points for the 2 days before `date`. */
export function trainingLoad(viking: VikingData, date: string): number {
  return loadPoints(viking, date).total;
}

export function band(score: number): Band {
  return score >= C.bands.ready ? 'ready' : score >= C.bands.moderate ? 'moderate' : 'low';
}

type Key = keyof typeof C.weights;

/** `loadPts` = trainingLoad for the day; `yesterdayPts` = its share from yesterday (loadPoints().yesterday), for the wording. */
export function readiness(day: HealthDay | undefined, base: Baseline, sleepNeedH: number, loadPts: number, yesterdayPts = 0): Readiness | null {
  if (!day) return null;
  const calibrating = base.days < C.minBaselineDays;
  const z = (v: number, s: Stat | null) => (calibrating || !s ? 0 : (v - s.mean) / Math.max(s.sd, C.sdFloor));
  const comp: Partial<Record<Key, number>> = {};
  if (typeof day.hrv === 'number') comp.hrv = clamp(C.zMid + C.zScale * z(day.hrv, base.hrv), 0, 100);
  if (typeof day.rhr === 'number') comp.rhr = clamp(C.zMid - C.zScale * z(day.rhr, base.rhr), 0, 100);
  if (typeof day.sleepH === 'number') comp.sleepH = Math.min(1, day.sleepH / sleepNeedH) * 100;
  if (typeof day.sleepScore === 'number') comp.sleepScore = clamp(day.sleepScore, 0, 100);
  if (typeof day.bodyBattery === 'number') comp.bodyBattery = clamp(day.bodyBattery, 0, 100);
  if (typeof day.sleepStress === 'number') comp.sleepStress = clamp(100 - C.sleepStressSlope * day.sleepStress, 0, 100);

  const keys = Object.keys(comp) as Key[];
  if (!keys.length) return null;
  const wsum = keys.reduce((a, k) => a + C.weights[k], 0);
  let score = keys.reduce((a, k) => a + C.weights[k] * (comp[k] as number), 0) / wsum;
  const penalty = Math.min(C.load.maxPenalty, Math.max(0, loadPts));
  score -= penalty;

  const before = score;
  let capNote: string | null = null;
  if (day.hrvStatus && (C.caps.hrvStatus.statuses as readonly string[]).includes(day.hrvStatus.toUpperCase()) && score > C.caps.hrvStatus.max) {
    score = C.caps.hrvStatus.max;
    capNote = `HRV status ${day.hrvStatus.toLowerCase()}`;
  }
  if (typeof day.sleepStress === 'number' && day.sleepStress >= C.caps.sleepStress.min && score > C.caps.sleepStress.max) {
    score = C.caps.sleepStress.max;
    capNote ??= 'restless sleep';
  }
  score = clamp(Math.round(score), 0, 100);

  const cands: Array<{ dev: number; text: string }> = [];
  const text: Record<Key, (v: number) => string> = {
    hrv: (v) => (v < C.zMid ? 'HRV below your normal' : 'HRV above your normal'),
    rhr: (v) => (v < C.zMid ? 'resting heart rate above your normal' : 'resting heart rate below your normal'),
    sleepH: () => ((day.sleepH as number) < sleepNeedH ? `short sleep (${Math.round((day.sleepH as number) * 10) / 10} h of ${sleepNeedH})` : ''),
    sleepScore: (v) => (v < C.zMid ? 'poor sleep quality' : 'good sleep quality'),
    bodyBattery: (v) => (v < C.zMid ? 'low body battery' : 'good body battery'),
    sleepStress: (v) => (v < C.zMid ? 'stressed sleep' : 'calm sleep'),
  };
  for (const k of keys) {
    const v = comp[k] as number;
    const dev = Math.abs(v - C.zMid);
    const t = text[k](v);
    if (t && dev >= C.why.minDeviation) cands.push({ dev, text: t });
  }
  if (penalty > 0) cands.push({ dev: penalty * C.why.loadScale, text: yesterdayPts >= C.load.heavyPts ? 'heavy training yesterday' : 'recent training load' });
  if (capNote && before > score) cands.push({ dev: C.why.capDeviation, text: capNote });
  cands.sort((a, b) => b.dev - a.dev);
  const why = cands.slice(0, C.why.max).map((c) => c.text);
  if (comp.hrv === undefined) why.push('no HRV data');
  if (comp.rhr === undefined) why.push('no resting HR data');
  if (comp.sleepH === undefined && comp.sleepScore === undefined) why.push('no sleep data');
  if (comp.bodyBattery === undefined) why.push('no body battery data');

  return { score, band: band(score), why, calibrating };
}
