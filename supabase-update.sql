-- =====================================================================
--  MY VOCABULARY – update: synonyms, antonyms, pronunciation
--  Run BEFORE you upload the new app files:
--  Supabase Dashboard → SQL Editor → New query → paste → Run
--  Safe to run again (also if you already ran the synonyms update). Your words are not changed.
-- =====================================================================

alter table public.vocab_words add column if not exists synonyms text not null default '';
alter table public.vocab_words add column if not exists antonyms text not null default '';
alter table public.vocab_words add column if not exists pronunciation text not null default '';

-- Tell the API about the new columns right away
notify pgrst, 'reload schema';
