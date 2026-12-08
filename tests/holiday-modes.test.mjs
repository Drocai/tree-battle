// Holiday modes (Dec 2026): each player battles with a Christmas tree, Hanukkah or Kwanzaa.
// Pure pieces of public/index.html and the generated card art copy, run in Node.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const game = readFileSync(new URL('../public/index.html', import.meta.url), 'utf8');
const pick = (startMark, endMark) => {
  const s = game.indexOf(startMark);
  assert.ok(s > 0, `${startMark} is in the game file`);
  return game.slice(s, game.indexOf(endMark, s) + endMark.length);
};
const HOLIDAY_SRC = pick('/* HOLIDAY:BEGIN */', '/* HOLIDAY:END */');
const Holiday = new Function(HOLIDAY_SRC + '\nreturn Holiday;')();
const at = (y, m, d) => new Date(y, m - 1, d, 12);   // local noon on a calendar date

test('Hanukkah 2026: night 1 on Dec 4 through night 8 on Dec 11, all 8 on the last day, nothing outside', () => {
  assert.equal(Holiday.hanukkahNight(at(2026, 12, 3)), 0);
  for (let d = 4; d <= 11; d++) assert.equal(Holiday.hanukkahNight(at(2026, 12, d)), d - 3, `Dec ${d}`);
  assert.equal(Holiday.hanukkahNight(at(2026, 12, 5)), 2, 'Dec 5 is the second night');
  assert.equal(Holiday.hanukkahNight(at(2026, 12, 12)), 8, 'the last day keeps all eight');
  assert.equal(Holiday.hanukkahNight(at(2026, 12, 13)), 0);
  // Late evening and early morning are still the same local date.
  assert.equal(Holiday.hanukkahNight(new Date(2026, 11, 6, 23, 59)), 3);
  assert.equal(Holiday.hanukkahNight(new Date(2026, 11, 6, 0, 1)), 3);
  // Years whose dates were not checked never light a candle.
  assert.equal(Holiday.hanukkahNight(at(2025, 12, 5)), 0);
  assert.equal(Holiday.hanukkahNight(at(2027, 1, 1)), 0);
});

test('the menorah burns the shamash and n candles set in from the right; never more than 8', () => {
  assert.deepEqual(Holiday.menorahLit(0), []);
  assert.deepEqual(Holiday.menorahLit(1), [7]);
  assert.deepEqual(Holiday.menorahLit(2), [7, 6]);
  assert.deepEqual(Holiday.menorahLit(8), [7, 6, 5, 4, 3, 2, 1, 0]);
  assert.equal(Holiday.menorahLit(12).length, 8);
});

test('Kwanzaa: Dec 26 to Jan 1, the black candle first, then red left and green right from the outside in', () => {
  assert.equal(Holiday.kwanzaaDay(at(2026, 12, 25)), 0);
  assert.equal(Holiday.kwanzaaDay(at(2026, 12, 26)), 1);
  assert.equal(Holiday.kwanzaaDay(at(2026, 12, 31)), 6);
  assert.equal(Holiday.kwanzaaDay(at(2027, 1, 1)), 7);
  assert.equal(Holiday.kwanzaaDay(at(2027, 1, 2)), 0);
  assert.deepEqual(Holiday.KINARA_COLORS, ['red', 'red', 'red', 'black', 'green', 'green', 'green']);
  assert.deepEqual(Holiday.kinaraLit(1).map(i => Holiday.KINARA_COLORS[i]), ['black']);
  assert.deepEqual(Holiday.kinaraLit(3).map(i => Holiday.KINARA_COLORS[i]), ['black', 'red', 'green']);
  assert.deepEqual([...Holiday.kinaraLit(7)].sort(), [0, 1, 2, 3, 4, 5, 6]);
  // black first, then outside in: red far left, green far right, and so on toward the center
  assert.deepEqual(Holiday.kinaraLit(7), [3, 0, 6, 1, 5, 2, 4]);
  // each day's new candle matches its principle's color (red: days 2, 4, 6; green: days 3, 5, 7)
  assert.deepEqual(Holiday.KINARA_ORDER.map(i => Holiday.KINARA_COLORS[i]), ['black', 'red', 'green', 'red', 'green', 'red', 'green']);
  assert.deepEqual(Holiday.PRINCIPLES.map(p => p[0]), ['Umoja', 'Kujichagulia', 'Ujima', 'Ujamaa', 'Nia', 'Kuumba', 'Imani']);
  assert.equal(Holiday.caption('kwanzaa', at(2026, 12, 28)).small, 'Ujima');
  assert.equal(Holiday.caption('hanukkah', at(2026, 12, 5)).big, 'Night 2');
  assert.equal(Holiday.caption('tree', at(2026, 12, 5)), null, 'a tree has no shelf');
});

