import { addDays } from '../lifeLogic.ts';
import { BENCHMARKS, type Benchmark } from '../viking/bikePlan.ts';
import { CPS, SESS, type Checkpoint } from '../viking/data.ts';
import {
  best, dn, viking,
  type BenchDoc, type CycleDoc, type RideDoc, type Viking, type VikingData, type WaistDoc, type WeightDoc, type WorkoutDoc,
} from '../viking/logic.ts';
import { isoWeek } from './checklist.ts';
import { HUGINN } from './config.ts';
import { dayOf } from './days.ts';
import { baseline } from './readiness.ts';
import type { DayRow, HuginnInput, StatKey, XpRow } from './types.ts';

const X = HUGINN.xp;
const L = HUGINN.levels;

export const round2 = (v: number): number => Math.round(v * 100) / 100;

/** Total XP needed to reach level `n`: k·(n−1)·(n+2). */
export const xpForLevel = (n: number, k: number): number => k * (n - 1) * (n + 2);

/** Level for `xp` total XP, 1…max. */
export function levelFor(xp: number, k: number): number {
  if (!(xp > 0)) return 1;
  let n = Math.floor((-1 + Math.sqrt(9 + (4 * xp) / k)) / 2);
  n = Math.min(L.max, Math.max(1, n));
  while (n < L.max && xpForLevel(n + 1, k) <= xp) n++;
  while (n > 1 && xpForLevel(n, k) > xp) n--;
  return n;
}

/** Whole days from `from` to `to` (ISO dates). */
export const idleDays = (from: string, to: string): number => dn(to) - dn(from);

/** ISO date the next level is reached at `avgDaily` XP/day; null at max level or with no recent XP. */
export function nextLevelEta(xp: number, k: number, avgDaily: number, today: string): string | null {
  const level = levelFor(xp, k);
  if (level >= L.max || !(avgDaily > 0)) return null;
  return addDays(today, Math.ceil((xpForLevel(level + 1, k) - xp) / avgDaily));
}

/** Decay row for `stat` on `date`, or null while within its idle allowance or with nothing to lose. */
export function decayFor(stat: StatKey, xp: number, lastXpDate: string | null, date: string): XpRow | null {
  if (!lastXpDate || xp <= 0 || idleDays(lastXpDate, date) <= HUGINN.decay.idleDays[stat]) return null;
  const amount = -round2(xp * HUGINN.decay.rate);
  return amount < 0 ? { date, stat, amount, source: 'decay', ref: date } : null;
}

/** A collection's docs with their ids, oldest first (date, savedAt, id) — a stable order. */
export function sortedDocs<T extends { date: string; savedAt?: number }>(rec: Record<string, T>): Array<T & { id: string }> {
  return Object.entries(rec)
    .map(([id, v]) => ({ ...v, id }))
    .sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1
      : (a.savedAt ?? 0) - (b.savedAt ?? 0) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)));
}

type Add = (stat: StatKey, amount: number, source: string, ref: string) => void;

type Docs<T> = Array<T & { id: string }>;
export type Prepared = {
  workouts: Docs<WorkoutDoc>;
  rides: Docs<RideDoc>;
  cycle: Docs<CycleDoc>;
  benchmarks: Docs<BenchDoc>;
  weights: Docs<WeightDoc>;
  waist: Docs<WaistDoc>;
  /** Plan helpers, only when settings (startDate) exist. */
  V: Viking | null;
  /** Checkpoint name → first date a weigh-in landed in its band within its week or earlier. */
  cpMet: Map<string, string>;
};

/** Sorted docs and plan helpers derived from the Viking data; build once per replay and pass to grantsFor. */
export function prepare(v: VikingData): Prepared {
  const weights = sortedDocs(v.weights).filter((w) => Number.isFinite(w.kg));
  const V = v.settings ? viking(v) : null;
  const cpMet = new Map<string, string>();
  if (V) {
    for (const cp of CPS) {
      const w = weights.find((x) => V.weekOf(x.date) <= cp.wk && x.kg >= cp.lo && x.kg <= cp.hi);
      if (w) cpMet.set(cp.n, w.date);
    }
  }
  return {
    workouts: sortedDocs(v.workouts), rides: sortedDocs(v.rides), cycle: sortedDocs(v.cycle),
    benchmarks: sortedDocs(v.benchmarks), weights, waist: sortedDocs(v.waist), V, cpMet,
  };
}

const MAIN = new Set(Object.values(SESS).flatMap((s) => s.ex.filter((e) => e.main).map((e) => e.k)));

function strength(P: Prepared, date: string, add: Add) {
  const before: Record<string, number> = {};
  const today: Record<string, number> = {};
  for (const w of P.workouts) {
    if (w.date > date) break;
    if (w.date === date) add('str', X.str.session, 'gym', w.id);
    for (const e of w.entries ?? []) {
      const b = MAIN.has(e.ex) ? best(e.sets ?? []) : null;
      if (b === null) continue;
      const into = w.date === date ? today : before;
      into[e.ex] = Math.max(into[e.ex] ?? -Infinity, b);
    }
  }
  for (const ex of Object.keys(today).sort()) {
    if (before[ex] !== undefined && today[ex] > before[ex]) add('str', X.str.pr, 'pr', `${ex}:${date}`);
  }
}

/** A benchmark result as a "lower is better" number: seconds, or rpm distance to the target band. */
function benchValue(b: Benchmark, r: { sec?: number; rpm?: number; hr?: number }): number | null {
  if (b.hrCap !== undefined && typeof r.hr === 'number' && r.hr > b.hrCap) return null;
  if (b.kind === 'time') return typeof r.sec === 'number' && r.sec > 0 ? r.sec : null;
  if (typeof r.rpm !== 'number') return null;
  const [lo, hi] = b.target ?? [r.rpm, r.rpm];
  return r.rpm < lo ? lo - r.rpm : r.rpm > hi ? r.rpm - hi : 0;
}

