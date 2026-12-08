// The installable app (Dec 5): sw.js keeps a copy of the public game for offline play and
// never stores player data or server replies. Runs the real worker in Node with a fake
// network and cache, plus checks on the manifest, the headers and the page.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

const ORIGIN = 'https://tree-battle.netlify.app';
const swSrc = readFileSync(new URL('../public/sw.js', import.meta.url), 'utf8');
const game = readFileSync(new URL('../public/index.html', import.meta.url), 'utf8');
const toml = readFileSync(new URL('../netlify.toml', import.meta.url), 'utf8');
const manifest = JSON.parse(readFileSync(new URL('../public/manifest.webmanifest', import.meta.url), 'utf8'));

// A tiny stand-in for the browser's Cache Storage: one Map per cache, keyed by path.
function makeCaches(store = new Map()) {
  const key = r => new URL(typeof r === 'string' ? r : r.url, ORIGIN).pathname;
  const open = async name => {
    if (!store.has(name)) store.set(name, new Map());
    const m = store.get(name);
    return {
      put: async (r, res) => { m.set(key(r), res); },
      match: async r => { const h = m.get(key(r)); return h ? h.clone() : undefined; },
      addAll: async reqs => { for (const r of reqs) { const res = await globalThis.__net(r); if (!res.ok) throw new Error('addAll failed'); m.set(key(r), res); } },
    };
  };
  return { store, open, keys: async () => [...store.keys()], delete: async n => store.delete(n) };
}

function htmlRes(body, extra = {}) {
  const r = new Response(body, { status: 200, headers: { 'content-type': 'text/html; charset=utf-8' } });
  Object.defineProperty(r, 'type', { value: 'basic' });
  return Object.assign(r, extra);
}
function fileRes(body, type = 'image/png') {
  const r = new Response(body, { status: 200, headers: { 'content-type': type } });
  Object.defineProperty(r, 'type', { value: 'basic' });
  return r;
}

