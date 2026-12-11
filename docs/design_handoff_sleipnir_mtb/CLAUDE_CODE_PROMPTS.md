# Sleipnir: Claude Code prompts

Paste these one at a time, in order. Wait for each step to finish, review it, merge it, then paste the next.
Before you start, put the `design_handoff_sleipnir_mtb/` folder in **both** repos at `docs/design_handoff_sleipnir_mtb/`.

Two decisions are already baked in: Huginn's current look is kept, and Stats and Trends merge into Recovery. To change either, edit the line marked DECISION in prompt 0.

---

## 0. Kick-off (diamond-ready): run once, first

```
Read docs/design_handoff_sleipnir_mtb/README.md in full, plus docs/superpowers/specs/2026-12-04-huginn-design.md
and 2026-12-06-huginn-ride-weather-design.md. Open docs/design_handoff_sleipnir_mtb/Sleipnir MTB.dc.html as the
visual and behavior reference (it is a design prototype, not code to port).

DECISIONS: keep Huginn's current theme (Black/Amber/Red/Green, Barlow Condensed); use the prototype for layout and
behavior only. Stats and Trends merge into a new Recovery tab. Bottom bar: Today, Plan, Ride, Recovery, Jarvis.

Do not write code yet. Write docs/superpowers/specs/2026-12-11-sleipnir-design.md: a spec in the same style as
the existing Huginn specs (Intent, Goals, Non-goals, Anti-goals, Approaches, Design, Left to the builder). Split it
between backend work (SoloLeveling repo) and app work (this repo). Then write
docs/superpowers/plans/2026-12-11-sleipnir-*.md, one plan per build step 1–9 from the README. List any questions
you need me to answer before step 1. Commit on a branch named sleipnir-spec and open a PR.
```

## 1. Backend (SoloLeveling repo)

```
Read docs/design_handoff_sleipnir_mtb/README.md and the Sleipnir spec/plans in Wolfberserkr/diamond-ready
(docs/superpowers/specs/2026-12-11-sleipnir-design.md). Implement build step 1 in this repo:

- Migration continuing THE SYSTEM's numbering: tables sleipnir_rides, sleipnir_daily_load, sleipnir_chat,
  sleipnir_prefs. Owner-only RLS like viking_docs. Additive only, never alter existing tables.
- Jarvis's Strava sync: for each ride, store distance, moving time, elevation gain, avg/max HR, time in the
  5 HR zones, summary polyline, elevation profile downsampled to ~100 points, and segment efforts (name,
  distance, elapsed, PR rank, KOM rank, delta vs previous best).
- Daily load per day (rides + gym sessions), and CTL (42-day EWMA), ATL (7-day EWMA) and form, in
  _shared with unit tests that take `today` as an argument.
- sleipnir_chat: owner messages trigger the Jarvis routine; replies are inserted as role=jarvis and also written to
  life_outbox so they reach Telegram. Owner Telegram messages are written into sleipnir_chat too, so it is one thread.
- sleipnir_prefs: push_workouts, jarvis_may_adjust, mirror_telegram, units.
- A huginn edge-function action "pull" that asks Jarvis for an immediate Garmin/Strava sync.

Run the existing tests and the deploy workflow's checks. Open a PR.
```

## 2. Core models and logic (diamond-ready :core)

```
Implement Sleipnir build step 2 per docs/superpowers/plans/2026-12-11-sleipnir-*.md. In :core only:
- Serializable models PlanDay, RideDetail, Segment, DailyLoad, ChatMsg, SleipnirPrefs. Add them to Snapshot as
  nullable fields, where null means not loaded (same rule as plans/shifts/ride).
- Pure functions with tests: workout → zone blocks (minutes, zone) and a collapsed step list ("Climb ×N");
  the live step cursor (elapsed seconds → current step, seconds left, next step); form label (fresh / productive /
  overreaching); unit conversion km/mi.
- Extend HuginnApi and Repository to fetch the new tables.
Run ./gradlew :core:test. Open a PR.
```

