// My Battles, nudges and invite cards (Dec 5). Pure pieces of public/index.html, run in Node.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const game = readFileSync(new URL('../public/index.html', import.meta.url), 'utf8');
const pick = (startMark, endMark) => {
  const s = game.indexOf(startMark);
  assert.ok(s > 0, `${startMark} is in the game file`);
  return game.slice(s, game.indexOf(endMark, s) + endMark.length);
};
const URL1 = 'https://tree-battle.netlify.app/i/ABCD1234';
const compose = new Function(pick('  function compose(o) {', '\n  }\n') + 'return compose;')();

test('the link always ends the message, alone on its line, so Messages shows the tap-to-play card', () => {
  assert.equal(compose({ text: 'Your move!', url: URL1 }), 'Your move!\n' + URL1);
  assert.equal(compose({ text: 'Play:\n' + URL1, url: URL1 }), 'Play:\n' + URL1, 'already last: unchanged');
  // An older message with the link in the middle gets it moved to the end.
  assert.equal(compose({ text: `Hi!\nPlay free: ${URL1}\nOr tap JOIN.`, url: URL1 }), `Hi!\nPlay free:\nOr tap JOIN.\n${URL1}`);
  assert.equal(compose({ text: '', url: URL1 }), URL1);
  assert.equal(compose({ text: URL1, url: URL1 }), URL1);
  // A link that already ends the text but shares its line still moves to a line of its own.
  assert.equal(compose({ text: `Play free: ${URL1}`, url: URL1 }), `Play free:\n${URL1}`);
  assert.equal(compose({ text: 'No link here', url: '' }), 'No link here');
  for (const t of ['A', 'B ' + URL1 + ' C', URL1 + '\nafter']) assert.ok(compose({ text: t, url: URL1 }).endsWith('\n' + URL1) || compose({ text: t, url: URL1 }) === URL1);
});

test('the invite text ends with the link and still carries the code', () => {
  const IV_STYLES = [['card', 'Christmas card'], ['snow', 'Snow globe']];
  const make = link => new Function('IV_STYLES', 'inviteLink', pick('function ivShareText', '\n}\n') + 'return ivShareText;')(IV_STYLES, () => link);
  const t = make(URL1)('ABCD-1234', 'snow:2', 'DAD', true);
  const lines = t.split('\n');
  assert.equal(lines[lines.length - 1], URL1, 'link last, alone');
  assert.match(t, /^DAD challenged you to Tree Battle! I sent you a snow globe with a snowball already on the way\. Tap to play free \(code ABCD-1234\):\n/);
  assert.equal(make('')('ABCD-1234', 'card', 'DAD', false), 'DAD challenged you to Tree Battle! I sent you a christmas card. Open Tree Battle, tap JOIN and type the code ABCD-1234.');
});

test('the share menu gets the link inside the words, never in a url field Messages can drop', () => {
  const i = game.indexOf('async function more()'), body = game.slice(i, game.indexOf('function showQR', i));
  assert.match(body, /const data = \{ title: cur\.title \|\| 'Tree Battle', text: cur\.message \};/);
  assert.doesNotMatch(body, /data\.url/);
});

test('on a phone, SEND IT comes first and opens Messages or any app', () => {
  assert.match(game, /if \(canShare && phone && !framed\) tiles\.unshift\(tile\('more', 'shMore shSend', 'SEND IT', 'Messages, Facebook or any app', '', ''\)\);/);
  assert.match(game, /\.shSend\{[^}]*grid-column:1\/-1/);
});

test('each battle says what it needs next', () => {
  const st = new Function(pick('function battleState', '\n}\n') + 'return battleState;')();
  const base = { over: false, a_name: 'DAD', b_name: 'BEA', a_ready: true, b_ready: true, turn: 'A' };
  assert.deepEqual(st('A', base, true), { k: 'mine', opp: 'BEA' });
  assert.deepEqual(st('B', base, true), { k: 'theirs', opp: 'DAD' });
  assert.deepEqual(st('B', { ...base, b_ready: false }, true), { k: 'mine', opp: 'DAD', decorate: true }, 'a friend who joined still decorates first');
  assert.deepEqual(st('A', { ...base, b_ready: false }, true), { k: 'theirs', opp: 'BEA' });
  assert.deepEqual(st('A', { ...base, b_name: null }, true), { k: 'waiting', opp: '' });
  assert.deepEqual(st('A', { ...base, b_name: null, a_ready: false }, false), { k: 'draft', opp: '' });
  assert.deepEqual(st('A', { ...base, over: true }, true), { k: 'over', opp: 'BEA' });
});

