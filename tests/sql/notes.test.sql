-- Tests for supabase/migrations/20261209000000_notes.sql on a throwaway database.
-- Every check raises (and so fails the run) when it doesn't hold.
-- Live match columns the trigger reads that the trimmed base copy leaves out.
alter table tree_matches add column if not exists a_nudges int not null default 0, add column if not exists b_nudges int not null default 0,
  add column if not exists next_code text, add column if not exists next_by text, add column if not exists rev int not null default 0;
grant usage on schema public to service_role;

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
  m jsonb := tree_create_match('ALEX'); c text := m->'match'->>'code'; j jsonb;
  k87 text := repeat('B', 87); k22 text := repeat('A', 22);
  -- Tomorrow, 12:00 and 23:00 in New York (close to now, so the 3-day tidy-up never touches the test's notes).
  r jsonb; noon timestamptz := date_trunc('day', now() at time zone 'UTC') at time zone 'UTC' + interval '1 day 17 hours';
  night timestamptz := noon + interval '11 hours';
  x jsonb;
begin
  -- Sign-up: only real push services, valid keys, a real player.
  perform pg_temp.expect_error(format('select tree_note_save(%L, %L, %L, %L, %L)', aid, atok, 'https://evil.example.com/x', k87, k22), 'not supported');
  perform pg_temp.expect_error(format('select tree_note_save(%L, %L, %L, %L, %L)', aid, atok, 'https://fcm.googleapis.com.evil.com/x', k87, k22), 'not supported');
  perform pg_temp.expect_error(format('select tree_note_save(%L, %L, %L, %L, %L)', aid, gen_random_uuid(), 'https://fcm.googleapis.com/fcm/send/a', k87, k22), 'Player not found');
  r := tree_note_save(aid, atok, 'https://fcm.googleapis.com/fcm/send/alex', k87, k22, 'America/New_York', -300, null);
  assert (r->>'on')::boolean and (r->'kinds'->>'turn')::boolean, 'Alex is signed up with every kind on';
  perform tree_note_save(bid, btok, 'https://web.push.apple.com/bea', k87, k22, 'America/New_York', 300, '{"nudge":false}');
  assert not (select (kinds->>'nudge')::boolean from tree_note_subs where profile_id = bid), 'Bea switched nudges off';
  update tree_note_subs set seen_at = now() - interval '1 hour';
  update tree_profiles set data = '{"advent":{"opened":25}}' where id in (aid, bid);   -- every door open: only match notes here

  -- Seats are kept with the players.
  perform tree_profile_seat_put(aid, atok, c, (m->>'token')::uuid);
  j := tree_join_match(c, 'BEA');
  perform tree_profile_seat_put(bid, btok, c, (j->>'token')::uuid);
  -- Bea joined: Alex hears the dare was taken.
  assert (select kind from tree_note_queue where profile_id = aid) = 'dare', 'dare taken is queued for Alex';
  assert (select who from tree_note_queue where profile_id = aid) = 'BEA';
  assert not exists (select 1 from tree_note_queue where profile_id = bid), 'nothing for Bea, she just acted';

  -- Both ready, Alex's turn: the dare note for Alex becomes a turn note (one note per match).
  update tree_matches set a_ready = true, b_ready = true, turn = 'A' where code = c;
  assert (select count(*) from tree_note_queue where profile_id = aid) = 1, 'one note per match';
  assert (select kind from tree_note_queue where profile_id = aid) = 'turn', 'it is now a turn note';

  -- Quiet hours: at 23:00 nothing goes out, and the note stays queued.
  update tree_note_queue set due_at = now() - interval '1 minute';
  assert jsonb_array_length(tree_note_claim(300, night)) = 0, 'nothing at 23:00 on the phone';
  assert exists (select 1 from tree_note_queue where profile_id = aid), 'it waits for the morning';

  -- Noon: Alex gets one note, with the icon number (it's his turn in 1 match).
  x := tree_note_claim(300, noon);
  assert jsonb_array_length(x) = 1, format('one note at noon, got %s', x);
  assert x->0->'payload'->>'k' = 'turn' and x->0->'payload'->>'w' = 'BEA' and (x->0->'payload'->>'n')::int = 1, format('turn note for Alex: %s', x);
  assert x->0->>'endpoint' = 'https://fcm.googleapis.com/fcm/send/alex';
  assert x->0->'payload'->>'t' ~ '^m[0-9a-f]{12}$', 'the tag names the match without its code';
  assert position(c in (x->0->'payload')::text) = 0 and position(replace(c, '-', '') in (x->0->'payload')::text) = 0, 'the match code never goes to the phone';
  assert not exists (select 1 from tree_note_queue where profile_id = aid), 'sent notes leave the queue';

  -- Alex throws: turn passes to Bea; any note left for Alex on this match is dropped.
  update tree_matches set turn = 'B' where code = c;
  assert (select kind from tree_note_queue where profile_id = bid) = 'turn', 'Bea gets her turn note';
  -- Bea opens the game before it is sent: it is never sent.
  perform tree_note_seen(bid, btok);
  update tree_note_queue set due_at = now() - interval '1 minute';
  assert jsonb_array_length(tree_note_claim(300, noon + interval '10 minutes')) = 0, 'seen notes are not sent';

  -- Nudges follow the switch: Alex nudges Bea (switched off), Bea nudges Alex (on).
  update tree_matches set a_nudges = a_nudges + 1 where code = c;
  update tree_note_queue set due_at = now() - interval '1 minute';
  assert jsonb_array_length(tree_note_claim(300, noon + interval '20 minutes')) = 0, 'Bea switched nudges off';
  delete from tree_note_queue;
  update tree_matches set b_nudges = b_nudges + 1 where code = c;
  assert (select kind from tree_note_queue where profile_id = aid) = 'nudge', 'Alex is nudged';

  -- Never two within 2 minutes: Alex was sent a note at noon; at 12:01 he waits.
  update tree_note_queue set due_at = now() - interval '1 minute';
  update tree_note_subs set last_push_at = noon + interval '30 minutes' where profile_id = aid;
  assert jsonb_array_length(tree_note_claim(300, noon + interval '31 minutes')) = 0, 'no second note within 2 minutes';
  assert jsonb_array_length(tree_note_claim(300, noon + interval '33 minutes')) = 1, 'it goes after 2 minutes';

  -- Battle over: Bea made the winning throw; Alex hears he lost.
  update tree_matches set turn = 'B' where code = c;
  delete from tree_note_queue;
  update tree_matches set over = '{"winner":"B"}' where code = c;
  assert (select kind from tree_note_queue where profile_id = aid) = 'over', 'Alex hears the battle is over';
  assert (select won from tree_note_queue where profile_id = aid) = false, 'and that he lost';
  assert not exists (select 1 from tree_note_queue where profile_id = bid), 'Bea made the last move: nothing for her';

  -- Rematch offered by Bea: Alex.
  delete from tree_note_queue;
  update tree_matches set next_code = 'ZZZZ-0001', next_by = 'B' where code = c;
  assert (select kind from tree_note_queue where profile_id = aid) = 'rematch', 'Alex hears about the rematch';

  -- Daily cap: 6 a day per phone.
  update tree_note_subs set day = (noon at time zone 'America/New_York')::date, day_count = 6, last_push_at = null where profile_id = aid;
  update tree_note_queue set due_at = now() - interval '1 minute';
  assert jsonb_array_length(tree_note_claim(300, noon + interval '2 hours')) = 0, 'at most 6 a day';
  -- Next morning the count starts over.
  assert jsonb_array_length(tree_note_claim(300, noon + interval '22 hours')) = 1, 'the next day it goes';
end $$;

-- Several matches waiting become one note.
do $$
declare
  a jsonb := tree_profile_create('CAL'); aid uuid := (a->>'id')::uuid; atok uuid := (a->>'token')::uuid;
  m1 jsonb := tree_create_match('CAL'); m2 jsonb := tree_create_match('CAL'); x jsonb;
begin
  perform tree_note_save(aid, atok, 'https://updates.push.services.mozilla.com/wpush/v2/cal', repeat('C', 87), repeat('D', 22), null, -300, null);
  update tree_note_subs set seen_at = now() - interval '1 hour' where profile_id = aid;
  update tree_profiles set data = '{"advent":{"opened":25}}' where id = aid;
  perform tree_profile_seat_put(aid, atok, m1->'match'->>'code', (m1->>'token')::uuid);
  perform tree_profile_seat_put(aid, atok, m2->'match'->>'code', (m2->>'token')::uuid);
  perform tree_join_match(m1->'match'->>'code', 'DEE');
  perform tree_join_match(m2->'match'->>'code', 'EVE');
  update tree_note_queue set due_at = now() - interval '1 minute';
  x := tree_note_claim(300, date_trunc('day', now() at time zone 'UTC') at time zone 'UTC' + interval '1 day 17 hours');
  assert jsonb_array_length(x) = 1 and x->0->'payload'->>'k' = 'many' and (x->0->'payload'->>'c')::int = 2, format('two dares, one note: %s', x);
end $$;

-- Advent: once a day from 10:00, Dec 1 to 24, only while today's door is shut.
do $$
declare a jsonb := tree_profile_create('FAY'); aid uuid := (a->>'id')::uuid; atok uuid := (a->>'token')::uuid; x jsonb;
begin
  perform tree_note_save(aid, atok, 'https://fcm.googleapis.com/fcm/send/fay', repeat('F', 87), repeat('G', 22), 'America/New_York', null, null);
  update tree_profiles set data = jsonb_build_object('advent', jsonb_build_object('opened', 9, 'keys', 0)) where id = aid;
  assert jsonb_array_length(tree_note_claim(300, '2026-12-10 15:30:00+00')) = 0, 'no key to open a door: no note';
  update tree_note_subs set advent_day = null, last_push_at = null where profile_id = aid;
  update tree_profiles set data = jsonb_build_object('advent', jsonb_build_object('opened', 9, 'keys', 1)) where id = aid;
  assert jsonb_array_length(tree_note_claim(300, '2026-12-10 14:30:00+00')) = 0, 'not before 10:00 (09:30 here)';
  x := tree_note_claim(300, '2026-12-10 15:30:00+00');
  assert jsonb_array_length(x) = 1 and x->0->'payload'->>'k' = 'advent' and (x->0->'payload'->>'d')::int = 10, format('door 10: %s', x);
  update tree_note_subs set last_push_at = null where profile_id = aid;
  assert jsonb_array_length(tree_note_claim(300, '2026-12-10 18:00:00+00')) = 0, 'once a day';
  update tree_profiles set data = jsonb_build_object('advent', jsonb_build_object('opened', 11, 'keys', 1)) where id = aid;
  assert jsonb_array_length(tree_note_claim(300, '2026-12-11 16:00:00+00')) = 0, 'door already opened: nothing';
  assert jsonb_array_length(tree_note_claim(300, '2026-12-26 16:00:00+00')) = 0, 'not after Christmas Eve';
  -- Switching Advent off.
  perform tree_note_save(aid, atok, 'https://fcm.googleapis.com/fcm/send/fay', repeat('F', 87), repeat('G', 22), 'America/New_York', null, '{"advent":false}');
  update tree_profiles set data = '{}'::jsonb where id = aid;
  assert jsonb_array_length(tree_note_claim(300, '2026-12-12 16:00:00+00')) = 0, 'Advent switched off';
end $$;

-- A broken note can never break a game: the match update still goes through.
do $$
declare m jsonb := tree_create_match('GUS'); c text := m->'match'->>'code';
begin
  alter table tree_note_queue rename to tree_note_queue_away;
  update tree_matches set b_name = 'HAL' where code = c;
  assert (select b_name from tree_matches where code = c) = 'HAL', 'the game carried on';
  alter table tree_note_queue_away rename to tree_note_queue;
end $$;

-- Players can only reach their own sign-up; only the sender can claim.
do $$
begin
  assert has_function_privilege('anon', 'public.tree_note_save(uuid, uuid, text, text, text, text, int, jsonb)', 'execute');
  assert has_function_privilege('anon', 'public.tree_note_seen(uuid, uuid, text, text, int)', 'execute');
  assert not has_function_privilege('anon', 'public.tree_note_claim(int, timestamptz)', 'execute'), 'players cannot claim notes';
  assert not has_function_privilege('anon', 'public.tree_note_put(text, text, text, text, int, boolean)', 'execute'), 'players cannot queue notes';
  assert has_function_privilege('service_role', 'public.tree_note_claim(int, timestamptz)', 'execute');
  assert (select count(*) from pg_policies where tablename in ('tree_note_subs', 'tree_note_queue')) = 0, 'no table is open to players';
  -- Even with Supabase's default grants to the browser roles, the sender's functions and the tables stay closed.
  assert not has_function_privilege('anon', 'public.tree_note_back(jsonb)', 'execute') and not has_function_privilege('authenticated', 'public.tree_note_claim(int, timestamptz)', 'execute');
  assert not has_function_privilege('anon', 'public.tree_note_gone(uuid[])', 'execute') and not has_function_privilege('anon', 'public.tree_note_still_due(uuid, text, text)', 'execute');
  assert not has_table_privilege('anon', 'public.tree_note_subs', 'select') and not has_table_privilege('authenticated', 'public.tree_note_queue', 'insert'), 'note tables closed to the browser roles';
end $$;

-- Deleting a sign-up; a gone phone is removed.
do $$
declare a jsonb := tree_profile_create('IVY'); aid uuid := (a->>'id')::uuid; atok uuid := (a->>'token')::uuid; sid uuid;
begin
  perform tree_note_save(aid, atok, 'https://fcm.googleapis.com/fcm/send/ivy', repeat('I', 87), repeat('J', 22), null, null, null);
  perform tree_note_delete(aid, atok, 'https://fcm.googleapis.com/fcm/send/ivy');
  assert not exists (select 1 from tree_note_subs where profile_id = aid), 'signed out';
  perform tree_note_save(aid, atok, 'https://fcm.googleapis.com/fcm/send/ivy2', repeat('I', 87), repeat('J', 22), null, null, null);
  select id into sid from tree_note_subs where profile_id = aid;
  perform tree_note_gone(array[sid]);
  assert not exists (select 1 from tree_note_subs where profile_id = aid), 'a gone phone is removed';
end $$;

-- A phone with no time zone name uses its offset: -300 is New York in winter (minutes east of UTC).
do $$
begin
  assert extract(hour from tree_note_local('2026-12-10 17:00:00+00', null, -300)) = 12, 'offset -300 is noon in New York';
  assert extract(hour from tree_note_local('2026-12-10 17:00:00+00', 'Europe/Berlin', -300)) = 18, 'a time zone name wins';
  assert extract(hour from tree_note_local('2026-12-10 17:00:00+00', null, null)) = 12, 'no clock at all: New York';
end $$;

-- A switched-off kind never replaces a note the player wants (Bea-style: turns on, nudges off).
do $$
declare
  a jsonb := tree_profile_create('JO'); b jsonb := tree_profile_create('KAI');
  aid uuid := (a->>'id')::uuid; atok uuid := (a->>'token')::uuid; bid uuid := (b->>'id')::uuid; btok uuid := (b->>'token')::uuid;
  m jsonb := tree_create_match('JO'); c text := m->'match'->>'code'; j jsonb;
begin
  perform tree_note_save(bid, btok, 'https://fcm.googleapis.com/fcm/send/kai', repeat('K', 87), repeat('L', 22), null, null, '{"nudge":false}');
  perform tree_profile_seat_put(aid, atok, c, (m->>'token')::uuid);
  j := tree_join_match(c, 'KAI'); perform tree_profile_seat_put(bid, btok, c, (j->>'token')::uuid);
  update tree_matches set a_ready = true, b_ready = true, turn = 'B' where code = c;
  assert (select kind from tree_note_queue where profile_id = bid) = 'turn';
  update tree_matches set a_nudges = a_nudges + 1 where code = c;
  assert (select kind from tree_note_queue where profile_id = bid) = 'turn', 'the wanted turn note survives the unwanted nudge';
end $$;

-- Phones that can't get a note never use up the batch: with a limit of 1, the one phone with a due note is reached.
do $$
declare
  i int; p jsonb; z jsonb := tree_profile_create('ZED'); zid uuid := (z->>'id')::uuid; ztok uuid := (z->>'token')::uuid;
  m jsonb := tree_create_match('ZED'); x jsonb; t timestamptz := '2027-01-15 17:00:00+00';   -- January: no Advent
begin
  delete from tree_note_subs; delete from tree_note_queue;
  for i in 1..5 loop
    p := tree_profile_create('IDLE' || i);
    perform tree_note_save((p->>'id')::uuid, (p->>'token')::uuid, 'https://fcm.googleapis.com/fcm/send/idle' || i, repeat('M', 87), repeat('N', 22), null, null, null);
  end loop;
  perform tree_note_save(zid, ztok, 'https://fcm.googleapis.com/fcm/send/zed', repeat('O', 87), repeat('P', 22), null, null, null);
  update tree_note_subs set seen_at = '2027-01-15 16:00:00+00', last_push_at = case when profile_id = zid then '2027-01-15 12:00:00+00'::timestamptz end;
  perform tree_profile_seat_put(zid, ztok, m->'match'->>'code', (m->>'token')::uuid);
  insert into tree_note_queue (profile_id, mkey, kind, who, due_at, created_at) values (zid, 'm:' || (m->'match'->>'code'), 'dare', 'YOU', t - interval '1 minute', t - interval '30 seconds');
  x := tree_note_claim(1, t);
  assert jsonb_array_length(x) = 1 and x->0->>'endpoint' like '%zed', format('the phone with a due note is reached: %s', x);
end $$;

-- An overlapping claim gets nothing (one at a time).
do $$
begin
  perform pg_advisory_xact_lock(hashtext('tree_note_claim'));
  assert tree_note_claim(300, now()) = '[]'::jsonb, 'a second claim in the same moment returns nothing';
end $$;

-- Two phones, different switches: a note sent to one never clears a kind the other still needs.
do $$
declare
  a jsonb := tree_profile_create('LEE'); aid uuid := (a->>'id')::uuid; atok uuid := (a->>'token')::uuid;
  m jsonb := tree_create_match('LEE'); c text := m->'match'->>'code'; x jsonb; t timestamptz := '2026-12-10 17:00:00+00';
begin
  delete from tree_note_subs; delete from tree_note_queue;
  perform tree_note_save(aid, atok, 'https://fcm.googleapis.com/fcm/send/lee1', repeat('Q', 87), repeat('R', 22), 'America/New_York', null, '{"turn":false,"dare":false}');
  perform tree_note_save(aid, atok, 'https://fcm.googleapis.com/fcm/send/lee2', repeat('S', 87), repeat('T', 22), 'Asia/Tokyo', null, '{"advent":false}');   -- 02:00 there: quiet
  update tree_note_subs set seen_at = t - interval '1 hour';
  update tree_profiles set data = '{"advent":{"opened":9,"keys":1}}' where id = aid;
  insert into tree_note_queue (profile_id, mkey, kind, who, due_at, created_at) values (aid, 'm:' || c, 'turn', 'MO', t - interval '1 minute', t - interval '30 minutes');
  x := tree_note_claim(300, t);
  assert jsonb_array_length(x) = 1 and x->0->'payload'->>'k' = 'advent', format('phone 1 gets the Advent door only: %s', x);
  assert exists (select 1 from tree_note_queue where profile_id = aid and kind = 'turn'), 'the turn note waits for phone 2';
  -- Morning in Tokyo: phone 2 gets it.
  x := tree_note_claim(300, '2026-12-11 01:00:00+00');
  assert jsonb_array_length(x) = 1 and x->0->>'endpoint' like '%lee2' and x->0->'payload'->>'k' = 'turn', format('phone 2 gets the turn note: %s', x);
end $$;

-- A message the push service couldn't take goes back: the note is queued again, keeps its first time, and the phone's count is refunded.
do $$
declare
  a jsonb := tree_profile_create('MAE'); aid uuid := (a->>'id')::uuid; atok uuid := (a->>'token')::uuid;
  m jsonb := tree_create_match('MAE'); c text := m->'match'->>'code'; x jsonb; t timestamptz := now() - interval '1 minute';
  first timestamptz := now() - interval '30 minutes';
begin
  delete from tree_note_subs; delete from tree_note_queue;
  perform tree_profile_seat_put(aid, atok, c, (m->>'token')::uuid);
  update tree_matches set a_ready = true, b_ready = true, turn = 'A' where code = c;
  perform tree_note_save(aid, atok, 'https://fcm.googleapis.com/fcm/send/mae', repeat('U', 87), repeat('V', 22), null, null, '{"advent":false}');
  -- A phone clock that reads about noon right now, whenever the test runs.
  update tree_note_subs set seen_at = now() - interval '1 hour', tz = null,
    utc_off = ((720 - (extract(hour from now() at time zone 'UTC') * 60 + extract(minute from now() at time zone 'UTC'))::int + 720) % 1440) - 720;
  delete from tree_note_queue;
  insert into tree_note_queue (profile_id, mkey, kind, who, due_at, created_at) values (aid, 'm:' || c, 'turn', 'NED', t, first);
  x := tree_note_claim(300, now());
  assert jsonb_array_length(x) = 1 and not exists (select 1 from tree_note_queue where profile_id = aid), format('claimed: %s', x);
  assert (select day_count from tree_note_subs where profile_id = aid) = 1;
  perform tree_note_back(jsonb_build_array(jsonb_build_object('id', x->0->>'id', 'back', x->0->'back')));
  assert exists (select 1 from tree_note_queue where profile_id = aid and kind = 'turn' and who = 'NED'), 'the note is back in the queue';
  assert (select created_at from tree_note_queue where profile_id = aid) = first, 'it keeps its first time, so a later open still stops it';
  assert (select day_count from tree_note_subs where profile_id = aid) = 0 and (select last_push_at from tree_note_subs where profile_id = aid) is null, 'count and spacing refunded';
  assert not has_function_privilege('anon', 'public.tree_note_back(jsonb)', 'execute'), 'only the sender can put notes back';

  -- Seen while the send was in flight: it is not put back.
  delete from tree_note_queue;
  perform tree_note_seen(aid, atok);
  perform tree_note_back(jsonb_build_array(jsonb_build_object('id', x->0->>'id', 'back', x->0->'back')));
  assert not exists (select 1 from tree_note_queue where profile_id = aid), 'a note the player has seen since never comes back';

  -- Stale after a move: Mae took her turn (it is no longer hers), so "Your turn" never comes back.
  update tree_note_subs set seen_at = now() - interval '2 hours';
  update tree_matches set turn = 'B' where code = c;
  perform tree_note_back(jsonb_build_array(jsonb_build_object('id', x->0->>'id', 'back', x->0->'back')));
  assert not exists (select 1 from tree_note_queue where profile_id = aid), 'a turn note made stale by a move never comes back';
end $$;

-- Two phones, one send fails: only the failed phone gets it again; if both fail, both do.
do $$
declare
  a jsonb := tree_profile_create('NOA'); aid uuid := (a->>'id')::uuid; atok uuid := (a->>'token')::uuid;
  m jsonb := tree_create_match('NOA'); c text := m->'match'->>'code'; x jsonb; y jsonb; ok jsonb; bad jsonb;
  t timestamptz := '2027-01-15 17:00:00+00';   -- noon in New York, no Advent
begin
  delete from tree_note_subs; delete from tree_note_queue;
  perform tree_note_save(aid, atok, 'https://fcm.googleapis.com/fcm/send/noa1', repeat('W', 87), repeat('X', 22), 'America/New_York', null, null);
  perform tree_note_save(aid, atok, 'https://web.push.apple.com/noa2', repeat('Y', 87), repeat('Z', 22), 'America/New_York', null, null);
  update tree_note_subs set seen_at = t - interval '1 hour';
  insert into tree_note_queue (profile_id, mkey, kind, who, due_at, created_at) values (aid, 'm:' || c, 'dare', 'OLA', t - interval '1 minute', t - interval '30 seconds');
  x := tree_note_claim(300, t);
  assert jsonb_array_length(x) = 2, format('both phones get it: %s', x);
  select e into ok from jsonb_array_elements(x) e where e->>'endpoint' like '%noa1';
  select e into bad from jsonb_array_elements(x) e where e->>'endpoint' like '%noa2';
  perform tree_note_back(jsonb_build_array(jsonb_build_object('id', bad->>'id', 'back', bad->'back')));
  assert (select for_sub from tree_note_queue where profile_id = aid)::text = bad->>'id', 'it is kept for the phone that failed';
  y := tree_note_claim(300, t + interval '5 minutes');
  assert jsonb_array_length(y) = 1 and y->0->>'endpoint' like '%noa2', format('only the failed phone gets it again: %s', y);
  -- Both fail: the note goes back for both phones.
  delete from tree_note_queue;
  update tree_note_subs set last_push_at = null;
  perform tree_note_back(jsonb_build_array(jsonb_build_object('id', bad->>'id', 'back', bad->'back'),
                                           jsonb_build_object('id', ok->>'id', 'back', ok->'back')));
  assert (select for_sub from tree_note_queue where profile_id = aid) is null, 'both failed: both phones try again';
  -- A newer event on the match replaces a kept-back note and goes to every phone.
  update tree_note_queue set for_sub = (bad->>'id')::uuid;
  perform tree_profile_seat_put(aid, atok, c, (m->>'token')::uuid);
  perform tree_join_match(c, 'OLA');
  assert (select for_sub from tree_note_queue where profile_id = aid) is null, 'a newer event is for every phone';
end $$;

-- Opening the game brings this phone's clock: quiet hours follow a traveller (only this phone changes).
do $$
declare a jsonb := tree_profile_create('PIA'); aid uuid := (a->>'id')::uuid; atok uuid := (a->>'token')::uuid;
begin
  perform tree_note_save(aid, atok, 'https://fcm.googleapis.com/fcm/send/pia1', repeat('W', 87), repeat('X', 22), 'America/New_York', -300, null);
  perform tree_note_save(aid, atok, 'https://fcm.googleapis.com/fcm/send/pia2', repeat('Y', 87), repeat('Z', 22), 'America/New_York', -300, null);
  perform tree_note_seen(aid, atok, 'https://fcm.googleapis.com/fcm/send/pia1', 'Asia/Tokyo', 540);
  assert (select tz from tree_note_subs where endpoint like '%pia1') = 'Asia/Tokyo' and (select utc_off from tree_note_subs where endpoint like '%pia1') = 540, 'this phone follows its clock';
  assert (select tz from tree_note_subs where endpoint like '%pia2') = 'America/New_York', 'the other phone keeps its own';
  perform tree_note_seen(aid, atok, 'https://fcm.googleapis.com/fcm/send/pia1', 'Not/AZone', 540);
  assert (select tz from tree_note_subs where endpoint like '%pia1') is null, 'a bad zone name falls back to the offset';
  perform tree_note_seen(aid, atok);
  assert (select utc_off from tree_note_subs where endpoint like '%pia1') = 540, 'no clock sent: nothing changes';
end $$;

-- The VAPID pair: the first one stored wins, bad keys are refused, only the sender can read it.
do $$
declare k1 jsonb; k2 jsonb;
begin
  perform pg_temp.expect_error('select tree_note_vapid_init(''short'', ''short'')', 'bad VAPID keys');
  k1 := tree_note_vapid_init(repeat('A', 87), repeat('B', 43));
  k2 := tree_note_vapid_init(repeat('C', 87), repeat('D', 43));
  assert k1 = k2 and k2->>'pub' = repeat('A', 87), 'the first pair stays';
  assert (select count(*) from tree_note_vapid) = 1;
  assert not has_function_privilege('anon', 'public.tree_note_vapid()', 'execute') and not has_function_privilege('authenticated', 'public.tree_note_vapid_init(text, text)', 'execute'), 'players never see the keys';
  assert not has_table_privilege('anon', 'public.tree_note_vapid', 'select'), 'the key table is closed';
  assert has_function_privilege('service_role', 'public.tree_note_vapid()', 'execute');
end $$;
