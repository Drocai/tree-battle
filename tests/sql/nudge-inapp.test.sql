-- Tests for supabase/migrations/20261210000000_nudge_inapp.sql on a throwaway database (after keep-players and notes).
alter table tree_match_secrets add column if not exists a_nudged_at timestamptz, add column if not exists b_nudged_at timestamptz;

do $$
declare
  a jsonb := tree_profile_create('ALEX'); b jsonb := tree_profile_create('BEA');
  aid uuid := (a->>'id')::uuid; atok uuid := (a->>'token')::uuid;
  bid uuid := (b->>'id')::uuid; btok uuid := (b->>'token')::uuid;
  m jsonb := tree_create_match('ALEX'); c text := m->'match'->>'code'; j jsonb; r jsonb; x jsonb;
begin
  perform tree_profile_seat_put(aid, atok, c, (m->>'token')::uuid);
  j := tree_join_match(c, 'BEA');
  perform tree_profile_seat_put(bid, btok, c, (j->>'token')::uuid);
  update tree_matches set a_ready = true, b_ready = true, turn = 'B' where code = c;

  -- Bea has no phone signed up: Alex's nudge counts, but no notification is on its way.
  r := tree_nudge(c, (m->>'token')::uuid);
  assert (r->>'a_nudges')::int = 1, format('the nudge counts: %s', r);
  assert r ? 'code' and r ? 'turn', 'it still answers with the match';
  assert not (r->>'pinged')::boolean, 'no notification for a friend with no phone signed up';

  -- My Battles sees the nudge in Bea's list.
  x := tree_profile_extras(bid, btok);
  assert (x->'seats'->0->>'a_nudges')::int = 1 and (x->'seats'->0->>'b_nudges')::int = 0, format('the list carries nudges: %s', x);

  -- One a minute still holds.
  begin
    perform tree_nudge(c, (m->>'token')::uuid);
    raise exception 'a second nudge within a minute went through';
  exception when others then
    if sqlerrm !~ 'Give them a minute' then raise; end if;
  end;

  -- Bea signs up a phone (nudges on): the next nudge says a notification is on its way.
  perform tree_note_save(bid, btok, 'https://web.push.apple.com/bea2', repeat('B', 87), repeat('A', 22), 'America/New_York', 300, null);
  update tree_match_secrets set a_nudged_at = now() - interval '2 minutes' where code = c;
  r := tree_nudge(c, (m->>'token')::uuid);
  assert (r->>'pinged')::boolean, 'Bea gets a notification';
  assert (r->>'a_nudges')::int = 2;

  -- Bea switches nudges off: no notification promised.
  update tree_note_subs set kinds = '{"turn":true,"dare":true,"nudge":false,"advent":true}' where profile_id = bid;
  update tree_match_secrets set a_nudged_at = now() - interval '2 minutes' where code = c;
  r := tree_nudge(c, (m->>'token')::uuid);
  assert not (r->>'pinged')::boolean, 'no notification when Bea switched nudges off';
end $$;
