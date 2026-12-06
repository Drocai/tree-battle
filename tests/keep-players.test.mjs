// Keeping players (Dec 5): friend match seats saved with the player, the permanent player key,
// and the hand-off from the itch.io copy to the full site. Runs the real Profile module from
// public/index.html against a small fake of the server. Run with: node --test tests/
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';

const game = readFileSync(new URL('../public/index.html', import.meta.url), 'utf8');
const pick = (startMark, endMark) => {
  const s = game.indexOf(startMark);
  assert.ok(s > 0, `${startMark} is in the game file`);
  return game.slice(s, game.indexOf(endMark, s) + endMark.length);
};
const profileSrc = pick('var Profile = (() => {', '\n})();\n');
const tick = (ms = 0) => new Promise(r => setTimeout(r, ms));

// A small stand-in for the database functions the game calls.
function fakeServer() {
  const S = { profiles: new Map(), devices: new Map(), seats: [], keys: new Map(), hands: new Map(), matches: new Map(), calls: [] };
  const out = (p, token) => ({ id: p.id, token, name: p.name, rev: p.rev, data: p.data, backed_up: false, world: null });
  const auth = (id, token) => { const p = S.profiles.get(id); if (!p || S.devices.get(token) !== id) throw new Error('Player not found'); return p; };
  const device = id => { const t = randomUUID(); S.devices.set(t, id); return t; };
  S.player = (name, prefs = {}) => { const p = { id: randomUUID(), name, rev: 1, data: { v: 1, prefs } }; S.profiles.set(p.id, p); return out(p, device(p.id)); };
  S.match = (code, extra = {}) => { const m = { code, a_token: randomUUID(), b_token: randomUUID(), over: false, b_name: null, turn: 'A', ...extra }; S.matches.set(code, m); return m; };
  const fns = {
    tree_profile_create: a => { const p = { id: randomUUID(), name: a.p_name || 'PLAYER', rev: 1, data: a.p_data || {} }; S.profiles.set(p.id, p); return out(p, device(p.id)); },
    tree_profile_load: a => out(auth(a.p_id, a.p_token), a.p_token),
    tree_profile_save: a => { const p = auth(a.p_id, a.p_token); p.rev++; p.data = a.p_data; return { ok: true, rev: p.rev, name: p.name, data: p.data }; },
    tree_profile_seat_put: a => {
      const p = auth(a.p_id, a.p_token), m = S.matches.get(a.p_code);
      if (!m) throw new Error('No match with that code');
      const seat = a.p_seat_token === m.a_token ? 'A' : a.p_seat_token === m.b_token ? 'B' : null;
      if (!seat) throw new Error('You are not in this match');
      S.seats = S.seats.filter(s => !(s.pid === p.id && s.code === m.code));
      S.seats.unshift({ pid: p.id, code: m.code, seat, token: a.p_seat_token, state: a.p_state || {} });
      return seat;
    },
    tree_profile_extras: a => {
      const p = auth(a.p_id, a.p_token);
      return { has_key: [...S.keys.values()].includes(p.id), seats: S.seats.filter(s => s.pid === p.id).map(s => { const m = S.matches.get(s.code); return { ...s, over: m.over, b_name: m.b_name, turn: m.turn }; }) };
    },
    tree_profile_key_make: a => { const p = auth(a.p_id, a.p_token); for (const [k, v] of S.keys) if (v === p.id) S.keys.delete(k); const k = 'ABCD' + 'EFGH' + String(S.keys.size + 2345).padStart(4, '2'); S.keys.set(k, p.id); return { key: k.slice(0, 4) + '-' + k.slice(4, 8) + '-' + k.slice(8) }; },
    tree_profile_key_redeem: a => { const id = S.keys.get(a.p_key); if (!id) throw new Error('That player key did not work. Check each letter and try again.'); return out(S.profiles.get(id), device(id)); },
    tree_profile_handoff: a => { const p = auth(a.p_id, a.p_token); const c = randomUUID().replace(/-/g, '').toUpperCase().slice(0, 24); S.hands.set(c, p.id); return { code: c }; },
    tree_profile_handoff_redeem: a => { const id = S.hands.get(a.p_code); if (!id) throw new Error('That link to your player has run out'); S.hands.delete(a.p_code); return out(S.profiles.get(id), device(id)); },
    tree_profile_link_world: () => null,
    tree_profile_seat_drop: a => { const p = auth(a.p_id, a.p_token), n = S.seats.length; S.seats = S.seats.filter(x => !(x.pid === p.id && x.code === a.p_code)); return S.seats.length < n; },
  };
  S.fetch = async (url, opts) => {
    if (S.down) throw new TypeError('fetch failed');   // the connection dropped
    const fn = url.split('/rpc/')[1], args = JSON.parse(opts.body);
    if (S.slowSeats && fn === 'tree_profile_seat_put') await new Promise(r => setTimeout(r, S.slowSeats));
    S.calls.push(fn);
    try { const body = fns[fn](args); return { ok: true, status: 200, text: async () => JSON.stringify(body) }; }
    catch (e) { return { ok: false, status: 400, text: async () => JSON.stringify({ message: e.message }) }; }
  };
  return S;
}
function memStore(init = {}) {
  const m = new Map(Object.entries(init).map(([k, v]) => [k, JSON.stringify(v)]));
  return { get: k => (m.has(k) ? JSON.parse(m.get(k)) : null), set(k, v) { m.set(k, JSON.stringify(v)); }, del(k) { m.delete(k); } };
}
const toasts = [];
function makeProfile() {
  // The module looks up a few game globals by name; give it a toast and nothing else.
  globalThis.toast = t => toasts.push(t);
  // Its retry and refresh timers must not keep the test run alive.
  const st = (f, ms) => { const t = setTimeout(f, ms); if (t.unref) t.unref(); return t; };
  return new Function('setTimeout', profileSrc + '\nreturn Profile;')(st);
}
const CFG = { SUPABASE_URL: 'https://example.test', SUPABASE_ANON_KEY: 'pk' };
async function start({ store, server, hand, framed = false, onSeat }) {
  const P = makeProfile();
  await P.init({ store, cfg: CFG, fetch: server.fetch, onlineKey: 'TB_ONLINE_V3', prefsKey: 'TB_PREFS_V2', adventKey: 'TB_ADVENT_V1',
    hookStore: true, onChange() {}, onSeat, framed, hand, document: null, window: null });
  return P;
}

