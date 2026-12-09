// Notes (Dec 5): the sender (supabase/functions/tree-notes-push/push.js), the words and badge on the
// phone (public/sw.js), the once-a-minute clock (netlify/functions/notes-tick.mjs) and the game's
// rules for asking. The database side is tested in tests/sql/notes.test.sql.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import crypto from 'node:crypto';
import vm from 'node:vm';
import { encrypt, vapidAuth, pushHostOk, topicFor, run, b64u, makeVapidKeys, loadVapidKeys, sendTest, pushServiceName } from '../supabase/functions/tree-notes-push/push.js';
import { tick } from '../netlify/functions/notes-tick.mjs';

const game = readFileSync(new URL('../public/index.html', import.meta.url), 'utf8');
const swSrc = readFileSync(new URL('../public/sw.js', import.meta.url), 'utf8');

// The phone's side of RFC 8291, written from the spec with Node's own crypto, to read what the sender wrote.
function decrypt(body, uaEcdh, authSecret) {
  const salt = body.subarray(0, 16), idlen = body[20], asPublic = body.subarray(21, 21 + idlen), ct = body.subarray(21 + idlen);
  const hk = (s, ikm, info, len) => Buffer.from(crypto.hkdfSync('sha256', ikm, s, info, len));
  const ecdh = uaEcdh.computeSecret(asPublic);
  const ikm = hk(authSecret, ecdh, Buffer.concat([Buffer.from('WebPush: info\0'), uaEcdh.getPublicKey(), asPublic]), 32);
  const cek = hk(salt, ikm, Buffer.from('Content-Encoding: aes128gcm\0'), 16);
  const nonce = hk(salt, ikm, Buffer.from('Content-Encoding: nonce\0'), 12);
  const d = crypto.createDecipheriv('aes-128-gcm', cek, nonce);
  d.setAuthTag(ct.subarray(ct.length - 16));
  const out = Buffer.concat([d.update(ct.subarray(0, ct.length - 16)), d.final()]);
  assert.equal(out[out.length - 1], 2, 'last record ends with the 0x02 delimiter');
  assert.equal(body.readUInt32BE(16), 4096, 'record size 4096');
  return out.subarray(0, out.length - 1).toString();
}
function phone() {
  const ua = crypto.createECDH('prime256v1'); ua.generateKeys();
  const auth = crypto.randomBytes(16);
  return { ua, auth, sub: { p256dh: b64u(ua.getPublicKey()), auth: b64u(auth) } };
}
function vapidPair() { const v = crypto.createECDH('prime256v1'); v.generateKeys(); return { publicKey: b64u(v.getPublicKey()), privateKey: b64u(v.getPrivateKey()), raw: v }; }

test('a note is encrypted so only that phone can read it, fresh each time', async () => {
  const p = phone();
  const msg = JSON.stringify({ k: 'turn', w: 'BEA', n: 1, t: 'm0123456789ab' });
  const a = await encrypt(p.sub, msg), b = await encrypt(p.sub, msg);
  assert.equal(decrypt(Buffer.from(a), p.ua, p.auth), msg);
  assert.notDeepEqual(a, b, 'a new salt and key every time');
  const other = phone();
  assert.throws(() => decrypt(Buffer.from(a), other.ua, other.auth), 'another phone cannot read it');
  await assert.rejects(encrypt({ p256dh: 'AAAA', auth: b64u(crypto.randomBytes(16)) }, msg), /bad p256dh/);
});

