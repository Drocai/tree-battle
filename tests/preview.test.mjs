// Tests for the link-preview edge function (netlify/edge-functions/preview.js).
// Run with: node --test tests/
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cleanName, buildMeta, metaTags } from '../netlify/edge-functions/preview.js';

const realFetch = globalThis.fetch;
const stubPeek = (body, ok = true) => {
  globalThis.fetch = async () => ({ ok, status: ok ? 200 : 500, json: async () => body, text: async () => JSON.stringify(body) });
};
const restore = () => { globalThis.fetch = realFetch; };
const u = (path) => new URL(`https://tree-battle.netlify.app${path}`);

test('cleanName keeps it short, upper case and safe', () => {
  assert.equal(cleanName('dad'), 'DAD');
  assert.equal(cleanName('<script>alert(1)</script>'), 'SCRIPTALERT1SCRI');
  assert.equal(cleanName('   '), 'A friend');
  assert.equal(cleanName('', ''), '');
  assert.ok(cleanName('a'.repeat(40)).length <= 16);
  // PLAYER means no name was set, so previews fall back instead of naming PLAYER.
  assert.equal(cleanName('player'), 'A friend');
  assert.equal(cleanName('PLAYER', ''), '');
});

test('invite link uses the sender name and invite style', async () => {
  stubPeek({ from: 'Grandpa', style: 'gift', open: true });
  try {
    const m = await buildMeta(u('/i/ABCD-EFGH'));
    assert.equal(m.title, 'GRANDPA sent you a gift');
    assert.equal(m.img, 'gift');
    assert.match(m.desc, /Tree Battle challenge/);
  } finally { restore(); }
});

test('invite link says up front that it is a Tree Battle challenge for every style', async () => {
  for (const style of ['card', 'gift', 'tree', 'snow']) {
    stubPeek({ from: 'Mom', style, open: true });
    try {
      const m = await buildMeta(u('/i/ABCDEFGH'));
      assert.match(m.desc, /Tree Battle challenge/, style);
    } finally { restore(); }
  }
});

test('a started challenge does not pretend to still be open', async () => {
  stubPeek({ from: 'Mom', style: 'card', open: false });
  try {
    const m = await buildMeta(u('/i/ABCD-EFGH'));
    assert.match(m.title, /challenge$/);
    assert.match(m.desc, /already started/);
  } finally { restore(); }
});

test('invite link still gets an honest preview when the server is down', async () => {
  stubPeek(null, false);
  const warn = console.warn; console.warn = () => {};
  try {
    const m = await buildMeta(u('/i/ABCD-EFGH'));
    assert.equal(m.img, 'card');
    assert.match(m.title, /Tree Battle/);
  } finally { restore(); console.warn = warn; }
});

test('result and tree links clean the names in the query', async () => {
  const v = await buildMeta(u('/v?w=kenna%3Cb%3E&l=dad'));
  assert.equal(v.title, 'KENNAB crushed DAD at Tree Battle!');
  const t = await buildMeta(u('/t?by=dad&vs=mom&r=w'));
  assert.equal(t.title, "DAD's tree beat MOM at Tree Battle!");
  assert.equal(await buildMeta(u('/somewhere-else')), null);
});

test('meta tags escape quotes and point at the matching preview image', () => {
  const html = metaTags({ title: 'A "quoted" <title>', desc: 'd', img: 'tree' }, u('/i/ABCD-EFGH'));
  assert.ok(!html.includes('"quoted"'));
  assert.ok(html.includes('&lt;title&gt;'));
  assert.ok(html.includes('https://tree-battle.netlify.app/og/tree.png'));
});

test('the /c dare link has its own honest preview', async () => {
  for (const path of ['/c', '/c/']) {
    const m = await buildMeta(u(path));
    assert.equal(m.title, 'Tree Battle: decorate your tree, dare someone to knock it down');
    assert.equal(m.desc, 'A free Christmas game for two. Plays in your browser, nothing to download.');
    assert.equal(m.img, 'dare');
    assert.equal(m.ext, 'jpg');
    assert.match(metaTags(m, u(path)), /\/og\/dare\.jpg/);
  }
  assert.equal(await buildMeta(u('/cards')), null);
});

test('invite lookup names the public schema, or the database looks in the wrong one', async () => {
  let seen = null;
  globalThis.fetch = async (url, init) => { seen = init.headers; return { ok: true, status: 200, json: async () => ({ from: 'Gran', style: 'card', open: true }), text: async () => '' }; };
  try {
    await buildMeta(u('/i/ABCD-EFGH'));
    assert.equal(seen['content-profile'], 'public');
    assert.equal(seen['accept-profile'], 'public');
  } finally { restore(); }
});
