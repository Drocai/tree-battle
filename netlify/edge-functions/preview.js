// Link previews for Tree Battle links shared by text (iMessage, Android Messages, Messenger, Facebook).
// Unfurlers don't run JavaScript, so the title and picture have to be in the HTML the server sends.
//   /i/CODE              invite: sender's name and invite style come from the match on the server
//   /i/CODE?n=1          a turn reminder (nudge) for a match already under way: no lookup, no names
//                        (style 'brag:<room>.<ornaments>.<topper>.<lights>' is a shared tree: look only, never placement)
//   /v?w=NAME&l=NAME     a shared battle result (both trees)
//   /t?by=NAME&vs=NAME&r=w|l   a shared "my tree"
//   /c                   the dare link from videos and bios: opens straight into decorating a tree to send
import { unkind } from './lib/kind-words.js';
export const SB_URL = 'https://waapstehyslrjuqnthyj.supabase.co';
export const SB_KEY = 'sb_publishable_ss16Tam8QkSd-jxFuHUNeA_JUZreoNI';
export const DESC_PLAY = 'Free Christmas battle game. Plays right in your browser on iPhone or Android, no app to install.';

const INVITE = {
  card: { img: 'card', title: n => `${n} sent you a Christmas card`, lead: 'It’s a Tree Battle challenge: decorate your tree, then find their hidden ornaments.' },
  gift: { img: 'gift', title: n => `${n} sent you a gift`, lead: 'It’s a Tree Battle challenge: unwrap it, decorate your tree, then find their hidden ornaments.' },
  tree: { img: 'tree', title: n => `${n} sent you a decorated tree`, lead: 'It’s a Tree Battle challenge: can you find their hidden ornaments first?' },
  snow: { img: 'snowball', title: n => `${n} threw you a snowball`, lead: 'It’s a Tree Battle challenge, and their first snowball is already on the way.' },
  brag: { img: 'brag', ext: 'jpg', title: n => `${n} decorated a tree. Battle it!`, lead: 'Every decoration is hidden under the frost. Snowball the tree and find them all.' },
};
// A shared tree's preview shows its room behind the frosted globe. Nothing about the decorations is in the link.
const BRAG_ROOMS = ['night', 'aurora', 'fire', 'candy', 'lake', 'starfall'];
export function bragImg(style) {
  const m = /^brag:([a-z]+)\./.exec(String(style || ''));
  return m && BRAG_ROOMS.includes(m[1]) ? `brag-${m[1]}` : 'brag';
}

// Same rule as the game server's tree_clean_name, plus the game's kind-words check.
export function cleanName(s, fallback = 'A friend') {
  const n = String(s || '').replace(/[^A-Za-z0-9 ._-]/g, '').trim().slice(0, 16).toUpperCase();
  // PLAYER is the game's stand-in for "no name set yet", so a preview treats it as no name.
  // A name the game won't show to other players doesn't go into a link preview either.
  return n && n !== 'PLAYER' && !unkind(n) ? n : fallback;
}
export const esc = s => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

async function peekInvite(code) {
  try {
    const r = await fetch(`${SB_URL}/rest/v1/rpc/tree_peek_invite`, {
      method: 'POST',
      // The database serves more than one schema; name ours or the lookup lands in the wrong one.
      headers: { apikey: SB_KEY, authorization: `Bearer ${SB_KEY}`, 'content-type': 'application/json', 'content-profile': 'public', 'accept-profile': 'public' },
      body: JSON.stringify({ p_code: code }),
      signal: AbortSignal.timeout(2500),
    });
    if (!r.ok) { console.warn('peek_invite', code, r.status, await r.text()); return null; }
    return await r.json();
  } catch (e) {
    console.warn('peek_invite failed', code, String(e));
    return null;
  }
}

