import { describe, expect, it } from 'vitest';
import {
  advanceDue, billsToFlag, budgetStatus, categorise, DEFAULT_PREFS, formatMoney, isConfidentQuickLog, isDue,
  addDays as addDaysT, localParts, parseQuickLog, planDay, readPrefs, shiftKind, caffeineLine, stepsNudge, toAwgMinor, windDownAt, zonedTime, hhmm,
} from '../supabase/functions/_shared/lifeLogic';

const TZ = 'America/Aruba'; // UTC-4, no DST
const at = (date: string, time: string) => zonedTime(date, time, TZ);
const shift = (date: string, start: string, end: string, endDate = date) => ({ startsAt: at(date, start), endsAt: at(endDate, end) });

describe('money', () => {
  it('converts USD to AWG at the 1.79 peg', () => {
    expect(toAwgMinor(-1000, 'USD')).toBe(-1790);
    expect(toAwgMinor(2500, 'AWG')).toBe(2500);
    expect(toAwgMinor(100, 'EUR')).toBeNull();
  });

  it('formats both currencies', () => {
    expect(formatMoney(-2550, 'AWG')).toBe('-ƒ25.50');
    expect(formatMoney(1200, 'USD')).toBe('$12.00');
  });

  it('parses one-line spends', () => {
    expect(parseQuickLog('25 lunch')).toEqual({ amountMinor: -2500, currency: 'AWG', description: 'lunch', category: 'dining' });
    expect(parseQuickLog('$12.50 netflix')).toMatchObject({ amountMinor: -1250, currency: 'USD', category: 'subscriptions' });
    expect(parseQuickLog('usd 40 gas')).toMatchObject({ amountMinor: -4000, currency: 'USD', category: 'fuel' });
    expect(parseQuickLog('40usd gas')).toMatchObject({ amountMinor: -4000, currency: 'USD' });
    expect(parseQuickLog('afl 30,5 groceries')).toMatchObject({ amountMinor: -3050, currency: 'AWG', category: 'groceries' });
    expect(parseQuickLog('+2500 salary')).toMatchObject({ amountMinor: 250000, category: 'income' });
    expect(parseQuickLog('+300 sold old bike')).toMatchObject({ amountMinor: 30000 });
  });

  it('refuses things that are not spends', () => {
    expect(parseQuickLog('25')).toBeNull();
    expect(parseQuickLog('what did I spend?')).toBeNull();
    expect(parseQuickLog('0 lunch')).toBeNull();
  });

  it('only fast-paths unmistakable money lines', () => {
    const t = '3 things I need to do today';
    expect(isConfidentQuickLog(t, parseQuickLog(t))).toBe(false);
    expect(isConfidentQuickLog('25 lunch', parseQuickLog('25 lunch'))).toBe(true);
    expect(isConfidentQuickLog('15 stuff', parseQuickLog('15 stuff'))).toBe(false);
    expect(isConfidentQuickLog('$15 stuff', parseQuickLog('$15 stuff'))).toBe(true);
  });

  it('categorises on word boundaries', () => {
    expect(categorise('Las Vegas trip')).toBe('uncategorised'); // not "gas"
    expect(categorise('bowling night')).toBe('uncategorised');  // not groceries
    expect(categorise('Valero station')).toBe('fuel');
    expect(categorise('SETAR mobile')).toBe('utilities');
  });

  it('grades budgets at 80% and 100%', () => {
    expect(budgetStatus(7900, 10000).level).toBe('ok');
    expect(budgetStatus(8000, 10000)).toEqual({ pct: 80, level: 'warn' });
    expect(budgetStatus(10500, 10000).level).toBe('over');
  });

  it('advances due dates and clamps month ends', () => {
    expect(advanceDue('2026-01-31', 'monthly')).toBe('2026-02-28');
    expect(advanceDue('2026-11-15', 'quarterly')).toBe('2027-02-15');
    expect(advanceDue('2028-02-29', 'yearly')).toBe('2029-02-28');
    expect(advanceDue('2026-12-29', 'weekly')).toBe('2027-01-05');
    expect(advanceDue('2026-12-29', 'once')).toBeNull();
  });

  it('flags bills 3 days, 1 day and on the day, plus overdue non-autopay', () => {
    const bills = [
      { name: 'rent', next_due: '2026-11-15', amount_minor: 100000, currency: 'AWG', autopay: false },
      { name: 'netflix', next_due: '2026-11-14', amount_minor: 1500, currency: 'USD', autopay: true },
      { name: 'elmar', next_due: '2026-11-10', amount_minor: 20000, currency: 'AWG', autopay: false },
      { name: 'gym', next_due: '2026-11-10', amount_minor: 5000, currency: 'AWG', autopay: true },
      { name: 'web', next_due: '2026-11-14', amount_minor: 5000, currency: 'AWG', autopay: false },
    ];
    expect(billsToFlag(bills, '2026-11-12').map((b) => b.name)).toEqual(['elmar', 'rent']);
    // Overdue and unpaid keeps nagging daily until it's marked paid.
    expect(billsToFlag(bills, '2026-11-13').map((b) => b.name)).toEqual(['elmar', 'netflix', 'web']);
  });
});

