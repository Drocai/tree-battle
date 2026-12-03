// Tests for resultGrid in public/index.html: the 8x8 emoji picture in the copied result text.
// Run with: node --test tests/
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const game = readFileSync(new URL('../public/index.html', import.meta.url), 'utf8');
const start = game.indexOf('function resultGrid(');
const end = game.indexOf('\n}\n', start) + 2;
assert.ok(start > 0 && end > start, 'resultGrid is in the game file');
const resultGrid = new Function('SIZE', 'key', game.slice(start, end) + '\nreturn resultGrid;')(8, (r, c) => r + ',' + c);

const TREE = '\u{1F7E9}', MISS = '❄️', HIT = '\u{1F4A5}', STAR = '⭐';

test('an untouched tree is 8 rows of 8 branches', () => {
  const rows = resultGrid([]).split('\n');
  assert.equal(rows.length, 8);
  for (const r of rows) assert.equal(r, TREE.repeat(8));
});

test('each throw lands in its own spot', () => {
  const rows = resultGrid([
    { k: '0,0', hit: true, t: 'top' }, { k: '0,1', hit: true, t: 'top' },
    { k: '3,4', hit: false }, { k: '7,7', hit: true, t: 'orn' },
  ]).split('\n');
  assert.equal(rows[0], STAR + STAR + TREE.repeat(6));
  assert.equal(rows[3], TREE.repeat(4) + MISS + TREE.repeat(3));
  assert.equal(rows[7], TREE.repeat(7) + HIT);
});
