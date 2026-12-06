-- Huginn ride weather: the best daylight ride window and the UV / rain warnings
-- Jarvis computes hourly from Open-Meteo, one row per user and local date.
-- Written by the life tick (service role); the owner reads it (briefing and app).
create table if not exists public.life_ride_weather (
  user_id      uuid not null references auth.users(id) on delete cascade,
  local_date   date not null,
  ride_from    timestamptz,
  ride_to      timestamptz,
  ride_minutes integer not null,
  ride_code    text,
  verdict      text check (verdict in ('good', 'ok', 'hard')),
  feels_max    integer,
  wind_kmh     integer,
  gust_kmh     integer,
  wind_dir     text,
  uv_max       integer,
  rain_pct     integer,
  uv_from      timestamptz,
  uv_to        timestamptz,
  uv_peak      integer,
  rain_from    timestamptz,
  rain_to      timestamptz,
  rain_peak    integer,
  fetched_at   timestamptz not null,
  updated_at   timestamptz not null default now(),
  primary key (user_id, local_date)
);

alter table public.life_ride_weather enable row level security;
drop policy if exists life_ride_weather_own_select on public.life_ride_weather;
create policy life_ride_weather_own_select on public.life_ride_weather for select using (auth.uid() = user_id);
grant select on public.life_ride_weather to authenticated;