describe('time', () => {
  it('converts local wall clock to UTC', () => {
    expect(at('2026-11-12', '05:00').toISOString()).toBe('2026-11-12T09:00:00.000Z');
    expect(localParts(new Date('2026-11-13T02:30:00Z'), TZ)).toMatchObject({ date: '2026-11-12', hour: 22, minute: 30 });
  });

  it('handles DST zones', () => {
    // Amsterdam switches on 2026-03-29: 01:00 UTC offset before, 02:00 after.
    expect(zonedTime('2026-03-28', '09:00', 'Europe/Amsterdam').toISOString()).toBe('2026-03-28T08:00:00.000Z');
    expect(zonedTime('2026-03-30', '09:00', 'Europe/Amsterdam').toISOString()).toBe('2026-03-30T07:00:00.000Z');
  });

  it('classifies the three shifts from the bike plan', () => {
    expect(shiftKind(at('2026-11-12', '05:00'), TZ)).toBe('morning');
    expect(shiftKind(at('2026-11-12', '13:00'), TZ)).toBe('mid');
    expect(shiftKind(at('2026-11-12', '21:00'), TZ)).toBe('night');
  });

  it('isDue opens at the time and closes after the slack', () => {
    const t = at('2026-11-12', '20:00');
    expect(isDue(t, new Date(t.getTime() - 60000))).toBe(false);
    expect(isDue(t, t)).toBe(true);
    expect(isDue(t, new Date(t.getTime() + 19 * 60000))).toBe(true);
    expect(isDue(t, new Date(t.getTime() + 20 * 60000))).toBe(false);
  });
});