test('the match on this device is saved with the player when the game opens', async () => {
  const server = fakeServer(), m = server.match('ABCD-1234', { b_name: 'BEA' });
  const store = memStore({ TB_ONLINE_V3: { code: 'ABCD-1234', seat: 'A', token: m.a_token, pieces: [{ type: 'top', r: 1, c: 2 }], sent: true } });
  await start({ store, server });
  assert.equal(server.seats.length, 1);
  assert.equal(server.seats[0].code, 'ABCD-1234');
  assert.deepEqual(server.seats[0].state, { sent: true, pieces: [{ type: 'top', r: 1, c: 2 }] });
});

test('a new match is saved with the player as soon as it is stored', async () => {
  const server = fakeServer(), store = memStore();
  await start({ store, server });
  const m = server.match('WXYZ-2345');
  store.set('TB_ONLINE_V3', { code: 'WXYZ-2345', seat: 'A', token: m.a_token, pieces: null, sent: false });
  await tick(900);
  assert.equal(server.seats.length, 1);
  const before = server.calls.length;
  store.set('TB_ONLINE_V3', { code: 'WXYZ-2345', seat: 'A', token: m.a_token, pieces: null, sent: false });
  await tick(900);
  assert.equal(server.calls.length, before, 'an unchanged match is not sent again');
});

test('a wiped browser gets its player and match back with the player key', async () => {
  const server = fakeServer();
  // Day 1: play, make a key, dare a friend.
  const store1 = memStore(), P1 = await start({ store: store1, server });
  const key = await P1.makeKey();
  assert.match(key, /^[A-Z0-9]{4}-[A-Z0-9]{4}-[A-Z0-9]{4}$/);
  assert.equal(P1.hasKey(), true);
  const m = server.match('KEEP-2222', { b_name: 'GRAYSEN' });
  store1.set('TB_ONLINE_V3', { code: 'KEEP-2222', seat: 'A', token: m.a_token, pieces: null, sent: true });
  await tick(900);
  // Day 2: Safari forgot everything. A new player is made, then the key brings the old one back.
  const store2 = memStore(), seen = [];
  const P2 = await start({ store: store2, server, onSeat: s => seen.push(s.code) });
  assert.equal(store2.get('TB_ONLINE_V3'), null, 'the throwaway player has no match');
  await P2.useCode(key.toLowerCase());
  assert.equal(P2.me().id, P1.me().id, 'same player is back');
  assert.equal(store2.get('TB_ONLINE_V3').code, 'KEEP-2222', 'the match came back');
  assert.equal(store2.get('TB_ONLINE_V3').token, m.a_token);
  assert.deepEqual(seen, ['KEEP-2222']);
  await assert.rejects(P2.useCode('ABCD-123'), /8-letter code or your 12-letter player key/);
});

