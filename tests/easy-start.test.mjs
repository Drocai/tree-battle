// Easy start (Dec 2026): a first-time player goes from a dare link to playing with nothing in the way.
// Install and push notifications are optional extras offered once, after a finished battle.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const game = readFileSync(new URL('../public/index.html', import.meta.url), 'utf8');

test('nothing is asked before a first battle has finished', () => {
  // One exception (Dec 9): the moment a first friend battle's turn ends with a hit, the player is waiting on a friend.
  assert.match(game, /Nothing interrupts a first battle, except the moment its first turn ends with a hit[^\n]*\n    if \(played\(\) < 1 && kind !== 'wait'\) return false;/);
});

test('the one heads-up ask comes after a finished friend battle, on the next home screen', () => {
  assert.match(game, /prefsSet\(\{ played: pl \+ 1,[^\n]*\n[^\n]*\n    if \(game\.kind === 'online' && typeof Notes !== 'undefined' && Notes\) Notes\.moment\('done', false\);/);
  assert.match(game, /done: \['GREAT BATTLE!', /);
});

test('the home-screen tip waits only while the heads-up card is queued or showing', () => {
  assert.match(game, /\(typeof Notes === 'undefined' \|\| !Notes \|\| !Notes\.pending \|\| !Notes\.pending\(\)\) &&/);
  assert.match(game, /pending: \(\) => !!queued \|\| !!document\.querySelector\('#noteAsk\.show'\) \};/);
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

test('the queued ask waits for celebrations and unlocks to close, and only shows on the home screen', () => {
  const fn = game.slice(game.indexOf('  function onLobby() {\n    if (queued) {'), game.indexOf('    seen(false); recheck();', game.indexOf('  function onLobby() {\n    if (queued) {')));
  assert.match(fn, /if \(screen !== 'lobby' \|\| queued !== k\) return;/);
  assert.match(fn, /if \(tbMomentBusy\(\) \|\| document\.querySelector\('\.instSheet\.show'\)\) \{ if \(\+\+tries < 30\) setTimeout\(tryAsk, 1000\); return; \}/);
  assert.match(fn, /queued = null; ask\(k, queuedWho\);/);
});
