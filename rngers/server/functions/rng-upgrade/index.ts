import { svc, pidOf, CORS, J, PARTS, maxLvlFor, upgradeCost, own, casUpdate, withRetry, CONFLICT, fail } from "./_shared.ts";
Deno.serve(async (req)=>{
  if(req.method==='OPTIONS')return new Response('ok',{headers:CORS});
  try{
    const body=await req.json();
    const uid=pidOf(body); if(!uid)return J({error:'bad player id'},401);
    // SECURITY: own-key lookup (no prototype keys).
    const part=own(PARTS,body.partId);
    if(!part)return J({error:'bad part'},400);
    const sb=svc();
    // SECURITY: compare-and-swap write + retry (an upgrade could previously share one scrap read with a parallel spend).
    return await withRetry(async()=>{
      const {data:p}=await sb.from('rng_players').select('owned,scrap,cores,updated_at').eq('id',uid).single();
      if(!p)return J({error:'no profile'},404);
      const owned={...(p.owned||{})}; const o0=own(owned,body.partId);
      if(!o0||typeof o0!=='object')return J({error:'not owned'},404);
      const o={...o0}; owned[body.partId]=o;
      const lvl=Math.max(1,Math.floor(Number(o.level)||1)), cnt=Math.max(1,Math.floor(Number(o.count)||1));
      const cap=maxLvlFor(part.rar);
      if(lvl>=cap)return J({error:'max level'},409);
      const c=upgradeCost(lvl);
      if((cnt-1) < c.shards)return J({error:'need more shards'},402);
      if((p.scrap||0) < c.scrap)return J({error:'not enough scrap'},402);
      o.count=cnt-c.shards; o.level=lvl+1;
      const scrap=(p.scrap||0)-c.scrap;
      const np=await casUpdate(sb,uid,p.updated_at,{owned,scrap},'owned,scrap,cores');
      if(!np)return CONFLICT;
      return J({ok:true,partId:body.partId,level:o.level,profile:np});
    });
  }catch(e){return fail(e);}
});