test('My Battles is on the home screen and its dialog counts as busy', () => {
  assert.match(game, /<button class="pill blue" id="btnBattles" type="button" hidden>MY BATTLES<\/button>/);
  assert.match(game, /<div class="overlay" id="myBattles" role="dialog" aria-label="My battles">/);
  assert.match(game, /#myBattles\.show/);
  assert.match(game, /lobbyResume\(\); battlesHome\(\);/);
  // the first home screen after a load shows it too, not only a return from a match
  assert.match(game, /runHand\(handLinked\); if \(screen === 'lobby'\) battlesHome\(\);/);
  assert.match(game, /battlesHome\(\);\s+\/\/ the list follows the player too/);
  // two dares not joined yet can be told apart by their code
  assert.match(game, /`NEW BATTLE \$\{code\}`/);
});

test('a reminder link on a device without that battle points to the player key', () => {
  const src = pick('async function openInvite', '\n}\n');
  assert.match(src, /Bring your player here with your player key: tap USE A CODE\./);
  assert.match(src, /Profile\.openPanel\(\)/);
});

test('the battle list keeps every kept battle and reads only the ones it must', () => {
  const src = pick('async function battleList', '\n}\n');
  assert.doesNotMatch(src, /rows\.slice\(0, 30\)/, 'no cap before sorting by whose turn it is');
  assert.match(src, /\.slice\(0, 12\)/, 'at most 12 extra reads');
});

test('My Battles takes focus, keeps Tab inside, and gives focus back', () => {
  assert.match(pick('async function openBattles', '\n}\n'), /\$\('mbClose'\)\.focus\(\)/);
  assert.match(pick('function closeBattles', '\n}\n'), /mbBack\.focus\(\)/);
  assert.match(game, /Tab stays inside the list while it is open/);
  assert.match(game, /if \(screen === 'lobby'\) battlesHome\(\);   \/\/ and so does the battle list/);
});

test('a new dare reads as a new battle, never as the last dare still waiting', () => {
  const src = pick('const isNewDare = ', 'Art.snowmanAvatar(); }');
  const make = (match, kind = 'online', seat = 'A') => new Function('Art', `let game = ${JSON.stringify({ kind, seat, match })}; ${src}; return { name: oppName(), ava: oppAvatar() };`)({ playerAvatar: l => 'ava:' + l, snowmanAvatar: () => 'snow' });
  assert.deepEqual(make({ code: '', b_name: null }), { name: 'New battle', ava: 'ava:+' }, 'not sent: a new battle');
  assert.deepEqual(make({ code: 'ABCD-1234', b_name: null }), { name: 'Waiting…', ava: 'ava:W' }, 'sent: waiting for the friend');
  assert.deepEqual(make({ code: 'ABCD-1234', b_name: 'GMONEY' }), { name: 'GMONEY', ava: 'ava:G' });
  assert.equal(make({ code: '' }, 'cpu').name, 'Frasty');
  // Starting a dare with another battle saved says where that one went.
  assert.match(game, /goDecorate\(\);\s*if \(store\.get\(LS_ONLINE\)\) toast\('New battle! Your other battles stay in MY BATTLES\.'/);
  assert.match(game, /m\.code \? 'Match code ' \+ m\.code : \(store\.get\(LS_ONLINE\) \? 'Your other battles stay in MY BATTLES' : 'Not sent yet'\)/);
});

test('MY BATTLES shows with even one battle, so the new-dare note always points somewhere real', () => {
  const src = pick('async function battlesHome(force) {', '\n}\n');
  assert.match(src, /btn\.hidden = !rows\.length && !asks\.length;/);
  assert.doesNotMatch(src, /others\.length/);
});

test('a nudge shows inside the game once: home screen, My Battles and the battle itself', () => {
  const mem = {};
  const store = { get: k => mem[k], set: (k, v) => { mem[k] = v; } };
  const battleKey = c => String(c || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
  const rang = [];
  const src = pick('const NudgeSeen = (() => {', '\n})();\n') + pick('function freshNudge(r) {', '\n}\n') + pick('function announceNudges(rows) {', '\n}\n')
    + 'return { NudgeSeen, freshNudge, announceNudges };';
  const env = { store, battleKey, game: null, screen: 'lobby', Sound: { nudge() {} }, navigator: {}, banner: (t, k, sub) => rang.push(sub) };
  const { NudgeSeen, freshNudge, announceNudges } = new Function(...Object.keys(env), src)(...Object.values(env));
  // Dad is seat A, it's his turn, and Bea has nudged him twice.
  const row = { k: 'mine', opp: 'BEA', s: { code: 'ab-cd', seat: 'A' }, m: { a_nudges: 0, b_nudges: 2 } };
  assert.equal(freshNudge(row), 2, 'never seen on this phone: it is fresh');
  assert.equal(freshNudge({ ...row, k: 'theirs' }), 0, 'only when it is his turn');
  announceNudges([row]);
  assert.deepEqual(rang, ["BEA says it's your move"], 'the home screen rings once');
  announceNudges([row]);
  assert.equal(rang.length, 1, 'and not again on the next check');
  assert.equal(freshNudge(row), 2, 'My Battles still marks it until he opens the battle');
  NudgeSeen.set('AB-CD', 'A', 2);
  assert.equal(freshNudge(row), 0, 'opening the battle clears it');
  row.m.b_nudges = 3; announceNudges([row]);
  assert.equal(rang.length, 2, 'a new nudge rings again');
});

test('a nudge with a notification on its way sends no text; without one, the text is the backup', () => {
  assert.match(game, /async nudge\(\) \{ const r = await this\.rpc\('tree_nudge', \{ p_code: this\.match\.code, p_token: this\.token \}\); this\.accept\(r\); this\.emit\(\); return !!\(r && r\.pinged\); \}/);
  assert.match(game, /if \(ok && !pinged && game === g\) nudgeText\(\);/);
  assert.match(game, /if \(m && m\.pinged\) \{ toast\(`Nudged \$\{r\.opp \|\| 'your friend'\}! They'll get a notification\.`, 2200\); return; \}/);
});

test('with My Battles open, a new nudge redraws the list instead of ringing behind it', () => {
  const src = pick('async function battlesHome(force) {', '\n}\n');
  assert.match(src, /if \(\$\('myBattles'\)\.classList\.contains\('show'\)\) \{/);
  assert.match(src, /if \(sig\(rows\) \+ \(\(typeof Lobby !== 'undefined' && Lobby\) \? Lobby\.sig\(\) : ''\) !== sig\(mbRows\) \+ mbAsks\) \{ mbRows = rows; renderBattles\(\); \}/);
  assert.ok(src.indexOf("classList.contains('show')") < src.indexOf('announceNudges(live)'), 'the banner is skipped while the list is open');
});

test('nudge memory is kept per seat, so two players on one browser never hide each other\'s nudges', () => {
  const mem = {};
  const store = { get: k => mem[k], set: (k, v) => { mem[k] = v; } };
  const battleKey = c => String(c || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
  const NudgeSeen = new Function('store', 'battleKey', pick('const NudgeSeen = (() => {', '\n})();\n') + 'return NudgeSeen;')(store, battleKey);
  NudgeSeen.set('AB-CD', 'A', 5);
  assert.equal(NudgeSeen.get('AB-CD', 'A'), 5);
  assert.equal(NudgeSeen.get('AB-CD', 'B'), null, 'seat B has its own count');
});

test('a finished battle never rings, nudges pulse only without reduced motion, and the watch runs on every screen', () => {
  assert.match(game, /game\.seenNudges = m\.over \? n : /);
  assert.match(game, /@media \(prefers-reduced-motion:reduce\)\{\.mbNudged \.mbOpen\{animation:none\}\}/);
  assert.match(game, /else \{ const live = \(await battleList\(true\)\)\.filter\(r => r\.k !== 'over'\); announceNudges\(live\); announceTurns\(live\); \}/);
  assert.match(pick('async function openBattle(code, join) {', '\n}\n'), /const fn = freshNudge\(r\); if \(fn\) NudgeSeen\.set\(r\.s\.code, r\.s\.seat, fn\);/);
});
