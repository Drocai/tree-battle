-- Tests for supabase/migrations/20261217000000_quick_reacts.sql on a throwaway database (after every notes change).
-- tree_get_match as it is on the live database (read Dec 11, 2026); the trimmed base copy leaves it out.
create or replace function tree_get_match(p_code text, p_token uuid) returns jsonb language plpgsql stable security definer set search_path to 'public' as $$
declare v_code text := upper(trim(p_code)); m tree_matches;
begin
  perform tree_seat(v_code, p_token);
  select * into m from tree_matches where code = v_code;
  return to_jsonb(m);
end $$;

-- Test helper: make a battle's reacts older, as if time had passed.
create or replace function pg_temp.age_reacts(c text, d interval) returns void language sql as $$
  update tree_matches set reacts = (select coalesce(jsonb_agg(x || jsonb_build_object('at', (x->>'at')::timestamptz - d) order by (x->>'i')::bigint), '[]'::jsonb)
    from jsonb_array_elements(reacts) x) where code = c
$$;

do $$
declare
  a jsonb := tree_profile_create('ALEX'); b jsonb := tree_profile_create('BEA');
  aid uuid := (a->>'id')::uuid; atok uuid := (a->>'token')::uuid;
  bid uuid := (b->>'id')::uuid; btok uuid := (b->>'token')::uuid;
  m jsonb := tree_create_match('ALEX'); c text := m->'match'->>'code'; ta uuid := (m->>'token')::uuid; tb uuid;
  j jsonb; r jsonb; rev0 int; up0 timestamptz; q0 int;
