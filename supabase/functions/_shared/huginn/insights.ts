// ═════════════════════════════════════════════════════════════════════════
// Huginn insights (Update 7): a possible-illness check against the owner's
// own normal, heat acclimation from ride temperatures, and personal patterns
// from their history. Pure functions over the replay's input and result.
// Plain text only: no emoji in anything this file writes.
// ═════════════════════════════════════════════════════════════════════════
import { addDays } from '../lifeLogic.ts';
import type { HealthDay } from './types.ts';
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
  return {
    level, status, hotRides: hot, text: `Heat acclimation ${level}% (${status}), ${rides2w} in 2 weeks`,
    advice: status === 'low' ? 'Keep hot rides shorter and easier, and drink more.' : null,
  };
}
