import { svc, pidOf, CORS, J, PARTS_BY_RAR, CRATES, rollRarity, grantPart, rollQuests, bumpQuests, casUpdate, withRetry, CONFLICT, fail } from "./_shared.ts";
const today=()=>new Date().toISOString().slice(0,10);
const SCAVENGE_CD=45000;
// SECURITY: read only what we need (the old select('*') pulled recovery_hash/ref_code into memory for no reason).
const COLS='scrap,cores,owned,pity,streak,last_login,last_scavenge,daily_quests,updated_at';
Deno.serve(async (req)=>{
  if(req.method==='OPTIONS')return new Response('ok',{headers:CORS});
  try{
    const body=await req.json();
    const uid=pidOf(body); if(!uid)return J({error:'bad player id'},401);
    const sb=svc();
    const {action}=body;
    // SECURITY: each attempt re-reads the row and re-checks cooldown / claimed / once-per-day, and the write is a
    // compare-and-swap on updated_at, so parallel requests can't each pass the check against the same stale row.
    return await withRetry(async()=>{
      const {data:p}=await sb.from('rng_players').select(COLS).eq('id',uid).single();
      if(!p)return J({error:'no profile'},404);
      if(action==='scavenge'){
        const now=Date.now();
        const last=p.last_scavenge?new Date(p.last_scavenge).getTime():0;
        if(now-last<SCAVENGE_CD)return J({error:'cooldown',waitMs:SCAVENGE_CD-(now-last)},429);
        const gain=8+Math.floor(Math.random()*22);
        const scrap=(p.scrap||0)+gain;
        const quests=bumpQuests(Array.isArray(p.daily_quests)?p.daily_quests:[],'scavenge',1);
        const ok=await casUpdate(sb,uid,p.updated_at,{scrap,last_scavenge:new Date().toISOString(),daily_quests:quests});
        if(!ok)return CONFLICT;
        return J({ok:true,gain,scrap,nextMs:SCAVENGE_CD,daily_quests:quests});
      }
      if(action==='claim_quest'){
        const quests=Array.isArray(p.daily_quests)?p.daily_quests:[];
        const q=quests.find((x:any)=>x&&x.id===body.qid);
        if(!q)return J({error:'no such quest'},404);
        if(q.claimed)return J({error:'already claimed'},409);
        if((q.prog||0)<q.goal)return J({error:'not complete'},409);
        q.claimed=true;
        // SECURITY: reward comes from the server-written quest row only; clamp in case of malformed legacy data.
        const rw=q.reward||{};
        const rs=Math.max(0,Math.min(1000,Math.floor(Number(rw.scrap)||0))), rc=Math.max(0,Math.min(10,Math.floor(Number(rw.cores)||0)));
        const scrap=(p.scrap||0)+rs, cores=(p.cores||0)+rc;
        const np=await casUpdate(sb,uid,p.updated_at,{scrap,cores,daily_quests:quests},'scrap,cores,daily_quests');
        if(!np)return CONFLICT;
        return J({ok:true,reward:q.reward,profile:np});
      }
      const t=today();
      if(p.last_login===t) return J({ok:true,already:true,streak:p.streak});
      let streak=1;
      if(p.last_login){
        const prev=new Date(p.last_login+'T00:00:00Z').getTime();
        const diff=Math.round((new Date(t+'T00:00:00Z').getTime()-prev)/86400000);
        streak=(diff===1)?((p.streak||0)+1):1;
      }
      const scrapBonus=20+Math.min(streak,7)*5;
      const coreBonus=(streak%5===0)?1:0;
      const owned={...(p.owned||{})}; let pity=p.pity||0;
      const rar=rollRarity(CRATES.scrap.weights,pity);
      if(rar==='e'||rar==='l')pity=0; else pity++;
      const pool=PARTS_BY_RAR[rar];
      const fid=pool[Math.floor(Math.random()*pool.length)];
      const g=grantPart(owned,fid);
      const quests=rollQuests();
      const scrap=(p.scrap||0)+scrapBonus, cores=(p.cores||0)+coreBonus;
      const np=await casUpdate(sb,uid,p.updated_at,{streak,last_login:t,scrap,cores,owned,pity,daily_quests:quests},'streak,scrap,cores,owned,pity,level,xp,rank,wins,losses,loadout,handle,last_scavenge,rating,season_points,daily_quests,skin,skins,defense,raids');
      if(!np)return CONFLICT;
      return J({ok:true,streak,scrapBonus,coreBonus,freePart:{id:fid,rar,isNew:g.isNew},profile:np});
    });
  }catch(e){return fail(e);}
});
