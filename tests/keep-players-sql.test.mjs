// Runs the keep-players database change and its checks on a throwaway Postgres.
// Needs TB_PG_URL (CI starts a Postgres 16 for it). Skipped when it isn't set.
// Never point TB_PG_URL at the real database: the test makes and drops its own tables.
import { test } from 'node:test';
import { execFileSync } from 'node:child_process';

const url = process.env.TB_PG_URL;
test('keep-players database change passes its checks', { skip: !url && 'TB_PG_URL is not set' }, () => {
  const psql = (...args) => execFileSync('psql', ['-q', '-v', 'ON_ERROR_STOP=1', url, ...args], { stdio: 'pipe' });
  psql('-c', 'drop schema if exists public cascade; create schema public;');
  // The migration runs twice: applying it again must change nothing.
  psql('-f', 'tests/sql/base.sql', '-f', 'supabase/migrations/20261205000000_keep_players.sql',
       '-f', 'supabase/migrations/20261205000000_keep_players.sql', '-f', 'tests/sql/keep-players.test.sql');
});

// Result cards build on keep-players. Same file, so the two never share the database at once.
test('result-cards database change passes its checks', { skip: !url && 'TB_PG_URL is not set' }, () => {
  const psql = (...args) => execFileSync('psql', ['-q', '-v', 'ON_ERROR_STOP=1', url, ...args], { stdio: 'pipe' });
  psql('-c', 'drop schema if exists public cascade; create schema public;');
  // The new migration runs twice: applying it again must change nothing.
  psql('-f', 'tests/sql/base.sql', '-f', 'supabase/migrations/20261205000000_keep_players.sql',
       '-f', 'supabase/migrations/20261206000000_result_cards.sql', '-f', 'supabase/migrations/20261206000000_result_cards.sql',
       '-f', 'tests/sql/result-cards.test.sql');
});

// Fair kit and score-only cards build on result cards. Same file again, so tests never share the database.
test('fair-kit and score-card database change passes its checks', { skip: !url && 'TB_PG_URL is not set' }, () => {
  const psql = (...args) => execFileSync('psql', ['-q', '-v', 'ON_ERROR_STOP=1', url, ...args], { stdio: 'pipe' });
  psql('-c', 'drop schema if exists public cascade; create schema public;');
  // The new migration runs twice: applying it again must change nothing. The result-card checks run again after it.
  psql('-f', 'tests/sql/base.sql', '-f', 'tests/sql/fair-kit.base.sql', '-f', 'supabase/migrations/20261205000000_keep_players.sql',
       '-f', 'supabase/migrations/20261206000000_result_cards.sql',
       '-f', 'supabase/migrations/20261207000000_fair_kit_score_cards.sql', '-f', 'supabase/migrations/20261207000000_fair_kit_score_cards.sql',
       '-f', 'tests/sql/result-cards.test.sql', '-f', 'tests/sql/fair-kit.test.sql');
});

// The 30-day match cleanup builds on keep-players (seats). Same file, so tests never share the database.
test('match-cleanup database change passes its checks', { skip: !url && 'TB_PG_URL is not set' }, () => {
  const psql = (...args) => execFileSync('psql', ['-q', '-v', 'ON_ERROR_STOP=1', url, ...args], { stdio: 'pipe' });
  psql('-c', 'drop schema if exists public cascade; create schema public;');
  // The migration runs twice: applying it again must change nothing.
  psql('-f', 'tests/sql/base.sql', '-f', 'supabase/migrations/20261205000000_keep_players.sql',
       '-f', 'supabase/migrations/20261208000000_match_cleanup.sql', '-f', 'supabase/migrations/20261208000000_match_cleanup.sql',
       '-f', 'tests/sql/match-cleanup.test.sql');
});

// Notes (web push) build on keep-players (seats). Same file, so tests never share the database.
test('notes database change passes its checks', { skip: !url && 'TB_PG_URL is not set' }, () => {
  const psql = (...args) => execFileSync('psql', ['-q', '-v', 'ON_ERROR_STOP=1', url, ...args], { stdio: 'pipe' });
  psql('-c', 'drop schema if exists public cascade; create schema public;');
  // The migration runs twice: applying it again must change nothing.
  psql('-f', 'tests/sql/base.sql', '-f', 'supabase/migrations/20261205000000_keep_players.sql');
  // As on Supabase: new tables and functions are handed to the browser roles unless the migration takes them back.
  psql('-c', 'alter default privileges in schema public grant execute on functions to anon, authenticated; alter default privileges in schema public grant all on tables to anon, authenticated;');
  psql('-f', 'supabase/migrations/20261209000000_notes.sql', '-f', 'supabase/migrations/20261209000000_notes.sql',
       '-f', 'tests/sql/notes.test.sql');
});
