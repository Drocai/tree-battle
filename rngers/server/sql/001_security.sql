-- =====================================================================================================
-- RNGERS — 001_security.sql   (Applied to the live project on 2026-12-03.)
-- Project fegcloiemlzyxamtzogq. Two parts:
--   PART A — safe with the CURRENT live client. Apply first (any time).
--   PART B — apply in the SAME release as: functions/rng-match (new), functions/rng-move (new version),
--            and client/netcode-patch.js. Until Part B ships, rng_matches still exposes player ids.
-- Edge functions in functions/* call public.rng_rate_hit; they fail OPEN if it does not exist yet, so
-- deploy order between the functions and Part A does not matter.
-- =====================================================================================================

begin;

-- -----------------------------------------------------------------------------------------------------
-- A1. Shared rate limiter for the edge functions (service_role only).
--     Fixed window per key, e.g. 'recr:<ip>' (recovery-code guesses), 'log:<ip>' (telemetry flood).
-- -----------------------------------------------------------------------------------------------------
create table if not exists public.rng_rate (
  k            text primary key,
  window_start timestamptz not null default now(),
  hits         integer     not null default 0
);
alter table public.rng_rate enable row level security;          -- no policies: service_role only
revoke all on public.rng_rate from anon, authenticated;

create or replace function public.rng_rate_hit(p_key text, p_max integer, p_window integer)
returns boolean
language plpgsql
security definer
set search_path = public
as $$
declare h integer;
begin
  insert into public.rng_rate as r (k, window_start, hits)
  values (left(p_key, 120), now(), 1)
  on conflict (k) do update set
    hits         = case when r.window_start < now() - make_interval(secs => p_window) then 1     else r.hits + 1     end,
    window_start = case when r.window_start < now() - make_interval(secs => p_window) then now() else r.window_start end
  returning hits into h;
  return h <= p_max;
end $$;
revoke execute on function public.rng_rate_hit(text, integer, integer) from public, anon, authenticated;
grant  execute on function public.rng_rate_hit(text, integer, integer) to service_role;

-- -----------------------------------------------------------------------------------------------------
-- A2. Analytics / admin RPCs were executable by anyone holding the public anon key.
--     rng_dau / rng_funnel: whole-game DAU + funnel numbers -> service_role only (call them from the
--       dashboard with the service key, or from the SQL editor).
--     rng_process_season_rollover: SECURITY INVOKER, so anon calls hit RLS and update 0 rows today — but it
--       should never be callable from the client, and it had no fixed search_path.
--     rng_season_now: harmless, but only the edge function (service_role) uses it.
--     NOTE: Supabase grants EXECUTE to anon/authenticated directly, so revoking from PUBLIC alone is not enough.
-- -----------------------------------------------------------------------------------------------------
revoke execute on function public.rng_dau(integer)                  from public, anon, authenticated;
revoke execute on function public.rng_funnel(integer)               from public, anon, authenticated;
revoke execute on function public.rng_process_season_rollover()     from public, anon, authenticated;
revoke execute on function public.rng_season_now()                  from public, anon, authenticated;
revoke execute on function public.rng_season_reset()                from public, anon, authenticated;
grant  execute on function public.rng_dau(integer), public.rng_funnel(integer),
                           public.rng_process_season_rollover(), public.rng_season_now(),
                           public.rng_season_reset()                to service_role;
alter function public.rng_process_season_rollover() set search_path = public;
alter function public.rng_season_now()              set search_path = public;

-- Kept public (client calls them; they return handle/score columns only, never ids or recovery data):
--   rng_leaderboard, rng_my_rank, rng_my_exp_rank, rng_boss_board, rng_expedition_board, rng_crew_board.

-- -----------------------------------------------------------------------------------------------------
-- A3. Crew names are rendered with innerHTML on the crew ladder and crew card, and crew_create never
--     sanitized them. Same charset as handles. (rng-profile now sanitizes on write too.)
--     rng_crew_board still returns the crew id: it is the crew's join code and the client needs it to
--     highlight "my crew" (anyone can join any listed crew — low impact, by design for now).
-- -----------------------------------------------------------------------------------------------------
update public.rng_crews
   set name = coalesce(nullif(left(btrim(regexp_replace(upper(coalesce(name,'')), '[^A-Z0-9 -]', '', 'g')), 16), ''), 'CREW')
 where name is null or name !~ '^[A-Z0-9 -]{1,16}$';

create or replace function public.rng_crew_board(lim integer default 25)
returns table(crew text, name text, members bigint, points bigint)
language sql
stable
security definer
set search_path = public
as $$
  select c.id as crew,
         left(regexp_replace(upper(coalesce(c.name,'')), '[^A-Z0-9 -]', '', 'g'), 16) as name,
         count(p.id) as members,
         coalesce(sum(p.season_points),0) as points
    from public.rng_crews c
    left join public.rng_players p on p.crew_id = c.id
   group by c.id, c.name
   order by points desc
   limit least(greatest(coalesce(lim,25),1),100);
$$;

-- -----------------------------------------------------------------------------------------------------
-- A4. Defence in depth on table grants. RLS (on, no policies) already blocks anon on these tables, but
--     anon still held ALL privileges incl. TRUNCATE (not subject to RLS). None of these tables is read by
--     the client directly (edge functions use service_role; leaderboards use SECURITY DEFINER RPCs).
-- -----------------------------------------------------------------------------------------------------
revoke all on public.rng_players, public.rng_config, public.rng_push, public.rng_events,
              public.rng_boss, public.rng_crews
  from anon, authenticated;
-- rng_matches: the current client still SELECTs/INSERTs/UPDATEs it (Part B removes INSERT/UPDATE).
revoke delete, truncate, trigger, references on public.rng_matches from anon, authenticated;

-- -----------------------------------------------------------------------------------------------------
-- A5. rng_matches guard (client-compatible). Policies let anon INSERT any row and UPDATE any column of a
--     waiting room, so a "guest" could write guest_hp=999999, a rig of unowned legendaries at lvl 999,
--     status/winner, a new host_id, or a <img onerror> name that the opponent's client renders with
--     innerHTML (=> steals localStorage rng_pid => account takeover).
--     This trigger, for anon/authenticated only, (a) resets every fight column to a fresh match, (b) on
--     UPDATE allows nothing but "a guest takes the empty seat" and keeps every host column as it was,
--     (c) sanitizes rig jsonb (name charset, part-id format, bounded numbers, size cap).
--     rng-move separately re-validates both rigs against what each player owns and clamps HP.
-- -----------------------------------------------------------------------------------------------------
create or replace function public.rng_clean_bot(b jsonb)
returns jsonb
language sql
immutable
set search_path = public
as $$
  select case when b is null or jsonb_typeof(b) <> 'object' then null else jsonb_build_object(
    'name',    coalesce(nullif(left(btrim(regexp_replace(upper(coalesce(b->>'name','')), '[^A-Z0-9 -]', '', 'g')), 14), ''), 'RIG'),
    'head',    case when b->>'head'    ~ '^p[0-9]{1,3}$' then b->>'head'    end,
    'chassis', case when b->>'chassis' ~ '^p[0-9]{1,3}$' then b->>'chassis' end,
    'weapon',  case when b->>'weapon'  ~ '^p[0-9]{1,3}$' then b->>'weapon'  end,
    'core',    case when b->>'core'    ~ '^p[0-9]{1,3}$' then b->>'core'    end,
    'mod',     case when b->>'mod'     ~ '^p[0-9]{1,3}$' then b->>'mod'     end,
    'lvl',     least(greatest(coalesce(case when b->>'lvl' ~ '^[0-9]{1,4}$' then (b->>'lvl')::int end, 1), 1), 200),
    'train',   case when b->>'train' in ('agg','def','crit','rgn') then b->>'train' else 'agg' end,
    'rating',  least(greatest(coalesce(case when b->>'rating' ~ '^-?[0-9]{1,6}$' then (b->>'rating')::int end, 1000), 0), 5000),
    'lv',      coalesce((select jsonb_object_agg(e.k, least(greatest((e.v #>> '{}')::int, 1), 10))
                           from jsonb_each(case when jsonb_typeof(b->'lv') = 'object' then b->'lv' else '{}'::jsonb end) as e(k, v)
                          where e.k ~ '^p[0-9]{1,3}$' and (e.v #>> '{}') ~ '^[0-9]{1,3}$'), '{}'::jsonb)
  ) end
$$;
grant execute on function public.rng_clean_bot(jsonb) to anon, authenticated, service_role;

create or replace function public.rng_matches_guard()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  -- edge functions (service_role) are trusted to write fight state
  if current_user not in ('anon', 'authenticated') then
    return new;
  end if;

  if tg_op = 'INSERT' then
    if new.code is null or new.code !~ '^[A-Z0-9]{3,8}$' then
      raise exception 'bad room code' using errcode = '22023';
    end if;
    if new.host_id is null or new.host_id !~ '^pl_[A-Za-z0-9]{6,40}$' then
      raise exception 'bad host' using errcode = '22023';
    end if;
    if new.host_bot is null or pg_column_size(new.host_bot) > 4096 then
      raise exception 'bad rig' using errcode = '22023';
    end if;
    new.host_bot     := public.rng_clean_bot(new.host_bot);
    new.host_max     := least(greatest(coalesce(new.host_max, 1), 1), 20000);
    new.host_hp      := new.host_max;
    new.guest_id     := null;  new.guest_bot := null;  new.guest_hp := 0;  new.guest_max := 0;
  else
    -- RLS already limited this to status='waiting' and guest_id is null. Only "guest joins" is legal.
    if new.guest_id is null or new.guest_id !~ '^pl_[A-Za-z0-9]{6,40}$' or new.guest_id = old.host_id then
      raise exception 'bad guest' using errcode = '22023';
    end if;
    if new.guest_bot is null or pg_column_size(new.guest_bot) > 4096 then
      raise exception 'bad rig' using errcode = '22023';
    end if;
    new.code      := old.code;
    new.host_id   := old.host_id;   new.host_bot := old.host_bot;
    new.host_hp   := old.host_hp;   new.host_max := old.host_max;
    new.guest_bot := public.rng_clean_bot(new.guest_bot);
    new.guest_max := least(greatest(coalesce(new.guest_max, 1), 1), 20000);
    new.guest_hp  := new.guest_max;
  end if;

  -- fresh fight state; a client can never set turn/winner/charges/statuses/log
  new.host_guard   := false;  new.guest_guard  := false;
  new.host_charge  := 0;      new.guest_charge := 0;
  new.host_status  := '{}';   new.guest_status := '{}';
  new.turn         := 1;      new.active       := 'host';
  new.status       := case when tg_op = 'INSERT' then 'waiting' else 'live' end;
  new.winner       := null;   new.last_log     := '';
  new.mode         := 'pvp';  new.updated_at   := now();
  return new;
end $$;

drop trigger if exists rng_matches_guard on public.rng_matches;
create trigger rng_matches_guard
  before insert or update on public.rng_matches
  for each row execute function public.rng_matches_guard();

-- The join policy's WITH CHECK was `true`; require the only legal end state.
drop policy if exists "guest can join" on public.rng_matches;
create policy "guest can join" on public.rng_matches
  for update
  using      (status = 'waiting' and guest_id is null)
  with check (status = 'live' and guest_id is not null and guest_id <> host_id);

-- -----------------------------------------------------------------------------------------------------
-- A6. Shrink the exposure window of player ids in rng_matches until Part B ships, and keep the rate table
--     small. DELETE (not UPDATE) so subscribed clients never see a mutated finished row.
-- -----------------------------------------------------------------------------------------------------
delete from public.rng_matches
 where (status = 'done' and updated_at < now() - interval '10 minutes')
    or updated_at < now() - interval '6 hours';

select cron.schedule('rng-matches-purge', '*/10 * * * *', $job$
  delete from public.rng_matches
   where (status = 'done' and updated_at < now() - interval '10 minutes')
      or updated_at < now() - interval '6 hours';
  delete from public.rng_rate where window_start < now() - interval '2 days';
