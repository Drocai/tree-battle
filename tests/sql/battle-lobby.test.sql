-- Tests for supabase/migrations/20261213000000_battle_lobby.sql on a throwaway database
-- (after keep-players, notes and holiday modes). Every check raises, and so fails the run, when it doesn't hold.
-- Invite columns from the live database that the trimmed base copy leaves out.
alter table tree_match_secrets add column if not exists invite_style text, add column if not exists invite_note text,
  add column if not exists a_opening text;

create or replace function pg_temp.expect_error(q text, pat text) returns void language plpgsql as $$
begin
  execute q;
  raise exception 'expected an error like "%" from: %', pat, q;
exception when others then
  if sqlerrm like 'expected an error%' or sqlerrm !~ pat then raise; end if;
end $$;

-- A match made and readied by seat A, kept with that player, like the game does before sending it.
create or replace function pg_temp.dare(pid uuid, ptok uuid, nm text) returns jsonb language plpgsql as $$
declare m jsonb := tree_create_match(nm);
begin
  perform tree_profile_seat_put(pid, ptok, m->'match'->>'code', (m->>'token')::uuid);
  update tree_matches set a_ready = true where code = m->'match'->>'code';
  return m;
end $$;

do $$
declare
  gi jsonb := tree_profile_create('GIGI'); re jsonb := tree_profile_create('REGINA');
  de jsonb := tree_profile_create('DERRICK'); anon jsonb := tree_profile_create(null);
  gid uuid := (gi->>'id')::uuid; gtok uuid := (gi->>'token')::uuid;
  rid uuid := (re->>'id')::uuid; rtok uuid := (re->>'token')::uuid;
  did uuid := (de->>'id')::uuid; dtok uuid := (de->>'token')::uuid;
  nid uuid := (anon->>'id')::uuid; ntok uuid := (anon->>'token')::uuid;
  f jsonb; m jsonb; c text; shared text; r jsonb; x jsonb; old jsonb; oc text; j jsonb; tag text; i int;
