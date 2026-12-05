-- Fair kit and score-only cards (Dec 5, 2026).
-- 1. Friend battles: both players start with one Snowball Blaster. It used to go only to the player who
--    accepted the challenge, so the one who sent it played a weapon short.
-- 2. Result cards gain a third kind, 'result': the score only. No tree or throw is kept for it.
-- Safe to run twice.

alter table tree_matches alter column a_blaster set default 1, alter column b_blaster set default 1;

create or replace function public.tree_join_match(p_code text, p_name text)
returns jsonb language plpgsql security definer set search_path to 'public' as $$
declare v_code text := upper(trim(p_code)); v_tok uuid := gen_random_uuid(); v_row tree_matches;
begin
  select * into v_row from tree_matches where code = v_code for update;
  if not found then raise exception 'No match with that code'; end if;
  if v_row.b_name is not null then raise exception 'That match already has two players'; end if;
  -- Same kit for both: one Snowball Blaster each. greatest() also covers challenges made before this change.
  update tree_matches set b_name = tree_clean_name(p_name), a_blaster = greatest(a_blaster, 1), b_blaster = greatest(b_blaster, 1),
      rev = rev + 1, updated_at = now()
    where code = v_code returning * into v_row;
  update tree_match_secrets set b_token = v_tok where code = v_code;
  return jsonb_build_object('match', to_jsonb(v_row), 'seat', 'B', 'token', v_tok);
end $$;

do $$
declare c record;
begin
  for c in select conname from pg_constraint where conrelid = 'public.tree_result_cards'::regclass and contype = 'c'
             and pg_get_constraintdef(oid) ilike '%kind%' loop
    execute format('alter table public.tree_result_cards drop constraint %I', c.conname);
  end loop;
end $$;
alter table tree_result_cards add constraint tree_result_cards_kind_check check (kind in ('battle', 'tree', 'result'));

create or replace function public.tree_result_card_new(
  p_id uuid, p_token uuid, p_kind text, p_code text default null, p_seat uuid default null, p_battle jsonb default null)
returns jsonb language plpgsql security definer set search_path = public as $$
declare p tree_profiles := tree_pf_auth(p_id, p_token); v_code text := upper(trim(coalesce(p_code, '')));
  v_me text; mt tree_matches; sec tree_match_secrets; v_draw jsonb; v_info jsonb;
  ap jsonb; bp jsonb; ash jsonb; bsh jsonb; ah int; bh int; v_win text; v_cpu boolean := false;
  an text; bn text; wn text; ln text; v_id text; n int;
