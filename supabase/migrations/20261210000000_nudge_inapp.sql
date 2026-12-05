-- Nudges inside the game, not only a text.
--   * My Battles learns how many times each player has nudged in every battle (a_nudges, b_nudges),
--     so a player's home screen can show "GIGI nudged you" for a battle they don't have open.
--   * tree_nudge also says whether the friend gets a push notification for it (pinged), so the
--     game only offers a text when no notification is on its way. It says nothing else about them.
-- Same rules as before: one nudge a minute, only in a live battle the friend has joined.
-- Safe to run more than once.

create or replace function public.tree_profile_extras(p_id uuid, p_token uuid)
returns jsonb language plpgsql security definer set search_path = public as $$
declare p tree_profiles := tree_pf_auth(p_id, p_token);
begin
  return jsonb_build_object(
    'has_key', exists (select 1 from tree_profile_keys k where k.profile_id = p.id),
    'seats', coalesce((
      select jsonb_agg(jsonb_build_object(
               'code', s.code, 'seat', s.seat, 'token', s.token, 'state', s.state,
               'over', m.over is not null, 'turn', m.turn, 'a_name', m.a_name, 'b_name', m.b_name,
               'a_ready', m.a_ready, 'b_ready', m.b_ready, 'updated_at', m.updated_at,
               'a_nudges', m.a_nudges, 'b_nudges', m.b_nudges)
             order by m.updated_at desc)
        from tree_profile_seats s join tree_matches m on m.code = s.code
       where s.profile_id = p.id and m.updated_at > now() - interval '60 days'), '[]'::jsonb));
end $$;

create or replace function public.tree_nudge(p_code text, p_token uuid)
returns jsonb language plpgsql security definer set search_path = public as $$
declare v_code text := upper(trim(p_code)); v_seat text; m tree_matches; sec tree_match_secrets; last timestamptz; pinged boolean;
begin
  v_seat := tree_seat(v_code, p_token);
  select * into m from tree_matches where code = v_code for update;
  select * into sec from tree_match_secrets where code = v_code;
  if m.over is not null then raise exception 'This match is over'; end if;
  if m.b_name is null then raise exception 'Your friend has not opened the challenge yet'; end if;
  last := case when v_seat = 'A' then sec.a_nudged_at else sec.b_nudged_at end;
  if last is not null and last > now() - interval '60 seconds' then raise exception 'You just nudged. Give them a minute'; end if;
  if v_seat = 'A' then
    update tree_match_secrets set a_nudged_at = now() where code = v_code;
    update tree_matches set a_nudges = a_nudges + 1, rev = rev + 1, updated_at = now() where code = v_code returning * into m;
  else
    update tree_match_secrets set b_nudged_at = now() where code = v_code;
    update tree_matches set b_nudges = b_nudges + 1, rev = rev + 1, updated_at = now() where code = v_code returning * into m;
  end if;
  -- Does the friend have a phone that takes nudge notifications? (The notes trigger has just queued one if so.)
  pinged := exists (
    select 1 from tree_profile_seats s join tree_note_subs n on n.profile_id = s.profile_id
     where s.code = v_code and s.seat = case when v_seat = 'A' then 'B' else 'A' end
       and coalesce((n.kinds->>'nudge')::boolean, true));
  return to_jsonb(m) || jsonb_build_object('pinged', pinged);
end $$;

-- create or replace keeps each function's existing grants.
