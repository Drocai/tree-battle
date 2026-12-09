-- Tree Battle brings players back by itself (Dec 9 2026, D RoC: "Build all three").
--
-- New push notifications, inside the same rules as every other one (8 AM to 11 PM on the phone's clock,
-- 15 a day, 2 minutes apart, one per battle, nothing the player has already seen, each kind switchable):
--   * Hits on your tree. The usual "your turn" now says what the friend's turn did ("GIGI hit your tree
--     3 times and knocked off your star"). If a friend stops partway through their turn, the hits so far
--     go out on their own after 3 minutes, so a half-played turn still brings the player back.
--   * Passed on the Tinsel Trail. When a friend clears more Tinsel Trail levels than you, you hear about
--     it once ("GIGI passed you on the Tinsel Trail"). Friends are players you have battled.
--   * A quiet battle. When a battle has sat a whole day on a player's move, they get one nudge a day,
--     three at most, unless they opened the game in the last 6 hours.
-- And tree_friends: the friends board (each friend's Tinsel Trail spot, level, wins, and the battles
-- the two of you have open). It names only players this player has battled.
--
-- Additive: new queue columns, one new table, one new trigger on tree_profiles, new kinds, and the
-- notes functions taught them. Nothing about a battle changes. Every trigger here swallows its own
-- errors, so it can never break a move or a save. Safe to run more than once.

alter table public.tree_note_queue add column if not exists hits int not null default 0;
alter table public.tree_note_queue add column if not exists lost int not null default 0;
alter table public.tree_note_queue add column if not exists best text;   -- best decoration knocked off: top, lig, gar or orn
alter table public.tree_note_queue add column if not exists info jsonb;  -- hit: {th} the tree's look; pass: {lv, my}

alter table public.tree_note_queue drop constraint if exists tree_note_queue_kind_check;
alter table public.tree_note_queue add constraint tree_note_queue_kind_check
  check (kind in ('turn', 'over', 'dare', 'rematch', 'nudge', 'challenge', 'remind', 'hit', 'pass', 'quiet'));

-- One row per quiet stretch of a battle and player: how many quiet-battle nudges went out for it.
create table if not exists public.tree_note_quiet (
  code       text not null references public.tree_matches(code) on delete cascade,
  profile_id uuid not null references public.tree_profiles(id) on delete cascade,
  since      timestamptz not null,   -- the battle's last change when this quiet stretch began
  n          int not null default 0,
  last_at    timestamptz,
  primary key (code, profile_id)
);
alter table public.tree_note_quiet enable row level security;
revoke all on public.tree_note_quiet from anon, authenticated;

create or replace function public.tree_note_group(p_kind text) returns text
language sql immutable set search_path = public as $$
  select case p_kind when 'turn' then 'turn' when 'remind' then 'turn' when 'over' then 'turn' when 'hit' then 'turn'
                     when 'quiet' then 'turn' when 'dare' then 'dare' when 'rematch' then 'dare' when 'challenge' then 'dare'
                     when 'nudge' then 'nudge' when 'advent' then 'advent' when 'pass' then 'friends' end
$$;

create or replace function public.tree_note_clean_kinds(p jsonb) returns jsonb
language sql immutable set search_path = public as $$
  select jsonb_build_object(
    'turn',    coalesce((p->>'turn')::boolean, true),
    'dare',    coalesce((p->>'dare')::boolean, true),
    'nudge',   coalesce((p->>'nudge')::boolean, true),
    'advent',  coalesce((p->>'advent')::boolean, true),
    'friends', coalesce((p->>'friends')::boolean, true))
$$;

create or replace function public.tree_note_still_due(p_profile uuid, p_mkey text, p_kind text) returns boolean
language sql stable security definer set search_path = public as $$
  select case when p_kind in ('turn', 'nudge', 'remind', 'quiet') then exists (
           select 1 from tree_profile_seats s join tree_matches m on m.code = s.code
            where s.profile_id = p_profile and 'm:' || s.code = p_mkey and m.over is null and m.turn = s.seat)
         when p_kind = 'hit' then exists (
           select 1 from tree_profile_seats s join tree_matches m on m.code = s.code
            where s.profile_id = p_profile and 'm:' || s.code = p_mkey and m.over is null)
         when p_kind = 'challenge' then exists (
           select 1 from tree_challenges c join tree_matches m on m.code = c.code
            where c.to_id = p_profile and 'm:' || c.code = p_mkey and c.answer is null and m.b_name is null and m.over is null)
         else true end
