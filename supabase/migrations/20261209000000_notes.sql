-- Tree Battle notes (web push): your turn, dare taken, rematch, nudge, battle over, Advent door.
-- Built to be quiet:
--   * nothing is queued for a player with no subscription;
--   * one note per match: a newer event on the same match replaces the queued one;
--   * a note waits a minute, and is dropped if the player opens the game in the meantime;
--   * none from 21:00 to 09:00 on the phone's clock (they wait for the morning);
--   * at most 6 a day per phone, and never two within 2 minutes (several waiting become one);
--   * each kind can be switched off per phone.
-- The trigger on tree_matches can never break a game: any error in it is logged and skipped.
-- Separate from the Frasty raid notes (raids migration), which stay off.
-- Safe to run more than once.

create table if not exists public.tree_note_subs (
  id           uuid primary key default gen_random_uuid(),
  profile_id   uuid not null references public.tree_profiles(id) on delete cascade,
  endpoint     text not null unique check (length(endpoint) <= 1024 and endpoint like 'https://%'),
  p256dh       text not null check (length(p256dh) between 80 and 100),
  auth         text not null check (length(auth) between 16 and 32),
  tz           text,
  utc_off      int,
  kinds        jsonb not null default '{"turn":true,"dare":true,"nudge":true,"advent":true}'::jsonb,
  seen_at      timestamptz not null default now(),
  last_push_at timestamptz,
  day          date,
  day_count    int not null default 0,
  advent_day   date,
  created_at   timestamptz not null default now()
);
create index if not exists tree_note_subs_profile_idx on public.tree_note_subs (profile_id);

create table if not exists public.tree_note_queue (
  profile_id uuid not null references public.tree_profiles(id) on delete cascade,
  mkey       text not null,                 -- 'm:' || match code: one note per match
  kind       text not null check (kind in ('turn', 'over', 'dare', 'rematch', 'nudge')),
  who        text,                          -- the other player's name as shown in the game
  won        boolean,                       -- for 'over': did this player win
  due_at     timestamptz not null,
  created_at timestamptz not null default now(),
  primary key (profile_id, mkey)
);
create index if not exists tree_note_queue_due_idx on public.tree_note_queue (due_at);
-- Set only on a note put back after one phone's push service failed: then it goes to that phone alone,
-- so a player's other phone, which already got it, never gets it twice.
alter table public.tree_note_queue add column if not exists for_sub uuid references public.tree_note_subs(id) on delete cascade;

alter table public.tree_note_subs enable row level security;
alter table public.tree_note_queue enable row level security;
-- Supabase hands new tables to the browser roles by default: these stay closed to them.
revoke all on public.tree_note_subs, public.tree_note_queue from anon, authenticated;

-- The game's VAPID key pair, made once by the sender on its first run. Only the sender can read it.
create table if not exists public.tree_note_vapid (
  id         int primary key default 1 check (id = 1),
  pub        text not null check (length(pub) between 80 and 100),
  priv       text not null check (length(priv) between 40 and 50),
  created_at timestamptz not null default now()
);
alter table public.tree_note_vapid enable row level security;
revoke all on public.tree_note_vapid from anon, authenticated;

create or replace function public.tree_note_vapid() returns jsonb
language sql stable security definer set search_path = public as $$
  select jsonb_build_object('pub', pub, 'priv', priv) from tree_note_vapid where id = 1
$$;
-- The first pair stored wins; every caller gets the stored pair back.
create or replace function public.tree_note_vapid_init(p_pub text, p_priv text) returns jsonb
language plpgsql security definer set search_path = public as $$
begin
  if p_pub !~ '^[A-Za-z0-9_-]{86,88}$' or p_priv !~ '^[A-Za-z0-9_-]{42,44}$' then raise exception 'bad VAPID keys'; end if;
  insert into tree_note_vapid (id, pub, priv) values (1, p_pub, p_priv) on conflict (id) do nothing;
  return tree_note_vapid();
end $$;

-- Which setting switches a kind on or off.
create or replace function public.tree_note_group(p_kind text) returns text
language sql immutable set search_path = public as $$
  select case p_kind when 'turn' then 'turn' when 'over' then 'turn' when 'dare' then 'dare'
                     when 'rematch' then 'dare' when 'nudge' then 'nudge' when 'advent' then 'advent' end
$$;

-- Push services the game sends to; anything else is refused when a phone signs up.
create or replace function public.tree_note_endpoint_ok(p text) returns boolean
language sql immutable set search_path = public as $$
  select p ~ '^https://(fcm\.googleapis\.com|([a-z0-9-]+\.)*push\.apple\.com|updates\.push\.services\.mozilla\.com|[a-z0-9-]+\.notify\.windows\.com)/[^\s]*$'
