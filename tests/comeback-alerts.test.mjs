// Tree Battle brings players back by itself: what a hit, a Tinsel Trail pass and a quiet battle say on
// the lock screen, the ask after a first hit, the iPhone walkthrough for alerts, and the friends board.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

const swSrc = readFileSync(new URL('../public/sw.js', import.meta.url), 'utf8');
const game = readFileSync(new URL('../public/index.html', import.meta.url), 'utf8');
const sql = readFileSync(new URL('../supabase/migrations/20261215000000_comeback_alerts.sql', import.meta.url), 'utf8');

function bootSw() {
  const h = {}, shown = [], posted = [];
  const client = { url: 'https://tree-battle.netlify.app/', focus: async () => true, postMessage: m => posted.push(m) };
  const self = {
    location: new URL('https://tree-battle.netlify.app/sw.js'), addEventListener: (t, f) => { h[t] = f; },
    skipWaiting: async () => {}, clients: { claim: async () => {}, matchAll: async () => [client], openWindow: async () => {} },
    registration: { showNotification: async (title, o) => { shown.push({ title, ...o }); } },
    navigator: { setAppBadge: async () => {}, clearAppBadge: async () => {} },
  };
  vm.runInContext(swSrc, vm.createContext({ self, caches: { open: async () => ({}), keys: async () => [] }, fetch: async () => { throw new Error('x'); }, Request, Response, URL, console, Promise, Set, Map, Math, String, Date }));
  const push = async payload => { let p; h.push({ data: { json: () => payload }, waitUntil: x => { p = x; } }); await p; return shown.at(-1); };
  return { shown, posted, push };
}

test('a turn says what the friend\'s throws did, in the words of the tree\'s look', async () => {
  const w = bootSw();
  let n = await w.push({ k: 'turn', w: 'GIGI', n: 1, t: 'm0123456789ab', h: 3, l: 1, b: 'top', th: 'tree' });
  assert.equal(n.title, 'Your turn vs GIGI!');
  assert.equal(n.body, 'GIGI hit your tree 3 times and knocked off your Star Topper. Tap to hit back.');
  assert.match(n.data.url, /go=battles&t=m0123456789ab$/);
  n = await w.push({ k: 'turn', w: 'GIGI', n: 1, h: 4, l: 3, b: 'lig', th: 'hanukkah' });
  assert.equal(n.body, 'GIGI hit your table 4 times and knocked off 3 decorations, including your Latke Platter. Tap to hit back.');
  n = await w.push({ k: 'turn', w: 'GIGI', n: 1, h: 1, th: 'kwanzaa' });
  assert.equal(n.body, 'GIGI hit your table once. Tap to hit back.');
  n = await w.push({ k: 'turn', w: 'GIGI', n: 1 });
  assert.equal(n.body, 'GIGI made a move. Tap to hit back.', 'no hits: the old words');
  n = await w.push({ k: 'turn', w: 'GIGI', n: 1, r: 1, h: 3 });
  assert.equal(n.title, 'Still your move vs GIGI', 'the reminder never repeats old hits');
});

test('hits mid-turn, a quiet battle and a Tinsel Trail pass each get their own words', async () => {
  const w = bootSw();
  let n = await w.push({ k: 'hit', w: 'DAD', n: 0, t: 'm0123456789ab', h: 2, l: 1, b: 'orn', th: 'tree' });
  assert.equal(n.title, 'DAD is attacking your tree!');
  assert.equal(n.body, 'DAD hit your tree 2 times and knocked off an Ornament. Tap to watch.');
  assert.equal(n.requireInteraction, false, 'a hit does not wait on screen like a turn');
  n = await w.push({ k: 'quiet', w: 'DAD', n: 1, t: 'm0123456789ab' });
  assert.equal(n.title, 'Your battle with DAD is waiting');
  assert.equal(n.requireInteraction, true, 'their move: it stays up');
  n = await w.push({ k: 'pass', w: 'REGINA', n: 0, t: 'friends', lv: 5, my: 4 });
  assert.equal(n.title, 'REGINA passed you on the Tinsel Trail!');
  assert.equal(n.body, 'REGINA has cleared 5 levels, you\'ve cleared 4. Tap to catch up.');
  assert.equal(n.data.url, '/?from=note&go=friends');
  assert.notEqual(n.tag, 'frasty-raid', 'never mistaken for a Frasty raid note');
});

test('the database sends only kinds the phone knows, and counts them inside the existing rules', () => {
  for (const k of ['hit', 'pass', 'quiet']) assert.match(swSrc, new RegExp(`case '${k}'`), `sw.js words for ${k}`);
  assert.match(sql, /between 8 and 22/, 'same hours as before');
  assert.match(sql, /day_count < 15/, 'same daily cap');
  assert.match(sql, /interval '2 minutes'\)/, 'same spacing');
  assert.match(sql, /'pass' then 'friends'/, 'Tinsel Trail passes have their own switch');
});

