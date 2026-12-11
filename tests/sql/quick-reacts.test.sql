-- Tests for supabase/migrations/20261217000000_quick_reacts.sql on a throwaway database (after every notes change).
-- tree_get_match as it is on the live database (read Dec 11, 2026); the trimmed base copy leaves it out.
create or replace function tree_get_match(p_code text, p_token uuid) returns jsonb language plpgsql stable security definer set search_path to 'public' as $$
declare v_code text := upper(trim(p_code)); m tree_matches;
begin
  perform tree_seat(v_code, p_token);
  select * into m from tree_matches where code = v_code;
  return to_jsonb(m);
end $$;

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
  update tree_reacts set at = at - interval '5 seconds' where code = c;
  for q0 in 1..4 loop
    perform tree_react(c, ta, 'nice');
    update tree_reacts set at = at - interval '4 seconds' where code = c;
  end loop;
  begin
    perform tree_react(c, ta, 'nice');
    raise exception 'a sixth react within a minute went out';
  exception when others then
    if sqlerrm !~ 'Take a breather' then raise; end if;
  end;

  -- The battle only carries the newest 6, oldest first.
  r := tree_get_match(c, ta);
  assert jsonb_array_length(r->'reacts') = 6, format('six kept: %s', r->'reacts');
  assert (r->'reacts'->0->>'i')::bigint < (r->'reacts'->5->>'i')::bigint, 'oldest first';

  -- Forty a day.
  delete from tree_reacts where code = c;
  insert into tree_reacts (code, seat, k, at) select c, 'A', 'gg', now() - interval '2 hours' - g * interval '1 minute' from generate_series(1, 40) g;
  begin
    perform tree_react(c, ta, 'gg');
    raise exception 'a 41st react in a day went out';
  exception when others then
    if sqlerrm !~ 'all the reacts for today' then raise; end if;
  end;
  r := tree_react(c, tb, 'gg');   -- Bea has her own count
  assert r->'reacts'->-1->>'s' = 'B';

  -- Reacts older than 2 days are cleared.
  insert into tree_reacts (code, seat, k, at) values (c, 'B', 'wow', now() - interval '3 days');
  update tree_reacts set at = at - interval '10 seconds' where code = c and seat = 'B' and at > now() - interval '1 hour';
  perform tree_react(c, tb, 'wow');
  assert not exists (select 1 from tree_reacts where code = c and at < now() - interval '2 days'), 'old reacts go';

  -- GOOD GAME! right after the end is fine; a battle that ended over a day ago stays quiet.
  update tree_matches set over = '{"winner":"A"}', updated_at = now() where code = c;
  delete from tree_note_queue;   -- the end of the battle has its own notification; only reacts are checked below
  update tree_reacts set at = at - interval '1 hour' where code = c;
  r := tree_react(c, tb, 'gg');
  assert r->'reacts'->-1->>'k' = 'gg';
  update tree_matches set updated_at = now() - interval '25 hours' where code = c;
  update tree_reacts set at = at - interval '1 hour' where code = c;
  begin
    perform tree_react(c, ta, 'gg');
    raise exception 'a react went out on an old battle';
  exception when others then
    if sqlerrm !~ 'ended a while ago' then raise; end if;
  end;
  assert not exists (select 1 from tree_note_queue), 'still no push notifications';

  -- Deleting a battle takes its reacts with it.
  delete from tree_matches where code = c;
  assert not exists (select 1 from tree_reacts where code = c), 'reacts go with the battle';
end $$;

-- Browsers can call tree_react and nothing else new: the table and the key list stay closed.
do $$ begin
  assert has_function_privilege('anon', 'public.tree_react(text, uuid, text)', 'execute'), 'the game can send reacts';
  assert not has_function_privilege('anon', 'public.tree_react_keys()', 'execute'), 'the key list is not an endpoint';
  assert not has_table_privilege('anon', 'public.tree_reacts', 'select'), 'nobody reads the react table';
  assert not has_table_privilege('anon', 'public.tree_reacts', 'insert'), 'nobody writes the react table directly';
  assert not has_table_privilege('authenticated', 'public.tree_reacts', 'select');
end $$;
