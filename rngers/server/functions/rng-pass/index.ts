import { svc, pidOf, CORS, J, PARTS_BY_RAR, casUpdate, withRetry, CONFLICT, fail } from "./_shared.ts";
const PREMIUM_COST=40;
const PASS=[{free:{scrap:50},prem:{cores:2}},{free:{scrap:80},prem:{part:'r'}},{free:{cores:1},prem:{scrap:150}},{free:{scrap:100},prem:{part:'e'}},{free:{cores:1},prem:{cores:3}},{free:{scrap:120},prem:{part:'e'}},{free:{cores:2},prem:{scrap:200}},{free:{scrap:150},prem:{part:'l'}},{free:{cores:2},prem:{cores:5}},{free:{part:'e'},prem:{part:'l'}}];
function grant(reward:any, st:any){ if(reward.scrap)st.scrap+=reward.scrap; if(reward.cores)st.cores+=reward.cores; if(reward.part){const pool=PARTS_BY_RAR[reward.part];const id=pool[Math.floor(Math.random()*pool.length)];const o=st.owned[id];if(o)st.owned[id]={...o,count:(o.count||0)+1};else st.owned[id]={count:1,level:1};st.gotPart=id;} }
Deno.serve(async (req)=>{
  if(req.method==='OPTIONS')return new Response('ok',{headers:CORS});
  try{
    const body=await req.json();
    const uid=pidOf(body); if(!uid)return J({error:'bad player id'},401);
    const sb=svc();
    // SECURITY: compare-and-swap write + retry, so buying premium / claiming a tier can't share one cores read with a parallel spend.
    return await withRetry(async()=>{
      const {data:p}=await sb.from('rng_players').select('scrap,cores,owned,season_points,pass_premium,pass_claimed,updated_at').eq('id',uid).single();
      if(!p)return J({error:'no profile'},404);
      if(body.action==='buy_premium'){
        // Premium is bought with in-game cores only (no real-money path here).
        if(p.pass_premium)return J({error:'already premium'},409);
        if((p.cores||0)<PREMIUM_COST)return J({error:'not enough cores'},402);
        const np=await casUpdate(sb,uid,p.updated_at,{cores:(p.cores||0)-PREMIUM_COST,pass_premium:true},'scrap,cores,pass_premium,pass_claimed');
        if(!np)return CONFLICT;
        return J({ok:true,profile:np});
      }
      const tier=body.tier|0, track=body.track==='prem'?'prem':'free';
      if(tier<0||tier>=PASS.length)return J({error:'bad tier'},400);
      // NOTE: season_points is written by the battle/bank path; if that trusts the client, tiers can be unlocked early.
      const reached=Math.floor((p.season_points||0)/100);
      if(tier>=reached)return J({error:'tier locked'},409);
      if(track==='prem'&&!p.pass_premium)return J({error:'premium locked'},402);
      const key=track[0]+tier, claimed=Array.isArray(p.pass_claimed)?[...p.pass_claimed]:[];
      if(claimed.includes(key))return J({error:'already claimed'},409);
      const st={scrap:p.scrap||0,cores:p.cores||0,owned:{...(p.owned||{})},gotPart:null as string|null};
      grant(PASS[tier][track], st);
      claimed.push(key);
      const np=await casUpdate(sb,uid,p.updated_at,{scrap:st.scrap,cores:st.cores,owned:st.owned,pass_claimed:claimed},'scrap,cores,owned,pass_claimed,season_points,pass_premium');
      if(!np)return CONFLICT;
      return J({ok:true,gotPart:st.gotPart,profile:np});
    });
  }catch(e){return fail(e);}
});
