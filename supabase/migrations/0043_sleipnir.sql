-- ═══════════════════════════════════════════════════════════════════════════
-- 0043_sleipnir.sql — Sleipnir: trail riding and strength in the Huginn app
-- (spec: diamond-ready docs/superpowers/specs/2026-12-11-sleipnir-design.md).
--
-- Additive only: five new tables, nothing existing is altered.
--
--   sleipnir_rides       one row per Garmin ride: `raw` copied by the Jarvis
--                        routine (Garmin + Strava values), `detail` computed by
--                        the huginn function for the app's ride analysis
--   sleipnir_daily_load  daily training load with fitness (CTL), fatigue (ATL)
--                        and form, replayed from the first data day
--   sleipnir_plan        display-ready Viking plan days (this week and next)
--   sleipnir_chat        the one chat thread shown in the app; both the app
--                        (huginn `chat`) and Telegram (life-bot) write to it
--   sleipnir_prefs       the owner's Sleipnir settings; no row = defaults
--
-- The owner reads their own rows under RLS. Only the service role (the edge
-- functions and the routine) writes; there are no client write grants.
-- ═══════════════════════════════════════════════════════════════════════════

create table if not exists public.sleipnir_rides (
  user_id     uuid not null references auth.users(id) on delete cascade,
  ride_id     text not null,           -- the Viking ride doc id, YYYY-MM-DD_g<garminActivityId>
  local_date  date not null,
  raw         jsonb not null default '{}'::jsonb,
  detail      jsonb,
  computed_at timestamptz,
  updated_at  timestamptz not null default now(),
  primary key (user_id, ride_id)
);
create index if not exists sleipnir_rides_user_date on public.sleipnir_rides (user_id, local_date desc);

create table if not exists public.sleipnir_daily_load (
  user_id    uuid not null references auth.users(id) on delete cascade,
  local_date date not null,
  ride_load  numeric not null default 0,
  gym_load   numeric not null default 0,
  load       numeric not null default 0,
  ctl        numeric not null default 0,
  atl        numeric not null default 0,
  form       numeric not null default 0,
  updated_at timestamptz not null default now(),
  primary key (user_id, local_date)
);

create table if not exists public.sleipnir_plan (
  user_id    uuid not null references auth.users(id) on delete cascade,
  local_date date not null,
  data       jsonb not null,
  updated_at timestamptz not null default now(),
  primary key (user_id, local_date)
);

create table if not exists public.sleipnir_chat (
  id         bigint generated always as identity primary key,
  user_id    uuid not null references auth.users(id) on delete cascade,
  role       text not null check (role in ('owner', 'jarvis')),
  text       text not null,
  source     text not null default 'app' check (source in ('app', 'telegram')),
  client_id  uuid unique,
  reply_to   bigint references public.sleipnir_chat(id),
  -- owner rows: 'pending' while Jarvis answers (since pending_since), then 'ok' or 'failed'
  status     text not null default 'ok' check (status in ('pending', 'ok', 'failed')),
  pending_since timestamptz,
  created_at timestamptz not null default now()
);
create index if not exists sleipnir_chat_user_id on public.sleipnir_chat (user_id, id desc);

create table if not exists public.sleipnir_prefs (
  user_id           uuid primary key references auth.users(id) on delete cascade,
  jarvis_may_adjust boolean not null default true,
  mirror_telegram   boolean not null default true,
  units             text not null default 'km' check (units in ('km', 'mi')),
  pulled_at         timestamptz,
  updated_at        timestamptz not null default now()
);

-- ── RLS: the owner reads; only the service role writes ────────────────────
alter table public.sleipnir_rides enable row level security;
alter table public.sleipnir_daily_load enable row level security;
alter table public.sleipnir_plan enable row level security;
alter table public.sleipnir_chat enable row level security;
alter table public.sleipnir_prefs enable row level security;

do $$
declare t text;
begin
  foreach t in array array['sleipnir_rides','sleipnir_daily_load','sleipnir_plan','sleipnir_chat','sleipnir_prefs']
  loop
    execute format('drop policy if exists %I on public.%I', t || '_own_select', t);
    execute format('create policy %I on public.%I for select to authenticated using (auth.uid() = user_id)', t || '_own_select', t);
    execute format('revoke all on public.%I from anon, authenticated', t);
    execute format('grant all on public.%I to service_role', t);
  end loop;
end $$;

grant select on public.sleipnir_rides to authenticated;
grant select on public.sleipnir_daily_load to authenticated;
grant select on public.sleipnir_plan to authenticated;
grant select on public.sleipnir_chat to authenticated;
grant select on public.sleipnir_prefs to authenticated;

-- ── Realtime: the app follows new chat rows (RLS still applies) ───────────
do $$
begin
  if exists (select 1 from pg_publication where pubname = 'supabase_realtime')
     and not exists (select 1 from pg_publication_tables
                     where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'sleipnir_chat') then
    execute 'alter publication supabase_realtime add table public.sleipnir_chat';
  end if;
end $$;
