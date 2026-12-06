-- Holiday modes (Dec 2026): each player picks how they battle: a Christmas tree, Hanukkah or Kwanzaa.
-- Only the names and the art of a board change. Pieces, rules, board checks and scoring stay exactly the same
-- (a Hanukkah player's pieces are still 'top', 'lig', 'gar' and 'orn' to the server).
--
--   * tree_matches gains a_theme and b_theme: null (an older game, read as 'tree') or 'tree', 'hanukkah', 'kwanzaa'.
--     They travel with the match row, so the friend sees your menorah and your Hanukkah pieces when they aim at you.
--   * tree_set_theme(code, token, theme): a seat sets its own theme, and only its own. Same seat check as every
--     other match function (tree_seat). It bumps rev, so the change reaches the friend like any other move.
--     It never touches turns, shots or readiness, so it sends no notification. Once both seats are ready it
--     changes nothing, so a battle under way never switches its look.
-- Additive only. Safe to run more than once.

alter table public.tree_matches add column if not exists a_theme text, add column if not exists b_theme text;

do $$
begin
  if not exists (select 1 from pg_constraint
                  where conrelid = 'public.tree_matches'::regclass and conname = 'tree_matches_theme_check') then
    alter table public.tree_matches add constraint tree_matches_theme_check check (
      (a_theme is null or a_theme in ('tree', 'hanukkah', 'kwanzaa')) and
      (b_theme is null or b_theme in ('tree', 'hanukkah', 'kwanzaa')));
  end if;
end $$;

create or replace function public.tree_set_theme(p_code text, p_token uuid, p_theme text)
returns jsonb language plpgsql security definer set search_path = public as $$
declare v_code text := upper(trim(p_code)); v_seat text; v_theme text := lower(trim(coalesce(p_theme, ''))); m tree_matches;
begin
  if v_theme not in ('tree', 'hanukkah', 'kwanzaa') then raise exception 'Pick a tree, Hanukkah or Kwanzaa'; end if;
  v_seat := tree_seat(v_code, p_token);
  select * into m from tree_matches where code = v_code for update;
  if m.over is not null then raise exception 'This match is over'; end if;
  -- Once both players are ready the battle keeps the look it started with: a late save changes nothing.
  if m.a_ready and m.b_ready then return to_jsonb(m); end if;
  -- Nothing to change: answer with the match as it is (no new rev, no broadcast).
  if (v_seat = 'A' and m.a_theme is not distinct from v_theme) or (v_seat = 'B' and m.b_theme is not distinct from v_theme) then
    return to_jsonb(m);
  end if;
  if v_seat = 'A' then
    update tree_matches set a_theme = v_theme, rev = rev + 1, updated_at = now() where code = v_code returning * into m;
  else
    update tree_matches set b_theme = v_theme, rev = rev + 1, updated_at = now() where code = v_code returning * into m;
  end if;
  return to_jsonb(m);
end $$;

-- The browser calls it with the seat token it already holds, like tree_take_turn.
revoke all on function public.tree_set_theme(text, uuid, text) from public;
grant execute on function public.tree_set_theme(text, uuid, text) to anon, authenticated;
