-- Tree Battle: keep players and their friend matches (Dec 5).
-- Additive only: three new tables and nine new functions. Nothing existing is changed or dropped.
--
-- 1. tree_profile_seats: every friend match seat a player holds, kept with the player on the server,
--    so a match survives a wiped browser (itch.io on iPhone), a new phone and the move from itch to the site.
-- 2. tree_profile_keys: one permanent player key per player (shown once, stored only as a hash).
--    Unlike the 24-hour move code it works after the old phone has forgotten the player.
-- 3. tree_profile_handoffs: one-time, 15-minute codes that carry the player from the itch.io copy
--    to the full site in a new tab (the code travels in the address hash and is used up at once).
--
-- Same pattern as the existing tree_profile_* functions: tables are closed to the browser
-- (row level security on, no policies, no grants), and the browser only calls these
-- SECURITY DEFINER functions with the player id and device token it already holds.

create table if not exists public.tree_profile_seats (
  profile_id uuid not null references public.tree_profiles(id) on delete cascade,
  code text not null references public.tree_matches(code) on delete cascade,
  seat text not null check (seat in ('A', 'B')),
  token uuid not null,
  state jsonb not null default '{}'::jsonb check (octet_length(state::text) <= 4096),
  updated_at timestamptz not null default now(),
  primary key (profile_id, code)
);
create index if not exists tree_profile_seats_code_idx on public.tree_profile_seats (code);

create table if not exists public.tree_profile_keys (
  profile_id uuid primary key references public.tree_profiles(id) on delete cascade,
  key_hash bytea not null unique,
  created_at timestamptz not null default now(),
  used_at timestamptz
);

create table if not exists public.tree_profile_handoffs (
  code text primary key,
  profile_id uuid not null references public.tree_profiles(id) on delete cascade,
  expires_at timestamptz not null default (now() + interval '15 minutes')
);
create index if not exists tree_profile_handoffs_profile_idx on public.tree_profile_handoffs (profile_id);

alter table public.tree_profile_seats enable row level security;
alter table public.tree_profile_keys enable row level security;
alter table public.tree_profile_handoffs enable row level security;
revoke all on public.tree_profile_seats, public.tree_profile_keys, public.tree_profile_handoffs from anon, authenticated;

-- Random letters from the system's secure random source (gen_random_uuid uses it; random() does not).
-- No 0/O, 1/I/L, so a key read off a screenshot can't be mistyped.
create or replace function public.tree_pf_rand(p_len int)
returns text language plpgsql volatile set search_path = public as $$
declare
  alphabet constant text := 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
  out text := ''; b bytea; i int;
begin
  while length(out) < p_len loop
    b := uuid_send(gen_random_uuid());
    for i in 0..15 loop
      -- bytes 6 and 8 carry the uuid version and variant bits, so skip them
      continue when i in (6, 8);
      -- 248 = 8 * 31: dropping 248..255 keeps every letter equally likely
      continue when get_byte(b, i) >= 248;
      out := out || substr(alphabet, 1 + get_byte(b, i) % 31, 1);
      exit when length(out) >= p_len;
    end loop;
  end loop;
  return out;
end $$;

create or replace function public.tree_pf_norm(p text)
returns text language sql immutable set search_path = public as $$
  select upper(regexp_replace(coalesce(p, ''), '[^A-Za-z0-9]', '', 'g'))
$$;

/* ---------- 1. friend match seats ---------- */

-- Save (or update) a seat for the player. The seat token is checked against the match first,
-- so nobody can claim a seat they don't hold. Returns the seat letter.
create or replace function public.tree_profile_seat_put(p_id uuid, p_token uuid, p_code text, p_seat_token uuid, p_state jsonb default null)
returns text language plpgsql security definer set search_path = public as $$
declare p tree_profiles := tree_pf_auth(p_id, p_token); v_code text := upper(trim(coalesce(p_code, ''))); v_seat text; v_state jsonb;
begin
  v_seat := tree_seat(v_code, p_seat_token);
  v_state := case when p_state is not null and jsonb_typeof(p_state) = 'object' and octet_length(p_state::text) <= 4096
                  then p_state else '{}'::jsonb end;
  insert into tree_profile_seats as s (profile_id, code, seat, token, state)
    values (p.id, v_code, v_seat, p_seat_token, v_state)
  on conflict (profile_id, code) do update
    set seat = excluded.seat, token = excluded.token,
        state = case when p_state is null then s.state else excluded.state end,
        updated_at = now();
  -- keep the 40 newest seats per player
  delete from tree_profile_seats where profile_id = p.id and code in (
    select code from tree_profile_seats where profile_id = p.id order by updated_at desc offset 40);
  return v_seat;
end $$;

