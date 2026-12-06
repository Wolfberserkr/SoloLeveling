// ═════════════════════════════════════════════════════════════════════════
// Huginn insights (Update 7): a possible-illness check against the owner's
// own normal, heat acclimation from ride temperatures, and personal patterns
// from their history. Pure functions over the replay's input and result.
// Plain text only: no emoji in anything this file writes.
// ═════════════════════════════════════════════════════════════════════════
import { addDays } from '../lifeLogic.ts';
import type { HealthDay } from './types.ts';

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
