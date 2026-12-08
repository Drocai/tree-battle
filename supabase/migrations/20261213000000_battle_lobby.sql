-- Tree Battle: battle anyone already in the game, not only by link (Dec 8).
--
-- A new player who opens the game on their own could not reach a friend who already plays (GIGI);
-- the only way in was a link, and two people texting each other links is where players get lost.
--
--   * tree_lobby: players who switched on "Let players find me". Only they show up in Find a player.
--     Each gets a random tag, so the list never hands out a player's id.
--   * tree_challenges: a battle sent straight to another player. The sender's match is the usual
--     friend match (seat A, decorated and ready); the other player gets it in their game, and as a push
--     notification if they turned those on, and joins it like an invite link.
--   * Players you have already battled can be challenged again whether or not they are in the lobby,
--     found through a match the two of you shared.
--
-- Additive: two new tables, five new functions, three notification helpers taught the new kind
-- ('challenge'), and the invite peek also tells how the sender battles (tree, Hanukkah or Kwanzaa). Tables are closed to the browser (row level security on, no grants); the browser only
-- calls these SECURITY DEFINER functions with the player id and device token it already holds.
-- Safe to run more than once.

create table if not exists public.tree_lobby (
  profile_id uuid primary key references public.tree_profiles(id) on delete cascade,
  tag        text not null unique,
  created_at timestamptz not null default now()
);

create table if not exists public.tree_challenges (
  code        text primary key references public.tree_matches(code) on delete cascade,
  from_id     uuid not null references public.tree_profiles(id) on delete cascade,
  to_id       uuid not null references public.tree_profiles(id) on delete cascade,
  created_at  timestamptz not null default now(),
  answer      text check (answer in ('yes', 'no')),
  answered_at timestamptz,
  check (from_id <> to_id)
);
create index if not exists tree_challenges_to_idx on public.tree_challenges (to_id, created_at desc);
create index if not exists tree_challenges_from_idx on public.tree_challenges (from_id, created_at desc);

alter table public.tree_lobby enable row level security;
alter table public.tree_challenges enable row level security;
revoke all on public.tree_lobby, public.tree_challenges from anon, authenticated;

-- A push notification for a battle sent straight to a player.
alter table public.tree_note_queue drop constraint if exists tree_note_queue_kind_check;
alter table public.tree_note_queue add constraint tree_note_queue_kind_check
  check (kind in ('turn', 'over', 'dare', 'rematch', 'nudge', 'challenge'));

create or replace function public.tree_note_group(p_kind text) returns text
language sql immutable set search_path = public as $$
  select case p_kind when 'turn' then 'turn' when 'over' then 'turn' when 'dare' then 'dare'
                     when 'rematch' then 'dare' when 'challenge' then 'dare' when 'nudge' then 'nudge' when 'advent' then 'advent' end
$$;

-- A challenge is worth a note only while it still waits for this player.
create or replace function public.tree_note_still_due(p_profile uuid, p_mkey text, p_kind text) returns boolean
language sql stable security definer set search_path = public as $$
  select case when p_kind in ('turn', 'nudge') then exists (
           select 1 from tree_profile_seats s join tree_matches m on m.code = s.code
            where s.profile_id = p_profile and 'm:' || s.code = p_mkey and m.over is null and m.turn = s.seat)
         when p_kind = 'challenge' then exists (
           select 1 from tree_challenges c join tree_matches m on m.code = c.code
            where c.to_id = p_profile and 'm:' || c.code = p_mkey and c.answer is null and m.b_name is null and m.over is null)
         else true end
$$;

-- The number on the app icon: battles where it is this player's move, and battles waiting for their answer.
create or replace function public.tree_note_badge(p_profile uuid) returns int
language sql stable security definer set search_path = public as $$
  select (select count(*)::int from tree_profile_seats s join tree_matches m on m.code = s.code
           where s.profile_id = p_profile and m.over is null and m.a_ready and m.b_ready and m.turn = s.seat)
       + (select count(*)::int from tree_challenges c join tree_matches m on m.code = c.code
           where c.to_id = p_profile and c.answer is distinct from 'no' and m.b_name is null and m.over is null
             and c.created_at > now() - interval '3 days')
