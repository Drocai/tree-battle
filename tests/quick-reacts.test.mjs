// Quick reacts: players send each other set holiday stickers and set lines, never typed words.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const game = readFileSync(new URL('../public/index.html', import.meta.url), 'utf8');
const sql = readFileSync(new URL('../supabase/migrations/20261217000000_quick_reacts.sql', import.meta.url), 'utf8');
const mod = game.match(/var Reacts = \(\(\) => \{[\s\S]*?\n\}\)\(\);\n/)[0];

const serverKeys = () => [...sql.match(/create or replace function public\.tree_react_keys\(\)[\s\S]*?array\[([\s\S]*?)\]/)[1].matchAll(/'([a-z_]+)'/g)].map(m => m[1]).sort();
const clientKeys = () => {
  const lines = [...mod.match(/const LINES = \[([\s\S]*?)\];/)[1].matchAll(/\['([a-z_]+)', '/g)].map(m => m[1]);
  const stick = [...mod.match(/const STICK = \{([\s\S]*?)\};/)[1].matchAll(/([a-z]_[a-z]+): \[/g)].map(m => m[1]);
  return [...lines, ...stick].sort();
};

test('the game offers exactly the set the server accepts', () => {
  assert.deepEqual(clientKeys(), serverKeys());
  assert.equal(serverKeys().length, 20, '8 lines and 4 stickers for each of the 3 looks');
});

test('each look has its own four stickers, drawn in the game kit', () => {
  const set = mod.match(/const SET = \{([\s\S]*?)\};/)[1];
  assert.match(set, /tree: \['x_flake', 'x_elf', 'x_deer', 'x_frasty'\]/);
  assert.match(set, /hanukkah: \['h_dreidel', 'h_gelt', 'h_donut', 'h_latke'\]/);
  assert.match(set, /kwanzaa: \['k_drum', 'k_corn', 'k_kente', 'k_basket'\]/);
  // Hanukkah and Kwanzaa stickers reuse their weapon art: never a menorah, kinara or candle.
  assert.doesNotMatch(mod, /Art\.(menorah|kinara)|flame\(/);
  assert.doesNotMatch(mod, /[\u{1F300}-\u{1FAFF}]/u, 'no emoji: everything is drawn');
});

test('nothing typed can be sent or shown', () => {
  assert.doesNotMatch(mod, /<input|<textarea|contenteditable|prompt\(/i, 'no place to type');
  assert.match(mod, /if \(!KEYS\.includes\(k\) \|\| !can\(g\)\) return;/, 'only keys from the set go out');
  assert.match(mod, /if \(!KEYS\.includes\(k\)\) return;/, 'only keys from the set are shown');
  // A name is set as text, never as markup.
  assert.match(mod, /w\.textContent = whoTx;/);
  assert.match(mod, /s\.textContent = words\(k\);/);
  assert.match(sql, /if not \(v_k = any \(tree_react_keys\(\)\)\) then raise exception 'That react is not in the set'/);
});

test('limits on both sides, and no push notification', () => {
  assert.match(mod, /const COOL_MS = 3000, PER_MIN = 5,/);
  assert.match(sql, /interval '3 seconds'/);
  assert.match(sql, /order by \(a\.x->>'i'\)::bigint desc limit 12/, 'only the newest 12 are kept');
  assert.match(sql, /if n >= 5 then/);
  assert.match(sql, /if v_n >= 40 then/);
  assert.doesNotMatch(sql, /tree_note_put|tree_note_queue/, 'reacts never queue a push');
  assert.doesNotMatch(sql.match(/update tree_matches set[\s\S]*?returning/)[0], /updated_at/, 'My Battles order and the quiet nudge stay as they were');
});

test('players can hide one friend or switch reacts off', () => {
  assert.match(mod, /if \(!on\(\) \|\| isMuted\(name\) \|\| isRandom\(g\)\) return;/);
  assert.match(game, /switchRow\('Quick reacts', /);
  assert.match(mod, /const on = \(\) => !prefsGet\(\)\.reactsOff;/);
});

test('the game hooks are in place', () => {
  assert.match(game, /if \(typeof Reacts !== 'undefined'\) Reacts\.sync\(\);/, 'battle screen');
  assert.match(game, /if \(typeof Reacts !== 'undefined'\) Reacts\.onResult\(m\);/, 'result screen');
  assert.match(game, /if \(typeof Reacts !== 'undefined'\) Reacts\.leave\(\);/, 'leaving a battle');
  assert.match(game, /id="btnReact"/);
  assert.match(game, /id="vReactGG"/);
  assert.match(readFileSync(new URL('../public/privacy.html', import.meta.url), 'utf8'), /quick reacts you send in a match/);
});
