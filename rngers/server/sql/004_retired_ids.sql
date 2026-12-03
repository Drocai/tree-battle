-- 004: retired ids. Applied to the live project on 2026-12-03.
-- A rotated-away id can never be created again, so a lost rotate_id response can't leave the player
-- on an empty starter account under the old id. A retry after a lost response answers 'already'.
create table if not exists public.rng_retired_ids (
  old_id text primary key,
  new_id text not null,
  retired_at timestamptz not null default now()
);
alter table public.rng_retired_ids enable row level security;
revoke all on public.rng_retired_ids from anon, authenticated;

create or replace function public.rng_block_retired_id() returns trigger
language plpgsql security definer set search_path = public as $fn$
begin
  if exists (select 1 from public.rng_retired_ids where old_id = new.id) then
    raise exception 'retired id' using errcode = '23505';
  end if;
  return new;
end $fn$;
drop trigger if exists rng_block_retired_id on public.rng_players;
create trigger rng_block_retired_id before insert on public.rng_players
  for each row execute function public.rng_block_retired_id();
-- rng_rotate_id is replaced again in 005.
