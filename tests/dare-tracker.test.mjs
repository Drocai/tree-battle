// Dare tracker (Dec 12 2026): a dare says who it is for, when and how it went out, and whether it was opened.
// Before it, a dare nobody had joined read "NEW BATTLE HKUP-1707. Sent. Waiting for your friend to join", so a
// player with a few of them could not tell them apart. Pure pieces of public/index.html, run in Node.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const game = readFileSync(new URL('../public/index.html', import.meta.url), 'utf8');
const pick = (startMark, endMark) => {
  const s = game.indexOf(startMark);
  assert.ok(s > 0, `${startMark} is in the game file`);
  const e = game.indexOf(endMark, s);
  assert.ok(e > s, `${endMark} comes after ${startMark}`);
  return game.slice(s, e + endMark.length);
};
const Kind = { unkind: t => /\bMEAN\b/i.test(String(t || '')) };
const lib = new Function('Kind', [
  pick('const DARE_BY = {', '};'),
  pick('function dareFacts(r) {', '\n}\n'),
  pick('function dareWhen(iso, now) {', '\n}\n'),
  pick('function dareLine(f, k, now) {', '\n}\n'),
  pick('function dareSeen(f, now) {', '\n}\n'),
  'return { dareFacts, dareWhen, dareLine, dareSeen };',
].join('\n'))(Kind);

// Saturday Dec 12 2026, 3 pm, wherever the test runs.
const NOW = new Date(2026, 11, 12, 15, 0, 0).getTime();
const at = (daysAgo, hour = 10) => new Date(2026, 11, 12 - daysAgo, hour, 0, 0).toISOString();
const tick = () => new Promise(r => setTimeout(r, 0));

test('a time reads as today, yesterday, a weekday, then a date', () => {
  assert.equal(lib.dareWhen(at(0), NOW), 'today');
  assert.equal(lib.dareWhen(at(0, 0), NOW), 'today', 'just after midnight is still today');
  assert.equal(lib.dareWhen(at(1, 23), NOW), 'yesterday', 'late last night is yesterday, not today');
  assert.equal(lib.dareWhen(at(4), NOW), 'Tuesday');
  assert.equal(lib.dareWhen(at(6), NOW), 'Sunday');
  assert.equal(lib.dareWhen(at(7), NOW), 'Dec 5', 'a week back the weekday would be confusing, so the date shows');
  assert.equal(lib.dareWhen(at(40), NOW), 'Nov 2');
  assert.equal(lib.dareWhen('', NOW), '');
  assert.equal(lib.dareWhen('not a time', NOW), '');
});

test('a sent dare says when and how it went', () => {
  const sent = { who: 'MOM', sent: at(4), via: 'text', opened: '', made: at(5) };
  assert.equal(lib.dareLine(sent, 'waiting', NOW), 'Sent Tuesday by text');
  assert.equal(lib.dareLine({ ...sent, via: 'whatsapp' }, 'waiting', NOW), 'Sent Tuesday on WhatsApp');
  assert.equal(lib.dareLine({ ...sent, via: 'copy' }, 'waiting', NOW), 'Sent Tuesday as a copied link');
  assert.equal(lib.dareLine({ ...sent, via: 'qr' }, 'waiting', NOW), 'Sent Tuesday with a QR code');
  // the phone's own share menu doesn't say where it went, so the line doesn't guess
  assert.equal(lib.dareLine({ ...sent, via: 'share' }, 'waiting', NOW), 'Sent Tuesday');
  assert.equal(lib.dareLine({ ...sent, via: '' }, 'waiting', NOW), 'Sent Tuesday');
});

