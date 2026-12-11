import { describe, expect, it } from 'vitest';
import { sleipnirCompute } from '../supabase/functions/_shared/sleipnir/store.ts';
import { inputFromRows } from '../supabase/functions/_shared/huginn/store.ts';
import { replay } from '../supabase/functions/_shared/huginn/replay.ts';
import { buildRideWorkout } from '../supabase/functions/_shared/viking/garmin.ts';
import { prescribe } from '../supabase/functions/_shared/viking/bikeLogic.ts';

type Row = Record<string, unknown>;
type Write = { table: string; op: 'upsert' | 'update' | 'insert'; rows: unknown; filters?: [string, string, unknown][]; onConflict?: string };

/** A PostgREST-shaped stub over in-memory tables. Reads filter and page; writes are recorded, not applied. */
function stubDb(tables: Record<string, Row[]>) {
  const writes: Write[] = [];
  const from = (table: string) => {
    const filters: [string, string, unknown][] = [];
    let range: [number, number] | null = null;
    let single = false;
    let write: Write | null = null;
    const run = () => {
      if (write) {
        if (write.op === 'update') write.filters = [...filters];
        writes.push(write);
        return { data: null, error: null };
      }
      let rows = (tables[table] ?? []).filter((r) => filters.every(([op, k, v]) =>
        op === 'eq' ? r[k] === v : op === 'in' ? (v as unknown[]).includes(r[k]) : op === 'gte' ? String(r[k]) >= String(v) : op === 'lte' ? String(r[k]) <= String(v) : true));
      if (range) rows = rows.slice(range[0], range[1] + 1);
      return { data: single ? rows[0] ?? null : rows, error: null };
    };
    const b: Record<string, unknown> = {
      select: () => b,
      eq: (k: string, v: unknown) => (filters.push(['eq', k, v]), b),
      in: (k: string, v: unknown[]) => (filters.push(['in', k, v]), b),
      gte: (k: string, v: unknown) => (filters.push(['gte', k, v]), b),
      lte: (k: string, v: unknown) => (filters.push(['lte', k, v]), b),
      order: () => b,
      range: (a: number, z: number) => ((range = [a, z]), b),
      maybeSingle: () => ((single = true), b),
      upsert: (rows: unknown, o?: { onConflict?: string }) => ((write = { table, op: 'upsert', rows, onConflict: o?.onConflict }), b),
      update: (rows: unknown) => ((write = { table, op: 'update', rows }), b),
      then: (ok: (v: unknown) => unknown, bad?: (e: unknown) => unknown) => Promise.resolve(run()).then(ok, bad),
    };
    return b;
  };
  return { db: { from }, writes };
}

const UID = 'u1';
const owner = { userId: UID, timezone: 'America/Aruba', prefs: {} };
const now = new Date('2026-12-10T15:00:00Z'); // Thursday 10 Dec, 11:00 in Aruba
const h1 = buildRideWorkout(prescribe('H1', 1, '1', false), 1, '1', 'Viking H1', 'Hill repeats');

const planCurrent = {
  builtAt: '2026-12-10T05:00:00Z', date: '2026-12-10', week: 1, phase: '1', deload: false, cycleDay: 3, hash: 'x', suggestions: [],
  days: [
    { date: '2026-12-10', cycleDay: 3, kind: 'ride', ride: { code: 'H1', minutes: 51 }, garmin: { name: 'Viking H1', sport: 'cycling', dto: h1, hash: 'hr' } },
    { date: '2026-12-11', cycleDay: 4, kind: 'gym', session: 'UB', targets: {} },
    { date: '2026-12-12', cycleDay: 8, kind: 'rest' },
  ],
};

