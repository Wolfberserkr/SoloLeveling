# Sleipnir: trail riding and strength in Huginn

*Design, 11 Dec 2026. "Sleipnir" (Odin's eight-legged horse, a companion to Huginn) is the handoff's working name;
rename freely. Source: `docs/design_handoff_sleipnir_mtb/` (README, prototype `Sleipnir MTB.dc.html`).*

## Intent

Huginn tells the owner how ready they are. It doesn't yet help them **act** on it on the bike. Today the owner has
to piece together the day's ride from several places: the Viking plan in THE SYSTEM, the ride window on Huginn's
Today card, the workout Jarvis put on the fenix, the ride itself in Strava, and a Telegram chat with Jarvis to change
anything.

Sleipnir brings the ride into Huginn:
- the morning picture and today's session;
- the week's plan around the shifts;
- the workout's steps and zones;
- in-ride step guidance on the phone;
- a post-ride analysis with the Strava route and segments;
- recovery trends with fitness, fatigue and form;
- a Jarvis chat that is the same thread as Telegram;
- a Connections screen that shows how fresh each source is.

**Success:** on a ride day the owner opens Huginn instead of four apps. They see the session and the window, start
the ride with the steps on screen, and afterwards see what the ride did, without typing anything.

## Goals

- Five tabs: **Today · Plan · Ride · Recovery · Jarvis**. Pushed screens: Workout, Analysis, Connections.
- Today shows:
  - the readiness ring with its contributors and tomorrow's forecast;
  - Jarvis's latest line;
  - today's session with the ride window;
  - the week's load;
  - the last ride.
- Plan shows the Viking week (7 days) with done, moved, gym, ride and rest, and the shift for each day.
- Workout shows the zone chart and the steps of the planned ride (or the lifts of a gym day), and whether it is on
  the watch.
- Ride gives live guidance: the current step, a countdown, the next step, heart rate from the fenix's HR broadcast,
  and distance and climb from the phone's GPS.
- Analysis shows a ride from Strava/Garmin:
  - route and best PR segment;
  - six stats;
  - HR zones;
  - elevation;
  - segments;
  - Jarvis's takeaway.
- Recovery shows HRV, RHR and Body Battery tiles; 14-night HRV against the normal band; sleep stages; 42-day fitness,
  fatigue and form; the tomorrow card. Below these, the existing Stats and Trends content.
- Jarvis chat: one thread with Telegram, answered by the same brain within seconds.
- Connections: last sync per source, the Sleipnir settings, and Sync now.

## Non-goals

- **Planning training.** The Viking plan (THE SYSTEM) decides sessions, rides, phases and deloads. Sleipnir shows
  the plan and its changes; it never builds one. The Huginn spec's non-goal stands.
- **Talking to Garmin or Strava from the app.** Jarvis ingests and the app reads Supabase. The live ride's BLE HR
  broadcast is the one exception: a standard sensor profile, not the Garmin API.
- **Replacing the fenix recording.** The fenix still records the official activity. The phone's recording exists
  only to guide the ride and is discarded when the Garmin activity arrives.
- **A Connect IQ data field, maps with tiles, and route planning.** Possible later; not in this spec.
- **iPhone, web, or other riders.** As in Huginn.

## Anti-goals

- **A second source of truth.** A number shown in Huginn that disagrees with Telegram or THE SYSTEM (plan, load,
  ride stats). Everything is computed once, server-side or from one row, and shown in both places.
- **Stale data shown as fresh.** Every source carries its sync time. Older than 6 h reads "Garmin 6h ago" in muted
  text.
- **Emoji anywhere** (the owner's standing rule), including Jarvis's replies inside the app.
- **Changing the look.** The prototype's Nocturne theme is not adopted (owner's decision). Huginn's black, amber,
  red and green with Barlow Condensed stay.
- **Breaking THE SYSTEM or Jarvis.** Database changes are additive. Viking's planner, the routine's Garmin mirror and
  life-bot's chat keep working exactly as today when the app is never opened.

## Decisions made before this spec (owner)

1. Keep Huginn's current theme. The prototype is the reference for layout and behavior only.
2. Stats and Trends merge into a new **Recovery** tab.
3. Bottom bar: Today, Plan, Ride, Recovery, Jarvis.

## What the handoff assumed, and what the code says

Reading THE SYSTEM's code (SoloLeveling at `e8eca8f`) changed five of the handoff's assumptions. The design below
follows the code.

| Handoff | Code | Consequence |
|---|---|---|
| Blocks "Base 1 / Base 2 / Build / Peak" | Viking runs **phases** (`1` Foundation cut, `2` Main cut, `B` Diet break, `3` Finish cut, `4` Lean build) over 52 weeks | The block strip shows Viking phases with the current week. The eyebrow reads `THU 10 DEC · MAIN CUT · WEEK 14`. |
| A new `sleipnir_chat` is the thread, forwarded "to the Jarvis routine" | Telegram chat is life-bot's `converse()` (Claude API key, answers in seconds). History lives in `life_messages`. The 3-hourly routine does not chat. | The app's message goes to `converse()` through the `huginn` function. `sleipnir_chat` is the display thread both sides write to. `life_messages` stays the agent's memory. |
| "Send to fenix writes the Garmin workout through Jarvis" | When `prefs.vikingGarmin` is on, routine step 9 already mirrors every plan day to the watch on each run. `plan/garmin[date]` records `{workoutId, hash}`. | Workout shows **On your fenix** when `plan/garmin[date].hash` equals the plan day's `garmin.hash`. Otherwise it shows **Send to fenix**, which asks for a sync (the `pull` action). No second push path. |
| `push_workouts` is a Sleipnir preference | That switch is THE SYSTEM's `prefs.vikingGarmin`. It also turns the Garmin strength import on or off. | Not a separate preference. Connections shows its state read-only (Decision 3). |
| "Jarvis moves a session when readiness is Low" (new) | Viking's planner already swaps a hard ride for an easy one on poor readiness, after a night shift, at the hard-ride cap and on deloads. It records `ride.from` and `reason`. | "Moved" in Plan means `ride.from` is set. The `jarvis_may_adjust` toggle is stored only for now (Decision 2). |

## Approaches

| | Approach | Trade-off | Verdict |
|---|---|---|---|
| **A** | **Server computes display-ready rows (`sleipnir_*`); the app formats and draws** | Same pattern as `huginn_days` and `life_ride_weather`: Telegram and the app read one row; Viking knowledge (sessions, ride codes, zones) stays in TypeScript | **Chosen** |
| B | The app reads `viking_docs` `plan/current` and Garmin DTOs and interprets them in Kotlin | No new tables, but the Viking session names, zone bands and DTO shapes get copied into Kotlin and drift | Dropped |
| C | The 3-hourly routine writes finished analysis rows | Big numeric arrays handled by an LLM session, untestable | Dropped. The routine only copies raw data. |

## Design: backend (SoloLeveling repo)

The rules from the Huginn spec all hold:
- additive migrations only, continuing THE SYSTEM's numbering (the next one is `0043`);
- owner-only RLS like `viking_docs`;
- the service role writes; the app never writes a table;
- every write goes through the `huginn` edge function;
- pure rules in `_shared/` with `today` passed in, tested with vitest;
- no `DELETE` statements.

### Tables (migration `0043_sleipnir.sql`)

- **`sleipnir_rides`**
  - Columns: `(user_id, ride_id text, local_date date, raw jsonb, detail jsonb, computed_at timestamptz,
    updated_at)`, PK `(user_id, ride_id)`. `ride_id` is the Garmin activity id, the same id as the Viking ride doc
    `YYYY-MM-DD_g<id>`.
  - The routine upserts `raw`. Compute writes `detail`.
  - `detail` holds the fields the app shows:
    - `title`, `startedAt`, `distanceM`, `movingS`, `elevGainM`, `avgHr`, `maxHr`, `load`, `te`;
    - `zoneS[5]`;
    - `polyline` (encoded);
    - `elevProfile[≤100]` (metres);
    - `segments[{id, name, distanceM, elapsedS, prRank, komRank, deltaS}]`;
    - `bestSegmentIdx`, `jarvisNote`, `stravaUrl`.
- **`sleipnir_daily_load`**
  - Columns: `(user_id, local_date, ride_load, gym_load, load, ctl, atl, form, updated_at)`, PK
    `(user_id, local_date)`.
  - Compute replays it from the first data to today.
- **`sleipnir_plan`**
  - Columns: `(user_id, local_date, data jsonb, updated_at)`, PK `(user_id, local_date)`.
  - One display-ready row per day of Viking `plan/current` (7 days), plus the past 7 days, so Plan can show the
    whole week Monday to Sunday.
  - `data` holds:
    - `kind` (`ride`/`gym`/`rest`), `title`, `subtitle`, `minutes`, `code`;
    - `moved {from, reason}`;
    - `steps[{name, sec, zone, lo, hi, kind, rep, reps}]` for rides (repeat groups expanded; `zone` 1–5 from
      Viking's HR zones);
    - `exercises[{name, sets, reps, kg, note}]` for gym days;
    - `estLoad`, `onWatch` (bool), `done {rideId?, workout?}`;
    - `phase {key, name, week, weeks, phases[{key, name, weeks}]}`.
- **`sleipnir_chat`**
  - Columns: `(id bigint identity, user_id, role ('owner'|'jarvis'), text, source ('app'|'telegram'), client_id
    uuid null unique, reply_to, status ('pending'|'ok'|'failed'), pending_since, created_at)`. An app message is
    `pending` while Jarvis answers; a retry then gets HTTP 409 `{pending: true}` and the reply arrives over realtime.
  - It is added to the `supabase_realtime` publication.
- **`sleipnir_prefs`**
  - Columns: `(user_id pk, jarvis_may_adjust bool default true, mirror_telegram bool default true, units text
    default 'km' check in ('km','mi'), pulled_at timestamptz, updated_at)`.
  - A missing row means the defaults.

### Ingestion (routine `life/routines/sync.md` §7)

For each ride doc it writes or merges, the routine also upserts `sleipnir_rides.raw` (`on conflict … do update set
raw = sleipnir_rides.raw || excluded.raw`). `raw` holds what the tools return, copied, never computed:

- From Garmin `get_activity`:
  - `distanceM`, `movingS`, `elevGainM`, `avgHr`, `maxHr`, `load`, `te`, `startedAt`, `name`;
  - zone seconds from `get_activity_hr_in_timezones`, in the five zones as Garmin returns them.
- From Strava, matched by start time ±5 min:
  - `stravaId`, `stravaUrl`, `map.summary_polyline`;
  - the altitude stream (at most 500 points; when the tool returns more, the routine passes `resolution=low` or
    keeps every n-th point);
  - segment efforts (`segment.id`, `name`, `distance`, `elapsed_time`, `pr_rank`, `kom_rank`).
- Missing tools or fields are left out, never guessed.

Large values (polyline, altitude) are inserted with `jsonb_build_object` in one statement, as the routine already
does for `garmin_in`.

### Compute (`huginn` edge function, `_shared/sleipnir/*`)

`compute()` gains a Sleipnir pass after Huginn's own:

- **Rides** (`rides.ts`), for each row with `raw`:
  - `detail` = normalised raw;
  - the elevation profile downsampled to at most 100 points (largest-triangle or even stride: the builder's pick);
  - `deltaS` per segment = elapsed − the best previous elapsed for the same `segment.id` across earlier rides
    (null when none);
  - `bestSegmentIdx` = the PR with the largest improvement, else null;
  - `jarvisNote` from a template: zone split, load against the 28-day mean, PR count. No LLM call in compute.
- **Load** (`load.ts`):
  - Daily load = the sum of the day's ride `load` (Garmin training load) + `gymSessionLoad` per Viking workout
    that day (config, 60; Decision 4).
  - CTL and ATL are EWMAs with time constants 42 and 7: `x_t = x_{t-1} + (load_t − x_{t-1}) / N`, starting at 0
    from the first data day.
  - `form = ctl − atl`, all on the same day.
  - Rounded to 1 decimal for storage.
- **Form label** (shared by app and briefing): form > 5 **fresh**; −30 ≤ form ≤ 5 **productive**; form < −30
  **overreaching**.
- **Plan** (`plan.ts`): from `plan/current`, `plan/garmin`, `workouts` and `rides`:
  - Ride steps come from the day's Garmin DTO (`garmin.dto`): steps and repeat groups. HR target bands map to
    Viking zones by the band's midpoint against `ZONES`. A step without a target is zone 2 (as Viking's `WIDE`).
  - `estLoad` = Σ minutes × the zone factor `[0.6, 0.9, 1.3, 1.9, 2.6]` (the prototype's factors), rounded.
  - Gym exercises come from `SESS[session].ex` names and `targets[k]` (`sets`, `reps`, `kg`, `note`).
  - `onWatch` = `plan/garmin[date].hash === garmin.hash`.
  - `done` = a ride doc or workout doc for that date.

### New `huginn` actions

All need the owner's JWT.

- **`chat {text, clientId}`**:
  1. Insert the owner row (`source 'app'`). This step is idempotent on `client_id`: a retry with the same id returns
     the stored reply.
  2. Run life-bot's `converse()` with the same context it uses on Telegram.
  3. `remember()` into `life_messages`, so Telegram's context includes app messages.
  4. Insert the Jarvis row. Emoji are stripped from the text stored for the app.
  5. When `mirror_telegram` is on, insert one `life_outbox` row with the exchange.
  6. Return both rows. On a `converse()` failure the owner row is marked `failed` and the call returns an error.
- **`prefs {jarvisMayAdjust?, mirrorTelegram?, units?}`**: upsert `sleipnir_prefs` and return the row.
- **`pull`**:
  - When the secrets `JARVIS_SYNC_TRIGGER_URL` and `JARVIS_SYNC_TRIGGER_TOKEN` are set, POST to the routine's API
    trigger, at most once per 15 min (recorded in `sleipnir_prefs.pulled_at`). Then compute.
  - Otherwise just compute.
  - Returns `{fired: bool, nextRunAt}`. `nextRunAt` is the next :09 of every third hour (22:09, 01:09, …).

### Telegram side

- life-bot's `remember()` also inserts both messages into `sleipnir_chat` with `source 'telegram'`, so one thread
  shows in the app.
- The briefing's training line adds `Form −13 (productive)` from the latest `sleipnir_daily_load` row.

## Design: app (this repo)

The layering is unchanged:
- `:core` holds pure Kotlin with unit tests (models, mappers, text, step logic);
- `:app` holds Compose screens, the BLE/GPS service and WorkManager;
- reads go straight to the tables (RLS), writes through `huginn`;
- a failed read keeps the cached value.

### State

`Snapshot` gains nullable fields (null = not loaded, as `plans`/`shifts`/`ride`):

```kotlin
val week: List<PlanDayRow>? = null      // sleipnir_plan, Monday of this week .. +13 days
val rides: List<RideDetailRow>? = null  // sleipnir_rides.detail, last 30 days, newest first
val load: List<DailyLoadRow>? = null    // sleipnir_daily_load, last 60 days
val prefs: SleipnirPrefs? = null        // sleipnir_prefs (defaults when the row is missing)
val sync: SyncTimes? = null             // newest life_health.updated_at, newest ride raw updated_at, last life_messages reply
```

Chat is **not** in `Snapshot`. It lives in its own `ChatRepository` with a small DataStore cache, because it changes
by the second and the widget never needs it.

### Navigation

- Tab indices: Today 0, Plan 1, Ride 2, Recovery 3, Jarvis 4. The Ride item is drawn as an outlined circle.
- The stats widget's `EXTRA_TAB=stats` now opens Recovery (3), scrolled to the Stats section.
- Pushed screens slide in from the right, and back returns to the screen they came from. The owning tab stays
  highlighted: Workout → Plan, Analysis → Today, Connections → Today.
- Pushed screens use a plain back stack held in `AppNav` state (no Navigation library).

### Screens

These follow the handoff README section by section, with the changes listed here.

- **Today:**
  - The header eyebrow shows the Viking phase and week.
  - The sync tags come from `SyncTimes`.
  - The ring reuses `ReadinessDial` and its motion.
  - The Jarvis note is the newest `jarvis` chat row, else the forecast's `why`.
  - The session card wraps the existing `RideCard` window.
  - The week bars show `sleipnir_daily_load` against `estLoad` for planned days.
  - The last-ride row opens Analysis.
  - The existing sleep card, illness card and checklist stay below.
- **Plan:**
  - The phase strip, then the 7-day grid, then the selected day: shift tags from `life_shifts`, session rows, and the
    Jarvis footnote (`moved.reason`, else the phase's progression line).
  - A rest day after a night shift shows the sleep plan line from `planCard`.
- **Workout:** as the README describes. "Send to fenix" calls `pull` and shows the fired/queued text. "Ask Jarvis"
  opens Jarvis with "Can you adjust <title>?" in the composer, not sent.
- **Ride (live):** as the README describes. See Live ride below.
- **Analysis:** as the README describes. The route is drawn on a Canvas from the decoded polyline (no map tiles).
  The best PR segment is marked in the segment list. Highlighting it on the route needs Strava's effort start/end
  indexes and is deferred to a follow-up.
- **Recovery:**
  - Tiles, the HRV line with its 30-day normal band (from `history`), sleep stages from `life_health`, then the
    fitness/fatigue/form chart and the tomorrow card.
  - Then the Stats section (hexagon, rows, detail sheet) and the Trends section (range switch, charts, drivers,
    patterns).
  - Sleep stages need `life_health` stage minutes, which the app doesn't read yet. `DayMetrics` gains `deepMin`,
    `remMin`, `lightMin`, `awakeMin`, `sleepStart`, `sleepEnd`, filled by `huginn-compute` into `huginn_days.metrics`
    (backend step 1).
- **Jarvis:**
  - Bubbles, timestamps, the typing indicator while a send is in flight, quick-reply chips, a pinned composer, and the
    mic via `SpeechRecognizer`.
  - A failed send stays with a retry icon and is retried with the same `clientId`.
  - Realtime on `sleipnir_chat` (supabase-kt `realtime-kt`) while the screen is open, with a 15 s poll as fallback.
- **Connections:**
  - Four cards with their last-sync tags.
  - The toggles "Jarvis may change the plan" and "Mirror chat to Telegram", and the km/mi switch, all in
    `sleipnir_prefs`.
  - "Workouts on the fenix" shows `vikingGarmin` as on/off text.
  - Sync now calls `compute`, then `pull`, then a refresh, and reads "Synced just now" or "Queued for Jarvis's
    13:09 run".

### Live ride

- `RideRecorder` is a foreground service (type `location|connectedDevice`) with these states: `IDLE`, `RUNNING`,
  `PAUSED`.
- GPS comes from FusedLocation at 1 s. Heart rate comes from BLE Heart Rate Service `0x180D`, characteristic `0x2A37`,
  from the fenix's "Broadcast Heart Rate". The app scans for the service and remembers the device address.
- Step guidance comes from `:core`'s `stepCursor(steps, elapsedS)`. The phone vibrates on each step change.
- Lap marks a lap. Stop saves the track locally (DataStore/JSON) and opens Analysis on a "pending sync" view built
  from the phone's track. When a `sleipnir_rides` row for that start time (±10 min) arrives, the local track is
  dropped.
- The planned elevation profile is the planned route's, when known. For a ride with no route, the tile shows the
  climb so far.
- Permissions: fine location, `BLUETOOTH_SCAN`/`CONNECT`, notifications, and the foreground service, behind a
  rationale screen like `PermissionsRationaleActivity`.

### Units

The km/mi choice applies to distance and speed everywhere (`1 km = 0.621371 mi`). Elevation is always in metres and
temperature in °C.

## Build order and repo split

| Step | Repo | What |
|---|---|---|
| 1 | SoloLeveling | Migration `0043`, routine §7 raw copy, `_shared/sleipnir/{rides,load,plan}.ts`, `chat`/`prefs`/`pull` actions, `remember()` mirror, `DayMetrics` stage fields, briefing form line |
| 2 | diamond-ready `:core` | Models, Snapshot fields, API and Repository reads, step blocks, collapse, cursor, form label, units, polyline decode |
| 3 | diamond-ready `:app` | Five tabs, push stack, Today rework, Plan |
| 4 | `:app` | Workout and Send to fenix |
| 5 | `:app` | Analysis |
| 6 | `:app` | Recovery with Stats and Trends merged, widget deep link |
| 7 | `:app` | Jarvis chat |
| 8 | `:app` | Connections |
| 9 | `:app` | Live ride (riskiest, last) |

Each step has a plan in `docs/superpowers/plans/2026-12-11-sleipnir-<n>-*.md`. Step 1 must be merged and deployed
before step 2's reads return anything. Steps 2–9 build and pass CI without it (tables missing means "not loaded").

## Decisions (owner, 11 Dec 2026: "go with your picks")

1. **Routine trigger:** build `pull` as designed. It fires the routine's API trigger when the two Supabase secrets
   `JARVIS_SYNC_TRIGGER_URL` and `JARVIS_SYNC_TRIGGER_TOKEN` are set; until then, Sync now and Send to fenix honestly
   say "queued for the HH:MM run". Adding the secrets later needs no code change.
2. **"Jarvis may change the plan":** step 8 stores the toggle but nothing acts on it yet, and its subtitle says so.
   Viking's planner keeps swapping on readiness as today. Wiring the toggle into the planner (off = keep the hard ride
   and send an Accept/Keep suggestion on Telegram; only the `readinessWhy` swap, never the deload, cap or night-shift
   swaps) is a separate, later SoloLeveling PR, once the owner has seen how often it swaps.
3. **Workouts on the fenix:** read-only in Connections ("On"/"Off", "Set in THE SYSTEM"). `prefs.vikingGarmin` is
   only changed in THE SYSTEM, because it also controls the strength import.
4. **Gym load:** a fixed `gymSessionLoad = 60` per Viking gym session (config value, retunable).
5. **Strava detail:** proceed. If the routine's Strava connector can't return segment efforts or the altitude stream,
   Analysis ships without segments and elevation (with the "Segments arrive when Strava syncs" note), and step 1's
   final check reports which fields are missing.

## Left to the builder

- The downsampling method, the exact `jarvisNote` template wording (plain, no emoji) and chart styling, within the
  Huginn theme.
- Supabase Realtime vs poll-only, if `realtime-kt` adds trouble in CI. The poll is the floor.
- How the push stack animates (shared `AnimatedContent` with a slide spec).
- Test granularity beyond each plan's named tests.
