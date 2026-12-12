-- Tests for supabase/migrations/20261208000000_match_cleanup.sql on a throwaway database.
-- Every check raises (and so fails the run) when it doesn't hold.
do $$
declare
  a jsonb := tree_profile_create('ALEX');
  aid uuid := (a->>'id')::uuid; atok uuid := (a->>'token')::uuid;
  old1 jsonb := tree_create_match('ALEX'); c_old text := old1->'match'->>'code';
  edge jsonb := tree_create_match('ALEX'); c_edge text := edge->'match'->>'code';
  live jsonb := tree_create_match('ALEX'); c_live text := live->'match'->>'code';
  n int;
begin
  perform tree_profile_seat_put(aid, atok, c_old, (old1->>'token')::uuid);
  perform tree_profile_seat_put(aid, atok, c_live, (live->>'token')::uuid);
  update tree_matches set updated_at = now() - interval '31 days' where code = c_old;
  update tree_matches set updated_at = now() - interval '29 days' where code = c_edge;

  n := tree_cleanup_matches();
  assert n = 1, format('one match removed, got %s', n);
  assert not exists (select 1 from tree_matches where code = c_old), 'the 31-day-old match is gone';
  assert not exists (select 1 from tree_match_secrets where code = c_old), 'its hidden trees are gone';
  assert not exists (select 1 from tree_profile_seats where code = c_old), 'its saved seat is gone';
  assert exists (select 1 from tree_matches where code = c_edge), 'a 29-day-old match stays';
  assert exists (select 1 from tree_matches where code = c_live), 'a live match stays';
  assert exists (select 1 from tree_profile_seats where code = c_live), 'the live seat stays';
  assert exists (select 1 from tree_profiles where id = aid), 'the player is never removed';
  assert tree_cleanup_matches() = 0, 'a second run removes nothing';
end $$;

-- Players can't run the cleanup; the service role can.
do $$
begin
  assert not has_function_privilege('anon', 'public.tree_cleanup_matches()', 'execute'), 'anon cannot run it';
  assert not has_function_privilege('authenticated', 'public.tree_cleanup_matches()', 'execute'), 'signed-in players cannot run it';
  assert has_function_privilege('service_role', 'public.tree_cleanup_matches()', 'execute'), 'the service role can run it';
end $$;
