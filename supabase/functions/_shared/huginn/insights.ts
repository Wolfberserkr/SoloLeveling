// ═════════════════════════════════════════════════════════════════════════
// Huginn insights (Update 7): a possible-illness check against the owner's
// own normal, heat acclimation from ride temperatures, and personal patterns
// from their history. Pure functions over the replay's input and result.
// Plain text only: no emoji in anything this file writes.
// ═════════════════════════════════════════════════════════════════════════
import { addDays, localParts } from '../lifeLogic.ts';
import type { ComputeResult, DayRow, HealthDay, HuginnInput } from './types.ts';
import type { RideDoc } from '../viking/logic.ts';

const EPS = 1e-9;
const round1 = (n: number) => Math.round(n * 10) / 10;

function median(xs: number[]): number {
  const s = [...xs].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
}

// ── Possible illness ─────────────────────────────────────────────────────────

/** Baseline: local dates today−30 … today−3 (the last two days are left out, so a slow start still shows). */
const BASE_FROM = 30, BASE_TO = 3, BASE_MIN = 14;
const RHR_UP = 5, HRV_DOWN = 0.15, RESP_UP = 1.0;

export type Sign = { metric: 'rhr' | 'hrv' | 'resp'; delta: number; text: string };
export type Illness = { status: 'watch' | 'clear' | 'calibrating'; date: string | null; signs: Sign[] };

/** Two or more of: resting HR +5 bpm, HRV −15 %, breathing +1.0/min against the median of the owner's normal days.
 *  Judged on today's health, or yesterday's when today's isn't in; older data never warns. */
export function illnessCheck(health: HealthDay[], today: string): Illness {
  const from = addDays(today, -BASE_FROM), to = addDays(today, -BASE_TO);
  const base = (k: 'rhr' | 'hrv' | 'resp') => {
    const xs = health.filter((h) => h.date >= from && h.date <= to).map((h) => h[k]).filter((v): v is number => typeof v === 'number');
    return xs.length >= BASE_MIN ? median(xs) : null;
  };
  const b = { rhr: base('rhr'), hrv: base('hrv'), resp: base('resp') };
  if (Object.values(b).filter((v) => v !== null).length < 2) return { status: 'calibrating', date: null, signs: [] };

  const latest = [...health].reverse().find((h) => (h.date === today || h.date === addDays(today, -1))
    && (h.rhr !== undefined || h.hrv !== undefined || h.resp !== undefined));
  if (!latest) return { status: 'clear', date: null, signs: [] };

  const signs: Sign[] = [];
  if (b.rhr !== null && latest.rhr !== undefined && latest.rhr - b.rhr >= RHR_UP - EPS) {
    const d = Math.round(latest.rhr - b.rhr);
    signs.push({ metric: 'rhr', delta: d, text: `resting HR +${d} bpm` });
  }
  if (b.hrv !== null && b.hrv > 0 && latest.hrv !== undefined && latest.hrv / b.hrv <= 1 - HRV_DOWN + EPS) {
    const d = Math.round((latest.hrv / b.hrv - 1) * 100);
    signs.push({ metric: 'hrv', delta: d, text: `HRV ${d}%` });
  }
  if (b.resp !== null && latest.resp !== undefined && latest.resp - b.resp >= RESP_UP - EPS) {
    const d = round1(latest.resp - b.resp);
    signs.push({ metric: 'resp', delta: d, text: `breathing +${d.toFixed(1)}/min` });
  }
  return { status: signs.length >= 2 ? 'watch' : 'clear', date: latest.date, signs };
}

export function illnessText(signs: Sign[]): string {
  return `Possible illness: ${signs.map((s) => s.text).join(', ')} vs your normal. Rest, drink more, keep training easy today.`;
}

// ── Heat acclimation ─────────────────────────────────────────────────────────

const HOT_C = 30, MIN_RIDE = 20, FULL_AT_MIN = 60, CAP_MIN = 90, NEUTRAL_C = 27, FULL_HEAT_C = 6;
const FADE_FROM = 7, FADE_TO = 21, HOT_WINDOW = 14;

export type Heat = { level: number; status: 'low' | 'building' | 'acclimated' | 'unknown'; hotRides: number; text: string; advice: string | null };

const daysBetween = (a: string, b: string) => Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / 86_400_000);