$$;

-- Switch "Let players find me" on or off. A player needs a name before others can find them.
create or replace function public.tree_lobby_set(p_id uuid, p_token uuid, p_open boolean)
returns jsonb language plpgsql security definer set search_path = public as $$
declare p tree_profiles := tree_pf_auth(p_id, p_token);
begin
  if coalesce(p_open, false) then
    if tree_clean_name(p.name) = 'PLAYER' then raise exception 'Pick a name first, so your friends know it''s you'; end if;
    insert into tree_lobby (profile_id, tag) values (p.id, tree_pf_rand(10)) on conflict (profile_id) do nothing;
  else
    delete from tree_lobby where profile_id = p.id;
  end if;
  return jsonb_build_object('open', exists (select 1 from tree_lobby where profile_id = p.id));
end $$;

-- Who this player can battle: players they have battled before, and players who let others find them.
-- p_q: the start of a name (letters, numbers, spaces and . _ -). Each player shows once.
create or replace function public.tree_lobby_find(p_id uuid, p_token uuid, p_q text default null)
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  p tree_profiles := tree_pf_auth(p_id, p_token);
  q text := nullif(upper(left(regexp_replace(coalesce(p_q, ''), '[^A-Za-z0-9 ._-]', '', 'g'), 16)), '');
  known jsonb; players jsonb;
begin
  q := nullif(trim(q), '');
  -- Players this player has battled (they held the other seat in a match the friend joined), newest first.
  -- The other seat only: a player folded into another (itch.io hand-off) can hold the same seat twice.
  -- If the other seat is held by more than one profile, the one used most recently is the player.
  with opp as (
    select distinct on (s.code) o.profile_id, pr.name, s.code, m.updated_at
      from tree_profile_seats s
      join tree_profile_seats o on o.code = s.code and o.seat <> s.seat and o.profile_id <> s.profile_id
      join tree_matches m on m.code = s.code
      join tree_profiles pr on pr.id = o.profile_id
     where s.profile_id = p.id and m.b_name is not null
     order by s.code, pr.updated_at desc
  ), k as (
    select distinct on (profile_id) * from opp
     where q is null or upper(name) like q || '%'
     order by profile_id, updated_at desc
  )
  select coalesce(jsonb_agg(jsonb_build_object(
           'name', k.name, 'via', k.code, 'at', k.updated_at,
           'xp', coalesce((pr.data->'prefs'->>'xp')::bigint, (pr.data->>'xp')::bigint, 0),
           'wins', coalesce((pr.data->'prefs'->>'wins')::int, (pr.data->>'wins')::int, 0),
           'waiting', exists (select 1 from tree_challenges c join tree_matches m2 on m2.code = c.code
                               where c.from_id = p.id and c.to_id = k.profile_id and c.answer is distinct from 'no'
                                 and m2.b_name is null and m2.over is null and c.created_at > now() - interval '3 days'))
           order by k.updated_at desc), '[]'::jsonb)
    into known
    from (select * from k order by updated_at desc limit 12) k join tree_profiles pr on pr.id = k.profile_id;
  -- Players who let others find them (not this player, not anyone in the list above).
  select coalesce(jsonb_agg(jsonb_build_object(
           'name', x.name, 'tag', x.tag, 'at', x.updated_at, 'xp', x.xp, 'wins', x.wins,
           'waiting', exists (select 1 from tree_challenges c join tree_matches m2 on m2.code = c.code
                               where c.from_id = p.id and c.to_id = x.profile_id and c.answer is distinct from 'no'
                                 and m2.b_name is null and m2.over is null and c.created_at > now() - interval '3 days'))
           order by x.updated_at desc), '[]'::jsonb)
    into players
    from (select l.profile_id, l.tag, pr.name, pr.updated_at,
                 coalesce((pr.data->'prefs'->>'xp')::bigint, (pr.data->>'xp')::bigint, 0) as xp,
                 coalesce((pr.data->'prefs'->>'wins')::int, (pr.data->>'wins')::int, 0) as wins
            from tree_lobby l join tree_profiles pr on pr.id = l.profile_id
           where l.profile_id <> p.id and tree_clean_name(pr.name) <> 'PLAYER'
             and (q is null or upper(pr.name) like q || '%')
             and not exists (select 1 from tree_profile_seats s join tree_profile_seats o on o.code = s.code and o.seat <> s.seat
                              join tree_matches m on m.code = s.code
                              where s.profile_id = p.id and o.profile_id = l.profile_id and m.b_name is not null)
           order by pr.updated_at desc
           limit 20) x;
  return jsonb_build_object('open', exists (select 1 from tree_lobby where profile_id = p.id),
                            'known', known, 'players', players);
