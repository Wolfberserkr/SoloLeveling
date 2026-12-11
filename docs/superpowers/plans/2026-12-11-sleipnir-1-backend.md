# Sleipnir Step 1: Backend Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Store detailed rides, daily load with fitness/fatigue/form, a display-ready plan week, the shared chat thread
and the Sleipnir settings in Supabase, and expose `chat`, `prefs` and `pull` on the `huginn` edge function.

**Architecture:**
- Pure rules live in `supabase/functions/_shared/sleipnir/` (each takes `today` or its inputs as arguments).
- `compute()` in `_shared/huginn/store.ts` runs a Sleipnir pass that upserts the `sleipnir_*` tables.
- The 3-hourly routine only copies raw Garmin/Strava values into `sleipnir_rides.raw`.
- Chat goes through life-bot's existing `converse()`.

**Tech Stack:** Deno edge functions (TypeScript), Supabase Postgres, vitest (`npm test`), `npm run typecheck`.

**Repo:** `Wolfberserkr/SoloLeveling`. Copy `docs/design_handoff_sleipnir_mtb/` from diamond-ready into this repo's
`docs/` first. Work on a `claude/sleipnir-backend-*` branch and open a PR to `main`. Merging deploys through
`deploy.yml`.

**Spec:** `Wolfberserkr/diamond-ready` → `docs/superpowers/specs/2026-12-11-sleipnir-design.md`

## Global Constraints

- The migration is `supabase/migrations/0043_sleipnir.sql`. Additive only: never alter an existing table's
  columns. New tables use the `sleipnir_` prefix.
- RLS: owner select on every `sleipnir_*` table, like `viking_docs`. The service role writes. The same grants as
  `0041_ride_weather.sql`.
- No `DELETE` statements anywhere; use upserts.
- No emoji in anything this step adds that the app shows: plan titles, notes, the stored Jarvis chat text.
- CTL/ATL: `x_t = x_{t-1} + (load_t − x_{t-1}) / N`, N = 42 and 7, starting at 0 on the first data day;
  `form = ctl − atl`, the same day. Stored to 1 decimal.
- Form label: `> 5` fresh, `−30..5` productive, `< −30` overreaching.
- Zone load factors per minute: Z1 0.6, Z2 0.9, Z3 1.3, Z4 1.9, Z5 2.6.
- Zones are Viking's `ZONES` (`_shared/viking/bikePlan.ts`). A step's zone is the zone holding its HR band midpoint.
  A step with no target is Z2.
- `gymSessionLoad` = 60 per Viking workout doc (config; spec Decision 4).
- The elevation profile has at most 100 points. The routine's raw altitude has at most 500.
- All tunables go in `_shared/sleipnir/config.ts`.

## Review Focus

1. **A ride with raw from Garmin only** (no Strava match yet: no polyline, altitude or segments): `detail` still
   builds, with `polyline: null`, `elevProfile: []`, `segments: []`, and no throw. Test in Task 2.
2. **A segment ridden for the first time** has `deltaS: null`, never `0`. A segment ridden twice on the same day
   compares with the earlier effort only. Test in Task 2.
3. **Days with no load** between rides keep decaying CTL/ATL. The series is continuous with no gaps, even across a
   week without data. Test in Task 3.
4. **Chat retries:** two `chat` calls with the same `clientId` produce one owner row, one Jarvis row and one
   `converse()` call. Test in Task 6.
5. **A plan day whose Garmin DTO is missing** (a rest day, or `vikingGarmin` off) gets `steps: []` and
   `onWatch: false`, with no throw. Test in Task 4.

---

### Task 1: Migration and config

**Files:**
- Create: `supabase/migrations/0043_sleipnir.sql`, `supabase/functions/_shared/sleipnir/config.ts`,
  `supabase/functions/_shared/sleipnir/types.ts`
- Test: `tests/sleipnirTypes.test.ts`

