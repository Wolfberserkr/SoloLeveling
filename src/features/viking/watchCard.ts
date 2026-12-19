import type { PlanCurrent } from '../../../supabase/functions/_shared/viking/planner.ts';

export * from '../../../supabase/functions/_shared/viking/watchCard.ts';

/** What the card knows: undefined while the first load is in flight, 'offline' when it failed with
 *  nothing loaded yet, null when Jarvis has no plan. */
export type PlanState = PlanCurrent | null | undefined | 'offline';

/** Fold one load of `plan/current` into the card's state. A failed reload keeps the last plan. */
export function nextPlanState(prev: PlanState, res: { data: unknown; error: unknown }): PlanState {
  if (res.error) return prev === undefined || prev === 'offline' ? 'offline' : prev;
  return ((res.data as { data?: PlanCurrent } | null)?.data) ?? null;
}
