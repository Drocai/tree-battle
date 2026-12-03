// rng-challenge — preview a player's public defence rig by their share code (?vs=<ref_code>).
// SECURITY PASS: rate-limited (share codes are short, so unlimited lookups let anyone list every rig),
// the rig is rebuilt from what its owner owns, the handle is cleaned, no internal error text is echoed.
// The fight itself now starts through rng-arena {action:'target', code}, which issues the bank ticket.
import { svc, CORS, J, sanitizeBot, cleanName, fail, clientIp, rateOk } from "./_shared.ts";
import { paintOf } from "./_paint.ts";

Deno.serve(async (req)=>{
  if(req.method==='OPTIONS') return new Response('ok',{headers:CORS});
  try{
    const body=await req.json().catch(()=>({}));
    const code=String(body.code??'').toUpperCase().replace(/[^A-Z0-9]/g,'').slice(0,16);
    if(!code) return J({error:'missing code'},400);
    const sb=svc();
    if(!(await rateOk(sb,'challenge:'+clientIp(req),60,3600))) return J({error:'slow down'},429);
    const {data:rows,error}=await sb.from('rng_players').select('handle,loadout,defense,level,rating,owned,skin,aura').eq('ref_code',code).limit(1);
    if(error) return fail(error);
    const p=rows&&rows[0];
    if(!p||!p.handle) return J({error:'not found'},404);
    const bot:any=sanitizeBot(p.defense||p.loadout||{}, p);
    bot.paint=paintOf(p);                         // v0.25: the challenge card shows their real paint
    return J({ok:true, handle:cleanName(p.handle,14), loadout:bot, level:bot.lvl, rating:Math.round(Number(p.rating)||1000)});
  }catch(e){ return fail(e); }
});