$$;

-- How many Tinsel Trail levels a saved trail string has cleared ("3321|0" is 4).
create or replace function public.tree_trail_cleared(p text) returns int
language sql immutable set search_path = public as $$
  select case when p ~ '^[1-3]{0,60}\|[0-9]{1,2}$' then least(30, length(split_part(p, '|', 1))) else 0 end
$$;
create or replace function public.tree_trail_stars(p text) returns int
language sql immutable set search_path = public as $$
  select case when p ~ '^[1-3]{0,60}\|[0-9]{1,2}$'
              then coalesce((select sum(d::int) from regexp_split_to_table(left(split_part(p, '|', 1), 30), '') d where d <> ''), 0)::int
              else 0 end
$$;

-- Which decorations the new hits knocked all the way off: {"lost": n, "best": "top"|"lig"|"gar"|"orn"}.
create or replace function public.tree_note_knocked(p_pieces jsonb, p_old jsonb, p_new jsonb) returns jsonb
language plpgsql immutable set search_path = public as $$
declare
  hit_all text[]; hit_new text[]; pc jsonb; len int; r int; c int; v boolean; i int; cells text[];
  lost int := 0; best text; rank_of jsonb := '{"top":4,"lig":3,"gar":2,"orn":1}';
begin
  if p_pieces is null or jsonb_typeof(p_pieces) <> 'array' or p_new is null or jsonb_typeof(p_new) <> 'array' then
    return jsonb_build_object('lost', 0);
  end if;
  select coalesce(array_agg(x->>'k'), '{}') into hit_all from jsonb_array_elements(p_new) x where (x->>'hit')::boolean;
  select coalesce(array_agg(x->>'k'), '{}') into hit_new
    from jsonb_array_elements(p_new) with ordinality t(x, i)
   where t.i > coalesce(case when jsonb_typeof(p_old) = 'array' then jsonb_array_length(p_old) end, 0) and (x->>'hit')::boolean;
  if cardinality(hit_new) = 0 then return jsonb_build_object('lost', 0); end if;
  for pc in select value from jsonb_array_elements(p_pieces) loop
    len := case pc->>'type' when 'top' then 4 when 'lig' then 3 when 'gar' then 2 when 'orn' then 1 end;
    continue when len is null;
    r := (pc->>'r')::int; c := (pc->>'c')::int; v := coalesce((pc->>'vert')::boolean, false);
    cells := '{}';
    for i in 0 .. len - 1 loop
      cells := cells || ((r + case when v then i else 0 end) || ',' || (c + case when v then 0 else i end));
    end loop;
    if cells && hit_new and cells <@ hit_all then
      lost := lost + 1;
      if best is null or (rank_of->>(pc->>'type'))::int > (rank_of->>best)::int then best := pc->>'type'; end if;
    end if;
  end loop;
  return jsonb_strip_nulls(jsonb_build_object('lost', lost, 'best', best));
end $$;

-- Hits on a player's tree during the other player's turn. They add up on that battle's queue row,
-- which waits 3 minutes after the latest hit (10 at most): if the turn ends first, the turn note
-- carries them instead ("GIGI hit your tree 3 times. Your move!").
create or replace function public.tree_note_hit(p_code text, p_seat text, p_who text, p_hits int, p_lost int, p_best text, p_theme text)
returns void language plpgsql security definer set search_path = public as $$
begin
  insert into tree_note_queue as q (profile_id, mkey, kind, who, due_at, hits, lost, best, info)
  select s.profile_id, 'm:' || p_code, 'hit', left(p_who, 16), now() + interval '3 minutes', greatest(0, p_hits), greatest(0, p_lost),
         p_best, jsonb_build_object('th', coalesce(p_theme, 'tree'))
    from tree_profile_seats s
   where s.code = p_code and s.seat = p_seat
     and exists (select 1 from tree_note_subs n where n.profile_id = s.profile_id
                  and coalesce((n.kinds->>'turn')::boolean, true))
  on conflict (profile_id, mkey) do update
    set kind = 'hit', who = excluded.who, info = excluded.info, for_sub = null,
        hits = case when q.kind = 'hit' then q.hits else 0 end + excluded.hits,
        lost = case when q.kind = 'hit' then q.lost else 0 end + excluded.lost,
        best = case when q.kind <> 'hit' or q.best is null then excluded.best
                    when excluded.best is null then q.best
                    when (('{"top":4,"lig":3,"gar":2,"orn":1}'::jsonb)->>excluded.best)::int > (('{"top":4,"lig":3,"gar":2,"orn":1}'::jsonb)->>q.best)::int then excluded.best
                    else q.best end,
        due_at = case when q.kind = 'hit' then least(q.created_at + interval '10 minutes', excluded.due_at) else excluded.due_at end,
        created_at = case when q.kind = 'hit' then q.created_at else now() end;