**Interfaces (produces):**
```ts
// types.ts
export type Zone = 1 | 2 | 3 | 4 | 5;
export type RideRaw = { name?: string; startedAt?: string; distanceM?: number; movingS?: number; elevGainM?: number;
  avgHr?: number; maxHr?: number; load?: number; te?: number; zoneS?: number[]; stravaId?: string; stravaUrl?: string;
  polyline?: string; altitude?: number[]; efforts?: { segmentId: string; name: string; distanceM: number; elapsedS: number; prRank: number | null; komRank: number | null }[] };
export type Segment = { id: string; name: string; distanceM: number; elapsedS: number; prRank: number | null; komRank: number | null; deltaS: number | null };
export type RideDetail = { title: string; startedAt: string | null; distanceM: number | null; movingS: number | null; elevGainM: number | null;
  avgHr: number | null; maxHr: number | null; load: number | null; te: number | null; zoneS: number[]; polyline: string | null;
  elevProfile: number[]; segments: Segment[]; bestSegmentIdx: number | null; jarvisNote: string; stravaUrl: string | null };
export type LoadDay = { date: string; rideLoad: number; gymLoad: number; load: number; ctl: number; atl: number; form: number };
export type FormLabel = 'fresh' | 'productive' | 'overreaching';
export type PlanStep = { name: string; sec: number; zone: Zone; lo: number | null; hi: number | null; kind: 'warmup' | 'interval' | 'recovery' | 'cooldown'; rep: number | null; reps: number | null };
export type PlanExercise = { name: string; sets: number; reps: number; kg: number | null; note: string };
export type PlanDayData = { kind: 'ride' | 'gym' | 'rest'; title: string; subtitle: string; minutes: number; code: string | null;
  moved: { from: string; reason: string } | null; steps: PlanStep[]; exercises: PlanExercise[]; estLoad: number;
  onWatch: boolean; done: { rideId?: string; workout?: string } | null;
  phase: { key: string; name: string; week: number; weeks: number; phases: { key: string; name: string; weeks: number }[] } };
```
- `config.ts`: `export const SLEIPNIR = { ctlDays: 42, atlDays: 7, gymSessionLoad: 60, zoneFactor: [0.6, 0.9, 1.3, 1.9, 2.6], elevPoints: 100, rawAltitudeMax: 500, pullCooldownMin: 15, form: { fresh: 5, overreaching: -30 } } as const;`
- The migration creates the five tables exactly as the spec's "Tables" section lists them, including
  `sleipnir_prefs.pulled_at`. It adds `sleipnir_chat` to `supabase_realtime` with
  `alter publication supabase_realtime add table public.sleipnir_chat;`.

- [ ] **Step 1: Write `tests/sleipnirTypes.test.ts`** asserting `SLEIPNIR.zoneFactor.length === 5`,
  `SLEIPNIR.ctlDays === 42` and `SLEIPNIR.atlDays === 7`, and that the migration file text contains each of the five
  `create table public.sleipnir_` statements and no `delete from`.
- [ ] **Step 2: Run** `npx vitest run tests/sleipnirTypes.test.ts`. Expected: FAIL (module missing).
- [ ] **Step 3: Implement** the three files.
- [ ] **Step 4: Run** `npm test` and `npm run typecheck`. Expected: PASS, no errors.
- [ ] **Step 5: Commit** `feat(sleipnir): tables, types and config`.

### Task 2: Ride detail from raw

**Files:**
- Create: `supabase/functions/_shared/sleipnir/rides.ts`
- Test: `tests/sleipnirRides.test.ts`

**Interfaces:**
- Consumes: Task 1 types and config.
- Produces:
  - `downsample(values: number[], max: number): number[]`: keeps the first and last values; returns `values` when
    `length <= max`.
  - `rideDetail(raw: RideRaw, earlier: { startedAt: string; segments: Segment[] }[], recentLoads: number[]): RideDetail`.
    `earlier` holds rides that started before this one. `recentLoads` holds the ride loads of the 28 days before it.
  - `rideNote(d: RideDetail, meanLoad28: number | null): string`.

