-- Tree Battle: the 30-day match cleanup the privacy page promises.
-- "Matches with no moves for 30 days are removed in regular cleanups" (public/privacy.html).
-- Every match write (join, ready, turn, nudge, rematch) sets updated_at = now(), so a match whose
-- updated_at is over 30 days old has had nothing happen in it for 30 days.
-- Deleting the match also removes its hidden trees (tree_match_secrets) and the seats saved with
-- players (tree_profile_seats): both reference tree_matches with on delete cascade.
-- Safe to run more than once.

create or replace function public.tree_cleanup_matches()
returns integer
language plpgsql
security definer
set search_path = public
as $$
declare n integer;
begin
  delete from tree_matches where updated_at < now() - interval '30 days';
  get diagnostics n = row_count;
  return n;
end $$;

-- Only the database itself (the scheduled job) and the service role run it. Players can't.
revoke all on function public.tree_cleanup_matches() from public;
do $$
begin
  if exists (select 1 from pg_roles where rolname = 'anon') then
    revoke all on function public.tree_cleanup_matches() from anon;
  end if;
  if exists (select 1 from pg_roles where rolname = 'authenticated') then
    revoke all on function public.tree_cleanup_matches() from authenticated;
  end if;
  if exists (select 1 from pg_roles where rolname = 'service_role') then
    grant execute on function public.tree_cleanup_matches() to service_role;
  end if;
end $$;

-- Run it once a day at 08:17 UTC (3:17 AM Eastern) with pg_cron, where the database has it.
-- Scheduling under the same name again replaces the job, so a second run changes nothing.
do $$
begin
  if exists (select 1 from pg_available_extensions where name = 'pg_cron') then
    create extension if not exists pg_cron;
    execute $q$select cron.schedule('tree-match-cleanup', '17 8 * * *', 'select public.tree_cleanup_matches()')$q$;
  else
    raise notice 'pg_cron is not available here; tree_cleanup_matches() was made but not scheduled';
  end if;
end $$;
