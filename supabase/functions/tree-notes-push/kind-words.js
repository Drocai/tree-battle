// Kind words: the filter for names and dare notes that other players will see.
// Kids play Tree Battle, and anyone with a dare code can read the note, so the game checks
// every name and note it shows from someone else, and the link previews do the same.
//
// The block between the KIND-WORDS markers is copied byte for byte into public/index.html
// (the game is one file with no build step). tests/kind-words.test.mjs fails if the copies differ.
//
// How it works:
//   1. Lower-case the text and undo common look-alike spellings (sh1t, $hit, @ss).
//   2. ROOTS are checked inside the text with every space and symbol removed, so F U C K and
//      fuuuck are caught. Only roots that almost never sit inside an ordinary word go here.
//   3. WORDS are checked as whole words only, because they hide inside ordinary words
//      (class, grape, Hancock, Dickens). Stretched spellings (assss) still count.
// It is a first line, not a guarantee: a determined person can spell around any list.
/* KIND-WORDS:BEGIN */
const Kind = (() => {
  const LEET = { '0': 'o', '1': 'i', '!': 'i', '|': 'i', '3': 'e', '4': 'a', '@': 'a', '5': 's', '$': 's', '7': 't', '8': 'b', '9': 'g' };
  const ROOTS = [/f+u+c+k/, /f+u+k+(?!u)/, /s+h+i+t(?!a+k)/, /b+i+t+c+h/, /w+h+o+r+e/, /s+l+u+t/, /f+a+g+o+t/, /f+a+g{2,}/,
    /n+i+g{2,}/, /p+u+s{2,}y/, /d+i+l+d+o/, /p+o+r+n/, /r+e+t+a+r+d/, /h+i+t+l+e+r/, /b+o{2,}b/, /p+a?e+d+o+p+h+i+l/,
    /a+s+s+h+o+l+e/, /d+o+u+c+h+e/, /b+a+s+t+a+r+d/, /w+e+t+b+a+c+k/, /t+r+a+n+n+y/, /k+i+l+l+y+o+u+r+s+e+l+f/,
    /j+i+z+z/, /w+a+n+k+e+r/, /c+u+n+t+s?$/, /^c+u+n+t/, /d+u+m+b+a+s{2,}/, /m+o+l+e+s+t/, /d+i+c+k+(?:s|h+e+a+d)?$/];
  // Whole words, spelled the usual way. A word typed with stretched letters (asssss, kiiilll) is
  // squeezed and compared squeezed, but only when it was stretched, so "as" and "Bob" stay fine.
  const WORDS = new Set(['ass', 'arse', 'asses', 'dick', 'dicks', 'cock', 'cocks', 'penis', 'vagina', 'tits', 'titty',
    'titties', 'sex', 'sexy', 'cum', 'anal', 'rape', 'rapist', 'raped', 'nazi', 'nazis', 'kike', 'spic', 'chink', 'gook',
    'kys', 'twat', 'prick', 'wank', 'piss', 'thot', 'nude', 'nudes', 'naked', 'horny', 'damn', 'hell', 'pedo', 'pedos']);
  const squeeze = w => w.replace(/(.)\1+/g, '$1');
  const SQUEEZED = new Set([...WORDS].map(squeeze));
  function fold(s) {
    let t = String(s == null ? '' : s).toLowerCase();
    try { t = t.normalize('NFKD').replace(/[\u0300-\u036f]/g, ''); } catch (e) { console.warn('Kind: normalize unavailable', e); }
    return t.replace(/[0-9!|@$]/g, ch => LEET[ch] || ch);
  }
  const bad = w => WORDS.has(w) || (w !== squeeze(w) && SQUEEZED.has(squeeze(w)));
  // true when the text has a word the game will not show to other players
  function unkind(s) {
    const t = fold(s), joined = t.replace(/[^a-z]/g, '');
    if (!joined) return false;
    if (ROOTS.some(r => r.test(joined))) return true;
    const words = t.split(/[^a-z]+/).filter(Boolean);
    // Letters typed one at a time ("D I C K") are read as one word too.
    if (words.length > 1 && words.every(w => w.length === 1)) words.push(joined);
    return words.some(bad);
  }
  // A name from another player: shown as is, or the fallback when it isn't kind.
  const name = (s, fallback) => (unkind(s) ? fallback : s);
  // A note from another player: '' when it isn't kind, so the game shows its own friendly default.
  const note = s => (unkind(s) ? '' : s);
  return { unkind, name, note };
})();
/* KIND-WORDS:END */
export const { unkind, name, note } = Kind;