end $$;

-- Reads every match change. Columns are read through jsonb so a missing column never breaks it.
create or replace function public.tree_note_on_match() returns trigger
language plpgsql security definer set search_path = public as $$
declare
  o jsonb := to_jsonb(old); n jsonb := to_jsonb(new);
  mover text; other text; name_of jsonb; thrower text; victim text; dh int; kn jsonb; sec jsonb;
begin
  name_of := jsonb_build_object('A', n->>'a_name', 'B', coalesce(n->>'b_name', 'YOUR FRIEND'));
  -- Hits on a tree: whoever's turn it was threw, and the other tree took them.
  begin
    if coalesce(jsonb_typeof(o->'over'), 'null') = 'null' and o->>'turn' in ('A', 'B') then
      thrower := o->>'turn'; victim := case when thrower = 'A' then 'B' else 'A' end;
      dh := coalesce((n->>(lower(thrower) || '_hits'))::int, 0) - coalesce((o->>(lower(thrower) || '_hits'))::int, 0);
      if dh > 0 then
        select to_jsonb(x) into sec from tree_match_secrets x where x.code = new.code;
        kn := tree_note_knocked(sec->(lower(victim) || '_pieces'), o->(lower(thrower) || '_shots'), n->(lower(thrower) || '_shots'));
        perform tree_note_hit(new.code, victim, name_of->>thrower, dh, coalesce((kn->>'lost')::int, 0), kn->>'best', n->>(lower(victim) || '_theme'));
      end if;
    end if;
  exception when others then
    raise warning 'tree notes: skipped hits for match % (%)', new.code, sqlerrm;
  end;
  -- Their dare was taken: the friend joined.
  if o->>'b_name' is null and n->>'b_name' is not null then
    perform tree_note_put(new.code, 'A', 'dare', n->>'b_name', 30);
  end if;
  -- Battle over: the player who didn't make the last move hears how it ended.
  -- (to_jsonb turns an empty column into JSON null, so "empty" is checked with jsonb_typeof.)
  if coalesce(jsonb_typeof(o->'over'), 'null') = 'null' and jsonb_typeof(n->'over') = 'object' then
    mover := o->>'turn';
    other := case when mover = 'A' then 'B' else 'A' end;
    perform tree_note_drop(new.code, mover);
    perform tree_note_put(new.code, other, 'over', name_of->>mover, 60, (n->'over'->>'winner') = other);
  -- A turn passed (or the battle just started): the player whose turn it is now.
  elsif coalesce(jsonb_typeof(n->'over'), 'null') = 'null' and coalesce((n->>'a_ready')::boolean, false) and coalesce((n->>'b_ready')::boolean, false)
        and (o->>'turn' is distinct from n->>'turn'
             or not (coalesce((o->>'a_ready')::boolean, false) and coalesce((o->>'b_ready')::boolean, false))) then
    other := n->>'turn';
    mover := case when other = 'A' then 'B' else 'A' end;
    perform tree_note_drop(new.code, mover);
    perform tree_note_put(new.code, other, 'turn', name_of->>mover, 60);
  end if;
  -- A nudge: A nudged B, or B nudged A.
  if coalesce((n->>'a_nudges')::int, 0) > coalesce((o->>'a_nudges')::int, 0) then
    perform tree_note_put(new.code, 'B', 'nudge', name_of->>'A', 0);
  elsif coalesce((n->>'b_nudges')::int, 0) > coalesce((o->>'b_nudges')::int, 0) then
    perform tree_note_put(new.code, 'A', 'nudge', name_of->>'B', 0);
  end if;
  -- A rematch was offered: the other player.
  if o->>'next_by' is null and n->>'next_by' in ('A', 'B') then
    other := case when n->>'next_by' = 'A' then 'B' else 'A' end;
    perform tree_note_put(new.code, other, 'rematch', name_of->>(n->>'next_by'), 30);
  end if;
  return null;
