// rng-move — one turn of a live online PvP match, resolved server-side.
// Request/response shape unchanged: POST {playerId, code, move} -> {ok, status, winner} | {error}.
//
// SECURITY PASS (vs v8):
//  * Bots/HP are no longer taken from rng_matches as truth. That table is anon-INSERTable and the guest
//    "join" UPDATE policy lets any anon caller write any column (guest_bot with unowned legendaries at
//    lvl 999, guest_hp 999999, a 2 KB <img onerror> name, even a different host_id). Both rigs are now
//    re-validated against the players' real rng_players rows (sanitizeBot) and HP is clamped to the
//    server-computed max.
//  * Turn race: the write is a compare-and-set on (turn, active, status), so two parallel requests can no
//    longer both resolve "my turn" and attack twice.
//  * Names written into last_log are sanitized (the client renders the log with innerHTML).
//  * Seat lookup: when rng_match_seats exists (sql Part B + rng-match), the player ids live there and
//    rng_matches.host_id/guest_id only hold opaque per-match seat tags; legacy rows still work.
//  * Generic 500s (no internal error text).
import { svc, pidOf, CORS, J, statsOf, MOVES, rollDamage, houseAbility, CHARGE_GAIN, CHARGE_MAX, own, sanitizeBot, cleanName, fail } from "./_shared.ts";
import { cleanPaint } from "./_paint.ts";
// FAIR FIGHT (server parity with client v0.18): HP pools are seeded x2 by the client, so scale
// server maxhp to match, then clamp every hit to a soft cap (no 1-shots) + floor (no stalemates).
const HP_MULT=2.0, DMG_CAP=0.40, OD_CAP=0.55, DMG_FLOOR=0.15, OD_FLOOR=0.26;
const MOVE_NAMES:Record<string,string>={strike:'strike',heavy:'heavy',overload:'overload',guard:'guard',overdrive:'overdrive'};

