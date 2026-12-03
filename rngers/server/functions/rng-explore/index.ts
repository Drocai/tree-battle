import { svc, pidOf, CORS, J, PARTS_BY_RAR, grantPart, casUpdate, withRetry, CONFLICT, fail } from "./_shared.ts";
const CD=10*60*1000; const NODES=5;
Deno.serve(async (req)=>{
  if(req.method==='OPTIONS')return new Response('ok',{headers:CORS});
  try{
    const body=await req.json();
    const uid=pidOf(body); if(!uid)return J({error:'bad player id'},401);
    const sb=svc();
    // SECURITY: the cooldown check and the write are tied together by a compare-and-swap on updated_at; a parallel
    // request that read the same last_explore loses the race, re-reads, and then hits the cooldown.
    return await withRetry(async()=>{
      const {data:p}=await sb.from('rng_players').select('owned,scrap,cores,last_explore,updated_at').eq('id',uid).single();
      if(!p)return J({error:'no profile'},404);
      const now=Date.now(), last=p.last_explore?new Date(p.last_explore).getTime():0;
      if(now-last<CD)return J({error:'cooldown',waitMs:CD-(now-last)},429);
      let scrap=p.scrap||0, cores=p.cores||0; const owned={...(p.owned||{})}; const finds:any[]=[];
      for(let i=0;i<NODES;i++){
        const r=Math.random();
        if(r<0.60){ const amt=12+Math.floor(Math.random()*40); scrap+=amt; finds.push({type:'scrap',amt}); }
        else if(r<0.82){ const ids=Object.keys(owned); const id=ids[Math.floor(Math.random()*ids.length)]||'p1'; if(owned[id])owned[id]={...owned[id],count:(owned[id].count||0)+1}; else owned[id]={count:1,level:1}; finds.push({type:'shard',id}); }
        else if(r<0.93){ cores+=1; finds.push({type:'core',amt:1}); }
        else { const rr=Math.random()<0.72?'c':(Math.random()<0.7?'r':'e'); const pool=PARTS_BY_RAR[rr]; const id=pool[Math.floor(Math.random()*pool.length)]; const g=grantPart(owned,id); finds.push({type:'part',id,rar:rr,isNew:g.isNew}); }
      }
      const np=await casUpdate(sb,uid,p.updated_at,{scrap,cores,owned,last_explore:new Date().toISOString()},'scrap,cores,owned');
      if(!np)return CONFLICT;
      return J({ok:true,finds,nextMs:CD,profile:np});
    });
  }catch(e){return fail(e);}
});