$$;

create or replace function public.tree_note_clean_tz(p_tz text) returns text
language sql stable set search_path = public as $$
  select case when p_tz is not null and length(p_tz) <= 64 and p_tz ~ '^[A-Za-z0-9_+/-]+$'
               and exists (select 1 from pg_timezone_names where name = p_tz) then p_tz end
$$;

-- The phone's wall clock: its time zone if known, else its UTC offset, else New York.
create or replace function public.tree_note_local(p_at timestamptz, p_tz text, p_off int) returns timestamp
language sql stable set search_path = public as $$
  select case when p_tz is not null then p_at at time zone p_tz
              when p_off is not null then (p_at at time zone 'UTC') + make_interval(mins => p_off)   -- minutes east of UTC, as the game sends
              else p_at at time zone 'America/New_York' end
$$;

create or replace function public.tree_note_clean_kinds(p jsonb) returns jsonb
language sql immutable set search_path = public as $$
  select jsonb_build_object(
    'turn',   coalesce((p->>'turn')::boolean, true),
    'dare',   coalesce((p->>'dare')::boolean, true),
    'nudge',  coalesce((p->>'nudge')::boolean, true),
    'advent', coalesce((p->>'advent')::boolean, true))
$$;

-- Queues a note for whoever holds a seat in a match, if they have a phone signed up.
create or replace function public.tree_note_put(p_code text, p_seat text, p_kind text, p_who text, p_delay int, p_won boolean default null)
returns void language plpgsql security definer set search_path = public as $$
begin
  insert into tree_note_queue (profile_id, mkey, kind, who, won, due_at)
  select s.profile_id, 'm:' || p_code, p_kind, left(p_who, 16), p_won, now() + make_interval(secs => p_delay)
    from tree_profile_seats s
   where s.code = p_code and s.seat = p_seat
     -- only a kind one of the player's phones wants, so it never replaces a note they do want
     and exists (select 1 from tree_note_subs n where n.profile_id = s.profile_id
                  and coalesce((n.kinds->>tree_note_group(p_kind))::boolean, true))
  on conflict (profile_id, mkey) do update
    set kind = excluded.kind, who = excluded.who, won = excluded.won, due_at = excluded.due_at, created_at = now(), for_sub = null;
end $$;

-- The player who just acted has seen this match: drop anything queued for them on it.
create or replace function public.tree_note_drop(p_code text, p_seat text)
returns void language sql security definer set search_path = public as $$
  delete from tree_note_queue q using tree_profile_seats s
   where s.code = p_code and s.seat = p_seat and q.profile_id = s.profile_id and q.mkey = 'm:' || p_code
$$;

-- Reads every match change. Columns are read through jsonb so a missing column never breaks it.
create or replace function public.tree_note_on_match() returns trigger
language plpgsql security definer set search_path = public as $$
declare
  o jsonb := to_jsonb(old); n jsonb := to_jsonb(new);
  mover text; other text; name_of jsonb;
begin
  name_of := jsonb_build_object('A', n->>'a_name', 'B', coalesce(n->>'b_name', 'YOUR FRIEND'));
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

drop trigger if exists tree_matches_notes on public.tree_matches;
create trigger tree_matches_notes after update on public.tree_matches
  for each row execute function public.tree_note_on_match();

-- Matches waiting on this player: the number on the app icon.
create or replace function public.tree_note_badge(p_profile uuid) returns int
language sql stable security definer set search_path = public as $$
  select count(*)::int from tree_profile_seats s join tree_matches m on m.code = s.code
   where s.profile_id = p_profile and m.over is null and m.a_ready and m.b_ready and m.turn = s.seat
$$;

-- A phone signs up for notes (or changes which kinds it wants).
create or replace function public.tree_note_save(p_id uuid, p_token uuid, p_endpoint text, p_p256dh text, p_auth text,
                                                 p_tz text default null, p_off int default null, p_kinds jsonb default null)
