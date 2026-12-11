# Handoff: Sleipnir (MTB training in Huginn)

## Overview
Sleipnir adds trail riding and strength training to Huginn, the owner's native Kotlin Android app (`Wolfberserkr/diamond-ready`). It covers readiness, a training plan that works around shifts and sleep, workout details pushed to the Garmin fenix 6X Pro, live ride mirroring, post-ride analysis from Strava, recovery trends, a chat with Jarvis and integration status. There is one rider (the owner), and it runs on Android only.

Data flows the same way as in Huginn today:
```
Garmin fenix 6X Pro / Strava ──Jarvis (every 3h)──▶ Supabase (SoloLeveling project)
                                                       │  edge functions (SoloLeveling repo)
                                                       ▼
                                   huginn_* / life_* / viking_docs / new sleipnir_* tables
                                                       │
                                     Kotlin app (diamond-ready) + Telegram (life-bot)
```
The app never talks to Garmin or Strava directly. Jarvis owns ingestion, and the app reads Supabase rows.

## About the design files
`Sleipnir MTB.dc.html` is a **design reference built in HTML**. It is a clickable prototype that shows the intended look and behavior. It is not production code. Rebuild it in the existing Huginn stack: Jetpack Compose, Material3 `Scaffold`/`NavigationBar`, supabase-kt, WorkManager, Glance. Pure logic goes in `:core` with unit tests, and UI goes in `:app`, following the same patterns as `TodayScreen`, `TrendsScreen` and `RideCard`.

To view the prototype, open the `.dc.html` file in a browser with `support.js` and `_ds/` next to it. It has three tweaks:
- **Readiness scenario** (ready / moderate / low): drives the copy, the plan and Jarvis's messages.
- **Units** (km / mi).
- **Start screen.**

## Fidelity
The prototype is **high-fidelity** for layout, hierarchy, copy and behavior. Its visual style (the Nocturne theme: blue-grey ground, blurple accent, Inter) differs from Huginn's current look (true black, amber/red/green bands, Barlow Condensed).

**Decision for the owner before building:**
- **(a) Adopt Nocturne app-wide:** retheme `ui/theme/*` with the tokens below.
- **(b) Keep Huginn's look:** use Huginn's tokens and treat the prototype as layout and behavior only. The readiness band colors (`Band.argb`) stay as they are.

Default if no decision is made: (b), so the app stays consistent.

## Navigation
The bottom bar has 5 items: **Today · Plan · Ride (centre, outlined circle) · Recovery · Jarvis**. Huginn's existing Stats and Trends tabs need a home. Recommendation: Stats moves into Recovery as a "Character" section, and Trends merges into Recovery, which already holds HRV, sleep and fitness/fatigue.

Pushed screens (not tabs): Workout detail, Ride analysis, Connections. Each has a back arrow. The tab that owns each one stays highlighted: Workout → Plan, Analysis → Today, Connections → Today.

Keep `Crossfade(tween(Motion.TAB_MS))` between tabs. Pushed screens slide in from the right.

## Screens

### 1. Today
**Purpose:** see the morning picture and start the ride.

Layout, top to bottom, with 16dp side padding and 12dp gaps:
1. **Header:** an eyebrow, `THU 10 DEC · BASE 2 · WEEK 3/4` (11sp, 0.08em tracking, muted), and the title "Morning, Wolf" (24sp/500). An icon button on the right (plugs icon) opens Connections.
2. **Sync tags:** `Garmin 06:48`, `Strava 06:50`, `Jarvis 06:52`. These are the last ingest times. The Jarvis tag uses the accent tint.
3. **Readiness card:**
   - A 118dp ring: 7dp stroke, round cap, arc = score/100, with a soft glow.
   - The score (40sp/500, tabular) and the band label (11sp caps) sit centred in the ring.
   - To the right, 2–3 contributors, each with an arrow icon (up/down/flat), a bold "HRV 61 ms" and a muted note ("Above your normal (54)").
   - Below a fading rule, a "TOMORROW 55 + why" row. Tapping it opens Recovery.
   - Source: `huginn_days.readiness` (`score`, `band`, `why[]`) and `forecast`.
