import { addDays } from '../lifeLogic.ts';
import { RIDES } from '../viking/bikePlan.ts';
import { buildChecklist } from './checklist.ts';
import { HUGINN } from './config.ts';
import { currentDay, dayOf } from './days.ts';
import { forecast, type ForecastArgs } from './forecast.ts';
import { baseline, loadPoints, readiness } from './readiness.ts';
import { STATS, type ComputeResult, type DayMetrics, type DayRow, type HealthDay, type HuginnInput, type StatKey, type StatState, type XpRow } from './types.ts';
import { decayFor, grantsFor, idleDays, levelFor, nextLevelEta, prepare, round2, sortedDocs } from './xp.ts';

/** Earliest date with any data, but no earlier than `maxDays` before today. */
function firstDate(input: HuginnInput, today: string): string {
  const v = input.viking;
  const dates = [
    ...input.health.map((h) => h.date),
    ...[v.workouts, v.rides, v.cycle, v.weights, v.waist].flatMap((c) => Object.values(c).map((d) => d.date)),
    ...input.tasks.filter((t) => t.doneAt).map((t) => dayOf(new Date(t.doneAt as string), input.plans, input.tz)),
  ].filter((d) => typeof d === 'string' && d <= today);
  const floor = addDays(today, -HUGINN.replay.maxDays);
  const first = dates.reduce((m, d) => (d < m ? d : m), today);
  return first < floor ? floor : first;
}

function todayLoad(input: HuginnInput, date: string): ForecastArgs['todayLoad'] {
  const w = sortedDocs(input.viking.workouts).find((x) => x.date === date);
  const rides = Object.values(input.viking.rides).filter((r) => r.date === date);
  if (w || rides.length) return { gym: w?.session ?? null, hardRide: rides.some((r) => r.type === 'hard'), deload: w?.deload ?? false };
  const p = input.planCurrent?.days.find((d) => d.date === date);
  if (!p || !input.planCurrent) return { gym: null, hardRide: false, deload: false };
  return {
    gym: p.kind === 'gym' ? p.session ?? null : null,
    hardRide: p.kind === 'ride' && !!p.ride && RIDES[p.ride.code]?.hard === true,
    deload: input.planCurrent.deload,
  };
}

function metrics(h: HealthDay | undefined): DayMetrics | null {
  if (!h) return null;
  const m: DayMetrics = {};
  for (const k of ['hrv', 'rhr', 'sleepH', 'bodyBattery', 'deepMin', 'remMin', 'lightMin', 'awakeMin'] as const) if (typeof h[k] === 'number') m[k] = h[k];
  if (h.sleepStart) m.sleepStart = h.sleepStart;
  if (h.sleepEnd) m.sleepEnd = h.sleepEnd;
  return m;
}

function dayRow(input: HuginnInput, date: string, health: Map<string, HealthDay>, scores: Map<string, number>): DayRow {
  const h = health.get(date);
  const load = loadPoints(input.viking, date);
  const r = readiness(h, baseline(input.health, date), input.sleepNeedH, load.total, load.yesterday);
  if (r) scores.set(date, r.score);
  let f = null;
  if (r) {
    const week = Array.from({ length: 7 }, (_, i) => addDays(date, i - 6));
    const series = (k: 'hrv' | 'rhr' | 'sleepH') => week.map((d) => health.get(d)?.[k]).filter((v): v is number => typeof v === 'number');
    f = forecast({
      date, tz: input.tz, todayScore: r.score,
      last7: week.map((d) => scores.get(d)).filter((s): s is number => typeof s === 'number'),
      hrvLast7: series('hrv'), rhrLast7: series('rhr'), sleepLast7: series('sleepH'),
      plans: input.plans, shifts: input.shifts, sleepNeedH: input.sleepNeedH, todayLoad: todayLoad(input, date),
    });
  }
  return { date, readiness: r, forecast: f, checklist: buildChecklist(input, date), metrics: metrics(h) };
}

/** Replays all history day by day: day rows, then XP grants, then decay. Deterministic for a given input. */
export function replay(source: HuginnInput): ComputeResult {
  // A fresh plans array scopes dayOf's memo to this run.
  const input: HuginnInput = { ...source, plans: [...source.plans] };
  const prep = prepare(input.viking);
  const today = currentDay(input.now, input.plans, input.tz);
  const health = new Map<string, HealthDay>();
  for (const h of input.health) if (!health.has(h.date)) health.set(h.date, h);
  const scores = new Map<string, number>();
  const xp = Object.fromEntries(STATS.map((s) => [s, 0])) as Record<StatKey, number>;
  const last = Object.fromEntries(STATS.map((s) => [s, null])) as Record<StatKey, string | null>;
  const days: DayRow[] = [];
  const ledger: XpRow[] = [];

  for (let d = firstDate(input, today); d <= today; d = addDays(d, 1)) {
    const day = dayRow(input, d, health, scores);
    days.push(day);
    for (const g of grantsFor(input, d, day, prep)) {
      ledger.push(g);
      xp[g.stat] = round2(xp[g.stat] + g.amount);
      last[g.stat] = d;
    }
    for (const s of STATS) {
      const row = decayFor(s, xp[s], last[s], d);
      if (!row) continue;
      ledger.push(row);
      xp[s] = Math.max(0, round2(xp[s] + row.amount));
    }
  }

  const etaFrom = addDays(today, -(HUGINN.levels.etaDays - 1));
  const stats: StatState[] = STATS.map((s) => {
    const k = HUGINN.levels.k[s];
    const earned = ledger.filter((x) => x.stat === s && x.source !== 'decay' && x.date >= etaFrom).reduce((t, x) => t + x.amount, 0);
    const lastXpDate = last[s];
    return {
      stat: s, xp: xp[s], level: levelFor(xp[s], k), lastXpDate,
      fading: lastXpDate !== null && idleDays(lastXpDate, today) > HUGINN.decay.idleDays[s],
      nextLevelEta: nextLevelEta(xp[s], k, earned / HUGINN.levels.etaDays, today),
    };
  });
  const overallXp = round2(stats.reduce((t, s) => t + s.xp, 0));
  const overallK = STATS.reduce((t, s) => t + HUGINN.levels.k[s], 0);
  return { today, days, xp: ledger, stats, overall: { xp: overallXp, level: levelFor(overallXp, overallK) } };
}
