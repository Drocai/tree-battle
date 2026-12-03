// rng-boss — shared co-op World Boss. One global instance with a huge HP pool
// that the whole playerbase chips down together. Each strike deals your bot's
// damage, banks scrap, and tracks your contribution; the finisher gets a
// legendary. Boss respawns (bigger) each cycle. Server-authoritative.
// Request/response shape unchanged: {action:'hit'} -> {ok,dmg,bossHp,max_hp,mine,defeated,reward,cooldownMs,scrap,cores,owned}
//                                    default       -> {ok,boss,mine,top,cooldownMs}
//
// SECURITY PASS (vs v2) — damage was already server-computed; the holes were races:
//  * Cooldown bypass: last_boss was read then blindly written, so N parallel 'hit' requests all passed the
//    5-minute check (N x damage, N x 20 scrap). The cooldown is now claimed with a compare-and-set on
//    rng_players.updated_at — exactly one request per window wins.
//  * Lost boss damage / double finisher: boss hp was read-modify-write, so parallel strikes overwrote each
//    other and two strikers could both see hp<=0 and both get the 5 cores + legendary. The boss write is
//    now a CAS on (cycle, hp, defeated=false); only the strike that actually takes hp to 0 gets the kill.
//  * Respawn race: two requests could both respawn and bump the cycle; the respawn is now conditional.
//  * Damage uses the validated rig (sanitizeBot: owned parts in their own slots, owned tiers only).
//  * Generic 500s.
import { svc, pidOf, CORS, J, statsOf, PARTS_BY_RAR, sanitizeBot, casUpdate, withRetry, CONFLICT, fail } from "./_shared.ts";

const HIT_CD=5*60*1000;                       // 5-minute strike cooldown
const NAMES=['SCRAP TITAN','RUSTZILLA','THE HEAP-MAW','OBLIVION CORE','MEGADON-9','GIGAWRECK'];

async function ensureBoss(sb:any){
  for(let i=0;i<3;i++){
    const {data:b}=await sb.from('rng_boss').select('*').eq('id','current').maybeSingle();
    const now=Date.now();
    if(b && !b.defeated && new Date(b.ends_at).getTime()>=now) return b;
    const cycle=(b?b.cycle:0)+1;
    const max=80000+cycle*20000;
    const row={id:'current',cycle,name:NAMES[Math.floor(Math.random()*NAMES.length)],
      seed:Math.floor(Math.random()*1e9),max_hp:max,hp:max,
      ends_at:new Date(now+7*24*3600*1000).toISOString(),defeated:false};
    if(!b){
      // first ever boss: ignore the duplicate if another request created it a moment ago
      await sb.from('rng_boss').upsert(row,{onConflict:'id',ignoreDuplicates:true});
    }else{
      // respawn only if nobody else already moved to the next cycle
      await sb.from('rng_boss').update(row).eq('id','current').eq('cycle',b.cycle);
    }
  }
  const {data:b}=await sb.from('rng_boss').select('*').eq('id','current').maybeSingle();
  return b;
}

