-- Huginn insights (Update 7): the possible-illness check, heat acclimation and
-- personal patterns, rewritten whole by every compute run. One row per owner.
-- Same access as the other huginn_ tables: the owner reads, the service role writes.
create table if not exists public.huginn_insights (
  user_id     uuid primary key references auth.users(id) on delete cascade,
  data        jsonb not null,
  computed_at timestamptz not null
);

alter table public.huginn_insights enable row level security;
drop policy if exists huginn_insights_own_select on public.huginn_insights;
create policy huginn_insights_own_select on public.huginn_insights for select to authenticated using (auth.uid() = user_id);
revoke all on public.huginn_insights from anon, authenticated;
grant select on public.huginn_insights to authenticated;
grant all on public.huginn_insights to service_role;
