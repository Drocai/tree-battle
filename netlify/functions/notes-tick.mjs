// Tree Battle notes: once a minute, ask the sender (Supabase Edge Function tree-notes-push) to send
// whatever is due. The sender and the database do all the work; this is only the clock.
// Uses the game's publishable key, which is already public in the game.
const URL_ = 'https://waapstehyslrjuqnthyj.supabase.co/functions/v1/tree-notes-push';
const KEY = 'sb_publishable_ss16Tam8QkSd-jxFuHUNeA_JUZreoNI';

export async function tick(fetchImpl = globalThis.fetch) {
  try {
    const r = await fetchImpl(URL_, { method: 'POST', headers: { apikey: KEY, 'Content-Type': 'application/json' }, body: '{}' });
    const j = await r.json().catch(() => ({}));
    if (!r.ok) console.warn('notes-tick: sender answered', r.status);
    return { status: r.status, ...j };
  } catch (e) {
    console.warn('notes-tick: could not reach the sender', e && e.message);
    return { status: 0 };
  }
}

export default async () => new Response(JSON.stringify(await tick()), { status: 200, headers: { 'Content-Type': 'application/json' } });
export const config = { schedule: '* * * * *' };