Deno.serve(async (req)=>{
  if(req.method==='OPTIONS')return new Response('ok',{headers:CORS});
  try{
    const body=await req.json().catch(()=>({}));
    const uid=pidOf(body); if(!uid)return J({error:'bad player id'},401);
    const sb=svc();
    const b=await ensureBoss(sb);
    if(!b) return fail('boss missing');

    if(body.action==='hit'){
      if(Number(b.hp)<=0||b.defeated)return J({error:'boss already down'},409);
      // 1) claim the cooldown + the per-strike scrap atomically
      let dmg=0, p:any=null, cdWait=0;
      const claim=await withRetry(async()=>{
        const {data:cur}=await sb.from('rng_players').select('*').eq('id',uid).maybeSingle();
        if(!cur)return J({error:'no profile'},404);
        const now=Date.now(), last=cur.last_boss?new Date(cur.last_boss).getTime():0;
        if(now-last<HIT_CD){ cdWait=HIT_CD-(now-last); return J({error:'cooldown',waitMs:cdWait},429); }
        const atk=statsOf(sanitizeBot(cur.loadout,cur)).atk;   // lvl = profile level, owned tiers
        const d=Math.round(atk*(6+Math.random()*6));
        const myPrev=(cur.boss_cycle===b.cycle)?Number(cur.boss_dmg)||0:0;
        const w=await casUpdate(sb,uid,cur.updated_at,{scrap:(cur.scrap||0)+20,boss_dmg:myPrev+d,boss_cycle:b.cycle,last_boss:new Date().toISOString()},'*');
        if(!w)return CONFLICT;
        dmg=d; p=w; return J({ok:true});
      });
      if(!p) return claim;                                   // cooldown / no profile / busy

      // 2) apply damage to the boss with a CAS so parallel strikes never overwrite each other
      let newHp=0, defeated=false, landed=false, maxHp=Number(b.max_hp);
      for(let i=0;i<8 && !landed;i++){
        const {data:cb}=await sb.from('rng_boss').select('cycle,hp,max_hp,defeated').eq('id','current').maybeSingle();
        if(!cb||cb.cycle!==b.cycle||cb.defeated||Number(cb.hp)<=0) break;   // someone else finished it
        newHp=Math.max(0,Number(cb.hp)-dmg); defeated=newHp<=0; maxHp=Number(cb.max_hp);
        const {data:ok}=await sb.from('rng_boss').update({hp:newHp,defeated})
          .eq('id','current').eq('cycle',cb.cycle).eq('hp',cb.hp).eq('defeated',false).select('id');
        if(ok&&ok.length) landed=true;
        else await new Promise(r=>setTimeout(r,15+Math.floor(Math.random()*40)));
      }
      const reward:any={scrap:20};
      if(!landed){
        // strike + scrap stand (cooldown spent), but the boss fell to someone else first
        return J({ok:true,dmg:0,bossHp:0,max_hp:maxHp,mine:Number(p.boss_dmg)||0,defeated:true,reward,cooldownMs:HIT_CD,scrap:p.scrap,cores:p.cores,owned:p.owned});
      }

      // 3) only the strike that took hp to 0 gets the finisher reward
      if(defeated){
        const pool=PARTS_BY_RAR['l']; const b8=new Uint8Array(1); crypto.getRandomValues(b8);
        const id=pool[b8[0]%pool.length]; reward.cores=5; reward.kill=true; reward.part=id;
        // one atomic statement (sql 005, rng_grant): the kill's cores + legendary can't be lost to a write race
        // one call, no retry: the grant is additive, so retrying after a lost response could pay twice
        let granted=false;
        const {data:g,error:ge}=await sb.rpc('rng_grant',{p_id:uid,p_cores:5,p_part:id});
        if(!ge&&Array.isArray(g)&&g[0]){ p=g[0]; granted=true; }
        if(!granted){ console.error('boss finisher grant failed', b.cycle); reward.cores=0; reward.part=null; reward.grantFailed=true; }
      }
      return J({ok:true,dmg,bossHp:newHp,max_hp:maxHp,mine:Number(p.boss_dmg)||0,defeated,reward,cooldownMs:HIT_CD,scrap:p.scrap,cores:p.cores,owned:p.owned});
    }

    // default: state (only handle + damage of others are returned — never ids)
    const {data:p}=await sb.from('rng_players').select('boss_dmg,boss_cycle,last_boss').eq('id',uid).maybeSingle();
    const mine=(p&&p.boss_cycle===b.cycle)?Number(p.boss_dmg):0;
    const {data:top}=await sb.from('rng_players').select('handle,boss_dmg').eq('boss_cycle',b.cycle).gt('boss_dmg',0).not('handle','is',null).order('boss_dmg',{ascending:false}).limit(10);
    const cd=(p&&p.last_boss)?Math.max(0,HIT_CD-(Date.now()-new Date(p.last_boss).getTime())):0;
    return J({ok:true,boss:{name:b.name,seed:b.seed,hp:Number(b.hp),max_hp:Number(b.max_hp),cycle:b.cycle,ends_at:b.ends_at,defeated:b.defeated},mine,top:top||[],cooldownMs:cd});
  }catch(e){return fail(e);}
});
