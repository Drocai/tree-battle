-- Tests for supabase/migrations/20261206000000_result_cards.sql on a throwaway database.
-- Every check raises (and so fails the run) when it doesn't hold.
create or replace function pg_temp.expect_error(q text, pat text) returns void language plpgsql as $$
begin
  execute q;
  raise exception 'expected an error like "%" from: %', pat, q;
exception when others then
  if sqlerrm like 'expected an error%' or sqlerrm !~ pat then raise; end if;
end $$;

-- Two real trees (every decoration hung, none overlapping) and a battle A won 14 to 9.
create or replace function pg_temp.tree_a() returns jsonb language sql as $$ select '[
  {"type":"top","r":0,"c":2},{"type":"lig","r":2,"c":1,"vert":true,"hue":1},{"type":"gar","r":3,"c":4,"hue":2},
  {"type":"orn","r":5,"c":6},{"type":"orn","r":6,"c":2,"hue":1},{"type":"orn","r":7,"c":5,"hue":2},
  {"type":"orn","r":1,"c":7,"hue":3},{"type":"orn","r":4,"c":0,"hue":44}]'::jsonb $$;
create or replace function pg_temp.tree_b() returns jsonb language sql as $$ select '[
  {"type":"top","r":1,"c":1,"vert":true},{"type":"lig","r":6,"c":3},{"type":"gar","r":3,"c":5,"vert":true},
  {"type":"orn","r":0,"c":5},{"type":"orn","r":2,"c":3},{"type":"orn","r":7,"c":0},{"type":"orn","r":5,"c":7},{"type":"orn","r":4,"c":2}]'::jsonb $$;
-- A's throws: all 14 of B's spots (one twice), one claimed hit that missed, one plain miss.
create or replace function pg_temp.shots_a() returns jsonb language sql as $$ select '[
  "1,1","2,1","3,1","4,1","6,3","6,4","6,5","3,5","4,5","0,5","2,3","7,0","5,7","4,2","4,2",{"k":"0,0","hit":true},"7,7"]'::jsonb $$;
-- B's throws: 9 of A's spots and two misses.
create or replace function pg_temp.shots_b() returns jsonb language sql as $$ select '[
  "0,2","0,3","0,4","0,5","2,1","3,1","4,1","3,4","3,5","0,1",{"k":"6,6"}]'::jsonb $$;
create or replace function pg_temp.cpu(extra jsonb default '{}') returns jsonb language sql as $$
  select jsonb_build_object('me', 'A', 'cpu', true, 'a_name', 'alex <b>', 'b_name', 'whoever',
    'a_pieces', pg_temp.tree_a(), 'b_pieces', pg_temp.tree_b(), 'a_shots', pg_temp.shots_a(), 'b_shots', pg_temp.shots_b()) || extra $$;

do $$
declare
  a jsonb := tree_profile_create('ALEX'); aid uuid := (a->>'id')::uuid; atok uuid := (a->>'token')::uuid;
  jpg text := encode('\xffd8ffe0'::bytea || convert_to(repeat('x', 3000), 'UTF8'), 'base64');
  png text := encode('\x89504e47'::bytea || convert_to(repeat('x', 3000), 'UTF8'), 'base64');
  r jsonb; d jsonb; id1 text; id2 text; m jsonb; i int; mt jsonb; sa uuid; sb uuid; mcode text;
