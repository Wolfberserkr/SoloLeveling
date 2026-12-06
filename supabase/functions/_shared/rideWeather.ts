// ═════════════════════════════════════════════════════════════════════════
// Ride weather (Huginn Update 6). Pure functions: the best daylight window
// for a ride outside shifts and sleep, scored from the Open-Meteo hourly
// forecast (heat, wind, gusts, UV, rain), plus UV and rain warnings. The life
// tick stores the result in life_ride_weather; the briefing and Huginn read it.
// Plain text only: no emoji in anything this file writes.
// ═════════════════════════════════════════════════════════════════════════
import { hhmm, localParts, windDownAt, type DayPlan, type LifePrefs } from './lifeLogic.ts';

/** The owner rides on the island; one point covers it. */
export const ARUBA = { lat: 12.52, lon: -70.03 };

const MIN = 60_000;
const HOUR = 60 * MIN;
const SLOT = 30 * MIN;

const HOURLY = [
  'temperature_2m', 'apparent_temperature', 'wind_speed_10m', 'wind_gusts_10m', 'wind_direction_10m', 'uv_index', 'precipitation_probability',
] as const;

export function forecastUrl(lat: number, lon: number): string {
  const q = new URLSearchParams({
    latitude: String(lat), longitude: String(lon), hourly: HOURLY.join(','), daily: 'sunrise,sunset',
    timeformat: 'unixtime', timezone: 'GMT', forecast_days: '3', wind_speed_unit: 'kmh',
  });
  return `https://api.open-meteo.com/v1/forecast?${q}`;
}

export type WxHour = { at: Date; tempC: number; feelsC: number; windKmh: number; gustKmh: number; windDeg: number; uv: number; rainPct: number };
export type Forecast = { hours: WxHour[]; days: { sunrise: Date; sunset: Date }[] };

/** Open-Meteo's unixtime response. Throws when it isn't one; an hour with any missing value is skipped. */
export function parseForecast(json: unknown): Forecast {
  const j = json as { hourly?: Record<string, unknown>; daily?: Record<string, unknown> } | null;
  const h = j?.hourly, d = j?.daily;
  if (!h || !Array.isArray(h.time) || !d || !Array.isArray(d.sunrise) || !Array.isArray(d.sunset)) throw new Error('not an Open-Meteo forecast');
  // A missing column would otherwise skip every hour and read as "no gap for a ride"; fail loudly instead.
  for (const k of HOURLY) if (!Array.isArray(h[k])) throw new Error(`Open-Meteo forecast lacks ${k}`);
  const col = (k: string) => h[k] as unknown[];
  const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : null);
  const hours: WxHour[] = [];
  (h.time as unknown[]).forEach((t, i) => {
    const v = [t, ...HOURLY.map((k) => col(k)[i])].map(num);
    if (v.some((x) => x === null)) return;
    const [time, tempC, feelsC, windKmh, gustKmh, windDeg, uv, rainPct] = v as number[];
    hours.push({ at: new Date(time * 1000), tempC, feelsC, windKmh, gustKmh, windDeg, uv, rainPct });
  });
  const days = (d.sunrise as unknown[]).flatMap((s, i) => {
    const rise = num(s), set = num((d.sunset as unknown[])[i]);
    return rise === null || set === null ? [] : [{ sunrise: new Date(rise * 1000), sunset: new Date(set * 1000) }];
  });
  if (!hours.length) throw new Error('Open-Meteo forecast has no complete hour');
  if (!days.length) throw new Error('Open-Meteo forecast has no sunrise/sunset');
  return { hours, days };
}

/** True when the forecast has the sunrise and every daylight hour of local [date], so "no window" is a real answer. */
export function coversDay(f: Forecast, date: string, tz: string): boolean {
  const day = f.days.find((d) => onDate(d.sunrise, date, tz));
  if (!day) return false;
  const have = new Set(f.hours.map((h) => h.at.getTime()));
  for (let t = hourOf(day.sunrise.getTime()); t < day.sunset.getTime(); t += HOUR) if (!have.has(t)) return false;
  return true;
}

export type Busy = { from: Date; to: Date };

/** Times a ride may not touch: each plan's sleep (an hour before wind-down to 30 min after wake), its nap, and its
 *  shift (an hour before to 30 min after, for getting there and back). Sorted by start. */
export function busyTimes(plans: DayPlan[], prefs: LifePrefs): Busy[] {
  const out: Busy[] = [];
  for (const p of plans) {
    out.push({ from: new Date(windDownAt(p, prefs).getTime() - HOUR), to: new Date(p.wakeAt.getTime() + 30 * MIN) });
    if (p.napFrom && p.napTo) out.push({ from: p.napFrom, to: p.napTo });
    if (p.shift) out.push({ from: new Date(p.shift.startsAt.getTime() - HOUR), to: new Date(p.shift.endsAt.getTime() + 30 * MIN) });
  }
  return out.sort((a, b) => a.from.getTime() - b.from.getTime());
}

