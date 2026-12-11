import { describe, expect, it } from 'vitest';
import { downsample, rideDetail, rideNote } from '../supabase/functions/_shared/sleipnir/rides.ts';
import type { RideRaw, Segment } from '../supabase/functions/_shared/sleipnir/types.ts';

const EMOJI = /\p{Extended_Pictographic}/u;

const full: RideRaw = {
  name: 'Arikok loop',
  startedAt: '2026-12-08T10:42:00Z',
  distanceM: 34200,
  movingS: 5520,
  elevGainM: 486,
  avgHr: 139,
  maxHr: 171,
  load: 112,
  te: 3.4,
  zoneS: [300, 3420, 1300, 480, 20],
  stravaId: '123',
  stravaUrl: 'https://www.strava.com/activities/123',
  polyline: '_p~iF~ps|U_ulLnnqC_mqNvxq`@',
  altitude: Array.from({ length: 500 }, (_, i) => 20 + i * 0.3),
  efforts: [
    { segmentId: 's1', name: 'Alto Vista climb', distanceM: 1200, elapsedS: 285, prRank: 1, komRank: null },
    { segmentId: 's2', name: 'Pica Piedra', distanceM: 800, elapsedS: 190, prRank: 1, komRank: null },
    { segmentId: 's3', name: 'New one', distanceM: 500, elapsedS: 100, prRank: null, komRank: null },
  ],
};

const seg = (id: string, elapsedS: number): Segment => ({ id, name: id, distanceM: 1, elapsedS, prRank: null, komRank: null, deltaS: null });
const earlier = [
  { startedAt: '2026-11-20T10:00:00Z', segments: [seg('s1', 300), seg('s2', 200)] },
  { startedAt: '2026-12-01T10:00:00Z', segments: [seg('s1', 310), seg('s2', 195)] },
];

describe('downsample', () => {
  it('keeps the ends and caps the length', () => {
    const v = Array.from({ length: 500 }, (_, i) => i);
    const d = downsample(v, 100);
    expect(d).toHaveLength(100);
    expect(d[0]).toBe(0);
    expect(d[99]).toBe(499);
  });

  it('returns a short series unchanged', () => {
    const v = Array.from({ length: 80 }, (_, i) => i);
    expect(downsample(v, 100)).toEqual(v);
  });
});

describe('rideDetail', () => {
  it('copies the numbers and caps the profile', () => {
    const d = rideDetail(full, earlier, [90, 90]);
    expect(d.title).toBe('Arikok loop');
    expect(d.distanceM).toBe(34200);
    expect(d.movingS).toBe(5520);
    expect(d.avgHr).toBe(139);
    expect(d.zoneS).toHaveLength(5);
    expect(d.elevProfile.length).toBeLessThanOrEqual(100);
    expect(d.elevProfile[0]).toBe(20);
    expect(d.polyline).toBe(full.polyline);
    expect(d.stravaUrl).toBe(full.stravaUrl);
  });

  it('builds from Garmin-only raw without throwing', () => {
    const d = rideDetail({ name: 'Ride', startedAt: '2026-12-08T10:42:00Z', distanceM: 20000, load: 80, zoneS: [0, 3000, 0, 0, 0] }, earlier, []);
    expect(d.polyline).toBeNull();
    expect(d.elevProfile).toEqual([]);
    expect(d.segments).toEqual([]);
    expect(d.bestSegmentIdx).toBeNull();
    expect(d.stravaUrl).toBeNull();
  });

  it('titles a nameless ride "Ride" and leaves missing numbers null', () => {
    const d = rideDetail({}, [], []);
    expect(d.title).toBe('Ride');
    expect(d.distanceM).toBeNull();
    expect(d.zoneS).toEqual([]);
  });

  it('gives a first effort on a segment a null delta, never 0', () => {
    const d = rideDetail(full, earlier, []);
    expect(d.segments.find((s) => s.id === 's3')!.deltaS).toBeNull();
  });

  it('compares with the best earlier effort', () => {
    const d = rideDetail(full, earlier, []);
    expect(d.segments.find((s) => s.id === 's1')!.deltaS).toBe(-15); // 285 vs best 300
    expect(d.segments.find((s) => s.id === 's2')!.deltaS).toBe(-5); // 190 vs best 195
  });

  it('ignores efforts from rides that started later, including later the same day', () => {
    const later = [...earlier, { startedAt: '2026-12-08T15:00:00Z', segments: [seg('s1', 200)] }];
    expect(rideDetail(full, later, []).segments.find((s) => s.id === 's1')!.deltaS).toBe(-15);
  });

  it('picks the PR with the biggest improvement as the best segment', () => {
    const d = rideDetail(full, earlier, []);
    expect(d.bestSegmentIdx).toBe(0);
  });
});

