// All tunable numbers for Huginn live here; later tasks fill this in.
export const HUGINN = {
  checklist: {
    waterL: 3.5,
    labels: { water: 'Water', protein: 'Protein', supps: 'Supplements', weigh: 'Weigh in', steps: 'Steps' },
    /**
     * Auto-ticked from Garmin steps against the owner's `stepTarget` setting (the same goal as the bot's evening
     * steps nudge). Only on days from `since`, so replayed history keeps its checklists and XP.
     */
    steps: { since: '2026-12-05' },
  },
  days: { windowHours: 36 },
  readiness: {
    weights: { hrv: 0.25, rhr: 0.15, sleepH: 0.20, sleepScore: 0.15, bodyBattery: 0.15, sleepStress: 0.10 },
    baselineDays: 30,
    minBaselineDays: 14,
    sdFloor: 1,
    zMid: 50,
    zScale: 15,
    sleepStressSlope: 2,
    bands: { ready: 75, moderate: 50 },
    caps: { hrvStatus: { statuses: ['LOW', 'UNBALANCED'], max: 60 }, sleepStress: { min: 30, max: 74 } },
    load: {
      gym: { yesterday: 8, twoDaysAgo: 4 },
      hardRide: { yesterday: 8, twoDaysAgo: 4 },
      easyRide: { yesterday: 3, twoDaysAgo: 1.5 },
      /** A ride whose training `load` is above `over` adds these on top of its easy/hard points. */
      rideLoad: { over: 150, yesterday: 4, twoDaysAgo: 2 },
      maxPenalty: 15,
      /** Yesterday's points at or above this read "heavy training yesterday"; below, "recent training load". */
      heavyPts: 8,
    },
    why: { max: 3, minDeviation: 10, loadScale: 4, capDeviation: 100 },
  },
  forecast: {
    baseWeights: { today: 0.6, week: 0.4 },
    hrv: { minPoints: 3, up: 3, down: -3 },
    /** 7-day resting-HR direction: rising is bad. */
    rhr: { minPoints: 3, up: -2, down: 2 },
    /** 7-day sleep-hours direction: falling is bad. */
    sleep: { minPoints: 3, up: 2, down: -2 },
    sleepPerHourShort: -6,
    load: { legs: -8, upper: -5, hardRide: -8, deloadFactor: 0.5 },
    nightShift: -5,
    whyMax: 2,
    steady: 'steady',
    words: {
      nightShift: 'night shift', legs: 'heavy legs today', upper: 'upper body today', hardRide: 'hard ride today',
      shortSleep: 'short sleep planned', hrvUp: 'HRV trending up', hrvDown: 'HRV trending down',
      rhrUp: 'resting HR rising', rhrDown: 'resting HR falling', sleepUp: 'sleep trending up', sleepDown: 'sleep trending down',
    },
  },
  xp: {
    str: { session: 40, pr: 20 },
    end: { z2PerMin: 1, easyZ2Factor: 0.5, ride: 15, bench: 40 },
    /** HRV XP: hrvStatus in `hrvStatuses` (Garmin's balanced range), or HRV ≥ the 30-day mean once the baseline is ready. */
    rec: { sleep: 15, hrv: 10, hrvStatuses: ['BALANCED'], calmSleep: 5, calmSleepStressBelow: 20 },
    dis: { cycleDone: 20, checklist: 10, checklistMin: 0.8, deloadWeek: 15 },
    /** waist: per ISO week with at least one waist entry. */
    phy: { weighIn: 25, toward: 20, checkpoint: 100, waist: 10 },
    ord: { task: 10 },
  },
  levels: { k: { str: 25, end: 25, rec: 25, dis: 25, phy: 25, ord: 25 }, max: 100, etaDays: 14 },
  decay: { idleDays: { str: 7, end: 7, rec: 7, dis: 7, phy: 14, ord: 7 }, rate: 0.01 },
  replay: { maxDays: 400 },
  alerts: {
    at: '20:00',
    lowForecast: 50,
    nightLeadHours: 2,
    /** The compute cron interval: a low-forecast alert is judged once now is within this of its send time. */
    cronMinutes: 30,
    names: { str: 'Strength', end: 'Endurance', rec: 'Recovery', dis: 'Discipline', phy: 'Physique', ord: 'Order' },
    idle: { str: 'no gym sessions', end: 'no rides', rec: 'no restful nights', dis: 'no plan days done', phy: 'no weigh-ins', ord: 'no tasks done' },
    icons: { level: '🛡', overall: '👑', fading: '🍂', forecast: '🌙', other: '🪶' },
    /** Line for an event kind this version doesn't know (e.g. a row written by a newer one). */
    other: 'Huginn update',
  },
  /** Weigh-ins uploaded from the phone (Health Connect). */
  /** Dates outside [today − maxPastDays, today + maxFutureDays] are dropped. */
  weights: { minKg: 20, maxKg: 400, maxBatch: 1000, maxFutureDays: 1, maxPastDays: 400 },
  /** Database paging and write batch sizes for the edge function; huginn_days rows rewritten per run after the first. */
  store: { page: 1000, chunk: 500, writeDays: 30 },
} as const;
