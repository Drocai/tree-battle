-- Tests for supabase/migrations/20261212000000_holiday_modes.sql on a throwaway database:
-- psql -v ON_ERROR_STOP=1 -f tests/sql/base.sql -f tests/sql/fair-kit.base.sql
--      -f supabase/migrations/20261212000000_holiday_modes.sql -f tests/sql/holiday-modes.test.sql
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
  m jsonb := tree_create_match('ALEX'); c text := m->'match'->>'code'; ta uuid := (m->>'token')::uuid;
  j jsonb; tb uuid; r jsonb; rev0 int;
begin
  -- A new match has no theme yet: both read as a tree in the game.
  assert m->'match' ? 'a_theme' and m->'match'->'a_theme' = 'null'::jsonb and m->'match'->'b_theme' = 'null'::jsonb,
    format('new matches carry empty themes: %s', m);
  j := tree_join_match(c, 'BEA'); tb := (j->>'token')::uuid;

  -- Each seat sets its own theme, and only its own.
  rev0 := (select rev from tree_matches where code = c);
  r := tree_set_theme(lower(c), ta, 'hanukkah');
  assert r->>'a_theme' = 'hanukkah' and r->'b_theme' = 'null'::jsonb, format('A picked Hanukkah: %s', r);
  assert (r->>'rev')::int = rev0 + 1, 'a change bumps rev so the friend hears about it';
  r := tree_set_theme(c, tb, ' Kwanzaa ');
  assert r->>'a_theme' = 'hanukkah' and r->>'b_theme' = 'kwanzaa', format('B picked Kwanzaa without touching A: %s', r);
  r := tree_set_theme(c, tb, 'tree');
  assert r->>'b_theme' = 'tree', 'back to a tree';

  -- Setting the same theme again changes nothing (no new rev).
  rev0 := (select rev from tree_matches where code = c);
  r := tree_set_theme(c, ta, 'hanukkah');
  assert (r->>'rev')::int = rev0, 'the same theme again is not a change';

  -- Nothing else about the match moves.
  assert (select a_ready = false and b_ready = false and turn = 'A' and over is null from tree_matches where code = c), 'rules untouched';

  -- Bad input and strangers are turned away.
  perform pg_temp.expect_error(format('select tree_set_theme(%L, %L, %L)', c, ta, 'diwali'), 'Pick a tree, Hanukkah or Kwanzaa');
  perform pg_temp.expect_error(format('select tree_set_theme(%L, %L, null)', c, ta), 'Pick a tree, Hanukkah or Kwanzaa');
  perform pg_temp.expect_error(format('select tree_set_theme(%L, %L, %L)', c, gen_random_uuid(), 'tree'), 'not in this match');
  perform pg_temp.expect_error(format('select tree_set_theme(%L, %L, %L)', 'ZZZZ-ZZZZ', ta, 'tree'), 'No match');

  -- The column only holds the three themes, even written directly.
  perform pg_temp.expect_error(format('update tree_matches set a_theme = %L where code = %L', 'menorah', c), 'tree_matches_theme_check');

  -- Once both seats are ready the battle keeps its look: a late save changes nothing (no new rev).
  update tree_matches set a_ready = true, b_ready = true where code = c;
  rev0 := (select rev from tree_matches where code = c);
  r := tree_set_theme(c, ta, 'kwanzaa');
  assert r->>'a_theme' = 'hanukkah' and (r->>'rev')::int = rev0, format('a battle under way keeps its theme: %s', r);
  update tree_matches set a_ready = false, b_ready = false where code = c;

  -- A finished match keeps its themes.
  update tree_matches set over = '{"winner":"A"}' where code = c;
  perform pg_temp.expect_error(format('select tree_set_theme(%L, %L, %L)', c, ta, 'kwanzaa'), 'This match is over');
end $$;

-- The browser may call it; nobody else gets anything new.
do $$
begin
  assert has_function_privilege('anon', 'public.tree_set_theme(text, uuid, text)', 'execute'), 'the game can call tree_set_theme';
  assert (select count(*) from pg_constraint where conrelid = 'public.tree_matches'::regclass and conname = 'tree_matches_theme_check') = 1,
    'running the migration twice adds the check once';
end $$;
