-- Tree Battle: personal result cards (Dec 6).
-- Additive only: one new table and three new functions. Nothing existing is changed or dropped.
--
-- When a player shares a finished battle, the game draws a 1200x630 picture of it (both trees
-- after the battle, or the player's own tree) and stores it here with the names and score.
-- The share link /r/<id> then shows that picture and those words as its link preview,
-- and /r/<id>.jpg serves the picture itself. Both are read by the site's edge function.
--
-- Only finished battles are drawn, and the game only draws pieces the server has already revealed,
-- so a card never shows a hidden tree. No match code or seat token is stored.
--
-- Same pattern as the other tree_profile_* functions: the table is closed to the browser
-- (row level security on, no policies, no grants). Saving a card needs the player id and
-- device token the game already holds; reading one needs only its random id.

create table if not exists public.tree_result_cards (
  id text primary key,
  profile_id uuid references public.tree_profiles(id) on delete set null,
  kind text not null check (kind in ('battle', 'tree')),
  info jsonb not null default '{}'::jsonb check (octet_length(info::text) <= 512),
  image bytea not null check (octet_length(image) between 1000 and 262144),
  created_at timestamptz not null default now()
);
create index if not exists tree_result_cards_profile_idx on public.tree_result_cards (profile_id, created_at);
create index if not exists tree_result_cards_created_idx on public.tree_result_cards (created_at);

alter table public.tree_result_cards enable row level security;
revoke all on public.tree_result_cards from anon, authenticated;

-- A name as the game shows it: letters, digits, space . _ -; at most 16; upper case.
create or replace function public.tree_rc_name(p text)
returns text language sql immutable set search_path = public as $$
  select upper(left(trim(regexp_replace(coalesce(p, ''), '[^A-Za-z0-9 ._-]', '', 'g')), 16))
$$;

-- Keep only the fields a preview needs, cleaned: names, who won, and the two hit counts.
create or replace function public.tree_rc_info(p_kind text, p jsonb)
returns jsonb language plpgsql immutable set search_path = public as $$
declare o jsonb := '{}'::jsonb; k text; v int;
begin
  if jsonb_typeof(p) is distinct from 'object' then return o; end if;
  foreach k in array array['w', 'l', 'by', 'vs'] loop
    if jsonb_typeof(p -> k) = 'string' and tree_rc_name(p ->> k) <> '' then o := o || jsonb_build_object(k, tree_rc_name(p ->> k)); end if;
  end loop;
  if p ->> 'r' in ('w', 'l') then o := o || jsonb_build_object('r', p ->> 'r'); end if;
  foreach k in array array['wh', 'lh'] loop
    if jsonb_typeof(p -> k) = 'number' then
      v := floor((p ->> k)::numeric)::int;
      if v between 0 and 99 then o := o || jsonb_build_object(k, v); end if;
    end if;
  end loop;
  return o;
end $$;

-- Save a card. Returns its id (10 random letters) for the share link.
create or replace function public.tree_result_card_put(p_id uuid, p_token uuid, p_kind text, p_info jsonb, p_image text)
returns text language plpgsql security definer set search_path = public as $$
declare p tree_profiles := tree_pf_auth(p_id, p_token); img bytea; v_id text; n int;
begin
  if p_kind is null or p_kind not in ('battle', 'tree') then raise exception 'Unknown card'; end if;
  if p_image is null or length(p_image) > 360000 then raise exception 'Picture too big'; end if;
  begin
    img := decode(regexp_replace(p_image, '^data:image/jpeg;base64,', ''), 'base64');
  exception when others then raise exception 'Picture unreadable';
  end;
  if octet_length(img) > 262144 then raise exception 'Picture too big'; end if;
  if octet_length(img) < 1000 or substring(img from 1 for 3) <> '\xffd8ff'::bytea then raise exception 'Picture unreadable'; end if;
  -- One player can share 40 cards a day; everyone together, 600 every 10 minutes.
  -- Saves wait their turn here, so two at once can't both slip under a limit.
  perform pg_advisory_xact_lock(hashtext('tree_result_card_put'));
  select count(*) into n from tree_result_cards where profile_id = p.id and created_at > now() - interval '1 day';
  if n >= 40 then raise exception 'That''s a lot of sharing for one day. Try again tomorrow.'; end if;
  select count(*) into n from tree_result_cards where created_at > now() - interval '10 minutes';
  if n >= 600 then raise exception 'Sharing is busy right now. Try again in a few minutes.'; end if;
  -- Cards are kept 60 days; old ones are cleared a few at a time as new ones arrive.
  delete from tree_result_cards where id in (
    select id from tree_result_cards where created_at < now() - interval '60 days' order by created_at limit 50);
  loop
    v_id := tree_pf_rand(10);
    exit when not exists (select 1 from tree_result_cards where id = v_id);
  end loop;
  insert into tree_result_cards (id, profile_id, kind, info, image) values (v_id, p.id, p_kind, tree_rc_info(p_kind, p_info), img);
  return v_id;
end $$;

-- What a link preview needs: kind and the cleaned names and counts. Null when there's no such card.
create or replace function public.tree_result_card_meta(p_card text)
returns jsonb language sql stable security definer set search_path = public as $$
  select jsonb_build_object('kind', kind, 'info', info, 'at', created_at)
  from tree_result_cards where id = upper(trim(coalesce(p_card, '')))
$$;

-- The picture, as base64 text (the edge function turns it back into a JPEG). Null when there's no such card.
create or replace function public.tree_result_card_image(p_card text)
returns text language sql stable security definer set search_path = public as $$
  select encode(image, 'base64') from tree_result_cards where id = upper(trim(coalesce(p_card, '')))
$$;

-- Helpers stay private; the browser and the edge function get only the entry points.
revoke all on function public.tree_rc_name(text), public.tree_rc_info(text, jsonb) from public, anon, authenticated;
revoke all on function
  public.tree_result_card_put(uuid, uuid, text, jsonb, text), public.tree_result_card_meta(text), public.tree_result_card_image(text) from public;
grant execute on function
  public.tree_result_card_put(uuid, uuid, text, jsonb, text), public.tree_result_card_meta(text), public.tree_result_card_image(text) to anon, authenticated;