Deno.serve(async (req) => {
  if(req.method==="OPTIONS") return new Response("ok",{headers:CORS});
  try{
    const body = await req.json().catch(()=>({}));
    const code = String(body?.code??'').toUpperCase().replace(/[^A-Z0-9]/g,'').slice(0,8);
    const playerId = pidOf(body);
    const move = String(body?.move??'');
    if(!code||!playerId||!move) return J({error:"missing fields"},400);
    const mv = own(MOVES,move); if(!mv) return J({error:"bad move"},400);
    const sb = svc();
    const { data:m, error } = await sb.from("rng_matches").select("*").eq("code",code).maybeSingle();
    if(error||!m) return J({error:"match not found"},404);
    if(m.status!=="live") return J({error:"match not live"},409);

    // Who is in this match. Part B keeps real ids in the private seats table.
    let hostPid:string|null=m.host_id, guestPid:string|null=m.guest_id;
    const seats = await sb.from("rng_match_seats").select("host_pid,guest_pid").eq("code",code).maybeSingle();
    if(!seats.error && seats.data){ hostPid=seats.data.host_pid; guestPid=seats.data.guest_pid; }
    if(!hostPid||!guestPid||hostPid===guestPid) return J({error:"match not live"},409);
    const isHost = playerId===hostPid, isGuest = playerId===guestPid;
    if(!isHost&&!isGuest) return J({error:"not a player in this match"},403);
    const me = isHost?"host":"guest";
    if(m.active!==me) return J({error:"not your turn"},409);

    // Re-validate both rigs against the real profiles (the row's jsonb is client-written).
    const { data:pl, error:perr } = await sb.from("rng_players").select("id,handle,level,rating,owned").in("id",[hostPid,guestPid]);
    if(perr) return fail(perr);
    const hp = (pl||[]).find((x:any)=>x.id===hostPid), gp = (pl||[]).find((x:any)=>x.id===guestPid);
    if(!hp||!gp) return J({error:"match not live"},409);
    const hostBot:any = sanitizeBot(m.host_bot, hp), guestBot:any = sanitizeBot(m.guest_bot, gp);
    // keep the paint rng-match stamped on each rig (sanitizeBot only rebuilds parts)
    hostBot.paint=cleanPaint(m.host_bot&&m.host_bot.paint); guestBot.paint=cleanPaint(m.guest_bot&&m.guest_bot.paint);
    const hostS = statsOf(hostBot); hostS.maxhp=Math.round(hostS.maxhp*HP_MULT);
    const guestS = statsOf(guestBot); guestS.maxhp=Math.round(guestS.maxhp*HP_MULT);

    let hostCharge=Math.max(0,Math.min(CHARGE_MAX,m.host_charge|0)), guestCharge=Math.max(0,Math.min(CHARGE_MAX,m.guest_charge|0));
    const myCharge = isHost?hostCharge:guestCharge;
    if(move==="overdrive" && myCharge < CHARGE_MAX) return J({error:"not charged"},409);
    const atkBot = isHost?hostBot:guestBot, atkS = isHost?hostS:guestS;
    const defBot = isHost?guestBot:hostBot, defS = isHost?guestS:hostS;
    const atkAb = houseAbility(atkBot), defAb = houseAbility(defBot);   // signature passives
    const atkName = cleanName(atkBot.name,14)||'RIG';
    // HP can never exceed the server-computed pool, whatever was written into the row.
    let hostHp=Math.min(Number(m.host_hp)||0, hostS.maxhp), guestHp=Math.min(Number(m.guest_hp)||0, guestS.maxhp);
    let hostGuard=!!m.host_guard, guestGuard=!!m.guest_guard, log="";
    const hStat=(m.host_status&&typeof m.host_status==='object')?{stagger:!!m.host_status.stagger}:{stagger:false};
    const gStat=(m.guest_status&&typeof m.guest_status==='object')?{stagger:!!m.guest_status.stagger}:{stagger:false};
    const atkStatus = isHost?hStat:gStat;
    const defStatus = isHost?gStat:hStat;
    if(mv.guard){
      if(isHost) hostGuard=true; else guestGuard=true; log=`${atkName} braces.`;
    } else {
      let defVal=defS.def;
      if(!mv.pierce){ if(isHost && guestGuard){defVal*=1.6; guestGuard=false;} if(isGuest && hostGuard){defVal*=1.6; hostGuard=false;} }
      const r=rollDamage(atkS.atk, defVal, mv, atkBot.train);
      if(atkStatus.stagger && !r.miss){ r.d=Math.round(r.d*0.75); atkStatus.stagger=false; }
      let execd=false, bulwark=false;
      if(!r.miss){
        const tgtMax=defS.maxhp, tgtHp = isHost?guestHp:hostHp;            // target's CURRENT hp (pre-hit)
        if(atkAb&&atkAb.execute && tgtHp/tgtMax<0.35){ r.d=Math.round(r.d*(1+atkAb.execute)); execd=true; }   // APEX EXECUTE
        if(defAb&&defAb.dmgReduce){ r.d=Math.max(1,Math.round(r.d*(1-defAb.dmgReduce))); bulwark=true; }       // RUST BULWARK
        r.d=Math.min(r.d, Math.round(tgtMax*(mv.pierce?OD_CAP:DMG_CAP)));
        r.d=Math.max(r.d, Math.round(tgtMax*(mv.pierce?OD_FLOOR:DMG_FLOOR)));
      }
      const mvName=MOVE_NAMES[move];
      if(r.miss){ log=`${atkName}'s ${mvName} MISSED.`; }
      else{
        if(isHost) guestHp-=r.d; else hostHp-=r.d;
        log=`${atkName} ${move==="overdrive"?"OVERDRIVES":"hits "+mvName}${r.crit?" CRIT!":""} for ${r.d}.`;
        if(move==="heavy"){ defStatus.stagger=true; log+=" STAGGER!"; }
        if(move==="overload"){ if(isHost)guestCharge=Math.max(0,guestCharge-40); else hostCharge=Math.max(0,hostCharge-40); log+=" SHOCK!"; }
        if(execd){ log+=" EXECUTE!"; }
        if(bulwark){ log+=" (bulwark)"; }
        if(atkAb&&atkAb.siphon&&r.d>0){ const heal=Math.max(1,Math.round(r.d*atkAb.siphon));          // VOID SIPHON
          if(isHost) hostHp=Math.min(atkS.maxhp,hostHp+heal); else guestHp=Math.min(atkS.maxhp,guestHp+heal); log+=" SIPHON +"+heal; }
      }
      if(atkBot.train==="rgn"){ const hl=Math.max(6,Math.round(atkS.maxhp*0.04)); if(isHost) hostHp=Math.min(atkS.maxhp,hostHp+hl); else guestHp=Math.min(atkS.maxhp,guestHp+hl); }
    }
    if(move==="overdrive"){ if(isHost)hostCharge=0; else guestCharge=0; }
    else { const gain=Math.round(CHARGE_GAIN*(1+((atkAb&&atkAb.chargeBoost)||0)));                      // VOLT OVERCHARGE
      if(isHost)hostCharge=Math.min(CHARGE_MAX,hostCharge+gain); else guestCharge=Math.min(CHARGE_MAX,guestCharge+gain); }
    let status="live", winner:string|null=null; const next= me==="host"?"guest":"host"; const turn=(m.turn|0)+1;
    if(hostHp<=0||guestHp<=0){ status="done"; winner = hostHp<=0 ? "guest" : "host"; }
    // Compare-and-set: only lands if nobody else resolved this turn first. Sanitized rigs + server
    // max HP are written back so both clients render the validated fight.
    const { data:upd, error:uerr } = await sb.from("rng_matches").update({
        host_bot:hostBot, guest_bot:guestBot, host_max:hostS.maxhp, guest_max:guestS.maxhp,
        host_hp:hostHp, guest_hp:guestHp, host_guard:hostGuard, guest_guard:guestGuard,
        host_charge:hostCharge, guest_charge:guestCharge, host_status:hStat, guest_status:gStat,
        turn, active:next, status, winner, last_log:log, updated_at:new Date().toISOString() })
      .eq("code",code).eq("turn",m.turn).eq("active",me).eq("status","live").select("code");
    if(uerr) return fail(uerr);
    if(!upd||!upd.length) return J({error:"not your turn"},409);
    return J({ok:true, status, winner});
  }catch(e){ return fail(e); }
});