test('its receipt says whether the friend opened it, and never guesses', () => {
  const sent = { who: 'MOM', sent: at(4), via: 'text', opened: '', made: at(5) };
  assert.deepEqual(lib.dareSeen(sent, NOW), { t: 'Not opened yet', on: false });
  assert.deepEqual(lib.dareSeen({ ...sent, opened: at(1) }, NOW), { t: 'Opened yesterday', on: true });
  assert.deepEqual(lib.dareSeen({ ...sent, opened: at(0) }, NOW), { t: 'Opened today', on: true });
  // A dare from before the tracker has no open on record either way, so it doesn't say "not opened".
  assert.deepEqual(lib.dareSeen({ who: '', sent: '', via: '', opened: '', made: at(8) }, NOW), { t: 'Waiting for your friend to join', on: false });
  assert.deepEqual(lib.dareSeen({ who: '', sent: '', via: '', opened: at(0), made: at(8) }, NOW), { t: 'Opened today', on: true }, 'and once it is opened, it says so');
});

test('a dare from before the tracker, and one not sent yet, still say when they were made', () => {
  assert.equal(lib.dareLine({ who: '', sent: '', via: '', opened: '', made: at(8) }, 'waiting', NOW), 'Made Dec 4');
  assert.equal(lib.dareLine({ who: '', sent: '', via: '', opened: '', made: '' }, 'waiting', NOW), 'Sent');
  assert.equal(lib.dareLine({ who: 'MOM', sent: '', via: '', opened: '', made: at(0) }, 'draft', NOW), 'Made today. Not sent yet. Tap to finish it');
  assert.equal(lib.dareLine({ who: '', sent: '', via: '', opened: '', made: '' }, 'draft', NOW), 'Not sent yet. Tap to finish it');
});

test("the server's row is the truth about a dare, and this phone's copy only speaks while it is newer", () => {
  const server = { for: 'MOM', sent_at: at(2), sent_via: 'email', opened_at: at(1), created_at: at(3) };
  assert.deepEqual(lib.dareFacts({ m: server, s: { for: 'OLD', sentAt: at(9), via: 'copy' } }),
    { who: 'MOM', sent: at(2), via: 'email', opened: at(1), made: at(3) });
  // a row the server has not described (read from the match itself) is filled in from this phone
  assert.deepEqual(lib.dareFacts({ m: { created_at: at(0) }, s: { for: 'COACH', sentAt: at(0), via: 'text' } }),
    { who: 'COACH', sent: at(0), via: 'text', opened: '', made: at(0) });
  // sent from here a moment ago: the server's row was read before the send landed
  assert.deepEqual(lib.dareFacts({ m: { for: null, sent_at: null, sent_via: null, opened_at: null, created_at: at(0) }, s: { for: 'COACH', sentAt: at(0), via: 'text' } }),
    { who: 'COACH', sent: at(0), via: 'text', opened: '', made: at(0) });
  // sent again from here a moment ago, by another button: this phone's newer send shows, the server's name stays when this phone has none
  assert.deepEqual(lib.dareFacts({ m: { ...server, sent_at: at(2) }, s: { sentAt: at(0), via: 'qr' } }),
    { who: 'MOM', sent: at(0), via: 'qr', opened: at(1), made: at(3) });
  // the name was wiped on another phone after this one last sent it: "no name" is the truth, the old name does not come back
  assert.deepEqual(lib.dareFacts({ m: { for: null, sent_at: at(1), sent_via: 'text', opened_at: null, created_at: at(5) }, s: { for: 'OLD NAME', sentAt: at(3), via: 'copy' } }),
    { who: '', sent: at(1), via: 'text', opened: '', made: at(5) });
  assert.equal(lib.dareFacts({ m: { for: 'MEAN' }, s: {} }).who, '', 'an unkind name never shows');
  assert.equal(lib.dareFacts({ m: null, s: null }).who, '');
});

