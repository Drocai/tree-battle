import { svc, pidOf, CORS, J, own, casUpdate, withRetry, CONFLICT, fail } from "./_shared.ts";
// v0.25: stock paint schemes are free (skin: no prices); a skin 'buy' or equip just adds and equips it.
const PRICES:Record<string,Record<number,number>>={skin:{},aura:{1:6,2:6,3:10,4:12,5:15,6:14,7:18},title:{1:3,2:3,3:5,4:5,5:8,6:8,7:12,8:10,9:15}};
const MAXIDX:Record<string,number>={skin:9,aura:7,title:9};
const OWNCOL:Record<string,string>={skin:'skins',aura:'auras',title:'titles'};
const EQCOL:Record<string,string>={skin:'skin',aura:'aura',title:'title'};
Deno.serve(async (req)=>{
  if(req.method==='OPTIONS')return new Response('ok',{headers:CORS});
  try{
    const body=await req.json();
    const uid=pidOf(body); if(!uid)return J({error:'bad player id'},401);
    // SECURITY: own-key lookup; 'type' also builds the select/update column names, so it must be one of the three.
    const type=body.type; const oc=own(OWNCOL,type), ec=own(EQCOL,type); if(!oc||!ec)return J({error:'bad type'},400);
    const idx=body.idx|0; if(idx<0||idx>MAXIDX[type])return J({error:'bad index'},400);
    const sb=svc();
    // SECURITY: compare-and-swap write + retry, so a cosmetic buy can't share one cores read with a parallel spend.
    return await withRetry(async()=>{
      const {data:p}=await sb.from('rng_players').select('cores,updated_at,'+oc+','+ec).eq('id',uid).single();
      if(!p)return J({error:'no profile'},404);
      const raw=(p as any)[oc];
      const owned:number[]=Array.isArray(raw)?[...raw]:(type==='skin'?[0,1,2]:[0]);
      if(type==='skin'){                      // free: add if missing, equip
        if(!owned.includes(idx))owned.push(idx);
        const upd:any={skins:owned,skin:idx};
        const np=await casUpdate(sb,uid,p.updated_at,upd,'cores,'+oc+','+ec);
        if(!np)return CONFLICT;
        return J({ok:true,profile:np});
      }
      if(body.action==='buy'){
        const price=PRICES[type][idx];
        if(!price)return J({error:'not for sale'},400);
        if(owned.includes(idx))return J({error:'already owned'},409);
        if((p.cores||0)<price)return J({error:'not enough cores'},402);
        owned.push(idx);
        const upd:any={cores:(p.cores||0)-price}; upd[oc]=owned; upd[ec]=idx;
        const np=await casUpdate(sb,uid,p.updated_at,upd,'cores,'+oc+','+ec);
        if(!np)return CONFLICT;
        return J({ok:true,profile:np});
      }
      if(!owned.includes(idx))return J({error:'not owned'},402);
      const upd:any={}; upd[ec]=idx;
      const np=await casUpdate(sb,uid,p.updated_at,upd,'cores,'+oc+','+ec);
      if(!np)return CONFLICT;
      return J({ok:true,profile:np});
    });
  }catch(e){return fail(e);}
});