test('the match to bring back is the newest one still going that a friend joined or that was sent', () => {
  const P = makeProfile();
  assert.equal(P.pickSeat([]), null);
  assert.equal(P.pickSeat([{ code: 'A', token: 't', over: true, b_name: 'X' }]), null, 'finished match stays put');
  assert.equal(P.pickSeat([{ code: 'B', token: 't', over: false, b_name: null, state: { sent: false } }]), null, 'a dare that never went out stays put');
  assert.equal(P.pickSeat([{ code: 'C', token: 't', over: false, b_name: null, state: { sent: true } }, { code: 'D', token: 't', b_name: 'X' }]).code, 'C');
});

test('an invite link finds the seat kept with the player on a new device', async () => {
  const server = fakeServer(), home = memStore(), P1 = await start({ store: home, server });
  const m = server.match('LINK-3333', { b_name: 'BEA' });
  // the seat was saved from the phone where they joined
  server.seats.unshift({ pid: P1.me().id, code: 'LINK-3333', seat: 'B', token: m.b_token, state: { sent: false } });
  const key = await P1.makeKey();
  const other = memStore({ TB_ONLINE_V3: { code: 'OTHR-5555', seat: 'A', token: server.match('OTHR-5555').a_token } });
  const P2 = await start({ store: other, server });
  await P2.useCode(key);
  const s = await P2.seatFor('link3333');
  assert.equal(s.code, 'LINK-3333');
  assert.equal(s.seat, 'B');
  assert.equal(s.token, m.b_token);
  assert.equal(await P2.seatFor('NONE-0000'), null);
});

test('the itch.io copy hands its player to a brand-new browser on the site', async () => {
  const server = fakeServer(), itch = memStore(), P1 = await start({ store: itch, server, framed: true });
  itch.set('TB_PREFS_V2', { ...(itch.get('TB_PREFS_V2') || {}), xp: 900, coins: 40, name: 'ALEX' });
  await P1.save();
  await tick(50);
  const code = P1.takeHand();
  assert.equal(code.length, 24, 'a code was ready before the tap');
  const site = memStore(), P2 = await start({ store: site, server, hand: code });
  assert.equal(P2.me().id, P1.me().id);
  assert.equal(site.get('TB_PREFS_V2').xp, 900);
  assert.equal(server.profiles.size, 1, 'no throwaway player was made on the site');
  const again = memStore(), P3 = await start({ store: again, server, hand: code });
  assert.notEqual(P3.me().id, P1.me().id, 'the code works once');
  assert.ok(toasts.some(t => /ran out/.test(t)));
});

test('when the site already has a player with more progress, it stays and nothing from itch.io is lost', async () => {
  const server = fakeServer();
  const site = memStore({ TB_PREFS_V2: { xp: 5000, coins: 10, owned: ['classic', 'candy'], name: 'ALEX' } });
  const Psite = await start({ store: site, server });
  const keepId = Psite.me().id;
  // Safari wiped itch.io: a new player there, with a little progress and a match.
  const itch = memStore({ TB_PREFS_V2: { xp: 300, coins: 99, owned: ['classic', 'frost'] } });
  const Pitch = await start({ store: itch, server, framed: true });
  const m = server.match('ITCH-4444', { b_name: 'SAM' });
  itch.set('TB_ONLINE_V3', { code: 'ITCH-4444', seat: 'A', token: m.a_token, pieces: null, sent: true });
  await tick(900);
  await tick(50);
  const code = await Pitch.handCode();
  const site2 = await start({ store: site, server, hand: code });
  assert.equal(site2.me().id, keepId, 'the player with more progress stays');
  const pr = site.get('TB_PREFS_V2');
  assert.equal(pr.xp, 5000);
  assert.deepEqual([...pr.owned].sort(), ['candy', 'classic', 'frost'], 'decorations from both are kept');
  assert.ok(server.seats.some(s => s.pid === keepId && s.code === 'ITCH-4444'), 'the itch.io match moved over');
  assert.equal(site.get('TB_ONLINE_V3').code, 'ITCH-4444', 'and it opens here');
});