create or replace function public.tree_profile_seat_drop(p_id uuid, p_token uuid, p_code text)
returns boolean language plpgsql security definer set search_path = public as $$
declare p tree_profiles := tree_pf_auth(p_id, p_token);
begin
  delete from tree_profile_seats where profile_id = p.id and code = upper(trim(coalesce(p_code, '')));
  return found;
end $$;

-- Everything the game needs on start: the player's seats (newest match first, with enough of the
-- match to label it) and whether a player key exists.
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
               'a_ready', m.a_ready, 'b_ready', m.b_ready, 'updated_at', m.updated_at)
             order by m.updated_at desc)
        from tree_profile_seats s join tree_matches m on m.code = s.code
       where s.profile_id = p.id and m.updated_at > now() - interval '60 days'), '[]'::jsonb));
end $$;

/* ---------- 2. permanent player key ---------- */

-- Makes a new key and returns it once. Any older key for this player stops working.
create or replace function public.tree_profile_key_make(p_id uuid, p_token uuid)
returns jsonb language plpgsql security definer set search_path = public as $$
declare p tree_profiles := tree_pf_auth(p_id, p_token); v text;
begin
  for tries in 1..5 loop
    v := tree_pf_rand(12);
    begin
      insert into tree_profile_keys (profile_id, key_hash) values (p.id, sha256(convert_to(v, 'UTF8')))
      on conflict (profile_id) do update set key_hash = excluded.key_hash, created_at = now(), used_at = null;
      return jsonb_build_object('key', substr(v, 1, 4) || '-' || substr(v, 5, 4) || '-' || substr(v, 9, 4));
    exception when unique_violation then
      raise notice 'player key clash, retrying';
    end;
  end loop;
  raise exception 'Could not make a key, try again';
end $$;

-- Brings the player back on this device. The key keeps working (it is permanent).
create or replace function public.tree_profile_key_redeem(p_key text)
returns jsonb language plpgsql security definer set search_path = public as $$
declare v text := tree_pf_norm(p_key); k tree_profile_keys; p tree_profiles; tok uuid;
begin
  if length(v) <> 12 then raise exception 'Player keys are 12 letters and numbers'; end if;
  update tree_profile_keys set used_at = now() where key_hash = sha256(convert_to(v, 'UTF8')) returning * into k;
  if k.profile_id is null then raise exception 'That player key did not work. Check each letter and try again.'; end if;
  select * into p from tree_profiles where id = k.profile_id;
  tok := tree_pf_new_device(p.id);
  return tree_pf_out(p, tok);
end $$;

/* ---------- 3. hand-off from the itch.io copy to the full site ---------- */

create or replace function public.tree_profile_handoff(p_id uuid, p_token uuid)
returns jsonb language plpgsql security definer set search_path = public as $$
declare p tree_profiles := tree_pf_auth(p_id, p_token); v text;
begin
  delete from tree_profile_handoffs where expires_at < now();
  -- at most 5 waiting per player: the oldest goes first
  delete from tree_profile_handoffs where code in (
    select code from tree_profile_handoffs where profile_id = p.id order by expires_at desc offset 4);
  v := tree_pf_rand(24);
  insert into tree_profile_handoffs (code, profile_id) values (v, p.id);
  return jsonb_build_object('code', v, 'expires_at', now() + interval '15 minutes');
end $$;

create or replace function public.tree_profile_handoff_redeem(p_code text)
returns jsonb language plpgsql security definer set search_path = public as $$
declare h tree_profile_handoffs; p tree_profiles; tok uuid;
begin
  delete from tree_profile_handoffs where code = tree_pf_norm(p_code) and expires_at > now() returning * into h;
  if h.code is null then raise exception 'That link to your player has run out'; end if;
  select * into p from tree_profiles where id = h.profile_id;
  tok := tree_pf_new_device(p.id);
  return tree_pf_out(p, tok);
end $$;

-- Helpers stay private; the browser gets only the entry points.
revoke all on function public.tree_pf_rand(int), public.tree_pf_norm(text) from public, anon, authenticated;
revoke all on function
  public.tree_profile_seat_put(uuid, uuid, text, uuid, jsonb), public.tree_profile_seat_drop(uuid, uuid, text),
  public.tree_profile_extras(uuid, uuid), public.tree_profile_key_make(uuid, uuid), public.tree_profile_key_redeem(text),
  public.tree_profile_handoff(uuid, uuid), public.tree_profile_handoff_redeem(text) from public;
grant execute on function
  public.tree_profile_seat_put(uuid, uuid, text, uuid, jsonb), public.tree_profile_seat_drop(uuid, uuid, text),
  public.tree_profile_extras(uuid, uuid), public.tree_profile_key_make(uuid, uuid), public.tree_profile_key_redeem(text),
  public.tree_profile_handoff(uuid, uuid), public.tree_profile_handoff_redeem(text) to anon, authenticated;
