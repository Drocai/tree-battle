// Rate it on itch (Dec 12 2026): inside itch.io's player, a counted battle ends with a link to rate or comment there.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const game = readFileSync(new URL('../public/index.html', import.meta.url), 'utf8');

test('the result screen has a hidden rate link to the itch page, opened in a new tab', () => {
  assert.match(game, /<div class="vRate" id="vRate" hidden><a class="pill blue" id="vRateGo" href="https:\/\/destroytheworld\.itch\.io\/tree-battle#comments" target="_blank" rel="noopener">RATE TREE BATTLE<\/a>/);
  assert.match(game, /\.vRate\[hidden\]\{display:none\}/);
});

test('it shows only inside itch.io and only for a battle that was counted', () => {
  assert.match(game, /\$\('vRate'\)\.hidden = view \|\| !onItch\(\);/);
  const fn = game.slice(game.indexOf('function onItch()'), game.indexOf('function showResult('));
  assert.match(fn, /itch\\\.zone\$/);
  const onItch = new Function('location', fn.replace(/^function onItch\(\) \{/, '').replace(/\}\s*$/, ''));
  assert.equal(onItch({ hostname: 'html-classic.itch.zone' }), true);
  assert.equal(onItch({ hostname: 'tree-battle.netlify.app' }), false);
  assert.equal(onItch({ hostname: 'notitch.zone.example.com' }), false);
});
