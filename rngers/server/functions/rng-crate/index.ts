import { svc, pidOf, CORS, J, PARTS, PARTS_BY_RAR, CRATES, rollRarity, grantPart, bumpQuests, own, casUpdate, withRetry, CONFLICT, fail } from "./_shared.ts";
Deno.serve(async (req)=>{
  if(req.method==='OPTIONS')return new Response('ok',{headers:CORS});
  try{
    const body=await req.json();
    const uid=pidOf(body); if(!uid)return J({error:'bad player id'},401);
    const sb=svc();
    // FIRST CRATE: one free salvage crate for a brand-new rig, right after its first fight. It always holds
    // Plasma Hammer (p18), a rare weapon that beats the starter Rust Saber. Only rigs under 2 days old with
    // 3 wins or fewer that don't own p18 yet can claim it, so it pays once per account and never to an
    // established player. No new column: owning p18 is the "already claimed" mark.
    if(body.action==='first'){
      return await withRetry(async()=>{
        const {data:p}=await sb.from('rng_players').select('owned,wins,created_at,daily_quests,updated_at').eq('id',uid).single();
        if(!p)return J({error:'no profile'},404);
        const owned={...(p.owned||{})}, id='p18';
        const young=p.created_at&&(Date.now()-new Date(p.created_at).getTime())<2*86400000;
        if(own(owned,id)||!young||(p.wins||0)>3)return J({error:'not eligible'},409);
        const g=grantPart(owned,id);
        const quests=bumpQuests(Array.isArray(p.daily_quests)?p.daily_quests:[],'crate',1);
        const np=await casUpdate(sb,uid,p.updated_at,{owned,daily_quests:quests},'owned,scrap,cores,pity,daily_quests');
        if(!np)return CONFLICT;
        return J({ok:true,pulls:[{id,rar:'r',isNew:g.isNew,level:g.level}],profile:np});
      });
    }
    // SECURITY: validate the request shape once, before touching the row. own() rejects '__proto__'/'constructor'
    // etc. (CRATES['__proto__'] used to be truthy -> NaN cost, cores written as null, and a free pity pull).
    const isBuy=body.action==='buy';
    const part=isBuy?own(PARTS,body.partId):undefined;
    if(isBuy&&!part)return J({error:'bad part'},400);
    const crate=isBuy?undefined:own(CRATES,body.crate);
    if(!isBuy&&!crate)return J({error:'bad crate'},400);
    const count=body.count===10?10:1;
    // SECURITY: compare-and-swap write + retry, so a crate open can't share one balance read with a parallel spend elsewhere.
    return await withRetry(async()=>{
      const {data:p}=await sb.from('rng_players').select('owned,scrap,cores,pity,daily_quests,updated_at').eq('id',uid).single();
      if(!p)return J({error:'no profile'},404);
      const owned={...(p.owned||{})}; let scrap=p.scrap||0, cores=p.cores||0, pity=p.pity||0;
      if(isBuy){
        if(own(owned,body.partId))return J({error:'already owned'},409);
        if(scrap<part.cost)return J({error:'not enough scrap'},402);
        scrap-=part.cost; owned[body.partId]={count:1,level:1};
        const np=await casUpdate(sb,uid,p.updated_at,{owned,scrap},'owned,scrap,cores,pity');
        if(!np)return CONFLICT;
        return J({ok:true,bought:body.partId,profile:np});
      }
      const total=crate.cost*count;
      if(crate.cur==='scrap'){ if(scrap<total)return J({error:'not enough scrap'},402); scrap-=total; }
      else{ if(cores<total)return J({error:'not enough cores'},402); cores-=total; }
      const pulls=[];
      for(let i=0;i<count;i++){
        const rar=rollRarity(crate.weights,pity);
        if(rar==='e'||rar==='l')pity=0; else pity++;
        const pool=PARTS_BY_RAR[rar];
        const id=pool[Math.floor(Math.random()*pool.length)];
        const g=grantPart(owned,id);
        pulls.push({id,rar,isNew:g.isNew,level:g.level});
      }
      const quests=bumpQuests(Array.isArray(p.daily_quests)?p.daily_quests:[],'crate',count);
      const np=await casUpdate(sb,uid,p.updated_at,{owned,scrap,cores,pity,daily_quests:quests},'owned,scrap,cores,pity,daily_quests');
      if(!np)return CONFLICT;
      return J({ok:true,pulls,profile:np});
    });
  }catch(e){return fail(e);}
});
