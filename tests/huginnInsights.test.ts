import { describe, expect, it } from 'vitest';
import { addDays } from '../supabase/functions/_shared/lifeLogic.ts';
import { heatAcclimation, illnessCheck, illnessText } from '../supabase/functions/_shared/huginn/insights.ts';
import type { HealthDay } from '../supabase/functions/_shared/huginn/types.ts';
import type { RideDoc } from '../supabase/functions/_shared/viking/logic.ts';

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

  it('says one hot ride in the singular, and writes no emoji', () => {
    const h = heatAcclimation([ride(1, 60, 33)], TODAY);
    expect(h.text).toBe('Heat acclimation 10% (low), 1 hot ride in 2 weeks');
    expect(EMOJI.test(h.text + (h.advice ?? ''))).toBe(false);
  });
});
