// Sleipnir tunables (spec: diamond-ready docs/superpowers/specs/2026-12-11-sleipnir-design.md).
export const SLEIPNIR = {
  /** Fitness (CTL) and fatigue (ATL) EWMA time constants, in days. */
  ctlDays: 42,
  atlDays: 7,
  /** Load counted for each Viking gym session (Garmin gives strength sessions no load here). */
  gymSessionLoad: 60,
  /** Estimated load per minute in Z1..Z5 (the handoff prototype's factors). */
  zoneFactor: [0.6, 0.9, 1.3, 1.9, 2.6],
  /** Points kept in a ride's elevation profile, and the most the routine copies raw. */
  elevPoints: 100,
  rawAltitudeMax: 500,
  /** Minimum minutes between two routine triggers from the app's Sync now. */
  pullCooldownMin: 15,
  /** A chat message still 'pending' after this long belongs to a call that died; a retry may re-ask. */
  chatPendingMin: 5,
  /** Form above `fresh` is fresh; below `overreaching` is overreaching; else productive. */
  form: { fresh: 5, overreaching: -30 },
  /** Days of daily load the app reads and the plan window (Monday of this week + 13). */
  planDays: 14,
} as const;
