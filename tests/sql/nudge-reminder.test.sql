-- Tests for supabase/migrations/20261216000000_nudge_reminder.sql (runs after comeback-alerts.test.sql).
-- A nudge that goes out comes back once, 3 hours later, as the turn reminder. Every check raises when it doesn't hold.
delete from tree_note_queue; delete from tree_note_subs; delete from tree_note_quiet;

do $$
declare
  a jsonb := tree_profile_create('RON'); b jsonb := tree_profile_create('SUE');
  aid uuid := (a->>'id')::uuid; atok uuid := (a->>'token')::uuid;
  bid uuid := (b->>'id')::uuid; btok uuid := (b->>'token')::uuid;
  m jsonb := tree_create_match('RON'); c text := m->'match'->>'code'; j jsonb;
  -- Tomorrow at 12:00 on New York's own calendar, so daylight saving never shifts the hours.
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
  -- Last move dated after every simulated time, so the 24-hour quiet-battle check stays out of these checks.
  update tree_matches set a_ready = true, b_ready = true, turn = 'A', updated_at = noon + interval '3 days' where code = c;
  delete from tree_note_queue;

  -- What happened to GIGI: the turn went out, its reminder was queued, then the other player nudged.
  perform tree_note_put(c, 'A', 'turn', 'SUE', 0);
  update tree_note_queue set due_at = now() - interval '1 minute';
  x := tree_note_claim(300, noon);
  assert jsonb_array_length(x) = 1 and (select kind from tree_note_queue where profile_id = aid) = 'remind', format('turn sent, reminder queued: %s', x);
  perform tree_note_put(c, 'A', 'nudge', 'SUE', 0);
  assert (select kind from tree_note_queue where profile_id = aid) = 'nudge', 'the nudge takes the reminder''s place';
  update tree_note_subs set last_push_at = null;
  x := tree_note_claim(300, noon + interval '1 hour');
  assert jsonb_array_length(x) = 1 and x->0->'payload'->>'k' = 'nudge', format('the nudge goes out: %s', x);
  -- New: the sent nudge leaves the 3-hour reminder behind instead of nothing.
  assert (select kind from tree_note_queue where profile_id = aid) = 'remind', 'a sent nudge becomes the reminder';
  assert (select due_at from tree_note_queue where profile_id = aid) = noon + interval '4 hours', 'due 3 hours after the nudge went out';
  assert jsonb_array_length(tree_note_claim(300, noon + interval '3 hours 59 minutes')) = 0, 'not before 3 hours';
  x := tree_note_claim(300, noon + interval '4 hours 1 minute');
  assert jsonb_array_length(x) = 1 and x->0->'payload'->>'k' = 'turn' and (x->0->'payload'->>'r')::int = 1 and x->0->'payload'->>'w' = 'SUE',
    format('reads as Still your move vs SUE: %s', x);
  assert not exists (select 1 from tree_note_queue where profile_id = aid), 'one reminder only';

  -- A nudge sent late in the evening: its reminder waits for 8 AM.
  perform tree_note_put(c, 'A', 'nudge', 'SUE', 0);
  update tree_note_subs set last_push_at = null;
  assert jsonb_array_length(tree_note_claim(300, noon + interval '9 hours')) = 1, 'nudge at 21:00';
  assert jsonb_array_length(tree_note_claim(300, noon + interval '12 hours 1 minute')) = 0, 'midnight: held';
  x := tree_note_claim(300, noon + interval '20 hours');
  assert jsonb_array_length(x) = 1 and (x->0->'payload'->>'r')::int = 1, format('reminder at 08:00: %s', x);

  -- Opening the game cancels it.
  perform tree_note_put(c, 'A', 'nudge', 'SUE', 0);
  update tree_note_subs set last_push_at = null;
  assert jsonb_array_length(tree_note_claim(300, noon + interval '1 day')) = 1, 'the nudge goes out';
  assert (select kind from tree_note_queue where profile_id = aid) = 'remind';
  perform tree_note_seen(aid, atok);
  assert jsonb_array_length(tree_note_claim(300, noon + interval '1 day 4 hours')) = 0, 'seen: no reminder';

  -- Moving cancels it.
  update tree_note_subs set seen_at = now() - interval '1 hour', last_push_at = null;
  perform tree_note_put(c, 'A', 'nudge', 'SUE', 0);
  assert jsonb_array_length(tree_note_claim(300, noon + interval '1 day 5 hours')) = 1, 'the nudge goes out again';
  update tree_matches set turn = 'B' where code = c;
  update tree_note_subs set last_push_at = null;
  x := tree_note_claim(300, noon + interval '1 day 9 hours');
  assert not exists (select 1 from jsonb_array_elements(x) e where e->>'endpoint' like '%ron'), format('Ron moved: no reminder: %s', x);
  assert not exists (select 1 from tree_note_queue where profile_id = aid), 'stale reminder dropped';

  -- A nudge that failed to send goes back as a nudge for that phone, now.
  update tree_matches set turn = 'A' where code = c;
  delete from tree_note_queue;
  perform tree_note_put(c, 'A', 'nudge', 'SUE', 0);
  update tree_note_subs set last_push_at = null;
  x := tree_note_claim(300, noon + interval '1 day 10 hours');
  assert jsonb_array_length(x) = 1 and (select kind from tree_note_queue where profile_id = aid) = 'remind', format('sent: %s', x);
  perform tree_note_back(x);
  assert (select kind from tree_note_queue where profile_id = aid) = 'nudge', 'put back as a nudge';
  assert (select due_at from tree_note_queue where profile_id = aid) <= now(), 'due now';
  assert (select for_sub from tree_note_queue where profile_id = aid) = (x->0->>'id')::uuid, 'for the phone that missed it';
  -- That phone is then gone: the retry becomes the reminder for his other phones.
  perform tree_note_gone(array[(x->0->>'id')::uuid]);
  assert (select kind from tree_note_queue where profile_id = aid) = 'remind' and (select for_sub from tree_note_queue where profile_id = aid) is null,
    'a gone phone leaves the reminder for the rest';
  perform tree_note_save(aid, atok, 'https://fcm.googleapis.com/fcm/send/ron', repeat('B', 87), repeat('A', 22), 'America/New_York', -300, null);
  update tree_note_subs set seen_at = now() - interval '1 hour' where profile_id = aid;
  delete from tree_note_queue;

  -- Nudge alerts off: the nudge is never queued, so no reminder comes from it.
  update tree_note_subs set kinds = kinds || '{"nudge":false}'::jsonb, last_push_at = null where profile_id = aid;
  perform tree_note_put(c, 'A', 'nudge', 'SUE', 0);
  assert not exists (select 1 from tree_note_queue where profile_id = aid), 'no nudge queued for a player who turned nudges off';

  -- A turn still makes its reminder as before.
  update tree_note_subs set kinds = kinds - 'nudge' where profile_id = aid;
  perform tree_note_put(c, 'A', 'turn', 'SUE', 0);
  assert exists (select 1 from tree_note_queue where profile_id = aid and kind = 'turn'), format('turn queued: %s', (select jsonb_agg(to_jsonb(q)) from tree_note_queue q));
  update tree_note_queue set due_at = now() - interval '1 minute';
  -- (well inside the queue's 3-day limit, whatever time the test runs)
  assert jsonb_array_length(tree_note_claim(300, noon + interval '1 day 6 hours')) = 1, 'the turn goes out';
  assert (select kind from tree_note_queue where profile_id = aid) = 'remind', 'turns unchanged';

  -- Only the service role runs the sender's functions.
  assert not has_function_privilege('anon', 'public.tree_note_claim(int, timestamptz)', 'execute'), 'anon cannot claim';
  assert not has_function_privilege('anon', 'public.tree_note_gone(uuid[])', 'execute'), 'anon cannot remove phones';
end $$;
