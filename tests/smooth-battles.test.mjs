// Smoother battles (Dec 2026): results count once per battle wherever they're seen, RESUME opens the battle
// it names, live updates are only a signal to read the battle, and a failed throw reads the battle again.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const game = readFileSync(new URL('../public/index.html', import.meta.url), 'utf8');
const pick = (startMark, endMark) => {
  const s = game.indexOf(startMark);
  assert.ok(s > 0, `${startMark} is in the game file`);
  return game.slice(s, game.indexOf(endMark, s) + endMark.length);
};

function makeCounted(prefs = {}) {
  const src = pick('const Counted = (() => {', '\n})();');
  const box = { p: prefs };
  const C = new Function('prefsGet', 'prefsSet', 'battleKey', src + '\nreturn Counted;')(
    () => box.p, patch => { box.p = { ...box.p, ...patch }; return box.p; },
    c => String(c || '').toUpperCase().replace(/[^A-Z0-9]/g, ''));
  return { C, box };
}
const g = (over, at, seat = 'B', code = 'ABCD-1234') => ({ kind: 'online', seat, match: { code, over: over ? { winner: 'A' } : null, updated_at: at } });

test('a friend result that ended while this phone was away is still due, once', () => {
  const { C, box } = makeCounted();
  const late = g(true, '2026-12-07T10:00:00Z');
  assert.equal(C.due(late), true, 'the loser who was away gets their result counted');
  C.add(late);
  assert.deepEqual(box.p.counted, ['ABCD1234:B']);
  assert.equal(C.due(late), false, 'never twice');
  assert.equal(C.has(late), true, 'a second tab or device sees it as counted');
});

test('battles that ended before the list existed stay view-only, and Frasty games are never listed', () => {
  const { C, box } = makeCounted();
  assert.equal(C.due(g(true, '2026-12-05T10:00:00Z')), false, 'counted the old way already');
  assert.equal(C.due(g(false, '2026-12-07T10:00:00Z')), false, 'not over yet');
  const cpu = { kind: 'cpu', seat: 'A', match: { over: { winner: 'A' } } };
  assert.equal(C.due(cpu), false); C.add(cpu); assert.equal(box.p.counted, undefined);
});

test('the list stays short, dropped results never pay again, and the two seats of one battle are kept apart', () => {
  const { C, box } = makeCounted();
  const first = g(true, new Date(Date.now() - 60000).toISOString(), 'A', 'FIRS-T001');
  C.add(first);
  for (let i = 0; i < 80; i++) C.add(g(true, new Date().toISOString(), 'A', 'MORE-' + i));
  assert.equal(box.p.counted.length, 80);
  assert.equal(C.has(first), false, 'it dropped off the list');
  assert.equal(C.due(first), false, 'but it can never be paid again');
  assert.ok(box.p.countedFloor > 0);
  assert.equal(C.has(g(true, '2026-12-07T10:00:00Z', 'B', 'MORE-1')), false, 'the other seat is separate');
});

test('the result screen counts through the list, and syncing keeps the list as a union', () => {
  assert.match(game, /const view = !!game\.viewOnly \|\| Counted\.has\(game\);\n  Counted\.add\(game\);/);
  assert.match(game, /'lit', 'counted'\);/);
  assert.match(game, /p\[k\] = Math\.max\(num\(np\[k\]\), num\(op\[k\]\)\);\n    if \(Array\.isArray\(p\.counted\) && p\.counted\.length > 120\) \{ p\.counted = p\.counted\.slice\(-120\); p\.countedFloor = Math\.max/);
  assert.match(game, /'bestStreak', 'countedFloor'\]/);
});

test('finishing a battle forgets only that battle, and looking at an old result keeps RESUME', () => {
  assert.match(pick('function showResult(m) {', '\n}\n'), /RemoteGame\.forget\(\{ code: game\.match\.code, token: game\.token \}\)/);
  const ob = pick('async function openBattle(code, join) {', '\n}\n');
  assert.match(ob, /const other = !!\(cur && cur\.code && battleKey\(cur\.code\) !== battleKey\(code\)\);/);
  assert.ok(ob.indexOf('const over =') > ob.indexOf('await resumeGame(true, true)'), 'finished is decided from the fresh read');
  assert.match(ob, /const over = !!\(game && game\.match && game\.match\.over && game\.match\.code && battleKey\(game\.match\.code\) === battleKey\(code\)\);/);
  assert.match(ob, /if \(other && over && \(!now \|\| !now\.code \|\| battleKey\(now\.code\) === battleKey\(code\)\)\) store\.set\(LS_ONLINE, cur\);/);
});