describe('rideNote', () => {
  it('reads the zone split, load against the average and the PR count', () => {
    const d = rideDetail(full, earlier, [90, 90, 90]);
    expect(d.jarvisNote).toBe('62% in Z2, load 112 (above your 28-day average of 90), 2 PRs.');
    expect(d.jarvisNote).not.toMatch(EMOJI);
  });

  it('says "in line with" near the average and drops missing parts', () => {
    const d = rideDetail({ load: 92 }, [], []);
    expect(rideNote(d, 90)).toBe('Load 92 (in line with your 28-day average of 90).');
    expect(rideNote(rideDetail({}, [], []), null)).toBe('Ride saved. Details arrive when Strava syncs.');
  });

  it('orders rides by instant, whatever ISO form the start time is written in', () => {
    const raw = { startedAt: '2026-12-08T10:00:00Z', efforts: [{ segmentId: 's1', name: 'Climb', distanceM: 900, elapsedS: 280, prRank: 1, komRank: null }] };
    // 08:00-04:00 is 12:00Z, after this ride: it must not count as an earlier effort.
    const later = [{ startedAt: '2026-12-08T08:00:00-04:00', segments: [{ id: 's1', name: 'Climb', distanceM: 900, elapsedS: 250, prRank: 1, komRank: null, deltaS: null }] }];
    expect(rideDetail(raw, later, []).segments[0].deltaS).toBeNull();
    // 09:59:59.500Z is earlier, though as text it sorts after 10:00:00Z.
    const earlier = [{ startedAt: '2026-12-08T09:59:59.500Z', segments: [{ id: 's1', name: 'Climb', distanceM: 900, elapsedS: 300, prRank: 1, komRank: null, deltaS: null }] }];
    expect(rideDetail({ ...raw, startedAt: '2026-12-08T10:00:00Z' }, earlier, []).segments[0].deltaS).toBe(-20);
  });

  it('gives no deltas to a ride without a start time', () => {
    const raw = { efforts: [{ segmentId: 's1', name: 'Climb', distanceM: 900, elapsedS: 280, prRank: 1, komRank: null }] };
    const other = [{ startedAt: '2026-12-01T10:00:00Z', segments: [{ id: 's1', name: 'Climb', distanceM: 900, elapsedS: 300, prRank: 1, komRank: null, deltaS: null }] }];
    expect(rideDetail(raw, other, []).segments[0].deltaS).toBeNull();
  });

  it('rounds the whole-number fields the app reads as integers', () => {
    const d = rideDetail({ movingS: 5520.4, avgHr: 139.6, maxHr: 171.2, startedAt: '2026-12-08T10:00:00Z',
      efforts: [{ segmentId: 's1', name: 'Climb', distanceM: 900.5, elapsedS: 285.7, prRank: 1, komRank: null }] },
      [{ startedAt: '2026-12-01T10:00:00Z', segments: [{ id: 's1', name: 'Climb', distanceM: 900, elapsedS: 300.2, prRank: 1, komRank: null, deltaS: null }] }], []);
    expect([d.movingS, d.avgHr, d.maxHr]).toEqual([5520, 140, 171]);
    expect(d.segments[0]).toMatchObject({ elapsedS: 286, deltaS: -14, distanceM: 900.5 });
  });
});