returns jsonb language plpgsql security definer set search_path = public as $$
declare p tree_profiles; v_kinds jsonb := tree_note_clean_kinds(coalesce(p_kinds, '{}'::jsonb));
begin
  p := tree_pf_auth(p_id, p_token);
  if not tree_note_endpoint_ok(p_endpoint) or length(p_endpoint) > 1024 then raise exception 'This browser''s notes are not supported'; end if;
  if p_p256dh !~ '^[A-Za-z0-9_-]{80,100}$' or p_auth !~ '^[A-Za-z0-9_-]{16,32}$' then raise exception 'This browser''s notes are not supported'; end if;
  insert into tree_note_subs (profile_id, endpoint, p256dh, auth, tz, utc_off, kinds)
    values (p.id, p_endpoint, p_p256dh, p_auth, tree_note_clean_tz(p_tz),
            case when p_off between -840 and 840 then p_off end, v_kinds)
  on conflict (endpoint) do update
    set profile_id = excluded.profile_id, p256dh = excluded.p256dh, auth = excluded.auth,
        tz = excluded.tz, utc_off = excluded.utc_off, kinds = excluded.kinds, seen_at = now();
  -- At most 5 phones per player: the oldest goes.
  delete from tree_note_subs where id in (
    select id from tree_note_subs where profile_id = p.id order by created_at desc offset 5);
  return jsonb_build_object('on', true, 'kinds', v_kinds, 'badge', tree_note_badge(p.id));
end $$;

create or replace function public.tree_note_delete(p_id uuid, p_token uuid, p_endpoint text)
returns jsonb language plpgsql security definer set search_path = public as $$
declare p tree_profiles;
begin
  p := tree_pf_auth(p_id, p_token);
  delete from tree_note_subs where profile_id = p.id and endpoint = p_endpoint;
  if not exists (select 1 from tree_note_subs where profile_id = p.id) then delete from tree_note_queue where profile_id = p.id; end if;
  return jsonb_build_object('on', false);
end $$;

-- The game is open: everything waiting has been seen, so nothing queued before now is sent.
-- This phone also brings its clock, so quiet hours follow the player when they travel.
-- Returns the number for the app icon.
drop function if exists public.tree_note_seen(uuid, uuid);
create or replace function public.tree_note_seen(p_id uuid, p_token uuid, p_endpoint text default null,
                                                 p_tz text default null, p_off int default null)
returns jsonb language plpgsql security definer set search_path = public as $$
declare p tree_profiles;
begin
  p := tree_pf_auth(p_id, p_token);
  update tree_note_subs set seen_at = now() where profile_id = p.id;
  if p_endpoint is not null and (p_tz is not null or p_off is not null) then
    update tree_note_subs set tz = tree_note_clean_tz(p_tz), utc_off = case when p_off between -840 and 840 then p_off end
     where profile_id = p.id and endpoint = p_endpoint;
  end if;
  delete from tree_note_queue where profile_id = p.id;
  return jsonb_build_object('badge', tree_note_badge(p.id));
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
  -- Only phones that may get a note right now are picked, so the limit is never used up
  -- by phones that are in quiet hours, at their cap, just notified, or have nothing due.
  for s in
    select ns.*, tree_note_local(p_now, ns.tz, ns.utc_off) as loc
      from tree_note_subs ns
     where extract(hour from tree_note_local(p_now, ns.tz, ns.utc_off)) between 9 and 20
       and (ns.last_push_at is null or ns.last_push_at <= p_now - interval '2 minutes')
       and (ns.day is distinct from tree_note_local(p_now, ns.tz, ns.utc_off)::date or ns.day_count < 6)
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
    select coalesce(jsonb_agg(jsonb_build_object('k', q.kind, 'w', q.who, 'won', q.won, 'm', q.mkey, 'c', q.created_at) order by q.created_at desc), '[]'::jsonb)
      into items
      from tree_note_queue q
     where q.profile_id = s.profile_id and q.due_at <= p_now and q.created_at > seen_any
       and (q.for_sub is null or q.for_sub = s.id)
       and coalesce((s.kinds->>tree_note_group(q.kind))::boolean, true);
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
      one := jsonb_strip_nulls(jsonb_build_object('k', it->>'k', 'w', it->>'w', 'won', it->'won', 'd', it->'d', 'n', badge,
               't', case when it->>'k' = 'advent' then 'advent' else 'm' || substr(md5(it->>'m'), 1, 12) end));
    else
      one := jsonb_build_object('k', 'many', 'c', jsonb_array_length(items), 'n', badge, 't', 'many');
    end if;
    -- 'back' is what the sender returns if delivery fails for a while (tree_note_back), so nothing is lost.
    out := out || jsonb_build_array(jsonb_build_object('id', s.id, 'endpoint', s.endpoint, 'p256dh', s.p256dh, 'auth', s.auth, 'payload', one,
      'back', jsonb_build_object('profile', s.profile_id, 'prev', s.last_push_at, 'advent', adv_sent,
        'items', (select coalesce(jsonb_agg(x - 'd'), '[]'::jsonb) from jsonb_array_elements(items) x where x->>'k' <> 'advent'))));
    update tree_note_subs set last_push_at = p_now, day = s.day, day_count = s.day_count + 1 where id = s.id;
    sent := sent || (select coalesce(jsonb_agg(jsonb_build_object('p', s.profile_id, 'm', x->>'m')), '[]'::jsonb) from jsonb_array_elements(items) x where x ? 'm');
    n := n + 1;
  end loop;
  -- Only the notes that went into a message leave the queue; a kind no phone took stays for one that wants it.
  delete from tree_note_queue q using jsonb_array_elements(sent) e
   where q.profile_id = (e->>'p')::uuid and q.mkey = e->>'m' and q.due_at <= p_now;
  return out;
