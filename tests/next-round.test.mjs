// Next round (Dec 2026): a rematch the friend sent shows in My Battles, dares nobody joined and finished
// battles can be removed, and a push notification opens the battle it's about.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import crypto from 'node:crypto';
import vm from 'node:vm';

const game = readFileSync(new URL('../public/index.html', import.meta.url), 'utf8');
const swSrc = readFileSync(new URL('../public/sw.js', import.meta.url), 'utf8');
const pick = (startMark, endMark) => {
  const s = game.indexOf(startMark);
  assert.ok(s > 0, `${startMark} is in the game file`);
  return game.slice(s, game.indexOf(endMark, s) + endMark.length);
};
const md5hex = new Function(pick('function md5hex(str) {', '\n}\n') + '\nreturn md5hex;')();
const noteKey = new Function('md5hex', pick('function noteKey(code) {', '\n') + '\nreturn noteKey;')(md5hex);

test('the game reads a notification tag the same way the server writes it', () => {
  for (const s of ['', 'a', 'm:ABC123', 'm:' + 'X'.repeat(55), 'm:' + 'Y'.repeat(56), 'm:' + 'Z'.repeat(64), 'héllo ✕'])
    assert.equal(md5hex(s), crypto.createHash('md5').update(s, 'utf8').digest('hex'), `md5 of ${s.length} chars`);
  // Server: 'm' || substr(md5('m:' || code), 1, 12)
  const server = code => 'm' + crypto.createHash('md5').update('m:' + code).digest('hex').slice(0, 12);
  for (const code of ['K7QX2M', 'ABCD12', 'ZZZZZZ']) {
    assert.equal(noteKey(code), server(code));
    assert.equal(noteKey(code.toLowerCase() + ' '), server(code), 'case and spaces do not matter');
  }
});

function bootSw() {
  const h = {}, shown = [], posted = [];
  const client = { url: 'https://tree-battle.netlify.app/', focus: async () => true, postMessage: m => posted.push(m) };
  const self = {
    location: new URL('https://tree-battle.netlify.app/sw.js'), addEventListener: (t, f) => { h[t] = f; },
    skipWaiting: async () => {}, clients: { claim: async () => {}, matchAll: async () => [client], openWindow: async u => posted.push({ opened: u }) },
    registration: { showNotification: async (title, o) => { shown.push({ title, ...o }); } },
    navigator: { setAppBadge: async () => {}, clearAppBadge: async () => {} },
  };
  vm.runInContext(swSrc, vm.createContext({ self, caches: { open: async () => ({}), keys: async () => [] }, fetch: async () => { throw new Error('x'); }, Request, Response, URL, console, Promise, Set, Map, Math, String }));
  const push = async payload => { let p; h.push({ data: { json: () => JSON.parse(payload) }, waitUntil: x => { p = x; } }); await p; };
  const tap = async url => { let p; h.notificationclick({ notification: { close() {}, data: { url } }, waitUntil: x => { p = x; } }); await p; };
  return { shown, posted, push, tap };
}

test('a battle notification carries its battle tag, and a tap hands it to the open game', async () => {
  const w = bootSw();
  for (const k of ['turn', 'over', 'dare', 'rematch', 'nudge']) {
    await w.push(JSON.stringify({ k, w: 'BEA', n: 1, t: 'm0123456789ab' }));
    assert.equal(w.shown.at(-1).data.url, '/?from=note&go=battles&t=m0123456789ab', k);
  }
  for (const t of ['m1', 'many', 'm0123456789abX', '"><x', null]) {
    await w.push(JSON.stringify({ k: 'turn', w: 'BEA', n: 1, t }));
    assert.equal(w.shown.at(-1).data.url, '/?from=note&go=battles', `odd tag ${t} is left out`);
  }
  await w.push(JSON.stringify({ k: 'advent', d: 3, n: 0, t: 'advent' }));
  assert.equal(w.shown.at(-1).data.url, '/?from=note&go=advent');
  await w.tap('/?from=note&go=battles&t=m0123456789ab');
  assert.equal(JSON.stringify(w.posted.at(-1)), JSON.stringify({ tb: 'open', go: 'battles', t: 'm0123456789ab' }));
  await w.tap('/?from=note&go=battles');
  assert.equal(JSON.stringify(w.posted.at(-1)), JSON.stringify({ tb: 'open', go: 'battles' }));
});

