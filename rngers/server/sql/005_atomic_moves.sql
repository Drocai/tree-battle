-- 005: atomic account moves. Applied to the live project on 2026-12-03.
-- * rng_rotate_id: one rotation per legacy account (enforced here, not just in the client), and the
--   move also carries the per-player rate counters, PvP payout claims, and every other player's
--   rival record and pending ticket that point at the old id.
-- * rng_recover: claim the recovery code, copy the account and reset the source in ONE transaction
--   with both rows locked, so a second code issued mid-transfer can't clone the account.
-- * rng_grant / rng_credit_inviter: single-statement credits that can't lose a race.

create or replace function public.rng_rotate_id(p_old text, p_new text) returns text
language plpgsql security definer set search_path = public as $fn$
begin
  if p_old !~* '^pl_[a-z0-9]{6,40}$' or p_new !~ '^pl_[a-z0-9]{24,40}$' then return 'bad'; end if;
  perform pg_advisory_xact_lock(hashtext('rng_rotate:' || p_old));
  if exists (select 1 from rng_retired_ids where old_id = p_old) then
    if exists (select 1 from rng_retired_ids where old_id = p_old and new_id = p_new) then return 'already'; end if;
    return 'taken';
  end if;
  -- one rotation per account: only the old short ids (pl_ + 10) rotate. An id in the new format, or
  -- one that is itself the result of a rotation, is refused (fresh ids would reset per-player limits)
  if p_old ~* '^pl_[a-z0-9]{24,}$' then return 'done'; end if;
  if exists (select 1 from rng_retired_ids where new_id = p_old) then return 'done'; end if;
  if exists (select 1 from rng_players where id = p_new) then return 'taken'; end if;
  update rng_players set id = p_new, updated_at = now() where id = p_old;
  if not found then return 'missing'; end if;
  insert into rng_retired_ids(old_id, new_id) values (p_old, p_new);
  update rng_events set pid   = p_new where pid   = p_old;
  update rng_push   set pid   = p_new where pid   = p_old;
  update rng_crews  set owner = p_new where owner = p_old;
  update rng_banked set pid   = p_new where pid   = p_old;
  delete from rng_rate where right(k, length(p_new) + 1) = ':' || p_new;
  update rng_rate set k = left(k, length(k) - length(p_old)) || p_new where right(k, length(p_old) + 1) = ':' || p_old;
  -- every rewrite of another player's row advances updated_at, so a stale compare-and-set write
  -- from a bank that read before this rotation fails and re-reads instead of undoing the rename
  update rng_players set rivals = (rivals - p_old) || jsonb_build_object(p_new, rivals -> p_old), updated_at = now() where rivals ? p_old;
  update rng_players set rivals = jsonb_set(rivals, '{_last}', to_jsonb(p_new)), updated_at = now() where rivals ->> '_last' = p_old;
  update rng_players set pending = jsonb_set(pending, '{id}', to_jsonb(p_new)), updated_at = now() where pending ->> 'id' = p_old;
  if to_regclass('public.rng_match_seats') is not null then
    execute 'update public.rng_match_seats set host_pid=$2 where host_pid=$1' using p_old, p_new;
    execute 'update public.rng_match_seats set guest_pid=$2 where guest_pid=$1' using p_old, p_new;
  end if;
  return 'ok';
end $fn$;
revoke all on function public.rng_rotate_id(text, text) from public, anon, authenticated;
grant execute on function public.rng_rotate_id(text, text) to service_role;