begin
  if p_kind is null or p_kind not in ('battle', 'tree', 'result') then raise exception 'Unknown card'; end if;
  if v_code <> '' then
    -- A friend battle: the seat token proves this player sat in it.
    v_me := tree_seat(v_code, p_seat);
    select * into mt from tree_matches where code = v_code;
    if mt.over is null or coalesce(mt.over ->> 'winner', '') not in ('A', 'B') then raise exception 'That battle isn''t over yet'; end if;
    select * into sec from tree_match_secrets where code = v_code;
    ap := tree_rc_pieces(sec.a_pieces); bp := tree_rc_pieces(sec.b_pieces);
    ash := tree_rc_shots(mt.a_shots, tree_board_map(bp)); bsh := tree_rc_shots(mt.b_shots, tree_board_map(ap));
    v_win := mt.over ->> 'winner'; an := tree_rc_name(mt.a_name); bn := tree_rc_name(mt.b_name);
  elsif jsonb_typeof(p_battle) = 'object' then
    -- A battle against Frasty, sent by the phone. Checked like a real match; hits counted again here.
    v_me := p_battle ->> 'me';
    if v_me is null or v_me not in ('A', 'B') then raise exception 'That battle can''t be drawn'; end if;
    ap := tree_rc_pieces(p_battle -> 'a_pieces'); bp := tree_rc_pieces(p_battle -> 'b_pieces');
    ash := tree_rc_shots(p_battle -> 'a_shots', tree_board_map(bp)); bsh := tree_rc_shots(p_battle -> 'b_shots', tree_board_map(ap));
    ah := tree_rc_hits(ash); bh := tree_rc_hits(bsh);
    -- Someone has to have knocked all 14 decorations, and only one of them.
    if (ah >= 14) = (bh >= 14) then raise exception 'That battle isn''t over yet'; end if;
    v_win := case when ah >= 14 then 'A' else 'B' end;
    v_cpu := coalesce(p_battle ->> 'cpu', '') = 'true';
    an := tree_rc_name(p_battle ->> 'a_name'); bn := tree_rc_name(p_battle ->> 'b_name');
    if v_cpu then if v_me = 'A' then bn := 'FRASTY'; else an := 'FRASTY'; end if; end if;
  else
    raise exception 'That battle can''t be drawn';
  end if;
  ah := tree_rc_hits(ash); bh := tree_rc_hits(bsh);

  -- One player can share 40 cards a day; everyone together, 600 every 10 minutes.
  -- Saves wait their turn here, so two at once can't both slip under a limit.
  perform pg_advisory_xact_lock(hashtext('tree_result_card_new'));
  select count(*) into n from tree_result_cards where profile_id = p.id and created_at > now() - interval '1 day';
  if n >= 40 then raise exception 'That''s a lot of sharing for one day. Try again tomorrow.'; end if;
  select count(*) into n from tree_result_cards where created_at > now() - interval '10 minutes';
  if n >= 600 then raise exception 'Sharing is busy right now. Try again in a few minutes.'; end if;
  -- Cards are kept 60 days; old ones are cleared a few at a time as new ones arrive.
  delete from tree_result_cards where id in (
    select id from tree_result_cards where created_at < now() - interval '60 days' order by created_at limit 50);

  if p_kind = 'result' then
    -- The score only: no tree and no throw is kept or drawn, just who knocked how many.
    v_draw := jsonb_build_object('kind', p_kind, 'me', v_me, 'cpu', v_cpu, 'winner', v_win, 'a_name', an, 'b_name', bn,
      'a_hits', ah, 'b_hits', bh, 'a_throws', jsonb_array_length(coalesce(ash, '[]'::jsonb)), 'b_throws', jsonb_array_length(coalesce(bsh, '[]'::jsonb)));
  else
    v_draw := jsonb_build_object('kind', p_kind, 'me', v_me, 'cpu', v_cpu, 'winner', v_win, 'a_name', an, 'b_name', bn,
      'a_pieces', ap, 'b_pieces', bp, 'a_shots', ash, 'b_shots', bsh);
  end if;
  -- What a link preview says: names and score only, from the sharer's side for a tree card.
  wn := case when v_win = 'A' then an else bn end; ln := case when v_win = 'A' then bn else an end;
  if p_kind = 'tree' then
    v_info := jsonb_strip_nulls(jsonb_build_object('by', nullif(case when v_me = 'A' then an else bn end, ''),
      'vs', nullif(case when v_me = 'A' then bn else an end, ''), 'r', case when v_win = v_me then 'w' else 'l' end));
  else
    v_info := jsonb_strip_nulls(jsonb_build_object('w', nullif(wn, ''), 'l', nullif(ln, ''),
      'wh', case when v_win = 'A' then ah else bh end, 'lh', case when v_win = 'A' then bh else ah end));
  end if;
  loop
    v_id := tree_pf_rand(10);
    exit when not exists (select 1 from tree_result_cards where id = v_id);
  end loop;
  insert into tree_result_cards (id, profile_id, kind, info, draw) values (v_id, p.id, p_kind, v_info, v_draw);
  return jsonb_build_object('id', v_id, 'draw', v_draw);
end $$;
-- create or replace keeps each function's existing grants.
