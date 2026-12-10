-- Tests for supabase/migrations/20261215000000_comeback_alerts.sql (runs after every earlier notes change).
-- Every check raises when it doesn't hold.
delete from tree_note_queue; delete from tree_note_subs;

do $$
declare
  a jsonb := tree_profile_create('RON'); b jsonb := tree_profile_create('SUE'); z jsonb := tree_profile_create('ZED');
  aid uuid := (a->>'id')::uuid; atok uuid := (a->>'token')::uuid;
  bid uuid := (b->>'id')::uuid; btok uuid := (b->>'token')::uuid;
  zid uuid := (z->>'id')::uuid; ztok uuid := (z->>'token')::uuid;
  m jsonb := tree_create_match('RON'); c text := m->'match'->>'code'; j jsonb;
  noon timestamptz := (((now() at time zone 'America/New_York')::date + 1) + time '12:00') at time zone 'America/New_York';
  x jsonb; q record; f jsonb;
  -- Sue's tree: an ornament at 0,0 and the star across 1,0 to 1,3.
  sue_pieces jsonb := '[{"type":"orn","r":0,"c":0},{"type":"top","r":1,"c":0},{"type":"lig","r":3,"c":0},{"type":"gar","r":5,"c":0},
                        {"type":"orn","r":7,"c":7},{"type":"orn","r":7,"c":5},{"type":"orn","r":6,"c":7},{"type":"orn","r":5,"c":7}]';
