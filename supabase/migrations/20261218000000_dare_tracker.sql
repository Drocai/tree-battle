-- Dare tracker: a player can tell their dares apart, and see how far each one got.
-- Before this, a dare nobody had joined showed in My Battles as "NEW BATTLE HKUP-1707. Sent. Waiting for your
-- friend to join", with no name and no date, so a player with a few of them could not tell which was whose.
--   * tree_match_secrets.invite_for: the name the sender gives the friend a dare is for ("MOM"). Cleaned like a
--     nickname (16 letters, numbers and spaces). The friend sees it on the card that opens the invite.
--   * sent_at, resent_at, sent_via: when the dare first went out, when it last went out, and how (text, email,
--     whatsapp, messenger, facebook, x, qr, copy or the phone's share menu). Only what was tapped in the game.
--   * opened_at: when the invite was first opened in the game while it could still be joined. Only that one
--     time is kept, not how often. The game reports it on the friend's first tap, so the picture a chat app
--     shows for the link never counts. Nothing says who opened it: no device, no player and no address is kept.
--   * These sit on tree_match_secrets, so saving them never touches rev or updated_at: nothing reorders in
--     My Battles, no quiet-battle nudge resets and no push notification goes out.
--   * tree_invite_sent is for the sender only. tree_invite_opened is for anyone holding the code, like the
--     invite itself. It writes once per dare at most, and only while the dare is still open.
--   * tree_peek_invite also returns "for". tree_profile_extras returns each dare's facts to the player who sent it.
-- Safe to run more than once.

alter table public.tree_match_secrets
  add column if not exists invite_for text,
  add column if not exists sent_at timestamptz,
  add column if not exists resent_at timestamptz,
  add column if not exists sent_via text,
  add column if not exists opened_at timestamptz;

-- The dare went out. p_for: the friend's name ('' clears it, null leaves it as it is). p_via: how it went.
-- p_resend: true when the same dare is shared again later (SEND AGAIN), so the newest send time is kept too.
create or replace function public.tree_invite_sent(p_code text, p_token uuid, p_for text default null, p_via text default null, p_resend boolean default false)
returns jsonb language plpgsql security definer set search_path = public as $$
declare v_code text := upper(trim(p_code)); sec tree_match_secrets; v_for text; v_via text;
begin
  if tree_seat(v_code, p_token) <> 'A' then raise exception 'Only the sender can change the invite'; end if;
  -- "PLAYER" is what an empty name cleans to, so here it means no name.
  v_for := nullif(tree_clean_name(p_for), 'PLAYER');
  v_via := case when p_via in ('text', 'email', 'whatsapp', 'messenger', 'facebook', 'x', 'qr', 'copy', 'share') then p_via end;
  update tree_match_secrets set
    invite_for = case when p_for is null then invite_for else v_for end,
    resent_at = case when sent_at is not null and coalesce(p_resend, false) then now() else resent_at end,
    sent_at = coalesce(sent_at, now()),
    sent_via = coalesce(v_via, sent_via)
  where code = v_code returning * into sec;
  return jsonb_build_object('for', sec.invite_for, 'sent_at', coalesce(sec.resent_at, sec.sent_at), 'sent_via', sec.sent_via,
                            'opened_at', sec.opened_at);
end $$;

-- The invite was opened in the game. Only the first open is kept, and only while the dare can still be joined;
-- an unknown code is ignored.
create or replace function public.tree_invite_opened(p_code text)
returns void language plpgsql security definer set search_path = public as $$
begin
  update tree_match_secrets s set opened_at = now()
    from tree_matches m
   where s.code = upper(trim(p_code)) and s.opened_at is null and m.code = s.code and m.b_name is null and m.over is null;
end $$;

-- The invite tells the friend who it is for, so the card can greet them. Otherwise the same as before.
create or replace function public.tree_peek_invite(p_code text)
returns jsonb language plpgsql stable security definer set search_path = public as $$
declare v_code text := upper(trim(p_code)); m tree_matches; sec tree_match_secrets;
begin
  select * into m from tree_matches where code = v_code;
  if not found then raise exception 'No match with that code'; end if;
  select * into sec from tree_match_secrets where code = v_code;
  return jsonb_build_object('code', m.code, 'from', m.a_name, 'style', sec.invite_style, 'note', sec.invite_note,
                            'loaded', sec.a_opening is not null, 'gift', 'blaster',
                            'open', m.b_name is null and m.over is null, 'theme', m.a_theme, 'for', sec.invite_for);
end $$;

-- My Battles: each kept battle also says when it was made and, to the player who sent it, who it is for,
-- when and how it went out and when it was first opened. Otherwise the same as before.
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
               'a_nudges', m.a_nudges, 'b_nudges', m.b_nudges, 'created_at', m.created_at,
               'for', case when s.seat = 'A' then sec.invite_for end,
               'sent_at', case when s.seat = 'A' then coalesce(sec.resent_at, sec.sent_at) end,
               'sent_via', case when s.seat = 'A' then sec.sent_via end,
               'opened_at', case when s.seat = 'A' then sec.opened_at end)
             order by m.updated_at desc)
        from tree_profile_seats s join tree_matches m on m.code = s.code
        left join tree_match_secrets sec on sec.code = s.code
       where s.profile_id = p.id and m.updated_at > now() - interval '60 days'), '[]'::jsonb));
end $$;

revoke all on function public.tree_invite_sent(text, uuid, text, text, boolean), public.tree_invite_opened(text) from public;
grant execute on function public.tree_invite_sent(text, uuid, text, text, boolean), public.tree_invite_opened(text) to anon, authenticated;