test('the ask after a hit: only in a friend battle, when the turn passes, and the iPhone path shows the walkthrough', () => {
  assert.match(game, /lastTurn === me && m\.turn !== me && !m\.over && game\.kind === 'online' && !game\.viewOnly && myShots\.slice\(turnFrom\)\.some\(x => x\.hit\)/);
  assert.match(game, /Notes\.moment\('wait', true, oppName\(\)\)/);
  assert.match(game, /if \(played\(\) < 1 && kind !== 'wait'\) return false;/, 'the first-battle rule has one exception');
  assert.match(game, /const ASK_MAX = 3, ASK_GAP = 2 \* 86400000;/);
  assert.match(game, /Install\.sheet\('alerts'\)/);
  assert.match(game, /ALERTS ON YOUR IPHONE/);
  assert.match(game, /Tap <b>TURN ON ALERTS<\/b> there, then <b>Allow<\/b>\./);
  assert.match(game, /<div class="noteKick">LAST STEP<\/div>/, 'the home-screen app asks for the last tap');
  assert.match(game, /Profile\.ready\(8000\) : null\)[\s\S]{0,160}setTimeout\(lastStep, 1500\)/, 'and checks for it on the app\'s first open, not only on a later home screen');
  assert.doesNotMatch(game.match(/MOMENTS = \{[\s\S]*?\n  \};/)[0], /\bnotes?\b/i, 'players read "notifications" or "alerts", never "notes"');
});

// The friends board module, run on its own with stand-ins for the game around it.
function bootFriends(rpc) {
  const src = game.match(/\nvar Friends = \(\(\) => \{[\s\S]*?\n\}\)\(\);\n/)[0];
  const els = {};
  const el = id => els[id] || (els[id] = {
    id, hidden: true, innerHTML: '', textContent: '', dataset: {}, onclick: null,
    classList: { _s: new Set(), add(c) { this._s.add(c); }, remove(c) { this._s.delete(c); }, contains(c) { return this._s.has(c); } },
    addEventListener() {}, focus() {},
  });
  const ctx = vm.createContext({
    $: el, ONLINE: true, LEVEL_XP: 500, screen: 'lobby', console, Date, Math, String, Promise,
    Kind: { name: (v, d) => (/^[A-Z0-9 ._-]{1,16}$/.test(v) ? v : d) },
    Profile: { me: () => ({ id: 'me' }), call: async (fn) => rpc(fn) },
    window: { Saga: { state: () => ({ cleared: 2 }) } },
    document: { activeElement: null }, trapTab() {}, goLobby() {}, openBattle() {}, openBattles() {}, battleList: async () => [], battleKey: c => c, mbRows: [],
    Lobby: { pick() {} },
  });
  vm.runInContext(src + ';this.Friends = Friends;', ctx);
  return { F: ctx.Friends, el };
}

test('friends board: the friend to chase, lanes for the Tinsel Trail, and the right button per friend', async () => {
  const { F, el } = bootFriends(async () => ({
    me: { trail: 1, xp: 1200, wins: 5 },
    friends: [
      { name: 'GIGI', trail: 4, stars: 6, xp: 3035, wins: 8, via: 'AAAA-1111', open: 2, mine: 1, battles: [{ code: 'AAAA-1111', st: 'mine' }, { code: 'BBBB-2222', st: 'theirs' }] },
      { name: 'GMONEY', trail: 3, xp: 2255, wins: 8, via: 'CCCC-3333', open: 1, mine: 0, battles: [{ code: 'CCCC-3333', st: 'theirs' }] },
      { name: 'REGINA', trail: 0, xp: 120, wins: 0, via: 'DDDD-4444', open: 0, mine: 0, battles: [] },
      { name: '<b>bad</b>', trail: 9, xp: 0, wins: 0, open: 0, mine: 0, battles: [] },
    ],
  }));
  await F.home();
  assert.equal(el('friendsCard').hidden, false);
  const home = el('fbHome').innerHTML;
  assert.equal((home.match(/class="fbRow/g) || []).length, 3, 'three friends on the home card');
  assert.doesNotMatch(home, /bad/, 'names go through the kindness check');
  assert.match(home, /fbRow fbMine[^]*GIGI[^]*YOUR MOVE \(2\)/, 'GIGI: your move, two battles open');
  assert.match(home, /data-fbopen="AAAA-1111"/, 'opens the battle that waits on you');
  assert.match(home, /GMONEY[^]*THEIR MOVE/);
  assert.match(home, /REGINA[^]*data-fbvia="DDDD-4444"[^]*>BATTLE</, 'no battle open: battle them again');
  assert.match(home, /Level 7 · 8 wins/, 'level from XP, and wins');
  assert.match(home, /aria-label="Tinsel Trail: GIGI has cleared 4 of 30 levels, you have cleared 2"/, 'this device\'s trail counts when it is ahead of the server copy');
  assert.match(home, /<em>4\/30<\/em>/);
  assert.match(el('fbLead').innerHTML, /<b>GMONEY<\/b> is 1 level ahead of you on the Tinsel Trail/, 'the nearest friend ahead');
  assert.equal(el('fbLead').hidden, false);
});

test('friends board hides itself with no friends or when the server can\'t answer', async () => {
  let b = bootFriends(async () => ({ me: {}, friends: [] }));
  await b.F.home();
  assert.equal(b.el('friendsCard').hidden, true);
  b = bootFriends(async () => { throw new Error('function tree_friends does not exist'); });
  await b.F.home();
  assert.equal(b.el('friendsCard').hidden, true, 'older database: no card');
});

test('NICE HIT counts only the turn that just ended, and the open board keeps keyboard focus through a refresh', () => {
  assert.match(game, /myShots\.slice\(turnFrom\)\.some\(x => x\.hit\)/);
  assert.match(game, /if \(m\.turn === me && lastTurn !== me\) turnFrom = myShots\.length;/);
  assert.match(game, /lastTurn = null; resultShown = false; turnFrom = 0;/, 'a new battle starts counting from zero');
  assert.match(game, /if \(box\.innerHTML !== html\) \{/, 'an unchanged board is left alone');
  assert.match(game, /\(b \|\| \$\('fbClose'\)\)\.focus\(\{ preventScroll: true \}\)/);
});
