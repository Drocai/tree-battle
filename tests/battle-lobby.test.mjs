// Battle anyone in the game (Dec 8): TAKE ME TO BATTLE replaces DARE A FRIEND. It opens one battle screen with
// the holiday pick, battles sent to this player, players they've battled, find a player by name, a link for
// anyone, and Frasty. The database side is tested in tests/sql/battle-lobby.test.sql.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const game = readFileSync(new URL('../public/index.html', import.meta.url), 'utf8');
const swSrc = readFileSync(new URL('../public/sw.js', import.meta.url), 'utf8');
const pick = (startMark, endMark) => {
  const s = game.indexOf(startMark);
  assert.ok(s > 0, `${startMark} is in the game file`);
  return game.slice(s, game.indexOf(endMark, s) + endMark.length);
};
const lobby = pick('var Lobby = (() => {', '\n})();');

test('one plain way into a battle: TAKE ME TO BATTLE, with the holiday pick inside it', () => {
  assert.match(game, /id="btnCreate" type="button">.*<b>TAKE ME TO BATTLE<\/b>/);
  assert.doesNotMatch(game, /DARE A FRIEND/, 'no button says dare any more');
  assert.doesNotMatch(game, /id="holiPickHome"/, 'the pick moved off the home screen');
  const sheet = pick('<div class="overlay" id="battleSheet"', '<div class="overlay" id="dareName"');
  assert.match(sheet, /class="holiPick" id="holiPickBattle"/);
  for (const id of ['bsIn', 'bsFind', 'bsPlayers', 'bsOpenMe', 'bsLink', 'bsFrasty', 'bsClose']) assert.match(sheet, new RegExp(`id="${id}"`), id);
  assert.match(game, /\$\('btnCreate'\)\.onclick = \(\) => \{ if \(handOff\('dare', null, \(\) => Lobby\.open\(\)\)\) return; Lobby\.open\(\); \};/);
  assert.match(game, /if \(h\.go === 'dare'\) \{ if \(h\.t\) startDare\(h\.t\); else Lobby\.open\(\); \}/, 'the itch hand-off lands on the battle screen too');
  assert.match(game, /#battleSheet\.show/, 'the battle screen counts as busy for keyboard play');
});

test('READY on a battle for a picked player sends it to them; the link maker is the fallback', () => {
  assert.match(game, /if \(game\.challengeTo\) await Lobby\.send\(game\); else openMaker\(\);/);
  const send = pick('  async function send(g) {', '\n  }\n');
  assert.match(send, /Profile\.call\('tree_challenge', \{ p_code: g\.match\.code, p_seat_token: g\.token, p_tag: to\.tag \|\| null, p_via: to\.via \|\| null \}\)/);
  assert.match(send, /if \(game === g\) markInviteSent\(\);/, 'it counts as sent, so home and RESUME say waiting');
  assert.match(send, /g\.inviteSent = true;[\s\S]{0,160}g\.save\(\);/, 'also when the player went home while it was sending');
  assert.match(send, /catch \(e\) \{[\s\S]*openMaker\(\);/, 'a refused send opens the link maker, so the decorated battle is never stuck');
  assert.match(game, /async function makeDare\(tree, to\) \{[\s\S]{0,260}if \(to && to\.name\) \{ g\.challengeTo = to; g\.vsName = to\.name; \}/);
  assert.match(game, /\|\| game\.vsName \|\| \(isNewDare\(\) \? 'New battle' : 'Waiting…'\)/, 'the decorate screen names who it is for');
});

test('every name from another player goes through the kindness check, and the list is escaped', () => {
  assert.match(lobby, /const nm = v => Kind\.name\(String\(v \|\| ''\), ''\);/);
  assert.match(lobby, /asks = \(\(r && r\.in\) \|\| \[\]\)\.filter\(x => x && x\.code && nm\(x\.from\)\)/);
  assert.match(lobby, /const name = nm\(p\.name\); if \(!name\) return '';/);
  // Everything written into the page from the server goes through esc().
  for (const m of lobby.matchAll(/\$\{([^}]+)\}/g)) {
    const e = m[1].trim();
    if (/^(esc\(|asks\.length|lvl\(|Math\.floor|\(p\.wins|ago\(|data|act|q \?|line|name|g\.vsName|to\.name|r\.to|e\.|x\.from|n\b)/.test(e) || /plainErr/.test(e)) continue;
    assert.fail(`unescaped value in the battle screen: \${${e}}`);
  }
});

test('battles sent to this player show on home, in My Battles and on the MY BATTLES button', () => {
  assert.match(game, /<div class="chalBan" id="chalBan" role="status" aria-live="polite" hidden><\/div>/);
  assert.match(game, /asks\.length === 1 \? `MY BATTLES: \$\{asks\[0\]\.from\} WANTS TO BATTLE`/);
  assert.match(game, /list\.innerHTML = asks \+ mbRows\.map/);
  assert.match(game, /if \(r\.k === 'waiting' && r\.to\) return `Sent to \$\{r\.to\.to\}\. Waiting for them to take it`;/);
  // Taking one opens it exactly like the invite link would.
  const take = pick('  async function take(code) {', '\n  }\n');
  assert.match(take, /Profile\.call\('tree_challenge_answer', \{ p_code: code, p_yes: true \}\)/);
  assert.match(take, /openInvite\(code\);/);
});

test('the push notification for a battle sent to a player reads right and opens My Battles', () => {
  assert.match(swSrc, /case 'challenge': return \{ title: `\$\{who\} wants to battle you!`, body: 'Tap to take them on\.', \.\.\.battles \};/);
  assert.match(swSrc, /case 'dare': return \{ title: `\$\{who\} is in!`/);
});

test('whoever gets an invite picks how they battle on the accept card, and sees the friend\'s pick', () => {
  assert.match(game, /<div class="ivTheirs" id="ivTheirs" hidden><\/div><div class="holiPick" id="holiPickIv" role="radiogroup" aria-label="Pick how you battle">/);
  // No automatic accept for players with a saved name: the card (and its pick) always shows.
  assert.match(game, /if \(saved && api\.autoAccept === true\)/);
  assert.match(game, /function ivShowTheirs\(from, th\) \{/);
  assert.match(game, /ivShowTheirs\(from, info && info\.theme\);\n  \$\('ivAccept'\)\.classList\.remove\('ivHide'\);/, 'the opening show path');
  assert.match(game, /ivShowTheirs\(c\.from, c\.info && c\.info\.theme\)/, 'the quick path');
  const mig = readFileSync(new URL('../supabase/migrations/20261213000000_battle_lobby.sql', import.meta.url), 'utf8');
  assert.match(mig, /'open', m\.b_name is null and m\.over is null, 'theme', m\.a_theme\);/, 'the invite peek carries the sender\'s pick');
});
