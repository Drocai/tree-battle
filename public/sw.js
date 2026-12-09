// Tree Battle service worker.
// Two jobs:
// 1. Keep a copy of the game itself (the public page, icons and the database library) so the
//    installed app opens with no connection and Frasty, Tinsel Trail and decorating still play.
//    The page always comes from the network first, so an online player always gets the newest
//    game; the copy is only used when the network fails. Nothing here ever reloads a page,
//    so an update never interrupts a battle: the new game shows the next time it is opened.
//    Only same-origin public files are kept. Player saves, matches and every server reply
//    (Supabase, other sites, /r/ result pictures, anything that isn't a plain GET) pass straight
//    through and are never stored.
// 2. Show a friendly note when Frasty raids a tree, and open the game when the note is tapped.
//    Pushes arrive empty on purpose: nothing about the player travels, so the words live here.
'use strict';

const VERSION = '2026-12-09.1';
const CACHE = 'tb-shell-' + VERSION;
const SHELL = '/';   // the game page, kept under one key
const FILES = [
  '/',
  '/manifest.webmanifest',
  '/favicon.ico',
  '/apple-touch-icon.png',
  '/icons/icon-192.png',
  '/icons/icon-512.png',
  '/icons/icon-maskable-512.png',
  '/vendor/supabase-js-2.120.0.js',
  '/privacy.html',
  '/terms.html',
];
// Other public files that can be kept once they have been fetched once.
const KEEP_PATHS = new Set(FILES.filter(p => p !== '/'));

// Is this a page of the game (the home, a dare, an invite, a shared result), so the game page answers it?
function gamePage(path) {
  const p = path.length > 1 ? path.replace(/\/+$/, '') : path;   // /i/CODE/ is the same link as /i/CODE
  return p === '/' || p === '/index.html' || p === '/c' || p === '/v' || p === '/t'
    || /^\/i\/[^/]+$/.test(p) || /^\/r\/[^/.]+$/.test(p);
}

// If any file can't be fetched, this install fails and the browser keeps the previous worker
// and its complete copy; it tries again on a later visit. Old copies go only once a new one is whole.
self.addEventListener('install', e => {
  e.waitUntil(caches.open(CACHE)
    .then(c => c.addAll(FILES.map(p => new Request(p, { cache: 'reload' }))))
    .then(() => self.skipWaiting()));
});

self.addEventListener('activate', e => {
  e.waitUntil(caches.keys()
    .then(keys => Promise.all(keys.filter(k => k.startsWith('tb-shell-') && k !== CACHE).map(k => caches.delete(k))))
    .catch(err => console.warn('Tree Battle: could not tidy old offline copies', err))
    .then(() => self.clients.claim()));
});

// A fresh, plain copy of the game page is worth keeping only when it is the real page.
function keepable(res) {
  return !!res && res.ok && res.status === 200 && res.type === 'basic'
    && /text\/html/.test(res.headers.get('content-type') || '');
}

// keep(e, p): the worker stays alive until the copy is saved (e.waitUntil), after the response is already on its way.
async function page(req, path, keep) {
  try {
    const res = await fetch(req);
    // Only the plain home page is kept: invite and result pages carry that link's own preview tags.
    if (path === '/' && keepable(res)) {
      const copy = res.clone();
      keep(caches.open(CACHE).then(c => c.put(SHELL, copy)).catch(err => console.warn('Tree Battle: could not update the offline copy', err)));
    }
    return res;
  } catch (err) {
    // No connection: open the kept game. The address stays as it was (an invite, a dare),
    // so the game can pick it up again once the connection is back.
    const c = await caches.open(CACHE);
    const hit = gamePage(path) ? await c.match(SHELL) : await c.match(path);
    if (hit) return hit;
    throw err;
  }
}

async function file(req, path, keep) {
  const c = await caches.open(CACHE);
  try {
    const res = await fetch(req);
    if (res && res.ok && res.status === 200 && res.type === 'basic') keep(c.put(path, res.clone()).catch(err => console.warn('Tree Battle: could not keep a file', err)));
    return res;
  } catch (err) {
    const hit = await c.match(path);
    if (hit) return hit;
    throw err;
  }
}

