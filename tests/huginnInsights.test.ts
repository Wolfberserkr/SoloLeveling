import { describe, expect, it } from 'vitest';
import { addDays } from '../supabase/functions/_shared/lifeLogic.ts';
import { heatAcclimation, illnessCheck, illnessText, patterns } from '../supabase/functions/_shared/huginn/insights.ts';
import type { DayRow, HealthDay, HuginnInput, ShiftRow } from '../supabase/functions/_shared/huginn/types.ts';
import { zonedTime } from '../supabase/functions/_shared/lifeLogic.ts';
import { emptyData, type RideDoc } from '../supabase/functions/_shared/viking/logic.ts';

const TODAY = '2026-12-07';
const EMOJI = /[\u{1F000}-\u{1FFFF}\u{2600}-\u{27BF}\u{FE0F}]/u;

/** [n] normal days ending yesterday (RHR 52, HRV 60, breathing 14.0, with a little noise), then [last] if given. */
function history(n: number, last?: Partial<HealthDay>, lastDate = TODAY, normal: Partial<HealthDay> = {}): HealthDay[] {
  const out: HealthDay[] = [];
  for (let i = n; i >= 1; i--) {
    const wobble = (i % 3) - 1; // -1, 0, 1
    out.push({ date: addDays(TODAY, -i), rhr: 52 + wobble, hrv: 60 + 2 * wobble, resp: 14 + wobble / 10, ...normal });
  }
  if (last) out.push({ date: lastDate, ...last });
  return out;
}

describe('possible illness', () => {
  it('watches when resting HR, HRV and breathing all move against the personal normal', () => {
    const r = illnessCheck(history(30, { rhr: 59, hrv: 47, resp: 15.4 }), TODAY);
    expect(r.status).toBe('watch');
    expect(r.date).toBe(TODAY);
    expect(r.signs).toEqual([
      { metric: 'rhr', delta: 7, text: 'resting HR +7 bpm' },
      { metric: 'hrv', delta: -22, text: 'HRV -22%' },
      { metric: 'resp', delta: 1.4, text: 'breathing +1.4/min' },
    ]);
    expect(illnessText(r.signs)).toBe(
      'Possible illness: resting HR +7 bpm, HRV -22%, breathing +1.4/min vs your normal. Rest, drink more, keep training easy today.',
    );
  });

  it('stays clear on a single sign', () => {
    const r = illnessCheck(history(30, { rhr: 60, hrv: 59, resp: 14 }), TODAY);
    expect(r.status).toBe('clear');
    expect(r.signs.map((s) => s.metric)).toEqual(['rhr']);
  });

  it('uses the thresholds exactly: +5 bpm, -15%, +1.0/min', () => {
    const edge = illnessCheck(history(30, { rhr: 57, hrv: 51, resp: 15 }), TODAY);
    expect(edge.signs.map((s) => s.metric)).toEqual(['rhr', 'hrv', 'resp']);
    const under = illnessCheck(history(30, { rhr: 56, hrv: 52, resp: 14.9 }), TODAY);
    expect(under.signs).toEqual([]);
  });

  it('calibrates until two metrics have 14 days of baseline', () => {
    expect(illnessCheck(history(10, { rhr: 70, hrv: 30, resp: 18 }), TODAY).status).toBe('calibrating');
    // Breathing never recorded: RHR and HRV still give a baseline, and two signs still warn.
    const noResp = history(30, { rhr: 59, hrv: 47 }, TODAY, { resp: undefined }).map(({ resp: _r, ...h }) => h);
    const r = illnessCheck(noResp, TODAY);
    expect(r.status).toBe('watch');
    expect(r.signs.map((s) => s.metric)).toEqual(['rhr', 'hrv']);
  });

  it("uses yesterday when today's health isn't in, but never older days", () => {
    expect(illnessCheck(history(30, { rhr: 59, hrv: 47 }, addDays(TODAY, -1)).filter((h, i, a) => i === a.length - 1 || h.date !== addDays(TODAY, -1)), TODAY).status).toBe('watch');
    const stale = history(30).filter((h) => h.date <= addDays(TODAY, -2));
    stale[stale.length - 1] = { ...stale[stale.length - 1], rhr: 70, hrv: 30 };
    expect(illnessCheck(stale, TODAY)).toEqual({ status: 'clear', date: null, signs: [] });
  });

  it('keeps the last two days out of the baseline, so a slow start still shows', () => {
    const h = history(30, { rhr: 59, hrv: 47 });
    h[h.length - 2] = { ...h[h.length - 2], rhr: 60, hrv: 45 }; // yesterday was already off
    h[h.length - 3] = { ...h[h.length - 3], rhr: 60, hrv: 45 };
    expect(illnessCheck(h, TODAY).status).toBe('watch');
  });

  it('writes no emoji', () => {
    expect(EMOJI.test(illnessText(illnessCheck(history(30, { rhr: 59, hrv: 47, resp: 15.4 }), TODAY).signs))).toBe(false);
  });
});

