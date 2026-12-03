// Tests for keyboard play in public/index.html: arrow keys move around their tree, Enter throws.
// Run with: node --test tests/
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const game = readFileSync(new URL('../public/index.html', import.meta.url), 'utf8');
const start = game.indexOf('const ARROW_STEP');
const end = game.indexOf('\n}\n', start) + 2;
assert.ok(start > 0 && end > start, 'stepSpot is in the game file');
const parseKey = k => { const m = /^([0-7]),([0-7])$/.exec(String(k)); return m ? [+m[1], +m[2]] : null; };
const stepSpot = new Function('SIZE', 'key', 'parseKey', game.slice(start, end) + '\nreturn stepSpot;')(8, (r, c) => r + ',' + c, parseKey);

test('each arrow moves one spot', () => {
  assert.equal(stepSpot('3,3', 'ArrowUp'), '2,3');
  assert.equal(stepSpot('3,3', 'ArrowDown'), '4,3');
  assert.equal(stepSpot('3,3', 'ArrowLeft'), '3,2');
  assert.equal(stepSpot('3,3', 'ArrowRight'), '3,4');
});

test('the edge of the tree stops the move instead of wrapping', () => {
  assert.equal(stepSpot('0,0', 'ArrowUp'), '0,0');
  assert.equal(stepSpot('0,0', 'ArrowLeft'), '0,0');
  assert.equal(stepSpot('7,7', 'ArrowDown'), '7,7');
  assert.equal(stepSpot('7,7', 'ArrowRight'), '7,7');
});

test('other keys and bad spots do nothing', () => {
  assert.equal(stepSpot('3,3', 'Enter'), null);
  assert.equal(stepSpot('3,3', 'a'), null);
  assert.equal(stepSpot('9,9', 'ArrowUp'), null);
});

test('their tree is a grid with one tab stop, and the weapons are reachable', () => {
  assert.match(game, /cell\.setAttribute\('role', 'gridcell'\); cell\.tabIndex = r \|\| c \? -1 : 0;/);
  assert.match(game, /row\.setAttribute\('role', 'row'\)/);
  assert.match(game, /b\.setAttribute\('role', 'grid'\)/);
  assert.match(game, /\.gridrow\{display:contents\}/);
  assert.match(game, /tabindex="\$\{usable \? 0 : -1\}" aria-pressed=/);
  assert.match(game, /\.board \.cell:focus-visible\{outline:3px solid/);
});