/** 8-point compass name of a wind direction (where it blows from). */
export function compass(deg: number): string {
  const n = ((deg % 360) + 360) % 360;
  return ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'][Math.round(n / 45) % 8];
}

export type Verdict = 'good' | 'ok' | 'hard';
type Conditions = { feelsMax: number; windKmh: number; gustMax: number; uvMax: number; rainMax: number };

export function verdictOf(c: Conditions): Verdict {
  if (c.feelsMax >= 36 || c.gustMax >= 60 || c.rainMax >= 70) return 'hard';
  if (c.feelsMax >= 33 || c.windKmh >= 35 || c.uvMax >= 8 || c.rainMax >= 40) return 'ok';
  return 'good';
}

/** How unpleasant an hour is for riding in Aruba; 0 is ideal. */
function penalty(h: WxHour): number {
  return 2 * Math.max(0, h.feelsC - 27) + Math.max(0, h.windKmh - 20) + 0.5 * Math.max(0, h.gustKmh - 45)
    + 1.5 * Math.max(0, h.uv - 5) + 0.2 * h.rainPct;
}

export type RideWindow = Conditions & { from: Date; to: Date; windDir: string; verdict: Verdict };

const hourOf = (t: number) => Math.floor(t / HOUR) * HOUR;
const onDate = (d: Date, date: string, tz: string) => localParts(d, tz).date === date;

/** The best ride of [minutes] on local [date]: in daylight, clear of [busy], starting on :00 or :30 no earlier than
 *  [now]. Lowest mean penalty over its half-hour slots wins; the earlier start wins a tie. Null when nothing fits. */
export function bestRide(f: Forecast, date: string, tz: string, busy: Busy[], minutes: number, now: Date): RideWindow | null {
  const day = f.days.find((d) => onDate(d.sunrise, date, tz));
  if (!day || minutes <= 0) return null;
  const byHour = new Map(f.hours.map((h) => [h.at.getTime(), h]));
  const len = minutes * MIN;
  const slots = Math.ceil(minutes / 30);
  let best: { score: number; from: number; hours: WxHour[] } | null = null;
  for (let t = Math.ceil(day.sunrise.getTime() / SLOT) * SLOT; t + len <= day.sunset.getTime(); t += SLOT) {
    if (t < now.getTime() || !onDate(new Date(t), date, tz)) continue;
    if (busy.some((b) => t < b.to.getTime() && t + len > b.from.getTime())) continue;
    const hs: WxHour[] = [];
    for (let s = 0; s < slots; s++) {
      const h = byHour.get(hourOf(t + s * SLOT));
      if (!h) break;
      hs.push(h);
    }
    if (hs.length < slots) continue;
    const score = hs.reduce((a, h) => a + penalty(h), 0) / slots;
    if (!best || score < best.score) best = { score, from: t, hours: hs };
  }
  if (!best) return null;
  const hs = best.hours;
  const rad = (h: WxHour) => (h.windDeg * Math.PI) / 180;
  const dir = (Math.atan2(hs.reduce((a, h) => a + Math.sin(rad(h)), 0), hs.reduce((a, h) => a + Math.cos(rad(h)), 0)) * 180) / Math.PI;
  const c: Conditions = {
    feelsMax: Math.max(...hs.map((h) => h.feelsC)),
    windKmh: hs.reduce((a, h) => a + h.windKmh, 0) / hs.length,
    gustMax: Math.max(...hs.map((h) => h.gustKmh)),
    uvMax: Math.max(...hs.map((h) => h.uv)),
    rainMax: Math.max(...hs.map((h) => h.rainPct)),
  };
  return { ...c, from: new Date(best.from), to: new Date(best.from + len), windDir: compass(dir), verdict: verdictOf(c) };
}

export type Span = { from: Date; to: Date; peak: number };

/** First to last hour of local [date] with UV 8 or more. */
export function uvSpan(f: Forecast, date: string, tz: string): Span | null {
  const hs = f.hours.filter((h) => onDate(h.at, date, tz) && h.uv >= 8);
  if (!hs.length) return null;
  return { from: hs[0].at, to: new Date(hs[hs.length - 1].at.getTime() + HOUR), peak: Math.max(...hs.map((h) => h.uv)) };
}

/** The first run of hours on local [date], not yet over at [now], with rain 50% or more. */
export function rainSpan(f: Forecast, date: string, tz: string, now: Date): Span | null {
  const hs = f.hours.filter((h) => onDate(h.at, date, tz) && h.at.getTime() + HOUR > now.getTime());
  const start = hs.findIndex((h) => h.rainPct >= 50);
  if (start < 0) return null;
  const run = [hs[start]];
  for (let i = start + 1; i < hs.length && hs[i].rainPct >= 50 && hs[i].at.getTime() === run[run.length - 1].at.getTime() + HOUR; i++) run.push(hs[i]);
  return { from: run[0].at, to: new Date(run[run.length - 1].at.getTime() + HOUR), peak: Math.max(...run.map((h) => h.rainPct)) };
}