test('RESUME opens the friend battle it names, labelled from the same state as My Battles', () => {
  assert.match(game, /\$\('btnResume'\)\.onclick = \(\) => resumeGame\(\$\('btnResume'\)\.dataset\.online === '1'\);/);
  const lr = pick('async function lobbyResume() {', '\n}\n');
  assert.match(lr, /if \(!ONLINE \|\| !s0 \|\| !s0\.code\) \{ delete btn\.dataset\.online; return; \}/);
  assert.doesNotMatch(lr.slice(0, lr.indexOf('if (!ONLINE')), /delete btn\.dataset\.online/, 'the target is kept while the battle is checked');
  assert.match(lr, /const st = battleState\(s0\.seat, m, inviteWent\(s0, m\)\)/);
  assert.match(lr, /btn\.dataset\.online = '1';/);
  assert.match(lr, /DECORATE VS \$\{opp\}/);
  assert.match(game, /if \(screen === 'lobby'\) \{ await \(\(typeof Lobby !== 'undefined' && Lobby\) && Lobby\.refresh\(true\)\); await battlesHome\(true\); if \(screen === 'lobby'\) lobbyResume\(\); \}/);
});

test('a live update only asks for a fresh read; reads asked for mid-read run again right after', async () => {
  const src = pick('  async refresh(now) {', '\n  }\n');
  const G = new Function(`return class { ${src} accept(m) { if (!this.match || m.rev > this.match.rev) { this.match = m; return true; } return false; } emit() { this.emits = (this.emits || 0) + 1; } };`)();
  const rg = new G(); rg.match = { code: 'C', rev: 1 }; rg.token = 't'; let rev = 1, calls = 0;
  rg.rpc = async () => { calls++; await new Promise(r => setTimeout(r, 5)); return { code: 'C', rev: ++rev }; };
  globalThis.document = { hidden: true };
  await rg.refresh();
  assert.equal(calls, 0, 'a poll waits while the page is hidden');
  const a = rg.refresh(true); rg.refresh(true); rg.refresh(true); await a;
  assert.equal(calls, 2, 'three signals during one read become one more read, never lost');
  assert.equal(rg.match.rev, 3);
  // Someone who asks mid-read waits for the read that starts after their ask.
  const first = rg.refresh(true); await new Promise(r => setTimeout(r, 1));
  const late = rg.refresh(true); assert.ok(late && typeof late.then === 'function', 'a mid-read ask gets a promise');
  await late; assert.equal(calls, 4, 'the late ask waited for the follow-up read'); assert.equal(rg.match.rev, 5);
  await first;
  delete globalThis.document;
  assert.match(game, /\.on\('broadcast', \{ event: 'match' \}, \(\) => \{ if \(!this\.stopped\) this\.refresh\(true\); \}\)/);
});

test('a throw that errors reads the battle again before the next throw', () => {
  assert.match(game, /if \(game && game\.refresh\) \{ try \{ await game\.refresh\(true\); renderBattle\(\); \}/);
});

test('a stopped battle never starts listening again', () => {
  const sub = pick('  async subscribe() {', '\n  }\n');
  assert.match(sub, /if \(this\.stopped\) return;   \/\/ stopped before it could start listening/);
  assert.doesNotMatch(sub, /this\.stopped = false/);
  assert.match(game, /const ch = this\.ch; this\.ch = null;/);
});

test('coming back before READY starts from the player\'s own tree; a rematch does too', () => {
  assert.match(game, /if \(!pieces\.length && g\.kind === 'online' && g\.match && !\(g\.seat === 'A' \? g\.match\.a_ready : g\.match\.b_ready\)\) pieces = \(typeof Studio !== 'undefined' && Studio\.startPieces\(\)\) \|\| autoPieces\(\);/);
  assert.match(game, /pieces = \(typeof Studio !== 'undefined' && Studio\.startPieces\(\)\) \|\| autoPieces\(\); goDecorate\(\); Sound\.bells\(\);/);
  assert.match(game, /taps JOIN to play/);
});

test('a tap on the dare\'s opening show skips straight to ACCEPT', () => {
  assert.match(game, /const ivSleep = ms => ivSkip \? Promise\.resolve\(\)/);
  assert.match(game, /Sound\.unlock\(\); ivSkip = false;/);
  assert.match(game, /for \(const w of \[\.\.\.ivWake\]\) w\(\); ivWake\.clear\(\); \}, true\);/, 'capture phase: the tap that starts the show is not a skip');
});
