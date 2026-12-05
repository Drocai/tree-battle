-- Live match columns the fair-kit change touches (copied from the live database on Dec 5, 2026).
-- Test-only setup for a throwaway Postgres. Never run this on the real database.
alter table tree_matches add column if not exists a_blaster integer not null default 0,
  add column if not exists b_blaster integer not null default 0, add column if not exists rev integer not null default 0;
