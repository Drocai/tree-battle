-- 003_rotate_ids.sql — retire every player id that the public rng_matches table exposed.
-- Ship AFTER sql 001 Part B (which stops new exposure) together with rng-profile (action rotate_id) and
-- the polish client (rotateIdOnce on boot). Each client moves its own account to a fresh CSPRNG id once;
-- saves are untouched, only the key changes. Applied to the live project on 2026-12-03.
begin;
create or replace function public.rng_rotate_id(p_old text, p_new text) returns text
language plpgsql security definer set search_path = public as $fn$
begin
  if p_old !~* '^pl_[a-z0-9]{6,40}$' or p_new !~ '^pl_[a-z0-9]{24,40}$' then return 'bad'; end if;
  if exists (select 1 from rng_players where id = p_new) then
    if exists (select 1 from rng_players where id = p_old) then return 'taken'; end if;
    return 'already';                       -- an earlier call already moved it (response was lost)
  end if;
  update rng_players set id = p_new where id = p_old;
  if not found then return 'missing'; end if; -- never had a server row; the client just switches
  update rng_events set pid   = p_new where pid   = p_old;
  update rng_push   set pid   = p_new where pid   = p_old;
  update rng_crews  set owner = p_new where owner = p_old;
  if to_regclass('public.rng_match_seats') is not null then
    execute 'update public.rng_match_seats set host_pid=$2 where host_pid=$1' using p_old, p_new;
    execute 'update public.rng_match_seats set guest_pid=$2 where guest_pid=$1' using p_old, p_new;
  end if;
  return 'ok';
end $fn$;
revoke execute on function public.rng_rotate_id(text, text) from public, anon, authenticated;
grant  execute on function public.rng_rotate_id(text, text) to service_role;
commit;