describe('day plan', () => {
  const P = DEFAULT_PREFS;

  it('morning shift: wake 90 min before, 8 h sleep before that, brief 30 min before leaving', () => {
    const p = planDay('2026-11-12', shift('2026-11-12', '05:00', '14:00'), undefined, P, TZ);
    expect(p.kind).toBe('morning');
    expect(hhmm(p.wakeAt, TZ)).toBe('03:30');
    expect(hhmm(p.bedAt, TZ)).toBe('19:30');
    expect(hhmm(p.briefingAt, TZ)).toBe('04:30');
    expect(p.trainWindow).toBe('16:30–18:30'); // matches the bike plan's window
    expect(hhmm(windDownAt(p, P), TZ)).toBe('18:45');
  });

  it('mid shift after a late shift sleeps in', () => {
    const prev = shift('2026-11-11', '13:00', '22:00');
    const p = planDay('2026-11-12', shift('2026-11-12', '13:00', '22:00'), prev, P, TZ);
    expect(p.kind).toBe('mid');
    expect(hhmm(p.bedAt, TZ)).toBe('23:30');
    expect(hhmm(p.wakeAt, TZ)).toBe('07:30');
    expect(hhmm(p.briefingAt, TZ)).toBe('08:30');
  });

  it('mid shift never lets you wake too close to leaving', () => {
    const prefs = readPrefs({ offDayWake: '11:00' });
    const p = planDay('2026-11-12', shift('2026-11-12', '13:00', '22:00'), undefined, prefs, TZ);
    expect(hhmm(p.wakeAt, TZ)).toBe('09:30'); // 13:00 − 90 min prep − 2 h
  });

  it('first night shift gets an afternoon nap', () => {
    const p = planDay('2026-11-12', shift('2026-11-12', '21:00', '05:00', '2026-11-13'), undefined, P, TZ);
    expect(p.kind).toBe('night');
    expect(hhmm(p.napFrom!, TZ)).toBe('15:00');
    expect(hhmm(p.napTo!, TZ)).toBe('17:30');
  });

  it('back-to-back nights sleep straight after the shift', () => {
    const prev = shift('2026-11-11', '21:00', '05:00', '2026-11-12');
    const p = planDay('2026-11-12', shift('2026-11-12', '21:00', '05:00', '2026-11-13'), prev, P, TZ);
    expect(hhmm(p.bedAt, TZ)).toBe('06:00');
    expect(hhmm(p.wakeAt, TZ)).toBe('13:00');
    // Exactly 8 h between waking and the shift: a 90-minute nap ending 3 h before it.
    expect(hhmm(p.napFrom!, TZ)).toBe('16:30');
    expect(hhmm(p.napTo!, TZ)).toBe('18:00');
  });

  it('back-to-back night after a double gets a 90-minute nap', () => {
    const prev = shift('2026-12-06', '13:00', '03:30', '2026-12-07');
    const p = planDay('2026-12-07', shift('2026-12-07', '21:00', '05:00', '2026-12-08'), prev, P, TZ);
    expect(hhmm(p.bedAt, TZ)).toBe('04:30');
    expect(hhmm(p.wakeAt, TZ)).toBe('11:30');
    expect(hhmm(p.napFrom!, TZ)).toBe('16:30');
    expect(hhmm(p.napTo!, TZ)).toBe('18:00');
  });

  it('no extra nap when the gap is under 8 h', () => {
    const prev = shift('2026-11-11', '21:00', '05:00', '2026-11-12');
    const p = planDay('2026-11-12', shift('2026-11-12', '21:00', '05:00', '2026-11-13'), prev, readPrefs({ sleepHours: 10 }), TZ);
    expect(hhmm(p.wakeAt, TZ)).toBe('15:00');
    expect(p.napFrom).toBeUndefined();
  });

  it('caffeine cut-off is 6 h before bed by default', () => {
    const morning = shift('2026-11-12', '05:00', '14:00');
    expect(hhmm(planDay('2026-11-12', morning, undefined, P, TZ).caffeineBy, TZ)).toBe('13:30');
    expect(hhmm(planDay('2026-11-12', morning, undefined, readPrefs({ caffeineCutoffHours: 8 }), TZ).caffeineBy, TZ)).toBe('11:30');
    expect(hhmm(planDay('2026-11-12', morning, undefined, readPrefs({ caffeineCutoffHours: 20 }), TZ).caffeineBy, TZ)).toBe('13:30');
  });

  it('every kind of day has a caffeine cut-off', () => {
    const prev = shift('2026-11-11', '21:00', '05:00', '2026-11-12');
    expect(hhmm(planDay('2026-11-12', undefined, prev, P, TZ).caffeineBy, TZ)).toBe('00:00'); // anchor sleep 06:00
    expect(hhmm(planDay('2026-11-14', undefined, undefined, P, TZ).caffeineBy, TZ)).toBe('17:30'); // bed 23:30
  });

  it('caffeineLine is plain text for the coming sleep', () => {
    const prev = shift('2026-11-11', '21:00', '05:00', '2026-11-12');
    const line = caffeineLine(planDay('2026-11-12', undefined, prev, P, TZ), TZ);
    expect(line).toBe('Last caffeine 00:00');
    expect(line).not.toMatch(/\p{Extended_Pictographic}/u);
    expect(caffeineLine(undefined, TZ)).toBeNull();
  });

  it('off day after nights: anchor sleep, then easy training only', () => {
    const prev = shift('2026-11-11', '21:00', '05:00', '2026-11-12');
    const p = planDay('2026-11-12', undefined, prev, P, TZ);
    expect(p.kind).toBe('off');
    expect(hhmm(p.bedAt, TZ)).toBe('06:00');
    expect(hhmm(p.wakeAt, TZ)).toBe('11:00');
    expect(p.trainWindow).toMatch(/easy/);
  });

  it('plain off day uses the fixed briefing time', () => {
    const p = planDay('2026-11-14', undefined, shift('2026-11-13', '05:00', '14:00'), P, TZ);
    expect(hhmm(p.wakeAt, TZ)).toBe('07:30');
    expect(hhmm(p.briefingAt, TZ)).toBe('08:30');
  });

  it('readPrefs ignores junk and keeps defaults', () => {
    expect(readPrefs({ sleepHours: 99, offDayWake: '7am', stepTarget: '12000' })).toEqual({ ...DEFAULT_PREFS, stepTarget: 12000 });
    expect(DEFAULT_PREFS.caffeineCutoffHours).toBe(6);
  });
});

