import type { VikingData } from '../viking/logic.ts';
import type { PlanCurrent } from '../viking/planner.ts';

export type StatKey = 'str' | 'end' | 'rec' | 'dis' | 'phy' | 'ord';
export const STATS: StatKey[] = ['str', 'end', 'rec', 'dis', 'phy', 'ord'];
export type Band = 'ready' | 'moderate' | 'low';
export type HealthDay = { date: string; hrv?: number; hrvStatus?: string; rhr?: number; resp?: number; sleepH?: number; sleepScore?: number; bodyBattery?: number; sleepStress?: number; steps?: number;
  /** Sleep stages in minutes and the sleep window (UTC ISO), from Garmin via the routine. */
  deepMin?: number; remMin?: number; lightMin?: number; awakeMin?: number; sleepStart?: string; sleepEnd?: string };
export type DayPlanRow = { date: string; wakeAt: string | null; bedAt: string | null; napFrom: string | null; napTo: string | null; shiftKind: string | null };
export type ShiftRow = { startsAt: string; endsAt: string; kind: string };
export type TaskRow = { id: string; title: string; list: string; dueOn: string | null; doneAt: string | null; skippedAt: string | null; recur: string | null };
export type HuginnInput = { tz: string; now: Date; sleepNeedH: number; stepTarget: number; health: HealthDay[]; plans: DayPlanRow[]; shifts: ShiftRow[]; tasks: TaskRow[]; viking: VikingData; planCurrent: PlanCurrent | null };
export type Readiness = { score: number; band: Band; why: string[]; calibrating: boolean };
export type Forecast = { forDate: string; score: number; band: Band; why: string };
export type XpRow = { date: string; stat: StatKey; amount: number; source: string; ref: string };
export type StatState = { stat: StatKey; xp: number; level: number; lastXpDate: string | null; fading: boolean; nextLevelEta: string | null };
export type ChecklistItem = { id: string; group: 'training' | 'fuel' | 'weigh' | 'tasks'; label: string; done: boolean; auto: boolean; tappable: boolean };
export type DayMetrics = {
  hrv?: number; rhr?: number; sleepH?: number; bodyBattery?: number;
  deepMin?: number; remMin?: number; lightMin?: number; awakeMin?: number; sleepStart?: string; sleepEnd?: string;
};
export type DayRow = { date: string; readiness: Readiness | null; forecast: Forecast | null; checklist: ChecklistItem[]; metrics: DayMetrics | null };
export type HuginnEvent = { kind: 'level_up' | 'overall_level_up' | 'fading' | 'low_forecast' | 'illness_watch'; stat: StatKey | null; date: string; payload: Record<string, unknown>; sendAfter: string };
export type ComputeResult = { today: string; days: DayRow[]; xp: XpRow[]; stats: StatState[]; overall: { xp: number; level: number } };
