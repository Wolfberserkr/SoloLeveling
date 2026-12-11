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
import type { RideRaw, Segment } from './types.ts';

type Row = Record<string, unknown>;
const PAGE = 1000;
const CHUNK = 500;
const NOTE_DAYS = 28;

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

  const [rideRows, docs, planDocs, storedPlan] = await Promise.all([
    pageAll('sleipnir_rides', (a, b) => db.from('sleipnir_rides').select('ride_id,local_date,raw,detail').eq('user_id', uid)
      .order('ride_id').range(a, b)),
    pageAll('viking_docs', (a, b) => db.from('viking_docs').select('coll,doc_id,data').eq('user_id', uid).in('coll', ['rides', 'workouts'])
      .order('coll').order('doc_id').range(a, b)),
    db.from('viking_docs').select('doc_id,data').eq('user_id', uid).eq('coll', 'plan').in('doc_id', ['current', 'garmin']),
    db.from('sleipnir_plan').select('local_date,data').eq('user_id', uid).gte('local_date', monday).lte('local_date', lastPlanDay),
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
    const rawLoad = num(obj(r.raw).load);
    const seen = loads.get(id);
    if (seen) { if (seen.load === null) seen.load = rawLoad; }
    else if (isDate(r.local_date)) loads.set(id, { id, date: r.local_date, load: rawLoad });
  }

  // ── Ride detail ──
  const history = rideRows.flatMap((r) => {
    const raw = obj(r.raw) as RideRaw;
    if (typeof raw.startedAt !== 'string' || !Array.isArray(raw.efforts)) return [];
    const segments = raw.efforts
      .filter((e) => e && typeof e.segmentId === 'string' && num(e.elapsedS) !== null)
      .map((e) => ({ id: e.segmentId, elapsedS: e.elapsedS }) as Segment);
    return [{ startedAt: raw.startedAt, segments }];
  });
  let rides = 0;
  for (const r of rideRows) {
    const raw = obj(r.raw);
    if (Object.keys(raw).length === 0 || !isDate(r.local_date)) continue;
    const date = r.local_date;
    const from = addDays(date, -NOTE_DAYS);
    const recent = [...loads.values()]
      .filter((l) => l.id !== r.ride_id && l.date >= from && l.date < date && l.load !== null)
      .map((l) => l.load!);
    const detail = rideDetail(raw as RideRaw, history, recent);
    rides++;
    if (canonical(detail) === canonical(r.detail)) continue;
    const { error } = await db.from('sleipnir_rides').update({ detail, computed_at: at })
      .eq('user_id', uid).eq('ride_id', String(r.ride_id));
    fail('sleipnir_rides update failed', error);
  }

  // ── Daily load, from the first data day to today ──
  const rideList = [...loads.values()].filter((l) => l.date <= today);
  const gymList = workouts.filter((w) => w.date <= today);
  const first = [...rideList, ...gymList].reduce<string | null>((m, x) => (m === null || x.date < m ? x.date : m), null);
  const days = first === null ? [] : dailyLoads(rideList, gymList, first, today);
  await upsertAll(db, 'sleipnir_daily_load', days.map((d) => ({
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
