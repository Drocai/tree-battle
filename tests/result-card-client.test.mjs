// Personal result cards, the game's side: which battle the server is asked to draw (never a picture),
// and the share link falling back to the plain one whenever the card can't be saved.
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
const shotsOf = (m, seat) => m[seat.toLowerCase() + '_shots'] || [];
const slimPieces = pcs => pcs.map(p => ({ type: p.type, r: p.r, c: p.c, vert: !!p.vert, hue: p.hue || 0 }));
const battleFor = () => new Function('shotsOf', 'slimPieces', pick('function resultCardBattle') + 'return resultCardBattle;')(shotsOf, slimPieces);
const TREE = [{ type: 'top', r: 0, c: 0, cells: ['0,0'] }];

test('a friend battle is named by its code and seat token, and no picture is sent', () => {
  const m = { code: 'ABCD-1234', over: { winner: 'B' }, reveal: { a: TREE, b: TREE } };
  assert.deepEqual(battleFor()(m, { kind: 'online', match: { code: 'ABCD-1234' }, token: 'seat-token' }), { code: 'ABCD-1234', seat: 'seat-token' });
  // a different match on screen now, or no seat token: nothing to draw
  assert.equal(battleFor()(m, { kind: 'online', match: { code: 'ZZZZ-0000' }, token: 'seat-token' }), null);
  assert.equal(battleFor()(m, { kind: 'online', match: { code: 'ABCD-1234' } }), null);
});

test('a battle against Frasty sends both trees and every throw spot, nothing else', () => {
  const m = { code: 'VS CPU', over: { winner: 'A' }, a_name: 'DAD', b_name: 'Frasty', reveal: { a: TREE, b: TREE },
    a_shots: [{ k: '0,0', hit: true, a: 'snowball' }], b_shots: [{ k: '3,4', hit: false }] };
  assert.deepEqual(battleFor()(m, { kind: 'cpu', seat: 'A' }), { battle: { me: 'A', cpu: true, a_name: 'DAD', b_name: 'Frasty',
    a_pieces: [{ type: 'top', r: 0, c: 0, vert: false, hue: 0 }], b_pieces: [{ type: 'top', r: 0, c: 0, vert: false, hue: 0 }],
    a_shots: ['0,0'], b_shots: ['3,4'] } });
  assert.equal(battleFor()({ ...m, over: {} }, { kind: 'cpu' }), null);                 // not won by anyone
  assert.equal(battleFor()({ ...m, reveal: null }, { kind: 'cpu' }), null);              // trees not shown yet
  assert.equal(battleFor()({ ...m, code: 'RAID' }, { kind: 'defense' }), null);          // other modes keep the plain link
});

const linkFor = ({ online = true, site = 'https://tree-battle.netlify.app', me, answer, which = { code: 'ABCD-1234', seat: 'tok' } } = {}) => {
  const calls = [];
  const fetch = async (url, opt) => {
    calls.push([url, JSON.parse(opt.body), opt.headers]);
    const a = answer ? answer(calls.length) : { ok: true, body: { id: 'ABCDEFGHJK' } };
    if (a instanceof Error) throw a;
    return { ok: a.ok, json: async () => a.body };
  };
  const store = { get: () => me };
  const CFG = { SUPABASE_URL: 'https://db.example', SUPABASE_ANON_KEY: 'pk' };
  const f = new Function('ONLINE', 'siteLink', 'store', 'resultCardBattle', 'game', 'fetch', 'CFG', 'console',
    'const resultCards = new WeakMap();\n' + pick('async function resultCardLink') + 'return resultCardLink;')(
    online, p => (site ? site + p : ''), store, () => which, {}, fetch, CFG, { warn: () => {} });
  return { f, calls };
};
const ME = { id: '11111111-2222-4333-8444-555555555555', token: '66666666-7777-4888-9999-000000000000' };

test('a saved card shares its own /r/ link, and the same result reuses it', async () => {
  const { f, calls } = linkFor({ me: ME }), result = {};
  assert.equal(await f('battle', result), 'https://tree-battle.netlify.app/r/ABCDEFGHJK');
  assert.equal(await f('battle', result), 'https://tree-battle.netlify.app/r/ABCDEFGHJK');
  assert.equal(calls.length, 1);
  assert.equal(calls[0][0], 'https://db.example/functions/v1/tree-result-card');
  assert.deepEqual(calls[0][1], { id: ME.id, token: ME.token, kind: 'battle', code: 'ABCD-1234', seat: 'tok' });
  assert.equal(calls[0][2].apikey, 'pk');
});

test('no card is saved without a player, offline, in a portal build, or for a battle that can\'t be drawn', async () => {
  for (const o of [{ me: null }, { me: { id: 'x', token: 'y' } }, { me: ME, online: false }, { me: ME, site: '' }, { me: ME, which: null }]) {
    const { f, calls } = linkFor(o);
    assert.equal(await f('battle', {}), null);
    assert.equal(calls.length, 0);
  }
});

test('a server refusal falls back to the plain link and lets a later tap try again', async () => {
  const { f, calls } = linkFor({ me: ME, answer: n => (n === 1 ? { ok: false, body: { error: 'That\'s a lot of sharing' } } : { ok: true, body: { id: 'ZZZZZZZZZZ' } }) });
  const result = {};
  assert.equal(await f('tree', result), null);
  assert.equal(await f('tree', result), 'https://tree-battle.netlify.app/r/ZZZZZZZZZZ');
  assert.equal(calls.length, 2);
  const { f: g } = linkFor({ me: ME, answer: () => new Error('offline') });
  assert.equal(await g('tree', {}), null);
});

test('an odd answer from the server is never put in a link', async () => {
  const { f } = linkFor({ me: ME, answer: () => ({ ok: true, body: { id: '../../evil' } }) });
  assert.equal(await f('battle', {}), null);
});

test('the game sends no picture: the link picture is drawn by the server', () => {
  const link = pick('async function resultCardLink');
  assert.doesNotMatch(link, /resultCardSVG|toBlob|base64|p_image|image/i);
  assert.doesNotMatch(game, /tree_result_card_put|svgToJpeg|blobToDataUrl/);
  assert.match(pick('function resultCardSVG'), /const card = Art\.shareCard;/);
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
  assert.match(game, /#myBattles\.show, #lightsOv\.show, #rcWelcome\.show,/);   // nothing else pops up over it
  // Tab stays inside the welcome, as it does in My battles
  assert.match(game, /\$\('rcWelcome'\)\.addEventListener\('keydown', e => \{\n  if \(e\.key === 'Escape'\)[^\n]*\n  if \(e\.key !== 'Tab'\) return;/);
  assert.match(game, /\[\.\.\.\$\('rcWelcome'\)\.querySelectorAll\('button:not\(\[disabled\]\)'\)\]/);
});
