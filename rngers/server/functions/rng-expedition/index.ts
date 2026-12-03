// rng-expedition: a server-authoritative push-your-luck salvage RUN. Traverse a 6-node path into the
// Heap; each step you PUSH deeper for a bigger haul or EXTRACT to bank it. Skirmishes/elite/warden are
// resolved server-side from your rig's real power, so loot can't be forged. The accumulated haul is only
// granted to your profile on EXTRACT — die to the warden and you lose everything unbanked. Tension is the point.
// Tracks a personal-best depth (exp_best) for a replay hook, and feeds the daily scavenge quest on extract.
import { svc, pidOf, CORS, J, statsOf, PARTS, PARTS_BY_RAR, grantPart, bumpQuests, own, casUpdate, withRetry, CONFLICT, fail } from "./_shared.ts";
const CD=8*60*1000, MAXD=6;
// SECURITY: only count equipped parts the player actually owns (loadout is written elsewhere; don't let an
// unowned legendary in the loadout inflate power and win chance). The client's default bot starts with the
// common starter parts p1/p3/p5, so those always count even if a legacy save lacks them in `owned`.
const STARTER=new Set(['p1','p3','p5']);
function botOf(p:any){ const lo=p.loadout||{}; const owned=p.owned||{}; const lv:Record<string,number>={}; for(const id in owned) lv[id]=owned[id]?.level||1;
  const bot:any={...lo, lvl:p.level||1, lv}; for(const sl of ['head','chassis','weapon','core','mod']){ const id=bot[sl]; if(id!=null && !(own(PARTS,id)&&(own(owned,id)||STARTER.has(id)))) bot[sl]=null; } return bot; }
