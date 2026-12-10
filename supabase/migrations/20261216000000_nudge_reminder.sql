-- A nudge gets the same 3-hour reminder as a turn.
-- Before: when the other player nudged, the nudge replaced the queued turn reminder, went out, and left
-- nothing behind, so a player who ignored the nudge heard nothing more until the 24-hour quiet alert.
-- Now a nudge that goes out comes back once, 3 hours later, as "Still your move", exactly like a turn:
-- cancelled by opening the game or moving, held to 8 AM to 11 PM, inside the 15-a-day cap.
-- Safe to run more than once.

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
  -- A turn or a nudge that went out comes back once, 3 hours later, as a reminder: only if the player has not
  -- opened the game (tree_note_seen clears the queue) or moved (tree_note_drop) by then.
  update tree_note_queue q set kind = 'remind', due_at = p_now + interval '3 hours', for_sub = null, hits = 0, lost = 0, best = null, info = null
    from jsonb_array_elements(sent) e
   where q.profile_id = (e->>'p')::uuid and q.mkey = e->>'m' and e->>'k' in ('turn', 'nudge') and q.kind = e->>'k' and q.due_at <= p_now;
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
      -- The claim already turned a sent turn or nudge into its 3-hour reminder: one that failed to send goes back
      -- to what it was, for that phone, now. Otherwise both phones failed on the same note: both try again.
      on conflict (profile_id, mkey) do update
        set kind = case when tree_note_queue.kind = 'remind' and excluded.kind in ('turn', 'nudge') then excluded.kind else tree_note_queue.kind end,
            due_at = case when tree_note_queue.kind = 'remind' and excluded.kind in ('turn', 'nudge') then excluded.due_at else tree_note_queue.due_at end,
            hits = case when tree_note_queue.kind = 'remind' and excluded.kind in ('turn', 'nudge') then excluded.hits else tree_note_queue.hits end,
            lost = case when tree_note_queue.kind = 'remind' and excluded.kind in ('turn', 'nudge') then excluded.lost else tree_note_queue.lost end,
            best = case when tree_note_queue.kind = 'remind' and excluded.kind in ('turn', 'nudge') then excluded.best else tree_note_queue.best end,
            info = case when tree_note_queue.kind = 'remind' and excluded.kind in ('turn', 'nudge') then excluded.info else tree_note_queue.info end,
            for_sub = case when tree_note_queue.kind = 'remind' and excluded.kind in ('turn', 'nudge') then excluded.for_sub end
        where tree_note_queue.created_at = excluded.created_at
          and ((tree_note_queue.kind = 'remind' and excluded.kind in ('turn', 'nudge')) or tree_note_queue.for_sub is distinct from excluded.for_sub);
      -- (a newer event on that match already replaced it: nothing to do)
    end loop;
    n := n + 1;
  end loop;
  return jsonb_build_object('back', n);
exception when foreign_key_violation then
  return jsonb_build_object('back', n, 'note', 'a player was removed');
end $$;

create or replace function public.tree_note_gone(p_ids uuid[]) returns jsonb
language plpgsql security definer set search_path = public as $$
declare k int;
begin
  update tree_note_queue set kind = 'remind', due_at = now() + interval '3 hours', for_sub = null
   where for_sub = any(p_ids) and kind in ('turn', 'nudge');
  with d as (delete from tree_note_subs where id = any(p_ids) returning 1) select count(*) into k from d;
  return jsonb_build_object('removed', k);
end $$;

revoke all on function public.tree_note_claim(int, timestamptz), public.tree_note_back(jsonb), public.tree_note_gone(uuid[])
  from public, anon, authenticated;
do $$
begin
  if exists (select 1 from pg_roles where rolname = 'service_role') then
    grant execute on function public.tree_note_claim(int, timestamptz), public.tree_note_back(jsonb), public.tree_note_gone(uuid[]) to service_role;
  end if;
end $$;
