// The way forward stays on screen (Dec 12 2026). On an iPhone in Safari (390 x 664 visible) READY!,
// ACCEPT THE CHALLENGE, SEND IT! and, in friend battles, LET'S BATTLE! sat below the bottom edge of the
// screen, so a new player had to guess that scrolling would find them. Each one is pinned to the bottom
// edge now and the rest of its screen scrolls behind it.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const game = readFileSync(new URL('../public/index.html', import.meta.url), 'utf8');

test('a pinned button sticks to the bottom edge and sits above what scrolls behind it', () => {
  assert.match(game, /\.goPin\{position:sticky;bottom:0;z-index:8;display:grid;gap:8px\}/);
  // inside a card the strip is the card's own colour, so it only shows when something scrolls under it
  assert.match(game, /\.ivWrap \.goPin\{[^}]*padding:16px 14px max\(10px,env\(safe-area-inset-bottom\)\);background:linear-gradient\(180deg,rgba\(8,22,52,0\),[^}]*#081634 34px\)\}/);
});

test('each screen on the way into a battle pins its main button', () => {
  for (const id of ['kitGo', 'ivSend', 'ivGo']) {
    assert.match(game, new RegExp(`<div class="goPin"><button class="pill green big" id="${id}" type="button">`), id + ' is pinned');
  }
  assert.match(game, /<div class="goPin" id="decGo">\s*<button class="pill green big" id="btnReady" type="button" disabled>READY!<\/button>\s*<button class="pill blue" id="btnShare" type="button" hidden>SEND CHALLENGE<\/button>\s*<\/div>/);
  // the card that opens an invite builds its button as it opens
  assert.match(game, /const next = el\('div', 'ivBtns goPin ivHide', body\); next\.id = 'ivNext';/);
});

test('the quieter choices stay in the card, below the pinned button', () => {
  assert.match(game, /id="ivGo" type="button">ACCEPT THE CHALLENGE<\/button><\/div>\s*<div class="ivBtns"><button class="linkBtn" id="ivOpenClose" type="button">Not now<\/button><\/div>/);
  assert.match(game, /id="ivSend" type="button">SEND IT!<\/button><\/div>\s*<div class="ivBtns">\s*<button class="pill ghost" id="ivCopy" type="button">COPY THE INVITE<\/button>/);
});

test('on the challenge card the name box comes first, so it shows above the pinned button', () => {
  const card = game.slice(game.indexOf('<div id="ivAccept"'), game.indexOf('id="ivGo"'));
  assert.ok(card.indexOf('id="ivName"') > 0 && card.indexOf('id="ivName"') < card.indexOf('class="ivGift"'), 'name box is above the weapons line');
  assert.ok(card.indexOf('class="ivGift"') < card.indexOf('id="holiPickIv"'), 'the battle pick still comes before the button');
});

test('the short, wide layout still places READY! and SEND CHALLENGE itself', () => {
  // the wrapper steps aside inside the side-by-side layout (itch's embed, a laptop, a phone on its side)
  const wide = game.slice(game.indexOf('@media (orientation:landscape) and (min-width:720px) and (max-height:760px){'));
  const block = wide.slice(0, wide.indexOf('\n}') + 2);
  // ...and its sky strip is not drawn there: a wrapper that steps aside would stretch the strip over the whole screen
  assert.match(block, /#btnReady\{grid-area:ready\}#btnShare\{grid-area:share;align-self:start\}\n  #decGo\{display:contents\}#decGo::before\{content:none\}\n\}/);
});

test("the challenge card's last step is part of the card, so ACCEPT can pin on a short screen", () => {
  assert.match(game, /#ivAccept\{display:contents\}/);
  assert.match(game, /\.ivHide\{display:none!important\}/);   // and it still hides until its moment
});

test('a tap on a name ribbon reaches the spot underneath it', () => {
  // "Frasty's Tree" hangs over row A of their tree and "Your Tree" over row H of yours; the middle spots were half covered
  assert.match(game, /\.ribbon\{pointer-events:none\}/);
});

test('in a slim pill the picked dot hangs off the corner, clear of the name', () => {
  assert.match(game, /\.holiPick\.slim \.hpOpt\[aria-checked="true"\]::after\{top:-6px;right:-6px;width:13px;height:13px\}/);
});
