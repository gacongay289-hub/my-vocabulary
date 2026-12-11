-- =====================================================================
--  MY VOCABULARY – Supabase setup
--  Run once: Supabase Dashboard → SQL Editor → New query → paste → Run
--  Safe to run again: it skips or replaces what already exists.
-- =====================================================================

-- ---------------------------------------------------------------------
-- 1. WORDS – one row per word
--    Images and audio are files in Storage; this table keeps their path.
-- ---------------------------------------------------------------------
create table if not exists public.vocab_words (
  id                uuid primary key,
  user_id           uuid not null default auth.uid() references auth.users (id) on delete cascade,
  english           text not null,
  vietnamese        text not null,
  pos               text not null default 'other',
  topic             text not null default '',
  example           text not null default '',
  image_path        text not null default '',          -- file path in the vocab-media bucket
  audio_path        text not null default '',
  created_at        bigint not null,                    -- time the word was added (ms, from the app)
  reps              integer not null default 0,         -- spaced repetition data (SM-2)
  ease              numeric(4, 2) not null default 2.5,
  interval_days     integer not null default 0,
  due               text not null,                      -- next review date 'YYYY-MM-DD'
  lapses            integer not null default 0,
  last_review       text not null default '',
  deleted           boolean not null default false,     -- a deleted word stays as a marker, so other devices delete it too
  updated_at        bigint not null,                    -- time of the last change (ms, from the app): the newest change wins
  server_updated_at timestamptz not null default now()  -- set by the trigger below: devices download only rows changed since their last sync
);

create index if not exists vocab_words_sync_idx
  on public.vocab_words (user_id, server_updated_at);

-- Synonyms / antonyms (added later): lists separated by commas, e.g. 'cut down on, decrease'.
-- "add column if not exists" also updates a database made with an older version of this file.
alter table public.vocab_words add column if not exists synonyms text not null default '';
alter table public.vocab_words add column if not exists antonyms text not null default '';
-- Pronunciation (added later): IPA, e.g. '/səˈsteɪnəbl/'
alter table public.vocab_words add column if not exists pronunciation text not null default '';

-- ---------------------------------------------------------------------
-- 2. HISTORY – cards studied per day, one row per device
--    (the day total = the sum of all devices, so two devices never overwrite each other)
-- ---------------------------------------------------------------------
create table if not exists public.vocab_history (
  user_id           uuid not null default auth.uid() references auth.users (id) on delete cascade,
  day               text not null,                      -- 'YYYY-MM-DD' (local date)
  device_id         text not null,
  reviews           integer not null default 0,
  correct           integer not null default 0,
  new_words         integer not null default 0,
  updated_at        bigint not null,
  server_updated_at timestamptz not null default now(),
  primary key (user_id, day, device_id)
);

create index if not exists vocab_history_sync_idx
  on public.vocab_history (user_id, server_updated_at);

-- ---------------------------------------------------------------------
-- 3. TRIGGER – keep the newest change and stamp the server time
-- ---------------------------------------------------------------------
create or replace function public.vocab_before_write()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  -- An older change (for example from a phone that was offline) must not overwrite a newer one
  if tg_op = 'UPDATE' and new.updated_at < old.updated_at then
    return null;                      -- skip this update and keep the newer row
  end if;
  new.server_updated_at := now();
  return new;
end;
$$;

drop trigger if exists vocab_words_before_write on public.vocab_words;
create trigger vocab_words_before_write
  before insert or update on public.vocab_words
  for each row execute function public.vocab_before_write();

drop trigger if exists vocab_history_before_write on public.vocab_history;
create trigger vocab_history_before_write
  before insert or update on public.vocab_history
  for each row execute function public.vocab_before_write();

-- ---------------------------------------------------------------------
-- 4. SECURITY – a signed-in user can only see and change their own rows
-- ---------------------------------------------------------------------
alter table public.vocab_words   enable row level security;
alter table public.vocab_history enable row level security;

drop policy if exists "Own words only" on public.vocab_words;
create policy "Own words only" on public.vocab_words
  for all to authenticated
  using ((select auth.uid()) = user_id)
  with check ((select auth.uid()) = user_id);

drop policy if exists "Own history only" on public.vocab_history;
create policy "Own history only" on public.vocab_history
  for all to authenticated
  using ((select auth.uid()) = user_id)
  with check ((select auth.uid()) = user_id);

-- Since 2026, new tables need an explicit grant before the Data API can use them
grant select, insert, update, delete on public.vocab_words   to authenticated;
grant select, insert, update, delete on public.vocab_history to authenticated;
revoke all on public.vocab_words   from anon;
revoke all on public.vocab_history from anon;

-- ---------------------------------------------------------------------
-- 5. STORAGE – private bucket for images and audio, one folder per user
-- ---------------------------------------------------------------------
insert into storage.buckets (id, name, public, file_size_limit)
values ('vocab-media', 'vocab-media', false, 10485760)     -- max 10 MB per file
on conflict (id) do nothing;

drop policy if exists "Own media only" on storage.objects;
create policy "Own media only" on storage.objects
  for all to authenticated
  using (bucket_id = 'vocab-media' and (storage.foldername(name))[1] = (select auth.uid()::text))
  with check (bucket_id = 'vocab-media' and (storage.foldername(name))[1] = (select auth.uid()::text));

-- ---------------------------------------------------------------------
-- 6. Tell the API about new columns right away
-- ---------------------------------------------------------------------
notify pgrst, 'reload schema';
