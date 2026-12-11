// Sleipnir data shapes. jsonb contents are camelCase; the app decodes the same names.

export type Zone = 1 | 2 | 3 | 4 | 5;

/** One Strava segment effort as the routine copies it. */
export type RawEffort = {
  segmentId: string;
  name: string;
  distanceM: number;
  elapsedS: number;
  prRank: number | null;
  komRank: number | null;
};

/** What the Jarvis routine copies into sleipnir_rides.raw: tool values, never computed. */
export type RideRaw = {
  name?: string;
  startedAt?: string;
  distanceM?: number;
  movingS?: number;
  elevGainM?: number;
  avgHr?: number;
  maxHr?: number;
  load?: number;
  te?: number;
  zoneS?: number[];
  stravaId?: string;
  stravaUrl?: string;
  polyline?: string;
  altitude?: number[];
  efforts?: RawEffort[];
};

export type Segment = {
  id: string;
  name: string;
  distanceM: number;
  elapsedS: number;
  prRank: number | null;
  komRank: number | null;
  /** Elapsed minus the best earlier effort on the same segment; null on a first ride of it. */
  deltaS: number | null;
};

export type RideDetail = {
  title: string;
  startedAt: string | null;
  distanceM: number | null;
  movingS: number | null;
  elevGainM: number | null;
  avgHr: number | null;
  maxHr: number | null;
  load: number | null;
  te: number | null;
  zoneS: number[];
  polyline: string | null;
  elevProfile: number[];
  segments: Segment[];
  bestSegmentIdx: number | null;
  jarvisNote: string;
  stravaUrl: string | null;
};

export type LoadDay = { date: string; rideLoad: number; gymLoad: number; load: number; ctl: number; atl: number; form: number };

export type FormLabel = 'fresh' | 'productive' | 'overreaching';

export type PlanStep = {
  name: string;
  sec: number;
  zone: Zone;
  lo: number | null;
  hi: number | null;
  kind: 'warmup' | 'interval' | 'recovery' | 'cooldown';
  rep: number | null;
  reps: number | null;
};

export type PlanExercise = { name: string; sets: number; reps: number; kg: number | null; note: string };

export type PlanPhase = { key: string; name: string; week: number; weeks: number; phases: { key: string; name: string; weeks: number }[] };

export type PlanDayData = {
  kind: 'ride' | 'gym' | 'rest';
  title: string;
  subtitle: string;
  minutes: number;
  code: string | null;
  moved: { from: string; reason: string } | null;
  steps: PlanStep[];
  exercises: PlanExercise[];
  estLoad: number;
  onWatch: boolean;
  done: { rideId?: string; workout?: string } | null;
  phase: PlanPhase;
};