exception when others then
  raise warning 'tree notes: skipped a note for match % (%)', new.code, sqlerrm;
  return null;
end $$;

-- Players this player has battled (they held the other seat in a joined match), with when they last played.
create or replace function public.tree_friend_ids(p_profile uuid) returns table (profile_id uuid, last_at timestamptz, via text)
language sql stable security definer set search_path = public as $$
  select distinct on (o.profile_id) o.profile_id, m.updated_at, m.code
    from tree_profile_seats s
    join tree_profile_seats o on o.code = s.code and o.seat <> s.seat and o.profile_id <> s.profile_id
    join tree_matches m on m.code = s.code
   where s.profile_id = p_profile and m.b_name is not null and m.updated_at > now() - interval '60 days'
   order by o.profile_id, m.updated_at desc
$$;

-- A player cleared more Tinsel Trail levels: every friend they just passed hears about it once.
create or replace function public.tree_note_on_profile() returns trigger
language plpgsql security definer set search_path = public as $$
declare oc int; nc int;
begin
  oc := tree_trail_cleared(old.data->'prefs'->>'trail');
  nc := tree_trail_cleared(new.data->'prefs'->>'trail');
  if nc <= oc or tree_clean_name(new.name) = 'PLAYER' then return null; end if;
  insert into tree_note_queue as q (profile_id, mkey, kind, who, due_at, info)
  select f.profile_id, 'p:' || new.id, 'pass', left(new.name, 16), now() + interval '2 minutes',
         jsonb_build_object('lv', nc, 'my', tree_trail_cleared(pr.data->'prefs'->>'trail'))
    from tree_friend_ids(new.id) f join tree_profiles pr on pr.id = f.profile_id
   where tree_trail_cleared(pr.data->'prefs'->>'trail') >= oc and tree_trail_cleared(pr.data->'prefs'->>'trail') < nc
     and exists (select 1 from tree_note_subs n where n.profile_id = f.profile_id
                  and coalesce((n.kinds->>'friends')::boolean, true))
  on conflict (profile_id, mkey) do update
    set kind = 'pass', who = excluded.who, info = excluded.info, due_at = excluded.due_at, created_at = now(), for_sub = null;
  return null;
exception when others then
  raise warning 'tree notes: skipped a trail note for player % (%)', new.id, sqlerrm;
  return null;
end $$;

drop trigger if exists tree_profiles_notes on public.tree_profiles;
create trigger tree_profiles_notes after update of data on public.tree_profiles
  for each row when (old.data->'prefs'->>'trail' is distinct from new.data->'prefs'->>'trail')
  execute function public.tree_note_on_profile();

-- Battles that sat a whole day on a player's move: one nudge a day, three at most per quiet stretch.
-- Skipped for a player who opened the game in the last 6 hours (they saw it and chose to wait).
create or replace function public.tree_note_quiet_scan(p_now timestamptz default now()) returns int
language plpgsql security definer set search_path = public as $$
declare r record; k int := 0;
begin
  for r in
    select m.code, s.profile_id, m.updated_at,
           case when m.turn = 'A' then coalesce(m.b_name, 'YOUR FRIEND') else m.a_name end as who, z.since, z.n, z.last_at
      from tree_matches m
      join tree_profile_seats s on s.code = m.code and s.seat = m.turn
      left join tree_note_quiet z on z.code = m.code and z.profile_id = s.profile_id
     where m.over is null and m.a_ready and m.b_ready and m.b_name is not null
       and m.updated_at <= p_now - interval '24 hours' and m.updated_at > p_now - interval '7 days'
       and (z.code is null or z.since is distinct from m.updated_at or (z.n < 3 and z.last_at <= p_now - interval '23 hours'))
       and exists (select 1 from tree_note_subs ns where ns.profile_id = s.profile_id and coalesce((ns.kinds->>'turn')::boolean, true))
       and not exists (select 1 from tree_note_subs ns where ns.profile_id = s.profile_id and ns.seen_at > p_now - interval '6 hours')
       and not exists (select 1 from tree_note_queue q where q.profile_id = s.profile_id and q.mkey = 'm:' || m.code)
     limit 500
  loop
    insert into tree_note_queue (profile_id, mkey, kind, who, due_at, created_at)
    values (r.profile_id, 'm:' || r.code, 'quiet', left(r.who, 16), p_now, p_now)
    on conflict (profile_id, mkey) do nothing;
    insert into tree_note_quiet (code, profile_id, since, n, last_at) values (r.code, r.profile_id, r.updated_at, 1, p_now)
    on conflict (code, profile_id) do update
      set n = case when tree_note_quiet.since is distinct from excluded.since then 1 else tree_note_quiet.n + 1 end,
          since = excluded.since, last_at = excluded.last_at;
    k := k + 1;
  end loop;
  delete from tree_note_quiet where last_at < p_now - interval '14 days';
  return k;
