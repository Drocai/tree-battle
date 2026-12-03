// rng-bank — banks a finished fight. SECURITY PASS + REMATCH rewrite.
//
// What changed and why:
//  * Ghost / PvE results need the one-use ticket rng-arena issued for that fight. Mode, foe and foe level
//    come from the ticket, not the client (before: any client could claim mode:'pvp', any foe level and an
//    opponent rating up to 3000, and bank a win every 4 s forever).
//  * Live PvP wins are checked against the finished match on the server: the match must be done, this
//    player must hold the winning seat, and each player can bank a match once (table rng_banked).
//    Cores still only come from live PvP.
//  * Rival rules (see _rival.ts): unlimited Fight Again on the same rig, the first 10 wins pay in full,
//    then that rig pays nothing for 20 minutes. Streak tiers at 3, 5, 10 and every 5 after.
//  * At most DAILY_PAID_WINS paid wins per player per UTC-ish day (rolling 24 h window).
//  * The defender's raid log records the attacker's public share code so Revenge works.
//  * Every write is compare-and-set on updated_at (parallel banks used to both pay from one balance).
//
// Still client-trusted: whether a ghost / PvE fight was won (the fight is simulated in the browser).
// The caps above bound what a forged win can earn. Full fix = server replay with a seeded RNG.
//
// POST {playerId, result:'win'|'loss', ticket}                 -> ghost / pve
// POST {playerId, mode:'pvp', code}                            -> live pvp (result decided by the server)
import { svc, pidOf, CORS, J, rankFor, xpForLvl, eloDelta, bumpQuests, fail, clientIp, rateOk,
         casUpdate, withRetry, CONFLICT } from "./_shared.ts";
import { rivalStep, pruneRivals, TICKET_MIN_MS, TICKET_MAX_MS, DAILY_PAID_WINS } from "./_rival.ts";

const num=(v:any,d=0)=>{ const n=Number(v); return Number.isFinite(n)?n:d; };
const BANK_MIN_MS=4000;
const RET='scrap,cores,xp,level,wins,losses,rank,rating,season_points,daily_quests,raids';

// Which seat (if any) did this player hold in match `code`, and how did it end?
async function pvpOutcome(sb:any, uid:string, code:string){
  const {data:m}=await sb.from('rng_matches').select('code,status,winner,host_id,guest_id,host_bot,guest_bot').eq('code',code).maybeSingle();
  if(!m) return {error:'match not found'};
  if(m.status!=='done'||!m.winner) return {error:'match not finished'};
  let hostPid=m.host_id, guestPid=m.guest_id;
  const seats=await sb.from('rng_match_seats').select('host_pid,guest_pid').eq('code',code).maybeSingle();
  if(!seats.error && seats.data){ hostPid=seats.data.host_pid; guestPid=seats.data.guest_pid; }
  const side= hostPid===uid ? 'host' : guestPid===uid ? 'guest' : null;
  if(!side) return {error:'not your match'};
  const foePid= side==='host'?guestPid:hostPid;
  const foeBot= side==='host'?m.guest_bot:m.host_bot;
  return {won:m.winner===side, foePid, foeLvl:Math.max(1,num(foeBot?.lvl,1))};
}

