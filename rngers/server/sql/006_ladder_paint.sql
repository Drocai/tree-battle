-- 006 (v0.25 paint pass): ladder rows carry each rig's paint so other players see it.
-- New function next to rng_leaderboard (the live client keeps calling the old one until it updates).
-- Only cosmetic fields are added; custom colours and the finish are checked to the same safe shape
-- the edge functions use (6-digit hex, finish from a fixed list).
create or replace function public.rng_leaderboard_v2(lim integer default 50)
returns table(handle text, rating integer, season_points integer, wins integer, rank text, level integer,
              skin integer, aura integer, paint_c jsonb, finish text)
language sql security definer set search_path to 'public' as $$
  select p.handle, p.rating, p.season_points, p.wins, p.rank, p.level,
         case when p.skin between 0 and 9 then p.skin else 0 end,
         case when p.aura between 0 and 7 then p.aura else 0 end,
         case when p.loadout->>'skinMode'='custom'
               and jsonb_typeof(p.loadout->'skinCustom')='array'
               and jsonb_array_length(p.loadout->'skinCustom')=2
               and (p.loadout->'skinCustom'->>0) ~* '^#[0-9a-f]{6}$'
               and (p.loadout->'skinCustom'->>1) ~* '^#[0-9a-f]{6}$'
              then jsonb_build_array(lower(p.loadout->'skinCustom'->>0), lower(p.loadout->'skinCustom'->>1)) end,
         case when p.loadout->>'finish' in ('carbon','hazard','molten','chrome','holo') then p.loadout->>'finish' end
  from public.rng_players p
  where p.handle is not null
  order by p.rating desc, p.season_points desc
  limit least(coalesce(lim,50), 100);
$$;
revoke all on function public.rng_leaderboard_v2(integer) from public;
grant execute on function public.rng_leaderboard_v2(integer) to anon, authenticated, service_role;
