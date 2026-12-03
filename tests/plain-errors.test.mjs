// Tests for plainErr in public/index.html: what a player reads when something fails.
// Run with: node --test tests/
// Server messages are written for players and pass through; technical ones become a plain line.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const game = readFileSync(new URL('../public/index.html', import.meta.url), 'utf8');
const start = game.indexOf('const TECH_ERR');
const end = game.indexOf('\n}\n', game.indexOf('function plainErr', start)) + 2;
assert.ok(start > 0 && end > start, 'TECH_ERR and plainErr are in the game file');
// Load the two definitions on their own, with a navigator that says we are online.
const load = onLine => new Function('navigator', game.slice(start, end) + '\nreturn plainErr;')({ onLine });
const plainErr = load(true);
const FALLBACK = 'Could not start the match. Try again.';

test('server messages written for players show as they are', () => {
  for (const m of ['Not your turn', 'No match with that code', 'That match already has two players',
    'Rematch sent. Waiting for your friend', 'You just nudged. Give them a minute', 'No firework left']) {
    assert.equal(plainErr(new Error(m), FALLBACK), m);
  }
});

test('a dropped connection says so plainly', () => {
  for (const m of ['Failed to fetch', 'NetworkError when attempting to fetch resource.', 'Load failed', 'The operation was aborted.']) {
    assert.equal(plainErr(new Error(m), FALLBACK), 'Lost the connection. Try again in a moment.');
  }
});

test('technical messages become the fallback line', () => {
  for (const m of ["Cannot read properties of null (reading 'match')", 'TypeError: x is undefined',
    'new row violates row-level security policy', 'Could not find the function public.tree_join in the schema cache',
    'JWT expired', 'Edge Function returned a non-2xx status code', 'not your turn', '', 'x'.repeat(120),
    'Invalid array length', 'Maximum call stack size exceeded', 'Unexpected save reply', 'Clipboard API missing']) {
    assert.equal(plainErr(new Error(m), FALLBACK), FALLBACK, m);
  }
  // JavaScript's own errors never pass, even when the message looks like a sentence.
  assert.equal(plainErr(new ReferenceError('MissingGameState is not defined'), FALLBACK), FALLBACK);
  assert.equal(plainErr(new RangeError('Too far'), FALLBACK), FALLBACK);
  assert.equal(plainErr(new TypeError('Not your turn'), FALLBACK), FALLBACK);
  assert.equal(plainErr(null, FALLBACK), FALLBACK);
  assert.equal(plainErr('a string', FALLBACK), FALLBACK);
});

test('being offline never hides a message the player can act on', () => {
  const offline = load(false);
  assert.equal(offline(new Error('Nothing left to hit there'), FALLBACK), 'Nothing left to hit there');
  const unkind = Object.assign(new Error('Please keep your note kind'), { unkind: true });
  assert.equal(offline(unkind, FALLBACK), 'Please keep your note kind');
  assert.equal(offline(new TypeError("Cannot read properties of null (reading 'x')"), FALLBACK), 'Lost the connection. Try again in a moment.');
});

test('every caught error in a toast goes through plainErr or a fixed line', () => {
  // A raw e.message straight into a toast can show a player "TypeError". The battle-screen paths must not.
  const stop = game.indexOf('// Tree Battle: "Challenge anyone"');
  assert.ok(stop > start, 'the Challenge anyone module still starts after the main game script');
  const main = game.slice(start, stop);
  const raw = [...main.matchAll(/toast\((e|err)\.message[,)]/g)];
  assert.equal(raw.length, 0, 'found toast(e.message) without plainErr');
});
