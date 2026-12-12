// Cooler and quicker (Dec 12 2026): the game does less work while nothing is happening, and comes up sooner.
// Before: the snow redrew a full-screen canvas on every frame the screen could show (60 or 120 a second), one
// flake at a time, on every screen, even behind pop-ups; three glows repainted a patch of the battle board on
// every frame; and the home scene was painted twice at start-up. Pure pieces of public/index.html, run in Node.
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
const styles = [...game.matchAll(/<style[^>]*>([\s\S]*?)<\/style>/g)].map(m => m[1]).join('\n').replace(/\/\*[\s\S]*?\*\//g, '');

/* ---------- Cover: is a pop-up screen covering the page? ---------- */
const coverSrc = pick('const Cover = (() => {', '\n})();');
const OPEN = /const OPEN = '([^']+)';/.exec(coverSrc)[1];
function makeCover({ shown = { on: false }, anims = [], clock = { t: 1000 }, reduce = false } = {}) {
  const app = { contains: t => t && t.inApp };
  const document = {
    looks: 0, hidden: false, on: {},
    querySelector(sel) { if (sel === '.app') return app; assert.equal(sel, OPEN); this.looks++; return shown.on ? {} : null; },
    getAnimations: () => anims,
    addEventListener(ev, fn) { this.on[ev] = fn; }, removeEventListener(ev, fn) { if (this.on[ev] === fn) delete this.on[ev]; },
  };
  const watch = [];
  const Cover = new Function('document', 'performance', 'console', 'matchMedia', 'setInterval', coverSrc + '\nreturn Cover;')(
    document, { now: () => clock.t }, { warn() {} }, () => ({ matches: reduce }), (fn, ms) => { watch.push({ fn, ms }); });
  return { Cover, document, clock, shown, anims, watch };
}
const anim = (o = {}) => ({ playState: 'running', paused: 0, played: 0,
  effect: { target: { inApp: o.inApp !== false }, getComputedTiming: () => ({ iterations: o.iterations === undefined ? Infinity : o.iterations }) },
  pause() { this.playState = 'paused'; this.paused++; }, play() { this.playState = 'running'; this.played++; } });

test('the page is looked at 4 times a second at most, however often the animations ask', () => {
  const c = makeCover();
  for (let i = 0; i < 120; i++) { c.clock.t += 2; c.Cover.is(); }   // 120 asks inside 240 ms
  assert.equal(c.document.looks, 1);
  c.clock.t += 300; assert.equal(c.Cover.is(), false); assert.equal(c.document.looks, 2);
  c.shown.on = true; assert.equal(c.Cover.is(), false, 'inside the same quarter of a second the last answer stands');
  c.clock.t += 300; assert.equal(c.Cover.is(), true);
});

test('behind a pop-up, only the looping animations of the page itself rest, and they pick up when it closes', () => {
  const glow = anim(), once = anim({ iterations: 1 }), inPopup = anim({ inApp: false }), gone = anim();
  const c = makeCover({ anims: [glow, once, inPopup, gone] });
  let woke = 0; c.Cover.onClear(() => { throw new Error('one listener failing'); }); c.Cover.onClear(() => { woke++; });
  assert.equal(c.Cover.is(), false);
  c.shown.on = true; c.clock.t += 300; assert.equal(c.Cover.is(), true);
  assert.equal(glow.playState, 'paused');
  assert.equal(once.playState, 'running', 'an animation that ends is never touched: the game may be waiting for it');
  assert.equal(inPopup.playState, 'running', 'what moves inside the pop-up itself keeps moving');
  gone.playState = 'idle';   // its element left the page while the pop-up was open
  c.shown.on = false; c.clock.t += 300; assert.equal(c.Cover.is(), false);
  assert.equal(glow.playState, 'running'); assert.equal(glow.played, 1);
  assert.equal(gone.played, 0, 'an animation whose element has left the page is not started again');
  assert.equal(woke, 1, 'and the other listeners still hear about it');
});

