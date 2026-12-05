// The words and layout of a shared result picture, drawn from the battle the database checked.
// Same words as the game's own share card (resultCardSVG in public/index.html), seen from the sharer's side.
// Runs in the server function and in the Node tests; it only builds the SVG text.
import { Art, BOARD_CELLS } from './art.js';
import { name as kindName } from './kind-words.js';

export const SITE = 'tree-battle.netlify.app';

// draw: { kind: 'battle'|'tree'|'result', me: 'A'|'B', cpu, winner: 'A'|'B', a_name, b_name,
//         a_pieces, b_pieces (slim pieces), a_shots, b_shots (A's throws land on B's tree: [{k, hit}]) }
export function cardParts(draw) {
  const me = draw.me === 'B' ? 'B' : 'A', op = me === 'A' ? 'B' : 'A', win = draw.winner === me;
  const nm = s => (s === 'A' ? draw.a_name : draw.b_name) || '';
  const raw = kindName(nm(me), ''), opRaw = kindName(nm(op), '');
  // The computer is always "Frasty", written the way the game writes it.
  const opN = draw.cpu ? 'Frasty' : opRaw && opRaw !== 'PLAYER' ? opRaw : 'Friend';
  // No name set yet: the card speaks as the sharer ("My tree beat Frasty!"), never as PLAYER.
  const named = !!raw && raw !== 'PLAYER', myN = named ? raw : 'Me';
  const myTree = named ? `${raw}'s tree` : 'my tree', I = named ? raw : 'I';
  const shotsBy = s => (Array.isArray(draw[s.toLowerCase() + '_shots']) ? draw[s.toLowerCase() + '_shots'] : []);
  const piecesOf = s => (Array.isArray(draw[s.toLowerCase() + '_pieces']) ? draw[s.toLowerCase() + '_pieces'] : []);
  const board = seat => {  // a tree and the shots the other player landed on it
    const sh = shotsBy(seat === 'A' ? 'B' : 'A'), hits = [...new Set(sh.filter(x => x.hit).map(x => x.k))];
    return { treePieces: piecesOf(seat), hits, misses: [...new Set(sh.filter(x => !x.hit).map(x => x.k))], knocked: hits.length };
  };
  const footer = `Can you beat my tree? ${SITE}`;
  if (draw.kind === 'result') {
    // The score only. The database keeps no tree or throw for these, just the counts.
    const cnt = k => { const v = Number(draw[k]); return Number.isInteger(v) && v >= 0 && v <= 9999 ? v : 0; };
    const myHits = Math.min(BOARD_CELLS, cnt(me.toLowerCase() + '_hits')), opHits = Math.min(BOARD_CELLS, cnt(op.toLowerCase() + '_hits'));
    const t = cnt(me.toLowerCase() + '_throws'), acc = t ? Math.round(myHits / t * 100) : 0;
    return {
      title: win ? `${I} crushed ${opN}!` : `${opN} crushed ${named ? raw : 'me'}!`,
      sub: 'Decorations knocked off. Trees stay secret.', boards: [],
      score: { me: { label: named ? raw : 'ME', n: myHits, won: win }, op: { label: opN, n: opHits, won: !win },
        stars: win ? (acc >= 45 ? 3 : acc >= 32 ? 2 : 1) : null },
      foot2: `${myN}: ${t} ${t === 1 ? 'throw' : 'throws'}, ${acc}% on target`, footer,
    };
  }
  const myShots = shotsBy(me), myHits = board(op).knocked;
  const acc = myShots.length ? Math.round(myHits / myShots.length * 100) : 0;
  const foot2 = `${myN}: ${myShots.length} ${myShots.length === 1 ? 'throw' : 'throws'}, ${acc}% on target`;
  if (draw.kind === 'tree') {
    const b = board(me), left = BOARD_CELLS - b.knocked;
    return {
      title: win ? `${myTree[0].toUpperCase() + myTree.slice(1)} beat ${opN}!` : `${opN} crushed ${myTree}!`,
      sub: win ? `${left} of ${BOARD_CELLS} decorations still standing` : `${I} knocked ${myHits} of ${opN}'s ${BOARD_CELLS}`,
      boards: [b], foot2, footer,
    };
  }
  const mine = board(me), theirs = board(op);
  return {
    title: win ? `${I} crushed ${opN}!` : `${opN} crushed ${named ? raw : 'me'}!`,
    sub: 'Both trees after the battle, every hit',
    boards: [
      { ...mine, label: named ? raw : 'ME', won: win, caption: `${mine.knocked} of ${BOARD_CELLS} knocked` },
      { ...theirs, label: opN, won: !win, caption: `${theirs.knocked} of ${BOARD_CELLS} knocked` },
    ],
    foot2, footer,
  };
}

// The 1200x630 link-preview picture as SVG text.
export const cardSVG = draw => Art.linkCard(cardParts(draw));
