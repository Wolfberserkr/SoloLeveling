// Sleipnir's compute pass, run by the huginn function after Huginn's own. It
// turns what the routine copied (sleipnir_rides.raw) and Viking's docs into the
// display-ready rows the app reads: ride detail, daily load, plan days.
// Writes only sleipnir_* tables. No DELETE.
import { addDays, localParts, safeTz } from '../lifeLogic.ts';
import type { PlanCurrent } from '../viking/planner.ts';
import type { Db, Owner } from '../huginn/store.ts';
import { SLEIPNIR } from './config.ts';
import { dailyLoads } from './load.ts';
import { planDayData } from './plan.ts';
import { rideDetail } from './rides.ts';
import type { LoadDay, RideRaw, Segment } from './types.ts';

type Row = Record<string, unknown>;
const PAGE = 1000;
const CHUNK = 500;
const NOTE_DAYS = 28;
/** Rides this recent are recomputed every run (their note reads the 28 days before them); older ones only when new or re-copied. */
const RECOMPUTE_DAYS = 35;
/** Ride ids per full-raw read (an `in` list in the URL). */
const RAW_BATCH = 50;

const fail = (what: string, error: { message?: string } | null | undefined) => {
  if (error) throw new Error(`${what}: ${error.message ?? String(error)}`);
};
const obj = (v: unknown): Row => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Row) : {});
const num = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null);
const isDate = (v: unknown): v is string => typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v);
/** JSON with object keys sorted: jsonb hands keys back in its own order, so plain stringify never matches. */
export const canonical = (v: unknown): string => JSON.stringify(v, (_k, x) =>
  x && typeof x === 'object' && !Array.isArray(x) ? Object.fromEntries(Object.keys(x).sort().map((k) => [k, (x as Row)[k]])) : x);

async function pageAll(what: string, page: (from: number, to: number) => PromiseLike<{ data: unknown; error: { message?: string } | null }>): Promise<Row[]> {
  const out: Row[] = [];
  for (let from = 0; ; from += PAGE) {
    const { data, error } = await page(from, from + PAGE - 1);
    fail(`${what} read failed`, error);
    const rows = (data ?? []) as Row[];
    out.push(...rows);
    if (rows.length < PAGE) return out;
  }
}

async function upsertAll(db: Db, table: string, rows: Row[], onConflict: string): Promise<void> {
  for (let i = 0; i < rows.length; i += CHUNK) {
    const { error } = await db.from(table).upsert(rows.slice(i, i + CHUNK), { onConflict });
    fail(`${table} upsert failed`, error);
  }
}

/** The ride id is the Viking ride doc id (`YYYY-MM-DD_g<garminId>`), so a ride doc and its raw row share it. */
type RideLoad = { id: string; date: string; load: number | null };

