// Personal result cards, the server's side: the picture our server draws from a checked battle.
// The drawing itself (resvg + JPEG) needs packages the CI doesn't install; it was checked by hand
// (1200x630 JPEG, about 140 to 160 KB). These tests cover the words and the copy of the game's art.
// Run with: node --test tests/
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { build } from '../tools/card/build.mjs';
import { cardParts, cardSVG } from '../supabase/functions/tree-result-card/card.js';

const fn = p => readFileSync(new URL('../supabase/functions/tree-result-card/' + p, import.meta.url), 'utf8');
const A = [{ type: 'top', r: 0, c: 2 }, { type: 'lig', r: 2, c: 1, vert: true }, { type: 'gar', r: 3, c: 4 }, { type: 'orn', r: 5, c: 6 },
  { type: 'orn', r: 6, c: 2 }, { type: 'orn', r: 7, c: 5 }, { type: 'orn', r: 1, c: 7 }, { type: 'orn', r: 4, c: 0 }];
const spots = ['0,2', '0,3', '0,4', '0,5', '2,1', '3,1', '4,1', '3,4', '3,5', '5,6', '6,2', '7,5', '1,7', '4,0'];
const draw = (o = {}) => ({ kind: 'battle', me: 'A', cpu: false, winner: 'B', a_name: 'DAD', b_name: 'KENNA', a_pieces: A, b_pieces: A,
  a_shots: [{ k: '0,2', hit: true }, { k: '0,0', hit: false }], b_shots: spots.map(k => ({ k, hit: true })), ...o });

test('the server has an up-to-date copy of the game\'s drawing code and kind-words filter', () => {
  assert.equal(fn('art.js'), build(), 'run node tools/card/build.mjs');
  assert.equal(fn('kind-words.js'), readFileSync(new URL('../netlify/edge-functions/lib/kind-words.js', import.meta.url), 'utf8'));
});

test('a battle picture: both trees, every hit, from the sharer\'s side', () => {
  const p = cardParts(draw());
  assert.equal(p.title, 'KENNA crushed DAD!');
  assert.deepEqual(p.boards.map(b => [b.label, b.won, b.caption]), [['DAD', false, '14 of 14 knocked'], ['KENNA', true, '1 of 14 knocked']]);
  assert.deepEqual(p.boards[1].misses, ['0,0']);
  assert.deepEqual(p.boards[0].misses, []);
  assert.equal(cardParts(draw({ me: 'B' })).title, 'KENNA crushed DAD!');
  assert.equal(p.footer, 'Can you beat my tree? tree-battle.netlify.app');
  const svg = cardSVG(draw());
  assert.match(svg, /viewBox="0 0 1200 630"/);
  assert.match(svg, />KENNA crushed DAD!</);
});

test('a tree picture against Frasty, and a sharer with no name yet', () => {
  const won = draw({ kind: 'tree', cpu: true, winner: 'A', a_name: '', b_name: 'FRASTY', a_shots: spots.map(k => ({ k, hit: true })), b_shots: [{ k: '0,2', hit: true }, { k: '7,7', hit: false }] });
  const p = cardParts(won);
  assert.equal(p.title, 'My tree beat Frasty!');
  assert.equal(p.sub, '13 of 14 decorations still standing');
  assert.equal(p.foot2, 'Me: 14 throws, 100% on target');
  assert.deepEqual(p.boards[0].misses, ['7,7']);
  assert.equal(cardParts({ ...won, winner: 'B' }).title, 'Frasty crushed my tree!');
});

test('an unkind or missing name never reaches the picture', () => {
  assert.equal(cardParts(draw({ b_name: 'FUCK YOU' })).title, 'Friend crushed DAD!');
  assert.equal(cardParts(draw({ a_name: 'PLAYER' })).title, 'KENNA crushed me!');
  assert.match(cardSVG(draw({ b_name: '<script>' })), /&lt;script>/);   // drawn as text, never markup
});