test('the game opens the battle a tapped notification names', () => {
  const blk = pick('  async function go(where, t) {', '\n  }\n');
  assert.match(blk, /await openBattles\(\);/);
  assert.match(blk, /if \(!\/\^m\[0-9a-f\]\{12\}\$\/\.test\(t \|\| ''\) \|\| !\$\('myBattles'\)\.classList\.contains\('show'\)\) return;/);
  assert.match(blk, /const r = mbRows\.find\(x => noteKey\(x\.s\.code\) === t\);\n    if \(r\) openBattle\(r\.s\.code\);/);
  assert.match(game, /go\(d\.go, d\.t\); \} else if \(d\.tb === 'push'/);
  assert.match(game, /const where = q\.get\('go'\), t = q\.get\('t'\);/);
  assert.match(game, /setTimeout\(\(\) => go\(where, t\), 600\)/);
});

function makeList({ kept, local = null, fetched = {} }) {
  const calls = [];
  const src = [pick('function battleState(seat, m, went) {', '\n}\n'), pick('const BATTLE_ORDER =', '\n'), 'function battleKey(c) { return String(c || \'\').toUpperCase().replace(/[^A-Z0-9]/g, \'\'); }',
    pick('function inviteWent(s, m) {', '\n'), pick('async function battleList(force) {', '\n}\n'), pick('const overSeen = new Map();', '\n'), pick('function battleRank(r) {', '\n')].join('\n');
  class RemoteGame { async rpc(fn, a) { calls.push(a.p_code); return fetched[a.p_code]; } }
  const store = { get: () => local };
  const Profile = { me: () => ({ id: 1 }), battles: async () => kept.map(x => Object.assign({}, x, { local: { code: x.code, seat: x.seat, token: 't' + x.code, sent: true } })) };
  const battleList = new Function('ONLINE', 'store', 'LS_ONLINE', 'Profile', 'RemoteGame', src + '\nreturn battleList;')(true, store, 'k', Profile, RemoteGame);
  return { battleList, calls };
}
const now = new Date().toISOString(), old = new Date(Date.now() - 9 * 86400000).toISOString();
const row = (code, seat, extra) => Object.assign({ code, seat, over: false, turn: 'A', a_name: 'ME', b_name: 'BEA', a_ready: true, b_ready: true, updated_at: now }, extra);

test('a rematch the friend sent shows in My Battles, just under battles waiting on the player', async () => {
  const kept = [row('THEIRS', 'A', { turn: 'B' }), row('OVER1', 'A', { over: true }), row('MINE1', 'A'), row('OVER2', 'A', { over: true }), row('OVEROLD', 'A', { over: true, updated_at: old })];
  const fetched = {
    OVER1: { ...row('OVER1', 'A'), over: { winner: 'B' }, next_code: 'NEW1', next_by: 'B' },
    OVER2: { ...row('OVER2', 'A'), over: { winner: 'A' }, next_code: 'NEW2', next_by: 'A' },   // this player sent it
  };
  const { battleList, calls } = makeList({ kept, fetched });
  const rows = await battleList(true);
  assert.deepEqual(rows.map(r => r.s.code), ['MINE1', 'OVER1', 'THEIRS', 'OVER2', 'OVEROLD']);
  assert.equal(rows.find(r => r.s.code === 'OVER1').offer, true);
  assert.equal(rows.find(r => r.s.code === 'OVER2').offer, false, 'a rematch this player sent is not an offer');
  assert.deepEqual(calls.sort(), ['OVER1', 'OVER2'], 'only recent finished battles are read');
  await battleList(true);
  assert.equal(calls.length, 2, 'read again at most once a minute');
});

