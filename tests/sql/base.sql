-- A trimmed copy of the live Tree Battle tables and functions that the keep-players migration builds on
-- (read from the live database on Dec 4, 2026; World Tree and grown-up email links left out).
-- Used only to test the migration on a throwaway local Postgres. Never run this on the real database.
do $$ begin
  if not exists (select 1 from pg_roles where rolname = 'anon') then create role anon nologin; end if;
  if not exists (select 1 from pg_roles where rolname = 'authenticated') then create role authenticated nologin; end if;
end $$;

create table tree_profiles (
  id uuid primary key default gen_random_uuid(), name text not null default 'PLAYER', data jsonb not null default '{}'::jsonb,
  rev integer not null default 0, world_player uuid, guardian uuid, guardian_at timestamptz,
  created_at timestamptz not null default now(), updated_at timestamptz not null default now());
create table tree_profile_devices (
  token uuid primary key default gen_random_uuid(), profile_id uuid not null references tree_profiles(id) on delete cascade,
  created_at timestamptz not null default now(), seen_at timestamptz not null default now());
create table tree_profile_transfers (
  code text primary key, profile_id uuid not null references tree_profiles(id) on delete cascade,
  expires_at timestamptz not null default (now() + interval '24 hours'));
create table tree_matches (
  code text primary key, a_name text not null, b_name text, a_ready boolean not null default false, b_ready boolean not null default false,
  turn text not null default 'A' check (turn in ('A', 'B')), over jsonb,
  created_at timestamptz not null default now(), updated_at timestamptz not null default now());
create table tree_match_secrets (
  code text primary key references tree_matches(code) on delete cascade, a_token uuid not null, b_token uuid);
alter table tree_profiles enable row level security;
alter table tree_profile_devices enable row level security;
alter table tree_profile_transfers enable row level security;
alter table tree_matches enable row level security;
alter table tree_match_secrets enable row level security;

create function tree_pf_auth(p_id uuid, p_token uuid) returns tree_profiles language plpgsql set search_path to 'public' as $$
declare p tree_profiles;
begin
  select pr.* into p from tree_profiles pr join tree_profile_devices d on d.profile_id = pr.id where pr.id = p_id and d.token = p_token;
  if not found then raise exception 'Player not found'; end if;
  update tree_profile_devices set seen_at = now() where token = p_token and seen_at < now() - interval '1 hour';
  return p;
end $$;
create function tree_pf_new_device(p_id uuid) returns uuid language plpgsql set search_path to 'public' as $$
declare t uuid;
begin
  insert into tree_profile_devices (profile_id) values (p_id) returning token into t;
  delete from tree_profile_devices where profile_id = p_id and token <> t and token in (
    select token from tree_profile_devices where profile_id = p_id and token <> t order by seen_at desc, created_at desc offset 11);
  return t;
end $$;
create function tree_pf_out(p tree_profiles, p_token uuid) returns jsonb language sql stable set search_path to 'public' as $$
  select jsonb_build_object('id', p.id, 'token', p_token, 'name', p.name, 'rev', p.rev, 'data', p.data,
    'updated_at', p.updated_at, 'backed_up', p.guardian is not null, 'world', null)
$$;
create function tree_profile_create(p_name text default null, p_data jsonb default null) returns jsonb language plpgsql security definer set search_path to 'public' as $$
declare p tree_profiles; t uuid;
begin
  insert into tree_profiles (name, data, rev) values (coalesce(p_name, 'PLAYER'), coalesce(p_data, '{}'::jsonb), 1) returning * into p;
  t := tree_pf_new_device(p.id);
  return tree_pf_out(p, t);
end $$;
create function tree_seat(p_code text, p_token uuid) returns text language plpgsql stable security definer set search_path to 'public' as $$
declare sec tree_match_secrets;
begin
  select * into sec from tree_match_secrets where code = upper(trim(p_code));
  if not found then raise exception 'No match with that code'; end if;
  if p_token = sec.a_token then return 'A'; end if;
  if sec.b_token is not null and p_token = sec.b_token then return 'B'; end if;
  raise exception 'You are not in this match';