begin
  -- a card needs the player's own token, and only battle and tree cards exist
  perform pg_temp.expect_error(format('select tree_result_card_new(%L, %L, %L, null, null, %L)', aid, gen_random_uuid(), 'battle', pg_temp.cpu()), 'Player not found');
  perform pg_temp.expect_error(format('select tree_result_card_new(%L, %L, %L, null, null, %L)', aid, atok, 'raid', pg_temp.cpu()), 'Unknown card');
  perform pg_temp.expect_error(format('select tree_result_card_new(%L, %L, %L)', aid, atok, 'battle'), 'can''t be drawn');

  -- a battle against Frasty: the phone's trees and throws are checked and the hits counted again
  r := tree_result_card_new(aid, atok, 'battle', null, null, pg_temp.cpu());
  id1 := r->>'id'; d := r->'draw';
  assert id1 ~ '^[A-Z2-9]{10}$', 'card id is 10 letters';
  assert d->>'winner' = 'A' and d->>'me' = 'A' and (d->>'cpu')::boolean, format('winner and seat kept: %s', d);
  assert d->>'a_name' = 'ALEX B' and d->>'b_name' = 'FRASTY', format('names cleaned, the computer is Frasty: %s %s', d->>'a_name', d->>'b_name');
  assert tree_rc_hits(d->'a_shots') = 14 and tree_rc_hits(d->'b_shots') = 9, 'hits counted from the trees';
  assert d->'a_shots' @> '[{"k":"0,0","hit":false}]', 'a claimed hit on an empty spot is a miss';
  assert d->'a_pieces' @> '[{"type":"orn","r":4,"c":0,"hue":9,"vert":false}]', 'colour kept in range';
  m := tree_result_card_meta(id1);
  assert m->>'kind' = 'battle' and m->'info' = '{"w":"ALEX B","l":"FRASTY","wh":14,"lh":9}'::jsonb, format('battle info: %s', m->'info');
  assert tree_result_card_image(id1) is null, 'no picture until the server draws it';

  -- a tree card speaks from the sharer's side
  id2 := tree_result_card_new(aid, atok, 'tree', null, null, pg_temp.cpu('{"a_name":""}'))->>'id';
  assert tree_result_card_meta(id2)->'info' = '{"vs":"FRASTY","r":"w"}'::jsonb, format('tree info, unnamed sharer left out: %s', tree_result_card_meta(id2)->'info');
  assert id1 <> id2, 'ids differ';

  -- made-up battles are turned away
  perform pg_temp.expect_error(format('select tree_result_card_new(%L, %L, %L, null, null, %L)', aid, atok, 'battle',
    pg_temp.cpu(jsonb_build_object('a_shots', '["1,1","0,0"]'::jsonb))), 'isn''t over');
  perform pg_temp.expect_error(format('select tree_result_card_new(%L, %L, %L, null, null, %L)', aid, atok, 'battle',
    pg_temp.cpu(jsonb_build_object('b_shots', '["0,2","0,3","0,4","0,5","2,1","3,1","4,1","3,4","3,5","5,6","6,2","7,5","1,7","4,0"]'::jsonb))), 'isn''t over');
  perform pg_temp.expect_error(format('select tree_result_card_new(%L, %L, %L, null, null, %L)', aid, atok, 'battle',
    pg_temp.cpu(jsonb_build_object('b_pieces', pg_temp.tree_a() || '[{"type":"orn","r":0,"c":0}]'::jsonb))), 'can''t be drawn');
  perform pg_temp.expect_error(format('select tree_result_card_new(%L, %L, %L, null, null, %L)', aid, atok, 'battle',
    pg_temp.cpu(jsonb_build_object('b_pieces', jsonb_set(pg_temp.tree_b(), '{0,r}', '6')))), 'can''t be drawn');
  perform pg_temp.expect_error(format('select tree_result_card_new(%L, %L, %L, null, null, %L)', aid, atok, 'battle',
    pg_temp.cpu(jsonb_build_object('b_pieces', jsonb_set(pg_temp.tree_b(), '{3}', '{"type":"orn","r":1,"c":1}')))), 'can''t be drawn');
  perform pg_temp.expect_error(format('select tree_result_card_new(%L, %L, %L, null, null, %L)', aid, atok, 'battle',
    pg_temp.cpu(jsonb_build_object('a_shots', pg_temp.shots_a() || '["8,1"]'::jsonb))), 'can''t be drawn');
  perform pg_temp.expect_error(format('select tree_result_card_new(%L, %L, %L, null, null, %L)', aid, atok, 'battle',
    pg_temp.cpu(jsonb_build_object('a_shots', (select jsonb_agg('0,0'::text) from generate_series(1, 201))))), 'can''t be drawn');
  perform pg_temp.expect_error(format('select tree_result_card_new(%L, %L, %L, null, null, %L)', aid, atok, 'battle',
    pg_temp.cpu('{"me":"C"}')), 'can''t be drawn');

  -- a friend battle is read from the match; the seat token proves the seat
  mt := tree_create_match('ALEX'); mcode := mt->'match'->>'code'; sa := (mt->>'token')::uuid;
  sb := (tree_join_match(mcode, 'BEA')->>'token')::uuid;
  update tree_match_secrets set a_pieces = pg_temp.tree_b(), b_pieces = pg_temp.tree_a() where tree_match_secrets.code = mcode;
  update tree_matches set a_shots = pg_temp.shots_b(), b_shots = pg_temp.shots_a() where tree_matches.code = mcode;
  perform pg_temp.expect_error(format('select tree_result_card_new(%L, %L, %L, %L, %L)', aid, atok, 'battle', mcode, sb), 'isn''t over');
  update tree_matches set over = '{"winner":"B"}' where tree_matches.code = mcode;
  perform pg_temp.expect_error(format('select tree_result_card_new(%L, %L, %L, %L, %L)', aid, atok, 'battle', mcode, gen_random_uuid()), 'not in this match');
  d := tree_result_card_new(aid, atok, 'battle', lower(mcode), sb)->'draw';
  assert d->>'me' = 'B' and d->>'winner' = 'B' and not (d->>'cpu')::boolean, format('seat from the token, winner from the match: %s', d);
  assert d->>'a_name' = 'ALEX' and d->>'b_name' = 'BEA' and tree_rc_hits(d->'b_shots') = 14 and tree_rc_hits(d->'a_shots') = 9, 'names and hits from the match';
  assert not (d::text ~* mcode) and not (d::text ~* sb::text), 'no match code or seat token kept';
  r := tree_result_card_new(aid, atok, 'tree', mcode, sa, null);
  assert tree_result_card_meta(r->>'id')->'info' = '{"by":"ALEX","vs":"BEA","r":"l"}'::jsonb, 'the losing seat''s tree card';

  -- only a JPEG can be set as the picture, and only once
  perform pg_temp.expect_error(format('select tree_result_card_set_image(%L, %L)', id1, png), 'unreadable');
  perform pg_temp.expect_error(format('select tree_result_card_set_image(%L, %L)', id1, 'not base64 !!'), 'unreadable');
  assert tree_result_card_set_image(lower(id1), jpg), 'picture set';
  assert not tree_result_card_set_image(id1, encode('\xffd8ffe1'::bytea || convert_to(repeat('y', 3000), 'UTF8'), 'base64')), 'a second picture is refused';
  assert decode(tree_result_card_image(id1), 'base64') = decode(jpg, 'base64'), 'picture round-trips';
  assert tree_result_card_meta('NOPE') is null and tree_result_card_image('NOPE') is null, 'unknown card is null';

  -- one player: 40 cards a day
  for i in (select count(*) from tree_result_cards) + 1 .. 40 loop perform tree_result_card_new(aid, atok, 'battle', null, null, pg_temp.cpu()); end loop;
  perform pg_temp.expect_error(format('select tree_result_card_new(%L, %L, %L, null, null, %L)', aid, atok, 'battle', pg_temp.cpu()), 'lot of sharing');
  -- old cards are cleared as new ones arrive
  update tree_result_cards set created_at = now() - interval '61 days' where id = id1;
  update tree_result_cards set created_at = now() - interval '2 days' where id <> id1;
  perform tree_result_card_new(aid, atok, 'battle', null, null, pg_temp.cpu());
  assert tree_result_card_meta(id1) is null, 'a 61-day-old card is cleared';
  assert tree_result_card_meta(id2) is not null, 'a 2-day-old card stays';
