import { describe, expect, it } from 'vitest';
import { zonedTime, type DayPlan, DEFAULT_PREFS } from '../supabase/functions/_shared/lifeLogic';
import {
  bestRide, busyTimes, compass, forecastUrl, parseForecast, rainSpan, coversDay, mergeTodayRide, rideFromPlan, rideLines, rideRefreshDue, rideRow, uvSpan, verdictOf,
  type Busy, type Forecast, type RideRowDb,
} from '../supabase/functions/_shared/rideWeather';

const TZ = 'America/Aruba'; // UTC-4, no DST
const at = (date: string, time: string) => zonedTime(date, time, TZ);
const hm = (d: Date) => new Intl.DateTimeFormat('en-GB', { timeZone: TZ, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(d);

// A December day in Aruba, by local hour: cool and calm at dawn, hot with high UV at midday, rain mid-afternoon on the 7th.
const FEELS = [26, 26, 26, 26, 26, 26, 26, 27, 29, 31, 33, 33, 34, 33, 33, 32, 30, 29, 28, 27, 27, 27, 27, 27];
const WIND = [18, 18, 18, 18, 18, 18, 18, 20, 22, 26, 26, 26, 26, 26, 26, 26, 26, 24, 24, 24, 24, 24, 24, 24];
const UV = [0, 0, 0, 0, 0, 0, 0, 1, 3, 6, 8, 10, 11, 10, 9, 6, 3, 1, 0, 0, 0, 0, 0, 0];
const DATES = ['2026-12-07', '2026-12-08', '2026-12-09'];

function fixture(edit?: (i: number, date: string, hour: number, h: Record<string, number | null>) => void) {
  const hourly: Record<string, (number | null)[]> = {
    time: [], temperature_2m: [], apparent_temperature: [], wind_speed_10m: [], wind_gusts_10m: [],
    wind_direction_10m: [], uv_index: [], precipitation_probability: [],
  };
  let i = 0;
  for (const date of DATES) {
    for (let hour = 0; hour < 24; hour++, i++) {
      const rain = date === '2026-12-07' ? (hour === 14 ? 30 : hour === 15 ? 60 : hour === 16 ? 70 : 0) : 0;
      const h: Record<string, number | null> = {
        time: at(date, `${String(hour).padStart(2, '0')}:00`).getTime() / 1000,
        temperature_2m: FEELS[hour] - 2, apparent_temperature: FEELS[hour], wind_speed_10m: WIND[hour], wind_gusts_10m: WIND[hour] + 12,
        wind_direction_10m: 80, uv_index: UV[hour], precipitation_probability: rain,
      };
      edit?.(i, date, hour, h);
      for (const k of Object.keys(hourly)) hourly[k].push(h[k]);
    }
  }
  return {
    latitude: 12.52, longitude: -70.03, utc_offset_seconds: 0,
    hourly,
    daily: {
      time: DATES.map((d) => at(d, '00:00').getTime() / 1000),
      sunrise: DATES.map((d) => at(d, '06:53').getTime() / 1000),
      sunset: DATES.map((d) => at(d, '18:20').getTime() / 1000),
    },
  };
}
const F: Forecast = parseForecast(fixture());
const DAWN = at('2026-12-07', '05:00');

describe('ride weather: forecast', () => {
  it('builds the Open-Meteo URL with unixtime and km/h', () => {
    const u = new URL(forecastUrl(12.52, -70.03));
    expect(u.host).toBe('api.open-meteo.com');
    expect(u.searchParams.get('timeformat')).toBe('unixtime');
    expect(u.searchParams.get('wind_speed_unit')).toBe('kmh');
    expect(u.searchParams.get('forecast_days')).toBe('3');
    expect(u.searchParams.get('hourly')).toContain('precipitation_probability');
  });

  it('parses unixtime hours and skips an hour with a missing value', () => {
    expect(F.hours).toHaveLength(72);
    expect(F.hours[7]).toMatchObject({ feelsC: 27, windKmh: 20, gustKmh: 32, windDeg: 80, uv: 1, rainPct: 0 });
    expect(F.hours[7].at.toISOString()).toBe('2026-12-07T11:00:00.000Z');
    expect(F.days[0].sunrise.toISOString()).toBe('2026-12-07T10:53:00.000Z');
    const gap = parseForecast(fixture((i, _d, _h, h) => { if (i === 8) h.uv_index = null; }));
    expect(gap.hours).toHaveLength(71);
  });

  it('throws on a body that is not a forecast', () => {
    expect(() => parseForecast({ error: true, reason: 'bad' })).toThrow();
    expect(() => parseForecast(null)).toThrow();
  });

  it('names the wind on an 8-point compass', () => {
    expect(compass(80)).toBe('E');
    expect(compass(350)).toBe('N');
    expect(compass(225)).toBe('SW');
    expect(compass(-10)).toBe('N');
  });
});

describe('ride weather: best window', () => {
  it('on a free day picks the cool, calm start right after sunrise', () => {
    const w = bestRide(F, '2026-12-07', TZ, [], 60, DAWN)!;
    expect([hm(w.from), hm(w.to)]).toEqual(['07:00', '08:00']);
    expect(w).toMatchObject({ feelsMax: 27, windKmh: 20, gustMax: 32, windDir: 'E', uvMax: 1, rainMax: 0, verdict: 'good' });
  });

  it('never starts before sunrise or ends after sunset', () => {
    const w = bestRide(F, '2026-12-08', TZ, [{ from: at('2026-12-08', '06:00'), to: at('2026-12-08', '15:00') }], 90, DAWN)!;
    expect(w.from.getTime()).toBeGreaterThanOrEqual(at('2026-12-08', '06:53').getTime());
    expect(w.to.getTime()).toBeLessThanOrEqual(at('2026-12-08', '18:20').getTime());
    expect([hm(w.from), hm(w.to)]).toEqual(['16:30', '18:00']);
  });

  it('on a night-shift day keeps clear of the sleep, the nap and the shift', () => {
    // Monday 7 Dec: sleep until 11:30 (busy to 12:00), nap 16:30-18:00, night shift 21:00 (busy from 20:00).
    const busy: Busy[] = [
      { from: at('2026-12-07', '02:45'), to: at('2026-12-07', '12:00') },
      { from: at('2026-12-07', '16:30'), to: at('2026-12-07', '18:00') },
      { from: at('2026-12-07', '20:00'), to: at('2026-12-08', '05:30') },
    ];
    const w = bestRide(F, '2026-12-07', TZ, busy, 60, DAWN)!;
    expect([hm(w.from), hm(w.to)]).toEqual(['13:00', '14:00']);
    expect(w.verdict).toBe('ok');
  });

  it('gives null when shifts and sleep cover all daylight', () => {
    expect(bestRide(F, '2026-12-07', TZ, [{ from: at('2026-12-07', '05:00'), to: at('2026-12-07', '20:00') }], 60, DAWN)).toBeNull();
  });

  it('never picks a start in the past', () => {
    const w = bestRide(F, '2026-12-07', TZ, [], 60, at('2026-12-07', '07:10'))!;
    expect(hm(w.from)).toBe('07:30');
    expect(bestRide(F, '2026-12-07', TZ, [], 60, at('2026-12-07', '18:00'))).toBeNull();
  });

  it('stays on the requested local date', () => {
    const w = bestRide(F, '2026-12-08', TZ, [], 60, DAWN)!;
    expect(w.from.toISOString()).toBe('2026-12-08T11:00:00.000Z');
  });

  it('skips a window that would need a missing hour', () => {
    const gap = parseForecast(fixture((_i, d, hour, h) => { if (d === '2026-12-07' && hour === 7) h.apparent_temperature = null; }));
    expect(hm(bestRide(gap, '2026-12-07', TZ, [], 60, DAWN)!.from)).toBe('08:00');
  });

  it('grades the window: good, ok, hard', () => {
    expect(verdictOf({ feelsMax: 32, windKmh: 34, gustMax: 59, uvMax: 7, rainMax: 39 })).toBe('good');
    expect(verdictOf({ feelsMax: 33, windKmh: 10, gustMax: 10, uvMax: 0, rainMax: 0 })).toBe('ok');
    expect(verdictOf({ feelsMax: 20, windKmh: 35, gustMax: 10, uvMax: 0, rainMax: 0 })).toBe('ok');
    expect(verdictOf({ feelsMax: 20, windKmh: 10, gustMax: 10, uvMax: 8, rainMax: 0 })).toBe('ok');
    expect(verdictOf({ feelsMax: 20, windKmh: 10, gustMax: 10, uvMax: 0, rainMax: 40 })).toBe('ok');
    expect(verdictOf({ feelsMax: 36, windKmh: 10, gustMax: 10, uvMax: 0, rainMax: 0 })).toBe('hard');
    expect(verdictOf({ feelsMax: 20, windKmh: 10, gustMax: 60, uvMax: 0, rainMax: 0 })).toBe('hard');
    expect(verdictOf({ feelsMax: 20, windKmh: 10, gustMax: 10, uvMax: 0, rainMax: 70 })).toBe('hard');
  });
});

describe('ride weather: warnings', () => {
  it('UV 8+ runs from the first to the end of the last such hour, with the peak', () => {
    const s = uvSpan(F, '2026-12-07', TZ)!;
    expect([hm(s.from), hm(s.to), s.peak]).toEqual(['10:00', '15:00', 11]);
    const low = parseForecast(fixture((_i, _d, _h, h) => { h.uv_index = Math.min(Number(h.uv_index), 7); }));
    expect(uvSpan(low, '2026-12-07', TZ)).toBeNull();
  });

  it('rain likely is the first run of 50%+ hours from now on', () => {
    const s = rainSpan(F, '2026-12-07', TZ, DAWN)!;
    expect([hm(s.from), hm(s.to), s.peak]).toEqual(['15:00', '17:00', 70]);
    expect(hm(rainSpan(F, '2026-12-07', TZ, at('2026-12-07', '15:30'))!.from)).toBe('15:00'); // the hour under way counts
    expect(rainSpan(F, '2026-12-07', TZ, at('2026-12-07', '17:00'))).toBeNull();
    expect(rainSpan(F, '2026-12-08', TZ, DAWN)).toBeNull();
  });
});

describe('ride weather: rows and lines', () => {
  const row = (over: Partial<RideRowDb> = {}): RideRowDb => ({
    local_date: '2026-12-07', ride_from: '2026-12-07T11:00:00.000Z', ride_to: '2026-12-07T12:30:00.000Z', ride_minutes: 90, ride_code: 'E1',
    verdict: 'good', feels_max: 29, wind_kmh: 24, gust_kmh: 36, wind_dir: 'E', uv_max: 3, rain_pct: 0,
    uv_from: '2026-12-07T14:00:00.000Z', uv_to: '2026-12-07T19:00:00.000Z', uv_peak: 11,
    rain_from: '2026-12-07T19:00:00.000Z', rain_to: '2026-12-07T21:00:00.000Z', rain_peak: 70, fetched_at: '2026-12-07T13:07:00.000Z',
    ...over,
  });

  it('maps a window and warnings to a table row', () => {
    const w = bestRide(F, '2026-12-07', TZ, [], 60, DAWN);
    const r = rideRow('2026-12-07', w, 60, null, uvSpan(F, '2026-12-07', TZ), rainSpan(F, '2026-12-07', TZ, DAWN), new Date('2026-12-07T09:07:00Z'));
    expect(r).toEqual({
      local_date: '2026-12-07', ride_from: '2026-12-07T11:00:00.000Z', ride_to: '2026-12-07T12:00:00.000Z', ride_minutes: 60, ride_code: null,
      verdict: 'good', feels_max: 27, wind_kmh: 20, gust_kmh: 32, wind_dir: 'E', uv_max: 1, rain_pct: 0,
      uv_from: '2026-12-07T14:00:00.000Z', uv_to: '2026-12-07T19:00:00.000Z', uv_peak: 11,
      rain_from: '2026-12-07T19:00:00.000Z', rain_to: '2026-12-07T21:00:00.000Z', rain_peak: 70, fetched_at: '2026-12-07T09:07:00.000Z',
    });
    expect(rideRow('2026-12-07', null, 60, null, null, null, new Date(0))).toMatchObject({ ride_from: null, verdict: null, feels_max: null, uv_from: null, rain_peak: null });
  });

  it('says when to ride, what it feels like, and warns', () => {
    expect(rideLines(row(), TZ)).toEqual([
      'Ride 07:00–08:30: good. Feels 29°, wind 24 km/h from E, start into it.',
      'UV 8+ 10:00–15:00 (peak 11)',
      'Rain likely 15:00–17:00 (70%)',
    ]);
    expect(rideLines(row({ wind_kmh: 18, uv_from: null, rain_from: null }), TZ)).toEqual(['Ride 07:00–08:30: good. Feels 29°, wind 18 km/h from E.']);
    expect(rideLines(row({ ride_from: null, ride_to: null, verdict: null }), TZ)[0]).toBe('No daylight gap for a ride.');
  });

  it('adds no emoji', () => {
    const all = [...rideLines(row(), TZ), ...rideLines(row({ ride_from: null, ride_to: null }), TZ)].join('\n');
    expect(/[\u{1F000}-\u{1FFFF}\u{2600}-\u{27BF}\u{FE0F}]/u.test(all)).toBe(false);
  });
});

describe('ride weather: busy times and refresh', () => {
  it('blocks shifts with travel time, the sleep from an hour before wind-down, and the nap', () => {
    const plan = {
      date: '2026-12-07', kind: 'night', shift: { startsAt: at('2026-12-07', '21:00'), endsAt: at('2026-12-08', '05:00') },
      wakeAt: at('2026-12-07', '11:30'), bedAt: at('2026-12-07', '04:30'), napFrom: at('2026-12-07', '16:30'), napTo: at('2026-12-07', '18:00'),
    } as unknown as DayPlan;
    const b = busyTimes([plan], DEFAULT_PREFS).map((x) => [x.from.toISOString(), x.to.toISOString()]);
    expect(b).toEqual([
      [at('2026-12-07', '02:45').toISOString(), at('2026-12-07', '12:00').toISOString()],
      [at('2026-12-07', '16:30').toISOString(), at('2026-12-07', '18:00').toISOString()],
      [at('2026-12-07', '20:00').toISOString(), at('2026-12-08', '05:30').toISOString()],
    ]);
  });

  it('refreshes at minute 7, or every 5 minutes while today is missing', () => {
    expect(rideRefreshDue(7, true)).toBe(true);
    expect(rideRefreshDue(8, true)).toBe(false);
    expect(rideRefreshDue(30, false)).toBe(true);
    expect(rideRefreshDue(31, false)).toBe(false);
  });

  it('takes the ride length and code from the Viking plan, else nothing', () => {
    const plan = { days: [
      { date: '2026-12-07', kind: 'gym', session: 'UA' },
      { date: '2026-12-08', kind: 'ride', ride: { code: 'E1', minutes: 75 } },
      { date: '2026-12-09', kind: 'ride', ride: { code: 'H1' } },
    ] };
    expect(rideFromPlan(plan, '2026-12-08')).toEqual({ minutes: 75, code: 'E1' });
    expect(rideFromPlan(plan, '2026-12-07')).toBeNull();
    expect(rideFromPlan(plan, '2026-12-09')).toBeNull();
    expect(rideFromPlan(null, '2026-12-08')).toBeNull();
    expect(rideFromPlan({ days: 'x' }, '2026-12-08')).toBeNull();
  });
});

describe('ride weather: review fixes', () => {
  it('throws when a requested column is missing or empty, or there are no days, instead of reporting no gap', () => {
    const noRain = fixture() as { hourly: Record<string, unknown>; daily: Record<string, unknown> };
    delete noRain.hourly.precipitation_probability;
    expect(() => parseForecast(noRain)).toThrow(/precipitation_probability/);
    expect(() => parseForecast(fixture((_i, _d, _h, h) => { h.uv_index = null; }))).toThrow();
    const noDays = fixture() as { daily: Record<string, unknown[]> };
    noDays.daily.sunrise = []; noDays.daily.sunset = [];
    expect(() => parseForecast(noDays)).toThrow();
  });

  it('knows whether the forecast covers a local date', () => {
    expect(coversDay(F, '2026-12-07', TZ)).toBe(true);
    expect(coversDay(F, '2026-12-09', TZ)).toBe(true);
    expect(coversDay(F, '2026-12-10', TZ)).toBe(false);
  });

  it("keeps today's window once it has started, refreshing only the warnings", () => {
    const old = rideRow('2026-12-07', bestRide(F, '2026-12-07', TZ, [], 60, DAWN), 60, 'E1', uvSpan(F, '2026-12-07', TZ), null, at('2026-12-07', '06:07'));
    const now = at('2026-12-07', '07:07');
    const fresh = rideRow('2026-12-07', bestRide(F, '2026-12-07', TZ, [], 60, now), 60, 'E1', null, rainSpan(F, '2026-12-07', TZ, now), now);
    const kept = mergeTodayRide(old, fresh, now);
    expect([kept.ride_from, kept.ride_to, kept.verdict, kept.feels_max]).toEqual([old.ride_from, old.ride_to, old.verdict, old.feels_max]);
    expect([kept.uv_from, kept.rain_from, kept.fetched_at]).toEqual([null, fresh.rain_from, fresh.fetched_at]);
    // Not started yet, no old window, or no old row: the fresh row as is.
    expect(mergeTodayRide(old, fresh, at('2026-12-07', '06:59'))).toEqual(fresh);
    expect(mergeTodayRide({ ...old, ride_from: null, ride_to: null }, fresh, now)).toEqual(fresh);
    expect(mergeTodayRide(null, fresh, now)).toEqual(fresh);
  });
});
