import { svc, pidOf, CORS, J, PARTS_BY_RAR, casUpdate, withRetry, CONFLICT, fail } from "./_shared.ts";
const DROP_CD=12*3600*1000, DROP_CORES=2, C2S=100, S2C=300;
const num=(v:any,d=1)=>{ const n=Math.floor(Number(v)); return Number.isFinite(n)&&n>0?Math.min(n,99):d; };
Deno.serve(async (req)=>{
  if(req.method==='OPTIONS')return new Response('ok',{headers:CORS});
  try{
    const body=await req.json();
    const uid=pidOf(body); if(!uid)return J({error:'bad player id'},401);
    const sb=svc();
    // SECURITY: every write below is a compare-and-swap on updated_at with retry. Before, an exchange could run in
    // parallel with a crate/cosmetic/pass purchase and both would subtract from the same cores read (paid once, got both).
    return await withRetry(async()=>{
      const {data:p}=await sb.from('rng_players').select('scrap,cores,owned,last_drop,bundle_bought,updated_at').eq('id',uid).single();
      if(!p)return J({error:'no profile'},404);
      const scrap0=p.scrap||0, cores0=p.cores||0;
      if(body.action==='drop'){
        const now=Date.now(), last=p.last_drop?new Date(p.last_drop).getTime():0;
        if(now-last<DROP_CD)return J({error:'cooldown',waitMs:DROP_CD-(now-last)},429);
        const np=await casUpdate(sb,uid,p.updated_at,{cores:cores0+DROP_CORES,last_drop:new Date().toISOString()},'scrap,cores,last_drop');
        if(!np)return CONFLICT;
        return J({ok:true,gain:DROP_CORES,nextMs:DROP_CD,profile:np});
      }
      if(body.action==='exchange'){
        const n=num(body.amount,1);
        if(body.dir==='c2s'){ if(cores0<n)return J({error:'not enough cores'},402); const np=await casUpdate(sb,uid,p.updated_at,{cores:cores0-n,scrap:scrap0+n*C2S},'scrap,cores'); if(!np)return CONFLICT; return J({ok:true,profile:np}); }
        if(body.dir==='s2c'){ const cost=n*S2C; if(scrap0<cost)return J({error:'not enough scrap'},402); const np=await casUpdate(sb,uid,p.updated_at,{scrap:scrap0-cost,cores:cores0+n},'scrap,cores'); if(!np)return CONFLICT; return J({ok:true,profile:np}); }
        return J({error:'bad dir'},400);
      }
      if(body.action==='bundle'){
        // NOTE: this is the free one-time "STARTER CACHE" (client labels it CLAIM FREE CACHE); no payment is involved.
        // If it is ever sold for real money, this branch must verify a payment server-side first.
        if(p.bundle_bought)return J({error:'already claimed'},409);
        const owned={...(p.owned||{})}; const pool=PARTS_BY_RAR['e']; const id=pool[Math.floor(Math.random()*pool.length)];
        if(owned[id])owned[id]={...owned[id],count:(owned[id].count||0)+1}; else owned[id]={count:1,level:1};
        const np=await casUpdate(sb,uid,p.updated_at,{scrap:scrap0+200,cores:cores0+5,owned,bundle_bought:true},'scrap,cores,owned,bundle_bought');
        if(!np)return CONFLICT;
        return J({ok:true,gotPart:id,profile:np});
      }
      return J({error:'bad action'},400);
    });
  }catch(e){return fail(e);}
});
