# "Next on your watch" home-screen widget

*Design, 19 Dec 2026. Short design: a small project in THE SYSTEM's Android app.*

## Intent

One look at the phone's home screen tells the owner what Jarvis has put on the watch next and why,
without opening the app. It shows the same thing as the Today tab's **Next on your watch** card
(`src/features/viking/watchCard.ts`, `nextOnWatch`). Tapping the widget opens the Today tab.

## Goals

- A resizable home-screen widget in THE SYSTEM's Android app (`com.wolfberserkr.thesystem`).
- **4×2 (default):** the "NEXT ON YOUR WATCH" label, then Today, Tomorrow or the date (the web card's rule),
  then the session or ride title. A gym day lists its first 3 exercise targets. A ride day shows the code,
  minutes and target zones. Any swap reason goes on one line (`reason`), shortened to fit.
- **2×2:** the title and the when only ("Upper A · Today").
- It refreshes about once an hour, and also as soon as the app has loaded a plan.
- Offline, it keeps the last plan and shows "as of HH:MM".
- When signed out, or when Jarvis has no plan, it shows one short line.
- Tapping it opens the app on the Today tab.

```
4×2
┌───────────────────────────────────┐
│ NEXT ON YOUR WATCH        Today   │
│ Upper A · Push focus              │
│ Bench press    80 kg · 4 × 6      │
│ OHP            45 kg · 3 × 8      │
│ Pull-up     assist 10 kg · 3 × 8  │
│ ↻ Hard ride moved: Lower B tmrw   │
└───────────────────────────────────┘
```

## Non-goals

- Ticking, skipping or editing from the widget. It is read-only, like the rest of Viking.
- Huginn's widgets. Huginn (Kotlin, in diamond-ready) is a separate app and is not touched.
- iPhone or web.

## Anti-goals

- **Disagreeing with the watch or the Today card.** The widget and the card must come from one shared
  function, so they can't drift apart.
- **Breaking the app's sign-in.** The widget must never use or refresh the web app's Supabase session.
  Supabase rotates refresh tokens, so a second user of the same session could sign the app out.

## Constraints

- Capacitor 7 Android shell. `MainActivity.java` is a bare `BridgeActivity`, there is no Kotlin plugin,
  minSdk is 23 and compileSdk 35. The APK is built by `.github/workflows/android.yml`.
- Jarvis's plan lives in `viking_docs` (`coll='plan'`, `doc_id='current'`, the next 7 days). It is rebuilt
  about every 3 hours. Row-level security is owner-only.
- Edge functions are deployed by `deploy.yml`. Each one needs a line there and a `config.toml` entry.
- No new tables. `viking_docs` only accepts a fixed list of collections (`viking_docs_coll_check`), so migration
  `0043_viking_widget.sql` adds `widget` and a unique index on the key hash (found in review).

## Approaches

| | How the widget gets the plan | Trade-off | Verdict |
|---|---|---|---|
| A | The web app hands the widget a snapshot of the next 7 days' cards when it loads the plan | No server work. But the widget misses Jarvis's swaps until the app is opened, so it can disagree with the watch. | Dropped |
| B | The native widget shares the web app's Supabase session | Fresh data, but refresh-token rotation means two users of one session can sign the app out | Dropped |
| **C** | **A widget key plus a small edge function that returns the cards** | Fresh hourly and the app's session is never touched. Costs one edge function and a native HTTP call. | **Claude's call** |

The owner chose The System's app over Huginn. The data path (C) is Claude's call; the owner handed over the how.

## Design

**Shared card logic.** Move the pure part of `nextOnWatch` into
`supabase/functions/_shared/viking/watchCard.ts`. Keep a re-export in `src/features/viking/watchCard.ts`
(the same pattern as `vikingData.ts`), so the Today card and the edge function use one function. Add
`watchCards(plan)`: one card per non-rest day in the plan, in date order. Ride cards gain `zones`
from `RIDES[code].zones`. The web card ignores the new field.

**Widget key.** In the native app only (`Capacitor.isNativePlatform()`), the signed-in web app makes a
random 32-byte key once. It stores the key's SHA-256 hash in `viking_docs` (`coll='widget'`,
`doc_id='key'`, `{hash, createdAt}`) and hands the raw key, the Supabase URL and the anon key to native
code through a small local Capacitor plugin (`WidgetBridge`). Native code keeps them in
`SharedPreferences`.
- Signing out calls `WidgetBridge.clear()` and deletes the doc. The widget then shows "Sign in to The System".
- A new key replaces the old one, so a reinstall or a new phone just works.

**Edge function `watch-widget`** (`verify_jwt = false`). It takes `POST` with an `x-widget-key` header.
It hashes the key, finds the `viking_docs` row with `coll='widget'`, `doc_id='key'` and a matching hash
(service role), loads that user's `plan/current` and returns
`{ builtAt, cards: watchCards(plan) }`. If there is no plan, `cards` is `[]`. A missing or unknown key
gets 401. The function is read-only.

**Native widget** (Java and RemoteViews, no new libraries):
- `WatchWidgetProvider` (an `AppWidgetProvider`) with `updatePeriodMillis` set to 1 hour. Each update
  fetches in the background (`goAsync`, about 8 s timeout).
- It caches the last good response in `SharedPreferences` with its fetch time.
- It picks the first card with `date ≥` the phone's local date, so the widget rolls over at midnight
  from the cache even without the network.
- The layout is chosen by size: 2×2 or 4×2 and up. The style is THE SYSTEM's dark look (`#05060d`
  background, amber accent).
- A tap launches `MainActivity` with `tab=today`. `WidgetBridge` passes that to the web app, which
  switches to Today (on launch, and through a listener when the app is already open).
- `WidgetBridge.refresh()` is called after each plan load, so the widget updates at once.

**Text the widget shows** (Claude's wording):
- "Jarvis hasn't built a plan yet."
- "Only rest days are planned."
- "Sign in to The System."
- "as of 14:05", shown only when the last fetch failed.

## Tests

- **Unit tests (vitest):** `watchCards` covers gym and ride days, rest days skipped, swap reasons and
  ride zones. The existing card behaviour stays the same through the re-export.
- **Edge function:** a pure handler core (key → user → cards), tested with a fake store, as Huginn's
  store tests do.
- **Android:** CI's existing `assembleRelease` is the build check. The widget is checked by hand on the
  phone.

## Left to the builder

- Exact RemoteViews layouts, text sizes and the widget preview image.
- The plugin's method names beyond `setKey`, `clear`, `refresh` and the launch-tab hand-off.
- How long reason text is cut (end with an ellipsis).
