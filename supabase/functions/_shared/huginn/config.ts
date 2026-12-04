// All tunable numbers for Huginn live here; later tasks fill this in.
export const HUGINN = {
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
      maxPenalty: 15,
      heavyPts: 8,
    },
    why: { max: 3, minDeviation: 10, loadScale: 4, capDeviation: 100 },
  },
} as const;
