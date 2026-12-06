// Tree Battle notes sender (Supabase Edge Function "tree-notes-push").
//
// Called once a minute by the Netlify scheduled function notes-tick. Each run:
//   1. asks the database which notes are due (tree_note_claim). The database has already applied
//      every rule: one note per match, quiet hours 21:00 to 09:00 on the phone's clock, 6 a day,
//      2 minutes apart, nothing the player has already seen, and each phone's own switches;
//   2. encrypts each one for its phone (RFC 8291) and sends it, signed with the game's VAPID key;
//   3. tells the database which phones the push service says are gone.
// The note's words are written on the phone (sw.js); only a kind, a first name and two numbers travel.
//
// Deployed with JWT checks off: the scheduler calls it with the game's publishable key. Calling it
// more often only sends due notes sooner; the database's rules still hold.
// VAPID keys: kept in the database (tree_note_vapid), made on the first run, readable only by this function.
// Edge secrets TB_VAPID_PUBLIC_KEY and TB_VAPID_PRIVATE_KEY, if ever set, win.
import { run, loadVapidKeys, sendTest } from './push.js';

const SB_URL = Deno.env.get('SUPABASE_URL') ?? '';
const SB_SERVICE = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? '';
const env = { publicKey: Deno.env.get('TB_VAPID_PUBLIC_KEY') ?? '', privateKey: Deno.env.get('TB_VAPID_PRIVATE_KEY') ?? '' };
const cfg = { publicKey: '', privateKey: '', subject: 'https://tree-battle.netlify.app', ttl: 6 * 3600 };
// The game calls this function from the browser only for "Send me a test".
const CORS = {
  'access-control-allow-origin': '*',
  'access-control-allow-methods': 'POST, OPTIONS',
  'access-control-allow-headers': 'apikey, authorization, content-type, x-client-info',
};
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

async function rpc(fn: string, args: Record<string, unknown>) {
  // The database serves more than one schema: name ours, or the server looks elsewhere and answers 404.
  const headers: Record<string, string> = { apikey: SB_SERVICE, 'Content-Type': 'application/json', 'Content-Profile': 'public', 'Accept-Profile': 'public' };
  if (SB_SERVICE.split('.').length === 3) headers.Authorization = `Bearer ${SB_SERVICE}`;
  const r = await fetch(`${SB_URL}/rest/v1/rpc/${fn}`, { method: 'POST', headers, body: JSON.stringify(args) });
  if (!r.ok) { let why = ''; try { why = String((await r.json()).message || ''); } catch (_e) { why = ''; } throw new Error(`${fn} answered ${r.status}${why ? ': ' + why : ''}`); }
  return r.json();
}

Deno.serve(async req => {
  if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers: CORS });
  // GET does the same as POST (the scheduler posts; a GET lets a person run it once from a browser).
  if (req.method !== 'POST' && req.method !== 'GET') return new Response('POST or GET only', { status: 405 });
  // "Send me a test": { test: { id, token } } from the game. Everything else runs the normal sending.
  let body: { test?: { id?: string; token?: string } } | null = null;
  if (req.method === 'POST') { try { body = await req.json(); } catch (_e) { body = null; } }
  if (body && body.test) {
    const { id, token } = body.test;
    if (!UUID.test(String(id || '')) || !UUID.test(String(token || ''))) return Response.json({ error: 'Player not found' }, { status: 400, headers: CORS });
    if (!SB_URL || !SB_SERVICE) return Response.json({ error: 'Notifications are not set up' }, { status: 503, headers: CORS });
    try {
      if (!cfg.privateKey) Object.assign(cfg, await loadVapidKeys({ rpc, env }));
      return Response.json(await sendTest({ rpc, cfg, id, token }), { headers: CORS });
    } catch (e) {
      const msg = String((e && (e as Error).message) || '');
      console.warn('tree-notes: test failed', msg);
      return Response.json({ error: /30 seconds/.test(msg) ? 'You just sent a test. Give it 30 seconds.' : 'Could not send a test right now.' }, { status: 400, headers: CORS });
    }
  }
  if (!SB_URL || !SB_SERVICE) {
    console.warn('tree-notes: not configured; nothing sent');
    return Response.json({ skipped: true });
  }
  try {
    if (!cfg.privateKey) Object.assign(cfg, await loadVapidKeys({ rpc, env }));
    const r = await run({ rpc, cfg });
    if (r.due) console.log(`tree-notes: ${r.due} due, ${r.sent} sent, ${r.gone} gone, ${r.failed} failed`);
    return Response.json(r);
  } catch (e) {
    console.error('tree-notes: run failed', e && (e as Error).message);
    return Response.json({ error: true }, { status: 500 });
  }
});