end $$;
create function tree_create_match(p_name text) returns jsonb language plpgsql security definer set search_path to 'public' as $$
declare v_code text := substr(md5(random()::text), 1, 4) || '-' || substr(md5(random()::text), 1, 4); v_tok uuid := gen_random_uuid(); v_row tree_matches;
begin
  v_code := upper(v_code);
  insert into tree_matches (code, a_name) values (v_code, p_name) returning * into v_row;
  insert into tree_match_secrets (code, a_token) values (v_code, v_tok);
  return jsonb_build_object('match', to_jsonb(v_row), 'seat', 'A', 'token', v_tok);
end $$;
create function tree_join_match(p_code text, p_name text) returns jsonb language plpgsql security definer set search_path to 'public' as $$
declare v_tok uuid := gen_random_uuid(); v_row tree_matches;
begin
  update tree_match_secrets set b_token = v_tok where code = upper(trim(p_code)) and b_token is null;
  update tree_matches set b_name = p_name, updated_at = now() where code = upper(trim(p_code)) returning * into v_row;
  return jsonb_build_object('match', to_jsonb(v_row), 'seat', 'B', 'token', v_tok);
end $$;
revoke all on function tree_pf_auth(uuid, uuid), tree_pf_new_device(uuid), tree_pf_out(tree_profiles, uuid) from public;

-- Match columns and rule helpers the result cards read (copied from the live database on Dec 5, 2026).
do $$ begin
  if not exists (select 1 from pg_roles where rolname = 'service_role') then create role service_role nologin; end if;
end $$;
alter table tree_matches add column a_shots jsonb, add column b_shots jsonb, add column a_hits integer not null default 0,
  add column b_hits integer not null default 0, add column reveal jsonb;
alter table tree_match_secrets add column a_pieces jsonb, add column b_pieces jsonb;
create function tree_piece_len(t text) returns integer language sql immutable set search_path to 'public' as $$
  select case t when 'top' then 4 when 'lig' then 3 when 'gar' then 2 when 'orn' then 1 end
$$;
create function tree_clean_name(p text) returns text language sql immutable set search_path to 'public' as $$
  select coalesce(nullif(upper(left(regexp_replace(coalesce(p, ''), '[^A-Za-z0-9 ._-]', '', 'g'), 16)), ''), 'PLAYER')
$$;
create function tree_board_map(p_pieces jsonb) returns jsonb language plpgsql immutable set search_path to 'public' as $$
declare
  pc jsonb; len int; r int; c int; v boolean; i int; rr int; cc int; k text;
  m jsonb := '{}'::jsonb; n_top int := 0; n_lig int := 0; n_gar int := 0; n_orn int := 0;
begin
  if p_pieces is null or jsonb_typeof(p_pieces) <> 'array' or jsonb_array_length(p_pieces) <> 8 then
    raise exception 'Hang every decoration first';
  end if;
  for pc in select value from jsonb_array_elements(p_pieces) loop
    len := tree_piece_len(pc->>'type');
    if len is null then raise exception 'Unknown decoration'; end if;
    r := (pc->>'r')::int; c := (pc->>'c')::int; v := coalesce((pc->>'vert')::boolean, false);
    for i in 0 .. len - 1 loop
      rr := r + case when v then i else 0 end;
      cc := c + case when v then 0 else i end;
      if rr not between 0 and 7 or cc not between 0 and 7 then raise exception 'Decoration hangs off the tree'; end if;
      k := rr || ',' || cc;
      if m ? k then raise exception 'Decorations overlap'; end if;
      m := m || jsonb_build_object(k, pc->>'type');
    end loop;
    case pc->>'type' when 'top' then n_top := n_top + 1; when 'lig' then n_lig := n_lig + 1;
                     when 'gar' then n_gar := n_gar + 1; else n_orn := n_orn + 1; end case;
  end loop;
  if n_top <> 1 or n_lig <> 1 or n_gar <> 1 or n_orn <> 5 then raise exception 'Hang every decoration first'; end if;
  return m;
end $$;