function fixture(withPlan = true): Record<string, Row[]> {
  return {
    sleipnir_rides: [
      { user_id: UID, ride_id: '2026-12-01_g1', local_date: '2026-12-01', detail: null,
        raw: { name: 'Bike lane', startedAt: '2026-12-01T10:00:00Z', load: 80, zoneS: [0, 3600, 0, 0, 0], efforts: [{ segmentId: 's1', name: 'Climb', distanceM: 900, elapsedS: 300, prRank: 1, komRank: null }] } },
      { user_id: UID, ride_id: '2026-12-08_g2', local_date: '2026-12-08', detail: null,
        raw: { name: 'Arikok', startedAt: '2026-12-08T10:00:00Z', load: 120, zoneS: [0, 1800, 1800, 0, 0], efforts: [{ segmentId: 's1', name: 'Climb', distanceM: 900, elapsedS: 280, prRank: 1, komRank: null }] } },
      { user_id: UID, ride_id: '2026-12-09_g3', local_date: '2026-12-09', detail: null, raw: {} },
    ],
    viking_docs: [
      { user_id: UID, coll: 'rides', doc_id: '2026-12-01_g1', data: { date: '2026-12-01', minutes: 60, load: 80 } },
      { user_id: UID, coll: 'rides', doc_id: '2026-12-08_g2', data: { date: '2026-12-08', minutes: 90, load: 120 } },
      { user_id: UID, coll: 'workouts', doc_id: '2026-12-03_UA', data: { date: '2026-12-03', session: 'UA' } },
      { user_id: UID, coll: 'workouts', doc_id: '2026-12-10_LA', data: { date: '2026-12-10', session: 'LA' } },
      ...(withPlan ? [
        { user_id: UID, coll: 'plan', doc_id: 'current', data: planCurrent },
        { user_id: UID, coll: 'plan', doc_id: 'garmin', data: { '2026-12-10': { name: 'Viking H1', workoutId: 9, hash: 'hr' } } },
      ] : []),
    ],
    sleipnir_plan: [
      { user_id: UID, local_date: '2026-12-07', data: { kind: 'gym', title: 'Upper A', done: null } },
    ],
  };
}

const ofTable = (writes: Write[], table: string) => writes.filter((w) => w.table === table);
const upserted = (writes: Write[], table: string) => ofTable(writes, table).flatMap((w) => w.rows as Row[]);