test('the VAPID sign-in is a valid ES256 token for the push service', async () => {
  const v = vapidPair();
  const h = await vapidAuth({ endpoint: 'https://web.push.apple.com/QAbc', subject: 'https://tree-battle.netlify.app', publicKey: v.publicKey, privateKey: v.privateKey, now: 1_800_000_000_000 });
  const [, t, k] = /^vapid t=([^,]+), k=(.+)$/.exec(h);
  assert.equal(k, v.publicKey);
  const [hd, bd, sg] = t.split('.');
  const claims = JSON.parse(Buffer.from(bd, 'base64url'));
  assert.equal(claims.aud, 'https://web.push.apple.com');
  assert.equal(claims.sub, 'https://tree-battle.netlify.app');
  assert.equal(claims.exp, 1_800_000_000 + 12 * 3600);
  const pub = crypto.createPublicKey({ key: { kty: 'EC', crv: 'P-256', x: b64u(v.raw.getPublicKey().subarray(1, 33)), y: b64u(v.raw.getPublicKey().subarray(33)) }, format: 'jwk' });
  assert.ok(crypto.verify('sha256', Buffer.from(hd + '.' + bd), { key: pub, dsaEncoding: 'ieee-p1363' }, Buffer.from(sg, 'base64url')));
});

test('only real push services are ever posted to', () => {
  for (const u of ['https://fcm.googleapis.com/fcm/send/x', 'https://web.push.apple.com/x', 'https://updates.push.services.mozilla.com/wpush/v2/x', 'https://wns2-by3p.notify.windows.com/w/?token=x'])
    assert.ok(pushHostOk(u), u);
  for (const u of ['http://fcm.googleapis.com/x', 'https://fcm.googleapis.com.evil.com/x', 'https://evil.com/fcm.googleapis.com', 'https://fcm.googleapis.com:444/x', 'https://localhost/x', 'nonsense'])
    assert.ok(!pushHostOk(u), u);
  assert.equal(topicFor('m0123456789ab'), 'm0123456789ab');
  assert.equal(topicFor('a/b c!' + 'x'.repeat(40)).length, 32);
});

test('one run sends what is due, and forgets phones the push service says are gone', async () => {
  const v = vapidPair(), p1 = phone(), p2 = phone();
  const due = [
    { id: 's1', endpoint: 'https://fcm.googleapis.com/fcm/send/one', ...p1.sub, payload: { k: 'turn', w: 'BEA', n: 1, t: 'm0123456789ab' } },
    { id: 's2', endpoint: 'https://web.push.apple.com/two', ...p2.sub, payload: { k: 'advent', d: 6, n: 0, t: 'advent' } },
    { id: 's3', endpoint: 'https://fcm.googleapis.com/fcm/send/three', ...p2.sub, payload: { k: 'nudge', w: 'CAL', n: 2, t: 'm1' } },
    { id: 's4', endpoint: 'https://evil.example.com/four', ...p2.sub, payload: { k: 'dare', w: 'X', n: 0, t: 'm2' } },
  ];
  const calls = [], posts = [];
  const rpc = async (fn, args) => { calls.push([fn, args]); return fn === 'tree_note_claim' ? due : { removed: 1 }; };
  const fetchImpl = async (url, o) => { posts.push({ url, o }); return { status: url.endsWith('three') ? 410 : 201 }; };
  const r = await run({ rpc, cfg: { ...v, subject: 'https://tree-battle.netlify.app', ttl: 21600 }, fetchImpl });
  assert.deepEqual(r, { due: 4, sent: 2, gone: 2, failed: 0, retry: 0 });
  assert.equal(posts.length, 3, 'nothing is ever posted to a strange address');
  assert.ok(!posts.some(p => p.url.includes('evil')));
  const first = posts.find(p => p.url.endsWith('one'));
  assert.equal(first.o.headers['Content-Encoding'], 'aes128gcm');
  assert.equal(first.o.headers.TTL, '21600');
  assert.equal(first.o.headers.Topic, 'm0123456789ab', 'the push service keeps only the newest note per match');
  assert.match(first.o.headers.Authorization, /^vapid t=/);
  assert.deepEqual(JSON.parse(decrypt(Buffer.from(first.o.body), p1.ua, p1.auth)), due[0].payload);
  assert.deepEqual(calls.find(c => c[0] === 'tree_note_gone')[1], { p_ids: ['s3', 's4'] });
});