const ride = (daysAgo: number, minutes: number, feelsC?: number): RideDoc =>
  ({ date: addDays(TODAY, -daysAgo), type: 'easy', minutes, ...(feelsC === undefined ? {} : { feelsC }) });

describe('heat acclimation', () => {
  it('starts at zero with no rides', () => {
    expect(heatAcclimation([], TODAY)).toEqual({
      level: 0, status: 'low', hotRides: 0, text: 'Heat acclimation 0% (low), no hot rides in 2 weeks',
      advice: 'Keep hot rides shorter and easier, and drink more.',
    });
  });

  it('builds with hot rides in the last week', () => {
    const h = heatAcclimation([0, 1, 2, 4, 6].map((d) => ride(d, 60, 33)), TODAY);
    expect(h).toEqual({ level: 50, status: 'building', hotRides: 5, text: 'Heat acclimation 50% (building), 5 hot rides in 2 weeks', advice: null });
  });

  it('caps at 100 and calls it acclimated', () => {
    const h = heatAcclimation(Array.from({ length: 10 }, (_, i) => ride(i % 7, 120, 35)), TODAY);
    expect([h.level, h.status, h.text]).toEqual([100, 'acclimated', 'Heat acclimation 100% (acclimated), 10 hot rides in 2 weeks']);
  });

  it('fades: a 14-day-old ride counts half, a 21-day-old one nothing', () => {
    expect(heatAcclimation([ride(14, 60, 33)], TODAY).level).toBe(5);
    expect(heatAcclimation([ride(21, 60, 33)], TODAY).level).toBe(0);
    expect(heatAcclimation([ride(-1, 60, 33)], TODAY).level).toBe(0); // a future-dated doc is ignored
  });

  it('ignores short rides; a warm ride adds a little but is not a hot ride', () => {
    expect(heatAcclimation([ride(1, 15, 35)], TODAY).level).toBe(0);
    const warm = heatAcclimation([ride(1, 60, 29), ride(2, 60, 29), ride(3, 60, 29)], TODAY);
    expect([warm.level, warm.hotRides]).toEqual([10, 0]);
    expect(heatAcclimation([ride(1, 90, 33)], TODAY).level).toBe(15); // 90 min caps the dose at 1.5
  });

  it('is unknown when recent rides have no temperature', () => {
    expect(heatAcclimation([ride(1, 60), ride(3, 45)], TODAY)).toEqual({
      level: 0, status: 'unknown', hotRides: 0, text: 'Heat acclimation unknown: no ride temperatures yet', advice: null,
    });
    // An old ride with a temperature doesn't make recent ones known.
    expect(heatAcclimation([ride(1, 60), ride(25, 60, 33)], TODAY).status).toBe('unknown');
  });

  it('notes recent rides without a temperature and then holds back the low advice', () => {
    expect(heatAcclimation([ride(1, 60, 33), ride(2, 60), ride(3, 15)], TODAY)).toEqual({
      level: 10, status: 'low', hotRides: 1, advice: null,
      text: 'Heat acclimation 10% (low), 1 hot ride in 2 weeks; 1 ride had no temperature',
    });
    const two = heatAcclimation([ride(1, 60, 33), ride(2, 60), ride(4, 45), ride(25, 60)], TODAY);
    expect(two.text).toBe('Heat acclimation 10% (low), 1 hot ride in 2 weeks; 2 rides had no temperature');
  });

  it('says one hot ride in the singular, and writes no emoji', () => {
    const h = heatAcclimation([ride(1, 60, 33)], TODAY);
    expect(h.text).toBe('Heat acclimation 10% (low), 1 hot ride in 2 weeks');
    expect(EMOJI.test(h.text + (h.advice ?? ''))).toBe(false);
  });
});

// ── Patterns ────────────────────────────────────────────────────────────────
const TZ = 'America/Aruba';
const iso = (date: string, hm: string) => zonedTime(date, hm, TZ).toISOString();
const SHIFT_HOURS = { morning: ['06:00', '14:00', 0], mid: ['14:00', '22:00', 0], night: ['21:00', '05:00', 1] } as const;
const shiftOn = (date: string, kind: keyof typeof SHIFT_HOURS): ShiftRow => {
  const [s, e, next] = SHIFT_HOURS[kind];
  return { startsAt: iso(date, s), endsAt: iso(addDays(date, next), e), kind };
};
type DaySpec = { shift?: keyof typeof SHIFT_HOURS; sleepH?: number; hrv?: number; ride?: 'easy' | 'hard'; readiness?: number };