end $$;

-- For the sender only (service role): the notes to send now, one per phone, already filtered.
create or replace function public.tree_note_claim(p_limit int default 300, p_now timestamptz default now())
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  s record; loc timestamp; items jsonb; it jsonb; out jsonb := '[]'::jsonb; n int := 0; badge int;
  sent jsonb := '[]'::jsonb; adv_day int; adv_opened int; adv_keys int; one jsonb; seen_any timestamptz; adv_sent boolean;
begin
  -- One claim at a time: an overlapping run gets nothing, so a note is never sent twice
  -- and the spacing and daily count always see the latest values.
  if not pg_try_advisory_xact_lock(hashtext('tree_note_claim')) then return '[]'::jsonb; end if;
  delete from tree_note_queue where created_at < p_now - interval '3 days';
  -- A reminder or quiet-battle nudge for a turn the player has since taken (on any device) is dropped,
  -- and so are hits on a battle that has ended.
  delete from tree_note_queue q where q.kind in ('remind', 'quiet', 'hit') and q.due_at <= p_now and not tree_note_still_due(q.profile_id, q.mkey, q.kind);
  -- Battles that went quiet for a day.
  begin
    perform tree_note_quiet_scan(p_now);
  exception when others then
    raise warning 'tree notes: quiet-battle check skipped (%)', sqlerrm;
  end;
  -- Only phones that may get a note right now are picked, so the limit is never used up
  -- by phones that are in quiet hours, at their cap, just notified, or have nothing due.
  for s in
    select ns.*, tree_note_local(p_now, ns.tz, ns.utc_off) as loc
      from tree_note_subs ns
     where extract(hour from tree_note_local(p_now, ns.tz, ns.utc_off)) between 8 and 22
       and (ns.last_push_at is null or ns.last_push_at <= p_now - interval '2 minutes')
       and (ns.day is distinct from tree_note_local(p_now, ns.tz, ns.utc_off)::date or ns.day_count < 15)
       and (exists (select 1 from tree_note_queue q where q.profile_id = ns.profile_id and q.due_at <= p_now
                      and (q.for_sub is null or q.for_sub = ns.id))
            or (coalesce((ns.kinds->>'advent')::boolean, true)
                and ns.advent_day is distinct from tree_note_local(p_now, ns.tz, ns.utc_off)::date
                and extract(month from tree_note_local(p_now, ns.tz, ns.utc_off)) = 12
                and extract(day from tree_note_local(p_now, ns.tz, ns.utc_off)) between 1 and 24
                and extract(hour from tree_note_local(p_now, ns.tz, ns.utc_off)) >= 10))
     order by ns.last_push_at nulls first
     limit greatest(1, least(p_limit, 1000))
  loop
    loc := s.loc;
    if s.day is distinct from loc::date then s.day := loc::date; s.day_count := 0; end if;
    select max(x.seen_at) into seen_any from tree_note_subs x where x.profile_id = s.profile_id;
    -- Match notes due for this player that they haven't seen since, and this phone wants.
    adv_sent := false;
    select coalesce(jsonb_agg(jsonb_strip_nulls(jsonb_build_object('k', q.kind, 'w', q.who, 'won', q.won, 'm', q.mkey, 'c', q.created_at,
                     'h', nullif(q.hits, 0), 'l', nullif(q.lost, 0), 'b', q.best, 'i', q.info)) order by q.created_at desc), '[]'::jsonb)
      into items
      from tree_note_queue q
     where q.profile_id = s.profile_id and q.due_at <= p_now and q.created_at > seen_any
       and (q.for_sub is null or q.for_sub = s.id)
       and coalesce((s.kinds->>tree_note_group(q.kind))::boolean, true)
       and (q.kind not in ('remind', 'quiet') or tree_note_still_due(s.profile_id, q.mkey, 'turn'))
       and (q.kind <> 'hit' or tree_note_still_due(s.profile_id, q.mkey, 'hit'));
    -- The Advent door: Dec 1 to 24, from 10:00, once a day, only if today's door is still shut.
    if coalesce((s.kinds->>'advent')::boolean, true) and s.advent_day is distinct from loc::date
       and extract(month from loc) = 12 and extract(day from loc) between 1 and 24 and extract(hour from loc) >= 10 then
      select coalesce((data->'advent'->>'opened')::int, 0), coalesce((data->'advent'->>'keys')::int, 0)
        into adv_opened, adv_keys from tree_profiles where id = s.profile_id;
      adv_day := extract(day from loc)::int;
      -- Ready only as the game counts it: a shut door for today and a key to open it.
      if adv_opened < adv_day and adv_keys > 0 then
        items := items || jsonb_build_array(jsonb_build_object('k', 'advent', 'd', adv_day));
        adv_sent := true;
      end if;
      update tree_note_subs set advent_day = loc::date where id = s.id;
    end if;
    continue when jsonb_array_length(items) = 0;
    badge := tree_note_badge(s.profile_id);
    if jsonb_array_length(items) = 1 then
      it := items->0;
      one := jsonb_strip_nulls(jsonb_build_object('k', case when it->>'k' = 'remind' then 'turn' else it->>'k' end,
               'r', case when it->>'k' = 'remind' then 1 end, 'w', it->>'w', 'won', it->'won', 'd', it->'d', 'n', badge,
               -- what the friend's turn did to this player's tree (a turn or hits on their own)
               'h', case when it->>'k' in ('turn', 'hit') then it->'h' end,
               'l', case when it->>'k' in ('turn', 'hit') then it->'l' end,
               'b', case when it->>'k' in ('turn', 'hit') then it->'b' end,
               'th', case when it->>'k' in ('turn', 'hit') and it ? 'h' then it->'i'->'th' end,
               -- passed on the Tinsel Trail: the friend's levels cleared, and this player's
               'lv', case when it->>'k' = 'pass' then it->'i'->'lv' end,
               'my', case when it->>'k' = 'pass' then it->'i'->'my' end,
               't', case when it->>'k' = 'advent' then 'advent' when it->>'k' = 'pass' then 'friends'
                         else 'm' || substr(md5(it->>'m'), 1, 12) end));
    else
      one := jsonb_build_object('k', 'many', 'c', jsonb_array_length(items), 'n', badge, 't', 'many');
    end if;
    -- 'back' is what the sender returns if delivery fails for a while (tree_note_back), so nothing is lost.
    out := out || jsonb_build_array(jsonb_build_object('id', s.id, 'endpoint', s.endpoint, 'p256dh', s.p256dh, 'auth', s.auth, 'payload', one,
      'back', jsonb_build_object('profile', s.profile_id, 'prev', s.last_push_at, 'advent', adv_sent,
        'items', (select coalesce(jsonb_agg(x - 'd'), '[]'::jsonb) from jsonb_array_elements(items) x where x->>'k' <> 'advent'))));
    update tree_note_subs set last_push_at = p_now, day = s.day, day_count = s.day_count + 1 where id = s.id;
    sent := sent || (select coalesce(jsonb_agg(jsonb_build_object('p', s.profile_id, 'm', x->>'m', 'k', x->>'k')), '[]'::jsonb) from jsonb_array_elements(items) x where x ? 'm');
    n := n + 1;
  end loop;
  -- A turn that went out comes back once, 3 hours later, as a reminder: only if the player has not
  -- opened the game (tree_note_seen clears the queue) or moved (tree_note_drop) by then.
  update tree_note_queue q set kind = 'remind', due_at = p_now + interval '3 hours', for_sub = null, hits = 0, lost = 0, best = null, info = null
    from jsonb_array_elements(sent) e
   where q.profile_id = (e->>'p')::uuid and q.mkey = e->>'m' and e->>'k' = 'turn' and q.kind = 'turn' and q.due_at <= p_now;
  -- A quiet-battle nudge counts its day from when it went out, not when it was queued (one queued in
  -- quiet hours goes at 8 AM, and the next waits until 8 AM the day after, never the same evening).
  update tree_note_quiet z set last_at = p_now
    from jsonb_array_elements(sent) e
   where e->>'k' = 'quiet' and z.profile_id = (e->>'p')::uuid and 'm:' || z.code = e->>'m';
  -- Only the notes that went into a message leave the queue; a kind no phone took stays for one that wants it.
  delete from tree_note_queue q using jsonb_array_elements(sent) e
   where q.profile_id = (e->>'p')::uuid and q.mkey = e->>'m' and q.due_at <= p_now;
  return out;
