// "Next on your watch": the cards shown by the Today tab and the Android home-screen widget
// (via the watch-widget edge function). Pure: one function feeds both, so they can't drift apart.
import type { PlanCurrent, PlanDay } from './planner.ts';
import { EXBY, SESS } from './data.ts';
import { RIDES } from './bikePlan.ts';

export type WatchRow = { name: string; rx: string };
export type WatchDayCard = {
  date: string; kind: 'gym' | 'ride'; title: string; sub: string; rows: WatchRow[]; zones: string[]; reason: string | null;
};
export type WatchCard = { none: 'no-plan' | 'rest' | 'offline' } | WatchDayCard;

function cardFor(d: PlanDay): WatchDayCard | null {
  if (d.kind === 'rest') return null;
  if (d.kind === 'ride' && d.ride) {
    const { code, from, minutes } = d.ride;
    const why = d.ride.reason ?? d.reason ?? null;
    return {
      date: d.date, kind: 'ride', title: RIDES[code]?.n ?? code, sub: `${code} · ${minutes} min`, rows: [],
      zones: RIDES[code]?.zones ?? [],
      reason: from ? `${from} ${RIDES[from]?.n ?? ''} → ${code}${why ? `: ${why}` : ''}` : why,
    };
  }
  const s = d.session ? SESS[d.session] : null;
  const tg = d.targets ?? {};
  const rows = (s?.ex ?? []).filter((e) => tg[e.k]).map((e) => {
    const x = tg[e.k];
    const load = x.assistKg != null && x.assistKg > 0 ? `assist ${x.assistKg} kg · ` : x.kg != null && x.kg > 0 ? `${x.kg} kg · ` : '';
    return { name: EXBY[e.k]?.n ?? e.k, rx: `${load}${x.sets} × ${x.reps}${e.u === 'm' ? ' m' : ''}` };
  });
  return { date: d.date, kind: 'gym', title: s?.n ?? 'Gym', sub: s?.sub ?? '', rows, zones: [], reason: d.reason ?? null };
}

/** One card per non-rest day in Jarvis's plan, in the plan's date order (past days included). */
export function watchCards(plan: PlanCurrent | null): WatchDayCard[] {
  return (plan?.days ?? []).map(cardFor).filter((c): c is WatchDayCard => c !== null);
}

/** The first training day from `today` in Jarvis's plan: the session or ride, every exercise target and why it changed. */
export function nextOnWatch(plan: PlanCurrent | null | 'offline', today: string): WatchCard {
  if (plan === 'offline') return { none: 'offline' };
  if (!plan?.days) return { none: 'no-plan' };
  return watchCards(plan).find((c) => c.date >= today) ?? { none: 'rest' };
}
