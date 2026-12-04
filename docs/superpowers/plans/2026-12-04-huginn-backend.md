# Huginn Backend Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Compute readiness, tomorrow's forecast, six character stats with XP and decay, and the daily checklist in Supabase, and expose them to the Huginn Android app and to Jarvis (Telegram).

**Architecture:** Pure TypeScript rules in `supabase/functions/_shared/huginn/` (each takes its inputs, including `today`, as arguments, like THE SYSTEM's Viking rules), wrapped by one edge function `huginn` that loads data with the service role, replays all history deterministically, and upserts the results into `huginn_*` tables. Every run is a full replay, so runs are idempotent and the first run is the "replay your history" start.

**Tech Stack:** Deno edge functions (TypeScript), Supabase Postgres + pg_cron + pg_net, vitest (`npm test`), existing `_shared/viking/*` and `_shared/lifeLogic.ts`.

**Repo:** `Wolfberserkr/SoloLeveling` (THE SYSTEM). Attach it with push access before starting; work on a `claude/huginn-backend-*` branch; open a PR to `main`. Merging deploys it via `.github/workflows/deploy.yml`.

**Spec:** `Wolfberserkr/diamond-ready` → `docs/superpowers/specs/2026-12-04-huginn-design.md`

## Global Constraints

- Existing tables are read-only in schema; new tables are prefixed `huginn_`. Next migration number is `0039` (`supabase/migrations/0039_huginn.sql`). Never a timestamp-named migration.
- Writes into THE SYSTEM's data are limited to: `viking_docs` collections `weights`, `nutrition`, `recovery` (field `supps` only) and `life_tasks.done_at` + `updated_at`. Owner-typed values win on merge.
- A "day" runs from `life_day_plan.wake_at` of that date to the next date's `wake_at`; with no plan row, fall back to local midnight in `life_profile.timezone` (default `America/Aruba`).
- Sleep need = `readPrefs(life_profile.prefs).sleepHours` (default 8).
- Readiness bands: Ready ≥ 75, Moderate 50–74, Low < 50. Baseline = previous 30 days; fewer than 14 days → `calibrating: true`.
- Level curve: total XP for level n = K × (n − 1) × (n + 2). Decay: after 7 idle days (Physique: 14), lose 1 %/day of XP until XP comes in; never below level 1.
- Stats: `str` Strength, `end` Endurance, `rec` Recovery, `dis` Discipline, `phy` Physique, `ord` Order.
- Replay writes no events on the first run. Events are de-duplicated per (kind, stat, date).
- Telegram text is Telegram HTML via `life_outbox`, `kind = 'huginn'`. Low-forecast alerts go out at 20:00 local, or 2 h before a night shift if earlier.
- All tunable numbers live in `_shared/huginn/config.ts`, never inline.
- No `DELETE` statements anywhere (Jarvis's connector rules); use upserts.

## Review Focus

1. **Watch not worn / missing fields:** a day with no `hrv` or no sleep still gets a score from the inputs present (weights renormalised), `why` names what's missing, never `NaN`. Test in Task 2.
2. **Night shifts:** a session or task finished at 01:00 during a night shift counts for the plan day it belongs to; "today" rolls over at wake, not midnight. Test in Task 1.
3. **Re-runs:** two compute runs over the same data produce identical XP rows and no duplicate events or outbox rows. Test in Task 5.
4. **First run vs later runs:** the first run (no stored stats) raises no events even though levels jump from 1; a later run that crosses one level raises exactly one `level_up`. Test in Task 5.
5. **Weigh-in merge:** a Health Connect weigh-in never overwrites a weight the owner already typed for that date. Test in Task 6.

---

### Task 1: Types, config and day resolution

**Files:**
- Create: `supabase/functions/_shared/huginn/types.ts`, `supabase/functions/_shared/huginn/config.ts`, `supabase/functions/_shared/huginn/days.ts`
- Test: `tests/huginnDays.test.ts`

**Interfaces:**
- Produces (`types.ts`):
  ```ts
  export type StatKey = 'str' | 'end' | 'rec' | 'dis' | 'phy' | 'ord';
  export const STATS: StatKey[];
  export type Band = 'ready' | 'moderate' | 'low';
  export type HealthDay = { date: string; hrv?: number; hrvStatus?: string; rhr?: number; sleepH?: number; sleepScore?: number; bodyBattery?: number; sleepStress?: number };
  export type DayPlanRow = { date: string; wakeAt: string | null; bedAt: string | null; napFrom: string | null; napTo: string | null; shiftKind: string | null };
  export type ShiftRow = { startsAt: string; endsAt: string; kind: string };
  export type TaskRow = { id: string; title: string; list: string; dueOn: string | null; doneAt: string | null; skippedAt: string | null; recur: string | null };
  export type HuginnInput = { tz: string; now: Date; sleepNeedH: number; health: HealthDay[]; plans: DayPlanRow[]; shifts: ShiftRow[]; tasks: TaskRow[]; viking: VikingData; planCurrent: PlanCurrent | null };
  export type Readiness = { score: number; band: Band; why: string[]; calibrating: boolean };
  export type Forecast = { forDate: string; score: number; band: Band; why: string };
  export type XpRow = { date: string; stat: StatKey; amount: number; source: string; ref: string };
  export type StatState = { stat: StatKey; xp: number; level: number; lastXpDate: string | null; fading: boolean; nextLevelEta: string | null };
  export type ChecklistItem = { id: string; group: 'training' | 'fuel' | 'weigh' | 'tasks'; label: string; done: boolean; auto: boolean; tappable: boolean };
  export type DayMetrics = { hrv?: number; rhr?: number; sleepH?: number; bodyBattery?: number };
  export type DayRow = { date: string; readiness: Readiness | null; forecast: Forecast | null; checklist: ChecklistItem[]; metrics: DayMetrics | null };
  export type HuginnEvent = { kind: 'level_up' | 'overall_level_up' | 'fading' | 'low_forecast'; stat: StatKey | null; date: string; payload: Record<string, unknown>; sendAfter: string };
  export type ComputeResult = { today: string; days: DayRow[]; xp: XpRow[]; stats: StatState[]; overall: { xp: number; level: number } };
  ```
  (`VikingData` from `_shared/viking/logic.ts`, `PlanCurrent` from `_shared/viking/planner.ts`.)
- Produces (`config.ts`): `export const HUGINN` holding every tunable named in later tasks (weights, caps, XP amounts, K per stat, decay, alert hour). Start values are given in each task.
- Produces (`days.ts`):
  - `dayOf(at: Date, plans: DayPlanRow[], tz: string): string`: the plan date D with the latest `wakeAt <= at`; if none within 36 h, the local date of `at` in `tz`.
  - `currentDay(now: Date, plans: DayPlanRow[], tz: string): string`, which is `dayOf(now, …)`.

- [ ] **Step 1: Write the failing tests** in `tests/huginnDays.test.ts`:
  - `dayOf` at `2026-12-05T05:00:00Z` (01:00 Aruba) with plan rows `2026-12-04 wakeAt 2026-12-04T17:00:00Z` (13:00 local, after a night shift) and `2026-12-05 wakeAt 2026-12-05T17:00:00Z` → `'2026-12-04'`.
  - same plans, `at = 2026-12-05T17:30:00Z` → `'2026-12-05'`.
  - no plan rows, `at = 2026-12-05T03:30:00Z` → `'2026-12-04'` (23:30 local, midnight fallback).
- [ ] **Step 2: Run** `npx vitest run tests/huginnDays.test.ts`. Expected: FAIL (module not found).
- [ ] **Step 3: Implement** `types.ts`, `config.ts` (empty `HUGINN = {} as const` to be filled by later tasks), `days.ts` using `localParts` from `_shared/lifeLogic.ts` for the fallback.
- [ ] **Step 4: Run** the test again. Expected: PASS. Run `npm run typecheck`. Expected: no errors.
- [ ] **Step 5: Commit** `git commit -m "feat(huginn): types, config and wake-to-wake days"`

### Task 2: Readiness today

**Files:**
- Create: `supabase/functions/_shared/huginn/readiness.ts`
- Modify: `supabase/functions/_shared/huginn/config.ts` (add `readiness` block)
- Test: `tests/huginnReadiness.test.ts`

**Interfaces:**
- Consumes: `HealthDay`, `Readiness`, `Band` (Task 1).
- Produces:
  - `type Baseline = { hrv: { mean: number; sd: number } | null; rhr: { mean: number; sd: number } | null; days: number }`
  - `baseline(history: HealthDay[], date: string): Baseline`: the 30 days before `date` (excluding it).
  - `trainingLoad(viking: VikingData, date: string): number`: load points for the 2 days before `date`.
  - `readiness(day: HealthDay | undefined, base: Baseline, sleepNeedH: number, loadPts: number): Readiness | null`: `null` only when `day` is undefined or has none of the six inputs.
  - `band(score: number): Band`

Config start values (`HUGINN.readiness`): weights `{ hrv: 0.25, rhr: 0.15, sleepH: 0.20, sleepScore: 0.15, bodyBattery: 0.15, sleepStress: 0.10 }`; z-score component = clamp(50 + 15·z, 0, 100) (RHR inverted); sleepH component = min(1, h / need)·100; sleepScore and bodyBattery as-is; sleepStress component = clamp(100 − 2·stress, 0, 100); missing inputs drop out and the remaining weights are renormalised; caps: `hrvStatus` LOW or UNBALANCED → max 60, sleepStress ≥ 30 → max 74; load points: gym session yesterday 8 (2 days ago 4), hard ride 8/4, easy ride 3/1.5; penalty = min(15, points); `minBaselineDays: 14`; when calibrating, baseline falls back to the day's own value (z = 0). `why` = up to 3 plain phrases for the components furthest from 50 (e.g. `"HRV below your normal"`, `"short sleep (5.7 h of 8)"`, `"heavy training yesterday"`), plus `"no HRV data"`-style phrases for missing inputs.

- [ ] **Step 1: Write the failing tests:**
  - owner's 4 Dec row (`hrv 24, rhr 67, sleepH 5.73, sleepScore 68, bodyBattery 31, sleepStress 25`) against a baseline built from 30 days of `hrv 28 ±2, rhr 62 ±2` → `band === 'low'`, `why` contains a phrase matching `/sleep/`.
  - HRV one SD above and RHR one SD below baseline, sleepH 8, sleepScore 85, bodyBattery 85, sleepStress 10, no load → `score >= 75`, `band === 'ready'`.
  - same as above with `hrvStatus: 'UNBALANCED'` → `score <= 60`.
  - same as above with `sleepStress: 32` → `score <= 74`.
  - **Review focus 1:** day with only `{ sleepH: 7, bodyBattery: 70 }` → finite score, `why` contains `/no HRV/`; `readiness(undefined, …)` → `null`.
  - baseline with 10 days of history → `readiness(...).calibrating === true`.
  - `trainingLoad` with a `workouts` doc yesterday and a hard ride 2 days ago → `12`.
- [ ] **Step 2: Run** `npx vitest run tests/huginnReadiness.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement** `readiness.ts` and the config block.
- [ ] **Step 4: Run** the tests and `npm run typecheck`. Expected: PASS, no errors.
- [ ] **Step 5: Commit** `git commit -m "feat(huginn): readiness score"`

### Task 3: Forecast for tomorrow

**Files:**
- Create: `supabase/functions/_shared/huginn/forecast.ts`
- Modify: `supabase/functions/_shared/huginn/config.ts` (add `forecast` block)
- Test: `tests/huginnForecast.test.ts`

**Interfaces:**
- Consumes: `readiness`, `band` (Task 2); `DayPlanRow`, `ShiftRow`, `Forecast` (Task 1).
- Produces: `forecast(args: { date: string; todayScore: number; last7: number[]; hrvLast7: number[]; plans: DayPlanRow[]; shifts: ShiftRow[]; sleepNeedH: number; todayLoad: { gym: SessionKey | null; hardRide: boolean; deload: boolean } }): Forecast`, giving the forecast for `addDays(date, 1)`.
  - `todayLoad` comes from today's `workouts`/`rides` docs if present, else today's `planCurrent.days` entry (`kind` gym/ride, ride `code` H1–H3 = hard).

Config start values (`HUGINN.forecast`): base = 0.6·today + 0.4·mean(last7); HRV 7-day slope > 0 → +3, < 0 → −3; expected sleep = hours from `plans[date].bedAt` to `plans[date+1].wakeAt` plus nap hours of `date+1`, minus need → −6 per hour short (no plan row → no adjustment); lower-body gym today (LA/LB) −8, upper −5, hard ride −8, deload halves these; a night shift starting tonight −5. `why` = the two largest adjustments joined by ` + ` (e.g. `"night shift + heavy legs today"`), or `"steady"` when none.

- [ ] **Step 1: Write the failing tests:**
  - today 70, last7 all 70, flat HRV, full sleep planned, rest day → `score` within 68–72, `why === 'steady'`.
  - same with `gym: 'LA'` and a night shift `21:00–05:00` starting today → `score <= 60`, `why` mentions `night shift` and `legs`.
  - same as the first case with `bedAt` → next `wakeAt` = 5 h and need 8 → `score <= 52`.
  - deload `gym: 'LA'` adjusts by half of non-deload (`-4` vs `-8` from the steady case).
  - `forDate === '2026-12-05'` for `date '2026-12-04'`.
- [ ] **Step 2: Run** `npx vitest run tests/huginnForecast.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement** `forecast.ts` and the config block.
- [ ] **Step 4: Run** the tests and `npm run typecheck`. Expected: PASS.
- [ ] **Step 5: Commit** `git commit -m "feat(huginn): tomorrow's forecast"`

### Task 4: Checklist and tick writes

**Files:**
- Create: `supabase/functions/_shared/huginn/checklist.ts`
- Test: `tests/huginnChecklist.test.ts`

**Interfaces:**
- Consumes: `ChecklistItem`, `TaskRow`, `DayPlanRow` (Task 1), `dayOf` (Task 1); `PLAN_ITEMS`, `SUPPS`, `PROTEIN`, `SESS` from `_shared/viking/data.ts`.
- Produces:
  - `buildChecklist(input: HuginnInput, date: string): ChecklistItem[]`. Item ids and rules:
    - `train:<date>`: today's `planCurrent` day (`gym` → `SESS[x].n`, `ride` → code + minutes); omitted on rest days. Done (auto) if a `workouts` or `rides` doc has `date`. Not tappable.
    - `fuel:<k>` for each `PLAN_ITEMS` key: done if `nutrition[date].items[k]`. Tappable.
    - `fuel:water`: done if `nutrition[date].water >= 3.5`. Tappable (tap sets 3.5).
    - `fuel:protein`: done (auto) if ticked items' protein plus `extraProtein` ≥ `PROTEIN`. Not tappable.
    - `fuel:supps`: done if every `SUPPS` key is true in `recovery[date].supps`. Tappable (tap sets all).
    - `weigh:<isoWeek>`: only on the first day of the ISO week that has no `weights` doc yet in that week, and on later days of that week until one exists; done (auto) when one exists. Tappable (opens weight entry in the app; the tick itself is the weight upload).
    - `task:<id>` for open tasks with `dueOn <= date` or done on `date` (by `dayOf(doneAt)`), excluding `skippedAt`. Done if `dayOf(doneAt) === date`. Tappable.
  - `type TickWrite = { kind: 'viking'; coll: 'nutrition' | 'recovery'; docId: string; patch: Record<string, unknown> } | { kind: 'task'; id: string; doneAt: string | null }`
  - `tickWrites(itemId: string, done: boolean, date: string, now: Date, input: HuginnInput): TickWrite[]`: throws on non-tappable ids, on `weigh:*` (weights go through Task 6), and on unticking a task done on an earlier day.

- [ ] **Step 1: Write the failing tests:**
  - plan day `gym UA` and a `workouts` doc that date → item `train:<date>` `{done: true, auto: true, tappable: false}`, label `'Upper A'`.
  - nutrition `items {m1: true, shake: true, m2: true, bowl: true}` → `fuel:protein` done (60+45+60+32 = 197 ≥ 190).
  - **Review focus 2:** task with `doneAt 2026-12-05T05:00:00Z` and the night-shift plans from Task 1 → appears done on `2026-12-04`, not on `2026-12-05`.
  - `tickWrites('fuel:water', true, …)` → `[{kind:'viking', coll:'nutrition', docId:date, patch:{date, water: 3.5}}]`.
  - `tickWrites('fuel:supps', true, …)` → one `recovery` patch whose `supps` has all 7 `SUPPS` keys true.
  - `tickWrites('task:abc', false, …)` when the task was done yesterday → throws.
  - `tickWrites('fuel:protein', true, …)` → throws.
- [ ] **Step 2: Run** `npx vitest run tests/huginnChecklist.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement** `checklist.ts`.
- [ ] **Step 4: Run** the tests and `npm run typecheck`. Expected: PASS.
- [ ] **Step 5: Commit** `git commit -m "feat(huginn): daily checklist and tick writes"`

### Task 5: XP, levels, decay, replay and events

**Files:**
- Create: `supabase/functions/_shared/huginn/xp.ts`, `supabase/functions/_shared/huginn/replay.ts`, `supabase/functions/_shared/huginn/events.ts`
- Modify: `supabase/functions/_shared/huginn/config.ts` (add `xp`, `levels`, `decay`, `alerts` blocks)
- Test: `tests/huginnStats.test.ts`

**Interfaces:**
- Consumes: Tasks 1–4.
- Produces:
  - `xpForLevel(n: number, k: number): number` (`k·(n−1)·(n+2)`); `levelFor(xp: number, k: number): number` (max 100).
  - `grantsFor(input: HuginnInput, date: string, day: DayRow): XpRow[]`: XP earned on `date`, each with a stable `ref` (doc id, task id, or `date`).
  - `replay(input: HuginnInput): ComputeResult`: from the earliest date in any source to `currentDay(input.now, …)`, in order: build `DayRow` (readiness, forecast, checklist, and `metrics` copied from that day's `life_health`), add grants, then apply decay; returns all days, the whole ledger (grants and negative `source: 'decay'` rows) and final stat states.
  - `diffEvents(prev: StatState[] | null, prevOverallLevel: number | null, result: ComputeResult, input: HuginnInput): HuginnEvent[]` returns `[]` when `prev` is null (first run).
  - `eventText(ev: HuginnEvent): string`: Telegram HTML, e.g. `🛡 <b>Strength reached level 12</b>`, `🌙 <b>Tomorrow ≈ 48</b> · night shift + heavy legs today`, `🍂 <b>Endurance is fading</b> · no rides for 8 days`.

Config start values: XP `str`: 40 per gym session + 20 per new best est. 1RM on a `main` lift (`best()` from `logic.ts`); `end`: 1 per Z2 minute (`rides.z2`, else 0.5 × minutes for easy rides) + 15 per ride + 40 per improved benchmark; `rec`: 15 per night with sleepH ≥ need, 10 if HRV ≥ baseline mean, 5 if sleepStress < 20; `dis`: 20 per cycle `done` tick, 10 per day with checklist ≥ 80 % of items done, 15 per deload week with no hard ride; `phy`: 25 per week with a weigh-in, 20 per week the 7-day weight average moves toward the current checkpoint band (`CPS`), 100 per checkpoint met; `ord`: 10 per task done. `K` = 25 for every stat (retune in config only). Decay: idle days 7 (`phy` 14), rate 0.01 of current XP per day. Overall XP = sum of stat XP; overall level uses `K × 6`. Next-level ETA = days to next level at the average daily XP of the last 14 days (`null` if zero). Alert hour 20 local; low forecast threshold 50.

- [ ] **Step 1: Write the failing tests:**
  - `xpForLevel(1, 25) === 0`, `xpForLevel(2, 25) === 100`, `levelFor(99, 25) === 1`, `levelFor(100, 25) === 2`.
  - **Spec pin:** four weeks of 3 gym sessions per week, nothing else → Strength ends between level 4 and 6 ("about a level a week early on"; 12 × 40 = 480 XP is level 4).
  - Strength idle 7 days → no decay; idle 10 days → XP = start × 0.99³ (±0.01); level never below 1.
  - Physique idle 13 days → no decay.
  - **Review focus 3:** `replay(input)` twice on the same input → deep-equal results.
  - **Review focus 4:** `diffEvents(null, null, result, input)` → `[]`; a `prev` one level below the result for `str` → exactly one `level_up` event with `stat: 'str'`.
  - forecast 45 for tomorrow, day without a night shift → one `low_forecast` event with `sendAfter` = 20:00 local that day; with a night shift starting 21:00 → `sendAfter` = 19:00 local.
- [ ] **Step 2: Run** `npx vitest run tests/huginnStats.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement** `xp.ts`, `replay.ts`, `events.ts` and the config blocks.
- [ ] **Step 4: Run** `npm test` (whole suite) and `npm run typecheck`. Expected: all pass, including existing Viking tests.
- [ ] **Step 5: Commit** `git commit -m "feat(huginn): XP, levels, decay, replay and events"`

### Task 6: Tables, edge function, deploy wiring

**Files:**
- Create: `supabase/migrations/0039_huginn.sql`, `supabase/functions/_shared/huginn/store.ts`, `supabase/functions/_shared/huginn/weights.ts`, `supabase/functions/huginn/index.ts`
- Modify: `supabase/config.toml` (add `[functions.huginn] verify_jwt = false`), `.github/workflows/deploy.yml` (add `supabase functions deploy huginn --remote="$SUPABASE_PROJECT_REF" --no-verify-jwt --yes`), `docs/LIFE_ASSISTANT.md` (Huginn section: what it is, the cron job SQL with a `<CRON_SECRET>` placeholder, rollback)
- Test: `tests/huginnWeights.test.ts`

**Interfaces:**
- Consumes: `replay`, `diffEvents`, `eventText`, `tickWrites` (Tasks 4–5).
- Produces (tables, all `user_id uuid references auth.users on delete cascade`, RLS on, owner-only `select` policy for `authenticated`, all privileges for `service_role`, no client writes):
  - `huginn_days (user_id, local_date date, readiness jsonb, forecast jsonb, checklist jsonb, metrics jsonb, updated_at)`, PK `(user_id, local_date)`
  - `huginn_stats (user_id, stat text check in ('str','end','rec','dis','phy','ord','all'), xp numeric, level int, last_xp_date date, fading bool, next_level_eta date, updated_at)`, PK `(user_id, stat)`; `'all'` is the overall level.
  - `huginn_xp (user_id, local_date date, stat text, amount numeric, source text, ref text)`, PK `(user_id, local_date, stat, source, ref)`
  - `huginn_events (id uuid pk, user_id, kind text, stat text not null default '', local_date date, payload jsonb, send_after timestamptz, created_at)`, unique `(user_id, kind, stat, local_date)`
- Produces (`weights.ts`): `mergeWeighIns(existing: Record<string, WeightDoc>, incoming: Array<{ date: string; kg: number }>): Array<{ docId: string; data: WeightDoc }>`: only dates with no existing doc; kg rounded to 0.1; last value wins per date within `incoming`.
- Produces (HTTP, `POST /functions/v1/huginn`, JSON body):
  - `{action: 'compute'}`: auth by header `x-cron-secret` = env `CRON_SECRET`, or a user JWT (`requireUser`) whose id is the `life_profile` owner. Loads data, runs `replay`, upserts all `huginn_days`, `huginn_stats`, `huginn_xp` (stale XP rows are zeroed by upsert, never deleted), inserts new events with `on conflict do nothing`, and for each newly inserted event one `life_outbox` row (`kind 'huginn'`, `text eventText(ev)`, `send_after`). Returns `{ ok: true, today, events: n }`.
  - `{action: 'tick', itemId, done}`: JWT only. Applies `tickWrites` for `currentDay`: viking patches merge into `data` (`data || patch`); task writes set `done_at` and `updated_at = now()`. Then runs compute and returns today's `huginn_days` row.
  - `{action: 'weights', weighIns: [{date, kg}]}`: JWT only. Upserts `mergeWeighIns` results into `viking_docs` `weights` with `on conflict do nothing`, then runs compute. Returns `{ ok: true, added: n }`.
  - Errors use `HttpError`/`json` from `_shared/auth.ts`; 403 for a wrong secret or non-owner.

- [ ] **Step 1: Write the failing tests** for `mergeWeighIns`:
  - **Review focus 5:** existing `2026-12-01 {kg: 99.4}`, incoming `2026-12-01 98.0` and `2026-12-02 98.26` → result only `2026-12-02` with `kg 98.3`.
  - two incoming values for one date → the later one wins.
- [ ] **Step 2: Run** `npx vitest run tests/huginnWeights.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement** `weights.ts`, then `store.ts` (load `HuginnInput` for the owner from `life_profile`, `life_health`, `life_day_plan`, `life_shifts` with `status = 'confirmed'`, `life_tasks`, `viking_docs`; write results), the migration, and `huginn/index.ts`.
- [ ] **Step 4: Run** `npm test` and `npm run typecheck`. Expected: all pass. Run `deno check supabase/functions/huginn/index.ts` if Deno is available; otherwise note it, since the deploy step checks it.
- [ ] **Step 5: Commit** `git commit -m "feat(huginn): tables, edge function and deploy wiring"`, push the branch, open the PR.

### Task 7: Go live (after the PR is merged by the owner)

No code. Each step is checked against the live project `npqpzzarohlvexqpqurg`.

- [ ] **Step 1:** Confirm the deploy workflow run for the merge succeeded (migration 0039 applied, `huginn` function deployed).
- [ ] **Step 2:** The owner schedules the job by running the SQL from `docs/LIFE_ASSISTANT.md` in the Supabase SQL editor with the real `CRON_SECRET` filled in: `cron.schedule('huginn-compute', '*/30 * * * *', …net.http_post to /functions/v1/huginn with x-cron-secret…)`, the `ascend-cron.sql` pattern. The secret never goes into git or chat.
- [ ] **Step 3:** After the first scheduled run, `select status, return_message from cron.job_run_details join cron.job using (jobid) where jobname = 'huginn-compute' order by start_time desc limit 1;` gives `succeeded`.
- [ ] **Step 4:** `select stat, level, xp from huginn_stats order by stat;` shows all seven rows with plausible replayed levels; `select local_date, readiness->>'score', forecast->>'score' from huginn_days order by local_date desc limit 3;` shows today's score and forecast. Expected: no `life_outbox` rows with `kind = 'huginn'` (first run is a silent replay).
