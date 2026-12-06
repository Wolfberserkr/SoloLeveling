import { localParts, zonedTime } from '../lifeLogic.ts';
import { HUGINN } from './config.ts';
import type { ComputeResult, HuginnEvent, HuginnInput, StatKey, StatState } from './types.ts';
import { idleDays } from './xp.ts';
import { illnessCheck, illnessText, type Sign } from './insights.ts';

const A = HUGINN.alerts;
const HOUR = 3600000;
const MIN = 60000;

/** 20:00 local on `date`, or `nightLeadHours` before a night shift starting that day if earlier (ms). */
function lowForecastAt(input: HuginnInput, date: string): number {
  let t = zonedTime(date, A.at, input.tz).getTime();
  for (const s of input.shifts) {
    if (s.kind === 'night' && localParts(new Date(s.startsAt), input.tz).date === date) {
      t = Math.min(t, Date.parse(s.startsAt) - A.nightLeadHours * HOUR);
    }
  }
  return t;
}

/** Quiet hours: the wake time of a planned sleep (bedAt ≤ now < wakeAt) `now` falls in, else now. */
function quietUntil(input: HuginnInput): string {
  const t = input.now.getTime();
  for (const p of input.plans) {
    if (!p.bedAt || !p.wakeAt) continue;
    const bed = Date.parse(p.bedAt), wake = Date.parse(p.wakeAt);
    if (bed <= t && t < wake) return new Date(wake).toISOString();
  }
  return input.now.toISOString();
}

/** Events between the previous stored state and this run. First run (`prev` null) → none. */
export function diffEvents(prev: StatState[] | null, prevOverallLevel: number | null, result: ComputeResult, input: HuginnInput): HuginnEvent[] {
  if (!prev) return [];
  const date = result.today;
  const now = quietUntil(input);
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
  // Possible illness: once per health day judged (the event key is that day, not today, so the next day's
  // re-check of the same reading before its own row arrives does not send it again), after any planned sleep.
  const ill = illnessCheck(input.health, date);
  if (ill.status === 'watch' && ill.date) {
    out.push({ kind: 'illness_watch', stat: null, date: ill.date, payload: { signs: ill.signs }, sendAfter: now });
  }
  // Judged only from one cron interval before the send time, so the text is the forecast at send time.
  const f = result.days.find((d) => d.date === date)?.forecast;
  const at = lowForecastAt(input, date);
  if (f && f.score < A.lowForecast && input.now.getTime() >= at - A.cronMinutes * MIN) {
    out.push({
      kind: 'low_forecast', stat: null, date, payload: { score: f.score, why: f.why },
      sendAfter: new Date(Math.max(at, input.now.getTime())).toISOString(),
    });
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
    case 'illness_watch': // plain text, no icon
      return esc(illnessText(Array.isArray(p.signs) ? (p.signs as Sign[]) : []));
    default:
      return `${A.icons.other} <b>${A.other}</b>`;
  }
}