- [ ] **Step 1: Write the failing tests:**
  - `downsample` of 500 points to 100 gives 100 points with the same first and last values; 80 points stay 80.
  - `rideDetail`, full raw: copies the numbers; `zoneS` has length 5; `elevProfile.length <= 100`.
  - **Review focus 1:** raw with only Garmin fields gives `polyline null`, `elevProfile []`, `segments []`,
    `bestSegmentIdx null`.
  - **Review focus 2:** a segment with no earlier effort gives `deltaS null`. An earlier best of 300 s with 285 s
    now gives `-15`. The best of several earlier efforts is used.
  - `bestSegmentIdx` points at the PR (`prRank 1`) with the most negative `deltaS`.
  - `rideNote` mentions the Z2 share in percent and the PR count (e.g. `"62% in Z2, load 112 (above your 28-day
    average of 90), 2 PRs."`), and contains no emoji (`/\p{Extended_Pictographic}/u` does not match).
- [ ] **Step 2: Run** `npx vitest run tests/sleipnirRides.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement** `rides.ts`. The title is `raw.name`, else `"Ride"`.
- [ ] **Step 4: Run** `npm test`. Expected: PASS.
- [ ] **Step 5: Commit** `feat(sleipnir): ride detail, segments and note`.

### Task 3: Daily load, CTL, ATL and form

**Files:**
- Create: `supabase/functions/_shared/sleipnir/load.ts`
- Test: `tests/sleipnirLoad.test.ts`

**Interfaces (produces):**
- `dailyLoads(rides: { date: string; load: number | null }[], workouts: { date: string }[], from: string, today: string): LoadDay[]`:
  one entry per date from `from` to `today` inclusive, oldest first.
- `formLabel(form: number): FormLabel`
- `formLine(day: LoadDay): string`, e.g. `"Form −13 (productive)"`, with a U+2212 minus.

- [ ] **Step 1: Write the failing tests:**
  - a constant daily load of 100 for 200 days gives a CTL within 1 of 100, and form near 0;
  - one ride of load 140 on day 0 gives day-0 `atl = 20` and `ctl = 3.3` (1 decimal);
  - **Review focus 3:** a 10-day gap with no data still yields 10 entries with decaying CTL/ATL;
  - two Viking workouts on the same date give `gymLoad 120`;
  - `formLabel(6) == 'fresh'`, `formLabel(5) == 'productive'`, `formLabel(-30) == 'productive'`,
    `formLabel(-30.1) == 'overreaching'`;
  - `formLine` gives `"Form −13 (productive)"` for form −13.2.
- [ ] **Step 2: Run** `npx vitest run tests/sleipnirLoad.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement** `load.ts`.
- [ ] **Step 4: Run** `npm test`. Expected: PASS.
- [ ] **Step 5: Commit** `feat(sleipnir): daily load, fitness, fatigue and form`.

### Task 4: Display-ready plan days

**Files:**
- Create: `supabase/functions/_shared/sleipnir/plan.ts`
- Test: `tests/sleipnirPlan.test.ts` (fixtures: a `plan/current` with an H1 ride, a UA gym day and a rest day;
  build the DTO with `buildRideWorkout` from `_shared/viking/garmin.ts`)

**Interfaces:**
- Consumes: `PlanCurrent`, `PlanDay` (`_shared/viking/planner.ts`); `ZONES`, `RIDES`, `BIKE_PHASES`
  (`bikePlan.ts`); `SESS`, `PHASES` (`data.ts`); `GarminDto` (`garmin.ts`).
- Produces:
  - `dtoSteps(dto: GarminDto | undefined, code: string | null): PlanStep[]`: repeat groups are expanded in order,
    and `rep`/`reps` are set on the expanded steps. Step names: warmup "Warm-up", cooldown "Cool-down", recovery
    "Easy", interval "Climb" (H1), "Sprint" (H3), "Trail" (H2), else "Steady".
  - `zoneFor(lo: number | null, hi: number | null): Zone`
  - `estLoad(steps: PlanStep[]): number`
  - `planDayData(day: PlanDay, cur: PlanCurrent, garmin: Record<string, { hash: string }>, done: { rideId?: string; workout?: string } | null): PlanDayData`