end $$;

-- For the sender: a message the push service could not take just now goes back in the queue for that
-- phone alone, with what it said (hits, decorations, Tinsel Trail levels), so the retry reads the same.
create or replace function public.tree_note_back(p_rows jsonb) returns jsonb
language plpgsql security definer set search_path = public as $$
declare r jsonb; it jsonb; n int := 0; prof uuid; seen_any timestamptz; made timestamptz;
begin
  for r in select value from jsonb_array_elements(coalesce(p_rows, '[]'::jsonb)) loop
    update tree_note_subs set last_push_at = nullif(r->'back'->>'prev', '')::timestamptz, day_count = greatest(0, day_count - 1),
           advent_day = case when coalesce((r->'back'->>'advent')::boolean, false) then null else advent_day end
     where id = (r->>'id')::uuid;
    prof := (r->'back'->>'profile')::uuid;
    select max(x.seen_at) into seen_any from tree_note_subs x where x.profile_id = prof;
    for it in select value from jsonb_array_elements(coalesce(r->'back'->'items', '[]'::jsonb)) loop
      made := nullif(it->>'c', '')::timestamptz;
      continue when made is null or made <= coalesce(seen_any, '-infinity'::timestamptz);   -- seen since
      continue when made < now() - interval '3 days';
      continue when not tree_note_still_due(prof, it->>'m', it->>'k');                        -- a later move made it stale
      insert into tree_note_queue (profile_id, mkey, kind, who, won, due_at, created_at, for_sub, hits, lost, best, info)
      values (prof, it->>'m', it->>'k', it->>'w', (it->>'won')::boolean, now(), made, (r->>'id')::uuid,
              coalesce((it->>'h')::int, 0), coalesce((it->>'l')::int, 0), it->>'b', it->'i')
      -- The claim already turned a sent turn into its 3-hour reminder: a turn that failed to send goes back
      -- to being a turn for that phone now. Otherwise both phones failed on the same note: both try again.
      on conflict (profile_id, mkey) do update
        set kind = case when tree_note_queue.kind = 'remind' and excluded.kind = 'turn' then 'turn' else tree_note_queue.kind end,
            due_at = case when tree_note_queue.kind = 'remind' and excluded.kind = 'turn' then excluded.due_at else tree_note_queue.due_at end,
            hits = case when tree_note_queue.kind = 'remind' and excluded.kind = 'turn' then excluded.hits else tree_note_queue.hits end,
            lost = case when tree_note_queue.kind = 'remind' and excluded.kind = 'turn' then excluded.lost else tree_note_queue.lost end,
            best = case when tree_note_queue.kind = 'remind' and excluded.kind = 'turn' then excluded.best else tree_note_queue.best end,
            info = case when tree_note_queue.kind = 'remind' and excluded.kind = 'turn' then excluded.info else tree_note_queue.info end,
            for_sub = case when tree_note_queue.kind = 'remind' and excluded.kind = 'turn' then excluded.for_sub end
        where tree_note_queue.created_at = excluded.created_at
          and ((tree_note_queue.kind = 'remind' and excluded.kind = 'turn') or tree_note_queue.for_sub is distinct from excluded.for_sub);
      -- (a newer event on that match already replaced it: nothing to do)
    end loop;
    n := n + 1;
  end loop;
  return jsonb_build_object('back', n);
