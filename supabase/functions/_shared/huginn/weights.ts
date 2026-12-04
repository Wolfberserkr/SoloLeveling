import { addDays } from '../lifeLogic.ts';
import type { WeightDoc } from '../viking/logic.ts';
import { HUGINN } from './config.ts';

export type WeighIn = { date: string; kg: number };

const W = HUGINN.weights;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

/**
 * Validates the `weighIns` body of a `weights` request. Throws a plain Error on anything malformed.
 * Weigh-ins dated after today + maxFutureDays or before today − maxPastDays are dropped (`today`: ISO date).
 */
export function parseWeighIns(raw: unknown, today: string): WeighIn[] {
  if (!Array.isArray(raw)) throw new Error('weighIns must be an array');
  if (raw.length > W.maxBatch) throw new Error(`at most ${W.maxBatch} weigh-ins per request`);
  const latest = addDays(today, W.maxFutureDays);
  const earliest = addDays(today, -W.maxPastDays);
  return raw.map((x, i): WeighIn => {
    const r = (x && typeof x === 'object' ? x : {}) as Record<string, unknown>;
    const date = r.date, kg = r.kg;
    if (typeof date !== 'string' || !DATE_RE.test(date) || Number.isNaN(Date.parse(`${date}T12:00:00Z`))) {
      throw new Error(`weighIns[${i}].date must be YYYY-MM-DD`);
    }
    if (typeof kg !== 'number' || !Number.isFinite(kg) || kg < W.minKg || kg > W.maxKg) {
      throw new Error(`weighIns[${i}].kg must be a number between ${W.minKg} and ${W.maxKg}`);
    }
    return { date, kg };
  }).filter((w) => w.date >= earliest && w.date <= latest);
}

/**
 * New `weights` docs for weigh-ins on dates the owner has no weight for yet.
 * A typed weight always wins: a date that already has a doc (by id or by its `date`) is skipped.
 * kg is rounded to 0.1; within `incoming`, the last value for a date wins. Sorted by date.
 */
export function mergeWeighIns(existing: Record<string, WeightDoc>, incoming: WeighIn[]): Array<{ docId: string; data: WeightDoc }> {
  const taken = new Set<string>(Object.keys(existing));
  for (const d of Object.values(existing)) if (d && typeof d.date === 'string') taken.add(d.date);
  const latest = new Map<string, number>();
  for (const w of incoming) if (!taken.has(w.date)) latest.set(w.date, w.kg);
  return [...latest.entries()]
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([date, kg]) => ({ docId: date, data: { date, kg: Math.round(kg * 10) / 10 } }));
}