test('a glow that starts while the pop-up is open rests too, and wakes with the others', () => {
  const c = makeCover({ shown: { on: true } });
  assert.equal(c.Cover.is(), true);
  assert.equal(typeof c.document.on.animationstart, 'function', 'while covered, new animations are listened for');
  const fresh = anim(), short = anim({ iterations: 1 });
  c.document.on.animationstart({ target: { inApp: true, getAnimations: o => { assert.deepEqual(o, { subtree: true }, 'the glow layers are ::before layers'); return [fresh, short]; } } });
  assert.equal(fresh.playState, 'paused'); assert.equal(short.playState, 'running');
  const outside = anim();
  c.document.on.animationstart({ target: { inApp: false, getAnimations: () => [outside] } });
  assert.equal(outside.playState, 'running', "the pop-up's own animations are left alone");
  c.shown.on = false; c.clock.t += 300; assert.equal(c.Cover.is(), false);
  assert.equal(fresh.playState, 'running');
  assert.equal(c.document.on.animationstart, undefined, 'and once it closes nothing is listened for');
});

test('under reduced motion, when the snow and the home scene never ask, Cover keeps its own slow watch', () => {
  assert.equal(makeCover().watch.length, 0, 'with motion on, the snow asks and no extra timer runs');
  const glow = anim(), c = makeCover({ reduce: true, anims: [glow] });
  assert.equal(c.watch.length, 1); assert.equal(c.watch[0].ms, 500);
  c.shown.on = true; c.clock.t += 600; c.watch[0].fn();
  assert.equal(glow.playState, 'paused', 'a pulse that still loops under reduced motion rests behind the pop-up');
  c.document.hidden = true; c.shown.on = false; c.clock.t += 600; c.watch[0].fn();
  assert.equal(glow.playState, 'paused', 'a tab in the background is not looked at');
  c.document.hidden = false; c.watch[0].fn(); assert.equal(glow.playState, 'running');
});

test('an open pop-up is read from the markup alone, never by measuring the page', () => {
  assert.doesNotMatch(coverSrc, /getClientRects|getBoundingClientRect|getComputedStyle|offset(Width|Height|Parent)/, 'asking for a size makes the phone lay the page out again, several times a second');
});