test('the clock pings the sender once with the public key, and survives it being down', async () => {
  let seen = null;
  const ok = await tick(async (url, o) => { seen = { url, o }; return { ok: true, status: 200, json: async () => ({ sent: 3 }) }; });
  assert.equal(seen.url, 'https://waapstehyslrjuqnthyj.supabase.co/functions/v1/tree-notes-push');
  assert.equal(seen.o.method, 'POST');
  assert.match(seen.o.headers.apikey, /^sb_publishable_/, 'only the public key, never a secret');
  assert.equal(ok.sent, 3);
  assert.equal((await tick(async () => { throw new Error('down'); })).status, 0);
  const tickSrc = readFileSync(new URL('../netlify/functions/notes-tick.mjs', import.meta.url), 'utf8');
  assert.match(tickSrc, /schedule: '\* \* \* \* \*'/);
  assert.doesNotMatch(tickSrc, /service_role|SERVICE_ROLE|VAPID_PRIVATE/);
});

// The phone: words, badge and taps, from the real sw.js.
function bootSw() {
  const h = {}, shown = [], badges = [], posted = [];
  const client = { url: 'https://tree-battle.netlify.app/', focus: async () => true, postMessage: m => posted.push(m) };
  const self = {
    location: new URL('https://tree-battle.netlify.app/sw.js'), addEventListener: (t, f) => { h[t] = f; },
    skipWaiting: async () => {}, clients: { claim: async () => {}, matchAll: async () => [client], openWindow: async u => posted.push({ opened: u }) },
    registration: { showNotification: async (title, o) => { shown.push({ title, ...o }); } },
    navigator: { setAppBadge: async n => badges.push(n), clearAppBadge: async () => badges.push(0) },
  };
  vm.runInContext(swSrc, vm.createContext({ self, caches: { open: async () => ({}), keys: async () => [] }, fetch: async () => { throw new Error('x'); }, Request, Response, URL, console, Promise, Set, Map, Math, String }));
  const push = async payload => { let p; h.push({ data: payload == null ? null : { json: () => JSON.parse(payload) }, waitUntil: x => { p = x; } }); await p; };
  return { h, shown, badges, posted, push };
}

test('each kind of note reads right, sets the icon number, and one note per match', async () => {
  const w = bootSw();
  const cases = [
    [{ k: 'turn', w: 'BEA', n: 2, t: 'mabc' }, 'Your turn vs BEA!', /BEA made a move/, 2],
    [{ k: 'over', w: 'BEA', won: true, n: 0, t: 'mabc' }, 'You won!', /BEA is out of decorations/, 0],
    [{ k: 'over', w: 'BEA', won: false, n: 0, t: 'mabc' }, 'BEA won this one', /rematch/, 0],
    [{ k: 'dare', w: 'CAL', n: 1, t: 'mdef' }, 'CAL is in!', /battle is on/, 1],
    [{ k: 'rematch', w: 'CAL', n: 0, t: 'mdef' }, 'CAL wants a rematch', /again/, 0],
    [{ k: 'challenge', w: 'GIGI', n: 1, t: 'mjkl' }, 'GIGI wants to battle you!', /take them on/, 1],
    [{ k: 'nudge', w: 'DEE', n: 1, t: 'mghi' }, 'DEE nudged you', /your move/, 1],
    [{ k: 'advent', d: 6, n: 0, t: 'advent' }, 'Door 6 is ready', /Advent door/, 1],
    [{ k: 'many', c: 3, n: 3, t: 'many' }, '3 battles are waiting', /Your move/, 3],
  ];
  for (const [p, title, body, badge] of cases) {
    await w.push(JSON.stringify(p));
    const s = w.shown.at(-1);
    assert.equal(s.title, title); assert.match(s.body, body);
    assert.equal(s.tag, 'tb-' + p.t, 'one note per match or kind');
    assert.equal(w.badges.at(-1), badge, `${title}: icon shows ${badge}`);
  }
  for (const s of w.shown) assert.doesNotMatch(s.title + s.body, /glitch|echo|void/i);
  await w.push(null);
  assert.equal(w.shown.at(-1).tag, 'frasty-raid', 'an empty push is still a Frasty raid note');
  await w.push(JSON.stringify({ k: 'turn', w: 'X'.repeat(80), n: 1, t: 'm1' }));
  assert.equal(w.shown.at(-1).title, 'Your turn vs ' + 'X'.repeat(16) + '!', 'long names are cut');
});

