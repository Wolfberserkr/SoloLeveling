// ═════════════════════════════════════════════════════════════════════════
// Huginn's database side: load the owner's data into a HuginnInput, run the
// replay, and write the results. Runs with the service role inside the
// `huginn` edge function. The row mappers are pure and unit-tested
// (tests/huginnStore.test.ts); everything that touches `db` is not.
//
// Writes into THE SYSTEM's data are limited to viking_docs nutrition/recovery
// (checklist ticks), viking_docs weights (new dates only) and
// life_tasks.done_at + updated_at. No DELETE anywhere: stale XP is zeroed.
// ═════════════════════════════════════════════════════════════════════════
import { insightsFor } from './insights.ts';
import { addDays, readPrefs, safeTz, shiftKind } from '../lifeLogic.ts';
import { COLLS, emptyData, type Coll, type Settings, type WeightDoc } from '../viking/logic.ts';
import type { PlanCurrent } from '../viking/planner.ts';
import { tickWrites, type TickWrite } from './checklist.ts';
import { HUGINN } from './config.ts';
import { currentDay } from './days.ts';
import { diffEvents, eventText } from './events.ts';
import { replay } from './replay.ts';
import {
  STATS, type ComputeResult, type DayPlanRow, type DayRow, type HealthDay, type HuginnEvent, type HuginnInput, type ShiftRow,
  type StatKey, type StatState, type TaskRow, type XpRow,
} from './types.ts';
import { mergeWeighIns, type WeighIn } from './weights.ts';
import { sleipnirCompute } from '../sleipnir/store.ts';

// deno-lint-ignore no-explicit-any
export type Db = any;
type Row = Record<string, unknown>;

const S = HUGINN.store;
const VIKING = 'viking_docs';

/** A request the caller got wrong (unknown checklist item, bad weigh-in, …): HTTP 400, not 500. */
export class InputError extends Error {}

const fail = (what: string, error: { message?: string } | null | undefined) => {
  if (error) throw new Error(`${what}: ${error.message ?? String(error)}`);
};

// ── Pure row mappers ────────────────────────────────────────────────────────

export type SourceRows = {
  profile: { timezone: unknown; prefs: unknown };
  health: Row[]; plans: Row[]; shifts: Row[]; tasks: Row[];
  /** viking_docs rows (coll, doc_id, data): settings, COLLS and plan/current. */
  docs: Row[];
};

const str = (v: unknown): string | null => (typeof v === 'string' && v !== '' ? v : null);
/** A timestamptz from PostgREST as a canonical ISO string; null when absent or unparsable. */
const iso = (v: unknown): string | null => {
  if (v === null || v === undefined || v === '') return null;
  const t = Date.parse(String(v));
  return Number.isNaN(t) ? null : new Date(t).toISOString();
};
const finite = (v: unknown): number | undefined => (typeof v === 'number' && Number.isFinite(v) ? v : undefined);
const byKey = <T>(key: (x: T) => string) => (a: T, b: T) => (key(a) < key(b) ? -1 : key(a) > key(b) ? 1 : 0);

function healthDay(r: Row): HealthDay {
  const d = (r.data && typeof r.data === 'object' ? r.data : {}) as Row;
  const h: HealthDay = { date: String(r.local_date) };
  for (const k of ['hrv', 'rhr', 'sleepH', 'sleepScore', 'bodyBattery', 'sleepStress', 'steps', 'deepMin', 'remMin', 'lightMin', 'awakeMin'] as const) {
    const v = finite(d[k]);
    if (v !== undefined) h[k] = v;
  }
  if (typeof d.hrvStatus === 'string') h.hrvStatus = d.hrvStatus;
  const start = iso(d.sleepStart), end = iso(d.sleepEnd);
  if (start) h.sleepStart = start;
  if (end) h.sleepEnd = end;
  const resp = finite(d.respiration); // breaths per minute during sleep
  if (resp !== undefined) h.resp = resp;
  return h;
}