begin
  -- Nobody is in the lobby yet: a brand-new player sees nobody to find.
  f := tree_lobby_find(rid, rtok, null);
  assert f->>'open' = 'false' and jsonb_array_length(f->'players') = 0 and jsonb_array_length(f->'known') = 0, format('empty lobby: %s', f);

  -- A player with no name can't be listed; a named one can switch it on and off, and on again is a no-op.
  perform pg_temp.expect_error(format('select tree_lobby_set(%L, %L, true)', nid, ntok), 'Pick a name first');
  assert tree_lobby_set(gid, gtok, true)->>'open' = 'true';
  tag := (select l.tag from tree_lobby l where l.profile_id = gid);
  assert tree_lobby_set(gid, gtok, true)->>'open' = 'true' and (select l.tag from tree_lobby l where l.profile_id = gid) = tag, 'switching on twice keeps the same tag';
  perform pg_temp.expect_error(format('select tree_lobby_set(%L, %L, true)', gid, rtok), 'Player not found');

  -- Regina (new) finds GIGI by the start of her name, any case. The list shows a tag, never GIGI's id.
  f := tree_lobby_find(rid, rtok, 'gi');
  assert jsonb_array_length(f->'players') = 1 and f->'players'->0->>'name' = 'GIGI', format('found GIGI: %s', f);
  assert f->'players'->0->>'tag' = tag and f::text !~ gid::text, 'a tag, not the player id';
  assert jsonb_array_length(tree_lobby_find(rid, rtok, 'DER')->'players') = 0, 'DERRICK is not in the lobby';
  assert jsonb_array_length(tree_lobby_find(rid, rtok, '%')->'players') = 1, 'a % in the search is dropped, not a wildcard trick';
  assert jsonb_array_length(tree_lobby_find(gid, gtok, null)->'players') = 0, 'GIGI does not see herself';

  -- Regina challenges GIGI: her own ready match, sent straight to GIGI.
  m := pg_temp.dare(rid, rtok, 'REGINA'); c := m->'match'->>'code';
  perform pg_temp.expect_error(format('select tree_challenge(%L, %L, %L, %L, %L)', rid, rtok, c, gen_random_uuid(), tag), 'not in this match');
  perform pg_temp.expect_error(format('select tree_challenge(%L, %L, %L, %L, %L)', rid, rtok, c, m->>'token', 'NOSUCHTAG'), 'isn''t taking battles');
  r := tree_challenge(rid, rtok, c, (m->>'token')::uuid, tag);
  assert r->>'to' = 'GIGI', format('sent to GIGI: %s', r);
  perform pg_temp.expect_error(format('select tree_challenge(%L, %L, %L, %L, %L)', rid, rtok, c, m->>'token', tag), 'already sent');
  -- A second battle to GIGI while the first waits is refused (and says where the first one is).
  old := pg_temp.dare(rid, rtok, 'REGINA');
  perform pg_temp.expect_error(format('select tree_challenge(%L, %L, %L, %L, %L)', rid, rtok, old->'match'->>'code', old->>'token', tag), 'already sent GIGI a battle');
  assert (tree_lobby_find(rid, rtok, null)->'players'->0->>'waiting')::boolean, 'the list says the battle to GIGI is waiting';

  -- GIGI sees it waiting for her, with Regina's name; Regina sees it in her sent list.
  x := tree_challenges_mine(gid, gtok);
  assert jsonb_array_length(x->'in') = 1 and x->'in'->0->>'from' = 'REGINA' and x->'in'->0->>'code' = c, format('GIGI''s battles: %s', x);
  x := tree_challenges_mine(rid, rtok);
  assert jsonb_array_length(x->'in') = 0 and x->'out'->0->>'to' = 'GIGI' and x->'out'->0->'answer' = 'null'::jsonb, format('Regina''s battles: %s', x);
  assert tree_note_badge(gid) = 1, 'the app icon counts the battle waiting for GIGI';
  assert not exists (select 1 from tree_note_queue q where q.profile_id = gid), 'no push notification for a player with no phone signed up';

  -- Only GIGI can answer it.
  perform pg_temp.expect_error(format('select tree_challenge_answer(%L, %L, %L, true)', did, dtok, c), 'gone');
  r := tree_challenge_answer(gid, gtok, lower(c), true);
  assert r->>'code' = c and (r->>'yes')::boolean and r->>'from' = 'REGINA', format('GIGI took it: %s', r);
  -- Tapping BATTLE doesn't lose it: until she has joined, it stays in her list (she may close the invite first).
  assert jsonb_array_length(tree_challenges_mine(gid, gtok)->'in') = 1, 'taken but not joined: still in her list';
  assert (tree_challenge_answer(gid, gtok, c, true)->>'yes')::boolean, 'tapping BATTLE again is fine';
  -- BATTLE, closed the invite, then Not now: it really leaves her list. BATTLE again brings it back.
  perform tree_challenge_answer(gid, gtok, c, false);
  assert jsonb_array_length(tree_challenges_mine(gid, gtok)->'in') = 0 and tree_note_badge(gid) = 0, 'Not now after BATTLE counts';
  perform tree_challenge_answer(gid, gtok, c, true);
  assert jsonb_array_length(tree_challenges_mine(gid, gtok)->'in') = 1, 'and BATTLE again counts too';
  -- She joins it like an invite link. Then it leaves her list and nobody can take it.
  j := tree_join_match(c, 'GIGI'); shared := c;
  perform tree_profile_seat_put(gid, gtok, c, (j->>'token')::uuid);
  perform pg_temp.expect_error(format('select tree_challenge_answer(%L, %L, %L, true)', gid, gtok, c), 'already started');
  assert jsonb_array_length(tree_challenges_mine(gid, gtok)->'in') = 0, 'a joined battle leaves her list';
  assert (tree_challenges_mine(rid, rtok)->'out'->0->>'joined')::boolean, 'Regina sees GIGI is in';
  assert tree_note_badge(gid) = 0, 'nothing waiting on GIGI now (the battle has not started)';

  -- Now they have battled: GIGI leaves the lobby, and Regina can still find her under players she knows.
  perform tree_lobby_set(gid, gtok, false);
  f := tree_lobby_find(rid, rtok, null);
  assert jsonb_array_length(f->'players') = 0 and jsonb_array_length(f->'known') = 1, format('known, not in the lobby: %s', f);
  assert f->'known'->0->>'name' = 'GIGI' and f->'known'->0->>'via' = c, 'found through the battle they played';
  f := tree_lobby_find(gid, gtok, 're');
  assert f->'known'->0->>'name' = 'REGINA', format('GIGI finds Regina the same way: %s', f);
  -- A battle through a shared match reaches GIGI; through a match Regina wasn't in, it doesn't.
  old := pg_temp.dare(rid, rtok, 'REGINA'); oc := old->'match'->>'code';
  m := pg_temp.dare(did, dtok, 'DERRICK');
  perform pg_temp.expect_error(format('select tree_challenge(%L, %L, %L, %L, null, %L)', did, dtok, m->'match'->>'code', m->>'token', c), 'isn''t taking battles');
  r := tree_challenge(rid, rtok, oc, (old->>'token')::uuid, null, c);
  assert r->>'to' = 'GIGI', format('rematch by name: %s', r);
  -- GIGI says not now: it leaves her list, Regina sees the answer, and GIGI can still change her mind.
  r := tree_challenge_answer(gid, gtok, oc, false);
  assert not (r->>'yes')::boolean;
  assert jsonb_array_length(tree_challenges_mine(gid, gtok)->'in') = 0;
  assert (select x2->>'answer' from jsonb_array_elements(tree_challenges_mine(rid, rtok)->'out') x2 where x2->>'code' = oc) = 'no';
  assert (tree_challenge_answer(gid, gtok, oc, true)->>'yes')::boolean, 'changed her mind';

  -- Push notifications: GIGI signs up a phone, Derrick (in the lobby now) gets a battle from her.
  perform tree_note_save(gid, gtok, 'https://web.push.apple.com/gigi', repeat('B', 87), repeat('A', 22), 'America/New_York', 300, null);
  perform tree_note_save(did, dtok, 'https://fcm.googleapis.com/fcm/send/derrick', repeat('B', 87), repeat('A', 22), 'America/New_York', 300, null);
  perform tree_lobby_set(did, dtok, true);
  m := pg_temp.dare(gid, gtok, 'GIGI'); c := m->'match'->>'code';
  r := tree_challenge(gid, gtok, c, (m->>'token')::uuid, (select l.tag from tree_lobby l where l.profile_id = did));
  assert exists (select 1 from tree_note_queue q where q.profile_id = did and q.mkey = 'm:' || c and q.kind = 'challenge' and q.who = 'GIGI'),
    'Derrick gets a notification that GIGI sent a battle';
  assert tree_note_still_due(did, 'm:' || c, 'challenge'), 'due while it waits';
  perform tree_challenge_answer(did, dtok, c, false);
  assert not exists (select 1 from tree_note_queue q where q.profile_id = did and q.mkey = 'm:' || c), 'answering clears the notification';
  assert not tree_note_still_due(did, 'm:' || c, 'challenge'), 'not due once answered';
  assert tree_note_group('challenge') = 'dare', 'battle invites follow the dare setting';
  -- A phone that turned dare notifications off gets none.
  perform tree_note_save(did, dtok, 'https://fcm.googleapis.com/fcm/send/derrick', repeat('B', 87), repeat('A', 22), 'America/New_York', 300, '{"dare": false}'::jsonb);
  m := pg_temp.dare(gid, gtok, 'GIGI'); c := m->'match'->>'code';
  perform tree_challenge(gid, gtok, c, (m->>'token')::uuid, (select l.tag from tree_lobby l where l.profile_id = did));
  assert not exists (select 1 from tree_note_queue q where q.profile_id = did and q.mkey = 'm:' || c), 'dare notifications off: no notification';
  assert jsonb_array_length(tree_challenges_mine(did, dtok)->'in') = 1, 'it still waits in the game';

  -- Level and wins come from the saved player (data.prefs), as the game saves it.
  update tree_profiles set data = '{"v":1,"prefs":{"xp":2895,"wins":8}}' where id = did;
  f := tree_lobby_find(gid, gtok, 'DER');
  assert (f->'players'->0->>'xp')::int = 2895 and (f->'players'->0->>'wins')::int = 8, format('stats from prefs: %s', f);
  -- An old profile of Regina's folded into her current one holds her seat too: it is not her opponent.
  x := tree_profile_create('REGINA');
  perform tree_profile_seat_put((x->>'id')::uuid, (x->>'token')::uuid, shared,
    (select s2.token from tree_profile_seats s2 where s2.profile_id = rid and s2.code = shared));
  f := tree_lobby_find(rid, rtok, null);
  assert not exists (select 1 from jsonb_array_elements(f->'known') k2 where k2->>'name' = 'REGINA'), format('no alias as opponent: %s', f);
  f := tree_lobby_find(gid, gtok, 'REG');
  assert (select count(*) from jsonb_array_elements(f->'known') k2 where k2->>'name' = 'REGINA') = 1, format('GIGI sees Regina once, not her old profile too: %s', f);
  -- From GIGI's side the seat has two profiles: the one Regina uses now gets the battle.
  update tree_profiles set updated_at = now() - interval '1 day' where id = (x->>'id')::uuid;
  update tree_profiles set updated_at = now() where id = rid;
  m := pg_temp.dare(gid, gtok, 'GIGI');
  perform tree_challenge(gid, gtok, m->'match'->>'code', (m->>'token')::uuid, null, shared);
  assert (select to_id from tree_challenges where code = m->'match'->>'code') = rid, 'GIGI''s battle reaches the Regina in use';
  m := pg_temp.dare(rid, rtok, 'REGINA');
  update tree_challenges set answer = 'no' where from_id = rid and to_id = gid;
  r := tree_challenge(rid, rtok, m->'match'->>'code', (m->>'token')::uuid, null, shared);
  assert r->>'to' = 'GIGI', format('a battle through the shared match goes to GIGI, not the alias: %s', r);

  -- No battling yourself, no sending a battle that already started.
  perform tree_lobby_set(rid, rtok, true);
  m := pg_temp.dare(rid, rtok, 'REGINA');
  perform pg_temp.expect_error(format('select tree_challenge(%L, %L, %L, %L, %L)', rid, rtok, m->'match'->>'code', m->>'token',
    (select l.tag from tree_lobby l where l.profile_id = rid)), 'That''s you');
  perform tree_join_match(m->'match'->>'code', 'SOMEONE');
  perform pg_temp.expect_error(format('select tree_challenge(%L, %L, %L, %L, %L)', rid, rtok, m->'match'->>'code', m->>'token',
    (select l.tag from tree_lobby l where l.profile_id = did)), 'already started');

  -- Limits: 10 waiting battles for one player, 20 sent a day by one player.
  for i in 1 .. 9 loop
    x := tree_profile_create('FAN' || i);
    perform tree_lobby_set((x->>'id')::uuid, (x->>'token')::uuid, false);
    m := pg_temp.dare((x->>'id')::uuid, (x->>'token')::uuid, 'FAN' || i);
    perform tree_challenge((x->>'id')::uuid, (x->>'token')::uuid, m->'match'->>'code', (m->>'token')::uuid,
                           (select l.tag from tree_lobby l where l.profile_id = did));
  end loop;
  assert jsonb_array_length(tree_challenges_mine(did, dtok)->'in') = 10;
  x := tree_profile_create('FAN10'); m := pg_temp.dare((x->>'id')::uuid, (x->>'token')::uuid, 'FAN10');
  perform pg_temp.expect_error(format('select tree_challenge(%L, %L, %L, %L, %L)', x->>'id', x->>'token', m->'match'->>'code', m->>'token',
    (select l.tag from tree_lobby l where l.profile_id = did)), 'a lot of battles waiting');
  for i in 1 .. 25 loop
    insert into tree_challenges (code, from_id, to_id, created_at)
    select (pg_temp.dare(gid, gtok, 'GIGI'))->'match'->>'code', gid, rid, now() - interval '1 minute';
    update tree_challenges set answer = 'no' where from_id = gid and to_id = rid;
    exit when (select count(*) from tree_challenges where from_id = gid and created_at > now() - interval '1 day') >= 20;
  end loop;
  m := pg_temp.dare(gid, gtok, 'GIGI');
  perform pg_temp.expect_error(format('select tree_challenge(%L, %L, %L, %L, %L)', gid, gtok, m->'match'->>'code', m->>'token',
    (select l.tag from tree_lobby l where l.profile_id = rid)), 'lot of battles today');

  -- The invite says how the sender battles, so the friend's card can show it beside their own pick.
  m := pg_temp.dare(gid, gtok, 'GIGI');
  update tree_matches set a_theme = 'hanukkah' where code = m->'match'->>'code';
  x := tree_peek_invite(m->'match'->>'code');
  assert x->>'theme' = 'hanukkah' and x->>'from' = 'GIGI' and (x->>'open')::boolean, format('peek carries the theme: %s', x);

  -- Closed to the browser: tables can't be read, only the functions run.
  assert not has_table_privilege('anon', 'tree_lobby', 'select') and not has_table_privilege('anon', 'tree_challenges', 'select'),
    'tables closed to the browser';
  assert has_function_privilege('anon', 'tree_lobby_find(uuid, uuid, text)', 'execute'), 'the game can call the functions';
  raise notice 'battle lobby: all checks passed';
end $$;