function endurance(P: Prepared, date: string, add: Add) {
  for (const r of P.rides) {
    if (r.date !== date) continue;
    const z2 = typeof r.z2 === 'number' && Number.isFinite(r.z2) ? r.z2 : r.type === 'easy' ? r.minutes * X.end.easyZ2Factor : 0;
    add('end', z2 * X.end.z2PerMin, 'z2', r.id);
    add('end', X.end.ride, 'ride', r.id);
  }
  const last: Record<string, number> = {};
  for (const b of BENCHMARKS) {
    const base = benchValue(b, b.base);
    if (base !== null) last[b.id] = base;
  }
  for (const d of P.benchmarks) {
    if (d.date > date) break;
    const b = BENCHMARKS.find((x) => x.id === d.bench);
    const val = b ? benchValue(b, d) : null;
    if (!b || val === null) continue;
    if (d.date === date && last[b.id] !== undefined && val < last[b.id]) add('end', X.end.bench, 'bench', d.id);
    last[b.id] = val;
  }
}

function recovery(input: HuginnInput, date: string, add: Add) {
  const h = input.health.find((x) => x.date === date);
  if (!h) return;
  if (typeof h.sleepH === 'number' && h.sleepH >= input.sleepNeedH) add('rec', X.rec.sleep, 'sleep', date);
  // "HRV within or above the balanced range": Garmin's BALANCED status, or HRV ≥ the baseline mean.
  const balanced = typeof h.hrvStatus === 'string' && (X.rec.hrvStatuses as readonly string[]).includes(h.hrvStatus.toUpperCase());
  if (balanced) add('rec', X.rec.hrv, 'hrv', date);
  else if (typeof h.hrv === 'number') {
    const base = baseline(input.health, date);
    if (base.days >= HUGINN.readiness.minBaselineDays && base.hrv && h.hrv >= base.hrv.mean) add('rec', X.rec.hrv, 'hrv', date);
  }
  if (typeof h.sleepStress === 'number' && h.sleepStress < X.rec.calmSleepStressBelow) add('rec', X.rec.calmSleep, 'calm_sleep', date);
}

function discipline(P: Prepared, date: string, day: DayRow, add: Add) {
  for (const c of P.cycle) if (c.date === date && c.status === 'done') add('dis', X.dis.cycleDone, 'cycle', c.id);
  const items = day.checklist;
  if (items.length && items.filter((i) => i.done).length / items.length >= X.dis.checklistMin) add('dis', X.dis.checklist, 'checklist', date);
  const V = P.V;
  if (!V) return;
  const wk = V.weekOf(date);
  const lastDay = V.weekOf(addDays(date, 1)) !== wk;
  if (V.isDeloadWeek(wk) && lastDay && !P.rides.some((r) => r.type === 'hard' && V.weekOf(r.date) === wk)) {
    add('dis', X.dis.deloadWeek, 'deload', `wk${wk}`);
  }
}

const bandDistance = (kg: number, cp: Checkpoint) => (kg < cp.lo ? cp.lo - kg : kg > cp.hi ? kg - cp.hi : 0);

function physique(P: Prepared, date: string, add: Add) {
  const wk = isoWeek(date);
  const from = addDays(date, -13); // covers this ISO week and the previous one
  const ws = P.weights.filter((w) => w.date >= from && w.date <= date);
  if (ws.some((w) => w.date === date) && !ws.some((w) => w.date < date && isoWeek(w.date) === wk)) add('phy', X.phy.weighIn, 'weigh_in', wk);
  const waist = P.waist.filter((w) => w.date >= from && w.date <= date);
  if (waist.some((w) => w.date === date) && !waist.some((w) => w.date < date && isoWeek(w.date) === wk)) add('phy', X.phy.waist, 'waist', wk);
  const V = P.V;
  if (!V) return;
  for (const cp of CPS) if (P.cpMet.get(cp.n) === date) add('phy', X.phy.checkpoint, 'checkpoint', cp.n);
  if (isoWeek(addDays(date, 1)) === wk) return; // "toward" is judged on the last day of the ISO week
  const latest = (k: string) => ws.filter((w) => isoWeek(w.date) === k).at(-1);
  const cur = latest(wk);
  const prev = latest(isoWeek(addDays(date, -7)));
  const unmet = (c: Checkpoint) => { const m = P.cpMet.get(c.n); return m === undefined || m > date; };
  const cp = CPS.find((c) => c.wk >= V.weekOf(date) && unmet(c));
  if (cur && prev && cp && bandDistance(cur.kg, cp) < bandDistance(prev.kg, cp)) add('phy', X.phy.toward, 'toward', wk);
}

/** XP earned on `date`, each row with a ref that is stable across runs. `P` defaults to prepare(input.viking). */
export function grantsFor(input: HuginnInput, date: string, day: DayRow, P: Prepared = prepare(input.viking)): XpRow[] {
  const out: XpRow[] = [];
  const add: Add = (stat, amount, source, ref) => {
    const a = round2(amount);
    if (a > 0) out.push({ date, stat, amount: a, source, ref });
  };
  strength(P, date, add);
  endurance(P, date, add);
  recovery(input, date, add);
  discipline(P, date, day, add);
  physique(P, date, add);
  for (const t of input.tasks) {
    if (t.doneAt && !t.skippedAt && dayOf(new Date(t.doneAt), input.plans, input.tz) === date) add('ord', X.ord.task, 'task', t.id);
  }
  return out;
}
