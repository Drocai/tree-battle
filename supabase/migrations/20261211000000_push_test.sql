-- "Send me a test": a player's own phones get one push straight away, so they can see notifications
-- work without waiting for a friend to move. Only the push sender (service role) can call it,
-- after the game hands it the player's id and token. At most once every 30 seconds per player.
-- Safe to run more than once.

alter table public.tree_note_subs add column if not exists test_at timestamptz;

create or replace function public.tree_note_test_subs(p_id uuid, p_token uuid)
returns jsonb language plpgsql security definer set search_path = public as $$
declare p tree_profiles := tree_pf_auth(p_id, p_token); out jsonb;
begin
  if exists (select 1 from tree_note_subs where profile_id = p.id and test_at > now() - interval '30 seconds') then
    raise exception 'You just sent a test. Give it 30 seconds';
  end if;
  update tree_note_subs set test_at = now() where profile_id = p.id;
  select coalesce(jsonb_agg(jsonb_build_object('id', id, 'endpoint', endpoint, 'p256dh', p256dh, 'auth', auth) order by created_at desc), '[]'::jsonb)
    into out from tree_note_subs where profile_id = p.id;
  return out;
end $$;

revoke all on function public.tree_note_test_subs(uuid, uuid) from public, anon, authenticated;
do $$
begin
  if exists (select 1 from pg_roles where rolname = 'service_role') then
    grant execute on function public.tree_note_test_subs(uuid, uuid) to service_role;
  end if;
end $$;