/** How used to riding in heat the owner is (0–100), from the feels-like temperature of their recent rides. Every ride
 *  of 20+ min adds a dose (an hour at 33 °C feels-like is 1); full weight for a week, fading to nothing at 21 days.
 *  About ten such hours in two weeks is 100. */
export function heatAcclimation(rides: RideDoc[], today: string): Heat {
  const recent = rides.map((r) => ({ r, age: daysBetween(r.date, today) })).filter(({ age }) => age >= 0 && age < FADE_TO);
  const measured = recent.filter(({ r }) => typeof r.feelsC === 'number' && Number.isFinite(r.feelsC));
  if (recent.length && !measured.length) {
    return { level: 0, status: 'unknown', hotRides: 0, text: 'Heat acclimation unknown: no ride temperatures yet', advice: null };
  }
  // Rides of 20+ min with no temperature (rides typed in by hand never get one) are left out of the dose, so the
  // level is a floor: say so, and hold back the "low" advice.
  const unmeasured = recent.filter(({ r }) => r.minutes >= MIN_RIDE && !measured.some((m) => m.r === r)).length;
  let sum = 0, hot = 0;
  for (const { r, age } of measured) {
    if (!(r.minutes >= MIN_RIDE)) continue;
    const feels = r.feelsC as number;
    const dose = (Math.min(r.minutes, CAP_MIN) / FULL_AT_MIN) * Math.min(1, Math.max(0, (feels - NEUTRAL_C) / FULL_HEAT_C));
    const weight = age <= FADE_FROM ? 1 : 1 - (age - FADE_FROM) / (FADE_TO - FADE_FROM);
    sum += dose * weight;
    if (feels >= HOT_C && age < HOT_WINDOW) hot++;
  }
  const level = Math.min(100, Math.round(10 * sum));
  const status = level < 35 ? 'low' : level < 70 ? 'building' : 'acclimated';
  const rides2w = hot === 0 ? 'no hot rides' : hot === 1 ? '1 hot ride' : `${hot} hot rides`;
  const note = unmeasured === 0 ? '' : `; ${unmeasured === 1 ? '1 ride' : `${unmeasured} rides`} had no temperature`;
  return {
    level, status, hotRides: hot, text: `Heat acclimation ${level}% (${status}), ${rides2w} in 2 weeks${note}`,
    advice: status === 'low' && unmeasured === 0 ? 'Keep hot rides shorter and easier, and drink more.' : null,
  };
}

// ── Personal patterns ────────────────────────────────────────────────────────

const WINDOW = 90, MIN_N = 5;
const GAP = { sleepH: 0.5, hrv: 3, readiness: 5 };

export type Pattern = { id: 'sleepByShift' | 'hrvAfterNight' | 'hrvAfterHardRide' | 'readinessBySleep'; text: string; detail: string };

const mean = (xs: number[]) => xs.reduce((a, b) => a + b, 0) / xs.length;
const detail = (a: number, b: number) => `From ${a} and ${b} days in the last ${WINDOW}.`;
const lowerHigher = (d: number) => (d < 0 ? 'lower' : 'higher');

/** Up to four sentences from the last 90 days of the owner's own data, each only when both groups have 5+ days
 *  and the gap is big enough to matter. */