test('the send screen shows the name the dare has on the server, unless the player is already typing', async () => {
  const box = { value: 'OLD NAME' }; let shown = true, info = { for: 'MOM' }, honest = 0;
  const $ = id => (id === 'ivFor' ? box : { classList: { contains: () => shown } });
  const g = { match: { code: 'AAAA-1111' }, forName: 'OLD NAME' };
  const env = { game: g, edited: false };
  const make = () => new Function('RemoteGame', '$', 'ivHonest', 'console', 'env',
    'let game = env.game, ivForEdited = env.edited;\n' + pick('function ivForFromServer(g) {', '\n}\n') + 'return ivForFromServer;')(
    { peek: async () => info }, $, () => { honest++; }, { warn() {} }, env);
  make()(g); await tick();
  assert.equal(box.value, 'MOM'); assert.equal(g.forName, 'MOM'); assert.equal(honest, 1);
  info = { for: null }; make()(g); await tick();
  assert.equal(box.value, '', 'a name wiped on another phone is wiped here too'); assert.equal(g.forName, '');
  box.value = 'TYPING'; env.edited = true; info = { for: 'MOM' }; make()(g); await tick();
  assert.equal(box.value, 'TYPING', 'what the player is typing is never replaced');
  env.edited = false; shown = false; make()(g); await tick();
  assert.equal(box.value, 'TYPING', 'nor is anything changed once the send screen has closed');
  env.game = { match: { code: 'BBBB-2222' } }; shown = true; make()(g); await tick();
  assert.equal(box.value, 'TYPING', 'or once another dare is the one on screen');
  assert.match(game, /\$\('ivFor'\)\.value = game\.forName \|\| ''; ivForEdited = false;\n  ivForFromServer\(game\);/);
});

test('My Battles names a dare for the friend, and keeps the code only when there is no name', () => {
  assert.match(game, /who \? `FOR \$\{esc\(who\)\}` : `NEW BATTLE \$\{code\}`/);
  // once the friend joins it is their own name, with the sender's name for them beside it when the two differ
  assert.match(game, /r\.opp \? \(who && who !== String\(r\.opp\)\.toUpperCase\(\) \? `VS \$\{esc\(r\.opp\)\} \(\$\{esc\(who\)\}\)` : `VS \$\{esc\(r\.opp\)\}`\)/);
  assert.match(game, /if \(r\.k === 'waiting' \|\| r\.k === 'draft'\) return dareLine\(dareFacts\(r\), r\.k\);/);
});

test('a dare nobody has joined is one card, with its receipt and buttons along the bottom', () => {
  const rb = pick('function renderBattles() {', '\n}\n');
  assert.match(rb, /if \(r\.k !== 'waiting'\) return `\$\{row\}\$\{act\}\$\{drop\}<\/div>`;/, 'every other row is as it was');
  assert.match(rb, /const seen = r\.to \? null : dareSeen\(dareFacts\(r\)\);/, 'a dare sent straight to a listed player has no link to open, so no receipt');
  assert.match(rb, /<div class="mbFoot"><span class="mbSeen\$\{seen && seen\.on \? ' on' : ''\}">\$\{seen \? esc\(seen\.t\) : ''\}<\/span>\$\{act\}\$\{drop\}<\/div><\/div>`;/);
  assert.match(game, /\.mbWaiting\{flex-direction:column;gap:0;/);
  assert.match(game, /\.mbSeen\.on\{color:var\(--gold\)\}/);
  // a tap on the receipt opens the dare, like the rest of its card
  assert.match(game, /const b = e\.target\.closest\('button'\) \|\| \(seenTap && seenTap\.closest\('\.mbRow'\)\.querySelector\('\.mbOpen'\)\); if \(!b\) return;/);
  // the list repaints when a dare's words change, so "Opened today" turns up while My Battles is on screen
  assert.match(game, /:\$\{dareFacts\(r\)\.who\}\$\{r\.k === 'waiting' \|\| r\.k === 'draft' \? ':' \+ battleLine\(r\) \+ '\/' \+ dareSeen\(dareFacts\(r\)\)\.t : ''\}`\)\.join\('\|'\);/, 'the name, the line and the receipt');
});