- [ ] **Step 1: Write the failing tests:**
  - an H1 week-1 phase-1 DTO gives a Z2 "Warm-up" of 900 s, then 4 × ("Climb" Z4 180 s, "Easy" 210 s) with `rep`
    1..4 and `reps` 4, then a Z2 "Cool-down" of 600 s;
  - `zoneFor(151, 167) == 4`, `zoneFor(null, null) == 2`, `zoneFor(115, 135) == 2`;
  - `estLoad` of 60 min in Z2 = 54;
  - the gym day gives `exercises[0].name == 'Barbell bench press'` with `sets`/`reps`/`kg` from `targets.bench`;
  - **Review focus 5:** the rest day gives `steps []`, `exercises []`, `onWatch false`;
  - `onWatch` is true only when the `plan/garmin[date].hash` equals `day.garmin.hash`;
  - a day with `ride.from` gives `moved {from, reason}`;
  - `phase.phases` lists the five Viking phases in order, with their week counts.
- [ ] **Step 2: Run** `npx vitest run tests/sleipnirPlan.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement** `plan.ts`. Titles: rides use `RIDES[code].n` ("Hill repeats"), and the subtitle is
  `RIDES[code].where`. Gym days use `SESS[session].n` and `SESS[session].sub`. Rest days use "Rest" with an empty
  subtitle.
- [ ] **Step 4: Run** `npm test` and `npm run typecheck`. Expected: PASS.
- [ ] **Step 5: Commit** `feat(sleipnir): display-ready plan days`.

### Task 5: Compute pass and briefing line

**Files:**
- Create: `supabase/functions/_shared/sleipnir/store.ts`
- Modify:
  - `supabase/functions/_shared/huginn/store.ts`: call `sleipnirCompute(db, owner, now)` at the end of `compute()`,
    inside its own try/catch, so that a Sleipnir failure never fails Huginn.
  - `supabase/functions/_shared/huginn/types.ts` and the code that builds `metrics`: add `deepMin`, `remMin`,
    `lightMin`, `awakeMin`, `sleepStart` and `sleepEnd` from `life_health`.
  - `supabase/functions/life-bot/tick.ts`: `basicBriefing` adds `formLine` after the Train line.
  - `life/routines/sync.md` §8: the routine's briefing includes the same form line in plain text.
- Test: `tests/sleipnirStore.test.ts` (a hand-rolled `db` stub in the style of `tests/huginnStore.test.ts`)

**Interfaces:**
- Consumes: Tasks 2–4.
- Produces: `sleipnirCompute(db: Db, owner: Owner, now: Date): Promise<{ rides: number; days: number }>`. It
  upserts:
  - `sleipnir_rides.detail` (and `computed_at`) for every row with `raw`;
  - `sleipnir_daily_load` from the first ride or workout date to today;
  - `sleipnir_plan` for the Monday of the current week .. +13 days, from `plan/current`, `plan/garmin` and the done
    docs. Past days come from the existing rows, so a day already shown is kept.

- [ ] **Step 1: Write the failing tests:**
  - running it twice over the same data gives identical upserts;
  - a missing `plan/current` writes no plan rows and doesn't throw;
  - metrics carry `deepMin` when `life_health` has it.
- [ ] **Step 2: Run.** Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** `npm test` and `npm run typecheck`. Expected: PASS.
- [ ] **Step 5: Commit** `feat(sleipnir): compute pass, sleep stages in metrics, form in the briefing`.

### Task 6: `chat`, `prefs` and `pull` actions; one thread with Telegram

**Files:**
- Create: `supabase/functions/_shared/sleipnir/chat.ts`, `supabase/functions/_shared/sleipnir/pull.ts`,
  `supabase/functions/life-bot/memory.ts`
- Modify:
  - `supabase/functions/huginn/index.ts`: the three actions, all owner JWT only (403 via cron).
  - `supabase/functions/life-bot/index.ts`: move `remember()` into a new exported `life-bot/memory.ts`
    (`remember(db, userId, userText, reply, source: 'telegram' | 'app')`), so that `huginn` can import it, as it
    already imports `mergeDoc` from life-bot. It writes `life_messages` as today. For `source 'telegram'` it also
    inserts both messages into `sleipnir_chat`. A failure there is logged and doesn't break the reply.
- Test: `tests/sleipnirChat.test.ts`, `tests/sleipnirPull.test.ts`

**Interfaces (produces):**
- `stripEmoji(text: string): string`: removes `\p{Extended_Pictographic}` and variation selectors, and collapses
  doubled spaces.
- `handleChat(deps: { db: Db; owner: Owner; converse: (text: string) => Promise<{ text: string }>; remember: (u: string, r: string) => Promise<void>; now: Date }, text: string, clientId: string): Promise<{ owner: ChatRow; jarvis: ChatRow }>`
  - Text is limited to 1–2000 characters, else `InputError`.
  - When `mirror_telegram` is on, it inserts one `life_outbox` row:
    `kind 'sleipnir_chat'`, `text '<i>From the app</i>\n<b>You:</b> …\n<b>Jarvis:</b> …'` (HTML-escaped).
- `type ChatRow = { id: number; role: 'owner' | 'jarvis'; text: string; source: 'app' | 'telegram'; client_id: string | null; status: 'ok' | 'failed'; created_at: string }`
- `nextRunAt(now: Date, tz: string): string`: the next local time at minute 9 of an hour h with h ≡ 1 (mod 3)
  (01:09, 04:09, …, 22:09), as an ISO instant.
- `handlePull(deps: { db: Db; owner: Owner; fetch: typeof fetch; env: (k: string) => string | undefined; now: Date }): Promise<{ fired: boolean; nextRunAt: string }>`
- `prefs` action: validates `units ∈ {km, mi}` and the booleans, upserts, and returns the row.

- [ ] **Step 1: Write the failing tests:**
  - **Review focus 4:** two `handleChat` calls with the same `clientId` produce one `converse` call and return the
    same rows;
  - a `converse` throw marks the owner row `failed` and rethrows;
  - with the mirror off there is no outbox row; with it on, one row, HTML-escaped;
  - `stripEmoji('Nice ride 🚵 today')` gives `'Nice ride today'`;
  - `nextRunAt` at 11:30 Aruba gives 13:09 the same day, and at 22:30 gives 01:09 the next day;
  - `handlePull` with no secrets returns `fired false` and makes no fetch; with secrets set, it makes one POST with
    `Authorization: Bearer <token>`; a second call within 15 min doesn't fetch.
- [ ] **Step 2: Run.** Expected: FAIL.
- [ ] **Step 3: Implement.** The `huginn` actions run `compute()` after `pull`. Update the comment block at the
  top of `huginn/index.ts`.
- [ ] **Step 4: Run** `npm test` and `npm run typecheck`. Expected: PASS.
- [ ] **Step 5: Commit** `feat(sleipnir): chat, prefs and pull actions; Telegram chat mirrored into the thread`.

### Task 7: Routine copies raw ride data

**Files:**
- Modify: `life/routines/sync.md` §7 (leave `life/routines/previous/` alone)
- Test: none (routine prose). Checked by Task 8's manual run.

- [ ] **Step 1: Add a bullet after the `rides` bullet** that tells the routine:
  - Upsert `sleipnir_rides (user_id, ride_id, local_date, raw)` with
    `raw = sleipnir_rides.raw || excluded.raw, updated_at = now()`.
  - The `raw` keys are exactly those in `RideRaw` (Task 1), copied from `get_activity`,
    `get_activity_hr_in_timezones` and, when the Strava tools return them, the matching Strava activity's
    `summary_polyline`, altitude stream (at most 500 points) and segment efforts.
  - Never compute or guess a value; leave a missing one out.
- [ ] **Step 2: Commit** `docs(routine): copy raw ride detail for Sleipnir`.

### Task 8: Deploy check

- [ ] **Step 1:** Push the branch, open the PR to `main`, and wait for CI (tests, typecheck, deno check) to be
  green.
- [ ] **Step 2:** After the owner merges, check through the Supabase connector that the five tables exist and that
  `select count(*) from sleipnir_daily_load` is above 0 after the next 30-minute compute.
- [ ] **Step 3:** After the next routine run, check that at least one `sleipnir_rides` row has `raw` and `detail`.
  Report any field the Strava tools could not supply (spec Decision 5).