$job$);

commit;


-- =====================================================================================================
-- PART B — ship together with functions/rng-match, functions/rng-move and client/netcode-patch.js.
-- Fixes the CRITICAL issue: rng_matches is world-readable (SELECT policy `true`, needed by Realtime) and
-- host_id/guest_id hold real player ids. A player id is the account's only credential, so every player
-- who ever hosted or joined an online match could be taken over by anyone with the anon key.
-- After Part B: real ids live in rng_match_seats (private); rng_matches.host_id/guest_id hold per-match
-- seat tags ('st_...'); anon can only SELECT rng_matches (Realtime), never write it.
-- (The client patch also stops broadcasting the player id in emote messages — client-only fix.)
-- =====================================================================================================
-- >>> Part B was applied on 2026-12-03 (kept commented here so re-running this file doesn't repeat it).
-- begin;
--
-- create table if not exists public.rng_match_seats (
--   code       text primary key,
--   host_pid   text not null,
--   host_seat  text not null,
--   guest_pid  text,
--   guest_seat text,
--   created_at timestamptz not null default now()
-- );
-- alter table public.rng_match_seats enable row level security;   -- no policies: service_role only
-- revoke all on public.rng_match_seats from anon, authenticated;
-- create index if not exists rng_match_seats_host_idx on public.rng_match_seats (host_pid) where guest_pid is null;
--
-- -- clients may no longer write rooms directly (rng-match does it with the service role)
-- drop policy if exists "host can create" on public.rng_matches;
-- drop policy if exists "guest can join"  on public.rng_matches;
-- revoke insert, update, delete, truncate, trigger, references on public.rng_matches from anon, authenticated;
-- -- "read matches" (SELECT true) stays: Realtime postgres_changes needs it, and rows no longer carry ids.
--
-- -- remove every legacy row that still contains real player ids (old-client rooms cannot continue anyway)
-- delete from public.rng_matches where host_id like 'pl\_%' or guest_id like 'pl\_%';
--
-- -- seats follow their match; orphaned seats (match insert failed) are swept too
-- select cron.schedule('rng-matches-purge', '*/10 * * * *', $job$
--   delete from public.rng_matches
--    where (status = 'done' and updated_at < now() - interval '10 minutes')
--       or updated_at < now() - interval '6 hours';
--   delete from public.rng_match_seats s
--    where s.created_at < now() - interval '10 minutes'
--      and not exists (select 1 from public.rng_matches m where m.code = s.code);
--   delete from public.rng_rate where window_start < now() - interval '2 days';
-- $job$);
--
-- commit;
