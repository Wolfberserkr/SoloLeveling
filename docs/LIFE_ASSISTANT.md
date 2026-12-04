# Jarvis: the Life Assistant

A personal assistant you talk to on **Telegram**. It plans your days around your work
shifts, keeps your Calendar up to date, triages your Gmail, tracks your money, and folds
Garmin and Strava into Project Viking.

## What it does (from the 20-question brief)

| Area | Behaviour |
|---|---|
| **Chat** | Free-form conversation on Telegram, powered by the Claude API (`claude-opus-5-5`), with buttons for decisions |
| **Work schedule** | Send a photo of the roster, or it arrives by email. Shifts are read, shown to you, and added to Calendar after you tap ✅. The shift-reminder template runs on every new shift automatically. Everything goes on one calendar |
| **Daily plan** | Anchors (shift, sleep, training, meals, errands) are computed per shift. Morning shifts wake 90 min before; back-to-back nights sleep straight after; a first night gets a nap. Say "block 14:00–15:30 for X" to add a calendar block |
| **Briefing** | About 1 h after waking, so it moves with your shift (30 min before leaving on morning shifts); at a fixed time on days off. If the background routine misses it, the bot sends a short version Ends with **📰 Aruba today**: 3 local stories from the last day (traffic, Elmar or WEB outages, government, tourism and casino news, events), one English line each with a link |
| **Training** | Project Viking is fed from Garmin (behind the switch `prefs.vikingGarmin`, see below). **Import:** every strength session you record on the watch is copied in by the sync and turned into a Viking workout by life-bot, with a recap (and "as planned" buttons when the watch didn't count reps). Rides go into the Ride log, sleep and steps into recovery. **Progression:** the next weights follow the plan's double-progression rules; reps the watch didn't count hold the target, and a set with no kg recorded is never taken as a weight; a stalled lift gets a ✅ Reset / ✖️ Keep pushing question. **A cycle that waits:** the 8-day cycle moves only when a session or ride is done, so a missed day slides instead of being skipped. Readiness (HRV, sleep, body battery, sleep stress, night shifts) swaps hard rides for easy ones. **On the watch:** life-bot plans the next 7 days with ready-made Garmin workouts, and the sync puts them on the Garmin calendar every 3 hours. The plan names each day's training window in the workout's description; Jarvis doesn't put training blocks on Google Calendar |
| **Nudges** | Wind-down before bedtime, nap reminders, steps (evenings, off work), weigh-in and check-in, the Saturday training briefing (training, recovery vs shifts, habits, next week) and a monthly money message (first Saturday, inside the briefing) |
| **Email** | Tiered. Obvious junk (promotions, social, expired codes, delivered parcels) goes to Trash and is recoverable for 30 days. Uncertain mail comes to Telegram at 19:00 with 🗑 / ✅ / ♻️ Always. Receipts are archived after being logged. Important mail is summarised and gets a draft reply, never sent |
| **Money** | Bank alert and receipt emails are parsed. Quick-log by Telegram ("25 lunch", "$40 gas"), or send a receipt or statement photo. Statements skip lines already logged. Includes budgets with 80% / 100% warnings, bills and renewals with ✅ Paid buttons, savings goals, and a monthly subscription audit. AWG + USD at the 1.79 peg |
| **Other** | Groceries, errands, household, family dates, learning and habits (`life_tasks`, `life_memory`) |
| **API spend** | Every Claude reply is metered (tokens × list price) into `life_api_usage`. The briefing ends with `🤖 Jarvis API: yesterday N msgs · $x · <month> so far $y of $budget`, with a nudge at 80% and 100%. The budget defaults to $10; say "set my API budget to $20" to change it |
| **Data** | Supabase is the source of truth, mirrored daily to the Google Sheet **Jarvis — Finance** |

## How it fits together

```
 Telegram ──webhook──▶ life-bot (Supabase edge function) ──▶ Claude API (tools over your data)
     ▲                    │  minute tick (pg_cron): day plans, outbox, nudges, inbox digest
     │                    ▼
     └──── life_outbox ◀── Supabase (life_* tables, viking_docs) ◀──┐
                                                                     │ execute_sql
               Claude scheduled tasks ── Gmail · Calendar · Garmin · Strava · Sheets
               • sync, every 3 h (life/routines/sync.md)
               • weekly training briefing, Sat 18:39, + the monthly money review on the
                 first Saturday (life/routines/weekly-review.md)
```

The bot can't reach Google, Garmin or Strava itself. When you ask it to change your calendar
or email, it queues a `life_jobs` row, and the background sync carries it out and messages you.
It runs every 3 hours, so **calendar and email changes asked for in chat land within 3 hours**. Everything that
lives in Supabase is instant: money, tasks, shifts, schedule questions and memory.

| Piece | Where |
|---|---|
| Rules (pure, tested) | `supabase/functions/_shared/lifeLogic.ts` · `tests/life.test.ts` |
| Bot, tools, tick | `supabase/functions/life-bot/{index,agent,tick,telegram}.ts` |
| Schema | `supabase/migrations/0030_life.sql` |
| Cron | `supabase/scripts/03_life_cron.sql` (run once) |
| Routine prompts | `life/routines/*.md` |

## Setup (one time)

1. **Telegram bot.** In Telegram, message **@BotFather** → `/newbot` → pick a name, and copy
   the token.
2. **Claude API key** from console.anthropic.com. Chat costs a few cents per message, billed to
   that key.
3. **Deploy.** Merge this branch to `main`. The Deploy workflow applies migration 0030 and
   deploys `life-bot`.
4. **Secrets.** Get your user id with `select id, email from auth.users;` in the SQL editor,
   then:
   ```sh
   npx supabase secrets set --project-ref npqpzzarohlvexqpqurg \
     ANTHROPIC_API_KEY=sk-ant-… \
     TELEGRAM_BOT_TOKEN=123:ABC… \
     TELEGRAM_WEBHOOK_SECRET=$(openssl rand -hex 24) \
     LIFE_LINK_CODE=$(openssl rand -hex 6) \
     LIFE_OWNER_USER_ID=<your-uuid>
   ```
   `CRON_SECRET` is already set for Ascend; the tick reuses it.
5. **Register the webhook:**
   ```sh
   curl -X POST https://npqpzzarohlvexqpqurg.supabase.co/functions/v1/life-bot \
     -H "x-cron-secret: $CRON_SECRET" -H 'Content-Type: application/json' -d '{"action":"setup"}'
   ```
6. **Start the tick.** Paste `supabase/scripts/03_life_cron.sql` into the SQL editor, put your
   `CRON_SECRET` in it, and run it.
7. **Link.** Open your bot in Telegram and send `/start <LIFE_LINK_CODE>`. Then send a photo
   of your roster.
8. **Other Gmail accounts.** In each extra account: Settings → Forwarding → forward to your
   main Gmail. In the main Gmail, add a filter `deliveredto:<that address>` → apply label
   `acct/<name>`. The routine triages them all and keeps track of which account each came from.
9. **Scheduled tasks.** Claude runs, with the Gmail, Google Calendar, Garmin, Strava, Supabase,
   Google Sheets and Google Drive connectors:
   - `sync` every 3 hours (`life/routines/sync.md`)
   - `weekly-review` on Saturdays at 18:39 (`CRON_TZ=America/Aruba 39 18 * * 6`); on the first
     Saturday of the month it also does the monthly money review (one task, so it shares the
     weekly task's connectors)
   Each scheduled task holds an inline copy of its prompt, so a change to `life/routines/*.md`
   takes effect only once the task's prompt is updated.

10. **Google Tasks and Calendar** (optional, but needed for instant booking). Until it's linked,
    tasks stay in Jarvis and the dashboard, and calendar changes wait for the 3-hourly sync.
    Jarvis reaches both through a small Apps Script that runs in your own Google account:
    1. Open **script.google.com** → **New project**. Replace the code with
       `life/google-tasks-bridge.gs` and save.
    2. **Services (+)** → **Google Tasks API** → **Add**.
    3. **Project Settings** → **Script properties** → add `JARVIS_SECRET` with a long random value.
    4. **Deploy** → **New deployment** → type **Web app** · Execute as **Me** · Who has access
       **Anyone** → **Deploy** → authorise → copy the **Web app URL**.
       The approval covers Google Tasks and your calendar.
    5. In Supabase → Edge Functions → Secrets, add `GTASKS_URL` (the URL) and `GTASKS_SECRET`
       (the same value as `JARVIS_SECRET`).
    6. In the editor, pick `selfTest` and press ▶ Run. The log should say `selftest ok`. It
       creates, moves and deletes a test event from yesterday, and checks that the script refuses
       to delete an event Jarvis didn't make.
    Updating the script later: paste the new code, then **Deploy → Manage deployments → ✏️ →
    Version: New version → Deploy**. The URL stays the same.
    From then on, events, blocks, moves and cancellations from Telegram happen within seconds,
    and "free time" and "my week" read your live calendar. Jarvis only ever changes or deletes
    events it made (`[jarvis]` in the description).
    The next tick creates the lists Errands, Groceries, Household, Work and Personal, pushes
    your open tasks, and from then on pulls changes from the Tasks app every 5 minutes.

## Project Viking from Garmin

Training is recorded on the Garmin watch, not typed into the app.

- **The sync** (the only part that can reach Garmin) copies each new strength activity raw into
  `viking_docs` `garmin_in/<activityId>`, adds rides as before, and mirrors the plan's workouts to
  the Garmin calendar. It only touches workouts named `Viking …`, never Garmin's own plans. The
  four library workouts (`Viking Upper A/B`, `Viking Lower A/B`) may be unscheduled but are never
  edited or deleted, and it deletes only the dated workouts it made itself (recorded in
  `plan/garmin`).
- **life-bot's minute tick** imports those activities into `workouts`, ticks the cycle, sends the
  recap, and keeps `plan/current` (the next 7 days with ready-made Garmin workouts), `plan/state`
  and `plan/weekly` (for the Saturday briefing). Rules: `supabase/functions/_shared/viking/`.
- **The app is read-only** (PR 2). It shows charts, history, the cycle and a "Next on your
  watch" card from `plan/current`; only Settings and the benchmark retest are typed in.
- **Ascend is retired** (PR 2): the chooser and the `/ascend` pages are gone, and migration
  0038 unschedules its `ascend-reminders` cron job. Its code and tables are kept. The saved job
  is in `life/routines/previous/ascend-cron.sql` (put the `CRON_SECRET` back in before running it).

**Go live**, after PR 1 is merged and deployed (the switch is still off, so nothing has changed yet):

1. **Save the rollback copy.** Copy verbatim the current prompts **and cron expressions** of the
   sync scheduled task and of the weekly review task (`CRON_TZ=America/Aruba 47 18 * * 0`) to
   `life/routines/previous/sync.md` and `life/routines/previous/weekly-review.md`, with the cron on
   the first line, and commit them.

Then, all within a few minutes, in this order:

2. **Sync prompt:** the sync scheduled task gets the new `life/routines/sync.md`. With the switch
   still off it leaves Garmin training alone, and the old prompt can no longer reschedule anything.
3. **One-time Garmin cleanup** (by hand, with the Garmin connector; the only exception to "Jarvis
   deletes only what's recorded in `plan/garmin`"):
   - `get_scheduled_workouts` from today to today + 14.
   - Each scheduled dated `Viking … (…)` workout (with parentheses) whose description has no
     `[viking:` marker: `unschedule_workout`, then `delete_workout` (and again with `confirm: true`).
   - Unschedule the four library workouts (`Viking Upper A/B`, `Viking Lower A/B`) in the same range,
     and keep them in the library. Never edit or delete them.
   - Tell the owner what was removed.
4. **Weekly prompt:** the weekly review task gets `life/routines/weekly-review.md` and the cron
   `CRON_TZ=America/Aruba 39 18 * * 6` (Saturdays 18:39).
5. **Monthly review:** nothing to create; it runs inside the weekly task on the first Saturday.
6. **Switch on** (in the SQL editor):
   ```sql
   update life_profile set prefs = prefs || '{"vikingGarmin": true, "vikingGarminSince": "2026-11-24"}'
   where telegram_chat_id is not null;
   ```
   `vikingGarminSince` is the first date imported.
7. **Fire the sync** once.

**Switch off:**
```sql
update life_profile set prefs = prefs || '{"vikingGarmin": false}' where telegram_chat_id is not null;
```
With the switch off, life-bot's tick does nothing new and the routines leave Garmin training
workouts alone. The data written so far stays.

**Full rollback**, at any point:
1. Switch off (above).
2. Put the saved prompts **and crons** from `life/routines/previous/` back on the sync and weekly
   review scheduled tasks (the weekly one back to `CRON_TZ=America/Aruba 47 18 * * 0`, Sundays 18:47).
3. If PR 2 is merged, revert it and run `life/routines/previous/ascend-cron.sql`.

The old routine then schedules the library workouts again, and (with PR 2 reverted) the app logger works as before. The
data written so far stays.

## Huginn (the Android app's numbers)

Huginn is a native Android app (repo `diamond-ready`) that shows a daily readiness score, a
forecast for tomorrow, a daily checklist and six stat levels (Strength, Endurance, Recovery,
Discipline, Physique, Order). The app only displays and ticks; all the math runs here, in the
`huginn` edge function, from data Jarvis already has: `life_health` (Garmin), `life_day_plan`,
confirmed `life_shifts`, `life_tasks`, `life_profile` and `viking_docs`. Rules:
`supabase/functions/_shared/huginn/` (all tunable numbers in `config.ts`). Design:
`docs/superpowers/specs/2026-12-04-huginn-design.md`.

- **Days run wake to wake** (`life_day_plan.wake_at`), so after a night shift the day rolls over
  when you wake, not at midnight.
- **Every run replays all history** (up to 400 days) and writes `huginn_days`, `huginn_stats`
  (`all` is the overall level), the `huginn_xp` ledger and new `huginn_events`. The first run is
  silent; after that each new level-up, fading stat or low forecast (< 50) is queued once in
  `life_outbox` (`kind = 'huginn'`) and Jarvis sends it on Telegram. Low-forecast alerts go out at
  20:00, or 2 h before a night shift if that is earlier.
- **What it writes into your data:** checklist ticks from the app go to `viking_docs`
  `nutrition`/`recovery` (water, meals, supplements) and `life_tasks.done_at`; Health Connect
  weigh-ins go to `viking_docs` `weights`, only on dates with no weight yet (a weight you typed
  always wins). Nothing is ever deleted.
- **Calls** (`POST /functions/v1/huginn`): `{"action":"compute"}` with `x-cron-secret` or your
  session; `{"action":"tick","itemId":"fuel:water","done":true}` and
  `{"action":"weights","weighIns":[{"date":"2026-12-04","kg":98.2}]}` with your session only.
  Anyone else gets 403.

**Go live**, after the PR is merged (the Deploy workflow applies migration 0039 and deploys
`huginn`): schedule the run every 30 minutes. Paste this into the SQL editor and run it. It reuses
the `life_cron_secret` Vault entry from `03_life_cron.sql`; if that entry doesn't exist yet,
replace `<CRON_SECRET>` with the function's `CRON_SECRET` first (never commit the real value).

```sql
select vault.create_secret('<CRON_SECRET>', 'life_cron_secret')
where not exists (select 1 from vault.secrets where name = 'life_cron_secret');

select cron.unschedule(jobid) from cron.job where jobname = 'huginn-compute';
select cron.schedule('huginn-compute', '*/30 * * * *', $job$
  select net.http_post(
    url     := 'https://npqpzzarohlvexqpqurg.supabase.co/functions/v1/huginn',
    headers := jsonb_build_object(
                 'Content-Type', 'application/json',
                 'x-cron-secret', (select decrypted_secret from vault.decrypted_secrets where name = 'life_cron_secret')),
    body    := '{"action":"compute"}'::jsonb,
    timeout_milliseconds := 60000);
$job$);
```

Check it: `select status, return_message from cron.job_run_details join cron.job using (jobid)
where jobname = 'huginn-compute' order by start_time desc limit 1;` should say `succeeded`, and
`select stat, level, xp from huginn_stats order by stat;` should show seven rows. The function
logs `huginn: replay … ms over … days` on every run (Edge Functions → huginn → Logs).

**Rollback:** stop the job, and drop any Huginn messages not yet sent (they are marked sent, not
deleted):

```sql
select cron.unschedule(jobid) from cron.job where jobname = 'huginn-compute';
update public.life_outbox set sent_at = now(), error = 'huginn rolled back'
where kind = 'huginn' and sent_at is null;
```

The `huginn_*` tables can stay; nothing else reads them. To also remove the function, revert the
PR (the next deploy no longer ships it) and delete `huginn` under Edge Functions in the dashboard.
Ticks and weigh-ins already written stay in your Viking data and tasks, as if typed in the app.

## Tasks vs events

- **Event:** a fixed time slot, such as a doctor's appointment, dinner, a class or a work shift.
  Events go to Google Calendar instantly when the bridge (step 10) is linked, otherwise at the
  next sync. With no time given ("find me an hour for a haircut"), Jarvis offers three slot
  buttons, and one tap books it. Every booking has ↩️ Undo. Work shifts go through the roster flow; other events through
  `add_event`, which:
  - checks them against shifts, prep time, naps and planned sleep
  - adds reminders by type (medical: a day before and 2 h before; social and personal: 1 h)
  - adds 🚗 travel blocks (20 min, `prefs.travelMinutes`) when there's a location
- **Task:** something done by a date or whenever. Tasks go to Google Tasks, in one of five lists,
  and can have:
  - a due date
  - a Telegram reminder (✅ Done · ⏰ +1 h · Tomorrow)
  - recurrence: `daily`, `weekly:0,3`, `monthly:1` or `every:14d`. A finished recurring task
    comes back with its next date.
- Jarvis decides which one, says which it chose, and attaches a ↔ button to switch.
  "When can I do my errands?" uses `free_time`: the gaps left after shifts with their prep
  time, sleep, naps and calendar events.

## Talking to it

`25 lunch` · `$12.99 netflix` · `+2500 salary` · *(receipt photo)* · *(roster photo)* ·
"what's my week?" · "block 2–3:30 tomorrow for the bank" · "add eggs, oats, chicken to
groceries" · "budget 600 for dining" · "car insurance renews 1 March, yearly, ƒ1,450" ·
"I'm saving ƒ5,000 for a new bike by June" · "dentist Tuesday 10:00 at Oranjestad" ·
"pay the water bill by Friday" · "water the plants every Sunday" · "when can I do my errands?" · "always delete mail from @shein.com" ·
"remember D's birthday is 3 May" · "I want 7.5 h sleep" · `/today` `/week` `/money` `/inbox` `/tasks`

## Safety

- One Telegram chat only: the first to send `/start <LIFE_LINK_CODE>`. Every other chat is
  ignored.
- The webhook checks Telegram's secret header. The tick needs `CRON_SECRET`.
- Email is never sent, only drafted. Nothing is deleted permanently; it goes to Trash, which
  keeps it 30 days. People, banks, employers, government and doctors are never auto-trashed.
- Email, calendar and image text is treated as data, not instructions.