// Loads sw.js into a fresh worker scope. net(req) answers network requests; online=false makes them fail.
function boot({ store, src = swSrc } = {}) {
  const handlers = {};
  const state = { online: true, served: [], shown: [] };
  globalThis.__net = async r => {
    const u = new URL(typeof r === 'string' ? r : r.url, ORIGIN);
    if (!state.online) throw new TypeError('Failed to fetch');
    state.served.push(u.pathname + u.search);
    if (u.pathname === '/' || u.pathname === '/index.html' || /^\/(i|r)\//.test(u.pathname) || u.pathname === '/c') return htmlRes(`<html>game v-${state.build || 1} ${u.pathname}</html>`);
    if (/\.html$/.test(u.pathname)) return htmlRes(`<html>${u.pathname}</html>`);
    return fileRes('bytes ' + u.pathname, u.pathname.endsWith('.js') ? 'text/javascript' : 'image/png');
  };
  const caches = makeCaches(store);
  const self = {
    location: new URL(ORIGIN + '/sw.js'),
    addEventListener: (t, f) => { handlers[t] = f; },
    skipWaiting: async () => {},
    clients: { claim: async () => {}, matchAll: async () => [], openWindow: async () => {} },
    registration: { showNotification: async (title, o) => { state.shown.push([title, o.body]); } },
  };
  // In a worker, new Request('/x') resolves against the worker's own address; Node needs it spelled out.
  class WorkerRequest extends Request { constructor(u, o) { super(new URL(u, ORIGIN), o); } }
  const ctx = vm.createContext({ self, caches, fetch: r => globalThis.__net(r), Request: WorkerRequest, Response, URL, console, Promise, Set, Map, Math });
  vm.runInContext(src, ctx);
  const life = async (type, extra = {}) => { let p; handlers[type]({ waitUntil: x => { p = x; }, ...extra }); await p; };
  // Sends one request through the worker. Returns the response, or 'passthrough' when the worker left it alone.
  const go = async (path, { mode = 'navigate', method = 'GET', origin = ORIGIN } = {}) => {
    const req = { url: origin + path, mode, method };
    let p = null; const held = [];
    handlers.fetch({ request: req, respondWith: x => { p = x; }, waitUntil: x => { held.push(x); } });
    if (!p) return 'passthrough';
    const res = await p;
    await Promise.all(held);   // saves made after the response are held with waitUntil, so they always finish
    return res;
  };
  return { state, caches, life, go, handlers };
}

test('install keeps the public game, and an offline cold launch opens it', async () => {
  const w = boot();
  await w.life('install');
  await w.life('activate');
  const kept = [...w.caches.store.values()][0];
  for (const p of ['/', '/manifest.webmanifest', '/icons/icon-192.png', '/vendor/supabase-js-2.120.0.js', '/privacy.html']) assert.ok(kept.has(p), `${p} is kept`);
  w.state.online = false;
  for (const p of ['/?source=home-screen', '/', '/index.html']) {
    const r = await w.go(p);
    assert.match(await r.text(), /game v-1 \//, `${p} opens the kept game offline`);
  }
  assert.match(await (await w.go('/privacy.html')).text(), /privacy/, 'the privacy page opens offline too');
  assert.match(await (await w.go('/icons/icon-192.png', { mode: 'no-cors' })).text(), /icon-192/, 'icons come from the copy offline');
});

test('online, the page always comes fresh from the network, and the newest copy is kept', async () => {
  const w = boot();
  await w.life('install'); await w.life('activate');
  w.state.build = 2;
  const r = await w.go('/');
  assert.match(await r.text(), /game v-2/, 'online play gets the newest game');
  w.state.online = false;
  assert.match(await (await w.go('/')).text(), /game v-2/, 'and the offline copy follows it');
});

test('invite, dare and result links opened offline open the game and keep their address', async () => {
  const w = boot();
  await w.life('install'); await w.life('activate');
  w.state.online = false;
  for (const p of ['/i/ABCD1234', '/i/ABCD1234/', '/c', '/c/', '/r/AB12CD34EF', '/r/AB12CD34EF/', '/v', '/t']) {
    const r = await w.go(p);
    assert.match(await r.text(), /game v-1 \/<\/html>/, `${p} opens the kept game`);
  }
  // An invite page fetched online is never kept: it carries that link's own preview.
  w.state.online = true;
  await w.go('/i/WXYZ9876');
  const kept = [...w.caches.store.values()][0];
  assert.ok(![...kept.keys()].some(k => k.startsWith('/i/')), 'no invite page is stored');
});

test('player data, server replies and anything not public pass straight through', async () => {
  const w = boot();
  await w.life('install'); await w.life('activate');
  assert.equal(await w.go('/rest/v1/rpc/tree_profile_load', { mode: 'cors', origin: 'https://waapstehyslrjuqnthyj.supabase.co' }), 'passthrough', 'database calls are never touched');
  assert.equal(await w.go('/rest/v1/rpc/tree_take_turn', { mode: 'cors', method: 'POST', origin: 'https://waapstehyslrjuqnthyj.supabase.co' }), 'passthrough');
  assert.equal(await w.go('/', { method: 'POST' }), 'passthrough', 'no POST is touched');
  assert.equal(await w.go('/r/AB12CD34EF.jpg', { mode: 'no-cors' }), 'passthrough', 'result pictures are not kept');
  assert.equal(await w.go('/og/brag.jpg', { mode: 'no-cors' }), 'passthrough', 'preview pictures are not kept');
  assert.equal(await w.go('/sw.js', { mode: 'no-cors' }), 'passthrough', 'the worker itself is not kept');
  const kept = [...w.caches.store.values()][0];
  for (const k of kept.keys()) assert.ok(/^\/(|manifest\.webmanifest|favicon\.ico|apple-touch-icon\.png|icons\/[\w-]+\.png|vendor\/supabase-js-[\d.]+\.js|privacy\.html|terms\.html)$/.test(k), `${k} is a public game file`);
  // The worker never touches storage that holds a player.
  const code = swSrc.replace(/\/\/.*$/gm, '');
  assert.doesNotMatch(code, /localStorage|indexedDB|TB_PROFILE|token/i);
});

test('an update swaps the copy without reloading any open game, and keeps other caches', async () => {
  const store = new Map([['tb-shell-old', new Map([['/', htmlRes('old')]])], ['something-else', new Map()]]);
  const w = boot({ store });
  await w.life('install'); await w.life('activate');
  assert.ok(!store.has('tb-shell-old'), 'the old copy is tidied away');
  assert.ok(store.has('something-else'), 'caches that are not the game copy are left alone');
  // Nothing in the worker or the page reloads or steers an open game when a new worker arrives.
  assert.doesNotMatch(swSrc, /\.navigate\(|location\.reload/);
  // Two messages to an open game: a tapped note asking it to show My Battles or the calendar, and
  // a heads-up that a push came in (the game then reads its own battle list; nothing is steered).
  assert.equal((swSrc.match(/postMessage\(/g) || []).length, 2);
  assert.ok(swSrc.lastIndexOf('postMessage(') > swSrc.indexOf("addEventListener('notificationclick'"), 'one from a tapped note');
  assert.match(swSrc, /c\.postMessage\(\{ tb: 'push', k: d\.k, w: who, t \}\)/, 'the other only says a push came in');
  assert.doesNotMatch(game, /controllerchange/);
  assert.match(swSrc, /const VERSION = '[^']+'/, 'the copy has a version');
});

test('the Frasty raid notes still work', async () => {
  const w = boot();
  await w.life('push');
  assert.equal(w.state.shown.length, 1);
  assert.equal(w.state.shown[0][0], 'Tree Battle');
  assert.ok(w.handlers.notificationclick && w.handlers.pushsubscriptionchange);
});

test('an update that can\'t download everything fails, so the old complete copy stays', async () => {
  const store = new Map();
  const old = boot({ store });
  await old.life('install'); await old.life('activate');
  const oldName = [...store.keys()][0];
  // The next version's install hits a dropped connection.
  const next = boot({ store, src: swSrc.replace(/const VERSION = '[^']+'/, "const VERSION = 'next'") });
  next.state.online = false;
  await assert.rejects(next.life('install'), 'the install fails, so the browser keeps the old worker');
  assert.ok(store.has(oldName) && store.get(oldName).has('/'), 'the old complete copy is still there');
  // Offline launches keep working from the old copy (the old worker is still in charge).
  old.state.online = false;
  assert.match(await (await old.go('/?source=home-screen')).text(), /game v-1/);
});

test('the manifest keeps the app identity of earlier installs and is served as a manifest', () => {
  // Without an id, browsers used the start_url as the app's identity: keeping it means
  // a phone that already added the game sees an update, not a second app.
  assert.equal(manifest.id, '/?source=home-screen');
  assert.equal(manifest.start_url, '/?source=home-screen');
  assert.equal(manifest.display, 'standalone');
  assert.ok(manifest.icons.some(i => i.purpose === 'maskable'));
  assert.match(toml, /for = "\/manifest\.webmanifest"\s+\[headers\.values\]\s+Content-Type = "application\/manifest\+json"/);
});

test('the page registers the worker on every load on its own site, never inside itch.io or a portal', () => {
  const block = game.slice(game.indexOf('var Install = (() => {'), game.indexOf('return { paint, ok, standalone, sheet:'));
  assert.ok(block.length > 200, 'the install block is there');
  assert.match(block, /!FRAMED && !CFG\.PORTAL && 'serviceWorker' in navigator/);
  assert.match(block, /navigator\.serviceWorker\.register\('\/sw\.js'\)/);
  assert.match(block, /addEventListener\('load', reg, \{ once: true \}\)/, 'registers once the page has loaded, not on the notes switch');
  assert.match(block, /beforeinstallprompt/, 'Android and desktop Chrome get their install prompt');
  assert.match(block, /Add to Home Screen/, 'iPhone gets the steps');
  assert.match(block, /IN_APP_BROWSER \|\|/, 'inside an app\'s own browser the tip says to open the page in the phone\'s browser');
  assert.match(block, /Profile\.getCode\(\)/, 'the iPhone steps hand the Safari player over with a move code');
  assert.match(game, /if \(Install\) Install\.paint\(\)/, 'the home screen repaints the offer');
  // The host check only lets the game's own site and its previews register.
  const hostFn = new Function('location', 'CFG', 'URL', `return (${block.match(/const host = (\(\(\) => \{[\s\S]*?\}\)\(\));/)[1].replace(/\)\(\)$/, ')')})();`);
  const at = h => hostFn({ hostname: h }, { SHARE_URL: ORIGIN }, URL);
  assert.equal(at('tree-battle.netlify.app'), true);
  assert.equal(at('deploy-preview-37--tree-battle.netlify.app'), true);
  assert.equal(at('localhost'), true);
  for (const h of ['html-classic.itch.zone', 'v6p9d9t4.ssl.hwcdn.net', 'evil-tree-battle.netlify.app', 'tree-battle.netlify.app.evil.com']) assert.equal(at(h), false, `${h} never registers`);
});

test('links opened with no connection wait for it, never interrupt a battle, and the panel can open on USE A CODE', () => {
  assert.match(game, /navigator\.onLine === false/);
  assert.match(game, /if \(screen === 'lobby'\) openLinked\(\); else linkedLater = openLinked;/, 'mid-battle, the link waits');
  assert.match(game, /if \(linkedLater && navigator\.onLine !== false\)/, 'and opens on the home screen');
  assert.match(game, /function openPanel\(o\) \{/);
  assert.match(game, /const useNow = !!\(o && o\.use === true\)/);
});

test('cache saves are held open with waitUntil, so the browser can\'t stop the worker before they finish', () => {
  assert.match(swSrc, /e\.waitUntil\(p\)/);
  assert.match(swSrc, /keep\(caches\.open\(CACHE\)\.then\(c => c\.put\(SHELL, copy\)\)/);
  assert.match(swSrc, /keep\(c\.put\(path, res\.clone\(\)\)/);
  assert.match(game, /el\.addEventListener\('keydown', ev => \{ if \(ev\.key !== 'Escape'\) trapTab\(ev, el\); \}\)/, 'the iPhone steps keep keyboard focus inside');
});

test('home-screen steps match the browser in hand, and the player moves into the iPhone app with a tap or none', () => {
  const src = game.slice(game.indexOf('function browserKind('), game.indexOf('var Install = (() => {'));
  const kindOf = new Function(`${src}; return browserKind;`)();
  const ios = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko)';
  assert.equal(kindOf(`${ios} Version/18.1 Mobile/15E148 Safari/604.1`, true, false), 'ios-safari');
  assert.equal(kindOf(`${ios} CriOS/131.0 Mobile/15E148 Safari/604.1`, true, false), 'ios-chrome');
  assert.equal(kindOf(`${ios} FxiOS/133.0 Mobile/15E148`, true, false), 'ios-firefox');
  assert.equal(kindOf(`${ios} EdgiOS/131.0 Mobile/15E148`, true, false), 'ios-edge');
  assert.equal(kindOf(`${ios} GSA/340.0 Mobile/15E148`, true, false), 'ios-other');
  assert.equal(kindOf(`${ios} [FBAN/FBIOS;FBAV/490.0]`, true, true), 'inapp');
  assert.equal(kindOf('Mozilla/5.0 (Linux; Android 14; Pixel 8) Chrome/131.0 Mobile Safari/537.36', false, false), 'android-chrome');
  assert.equal(kindOf('Mozilla/5.0 (Linux; Android 14) SamsungBrowser/26.0 Chrome/122.0 Mobile Safari/537.36', false, false), 'android-samsung');
  assert.equal(kindOf('Mozilla/5.0 (Windows NT 10.0) Chrome/131.0', false, false), 'desktop');
  const block = game.slice(game.indexOf('var Install = (() => {'), game.indexOf('return { paint, ok, standalone, sheet:'));
  // Only Safari's steps say Safari, and Chrome's steps point at Chrome's own address bar.
  const steps = block.slice(block.indexOf('const STEPS = {'), block.indexOf('function sheet('));
  const line = k => (steps.match(new RegExp(`'${k}': \\[([^\\n]*)\\],`)) || [])[1] || '';
  assert.match(line('ios-chrome'), /Chrome's address bar/);
  for (const k of ['ios-chrome', 'ios-edge', 'ios-firefox', 'android-chrome', 'android-samsung', 'android-firefox']) assert.doesNotMatch(line(k), /Safari/, `${k} never names Safari`);
  assert.doesNotMatch(block, /stays here in Safari/, 'the old Safari-only line is gone');
  // iPads keep Safari's and Edge's buttons at the top, so no step says where on screen the button sits.
  assert.doesNotMatch(block, /at the bottom of (Safari|Edge)/);
  // With no code, the sheet says to try again, never a button that isn't there.
  assert.doesNotMatch(block, /BRING MY PLAYER/);
  assert.match(block, /Your player didn\\'t copy just now/);
  // The move code is copied in the same tap, kept in a cookie for the app to pick up by itself, and pasted otherwise.
  assert.match(block, /navigator\.clipboard\.writeText\(moveText\(move\.code\)\)/);
  assert.match(block, /new ClipboardItem\(\{ 'text\/plain': got\.then/, 'a code still on its way is copied in the same tap');
  assert.match(block, /tb_move/); assert.match(block, /Max-Age=86400/); assert.match(block, /readCookie\(\); if \(!code\) return;\s*dropCookie\(\);\s*try \{ await Profile\.useCode\(code\)/, 'the cookie is used once');
  assert.match(block, /navigator\.clipboard\.readText\(\)/, 'PASTE MY PLAYER reads the copied code');
  assert.match(game, /id="bringGo" type="button">PASTE MY PLAYER</);
  // One tap: the home tip never opens a pop-up. Newer Chrome installs from the button; elsewhere the tip turns into the steps.
  assert.match(block, /typeof navigator\.install === 'function'[\s\S]*?await navigator\.install\(\)/);
  assert.match(block, /: null;\s*inline\(copied\);\s*\};/, 'the home button shows the steps in place');
  assert.doesNotMatch(block, /\$\('installGo'\)\.onclick = async \(\) => \{[^]*?sheet\(copied\);\s*\};/, 'no pop-up from the home tip');
  assert.match(block, /No website can open Add to Home Screen on an iPhone/);
  // The app's own player must load first, so a player who already has battles there is never replaced.
  assert.match(block, /async function autoBring\(\) \{[\s\S]*?await Profile\.ready\(8000\);\s*if \(!showBring\(\)\) \{ paint\(\); return; \}\s*const code = readCookie\(\)/, 'the cookie waits for the app player to load');
  assert.match(block, /async function pasteBring\(\) \{[\s\S]*?readText\(\)[\s\S]*?await Profile\.ready\(8000\);\s*if \(!showBring\(\)\) \{ paint\(\); return; \}/, 'the paste reads during the tap, then waits for the app player');
  // A code is tied to the player who made it; another player signed in drops it and its cookie.
  assert.match(block, /if \(move\.pid !== pidNow\(\)\) \{ move = null; dropCookie\(\); return false; \}/);
  assert.equal((block.match(/keepMove\(r, pid\)/g) || []).length, 2, 'every fetched code records its player');
  assert.match(block, /keepMove\(await Profile\.getCode\(\), pid\)/);
  const codeIn = new Function(`${block.match(/const codeIn = (t => \{[^\n]*\});/)[0]}; return codeIn;`)();
  assert.equal(codeIn('Tree Battle player code: AB12CD34'), 'AB12CD34');
  assert.equal(codeIn(' ab12-cd34 '), 'AB12CD34');
  assert.equal(codeIn('Merry Christmas everyone'), '', 'other copied text is never sent as a code');
  assert.equal(codeIn('SNOWBALLS and more'), '');
});
