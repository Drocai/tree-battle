-- Tests for supabase/migrations/20261218000000_dare_tracker.sql on a throwaway database (after every earlier change).
-- Every check raises, and so fails the run, when it doesn't hold.
-- Invite columns from the live database that the trimmed base copy leaves out.
alter table tree_match_secrets add column if not exists invite_style text, add column if not exists invite_note text,
  add column if not exists a_opening text;
-- Nudge counters, also from the live database; the battles list reads them.
alter table tree_matches add column if not exists a_nudges integer not null default 0, add column if not exists b_nudges integer not null default 0;

create or replace function pg_temp.expect_error(q text, pat text) returns void language plpgsql as $$
begin
  execute q;
  raise exception 'expected an error like "%" from: %', pat, q;
exception when others then
  if sqlerrm like 'expected an error%' or sqlerrm !~ pat then raise; end if;
end $$;

-- The row My Battles gets for one battle.
create or replace function pg_temp.seat_row(pid uuid, ptok uuid, c text) returns jsonb language sql as $$
  select x from jsonb_array_elements(tree_profile_extras(pid, ptok)->'seats') x where x->>'code' = c
$$;

do $$
declare
  a jsonb := tree_profile_create('ALEX'); b jsonb := tree_profile_create('BEA');
  aid uuid := (a->>'id')::uuid; atok uuid := (a->>'token')::uuid;
  bid uuid := (b->>'id')::uuid; btok uuid := (b->>'token')::uuid;
  m jsonb := tree_create_match('ALEX'); c text := m->'match'->>'code'; ta uuid := (m->>'token')::uuid; tb uuid;
  j jsonb; r jsonb; row jsonb; rev0 int; up0 timestamptz; t1 timestamptz; t2 timestamptz; o1 timestamptz;
  m2 jsonb := tree_create_match('ALEX'); c2 text := m2->'match'->>'code';
