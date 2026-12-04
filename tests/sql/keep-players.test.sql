-- Tests for supabase/migrations/20261205000000_keep_players.sql on a throwaway database:
-- psql -v ON_ERROR_STOP=1 -f tests/sql/base.sql -f supabase/migrations/20261205000000_keep_players.sql -f tests/sql/keep-players.test.sql
-- Every check raises (and so fails the run) when it doesn't hold.
create or replace function pg_temp.expect_error(q text, pat text) returns void language plpgsql as $$
begin
  execute q;
  raise exception 'expected an error like "%" from: %', pat, q;
exception when others then
  if sqlerrm like 'expected an error%' or sqlerrm !~ pat then raise; end if;
end $$;

do $$
declare
  a jsonb := tree_profile_create('ALEX'); b jsonb := tree_profile_create('BEA');
  aid uuid := (a->>'id')::uuid; atok uuid := (a->>'token')::uuid;
  bid uuid := (b->>'id')::uuid; btok uuid := (b->>'token')::uuid;
  m1 jsonb := tree_create_match('ALEX'); c1 text := m1->'match'->>'code'; s1 uuid := (m1->>'token')::uuid;
  j1 jsonb; x jsonb; k jsonb; r jsonb; h jsonb; v text; n int;
begin
  -- 1. seats: saved with the player, checked against the match
  assert tree_profile_seat_put(aid, atok, lower(c1), s1, '{"sent":true,"pieces":[["top",1,2,0,0]]}') = 'A', 'seat A saved';
  perform pg_temp.expect_error(format('select tree_profile_seat_put(%L, %L, %L, %L)', aid, atok, c1, gen_random_uuid()), 'not in this match');
  perform pg_temp.expect_error(format('select tree_profile_seat_put(%L, %L, %L, %L)', aid, gen_random_uuid(), c1, s1), 'Player not found');
  perform pg_temp.expect_error(format('select tree_profile_seat_put(%L, %L, %L, %L)', aid, atok, 'ZZZZ-ZZZZ', s1), 'No match');
  j1 := tree_join_match(c1, 'BEA');
  assert tree_profile_seat_put(bid, btok, c1, (j1->>'token')::uuid) = 'B', 'seat B saved';
  x := tree_profile_extras(aid, atok);
  assert jsonb_array_length(x->'seats') = 1 and x->'seats'->0->>'code' = c1 and x->'seats'->0->>'token' = s1::text, 'A sees its seat';
  assert (x->'seats'->0->'state'->>'sent')::boolean and x->'seats'->0->>'b_name' = 'BEA' and not (x->'seats'->0->>'over')::boolean, 'seat carries state and match';
  assert (x->>'has_key')::boolean = false, 'no key yet';
  -- updating without state keeps the saved state; a huge state is not stored
  perform tree_profile_seat_put(aid, atok, c1, s1, null);
  assert tree_profile_extras(aid, atok)->'seats'->0->'state'->>'sent' = 'true', 'null state keeps the old one';
  perform tree_profile_seat_put(aid, atok, c1, s1, jsonb_build_object('big', repeat('x', 5000)));
  assert tree_profile_extras(aid, atok)->'seats'->0->'state' = '{}'::jsonb, 'oversized state is dropped, seat kept';
  -- B can't read A's seats
  assert jsonb_array_length(tree_profile_extras(bid, btok)->'seats') = 1 and tree_profile_extras(bid, btok)->'seats'->0->>'seat' = 'B', 'B sees only its own seat';
  -- drop
  assert tree_profile_seat_drop(aid, atok, c1), 'seat dropped';
  assert jsonb_array_length(tree_profile_extras(aid, atok)->'seats') = 0, 'no seats after drop';
  -- a deleted match takes its seats with it
  perform tree_profile_seat_put(aid, atok, c1, s1);
  delete from tree_matches where code = c1;
  assert jsonb_array_length(tree_profile_extras(aid, atok)->'seats') = 0, 'seat goes with its match';
  -- at most 40 seats are kept
  for i in 1..45 loop
    x := tree_create_match('ALEX'); perform tree_profile_seat_put(aid, atok, x->'match'->>'code', (x->>'token')::uuid);
  end loop;
  select count(*) into n from tree_profile_seats where profile_id = aid;
  assert n = 40, 'keeps 40 seats, has ' || n;

  -- 2. player key: shown once, stored as a hash, permanent, replaced by a new one
  k := tree_profile_key_make(aid, atok);
  assert k->>'key' ~ '^[A-HJKMNP-Z2-9]{4}-[A-HJKMNP-Z2-9]{4}-[A-HJKMNP-Z2-9]{4}$', 'key looks right: ' || (k->>'key');
  assert not exists (select 1 from tree_profile_keys where encode(key_hash, 'escape') like '%' || replace(k->>'key', '-', '') || '%'), 'key is not stored in plain';
  assert (tree_profile_extras(aid, atok)->>'has_key')::boolean, 'has_key after making one';
  r := tree_profile_key_redeem(lower(k->>'key'));
  assert r->>'id' = aid::text and r->>'name' = 'ALEX' and (r->>'token')::uuid <> atok, 'key brings the player back with a new device';
  r := tree_profile_key_redeem(replace(k->>'key', '-', ' '));
  assert r->>'id' = aid::text, 'key works more than once';
  assert jsonb_array_length(tree_profile_extras(aid, (r->>'token')::uuid)->'seats') = 40, 'seats come back with the key';
  perform pg_temp.expect_error('select tree_profile_key_redeem(''ABCD-EFGH-JKMN'')', 'did not work');
  perform pg_temp.expect_error('select tree_profile_key_redeem(''ABCD-1234'')', '12 letters');
  v := k->>'key';
  k := tree_profile_key_make(aid, atok);
  assert k->>'key' <> v, 'a new key is different';
  perform pg_temp.expect_error(format('select tree_profile_key_redeem(%L)', v), 'did not work');
  select count(*) into n from tree_profile_keys where profile_id = aid;
  assert n = 1, 'one key per player';
  perform pg_temp.expect_error(format('select tree_profile_key_make(%L, %L)', aid, btok), 'Player not found');

  -- 3. hand-off: one use, 15 minutes, at most 5 waiting
  h := tree_profile_handoff(aid, atok);
  assert length(h->>'code') = 24 and h->>'code' ~ '^[A-HJKMNP-Z2-9]+$', 'hand-off code looks right';
  r := tree_profile_handoff_redeem(h->>'code');
  assert r->>'id' = aid::text and (r->>'token')::uuid <> atok, 'hand-off brings the player';
  perform pg_temp.expect_error(format('select tree_profile_handoff_redeem(%L)', h->>'code'), 'run out');
  h := tree_profile_handoff(aid, atok);
  update tree_profile_handoffs set expires_at = now() - interval '1 second' where code = h->>'code';
  perform pg_temp.expect_error(format('select tree_profile_handoff_redeem(%L)', h->>'code'), 'run out');
  for i in 1..8 loop perform tree_profile_handoff(aid, atok); end loop;
  select count(*) into n from tree_profile_handoffs where profile_id = aid;
  assert n = 5, 'keeps 5 hand-off codes, has ' || n;
  perform pg_temp.expect_error(format('select tree_profile_handoff(%L, %L)', aid, gen_random_uuid()), 'Player not found');

  -- letters are spread evenly (no letter missing from 3,100 draws)
  select count(distinct ch) into n from (select regexp_split_to_table(string_agg(tree_pf_rand(31), ''), '') ch from generate_series(1, 100)) t;
  assert n = 31, 'all 31 letters show up, got ' || n;
  raise notice 'keep-players: all checks passed';
end $$;

-- The browser can call the entry points, and nothing else.
do $$
begin
  assert has_function_privilege('anon', 'tree_profile_extras(uuid, uuid)', 'execute'), 'anon can read extras';
  assert has_function_privilege('anon', 'tree_profile_handoff_redeem(text)', 'execute'), 'anon can redeem a hand-off';
  assert not has_function_privilege('anon', 'tree_pf_rand(int)', 'execute'), 'anon cannot call the random helper';
  assert not has_table_privilege('anon', 'tree_profile_keys', 'select'), 'anon cannot read keys';
  assert not has_table_privilege('anon', 'tree_profile_seats', 'select'), 'anon cannot read seats';
  assert not has_table_privilege('authenticated', 'tree_profile_handoffs', 'select'), 'signed-in users cannot read hand-offs';
end $$;