function powerOf(bot:any){ const s=statsOf(bot); return s.atk + s.def*0.8 + s.maxhp*0.18; }
function winChance(power:number, depth:number){ const threat=power*(0.5+depth*0.10); const z=(power-threat)/(power*0.22||1); const p=1/(1+Math.exp(-z)); return Math.max(0.12, Math.min(0.94, p)); }
function ri(a:number,b:number){ return a+Math.floor(Math.random()*(b-a+1)); }
function rarFor(depth:number, boost:number){ const r=Math.random()*100 - depth*3 - (boost||0); if(r<2) return 'l'; if(r<15) return 'e'; if(r<46) return 'r'; return 'c'; }
function dropPart(depth:number, boost:number, haul:any){ const rar=rarFor(depth,boost); const pool=PARTS_BY_RAR[rar]; const id=pool[Math.floor(Math.random()*pool.length)]; const seen=new Set([...(haul.parts||[]).map((x:any)=>x.id)]); haul.parts.push({id, rar, isNew:!seen.has(id)}); return {id,rar}; }
function genPath(){ return ['salvage', Math.random()<0.5?'cache':'salvage', Math.random()<0.5?'relic':'skirmish', Math.random()<0.5?'skirmish':'cache', 'elite', 'warden']; }
Deno.serve(async (req)=>{
  if(req.method==='OPTIONS') return new Response('ok',{headers:CORS});
  try{
    const body=await req.json(); const uid=pidOf(body); if(!uid) return J({error:'bad player id'},401);
    const action=(body.action||'enter');
    const sb=svc();
    // SECURITY: every write is a compare-and-swap on updated_at (with re-read + retry). Before, 'step' and 'extract'
    // sent in parallel could both read the same run: extract banked the haul and cleared the run, then step's
    // blind write put the run (haul included) back, so the same haul could be extracted again and again.
    return await withRetry(async()=>{
      const { data:p } = await sb.from('rng_players').select('owned,scrap,cores,loadout,level,expedition,last_expedition,exp_best,daily_quests,updated_at').eq('id',uid).single();
      if(!p) return J({error:'no profile'},404);
      const bot=botOf(p); const power=Math.round(powerOf(bot)); const best0=p.exp_best||0;
      let run=p.expedition;

      if(action==='enter'){
        // resume an in-progress run, and a finished one whose haul wasn't extracted yet (extract clears it)
        if(run && (!run.done || !run.dead)) return J({ok:true, run, power, best:best0, resumed:true});
        const now=Date.now(), last=p.last_expedition?new Date(p.last_expedition).getTime():0;
        if(now-last<CD) return J({error:'cooldown', waitMs:CD-(now-last)},429);
        run={ path:genPath(), pos:0, maxd:MAXD, haul:{scrap:0,cores:0,parts:[],shards:[]}, done:false, dead:false };
        const ok=await casUpdate(sb,uid,p.updated_at,{expedition:run, last_expedition:new Date().toISOString()});
        if(!ok) return CONFLICT;
        return J({ok:true, run, power, best:best0});
      }

      if(action==='step'){
        if(!run || run.done) return J({error:'no active run'},409);
        if(run.pos>=run.maxd) return J({error:'at the end — extract'},409);
        run.pos++; const depth=run.pos; const node=run.path[depth-1]; const h=run.haul;
        const out:any={node, depth, gained:{scrap:0,cores:0}};
        if(node==='salvage'){ const s=14+depth*7+ri(0,12); h.scrap+=s; out.gained.scrap=s; }
        else if(node==='cache'){ const s=22+depth*10+ri(0,20); h.scrap+=s; out.gained.scrap=s; if(Math.random()<0.30+depth*0.03){ h.cores+=1; out.gained.cores=1; } }
        else if(node==='relic'){ const d=dropPart(depth,8,h); out.part=d; const s=8+depth*4; h.scrap+=s; out.gained.scrap=s; }
        else if(node==='skirmish'){ const wc=winChance(power,depth); const win=Math.random()<wc; out.win=win; out.chance=Math.round(wc*100);
          if(win){ const s=20+depth*9+ri(0,16); h.scrap+=s; out.gained.scrap=s; if(Math.random()<0.4){ const ids=Object.keys(p.owned||{}); const id=ids[Math.floor(Math.random()*ids.length)]||'p1'; h.shards.push(id); out.shard=id; } }
          else { const lost=Math.round(h.scrap*0.30); h.scrap-=lost; out.lostScrap=lost; } }
        else if(node==='elite'){ const wc=winChance(power,depth); const win=Math.random()<wc; out.win=win; out.chance=Math.round(wc*100);
          if(win){ const s=40+depth*12+ri(0,20); h.scrap+=s; out.gained.scrap=s; h.cores+=1; out.gained.cores=1; if(Math.random()<0.5){ out.part=dropPart(depth,14,h); } }
          else { run.dead=true; run.done=true; out.fatal=true; } }
        else if(node==='warden'){ const wc=winChance(power,depth); const win=Math.random()<wc; out.win=win; out.chance=Math.round(wc*100);
          if(win){ const s=80+depth*16+ri(0,30); h.scrap+=s; out.gained.scrap=s; h.cores+=2; out.gained.cores=2; out.part=dropPart(depth,50,h); }
          else { run.dead=true; run.done=true; out.fatal=true; } }
        if(run.pos>=run.maxd && !run.dead) run.done=true;        // cleared the warden — ready to bank
        const best=Math.max(best0, run.pos);                     // deepest reached counts even if you later die
        const ok=await casUpdate(sb,uid,p.updated_at,{expedition:run, exp_best:best});
        if(!ok) return CONFLICT;
        return J({ok:true, outcome:out, run, power, best});
      }

      if(action==='extract'){
        if(!run) return J({error:'no run'},409);
        const banked={scrap:0,cores:0,parts:[] as any[],shards:0};
        if(!run.dead){
          const owned={...(p.owned||{})}; let scrap=p.scrap||0, cores=p.cores||0; const h=run.haul||{scrap:0,cores:0,parts:[],shards:[]};
          // SECURITY: the haul is server-written, but clamp anyway so a malformed row can't mint huge/negative values.
          const hs=Math.max(0,Math.min(5000,Math.floor(Number(h.scrap)||0))), hc=Math.max(0,Math.min(20,Math.floor(Number(h.cores)||0)));
          scrap+=hs; cores+=hc; banked.scrap=hs; banked.cores=hc;
          for(const pt of (Array.isArray(h.parts)?h.parts:[]).slice(0,10)){ if(!own(PARTS,pt?.id)) continue; const g=grantPart(owned, pt.id); banked.parts.push({id:pt.id, rar:pt.rar, isNew:g.isNew}); }
          for(const id of (Array.isArray(h.shards)?h.shards:[]).slice(0,10)){ if(!own(PARTS,id)) continue; if(owned[id]) owned[id]={...owned[id],count:(owned[id].count||1)+1}; else owned[id]={count:1,level:1}; banked.shards++; }
          const quests=bumpQuests(Array.isArray(p.daily_quests)?p.daily_quests:[], 'scavenge', 1);   // an expedition counts toward the scavenge daily
          const np=await casUpdate(sb,uid,p.updated_at,{scrap,cores,owned,daily_quests:quests,expedition:null},'scrap,cores,owned,daily_quests');
          if(!np) return CONFLICT;
          return J({ok:true, banked, depth:run.pos, best:best0, profile:np});
        }
        const ok=await casUpdate(sb,uid,p.updated_at,{expedition:null});
        if(!ok) return CONFLICT;
        return J({ok:true, banked, depth:run.pos, best:best0, lost:true});
      }

      return J({error:'bad action'},400);
    });
  }catch(e){ return fail(e); }
});
