import { svc, pidOf, CORS, J, PARTS, PARTS_BY_RAR, own, casUpdate, withRetry, CONFLICT, fail } from "./_shared.ts";
const NEXT:Record<string,string>={c:'r',r:'e',e:'l'};
Deno.serve(async (req)=>{
  if(req.method==='OPTIONS')return new Response('ok',{headers:CORS});
  try{
    const body=await req.json();
    const uid=pidOf(body); if(!uid)return J({error:'bad player id'},401);
    const rar=body.rar; const up=own(NEXT,rar); if(!up)return J({error:'cannot fuse that rarity'},400);
    const ids:string[]=Array.isArray(body.parts)?body.parts.slice(0,3):[];
    if(ids.length!==3 || new Set(ids).size!==3)return J({error:'pick 3 distinct parts'},400);
    // SECURITY: ids must be real own part keys of the stated rarity (no prototype keys / non-strings).
    for(const id of ids){ const pt=own(PARTS,id); if(!pt||pt.rar!==rar)return J({error:'parts must all be '+rar},400); }
    const sb=svc();
    // SECURITY: compare-and-swap write + retry, so a fuse and a parallel crate/upgrade can't overwrite each other's owned map.
    return await withRetry(async()=>{
      const {data:p}=await sb.from('rng_players').select('owned,updated_at').eq('id',uid).single();
      if(!p)return J({error:'no profile'},404);
      const owned={...(p.owned||{})};
      for(const id of ids){ const o=own(owned,id); if(!o||(o.count||0)<1)return J({error:'you do not own those parts'},402); }
      for(const id of ids){ owned[id]={...owned[id],count:(owned[id].count||0)-1}; if(owned[id].count<=0) delete owned[id]; }
      const pool=PARTS_BY_RAR[up]; const got=pool[Math.floor(Math.random()*pool.length)];
      if(owned[got])owned[got]={...owned[got],count:(owned[got].count||0)+1}; else owned[got]={count:1,level:1};
      const np=await casUpdate(sb,uid,p.updated_at,{owned},'owned');
      if(!np)return CONFLICT;
      return J({ok:true,got,rar:up,profile:np});
    });
  }catch(e){return fail(e);}
});