describe('nudges', () => {
  it('steps nudge only in the evening, only when well short, never at work', () => {
    expect(stepsNudge(4000, 10000, 18, false)).toMatch(/6,000 short/);
    expect(stepsNudge(4000, 10000, 14, false)).toBeNull();
    expect(stepsNudge(7000, 10000, 18, false)).toBeNull();
    expect(stepsNudge(4000, 10000, 18, true)).toBeNull();
    expect(stepsNudge(undefined, 10000, 18, false)).toBeNull();
  });
});

describe('Claude API spend', () => {
  it('prices tokens at list rates in micro-dollars', async () => {
    const { apiCostMicros } = await import('../supabase/functions/_shared/lifeLogic');
    // 10k input × $4 + 2k output × $20 + 50k cache read × $0.20 + 3k cache write × $5
    expect(apiCostMicros({ input: 10_000, output: 2_000, cacheRead: 50_000, cacheWrite: 3_000 }, 'claude-opus-5-5'))
      .toBe(40_000 + 40_000 + 10_000 + 15_000);
    // Unknown models are priced as Opus 5.5, never as free.
    expect(apiCostMicros({ input: 1_000_000, output: 0, cacheRead: 0, cacheWrite: 0 }, 'claude-future-9')).toBe(4_000_000);
  });

  it('renders the briefing line with a warning near the budget', async () => {
    const { apiUsageLine } = await import('../supabase/functions/_shared/lifeLogic');
    expect(apiUsageLine({ yesterdayMsgs: 14, yesterdayUsd: 0.38, monthMsgs: 80, monthUsd: 2.1, budgetUsd: 10, month: 'Nov' }))
      .toBe('🤖 Jarvis API: yesterday 14 msgs · $0.38 · Nov so far $2.10 of $10 (21%)');
    expect(apiUsageLine({ yesterdayMsgs: 0, yesterdayUsd: 0, monthMsgs: 300, monthUsd: 8.5, budgetUsd: 10, month: 'Nov' }))
      .toBe('🤖 Jarvis API: no chat yesterday · Nov so far $8.50 of $10 (85%) 🟠');
    expect(apiUsageLine({ yesterdayMsgs: 1, yesterdayUsd: 0.05, monthMsgs: 400, monthUsd: 12, budgetUsd: 12.5, month: 'Dec' }))
      .toBe('🤖 Jarvis API: yesterday 1 msg · $0.05 · Dec so far $12.00 of $12.50 (96%) 🟠');
  });
});

import { anchoredRemindAt, eventClashes, eventReminders, freeWindows, habitDueToRoll, habitNextBase, listFor, nextOccurrence, parseRecur, recurLabel, TASK_LISTS } from '../supabase/functions/_shared/lifeLogic';