describe('sleipnirCompute', () => {
  it('writes ride details, daily load and plan days', async () => {
    const { db, writes } = stubDb(fixture());
    const out = await sleipnirCompute(db, owner, now);

    const rideUpdates = ofTable(writes, 'sleipnir_rides');
    expect(rideUpdates.every((w) => w.op === 'update')).toBe(true);
    expect(rideUpdates).toHaveLength(2); // the empty raw is skipped
    const second = rideUpdates.find((w) => w.filters!.some(([, k, v]) => k === 'ride_id' && v === '2026-12-08_g2'))!;
    const detail = (second.rows as Row).detail as Row;
    expect((detail.segments as Row[])[0].deltaS).toBe(-20);
    expect(detail.jarvisNote).toContain('above your 28-day average of 80');
    expect(out.rides).toBe(2);

    const load = upserted(writes, 'sleipnir_daily_load');
    expect(load[0]).toMatchObject({ user_id: UID, local_date: '2026-12-01', ride_load: 80, gym_load: 0 });
    expect(load.at(-1)).toMatchObject({ local_date: '2026-12-10', gym_load: 60 });
    expect(load).toHaveLength(10);
    expect(out.days).toBe(10);

    const plan = upserted(writes, 'sleipnir_plan');
    const byDate = Object.fromEntries(plan.map((r) => [r.local_date, r.data as Row]));
    expect(byDate['2026-12-10']).toMatchObject({ kind: 'ride', code: 'H1', onWatch: true, done: { workout: '2026-12-10_LA' } });
    expect(byDate['2026-12-11']).toMatchObject({ kind: 'gym', title: 'Upper B' });
    expect(byDate['2026-12-07']).toMatchObject({ kind: 'gym', title: 'Upper A', done: null }); // a past day is kept
    expect(Object.keys(byDate).every((d) => d >= '2026-12-07' && d <= '2026-12-20')).toBe(true);
  });

  it('gives identical writes when run twice over the same data', async () => {
    const a = stubDb(fixture());
    const b = stubDb(fixture());
    await sleipnirCompute(a.db, owner, now);
    await sleipnirCompute(b.db, owner, now);
    expect(JSON.stringify(b.writes)).toBe(JSON.stringify(a.writes));
  });

  it('skips a ride whose stored detail is already current', async () => {
    const first = stubDb(fixture());
    await sleipnirCompute(first.db, owner, now);
    const t = fixture();
    for (const w of ofTable(first.writes, 'sleipnir_rides')) {
      const id = w.filters!.find(([, k]) => k === 'ride_id')![2];
      t.sleipnir_rides.find((r) => r.ride_id === id)!.detail = (w.rows as Row).detail;
    }
    const again = stubDb(t);
    await sleipnirCompute(again.db, owner, now);
    expect(ofTable(again.writes, 'sleipnir_rides')).toHaveLength(0);
  });

  it('marks today done once the session is logged and the plan has moved on to tomorrow', async () => {
    const t = fixture();
    const cur = (t.viking_docs.find((r) => r.doc_id === 'current')!.data as typeof planCurrent);
    cur.days = cur.days.filter((x) => x.date !== '2026-12-10');
    t.sleipnir_plan.push({ user_id: UID, local_date: '2026-12-10', data: { kind: 'ride', title: 'Hill repeats', done: null } });
    const { db, writes } = stubDb(t);
    await sleipnirCompute(db, owner, now);
    const today = upserted(writes, 'sleipnir_plan').find((r) => r.local_date === '2026-12-10');
    expect(today?.data).toMatchObject({ title: 'Hill repeats', done: { workout: '2026-12-10_LA' } });
  });

  it('skips a ride whose stored detail differs only in key order (as jsonb returns it)', async () => {
    const first = stubDb(fixture());
    await sleipnirCompute(first.db, owner, now);
    const t = fixture();
    const reorder = (v: unknown): unknown => Array.isArray(v) ? v.map(reorder)
      : v && typeof v === 'object' ? Object.fromEntries(Object.entries(v as Row).reverse().map(([k, x]) => [k, reorder(x)])) : v;
    for (const w of ofTable(first.writes, 'sleipnir_rides')) {
      const id = w.filters!.find(([, k]) => k === 'ride_id')![2];
      t.sleipnir_rides.find((r) => r.ride_id === id)!.detail = reorder(JSON.parse(JSON.stringify((w.rows as Row).detail)));
    }
    const again = stubDb(t);
    await sleipnirCompute(again.db, owner, now);
    expect(ofTable(again.writes, 'sleipnir_rides')).toHaveLength(0);
  });

  it('writes no plan rows without plan/current, and does not throw', async () => {
    const { db, writes } = stubDb(fixture(false));
    await expect(sleipnirCompute(db, owner, now)).resolves.toBeTruthy();
    expect(upserted(writes, 'sleipnir_plan')).toHaveLength(0);
    expect(upserted(writes, 'sleipnir_daily_load').length).toBeGreaterThan(0);
  });

  it('writes nothing for an owner with no data', async () => {
    const { db, writes } = stubDb({});
    expect(await sleipnirCompute(db, owner, now)).toEqual({ rides: 0, days: 0 });
    expect(writes).toHaveLength(0);
  });
});

describe('sleep stages in metrics', () => {
  it('carries the stage minutes and sleep window from life_health', () => {
    const input = inputFromRows({
      profile: { timezone: 'America/Aruba', prefs: {} },
      health: [{ local_date: '2026-12-10', data: { sleepH: 7.2, hrv: 48, deepMin: 80, remMin: 95, lightMin: 250, awakeMin: 12,
        sleepStart: '2026-12-10T03:05:00Z', sleepEnd: '2026-12-10T10:20:00Z' } }],
      plans: [], shifts: [], tasks: [], docs: [],
    }, now);
    const day = replay(input).days.find((d) => d.date === '2026-12-10')!;
    expect(day.metrics).toMatchObject({ sleepH: 7.2, deepMin: 80, remMin: 95, lightMin: 250, awakeMin: 12,
      sleepStart: '2026-12-10T03:05:00.000Z', sleepEnd: '2026-12-10T10:20:00.000Z' });
  });
});
