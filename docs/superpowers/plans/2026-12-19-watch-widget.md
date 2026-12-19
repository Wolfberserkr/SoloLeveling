# "Next on your watch" Widget Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Add a home-screen widget to THE SYSTEM's Android app. It shows the next training day from Jarvis's plan, and tapping it opens the Today tab.

**Architecture:**
- The card logic moves into `supabase/functions/_shared/viking/watchCard.ts`. The Today card and a new edge function, `watch-widget`, both use it.
- The native app holds a random widget key. Its hash is stored in `viking_docs` (`coll='widget'`) and the edge function checks it.
- A Java `AppWidgetProvider` fetches the cards hourly, caches them and draws RemoteViews.
- A small local Capacitor plugin, `WidgetBridge`, links the web app to the native side.

**Tech Stack:**
- TypeScript, React and vitest for the web side.
- Deno for the Supabase edge function.
- Java with Capacitor 7 and Android RemoteViews for the widget.
- JUnit 4 plus `org.json` for the native unit tests.

**Spec:** `docs/superpowers/specs/2026-12-19-watch-widget-design.md`

## Global Constraints

- There is no Android SDK in the dev container. Android code is verified by CI (`.github/workflows/android.yml` runs on every branch push). Read the run's log with `gh api`.
- There is no Deno locally. Install it for checks with `npm i -g deno`. CI's `deno-check` job is the gate.
- No new tables and no migration. Widget keys live in `viking_docs` (`coll='widget'`, `doc_id='key_<first 12 hex of hash>'`, `data={hash, createdAt}`).
- The widget must never read, store or refresh the web app's Supabase session.
- The widget key is never logged, on either side.
- Java only: no Kotlin plugin and no new Android libraries. The only addition is `testImplementation 'org.json:json:20240303'`.
- minSdk 23. Widget size is chosen from `OPTION_APPWIDGET_MIN_WIDTH`: under 180 dp is small, otherwise wide.
- Copy, exactly:
  - Label: `NEXT ON YOUR WATCH`
  - No plan: `Jarvis hasn't built a plan yet.`
  - No day ahead: `Only rest days are planned.`
  - No key: `Sign in to The System.`
  - Stale: `as of HH:MM` (24 h, phone time)
  - Never fetched and no cache (e.g. the function isn't deployed yet): `Can't reach the server.`
- The when label follows the web card's rule: `Today`, `Tomorrow`, otherwise `fmtD`'s format from `_shared/viking/logic.ts`: day and short month, e.g. `28 Dec`.
- Colors: background `#05060d`, amber accent `#FFB000` for the label and the swap line, text `#E8E8EE`, muted `#8A8FA3`.

## Review Focus

1. **The key doc write fails or the key is revoked.** The widget must not stay broken. Native code stores the key only after the doc write succeeds. On a 401, native code deletes its key, so the next app open makes a new one. (Tasks 3 and 4 have the tests.)
2. **Signing out while offline.** Deleting the doc fails, but the native key is still cleared and sign-out still happens. A leftover doc is harmless. (Task 3 test.)
3. **Jarvis hasn't rebuilt for days.** Every card is in the past, so the widget shows `Only rest days are planned.` This matches the web card, which can't tell these cases apart either. (Task 4 `pickCard` test.)
4. **A gym day with no targets, or very long names and reasons.** The widget shows the title and sub only. Every text view is `maxLines=1` with `ellipsize=end`. (Task 1 test, Task 4 layouts.)
5. **The app is opened from the widget while already running.** `onNewIntent` must still switch to Today, through the `openTab` listener. (Task 4 by hand. Task 3 subscribes the listener.)

---

### Task 1: Shared card logic with `watchCards`

**Files:**
- Create: `supabase/functions/_shared/viking/watchCard.ts`
- Modify: `src/features/viking/watchCard.ts` (re-export the shared module; keep `PlanState` and `nextPlanState` here)
- Test: `tests/vikingWatchCard.test.ts`

**Interfaces:**
- Produces, in `_shared/viking/watchCard.ts`:
  - `WatchRow = { name: string; rx: string }`
  - `WatchDayCard = { date: string; kind: 'gym' | 'ride'; title: string; sub: string; rows: WatchRow[]; zones: string[]; reason: string | null }`
  - `WatchCard = { none: 'no-plan' | 'rest' | 'offline' } | WatchDayCard`
  - `watchCards(plan: PlanCurrent | null): WatchDayCard[]` returns one card per non-rest day, in the plan's date order.
  - `nextOnWatch(plan: PlanCurrent | null | 'offline', today: string): WatchCard` returns the first of `watchCards` with `date >= today`.
- How to build it:
  - Import from `./data.ts`, `./bikePlan.ts` and `./planner.ts`, with Deno-style `.ts` extensions, as the other `_shared/viking` files do.
  - Ride cards: `zones = RIDES[code]?.zones ?? []`. Gym cards: `zones = []`.

- [ ] **Step 1: Write the failing tests.** In `tests/vikingWatchCard.test.ts`:
  - Add `zones: []` to the expected gym card.
  - Change the swapped-ride expectation to `zones: ['Z2']` (E1).
  - Add a `describe('watchCards')` block with these tests:
    - `it('lists every non-rest day in date order, past days included')`: three days (ride E1 on 11-26, rest on 11-27, gym UB on 11-28). Expect a length of 2, with `[0].date === '2026-11-26'` and `[1].kind === 'gym'`.
    - `it('gives a ride its target zones')`: ride H1. Expect `zones` to equal `['Z2', 'Z4']`.
    - `it('keeps a gym day with no targets as title and sub only')`: gym `LA` with no `targets`. Expect `rows` to equal `[]` and `title` to equal `SESS.LA.n`.
    - `it('is empty with no plan')`: `watchCards(null)` equals `[]`.
  - Import `watchCards` through `@/features/viking/watchCard`, so the re-export is tested too.
- [ ] **Step 2:** Run `npx vitest run tests/vikingWatchCard.test.ts`. Expected: FAIL (`watchCards` is not exported, and `zones` is missing).
- [ ] **Step 3:** Move the card code into the shared file and build `nextOnWatch` on `watchCards`. In `src/features/viking/watchCard.ts`, put `export * from '../../../supabase/functions/_shared/viking/watchCard.ts';` and keep `PlanState` and `nextPlanState`.
- [ ] **Step 4:** Run `npm test && npx tsc --noEmit -p .`. Expected: all PASS, and no type errors (the Today card in `VikingApp.tsx` ignores `zones`).
- [ ] **Step 5:** Commit: `feat(viking): shared watch cards for the Today card and the widget`.

### Task 2: `watch-widget` edge function

**Files:**
- Create: `supabase/functions/_shared/viking/widget.ts` (pure core)
- Create: `supabase/functions/watch-widget/index.ts`
- Modify:
  - `supabase/config.toml` (add `[functions.watch-widget]` with `verify_jwt = false` and a two-line comment in the style of the others)
  - `.github/workflows/deploy.yml` (add `supabase functions deploy watch-widget --remote="$SUPABASE_PROJECT_REF" --no-verify-jwt --yes`)
  - `.github/workflows/ci.yml` (add `deno check … supabase/functions/watch-widget/index.ts`)
- Test: `tests/vikingWidget.test.ts`

**Interfaces:**
- Consumes: `watchCards`, `WatchDayCard` (Task 1).
- Produces, in `_shared/viking/widget.ts`:
  - `hashKey(key: string): Promise<string>` returns the lowercase hex SHA-256, using `crypto.subtle`.
  - `WidgetStore = { userByHash(hash: string): Promise<string | null>; plan(userId: string): Promise<PlanCurrent | null> }`
  - `WidgetReply = { status: 200; body: { builtAt: string | null; cards: WatchDayCard[] } } | { status: 401; body: { error: string } }`
  - `widgetReply(key: string | null, store: WidgetStore): Promise<WidgetReply>`. A key that is `null` or shorter than 32 characters gets a 401 without calling the store. An unknown hash gets a 401. Otherwise it returns `{builtAt: plan?.builtAt ?? null, cards: watchCards(plan)}`.
- The HTTP contract (Task 4 relies on it):
  - Request: `POST /functions/v1/watch-widget` with headers `x-widget-key`, `apikey: <anon>` and `Authorization: Bearer <anon>`.
  - Reply: 200 with `{builtAt, cards}` as above, or 401. Anything else counts as a temporary failure.
- In `index.ts`, copy `huginn/index.ts`'s shape: a service-role client, then `json` and `CORS_HEADERS` from `_shared/auth.ts`. Only `POST` and `OPTIONS` are allowed, and any thrown error becomes a 500. The store does two queries:
  - `viking_docs` where `coll='widget'` and `data->>hash` equals the hash, with `limit(1)`, selecting `user_id`.
  - `viking_docs` where `coll='plan'` and `doc_id='current'` for that user, using `.data`.

- [ ] **Step 1: Write the failing tests** in `tests/vikingWidget.test.ts`, with a fake store that records its calls:
  - `it('hashes a key to lowercase hex sha-256')`: `await hashKey('abc')` equals `'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad'`.
  - `it('refuses a missing or short key without touching the store')`: `null` and `'x'.repeat(31)` give `status === 401`, and the store has 0 calls.
  - `it('refuses an unknown key')`: `userByHash` returns `null`, which gives 401.
  - `it('returns the cards of the key owner\'s plan')`: the plan has one gym and one rest day. Expect status 200, `body.cards.length === 1` and `body.builtAt === plan.builtAt`, and `plan` was called with the user id the store returned.
  - `it('returns no cards when the owner has no plan')`: 200 with `{builtAt: null, cards: []}`.
- [ ] **Step 2:** Run `npx vitest run tests/vikingWidget.test.ts`. Expected: FAIL (the module is missing).
- [ ] **Step 3:** Implement `widget.ts`, then `index.ts`, then the config, deploy and CI lines.
- [ ] **Step 4:** Run `npm test`, then `npm i -g deno && deno check --no-config --node-modules-dir=none supabase/functions/watch-widget/index.ts`. Expected: PASS, and no type errors.
- [ ] **Step 5:** Commit: `feat(widget): watch-widget edge function behind a widget key`.

### Task 3: Web side — link, unlink, refresh, open Today

**Files:**
- Create: `src/lib/widgetBridge.ts` (the plugin's typing and `registerPlugin`)
- Create: `src/features/viking/widgetLink.ts` (pure, with injected dependencies)
- Modify:
  - `src/features/viking/VikingApp.tsx`:
    - call `linkWidget` on mount, native only
    - call `refresh()` after a plan load succeeds
    - on sign-out, call `unlinkWidget` before `supabase.auth.signOut()`
    - call `takeLaunchTab()` on mount and subscribe to `addListener('openTab')`; both call `showTab('today')`
  - `src/App.tsx`: on `SIGNED_OUT`, call `WidgetBridge.clear()` when native (a safety net for expired sessions)
- Test: `tests/vikingWidgetLink.test.ts`

**Interfaces:**
- Produces, in `src/lib/widgetBridge.ts`:
  - `WidgetBridge`, made with `registerPlugin<WidgetBridgePlugin>('WidgetBridge')`, with these methods:
    - `status(): Promise<{ hasKey: boolean }>`
    - `setKey(o: { key: string; url: string; anonKey: string }): Promise<void>`
    - `clear(): Promise<void>`
    - `refresh(): Promise<void>`
    - `takeLaunchTab(): Promise<{ tab: string | null }>`
    - `addListener('openTab', cb: (e: { tab: string }) => void)`
  - `isNative = Capacitor.isNativePlatform()`
- Export `url` and `anonKey` from `src/lib/supabase.ts`.
- Produces, in `widgetLink.ts`:
  - `LinkDeps = { bridge: Pick<WidgetBridgePlugin, 'status' | 'setKey' | 'clear'>; putDoc(docId: string, data: { hash: string; createdAt: string }): Promise<void>; delDoc(docId: string): Promise<void>; store: { get(k: string): string | null; set(k: string, v: string): void; del(k: string): void }; randomKey(): string; now(): Date; url: string; anonKey: string }`
  - `linkWidget(d: LinkDeps): Promise<'linked' | 'already'>`:
    - If `status().hasKey`, return `'already'`.
    - Otherwise: make a key, hash it with `hashKey` (Task 2), and use `docId = 'key_' + hash.slice(0, 12)`. Await `putDoc`. Only then `setKey` and `store.set('widget-doc', docId)`.
    - If `putDoc` throws, the error propagates and `setKey` is never called.
  - `unlinkWidget(d: LinkDeps): Promise<void>`: deletes the stored doc if there is one, swallowing any error. Then it always calls `clear()` and `store.del('widget-doc')`.
  - `randomKey`: 32 bytes from `crypto.getRandomValues`, encoded as base64url without padding (43 characters).

- [ ] **Step 1: Write the failing tests** in `tests/vikingWidgetLink.test.ts`, with fakes that record their calls:
  - `it('does nothing when the phone already holds a key')`: returns `'already'`; `putDoc` and `setKey` were not called.
  - `it('stores the hash before handing the key to the phone')`: the call order is `putDoc` then `setKey`. `putDoc`'s docId is `'key_' + (await hashKey(k)).slice(0, 12)`, and its data hash is `await hashKey(k)`. `setKey` gets `{key: k, url, anonKey}`, and the store holds `widget-doc`.
  - `it('never hands over a key whose hash failed to save')`: `putDoc` rejects, so `linkWidget` rejects and `setKey` was not called.
  - `it('unlinks even when the doc delete fails offline')`: `delDoc` rejects, but `unlinkWidget` resolves, `clear` was called and `widget-doc` is gone.
  - `it('makes 43-character base64url keys')`: the real `randomKey` matches `/^[A-Za-z0-9_-]{43}$/`, and two calls give different keys.
- [ ] **Step 2:** Run `npx vitest run tests/vikingWidgetLink.test.ts`. Expected: FAIL (the module is missing).
- [ ] **Step 3:** Implement `widgetLink.ts` and `widgetBridge.ts`, then wire them into `VikingApp.tsx` and `App.tsx`.
  - Every bridge call is guarded by `isNative`.
  - Call `linkWidget(...).catch(() => {})`, so a failure stays silent and is retried on the next mount.
  - `putDoc` and `delDoc` use `supabase.from('viking_docs')` upsert and delete on `(user_id, coll, doc_id)`, as the existing writers do.
- [ ] **Step 4:** Run `npm test && npm run build`. Expected: PASS, and a clean build.
- [ ] **Step 5:** Commit: `feat(widget): link the phone's widget key and open Today from the widget`.

### Task 4: Native plugin and widget

**Files:**
- Create in `android/app/src/main/java/com/wolfberserkr/thesystem/`:
  - `WidgetBridgePlugin.java`
  - `WatchWidgetProvider.java`
  - `WidgetPrefs.java`
  - `WidgetRender.java`, which holds the pure logic: no Android imports beyond `org.json`
- Create:
  - `android/app/src/main/res/layout/widget_watch_small.xml` and `widget_watch_wide.xml`
  - `android/app/src/main/res/xml/watch_widget_info.xml`, `android/app/src/main/res/drawable/widget_bg.xml`
  - `android/app/src/test/java/com/wolfberserkr/thesystem/WidgetRenderTest.java`
- Modify:
  - `MainActivity.java`: in `onCreate`, call `registerPlugin(WidgetBridgePlugin.class)` before `super.onCreate`. Read the `tab` extra in `onCreate` and `onNewIntent`.
  - `AndroidManifest.xml`: add the `<receiver>` for `WatchWidgetProvider`, with `APPWIDGET_UPDATE` and its meta-data.
  - `res/values/strings.xml`: the copy from Global Constraints.
  - `android/app/build.gradle`: `testImplementation 'org.json:json:20240303'`.
  - `.github/workflows/android.yml`: run `./gradlew testReleaseUnitTest assembleRelease …`.
  - `README.md`: in "Android app (APK)", add a short "Home-screen widget" paragraph saying what it shows, that it links itself on first open after sign-in, and that signing out unlinks it.

**Interfaces:**
- Consumes: the HTTP contract (Task 2) and the plugin method names (Task 3).
- Produces:
  - `WidgetRender.pickCard(JSONArray cards, String today) -> JSONObject` returns the first card with `date >= today`, or `null`.
  - `WidgetRender.whenLabel(String date, String today) -> String` returns `Today`, `Tomorrow`, or the date in the `fmtD` format.
  - `WidgetRender.ridesLine(JSONObject card) -> String` returns `"Zones " + String.join(" · ", zones)`, or `""` when there are none.
  - `WidgetRender.rowsFor(JSONObject card, int max) -> List<String[]>` returns at most `max` `{name, rx}` pairs.
  - `WidgetRender.message(boolean hasKey, JSONObject cache, String today) -> String|null` returns the no-key, no-cache, no-plan or rest copy (in that order), or `null` when a card should show.
- `WidgetPrefs` holds the SharedPreferences file `watch_widget`, with keys `key`, `url`, `anonKey`, `cache` (the JSON body), `fetchedAt` (epoch ms) and `stale` (boolean).
- `WatchWidgetProvider`:
  - `updatePeriodMillis = 3600000`, `minWidth` and `minHeight` for 2×2, `resizeMode="horizontal|vertical"`, `targetCellWidth="4"`, `targetCellHeight="2"`.
  - `onUpdate`: `goAsync()`, then fetch on a background thread with an 8 s connect and read timeout.
    - On 200: cache the body and set `stale=false`.
    - On 401: clear `key` and the cache.
    - On anything else: set `stale=true`.
    - Then render every widget id and call `finish()`.
  - `onAppWidgetOptionsChanged`: render from the cache only.
  - A static `requestUpdate(Context)` sends the update broadcast to every id.
  - The tap is a `PendingIntent.getActivity` to `MainActivity` with extra `tab=today`, flags `FLAG_UPDATE_CURRENT | FLAG_IMMUTABLE`.
  - The stale line `as of HH:MM` shows only when `stale` is true.
  - Wide layout: the label row (label left, when label right), title, sub, up to 3 rows or the zones line, then `↻ ` plus the reason in amber. Small layout: title, then the when label.
- `WidgetBridgePlugin` (`@CapacitorPlugin(name = "WidgetBridge")`):
  - `status`, `setKey` and `clear` work on `WidgetPrefs`; `setKey` and `clear` then call `requestUpdate`.
  - `refresh` calls `requestUpdate`.
  - `takeLaunchTab` returns the pending tab and clears it.
  - A static `deliverTab(String)` stores the pending tab and calls `notifyListeners("openTab", {tab})` when the plugin instance exists.

- [ ] **Step 1: Write the failing JUnit tests** in `WidgetRenderTest.java`:
  - `pickCardSkipsPastDays`: cards dated 2026-12-18 and 2026-12-20, today 2026-12-19, gives the 2026-12-20 card.
  - `pickCardNullWhenAllPast`: gives `null`.
  - `whenLabelTodayTomorrowDate`: gives `"Today"`, `"Tomorrow"` (across a month end: 2026-12-31 → 2027-01-01), and `"2 Jan"` for 2027-01-02 from 2026-12-31.
  - `rowsCappedAtThree`: a card with 5 rows gives 3.
  - `zonesLineForRide`: `["Z2","Z4"]` gives `"Zones Z2 · Z4"`; `[]` gives `""`.
  - `messages`:
    - no key gives `Sign in to The System.`
    - a key but no cache gives `Can't reach the server.`
    - a cache with `cards: []` gives `Jarvis hasn't built a plan yet.`
    - all cards in the past gives `Only rest days are planned.`
    - a card ahead gives `null`
- [ ] **Step 2:** Push the branch, then check the Android workflow run with `gh api "repos/Wolfberserkr/SoloLeveling/actions/runs?branch=claude/awesome-hawking-vzxnu4&per_page=3"` and read the failing job's log. Expected: FAIL, because `WidgetRender` doesn't exist. To save a CI round trip, writing the test and the implementation before one push is acceptable.
- [ ] **Step 3:** Implement `WidgetRender`, `WidgetPrefs`, the provider, the plugin, the layouts and resources, the manifest, `MainActivity`, Gradle, the workflow and the README.
- [ ] **Step 4:** Push, then wait for the Android workflow run on the branch. Expected: `testReleaseUnitTest` and `assembleRelease` pass, and the `the-system-apk` artifact is uploaded. Also run `npm test && npm run build` locally (PASS).
- [ ] **Step 5:** Commit (before the push in Step 4): `feat(android): Next-on-your-watch home-screen widget`.

### Task 5: Check on the phone (owner, by hand)

- [ ] **Step 1:** Install the APK from the branch's `the-system-apk` artifact, open the app signed in, and add the widget. Expected: within a few seconds it shows the next day, matching the Today card.
- [ ] **Step 2:** Resize the widget to 2×2. Expected: the title and when label only.
- [ ] **Step 3:** Tap the widget with the app closed, and again with the app open on another tab. Expected: Today opens both times.
- [ ] **Step 4:** Turn on airplane mode and wait for the next update. Expected: the last plan stays, with `as of HH:MM`.
- [ ] **Step 5:** Sign out. Expected: the widget shows `Sign in to The System.`

The edge function only goes live once the branch is merged to `main` (`deploy.yml`). Until then, Step 1 shows `Can't reach the server.` Merging is the owner's call.