4. **Jarvis note:** a 28dp circle avatar "J" and one sentence of guidance (Jarvis's latest coaching line). Tapping it opens Jarvis.
5. **Today's session card:**
   - Kicker "Today · Trail", with an outline tag for the duration.
   - Title (20sp/500) and subtitle.
   - An inset ride-window box, sourced from `life_ride_weather` (existing `RideRow`):
     - "Best window 07:15–08:35" with a verdict tag (Good/OK/Hard).
     - "Feels 29°, wind 24 km/h from E. Start into it."
     - The UV/rain line, plus the shift if there is one.
   - Two buttons: **Start ride** (primary outline) goes to Ride, and **Workout** opens Workout detail.
6. **This week:** 7 bars Mon–Sun, height = load. Done days are filled, today has an outlined tint, and planned days are neutral. A header shows "Load 412 / 640" (done / planned).
7. **Last ride row:** icon, "Arikok loop · Tue", "34.2 km · 486 m · 2 Strava PRs". Tapping it opens Ride analysis.

### 2. Plan
**Purpose:** see the week and open sessions.
- **Block strip:** segments Base 1 / Base 2 / Build / Peak, with flex sized by weeks and the current block partly filled.
- **7-day grid:** each cell shows the day abbreviation, the date and a status icon (check = done, moon = rest, barbell = gym, bicycle = ride). The selected day has an accent ring and tint. Today has a neutral ring.
- **Selected day:** a heading ("Today, Thursday 10") and a shift tag ("Night 23:00–07:00") from `life_shifts`.
- **Session rows:** icon tile, "KIND · DURATION" eyebrow, title, meta line, and a trailing status:
  - done → check in the accent color
  - openable → chevron
  - moved by Jarvis → bend-arrow
  - Tapping a done ride opens Analysis. Tapping a planned workout opens Workout detail.
- **Jarvis footnote** explaining the plan logic or the last change.
- Source: Viking `plan/current` (7 days: gym/ride/rest) plus `workouts`/`rides` for done status. A rest day after a night shift shows Jarvis's sleep plan (`life_day_plan`).

### 3. Workout detail
- Back arrow and a "when" label.
- Kicker, title (26sp/500), subtitle.
- Three stats: duration, est. load, time in Z4.
- **Zone chart:** an 86dp-tall bar per block, width ∝ minutes, height by zone (Z1 22%, Z2 42%, Z3 62%, Z4 82%, Z5 100%), with zone colors from the ramp.
- **Step list:** a 6dp zone-colored pill, the step name, the duration and the target line. Example: "Z4 · 158–168 bpm, seated, 70–80 rpm · descend easy". Climb repeats collapse into a single "Climb ×N" row.
- Gym workouts have no chart. Exercise rows show sets × reps and the load.
- Buttons:
  - **Send to fenix** becomes "On your fenix" with a check icon. This writes the Garmin workout through Jarvis; Viking `plan/current` already carries the Garmin workout.
  - **Ask Jarvis** opens chat prefilled with "Can you adjust <title>?".

### 4. Ride (live)
- **Status row:** a dot (blinks while recording) with "GPS ready · HR connected", "Recording · mirrored from watch" or "Paused". A tag shows "fenix 6X Pro".
- **Elapsed time:** 64sp/500, tabular.
- **Current step card:**
  - "NOW · step 3/12" and "2:14 left".
  - The step name, e.g. "Climb 2 of 3".
  - The target zone.
  - A progress bar with a glow.
  - "Next: …"
- **2×2 tiles:**
  - Heart rate, with the zone tag and a 5-segment zone bar
  - Distance, with the average speed
  - Climbed (m)
  - Feels-like temperature and wind
- **Elevation profile** of the planned route, with a vertical marker at the current position.
- **Controls:**
  - Idle: a single large **Start ride** pill.
  - Active: Lap (52dp), Pause/Resume (72dp, primary) and Stop (52dp).
  - Stop saves the ride and opens Analysis.

**Feasibility:** Garmin does not stream live activity data to third-party phone apps. Implement this screen as a **phone-side companion**:
- HR comes from the fenix's "Broadcast Heart Rate" over BLE (standard HR GATT profile, `0x180D`).
- GPS comes from the phone (FusedLocation), recorded in a foreground service.
- Interval cues are computed from the planned workout.

The fenix still records the official activity, which reaches Strava and Jarvis as usual. The phone recording is only for in-ride guidance and is discarded once the Garmin activity syncs. An optional later version is a Connect IQ data field.

### 5. Ride analysis
- Header: back arrow, date and time, and a "Synced" tag (from Strava).
- Kicker and title ("Arikok loop").
- **Route map**, about 340×170 at a 2:1 aspect: the route polyline (accent-700, 3dp) with the best PR segment highlighted in the accent with a glow, and a start marker. Use the Strava `map.summary_polyline` on a dark map style (MapLibre with a dark style, or a plain Canvas polyline on a neutral ground).
- **Six stats** in a 3-col grid: distance, moving time, climbed, avg HR, load, aerobic TE.
- **HR zones:** 5 horizontal bars with minutes and %.
- **Elevation profile:** area chart.
- **Strava segments:** trophy icon for a PR, name, distance · rank, time and the PR delta.
- **Jarvis takeaway:** one paragraph.

**New data needed (Jarvis/SoloLeveling):** Viking `rides` currently stores `minutes`, `z2`, `type`, `load`, `te` and `strava`. Add a `sleipnir_rides` table (or extend the rides doc) holding:
- `distance_m`, `moving_s`, `elev_gain_m`, `avg_hr`, `max_hr`
- `zone_s[5]`
- `polyline`
- `elev_profile[]` (downsampled to ~100 points)
- `segments[{name, distance_m, elapsed_s, pr_rank, kom_rank, delta_s}]`, from Strava `segment_efforts`
- `jarvis_note`

### 6. Recovery
- Eyebrow "FROM GARMIN · 06:48" and title.
- **Three tiles:** HRV (normal 48–60), Resting HR (baseline), Body Battery (morning high).
- **HRV, 14 nights:** a line, plus a translucent band for the 30-day normal and a glowing dot on the latest value.
- **Sleep:** a stacked bar (Deep / REM / Light / Awake) with legend, total, and bed → wake times. Source: `life_health.data` (`deepMin`, `remMin`, `lightMin`, `awakeMin`, `sleepStart`, `sleepEnd`).
- **Fitness · fatigue · form, 42 days:** CTL as a solid accent line, ATL dashed accent-300, form as neutral, with a dashed zero line. Show the three current values, and label form as "productive", "fresh" or "overreaching".
  - CTL = 42-day EWMA of daily load.
  - ATL = 7-day EWMA.
  - Form = CTL − ATL.
  - Compute these in `:core` from ride `load` plus gym session load.
- **Tomorrow card:** forecast plus Jarvis's sleep/nap plan.
- If Stats/Trends merge here, append the existing Huginn sections below.

### 7. Jarvis
- **Header:** a 36dp glowing "J" avatar, "Jarvis", the subtitle "Coach · mirrored to Telegram", and a mic icon button.
- **Messages:**
  - Jarvis bubbles: surface color, radius 14/14/14/4.
  - Owner bubbles: accent-800 fill with an accent-700 ring, radius 14/14/4/14.
  - A timestamp under each bubble.
  - A typing indicator (3 blinking dots) while waiting.
- **Pinned composer:** a horizontal row of quick-reply chips ("Move today's ride", "How's my form?", "Swap to gym", "Plan Sunday's long ride"), then a pill input and a send icon button. Enter sends.
- **Backend:** a new `sleipnir_chat (id, user_id, role, text, created_at, source)` table.
  - App sends insert role=`owner`. A Supabase trigger or edge function forwards the message to the Jarvis routine.
  - Replies are inserted with role=`jarvis` and mirrored to Telegram through `life_outbox`.
  - Telegram messages from the owner flow back into the same table, so there is one thread in both places.
  - The app subscribes with Supabase Realtime, falling back to polling when the screen is open.
- Mic: Android `SpeechRecognizer` to text. No custom voice stack.

### 8. Connections
- Back arrow, title, and one explanatory line.
- **Four cards:** icon tile, name, account, a "last sync" tag and a data description.
  - Garmin Connect (fenix 6X Pro)
  - Strava (Wolfberserkr)
  - Jarvis (Telegram · life-bot)
  - Health Connect (Arboleaf scale; Huginn already has `HealthConnectWeightSync`)
- **Toggles:** "Push workouts to fenix", "Jarvis may change the plan" (off means suggest, then approve), "Mirror chat to Telegram". Store these in a `sleipnir_prefs` row so Jarvis can read them.
- **Sync now:** the icon spins while running, and the label goes "Syncing…" → "Synced just now". It calls the existing `compute()`, plus a new action that asks Jarvis for an immediate Garmin/Strava pull.

## Interactions and behavior
- **Readiness band → plan:** when a band is Low, Jarvis may swap intervals for Z1 + mobility and move the hard session (shown as "moved" in Plan). When the band is Moderate, it may trim reps. Only if the "may change the plan" toggle is on; otherwise Jarvis posts a suggestion with Accept/Keep buttons.
- **Ride window:** follows `huginn-ride-weather-design.md` exactly. Never schedule inside a shift, sleep, nap or darkness.
- **Ring:** animate the arc on load over 600ms (reuse `ReadinessDial` motion).
- **Stale data:** if Garmin's last sync is more than 6h old, the sync tag reads "Garmin 6h ago" in muted text. Never show stale data as fresh.
- **Units:** km or mi, set app-wide in prefs. Elevation is always in metres.
- **Empty/error states:** when there's no ride row, hide the window box. When the chat send fails, keep the bubble with a retry icon. When offline, use the cached `Snapshot` (existing pattern).
- **No emoji anywhere** (the owner's standing rule).

## State (app)
Extend `Snapshot` with these fields. Each is nullable and null means not loaded, as in the existing fields.
- `plan: List<PlanDay>?`
- `rides: List<RideDetail>?`
- `load: List<DailyLoad>?`
- `chat: List<ChatMsg>?`
- `prefs: SleipnirPrefs?`

Live ride state lives in a foreground-service-backed `RideRecorder`: `idle`, `running` or `paused`, with elapsed time, the current step, HR, distance and elevation.

## Design tokens (Nocturne, if option a)
**Colors**
- Background `#161826`, surface `#232532`, text `#e9e9ed`, accent `#9184d9`.
- Accent ramp: 100 `#f5f4ff` · 300 `#d2cefd` · 400 `#b5abfc` · 500 `#968ae0` · 600 `#796cbf` · 700 `#5d5294` · 800 `#423a6a` · 900 `#2b2741`.
- Neutral ramp: 300 `#cfd3e5` · 400 `#b2b6ca` · 500 `#9397ab` · 600 `#75798c` · 700 `#595d6c` · 800 `#3f424d` · 900 `#292b31`.
- Zone colors: Z1 neutral-700, Z2 accent-700, Z3 accent-600, Z4 accent-500, Z5 accent-300.
- The glow is the accent at 35–70% alpha with a 6–18dp blur.
- Dividers fade to transparent over 48dp at each end.

**Type:** Inter at 400/500 only (headings never above 500). Sizes: 64 / 40 / 26 / 24 / 22 / 20 / 17 / 15 / 14 / 13 / 12 / 11 / 10. Numerals are tabular. Kickers are 10sp uppercase with 0.1em tracking.

**Shape and spacing:** radius 8dp (cards, tiles, buttons), 14dp (bubbles, large cards), and pills. Screen padding 16dp, gaps 12dp, card padding 12–14dp. Minimum touch target 44dp.

**Buttons:** primary is a 1dp accent outline on a transparent background, never a filled button.

**Icons:** Phosphor (regular).

## Assets
No images. Icons are Phosphor. The route map comes from the Strava polyline. The proposed name "Sleipnir" (Odin's horse, a companion to Huginn) can be renamed freely.

## Files
- `Sleipnir MTB.dc.html`: the prototype (all 8 screens, plus the logic class with sample data).
- `support.js`, `_ds/…/styles.css`: needed to open the prototype. The stylesheet holds all the Nocturne tokens.
- Related specs in the repo: `docs/superpowers/specs/2026-12-04-huginn-design.md`, `2026-12-06-huginn-ride-weather-design.md`.

## Suggested build order
1. Backend (SoloLeveling): `sleipnir_rides` ingestion from Strava, daily load and CTL/ATL, `sleipnir_chat` and `sleipnir_prefs`.
2. `:core` models, mappers and tests (zone blocks, step collapsing, form label, live step cursor).
3. Today and Plan.
4. Workout detail and Send to fenix.
5. Analysis.
6. Recovery merge.
7. Jarvis chat.
8. Connections.
9. Live ride (foreground service + BLE HR), last because it is the riskiest.
