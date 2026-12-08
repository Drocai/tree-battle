// Holiday weapons (Dec 2026): a Hanukkah or Kwanzaa player battles with their own weapons, not a Christmas tree's.
// Only names, words, pictures and sounds change. Slots, counts, areas, rules and the moves sent to the server
// (tree_take_turn's p_action) are the same for every look. Pure pieces of public/index.html, run in Node.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const game = readFileSync(new URL('../public/index.html', import.meta.url), 'utf8');
const pick = (startMark, endMark) => {
  const s = game.indexOf(startMark);
  assert.ok(s > 0, `${startMark} is in the game file`);
  return game.slice(s, game.indexOf(endMark, s) + endMark.length);
};
const Holiday = new Function(pick('/* HOLIDAY:BEGIN */', '/* HOLIDAY:END */') + '\nreturn Holiday;')();
const KEYS = ['snowball', 'tinsel', 'wreath', 'firework', 'santa', 'blaster'];

// The rules block (weapons table, order, areas) run with a chosen look for "this player".
function rules(look) {
  const src = pick('const WEAPONS = {', "const AREA_WEAPONS = ['firework', 'wreath', 'blaster'];");
  return new Function('Holiday', 'myTheme', 'themeNow', src + '\nreturn { WEAPONS, WEAPON_ORDER, AREA_WEAPONS, ownWeapon };')(Holiday, () => look, () => look);
}

test('every look has a full set: a name, a tip and card words for every weapon slot', () => {
  assert.deepEqual(Object.keys(Holiday.KIT), Holiday.LIST);
  for (const t of Holiday.LIST) {
    assert.deepEqual(Object.keys(Holiday.KIT[t]), KEYS, `${t} covers every slot, in order`);
    for (const w of KEYS) {
      const W = Holiday.weapon(w, t);
      for (const f of ['name', 'tip', 'kit']) assert.ok(typeof W[f] === 'string' && W[f].length > 2, `${t} ${w} ${f}`);
    }
    assert.match(Holiday.weapon('snowball', t).one, /^an? /, `${t} plain throw reads in a sentence`);
    for (const f of ['cry', 'ready', 'called', 'need', 'lose', 'gift']) assert.ok(Holiday.calls(t)[f], `${t} ${f}`);
    const names = KEYS.map(w => Holiday.weaponName(w, t));
    assert.equal(new Set(names).size, KEYS.length, `${t} names are all different`);
  }
});

test('the Christmas tree keeps its kit exactly as it was', () => {
  assert.deepEqual(KEYS.map(w => Holiday.weaponName(w, 'tree')), ['Snowball', 'Tinsel Whip', 'Wreath Toss', 'Firework', 'Santa Strike', 'Snowball Blaster']);
  assert.equal(Holiday.weapon('tinsel', 'tree').tip, 'If it hits, it also knocks the decorations touching that spot.');
  assert.equal(Holiday.weapon('firework', 'tree').tip, 'Blasts a 3×3 area.');
  assert.equal(Holiday.weapon('santa', 'tree').kit, 'Land 3 hits in a row to call Santa. A hit knocks off the whole decoration.');
  assert.equal(Holiday.calls('tree').need, 'Land 3 hits in a row to call Santa.');
  assert.equal(Holiday.calls('tree').lose, 'SNOWED UNDER!');
  assert.equal(Holiday.calls('tree').gift, 'Snowballs, Tinsel, Wreath, Firework and a Snowball Blaster each. Land 3 hits in a row to call Santa.');
  // anything unknown battles as a tree; an unknown weapon reads blank, never another theme's
  for (const t of [undefined, 'diwali', '__proto__', 'toString']) assert.equal(Holiday.weaponName('tinsel', t), 'Tinsel Whip');
  assert.equal(Holiday.weaponName('constructor', 'hanukkah'), '');
  assert.equal(Holiday.weaponName('toString', 'kwanzaa'), '');
});

test('Hanukkah throws dreidels, gelt and treats; Kwanzaa throws the harvest and the celebration', () => {
  assert.deepEqual(KEYS.map(w => Holiday.weaponName(w, 'hanukkah')), ['Gelt Coin', 'Dreidel Spin', 'Sufganiyah Splat', 'Latke Sizzle', 'Maccabee Strike', 'Gelt Blaster']);
  assert.deepEqual(KEYS.map(w => Holiday.weaponName(w, 'kwanzaa')), ['Ear of Corn', 'Kente Ribbon', 'Harvest Basket', 'Djembe Boom', 'Harambee Strike', 'Corn Blaster']);
  assert.equal(Holiday.calls('kwanzaa').cry, 'HARAMBEE!');
  // What is never thrown: the menorah and its candles, the kinara, its candles and the unity cup.
  for (const t of ['hanukkah', 'kwanzaa']) {
    const words = JSON.stringify(Holiday.KIT[t]) + JSON.stringify(Holiday.calls(t));
    assert.doesNotMatch(words, /menorah|hanukkiyah|candle|kinara|mishumaa|kikombe|unity cup/i, t);
  }
});

