// Regression tests for the Dec 4 review fixes in public/index.html and the link-preview edge function:
// locker and Advent callouts, the share sheet's labels and picture, nudge links, and stale updates.
// Run with: node --test tests/
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { buildMeta } from '../netlify/edge-functions/preview.js';

const game = readFileSync(new URL('../public/index.html', import.meta.url), 'utf8');
const pick = (startMark, endMark = '\n') => {
  const s = game.indexOf(startMark);
  assert.ok(s > 0, `${startMark} is in the game file`);
  return game.slice(s, game.indexOf(endMark, s) + endMark.length);
};

test('callouts no longer borrow the hit banner class', () => {
  // The global .pop is the floating HIT! banner (absolute, centred on its point, no wrapping).
  // A callout wearing it was pulled up and left by half its size and its words ran off the panel.
  assert.doesNotMatch(game, /\.lk-callout\.pop\b/);
  assert.doesNotMatch(game, /c\.classList\.(add|remove)\('pop'\)/);
  assert.match(game, /\.lk-callout\.lk-pop\{animation:lkPop/);
  assert.match(game, /\.lk-callout\{[^}]*max-width:calc\(100% - 16px\)/);
});

test('a callout stays inside its panel on any screen', () => {
  const calloutLeft = new Function(pick('function calloutLeft') + 'return calloutLeft;')();
  const inside = (boxW, centre, w) => { const x = calloutLeft(boxW, centre, w); return x >= 8 && x + w <= Math.max(boxW - 8, 8 + w); };
  assert.equal(calloutLeft(390, 195, 220), 85);          // centred on the card
  assert.equal(calloutLeft(390, 10, 220), 8);            // card at the left edge
  assert.equal(calloutLeft(390, 385, 220), 162);         // card at the right edge
  assert.equal(calloutLeft(200, 100, 184), 8);           // narrow phone: box shrinks to fit
  for (const w of [320, 360, 390, 430, 768]) for (let c = 0; c <= w; c += 17) assert.ok(inside(w, c, Math.min(220, w - 16)), `${w}px at ${c}`);
});

test('the copy button says what it copies', () => {
  const copyLabel = new Function(pick('function copyLabel') + 'return copyLabel;')();
  assert.equal(copyLabel('I crushed DAD at Tree Battle!', 'https://tree-battle.netlify.app/v?w=ME'), 'COPY MESSAGE');
  assert.equal(copyLabel('', 'https://tree-battle.netlify.app/i/ABCD1234'), 'COPY LINK');
  assert.equal(copyLabel('Just words', ''), 'COPY MESSAGE');
  assert.equal(copyLabel('', ''), 'COPY TEXT');
});

test('the picture rides along only where the system share menu can carry it', () => {
  const src = pick('  function canSharePic', '\n  }\n');
  const make = ({ phone = true, framed = false, share = true, canShare = () => true } = {}) =>
    new Function('root', 'isPhone', 'isFramed', src + 'return canSharePic;')(
      { navigator: { share: share ? () => {} : undefined, canShare } }, () => phone, () => framed);
  const file = { name: 'tree-battle.png' };
  assert.equal(make()(file), true);
  assert.equal(make()(null), false);                                   // nothing to attach
  assert.equal(make({ phone: false })(file), false);                   // desktop menus can drop the words
  assert.equal(make({ framed: true })(file), false);                   // itch.io's frame blocks the menu
  assert.equal(make({ share: false })(file), false);
  assert.equal(make({ canShare: () => false })(file), false);
  assert.equal(make({ canShare: () => { throw new Error('nope'); } })(file), false);
});

test('the share sheet shows the real picture and gives Instagram and TikTok their own picture button', () => {
  assert.match(game, /<div class="shLab">THE MESSAGE THEY GET<\/div>/);
  assert.doesNotMatch(game, /THIS IS WHAT THEY GET/);
  assert.match(game, /<div class="shPicRow" hidden><img class="shPic"/);
  assert.doesNotMatch(game, /SHARE WITH PICTURE/);
  assert.match(game, /if \(withPic\) tiles\.splice\([^;]*tile\('story', 'shStory', 'SAVE FOR STORY', 'Instagram or TikTok'/);
  assert.match(game, /picRow\.querySelector\('\.shPic'\)\.src = objUrl;/);
  assert.match(game, /if \(stuck\) picRow\.hidden = true;/);
});

test('a nudge text links to the match as a turn reminder', () => {
  const siteLink = p => 'https://tree-battle.netlify.app' + p;
  const inviteLink = new Function('siteLink', pick('function inviteLink') + 'return inviteLink;')(siteLink);
  const nudgeLink = new Function('inviteLink', pick('function nudgeLink') + 'return nudgeLink;')(inviteLink);
  assert.equal(nudgeLink('ABCD-1234'), 'https://tree-battle.netlify.app/i/ABCD1234?n=1');
  assert.equal(new Function('inviteLink', pick('function nudgeLink') + 'return nudgeLink;')(() => '')('ABCD-1234'), '');
  assert.match(game, /url: nudgeLink\(game\.match\.code\), subject: 'Your move in Tree Battle', kind: 'nudge'/);
  // The game still reads the code from the path, so the query doesn't stop the link opening the match.
  assert.match(game, /\/\^\\\/i\\\/\(\[A-Za-z0-9-\]\{8,9\}\)\\\/\?\$\/\.exec\(location\.pathname\)/);
});

test('a turn reminder preview names nobody and asks the server nothing', async () => {
  const realFetch = globalThis.fetch;
  let called = 0;
  globalThis.fetch = async () => { called++; throw new Error('should not look up a nudge'); };
  try {
    const m = await buildMeta(new URL('https://tree-battle.netlify.app/i/ABCD-1234?n=1'));
    assert.equal(m.title, 'Your move in Tree Battle!');
    assert.match(m.desc, /throw one back/);
    assert.equal(m.img, 'snowball');
    assert.equal(called, 0);
    assert.doesNotMatch(m.title + m.desc, /invited|challenge already started|Start your own/i);
  } finally { globalThis.fetch = realFetch; }
});

test('a match that was left cannot draw over the next one', () => {
  assert.match(game, /g\.onUpdate = m => \{ if \(game === g\) onMatch\(m\); \};/);
  assert.match(game, /if \(!this\.stopped && this\.accept\(m, true\)\) this\.emit\(\);/);
  assert.match(game, /\.on\('broadcast', \{ event: 'match' \}, \(\) => \{ if \(!this\.stopped\) this\.refresh\(true\); \}\)/);
  // Leaving during the last-hit animation used to throw on game.kind (game is null in the lobby).
  assert.match(game, /setTimeout\(\(\) => \{ if \(game === g\) showResult\(m\); \}, g\.viewOnly \? 250 : 1900\);/);
  assert.match(game, /if \(ok && !pinged && game === g\) nudgeText\(\);/);
});

test('a result share opens only for the result still on screen', () => {
  const src = pick('async function shareResult', '\n}\n');
  assert.match(src, /const seq = \+\+shareSeq, result = lastResult, text = resultHeadline\(kind\), url = shareLink\(kind\);/);
  assert.match(src, /if \(seq !== shareSeq \|\| result !== lastResult \|\| !\$\('overlay'\)\.classList\.contains\('show'\)\) return;/);
  assert.match(src, /ShareSheet\.open\(\{ title: 'Tree Battle', text, url: link \|\| url,/);
});

test('an old check never deletes a newer saved match', () => {
  const store = { v: null, get: () => store.v, del: () => { store.v = null; } };
  const sameSaved = new Function('store', 'LS_ONLINE', pick('function sameSaved') + 'return sameSaved;')(store, 'k');
  const a = { code: 'AAAA-1111', token: 't1' }, b = { code: 'BBBB-2222', token: 't2' };
  store.v = a; assert.equal(sameSaved(a), true);
  store.v = b; assert.equal(sameSaved(a), false);
  store.v = null; assert.equal(sameSaved(a), false);
  const forgetSrc = pick('  static forget');
  const forget = new Function('store', 'LS_ONLINE', `return function ${forgetSrc.trim().replace(/^static forget/, 'forget')}`)(store, 'k');
  store.v = b; forget(a); assert.deepEqual(store.v, b);   // another tab saved a newer match: keep it
  store.v = a; forget(a); assert.equal(store.v, null);
  assert.match(game, /if \(screen !== 'lobby' \|\| !m \|\| !sameSaved\(s0\)\) return;/);
});

test('an Advent hint says "an epic", not "a epic"', () => {
  assert.doesNotMatch(game, /\? `a \$\{RARITY\[it\.rarity\]\.label\.toLowerCase\(\)\} power-up`/);
  assert.match(game, /what = `\$\{\/\^\[aeiou\]\/\.test\(rare\) \? 'an' : 'a'\} \$\{rare\}/);
});

test('a nudge link on a phone without that match explains itself', () => {
  const src = pick('function isNudgeLink', '\n}\n');
  const sameCode = (a, b) => String(a).toUpperCase().replace(/[^A-Z0-9]/g, '') === String(b).toUpperCase().replace(/[^A-Z0-9]/g, '');
  const at = (pathname, search) => new Function('location', 'sameCode', src + 'return isNudgeLink;')({ pathname, search }, sameCode);
  assert.equal(at('/i/ABCD1234', '?n=1')('ABCD-1234'), true);
  assert.equal(at('/i/ABCD1234', '')('ABCD-1234'), false);          // a real invite still opens the invite
  assert.equal(at('/i/ABCD1234', '?n=1')('WXYZ-9999'), false);      // a code typed by hand is not the reminder
  assert.equal(at('/', '?n=1')('ABCD-1234'), false);
  assert.match(game, /toast\('This battle is saved where you joined it\. Bring your player here with your player key: tap USE A CODE\.', 5200\)/);
});

test('a dropped connection while reopening your own match keeps the link to retry', () => {
  assert.match(game, /toast\(plainErr\(e, 'Could not open that match\. Try again\.'\), 2200\); return null; \}/);
  const src = pick('async function openInvite', '\n}\n');
  assert.ok(src.indexOf('if (resumed === null) return;') < src.indexOf('history.replaceState'), 'the address is tidied only after the server answered');
});

test('a shared result preview promises only what the link opens', async () => {
  const m = await buildMeta(new URL('https://tree-battle.netlify.app/v?w=DAD&l=KENNA'));
  assert.equal(m.title, 'DAD crushed KENNA at Tree Battle!');
  assert.doesNotMatch(m.desc, /See both trees/);
});

test('SEND IT never attaches the picture, so every app keeps the words and the link', () => {
  const i = game.indexOf('async function more()');
  const body = game.slice(i, game.indexOf('async function story()', i));
  assert.doesNotMatch(body, /files/);
  assert.match(body, /const data = \{ title: cur\.title \|\| 'Tree Battle', text: cur\.message \};/);
});

test('SAVE FOR STORY copies the link and shares the picture in the same tap', async () => {
  const i = game.indexOf('async function story()');
  const src = game.slice(i, game.indexOf('\n  function showQR', i));
  const calls = [], st = [];
  const nav = { clipboard: { writeText: u => { calls.push(['copy', u]); return Promise.resolve(); } }, share: d => { calls.push(['share', d]); return Promise.resolve(); } };
  const story = new Function('root', 'cur', 'emit', 'status', src + 'return story;')({ navigator: nav }, { url: 'https://tree-battle.netlify.app/r/ABCDEFGHJK', file: { name: 'x.png' } }, () => {}, t => st.push(t));
  await story();
  assert.deepEqual(calls.map(c => c[0]), ['copy', 'share']);
  assert.equal(calls[0][1], 'https://tree-battle.netlify.app/r/ABCDEFGHJK');
  assert.deepEqual(Object.keys(calls[1][1]), ['files']);   // the picture alone: Instagram drops anything else
  assert.match(st.at(-1), /Link sticker/);
});

test('SAVE FOR STORY: a refused clipboard is handled at once, even while the share menu is open', async () => {
  const i = game.indexOf('async function story()');
  const src = game.slice(i, game.indexOf('\n  function showQR', i));
  const st = [], unhandled = [];
  const onU = r => unhandled.push(r); process.on('unhandledRejection', onU);
  const nav = { clipboard: { writeText: () => Promise.reject(new Error('denied')) }, share: () => new Promise(r => setTimeout(r, 20)) };
  const story = new Function('root', 'cur', 'emit', 'status', src + 'return story;')({ navigator: nav }, { url: 'https://tree-battle.netlify.app/r/ABCDEFGHJK', file: { name: 'x.png' } }, () => {}, t => st.push(t));
  await story();
  await new Promise(r => setTimeout(r, 10));
  process.off('unhandledRejection', onU);
  assert.equal(unhandled.length, 0);
  assert.match(st.at(-1), /^Picture sent/);
});

test('inside a frame (itch.io) the body scrolls, so the home screen never freezes', () => {
  const head = game.slice(0, game.indexOf('</head>'));
  // The flag is set by a head script, before first paint, for real frames and the ?framed=1 preview.
  assert.match(head, /self !== top \|\| \/\[\?&\]framed=1\(&\|\$\)\/\.test\(location\.search\)\) document\.documentElement\.classList\.add\('tb-framed'\)/);
  assert.match(game, /html\.tb-framed\{overflow:hidden\}/);
  assert.match(game, /html\.tb-framed body\{[^}]*overflow-y:auto[^}]*-webkit-overflow-scrolling:touch/);
  // The Saga map's scroll lock comes later in the sheet, so it still wins while the map is open.
  assert.ok(game.indexOf('html.sg-lock,html.sg-lock body{overflow:hidden') > game.indexOf('html.tb-framed body{'));
});
