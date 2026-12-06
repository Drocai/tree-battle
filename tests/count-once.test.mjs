// Results count once (Dec 5). Opening a finished battle again (My Battles, RESUME, a reload) only shows
// the result: no XP, coins, gifts, win or streak a second time. Also the one-time server correction that
// takes back rewards an old result paid twice. Run with: node --test tests/
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const game = readFileSync(new URL('../public/index.html', import.meta.url), 'utf8');
const pick = (startMark, endMark) => {
  const s = game.indexOf(startMark);
  assert.ok(s > 0, `${startMark} is in the game file`);
  return game.slice(s, game.indexOf(endMark, s) + endMark.length);
};
const profileSrc = pick('var Profile = (() => {', '\n})();\n');
const Profile = (() => { globalThis.toast = () => {}; return new Function(profileSrc + '\nreturn Profile;')(); })();

test('a battle that was already over when opened is view-only, unless its result is still due on this player', () => {
  const body = pick('async function resumeGame(online, quiet) {', '\n}\n');
  assert.match(body, /g\.viewOnly = !!\(g\.match && g\.match\.over\) && !Counted\.due\(g\);/);
});

test('a view-only result pays nothing and records nothing', () => {
  const body = pick('function showResult(m) {', '\n}\n');
  assert.match(body, /const view = !!game\.viewOnly \|\| Counted\.has\(game\);\n  Counted\.add\(game\);/);
  assert.match(body, /const rew = view \? \{ xp: 0, coins: 0, gifts: 0 \} : won;/);
  // Every write sits behind !view: prefs (xp, coins, gifts, played, streak, Frasty record),
  // wins and unlocks (Locker.afterBattle), Raids, the Saga trail, and the coin and level-up shows.
  const writes = ['prefsSet(', 'p.rec.w++', 'Locker.afterBattle(', 'Raids.onResult(', 'Saga.onResult(', 'Juice.win(', 'Juice.levelUp('];
  for (const w of writes) {
    const at = body.indexOf(w); assert.ok(at > 0, w);
    const guard = body.lastIndexOf('if (!view) {', at);
    assert.ok(guard > 0 && body.slice(guard, at).split('{').length > body.slice(guard, at).split('}').length, `${w} only runs when the result is new`);
  }
  assert.match(body, /\$\('rXp'\)\.textContent = view \? 'Already counted'/);
});

test('a finished battle opened again shows its result at once, with no last-hit replay', () => {
  const body = pick('function renderBattle(', '\n}\n');
  assert.match(body, /g\.viewOnly \? 250 : 1900/);
});

test('REMATCH opens the rematch this player already sent instead of an error', () => {
  assert.match(game, /function myRematch\(m\) \{ return !!\(game && game\.kind === 'online' && m && m\.next_code && m\.next_by === game\.seat\); \}/);
  const click = pick("$('btnAgain').onclick = async () => {", '\n};\n');
  assert.ok(click.indexOf('myRematch(lastResult)') < click.indexOf('g.rematch()'), 'checked before asking the server for a new one');
  assert.match(pick('function showResult(m) {', '\n}\n'), /myRematch\(m\) \? 'OPEN MY REMATCH'/);
});

const snap = prefs => ({ v: 1, prefs });
const PHONE = { name: 'DERRICK', xp: 2295, coins: 925, gifts: 18, played: 19, wins: 8, streak: 3, owned: ['classic', 'orn:plum'] };
const FIX = 'g1;xp<1795;coins<725;gifts<14;played<17;wins<6;streak<1';

test('the server correction takes back the double rewards once, even though XP only grows', () => {
  // Server copy corrected by hand, with the correction note. The phone still has the old numbers.
  const server = snap({ ...PHONE, xp: 1795, coins: 725, gifts: 14, played: 17, wins: 6, streak: 1, fix: FIX });
  const out = Profile.merge(snap(PHONE), server, true).prefs;
  assert.deepEqual([out.xp, out.coins, out.gifts, out.played, out.wins, out.streak], [1795, 725, 14, 17, 6, 1]);
  assert.equal(out.fixDone, 'g1');
  assert.deepEqual(out.owned, ['classic', 'orn:plum'], 'nothing earned is taken away');
  // Merged again (next sync, another refresh): it is not taken twice.
  const again = Profile.merge(snap(out), snap(out), true).prefs;
  assert.equal(again.xp, 1795);
  const later = Profile.merge(snap({ ...out, xp: out.xp + 250 }), snap(out), false).prefs;
  assert.equal(later.xp, 2045, 'new XP after the correction is kept');
});

test('coins spent after the correction was written are not given back, whichever copy is newer', () => {
  for (const newer of [true, false]) {
    const out = Profile.merge(snap({ ...PHONE, coins: 300 }), snap({ ...PHONE, xp: 1795, coins: 725, fix: FIX }), newer).prefs;
    assert.equal(out.coins, newer ? 725 : 300, newer ? 'server copy is newer: its balance' : 'this phone is newer: the lower balance stays');
  }
  // The server copy was corrected and then spent down; this stale phone still has the old balance.
  const out = Profile.merge(snap(PHONE), snap({ ...PHONE, xp: 1795, coins: 300, fix: FIX, fixDone: 'g1' }), true).prefs;
  assert.equal(out.coins, 300);
});

test('a second, stale phone cannot bring the old totals back after the first took the correction', () => {
  const server = snap({ ...PHONE, xp: 1795 + 250, coins: 825, gifts: 16, played: 18, wins: 7, streak: 2, fix: FIX, fixDone: 'g1' });
  const out = Profile.merge(snap(PHONE), server, true).prefs;
  assert.deepEqual([out.xp, out.played, out.wins], [2045, 18, 7], 'the stale copy is capped; the new battle on the other phone is kept');
});

test('the correction still lands when an old copy of the game pushed the high numbers back first', () => {
  // An old page merged with max rules: high numbers, the note carried along, no fixDone.
  const bounced = snap({ ...PHONE, fix: FIX });
  const out = Profile.merge(snap(PHONE), bounced, true).prefs;
  assert.deepEqual([out.xp, out.coins, out.gifts, out.played, out.wins, out.streak], [1795, 725, 14, 17, 6, 1]);
});

test('no correction, bad parts and unknown keys change nothing', () => {
  const plain = Profile.merge(snap(PHONE), snap({ ...PHONE, xp: 100 }), true).prefs;
  assert.equal(plain.xp, 2295); assert.equal(plain.fixDone, undefined);
  const odd = Profile.merge(snap(PHONE), snap({ ...PHONE, fix: 'z9;xp=abc;owned<1;coins=-99999;gifts<99' }), true).prefs;
  assert.equal(odd.xp, 2295); assert.equal(odd.coins, 0, 'never below zero'); assert.equal(odd.gifts, 18, 'never raised'); assert.equal(odd.fixDone, 'z9');
});
