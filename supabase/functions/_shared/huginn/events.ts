import { localParts, zonedTime } from '../lifeLogic.ts';
import { HUGINN } from './config.ts';
import type { ComputeResult, HuginnEvent, HuginnInput, StatKey, StatState } from './types.ts';
import { idleDays } from './xp.ts';

const A = HUGINN.alerts;
const HOUR = 3600000;

/** 20:00 local on `date`, or `nightLeadHours` before a night shift starting that day if earlier; never before now. */
function lowForecastAt(input: HuginnInput, date: string): string {
  let t = zonedTime(date, A.at, input.tz).getTime();
  for (const s of input.shifts) {
    if (s.kind === 'night' && localParts(new Date(s.startsAt), input.tz).date === date) {
      t = Math.min(t, Date.parse(s.startsAt) - A.nightLeadHours * HOUR);
    }
  }
  return new Date(Math.max(t, input.now.getTime())).toISOString();
}

/** Events between the previous stored state and this run. First run (`prev` null) → none. */
export function diffEvents(prev: StatState[] | null, prevOverallLevel: number | null, result: ComputeResult, input: HuginnInput): HuginnEvent[] {
  if (!prev) return [];
  const date = result.today;
  const now = input.now.toISOString();
  const before = new Map(prev.map((p) => [p.stat, p]));
  const out: HuginnEvent[] = [];
  for (const s of result.stats) {
    const p = before.get(s.stat);
    if (p && s.level > p.level) out.push({ kind: 'level_up', stat: s.stat, date, payload: { level: s.level }, sendAfter: now });
  }
  if (prevOverallLevel !== null && result.overall.level > prevOverallLevel) {
    out.push({ kind: 'overall_level_up', stat: null, date, payload: { level: result.overall.level }, sendAfter: now });
  }
  for (const s of result.stats) {
    const p = before.get(s.stat);
    if (p && s.fading && !p.fading && s.lastXpDate) {
      out.push({ kind: 'fading', stat: s.stat, date, payload: { idleDays: idleDays(s.lastXpDate, date) }, sendAfter: now });
    }
  }
  const f = result.days.find((d) => d.date === date)?.forecast;
  if (f && f.score < A.lowForecast) {
    out.push({ kind: 'low_forecast', stat: null, date, payload: { score: f.score, why: f.why }, sendAfter: lowForecastAt(input, date) });
  }
  return out;
}

const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

/** Telegram HTML for one event. */
export function eventText(ev: HuginnEvent): string {
  const p = ev.payload;
  const name = ev.stat ? A.names[ev.stat as StatKey] : '';
  switch (ev.kind) {
    case 'level_up':
      return `${A.icons.level} <b>${name} reached level ${Number(p.level)}</b>`;
    case 'overall_level_up':
      return `${A.icons.overall} <b>Overall level ${Number(p.level)}</b>`;
    case 'fading':
      return `${A.icons.fading} <b>${name} is fading</b> · ${ev.stat ? A.idle[ev.stat] : ''} for ${Number(p.idleDays)} days`;
    case 'low_forecast':
      return `${A.icons.forecast} <b>Tomorrow ≈ ${Number(p.score)}</b> · ${esc(String(p.why ?? ''))}`;
    default:
      return `${A.icons.other} <b>${A.other}</b>`;
  }
}
