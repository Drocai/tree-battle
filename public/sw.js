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

const VERSION = '2026-12-05.1';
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

self.addEventListener('push', e => {
  const body = LINES[Math.floor(Math.random() * LINES.length)];
  e.waitUntil(self.registration.showNotification('Tree Battle', {
    body,
    tag: 'frasty-raid',          // a newer note replaces an older one
    renotify: false,
    icon: '/og/snowball.png',
    data: { url: '/?from=raid' },
  }).catch(err => console.warn('Tree Battle: could not show the raid note', err)));
});

self.addEventListener('notificationclick', e => {
  e.notification.close();
  const url = new URL((e.notification.data && e.notification.data.url) || '/', self.location.origin).href;
  e.waitUntil(self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then(list => {
    for (const c of list) {
      if (new URL(c.url).origin === self.location.origin && 'focus' in c) return c.focus();
    }
    return self.clients.openWindow(url);
  }).catch(err => console.warn('Tree Battle: could not open the game from the note', err)));
});

// The browser replaced the subscription. The page saves the new one the next time it opens
// (Raids checks on every start), because the saved-player token never comes in here.
self.addEventListener('pushsubscriptionchange', () => {
  console.warn('Tree Battle: push subscription changed; the game will save the new one when it opens');
});
