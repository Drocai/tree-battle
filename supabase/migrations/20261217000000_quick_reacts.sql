-- Quick reacts: in a friend battle, each player can send the other a set holiday sticker (a snowflake,
-- a laughing elf, a dreidel, a djembe...) or a set line (GOOD GAME!, NICE SHOT!, HA HA!). Never typed words:
-- the server keeps a short list of keys and refuses anything else, so nothing anyone writes reaches a kid.
--   * tree_matches.reacts holds the battle's newest 12 reacts as [{i, s, k, at}] (number, seat, key, time).
--     Nothing else is kept: they go when the battle goes. The battle's own update (the live broadcast and the
--     5-second read) carries them, so no new reading path is needed.
--   * The limits are read from that list and two counters per seat on tree_match_secrets: one react every
--     3 seconds, 5 a minute and 40 a day for each player in each battle.
--   * A react bumps rev (so phones take the update) but never updated_at, so it never reorders My Battles,
--     never resets the quiet-battle nudge and never sends a push notification.
-- Safe to run more than once.

alter table public.tree_matches add column if not exists reacts jsonb not null default '[]'::jsonb;
alter table public.tree_match_secrets add column if not exists a_react_day date, add column if not exists a_react_n int not null default 0,
  add column if not exists b_react_day date, add column if not exists b_react_n int not null default 0;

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
declare
  v_code text := upper(trim(p_code)); v_seat text; v_k text := lower(trim(coalesce(p_react, ''))); m tree_matches; sec tree_match_secrets;
  mine jsonb; n int; v_day date; v_n int;
begin
  v_seat := tree_seat(v_code, p_token);
  if not (v_k = any (tree_react_keys())) then raise exception 'That react is not in the set'; end if;
  select * into m from tree_matches where code = v_code for update;
  select * into sec from tree_match_secrets where code = v_code;
  if m.b_name is null then raise exception 'Your friend has not opened the challenge yet'; end if;
  -- GOOD GAME! still fits right after the end, but an old battle stays quiet.
  if m.over is not null and m.updated_at < now() - interval '1 day' then raise exception 'This battle ended a while ago'; end if;
  select coalesce(jsonb_agg(x), '[]'::jsonb) into mine from jsonb_array_elements(coalesce(m.reacts, '[]'::jsonb)) x where x->>'s' = v_seat;
  if exists (select 1 from jsonb_array_elements(mine) x where (x->>'at')::timestamptz > now() - interval '3 seconds') then
    raise exception 'One react every few seconds';
  end if;
  select count(*) into n from jsonb_array_elements(mine) x where (x->>'at')::timestamptz > now() - interval '1 minute';
  if n >= 5 then raise exception 'That is a lot of reacts. Take a breather'; end if;
  if v_seat = 'A' then v_day := sec.a_react_day; v_n := sec.a_react_n; else v_day := sec.b_react_day; v_n := sec.b_react_n; end if;
  if v_day is distinct from current_date then v_n := 0; end if;
  if v_n >= 40 then raise exception 'That is all the reacts for today in this battle'; end if;
  if v_seat = 'A' then
    update tree_match_secrets set a_react_day = current_date, a_react_n = v_n + 1 where code = v_code;
  else
    update tree_match_secrets set b_react_day = current_date, b_react_n = v_n + 1 where code = v_code;
  end if;
  -- Add this one and keep the newest 12, oldest first. Each gets the next number in this battle.
  update tree_matches set rev = rev + 1, reacts = (
      select coalesce(jsonb_agg(y.x order by (y.x->>'i')::bigint), '[]'::jsonb) from (
        select a.x from (
          select e.x from jsonb_array_elements(coalesce(m.reacts, '[]'::jsonb)) e(x)
          union all
          select jsonb_build_object('i', coalesce((select max((z->>'i')::bigint) from jsonb_array_elements(coalesce(m.reacts, '[]'::jsonb)) z), 0) + 1,
                                    's', v_seat, 'k', v_k, 'at', now())) a(x)
        order by (a.x->>'i')::bigint desc limit 12) y)
    where code = v_code returning * into m;
  return to_jsonb(m);
end $$;

-- Only through the game: anyone may call tree_react with their seat's token.
revoke all on function public.tree_react_keys() from public, anon, authenticated;
grant execute on function public.tree_react(text, uuid, text) to anon, authenticated;
