import { localParts } from '../lifeLogic.ts';
import { HUGINN } from './config.ts';
import type { DayPlanRow } from './types.ts';

const WINDOW_MS = HUGINN.days.windowHours * 3600000;

// dayOf runs per task per day during a replay; results are memoized per plans array
// (treat a plans array as immutable once passed in).
const memo = new WeakMap<DayPlanRow[], Map<string, string>>();

/** Plan date whose wakeAt is the latest one <= `at` (within 36 h), else the local date in `tz`. */
export function dayOf(at: Date, plans: DayPlanRow[], tz: string): string {
  let m = memo.get(plans);
  if (!m) memo.set(plans, (m = new Map()));
  const key = `${tz}|${at.getTime()}`;
  let d = m.get(key);
  if (d === undefined) m.set(key, (d = computeDayOf(at, plans, tz)));
  return d;
}

function computeDayOf(at: Date, plans: DayPlanRow[], tz: string): string {
  const t = at.getTime();
  let best: { date: string; wake: number } | null = null;
  for (const p of plans) {
    if (!p.wakeAt) continue;
    const wake = Date.parse(p.wakeAt);
    if (Number.isNaN(wake) || wake > t || t - wake > WINDOW_MS) continue;
    if (!best || wake > best.wake) best = { date: p.date, wake };
  }
  return best ? best.date : localParts(at, tz).date;
}

export function currentDay(now: Date, plans: DayPlanRow[], tz: string): string {
  return dayOf(now, plans, tz);
}