export async function sleipnirCompute(db: Db, owner: Owner, now: Date): Promise<{ rides: number; days: number }> {
  const uid = owner.userId;
  const tz = safeTz(owner.timezone);
  const { date: today, weekday } = localParts(now, tz);
  const monday = addDays(today, -((weekday + 6) % 7));
  const lastPlanDay = addDays(monday, SLEIPNIR.planDays - 1);
  const at = now.toISOString();

  // Every ride, light: what other rides need from it (start, load, segment efforts). The full raw (altitude,
  // polyline) is read below only for rides that need a new detail.
  const [rideRows, docs, planDocs, storedPlan, storedLoad] = await Promise.all([
    pageAll('sleipnir_rides', (a, b) => db.from('sleipnir_rides')
      .select('ride_id,local_date,computed_at,updated_at,startedAt:raw->>startedAt,load:raw->load,efforts:raw->efforts')
      .eq('user_id', uid).order('ride_id').range(a, b)),
    pageAll('viking_docs', (a, b) => db.from('viking_docs').select('coll,doc_id,data').eq('user_id', uid).in('coll', ['rides', 'workouts'])
      .order('coll').order('doc_id').range(a, b)),
    db.from('viking_docs').select('doc_id,data').eq('user_id', uid).eq('coll', 'plan').in('doc_id', ['current', 'garmin']),
    db.from('sleipnir_plan').select('local_date,data').eq('user_id', uid).gte('local_date', monday).lte('local_date', lastPlanDay),
    pageAll('sleipnir_daily_load', (a, b) => db.from('sleipnir_daily_load').select('local_date,ride_load,gym_load,load,ctl,atl,form')
      .eq('user_id', uid).order('local_date').range(a, b)),
  ]);
  fail('plan docs read failed', planDocs.error);
  fail('sleipnir_plan read failed', storedPlan.error);

  // ── Ride loads: Viking ride docs, with the raw row filling a missing load ──
  const loads = new Map<string, RideLoad>();
  const workouts: { id: string; date: string }[] = [];
  for (const r of docs) {
    const d = obj(r.data);
    if (!isDate(d.date)) continue;
    const id = String(r.doc_id);
    if (r.coll === 'rides') loads.set(id, { id, date: d.date, load: num(d.load) });
    else if (r.coll === 'workouts') workouts.push({ id, date: d.date });
  }
  for (const r of rideRows) {
    const id = String(r.ride_id);
    const rawLoad = num(r.load);
    const seen = loads.get(id);
    if (seen) { if (seen.load === null) seen.load = rawLoad; }
    else if (isDate(r.local_date)) loads.set(id, { id, date: r.local_date, load: rawLoad });
  }

  // ── Ride detail ──
  const history = rideRows.flatMap((r) => {
    if (typeof r.startedAt !== 'string' || !Array.isArray(r.efforts)) return [];
    const segments = (r.efforts as NonNullable<RideRaw['efforts']>)
      .filter((e) => e && typeof e.segmentId === 'string' && num(e.elapsedS) !== null)
      .map((e) => ({ id: e.segmentId, elapsedS: e.elapsedS }) as Segment);
    return [{ startedAt: r.startedAt, segments }];
  });
  const recentFrom = addDays(today, -RECOMPUTE_DAYS);
  const stale = (r: Row) => {
    const computed = typeof r.computed_at === 'string' ? Date.parse(r.computed_at) : NaN;
    const updated = typeof r.updated_at === 'string' ? Date.parse(r.updated_at) : NaN;
    return Number.isNaN(computed) || !(updated <= computed) || (isDate(r.local_date) && r.local_date >= recentFrom);
  };
  /** Raw copied since the last compute (or never computed): computed_at moves even if the detail comes out the same. */
  const recopied = new Set(rideRows.filter((r) => {
    const computed = typeof r.computed_at === 'string' ? Date.parse(r.computed_at) : NaN;
    const updated = typeof r.updated_at === 'string' ? Date.parse(r.updated_at) : NaN;
    return Number.isNaN(computed) || updated > computed;
  }).map((r) => String(r.ride_id)));
  const due = rideRows.filter((r) => isDate(r.local_date) && stale(r)).map((r) => String(r.ride_id));
  const dateOf = new Map(rideRows.map((r) => [String(r.ride_id), String(r.local_date)]));
  let rides = 0;
  for (let i = 0; i < due.length; i += RAW_BATCH) {
    const { data, error } = await db.from('sleipnir_rides').select('ride_id,raw,detail').eq('user_id', uid).in('ride_id', due.slice(i, i + RAW_BATCH));
    fail('sleipnir_rides read failed', error);
    for (const r of (data ?? []) as Row[]) {
      const raw = obj(r.raw);
      const date = dateOf.get(String(r.ride_id))!;
      if (Object.keys(raw).length === 0) continue;
      const from = addDays(date, -NOTE_DAYS);
      const recent = [...loads.values()]
        .filter((l) => l.id !== r.ride_id && l.date >= from && l.date < date && l.load !== null)
        .map((l) => l.load!);
      const detail = rideDetail(raw as RideRaw, history, recent);
      rides++;
      const unchanged = canonical(detail) === canonical(r.detail);
      if (unchanged && !recopied.has(String(r.ride_id))) continue;
      const { error: e } = await db.from('sleipnir_rides').update(unchanged ? { computed_at: at } : { detail, computed_at: at })
        .eq('user_id', uid).eq('ride_id', String(r.ride_id));
      fail('sleipnir_rides update failed', e);
    }
  }

  // ── Daily load, from the first data day to today ──
  const rideList = [...loads.values()].filter((l) => l.date <= today);
  const gymList = workouts.filter((w) => w.date <= today);
  const first = [...rideList, ...gymList].reduce<string | null>((m, x) => (m === null || x.date < m ? x.date : m), null);
  const days = first === null ? [] : dailyLoads(rideList, gymList, first, today);
  // Only the days whose numbers changed (an edit far back changes every day after it; most runs change today only).
  const stored = new Map(storedLoad.map((r) => [String(r.local_date).slice(0, 10), r]));
  const same = (d: LoadDay, r: Row | undefined) => !!r &&
    ([['ride_load', d.rideLoad], ['gym_load', d.gymLoad], ['load', d.load], ['ctl', d.ctl], ['atl', d.atl], ['form', d.form]] as const)
      .every(([k, v]) => Number(r[k]) === v);
  await upsertAll(db, 'sleipnir_daily_load', days.filter((d) => !same(d, stored.get(d.date))).map((d) => ({
    user_id: uid, local_date: d.date, ride_load: d.rideLoad, gym_load: d.gymLoad, load: d.load,
    ctl: d.ctl, atl: d.atl, form: d.form, updated_at: at,
  })), 'user_id,local_date');

  // ── Plan days: Monday of this week .. +13 days ──
  const pd = Object.fromEntries(((planDocs.data ?? []) as Row[]).map((r) => [String(r.doc_id), r.data]));
  const cur = pd.current && Array.isArray(obj(pd.current).days) ? (pd.current as PlanCurrent) : null;
  if (cur) {
    const garmin: Record<string, { hash: string }> = {};
    for (const [date, v] of Object.entries(obj(pd.garmin))) if (typeof obj(v).hash === 'string') garmin[date] = { hash: String(obj(v).hash) };
    const doneOn = (date: string): { rideId?: string; workout?: string } | null => {
      const ride = [...loads.values()].filter((l) => l.date === date).map((l) => l.id).sort()[0];
      const workout = workouts.filter((w) => w.date === date).map((w) => w.id).sort()[0];
      if (!ride && !workout) return null;
      return { ...(ride ? { rideId: ride } : {}), ...(workout ? { workout } : {}) };
    };
    const rows = new Map<string, Row>();
    for (const r of (storedPlan.data ?? []) as Row[]) {
      const date = String(r.local_date).slice(0, 10);
      // Days already shown (this Monday .. today) keep their data; `done` is refreshed, so today reads done
      // once its session is logged, even after plan/current has moved on to tomorrow.
      if (date <= today && date >= monday) rows.set(date, { user_id: uid, local_date: date, data: { ...obj(r.data), done: doneOn(date) }, updated_at: at });
    }
    for (const day of cur.days ?? []) {
      if (!isDate(day?.date) || day.date < monday || day.date > lastPlanDay) continue;
      rows.set(day.date, { user_id: uid, local_date: day.date, data: planDayData(day, cur, garmin, doneOn(day.date)), updated_at: at });
    }
    await upsertAll(db, 'sleipnir_plan', [...rows.values()].sort((a, b) => String(a.local_date).localeCompare(String(b.local_date))), 'user_id,local_date');
  }

  return { rides, days: days.length };
}