exception when foreign_key_violation then
  return jsonb_build_object('back', n, 'note', 'a player was removed');
end $$;

-- The friends board: everyone this player has battled, with their Tinsel Trail spot, level and wins,
-- and the battles the two of them have open. Names only players this player has battled; no ids.
create or replace function public.tree_friends(p_id uuid, p_token uuid) returns jsonb
language plpgsql security definer set search_path = public as $$
declare p tree_profiles := tree_pf_auth(p_id, p_token); friends jsonb;
begin
  select coalesce(jsonb_agg(z.x order by (z.x->>'mine')::int desc, (z.x->>'open')::int desc, (z.x->>'trail')::int desc, z.x->>'at' desc), '[]'::jsonb)
    into friends
    from (
      select jsonb_build_object(
               'name', pr.name,
               'trail', tree_trail_cleared(pr.data->'prefs'->>'trail'),
               'stars', tree_trail_stars(pr.data->'prefs'->>'trail'),
               'xp', coalesce((pr.data->'prefs'->>'xp')::bigint, 0),
               'wins', coalesce((pr.data->'prefs'->>'wins')::int, 0),
               'at', f.last_at, 'via', f.via,
               'open', jsonb_array_length(bb.battles), 'mine', bb.mine, 'battles', bb.battles) as x
        from (select * from tree_friend_ids(p.id) order by last_at desc limit 30) f
        join tree_profiles pr on pr.id = f.profile_id
        cross join lateral (
          select coalesce(jsonb_agg(jsonb_build_object('code', b.code, 'st', b.st) order by b.updated_at desc), '[]'::jsonb) as battles,
                 count(*) filter (where b.st = 'mine') as mine
            from (select distinct on (m.code) m.code, m.updated_at,
                         -- whose move, seat by seat: still decorating is your move; waiting on their decorating is theirs
                         case when (s.seat = 'A' and not m.a_ready) or (s.seat = 'B' and not m.b_ready) then 'mine'
                              when not (m.a_ready and m.b_ready) then 'theirs'
                              when m.turn = s.seat then 'mine' else 'theirs' end as st
                    from tree_profile_seats s
                    join tree_profile_seats o on o.code = s.code and o.seat <> s.seat and o.profile_id = f.profile_id
                    join tree_matches m on m.code = s.code
                   where s.profile_id = p.id and m.over is null and m.b_name is not null and m.updated_at > now() - interval '30 days'
                   order by m.code) b
        ) bb
       where tree_clean_name(pr.name) <> 'PLAYER'
    ) z;
  return jsonb_build_object('friends', friends,
    'me', jsonb_build_object('trail', tree_trail_cleared(p.data->'prefs'->>'trail'), 'stars', tree_trail_stars(p.data->'prefs'->>'trail'),
                             'xp', coalesce((p.data->'prefs'->>'xp')::bigint, 0), 'wins', coalesce((p.data->'prefs'->>'wins')::int, 0)));
end $$;

revoke all on function public.tree_note_knocked(jsonb, jsonb, jsonb), public.tree_note_hit(text, text, text, int, int, text, text),
  public.tree_friend_ids(uuid), public.tree_note_on_profile(), public.tree_note_quiet_scan(timestamptz),
  public.tree_trail_cleared(text), public.tree_trail_stars(text),
  public.tree_note_group(text), public.tree_note_clean_kinds(jsonb), public.tree_note_still_due(uuid, text, text),
  public.tree_note_on_match(), public.tree_note_claim(int, timestamptz), public.tree_note_back(jsonb)
  from public, anon, authenticated;
revoke all on function public.tree_friends(uuid, uuid) from public;
do $$
begin
  if exists (select 1 from pg_roles where rolname = 'anon') then grant execute on function public.tree_friends(uuid, uuid) to anon; end if;
  if exists (select 1 from pg_roles where rolname = 'authenticated') then grant execute on function public.tree_friends(uuid, uuid) to authenticated; end if;
  if exists (select 1 from pg_roles where rolname = 'service_role') then
    grant execute on function public.tree_note_claim(int, timestamptz), public.tree_note_back(jsonb) to service_role;
  end if;
end $$;