create or replace function public.rng_recover(p_dst text, p_hash text, p_seed_owned jsonb, p_seed_load jsonb) returns text
language plpgsql security definer set search_path = public as $fn$
declare s rng_players%rowtype; d rng_players%rowtype;
begin
  select * into s from rng_players where recovery_hash = p_hash for update;
  if not found then return 'invalid'; end if;
  if s.id = p_dst then return 'self'; end if;
  select * into d from rng_players where id = p_dst for update;
  if not found then return 'nodst'; end if;
  update rng_players set
    handle=s.handle, scrap=s.scrap, cores=s.cores, level=s.level, xp=s.xp, rank=s.rank, rating=s.rating,
    season_points=s.season_points, wins=s.wins, losses=s.losses, streak=s.streak,
    owned=s.owned, loadout=s.loadout, daily_quests=s.daily_quests, pity=s.pity,
    skin=s.skin, skins=s.skins, defense=s.defense, raids=s.raids, pass_premium=s.pass_premium,
    pass_claimed=s.pass_claimed, bundle_bought=s.bundle_bought, crew_id=s.crew_id,
    aura=s.aura, auras=s.auras, title=s.title, titles=s.titles, exp_best=s.exp_best,
    boss_dmg=s.boss_dmg, boss_cycle=s.boss_cycle, rivals=s.rivals, pending=s.pending,
    expedition=s.expedition, last_season=s.last_season, season_pending=s.season_pending,
    referred_by=coalesce(s.referred_by, d.referred_by),
    -- cooldowns: the later of the two, so moving devices never resets a timer
    last_login=greatest(s.last_login, d.last_login), last_scavenge=greatest(s.last_scavenge, d.last_scavenge),
    last_drop=greatest(s.last_drop, d.last_drop), last_boss=greatest(s.last_boss, d.last_boss),
    last_explore=greatest(s.last_explore, d.last_explore), last_bank=greatest(s.last_bank, d.last_bank),
    last_expedition=greatest(s.last_expedition, d.last_expedition),
    updated_at=now()
  where id = p_dst;
  -- the account MOVED: the old device keeps its timers but gets a fresh rig
  update rng_players set recovery_hash=null,
    handle=null, scrap=120, cores=5, level=1, xp=0, rank='SCRAPLING', rating=1000, season_points=0,
    wins=0, losses=0, streak=0, owned=p_seed_owned, loadout=p_seed_load, daily_quests='[]'::jsonb, pity=0,
    skin=0, skins='[0,1,2]'::jsonb, defense=null, raids='[]'::jsonb, pass_premium=false, pass_claimed='[]'::jsonb,
    bundle_bought=false, crew_id=null, aura=0, auras='[0]'::jsonb, title=0, titles='[0]'::jsonb,
    boss_dmg=0, exp_best=0, expedition=null, rivals='{}'::jsonb, pending=null, season_pending=null,
    updated_at=now()
  where id = s.id;
  update rng_crews set owner = p_dst where owner = s.id;
  return 'ok';
end $fn$;
revoke all on function public.rng_recover(text, text, jsonb, jsonb) from public, anon, authenticated;
grant execute on function public.rng_recover(text, text, jsonb, jsonb) to service_role;

create or replace function public.rng_grant(p_id text, p_cores int, p_part text) returns setof public.rng_players
language sql security definer set search_path = public as $fn$
  update rng_players set
    cores = coalesce(cores,0) + greatest(0, p_cores),
    owned = case when p_part is null then owned
                 when coalesce(owned,'{}'::jsonb) ? p_part then jsonb_set(owned, array[p_part,'count'],
                      to_jsonb(coalesce((owned->p_part->>'count')::int,0) + 1))
                 else coalesce(owned,'{}'::jsonb) || jsonb_build_object(p_part, jsonb_build_object('count',1,'level',1)) end,
    updated_at = now()
  where id = p_id
  returning *;
$fn$;
revoke all on function public.rng_grant(text, int, text) from public, anon, authenticated;
grant execute on function public.rng_grant(text, int, text) to service_role;

create or replace function public.rng_credit_inviter(p_id text, p_cores int, p_cap int) returns boolean
language plpgsql security definer set search_path = public as $fn$
begin
  update rng_players set cores = coalesce(cores,0) + p_cores, ref_count = coalesce(ref_count,0) + 1, updated_at = now()
  where id = p_id and coalesce(ref_count,0) < p_cap;
  return found;
end $fn$;
revoke all on function public.rng_credit_inviter(text, int, int) from public, anon, authenticated;
grant execute on function public.rng_credit_inviter(text, int, int) to service_role;