/** Builds a fresh HuginnInput (fresh arrays every call: dayOf memoizes per plans array). */
export function inputFromRows(rows: SourceRows, now: Date): HuginnInput {
  const tz = safeTz(rows.profile.timezone);
  const health = rows.health.map(healthDay).sort(byKey((h) => h.date));
  const plans: DayPlanRow[] = rows.plans.map((r) => ({
    date: String(r.local_date), wakeAt: iso(r.wake_at), bedAt: iso(r.bed_at), napFrom: iso(r.nap_from), napTo: iso(r.nap_to),
    shiftKind: str(r.shift_kind),
  })).sort(byKey((p) => p.date));
  const shifts: ShiftRow[] = [];
  for (const r of rows.shifts) {
    const startsAt = iso(r.starts_at), endsAt = iso(r.ends_at);
    // life_shifts.kind is the roster's free-text label; Huginn needs morning/mid/night.
    if (startsAt && endsAt) shifts.push({ startsAt, endsAt, kind: shiftKind(new Date(startsAt), tz) });
  }
  shifts.sort(byKey((s) => s.startsAt));
  const tasks: TaskRow[] = rows.tasks.map((r) => ({
    id: String(r.id), title: String(r.title ?? ''), list: String(r.list ?? 'Personal'), dueOn: str(r.due_on),
    doneAt: iso(r.done_at), skippedAt: iso(r.skipped_at), recur: str(r.recur),
  }));
  const viking = emptyData();
  let planCurrent: PlanCurrent | null = null;
  for (const r of rows.docs) {
    if (!r.data || typeof r.data !== 'object') continue;
    const coll = String(r.coll), id = String(r.doc_id);
    if (coll === 'settings') viking.settings = r.data as Settings;
    else if (coll === 'plan') { if (id === 'current') planCurrent = r.data as PlanCurrent; }
    else if ((COLLS as string[]).includes(coll)) (viking[coll as Coll] as Record<string, unknown>)[id] = r.data;
  }
  const prefs = readPrefs(rows.profile.prefs);
  return { tz, now, sleepNeedH: prefs.sleepHours, stepTarget: prefs.stepTarget, health, plans, shifts, tasks, viking, planCurrent };
}

export type XpDbRow = { user_id: string; local_date: string; stat: string; amount: number; source: string; ref: string };
export type StoredXp = { local_date?: unknown; stat?: unknown; source?: unknown; ref?: unknown; amount?: unknown };

const xpKey = (date: string, stat: string, source: string, ref: string) => `${date}|${stat}|${source}|${ref}`;
const r2 = (n: number) => Math.round(n * 100) / 100;

/**
 * XP rows to upsert: this run's ledger (rows sharing a key summed), skipping rows already stored
 * with the same amount, plus every stored non-zero row this run no longer produces, set to 0.
 * Rows are never deleted.
 */
export function xpUpserts(userId: string, ledger: XpRow[], stored: StoredXp[]): XpDbRow[] {
  const want = new Map<string, XpDbRow>();
  for (const x of ledger) {
    const k = xpKey(x.date, x.stat, x.source, x.ref);
    const row = want.get(k);
    if (row) row.amount = r2(row.amount + x.amount);
    else want.set(k, { user_id: userId, local_date: x.date, stat: x.stat, amount: x.amount, source: x.source, ref: x.ref });
  }
  const have = new Map<string, number>();
  for (const s of stored) have.set(xpKey(String(s.local_date), String(s.stat), String(s.source), String(s.ref)), Number(s.amount));
  const out: XpDbRow[] = [];
  for (const [k, row] of want) if (have.get(k) !== row.amount) out.push(row);
  for (const s of stored) {
    const date = String(s.local_date), stat = String(s.stat), source = String(s.source), ref = String(s.ref);
    if (!want.has(xpKey(date, stat, source, ref)) && Number(s.amount) !== 0) {
      out.push({ user_id: userId, local_date: date, stat, amount: 0, source, ref });
    }
  }
  return out;
}

export function dayRows(userId: string, result: ComputeResult, at: string): Row[] {
  return result.days.map((d) => ({
    user_id: userId, local_date: d.date, readiness: d.readiness, forecast: d.forecast, checklist: d.checklist, metrics: d.metrics,
    updated_at: at,
  }));
}