test('anything that is not one of the three themes is a tree', () => {
  for (const v of [undefined, null, '', 'TREE', 'diwali', 'toString', '__proto__', 'constructor', 7, {}, []]) assert.equal(Holiday.themeOf(v), 'tree', String(v));
  for (const v of ['tree', 'hanukkah', 'kwanzaa']) assert.equal(Holiday.themeOf(v), v);
  assert.equal(Holiday.pieceName('orn', 'toString'), 'Ornament');
});

test('only names change: Hanukkah and Kwanzaa pieces, the same four piece types, sizes and counts', () => {
  const names = t => ['top', 'lig', 'gar', 'orn'].map(k => Holiday.pieceName(k, t));
  assert.deepEqual(names('tree'), ['Star Topper', 'Lights', 'Garland', 'Ornament']);
  assert.deepEqual(names('hanukkah'), ['Hanukkah Lights', 'Latke Platter', 'Sufganiyot', 'Dreidel']);
  assert.deepEqual(names('kwanzaa'), ['Kente Garland', 'Fruit Basket', 'Corn', 'Gift']);
  // The rules the server mirrors are untouched.
  assert.match(game, /const PIECES = \{\n  top: \{ len: 4, name: 'Star Topper', count: 1 \},\n  lig: \{ len: 3, name: 'Lights',      count: 1 \},\n  gar: \{ len: 2, name: 'Garland',     count: 1 \},\n  orn: \{ len: 1, name: 'Ornament',    count: 5 \},\n\};/);
  assert.match(game, /const ORDER = \['top', 'lig', 'gar', 'orn'\];/);
  assert.match(game, /const BOARD_CELLS = ORDER\.reduce\(\(s, t\) => s \+ PIECES\[t\]\.len \* PIECES\[t\]\.count, 0\); \/\/ 14/);
});

