// rng-season: 14-day competitive seasons. On rollover, pay cores by the division you finished in and
// soft-reset rating toward 1000. Grant-once via last_season. A scheduled job (rng_process_season_rollover)
// may pay out OFFLINE players; both paths stash the result in season_pending, which this fn returns and
// clears so the SEASON COMPLETE celebration still fires exactly once on the player's next visit.
// Season number is read from Postgres (rng_season_now) so the edge fn, the cron, and the DB all agree
// on one clock — the Deno runtime clock can be skewed in sandboxed deploys. last_season NULL = brand-new.
// Request/response shape unchanged.
//
// SECURITY PASS (vs v4):
//  * Double payout: last_season was read then blindly written, so N parallel calls right after a season
//    boundary each paid the division reward (up to 50 cores each). The payout write is now a compare-and-set
//    on (last_season, updated_at); only one call per season can pay. It also bumps updated_at so other
//    functions' CAS writes notice the balance changed (previously this fn left updated_at untouched).
//  * Clearing season_pending is conditional too, so the celebration payload is returned once.
//  * Only the player's own row is ever touched; who-can-trigger: any client, but it can only settle its own
//    finished season once. The SQL rollover RPC is no longer executable by anon (sql/001_security.sql).
//  * Generic 500s.
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";
const CORS={'Access-Control-Allow-Origin':'*','Access-Control-Allow-Headers':'authorization, x-client-info, apikey, content-type','Access-Control-Allow-Methods':'POST, OPTIONS'};
function J(o:any,s=200){return new Response(JSON.stringify(o),{status:s,headers:{...CORS,'Content-Type':'application/json'}});}
function svc(){return createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!);}
function pidOf(body:any){const p=(body?.playerId||'').toString().trim();return /^pl_[a-z0-9]{6,40}$/i.test(p)?p:null;}
function fail(e:unknown){ console.error(e); return J({error:'server error'},500); }
function nextStamp(prev:unknown){ const old=prev?new Date(String(prev)).getTime():0; return new Date(Math.max(Date.now(),(Number.isFinite(old)?old:0)+1)).toISOString(); }
const EPOCH=Date.UTC(2026,5,1), LEN=14*86400*1000;
async function seasonNow(sb:any){
  try{ const { data } = await sb.rpc('rng_season_now'); if(data&&typeof data.season==='number') return {season:data.season, endsInMs:Math.round(data.endsInMs)}; }catch(_){}
  const cur=Math.max(0,Math.floor((Date.now()-EPOCH)/LEN));            // fallback: runtime clock
  return {season:cur, endsInMs:(EPOCH+(cur+1)*LEN)-Date.now()};
}
const DIVS:[number,string,number][]=[[0,'BRONZE',2],[1060,'SILVER',5],[1160,'GOLD',10],[1290,'PLATINUM',18],[1440,'DIAMOND',30],[1620,'APEX',50]];
function divOf(r:number){let d=DIVS[0];for(const x of DIVS){if(r>=x[0])d=x;}return d;}
Deno.serve(async (req)=>{
  if(req.method==='OPTIONS') return new Response('ok',{headers:CORS});
  try{
    const body=await req.json().catch(()=>({})); const uid=pidOf(body); if(!uid) return J({error:'bad player id'},401);
    const sb=svc();
    const { season:cur, endsInMs:endsIn } = await seasonNow(sb);
    for(let attempt=0; attempt<4; attempt++){
      const { data:p, error } = await sb.from('rng_players').select('rating,last_season,cores,season_pending,updated_at').eq('id',uid).maybeSingle();
      if(error) return fail(error);
      if(!p) return J({error:'not found'},404);
      let ls=p.last_season, pend=p.season_pending, cores=p.cores||0, rating=p.rating||1000;
      if(ls===null||ls===undefined){
        await sb.from('rng_players').update({last_season:cur}).eq('id',uid).is('last_season',null);
        return J({ok:true,changed:false,season:cur,endsInMs:endsIn});
      }
      if(ls<cur){
        const d=divOf(rating), reward=d[2], newRating=Math.round(1000+(rating-1000)*0.4), newCores=cores+reward;
        pend={season:cur, endedSeason:ls, division:d[1], reward, oldRating:rating, newRating};
        // CAS: lands only if neither the season marker nor the row changed since we read it
        const { data:w, error:uerr } = await sb.from('rng_players')
          .update({cores:newCores, rating:newRating, last_season:cur, season_pending:pend, updated_at:nextStamp(p.updated_at)})
          .eq('id',uid).eq('last_season',ls).eq('updated_at',p.updated_at).select('id').maybeSingle();
        if(uerr) return fail(uerr);
        if(!w){ await new Promise(r=>setTimeout(r,20+Math.floor(Math.random()*60))); continue; }   // re-read and re-check
        cores=newCores; rating=newRating;
      }
      if(pend){
        // only the call that actually clears it shows the celebration
        const { data:cl } = await sb.from('rng_players').update({season_pending:null}).eq('id',uid).not('season_pending','is',null).select('id').maybeSingle();
        if(!cl) return J({ok:true,changed:false,season:cur,endsInMs:endsIn});
        return J({ok:true,changed:true,season:pend.season,endedSeason:pend.endedSeason,division:pend.division,reward:pend.reward,oldRating:pend.oldRating,newRating:pend.newRating,endsInMs:endsIn,profile:{cores,rating}});
      }
      return J({ok:true,changed:false,season:cur,endsInMs:endsIn});
    }
    return J({error:'busy, try again'},409);
  }catch(e){ return fail(e); }
});
