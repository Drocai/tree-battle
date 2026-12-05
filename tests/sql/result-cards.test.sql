-- Tests for supabase/migrations/20261206000000_result_cards.sql on a throwaway database.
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
  a jsonb := tree_profile_create('ALEX'); aid uuid := (a->>'id')::uuid; atok uuid := (a->>'token')::uuid;
  -- a JPEG-looking picture: the JPEG start bytes, then filler
  jpg text := encode('\xffd8ffe0'::bytea || convert_to(repeat('x', 3000), 'UTF8'), 'base64');
  png text := encode('\x89504e47'::bytea || convert_to(repeat('x', 3000), 'UTF8'), 'base64');
  big text := encode('\xffd8ffe0'::bytea || convert_to(repeat('x', 270000), 'UTF8'), 'base64');
  id1 text; id2 text; m jsonb; i int;
begin
  -- saving a card needs the player's own token
  perform pg_temp.expect_error(format('select tree_result_card_put(%L, %L, %L, %L, %L)', aid, gen_random_uuid(), 'battle', '{}', jpg), 'Player not found');
  -- only battle and tree cards, only JPEG pictures, nothing too big
  perform pg_temp.expect_error(format('select tree_result_card_put(%L, %L, %L, %L, %L)', aid, atok, 'raid', '{}', jpg), 'Unknown card');
  perform pg_temp.expect_error(format('select tree_result_card_put(%L, %L, %L, %L, %L)', aid, atok, 'battle', '{}', png), 'unreadable');
  perform pg_temp.expect_error(format('select tree_result_card_put(%L, %L, %L, %L, %L)', aid, atok, 'battle', '{}', 'not base64 !!'), 'unreadable');
  perform pg_temp.expect_error(format('select tree_result_card_put(%L, %L, %L, %L, %L)', aid, atok, 'battle', '{}', big), 'too big');

  -- a battle card: names cleaned, extra fields dropped, counts kept in range
  id1 := tree_result_card_put(aid, atok, 'battle',
    '{"w":"alex <b>","l":"bea the best snowballer ever","wh":14,"lh":9,"token":"secret","code":"ABCD-1234","r":"x"}', jpg);
  assert id1 ~ '^[A-Z2-9]{10}$', 'card id is 10 letters';
  m := tree_result_card_meta(id1);
  assert m->>'kind' = 'battle', 'kind kept';
  assert m->'info' = '{"w":"ALEX B","l":"BEA THE BEST SNO","wh":14,"lh":9}'::jsonb, format('info cleaned: %s', m->'info');
  assert tree_result_card_meta(lower(id1))->>'kind' = 'battle', 'id is case-insensitive';
  -- the picture comes back as it went in
  assert decode(tree_result_card_image(id1), 'base64') = decode(jpg, 'base64'), 'picture round-trips';
  -- the data: prefix from a canvas is accepted
  id2 := tree_result_card_put(aid, atok, 'tree', jsonb_build_object('by', 'ALEX', 'vs', 'FRASTY', 'r', 'w', 'wh', 120), 'data:image/jpeg;base64,' || jpg);
  assert tree_result_card_meta(id2)->'info' = '{"by":"ALEX","vs":"FRASTY","r":"w"}'::jsonb, 'tree card info, out-of-range count dropped';
  assert id1 <> id2, 'ids differ';
  -- unknown ids read as nothing
  assert tree_result_card_meta('NOPE') is null and tree_result_card_image('NOPE') is null, 'unknown card is null';

  -- one player: 40 cards a day
  for i in 3..40 loop perform tree_result_card_put(aid, atok, 'battle', '{}', jpg); end loop;
  perform pg_temp.expect_error(format('select tree_result_card_put(%L, %L, %L, %L, %L)', aid, atok, 'battle', '{}', jpg), 'lot of sharing');
  -- old cards are cleared as new ones arrive
  update tree_result_cards set created_at = now() - interval '61 days' where id = id1;
  update tree_result_cards set created_at = now() - interval '2 days' where id <> id1;
  perform tree_result_card_put(aid, atok, 'battle', '{}', jpg);
  assert tree_result_card_meta(id1) is null, 'a 61-day-old card is cleared';
  assert tree_result_card_meta(id2) is not null, 'a 2-day-old card stays';
end $$;

-- the browser can't read the table directly or call the helpers
do $$ begin
  assert not has_table_privilege('anon', 'public.tree_result_cards', 'select'), 'table closed to anon';
  assert not has_function_privilege('anon', 'public.tree_rc_info(text, jsonb)', 'execute'), 'helper closed to anon';
  assert has_function_privilege('anon', 'public.tree_result_card_meta(text)', 'execute'), 'meta open to anon';
  assert has_function_privilege('anon', 'public.tree_result_card_image(text)', 'execute'), 'image open to anon';
  assert has_function_privilege('anon', 'public.tree_result_card_put(uuid, uuid, text, jsonb, text)', 'execute'), 'put open to anon';
end $$;

-- saves wait their turn before counting, so two at once can't both slip under a limit
do $$ begin
  assert (select prosrc from pg_proc where proname = 'tree_result_card_put') ~ 'pg_advisory_xact_lock[^;]*;\s*\n(\s*--[^\n]*\n)*?\s*select count', 'the lock comes before the counts';
end $$;
