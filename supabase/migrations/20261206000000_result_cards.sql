-- Tree Battle: personal result cards (Dec 6).
-- Additive only: one new table and new functions. Nothing existing is changed or dropped.
--
-- When a player shares a finished battle, our server draws a 1200x630 picture of it (both trees after
-- the battle, or the player's own tree) and keeps it here with the names and score. The share link
-- /r/<id> shows that picture and those words as its link preview, and /r/<id>.jpg serves the picture.
--
-- Nobody can send in a picture. The server function tree-result-card asks tree_result_card_new for the
-- battle, draws it, and stores the drawing with tree_result_card_set_image. Both are for the server only.
--   * A friend battle is read from the match itself: the player proves their seat with the seat token,
--     and only a finished match with a winner is drawn.
--   * A battle against Frasty lives only on the phone, so the phone sends the two trees and the throws.
--     They're checked here like a real match (every decoration hung, nothing off the tree or overlapping),
--     hits are worked out again from the trees, and only a battle someone actually won is drawn.
-- No match code or seat token is kept on a card.
--
-- Same pattern as the other tree_profile_* functions: the table is closed to the browser
-- (row level security on, no policies, no grants).

create table if not exists public.tree_result_cards (
  id text primary key,
  profile_id uuid references public.tree_profiles(id) on delete set null,
  kind text not null check (kind in ('battle', 'tree')),
  info jsonb not null default '{}'::jsonb check (octet_length(info::text) <= 512),
  draw jsonb not null check (octet_length(draw::text) <= 16384),
  image bytea check (image is null or octet_length(image) between 1000 and 262144),
  created_at timestamptz not null default now()
);
create index if not exists tree_result_cards_profile_idx on public.tree_result_cards (profile_id, created_at);
create index if not exists tree_result_cards_created_idx on public.tree_result_cards (created_at);

alter table public.tree_result_cards enable row level security;
revoke all on public.tree_result_cards from anon, authenticated;

-- A tree's decorations as the game keeps them (type, row, column, upright, colour). Raises when the
-- tree isn't a real one: every decoration hung once, on the tree, none overlapping (tree_board_map).
create or replace function public.tree_rc_pieces(p jsonb)
returns jsonb language plpgsql immutable set search_path = public as $$
declare out jsonb;
begin
  perform tree_board_map(p);
  select jsonb_agg(jsonb_build_object(
           'type', pc->>'type', 'r', (pc->>'r')::int, 'c', (pc->>'c')::int,
           'vert', coalesce((pc->>'vert')::boolean, false),
           'hue', least(greatest(coalesce((pc->>'hue')::int, 0), 0), 9)))
    into out from jsonb_array_elements(p) pc;
  return out;
exception when others then
  raise exception 'That battle can''t be drawn';
end $$;

-- Throws as [{k, hit}], hit worked out from the tree they landed on. Each throw is a spot "row,col"
-- (or {"k": "row,col"}); at most 200 of them. Raises on anything else.
create or replace function public.tree_rc_shots(p jsonb, p_map jsonb)
returns jsonb language plpgsql immutable set search_path = public as $$
declare out jsonb := '[]'::jsonb; e jsonb; k text;
begin
  if p is null or jsonb_typeof(p) = 'null' then return out; end if;
  if jsonb_typeof(p) <> 'array' or jsonb_array_length(p) > 200 then raise exception 'That battle can''t be drawn'; end if;
  for e in select value from jsonb_array_elements(p) loop
    k := case jsonb_typeof(e) when 'string' then e #>> '{}' when 'object' then e ->> 'k' end;
    if k is null or k !~ '^[0-7],[0-7]$' then raise exception 'That battle can''t be drawn'; end if;
    out := out || jsonb_build_array(jsonb_build_object('k', k, 'hit', p_map ? k));
  end loop;
  return out;
end $$;

-- How many different decoration spots a list of throws knocked.
create or replace function public.tree_rc_hits(p_shots jsonb)
returns int language sql immutable set search_path = public as $$
  select count(distinct e ->> 'k')::int from jsonb_array_elements(coalesce(p_shots, '[]'::jsonb)) e where (e ->> 'hit')::boolean
$$;

-- A name for a card: the game's cleaning (letters, digits, space . _ -, 16 at most, upper case),
-- and '' for a player who hasn't picked one. The site and the server function also run the kind-words filter.
create or replace function public.tree_rc_name(p text)
returns text language sql immutable set search_path = public as $$
  select case when tree_clean_name(p) = 'PLAYER' then '' else trim(tree_clean_name(p)) end
$$;

-- Start a card: check the player and the battle, count it against the limits, and keep the battle to draw.
-- p_code and p_seat for a friend battle; p_battle for a battle against Frasty:
--   { "me": "A"|"B", "cpu": true, "a_name", "b_name", "a_pieces", "b_pieces", "a_shots", "b_shots" }
-- (a_shots are A's throws, which land on B's tree). Returns { id, draw } for the server to draw.
create or replace function public.tree_result_card_new(
  p_id uuid, p_token uuid, p_kind text, p_code text default null, p_seat uuid default null, p_battle jsonb default null)
returns jsonb language plpgsql security definer set search_path = public as $$
declare p tree_profiles := tree_pf_auth(p_id, p_token); v_code text := upper(trim(coalesce(p_code, '')));
  v_me text; mt tree_matches; sec tree_match_secrets; v_draw jsonb; v_info jsonb;
  ap jsonb; bp jsonb; ash jsonb; bsh jsonb; ah int; bh int; v_win text; v_cpu boolean := false;
  an text; bn text; wn text; ln text; v_id text; n int;
begin
  if p_kind is null or p_kind not in ('battle', 'tree') then raise exception 'Unknown card'; end if;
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

  v_draw := jsonb_build_object('kind', p_kind, 'me', v_me, 'cpu', v_cpu, 'winner', v_win, 'a_name', an, 'b_name', bn,
    'a_pieces', ap, 'b_pieces', bp, 'a_shots', ash, 'b_shots', bsh);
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

-- The server's drawing of a card, as base64 JPEG. Set once; a card's picture never changes.
create or replace function public.tree_result_card_set_image(p_card text, p_image text)
returns boolean language plpgsql security definer set search_path = public as $$
declare img bytea;
begin
  begin img := decode(p_image, 'base64');
  exception when others then raise exception 'Picture unreadable';
  end;
  if img is null or octet_length(img) not between 1000 and 262144 or substring(img from 1 for 3) <> '\xffd8ff'::bytea then
    raise exception 'Picture unreadable';
  end if;
  update tree_result_cards set image = img where id = upper(trim(coalesce(p_card, ''))) and image is null;
  return found;
end $$;

-- What a link preview needs: kind and the cleaned names and counts. Null when there's no such card.
create or replace function public.tree_result_card_meta(p_card text)
returns jsonb language sql stable security definer set search_path = public as $$
  select jsonb_build_object('kind', kind, 'info', info, 'at', created_at)
  from tree_result_cards where id = upper(trim(coalesce(p_card, '')))
$$;

-- The picture, as base64 text (the edge function turns it back into a JPEG). Null when there's no such
-- card or its picture isn't drawn yet.
create or replace function public.tree_result_card_image(p_card text)
returns text language sql stable security definer set search_path = public as $$
  select encode(image, 'base64') from tree_result_cards where id = upper(trim(coalesce(p_card, '')))
$$;

-- Helpers stay private. Starting a card and setting its picture are for the server function only
-- (service_role); the browser and the site's edge function can only read a card.
revoke all on function public.tree_rc_pieces(jsonb), public.tree_rc_shots(jsonb, jsonb), public.tree_rc_hits(jsonb),
  public.tree_rc_name(text) from public, anon, authenticated;
revoke all on function public.tree_result_card_new(uuid, uuid, text, text, uuid, jsonb),
  public.tree_result_card_set_image(text, text) from public, anon, authenticated;
grant execute on function public.tree_result_card_new(uuid, uuid, text, text, uuid, jsonb),
  public.tree_result_card_set_image(text, text) to service_role;
revoke all on function public.tree_result_card_meta(text), public.tree_result_card_image(text) from public;
grant execute on function public.tree_result_card_meta(text), public.tree_result_card_image(text) to anon, authenticated;