test('the battles list never runs off the side of the phone, and a long name wraps instead of being cut', () => {
  // Before: the widest row set the width of every row, so SEND AGAIN and the remove button sat off screen.
  assert.match(game, /\.mbList\{display:grid;grid-template-columns:minmax\(0,1fr\);/);
  const head = pick('.mbOpen b{', '}');
  assert.match(head, /overflow-wrap:anywhere/);
  assert.doesNotMatch(head, /nowrap|ellipsis/);
});

test('the send screen asks who it is for, first, and the name is checked like a nickname', () => {
  const card = pick('<div class="overlay" id="ivMaker"', '</div>\n</div>');
  assert.match(card, /<label for="ivFor">1\. Who's it for\?<\/label>/);
  assert.match(card, /<input class="nameIn" id="ivFor" maxlength="16"/);
  assert.ok(card.indexOf('id="ivFor"') < card.indexOf('id="ivLoadLab"'), 'the name comes before the opening throw');
  assert.match(card, /They see this name on the card\./);
  for (const step of ['2. Load your opening snowball', '3. Wrap it', '4. Write a note']) assert.ok(card.includes(step), step);
  assert.match(game, /if \(lab\) lab\.textContent = `2\. Load your opening /);   // the holiday looks renumber with it
  const commit = pick('async function ivCommit() {', '\n}\n');
  assert.match(commit, /if \(who && Kind\.unkind\(who\)\) \{\n    \$\('ivFor'\)\.focus\(\);/);
  assert.match(commit, /game\.forName = who; game\.forTyped = ivForEdited \|\| !!who;\n  return ivShareText\(game\.match\.code, ivMk\.style, myName\(\), !!ivMk\.aim, who\);/);
});

test('a dare brought back from My Battles, or onto another phone, keeps its name, and a phone that never knew it cannot wipe it', () => {
  // The seat the server hands back carries the tracker's facts into this phone's copy.
  const asLocal = new Function(pick('  const asLocal = x =>', '\n') .replace('  const asLocal', 'const asLocal') + pick("    x.state && typeof x.state.sent === 'boolean'", ';\n') + 'return asLocal;')();
  assert.deepEqual(asLocal({ code: 'AAAA-1111', seat: 'A', token: 't', state: { pieces: [], sent: true }, for: 'MOM', sent_at: '2026-12-08T10:00:00Z', sent_via: 'text', opened_at: null }),
    { code: 'AAAA-1111', seat: 'A', token: 't', pieces: [], sent: true, for: 'MOM', sentAt: '2026-12-08T10:00:00Z', via: 'text' });
  assert.deepEqual(asLocal({ code: 'BBBB-2222', seat: 'B', token: 't', state: null, for: null, sent_at: null, sent_via: null }),
    { code: 'BBBB-2222', seat: 'B', token: 't', pieces: null }, "the friend's own copy carries none of it");
  // and what is saved back to the server for a seat is still only the pieces and the sent flag
  assert.match(game, /const seatState = s => Object\.assign\(\{ pieces: Array\.isArray\(s\.pieces\) \? s\.pieces : null \}, typeof s\.sent === 'boolean' \? \{ sent: s\.sent \} : \{\}\);/);
  assert.match(game, /forName: s\.for && !Kind\.unkind\(s\.for\) \? String\(s\.for\) : ''/);
  // The name goes to the server only when the player typed it (or wiped it) on the send screen. null leaves it alone.
  assert.match(pick('function markInviteSent(via) {', '\n}\n'), /game\.trackSent\(game\.forTyped \? game\.forName \|\| '' : null, via \|\| null, !first\);/);
  assert.match(game, /\$\('ivFor'\)\.value = game\.forName \|\| ''; ivForEdited = false;/);
  assert.match(game, /\$\('ivFor'\)\.addEventListener\('input', \(\) => \{ ivForEdited = true; ivHonest\(\); \}\);/);
});

test('the words that go out greet the friend by that name, and are unchanged without one', () => {
  const IV_STYLES = [['card', 'Christmas card']];
  const make = new Function('IV_STYLES', 'inviteLink', pick('function ivShareText', '\n}\n') + 'return ivShareText;')(IV_STYLES, () => 'https://tree-battle.netlify.app/i/ABCD1234');
  assert.match(make('ABCD-1234', 'card', 'DAD', false, 'MOM'), /^MOM, DAD challenged you to Tree Battle! I sent you a christmas card\./);
  assert.match(make('ABCD-1234', 'card', 'DAD', false), /^DAD challenged you to Tree Battle!/);
  assert.match(make('ABCD-1234', 'card', 'DAD', false, ''), /^DAD challenged you to Tree Battle!/);
});

test('a send is kept with the dare: once when it goes out, again with the button that was tapped', () => {
  const mark = pick('function markInviteSent(via) {', '\n}\n');
  assert.match(mark, /game\.sentAt = new Date\(\)\.toISOString\(\); if \(via\) game\.sentVia = via;/);
  assert.match(game, /kind: 'invite', onShare: dareVia\(game\),\n    \}\);\n    markInviteSent\(\);/);
  assert.match(game, /await navigator\.clipboard\.writeText\(text\); markInviteSent\('copy'\);/);
  // every share button has a plain name for how it went
  assert.match(game, /const DARE_VIA = \{ sms: 'text', email: 'email', whatsapp: 'whatsapp', messenger: 'messenger', facebook: 'facebook', x: 'x', qr: 'qr', copy: 'copy', more: 'share' \};/);
});

test('SEND AGAIN counts when a share button is tapped, not when its menu opens', () => {
  const again = pick('  if (b.dataset.resend) {', '\n  }\n');
  assert.match(again, /const sentAgain = ch => \{\n      const via = DARE_VIA\[ch\]; if \(!via \|\| r\.s\.seat !== 'A' \|\| !r\.s\.token\) return;\n      g\.trackSent\(null, via, true\);/);
  assert.match(again, /kind: 'invite', onShare: sentAgain \}\);\n    return;/);
  assert.equal(again.split('trackSent(').length - 1, 1, 'nothing is saved just for opening the menu');
  // the row says so at once, without waiting for the server: its line and its receipt together
  assert.match(again, /paintDare\(row, r\);/);
  const el = (text, cls) => ({ textContent: text, cls: new Set(cls), classList: { toggle(c, on) { on ? this.s.add(c) : this.s.delete(c); }, s: null } });
  const line = el('Made Dec 4', []), seenEl = el('Waiting for your friend to join', []); seenEl.classList.s = seenEl.cls;
  const row = { isConnected: true, querySelector: q => (q === '.mbSeen' ? seenEl : line) };
  const paintDare = new Function('battleLine', 'dareSeen', 'dareFacts', pick('function paintDare(row, r) {', '\n}\n') + 'return paintDare;')(
    () => 'Sent today by text', () => ({ t: 'Not opened yet', on: false }), r => r);
  paintDare(row, {});
  assert.equal(line.textContent, 'Sent today by text');
  assert.equal(seenEl.textContent, 'Not opened yet', 'a dare from before the tracker stops saying "Waiting" once it is sent again');
  paintDare({ isConnected: false, querySelector() { throw new Error('a row that left the screen is not touched'); } }, {});
});

test('saving a send never holds up the dare, and a read of the name waits for it', async () => {
  const fn = pick('  async trackSent(who, via, again) {', '\n  }\n');
  // every save from this phone is remembered until it lands, so the send screen never reads a name it is still sending
  assert.match(fn, /this\.trackP = Promise\.all\(\[this\.trackP, go\]\);/);
  assert.match(game, /Promise\.resolve\(g\.trackP\)\.then\(\(\) => RemoteGame\.peek\(g\.match\.code\)\)\.then\(info => \{/);
  const order = []; let land;
  const G = new Function('return class { ' + fn.trim() + ' }')();
  const g = Object.assign(new G(), { match: { code: 'AAAA-1111' }, token: 't', rpc: () => new Promise(r => { land = () => { order.push('saved'); r({}); }; }) });
  g.trackSent('MOM', null, false);
  Promise.resolve(g.trackP).then(() => order.push('read'));
  await tick(); assert.deepEqual(order, [], 'nothing is read while the save is on its way');
  land(); await tick(); assert.deepEqual(order, ['saved', 'read']);
  // a save that fails is logged, never thrown, and never blocks the read
  const bad = Object.assign(new G(), { match: { code: 'AAAA-1111' }, token: 't', rpc: () => Promise.reject(new Error('offline')) });
  const warn = console.warn; console.warn = () => {};
  try { assert.equal(await bad.trackSent('MOM', null, false), null); await bad.trackP; } finally { console.warn = warn; }
  assert.match(fn, /try \{ return await this\.rpc\('tree_invite_sent', \{ p_code: this\.match\.code, p_token: this\.token, p_for: who == null \? null : String\(who\), p_via: via \|\| null, p_resend: !!again \}\); \}/);
  assert.match(fn, /catch \(e\) \{ console\.warn\('TB dare tracker: the send was not saved', e\); return null; \}/);
});

test('an opened invite is told to the server once per invite on a phone, and again only if it got lost', async () => {
  const calls = [], saved = {}; let online = false;
  const store = { get: k => saved[k], set: (k, v) => { saved[k] = v; } };
  class RemoteGame { rpc(fn, args) { calls.push([fn, args]); return online ? Promise.resolve(null) : Promise.reject(new Error('offline')); } }
  const opened = new Function('store', 'LS_IV_OPENED', 'RemoteGame', 'ivOpening', 'console',
    'return function ' + pick('  static opened(code) {', '\n  }\n').trim().replace(/^static /, ''))(store, 'K', RemoteGame, new Set(), { warn() {} });
  opened('hkup-1707'); opened('HKUP1707');
  assert.equal(calls.length, 1, 'one invite, however its code is typed, is told once while the first try is on its way');
  await tick();
  assert.equal(saved.K, undefined, 'a report that got lost is not remembered as done');
  online = true;
  opened('HKUP-1707'); await tick();
  assert.equal(calls.length, 2, 'so it goes again the next time');
  assert.deepEqual(calls[1], ['tree_invite_opened', { p_code: 'HKUP-1707' }]);
  opened('HKUP-1707'); opened('hkup 1707'); await tick();
  assert.equal(calls.length, 2, 'and once the server has it, never again');
  opened('WXYZ-2222'); opened(''); await tick();
  assert.equal(calls.length, 3);
  assert.deepEqual(saved.K, ['WXYZ2222', 'HKUP1707']);
});

test("an open counts on the friend's first tap, so a chat app's link preview never counts", () => {
  const told = [], on = new Map();
  const add = (ev, fn) => on.set(ev, fn), remove = (ev, fn) => { if (on.get(ev) === fn) on.delete(ev); };
  const seenOnTouch = new Function('RemoteGame', 'addEventListener', 'removeEventListener',
    pick('  let seenOff = null;', "addEventListener('keydown', go, true);\n  }") + '\nreturn seenOnTouch;')({ opened: c => told.push(c) }, add, remove);
  seenOnTouch('HKUP-1707');
  assert.deepEqual(told, [], 'loading the invite tells nothing');
  assert.deepEqual([...on.keys()].sort(), ['keydown', 'pointerdown']);
  on.get('pointerdown')();
  assert.deepEqual(told, ['HKUP-1707']);
  assert.equal(on.size, 0, 'and it stops listening after that one tap');
  // a second invite before any tap replaces the first: only the one on screen is told
  seenOnTouch('AAAA-1111'); seenOnTouch('BBBB-2222'); on.get('keydown')();
  assert.deepEqual(told, ['HKUP-1707', 'BBBB-2222']);
  // the invite arms it as it opens, and the card greets the friend by the name it is for
  assert.match(game, /seenOnTouch\(info\.code \|\| code\);/);
  assert.match(game, /const hi = \(c, t\) => \(c\.who \? `\$\{c\.who\}, \$\{t\}` : t\);/);
  assert.match(game, /c\.head\.textContent = hi\(c, `\$\{from\} sent you a Christmas card`\);/);
});

test('the name a dare is for is checked before any screen shows it', () => {
  assert.match(game, /else if \(k === 'for'\) d\[k\] = Kind\.name\(v, ''\);/);
});

test('the privacy page says what the tracker keeps and who sees it', () => {
  const page = readFileSync(new URL('../public/privacy.html', import.meta.url), 'utf8');
  assert.match(page, /The name you give the friend an invite is for, if you add one\. They see it on the card\./);
  assert.match(page, /when it was first opened in the game\. Only the player who sent it sees these\. Nothing is kept about who opened it\./);
  assert.match(page, /can see the sender's nickname, the name it is for, the invite style and the note/);
});