begin
  perform tree_profile_seat_put(aid, atok, c, ta);

  -- Nobody to react to until the friend is in.
  begin
    perform tree_react(c, ta, 'gg');
    raise exception 'a react went out before the friend joined';
  exception when others then
    if sqlerrm !~ 'not opened the challenge' then raise; end if;
  end;

  j := tree_join_match(c, 'BEA'); tb := (j->>'token')::uuid;
  perform tree_profile_seat_put(bid, btok, c, tb);
  update tree_matches set a_ready = true, b_ready = true, turn = 'B', updated_at = now() - interval '2 hours' where code = c;
  -- Both phones take pushes: a react must still never queue one.
  perform tree_note_save(aid, atok, 'https://web.push.apple.com/alex', repeat('A', 87), repeat('A', 22), 'America/New_York', 300, null);
  perform tree_note_save(bid, btok, 'https://web.push.apple.com/bea', repeat('B', 87), repeat('B', 22), 'America/New_York', 300, null);
  delete from tree_note_queue;
  select rev, updated_at into rev0, up0 from tree_matches where code = c;

  -- Only the set: typed words, other keys and empty picks are refused.
  foreach j in array array['"you stink"', '"good game"', '"gg!"', '""', 'null', '"x_flake; drop table tree_matches"']::jsonb[] loop
    begin
      perform tree_react(c, ta, j #>> '{}');
      raise exception 'a react outside the set went out: %', j;
    exception when others then
      if sqlerrm !~ 'not in the set' then raise; end if;
    end;
  end loop;
  -- A stranger's token is not in the battle.
  begin
    perform tree_react(c, gen_random_uuid(), 'gg');
    raise exception 'a stranger reacted';
  exception when others then
    if sqlerrm !~ 'not in this match' then raise; end if;
  end;

  -- Alex sends HA HA (any case and spaces are tidied to the key).
  r := tree_react(c, ta, ' HAHA ');
  assert jsonb_array_length(r->'reacts') = 1, format('the battle carries it: %s', r->'reacts');
  assert r->'reacts'->0->>'s' = 'A' and r->'reacts'->0->>'k' = 'haha' and (r->'reacts'->0->>'i') is not null, format('seat and key: %s', r->'reacts');
  assert (r->>'rev')::int = rev0 + 1, 'phones take the update (rev)';
  assert (select updated_at from tree_matches where code = c) = up0, 'My Battles order and the quiet nudge are untouched (updated_at)';
  assert not exists (select 1 from tree_note_queue), 'no push notification for a react';
  assert (tree_get_match(c, tb)->'reacts'->0->>'k') = 'haha', 'Bea reads it with the battle';

  -- One every few seconds.
  begin
    perform tree_react(c, ta, 'x_elf');
    raise exception 'two reacts within 3 seconds went out';
  exception when others then
    if sqlerrm !~ 'every few seconds' then raise; end if;
  end;
  -- The other player isn't held up by it.
  r := tree_react(c, tb, 'x_flake');
  assert r->'reacts'->1->>'s' = 'B', 'Bea answers straight away';

  -- Five a minute.
  perform pg_temp.age_reacts(c, interval '5 seconds');
  for q0 in 1..4 loop
    perform tree_react(c, ta, 'nice');
    perform pg_temp.age_reacts(c, interval '4 seconds');
  end loop;
  begin
    perform tree_react(c, ta, 'nice');
    raise exception 'a sixth react within a minute went out';
  exception when others then
    if sqlerrm !~ 'Take a breather' then raise; end if;
  end;

  -- Numbered in order, oldest first.
  r := tree_get_match(c, ta);
  assert jsonb_array_length(r->'reacts') = 6, format('six so far: %s', r->'reacts');
  assert (select array_agg((x->>'i')::int) from jsonb_array_elements(r->'reacts') x) = array[1,2,3,4,5,6], format('numbered 1 to 6: %s', r->'reacts');
  -- The battle keeps only the newest 12; the numbers keep counting.
  perform pg_temp.age_reacts(c, interval '2 minutes');
  for q0 in 1..4 loop perform tree_react(c, ta, 'wow'); perform pg_temp.age_reacts(c, interval '20 seconds'); end loop;
  perform pg_temp.age_reacts(c, interval '2 minutes');
  for q0 in 1..4 loop perform tree_react(c, tb, 'wow'); perform pg_temp.age_reacts(c, interval '20 seconds'); end loop;
  r := tree_get_match(c, ta);
  assert jsonb_array_length(r->'reacts') = 12, format('twelve kept: %s', jsonb_array_length(r->'reacts'));
  assert (r->'reacts'->0->>'i')::int = 3 and (r->'reacts'->11->>'i')::int = 14, format('the oldest two went: %s', r->'reacts');

  -- Forty a day (Alex has sent 4 + 4 + 1 so far today).
  assert (select a_react_n from tree_match_secrets where code = c) = 9, 'the day count keeps up';
  perform pg_temp.age_reacts(c, interval '2 minutes');
  update tree_match_secrets set a_react_n = 40 where code = c;
  begin
    perform tree_react(c, ta, 'gg');
    raise exception 'a 41st react in a day went out';
  exception when others then
    if sqlerrm !~ 'all the reacts for today' then raise; end if;
  end;
  r := tree_react(c, tb, 'gg');   -- Bea has her own count
  assert r->'reacts'->-1->>'s' = 'B';
  -- A new day starts a new count.
  update tree_match_secrets set a_react_day = current_date - 1 where code = c;
  perform pg_temp.age_reacts(c, interval '2 minutes');
  r := tree_react(c, ta, 'luck');
  assert (select a_react_n from tree_match_secrets where code = c) = 1, 'yesterday''s count is gone';

  -- GOOD GAME! right after the end is fine; a battle that ended over a day ago stays quiet.
  update tree_matches set over = '{"winner":"A"}', updated_at = now() where code = c;
  delete from tree_note_queue;   -- the end of the battle has its own notification; only reacts are checked below
  perform pg_temp.age_reacts(c, interval '1 hour');
  r := tree_react(c, tb, 'gg');
  assert r->'reacts'->-1->>'k' = 'gg';
  update tree_matches set updated_at = now() - interval '25 hours' where code = c;
  perform pg_temp.age_reacts(c, interval '1 hour');
  begin
    perform tree_react(c, ta, 'gg');
    raise exception 'a react went out on an old battle';
  exception when others then
    if sqlerrm !~ 'ended a while ago' then raise; end if;
  end;
  assert not exists (select 1 from tree_note_queue), 'still no push notifications';

  assert to_regclass('public.tree_reacts') is null, 'no react history is kept anywhere else';
end $$;

-- Browsers can call tree_react; the key list is not an endpoint.
do $$ begin
  assert has_function_privilege('anon', 'public.tree_react(text, uuid, text)', 'execute'), 'the game can send reacts';
  assert not has_function_privilege('anon', 'public.tree_react_keys()', 'execute'), 'the key list is not an endpoint';
end $$;