self.addEventListener('fetch', e => {
  const req = e.request;
  if (req.method !== 'GET') return;
  let url;
  try { url = new URL(req.url); } catch (err) { return; }
  if (url.origin !== self.location.origin) return;   // the database and every other site: never touched
  const path = url.pathname;
  const keep = p => { try { e.waitUntil(p); } catch (err) { console.warn('Tree Battle: could not hold the worker open for a save', err); } };
  if (req.mode === 'navigate') { e.respondWith(page(req, path, keep)); return; }
  if (KEEP_PATHS.has(path)) { e.respondWith(file(req, path, keep)); return; }
  // Everything else (result pictures, previews, the worker itself) goes to the network untouched.
});

const LINES = [
  'Frasty is lobbing snowballs at your tree. Come fight back!',
  'Psst. Frasty snuck up on your tree. Fancy a rematch?',
  'Snowball alert! Frasty left a few splats on your tree.',
  'Frasty knocked some ornaments loose. A win puts them right.',
];

// The words of a note. The server sends only a kind, the other player's name and a couple of
// numbers (encrypted); everything a player reads is written here.
// The decorations on a tree, by its look (tree, Hanukkah table, Kwanzaa table), as the game names them.
const PIECE_WORDS = {
  tree: { board: 'tree', top: 'your Star Topper', lig: 'your Lights', gar: 'your Garland', orn: 'an Ornament' },
  hanukkah: { board: 'table', top: 'your Hanukkah Lights', lig: 'your Latke Platter', gar: 'your Sufganiyot', orn: 'a Dreidel' },
  kwanzaa: { board: 'table', top: 'your Kente Garland', lig: 'your Fruit Basket', gar: 'your Corn', orn: 'a Gift' },
};
// What a friend's throws did: "GIGI hit your tree 3 times and knocked off your Star Topper".
function hitLine(d, who) {
  const h = Math.max(0, d.h | 0); if (!h) return '';
  const w = PIECE_WORDS[d.th] || PIECE_WORDS.tree;
  let s = `${who} hit your ${w.board} ${h === 1 ? 'once' : h + ' times'}`;
  const l = Math.max(0, d.l | 0);
  if (l === 1 && w[d.b]) s += ` and knocked off ${w[d.b]}`;
  else if (l > 1) s += ` and knocked off ${l} decorations` + (w[d.b] && d.b !== 'orn' ? `, including ${w[d.b]}` : '');
  return s;
}
function noteFor(d) {
  const who = typeof d.w === 'string' && d.w ? d.w.slice(0, 16) : 'Your friend';
  // t names the battle (a short tag, not its code), so a tap opens that battle and not just the list.
  const t = /^m[0-9a-f]{12}$/.test(d.t || '') ? d.t : '';
  const battles = { url: '/?from=note&go=battles' + (t ? '&t=' + t : '') };
  const hits = hitLine(d, who);
  switch (d.k) {
    case 'turn': return d.r   // r: the one reminder when a turn has sat 3 hours unopened
      ? { title: `Still your move vs ${who}`, body: `${who} is waiting on you. Tap to play.`, ...battles }
      : hits ? { title: `Your turn vs ${who}!`, body: `${hits}. Tap to hit back.`, ...battles }
      : { title: `Your turn vs ${who}!`, body: `${who} made a move. Tap to hit back.`, ...battles };
    // A friend stopped partway through their turn: what they did so far.
    case 'hit': return { title: `${who} is attacking your ${(PIECE_WORDS[d.th] || PIECE_WORDS.tree).board}!`, body: `${hits || who + ' landed a hit'}. Tap to watch.`, ...battles };
    case 'quiet': return { title: `Your battle with ${who} is waiting`, body: 'It’s been quiet for a day, and it’s your move. Tap to throw.', ...battles };
    case 'pass': {
      const lv = Math.max(0, d.lv | 0), my = Math.max(0, d.my | 0);
      return { title: `${who} passed you on the Tinsel Trail!`,
        body: lv ? `${who} has cleared ${lv} level${lv === 1 ? '' : 's'}, you've cleared ${my}. Tap to catch up.` : 'Tap to catch up.',
        url: '/?from=note&go=friends' };
    }
    case 'over': return d.won
      ? { title: 'You won!', body: `${who} is out of decorations. Tap to see the battle.`, ...battles }
      : { title: `${who} won this one`, body: 'Tap for a rematch.', ...battles };
    case 'dare': return { title: `${who} is in!`, body: 'Your battle is on. Tap to play.', ...battles };
    case 'challenge': return { title: `${who} wants to battle you!`, body: 'Tap to take them on.', ...battles };
    case 'rematch': return { title: `${who} wants a rematch`, body: 'Tap to take them on again.', ...battles };
    case 'nudge': return { title: `${who} nudged you`, body: 'It’s your move in Tree Battle.', ...battles };
    case 'advent': return { title: `Door ${(d.d | 0) || ''} is ready`.replace('  ', ' '), body: 'A new Advent door is waiting on your tree.', url: '/?from=note&go=advent' };
    case 'many': return { title: `${(d.c | 0) || 'A few'} battles are waiting`, body: 'Your move in Tree Battle.', ...battles };
    case 'test': return { title: 'Tree Battle notifications work!', body: 'You’ll hear from us when it’s your move.', url: '/?from=note' };
    default: return null;
  }
}