end $$;

-- Send a battle straight to a player. The sender has made and readied the match (seat A, nobody joined);
-- p_tag names a player from Find a player, p_via a match the two of them played before.
create or replace function public.tree_challenge(p_id uuid, p_token uuid, p_code text, p_seat_token uuid,
                                                 p_tag text default null, p_via text default null)
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  p tree_profiles := tree_pf_auth(p_id, p_token);
  v_code text := upper(trim(p_code)); v_via text := upper(trim(coalesce(p_via, '')));
  m tree_matches; target uuid; tname text;
begin
  if tree_seat(v_code, p_seat_token) <> 'A' then raise exception 'You are not in this match'; end if;
  select * into m from tree_matches where code = v_code for update;
  if m.b_name is not null or m.over is not null then raise exception 'That battle already started'; end if;
  if exists (select 1 from tree_challenges where code = v_code) then raise exception 'That battle was already sent'; end if;
  if p_tag is not null then
    select profile_id into target from tree_lobby where tag = p_tag;
  elsif v_via <> '' then
    select o.profile_id into target
      from tree_profile_seats s join tree_profile_seats o on o.code = s.code and o.seat <> s.seat and o.profile_id <> s.profile_id
      join tree_matches vm on vm.code = s.code join tree_profiles op on op.id = o.profile_id
     where s.profile_id = p.id and s.code = v_via and vm.b_name is not null
     order by op.updated_at desc
     limit 1;
  end if;
  if target is null then raise exception 'That player isn''t taking battles right now'; end if;
  if target = p.id then raise exception 'That''s you! Pick another player'; end if;
  -- Two sends at once (any codes) must not both slip under the limits: hold both players, always in the same order.
  perform pg_advisory_xact_lock(hashtext('tree_challenge:' || least(p.id, target)::text));
  perform pg_advisory_xact_lock(hashtext('tree_challenge:' || greatest(p.id, target)::text));
  select name into tname from tree_profiles where id = target;
  if exists (select 1 from tree_challenges c join tree_matches cm on cm.code = c.code
              where c.from_id = p.id and c.to_id = target and c.answer is distinct from 'no'
                and cm.b_name is null and cm.over is null and c.created_at > now() - interval '3 days') then
    raise exception 'You already sent % a battle. It''s waiting in MY BATTLES', tname;
  end if;
  if (select count(*) from tree_challenges where from_id = p.id and created_at > now() - interval '1 day') >= 20 then
    raise exception 'That''s a lot of battles today. Try again tomorrow';
  end if;
  if (select count(*) from tree_challenges c join tree_matches cm on cm.code = c.code
       where c.to_id = target and c.answer is distinct from 'no' and cm.b_name is null and cm.over is null
         and c.created_at > now() - interval '3 days') >= 10 then
    raise exception '% has a lot of battles waiting. Try again later', tname;
  end if;
  insert into tree_challenges (code, from_id, to_id) values (v_code, p.id, target);
  -- A push notification, if one of their phones takes battle invites.
  insert into tree_note_queue (profile_id, mkey, kind, who, due_at)
  select target, 'm:' || v_code, 'challenge', left(m.a_name, 16), now()
   where exists (select 1 from tree_note_subs n where n.profile_id = target
                  and coalesce((n.kinds->>tree_note_group('challenge'))::boolean, true))
  on conflict (profile_id, mkey) do update
    set kind = excluded.kind, who = excluded.who, won = null, due_at = excluded.due_at, created_at = now(), for_sub = null;
  return jsonb_build_object('ok', true, 'to', tname);
end $$;

