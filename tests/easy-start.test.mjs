// Easy start (Dec 2026): a first-time player goes from a dare link to playing with nothing in the way.
// Install and push notifications are optional extras offered once, after a finished battle.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const game = readFileSync(new URL('../public/index.html', import.meta.url), 'utf8');

test('nothing is asked before a first battle has finished', () => {
  assert.match(game, /if \(played\(\) < 1\) return false;   \/\/ a first battle is never interrupted/);
});

test('the one heads-up ask comes after a finished friend battle, on the next home screen', () => {
  assert.match(game, /prefsSet\(\{ played: pl \+ 1,[^\n]*\n[^\n]*\n    if \(game\.kind === 'online' && typeof Notes !== 'undefined' && Notes\) Notes\.moment\('done', false\);/);
  assert.match(game, /done: \['GREAT BATTLE!', /);
});

test('the home-screen tip waits only while the heads-up card still has an ask to make', () => {
  assert.match(game, /\(typeof Notes === 'undefined' \|\| !Notes \|\| !Notes\.pending \|\| !Notes\.pending\(\)\) &&/);
  assert.match(game, /pending: \(\) => canAsk\(\) \};/);
});

test('the challenge card lets a friend pick Christmas Tree, Hanukkah or Kwanzaa, with the tree picked first', () => {
  const card = game.slice(game.indexOf('<div id="ivAccept"'), game.indexOf('id="ivGo"'));
  assert.match(card, /id="holiPickIv"/);
  assert.match(card, /data-theme="tree" role="radio" aria-checked="true"/);
  assert.match(card, /data-theme="hanukkah"/);
  assert.match(card, /data-theme="kwanzaa"/);
});

test('players read "notifications", never "notes"', () => {
  const shown = [...game.matchAll(/(?:toast\(|textContent = |<p[^>]*>)['"`]?([^'"`<]*)/g)].map(m => m[1]);
  for (const t of shown) assert.doesNotMatch(t, /\bnotes\b/i, `player-facing text says notes: ${t}`);
  assert.match(game, /row\('Notifications on this phone'/);
});
