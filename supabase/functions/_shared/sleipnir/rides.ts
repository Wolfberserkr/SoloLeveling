// Ride detail for the app's analysis screen, built from what the routine copied
// into sleipnir_rides.raw. Pure: the caller passes earlier rides and recent loads.
import { SLEIPNIR } from './config.ts';
import type { RideDetail, RideRaw, Segment } from './types.ts';

const num = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null);
/** Whole numbers for the fields the app reads as integers (Garmin and Strava can send fractions). */
const int = (v: unknown): number | null => { const n = num(v); return n === null ? null : Math.round(n); };
const r1 = (n: number) => Math.round(n * 10) / 10;

/** At most `max` values spread evenly over the series, keeping the first and last. */
export function downsample(values: number[], max: number): number[] {
  if (values.length <= max) return [...values];
  if (max < 2) return values.slice(0, max);
  return Array.from({ length: max }, (_, i) => values[Math.round((i * (values.length - 1)) / (max - 1))]);
}

/**
 * `earlier` holds rides with their segments; only those that started before this
 * ride count for a segment's delta. `recentLoads` are the ride loads of the 28
 * days before it, for the note.
 */
export function rideDetail(
  raw: RideRaw,
  earlier: { startedAt: string; segments: Segment[] }[],
  recentLoads: number[],
): RideDetail {
  const startedAt = typeof raw.startedAt === 'string' ? raw.startedAt : null;
  // Compare instants, not strings: the same moment can be written as Z, with an offset, or with milliseconds.
  // A ride without a start time can't be placed, so it gets no deltas.
  const at = startedAt === null ? NaN : Date.parse(startedAt);
  const before = Number.isNaN(at) ? [] : earlier.filter((e) => Date.parse(e.startedAt) < at);
  const best = new Map<string, number>();
  for (const e of before) {
    for (const s of e.segments) {
      const prev = best.get(s.id);
      const t = Math.round(s.elapsedS);
      if (prev === undefined || t < prev) best.set(s.id, t);
    }
  }

  const segments: Segment[] = (Array.isArray(raw.efforts) ? raw.efforts : [])
    .filter((e) => e && typeof e.segmentId === 'string' && num(e.elapsedS) !== null)
    .map((e) => {
      const prev = best.get(e.segmentId);
      return {
        id: e.segmentId,
        name: typeof e.name === 'string' ? e.name : 'Segment',
        distanceM: num(e.distanceM) ?? 0,
        elapsedS: Math.round(e.elapsedS),
        prRank: int(e.prRank),
        komRank: int(e.komRank),
        deltaS: prev === undefined ? null : Math.round(e.elapsedS) - prev,
      };
    });

  let bestSegmentIdx: number | null = null;
  segments.forEach((s, i) => {
    if (s.prRank !== 1 || s.deltaS === null) return;
    if (bestSegmentIdx === null || s.deltaS < segments[bestSegmentIdx].deltaS!) bestSegmentIdx = i;
  });

  const zoneS = Array.isArray(raw.zoneS) && raw.zoneS.length > 0
    ? Array.from({ length: 5 }, (_, i) => Math.max(0, Math.round(num(raw.zoneS![i]) ?? 0)))
    : [];
  const altitude = (Array.isArray(raw.altitude) ? raw.altitude : []).filter((v) => num(v) !== null);

  const detail: RideDetail = {
    title: typeof raw.name === 'string' && raw.name.trim() ? raw.name.trim() : 'Ride',
    startedAt,
    distanceM: num(raw.distanceM),
    movingS: int(raw.movingS),
    elevGainM: num(raw.elevGainM),
    avgHr: int(raw.avgHr),
    maxHr: int(raw.maxHr),
    load: num(raw.load),
    te: num(raw.te),
    zoneS,
    polyline: typeof raw.polyline === 'string' && raw.polyline ? raw.polyline : null,
    elevProfile: downsample(altitude, SLEIPNIR.elevPoints).map(r1),
    segments,
    bestSegmentIdx,
    jarvisNote: '',
    stravaUrl: typeof raw.stravaUrl === 'string' && raw.stravaUrl ? raw.stravaUrl : null,
  };
  const loads = recentLoads.filter((v) => num(v) !== null);
  detail.jarvisNote = rideNote(detail, loads.length ? loads.reduce((a, b) => a + b, 0) / loads.length : null);
  return detail;
}

/** One plain sentence: Z2 share, load against the 28-day average, PR count. No emoji. */
export function rideNote(d: RideDetail, meanLoad28: number | null): string {
  const parts: string[] = [];
  const total = d.zoneS.reduce((a, b) => a + b, 0);
  if (total > 0) parts.push(`${Math.round((d.zoneS[1] / total) * 100)}% in Z2`);
  if (d.load !== null) {
    const load = Math.round(d.load);
    if (meanLoad28 !== null && meanLoad28 > 0) {
      const mean = Math.round(meanLoad28);
      const cmp = d.load > meanLoad28 * 1.1 ? 'above' : d.load < meanLoad28 * 0.9 ? 'below' : 'in line with';
      parts.push(`load ${load} (${cmp} your 28-day average of ${mean})`);
    } else {
      parts.push(`load ${load}`);
    }
  }
  const prs = d.segments.filter((s) => s.prRank === 1).length;
  if (prs > 0) parts.push(`${prs} PR${prs === 1 ? '' : 's'}`);
  if (parts.length === 0) return 'Ride saved. Details arrive when Strava syncs.';
  const text = parts.join(', ') + '.';
  return text[0].toUpperCase() + text.slice(1);
}
