# RNGRs security notes

Live since December 3, 2026 (Supabase migrations `001` Parts A and B, `002`, `003`, all functions in `server/functions/`, and this `index.html`).

## What changed

- **Player ids stay private.** Online rooms are created and joined through the `rng-match` function. Real player ids live in a private table, and the public match table only holds throwaway seat tags. Clients can no longer write match rows.
- **Every account moves to a fresh id once.** On the next launch the client swaps its stored id for a new 26-character random id (`rng_rotate_id`). Saves are untouched.
- **No HTML injection.** Rig names, crew names and emotes are sanitized on the server and escaped in the client.
- **Fights are ticketed.** `rng-arena` issues a one-use ticket for each ghost or rogue fight, and `rng-bank` only pays against a fresh, unspent ticket at the server's own foe level. PvP wins are checked against the finished match and pay once per player.
- **Spending can't be doubled.** Every spend or earn function uses compare-and-set on `updated_at` with retry.
- **Rate limits** on every function, shared through `rng_rate_hit`.
- **Locked-down tables.** The client can't read or write player tables directly; leaderboards come from fixed RPCs that return handles and scores only. Admin and analytics RPCs are service-role only.

## Rematch rules

- A win against the same rig pays for 10 fights, then that rig cools down for 20 minutes. Fights during the cooldown still count toward wins and losses but pay nothing.
- Streaks against one rig show tiers at 3, 5 and 10 wins, then every 5.
- At most 200 paid wins per player per 24 hours.
- Tuning values are constants at the top of `server/functions/rng-bank/_rival.ts`.

## Reporting

Found a problem? Open an issue without exploit details and we'll follow up.