test('every full-screen pop-up that hides the page is on the list, written the way it reads while open', () => {
  const rules = [...styles.matchAll(/([^{}]+)\{([^{}]*)\}/g)].map(m => [m[1].trim(), m[2]]);
  // A cover: a fixed, full-screen layer that takes taps and either blurs what is behind it or can't be seen through
  // (a see-through dark scrim with no blur, like the install sheet's, is not one: the snow still shows behind it).
  const hides = body => /backdrop-filter:blur/.test(body) || (/background:[^;]*#[0-9a-f]{3,6}/i.test(body) && !/background:[^;]*rgba\(/.test(body));
  const backdrops = [...new Set(rules.filter(([sel, body]) => /^\.[\w-]+$/.test(sel) && /position:fixed;inset:0/.test(body) && !/pointer-events:none/.test(body) && hides(body)).map(([sel]) => sel.slice(1)))];
  assert.ok(backdrops.length >= 13, `found ${backdrops.length} covers: ${backdrops}`);
  for (const cls of ['overlay', 'lk-rv', 'sg-map', 'shWrap']) assert.ok(backdrops.includes(cls), `${cls} was found`);
  assert.ok(!backdrops.includes('instSheet') && !backdrops.includes('rxOv'), 'see-through layers are not covers');
  const listed = OPEN.split(',');
  for (const cls of backdrops) {
    const own = rules.filter(([sel]) => new RegExp('^\\.' + cls + '(?![\\w-])').test(sel));
    const shownBy = own.map(([sel, body]) => (/display:\s*(?!none)[\w-]+/.test(body) ? new RegExp('^\\.' + cls + '\\.([\\w-]+)$').exec(sel) : null)).filter(Boolean).map(m => m[1]);
    const hiddenAttr = own.some(([sel, body]) => sel === `.${cls}[hidden]` && /display:\s*none/.test(body));
    const want = shownBy.length ? `.${cls}.${shownBy[0]}` : hiddenAttr ? `.${cls}:not([hidden])` : `.${cls}`;
    assert.ok(listed.includes(want), `${want} should be on Cover's list, so the snow and the glows rest behind it`);
  }
});

/* ---------- the snow ---------- */
function makeSnow({ dpr = 3, w = 390, h = 664, reduce = false, hidden = false, covered = false } = {}) {
  const env = { dpr, w, h, hidden, covered, timers: [], rafs: [], listeners: {}, docListeners: {}, calls: [], now: 0 };
  const cx = new Proxy({}, { get: (t, k) => (k in t ? t[k] : (...a) => { env.calls.push([k, ...a]); }), set: (t, k, v) => { t[k] = v; return true; } });
  const cv = { style: {}, getContext: () => cx };
  const body = pick('/* snowfall:', '\n})();').replace(/^\/\*[^\n]*\n/, '');
  const run = new Function('$', 'matchMedia', 'addEventListener', 'document', 'setTimeout', 'clearTimeout', 'requestAnimationFrame', 'cancelAnimationFrame', 'Cover', 'env',
    'with (env.globals) {\n' + body + '\n}');
  env.globals = { get innerWidth() { return env.w; }, get innerHeight() { return env.h; }, get devicePixelRatio() { return env.dpr; } };
  env.cv = cv;
  run(() => cv, () => ({ matches: reduce }), (ev, fn) => { env.listeners[ev] = fn; },
    { get hidden() { return env.hidden; }, addEventListener: (ev, fn) => { env.docListeners[ev] = fn; } },
    (fn, ms) => { env.timers.push({ fn, ms }); return env.timers.length; }, () => {},
    fn => { env.rafs.push(fn); return env.rafs.length; }, () => {}, { is: () => env.covered }, env);
  env.frame = ms => { const t = env.timers.pop(); t.fn(); env.now += ms; env.calls.length = 0; env.rafs.pop()(env.now); return t; };
  return env;
}

test('the snow canvas is at most twice the screen\'s own dots, and a still picture is there before anything moves', () => {
  const e = makeSnow({ dpr: 3 });
  assert.equal(e.cv.width, 780); assert.equal(e.cv.height, 1328);   // was 1170 x 1992 on a 3x phone
  assert.equal(makeSnow({ dpr: 1.5 }).cv.width, 585);
  assert.ok(e.calls.some(c => c[0] === 'fill'), 'the first picture is drawn at once');
});

test('about 30 pictures a second on any screen, every flake in one shape, at one falling speed', () => {
  const e = makeSnow();
  assert.equal(e.timers.length, 1); assert.equal(e.timers[0].ms, 26, 'the next frame is asked for at least 26 ms on');
  assert.equal(e.rafs.length, 0, 'no frame is asked for until then');
  e.frame(33.4);   // the first frame only sets the clock
  const t = e.frame(33.4);
  const of = k => e.calls.filter(c => c[0] === k).length;
  assert.equal(of('clearRect'), 1); assert.equal(of('beginPath'), 1); assert.equal(of('fill'), 1, 'one fill for all the flakes');
  assert.equal(of('arc'), 97, 'a quarter of the width in flakes, 120 at most');
  assert.equal(t.ms, 26);
  // speed: a flake falls v for every 60th of a second, so the same distance in a second at 60 or 120 pictures a second
  const arcsY = () => e.calls.filter(c => c[0] === 'arc').map(c => c[2]);
  const y0 = arcsY(); e.frame(33.334); const y1 = arcsY();
  const fell = y1.map((y, i) => y - y0[i]).filter(d => d > 0);
  assert.ok(fell.length > 90);
  for (const d of fell) assert.ok(d >= .3 * 2 - 1e-6 && d <= 1.4 * 2 + 1e-6, `two 60ths of a second of falling, got ${d}`);
  // a long gap (the tab was away) never makes the snow jump
  const ya = arcsY(); e.frame(5000); const yb = arcsY();
  assert.ok(yb.map((y, i) => y - ya[i]).filter(d => d > 0).every(d => d <= 1.4 * 6 + 1e-6));
});

test('the snow rests when nobody can see it', () => {
  const hidden = makeSnow({ hidden: true });
  assert.equal(hidden.timers.length, 0, 'tab in the background: nothing is scheduled');
  hidden.hidden = false; hidden.docListeners.visibilitychange();
  assert.equal(hidden.timers.length, 1, 'and it picks up when the tab is back');
  const still = makeSnow({ reduce: true });
  assert.equal(still.timers.length, 0, 'reduced motion: one still picture, no loop');
  assert.ok(still.calls.some(c => c[0] === 'fill'));
  const covered = makeSnow({ covered: true });
  assert.equal(covered.timers.length, 1); assert.equal(covered.timers[0].ms, 250, 'behind a pop-up it only looks again a little later');
  covered.timers.pop().fn(); assert.equal(covered.rafs.length, 0, 'and asks for no frame while it is covered');
  covered.covered = false; covered.timers.pop().fn();
  assert.equal(covered.timers[0].ms, 26, 'the pop-up closed: back to drawing');
});

test('the address bar sliding away keeps the flakes where they are; turning the phone deals them again', () => {
  const e = makeSnow(); e.frame(33.4); e.frame(33.4);
  const xs = () => e.calls.filter(c => c[0] === 'arc').map(c => c[1]);
  const before = xs();
  e.h = 720; e.calls.length = 0; e.listeners.resize();
  assert.equal(e.cv.height, 1440);
  assert.deepEqual(xs(), before, 'same flakes, same places');
  e.w = 720; e.calls.length = 0; e.listeners.resize();
  assert.equal(xs().length, 120); assert.notDeepEqual(xs().slice(0, 97), before);
});

/* ---------- the glows ---------- */
test('glows that loop in a battle only fade a ready-made layer, so the board is not repainted on every frame', () => {
  assert.match(styles, /@keyframes glowBeat\{50%\{opacity:1\}\}/);
  assert.match(styles, /\.slot\.ready::before,\.slot\.try::before\{content:"";position:absolute;inset:-2px;border-radius:inherit;pointer-events:none;opacity:0;animation:glowBeat 1\.2s ease-in-out infinite\}/);
  assert.match(styles, /\.slot\.try::before\{box-shadow:0 0 0 4px rgba\(156,240,184,\.55\),0 0 22px rgba\(156,240,184,\.8\);animation-duration:1\.1s\}/);
  assert.match(styles, /\.board\.teach \.cell\.open\[data-k="3,4"\]::before,\.board\.teach \.cell\.open\[data-k="4,3"\]::before\{[^}]*opacity:0;animation:glowBeat 1s ease-in-out infinite\}/);
  // reduced motion still switches each of them off
  assert.match(styles, /@media \(prefers-reduced-motion:reduce\)\{[^}]*\.slot\.ready::before[^}]*\{animation:none\}/);
  assert.match(styles, /@media \(prefers-reduced-motion:reduce\)\{[^}]*\.slot\.try::before\{animation:none\}\}/);
  assert.match(styles, /@media \(prefers-reduced-motion:reduce\)\{\.board\.teach \.cell\.open::before\{animation:none!important\}\}/);
});

