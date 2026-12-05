// Personal result cards, the game's side: what the server is sent for a card's preview, and the share link
// falling back to the plain one whenever the card can't be saved.
// Run with: node --test tests/
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const game = readFileSync(new URL('../public/index.html', import.meta.url), 'utf8');
const pick = (startMark, endMark = '\n}\n') => {
  const s = game.indexOf(startMark);
  assert.ok(s > 0, `${startMark} is in the game file`);
  return game.slice(s, game.indexOf(endMark, s) + endMark.length);
};
const oppOf = s => (s === 'A' ? 'B' : 'A');
const infoFor = (m, seat = 'A') =>
  new Function('lastResult', 'game', 'oppOf', pick('function resultCardInfo') + 'return resultCardInfo;')(m, { seat }, oppOf);

test('a battle card names the winner and the loser with their hits', () => {
  const m = { over: { winner: 'B' }, a_name: 'DAD', b_name: 'KENNA', a_hits: 6, b_hits: 14 };
  assert.deepEqual(infoFor(m, 'A')('battle'), { w: 'KENNA', l: 'DAD', wh: 14, lh: 6 });
  assert.deepEqual(infoFor(m, 'B')('battle'), { w: 'KENNA', l: 'DAD', wh: 14, lh: 6 });
});

test('a tree card names its owner, the rival and the result', () => {
  const m = { over: { winner: 'A' }, a_name: 'DAD', b_name: '', code: 'VS CPU', a_hits: 14, b_hits: 3 };
  assert.deepEqual(infoFor(m, 'A')('tree'), { by: 'DAD', vs: 'Frasty', r: 'w' });
});

test('a player with no name yet is left out, never sent as PLAYER', () => {
  const m = { over: { winner: 'A' }, a_name: 'PLAYER', b_name: 'KENNA', a_hits: 14, b_hits: 2 };
  assert.deepEqual(infoFor(m, 'A')('battle'), { w: '', l: 'KENNA', wh: 14, lh: 2 });
  assert.equal(infoFor(m, 'A')('tree').by, '');
});

const linkFor = ({ online = true, site = 'https://tree-battle.netlify.app', me, rpc } = {}) => {
  const calls = [];
  class RemoteGame { rpc(fn, args) { calls.push([fn, args]); return rpc ? rpc(fn, args) : Promise.resolve('ABCDEFGHJK'); } }
  const store = { get: () => me };
  const f = new Function('ONLINE', 'siteLink', 'store', 'resultCardSVG', 'resultCardInfo', 'svgToJpeg', 'blobToDataUrl', 'RemoteGame', 'console',
    'const resultCards = new WeakMap();\n' + pick('async function resultCardLink') + 'return resultCardLink;')(
    online, p => (site ? site + p : ''), store, () => '<svg/>', () => ({ w: 'DAD', l: 'KENNA', wh: 14, lh: 3 }),
    async () => ({ size: 1000 }), async () => 'data:image/jpeg;base64,/9j/', RemoteGame, { warn: () => {} });
  return { f, calls };
};
const ME = { id: '11111111-2222-4333-8444-555555555555', token: '66666666-7777-4888-9999-000000000000' };

test('a saved card shares its own /r/ link, and the same result reuses it', async () => {
  const { f, calls } = linkFor({ me: ME }), result = {};
  assert.equal(await f('battle', result), 'https://tree-battle.netlify.app/r/ABCDEFGHJK');
  assert.equal(await f('battle', result), 'https://tree-battle.netlify.app/r/ABCDEFGHJK');
  assert.equal(calls.length, 1);
  assert.equal(calls[0][0], 'tree_result_card_put');
  assert.deepEqual(Object.keys(calls[0][1]), ['p_id', 'p_token', 'p_kind', 'p_info', 'p_image']);
});

test('no card is saved without a player, offline, or in a portal build', async () => {
  for (const o of [{ me: null }, { me: { id: 'x', token: 'y' } }, { me: ME, online: false }, { me: ME, site: '' }]) {
    const { f, calls } = linkFor(o);
    assert.equal(await f('battle', {}), null);
    assert.equal(calls.length, 0);
  }
});

test('a server refusal falls back to the plain link and lets a later tap try again', async () => {
  let n = 0;
  const { f, calls } = linkFor({ me: ME, rpc: () => (++n === 1 ? Promise.reject(new Error('Too many cards today')) : Promise.resolve('ZZZZZZZZZZ')) });
  const result = {};
  assert.equal(await f('tree', result), null);
  assert.equal(await f('tree', result), 'https://tree-battle.netlify.app/r/ZZZZZZZZZZ');
  assert.equal(calls.length, 2);
});

test('an odd answer from the server is never put in a link', async () => {
  const { f } = linkFor({ me: ME, rpc: () => Promise.resolve('../../evil') });
  assert.equal(await f('battle', {}), null);
});

test('the wide card is the 1200x630 link picture and the share waits for it', () => {
  assert.match(pick('function resultCardSVG'), /const card = wide \? Art\.linkCard : Art\.shareCard;/);
  assert.match(pick('async function resultCardLink'), /resultCardSVG\(kind, true\)/);
  assert.match(pick('async function resultCardLink'), /svgToJpeg\(svg, 1200, 630\)/);
});

test('a shared card link opens with its picture and its own words', () => {
  const Kind = { name: (v, fb) => (/FUCK/i.test(v) ? fb : v) };
  const title = new Function('Kind', pick('function sharedCardTitle') + 'return sharedCardTitle;')(Kind);
  assert.equal(title({ kind: 'battle', info: { w: 'FUCK YOU', l: 'DAD' } }), null);   // an unkind name never reaches the heading
  assert.equal(title({ kind: 'tree', info: { by: 'DAD', vs: 'FUCK YOU', r: 'w' } }), "DAD's Christmas tree");
  assert.equal(title({ kind: 'battle', info: { w: 'KENNA', l: 'DAD', wh: 14, lh: 6 } }), 'KENNA crushed DAD!');
  assert.equal(title({ kind: 'tree', info: { by: 'DAD', vs: 'Frasty', r: 'w' } }), "DAD's tree beat Frasty!");
  assert.equal(title({ kind: 'tree', info: { by: 'DAD', vs: 'KENNA', r: 'l' } }), "DAD's tree after a battle with KENNA");
  assert.equal(title({ kind: 'battle', info: { l: 'DAD' } }), null);   // no winner's name: the general heading stays
  assert.equal(title(null), null);
  assert.match(game, /else if \(\/\^\\\/r\\\/\[A-Za-z0-9\]\{10\}\\\/\?\$\/\.test\(location\.pathname\)\)/);
  assert.match(pick('function sharedCard(id)'), /\$\('rcPic'\)\.src = '\/r\/' \+ id \+ '\.jpg';/);
});

test('the welcome offers a tree of their own first, and Frasty only as a choice', () => {
  const html = game.slice(game.indexOf('<div class="overlay" id="rcWelcome"'), game.indexOf('<div class="overlay" id="dareName"'));
  assert.ok(html.indexOf('id="rcDare"') < html.indexOf('id="rcFrasty"'));
  assert.match(html, /id="rcClose"/);
  assert.match(game, /#myBattles\.show, #rcWelcome\.show,/);   // nothing else pops up over it
});