test('stats are identical for every look: same start counts, same order, same areas', () => {
  const looks = Holiday.LIST.map(rules);
  for (const r of looks) {
    assert.deepEqual(Object.keys(r.WEAPONS), KEYS);
    assert.deepEqual(KEYS.map(w => r.WEAPONS[w].start), [null, 2, 1, 1, 0, 0]);
    assert.deepEqual(r.WEAPON_ORDER, KEYS);
    assert.deepEqual(r.AREA_WEAPONS, ['firework', 'wreath', 'blaster']);
  }
  // only the name and tip follow the look
  assert.equal(looks[0].WEAPONS.tinsel.name, 'Tinsel Whip');
  assert.equal(looks[1].WEAPONS.tinsel.name, 'Dreidel Spin');
  assert.equal(looks[2].WEAPONS.tinsel.name, 'Kente Ribbon');
  assert.equal(looks[1].WEAPONS.blaster.tip, 'Fires 3 gelt coins across a row: the spot and one each side.');
  // the rules the server mirrors read only the keys and the counts
  const applyTurn = pick('function applyTurn(', '\n}\n');
  assert.doesNotMatch(applyTurn.replace(/throw new Error\([^\n]*\)/g, ''), /\.name|\.tip|Holiday/);
});

test('the moves sent to the server are the weapon keys, never a name', () => {
  assert.match(game, /this\.rpc\('tree_take_turn', \{ p_code: this\.match\.code, p_token: this\.token, p_target: target, p_action: action \}\)/);
  // a slot's key is its data-w, and that key is what a tap picks as the next move
  assert.match(game, /data-w="\$\{w\}" role="button"/);
  assert.match(game, /nextAction = nextAction === w \? 'snowball' : w;/);
  // no look's name is ever a move
  for (const t of Holiday.LIST) for (const w of KEYS) assert.ok(!KEYS.includes(Holiday.weaponName(w, t)), `${t} ${w}`);
  // no server or database change rides along
  assert.doesNotMatch(game, /p_action: (?:Holiday|W\.name|WEAPONS\[)/);
});

test('each player sees their own look; the other player\'s throws are named in theirs', () => {
  const fx = pick('function playFx(box, shots, mine, streak) {', '\n}\n');
  assert.match(fx, /const throwerTheme = mine \? myTheme\(\) : oppTheme\(game && game\.match\)/);
  assert.match(fx, /Holiday\.calls\(throwerTheme\), wName = Holiday\.weaponName\(a, throwerTheme\)/);
  for (const a of ['Art.snowball(throwerTheme)', 'Art.firework(throwerTheme)', 'Art.tinselBolt(throwerTheme)', "Art.weaponIcon('wreath', throwerTheme)", 'Art.superFly(throwerTheme)']) assert.ok(fx.includes(a), a);
  const slots = pick('function renderWeapons(m, myTurn) {', '\n}\n');
  assert.match(slots, /mt = myTheme\(\), wl = w => Holiday\.weapon\(w, mt\)/);
  assert.match(slots, /Art\.weaponIcon\(w, mt\)/);
  assert.doesNotMatch(slots, /WEAPONS\[[^\]]+\]\.(name|tip)/);
  const kit = pick('function showKit() {', '\n}\n');
  assert.match(kit, /Art\.weaponIcon\(w, mt\)/);
  assert.match(kit, /W\.kit/);
});

test('kind words: none of the words the owner never uses, the computer player is Frasty, nothing to buy', () => {
  const ours = pick('  const KIT = {', '  const calls = theme =>') + pick('  /* ---------- holiday modes: each look\'s own weapons ---------- */', '  function setPalette(cols)') + readFileSync(new URL(import.meta.url), 'utf8');
  assert.doesNotMatch(ours, new RegExp(['gli' + 'tch', 'ec' + 'ho', 'vo' + 'id'].join('|'), 'i'));
  assert.doesNotMatch(JSON.stringify(Holiday.KIT) + JSON.stringify(Holiday.CALLS), /\$\d|price|buy|purchase|Frosty\b/i);
});
