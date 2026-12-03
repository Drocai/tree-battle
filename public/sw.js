// Tree Battle service worker. Copy to public/sw.js.
// It does one job: show a friendly note when Frasty raids a tree, and open the game when the
// note is tapped. It caches nothing and never touches network requests.
// Pushes arrive empty on purpose: nothing about the player travels, so the words live here.
'use strict';

const LINES = [
  'Frasty is lobbing snowballs at your tree. Come fight back!',
  'Psst. Frasty snuck up on your tree. Fancy a rematch?',
  'Snowball alert! Frasty left a few splats on your tree.',
  'Frasty knocked some ornaments loose. A win puts them right.',
];

self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', e => e.waitUntil(self.clients.claim()));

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
