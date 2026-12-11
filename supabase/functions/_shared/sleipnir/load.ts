// Training load per day, with fitness (CTL), fatigue (ATL) and form (CTL − ATL).
// EWMA: x_t = x_{t-1} + (load_t − x_{t-1}) / N, both starting at 0 on `from`.
import { SLEIPNIR } from './config.ts';
import type { FormLabel, LoadDay } from './types.ts';

const r1 = (n: number) => Math.round(n * 10) / 10;

function nextDate(d: string): string {
  const t = new Date(`${d}T00:00:00Z`);
  t.setUTCDate(t.getUTCDate() + 1);
  return t.toISOString().slice(0, 10);
}

/** One entry per date from `from` to `today` inclusive, oldest first. */
export function dailyLoads(
  rides: { date: string; load: number | null }[],
  workouts: { date: string }[],
  from: string,
  today: string,
): LoadDay[] {
  const ride = new Map<string, number>();
  for (const r of rides) {
    if (typeof r.load !== 'number' || !Number.isFinite(r.load)) continue;
    ride.set(r.date, (ride.get(r.date) ?? 0) + r.load);
  }
  const gym = new Map<string, number>();
  for (const w of workouts) gym.set(w.date, (gym.get(w.date) ?? 0) + SLEIPNIR.gymSessionLoad);

  const out: LoadDay[] = [];
  let ctl = 0;
  let atl = 0;
  for (let d = from; d <= today; d = nextDate(d)) {
    const rideLoad = ride.get(d) ?? 0;
    const gymLoad = gym.get(d) ?? 0;
    const load = rideLoad + gymLoad;
    ctl += (load - ctl) / SLEIPNIR.ctlDays;
    atl += (load - atl) / SLEIPNIR.atlDays;
    out.push({ date: d, rideLoad: r1(rideLoad), gymLoad, load: r1(load), ctl: r1(ctl), atl: r1(atl), form: r1(ctl - atl) });
  }
  return out;
}

export function formLabel(form: number): FormLabel {
  if (form > SLEIPNIR.form.fresh) return 'fresh';
  if (form < SLEIPNIR.form.overreaching) return 'overreaching';
  return 'productive';
}

/** "Form −13 (productive)", with a real minus sign. */
export function formLine(day: LoadDay): string {
  const n = Math.round(day.form);
  const shown = n < 0 ? `−${-n}` : `${Math.abs(n)}`;
  return `Form ${shown} (${formLabel(day.form)})`;
}
