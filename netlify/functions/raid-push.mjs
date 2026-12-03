// Tree Battle: Frasty raid notes (Netlify scheduled function).
// Copy to netlify/functions/raid-push.mjs in the site repo. Runs every 20 minutes.
//
// 1. Asks Supabase which subscriptions should get a note now (tree_raid_push_claim, service
//    role only). The database already applied every rule: a new raid since the last note,
//    09:00 to 20:00 on the phone's own clock, at most 2 a day, 3 hours apart.
// 2. Sends each one an empty Web Push message, signed with VAPID (RFC 8292). There is no
//    payload at all, so nothing about the player ever travels: the service worker shows a
//    fixed friendly line.
// 3. Tells Supabase which subscriptions the push service says are gone (404 or 410).
//
// Environment variables (Netlify > Site configuration > Environment variables):
//   VAPID_PUBLIC_KEY           base64url, 65-byte uncompressed P-256 point (also goes in CFG.VAPID_PUBLIC_KEY)
//   VAPID_PRIVATE_KEY          base64url, 32-byte P-256 private scalar (secret)
//   SUPABASE_SERVICE_ROLE_KEY  the project's service role key (secret)
//   SUPABASE_URL               optional, defaults to the game's project URL
//   VAPID_SUBJECT              optional, defaults to https://tree-battle.netlify.app
import crypto from 'node:crypto';

const DEFAULT_URL = 'https://waapstehyslrjuqnthyj.supabase.co';
const DEFAULT_SUBJECT = 'https://tree-battle.netlify.app';
const TTL_SECONDS = 6 * 3600;   // a note older than this is no longer news
const BATCH = 10;

const b64u = buf => Buffer.from(buf).toString('base64url');
const fromB64u = s => Buffer.from(String(s || ''), 'base64url');

// A short-lived VAPID token for one push service origin.
export function vapidJwt({ aud, subject, publicKey, privateKey, now = Date.now() }) {
  const pub = fromB64u(publicKey), d = fromB64u(privateKey);
  if (pub.length !== 65 || pub[0] !== 4) throw new Error('VAPID_PUBLIC_KEY must be a 65-byte uncompressed P-256 key in base64url');
  if (d.length !== 32) throw new Error('VAPID_PRIVATE_KEY must be a 32-byte P-256 key in base64url');
  const key = crypto.createPrivateKey({ format: 'jwk', key: { kty: 'EC', crv: 'P-256', d: b64u(d), x: b64u(pub.subarray(1, 33)), y: b64u(pub.subarray(33, 65)) } });
  const head = b64u(JSON.stringify({ typ: 'JWT', alg: 'ES256' }));
  const body = b64u(JSON.stringify({ aud, exp: Math.floor(now / 1000) + 12 * 3600, sub: subject }));
  const sig = crypto.sign('sha256', Buffer.from(head + '.' + body), { key, dsaEncoding: 'ieee-p1363' });
  return head + '.' + body + '.' + b64u(sig);
}

// One empty push. Returns the HTTP status (0 when the request itself failed).
export async function sendPush(endpoint, cfg, fetchImpl, now = Date.now()) {
  const aud = new URL(endpoint).origin;
  const jwt = vapidJwt({ aud, subject: cfg.subject, publicKey: cfg.publicKey, privateKey: cfg.privateKey, now });
  try {
    const r = await fetchImpl(endpoint, {
      method: 'POST',
      headers: { TTL: String(TTL_SECONDS), Urgency: 'normal', Topic: 'frasty-raid', 'Content-Length': '0', Authorization: `vapid t=${jwt}, k=${cfg.publicKey}` },
    });
    return r.status;
  } catch (e) {
    console.warn('raid-push: send failed for one subscription', aud, e && e.message);
    return 0;
  }
}

// The legacy service_role key is a JWT and also goes in Authorization; a new-style secret key
// (sb_secret_...) goes in apikey only, as Supabase asks.
async function rpc(cfg, fetchImpl, fn, args) {
  const headers = { apikey: cfg.serviceKey, 'Content-Type': 'application/json', Accept: 'application/json' };
  if (cfg.serviceKey.split('.').length === 3) headers.Authorization = `Bearer ${cfg.serviceKey}`;
  const r = await fetchImpl(`${cfg.url}/rest/v1/rpc/${fn}`, {
    method: 'POST',
    headers,
    body: JSON.stringify(args),
  });
  if (!r.ok) throw new Error(`${fn} answered ${r.status}`);
  return r.json();
}

export function readConfig(env) {
  return {
    url: String(env.SUPABASE_URL || DEFAULT_URL).replace(/\/+$/, ''),
    serviceKey: env.SUPABASE_SERVICE_ROLE_KEY || '',
    publicKey: env.VAPID_PUBLIC_KEY || '',
    privateKey: env.VAPID_PRIVATE_KEY || '',
    subject: env.VAPID_SUBJECT || DEFAULT_SUBJECT,
  };
}

export async function run({ env = process.env, fetchImpl = globalThis.fetch, now = Date.now() } = {}) {
  const cfg = readConfig(env);
  if (!cfg.serviceKey || !cfg.publicKey || !cfg.privateKey) {
    console.warn('raid-push: not configured (set SUPABASE_SERVICE_ROLE_KEY, VAPID_PUBLIC_KEY and VAPID_PRIVATE_KEY); nothing sent');
    return { skipped: true, sent: 0, gone: 0, failed: 0 };
  }
  let due;
  try { due = await rpc(cfg, fetchImpl, 'tree_raid_push_claim', { p_limit: 200 }); }
  catch (e) { console.error('raid-push: could not read due notes', e && e.message); return { error: true, sent: 0, gone: 0, failed: 0 }; }
  if (!Array.isArray(due)) due = [];
  const gone = []; let sent = 0, failed = 0;
  for (let i = 0; i < due.length; i += BATCH) {
    const part = due.slice(i, i + BATCH);
    const codes = await Promise.all(part.map(async s => {
      try { return await sendPush(s.endpoint, cfg, fetchImpl, now); }
      catch (e) { console.warn('raid-push: could not send to one subscription', e && e.message); return 0; }
    }));
    codes.forEach((c, k) => {
      if (c >= 200 && c < 300) sent++;
      else if (c === 404 || c === 410) gone.push(part[k].id);
      else { failed++; console.warn('raid-push: push service answered', c); }
    });
  }
  if (gone.length) {
    try { await rpc(cfg, fetchImpl, 'tree_raid_push_gone', { p_ids: gone }); }
    catch (e) { console.error('raid-push: could not forget gone subscriptions', e && e.message); }
  }
  console.log(`raid-push: ${due.length} due, ${sent} sent, ${gone.length} gone, ${failed} failed`);
  return { sent, gone: gone.length, failed, due: due.length };
}

export default async () => {
  const r = await run();
  return new Response(JSON.stringify(r), { status: 200, headers: { 'Content-Type': 'application/json' } });
};

export const config = { schedule: '*/20 * * * *' };
