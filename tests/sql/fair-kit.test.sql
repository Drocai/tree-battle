-- Tests for supabase/migrations/20261207000000_fair_kit_score_cards.sql on a throwaway database.
-- Runs after result-cards.test.sql in the same session, so its pg_temp helpers (cpu, trees, throws) exist.
do $$
declare
  a jsonb := tree_profile_create('ALEX'); aid uuid := (a->>'id')::uuid; atok uuid := (a->>'token')::uuid;
  mt jsonb; j jsonb; mcode text; r jsonb; d jsonb; m jsonb;
begin
  -- a new challenge: both players start with one Snowball Blaster
  mt := tree_create_match('ALEX'); mcode := mt->'match'->>'code';
  assert (mt->'match'->>'a_blaster')::int = 1, format('challenger starts with a Blaster: %s', mt->'match'->>'a_blaster');
  j := tree_join_match(mcode, 'BEA');
  assert (j->'match'->>'a_blaster')::int = 1 and (j->'match'->>'b_blaster')::int = 1,
    format('same kit for both after joining: %s %s', j->'match'->>'a_blaster', j->'match'->>'b_blaster');
  perform pg_temp.expect_error(format('select tree_join_match(%L, %L)', mcode, 'CAL'), 'already has two players');

  -- a challenge made before the change (both at 0) still ends up even
  insert into tree_matches (code, a_name, a_blaster, b_blaster) values ('OLDK-0001', 'DAD', 0, 0);
  insert into tree_match_secrets (code, a_token) values ('OLDK-0001', gen_random_uuid());
  j := tree_join_match('oldk-0001', 'KID');
  assert (j->'match'->>'a_blaster')::int = 1 and (j->'match'->>'b_blaster')::int = 1, 'older challenge evened up';

  -- a score card keeps no tree and no throw, only the counts
  r := tree_result_card_new(aid, atok, 'result', null, null, pg_temp.cpu());
  d := r->'draw';
  assert d->>'kind' = 'result' and d->>'winner' = 'A', format('score card kept: %s', d);
  assert (d->>'a_hits')::int = 14 and (d->>'b_hits')::int = 9, format('hits counted: %s', d);
  assert (d->>'a_throws')::int > 0 and (d->>'b_throws')::int > 0, 'throw counts kept';
  assert not (d ? 'a_pieces') and not (d ? 'b_pieces') and not (d ? 'a_shots') and not (d ? 'b_shots'), format('no tree or throw kept: %s', d);
  assert not exists (select 1 from tree_result_cards where id = r->>'id' and (draw ? 'a_pieces' or draw ? 'b_pieces')), 'stored row has no trees either';
  m := tree_result_card_meta(r->>'id');
  assert m->>'kind' = 'result' and m->'info' = '{"w":"ALEX B","l":"FRASTY","wh":14,"lh":9}'::jsonb, format('score info: %s', m->'info');
  -- the other kinds still work, and made-up kinds don't
  assert tree_result_card_new(aid, atok, 'battle', null, null, pg_temp.cpu())->'draw' ? 'a_pieces', 'battle cards still draw trees';
  perform pg_temp.expect_error(format('select tree_result_card_new(%L, %L, %L, null, null, %L)', aid, atok, 'raid', pg_temp.cpu()), 'Unknown card');
  raise notice 'fair kit and score cards: all checks passed';
end $$;
