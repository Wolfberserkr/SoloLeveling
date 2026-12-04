# Huginn: readiness, forecast and character stats at a glance

*Design, 4 Dec 2026. "Huginn" is a working name (Odin's raven of thought), chosen by Claude; rename freely.*

## Intent

The owner trains on Project Viking, a 52-week plan for a Viking physique by next year, run by
THE SYSTEM (repo `Wolfberserkr/SoloLeveling`) and fed from a Garmin fenix 6X Pro by Jarvis, a Claude
routine that syncs Garmin and Strava into Supabase every 3 hours. The owner works rotating
surveillance shifts in Aruba.

Two gaps:

1. **No readiness score.** The fenix 6X Pro gives no Training Readiness. Jarvis already stores
   everything one is built from, but nothing turns it into a single number, and nothing looks ahead
   to tomorrow.
2. **No sense of progress as a game.** The owner liked RPG-style character stats (the retired Ascend
   life-RPG) but dropped Ascend because every quest had to be typed in and tracked by hand. With Jarvis
   now producing the data, stats can be fed automatically.

Huginn is a **native Android app with home-screen widgets** that shows, at a glance: today's readiness
score, tomorrow's forecast, six character stats that level up from real data, and a checklist of
today's items (training, fuel, tasks) whose completion feeds the stats.

**Success:** the owner checks the widget each morning instead of opening several apps, trusts the
score enough to adjust training by it, and watches stats climb without typing anything beyond a tap.

## Goals

- Today's readiness 0–100 with the 2–3 factors that moved it most.
- Tomorrow's forecast 0–100, taking in shifts, today's training load, the expected sleep window and
  7-day trends.
- Six stats (Strength, Endurance, Recovery, Discipline, Physique, Order) with levels, XP, slow decay
  and a predicted date for each stat's next level.
- A daily checklist built automatically from existing data; items tick themselves when data proves
  them done; the rest are one tap.
- Resizable widgets (small, medium, large); the large one has the tappable checklist.
- Level-ups and low forecasts reach the owner by Telegram (via Jarvis) and phone notification.

## Non-goals

- Replacing THE SYSTEM or the Viking plan. Huginn reads Viking; it never plans training.
- Its own Garmin or Strava connection. All data comes from the Supabase rows Jarvis already writes.
- iPhone, web, or multi-user support. One owner, Android only.
- A learned readiness model in v1 (only 36 days of history exist as of 4 Dec 2026).

## Anti-goals (would make it a failure even if it works)

- **Manual upkeep.** If the owner has to enter quests, stats or data by hand, it repeats Ascend's failure.
  Taps on the checklist are the only input, plus sign-in.
- **A number nobody can explain.** Every score shows what drove it.
- **Looking like a Garmin.** The look borrows the *feel* of a premium sports watch (true black, big
  condensed numerals, zone colors) but uses no Garmin screens, logos, names or watch-face layouts.
- **Breaking THE SYSTEM or Jarvis.** Changes to the shared Supabase project are additive only.

## Constraints

- **Shared Supabase project** `npqpzzarohlvexqpqurg`, owned by THE SYSTEM. Existing tables
  (`life_health`, `life_shifts`, `life_tasks`, `life_profile`, `life_outbox`, `viking_docs`) are read,
  never altered in schema. New tables use a `huginn_` prefix.
- **Two repos, one owner of the database (owner's decision).** THE SYSTEM's `deploy.yml` runs
  `supabase db push` on every push to main and refuses to run if the remote migration history holds a
  version its repo doesn't have. So **Huginn's backend lives in the SoloLeveling repo**: its migrations
  continue THE SYSTEM's numbering (`0039_huginn.sql`, …) and `huginn-compute` sits in its
  `supabase/functions/`, deployed by its existing workflow, importing `_shared/viking/*` and
  `_shared/lifeLogic.ts` directly (no copies). **The Android app lives in diamond-ready.**
  diamond-ready never touches the database schema.
- **Sign-in:** the same Supabase account the owner uses in THE SYSTEM (email + password,
  `signInWithPassword`). Row-level security: owner-only, like `viking_docs`.
- **Data available** (verified 4 Dec 2026):
  - `life_health (user_id, local_date, data jsonb)`, one row per day: `hrv`, `hrvStatus`, `rhr`, `sleepH`,
    `sleepScore`, `sleepQuality`, `deepMin`/`remMin`/`lightMin`/`awakeMin` (+ pcts), `sleepStart`/`sleepEnd`
    (UTC), `restless`, `sleepStress`, `bodyBattery` (morning high), `stress`, `stressMax`, stress-band
    minutes, `steps`. **No `readiness` value** for this watch. 36 days, from 2026-10-29.
  - `viking_docs (user_id, coll, doc_id, data)`: `workouts` (per session: `entries[{ex, sets[{kg,reps}]}]`,
    `session`, `week`, `phase`, `deload`), `rides` (`minutes`, `z2`, `type` easy/hard, `load`, `te`, `strava`),
    `cycle` (day ticks), `plan/current` (next 7 days: `kind` gym/ride/rest, Garmin workout), `recovery`,
    `weights` (`{date, kg}`, sparse: 1 doc), `nutrition` (dormant since 12 Nov), `benchmarks`, `settings`.
  - `life_shifts (starts_at, ends_at, kind, status)`, the owner's roster.
  - `life_day_plan` (from `0030_life.sql`): per day `wake_at`, `bed_at`, `nap_from`, `nap_to`, computed by
    `planDay()` in `_shared/lifeLogic.ts`: the same sleep plan Jarvis's briefing reports.
  - `life_profile.prefs.sleepHours`: the owner's sleep need (THE SYSTEM's default 8 h).
  - `life_tasks (title, list, due_on, done_at, skipped_at, recur, gtask_id, updated_at …)`, synced with
    Google Tasks by life-bot.
  - **Android Health Connect** on the phone: weight (and body fat if present) written by the owner's
    Arboleaf scale app. Unverified that Arboleaf writes there; see Physique below.
  - `life_outbox (user_id, kind, text, buttons, send_after)`, rows inserted here reach the owner on
    Telegram via life-bot's minute tick (Telegram HTML).
  - Timezone `America/Aruba` (UTC−4, no DST), from `life_profile.timezone`.
- **No Firebase.** Phone notifications are local notifications raised by the app after a background
  refresh, not server push.
- **Builds in CI.** The APK is built by GitHub Actions in diamond-ready and published to a stable
  release, mirroring THE SYSTEM's `android.yml` (`android-latest` release, fixed signing key from repo
  secrets so updates install over the old version).

