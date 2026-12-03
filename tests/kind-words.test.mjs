// Tests for the kind-words filter (netlify/edge-functions/lib/kind-words.js) and its copy in the game.
// Run with: node --test tests/
// This file has to spell out a few rude words to check they're caught. That's the only place they appear.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { unkind, name, note } from '../netlify/edge-functions/lib/kind-words.js';
import { cleanName } from '../netlify/edge-functions/preview.js';

const block = text => {
  const a = text.indexOf('/* KIND-WORDS:BEGIN */'), b = text.indexOf('/* KIND-WORDS:END */');
  assert.ok(a >= 0 && b > a, 'KIND-WORDS markers are present');
  return text.slice(a, b);
};

test('the game and the link previews use the same list', () => {
  const src = readFileSync(new URL('../netlify/edge-functions/lib/kind-words.js', import.meta.url), 'utf8');
  const game = readFileSync(new URL('../public/index.html', import.meta.url), 'utf8');
  assert.equal(block(game), block(src), 'copy the KIND-WORDS block from lib/kind-words.js into public/index.html');
});

test('rude words are caught, however they are spelled', () => {
  for (const s of ['fuck', 'F U C K', 'f.u.c.k', 'fuuuuck', 'Fück', 'sh1t', '$hit', 'b1tch', 'ass', '@ss', 'asssss', 'a s s',
    'dumbass', 'BIGDICK', 'dickhead', 'PUSSY', 'porn star', 'SEXY GIRL', 'BOOBS', 'kys']) assert.ok(unkind(s), s);
});

test('ordinary names and notes are left alone', () => {
  for (const s of ['Nova', 'Kenna', 'Ashley', 'Cassidy', 'Class', 'Bass', 'Grass', 'Dickens', 'Dickinson', 'Hancock', 'Peacock',
    'Scunthorpe', 'Niger', 'Nigel', 'Night', 'Essex', 'Sussex', 'Assassin', 'Therapist', 'Analyse', 'Hello', 'Hellooo', 'Shiitake',
    'Torpedo', 'Speedo', 'Pedro', 'Titus', 'Cumberland', 'Bob', 'Bobby', 'As if', 'Ho ho ho', 'Kill your tree',
    'Merry Christmas!', 'Good luck finding my ornaments', 'Pass the snowball', '']) assert.ok(!unkind(s), s);
});

test('names fall back and notes empty out', () => {
  assert.equal(name('Nova', 'A FRIEND'), 'Nova');
  assert.equal(name('SH1T', 'A FRIEND'), 'A FRIEND');
  assert.equal(note('Merry Christmas!'), 'Merry Christmas!');
  assert.equal(note('your tree is shit'), '');
});

test('link previews never print a rude name', () => {
  assert.equal(cleanName('fuuuck'), 'A friend');
  assert.equal(cleanName('nova'), 'NOVA');
});
