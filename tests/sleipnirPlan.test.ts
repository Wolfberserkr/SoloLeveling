import { describe, expect, it } from 'vitest';
import { dtoSteps, estLoad, planDayData, zoneFor } from '../supabase/functions/_shared/sleipnir/plan.ts';
import { buildRideWorkout } from '../supabase/functions/_shared/viking/garmin.ts';
import { prescribe } from '../supabase/functions/_shared/viking/bikeLogic.ts';
import type { PlanCurrent, PlanDay } from '../supabase/functions/_shared/viking/planner.ts';
import type { PlanStep } from '../supabase/functions/_shared/sleipnir/types.ts';

const h1Dto = buildRideWorkout(prescribe('H1', 1, '1', false), 1, '1', 'Viking H1', 'Hill repeats');

const rideDay: PlanDay = {
  date: '2026-12-10', cycleDay: 3, kind: 'ride',
  ride: { code: 'H1', minutes: 51 },
  garmin: { name: 'Viking H1', sport: 'cycling', dto: h1Dto, hash: 'h-ride' },
};
const gymDay: PlanDay = {
  date: '2026-12-11', cycleDay: 4, kind: 'gym', session: 'UA',
  targets: { bench: { kg: 80, reps: 6, sets: 3, note: 'Add 2.5 kg', stalled: false, lastTop: 77.5, repsUnknown: false } },
  garmin: { name: 'Viking UA', sport: 'strength_training', dto: {}, hash: 'h-gym' },
};
const restDay: PlanDay = { date: '2026-12-12', cycleDay: 8, kind: 'rest' };
const cur: PlanCurrent = {
  builtAt: '2026-12-10T01:00:00Z', date: '2026-12-10', week: 1, phase: '1', deload: false, cycleDay: 3,
  hash: 'x', days: [rideDay, gymDay, restDay], suggestions: [],
};

describe('dtoSteps', () => {
  it('expands the H1 repeat group in order', () => {
    const steps = dtoSteps(h1Dto, 'H1');
    expect(steps).toHaveLength(10);
    expect(steps[0]).toMatchObject({ name: 'Warm-up', kind: 'warmup', sec: 900, zone: 2, lo: 115, hi: 135, rep: null, reps: null });
    for (let i = 0; i < 4; i++) {
      expect(steps[1 + i * 2]).toMatchObject({ name: 'Climb', kind: 'interval', sec: 180, zone: 4, rep: i + 1, reps: 4 });
      expect(steps[2 + i * 2]).toMatchObject({ name: 'Easy', kind: 'recovery', sec: 210, zone: 2, rep: i + 1, reps: 4 });
    }
    expect(steps[9]).toMatchObject({ name: 'Cool-down', kind: 'cooldown', sec: 600, zone: 2 });
  });

  it('names intervals by ride code', () => {
    const h3 = dtoSteps(buildRideWorkout(prescribe('H3', 14, '2', false), 14, '2', 'n', 'd'), 'H3');
    expect(h3.find((s) => s.kind === 'interval')?.name).toBe('Sprint');
    const h2 = dtoSteps(buildRideWorkout(prescribe('H2', 1, '1', false), 1, '1', 'n', 'd'), 'H2');
    expect(h2.find((s) => s.kind === 'interval')).toMatchObject({ name: 'Trail', zone: 2, lo: null, hi: null });
    const e1 = dtoSteps(buildRideWorkout(prescribe('E1', 1, '1', false), 1, '1', 'n', 'd'), 'E1');
    expect(e1[0].name).toBe('Steady');
  });

  it('returns nothing without a DTO', () => {
    expect(dtoSteps(undefined, 'H1')).toEqual([]);
    expect(dtoSteps({}, null)).toEqual([]);
  });
});

describe('zoneFor and estLoad', () => {
  it('maps a band to a Viking zone by its midpoint', () => {
    expect(zoneFor(151, 167)).toBe(4);
    expect(zoneFor(null, null)).toBe(2);
    expect(zoneFor(115, 135)).toBe(2);
    expect(zoneFor(168, 186)).toBe(5);
    expect(zoneFor(90, 135)).toBe(2); // Viking's WIDE band (Z1–Z2) counts as Z2, as the spec says
    expect(zoneFor(90, 114)).toBe(1);
  });

  it('weights minutes by zone', () => {
    const z2: PlanStep = { name: 'Steady', sec: 3600, zone: 2, lo: 115, hi: 135, kind: 'interval', rep: null, reps: null };
    expect(estLoad([z2])).toBe(54);
    expect(estLoad([])).toBe(0);
  });
});

describe('planDayData', () => {
  it('builds a ride day', () => {
    const d = planDayData(rideDay, cur, {}, null);
    expect(d).toMatchObject({ kind: 'ride', title: 'Hill repeats', subtitle: 'Alto Vista climbs or the bike-lane climb', minutes: 51, code: 'H1', moved: null, onWatch: false, done: null });
    expect(d.steps).toHaveLength(10);
    expect(d.estLoad).toBe(estLoad(d.steps));
    expect(d.exercises).toEqual([]);
  });

  it('builds a gym day from the session and targets', () => {
    const d = planDayData(gymDay, cur, {}, { workout: 'w1' });
    expect(d).toMatchObject({ kind: 'gym', title: 'Upper A', subtitle: 'Strength · chest & back', code: null, steps: [], done: { workout: 'w1' } });
    expect(d.exercises[0]).toEqual({ name: 'Barbell bench press', sets: 3, reps: 6, kg: 80, note: 'Add 2.5 kg' });
    expect(d.exercises.length).toBeGreaterThan(1);
    expect(d.exercises[1].kg).toBeNull();
  });

  it('builds an empty rest day', () => {
    const d = planDayData(restDay, cur, {}, null);
    expect(d).toMatchObject({ kind: 'rest', title: 'Rest', subtitle: '', minutes: 0, code: null, steps: [], exercises: [], estLoad: 0, onWatch: false });
  });

  it('is on the watch only when the mirrored hash matches', () => {
    expect(planDayData(rideDay, cur, { '2026-12-10': { hash: 'h-ride' } }, null).onWatch).toBe(true);
    expect(planDayData(rideDay, cur, { '2026-12-10': { hash: 'old' } }, null).onWatch).toBe(false);
  });

  it('marks a moved ride', () => {
    const moved: PlanDay = { ...rideDay, ride: { code: 'E1', from: 'H1', minutes: 60, reason: 'Deload week' } };
    expect(planDayData(moved, cur, {}, null).moved).toEqual({ from: 'H1', reason: 'Deload week' });
  });

  it('lists the five Viking phases with week counts', () => {
    const { phase } = planDayData(restDay, cur, {}, null);
    expect(phase).toMatchObject({ key: '1', name: 'Foundation cut', week: 1, weeks: 12 });
    expect(phase.phases).toEqual([
      { key: '1', name: 'Foundation cut', weeks: 12 },
      { key: '2', name: 'Main cut', weeks: 14 },
      { key: 'B', name: 'Diet break', weeks: 2 },
      { key: '3', name: 'Finish cut', weeks: 10 },
      { key: '4', name: 'Lean build', weeks: 14 },
    ]);
  });
});
