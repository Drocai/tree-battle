-- Tests for supabase/migrations/20261214000000_turn_reminder.sql (runs after notes.test.sql, which adds
-- the live match columns). Every check raises when it doesn't hold.
delete from tree_note_queue; delete from tree_note_subs;

do $$
declare
  a jsonb := tree_profile_create('RON'); b jsonb := tree_profile_create('SUE');
  aid uuid := (a->>'id')::uuid; atok uuid := (a->>'token')::uuid;
  bid uuid := (b->>'id')::uuid; btok uuid := (b->>'token')::uuid;
  m jsonb := tree_create_match('RON'); c text := m->'match'->>'code'; j jsonb;
  -- Tomorrow in New York: 12:00, 22:30, 23:00, 07:30 and 08:00.
  -- Built on New York's own calendar, so daylight saving never shifts the hours.
  noon timestamptz := (((now() at time zone 'America/New_York')::date + 1) + time '12:00') at time zone 'America/New_York';
  x jsonb;
begin
  perform tree_note_save(aid, atok, 'https://fcm.googleapis.com/fcm/send/ron', repeat('B', 87), repeat('A', 22), 'America/New_York', -300, null);
  perform tree_note_save(bid, btok, 'https://web.push.apple.com/sue', repeat('B', 87), repeat('A', 22), 'America/New_York', -300, null);
  update tree_note_subs set seen_at = now() - interval '1 hour';
  update tree_profiles set data = '{"advent":{"opened":25}}' where id in (aid, bid);
  perform tree_profile_seat_put(aid, atok, c, (m->>'token')::uuid);
  j := tree_join_match(c, 'SUE');
  perform tree_profile_seat_put(bid, btok, c, (j->>'token')::uuid);
  delete from tree_note_queue;
  update tree_matches set a_ready = true, b_ready = true, turn = 'A' where code = c;
  assert (select kind from tree_note_queue where profile_id = aid) = 'turn', 'Ron has a turn note';
  update tree_note_queue set due_at = now() - interval '1 minute';

  -- New hours: 22:30 goes out, 23:00 and 07:30 wait.
  assert jsonb_array_length(tree_note_claim(300, noon + interval '11 hours')) = 0, 'nothing at 23:00';
  assert jsonb_array_length(tree_note_claim(300, noon + interval '19 hours 30 minutes')) = 0, 'nothing at 07:30';
  x := tree_note_claim(300, noon + interval '10 hours 30 minutes');
  assert jsonb_array_length(x) = 1, format('a turn goes out at 22:30: %s', x);
  assert x->0->'payload'->>'k' = 'turn' and not (x->0->'payload' ? 'r'), format('a plain turn the first time: %s', x);

  -- The sent turn stays queued once more, as a reminder 3 hours on.
  assert (select kind from tree_note_queue where profile_id = aid) = 'remind', 'the turn became a reminder';
  assert (select due_at from tree_note_queue where profile_id = aid) = noon + interval '13 hours 30 minutes', 'due 3 hours after it went out';
  -- 3 hours later is 01:30: it waits for 08:00, then goes as a turn with r=1.
  assert jsonb_array_length(tree_note_claim(300, noon + interval '13 hours 31 minutes')) = 0, 'quiet hours hold the reminder';
  x := tree_note_claim(300, noon + interval '20 hours');
  assert jsonb_array_length(x) = 1 and x->0->'payload'->>'k' = 'turn' and (x->0->'payload'->>'r')::int = 1 and x->0->'payload'->>'w' = 'SUE',
    format('reminder at 08:00 reads as a turn with r=1: %s', x);
  assert not exists (select 1 from tree_note_queue where profile_id = aid), 'one reminder only: then the queue is empty';

  -- Opening the game cancels the reminder.
  perform tree_note_put(c, 'A', 'turn', 'SUE', 0);
  update tree_note_subs set last_push_at = null;
  assert jsonb_array_length(tree_note_claim(300, noon + interval '1 day')) = 1;
  assert (select kind from tree_note_queue where profile_id = aid) = 'remind';
  perform tree_note_seen(aid, atok);
  assert jsonb_array_length(tree_note_claim(300, noon + interval '1 day 4 hours')) = 0, 'seen: no reminder';

  -- Taking the turn (here or on another phone) cancels it too.
  update tree_note_subs set seen_at = now() - interval '1 hour', last_push_at = null;
  perform tree_note_put(c, 'A', 'turn', 'SUE', 0);
  assert jsonb_array_length(tree_note_claim(300, noon + interval '1 day 5 hours')) = 1;
  update tree_matches set turn = 'B' where code = c;
  update tree_note_subs set last_push_at = null;
  x := tree_note_claim(300, noon + interval '1 day 9 hours');
  assert not exists (select 1 from jsonb_array_elements(x) e where e->>'endpoint' like '%ron'), format('Ron moved: no reminder for him: %s', x);
  assert not exists (select 1 from tree_note_queue where profile_id = aid and kind = 'remind'), 'his stale reminder is gone';

  -- A stale reminder row left behind is dropped by the claim.
  insert into tree_note_queue (profile_id, mkey, kind, who, due_at) values (aid, 'm:' || c, 'remind', 'SUE', now() - interval '1 minute');
  perform tree_note_claim(300, noon + interval '1 day 9 hours 10 minutes');
  assert not exists (select 1 from tree_note_queue where profile_id = aid), 'not his move: the reminder row is cleared';

  -- A failed turn push goes back as a turn now, not 3 hours later.
  update tree_matches set turn = 'A' where code = c;
  update tree_note_subs set last_push_at = null;
  delete from tree_note_queue where profile_id = bid;
  update tree_note_queue set due_at = now() - interval '1 minute' where profile_id = aid;
  x := tree_note_claim(300, noon + interval '1 day 10 hours');
  assert jsonb_array_length(x) = 1 and (select kind from tree_note_queue where profile_id = aid) = 'remind', format('sent and turned into a reminder: %s', x);
  perform tree_note_back(x);
  assert (select kind from tree_note_queue where profile_id = aid) = 'turn', 'put back as a turn';
  assert (select due_at from tree_note_queue where profile_id = aid) <= now(), 'due now';
  assert (select for_sub from tree_note_queue where profile_id = aid) = (x->0->>'id')::uuid, 'for the phone that missed it';
  -- That phone is then gone: the retry becomes the reminder for his other phones instead of vanishing.
  perform tree_note_gone(array[(x->0->>'id')::uuid]);
  assert (select kind from tree_note_queue where profile_id = aid) = 'remind' and (select for_sub from tree_note_queue where profile_id = aid) is null,
    'a gone phone leaves the reminder for the rest';
  perform tree_note_save(aid, atok, 'https://fcm.googleapis.com/fcm/send/ron', repeat('B', 87), repeat('A', 22), 'America/New_York', -300, null);
  update tree_note_subs set seen_at = now() - interval '1 hour' where profile_id = aid;
  delete from tree_note_queue where profile_id = aid;

  -- Two phones both miss the same reminder: both retry it.
  perform tree_note_save(aid, atok, 'https://fcm.googleapis.com/fcm/send/ron2', repeat('B', 87), repeat('A', 22), 'America/New_York', -300, null);
  update tree_note_subs set seen_at = now() - interval '1 hour' where profile_id = aid;
  -- (the reminder went out and was deleted; both phones' failures come back)
  perform tree_note_back(jsonb_build_array(
    jsonb_build_object('id', (select id from tree_note_subs where endpoint like '%/ron'), 'back', jsonb_build_object('profile', aid, 'items', jsonb_build_array(jsonb_build_object('k', 'remind', 'w', 'SUE', 'm', 'm:' || c, 'c', now() - interval '5 minutes')))),
    jsonb_build_object('id', (select id from tree_note_subs where endpoint like '%/ron2'), 'back', jsonb_build_object('profile', aid, 'items', jsonb_build_array(jsonb_build_object('k', 'remind', 'w', 'SUE', 'm', 'm:' || c, 'c', now() - interval '5 minutes'))))));
  assert (select count(*) from tree_note_queue where profile_id = aid) = 1, 'one row';
  assert (select for_sub from tree_note_queue where profile_id = aid) is null and (select kind from tree_note_queue where profile_id = aid) = 'remind',
    'a reminder both phones missed goes to both';
  delete from tree_note_queue where profile_id = aid;
  delete from tree_note_subs where endpoint like '%/ron2';
  perform tree_note_put(c, 'A', 'turn', 'SUE', 0);

  -- Daily cap is now 15.
  update tree_note_subs set day = ((noon + interval '1 day 1 hour') at time zone 'America/New_York')::date, day_count = 14, last_push_at = null where profile_id = aid;
  update tree_note_queue set due_at = now() - interval '1 minute';
  assert jsonb_array_length(tree_note_claim(300, noon + interval '1 day 1 hour')) = 1, 'the 15th goes';
  perform tree_note_put(c, 'A', 'turn', 'SUE', 0);
  update tree_note_subs set last_push_at = null where profile_id = aid;
  assert jsonb_array_length(tree_note_claim(300, noon + interval '1 day 1 hour 30 minutes')) = 0, 'not a 16th';

  -- The kind switch for turns covers reminders.
  assert tree_note_group('remind') = 'turn';
end $$;