begin
  perform tree_profile_seat_put(aid, atok, c, ta);
  update tree_matches set a_ready = true where code = c;
  select rev, updated_at into rev0, up0 from tree_matches where code = c;

  -- A new dare: made, but not named, not sent and not opened.
  row := pg_temp.seat_row(aid, atok, c);
  if row->>'created_at' is null then raise exception 'My Battles does not say when the dare was made: %', row; end if;
  if row->>'for' is not null or row->>'sent_at' is not null or row->>'sent_via' is not null or row->>'opened_at' is not null then
    raise exception 'a new dare already has tracker facts: %', row; end if;
  if tree_peek_invite(c)->>'for' is not null then raise exception 'a new invite is already for someone'; end if;

  -- Only the sender can say it went out.
  perform pg_temp.expect_error(format('select tree_invite_sent(%L, %L, %L)', c, gen_random_uuid(), 'MOM'), 'not in this match');

  -- It goes out with a name. The name is cleaned like a nickname.
  r := tree_invite_sent(c, ta, 'mom!! <3', null);
  if r->>'for' <> 'MOM 3' then raise exception 'the name was not cleaned like a nickname: %', r; end if;
  if r->>'sent_at' is null then raise exception 'the first send has no time: %', r; end if;
  if r->>'sent_via' is not null then raise exception 'a send with no channel got one: %', r; end if;
  select sent_at, resent_at into t1, t2 from tree_match_secrets where code = c;
  if t1 is null or t2 is not null then raise exception 'first send: sent_at %, resent_at %', t1, t2; end if;

  -- Picking a channel keeps the name and the first send time.
  r := tree_invite_sent(c, ta, null, 'text');
  if r->>'for' <> 'MOM 3' or r->>'sent_via' <> 'text' then raise exception 'the channel update lost something: %', r; end if;
  if (select sent_at from tree_match_secrets where code = c) <> t1 then raise exception 'the channel update moved the first send time'; end if;
  if (select resent_at from tree_match_secrets where code = c) is not null then raise exception 'a channel update counted as sending again'; end if;

  -- A channel the game doesn't have is ignored.
  r := tree_invite_sent(c, ta, null, 'fax');
  if r->>'sent_via' <> 'text' then raise exception 'an unknown channel was kept: %', r; end if;

  -- SEND AGAIN keeps the first time and adds the newest one; My Battles shows the newest.
  update tree_match_secrets set sent_at = sent_at - interval '2 days' where code = c;
  r := tree_invite_sent(c, ta, null, 'whatsapp', true);
  select sent_at, resent_at into t1, t2 from tree_match_secrets where code = c;
  if t2 is null or t2 <= t1 then raise exception 'sending again did not keep a newer time: % then %', t1, t2; end if;
  if (r->>'sent_at')::timestamptz <> t2 or r->>'sent_via' <> 'whatsapp' then raise exception 'the newest send is not what comes back: %', r; end if;

  -- A long name is cut to 16, the stand-in for "no name" is no name, and '' clears it.
  r := tree_invite_sent(c, ta, 'GRANDMA ROSE FROM NEXT DOOR', null);
  if r->>'for' <> 'GRANDMA ROSE FRO' then raise exception 'a long name was not cut to 16: %', r; end if;
  r := tree_invite_sent(c, ta, 'player', null);
  if r->>'for' is not null then raise exception 'PLAYER counted as a name: %', r; end if;
  r := tree_invite_sent(c, ta, 'NANA', null);
  r := tree_invite_sent(c, ta, '', null);
  if r->>'for' is not null then raise exception 'an empty name did not clear it: %', r; end if;
  r := tree_invite_sent(c, ta, 'MOM', null);

  -- The invite says who it is for.
  if tree_peek_invite(c)->>'for' <> 'MOM' then raise exception 'the invite does not say who it is for: %', tree_peek_invite(c); end if;

  -- Opening it: only the first time is kept, however the code is typed, and an unknown code is ignored.
  perform tree_invite_opened(c);
  select opened_at into o1 from tree_match_secrets where code = c;
  if o1 is null then raise exception 'the first open was not kept'; end if;
  update tree_match_secrets set opened_at = opened_at - interval '1 hour' where code = c;
  select opened_at into o1 from tree_match_secrets where code = c;
  perform tree_invite_opened(lower(c));
  if (select opened_at from tree_match_secrets where code = c) <> o1 then raise exception 'a second open moved the first open time'; end if;
  perform tree_invite_opened('NO-SUCH-CODE');
  -- Only that one time is kept: no count of opens, and nothing about who opened it.
  if exists (select 1 from information_schema.columns where table_name = 'tree_match_secrets' and column_name in ('opens', 'opened_by')) then
    raise exception 'the tracker keeps more about an open than when it first happened'; end if;

  -- None of this touches the battle itself: no new rev, no new updated_at, so nothing reorders and no push goes out.
  if (select rev from tree_matches where code = c) <> rev0 or (select updated_at from tree_matches where code = c) <> up0 then
    raise exception 'tracking a dare changed the battle (rev or updated_at)'; end if;

  -- My Battles, for the sender: the name, the newest send, how, and the first open.
  row := pg_temp.seat_row(aid, atok, c);
  if row->>'for' <> 'MOM' or row->>'sent_via' <> 'whatsapp' or (row->>'sent_at')::timestamptz <> t2 or (row->>'opened_at')::timestamptz <> o1 then
    raise exception 'My Battles has the wrong tracker facts for the sender: %', row; end if;

  -- The friend joins. The friend can't change the invite, and the friend's own row carries none of it.
  j := tree_join_match(c, 'BEA'); tb := (j->>'token')::uuid;
  perform tree_profile_seat_put(bid, btok, c, tb);
  perform pg_temp.expect_error(format('select tree_invite_sent(%L, %L, %L)', c, tb, 'ME'), 'Only the sender');
  row := pg_temp.seat_row(bid, btok, c);
  if row is null then raise exception 'the friend has no row for the battle'; end if;
  if row->>'for' is not null or row->>'sent_at' is not null or row->>'sent_via' is not null or row->>'opened_at' is not null then
    raise exception 'the friend''s row carries the sender''s tracker facts: %', row; end if;
  if pg_temp.seat_row(aid, atok, c)->>'for' <> 'MOM' then raise exception 'the sender lost the name after the friend joined'; end if;

  -- A dare that is joined before anyone reports an open never gets one: nothing is written once it is no longer open.
  perform tree_join_match(c2, 'BEA');
  perform tree_invite_opened(c2);
  if (select opened_at from tree_match_secrets where code = c2) is not null then raise exception 'an open was kept after the friend had joined'; end if;
end $$;

-- The game can call both; nobody can call them without the game's key.
do $$
begin
  if not has_function_privilege('anon', 'public.tree_invite_sent(text, uuid, text, text, boolean)', 'execute')
     or not has_function_privilege('anon', 'public.tree_invite_opened(text)', 'execute') then
    raise exception 'the game cannot call the dare tracker';
  end if;
end $$;