export function patterns(input: HuginnInput, days: DayRow[], today: string): Pattern[] {
  const from = addDays(today, -(WINDOW - 1));
  const inWindow = (d: string) => d >= from && d <= today;
  const health = new Map(input.health.filter((h) => inWindow(h.date)).map((h) => [h.date, h]));
  const localDate = (iso: string) => localParts(new Date(iso), input.tz).date;
  const shiftStarting = new Map(input.shifts.map((s) => [localDate(s.startsAt), s.kind]));
  const nightEnding = new Set(input.shifts.filter((s) => s.kind === 'night').map((s) => localDate(s.endsAt)));
  const rides = Object.values(input.viking.rides ?? {});
  const rideOn = (d: string) => rides.filter((r) => r.date === d);
  const out: Pattern[] = [];

  // 1. Sleep before each kind of shift against days off.
  const sleep = [...health.values()].filter((h) => h.sleepH !== undefined);
  // A day off starts no shift and ends no night shift (that morning's short day-sleep belongs to the night block).
  const off = sleep.filter((h) => !shiftStarting.has(h.date) && !nightEnding.has(h.date)).map((h) => h.sleepH as number);
  if (off.length >= MIN_N) {
    let best: { kind: string; k: number[]; diff: number } | null = null;
    for (const kind of ['morning', 'mid', 'night']) {
      const k = sleep.filter((h) => shiftStarting.get(h.date) === kind).map((h) => h.sleepH as number);
      if (k.length < MIN_N) continue;
      const diff = mean(k) - mean(off);
      if (Math.abs(diff) >= GAP.sleepH && (!best || Math.abs(diff) > Math.abs(best.diff))) best = { kind, k, diff };
    }
    if (best) {
      const k = round1(mean(best.k)), o = round1(mean(off)), d = round1(k - o);
      out.push({
        id: 'sleepByShift', detail: detail(best.k.length, off.length),
        text: `You sleep ${Math.abs(d).toFixed(1)} h ${d < 0 ? 'less' : 'more'} before ${best.kind} shifts (${k.toFixed(1)} h vs ${o.toFixed(1)} h on days off).`,
      });
    }
  }

  // 2. HRV on the day a night shift ends, against all other days.
  const hrvDays = [...health.values()].filter((h) => h.hrv !== undefined);
  const afterNight = hrvDays.filter((h) => nightEnding.has(h.date)).map((h) => h.hrv as number);
  const otherDays = hrvDays.filter((h) => !nightEnding.has(h.date)).map((h) => h.hrv as number);
  if (afterNight.length >= MIN_N && otherDays.length >= MIN_N) {
    const a = Math.round(mean(afterNight)), b = Math.round(mean(otherDays));
    if (Math.abs(mean(afterNight) - mean(otherDays)) >= GAP.hrv) {
      out.push({
        id: 'hrvAfterNight', detail: detail(afterNight.length, otherDays.length),
        text: `Your HRV is ${Math.abs(a - b)} ms ${lowerHigher(a - b)} the day after a night shift (${a} vs ${b} on other days).`,
      });
    }
  }

  // 3. HRV the day after a hard ride, against the day after a tracked day without a ride.
  const afterHard: number[] = [], afterRest: number[] = [];
  for (const h of hrvDays) {
    const prev = addDays(h.date, -1);
    const prevRides = rideOn(prev);
    if (prevRides.some((r) => r.type === 'hard')) afterHard.push(h.hrv as number);
    else if (!prevRides.length && health.has(prev)) afterRest.push(h.hrv as number);
  }
  if (afterHard.length >= MIN_N && afterRest.length >= MIN_N && Math.abs(mean(afterHard) - mean(afterRest)) >= GAP.hrv) {
    const a = Math.round(mean(afterHard)), b = Math.round(mean(afterRest));
    out.push({
      id: 'hrvAfterHardRide', detail: detail(afterHard.length, afterRest.length),
      text: `Your HRV is ${Math.abs(a - b)} ms ${lowerHigher(a - b)} the day after a hard ride (${a} vs ${b} after a day without a ride).`,
    });
  }

  // 4. Readiness after a long night against a short one.
  const ready = new Map(days.filter((d) => inWindow(d.date) && d.readiness).map((d) => [d.date, d.readiness!.score]));
  const longN: number[] = [], shortN: number[] = [];
  for (const h of sleep) {
    const r = ready.get(h.date);
    if (r === undefined) continue;
    if ((h.sleepH as number) >= 7.5) longN.push(r);
    else if ((h.sleepH as number) < 7) shortN.push(r);
  }
  if (longN.length >= MIN_N && shortN.length >= MIN_N && Math.abs(mean(longN) - mean(shortN)) >= GAP.readiness) {
    const a = Math.round(mean(longN)), b = Math.round(mean(shortN));
    out.push({
      id: 'readinessBySleep', detail: detail(longN.length, shortN.length),
      text: `Readiness is ${Math.abs(a - b)} points ${lowerHigher(a - b)} after 7.5 h or more of sleep (${a} vs ${b} after under 7 h).`,
    });
  }
  return out;
}

// ── The stored row ───────────────────────────────────────────────────────────

export type Insights = { illness: Illness; heat: Heat; patterns: Pattern[] };

/** What compute() stores in huginn_insights.data for the app. */
export function insightsFor(input: HuginnInput, result: ComputeResult): Insights {
  return {
    illness: illnessCheck(input.health, result.today),
    heat: heatAcclimation(Object.values(input.viking.rides ?? {}), result.today),
    patterns: patterns(input, result.days, result.today),
  };
}
