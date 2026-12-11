-- Quick reacts: in a friend battle, each player can send the other a set holiday sticker (a snowflake,
-- a laughing elf, a dreidel, a djembe...) or a set line (GOOD GAME!, NICE SHOT!, HA HA!). Never typed words:
-- the server keeps a short list of keys and refuses anything else, so nothing anyone writes reaches a kid.
--   * tree_matches.reacts holds the battle's last 6 reacts as [{i, s, k, at}] (id, seat, key, time). The battle's
--     own update (the live broadcast and the 5-second read) carries them, so no new reading path is needed.
--   * tree_reacts keeps each react for 2 days only to hold the limits: one every 3 seconds, 5 a minute and
--     40 a day for each player in each battle. Only tree_react touches it.
--   * A react bumps rev (so phones take the update) but never updated_at, so it never reorders My Battles,
--     never resets the quiet-battle nudge and never sends a push notification.
-- Safe to run more than once.

alter table public.tree_matches add column if not exists reacts jsonb not null default '[]'::jsonb;

create table if not exists public.tree_reacts (
  id bigint generated always as identity primary key,
  code text not null references public.tree_matches(code) on delete cascade,
  seat text not null check (seat in ('A', 'B')),
  k text not null,
  at timestamptz not null default now());
create index if not exists tree_reacts_code_seat_at on public.tree_reacts (code, seat, at desc);
alter table public.tree_reacts enable row level security;
revoke all on public.tree_reacts from anon, authenticated;

-- The whole set. The game draws each key; nothing else can be sent.
create or replace function public.tree_react_keys()
returns text[] language sql immutable set search_path = public as $$
  select array[
    -- set lines, every look
    'gg', 'nice', 'haha', 'missed', 'close', 'oops', 'wow', 'luck',
    -- Christmas: snowflake, laughing elf, reindeer, Frasty
    'x_flake', 'x_elf', 'x_deer', 'x_frasty',
    -- Hanukkah: dreidel, gelt, sufganiyah, latkes
    'h_dreidel', 'h_gelt', 'h_donut', 'h_latke',
    -- Kwanzaa: djembe, ear of corn, kente ribbon, harvest basket
    'k_drum', 'k_corn', 'k_kente', 'k_basket']
$$;

create or replace function public.tree_react(p_code text, p_token uuid, p_react text)
returns jsonb language plpgsql security definer set search_path = public as $$
declare v_code text := upper(trim(p_code)); v_seat text; v_k text := lower(trim(coalesce(p_react, ''))); m tree_matches; n int;
begin
  v_seat := tree_seat(v_code, p_token);
  if not (v_k = any (tree_react_keys())) then raise exception 'That react is not in the set'; end if;
  select * into m from tree_matches where code = v_code for update;
  if m.b_name is null then raise exception 'Your friend has not opened the challenge yet'; end if;
  -- GOOD GAME! still fits right after the end, but an old battle stays quiet.
  if m.over is not null and m.updated_at < now() - interval '1 day' then raise exception 'This battle ended a while ago'; end if;
  if exists (select 1 from tree_reacts r where r.code = v_code and r.seat = v_seat and r.at > now() - interval '3 seconds') then
    raise exception 'One react every few seconds';
  end if;
  select count(*) into n from tree_reacts r where r.code = v_code and r.seat = v_seat and r.at > now() - interval '1 minute';
  if n >= 5 then raise exception 'That is a lot of reacts. Take a breather'; end if;
  select count(*) into n from tree_reacts r where r.code = v_code and r.seat = v_seat and r.at > now() - interval '1 day';
  if n >= 40 then raise exception 'That is all the reacts for today in this battle'; end if;
  insert into tree_reacts (code, seat, k) values (v_code, v_seat, v_k);
  delete from tree_reacts r where r.code = v_code and r.at < now() - interval '2 days';
  update tree_matches set rev = rev + 1, reacts = (
      select coalesce(jsonb_agg(jsonb_build_object('i', x.id, 's', x.seat, 'k', x.k, 'at', x.at) order by x.id), '[]'::jsonb)
        from (select r.id, r.seat, r.k, r.at from tree_reacts r where r.code = v_code order by r.id desc limit 6) x)
    where code = v_code returning * into m;
  return to_jsonb(m);
end $$;

-- Only through the game: anyone may call tree_react with their seat's token; nobody reads the table.
revoke all on function public.tree_react_keys() from public, anon, authenticated;
grant execute on function public.tree_react(text, uuid, text) to anon, authenticated;