test('no animation that loops for ever on the battle board or the weapon shelf changes anything but opacity and transform', () => {
  const frames = Object.fromEntries([...styles.matchAll(/@keyframes ([\w-]+)\s*\{((?:[^{}]*\{[^{}]*\})*)[^{}]*\}/g)].map(m => [m[1], m[2]]));
  const loops = [...styles.matchAll(/([^{}]+)\{[^{}]*animation:\s*([\w-]+)[^;{}]*\binfinite\b[^{}]*\}/g)].map(m => ({ sel: m[1].trim(), name: m[2] }));
  assert.ok(loops.length > 20, 'the looping animations were found');
  for (const { sel, name } of loops) {
    if (!/\.(slot|cell|board)\b/.test(sel)) continue;
    const props = new Set([...(frames[name] || '').matchAll(/[{;]\s*([a-z-]+)\s*:/g)].map(m => m[1]));
    for (const p of props) assert.ok(p === 'opacity' || p === 'transform', `${sel} loops "${name}", which changes ${p}: the phone repaints that patch of the board on every frame. Fade or move a ready-made layer instead.`);
  }
});

/* ---------- start-up and the home scene ---------- */
test('the home scene is painted once at start-up, in the player\'s own look', () => {
  assert.doesNotMatch(game, /\}\)\(\);\nHeroScene\.rebuild\(\);/, 'it is not painted in the stock look first');
  assert.match(game, /Cosmetics\.onChange\(e => \{ renderProfile\(\); if \(e\.type === 'equip' \|\| e\.type === 'grant'\) lockerLook\(\); \}\);\nlockerLook\(\);/);
  assert.match(game, /setLook\(o\) \{ look = \{ \.\.\.look, \.\.\.\(o \|\| \{\}\) \}; rebuild\(\); \},/);
});

test('the home scene rests behind a pop-up and when it is scrolled out of sight', () => {
  assert.match(game, /const live = \(\) => ok && inView && !document\.hidden && !\$\('lobby'\)\.hidden && !reduce && !Cover\.is\(\);/);
  assert.match(game, /Cover\.onClear\(wake\);/);
  assert.match(game, /new IntersectionObserver\(es => \{ inView = es\[es\.length - 1\]\.isIntersecting; if \(inView\) wake\(\); \}\)\.observe\(stage\);/);
});