## Approaches considered

| | Approach | Trade-off | Verdict |
|---|---|---|---|
| A | React app in a Capacitor APK + native widget; numbers computed in Supabase | Same stack as THE SYSTEM, fastest; screens are web inside a shell | Not chosen |
| **B** | **Fully native Kotlin app (Jetpack Compose + Glance widgets); numbers computed in Supabase** | Smoothest, most "real Android"; new stack for the owner | **Chosen by the owner** |
| C | Compute everything inside the app | Widget, Jarvis and notifications would each need the math or wait for the app | Dropped |

A plain web app (PWA) was ruled out: Android can't show it as a home-screen widget.

## Architecture (decided)

```
Garmin/Strava ──Jarvis (every 3h)──▶ Supabase tables (existing)
                                          │
                     huginn-compute (edge function, TypeScript, pg_cron)
                                          │
                                          ▼
                            huginn_* tables (scores, stats, checklist, events)
                               │                     │
              Kotlin app + Glance widgets      life_outbox → Telegram (Jarvis)
              (read, tap to tick, local notifs)
```

- **All math runs server-side** in one Supabase edge function, `huginn-compute`, in TypeScript, in the
  SoloLeveling repo, reusing THE SYSTEM's Viking and life rules by import. It runs on a pg_cron schedule
  (every 30 min is Claude's call) and is idempotent: rerunning for a date gives the same result.
  The app calls it on demand too (pull-to-refresh) so a tap shows up at once.
- **The app only displays and ticks.** Kotlin, Jetpack Compose, Glance for widgets, supabase-kt client,
  WorkManager for background refresh (~every 60 min) which updates the widgets and raises local
  notifications for new `huginn_events`. The one thing the app *feeds in* is weight from Health Connect
  (below), because only the phone can read it.
- **What "today" means (Claude's call, matching THE SYSTEM):** a day runs from wake to wake, as
  `life_day_plan` defines it, not midnight to midnight. After a night shift, the readiness, checklist,
  Discipline check, decay day count and forecast-vs-actual all roll over when the owner wakes from the
  main sleep. A session logged at 01:00 during a night counts for the day it belongs to in the plan.

## Readiness today (decided: clear formula now, learn later)

Each input is scored against the owner's **own rolling baseline** (last 30 days, needs ≥ 14 days;
fewer → use population defaults and show "calibrating"):

| Input | Direction |
|---|---|
| HRV last night vs baseline (and `hrvStatus`) | higher is better; LOW/UNBALANCED caps the score |
| Resting HR vs baseline | lower is better |
| Sleep hours vs need (`life_profile.prefs.sleepHours`, default 8 h, as Jarvis uses) | more is better, up to need |
| Sleep score | higher is better |
| Morning Body Battery | higher is better |
| Sleep stress | lower is better; ≥ 30 caps at "moderate", as Jarvis's briefing already does |
| Prior 2 days' training load (Viking session volume, ride `load`, hard rides) | heavy load lowers |

Output: score 0–100, a band (Ready ≥ 75, Moderate 50–74, Low < 50; Claude's call), and the top 2–3
contributors in plain words ("HRV below your normal", "short sleep"). Weights are config values,
not code, so they can be retuned. Once ~90 days exist, a tuning step fits the weights to the owner's
history (e.g. how well each input predicts next-day HRV and session performance); that is a later
phase, not v1.

## Forecast for tomorrow (decided inputs)

Starts from today's score and the 7-day trend, then adjusts for:

- **Shifts:** tonight's/tomorrow's shift from `life_shifts` (a shift ending at 22:00 or a 05:00 start
  shortens sleep; a night shift moves it into the day).
- **Expected sleep window:** read from `life_day_plan` (`bed_at`, `wake_at`, nap), the same plan
  Jarvis tells the owner, compared with sleep need. Huginn never computes its own sleep plan.
- **Today's training load:** the session done today if logged, else the planned one in `plan/current`.
- **Recent trends:** 7-day direction of HRV, resting HR and sleep.

Output: forecast 0–100, band, and one line of why ("night shift + heavy legs today"). Each morning
the app records forecast vs actual so accuracy can be shown and the later tuning has data.

## Character stats (decided: six stats, automatic XP, slow decay)

| Stat | XP from (automatic unless noted) |
|---|---|
| **Strength** | each Viking gym session done; new best estimated 1-rep max (Epley) on a main lift |
| **Endurance** | ride minutes in Zone 2 (`rides.z2`); rides done; benchmark retest improvements |
| **Recovery** | nights meeting sleep need; HRV within or above the balanced range; low sleep stress |
| **Discipline** | Viking cycle days completed; deloads respected; daily checklist ≥ 80 % done |
| **Physique** | each weekly weigh-in; weight moving toward the phase target; waist entries; Month 3/6/9/12 checkpoints met |
| **Order** | Jarvis tasks and errands completed (`life_tasks.done_at`) |

- **Level curve:** total XP to reach level *n* = K × (n − 1) × (n + 2), the curve Ascend used; K per
  stat tuned so a stat with steady effort gains about a level a week early on (Claude's call).
  Overall level = derived from total XP across stats.
- **Slow decay (owner's choice):** after 7 days with no XP in a stat, it loses a small share of its XP
  each day (Claude's call: 1 %/day of XP above the floor) until XP comes in again. Levels can drop;
  a stat never drops below level 1. The app shows decay clearly ("Endurance fading: 2 days").
  Physique, fed weekly, starts decaying after 14 idle days instead of 7.
- **Starting point (owner's decision): replay history.** On first run, `huginn-compute` replays
  everything since the earliest data (Viking workouts, rides and cycle ticks, completed tasks, the
  `life_health` days, weights) through the same XP rules, in date order, including decay. The owner
  starts at the level already earned. Replay writes the XP ledger but **raises no events** (no Telegram
  messages, no notifications). Re-running the replay rebuilds the same result.
- **Physique data (owner's decision): Arboleaf through Health Connect.** The app asks for Health Connect
  read permission for weight (and body fat). On each background refresh it reads new weigh-ins and
  writes them to THE SYSTEM's `viking_docs` `weights` collection (`{date, kg}`, doc_id `YYYY-MM-DD`,
  merged so a value the owner typed wins). THE SYSTEM's Body tab and Physique both use it. A weekly
  **"Weigh in"** checklist item ticks itself when a weigh-in arrives. If the Arboleaf app turns out
  not to write to Health Connect, the same item lets the owner type the weight (one number, once a week).
- **Predicted next level:** each stat shows an ETA from its last 14 days of XP ("Strength 13 in ~9 days").
- **XP ledger:** every XP change is a row with its source (so nothing is a mystery and recompute is safe).

## Daily checklist (decided: training, fuel, tasks; auto + tap)

Built each day by `huginn-compute` from existing data. Jarvis is not changed to produce it.

| Item | Source | Ticks itself when |
|---|---|---|
| Today's Viking session / ride | `plan/current` for today | a `workouts` or `rides` doc for today exists |
| Four plan meals, protein, water, supplements | Viking meal plan (`_shared/viking/data.ts`: `PLAN_ITEMS`, `SUPPS`) | ticked in THE SYSTEM already; otherwise tap |
| Weigh in (weekly) | Physique rule above | a weigh-in for this week exists in `weights` |
| Tasks & errands due today or overdue | `life_tasks` open, due ≤ today | `done_at` is set (e.g. done in Google Tasks) |

- **Fuel taps are shared with THE SYSTEM (Claude's call, to avoid typing anything twice):** ticking a meal,
  water or protein writes THE SYSTEM's own `viking_docs` `nutrition` doc for the day; a supplement writes
  `recovery.supps` (Jarvis keeps `supps` when it merges `recovery`). Huginn reads the same docs, so a tick
  in either app shows in both.
- **Task taps** set `done_at = now()` **and** `updated_at = now()` on `life_tasks` (the table has no
  update trigger, and life-bot's 5-minute Google sync only picks up rows updated in the last 15 minutes).
  Verified by the review: life-bot then pushes the completion to Google Tasks, and a recurring task
  spawns its next date (`spawnPending`). Unticking the same day clears `done_at` the same way.

## Alerts (decided: Telegram + phone notification)

`huginn-compute` writes events to `huginn_events` (level-up, stat fading, forecast for tomorrow < 50),
de-duplicated per event per day. For each new event it also inserts one `life_outbox` row so Jarvis
sends it on Telegram (short Telegram HTML, `kind = 'huginn'`). The app's background refresh raises a
local notification for events it hasn't shown. Low-forecast alerts are sent once, in the evening
(Claude's call: 20:00 local, or 2 h before a night shift).

## Look and screens (decided style: dark rugged)

- True-black background, large condensed numerals (e.g. Barlow Condensed, open licence), amber
  `#FFB000` primary, red `#E5322D` for low, green for ready, color-coded zone bars, thin rugged
  dividers. Original design; no Garmin assets.
- **Screens:** *Today* (readiness dial + contributors, tomorrow's forecast, checklist), *Stats* (six
  stats, levels, XP bars, decay, next-level ETAs, overall level), *Trends* (30-day readiness, forecast
  vs actual, HRV, sleep, resting HR).
- **Widgets** (one resizable widget, Glance responsive sizes):

```
small 2×2        medium 4×2                          large 4×4
┌────────┐   ┌──────────────────────────────┐   ┌──────────────────────────────┐
│   72   │   │ 72 READY  ▸ tmrw 58   LVL 14 │   │ 72 READY  ▸ tmrw 58   LVL 14 │
│ READY  │   │ HRV 26 · Sleep 6h19 · BB 78  │   │ HRV 26 · Sleep 6h19 · BB 78  │
│ LVL 14 │   │ STR 18 END 12 REC 9 DIS 21 … │   │ STR 18 END 12 REC 9 DIS 21 … │
└────────┘   │ Next: Upper A · heavy        │   │ ☐ Upper A · heavy            │
             └──────────────────────────────┘   │ ☐ Meal 2   ☐ Protein  ☐ Water │
                                                │ ☑ Groceries ☐ Car insurance  │
                                                └──────────────────────────────┘
```

## Left to the builder

- Exact readiness weights and forecast adjustments within the rules above (config values).
- XP amounts per source and K per stat, within "about a level a week early on".
- Table shapes for `huginn_*`, edge-function structure, and Kotlin module layout.
- Which Viking lifts count as "main lifts" (read from THE SYSTEM's Viking data).
- How the Android app is signed and published from diamond-ready's own CI (a separate signing key
  from THE SYSTEM's app; Huginn is a different app id).
- Tests: the compute logic gets unit tests (pure functions taking `today` as an argument, as THE
  SYSTEM's Viking rules do); the app gets at least a build check in CI.