describe('tasks vs events', () => {
  it('maps areas and names to the five lists', () => {
    expect(listFor('grocery')).toBe('Groceries');
    expect(listFor('Errands')).toBe('Errands');
    expect(listFor('household')).toBe('Household');
    expect(listFor('work')).toBe('Work');
    expect(listFor('learning')).toBe('Personal');
    expect(listFor(undefined)).toBe('Personal');
  });

  it('normalises recurrence rules and rejects junk', () => {
    expect(parseRecur('weekly: 3,0,3')).toBe('weekly:0,3');
    expect(parseRecur('monthly:31')).toBe('monthly:31');
    expect(parseRecur('every:14d')).toBe('every:14d');
    expect(parseRecur('weekly:7')).toBeNull();
    expect(parseRecur('fortnightly')).toBeNull();
  });

  it('finds the next occurrence', () => {
    expect(nextOccurrence('2026-11-12', 'daily')).toBe('2026-11-13');
    expect(nextOccurrence('2026-11-12', 'weekly:0')).toBe('2026-11-15'); // Thu → Sun
    expect(nextOccurrence('2026-11-15', 'weekly:0')).toBe('2026-11-22');
    expect(nextOccurrence('2026-11-12', 'weekly:1,4')).toBe('2026-11-16'); // Thu → Mon (not the same Thu)
    expect(nextOccurrence('2026-11-01', 'monthly:1')).toBe('2026-12-01');
    expect(nextOccurrence('2026-11-10', 'monthly:15')).toBe('2026-11-15');
    expect(nextOccurrence('2026-01-31', 'monthly:31')).toBe('2026-02-28');
    expect(nextOccurrence('2026-12-20', 'monthly:5')).toBe('2027-01-05');
    expect(nextOccurrence('2026-11-12', 'every:10d')).toBe('2026-11-22');
  });

  it('labels recurrences for people', () => {
    expect(recurLabel('weekly:0,3')).toBe('every Sun, Wed');
    expect(recurLabel('monthly:1')).toBe('monthly on the 1st');
    expect(recurLabel('monthly:22')).toBe('monthly on the 22nd');
    expect(recurLabel('every:3d')).toBe('every 3 days');
    expect(recurLabel(null)).toBe('');
  });

  it('gives medical appointments a day-before and 2-hour reminder', () => {
    expect(eventReminders('medical')).toEqual([1440, 120]);
    expect(eventReminders('social')).toEqual([60]);
  });

  it('flags shift overlaps, prep time and planned sleep', () => {
    const sh = [{ startsAt: at('2026-11-14', '13:00'), endsAt: at('2026-11-14', '22:00'), label: 'Mid' }];
    const opts = { prepMinutes: 90, travelMinutes: 20, tz: TZ };
    expect(eventClashes({ start: at('2026-11-14', '14:00'), end: at('2026-11-14', '15:00') }, sh, [], opts)[0]).toMatch(/overlaps your Mid shift 13:00–22:00/);
    expect(eventClashes({ start: at('2026-11-14', '11:00'), end: at('2026-11-14', '12:00') }, sh, [], opts)[0]).toMatch(/90 min prep/);
    expect(eventClashes({ start: at('2026-11-14', '09:00'), end: at('2026-11-14', '10:00') }, sh, [], opts)).toEqual([]);
    const plan = { date: '2026-11-15', bedAt: at('2026-11-14', '23:30'), wakeAt: at('2026-11-15', '07:30') };
    expect(eventClashes({ start: at('2026-11-15', '07:00'), end: at('2026-11-15', '08:00') }, [], [plan], opts)[0]).toMatch(/planned sleep \(23:30–07:30\)/);
  });

  it('finds free windows between busy blocks', () => {
    const from = at('2026-11-14', '07:30'), to = at('2026-11-14', '23:30');
    const busy = [{ start: at('2026-11-14', '11:30'), end: at('2026-11-14', '22:00') }, { start: at('2026-11-14', '09:00'), end: at('2026-11-14', '09:20') }];
    const w = freeWindows(from, to, busy, 30).map((x) => [hhmm(x.start, TZ), hhmm(x.end, TZ)]);
    expect(w).toEqual([['07:30', '09:00'], ['09:20', '11:30'], ['22:00', '23:30']]);
  });
});

