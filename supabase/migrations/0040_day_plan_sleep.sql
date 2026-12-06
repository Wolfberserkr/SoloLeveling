-- Huginn shift sleep: store the caffeine cut-off and wind-down time Jarvis plans,
-- so the app shows and schedules the same moments Telegram uses. Additive only.
alter table public.life_day_plan
  add column if not exists caffeine_by timestamptz,
  add column if not exists wind_down_at timestamptz;