## 3. Today and Plan (diamond-ready :app)

```
Implement Sleipnir build step 3. Replace the tab set in AppNav with Today, Plan, Ride, Recovery, Jarvis (Ride is the
centre item, styled as an outlined circle). Rework TodayScreen to match the prototype's Today screen:
- header with the block/week eyebrow and a Connections icon button
- sync tags (Garmin/Strava/Jarvis last-ingest times; muted "6h ago" when stale)
- the readiness ring with contributors and the tomorrow row
- the Jarvis note
- today's session card with the existing RideCard window inside, plus Start ride and Workout buttons
- the weekly load bars
- the last ride row
Keep the existing sleep plan card and checklist below. Build PlanScreen:
- block strip and 7-day grid
- selected day's sessions, with shift tags from life_shifts
- the Jarvis footnote
Use the existing theme. Build in CI and post the APK link.
```

## 4. Workout detail and Send to fenix

```
Implement Sleipnir build step 4: a WorkoutScreen pushed from Today and Plan:
- title block and three stats
- zone bar chart and step list
- gym variant with exercise rows
- "Send to fenix" calls the backend to push the Garmin workout via Jarvis and shows "On your fenix" once confirmed
- "Ask Jarvis" opens the Jarvis tab with a prefilled message
Slide-in transition from the right; back returns to the screen it came from.
```

## 5. Ride analysis

```
Implement Sleipnir build step 5: an AnalysisScreen from sleipnir_rides:
- route drawn from the polyline on a Canvas, with the best PR segment highlighted
- six stats, HR-zone bars, elevation area chart
- Strava segment list (trophy icon for PRs)
- Jarvis takeaway
Open it from Today's last-ride row, from done rides in Plan, and after a live ride ends.
```

## 6. Recovery (merge Stats + Trends)

```
Implement Sleipnir build step 6: a RecoveryScreen containing, in order:
- HRV/RHR/Body Battery tiles
- 14-night HRV with the normal band
- sleep stages bar
- the 42-day fitness/fatigue/form chart
- tomorrow's forecast card
Then the existing Stats content (hexagon, stat rows, detail sheet) and the existing Trends charts as sections.
Keep the stats widget's deep link working: it should now open Recovery, scrolled to Stats.
```

## 7. Jarvis chat

```
Implement Sleipnir build step 7: a JarvisScreen on sleipnir_chat with Supabase Realtime (polling fallback while the
screen is open):
- bubbles styled as in the prototype, with timestamps and a typing indicator while waiting for a reply
- quick-reply chips and a pinned composer
- a mic button using Android SpeechRecognizer
- failed sends stay visible with a retry icon
```

## 8. Connections

```
Implement Sleipnir build step 8: a ConnectionsScreen:
- four cards (Garmin Connect, Strava, Jarvis/Telegram, Health Connect), each with its last-sync time
- three toggles saved to sleipnir_prefs
- a "Sync now" button that calls compute() plus the new "pull" action, with a spinner and "Synced just now"
Add a km/mi unit setting.
```

## 9. Live ride

```
Implement Sleipnir build step 9: live ride guidance on the phone.
- A foreground service, RideRecorder, using FusedLocation for GPS and BLE Heart Rate (GATT 0x180D) from the
  fenix's Broadcast Heart Rate.
- States: idle / running / paused, plus lap and stop.
- The RideScreen matches the prototype: elapsed time, the current step card with countdown and next step, HR with
  zone, distance, climbed, feels-like, and the elevation marker.
- Step cues from the core step cursor; vibrate at each step change.
- On stop, save locally and open Analysis. Replace the local recording once the Garmin activity syncs via Strava.
- Ask for permissions with a rationale screen, like PermissionsRationaleActivity.
Test on the device with the watch broadcasting HR.
```