/** Builds the input and day rows for days ending today, oldest first, from one spec per day. */
function world(specs: DaySpec[]): { input: HuginnInput; days: DayRow[] } {
  const viking = emptyData();
  const health: HealthDay[] = [], shifts: ShiftRow[] = [], days: DayRow[] = [];
  specs.forEach((d, i) => {
    const date = addDays(TODAY, i - specs.length + 1);
    const h: HealthDay = { date };
    if (d.sleepH !== undefined) h.sleepH = d.sleepH;
    if (d.hrv !== undefined) h.hrv = d.hrv;
    health.push(h);
    if (d.shift) shifts.push(shiftOn(date, d.shift));
    if (d.ride) viking.rides[`${date}_r`] = { date, type: d.ride, minutes: 60 };
    days.push({ date, readiness: d.readiness === undefined ? null : { score: d.readiness, band: 'ready', why: [], calibrating: false }, forecast: null, checklist: [], metrics: null });
  });
  const input = { tz: TZ, now: new Date(iso(TODAY, '12:00')), sleepNeedH: 8, stepTarget: 8000, health, plans: [], shifts, tasks: [], viking, planCurrent: null } as HuginnInput;
  return { input, days };
}
const rep = <T>(n: number, x: T): T[] => Array.from({ length: n }, () => x);
const ids = (w: { input: HuginnInput; days: DayRow[] }) => patterns(w.input, w.days, TODAY).map((p) => p.id);

describe('personal patterns', () => {
  it('sleep by shift: the shift kind with the biggest gap against days off', () => {
    const w = world([...rep(6, { shift: 'morning', sleepH: 6.1 }), ...rep(6, { shift: 'mid', sleepH: 7.3 }), ...rep(8, { sleepH: 7.5 })]);
    expect(patterns(w.input, w.days, TODAY)).toEqual([{
      id: 'sleepByShift', text: 'You sleep 1.4 h less before morning shifts (6.1 h vs 7.5 h on days off).', detail: 'From 6 and 8 days in the last 90.',
    }]);
  });

  it('sleep by shift: the day a night shift ends is not a day off', () => {
    const specs: DaySpec[] = [];
    for (let i = 0; i < 12; i++) specs.push(i % 2 === 0 ? { shift: 'night', sleepH: 6.5 } : { sleepH: 4 });
    const w = world([...specs, ...rep(8, { sleepH: 7.5 })]);
    expect(patterns(w.input, w.days, TODAY)).toEqual([{
      id: 'sleepByShift', text: 'You sleep 1.0 h less before night shifts (6.5 h vs 7.5 h on days off).', detail: 'From 6 and 8 days in the last 90.',
    }]);
  });

  it('sleep by shift hides a small gap or a thin group', () => {
    expect(ids(world([...rep(6, { shift: 'morning', sleepH: 7.2 }), ...rep(8, { sleepH: 7.5 })]))).toEqual([]);
    expect(ids(world([...rep(4, { shift: 'morning', sleepH: 5 }), ...rep(8, { sleepH: 7.5 })]))).toEqual([]);
  });

  it('HRV after a night shift is read on the day the shift ends', () => {
    // Night shifts every other day; HRV is low on the following (ending) day.
    const specs: DaySpec[] = [];
    for (let i = 0; i < 12; i++) specs.push(i % 2 === 0 ? { shift: 'night', hrv: 60 } : { hrv: 51 });
    specs.push({ hrv: 60 });
    const p = patterns(world(specs).input, world(specs).days, TODAY).find((x) => x.id === 'hrvAfterNight');
    expect(p).toEqual({ id: 'hrvAfterNight', text: 'Your HRV is 9 ms lower the day after a night shift (51 vs 60 on other days).', detail: 'From 6 and 7 days in the last 90.' });
  });

  it('HRV after a hard ride against days after no ride', () => {
    const specs: DaySpec[] = [];
    for (let i = 0; i < 12; i++) specs.push(i % 2 === 0 ? { ride: 'hard', hrv: 58 } : { hrv: 52 });
    specs.push({ hrv: 58 });
    const p = patterns(world(specs).input, world(specs).days, TODAY).find((x) => x.id === 'hrvAfterHardRide');
    expect(p).toEqual({ id: 'hrvAfterHardRide', text: 'Your HRV is 6 ms lower the day after a hard ride (52 vs 58 after a day without a ride).', detail: 'From 6 and 6 days in the last 90.' });
  });

  it('readiness by sleep: 7.5 h or more against under 7 h', () => {
    const w = world([...rep(5, { sleepH: 8, readiness: 72 }), ...rep(5, { sleepH: 6.2, readiness: 60 }), ...rep(3, { sleepH: 7.2, readiness: 90 })]);
    expect(patterns(w.input, w.days, TODAY)).toEqual([{
      id: 'readinessBySleep', text: 'Readiness is 12 points higher after 7.5 h or more of sleep (72 vs 60 after under 7 h).', detail: 'From 5 and 5 days in the last 90.',
    }]);
    expect(ids(world([...rep(5, { sleepH: 8, readiness: 64 }), ...rep(5, { sleepH: 6.2, readiness: 60 })]))).toEqual([]);
  });

  it('ignores days older than 90', () => {
    const old = [...rep(6, { shift: 'morning' as const, sleepH: 5 }), ...rep(8, { sleepH: 8 })];
    expect(ids(world([...old, ...rep(90, {})]))).toEqual([]);
  });

  it('writes no emoji', () => {
    const w = world([...rep(6, { shift: 'morning', sleepH: 6.1, readiness: 55 }), ...rep(8, { sleepH: 7.8, readiness: 75 })]);
    for (const p of patterns(w.input, w.days, TODAY)) expect(EMOJI.test(p.text + p.detail)).toBe(false);
  });
});
