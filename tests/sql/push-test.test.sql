-- Tests for supabase/migrations/20261211000000_push_test.sql (after keep-players and notes).
do $$
declare
  a jsonb := tree_profile_create('ALEX'); aid uuid := (a->>'id')::uuid; atok uuid := (a->>'token')::uuid;
  b jsonb := tree_profile_create('BEA'); bid uuid := (b->>'id')::uuid; btok uuid := (b->>'token')::uuid;
  r jsonb;
begin
  perform tree_note_save(aid, atok, 'https://web.push.apple.com/alex-test', repeat('B', 87), repeat('A', 22), 'America/New_York', -300, null);
  perform tree_note_save(bid, btok, 'https://fcm.googleapis.com/fcm/send/bea-test', repeat('C', 87), repeat('D', 22), null, null, null);
  r := tree_note_test_subs(aid, atok);
  assert jsonb_array_length(r) = 1 and r->0->>'endpoint' = 'https://web.push.apple.com/alex-test', format('only Alex''s phone: %s', r);
  begin
    perform tree_note_test_subs(aid, atok);
    raise exception 'a second test within 30 seconds went through';
  exception when others then if sqlerrm !~ 'Give it 30 seconds' then raise; end if;
  end;
  begin
    perform tree_note_test_subs(aid, gen_random_uuid());
    raise exception 'a wrong token went through';
  exception when others then if sqlerrm ~ 'went through' then raise; end if;
  end;
  -- Switching notifications off and on doesn't reset the limit: it is kept on the player.
  delete from tree_note_subs where profile_id = aid;
  perform tree_note_save(aid, atok, 'https://web.push.apple.com/alex-test2', repeat('B', 87), repeat('A', 22), 'America/New_York', -300, null);
  begin
    perform tree_note_test_subs(aid, atok);
    raise exception 'a new sign-up reset the limit';
  exception when others then if sqlerrm !~ 'Give it 30 seconds' then raise; end if;
  end;
  update tree_profiles set note_test_at = now() - interval '1 minute' where id = aid;
  assert jsonb_array_length(tree_note_test_subs(aid, atok)) = 1, 'again after 30 seconds';
  assert not has_function_privilege('anon', 'public.tree_note_test_subs(uuid, uuid)', 'execute'), 'browsers cannot call it';
end $$;
