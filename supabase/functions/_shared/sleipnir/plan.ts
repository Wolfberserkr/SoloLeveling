// Display-ready plan days for the app, from Viking's plan/current. Ride steps
// come from the same Garmin DTO the watch gets, so the app and the watch agree.
import { SLEIPNIR } from './config.ts';
import type { PlanDayData, PlanExercise, PlanPhase, PlanStep, Zone } from './types.ts';
import type { PlanCurrent, PlanDay } from '../viking/planner.ts';
import { RIDES, ZONES, type RideCode } from '../viking/bikePlan.ts';
import { PHASES, PHASE_KEYS, SESS, autoPhase, type PhaseKey } from '../viking/data.ts';
import type { GarminDto } from '../viking/garmin.ts';

const PLAN_WEEKS = 52;
/** A gym session's length on the plan card, in minutes. */
const GYM_MINUTES = 60;

const INTERVAL_NAME: Record<string, string> = { H1: 'Climb', H2: 'Trail', H3: 'Sprint' };
const KIND_NAME: Record<string, string> = { warmup: 'Warm-up', cooldown: 'Cool-down', recovery: 'Easy' };
const KINDS = new Set(['warmup', 'interval', 'recovery', 'cooldown']);

const num = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null);

/**
 * Viking zone (1–5) of an HR band: the zone of its upper bound, so a band spanning zones (Viking's WIDE,
 * 90–135, used for easy riding) counts as the higher one, Z2. No band is zone 2.
 */
export function zoneFor(lo: number | null, hi: number | null): Zone {
  const top = hi ?? lo;
  if (top === null) return 2;
  const i = ZONES.findIndex((z) => top <= z.max);
  return (i === -1 ? 5 : i + 1) as Zone;
}

/** The workout's steps in order, with repeat groups expanded. */
export function dtoSteps(dto: GarminDto | undefined, code: string | null): PlanStep[] {
  const segs = (dto as { workoutSegments?: { workoutSteps?: unknown[] }[] } | undefined)?.workoutSegments;
  if (!Array.isArray(segs)) return [];
  const out: PlanStep[] = [];
  // deno-lint-ignore no-explicit-any
  const walk = (steps: any[], rep: number | null, reps: number | null) => {
    for (const s of steps ?? []) {
      if (!s || typeof s !== 'object') continue;
      if (Array.isArray(s.workoutSteps)) {
        const n = Math.max(1, Math.round(num(s.numberOfIterations) ?? 1));
        for (let i = 1; i <= n; i++) walk(s.workoutSteps, i, n);
        continue;
      }
      const key = String(s.stepType?.stepTypeKey ?? 'interval');
      const kind = (KINDS.has(key) ? key : 'interval') as PlanStep['kind'];
      const lo = num(s.targetValueOne);
      const hi = num(s.targetValueTwo);
      out.push({
        name: KIND_NAME[kind] ?? INTERVAL_NAME[code ?? ''] ?? 'Steady',
        sec: Math.max(0, Math.round(num(s.endConditionValue) ?? 0)),
        zone: zoneFor(lo, hi),
        lo, hi, kind, rep, reps,
      });
    }
  };
  for (const seg of segs) walk(seg?.workoutSteps ?? [], null, null);
  return out;
}

/** Σ minutes × the zone factor, rounded. */
export function estLoad(steps: PlanStep[]): number {
  return Math.round(steps.reduce((a, s) => a + (s.sec / 60) * SLEIPNIR.zoneFactor[s.zone - 1], 0));
}

function phaseOf(cur: PlanCurrent): PlanPhase {
  const weeks: Record<string, number> = {};
  for (let w = 1; w <= PLAN_WEEKS; w++) weeks[autoPhase(w)] = (weeks[autoPhase(w)] ?? 0) + 1;
  const key: PhaseKey = PHASES[cur.phase] ? cur.phase : autoPhase(cur.week);
  return {
    key,
    name: PHASES[key].n,
    week: cur.week,
    weeks: weeks[key] ?? 0,
    phases: PHASE_KEYS.map((k) => ({ key: k, name: PHASES[k].n, weeks: weeks[k] ?? 0 })),
  };
}

export function planDayData(
  day: PlanDay,
  cur: PlanCurrent,
  garmin: Record<string, { hash: string }>,
  done: { rideId?: string; workout?: string } | null,
): PlanDayData {
  const base = {
    moved: null as PlanDayData['moved'],
    steps: [] as PlanStep[],
    exercises: [] as PlanExercise[],
    onWatch: !!day.garmin?.hash && garmin[day.date]?.hash === day.garmin.hash,
    done,
    phase: phaseOf(cur),
  };

  if (day.kind === 'ride' && day.ride && RIDES[day.ride.code]) {
    const code: RideCode = day.ride.code;
    const steps = dtoSteps(day.garmin?.dto, code);
    return {
      ...base,
      kind: 'ride',
      title: RIDES[code].n,
      subtitle: RIDES[code].where,
      minutes: day.ride.minutes,
      code,
      moved: day.ride.from ? { from: day.ride.from, reason: day.ride.reason ?? day.reason ?? '' } : null,
      steps,
      estLoad: estLoad(steps),
    };
  }

  if (day.kind === 'gym' && day.session && SESS[day.session]) {
    const sess = SESS[day.session];
    const exercises = sess.ex.map((ex): PlanExercise => {
      const t = day.targets?.[ex.k];
      return t
        ? { name: ex.n, sets: t.sets, reps: t.reps, kg: t.kg ?? null, note: t.note || ex.note || '' }
        : { name: ex.n, sets: ex.s, reps: ex.r[0], kg: null, note: ex.note ?? '' };
    });
    return { ...base, kind: 'gym', title: sess.n, subtitle: sess.sub, minutes: GYM_MINUTES, code: null, exercises, estLoad: SLEIPNIR.gymSessionLoad };
  }

  return { ...base, kind: 'rest', title: 'Rest', subtitle: '', minutes: 0, code: null, estLoad: 0, onWatch: false };
}