-- Battles sent to this player that still wait for them ('in'), and the ones they sent in the last 3 days ('out').
-- A battle they tapped BATTLE on stays in 'in' until they have joined it, so closing the invite never loses it.
create or replace function public.tree_challenges_mine(p_id uuid, p_token uuid)
returns jsonb language plpgsql security definer set search_path = public as $$
declare p tree_profiles := tree_pf_auth(p_id, p_token);
begin
  return jsonb_build_object(
    'in', coalesce((
      select jsonb_agg(jsonb_build_object('code', c.code, 'from', m.a_name, 'theme', m.a_theme, 'at', c.created_at)
             order by c.created_at desc)
        from tree_challenges c join tree_matches m on m.code = c.code
       where c.to_id = p.id and c.answer is distinct from 'no' and m.b_name is null and m.over is null
         and c.created_at > now() - interval '3 days'), '[]'::jsonb),
    'out', coalesce((
      select jsonb_agg(jsonb_build_object('code', c.code, 'to', pr.name, 'answer', c.answer,
                                          'joined', m.b_name is not null, 'at', c.created_at)
             order by c.created_at desc)
        from tree_challenges c join tree_matches m on m.code = c.code join tree_profiles pr on pr.id = c.to_id
       where c.from_id = p.id and c.created_at > now() - interval '3 days'), '[]'::jsonb));
end $$;

-- Take a battle (then the game joins it like an invite link) or say not now.
create or replace function public.tree_challenge_answer(p_id uuid, p_token uuid, p_code text, p_yes boolean)
returns jsonb language plpgsql security definer set search_path = public as $$
declare p tree_profiles := tree_pf_auth(p_id, p_token); c tree_challenges; m tree_matches; v_code text := upper(trim(p_code));
begin
  select * into c from tree_challenges where code = v_code and to_id = p.id for update;
  if not found then raise exception 'That battle is gone'; end if;
  select * into m from tree_matches where code = v_code;
  if coalesce(p_yes, false) and (m.b_name is not null or m.over is not null) then raise exception 'That battle already started'; end if;
  -- While nobody has joined, the newest answer counts: BATTLE then Not now, or Not now then BATTLE.
  if c.answer is null or (m.b_name is null and m.over is null) then
    update tree_challenges set answer = case when coalesce(p_yes, false) then 'yes' else 'no' end, answered_at = now()
     where code = v_code;
  end if;
  delete from tree_note_queue where profile_id = p.id and mkey = 'm:' || v_code and kind = 'challenge';
  return jsonb_build_object('code', v_code, 'yes', coalesce(p_yes, false), 'from', m.a_name);
end $$;

-- The invite tells the friend how the sender battles (tree, Hanukkah or Kwanzaa), so the card can show it
-- next to their own pick. Otherwise the same as before.
create or replace function public.tree_peek_invite(p_code text)
returns jsonb language plpgsql stable security definer set search_path = public as $$
declare v_code text := upper(trim(p_code)); m tree_matches; sec tree_match_secrets;
begin
  select * into m from tree_matches where code = v_code;
  if not found then raise exception 'No match with that code'; end if;
  select * into sec from tree_match_secrets where code = v_code;
  return jsonb_build_object('code', m.code, 'from', m.a_name, 'style', sec.invite_style, 'note', sec.invite_note,
                            'loaded', sec.a_opening is not null, 'gift', 'blaster',
                            'open', m.b_name is null and m.over is null, 'theme', m.a_theme);
end $$;

revoke all on function public.tree_lobby_set(uuid, uuid, boolean), public.tree_lobby_find(uuid, uuid, text),
  public.tree_challenge(uuid, uuid, text, uuid, text, text), public.tree_challenges_mine(uuid, uuid),
  public.tree_challenge_answer(uuid, uuid, text, boolean) from public;
grant execute on function public.tree_lobby_set(uuid, uuid, boolean), public.tree_lobby_find(uuid, uuid, text),
  public.tree_challenge(uuid, uuid, text, uuid, text, text), public.tree_challenges_mine(uuid, uuid),
  public.tree_challenge_answer(uuid, uuid, text, boolean) to anon, authenticated;