/** Day rows to upsert: every day on the first run (no stored huginn_stats rows), else the last `writeDays` (today included). */
export function daysToWrite(days: DayRow[], today: string, firstRun: boolean): DayRow[] {
  if (firstRun) return days;
  const from = addDays(today, -(S.writeDays - 1));
  return days.filter((d) => d.date >= from);
}

/** The six stats plus `all` (the overall level; its last_xp_date is the latest of any stat). */
export function statRows(userId: string, result: ComputeResult, at: string): Row[] {
  const rows: Row[] = result.stats.map((s) => ({
    user_id: userId, stat: s.stat, xp: s.xp, level: s.level, last_xp_date: s.lastXpDate, fading: s.fading,
    next_level_eta: s.nextLevelEta, updated_at: at,
  }));
  const last = result.stats.map((s) => s.lastXpDate).filter((d): d is string => !!d).sort().at(-1) ?? null;
  rows.push({
    user_id: userId, stat: 'all', xp: result.overall.xp, level: result.overall.level, last_xp_date: last, fading: false,
    next_level_eta: null, updated_at: at,
  });
  return rows;
}

/** Stored huginn_stats rows → diffEvents' `prev` / `prevOverallLevel`. No rows → first run (null, null). */
export function prevFromRows(rows: Row[]): { prev: StatState[] | null; prevOverallLevel: number | null } {
  if (!rows.length) return { prev: null, prevOverallLevel: null };
  const prev: StatState[] = [];
  let prevOverallLevel: number | null = null;
  for (const r of rows) {
    if (r.stat === 'all') { prevOverallLevel = Number(r.level); continue; }
    if (!STATS.includes(r.stat as StatKey)) continue;
    prev.push({
      stat: r.stat as StatKey, xp: Number(r.xp), level: Number(r.level), lastXpDate: str(r.last_xp_date),
      fading: r.fading === true, nextLevelEta: str(r.next_level_eta),
    });
  }
  prev.sort((a, b) => STATS.indexOf(a.stat) - STATS.indexOf(b.stat));
  return { prev, prevOverallLevel };
}

const eventKey = (kind: string, stat: string, date: string) => `${kind}|${stat}|${date}`;

/** huginn_events rows; a null stat is stored as '' (ledger ruling R1) so the unique key stays simple. */
export function eventRows(userId: string, events: HuginnEvent[]): Row[] {
  return events.map((e) => ({
    user_id: userId, kind: e.kind, stat: e.stat ?? '', local_date: e.date, payload: e.payload, send_after: e.sendAfter,
  }));
}

/** The events whose rows the insert actually created (`inserted` = rows returned by the insert). */
export function insertedEvents(events: HuginnEvent[], inserted: Row[]): HuginnEvent[] {
  const keys = new Set(inserted.map((r) => eventKey(String(r.kind), String(r.stat ?? ''), String(r.local_date))));
  return events.filter((e) => keys.has(eventKey(e.kind, e.stat ?? '', e.date)));
}

export function chunks<T>(xs: T[], n: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < xs.length; i += n) out.push(xs.slice(i, i + n));
  return out;
}

// ── Database ────────────────────────────────────────────────────────────────

export type Owner = { userId: string; timezone: unknown; prefs: unknown };

/** The owner: the single life_profile row linked to Telegram (as life/routines/sync.md does). */
export async function loadOwner(db: Db): Promise<Owner | null> {
  const { data, error } = await db.from('life_profile').select('user_id,timezone,prefs')
    .not('telegram_chat_id', 'is', null).order('created_at').limit(1);
  fail('life_profile read failed', error);
  const r = ((data ?? []) as Row[])[0];
  return r ? { userId: String(r.user_id), timezone: r.timezone, prefs: r.prefs } : null;
}

/** Every row of a query, paged. `page(from, to)` must apply a total order. */
async function pageAll(what: string, page: (from: number, to: number) => PromiseLike<{ data: unknown; error: { message?: string } | null }>): Promise<Row[]> {
  const out: Row[] = [];
  for (let from = 0; ; from += S.page) {
    const { data, error } = await page(from, from + S.page - 1);
    fail(`${what} read failed`, error);
    const rows = (data ?? []) as Row[];
    out.push(...rows);
    if (rows.length < S.page) return out;
  }
}