describe('habits', () => {
  const P = DEFAULT_PREFS;
  const MIN = 60000;

  it('anchoredRemindAt: wake + 15 follows the shift', () => {
    const morning = planDay('2026-11-12', shift('2026-11-12', '05:00', '14:00'), undefined, P, TZ);
    const off = planDay('2026-11-14', undefined, undefined, P, TZ);
    expect(anchoredRemindAt('wake', 15, morning, off, P).getTime()).toBe(morning.wakeAt.getTime() + 15 * MIN);
    expect(anchoredRemindAt('wake', 15, off, morning, P).getTime()).toBe(off.wakeAt.getTime() + 15 * MIN);
  });

  it("anchoredRemindAt: winddown is the end of the due date's waking day", () => {
    const next = (d: string) => planDay(addDaysT(d, 1), undefined, undefined, P, TZ);
    // Day off and a morning-shift day: wind-down lands on the due date itself.
    const offDue = planDay('2026-11-14', undefined, undefined, P, TZ);
    const offNext = next('2026-11-14');
    const r1 = anchoredRemindAt('winddown', 0, offDue, offNext, P);
    expect(r1.getTime()).toBe(windDownAt(offNext, P).getTime());
    expect(localParts(r1, TZ).date).toBe('2026-11-14');
    const mornDue = planDay('2026-11-12', shift('2026-11-12', '05:00', '14:00'), undefined, P, TZ);
    const mornNext = planDay('2026-11-13', shift('2026-11-13', '05:00', '14:00'), undefined, P, TZ);
    const r2 = anchoredRemindAt('winddown', 0, mornDue, mornNext, P);
    expect(r2.getTime()).toBe(windDownAt(mornNext, P).getTime());
    expect(localParts(r2, TZ).date).toBe('2026-11-12');
    // Night shift on the due date: the waking day ends after the shift, on due + 1.
    const night = shift('2026-11-12', '21:00', '05:00', '2026-11-13');
    const nightDue = planDay('2026-11-12', night, undefined, P, TZ);
    const nightNext = planDay('2026-11-13', undefined, night, P, TZ);
    const r3 = anchoredRemindAt('winddown', 0, nightDue, nightNext, P);
    expect(r3.getTime()).toBe(windDownAt(nightNext, P).getTime());
    expect(localParts(r3, TZ).date).toBe('2026-11-13');
    expect(r3.getTime()).toBeGreaterThan(night.endsAt.getTime());
    expect(r3.getTime()).toBeLessThan(nightNext.bedAt.getTime());
  });

  it("habitDueToRoll: a night-shift shutdown isn't rolled at 00:30 the next day, but is 2 h after its reminder fired; anything due before yesterday always rolls", () => {
    const remind = at('2026-11-13', '05:15');
    const t = { due_on: '2026-11-12', remind_at: remind.toISOString(), reminded_at: null as string | null };
    expect(habitDueToRoll(t, '2026-11-13', at('2026-11-13', '00:30'))).toBe(false);
    expect(habitDueToRoll(t, '2026-11-13', at('2026-11-13', '05:20'))).toBe(false);
    const fired = { ...t, reminded_at: remind.toISOString() };
    expect(habitDueToRoll(fired, '2026-11-13', at('2026-11-13', '06:30'))).toBe(false);
    expect(habitDueToRoll(fired, '2026-11-13', at('2026-11-13', '07:15'))).toBe(true);
    // Reminder never fired (6 h past): rolls.
    expect(habitDueToRoll(t, '2026-11-13', at('2026-11-13', '11:30'))).toBe(true);
    // No reminder: rolls once the date has passed; not on its own day.
    const none = { due_on: '2026-11-12', remind_at: null, reminded_at: null };
    expect(habitDueToRoll(none, '2026-11-13', at('2026-11-13', '00:30'))).toBe(true);
    expect(habitDueToRoll(none, '2026-11-12', at('2026-11-12', '23:00'))).toBe(false);
    // Due before yesterday: always, snoozed or not.
    const snoozed = { due_on: '2026-11-11', remind_at: at('2026-11-13', '23:00').toISOString(), reminded_at: null };
    expect(habitDueToRoll(snoozed, '2026-11-13', at('2026-11-13', '00:30'))).toBe(true);
  });

  it('habitNextBase: a daily habit due D, completed at 05:30 on D+1, comes back for D+1', () => {
    expect(nextOccurrence(habitNextBase('2026-11-12', '2026-11-13'), 'daily')).toBe('2026-11-13');
    expect(nextOccurrence(habitNextBase('2026-11-12', '2026-11-12'), 'daily')).toBe('2026-11-13');
    expect(nextOccurrence(habitNextBase('2026-11-12', '2026-11-20'), 'daily')).toBe('2026-11-20');
    expect(habitNextBase('2026-11-15', '2026-11-13')).toBe('2026-11-15'); // ahead of schedule keeps its date
  });

  it('TASK_LISTS includes Habits; listFor("habits") === "Habits"', () => {
    expect(TASK_LISTS).toContain('Habits');
    expect(listFor('habits')).toBe('Habits');
  });
});
