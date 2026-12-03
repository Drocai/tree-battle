// rng-match — NEW (security pass, deploy together with sql/001_security.sql PART B and
// client/netcode-patch.js). Server-side host/join for online PvP rooms.
//
// Why it exists: rng_matches is world-readable (Realtime needs that) and used to hold both players'
// real player ids in host_id/guest_id. A player id IS the account (it is the only credential), so anyone
// with the anon key could list every PvP player's id and take over their account. It was also
// anon-INSERTable/UPDATEable, so rigs, HP and names in it were attacker-controlled.
// Now: the real ids live in the private table rng_match_seats (RLS on, no policies); rng_matches.host_id
// and guest_id hold random per-match SEAT TAGS that mean nothing outside this match; rigs are rebuilt from
// what the player owns; anon has no INSERT/UPDATE on rng_matches any more.
//
// POST {playerId, action:'host', bot?}        -> {ok, code, seat, row}
// POST {playerId, action:'join', code, bot?}  -> {ok, code, seat, row}   (row = the live rng_matches row)
import { svc, pidOf, CORS, J, statsOf, sanitizeBot, randCode, fail, clientIp, rateOk, cleanName } from "./_shared.ts";
import { paintOf } from "./_paint.ts";

const HP_MULT=2.0;                                   // same pool scaling as the client and rng-move
const SEAT_ALPHA='abcdefghijklmnopqrstuvwxyz234567';  // 32 symbols -> unbiased
const seatTag=()=>'st_'+randCode(20,SEAT_ALPHA);      // 100 bits; looks nothing like a pl_ id

Deno.serve(async (req)=>{
  if(req.method==='OPTIONS')return new Response('ok',{headers:CORS});
  try{
    const body=await req.json().catch(()=>({}));
    const uid=pidOf(body); if(!uid)return J({error:'bad player id'},401);
    const sb=svc();
    if(!(await rateOk(sb,'match:'+uid,40,3600)) || !(await rateOk(sb,'match:'+clientIp(req),120,3600))) return J({error:'slow down'},429);
    const {data:p,error:perr}=await sb.from('rng_players').select('id,handle,level,rating,owned,loadout,skin,aura').eq('id',uid).maybeSingle();
    if(perr) return fail(perr);
    if(!p) return J({error:'no profile'},404);
    // client may send the rig it is showing; anything it doesn't own is dropped
    const bot:any=sanitizeBot((body.bot&&typeof body.bot==='object')?body.bot:p.loadout, p);
    bot.paint=paintOf(p);                              // v0.25: the other player sees your real paint
    const maxhp=Math.round(statsOf(bot).maxhp*HP_MULT);

    if(body.action==='host'){
      // one open room per player: drop this player's stale waiting rooms
      const {data:old}=await sb.from('rng_match_seats').select('code').eq('host_pid',uid).is('guest_pid',null);
      if(old&&old.length){ const codes=old.map((r:any)=>r.code);
        await sb.from('rng_matches').delete().in('code',codes).eq('status','waiting');
        await sb.from('rng_match_seats').delete().in('code',codes).is('guest_pid',null); }
      const hostSeat=seatTag();
      for(let t=0;t<6;t++){
        const code=randCode(5);
        const {error:se}=await sb.from('rng_match_seats').insert({code,host_pid:uid,host_seat:hostSeat});
        if(se){ if((se as any).code==='23505') continue; return fail(se); }
        const {data:row,error:me}=await sb.from('rng_matches').insert({
          code, host_id:hostSeat, host_bot:bot, host_hp:maxhp, host_max:maxhp,
          status:'waiting', active:'host', turn:1, mode:'pvp' }).select('*').single();
        if(me){ await sb.from('rng_match_seats').delete().eq('code',code); if((me as any).code==='23505') continue; return fail(me); }
        return J({ok:true,code,seat:hostSeat,row});
      }
      return J({error:'busy, try again'},409);
    }

    if(body.action==='join'){
      const code=String(body.code??'').toUpperCase().replace(/[^A-Z0-9]/g,'').slice(0,8);
      if(!code) return J({error:'Room not found or already full.'},404);
      const {data:seat}=await sb.from('rng_match_seats').select('host_pid,guest_pid').eq('code',code).maybeSingle();
      if(!seat||seat.guest_pid) return J({error:'Room not found or already full.'},404);
      if(seat.host_pid===uid) return J({error:'That is your own room.'},409);
      const guestSeat=seatTag();
      // claim the guest seat atomically (only one joiner wins)
      const {data:claimed}=await sb.from('rng_match_seats').update({guest_pid:uid,guest_seat:guestSeat})
        .eq('code',code).is('guest_pid',null).select('code').maybeSingle();
      if(!claimed) return J({error:'Room not found or already full.'},404);
      // v0.25 coin toss: the host used to open every room. A fair, server-side flip now picks who goes first.
      const {data:hr}=await sb.from('rng_matches').select('host_bot').eq('code',code).maybeSingle();
      const flip=new Uint8Array(1); crypto.getRandomValues(flip);
      const first=(flip[0]&1)?'guest':'host';
      const hostName=cleanName(hr&&hr.host_bot&&hr.host_bot.name,14)||'HOST', guestName=cleanName(bot.name,14)||'CHALLENGER';
      const {data:row,error:ue}=await sb.from('rng_matches').update({
          guest_id:guestSeat, guest_bot:bot, guest_hp:maxhp, guest_max:maxhp, status:'live',
          active:first, last_log:'// coin toss: '+(first==='host'?hostName:guestName)+' opens.', updated_at:new Date().toISOString() })
        .eq('code',code).eq('status','waiting').is('guest_id',null).select('*').maybeSingle();
      if(ue||!row){ await sb.from('rng_match_seats').update({guest_pid:null,guest_seat:null}).eq('code',code).eq('guest_pid',uid);
        return ue?fail(ue):J({error:'Room not found or already full.'},404); }
      return J({ok:true,code,seat:guestSeat,row});
    }
    return J({error:'bad action'},400);
  }catch(e){ return fail(e); }
});
