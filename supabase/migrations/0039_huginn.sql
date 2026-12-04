-- ═══════════════════════════════════════════════════════════════════════════
-- 0039_huginn.sql — Huginn: readiness, forecast, daily checklist and stat
-- levels for the Huginn Android app (diamond-ready), computed server-side by
-- the `huginn` edge function from the Life Assistant's and Project Viking's
-- data.
--
-- Additive only: four new tables, nothing existing is altered.
--
--   huginn_days    one row per wake-to-wake day: readiness, forecast for the
--                  next day, checklist, metrics (all jsonb, written whole)
--   huginn_stats   current XP/level per stat (str end rec dis phy ord) and
--                  'all' (the overall level)
--   huginn_xp      the XP ledger replayed from history; a grant that no longer
--                  applies is set to 0, never deleted
--   huginn_events  level-ups, fading stats, low forecasts; one per
--                  (kind, stat, day). A stat-less event stores stat = ''.
--
-- The owner reads their own rows under RLS. Only the service role (the edge
-- function) writes; there are no client write grants or policies.
-- ═══════════════════════════════════════════════════════════════════════════

create table public.huginn_days (
  user_id    uuid not null references auth.users(id) on delete cascade,
  local_date date not null,
  readiness  jsonb,
  forecast   jsonb,
  checklist  jsonb not null default '[]'::jsonb,
  metrics    jsonb,
  updated_at timestamptz not null default now(),
  primary key (user_id, local_date)
);

create table public.huginn_stats (
  user_id        uuid not null references auth.users(id) on delete cascade,
  stat           text not null check (stat in ('str','end','rec','dis','phy','ord','all')),
  xp             numeric not null default 0,
  level          int not null default 1,
  last_xp_date   date,
  fading         boolean not null default false,
  next_level_eta date,
  updated_at     timestamptz not null default now(),
  primary key (user_id, stat)
);

create table public.huginn_xp (
  user_id    uuid not null references auth.users(id) on delete cascade,
  local_date date not null,
  stat       text not null check (stat in ('str','end','rec','dis','phy','ord')),
  amount     numeric not null,
  source     text not null,
  ref        text not null,
  primary key (user_id, local_date, stat, source, ref)
);

create table public.huginn_events (
  id         uuid primary key default gen_random_uuid(),
  user_id    uuid not null references auth.users(id) on delete cascade,
  kind       text not null,
  stat       text not null default '' check (stat in ('','str','end','rec','dis','phy','ord')),
  local_date date not null,
  payload    jsonb not null default '{}'::jsonb,
  send_after timestamptz not null default now(),
  created_at timestamptz not null default now(),
  unique (user_id, kind, stat, local_date)
);
create index on public.huginn_events (user_id, created_at desc);

-- ── RLS: the owner reads; only the service role writes ────────────────────
do $$
declare t text;
begin
  foreach t in array array['huginn_days','huginn_stats','huginn_xp','huginn_events']
  loop
    execute format('alter table public.%I enable row level security', t);
    execute format('create policy %I on public.%I for select to authenticated using (auth.uid() = user_id)', t || '_own_select', t);
    execute format('revoke all on public.%I from anon, authenticated', t);
    execute format('grant select on public.%I to authenticated', t);
    execute format('grant all on public.%I to service_role', t);
  end loop;
end $$;