Deno.serve(async (req)=>{
  if(req.method==='OPTIONS')return new Response('ok',{headers:CORS});
  try{
    const body=await req.json().catch(()=>({}));
    const uid=pidOf(body); if(!uid)return J({error:'bad player id'},401);
    const sb=svc();
    if(!(await rateOk(sb,'bank:'+uid,300,3600)) || !(await rateOk(sb,'bank:'+clientIp(req),900,3600)))
      return J({error:'slow down'},429);

    // ---- live pvp: verify on the server, then claim the match once ----
    let pvp:any=null, claimed=false;
    if(body.mode==='pvp'){
      const code=String(body.code??'').toUpperCase().replace(/[^A-Z0-9]/g,'').slice(0,8);
      if(!code) return J({error:'missing match code'},400);
      const out=await pvpOutcome(sb,uid,code);
      if((out as any).error) return J({error:(out as any).error},409);
      const {error:ce}=await sb.from('rng_banked').insert({code,pid:uid});
      if(ce){ if((ce as any).code==='23505') return J({error:'already banked'},409); return fail(ce); }
      claimed=true;
      let foeR=1000;
      if(out.foePid){ const {data:f}=await sb.from('rng_players').select('rating').eq('id',out.foePid).maybeSingle(); if(f) foeR=num(f.rating,1000); }
      pvp={code, won:out.won, foeLvl:out.foeLvl, foeR};
    }

    const bankStart=Date.now();
    let paidSlot:boolean|null=null;   // the daily paid-win slot is taken once per request, not once per retry
    let res:Response;
    try{ res=await withRetry(async ()=>{
      const {data:p,error:pe}=await sb.from('rng_players').select('*').eq('id',uid).maybeSingle();
      if(pe) return fail(pe);
      if(!p) return J({error:'no profile'},404);
      const now=Date.now(), lastBank=p.last_bank?new Date(p.last_bank).getTime():0;
      if(now-lastBank<BANK_MIN_MS) return J({error:'banking too fast',waitMs:BANK_MIN_MS-(now-lastBank)},429);

      let mode:'pvp'|'ghost'|'pve', won:boolean, foeLevel:number, oppR=1000, t:any=null;
      if(pvp){ mode='pvp'; won=pvp.won; foeLevel=pvp.foeLvl; oppR=Math.max(100,Math.min(3000,pvp.foeR)); }
      else {
        t=p.pending;
        const tid=String(body.ticket??'');
        if(!t||!t.tid||!tid||t.tid!==tid) return J({error:'no fight to bank — update the game',reload:true},426);
        const age=now-num(t.ts,0);
        if(age<TICKET_MIN_MS) return J({error:'fight too short'},409);
        if(age>TICKET_MAX_MS) return J({error:'fight expired'},409);
        mode= t.kind==='ghost'?'ghost':'pve';
        won= body.result==='win';
        foeLevel=Math.max(1,num(t.fl,1));
        if(mode==='ghost') oppR=Math.max(100,Math.min(3000,num(t.rating,1000)));
      }
      const fl=Math.max(1,Math.min((p.level||1)+3, foeLevel));
      const competitive= mode!=='pve';

      // rival rules for ghost fights (Fight Again on the same rig)
      let rivals=(p.rivals&&typeof p.rivals==='object')?{...p.rivals}:{};
      let rival:any=null, paid=true;
      if(mode==='ghost' && t?.id){
        const step=rivalStep(rivals[t.id], won, now);
        step.rv.h=t.handle;
        rivals[t.id]=step.rv; rivals._last=t.id; rivals=pruneRivals(rivals);
        paid=step.paid;
        rival={handle:t.handle, streak:step.rv.streak, best:step.rv.best, paidLeft:step.paidLeft,
               cdUntil:step.onCd?step.rv.cdUntil:0, tier:step.tier, paid:step.paid};
      }
      // daily paid-win cap (only counts wins that would pay)
      let capped=false;
      if(won && paid){ if(paidSlot===null) paidSlot=await rateOk(sb,'paidwin:'+uid,DAILY_PAID_WINS,86400); if(!paidSlot){ paid=false; capped=true; } }

      let {scrap,xp,level,wins,losses,cores,rating,season_points}=p;
      const quests=Array.isArray(p.daily_quests)?p.daily_quests:[];
      let lvlup=false, ratingDelta=0; const reward={xp:0,scrap:0,cores:0};
      if(won){
        wins++;
        if(paid){
          reward.xp=40+fl*15; reward.scrap=25+fl*10; if(mode==='pvp') reward.cores=1;
          xp+=reward.xp; scrap+=reward.scrap; cores+=reward.cores;
          while(xp>=xpForLvl(level)){xp-=xpForLvl(level);level++;lvlup=true;}
          bumpQuests(quests,'win'); if(competitive) bumpQuests(quests,'pvp');
          if(competitive){ ratingDelta=Math.max(1,eloDelta(rating,oppR,true)); rating+=ratingDelta; season_points+=(mode==='pvp'?20:12); }
          else season_points+=5;
        }
      } else {
        losses++;
        if(paid){ reward.scrap=5; scrap+=5;
          if(competitive){ ratingDelta=eloDelta(rating,oppR,false); rating=Math.max(100,rating+ratingDelta); } }
      }
      const upd:any={scrap,xp,level,wins,losses,cores,rank:rankFor(wins),rating,season_points,daily_quests:quests,
        last_bank:new Date(now).toISOString()};
      if(t){ upd.pending=null; }            // the ticket is spent in the same compare-and-set write
      if(mode==='ghost') upd.rivals=rivals;
      const np=await casUpdate(sb,uid,p.updated_at,upd,RET);
      if(!np) return CONFLICT;

      // two-sided ghost ladder: defender's rating (paid fights only) + raid log (always, for Revenge)
      if(mode==='ghost' && t?.id){
        for(let i=0;i<3;i++){
          const {data:def}=await sb.from('rng_players').select('rating,raids,updated_at').eq('id',t.id).maybeSingle();
          if(!def) break;
          const defWon=!won;
          const dDelta= paid ? eloDelta(num(def.rating,1000), num(p.rating,1000), defWon) : 0;
          const entry:any={by:String(p.handle||'A RIG').slice(0,14), code:p.ref_code||null, won:defWon, ts:now};
          if(rival && rival.streak>=3 && !defWon) entry.streak=rival.streak;
          const raids=[entry, ...(Array.isArray(def.raids)?def.raids:[])].slice(0,12);
          const ok=await casUpdate(sb,t.id,def.updated_at,{rating:Math.max(100,num(def.rating,1000)+dDelta),raids});
          if(ok) break;
        }
      }
      return J({ok:true,mode,won,reward,lvlup,ratingDelta,capped,rival,profile:np});
    }); }catch(e){ res=fail(e); }
    // if the bank never landed, release the pvp claim so the player can retry. After a thrown error the
    // payout write may still have committed, so only release when the player's last_bank shows it didn't.
    if(claimed && res.status!==200){
      let landed=false;
      if(res.status>=500){ const {data:chk}=await sb.from('rng_players').select('last_bank').eq('id',uid).maybeSingle();
        landed=!!(chk&&chk.last_bank&&new Date(chk.last_bank).getTime()>=bankStart); }
      if(!landed) await sb.from('rng_banked').delete().eq('code',pvp.code).eq('pid',uid);
    }
    return res;
  }catch(e){ return fail(e); }
});
