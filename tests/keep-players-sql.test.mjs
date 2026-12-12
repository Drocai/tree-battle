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

// In-game nudges build on notes. Same file, so tests never share the database.
test('nudge database change passes its checks', { skip: !url && 'TB_PG_URL is not set' }, () => {
  const psql = (...args) => execFileSync('psql', ['-q', '-v', 'ON_ERROR_STOP=1', url, ...args], { stdio: 'pipe' });
  psql('-c', 'drop schema if exists public cascade; create schema public;');
  psql('-f', 'tests/sql/base.sql', '-f', 'supabase/migrations/20261205000000_keep_players.sql');
  psql('-c', 'alter default privileges in schema public grant execute on functions to anon, authenticated; alter default privileges in schema public grant all on tables to anon, authenticated;');
  // The notes test file adds the live match columns the trimmed base copy leaves out; run it first.
  psql('-f', 'supabase/migrations/20261209000000_notes.sql', '-f', 'tests/sql/notes.test.sql',
       '-f', 'supabase/migrations/20261210000000_nudge_inapp.sql', '-f', 'supabase/migrations/20261210000000_nudge_inapp.sql',
       '-f', 'tests/sql/nudge-inapp.test.sql');
});

// Holiday modes (tree, Hanukkah, Kwanzaa) add two theme columns and tree_set_theme. Same file, so tests never share the database.
test('holiday-modes database change passes its checks', { skip: !url && 'TB_PG_URL is not set' }, () => {
  const psql = (...args) => execFileSync('psql', ['-q', '-v', 'ON_ERROR_STOP=1', url, ...args], { stdio: 'pipe' });
  psql('-c', 'drop schema if exists public cascade; create schema public;');
  // The migration runs twice: applying it again must change nothing.
  psql('-f', 'tests/sql/base.sql', '-f', 'tests/sql/fair-kit.base.sql',
       '-f', 'supabase/migrations/20261212000000_holiday_modes.sql', '-f', 'supabase/migrations/20261212000000_holiday_modes.sql',
       '-f', 'tests/sql/holiday-modes.test.sql');
});

// "Send me a test" builds on notes. Same file, so tests never share the database.
test('push test database change passes its checks', { skip: !url && 'TB_PG_URL is not set' }, () => {
  const psql = (...args) => execFileSync('psql', ['-q', '-v', 'ON_ERROR_STOP=1', url, ...args], { stdio: 'pipe' });
  psql('-c', 'drop schema if exists public cascade; create schema public;');
  psql('-f', 'tests/sql/base.sql', '-f', 'supabase/migrations/20261205000000_keep_players.sql');
  psql('-c', "do $$ begin if not exists (select 1 from pg_roles where rolname = 'anon') then create role anon; end if; end $$;");
  psql('-c', 'alter default privileges in schema public grant execute on functions to anon, authenticated; alter default privileges in schema public grant all on tables to anon, authenticated;');
  psql('-f', 'supabase/migrations/20261209000000_notes.sql',
       '-f', 'supabase/migrations/20261211000000_push_test.sql', '-f', 'supabase/migrations/20261211000000_push_test.sql',
       '-f', 'tests/sql/push-test.test.sql');
});

// Battle anyone in the game (lobby and direct battles) builds on notes and holiday modes. Same file, so tests never share the database.
test('battle lobby database change passes its checks', { skip: !url && 'TB_PG_URL is not set' }, () => {
  const psql = (...args) => execFileSync('psql', ['-q', '-v', 'ON_ERROR_STOP=1', url, ...args], { stdio: 'pipe' });
  psql('-c', 'drop schema if exists public cascade; create schema public;');
  psql('-f', 'tests/sql/base.sql', '-f', 'tests/sql/fair-kit.base.sql', '-f', 'supabase/migrations/20261205000000_keep_players.sql');
  psql('-c', 'alter default privileges in schema public grant execute on functions to anon, authenticated; alter default privileges in schema public grant all on tables to anon, authenticated;');
  // The notes test file adds the live match columns the trimmed base copy leaves out. The new migration runs twice.
  psql('-f', 'supabase/migrations/20261209000000_notes.sql', '-f', 'tests/sql/notes.test.sql',
       '-f', 'supabase/migrations/20261212000000_holiday_modes.sql',
       '-f', 'supabase/migrations/20261213000000_battle_lobby.sql', '-f', 'supabase/migrations/20261213000000_battle_lobby.sql',
       '-f', 'tests/sql/battle-lobby.test.sql');
});