test('tapping a note opens My Battles or the calendar in the open game', async () => {
  const w = bootSw();
  let p; w.h.notificationclick({ notification: { close() {}, data: { url: '/?from=note&go=battles' } }, waitUntil: x => { p = x; } }); await p;
  assert.equal(JSON.stringify(w.posted.at(-1)), JSON.stringify({ tb: 'open', go: 'battles' }));
  w.h.notificationclick({ notification: { close() {}, data: { url: '/?from=note&go=advent' } }, waitUntil: x => { p = x; } }); await p;
  assert.equal(JSON.stringify(w.posted.at(-1)), JSON.stringify({ tb: 'open', go: 'advent' }));
});

test('the game asks only after a moment that earns it, and keeps the badge in step', () => {
  const block = game.slice(game.indexOf('Notes = (() => {'), game.indexOf("return { enable, disable, setKind, moment, onLobby, mountSettings, seen, badge, ask, recheck, sendTest, testLine, _st: st, pushOk,"));
  assert.ok(block.length > 1000);
  // Asked only from moments: a dare sent, a dare joined, a door opened. Never on load.
  assert.match(game, /if \(first && Notes\) Notes\.moment\('dare', true\)/);
  assert.match(game, /if \(Notes\) Notes\.moment\('join', false\)/);
  assert.match(game, /if \(window\.Notes\) Notes\.moment\('advent', false\)/);
  // Dec 9: three asks at most, two days apart; players asked before then get a fresh start once.
  assert.match(block, /const ASK_MAX = 3, ASK_GAP = 2 \* 86400000;/, 'at most three times, days apart');
  assert.match(block, /s0\.askN >= ASK_MAX \|\| \(s0\.askAt && Date\.now\(\) - s0\.askAt < ASK_GAP\)/);
  assert.match(block, /if \(!s0\.askR\) put\(\{ askR: 1, askN: Math\.min\(s0\.askN \| 0, 1\), askAt: 0 \}\)/);
  assert.match(block, /Notification\.permission === 'default'/, 'never re-asks after the browser said no');
  assert.doesNotMatch(block.slice(block.indexOf('setTimeout(() => { seen(true)')), /ask\(/, 'nothing asks on load');
  // iPhone in Safari: the ask offers the home-screen app instead.
  assert.match(block, /On iPhone, alerts need Tree Battle on your home screen\. It takes three taps/);
  // Badge: set on open and while open; cleared when nothing waits.
  assert.match(block, /navigator\.setAppBadge\(total\)/);
  assert.match(block, /navigator\.clearAppBadge\(\)/);
  assert.match(block, /rpc\('tree_note_seen', on \? \{ \.\.\.w, p_endpoint: st\(\)\.ep \|\| null, \.\.\.clockArgs\(\) \} : w\)/, 'opening the game keeps the phone\'s clock current, and marks seen on every device');
  assert.doesNotMatch(block.slice(block.indexOf('async function seen('), block.indexOf('async function recheck')), /if \(!st\(\)\.on/, 'seen is not limited to devices with notes on');
  assert.match(block, /kindChain = run\.catch/, 'switch saves run one at a time');
  // Each kind has a switch.
  for (const k of ['turn', 'dare', 'nudge', 'advent']) assert.match(block, new RegExp(`\\['${k}', '`));
  // A ready Advent door counts on the icon (through the locker's own API), and notes follow a player switch.
  assert.match(block, /Locker\.advent\.ready\(\)/);
  assert.match(game, /if \(Notes\) \{ Notes\.recheck\(\); Notes\.seen\(true\); \}/);
  // The Frasty raid notes stay off until the raids feature is live.
  assert.match(game, /C\.VAPID_PUBLIC_KEY && C\.RAID_PUSH && me\(\) && online\(\)/);
});

test('a rude name never reaches a lock screen, and a short outage puts notes back for the next run', async () => {
  const v = vapidPair(), p1 = phone();
  const due = [
    { id: 'a', endpoint: 'https://fcm.googleapis.com/fcm/send/a', ...p1.sub, payload: { k: 'turn', w: 'SH1T', n: 1, t: 'm1' }, back: { profile: 'P', prev: null, advent: false, items: [{ k: 'turn', w: 'SH1T', m: 'm:X' }] } },
    { id: 'b', endpoint: 'https://fcm.googleapis.com/fcm/send/b', ...p1.sub, payload: { k: 'nudge', w: 'BEA', n: 1, t: 'm2' }, back: { profile: 'Q', prev: null, advent: false, items: [] } },
    { id: 'c', endpoint: 'https://fcm.googleapis.com/fcm/send/c', ...p1.sub, payload: { k: 'dare', w: 'CAL', n: 0, t: 'm3' }, back: { profile: 'R', prev: null, advent: false, items: [] } },
  ];
  const calls = [], bodies = {};
  const rpc = async (fn, args) => { calls.push([fn, args]); return fn === 'tree_note_claim' ? due : {}; };
  const fetchImpl = async (url, o) => { bodies[url.slice(-1)] = o.body; if (url.endsWith('/b')) return { status: 503 }; if (url.endsWith('/c')) throw new Error('reset'); return { status: 201 }; };
  const r = await run({ rpc, cfg: { ...v, subject: 'https://tree-battle.netlify.app' }, fetchImpl });
  assert.equal(JSON.parse(decrypt(Buffer.from(bodies.a), p1.ua, p1.auth)).w, 'A FRIEND', 'the kind-words filter replaced the name');
  assert.equal(r.retry, 2);
  const back = calls.find(c => c[0] === 'tree_note_back')[1].p_rows;
  assert.deepEqual(back.map(x => x.id), ['b', 'c'], 'the 503 and the dropped connection go back; the delivered one does not');
  assert.equal(readFileSync(new URL('../supabase/functions/tree-notes-push/kind-words.js', import.meta.url), 'utf8'),
    readFileSync(new URL('../netlify/edge-functions/lib/kind-words.js', import.meta.url), 'utf8'), 'the sender has an up-to-date copy of the filter');
});

test('the VAPID pair is made once and kept: new keys sign valid tokens, a second run reuses the stored pair', async () => {
  const made = await makeVapidKeys();
  assert.match(made.publicKey, /^[A-Za-z0-9_-]{87}$/); assert.match(made.privateKey, /^[A-Za-z0-9_-]{43}$/);
  const h = await vapidAuth({ endpoint: 'https://fcm.googleapis.com/x', subject: 'https://tree-battle.netlify.app', ...made });
  const [hd, bd, sg] = /t=([^,]+)/.exec(h)[1].split('.');
  const raw = Buffer.from(made.publicKey, 'base64url');
  const pub = crypto.createPublicKey({ key: { kty: 'EC', crv: 'P-256', x: b64u(raw.subarray(1, 33)), y: b64u(raw.subarray(33)) }, format: 'jwk' });
  assert.ok(crypto.verify('sha256', Buffer.from(hd + '.' + bd), { key: pub, dsaEncoding: 'ieee-p1363' }, Buffer.from(sg, 'base64url')));
  let stored = null; const calls = [];
  const rpc = async (fn, args) => { calls.push(fn); if (fn === 'tree_note_vapid') return stored; if (fn === 'tree_note_vapid_init') { stored = stored || { pub: args.p_pub, priv: args.p_priv }; return stored; } };
  const a = await loadVapidKeys({ rpc }), b = await loadVapidKeys({ rpc });
  assert.deepEqual(a, b, 'the same pair both times');
  assert.deepEqual(calls, ['tree_note_vapid', 'tree_note_vapid_init', 'tree_note_vapid'], 'made only once');
  assert.deepEqual(await loadVapidKeys({ rpc, env: { publicKey: 'P', privateKey: 'Q' } }), { publicKey: 'P', privateKey: 'Q' }, 'edge secrets win if set');
});

test('notes stay honest: OFF is retried until the server forgets the phone, failed switches are not kept, expired subscriptions renew', () => {
  const block = game.slice(game.indexOf('async function offNow('), game.indexOf('/* ---------- the ask'));
  assert.match(block, /put\(\{ offPending: ok \? null :/, 'a failed switch-off is remembered');
  assert.match(block, /if \(!s0\.on && s0\.offPending\) \{ if \(ONLINE\) await offNow/, 'and tried again on the next check');
  assert.match(game, /window\.addEventListener\('online', \(\) => \{ recheck\(\); \}\)/, 'including when the connection comes back');
  assert.match(block, /if \(!st\(\)\.on\) \{ put\(\{ kinds \}\); return true; \}/);
  assert.doesNotMatch(block.slice(block.indexOf('async function setKind'), block.indexOf('// The number on the app icon')), /^\s*put\(\{ kinds \}\);\s*$/m, 'a switch is not kept before the server has it');
  assert.match(block, /const sub = await subscription\(true\); if \(sub\.endpoint !== s0\.ep/, 'an expired subscription is renewed, not switched off');
  const idx = readFileSync(new URL('../supabase/functions/tree-notes-push/index.ts', import.meta.url), 'utf8');
  assert.match(idx, /'Content-Profile': 'public', 'Accept-Profile': 'public'/, 'the sender names the public schema');
});

test("a push service's refusal is logged with its reason, and a 400 is tried once more as the bare request WECU News sends", async () => {
  const v = vapidPair(), p1 = phone();
  const due = [{ id: 'a1', endpoint: 'https://web.push.apple.com/abc', ...p1.sub, payload: { k: 'turn', w: 'GIGI', n: 1, t: 'm0123456789ab' } }];
  const rpc = async fn => (fn === 'tree_note_claim' ? due : {});
  const cfg = { ...v, subject: 'https://tree-battle.netlify.app', ttl: 21600 };
  const warn = console.warn, logged = []; console.warn = (...a) => logged.push(a.join(' '));
  try {
    // Apple refuses the topic: the second try leaves it out and goes through.
    let posts = [];
    let r = await run({ rpc, cfg, fetchImpl: async (url, o) => { posts.push(o); return 'Topic' in o.headers ? { status: 400, text: async () => '{"reason":"BadWebPushTopic"}' } : { status: 201, text: async () => '' }; } });
    assert.deepEqual(r, { due: 1, sent: 1, gone: 0, failed: 0, retry: 0 });
    assert.equal(posts.length, 2);
    assert.deepEqual(Object.keys(posts[1].headers).sort(), ['Authorization', 'Content-Encoding', 'TTL'], 'the retry carries only what pywebpush sends');
    assert.ok('Urgency' in posts[0].headers && 'Topic' in posts[0].headers, 'the first try keeps the full headers');
    assert.deepEqual(JSON.parse(decrypt(Buffer.from(posts[1].body), p1.ua, p1.auth)), due[0].payload, 'the retry is a fresh, readable message');
    assert.ok(logged.some(l => /refused by web\.push\.apple\.com 400 \{"reason":"BadWebPushTopic"\}/.test(l)), 'the reason is in the log');
    assert.ok(!logged.some(l => l.includes('/abc')), 'the phone address never goes in the log');
    // Refused both times: counted as failed, tried exactly twice, reason logged.
    posts = []; logged.length = 0;
    r = await run({ rpc, cfg, fetchImpl: async (url, o) => { posts.push(o); return { status: 400, text: async () => '{"reason":"VapidPkHashMismatch"}' }; } });
    assert.deepEqual(r, { due: 1, sent: 0, gone: 0, failed: 1, retry: 0 });
    assert.equal(posts.length, 2);
    assert.ok(logged.some(l => l.includes('VapidPkHashMismatch')));
    // Any other refusal is not repeated.
    posts = [];
    r = await run({ rpc, cfg, fetchImpl: async (url, o) => { posts.push(o); return { status: 403, text: async () => '{"reason":"BadJwtToken"}' }; } });
    assert.equal(posts.length, 1); assert.equal(r.failed, 1);
  } finally { console.warn = warn; }
});

test('"Send me a test" pushes to the player\'s own phones now and says what each push service answered', async () => {
  const v = vapidPair(), p1 = phone(), p2 = phone();
  const subs = [{ id: 's1', endpoint: 'https://web.push.apple.com/me', ...p1.sub }, { id: 's2', endpoint: 'https://fcm.googleapis.com/fcm/send/me', ...p2.sub }];
  const calls = [];
  const rpc = async (fn, a) => { calls.push([fn, a]); return fn === 'tree_note_test_subs' ? subs : {}; };
  const cfg = { ...v, subject: 'https://tree-battle.netlify.app', ttl: 21600 };
  const posts = [];
  const log = console.log, warn = console.warn; console.log = () => {}; console.warn = () => {};
  try {
    const out = await sendTest({ rpc, cfg, id: 'pid', token: 'ptok', fetchImpl: async (url, o) => { posts.push([url, o]);
      return url.includes('apple') ? { status: 400, text: async () => '{"reason":"BadJwtToken"}' } : { status: 201, text: async () => '' }; } });
    assert.deepEqual(calls[0], ['tree_note_test_subs', { p_id: 'pid', p_token: 'ptok' }], 'the server checks the player first');
    assert.equal(out.phones.length, 2);
    assert.deepEqual(out.phones[0], { service: 'Apple', ok: false, status: 400, why: '{"reason":"BadJwtToken"}' }, 'Apple\'s reason comes back to the game');
    assert.deepEqual(out.phones[1], { service: 'Google', ok: true, status: 201, why: '' });
    const fcm = posts.find(([u]) => u.includes('fcm'));
    assert.deepEqual(JSON.parse(decrypt(Buffer.from(fcm[1].body), p2.ua, p2.auth)), { k: 'test', t: 'test' }, 'a test note, readable only by that phone, with no badge number');
    assert.equal(posts.filter(([u]) => u.includes('apple')).length, 2, 'an Apple 400 is tried once more, the bare way');
  } finally { console.log = log; console.warn = warn; }
  assert.equal(pushServiceName('https://web.push.apple.com/x'), 'Apple');
  assert.equal(pushServiceName('https://updates.push.services.mozilla.com/x'), 'Firefox');
});

test('a test note has its own words on the phone, and the bell has the test button', () => {
  assert.match(swSrc, /case 'test': return \{ title: 'Tree Battle notifications work!'/);
  assert.match(swSrc, /d\.k === 'test' \? null : setBadge\(badge\)/, 'a test never changes the app badge');
  assert.match(game, /Couldn't reach \$\{p\.service\} just now/);
  assert.match(game, /if \(s0\.on\) box\.append\(testRow\(\)\);/);
  assert.match(game, /body: JSON\.stringify\(\{ test: \{ id: w\.p_id, token: w\.p_token \} \}\)/);
  const idx = readFileSync(new URL('../supabase/functions/tree-notes-push/index.ts', import.meta.url), 'utf8');
  assert.match(idx, /if \(req\.method === 'OPTIONS'\) return new Response\(null, \{ status: 204, headers: CORS \}\);/);
  assert.match(idx, /if \(body && body\.test\) \{/);
});
