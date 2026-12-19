-- "Next on your watch" home-screen widget (THE SYSTEM's Android app).
-- The phone holds a random widget key; its SHA-256 hash lives in viking_docs
-- (coll 'widget', doc_id 'key', data {hash, createdAt}). The watch-widget edge
-- function looks a key up by hash, so each hash maps to exactly one row.

alter table public.viking_docs drop constraint if exists viking_docs_coll_check;
alter table public.viking_docs add constraint viking_docs_coll_check check (coll in
  ('settings','weights','waist','nutrition','recovery','workouts','rides','cycle','benchmarks',
   'garmin_in','plan','widget'));

create unique index if not exists viking_docs_widget_hash
  on public.viking_docs ((data->>'hash')) where coll = 'widget';