test('turn reminder and later hours pass their checks', { skip: !url && 'TB_PG_URL is not set' }, () => {
  const psql = (...args) => execFileSync('psql', ['-q', '-v', 'ON_ERROR_STOP=1', url, ...args], { stdio: 'pipe' });
  psql('-c', 'drop schema if exists public cascade; create schema public;');
  psql('-f', 'tests/sql/base.sql', '-f', 'tests/sql/fair-kit.base.sql', '-f', 'supabase/migrations/20261205000000_keep_players.sql');
  psql('-c', 'alter default privileges in schema public grant execute on functions to anon, authenticated; alter default privileges in schema public grant all on tables to anon, authenticated;');
  // Every earlier notes change first, then the new migration twice (it must be safe to run again).
  psql('-f', 'supabase/migrations/20261209000000_notes.sql', '-f', 'tests/sql/notes.test.sql',
       '-f', 'supabase/migrations/20261210000000_nudge_inapp.sql', '-f', 'supabase/migrations/20261211000000_push_test.sql',
       '-f', 'supabase/migrations/20261212000000_holiday_modes.sql', '-f', 'supabase/migrations/20261213000000_battle_lobby.sql',
       '-f', 'supabase/migrations/20261214000000_turn_reminder.sql', '-f', 'supabase/migrations/20261214000000_turn_reminder.sql',
       '-f', 'tests/sql/turn-reminder.test.sql');
});

test('comeback alerts and friends board pass their checks', { skip: !url && 'TB_PG_URL is not set' }, () => {
  const psql = (...args) => execFileSync('psql', ['-q', '-v', 'ON_ERROR_STOP=1', url, ...args], { stdio: 'pipe' });
  psql('-c', 'drop schema if exists public cascade; create schema public;');
  psql('-f', 'tests/sql/base.sql', '-f', 'tests/sql/fair-kit.base.sql', '-f', 'supabase/migrations/20261205000000_keep_players.sql');
  psql('-c', 'alter default privileges in schema public grant execute on functions to anon, authenticated; alter default privileges in schema public grant all on tables to anon, authenticated;');
  // Every earlier notes change first, then the new migration twice (it must be safe to run again).
  psql('-f', 'supabase/migrations/20261209000000_notes.sql', '-f', 'tests/sql/notes.test.sql',
       '-f', 'supabase/migrations/20261210000000_nudge_inapp.sql', '-f', 'supabase/migrations/20261211000000_push_test.sql',
       '-f', 'supabase/migrations/20261212000000_holiday_modes.sql', '-f', 'supabase/migrations/20261213000000_battle_lobby.sql',
       '-f', 'supabase/migrations/20261214000000_turn_reminder.sql', '-f', 'tests/sql/turn-reminder.test.sql',
       '-f', 'supabase/migrations/20261215000000_comeback_alerts.sql', '-f', 'supabase/migrations/20261215000000_comeback_alerts.sql',
       '-f', 'tests/sql/comeback-alerts.test.sql');
});

test('a nudge gets the 3-hour reminder too', { skip: !url && 'TB_PG_URL is not set' }, () => {
  const psql = (...args) => execFileSync('psql', ['-q', '-v', 'ON_ERROR_STOP=1', url, ...args], { stdio: 'pipe' });
  psql('-c', 'drop schema if exists public cascade; create schema public;');
  psql('-f', 'tests/sql/base.sql', '-f', 'tests/sql/fair-kit.base.sql', '-f', 'supabase/migrations/20261205000000_keep_players.sql');
  psql('-c', 'alter default privileges in schema public grant execute on functions to anon, authenticated; alter default privileges in schema public grant all on tables to anon, authenticated;');
  // Every earlier notes change first, then the new migration twice (it must be safe to run again).
  psql('-f', 'supabase/migrations/20261209000000_notes.sql', '-f', 'tests/sql/notes.test.sql',
       '-f', 'supabase/migrations/20261210000000_nudge_inapp.sql', '-f', 'supabase/migrations/20261211000000_push_test.sql',
       '-f', 'supabase/migrations/20261212000000_holiday_modes.sql', '-f', 'supabase/migrations/20261213000000_battle_lobby.sql',
       '-f', 'supabase/migrations/20261214000000_turn_reminder.sql', '-f', 'tests/sql/turn-reminder.test.sql',
       '-f', 'supabase/migrations/20261215000000_comeback_alerts.sql', '-f', 'tests/sql/comeback-alerts.test.sql',
       '-f', 'supabase/migrations/20261216000000_nudge_reminder.sql', '-f', 'supabase/migrations/20261216000000_nudge_reminder.sql',
       '-f', 'tests/sql/nudge-reminder.test.sql');
});

