// Push notifications people notice: a new push for the same battle pops up again with sound,
// the open game hears about it at once, and the home screen offers alerts while a battle is going.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

const swSrc = readFileSync(new URL('../public/sw.js', import.meta.url), 'utf8');
const game = readFileSync(new URL('../public/index.html', import.meta.url), 'utf8');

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
  const push = async payload => { let p; h.push({ data: { json: () => payload }, waitUntil: x => { p = x; } }); await p; };
  return { shown, posted, push };
}

test('a second push for the same battle pops up again with a buzz, and turns stay on screen', async () => {
  const w = bootSw();
  await w.push({ k: 'turn', w: 'GIGI', n: 1, t: 'm0123456789ab' });
  await w.push({ k: 'turn', w: 'GIGI', n: 1, t: 'm0123456789ab' });
  const [a, b] = w.shown;
  assert.equal(a.tag, b.tag, 'still one per battle on the lock screen');
  assert.equal(b.renotify, true, 'the newer one rings again instead of replacing silently');
  assert.deepEqual([...b.vibrate], [180, 80, 180]);
  assert.equal(b.requireInteraction, true, 'a turn waits on computers until it is seen');
  assert.equal(b.title, 'Your turn vs GIGI!');
  for (const k of ['challenge', 'dare', 'rematch', 'nudge']) {
    await w.push({ k, w: 'DAD', n: 1, t: 'mffffffffffff' });
    assert.equal(w.shown.at(-1).renotify, true, k);
    assert.equal(w.shown.at(-1).requireInteraction, true, k);
  }
  await w.push({ k: 'over', w: 'DAD', won: true, n: 0, t: 'mffffffffffff' });
  assert.equal(w.shown.at(-1).requireInteraction, false, 'a result does not stay up');
  await w.push({ k: 'test', n: 0 });
  assert.equal(w.shown.at(-1).renotify, false, 'a test never rings twice');
});

test('the open game is told about a waiting turn straight away, with only a name and battle tag', async () => {
  const w = bootSw();
  await w.push({ k: 'turn', w: 'GIGI', n: 1, t: 'm0123456789ab' });
  await w.push({ k: 'advent', d: 8, n: 0, t: 'advent' });
  await w.push({ k: 'challenge', w: '<b>X</b>', n: 1, t: 'not-a-tag' });
  assert.deepEqual(w.posted.map(x => ({ ...x })), [
    { tb: 'push', k: 'turn', w: 'GIGI', t: 'm0123456789ab' },
    { tb: 'push', k: 'challenge', w: '<b>X</b>', t: '' },
  ]);
  assert.match(game, /else if \(d\.tb === 'push' && typeof pushArrived === 'function'\) pushArrived\(d\);/);
  assert.doesNotMatch(game.match(/async function pushArrived[\s\S]*?\n}\n/)[0], /innerHTML|d\.w/, 'the pushed name is never drawn; the game reads its own list');
});

test('the home screen rings once per new turn and offers alerts while a battle is going', () => {
  assert.match(game, /const TurnSeen = \(\(\) => \{/);
  assert.match(game, /banner\('YOUR TURN!', 'green', sub\)/);
  assert.match(game, /alertTip\(live\);\n  announceTurns\(live, announceNudges\(live\)\);/);
  assert.match(game, /TurnSeen\.saw\(rows\);   \/\/ the rows on screen are the alert/, 'an open My Battles marks turns as seen instead of ringing');
  assert.match(game, /renderBattles\(\); TurnSeen\.saw\(mbRows\);/, 'and so does opening it');
  assert.match(game, /noteOpenTurn\(\);\n  game = null; setScreen\('lobby'\);/, 'leaving a battle remembers whose move it was');
  assert.match(game, /MM\.onMatch\(m\); if \(!document\.hidden\) noteOpenTurn\(\); \} \};/, 'so does every update of the open battle the player can see');
  assert.match(game, /if \(document\.hidden\) noteOpenTurn\(\);/, 'and closing the app from a battle');
  assert.match(game, /battleState\(g\.seat, g\.match, true\)\.k === 'mine' \? 'mine' : 'theirs'/, 'the same rule as the My Battles rows, so a friend still decorating is not your move');
  assert.match(game, /<div class="keepTip appTip" id="alertTip" hidden>/);
  assert.match(game, /store\.set\('tb_alert_tip_off', Date\.now\(\) \+ 86400000\)/, 'Not now waits a day');
  assert.match(game, /Notification\.permission !== 'denied'/, 'never offered when the phone already said no');
  assert.match(game, /let show = !!\(N && Install\.ok && /, 'never inside itch.io or a portal, where the game cannot be installed');
  assert.match(game, /!\(rang && rang\.has\(battleKey\(r\.s\.code\)\)\)/, 'only a battle whose NUDGE! rang in this same check skips YOUR TURN');
  assert.match(game, /return new Set\(fresh\.map\(r => battleKey\(r\.s\.code\)\)\);/);
  assert.match(game, /_st: st, pushOk, needsHome,/);
  const added = game.slice(game.indexOf('const TurnSeen'), game.indexOf("$('btnNudge').onclick")) + game.match(/id="alertTip"[^\n]*/)[0];
  for (const s of [swSrc, added]) assert.doesNotMatch(s, /\bglitch\b|\becho\b|\bvoid\b/i);
});

test('the 3-hour reminder reads as a nudge from the game, and the stated hours match the server', async () => {
  const w = bootSw();
  await w.push({ k: 'turn', r: 1, w: 'GIGI', n: 1, t: 'm0123456789ab' });
  const s = w.shown.at(-1);
  assert.equal(s.title, 'Still your move vs GIGI');
  assert.match(s.body, /GIGI is waiting on you/);
  assert.equal(s.renotify, true, 'it rings like a turn');
  assert.equal(w.posted.at(-1).k, 'turn', 'the open game checks its battles');
  await w.push({ k: 'turn', w: 'GIGI', n: 1, t: 'm0123456789ab' });
  assert.equal(w.shown.at(-1).title, 'Your turn vs GIGI!', 'no r: a plain turn');
  assert.doesNotMatch(game, /9 PM|6 a day/, 'no old hours or cap left in the game');
  assert.match(game, /Never 11 PM to 8 AM, 15 a day at most/);
  const sql = readFileSync(new URL('../supabase/migrations/20261214000000_turn_reminder.sql', import.meta.url), 'utf8');
  assert.match(sql, /between 8 and 22/);
  assert.match(sql, /day_count < 15/);
});