/** A `life_ride_weather` row (without user_id / updated_at). */
export type RideRowDb = {
  local_date: string; ride_from: string | null; ride_to: string | null; ride_minutes: number; ride_code: string | null;
  verdict: Verdict | null; feels_max: number | null; wind_kmh: number | null; gust_kmh: number | null; wind_dir: string | null;
  uv_max: number | null; rain_pct: number | null; uv_from: string | null; uv_to: string | null; uv_peak: number | null;
  rain_from: string | null; rain_to: string | null; rain_peak: number | null; fetched_at: string;
};

export function rideRow(
  date: string, ride: RideWindow | null, minutes: number, code: string | null, uv: Span | null, rain: Span | null, fetchedAt: Date,
): RideRowDb {
  const r = (n: number | undefined) => (n === undefined ? null : Math.round(n));
  return {
    local_date: date, ride_from: ride?.from.toISOString() ?? null, ride_to: ride?.to.toISOString() ?? null, ride_minutes: minutes, ride_code: code,
    verdict: ride?.verdict ?? null, feels_max: r(ride?.feelsMax), wind_kmh: r(ride?.windKmh), gust_kmh: r(ride?.gustMax), wind_dir: ride?.windDir ?? null,
    uv_max: r(ride?.uvMax), rain_pct: r(ride?.rainMax),
    uv_from: uv?.from.toISOString() ?? null, uv_to: uv?.to.toISOString() ?? null, uv_peak: r(uv?.peak),
    rain_from: rain?.from.toISOString() ?? null, rain_to: rain?.to.toISOString() ?? null, rain_peak: r(rain?.peak),
    fetched_at: fetchedAt.toISOString(),
  };
}

/** Today's row on a refresh: once its window has started, the window (and how it felt) stays, so the card and the
 *  briefing don't jump to a later window mid-ride; the warnings and fetched_at are refreshed. */
export function mergeTodayRide(existing: RideRowDb | null, fresh: RideRowDb, now: Date): RideRowDb {
  if (!existing?.ride_from || new Date(existing.ride_from).getTime() > now.getTime()) return fresh;
  const { ride_from, ride_to, ride_minutes, ride_code, verdict, feels_max, wind_kmh, gust_kmh, wind_dir, uv_max, rain_pct } = existing;
  return { ...fresh, ride_from, ride_to, ride_minutes, ride_code, verdict, feels_max, wind_kmh, gust_kmh, wind_dir, uv_max, rain_pct };
}

/** The briefing lines for one day's row: when to ride and how it feels, then the UV and rain warnings. */
export function rideLines(row: RideRowDb, tz: string): string[] {
  const t = (s: string) => hhmm(new Date(s), tz);
  const lines: string[] = [];
  if (row.ride_from && row.ride_to) {
    const wind = Number(row.wind_kmh ?? 0);
    lines.push(`Ride ${t(row.ride_from)}–${t(row.ride_to)}: ${row.verdict ?? 'ok'}. Feels ${row.feels_max}°, wind ${wind} km/h from ${row.wind_dir}`
      + (wind >= 20 ? ', start into it.' : '.'));
  } else {
    lines.push('No daylight gap for a ride.');
  }
  if (row.uv_from && row.uv_to) lines.push(`UV 8+ ${t(row.uv_from)}–${t(row.uv_to)} (peak ${row.uv_peak})`);
  if (row.rain_from && row.rain_to) lines.push(`Rain likely ${t(row.rain_from)}–${t(row.rain_to)} (${row.rain_peak}%)`);
  return lines;
}

/** Fetch at minute 7 of each hour; while today's row is missing, every 5 minutes (so a failing fetch can't run every
 *  minute). */
export function rideRefreshDue(minute: number, hasToday: boolean): boolean {
  return minute === 7 || (!hasToday && minute % 5 === 0);
}

/** Ride length when Project Viking has no ride that day. */
export const DEFAULT_RIDE_MINUTES = 60;

/** The ride Project Viking plans for [date] (its plan/current doc), when it has one with a length. */
export function rideFromPlan(planCurrent: unknown, date: string): { minutes: number; code: string } | null {
  const days = (planCurrent as { days?: unknown } | null)?.days;
  if (!Array.isArray(days)) return null;
  const d = days.find((x) => (x as { date?: unknown })?.date === date) as { kind?: unknown; ride?: { code?: unknown; minutes?: unknown } } | undefined;
  const m = Number(d?.ride?.minutes);
  if (d?.kind !== 'ride' || !Number.isFinite(m) || m <= 0) return null;
  return { minutes: m, code: String(d.ride?.code ?? '') };
}
