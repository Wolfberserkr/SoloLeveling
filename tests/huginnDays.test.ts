import { describe, expect, it } from 'vitest';
import { currentDay, dayOf } from '../supabase/functions/_shared/huginn/days.ts';
import type { DayPlanRow } from '../supabase/functions/_shared/huginn/types.ts';

const plan = (date: string, wakeAt: string): DayPlanRow => ({ date, wakeAt, bedAt: null, napFrom: null, napTo: null, shiftKind: null });
const plans = [plan('2026-12-04', '2026-12-04T17:00:00Z'), plan('2026-12-05', '2026-12-05T17:00:00Z')];
const TZ = 'America/Aruba';

describe('huginn days', () => {
  it('stays on the previous plan day after midnight until the next wake', () => {
    expect(dayOf(new Date('2026-12-05T05:00:00Z'), plans, TZ)).toBe('2026-12-04');
  });
  it('rolls over at the next wakeAt', () => {
    expect(dayOf(new Date('2026-12-05T17:30:00Z'), plans, TZ)).toBe('2026-12-05');
  });
  it('falls back to local midnight with no plan rows', () => {
    expect(dayOf(new Date('2026-12-05T03:30:00Z'), [], TZ)).toBe('2026-12-04');
  });
  it('falls back when the latest wake is older than 36h', () => {
    expect(dayOf(new Date('2026-12-07T12:00:00Z'), plans, TZ)).toBe('2026-12-07');
  });
  it('currentDay delegates to dayOf', () => {
    expect(currentDay(new Date('2026-12-05T17:30:00Z'), plans, TZ)).toBe('2026-12-05');
  });
});