test('quick reacts keep to the set, the limits and no push', { skip: !url && 'TB_PG_URL is not set' }, () => {
  const psql = (...args) => execFileSync('psql', ['-q', '-v', 'ON_ERROR_STOP=1', url, ...args], { stdio: 'pipe' });
  psql('-c', 'drop schema if exists public cascade; create schema public;');
  psql('-f', 'tests/sql/base.sql', '-f', 'tests/sql/fair-kit.base.sql', '-f', 'supabase/migrations/20261205000000_keep_players.sql');
  psql('-c', 'alter default privileges in schema public grant execute on functions to anon, authenticated; alter default privileges in schema public grant all on tables to anon, authenticated;');
  // Every earlier notes change first, then the new migration twice (it must be safe to run again).
  psql('-f', 'supabase/migrations/20261209000000_notes.sql', '-f', 'tests/sql/notes.test.sql',
       '-f', 'supabase/migrations/20261210000000_nudge_inapp.sql', '-f', 'supabase/migrations/20261211000000_push_test.sql',
       '-f', 'supabase/migrations/20261212000000_holiday_modes.sql', '-f', 'supabase/migrations/20261213000000_battle_lobby.sql',
       '-f', 'supabase/migrations/20261214000000_turn_reminder.sql', '-f', 'supabase/migrations/20261215000000_comeback_alerts.sql',
       '-f', 'supabase/migrations/20261216000000_nudge_reminder.sql',
       '-f', 'supabase/migrations/20261217000000_quick_reacts.sql', '-f', 'supabase/migrations/20261217000000_quick_reacts.sql',
       '-f', 'tests/sql/quick-reacts.test.sql');
});

test('dare tracker keeps who a dare is for, when it went out and when it was opened', { skip: !url && 'TB_PG_URL is not set' }, () => {
  const psql = (...args) => execFileSync('psql', ['-q', '-v', 'ON_ERROR_STOP=1', url, ...args], { stdio: 'pipe' });
  psql('-c', 'drop schema if exists public cascade; create schema public;');
  psql('-f', 'tests/sql/base.sql', '-f', 'tests/sql/fair-kit.base.sql', '-f', 'supabase/migrations/20261205000000_keep_players.sql');
  psql('-c', 'alter default privileges in schema public grant execute on functions to anon, authenticated; alter default privileges in schema public grant all on tables to anon, authenticated;');
  // Every earlier change first, then the new migration twice (it must be safe to run again).
  psql('-f', 'supabase/migrations/20261209000000_notes.sql',
       '-f', 'supabase/migrations/20261210000000_nudge_inapp.sql', '-f', 'supabase/migrations/20261211000000_push_test.sql',
       '-f', 'supabase/migrations/20261212000000_holiday_modes.sql', '-f', 'supabase/migrations/20261213000000_battle_lobby.sql',
       '-f', 'supabase/migrations/20261214000000_turn_reminder.sql', '-f', 'supabase/migrations/20261215000000_comeback_alerts.sql',
       '-f', 'supabase/migrations/20261216000000_nudge_reminder.sql', '-f', 'supabase/migrations/20261217000000_quick_reacts.sql',
       '-f', 'supabase/migrations/20261218000000_dare_tracker.sql', '-f', 'supabase/migrations/20261218000000_dare_tracker.sql',
       '-f', 'tests/sql/dare-tracker.test.sql');
  // The battles list still passes its own checks with the new fields on it.
  psql('-f', 'tests/sql/keep-players.test.sql');
});
