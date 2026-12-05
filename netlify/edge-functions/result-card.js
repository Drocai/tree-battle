// Personal result cards: one shared battle, one link, its own picture.
//   /r/CARDID        the game, with link-preview tags naming who won and pointing at the card's picture
//   /r/CARDID.jpg    the picture itself (1200x630 JPEG our server drew from the battle when the player shared;
//                    see supabase/functions/tree-result-card)
// Cards never change once saved, so both are cached on Netlify's servers: the database is asked once per card.
// An unknown or unreachable card falls back to the stock victory picture and an honest title.
import { cleanName, withMeta, SB_URL, SB_KEY, DESC_PLAY } from './preview.js';

const ID = /^\/r\/([A-Za-z0-9]{10})(\.jpg)?\/?$/;
const CELLS = 14;   // decorations on a tree (the game's BOARD_CELLS)

async function rpc(fn, args) {
  try {
    const r = await fetch(`${SB_URL}/rest/v1/rpc/${fn}`, {
      method: 'POST',
      // The database serves more than one schema; name ours or the lookup lands in the wrong one.
      headers: { apikey: SB_KEY, authorization: `Bearer ${SB_KEY}`, 'content-type': 'application/json', 'content-profile': 'public', 'accept-profile': 'public' },
      body: JSON.stringify(args),
      signal: AbortSignal.timeout(3000),
    });
    if (!r.ok) { console.warn(fn, r.status, await r.text()); return undefined; }
    return await r.json();
  } catch (e) {
    console.warn(fn, 'failed', String(e));
    return undefined;
  }
}

// The words for a card's link preview, from the names and counts the server kept.
export function cardMeta(card, id, origin) {
  const fallback = { title: 'Tree Battle: see how the battle ended', desc: `A Tree Battle result was shared with you. Think you can do better? ${DESC_PLAY}`, img: 'victory' };
  if (!card || typeof card !== 'object') return fallback;
  const i = card.info || {}, imgUrl = `${origin}/r/${id}.jpg`;
  const n = v => (Number.isInteger(v) && v >= 0 && v <= CELLS ? v : null);
  if (card.kind === 'tree') {
    const by = cleanName(i.by, ''), vs = cleanName(i.vs, ''), won = i.r === 'w';
    const title = by ? (vs ? (won ? `${by}'s tree beat ${vs} at Tree Battle!` : `${by}'s tree after a Tree Battle with ${vs}`) : `${by}'s Christmas tree`) : 'A Tree Battle Christmas tree';
    return { title, desc: `See every snowball that hit it. Decorate your own tree and dare anyone, free. ${DESC_PLAY}`, imgUrl };
  }
  const w = cleanName(i.w, ''), l = cleanName(i.l, ''), wh = n(i.wh), lh = n(i.lh);
  const title = w && l ? `${w} crushed ${l} at Tree Battle!` : 'Tree Battle: see how the battle ended';
  const score = w && l && wh !== null && lh !== null ? `${w} knocked ${wh} of ${CELLS} decorations off, ${l} got ${lh}. ` : '';
  const what = card.kind === 'result' ? 'The trees stay secret.' : 'Both trees, every hit.';
  return { title, desc: `${score}${what} Think you can do better? ${DESC_PLAY}`, imgUrl };
}

function b64ToBytes(b64) {
  const bin = atob(b64), out = new Uint8Array(bin.length);
  for (let k = 0; k < bin.length; k++) out[k] = bin.charCodeAt(k);
  return out;
}

export default async (request, context) => {
  const url = new URL(request.url), m = ID.exec(url.pathname);
  if (!m) return context.next();
  const id = m[1].toUpperCase();
  if (m[2]) {
    const b64 = await rpc('tree_result_card_image', { p_card: id });
    if (typeof b64 !== 'string' || !b64) {
      // Not saved (or the database is unreachable): the stock picture, not cached, so a retry can find the real one.
      return new Response(null, { status: 302, headers: { location: `${url.origin}/og/victory.png`, 'cache-control': 'no-store' } });
    }
    return new Response(b64ToBytes(b64.replace(/\s+/g, '')), {
      status: 200,
      headers: {
        'content-type': 'image/jpeg',
        'cache-control': 'public, max-age=31536000, immutable',
        'netlify-cdn-cache-control': 'public, max-age=31536000, immutable, durable',
      },
    });
  }
  const [card, res] = await Promise.all([rpc('tree_result_card_meta', { p_card: id }), context.next()]);
  const out = await withMeta({ ...cardMeta(card, id, url.origin), url }, res);
  // A found card's page can be kept a day on Netlify's servers (a deploy clears it); a miss is never kept.
  try { out.headers.set('netlify-cdn-cache-control', card && out.ok ? 'public, max-age=86400, durable' : 'no-store'); }
  catch (e) { console.warn('result card: headers are read-only', String(e)); }
  return out;
};

export const config = { path: '/r/*', cache: 'manual', onError: 'bypass' };