end $$;

-- Is a note still worth sending? A turn or nudge note only while it is still that player's turn in a live battle.
create or replace function public.tree_note_still_due(p_profile uuid, p_mkey text, p_kind text) returns boolean
language sql stable security definer set search_path = public as $$
  select case when p_kind in ('turn', 'nudge') then exists (
           select 1 from tree_profile_seats s join tree_matches m on m.code = s.code
            where s.profile_id = p_profile and 'm:' || s.code = p_mkey and m.over is null and m.turn = s.seat)
         else true end
$$;

-- For the sender only: a message the push service could not take just now (network error, 429, 5xx).
-- Its notes go back in the queue for that phone alone, keeping their first time, and the phone gets back
-- its spacing and daily count, so the next run tries again. A note the player has seen since, or that a
-- later move made stale, is not put back.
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
      insert into tree_note_queue (profile_id, mkey, kind, who, won, due_at, created_at, for_sub)
      values (prof, it->>'m', it->>'k', it->>'w', (it->>'won')::boolean, now(), made, (r->>'id')::uuid)
      on conflict (profile_id, mkey) do update set for_sub = null   -- both phones failed on the same note: both try again
        where tree_note_queue.created_at = excluded.created_at and tree_note_queue.for_sub is distinct from excluded.for_sub;
      -- (a newer event on that match already replaced it: nothing to do)
    end loop;
    n := n + 1;
  end loop;
  return jsonb_build_object('back', n);
exception when foreign_key_violation then
  return jsonb_build_object('back', n, 'note', 'a player was removed');
end $$;

create or replace function public.tree_note_gone(p_ids uuid[]) returns jsonb
language sql security definer set search_path = public as $$
  with d as (delete from tree_note_subs where id = any(p_ids) returning 1) select jsonb_build_object('removed', count(*)) from d
$$;

revoke all on function public.tree_note_group(text), public.tree_note_endpoint_ok(text), public.tree_note_clean_tz(text),
  public.tree_note_local(timestamptz, text, int), public.tree_note_clean_kinds(jsonb),
  public.tree_note_put(text, text, text, text, int, boolean), public.tree_note_drop(text, text), public.tree_note_on_match(),
  public.tree_note_badge(uuid), public.tree_note_claim(int, timestamptz), public.tree_note_gone(uuid[]), public.tree_note_back(jsonb),
  public.tree_note_still_due(uuid, text, text), public.tree_note_vapid(), public.tree_note_vapid_init(text, text) from public, anon, authenticated;   -- Supabase grants new functions to the browser roles by default
revoke all on function public.tree_note_save(uuid, uuid, text, text, text, text, int, jsonb),
  public.tree_note_delete(uuid, uuid, text), public.tree_note_seen(uuid, uuid, text, text, int) from public;
do $$
begin
  if exists (select 1 from pg_roles where rolname = 'anon') then
    grant execute on function public.tree_note_save(uuid, uuid, text, text, text, text, int, jsonb),
      public.tree_note_delete(uuid, uuid, text), public.tree_note_seen(uuid, uuid, text, text, int) to anon;
  end if;
  if exists (select 1 from pg_roles where rolname = 'authenticated') then
    grant execute on function public.tree_note_save(uuid, uuid, text, text, text, text, int, jsonb),
      public.tree_note_delete(uuid, uuid, text), public.tree_note_seen(uuid, uuid, text, text, int) to authenticated;
  end if;
  if exists (select 1 from pg_roles where rolname = 'service_role') then
    grant execute on function public.tree_note_claim(int, timestamptz), public.tree_note_gone(uuid[]), public.tree_note_back(jsonb),
      public.tree_note_vapid(), public.tree_note_vapid_init(text, text) to service_role;
  end if;
end $$;
