-- 002_rivals.sql — fight tickets, rival cooldowns and once-only PvP banking.
-- Ship together with functions/rng-arena, functions/rng-bank and the client patch in polish/index.html.
-- Additive only: no existing column or row is changed, so every player save stays as it is.
-- Applied to the live project on 2026-12-03.
begin;

-- rival state per opponent, keyed by the opponent's player id. Lives in the caller's own row,
-- which has RLS on and no policies, so only the edge functions can read it.
alter table public.rng_players add column if not exists rivals jsonb not null default '{}'::jsonb;

-- one row per (match, player) that has been paid out; the primary key makes a second bank fail.
create table if not exists public.rng_banked (
  code       text not null,
  pid        text not null,
  banked_at  timestamptz not null default now(),
  primary key (code, pid)
);
alter table public.rng_banked enable row level security;   -- no policies: service_role only
revoke all on public.rng_banked from anon, authenticated;

-- matches are purged after 10 minutes; matches are purged ~10 min after they end; keep claims an hour so a match can't pay twice
select cron.schedule('rng-banked-purge', '17 * * * *', $job$
  delete from public.rng_banked where banked_at < now() - interval '1 hour';
$job$);

commit;