// Pushes that mean someone is waiting on this player.
const LOUD = new Set(['turn', 'challenge', 'dare', 'rematch', 'nudge', 'many', 'quiet']);

// If the game is already open, it shows its own YOUR TURN banner and sound right away.
async function tellOpenGame(d) {
  if (!LOUD.has(d.k)) return;
  try {
    const list = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    const who = typeof d.w === 'string' ? d.w.slice(0, 16) : '';
    const t = /^m[0-9a-f]{12}$/.test(d.t || '') ? d.t : '';
    for (const c of list) if (new URL(c.url).origin === self.location.origin) c.postMessage({ tb: 'push', k: d.k, w: who, t });
  } catch (err) { console.warn('Tree Battle: could not tell the open game', err); }
}

// The number on the home-screen icon (installed app, where the phone supports it).
async function setBadge(n) {
  const nav = self.navigator;
  try {
    if (n > 0 && nav && nav.setAppBadge) await nav.setAppBadge(n);
    else if (nav && nav.clearAppBadge) await nav.clearAppBadge();
  } catch (err) { console.warn('Tree Battle: could not set the app badge', err); }
}

self.addEventListener('push', e => {
  let d = null;
  try { d = e.data ? e.data.json() : null; } catch (err) { console.warn('Tree Battle: unreadable note', err); }
  const note = d && noteFor(d);
  if (!note) {
    // An empty push is a Frasty raid note (raid-push).
    const body = LINES[Math.floor(Math.random() * LINES.length)];
    e.waitUntil(self.registration.showNotification('Tree Battle', {
      body,
      tag: 'frasty-raid',          // a newer note replaces an older one
      renotify: false,
      icon: '/og/snowball.png',
      data: { url: '/?from=raid' },
    }).catch(err => console.warn('Tree Battle: could not show the raid note', err)));
    return;
  }
  const badge = Math.max(0, (d.n | 0) + (d.k === 'advent' ? 1 : 0));
  e.waitUntil(Promise.all([
    self.registration.showNotification(note.title, {
      body: note.body,
      tag: 'tb-' + String(d.t || d.k).replace(/[^A-Za-z0-9_-]/g, '').slice(0, 24),   // one per match on screen
      // A newer push for the same match still pops up, buzzes and plays the sound. Before, it
      // replaced the old one silently, so players saw a badge but never knew it was their turn.
      renotify: d.k !== 'test',
      requireInteraction: LOUD.has(d.k),   // a turn or a new battle stays up on computers until it is seen
      vibrate: [180, 80, 180],
      timestamp: Date.now(),
      icon: '/icons/icon-192.png',
      badge: '/icons/icon-192.png',
      data: { url: note.url },
    }).catch(err => console.warn('Tree Battle: could not show the note', err)),
    tellOpenGame(d),
    d.k === 'test' ? null : setBadge(badge),   // a test leaves the app badge as it is
  ]));
});

self.addEventListener('notificationclick', e => {
  e.notification.close();
  const url = new URL((e.notification.data && e.notification.data.url) || '/', self.location.origin);
  const go = url.searchParams.get('go'), t = url.searchParams.get('t');
  e.waitUntil(self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then(list => {
    for (const c of list) {
      if (new URL(c.url).origin === self.location.origin && 'focus' in c) {
        if (go) c.postMessage(t ? { tb: 'open', go, t } : { tb: 'open', go });   // the open game shows the battle, My Battles or the calendar
        return c.focus();
      }
    }
    return self.clients.openWindow(url.href);
  }).catch(err => console.warn('Tree Battle: could not open the game from the note', err)));
});

// The browser replaced the subscription. The page saves the new one the next time it opens
// (Raids checks on every start), because the saved-player token never comes in here.
self.addEventListener('pushsubscriptionchange', () => {
  console.warn('Tree Battle: push subscription changed; the game will save the new one when it opens');
});
