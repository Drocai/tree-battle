// Fresh home (Dec 11 2026): a first-time player sees two ways to start and the Advent door, not nine cards.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const game = readFileSync(new URL('../public/index.html', import.meta.url), 'utf8');

test('a fresh home hides the extra modes until a first battle is done or MORE WAYS TO PLAY is tapped', () => {
  assert.match(game, /\.modes\.fresh #btnWorld,\.modes\.fresh #btnTimed,\.modes\.fresh #btnTrail,\.modes\.fresh #btnLights,\.modes\.fresh #btnLocker,\.modes\.fresh #btnStudio,\.modes\.fresh #btnMM,\.modes\.fresh #btnDefense\{display:none\}/);
  assert.match(game, /const fresh = played\(\) < 1 && !prefsGet\(\)\.allModes;/);
  assert.match(game, /id="btnMore" type="button" hidden>MORE WAYS TO PLAY</);
});

test('the two ways to start and the Advent door are never hidden', () => {
  const css = game.slice(game.indexOf('.modes.fresh'), game.indexOf('{display:none}', game.indexOf('.modes.fresh')));
  for (const id of ['btnCreate', 'btnSolo', 'btnAdvent']) assert.ok(!css.includes('#' + id), id + ' stays visible');
});

test('the home screen re-checks every time it shows, so it opens up after the first finished battle', () => {
  assert.match(game, /if \(which === 'lobby'\) focusModes\(\);/);
  assert.match(game, /function renderModes\(\) \{ worldBanner\(\); focusModes\(\); \}/);   // loading or restoring a player re-checks too
  assert.match(game, /\$\('btnMore'\)\.onclick = \(\) => \{ prefsSet\(\{ allModes: 1 \}\); focusModes\(\); \};/);
});