begin
  perform tree_note_save(aid, atok, 'https://fcm.googleapis.com/fcm/send/ron', repeat('B', 87), repeat('A', 22), 'America/New_York', -300, null);
  perform tree_note_save(bid, btok, 'https://web.push.apple.com/sue', repeat('B', 87), repeat('A', 22), 'America/New_York', -300, null);
  update tree_note_subs set seen_at = now() - interval '1 hour';
  update tree_profiles set data = '{"advent":{"opened":25},"prefs":{"trail":"1|0","xp":900,"wins":3}}' where id = aid;
  update tree_profiles set data = '{"advent":{"opened":25},"prefs":{"trail":"21|0","xp":1200,"wins":5}}' where id = bid;
  update tree_profiles set data = '{"advent":{"opened":25},"prefs":{"trail":"3333|0"}}' where id = zid;
  perform tree_profile_seat_put(aid, atok, c, (m->>'token')::uuid);
  j := tree_join_match(c, 'SUE');
  perform tree_profile_seat_put(bid, btok, c, (j->>'token')::uuid);
  update tree_match_secrets set b_pieces = sue_pieces where code = c;
  -- The battle's last move is at the test's noon, so the quiet-battle check (24 hours) never fires in parts 1 to 5,
  -- whatever time of day the test runs. Part 6 sets its own times.
  update tree_matches set a_ready = true, b_ready = true, turn = 'A', a_shots = '[]', b_shots = '[]', updated_at = noon where code = c;
  delete from tree_note_queue;

  -- 1. Ron's turn: his first throw knocks Sue's ornament off. She gets a 'hit' row, 3 minutes out.
  update tree_matches set a_shots = '[{"k":"0,0","hit":true,"t":"orn","a":"snowball","n":1}]', a_hits = 1 where code = c;
  select * into q from tree_note_queue where profile_id = bid;
  assert q.kind = 'hit' and q.hits = 1 and q.lost = 1 and q.best = 'orn' and q.who = 'RON', format('a hit row for Sue: %s', to_jsonb(q));
  assert q.due_at between now() + interval '2 minutes' and now() + interval '4 minutes', 'it waits about 3 minutes';
  assert not exists (select 1 from tree_note_queue where profile_id = aid), 'nothing for the thrower';

  -- 2. A miss, then a hit on the star (not all of it): hits add up, nothing more knocked off.
  update tree_matches set a_shots = a_shots || '[{"k":"4,4","hit":false,"a":"snowball","n":2},{"k":"1,0","hit":true,"t":"top","a":"snowball","n":3}]', a_hits = 2 where code = c;
  select * into q from tree_note_queue where profile_id = bid;
  assert q.kind = 'hit' and q.hits = 2 and q.lost = 1 and q.best = 'orn', format('hits add up: %s', to_jsonb(q));

  -- 3. A Tinsel Whip finishes the star and his turn ends: the turn note carries the whole turn.
  update tree_matches set a_shots = a_shots || '[{"k":"1,1","hit":true,"t":"top","a":"tinsel","n":4},{"k":"1,2","hit":true,"t":"top","a":"tinsel","n":5},{"k":"1,3","hit":true,"t":"top","a":"tinsel","n":6}]',
                          a_hits = 5, turn = 'B' where code = c;
  select * into q from tree_note_queue where profile_id = bid;
  assert q.kind = 'turn' and q.hits = 5 and q.lost = 2 and q.best = 'top', format('the turn carries the hits: %s', to_jsonb(q));
  update tree_note_queue set due_at = now() - interval '1 minute';
  x := tree_note_claim(300, noon);
  assert jsonb_array_length(x) = 1, format('one push: %s', x);
  assert x->0->'payload'->>'k' = 'turn' and (x->0->'payload'->>'h')::int = 5 and (x->0->'payload'->>'l')::int = 2
     and x->0->'payload'->>'b' = 'top' and x->0->'payload'->>'th' = 'tree' and x->0->'payload'->>'w' = 'RON', format('turn payload: %s', x);
  select * into q from tree_note_queue where profile_id = bid;
  assert q.kind = 'remind' and q.hits = 0 and q.best is null, 'the 3-hour reminder says nothing about old hits';
  -- A failed push goes back with what it said.
  perform tree_note_back(x);
  select * into q from tree_note_queue where profile_id = bid;
  assert q.kind = 'turn' and q.hits = 5 and q.lost = 2 and q.best = 'top', format('put back with its hits: %s', to_jsonb(q));
  delete from tree_note_queue;
  update tree_note_subs set last_push_at = null;

  -- 4. Sue throws once and walks away mid-turn: Ron hears about the hit on its own.
  update tree_matches set b_shots = '[{"k":"2,2","hit":true,"t":"orn","a":"snowball","n":7}]', b_hits = 1 where code = c;
  select * into q from tree_note_queue where profile_id = aid;
  assert q.kind = 'hit' and q.hits = 1 and q.lost = 0 and q.best is null, format('Ron has a hit row (his tree has no pieces saved here): %s', to_jsonb(q));
  update tree_note_queue set due_at = now() - interval '1 minute';
  x := tree_note_claim(300, noon + interval '1 hour');
  assert jsonb_array_length(x) = 1 and x->0->'payload'->>'k' = 'hit' and (x->0->'payload'->>'h')::int = 1 and not (x->0->'payload' ? 'l'),
    format('a hit push: %s', x);
  assert not exists (select 1 from tree_note_queue where profile_id = aid), 'sent, then gone';
  -- Hits on a battle that ended are dropped.
  update tree_matches set b_shots = b_shots || '[{"k":"2,3","hit":true,"t":"orn","a":"snowball","n":8}]', b_hits = 2 where code = c;
  update tree_matches set over = '{"winner":"B"}' where code = c;
  update tree_note_queue set kind = 'hit', due_at = now() - interval '1 minute' where profile_id = aid;
  update tree_note_subs set last_push_at = null;
  x := tree_note_claim(300, noon + interval '2 hours');
  assert jsonb_array_length(x) = 0 and not exists (select 1 from tree_note_queue where profile_id = aid), format('no hit push after the end: %s', x);
  update tree_matches set over = null, turn = 'B' where code = c;
  delete from tree_note_queue;

  -- 5. Passed on the Tinsel Trail. Sue has cleared 2, Ron 1. Ron clears 2 more (3): Sue hears it.
  update tree_profiles set data = jsonb_set(data, '{prefs,trail}', '"111|0"') where id = aid;
  select * into q from tree_note_queue where profile_id = bid;
  assert q.kind = 'pass' and q.mkey = 'p:' || aid and q.who = 'RON' and (q.info->>'lv')::int = 3 and (q.info->>'my')::int = 2,
    format('Sue was passed: %s', to_jsonb(q));
  assert not exists (select 1 from tree_note_queue where profile_id = aid), 'nobody else';
  -- Ron clears a 4th: Sue was already behind, so nothing new (her row is not refreshed).
  update tree_note_queue set due_at = now() - interval '1 minute', created_at = now() - interval '1 minute';
  update tree_profiles set data = jsonb_set(data, '{prefs,trail}', '"1111|0"') where id = aid;
  assert (select (info->>'lv')::int from tree_note_queue where profile_id = bid) = 3, 'already passed: no second note';
  x := tree_note_claim(300, noon + interval '3 hours');
  assert jsonb_array_length(x) = 1 and x->0->'payload'->>'k' = 'pass' and (x->0->'payload'->>'lv')::int = 3 and (x->0->'payload'->>'my')::int = 2
     and x->0->'payload'->>'t' = 'friends', format('pass payload: %s', x);
  -- Saving the same trail again, or a star change only, says nothing.
  update tree_profiles set data = jsonb_set(data, '{prefs,trail}', '"3111|0"') where id = aid;
  assert not exists (select 1 from tree_note_queue), 'stars only: nothing';
  -- Players never battled (Zed) never hear about Ron, and Ron passing nobody queues nothing.
  update tree_profiles set data = jsonb_set(data, '{prefs,trail}', '"33333|0"') where id = aid;
  assert not exists (select 1 from tree_note_queue), 'Zed never battled Ron; Sue was already behind';
  -- The friends switch turns them off.
  perform tree_note_save(bid, btok, 'https://web.push.apple.com/sue', repeat('B', 87), repeat('A', 22), 'America/New_York', -300, '{"friends":false}');
  assert not (select (kinds->>'friends')::boolean from tree_note_subs where profile_id = bid), 'friends switch kept';
  update tree_profiles set data = jsonb_set(data, '{prefs,trail}', '"1|0"') where id = aid;
  update tree_profiles set data = jsonb_set(data, '{prefs,trail}', '"111111|0"') where id = aid;
  assert not exists (select 1 from tree_note_queue), 'friends notes off: none';
  perform tree_note_save(bid, btok, 'https://web.push.apple.com/sue', repeat('B', 87), repeat('A', 22), 'America/New_York', -300, null);
  update tree_note_subs set seen_at = now() - interval '1 hour', last_push_at = null;
  -- A broken trail string never breaks a save.
  update tree_profiles set data = jsonb_set(data, '{prefs,trail}', '"oops"') where id = aid;
  assert tree_trail_cleared('3321|0') = 4 and tree_trail_stars('3321|0') = 9 and tree_trail_cleared('x') = 0 and tree_trail_cleared(null) = 0;

  -- 6. A battle quiet for a day on Sue's move: one nudge a day, three at most.
  update tree_matches set turn = 'B', updated_at = noon - interval '25 hours' where code = c;
  delete from tree_note_queue;
  update tree_note_subs set last_push_at = null, seen_at = noon - interval '30 hours';
  x := tree_note_claim(300, noon);
  assert jsonb_array_length(x) = 1 and x->0->'payload'->>'k' = 'quiet' and x->0->'payload'->>'w' = 'RON'
     and x->0->>'endpoint' like '%sue', format('quiet nudge to Sue: %s', x);
  assert (select n from tree_note_quiet where code = c and profile_id = bid) = 1;
  update tree_note_subs set last_push_at = null;
  assert jsonb_array_length(tree_note_claim(300, noon + interval '2 hours')) = 0, 'not again the same day';
  update tree_note_subs set last_push_at = null;
  assert jsonb_array_length(tree_note_claim(300, noon + interval '1 day')) = 1, 'day 2';
  update tree_note_subs set last_push_at = null;
  assert jsonb_array_length(tree_note_claim(300, noon + interval '2 days')) = 1, 'day 3';
  update tree_note_subs set last_push_at = null;
  assert jsonb_array_length(tree_note_claim(300, noon + interval '3 days')) = 0, 'three at most';
  -- Queued in quiet hours (23:30), sent at 8:00: the next one waits a day from 8:00, not from 23:30.
  delete from tree_note_quiet; delete from tree_note_queue;
  update tree_matches set updated_at = noon - interval '13 hours' where code = c;   -- 23:00 the night before
  update tree_note_subs set last_push_at = null, seen_at = noon - interval '30 hours';
  assert jsonb_array_length(tree_note_claim(300, noon + interval '11 hours 30 minutes')) = 0, '23:30: queued, not sent';
  assert (select kind from tree_note_queue where profile_id = bid) = 'quiet', 'waiting for the morning';
  x := tree_note_claim(300, noon + interval '20 hours');
  assert jsonb_array_length(x) = 1 and x->0->'payload'->>'k' = 'quiet', format('sent at 8:00: %s', x);
  assert (select last_at from tree_note_quiet where code = c and profile_id = bid) = noon + interval '20 hours', 'counted from the send';
  update tree_note_subs set last_push_at = null;
  assert jsonb_array_length(tree_note_claim(300, noon + interval '1 day 10 hours 30 minutes')) = 0, 'not again at 22:30 the same day';
  update tree_note_subs set last_push_at = null;
  assert jsonb_array_length(tree_note_claim(300, noon + interval '1 day 20 hours')) = 1, 'the next morning';
  update tree_matches set updated_at = noon - interval '25 hours' where code = c;
  -- She opened the game in the last 6 hours: no quiet nudge.
  delete from tree_note_quiet;
  update tree_note_subs set last_push_at = null, seen_at = noon - interval '2 hours';
  assert jsonb_array_length(tree_note_claim(300, noon)) = 0, 'opened lately: no nudge';
  -- She moved since: the nudge is dropped.
  update tree_note_subs set seen_at = noon - interval '30 hours';
  insert into tree_note_queue (profile_id, mkey, kind, who, due_at, created_at) values (bid, 'm:' || c, 'quiet', 'RON', noon, noon);
  update tree_matches set turn = 'A' where code = c;
  x := tree_note_claim(300, noon + interval '1 minute');
  assert not exists (select 1 from jsonb_array_elements(x) e where e->'payload'->>'k' = 'quiet'), format('moved: no quiet nudge: %s', x);
  assert tree_note_group('quiet') = 'turn' and tree_note_group('hit') = 'turn' and tree_note_group('pass') = 'friends';

  -- 7. The friends board. A joined battle where Sue hasn't readied yet is her move; for Ron it's hers.
  update tree_matches set b_ready = false, turn = 'A', updated_at = now() where code = c;
  assert tree_friends(bid, btok)->'friends'->0->'battles'->0->>'st' = 'mine', 'still decorating: your move';
  assert tree_friends(aid, atok)->'friends'->0->'battles'->0->>'st' = 'theirs', 'waiting on her decorating: their move';
  update tree_matches set b_ready = true where code = c;
  update tree_matches set turn = 'B', updated_at = now() where code = c;
  update tree_profiles set data = jsonb_set(data, '{prefs,trail}', '"21|0"') where id = aid;
  f := tree_friends(bid, btok);
  assert jsonb_array_length(f->'friends') = 1, format('Sue has one friend: %s', f);
  assert f->'friends'->0->>'name' = 'RON' and (f->'friends'->0->>'trail')::int = 2 and (f->'friends'->0->>'stars')::int = 3
     and (f->'friends'->0->>'xp')::int = 900 and (f->'friends'->0->>'wins')::int = 3, format('Ron''s row: %s', f);
  assert (f->'friends'->0->>'open')::int = 1 and (f->'friends'->0->>'mine')::int = 1 and f->'friends'->0->'battles'->0->>'code' = c
     and f->'friends'->0->'battles'->0->>'st' = 'mine' and f->'friends'->0->>'via' = c, format('the open battle is her move: %s', f);
  assert (f->'me'->>'trail')::int = 2 and (f->'me'->>'xp')::int = 1200, format('her own spot: %s', f);
  assert not (f::text like '%' || aid || '%'), 'no player ids';
  f := tree_friends(aid, atok);
  assert f->'friends'->0->'battles'->0->>'st' = 'theirs', format('for Ron it is Sue''s move: %s', f);
  assert jsonb_array_length(tree_friends(zid, ztok)->'friends') = 0, 'Zed has no friends yet';
  update tree_matches set over = '{"winner":"A"}' where code = c;
  f := tree_friends(bid, btok);
  assert (f->'friends'->0->>'open')::int = 0, format('a finished battle is not open: %s', f);
end $$;

-- The browser can read the friends board with a player's own key, and nothing else new.
do $$
begin
  assert has_function_privilege('anon', 'public.tree_friends(uuid, uuid)', 'execute'), 'anon reads the friends board';
  assert not has_function_privilege('anon', 'public.tree_note_hit(text, text, text, int, int, text, text)', 'execute'), 'anon can''t queue hits';
  assert not has_function_privilege('anon', 'public.tree_note_quiet_scan(timestamptz)', 'execute'), 'anon can''t scan';
  assert not has_function_privilege('anon', 'public.tree_friend_ids(uuid)', 'execute'), 'anon can''t list anyone''s friends';
  assert not has_table_privilege('anon', 'public.tree_note_quiet', 'select'), 'quiet table closed';
end $$;
do $$
declare refused boolean := false;
begin
  begin
    perform tree_friends(gen_random_uuid(), gen_random_uuid());
  exception when others then
    refused := sqlerrm like '%not found%';
  end;
  assert refused, 'a made-up player and key get nothing';
end $$;
