// Tree Battle result cards, drawn by the server (Supabase Edge Function "tree-result-card").
//
// The game posts which battle to share; nobody sends a picture. This function:
//   1. asks the database to check the player and the battle and start a card (tree_result_card_new):
//      a friend battle is read from the match itself, a battle against Frasty is checked move by move;
//   2. draws the 1200x630 picture with the game's own drawing code (art.js, copied from the game);
//   3. stores the JPEG (tree_result_card_set_image) and answers with the card's id for the /r/<id> link.
// If drawing fails the card still works: its link preview falls back to the stock picture.
//
// Deployed with JWT checks off: the game's publishable key isn't a JWT. The player's id and device
// token are checked by the database, and only this function may start a card or set its picture.
import { initWasm } from '@resvg/resvg-wasm';
import { cardSVG } from './card.js';
import { renderJpeg } from './render.js';

const SB_URL = Deno.env.get('SUPABASE_URL') ?? '';
const SB_SERVICE = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? '';
// The drawing engine, pinned by version and checked by its fingerprint before use.
const WASM_VERSION = '2.6.2';
const WASM_SHA256 = '22bf6e9f9a100d972da0411a69c5ba504367fc1fa87b3b64e3f35e53926d2d70';
const WASM_URLS = [
  `https://cdn.jsdelivr.net/npm/@resvg/resvg-wasm@${WASM_VERSION}/index_bg.wasm`,
  `https://unpkg.com/@resvg/resvg-wasm@${WASM_VERSION}/index_bg.wasm`,
];
const CORS = {
  'access-control-allow-origin': '*',
  'access-control-allow-methods': 'POST, OPTIONS',
  'access-control-allow-headers': 'apikey, authorization, content-type, x-client-info',
};
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

let ready: Promise<void> | null = null;
async function loadWasm() {
  for (const url of WASM_URLS) {
    try {
      const r = await fetch(url, { signal: AbortSignal.timeout(8000) });
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      const bytes = new Uint8Array(await r.arrayBuffer());
      const hash = Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', bytes)), b => b.toString(16).padStart(2, '0')).join('');
      if (hash !== WASM_SHA256) throw new Error('fingerprint mismatch');
      await initWasm(bytes);
      return;
    } catch (e) { console.warn('tree-result-card: drawing engine from', url, 'failed:', String(e)); }
  }
  throw new Error('drawing engine unavailable');
}
const engine = () => (ready ||= loadWasm().catch(e => { ready = null; throw e; }));

async function rpc(fn: string, args: Record<string, unknown>) {
  const r = await fetch(`${SB_URL}/rest/v1/rpc/${fn}`, {
    method: 'POST',
    headers: { apikey: SB_SERVICE, authorization: `Bearer ${SB_SERVICE}`, 'content-type': 'application/json', 'content-profile': 'public', 'accept-profile': 'public' },
    body: JSON.stringify(args),
    signal: AbortSignal.timeout(5000),
  });
  const body = await r.json().catch(() => null);
  if (!r.ok) throw Object.assign(new Error((body && body.message) || `HTTP ${r.status}`), { status: r.status });
  return body;
}

function toBase64(bytes: Uint8Array) {
  let s = '';
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s);
}

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { ...CORS, 'content-type': 'application/json' } });

Deno.serve(async req => {
  if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers: CORS });
  if (req.method !== 'POST') return json(405, { error: 'POST only' });
  const text = await req.text();
  if (text.length > 32768) return json(413, { error: 'Too much to draw' });
  let b: any;
  try { b = JSON.parse(text); } catch { return json(400, { error: 'Unreadable request' }); }
  if (!b || typeof b !== 'object' || !UUID.test(String(b.id)) || !UUID.test(String(b.token)) || !['battle', 'tree', 'result'].includes(b.kind)) {
    return json(400, { error: 'Unreadable request' });
  }
  const friend = typeof b.code === 'string' && b.code.length <= 16 && UUID.test(String(b.seat));
  let card;
  try {
    card = await rpc('tree_result_card_new', {
      p_id: b.id, p_token: b.token, p_kind: b.kind,
      p_code: friend ? b.code : null, p_seat: friend ? b.seat : null,
      p_battle: !friend && b.battle && typeof b.battle === 'object' ? b.battle : null,
    });
  } catch (e) {
    // The database's own words (not found, not over, too much sharing) go back to the game.
    const status = (e as { status?: number }).status;
    return json(status && status < 500 ? 400 : 502, { error: String((e as Error).message || e) });
  }
  if (!card || typeof card.id !== 'string') return json(502, { error: 'Card not saved' });
  try {
    await engine();
    const { bytes } = renderJpeg(cardSVG(card.draw));
    await rpc('tree_result_card_set_image', { p_card: card.id, p_image: toBase64(bytes) });
  } catch (e) {
    console.warn('tree-result-card: card', card.id, 'saved without its picture:', String(e));
  }
  return json(200, { id: card.id });
});