test('the hand-off link carries the player and what they tapped, and is tidied away on arrival', () => {
  const src = ['const b64u', 'const unb64u', 'const packPieces', 'function unpackPieces', 'function handUrl', 'function takeHandLink']
    .map(m => pick(m, m.startsWith('const') ? ';\n' : '\n}\n')).join('\n');
  let addr = '', replaced = null;
  const location = { get hash() { return addr; }, origin: 'https://preview.test', pathname: '/', search: '' };
  const history = { replaceState: (a, b, u) => { replaced = u; addr = ''; } };
  const validPieces = p => Array.isArray(p) && p.length === 2;
  const api = new Function('location', 'history', 'validPieces', 'handSite', src + '\nreturn { packPieces, handUrl, takeHandLink };')(
    location, history, validPieces, () => 'https://tree-battle.netlify.app');
  const code = 'ABCDEFGHJKMNPQRSTUVWXYZ2';
  const tree = [{ type: 'top', r: 1, c: 2, vert: false, hue: 0 }, { type: 'lig', r: 3, c: 6, vert: true, hue: 2 }];
  const url = api.handUrl(code, 'dare', { t: api.packPieces(tree) });
  assert.match(url, /^https:\/\/tree-battle\.netlify\.app\/#hand=ABCDEFGHJKMNPQRSTUVWXYZ2&go=dare&t=/);
  addr = url.slice(url.indexOf('#'));
  const h = api.takeHandLink();
  assert.equal(h.code, code);
  assert.equal(h.go, 'dare');
  assert.deepEqual(h.t, tree);
  assert.equal(replaced, '/', 'the code leaves the address straight away');
  addr = '#hand=short&go=format-disk&c=abcd-1234';
  assert.deepEqual(api.takeHandLink(), { code: '', go: 'home', c: 'ABCD1234', t: null }, 'odd values fall back safely');
  addr = '#seat=ABCD-1234.A.x.1';
  assert.equal(api.takeHandLink(), null, 'other links are left alone');
});

// Review fixes (Dec 4): the hand-off never runs ahead of the player, a restored player doesn't
// inherit the old one's match, and a match that missed the server is sent again.
test('a hand-off tapped before the player has loaded waits for it, so no extra player is made', async () => {
  const server = fakeServer(), itch = memStore(), P1 = makeProfile();
  P1.init({ store: itch, cfg: CFG, fetch: server.fetch, onlineKey: 'TB_ONLINE_V3', prefsKey: 'TB_PREFS_V2', adventKey: 'TB_ADVENT_V1',
    hookStore: true, onChange() {}, framed: true, document: null, window: null });
  assert.equal(P1.settled(), false, 'still loading, so the tap opens a blank tab first');
  const code = await P1.handCode();
  assert.equal(code.length, 24);
  const P2 = await start({ store: memStore(), server, hand: code });
  assert.equal(P2.me().id, P1.me().id);
  assert.equal(server.profiles.size, 1);
});

test('progress earned just before the hand-off is saved before the site loads the player', async () => {
  const server = fakeServer(), itch = memStore(), P1 = await start({ store: itch, server, framed: true });
  await tick(50);
  assert.equal(P1.settled(), true);
  itch.set('TB_PREFS_V2', { ...(itch.get('TB_PREFS_V2') || {}), xp: 1234, coins: 77 });
  assert.equal(P1.settled(), false, 'a save is waiting, so the tab is sent on after it');
  const code = await P1.handCode();
  const site = memStore(); await start({ store: site, server, hand: code });
  assert.equal(site.get('TB_PREFS_V2').xp, 1234);
  assert.equal(site.get('TB_PREFS_V2').coins, 77);
});

test('restoring a different player keeps the old match with the old player and brings back the right one', async () => {
  const server = fakeServer();
  const homeStore = memStore(), Pkey = await start({ store: homeStore, server });
  const mine = server.match('MINE-2222', { b_name: 'BEA' });
  homeStore.set('TB_ONLINE_V3', { code: 'MINE-2222', seat: 'A', token: mine.a_token, pieces: null, sent: true });
  await tick(900);
  const key = await Pkey.makeKey();
  const other = server.match('OTHR-3333', { b_name: 'SAM' });
  const shared = memStore({ TB_ONLINE_V3: { code: 'OTHR-3333', seat: 'A', token: other.a_token, pieces: null, sent: true } });
  const seen = [], P = await start({ store: shared, server, onSeat: s => seen.push(s && s.code) });
  const oldId = P.me().id;
  await P.useCode(key);
  assert.equal(P.me().id, Pkey.me().id);
  assert.equal(shared.get('TB_ONLINE_V3').code, 'MINE-2222', 'RESUME opens the restored player\'s match');
  assert.ok(server.seats.some(s => s.pid === oldId && s.code === 'OTHR-3333'), 'the old match stays with the old player');
  assert.ok(!server.seats.some(s => s.pid === Pkey.me().id && s.code === 'OTHR-3333'), 'and is not added to the restored player');
  assert.deepEqual(seen, [null, 'MINE-2222']);
});

test('a hand-off to a browser with the same player takes the fresh token when the old one was dropped', async () => {
  const server = fakeServer(), itch = memStore(), P1 = await start({ store: itch, server, framed: true });
  await tick(50);
  const site = memStore({ TB_PROFILE_V1: itch.get('TB_PROFILE_V1') });
  server.devices.delete(site.get('TB_PROFILE_V1').token);   // the server dropped this device's token
  const code = P1.takeHand();
  const P2 = await start({ store: site, server, hand: code });
  assert.equal(P2.me().id, P1.me().id);
  assert.equal(server.profiles.size, 1, 'no unrelated player was made');
});

test('a match that missed the server is sent again once saving works, even after another match replaced it', async () => {
  const server = fakeServer(), store = memStore(), P = await start({ store, server });
  const m1 = server.match('LOST-1111', { b_name: 'BEA' }), m2 = server.match('NEXT-2222');
  server.down = true;
  store.set('TB_ONLINE_V3', { code: 'LOST-1111', seat: 'A', token: m1.a_token, pieces: null, sent: true });
  await tick(900);
  assert.equal(server.seats.length, 0);
  store.set('TB_ONLINE_V3', { code: 'NEXT-2222', seat: 'A', token: m2.a_token, pieces: null, sent: false });
  await tick(900);
  server.down = false;
  store.set('TB_PREFS_V2', { ...(store.get('TB_PREFS_V2') || {}), xp: 50 });
  await P.save();
  await tick(400);
  assert.deepEqual(server.seats.map(s => s.code).sort(), ['LOST-1111', 'NEXT-2222']);
});

test('before the database change is in place, the itch.io copy does not try to hand players over', async () => {
  const server = fakeServer();
  const real = server.fetch;
  server.fetch = async (url, opts) => (/tree_profile_handoff$/.test(url) ? { ok: false, status: 404, text: async () => '{"message":"Could not find the function"}' } : real(url, opts));
  const P = await start({ store: memStore(), server, framed: true });
  await tick(50);
  assert.equal(P.handSupported(), false, 'the game keeps every button on itch.io as it was');
  const server2 = fakeServer(), P2 = await start({ store: memStore(), server: server2, framed: true });
  await tick(50);
  assert.equal(P2.handSupported(), true);
});

test('an older saved dare with no sent flag still comes back when the friend link went out', () => {
  const P = makeProfile();
  assert.equal(P.pickSeat([{ code: 'OLD1', token: 't', over: false, b_name: null, a_ready: true, state: { pieces: null } }]).code, 'OLD1');
  assert.equal(P.pickSeat([{ code: 'OLD2', token: 't', over: false, b_name: null, a_ready: false, state: { pieces: null } }]), null);
  assert.equal(P.pickSeat([{ code: 'NEW1', token: 't', over: false, b_name: null, a_ready: true, state: { sent: false } }]), null, 'a flag that says not sent wins');
});

test('the fold-in compares against the site player\'s newest server save, so nothing saved elsewhere is lost', async () => {
  const server = fakeServer();
  const site = memStore({ TB_PREFS_V2: { xp: 100, owned: ['classic'] } });
  const Psite = await start({ store: site, server });
  const keepId = Psite.me().id;
  // The same site player played more on another browser tab since.
  const p = server.profiles.get(keepId); p.rev += 5; p.data = { v: 1, prefs: { xp: 5000, owned: ['classic', 'gold'] } };
  const itch = memStore({ TB_PREFS_V2: { xp: 1000, owned: ['classic', 'frost'] } });
  const Pitch = await start({ store: itch, server, framed: true });
  const code = await Pitch.handCode();
  const P2 = await start({ store: site, server, hand: code });
  assert.equal(P2.me().id, keepId, 'the site player has more progress on the server, so it stays');
  assert.equal(site.get('TB_PREFS_V2').xp, 5000);
  assert.deepEqual([...site.get('TB_PREFS_V2').owned].sort(), ['classic', 'frost', 'gold']);
});

test('a match stored just before the page closes is sent as the page goes away', async () => {
  const server = fakeServer(), store = memStore(), ev = {};
  const win = { addEventListener: (n, f) => { ev[n] = f; }, navigator: { onLine: true } };
  const P = makeProfile();
  await P.init({ store, cfg: CFG, fetch: server.fetch, onlineKey: 'TB_ONLINE_V3', prefsKey: 'TB_PREFS_V2', adventKey: 'TB_ADVENT_V1',
    hookStore: true, onChange() {}, document: null, window: win, noBar: true });
  const m = server.match('BYE0-1111');
  store.set('TB_ONLINE_V3', { code: 'BYE0-1111', seat: 'A', token: m.a_token, pieces: null, sent: true });
  ev.pagehide();
  await tick(50);
  assert.equal(server.seats.length, 1, 'sent before the 800 ms wait ran out');
});

test('a match upload already on its way finishes before the site loads the player', async () => {
  const server = fakeServer(), itch = memStore(), P = await start({ store: itch, server, framed: true });
  await tick(50);
  server.slowSeats = 300;
  const m = server.match('SLOW-1111', { b_name: 'BEA' });
  itch.set('TB_ONLINE_V3', { code: 'SLOW-1111', seat: 'A', token: m.a_token, pieces: null, sent: true });
  await tick(850);   // the upload has started and is still waiting on the server
  assert.equal(P.settled(), false);
  await P.handCode();
  assert.equal(server.seats.length, 1, 'the match is on the server before the code is used');
});

test('a browser with progress from playing offline keeps it when a player is handed to it', async () => {
  const server = fakeServer(), itch = memStore({ TB_PREFS_V2: { xp: 100, owned: ['classic', 'frost'] } });
  const Pitch = await start({ store: itch, server, framed: true });
  const code = await Pitch.handCode();
  const site = memStore({ TB_PREFS_V2: { xp: 5000, coins: 30, owned: ['classic', 'gold'] } });   // no saved player here
  const P = await start({ store: site, server, hand: code });
  assert.equal(P.me().id, Pitch.me().id);
  assert.equal(site.get('TB_PREFS_V2').xp, 5000);
  assert.deepEqual([...site.get('TB_PREFS_V2').owned].sort(), ['classic', 'frost', 'gold']);
});

test('a new dare never loses the battle it replaces on this device: both stay in My Battles', async () => {
  const server = fakeServer(), store = memStore(), raw = store.set.bind(store);   // raw: a write the hook never saw (an older build)
  const P = await start({ store, server });
  const one = server.match('ONE1-1111', { b_name: 'BEA', turn: 'B' }), two = server.match('TWO2-2222');
  raw('TB_ONLINE_V3', { code: 'ONE1-1111', seat: 'A', token: one.a_token, pieces: null, sent: true });
  store.set('TB_ONLINE_V3', { code: 'TWO2-2222', seat: 'A', token: two.a_token, pieces: null, sent: false });
  await tick(900);
  assert.deepEqual(server.seats.map(s => s.code).sort(), ['ONE1-1111', 'TWO2-2222']);
  const list = await P.battles(true);
  assert.deepEqual(list.map(x => x.code).sort(), ['ONE1-1111', 'TWO2-2222']);
  const kept = list.find(x => x.code === 'ONE1-1111');
  assert.deepEqual(kept.local, { code: 'ONE1-1111', seat: 'A', token: one.a_token, pieces: null, sent: true }, 'each row carries what the game needs to open it');
  assert.equal(kept.b_name, 'BEA');
});

test('My Battles reuses a fresh list and asks the server again when told to', async () => {
  const server = fakeServer(), store = memStore(), P = await start({ store, server });
  await P.battles(true);
  const n = server.calls.filter(c => c === 'tree_profile_extras').length;
  await P.battles(false);
  assert.equal(server.calls.filter(c => c === 'tree_profile_extras').length, n, 'a list read seconds ago is reused');
  await P.battles(true);
  assert.equal(server.calls.filter(c => c === 'tree_profile_extras').length, n + 1);
});

test('removing a battle sticks, even with a save of it waiting or on its way', async () => {
  const server = fakeServer(), store = memStore(), P = await start({ store, server });
  // A save waiting on its timer.
  const m1 = server.match('DROP-1111');
  store.set('TB_ONLINE_V3', { code: 'DROP-1111', seat: 'A', token: m1.a_token, pieces: null, sent: true });
  store.del('TB_ONLINE_V3');
  await P.dropSeat('DROP-1111');
  await tick(900);
  assert.equal(server.seats.filter(x => x.code === 'DROP-1111').length, 0, 'the waiting save was cancelled');
  // A save already on its way.
  server.slowSeats = 300;
  const m2 = server.match('DROP-2222');
  store.set('TB_ONLINE_V3', { code: 'DROP-2222', seat: 'A', token: m2.a_token, pieces: null, sent: true });
  await tick(850);
  store.del('TB_ONLINE_V3');
  await P.dropSeat('DROP-2222');
  await tick(400);
  assert.equal(server.seats.filter(x => x.code === 'DROP-2222').length, 0, 'the upload landed first, then the remove');
  assert.ok(!(await P.battles(true)).some(x => x.code === 'DROP-2222'));
  // Saving it again on purpose brings it back.
  server.slowSeats = 0;
  store.set('TB_ONLINE_V3', { code: 'DROP-2222', seat: 'A', token: m2.a_token, pieces: null, sent: false });
  await tick(900);
  assert.equal(server.seats.filter(x => x.code === 'DROP-2222').length, 1);
});

test('robots (deploy screenshots, crawlers, test browsers) never get a saved player; people do', async () => {
  const real = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
  const as = nav => Object.defineProperty(globalThis, 'navigator', { value: nav, configurable: true, writable: true });
  try {
    for (const nav of [{ userAgent: 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) HeadlessChrome/156.0 Safari/537.36' },
      { userAgent: 'Mozilla/5.0 AppleWebKit/537.36 (KHTML, like Gecko; compatible; Googlebot/2.1; +http://www.google.com/bot.html)' },
      { userAgent: 'Mozilla/5.0 (X11; Linux x86_64) Chrome/158.0 Safari/537.36', webdriver: true }]) {
      as(nav);
      const server = fakeServer(), store = memStore();
      await start({ store, server });
      assert.equal(server.profiles.size, 0, `no player for ${nav.userAgent.slice(0, 40)}`);
      assert.ok(!server.calls.includes('tree_profile_create'));
    }
    // A robot with an old saved player that the server no longer knows doesn't get a new one either.
    as({ userAgent: 'HeadlessChrome/156.0' });
    { const server = fakeServer(), store = memStore({ TB_PROFILE_V1: { id: '00000000-0000-0000-0000-000000000000', token: '00000000-0000-0000-0000-000000000001', rev: 1 } });
      await start({ store, server }); assert.equal(server.profiles.size, 0, 'no replacement player for a robot'); }
    // The window the game hands the module is the one that is checked.
    as({ userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) Mobile/15E148 Safari/604.1' });
    { const server = fakeServer(), P = makeProfile();
      await P.init({ store: memStore(), cfg: CFG, fetch: server.fetch, onlineKey: 'TB_ONLINE_V3', prefsKey: 'TB_PREFS_V2', adventKey: 'TB_ADVENT_V1',
        hookStore: true, onChange() {}, framed: false, document: null, window: { navigator: { userAgent: 'Chrome/158', webdriver: true, onLine: true }, addEventListener() {}, removeEventListener() {} } });
      assert.equal(server.profiles.size, 0, 'a webdriver window gets no player'); }
    for (const ua of ['Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) CriOS/131.0 Mobile/15E148 Safari/604.1',
      'Mozilla/5.0 (Linux; Android 13; SM-G981B) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/153.0.0.0 Mobile Safari/537.36']) {
      as({ userAgent: ua });
      const server = fakeServer(), store = memStore();
      await start({ store, server });
      assert.equal(server.profiles.size, 1, 'a person gets a saved player');
    }
  } finally { if (real) Object.defineProperty(globalThis, 'navigator', real); else delete globalThis.navigator; }
});