test('a rematch already in the list is not offered again', async () => {
  const kept = [row('NEW1', 'B', { a_name: 'BEA', b_name: 'ME', turn: 'A', b_ready: false }), row('OVER1', 'A', { over: true })];
  const { battleList } = makeList({ kept, fetched: { OVER1: { ...row('OVER1', 'A'), over: { winner: 'B' }, next_code: 'new1', next_by: 'B' } } });
  const rows = await battleList(true);
  assert.equal(rows.find(r => r.s.code === 'OVER1').offer, false);
});

test('My Battles shows the offer, and REMOVE only on dares nobody joined and finished battles', () => {
  const rb = pick('function renderBattles() {', '\n}\n');
  assert.match(rb, /r\.offer \? `<button class="pill green mbAct" type="button" data-join="\$\{code\}">JOIN<\/button>`/);
  assert.match(game, /if \(b\.dataset\.join\) return openBattle\(b\.dataset\.join, true\);/);
  const ob = pick('async function openBattle(code, join) {', '\n}\n');
  assert.match(ob, /if \(join && over && game\.match\.next_code && game\.match\.next_by !== game\.seat\)/);
  assert.match(ob, /if \(game === g && lastResult === m && \$\('overlay'\)\.classList\.contains\('show'\) && !busy\) \$\('btnAgain'\)\.click\(\);/, 'JOIN starts the rematch after the result is counted');
  assert.match(rb, /const drop = !r\.offer && \(r\.k === 'waiting' \|\| r\.k === 'draft' \|\| r\.k === 'over'\)/);
  assert.match(pick('function battleLine(r) {', '\n}\n'), /if \(r\.offer\) return `\$\{o\} wants a rematch! Tap JOIN`;/);
  const bh = pick('async function battlesHome(force) {', '\n}\n');
  assert.match(bh, /`MY BATTLES: \$\{offers\[0\]\.opp\} WANTS A REMATCH`/);
  assert.match(bh, /btn\.classList\.toggle\('resumeTurn', mine > 0 \|\| offers\.length > 0 \|\| asks\.length > 0\);/);
});

test('REMOVE asks once, then takes the battle off the player and this phone only', () => {
  const d = pick('async function dropBattle(b) {', '\n}\n');
  assert.ok(d.indexOf("b.textContent = 'REMOVE?'") < d.indexOf('Profile.dropSeat'), 'the first tap only asks');
  assert.match(d, /if \(wasSlot\) RemoteGame\.forget\(s\);/);
  assert.ok(d.indexOf('RemoteGame.forget(s)') < d.indexOf('Profile.dropSeat'), 'this phone lets go first, so nothing re-saves it');
  assert.match(d, /if \(wasSlot && !store\.get\(LS_ONLINE\)\) resumeIdle\(\); else lobbyResume\(\);/);
  assert.match(pick('function resumeIdle() {', '\n}\n'), /btn\.textContent = 'RESUME GAME';\n  btn\.classList\.remove\('resumeTurn'\); delete btn\.dataset\.online;/);
  assert.doesNotMatch(d, /tree_rematch|tree_take_turn|delete from/);
  const p = pick('  async function dropSeat(code) {', '\n  }\n');
  assert.match(p, /clearTimeout\(seatTimers\.get\(k\)\); seatTimers\.delete\(k\); seatPending\.delete\(k\); seatRetry\.delete\(k\);/, 'a waiting save cannot put it back');
  assert.ok(p.indexOf('seatFlight') < p.indexOf("rpc('tree_profile_seat_drop'"), 'uploads on their way land before the remove');
  assert.match(p, /rpc\('tree_profile_seat_drop', \{ p_id: me\.id, p_token: me\.token, p_code: code \}\)/);
  assert.match(game, /seatFor, battles, dropSeat, call, makeKey,/);
  assert.match(p, /seatDropped\.add\(k\);/);
  assert.match(game, /if \(tries < 6 && !seatTimers\.has\(k\) && !seatDropped\.has\(k\)\) seatRetry\.set/, 'a failed save of a removed match is not retried');
  assert.match(d, /mbRows = mbRows\.filter\(x => battleKey\(x\.s\.code\) !== battleKey\(r\.s\.code\)\);/);
  assert.match(d, /b\.setAttribute\('aria-label', 'Tap again to remove it\. ' \+ label\);/);
});
