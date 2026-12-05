import { PLAN_ITEMS, PROTEIN, SESS, SUPPS } from '../viking/data.ts';
import { HUGINN } from './config.ts';
import { dayOf } from './days.ts';
import type { ChecklistItem, HuginnInput, TaskRow } from './types.ts';

const C = HUGINN.checklist;

export type TickWrite =
  | { kind: 'viking'; coll: 'nutrition' | 'recovery'; docId: string; patch: Record<string, unknown> }
  | { kind: 'task'; id: string; doneAt: string | null };

/** ISO-8601 week key `YYYY-Www` of an ISO date. */
export function isoWeek(date: string): string {
  const d = new Date(`${date}T12:00:00Z`);
  const dow = (d.getUTCDay() + 6) % 7; // Mon=0
  d.setUTCDate(d.getUTCDate() - dow + 3); // Thursday of this week
  const year = d.getUTCFullYear();
  const jan4 = new Date(Date.UTC(year, 0, 4, 12));
  const week = 1 + Math.round(((d.getTime() - jan4.getTime()) / 86400000 - 3 + ((jan4.getUTCDay() + 6) % 7)) / 7);
  return `${year}-W${String(week).padStart(2, '0')}`;
}

const doneDay = (t: TaskRow, input: HuginnInput): string | null =>
  t.doneAt ? dayOf(new Date(t.doneAt), input.plans, input.tz) : null;

function taskItems(input: HuginnInput, date: string): ChecklistItem[] {
  const rows = input.tasks.filter((t) => {
    if (t.skippedAt) return false;
    if (t.doneAt) return doneDay(t, input) === date;
    return t.dueOn !== null && t.dueOn <= date;
  });
  const overdue = (t: TaskRow) => (!t.doneAt && t.dueOn !== null && t.dueOn < date ? 0 : 1);
  rows.sort((a, b) => overdue(a) - overdue(b) || a.title.localeCompare(b.title));
  return rows.map((t) => ({
    id: `task:${t.id}`, group: 'tasks', label: t.title, done: !!t.doneAt, auto: false, tappable: true,
  }));
}

function trainItem(input: HuginnInput, date: string): ChecklistItem[] {
  const { viking, planCurrent } = input;
  const day = planCurrent?.days.find((d) => d.date === date);
  const w = Object.values(viking.workouts).find((x) => x.date === date);
  const r = Object.values(viking.rides).find((x) => x.date === date);
  const done = !!w || !!r;
  const item = (label: string): ChecklistItem[] => [{ id: `train:${date}`, group: 'training', label, done, auto: true, tappable: false }];
  if (day) {
    if (day.kind === 'gym' && day.session) return item(SESS[day.session].n);
    if (day.kind === 'ride' && day.ride) return item(`${day.ride.code} · ${day.ride.minutes} min`);
    return [];
  }
  if (w) return item(SESS[w.session].n);
  if (r) return item(`${r.code ?? r.type} · ${r.minutes} min`);
  return [];
}

const grouped = (n: number) => Math.round(n).toLocaleString('en-US');

/** "Steps 1,664 / 8,000" from the day's Garmin steps and the owner's target; none before `since` or without a count. */
function stepsItem(input: HuginnInput, date: string): ChecklistItem[] {
  if (date < C.steps.since) return [];
  const steps = input.health.find((h) => h.date === date)?.steps;
  if (typeof steps !== 'number') return [];
  return [{
    id: `steps:${date}`, group: 'training', label: `${C.labels.steps} ${grouped(steps)} / ${grouped(input.stepTarget)}`,
    done: steps >= input.stepTarget, auto: true, tappable: false,
  }];
}

function fuelItems(input: HuginnInput, date: string): ChecklistItem[] {
  const nut = input.viking.nutrition[date];
  const items = nut?.items ?? {};
  const out: ChecklistItem[] = PLAN_ITEMS.map((p) => ({
    id: `fuel:${p.k}`, group: 'fuel', label: p.n, done: !!items[p.k], auto: false, tappable: true,
  }));
  out.push({
    id: 'fuel:water', group: 'fuel', label: `${C.labels.water} ${C.waterL} L`,
    done: (nut?.water ?? 0) >= C.waterL, auto: false, tappable: true,
  });
  const protein = PLAN_ITEMS.reduce((s, p) => s + (items[p.k] ? p.p : 0), 0) + (nut?.extraProtein ?? 0);
  out.push({
    id: 'fuel:protein', group: 'fuel', label: `${C.labels.protein} ${PROTEIN} g`,
    done: protein >= PROTEIN, auto: true, tappable: false,
  });
  const supps = input.viking.recovery[date]?.supps ?? {};
  out.push({
    id: 'fuel:supps', group: 'fuel', label: C.labels.supps,
    done: SUPPS.every(([k]) => supps[k] === true), auto: false, tappable: true,
  });
  return out;
}

function weighItem(input: HuginnInput, date: string): ChecklistItem[] {
  const wk = isoWeek(date);
  const done = Object.values(input.viking.weights).some((w) => w.date <= date && isoWeek(w.date) === wk);
  return [{ id: `weigh:${wk}`, group: 'weigh', label: C.labels.weigh, done, auto: true, tappable: true }];
}

export function buildChecklist(input: HuginnInput, date: string): ChecklistItem[] {
  return [...trainItem(input, date), ...stepsItem(input, date), ...fuelItems(input, date), ...weighItem(input, date), ...taskItems(input, date)];
}

export function tickWrites(itemId: string, done: boolean, date: string, now: Date, input: HuginnInput): TickWrite[] {
  const item = buildChecklist(input, date).find((i) => i.id === itemId);
  if (itemId.startsWith('weigh:')) throw new Error('weights are recorded through the weight upload, not a tick');
  if (!item) throw new Error(`unknown checklist item: ${itemId}`);
  if (!item.tappable) throw new Error(`checklist item is not tappable: ${itemId}`);

  if (itemId.startsWith('task:')) {
    const id = itemId.slice(5);
    const t = input.tasks.find((x) => x.id === id);
    if (!t) throw new Error(`unknown task: ${id}`);
    if (done) return [{ kind: 'task', id, doneAt: now.toISOString() }];
    if (!t.doneAt) throw new Error('task is not done');
    if (doneDay(t, input) !== date) throw new Error('a task done on an earlier day cannot be unticked');
    return [{ kind: 'task', id, doneAt: null }];
  }
  if (itemId === 'fuel:water') {
    // Untick takes one target off, so a partial amount typed in THE SYSTEM isn't wiped.
    const current = input.viking.nutrition[date]?.water ?? 0;
    const water = done ? C.waterL : Math.max(0, Math.round((current - C.waterL) * 10) / 10);
    return [{ kind: 'viking', coll: 'nutrition', docId: date, patch: { date, water } }];
  }
  if (itemId === 'fuel:supps') {
    // mergeDoc replaces `supps` whole: keep keys THE SYSTEM stores beyond SUPPS.
    const supps: Record<string, boolean> = { ...(input.viking.recovery[date]?.supps ?? {}) };
    for (const [k] of SUPPS) supps[k] = done;
    return [{ kind: 'viking', coll: 'recovery', docId: date, patch: { date, supps } }];
  }
  const key = itemId.slice('fuel:'.length);
  const items = { ...(input.viking.nutrition[date]?.items ?? {}), [key]: done };
  return [{ kind: 'viking', coll: 'nutrition', docId: date, patch: { date, items } }];
}
