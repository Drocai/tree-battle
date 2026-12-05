// Tests for the personal result card edge function (netlify/edge-functions/result-card.js).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import handler, { cardMeta, config } from '../netlify/edge-functions/result-card.js';

const realFetch = globalThis.fetch;
const restore = () => { globalThis.fetch = realFetch; };
const ORIGIN = 'https://tree-battle.netlify.app';
const page = '<html><head><!--og-->\n<title>Tree Battle</title>\n<!--/og--></head><body>game</body></html>';
const ctx = { next: async () => new Response(page, { status: 200, headers: { 'content-type': 'text/html' } }) };
const quiet = async fn => { const w = console.warn; console.warn = () => {}; try { return await fn(); } finally { console.warn = w; } };

test('runs on /r/ only, with Netlify caching it', () => {
  assert.equal(config.path, '/r/*');
  assert.equal(config.cache, 'manual');
});

test('a battle card names the winner and the score and uses its own picture', () => {
  const m = cardMeta({ kind: 'battle', info: { w: 'dad', l: 'kenna', wh: 14, lh: 9 } }, 'ABCDEFGHJK', ORIGIN);
  assert.equal(m.title, 'DAD crushed KENNA at Tree Battle!');
  assert.match(m.desc, /^DAD knocked 14 of 14 decorations off, KENNA got 9\./);
  assert.equal(m.imgUrl, `${ORIGIN}/r/ABCDEFGHJK.jpg`);
});

test('a battle card with no loser name leaves out the score line', () => {
  const m = cardMeta({ kind: 'battle', info: { w: 'FRASTY', wh: 14, lh: 3 } }, 'X', ORIGIN);
  assert.doesNotMatch(m.desc, /knocked/);
  assert.doesNotMatch(m.desc, /,  got/);
});

test('a tree card says whose tree and how it went', () => {
  assert.equal(cardMeta({ kind: 'tree', info: { by: 'MOM', vs: 'FRASTY', r: 'w' } }, 'X', ORIGIN).title, "MOM's tree beat FRASTY at Tree Battle!");
  assert.equal(cardMeta({ kind: 'tree', info: { by: 'MOM', vs: 'FRASTY', r: 'l' } }, 'X', ORIGIN).title, "MOM's tree after a Tree Battle with FRASTY");
});

test('names are cleaned again and unknown cards fall back to the stock picture', () => {
  const m = cardMeta({ kind: 'battle', info: { w: '<b>x</b>', l: 'player', wh: 99, lh: -1 } }, 'X', ORIGIN);
  assert.doesNotMatch(m.title, /</);
  assert.doesNotMatch(m.desc, /knocked/);   // no loser name and bad counts: no score line
  const f = cardMeta(null, 'X', ORIGIN);
  assert.equal(f.img, 'victory');
  assert.equal(f.imgUrl, undefined);
});

test('the card page gets preview tags pointing at the card picture', async () => {
  let asked = null;
  globalThis.fetch = async (u, init) => { asked = { u: String(u), body: JSON.parse(init.body), h: init.headers }; return { ok: true, status: 200, json: async () => ({ kind: 'battle', info: { w: 'ALEX', l: 'BEA', wh: 14, lh: 3 } }) }; };
  try {
    const res = await handler(new Request(`${ORIGIN}/r/abcdefghjk`), ctx);
    const html = await res.text();
    assert.match(asked.u, /\/rest\/v1\/rpc\/tree_result_card_meta$/);
    assert.deepEqual(asked.body, { p_card: 'ABCDEFGHJK' });
    assert.equal(asked.h['content-profile'], 'public');
    assert.match(html, /<meta property="og:title" content="ALEX crushed BEA at Tree Battle!">/);
    assert.match(html, new RegExp(`<meta property="og:image" content="${ORIGIN}/r/ABCDEFGHJK\\.jpg">`));
    assert.match(html, /og:image:type" content="image\/jpeg"/);
    assert.match(html, /<body>game<\/body>/);
    assert.match(res.headers.get('netlify-cdn-cache-control'), /max-age=86400/);
  } finally { restore(); }
});

test('a missing card still gets an honest page that is not cached', async () => {
  globalThis.fetch = async () => ({ ok: true, status: 200, json: async () => null });
  try {
    const res = await handler(new Request(`${ORIGIN}/r/ABCDEFGHJK`), ctx);
    const html = await res.text();
    assert.match(html, /og\/victory\.png/);
    assert.equal(res.headers.get('netlify-cdn-cache-control'), 'no-store');
  } finally { restore(); }
});

test('the picture comes back as a JPEG cached for a year', async () => {
  const bytes = Uint8Array.from([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3]);
  globalThis.fetch = async (u, init) => {
    assert.match(String(u), /tree_result_card_image$/);
    return { ok: true, status: 200, json: async () => Buffer.from(bytes).toString('base64') };
  };
  try {
    const res = await handler(new Request(`${ORIGIN}/r/ABCDEFGHJK.jpg`), ctx);
    assert.equal(res.status, 200);
    assert.equal(res.headers.get('content-type'), 'image/jpeg');
    assert.match(res.headers.get('cache-control'), /immutable/);
    assert.deepEqual(new Uint8Array(await res.arrayBuffer()), bytes);
  } finally { restore(); }
});

test('a missing or unreachable picture sends the stock one, uncached', async () => {
  globalThis.fetch = async () => { throw new Error('offline'); };
  try {
    const res = await quiet(() => handler(new Request(`${ORIGIN}/r/ABCDEFGHJK.jpg`), ctx));
    assert.equal(res.status, 302);
    assert.equal(res.headers.get('location'), `${ORIGIN}/og/victory.png`);
    assert.equal(res.headers.get('cache-control'), 'no-store');
  } finally { restore(); }
});

test('other /r/ addresses are left to the game untouched', async () => {
  let called = false;
  globalThis.fetch = async () => { called = true; return { ok: true, json: async () => null }; };
  try {
    const res = await handler(new Request(`${ORIGIN}/r/short`), ctx);
    assert.equal(await res.text(), page);
    assert.equal(called, false);
  } finally { restore(); }
});