async function loadSources(db: Db, owner: Owner): Promise<SourceRows> {
  const uid = owner.userId;
  const [health, plans, shifts, tasks, docs, cur] = await Promise.all([
    pageAll('life_health', (a, b) => db.from('life_health').select('local_date,data').eq('user_id', uid).order('local_date').range(a, b)),
    pageAll('life_day_plan', (a, b) => db.from('life_day_plan').select('local_date,wake_at,bed_at,nap_from,nap_to,shift_kind')
      .eq('user_id', uid).order('local_date').range(a, b)),
    pageAll('life_shifts', (a, b) => db.from('life_shifts').select('id,starts_at,ends_at,kind').eq('user_id', uid).eq('status', 'confirmed')
      .order('starts_at').order('id').range(a, b)),
    pageAll('life_tasks', (a, b) => db.from('life_tasks').select('id,title,list,due_on,done_at,skipped_at,recur').eq('user_id', uid)
      .order('id').range(a, b)),
    pageAll(VIKING, (a, b) => db.from(VIKING).select('coll,doc_id,data').eq('user_id', uid).in('coll', ['settings', ...COLLS])
      .order('coll').order('doc_id').range(a, b)),
    db.from(VIKING).select('coll,doc_id,data').eq('user_id', uid).eq('coll', 'plan').eq('doc_id', 'current').maybeSingle(),
  ]);
  fail('plan/current read failed', cur.error);
  return { profile: { timezone: owner.timezone, prefs: owner.prefs }, health, plans, shifts, tasks, docs: cur.data ? [...docs, cur.data as Row] : docs };
}

export async function loadInput(db: Db, owner: Owner, now: Date): Promise<HuginnInput> {
  return inputFromRows(await loadSources(db, owner), now);
}

/** Upserts the owner's one insights row. Last and non-fatal: events and stats are already saved, so a failure (say
 *  migration 0042 not applied yet) is logged and the run still succeeds. */
export async function writeInsights(db: Db, row: Row): Promise<boolean> {
  const { error } = await db.from('huginn_insights').upsert([row], { onConflict: 'user_id' });
  if (error) console.error(`huginn_insights upsert failed: ${error.message ?? String(error)}`);
  return !error;
}

async function upsertAll(db: Db, table: string, rows: Row[], onConflict: string): Promise<void> {
  for (const c of chunks(rows, S.chunk)) {
    const { error } = await db.from(table).upsert(c, { onConflict });
    fail(`${table} upsert failed`, error);
  }
}

export type ComputeOut = { today: string; events: number; day: Row | null };

/**
 * Replays everything and stores it. Order: events (+ their outbox rows) first, stats last, so a run
 * that fails part-way leaves the old stats in place and the next run finds the same events again.
 */
export async function compute(db: Db, owner: Owner, now: Date = new Date()): Promise<ComputeOut> {
  const uid = owner.userId;
  const input = await loadInput(db, owner, now);
  const t0 = Date.now();
  const result = replay(input);
  console.log(`huginn: replay ${Date.now() - t0} ms over ${result.days.length} days (${result.xp.length} ledger rows)`);

  const [statsR, storedXp] = await Promise.all([
    db.from('huginn_stats').select('stat,xp,level,last_xp_date,fading,next_level_eta').eq('user_id', uid),
    pageAll('huginn_xp', (a, b) => db.from('huginn_xp').select('local_date,stat,source,ref,amount').eq('user_id', uid)
      .order('local_date').order('stat').order('source').order('ref').range(a, b)),
  ]);
  fail('huginn_stats read failed', statsR.error);
  const { prev, prevOverallLevel } = prevFromRows((statsR.data ?? []) as Row[]);
  const events = diffEvents(prev, prevOverallLevel, result, input);

  let fresh: HuginnEvent[] = [];
  if (events.length) {
    const { data, error } = await db.from('huginn_events')
      .upsert(eventRows(uid, events), { onConflict: 'user_id,kind,stat,local_date', ignoreDuplicates: true })
      .select('kind,stat,local_date');
    fail('huginn_events insert failed', error);
    fresh = insertedEvents(events, (data ?? []) as Row[]);
  }
  if (fresh.length) {
    const { error } = await db.from('life_outbox').insert(fresh.map((e) => ({
      user_id: uid, kind: 'huginn', text: eventText(e), send_after: e.sendAfter,
    })));
    fail('life_outbox insert failed', error);
  }

  const at = new Date().toISOString();
  const days = dayRows(uid, { ...result, days: daysToWrite(result.days, result.today, prev === null) }, at);
  await upsertAll(db, 'huginn_days', days, 'user_id,local_date');
  await upsertAll(db, 'huginn_xp', xpUpserts(uid, result.xp, storedXp), 'user_id,local_date,stat,source,ref');
  await upsertAll(db, 'huginn_stats', statRows(uid, result, at), 'user_id,stat');
  await writeInsights(db, { user_id: uid, data: insightsFor(input, result), computed_at: at });
  // Sleipnir last, in its own try: a failure there (say migration 0043 not applied yet) never fails Huginn.
  try {
    const s = await sleipnirCompute(db, owner, now);
    console.log(`sleipnir: ${s.rides} rides, ${s.days} load days`);
  } catch (e) {
    console.error(`sleipnir compute failed: ${e instanceof Error ? e.message : String(e)}`);
  }
  return { today: result.today, events: fresh.length, day: days.find((d) => d.local_date === result.today) ?? null };
}