test('Santa Strike is a Maccabee Strike or a Harambee Strike outside Christmas; the weapon itself is the same', () => {
  assert.equal(Holiday.strikeName('tree'), 'Santa Strike');
  assert.equal(Holiday.strikeName('hanukkah'), 'Maccabee Strike');
  assert.equal(Holiday.strikeName('kwanzaa'), 'Harambee Strike');
  assert.equal(Holiday.strikeName('nonsense'), 'Santa Strike');
  for (const t of Holiday.LIST) assert.equal(Holiday.weaponName('santa', t), Holiday.strikeName(t));
  const w = pick('const WEAPONS = {', '\n};');
  assert.match(w, /santa: +\{ start: 0, +get name\(\) \{ return ownWeapon\('santa'\)\.name; \}/);
});

test('the candle calendars: one candle a night, lit once, only on its own night', () => {
  const h = Holiday.calendar('h', at(2026, 12, 5), []);
  assert.equal(h.count, 8); assert.equal(h.tonight, 2);
  assert.deepEqual(h.days.map(d => d.state), ['missed', 'tonight', 'soon', 'soon', 'soon', 'soon', 'soon', 'soon']);
  assert.deepEqual(h.days.map(d => d.date), ['Dec 4', 'Dec 5', 'Dec 6', 'Dec 7', 'Dec 8', 'Dec 9', 'Dec 10', 'Dec 11']);
  assert.equal(h.days[1].id, 'h2026-2');
  const lit = Holiday.calendar('h', at(2026, 12, 5), ['h2026-1', 'h2026-2']);
  assert.deepEqual(lit.days.slice(0, 3).map(d => d.state), ['lit', 'lit', 'soon'], 'lit stays lit, nothing is ready twice');
  const last = Holiday.calendar('h', at(2026, 12, 12), []);
  assert.equal(last.tonight, 0); assert.ok(last.days.every(d => d.state === 'missed'), 'nothing to light on the last day');
  assert.equal(Holiday.calendar('h', at(2026, 12, 20), []), null, 'no Hanukkah calendar after Hanukkah');
  const k = Holiday.calendar('k', at(2027, 1, 1), ['k2026-6']);
  assert.equal(k.tonight, 7); assert.equal(k.days[6].id, 'k2026-7', 'Jan 1 belongs to the Kwanzaa that began Dec 26, 2026');
  assert.equal(k.days[6].state, 'tonight'); assert.equal(k.days[5].state, 'lit'); assert.equal(k.days[0].state, 'missed');
  assert.deepEqual(Holiday.calendarsOn(at(2026, 12, 5)), ['h']);
  assert.deepEqual(Holiday.calendarsOn(at(2026, 12, 27)), ['k']);
  assert.deepEqual(Holiday.calendarsOn(at(2026, 12, 20)), []);
  // Rewards are power-ups the game already has (the same kind the advent doors give), no new currency.
  for (const w of [...Holiday.REWARDS.h, ...Holiday.REWARDS.k]) assert.ok(['tinsel', 'wreath', 'firework', 'blaster', 'santa'].includes(w), w);
  assert.match(game, /Loadout\.add\(x\.reward, 1\)/);
});

test('the menorah and the kinara sit on their own shelf beside each board, never inside a board', () => {
  for (const [shelf, box] of [['holiDec', 'decBox'], ['holiOpp', 'oppBox'], ['holiMine', 'mineBox']]) {
    const i = game.indexOf(`<div class="holi" id="${shelf}" hidden></div>`), b = game.indexOf(`id="${box}"`);
    assert.ok(i > 0 && b > 0, shelf);
    // From inside the board box's opening tag to the shelf: one more </div> than <div>, so the box has closed first.
    const between = game.slice(b, i);
    assert.equal((between.match(/<\/div>/g) || []).length, (between.match(/<div\b/g) || []).length + 1, `${shelf} comes after ${box} has closed`);
  }
  assert.match(game, /\.holi\{grid-column:2;[^}]*pointer-events:none/, 'nobody can tap the shelf');
  // Board backdrops are scenery only: no menorah or kinara is drawn under the grid.
  const art = pick('  function hanukkahRoom(seed = 7) {', '\n  }\n') + pick('  function kwanzaaRoom(seed = 7) {', '\n  }\n');
  assert.doesNotMatch(art, /menorah\(|kinara\(/);
});

test('the server card art copy draws every holiday picture cleanly', async () => {
  const { Art } = await import(new URL('../supabase/functions/tree-result-card/art.js', import.meta.url));
  const pics = [];
  for (const th of ['hanukkah', 'kwanzaa']) {
    for (const [t, len] of [['top', 4], ['lig', 3], ['gar', 2], ['orn', 1]]) for (const v of [false, true]) pics.push(Art.piece(t, len, v, 2, th));
    for (const t of ['top', 'lig', 'gar', 'orn']) pics.push(Art.hitSprite(t, 1, th), Art.pickerIcon(t, th));
    pics.push(Art.backdrop(th, 7));
  }
  for (let n = 0; n <= 8; n++) pics.push(Art.menorah(n));
  for (let n = 0; n <= 7; n++) pics.push(Art.kinara(n));
  for (const s of pics) {
    assert.doesNotMatch(s, /NaN|undefined|\[object/);
    assert.equal((s.match(/<svg/g) || []).length, (s.match(/<\/svg>/g) || []).length);
  }
  const flames = s => (s.match(/class="hkFl"/g) || []).length;
  assert.equal(flames(Art.menorah(0)), 0, 'outside Hanukkah nothing burns');
  assert.equal(flames(Art.menorah(2)), 3, 'night 2: the shamash and two candles');
  assert.equal(flames(Art.menorah(8)), 9);
  assert.equal(flames(Art.kinara(3)), 3);
  // A tree still draws exactly as before.
  assert.equal(Art.piece('orn', 1, false, 0), Art.piece('orn', 1, false, 0, 'tree'));
  assert.equal(Art.backdrop('tree', 7), Art.richTree(7, { bare: true }));
});

test('kind words: no Hebrew text, and none of the words the owner never uses', () => {
  assert.doesNotMatch(game, /[֐-׿]/, 'no Hebrew text anywhere in the game');
  const ours = HOLIDAY_SRC + pick('/* ---------- holiday modes: how each player battles', 'applyThemes(); Lights.card();') + pick('  /* ---------- holiday modes: Hanukkah and Kwanzaa art ---------- */', '  function setPalette(cols)');
  assert.doesNotMatch(ours, /glitch|echo|void/i);
  assert.doesNotMatch(ours, /\$\d|price|buy now|purchase/i, 'everything is free');
});

test('candles lit sync as a union, the candle card counts as an open dialog, and a newer pick is saved after an in-flight one', () => {
  const g = readFileSync(new URL('../public/index.html', import.meta.url), 'utf8');
  assert.match(g, /Profile\.rules\.union\.push\('wDays', 'seenUnl', 'usedW', 'lit', 'counted'\)/);
  assert.match(g, /#myBattles\.show, #lightsOv\.show,/);
});

test('READY waits for the battle look to save, including a newer pick made while a save is on its way', async () => {
  const g = readFileSync(new URL('../public/index.html', import.meta.url), 'utf8');
  const s0 = g.indexOf('  pushTheme() {'), s1 = g.indexOf('  async takeTurn(target, action) {', s0);
  let pick = 'hanukkah';
  const G = new Function('themeNow', `return class { ${g.slice(s0, s1)} };`)(() => pick);
  const calls = [];
  const rg = new G();
  Object.assign(rg, { seat: 'B', token: 't', draftName: null, match: { code: 'C', a_ready: true, b_ready: false, b_theme: null },
    accept(r) { this.match = r; return true; }, emit() {},
    async rpc(fn, a) { calls.push(a.p_theme); await new Promise(r => setTimeout(r, 5)); return { ...this.match, b_theme: a.p_theme }; } });
  const first = rg.pushTheme();
  pick = 'kwanzaa';                       // switched while the first save is on its way
  assert.equal(rg.pushTheme(), first, 'a second call shares the save already running');
  await first;
  assert.deepEqual(calls, ['hanukkah', 'kwanzaa'], 'the newest pick is saved before the promise settles');
  assert.equal(rg.match.b_theme, 'kwanzaa');
  rg.match = { ...rg.match, b_ready: true }; pick = 'tree';
  await rg.pushTheme();
  assert.deepEqual(calls, ['hanukkah', 'kwanzaa'], 'a battle under way is never sent a new look');
  assert.match(g, /try \{ await this\.pushTheme\(\); \} catch \(e\) \{ console\.warn\('TB theme before ready', e\); \}\n    this\.accept\(await this\.rpc\('tree_ready_up'/);
  assert.match(g, /try \{ await g\.pushTheme\(\); \} catch \(e\) \{ console\.warn\('Studio: theme before ready', e\); \}\n    g\.accept\(await g\.rpc\('tree_ready_up'/);
});

test('a battle under way keeps the look it started with; a new pick applies from the next battle', () => {
  const g = readFileSync(new URL('../public/index.html', import.meta.url), 'utf8');
  const src = g.slice(g.indexOf('function myTheme() {'), g.indexOf('\n}\n', g.indexOf('function myTheme() {')) + 3);
  const Holiday = { themeOf: t => (['tree', 'hanukkah', 'kwanzaa'].includes(t) ? t : 'tree') };
  const run = (game, pick) => new Function('game', 'themeNow', 'Holiday', src + 'return myTheme();')(game, () => pick, Holiday);
  assert.equal(run(null, 'hanukkah'), 'hanukkah', 'Frasty and the lobby follow the pick');
  assert.equal(run({ kind: 'online', seat: 'A', match: { a_ready: false, b_ready: false } }, 'kwanzaa'), 'kwanzaa', 'setting up a battle follows the pick');
  assert.equal(run({ kind: 'online', seat: 'A', match: { a_ready: true, b_ready: true } }, 'hanukkah'), 'tree', 'a battle that started with no pick saved stays a tree');
  assert.equal(run({ kind: 'online', seat: 'B', match: { a_ready: true, b_ready: true, b_theme: 'hanukkah' } }, 'tree'), 'hanukkah', 'a started battle keeps its saved pick');
  assert.match(g, /if \(m\.a_ready && m\.b_ready\) return;   \/\/ a battle under way keeps the look it started with/);
  assert.match(g, /\$\('lightsDone'\)\.focus\(\);   \/\/ the lit candle's button was redrawn/);
});