end $$;

-- the browser can only read cards; starting one and setting its picture are for the server
do $$ begin
  assert not has_table_privilege('anon', 'public.tree_result_cards', 'select'), 'table closed to anon';
  assert not has_function_privilege('anon', 'public.tree_rc_pieces(jsonb)', 'execute'), 'helper closed to anon';
  assert not has_function_privilege('anon', 'public.tree_result_card_new(uuid, uuid, text, text, uuid, jsonb)', 'execute'), 'start closed to anon';
  assert not has_function_privilege('authenticated', 'public.tree_result_card_set_image(text, text)', 'execute'), 'picture closed to signed-in';
  assert has_function_privilege('service_role', 'public.tree_result_card_new(uuid, uuid, text, text, uuid, jsonb)', 'execute'), 'start open to the server';
  assert has_function_privilege('service_role', 'public.tree_result_card_set_image(text, text)', 'execute'), 'picture open to the server';
  assert has_function_privilege('anon', 'public.tree_result_card_meta(text)', 'execute'), 'meta open to anon';
  assert has_function_privilege('anon', 'public.tree_result_card_image(text)', 'execute'), 'image open to anon';
end $$;

-- saves wait their turn before counting, so two at once can't both slip under a limit
do $$ begin
  assert (select prosrc from pg_proc where proname = 'tree_result_card_new') ~ 'pg_advisory_xact_lock[^;]*;\s*\n(\s*--[^\n]*\n)*?\s*select count', 'the lock comes before the counts';
end $$;