/**
 * life-bot's compare-and-set `mergeDoc` (supabase/functions/life-bot/viking.ts): data = data || patch,
 * retried on a lost updated_at race, bumping updated_at; inserts the doc when missing and `insert` is set.
 * Passed in by the edge function rather than imported here, so this module stays free of life-bot's
 * Deno-only modules (Telegram, Google bridge) and remains testable under vitest/tsc.
 */
export type MergeDoc = (db: Db, userId: string, coll: string, id: string, patch: Row, insert?: boolean) => Promise<boolean>;

/** Applies tick writes: viking patches through `merge` (insert when missing), task done_at + updated_at. */
export async function applyWrites(db: Db, userId: string, writes: TickWrite[], merge: MergeDoc): Promise<void> {
  for (const w of writes) {
    if (w.kind === 'viking') {
      await merge(db, userId, w.coll, w.docId, w.patch, true);
    } else {
      const { error } = await db.from('life_tasks').update({ done_at: w.doneAt, updated_at: new Date().toISOString() })
        .eq('id', w.id).eq('user_id', userId);
      fail(`life_tasks ${w.id} update failed`, error);
    }
  }
}

/** Applies one checklist tick for the current day. Throws InputError for an item that can't be ticked. */
export async function applyTick(db: Db, owner: Owner, itemId: string, done: boolean, merge: MergeDoc, now: Date = new Date()): Promise<TickWrite[]> {
  const input = await loadInput(db, owner, now);
  const date = currentDay(now, input.plans, input.tz);
  let writes: TickWrite[];
  try {
    writes = tickWrites(itemId, done, date, now, input);
  } catch (err) {
    throw new InputError(err instanceof Error ? err.message : String(err));
  }
  await applyWrites(db, owner.userId, writes, merge);
  return writes;
}

/** Inserts weigh-ins for dates with no weight yet (insert-or-ignore, so a race can't overwrite). Returns how many were added. */
export async function addWeighIns(db: Db, owner: Owner, incoming: WeighIn[]): Promise<number> {
  const uid = owner.userId;
  const rows = await pageAll(VIKING, (a, b) => db.from(VIKING).select('doc_id,data').eq('user_id', uid).eq('coll', 'weights')
    .order('doc_id').range(a, b));
  const existing: Record<string, WeightDoc> = {};
  for (const r of rows) existing[String(r.doc_id)] = r.data as WeightDoc;
  const at = new Date().toISOString();
  let added = 0;
  for (const c of chunks(mergeWeighIns(existing, incoming), S.chunk)) {
    const { data, error } = await db.from(VIKING)
      .upsert(c.map((d) => ({ user_id: uid, coll: 'weights', doc_id: d.docId, data: d.data, updated_at: at })),
        { onConflict: 'user_id,coll,doc_id', ignoreDuplicates: true })
      .select('doc_id');
    fail('weights insert failed', error);
    added += ((data ?? []) as Row[]).length;
  }
  return added;
}
