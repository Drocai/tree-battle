// Tree Battle notes: Web Push sending (RFC 8030), message encryption (RFC 8291, aes128gcm)
// and VAPID sign-in (RFC 8292), with nothing but the standard Web Crypto API, so the same
// file runs in the Supabase edge function (Deno) and in the Node tests.

import { name as kindName } from './kind-words.js';

const enc = new TextEncoder();
const subtle = globalThis.crypto.subtle;

export function b64u(bytes) {
  let s = '';
  const a = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  for (let i = 0; i < a.length; i++) s += String.fromCharCode(a[i]);
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}
export function unb64u(s) {
  const t = String(s || '').replace(/-/g, '+').replace(/_/g, '/');
  const bin = atob(t + '='.repeat((4 - (t.length % 4)) % 4));
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}
const cat = (...parts) => {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let o = 0; for (const p of parts) { out.set(p, o); o += p.length; }
  return out;
};

async function hmac(key, data) {
  const k = await subtle.importKey('raw', key, { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  return new Uint8Array(await subtle.sign('HMAC', k, data));
}
// HKDF in two steps, exactly as RFC 5869: extract with the salt, then one expand block (enough for <= 32 bytes).
async function hkdf(salt, ikm, info, len) {
  const prk = await hmac(salt, ikm);
  const okm = await hmac(prk, cat(info, new Uint8Array([1])));
  return okm.slice(0, len);
}

// Push services the game sends to. A subscription pointing anywhere else is refused, so the
// sender can never be made to post to an arbitrary address.
const PUSH_HOSTS = [/^fcm\.googleapis\.com$/, /^(?:[a-z0-9-]+\.)*push\.apple\.com$/, /^updates\.push\.services\.mozilla\.com$/, /^[a-z0-9-]+\.notify\.windows\.com$/];
export function pushHostOk(endpoint) {
  try { const u = new URL(endpoint); return u.protocol === 'https:' && !u.port && PUSH_HOSTS.some(r => r.test(u.hostname)); }
  catch (e) { return false; }
}

// Encrypts one push message for one subscription (RFC 8291). The salt and the sender's one-time
// key pair are fresh for every message unless a test passes its own.
export async function encrypt(sub, payload, fixed = {}) {
  const uaPublic = unb64u(sub.p256dh), authSecret = unb64u(sub.auth);
  if (uaPublic.length !== 65 || uaPublic[0] !== 4) throw new Error('bad p256dh');
  if (authSecret.length < 16) throw new Error('bad auth');
  const salt = fixed.salt || globalThis.crypto.getRandomValues(new Uint8Array(16));
  const as = fixed.keyPair || await subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveBits']);
  const asPublic = new Uint8Array(await subtle.exportKey('raw', as.publicKey));
  const uaKey = await subtle.importKey('raw', uaPublic, { name: 'ECDH', namedCurve: 'P-256' }, false, []);
  const ecdh = new Uint8Array(await subtle.deriveBits({ name: 'ECDH', public: uaKey }, as.privateKey, 256));
  const ikm = await hkdf(authSecret, ecdh, cat(enc.encode('WebPush: info\0'), uaPublic, asPublic), 32);
  const cek = await hkdf(salt, ikm, enc.encode('Content-Encoding: aes128gcm\0'), 16);
  const nonce = await hkdf(salt, ikm, enc.encode('Content-Encoding: nonce\0'), 12);
  const body = typeof payload === 'string' ? enc.encode(payload) : payload;
  if (body.length > 3000) throw new Error('payload too big');
  const key = await subtle.importKey('raw', cek, { name: 'AES-GCM' }, false, ['encrypt']);
  const ct = new Uint8Array(await subtle.encrypt({ name: 'AES-GCM', iv: nonce }, key, cat(body, new Uint8Array([2]))));
  const rs = new Uint8Array([0, 0, 16, 0]);   // record size 4096
  return cat(salt, rs, new Uint8Array([asPublic.length]), asPublic, ct);
}

// A new VAPID key pair: the public key as the 65-byte uncompressed point, the private key as its 32-byte d.
export async function makeVapidKeys() {
  const k = await subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify']);
  const publicKey = b64u(await subtle.exportKey('raw', k.publicKey));
  const { d } = await subtle.exportKey('jwk', k.privateKey);
  return { publicKey, privateKey: d };
}

// The game's VAPID keys. Edge secrets win if set; otherwise the pair kept in the database (made once,
// on the first run, so the private key never passes through a person or a chat). The first writer wins,
// so two runs at once still end up with one pair.
export async function loadVapidKeys({ rpc, env = {} }) {
  if (env.publicKey && env.privateKey) return { publicKey: env.publicKey, privateKey: env.privateKey };
  let k = await rpc('tree_note_vapid', {});
  if (!k || !k.pub || !k.priv) {
    const made = await makeVapidKeys();
    k = await rpc('tree_note_vapid_init', { p_pub: made.publicKey, p_priv: made.privateKey });
  }
  if (!k || !k.pub || !k.priv) throw new Error('VAPID keys unavailable');
  return { publicKey: k.pub, privateKey: k.priv };
}

// A short-lived VAPID token for one push service origin (RFC 8292), signed with ES256.
export async function vapidAuth({ endpoint, subject, publicKey, privateKey, now = Date.now() }) {
  const pub = unb64u(publicKey), d = unb64u(privateKey);
  if (pub.length !== 65 || pub[0] !== 4) throw new Error('VAPID public key must be a 65-byte uncompressed P-256 key');
  if (d.length !== 32) throw new Error('VAPID private key must be 32 bytes');
  const key = await subtle.importKey('jwk', { kty: 'EC', crv: 'P-256', d: b64u(d), x: b64u(pub.slice(1, 33)), y: b64u(pub.slice(33, 65)), ext: true },
    { name: 'ECDSA', namedCurve: 'P-256' }, false, ['sign']);
  const head = b64u(enc.encode(JSON.stringify({ typ: 'JWT', alg: 'ES256' })));
  const body = b64u(enc.encode(JSON.stringify({ aud: new URL(endpoint).origin, exp: Math.floor(now / 1000) + 12 * 3600, sub: subject })));
  const sig = new Uint8Array(await subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, key, enc.encode(head + '.' + body)));
  return `vapid t=${head}.${body}.${b64u(sig)}, k=${publicKey}`;
}

// Topic header: lets the push service keep only the newest note per match while a phone is offline.
// At most 32 characters from the URL-safe base64 alphabet.
export function topicFor(tag) { return String(tag || 'tb').replace(/[^A-Za-z0-9_-]/g, '').slice(0, 32) || 'tb'; }

// Sends one note. Returns the push service's status (0 when the request itself failed).
// What travels: the kind, the counts, and the other player's name through the game's own
// kind-words filter (the same one the game and the link previews use), so a rude name never
// reaches a lock screen.
export function cleanPayload(p) {
  const o = { ...(p || {}) };
  if (o.w != null) o.w = kindName(String(o.w).slice(0, 16), 'A FRIEND');
  return o;
}

export async function sendNote(row, cfg, fetchImpl = globalThis.fetch) {
  return (await sendNoteDetail(row, cfg, fetchImpl)).status;
}

// Same as sendNote, with the push service's reason when it refuses ({ status, why }).
export async function sendNoteDetail(row, cfg, fetchImpl = globalThis.fetch) {
  if (!pushHostOk(row.endpoint)) return { status: 410, why: 'not a push service' };   // treat a strange endpoint as gone, so it is dropped
  const payload = JSON.stringify(cleanPayload(row.payload));
  const host = new URL(row.endpoint).hostname;
  // One POST. plain true sends the bare request that WECU News' library (pywebpush) sends, which
  // reaches iPhones: only TTL, Content-Encoding and the VAPID token.
  const post = async plain => {
    const headers = {
      TTL: String(cfg.ttl || 6 * 3600), 'Content-Encoding': 'aes128gcm',
      Authorization: await vapidAuth({ endpoint: row.endpoint, subject: cfg.subject, publicKey: cfg.publicKey, privateKey: cfg.privateKey }),
    };
    if (!plain) {
      headers.Urgency = 'normal';
      headers['Content-Type'] = 'application/octet-stream';
      headers.Topic = topicFor(row.payload && row.payload.t);
    }
    const r = await fetchImpl(row.endpoint, { method: 'POST', headers, body: await encrypt(row, payload) });
    let why = '';
    // A refusal says why in its body (Apple: {"reason":"..."}). Log the host, status and reason, never the address.
    if (r.status >= 300) {
      try { why = String(await r.text()).slice(0, 160).replace(/\s+/g, ' '); } catch (e) { why = '(no body)'; }
      console.warn('tree-notes: refused by', host, r.status, why || '(no reason)', plain ? '(sent plain)' : '');
    }
    return { status: r.status, why };
  };
  try {
    let r = await post(false);
    // A bad request is not worth repeating as it was; once more as the bare request, without the optional headers.
    if (r.status === 400) r = await post(true);
    return r;
  } catch (e) {
    console.warn('tree-notes: send failed', host, e && e.message);
    return { status: 0, why: (e && e.message) || 'no connection' };
  }
}

// Who runs each push service, in words a player knows.
export function pushServiceName(endpoint) {
  try {
    const h = new URL(endpoint).hostname;
    if (/push\.apple\.com$/.test(h)) return 'Apple';
    if (/googleapis\.com$/.test(h)) return 'Google';
    if (/mozilla\.com$/.test(h)) return 'Firefox';
    if (/windows\.com$/.test(h)) return 'Microsoft';
  } catch (e) { /* not a URL: fall through */ }
  return 'the push service';
}

// "Send me a test": one push to each of this player's phones, straight away, with what each push service said.
// rpc('tree_note_test_subs') checks the player's id and token and allows one test every 30 seconds.
export async function sendTest({ rpc, cfg, id, token, fetchImpl = globalThis.fetch }) {
  const subs = await rpc('tree_note_test_subs', { p_id: id, p_token: token });
  const phones = [], gone = [];
  for (const s of Array.isArray(subs) ? subs : []) {
    // No n in the payload: a test leaves the app badge as it is.
    const r = await sendNoteDetail({ ...s, payload: { k: 'test', t: 'test' } }, cfg, fetchImpl);
    const ok = r.status >= 200 && r.status < 300;
    if (r.status === 404 || r.status === 410) gone.push(s.id);
    phones.push({ service: pushServiceName(s.endpoint), ok, status: r.status, why: ok ? '' : String(r.why || '').slice(0, 160) });
  }
  if (gone.length) await rpc('tree_note_gone', { p_ids: gone });
  console.log(`tree-notes: test sent to ${phones.length} phone(s), ${phones.filter(p => p.ok).length} accepted`);
  return { phones, gone: gone.length };
}

// One run: ask the database which notes are due (it applies quiet hours, the daily cap and
// "already seen"), send them, and tell it which subscriptions the push service says are gone.
export async function run({ rpc, cfg, fetchImpl = globalThis.fetch, batch = 10 }) {
  let due = await rpc('tree_note_claim', { p_limit: 300 });
  if (!Array.isArray(due)) due = [];
  const gone = [], back = []; let sent = 0, failed = 0;
  for (let i = 0; i < due.length; i += batch) {
    const part = due.slice(i, i + batch);
    const codes = await Promise.all(part.map(r => sendNote(r, cfg, fetchImpl).catch(e => { console.warn('tree-notes: could not send', e && e.message); return 0; })));
    codes.forEach((c, k) => {
      if (c >= 200 && c < 300) sent++;
      else if (c === 404 || c === 410) gone.push(part[k].id);
      else {
        failed++; console.warn('tree-notes: push service answered', c);
        // Not delivered for now (no connection, too many requests, a server hiccup): try again next run.
        if (c === 0 || c === 429 || c >= 500) back.push({ id: part[k].id, back: part[k].back });
      }
    });
  }
  if (gone.length) await rpc('tree_note_gone', { p_ids: gone });
  if (back.length) await rpc('tree_note_back', { p_rows: back });
  return { due: due.length, sent, gone: gone.length, failed, retry: back.length };
}
