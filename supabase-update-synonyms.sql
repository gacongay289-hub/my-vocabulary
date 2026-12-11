-- =====================================================================
--  MY VOCABULARY – update: synonyms & antonyms
--  Run ONCE, BEFORE you upload the new app files:
--  Supabase Dashboard → SQL Editor → New query → paste → Run
--  Safe to run again. Your words are not changed.
-- =====================================================================

alter table public.vocab_words add column if not exists synonyms text not null default '';
alter table public.vocab_words add column if not exists antonyms text not null default '';

-- Tell the API about the new columns right away
notify pgrst, 'reload schema';