export async function buildMeta(url) {
  const p = url.pathname, q = url.searchParams;
  const im = /^\/i\/([A-Za-z0-9]{4})-?([A-Za-z0-9]{4})\/?$/.exec(p);
  if (im) {
    const code = `${im[1]}-${im[2]}`.toUpperCase();
    // Either player can nudge, so the preview names nobody and reads nothing from the match.
    if (q.get('n') === '1') return { title: 'Your move in Tree Battle!', desc: 'Your friend took their turn. Open your match and throw one back.', img: 'snowball' };
    const info = await peekInvite(code);
    if (!info) return { title: 'You\u2019re invited to a Tree Battle', desc: `A friendly Christmas challenge: decorate your tree, then find their hidden ornaments. ${DESC_PLAY}`, img: 'card' };
    // 'card:fire' and the other card backgrounds use the card preview.
    const kind = String(info.style || '').split(':')[0], st = INVITE[kind] || INVITE.card;
    const from = cleanName(info && info.from), img = kind === 'brag' ? bragImg(info.style) : st.img, ext = st.ext;
    if (info && info.open === false) {
      if (kind === 'brag') return { title: `${from}'s tree already has a challenger`, desc: `Decorate your own tree for free and dare ${from} back. ${DESC_PLAY}`, img, ext };
      return { title: `${from}'s Tree Battle challenge`, desc: 'This challenge already started. Start your own free game and challenge someone back.', img: st.img };
    }
    return { title: st.title(from), desc: `${st.lead} ${DESC_PLAY}`, img, ext };
  }
  if (p === '/v' || p === '/v/') {
    const w = cleanName(q.get('w'), ''), l = cleanName(q.get('l'), '');
    const title = w && l ? `${w} crushed ${l} at Tree Battle!` : 'Tree Battle: see how the battle ended';
    return { title, desc: `A Tree Battle result was shared with you. Think you can do better? ${DESC_PLAY}`, img: 'victory' };
  }
  if (p === '/c' || p === '/c/') {
    return { title: 'Tree Battle: decorate your tree, dare someone to knock it down', desc: 'A free Christmas game for two. Plays in your browser, nothing to download.', img: 'dare', ext: 'jpg' };  // under 100 KB: WhatsApp skips big pictures
  }
  if (p === '/t' || p === '/t/') {
    const by = cleanName(q.get('by'), ''), vs = cleanName(q.get('vs'), ''), won = q.get('r') === 'w';
    const title = by ? (vs ? (won ? `${by}'s tree beat ${vs} at Tree Battle!` : `${by}'s tree after Tree Battle with ${vs}`) : `${by}'s Christmas tree`) : 'A Tree Battle Christmas tree';
    return { title, desc: `Can you find the hidden ornaments? ${DESC_PLAY}`, img: 'mytree' };
  }
  return null;
}

export function metaTags(meta, url) {
  // A result card brings its own picture (imgUrl, a JPEG); everything else uses a stock one in /og/.
  const ext = meta.imgUrl || meta.ext === 'jpg' ? 'jpg' : 'png', img = meta.imgUrl || `${url.origin}/og/${meta.img}.${ext}`;
  return [
    `<title>${esc(meta.title)}</title>`,
    `<meta name="description" content="${esc(meta.desc)}">`,
    `<meta property="og:type" content="website">`,
    `<meta property="og:site_name" content="Tree Battle">`,
    `<meta property="og:title" content="${esc(meta.title)}">`,
    `<meta property="og:description" content="${esc(meta.desc)}">`,
    `<meta property="og:url" content="${esc(url.href)}">`,
    `<meta property="og:image" content="${esc(img)}">`,
    `<meta property="og:image:secure_url" content="${esc(img)}">`,
    `<meta property="og:image:type" content="${ext === 'jpg' ? 'image/jpeg' : 'image/png'}">`,
    `<meta property="og:image:width" content="1200">`,
    `<meta property="og:image:height" content="630">`,
    `<meta property="og:image:alt" content="${esc(meta.title)}">`,
    `<meta name="twitter:card" content="summary_large_image">`,
    `<meta name="twitter:title" content="${esc(meta.title)}">`,
    `<meta name="twitter:description" content="${esc(meta.desc)}">`,
    `<meta name="twitter:image" content="${esc(img)}">`,
  ].join('\n');
}

// Puts the preview tags between the game's <!--og--> markers.
export async function withMeta(meta, res) {
  if (!meta || !res.ok) return res;
  const html = await res.text();
  const start = html.indexOf('<!--og-->'), end = html.indexOf('<!--/og-->');
  if (start < 0 || end < 0) { console.warn('preview: og markers missing'); return new Response(html, res); }
  const out = html.slice(0, start) + '<!--og-->\n' + metaTags(meta, meta.url) + '\n' + html.slice(end);
  const headers = new Headers(res.headers);
  headers.set('content-type', 'text/html; charset=utf-8');
  headers.delete('content-length');
  headers.set('cache-control', 'public, max-age=0, must-revalidate');
  return new Response(out, { status: 200, headers });
}

export default async (request, context) => {
  const url = new URL(request.url);
  const [meta, res] = await Promise.all([buildMeta(url), context.next()]);
  return withMeta(meta && { ...meta, url }, res);
};

export const config = { path: ['/i/*', '/v', '/t', '/c'], onError: 'bypass' };
