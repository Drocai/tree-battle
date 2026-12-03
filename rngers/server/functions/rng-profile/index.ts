// rng-profile — load-or-create the cloud player row; cosmetic saves, recovery
// codes, crews, and two-sided referrals. Economy columns are never client-written.
// Request/response shapes are unchanged for every action.
//
// SECURITY PASS (vs v7):
//  * save / set_defense: a part id now has to be owned AND sit in its own slot. Before, one owned weapon
//    (say p20) could be saved into head+weapon+mod and statsOf counted it three times; any owned part id
//    also passed in any slot. Defense tiers come from the owned level (unchanged).
//  * Codes (recovery, crew, referral) use crypto.getRandomValues instead of Math.random.
//  * recovery_redeem: (a) rate-limited per IP and per device, (b) the code is CLAIMED atomically before
//    anything is copied, so two devices racing the same code can't both get the account, and (c) the
//    source row is reset to a fresh rig after the move. Before, the source kept every scrap/core/part,
//    so issue -> redeem -> issue -> redeem cloned a maxed account onto unlimited ids (ladder, crew
//    points and season payouts all multiplied).
//  * redeem_ref: referee and inviter writes are compare-and-set, so parallel redeems can't pay twice,
//    the inviter cap can't be raced past, and redeems are rate-limited per IP (sockpuppet farming).
//  * buy_skin: compare-and-set on the balance (parallel buys / races with other spend fns).
//  * v0.25: save checks custom colours and the finish against what the player has unlocked; buy_skin is free;
//    buy_finish (carbon/hazard, 3 cores) is compare-and-set like every other spend.
//  * Crew names are restricted to the handle charset (the crew ladder renders them with innerHTML).
//  * crew_join and new-account creation are rate-limited; generic 500s.
import { svc, pidOf, CORS, J, pubProfile as pubBase, own, PARTS, SLOTS, TRAINS, MAX_PART_LVL, casUpdate, withRetry, CONFLICT, fail, randCode, cleanName, clientIp, rateOk } from "./_shared.ts";
import { allowedColors, finishOk, FINISHES, FINISH_IDS, FINISH_SKIN_BASE } from "./_paint.ts";
// the Paint Bay needs the deepest expedition cleared (Molten finish), so the profile carries exp_best too
function pubProfile(p:any){ const o=pubBase(p); o.exp_best=(p&&p.exp_best)|0; return o; }

async function sha256(s:string){
  const buf=await crypto.subtle.digest('SHA-256',new TextEncoder().encode(s));
  return [...new Uint8Array(buf)].map(b=>b.toString(16).padStart(2,'0')).join('');
}
function code(){ const s=randCode(8); return 'RNG-'+s.slice(0,4)+'-'+s.slice(4); }   // same RNG-XXXX-XXXX format
// v0.25 paint pass: stock schemes are free (they used to cost 5-15 cores and nobody bought them),
// rare finishes come from milestones; Carbon and Hazard can also be bought for 3 cores.
function crewCode(){ return randCode(5); }
function refCode(){ return randCode(6); }
const REFEREE_CORES=2, INVITER_CORES=3, INVITER_CAP=50;
const SEED_OWNED={p1:{count:1,level:1},p3:{count:1,level:1},p5:{count:1,level:1}};
const SEED_LOAD={head:'p1',chassis:'p3',weapon:'p5',core:null,mod:null,train:'agg',name:''};
const NO_ACCOUNT=Symbol('no-account');

async function ensure(sb:any, uid:string, req:Request){
  const {data}=await sb.from('rng_players').select('*').eq('id',uid).maybeSingle();
  if(data) return data;
  // SECURITY: cap brand-new rows per IP (unbounded row creation / referral sockpuppets).
  if(!(await rateOk(sb,'create:'+clientIp(req),30,3600))) return NO_ACCOUNT;
  await sb.from('rng_players').upsert({id:uid,owned:SEED_OWNED,loadout:SEED_LOAD},{onConflict:'id',ignoreDuplicates:true});
  const {data:row}=await sb.from('rng_players').select('*').eq('id',uid).maybeSingle();
  return row;
}
// Only owned parts, each in its own slot. (owned map is server data; ids are looked up with own()).
function cleanSlots(src:any, p:any){
  const out:any={}; const owned=p.owned||{};
  for(const sl of SLOTS){ const id=src?.[sl]; const part=own(PARTS,id);
    out[sl]=(part && part.slot===sl && own(owned,id))?id:null; }
  return out;
}

Deno.serve(async (req)=>{
  if(req.method==='OPTIONS')return new Response('ok',{headers:CORS});
  try{
    const body=await req.json().catch(()=>({}));
    const uid=pidOf(body); if(!uid)return J({error:'bad player id'},401);
    const sb=svc();
    const action=body.action||'load';
    const ip=clientIp(req);
    // SECURITY: move this account to a fresh, unguessable id. Player ids leaked through the public
    // rng_matches table before sql Part B; this retires every old id. Runs BEFORE ensure() so it never
    // creates a row. The client picks the new id and keeps it until the server confirms (see polish client).
    if(action==='rotate_id'){
      const nid=String(body.newId??'').trim().toLowerCase();
      if(!/^pl_[a-z0-9]{24,40}$/.test(nid)) return J({error:'bad new id'},400);
      if(!(await rateOk(sb,'rot:'+uid,5,86400)) || !(await rateOk(sb,'rot:'+ip,30,86400))) return J({error:'slow down'},429);
      const {data:res,error}=await sb.rpc('rng_rotate_id',{p_old:uid,p_new:nid});
      if(error) return fail(error);
      if(res==='ok'||res==='already'||res==='missing') return J({ok:true,id:nid});
      if(res==='done') return J({error:'already moved'},409);
      return J({error:String(res)},409);
    }
    let p:any=await ensure(sb,uid,req);
    if(p===NO_ACCOUNT) return J({error:'too many new profiles from this network, try later'},429);
    if(!p) return fail('profile create failed');
    if(!p.ref_code){
      for(let t=0;t<5;t++){
        const rc=refCode();
        const {data:ex}=await sb.from('rng_players').select('id').eq('ref_code',rc).maybeSingle(); if(ex)continue;
        const {data:wc}=await sb.from('rng_players').update({ref_code:rc}).eq('id',uid).is('ref_code',null).select('*').maybeSingle();
        if(wc)p=wc; else { const {data:re}=await sb.from('rng_players').select('*').eq('id',uid).maybeSingle(); if(re)p=re; }
        break;
      }
    }

    if(action==='redeem_ref'){
      const rc=(body.ref||'').toString().trim().toUpperCase().replace(/[^A-Z0-9]/g,'').slice(0,8);
      if(!rc) return J({ok:false,reason:'no code',profile:pubProfile(p)});
      if(p.referred_by) return J({ok:false,reason:'already',profile:pubProfile(p)});
      if(!(await rateOk(sb,'ref:'+ip,5,86400))) return J({ok:false,reason:'invalid',profile:pubProfile(p)});
      const {data:inv}=await sb.from('rng_players').select('id,handle').eq('ref_code',rc).maybeSingle();
      if(!inv || inv.id===uid) return J({ok:false,reason:'invalid',profile:pubProfile(p)});
      // referee: CAS so a parallel redeem can't grant twice
      let np:any=null, already=false;
      const r1=await withRetry(async()=>{
        const {data:cur}=await sb.from('rng_players').select('*').eq('id',uid).maybeSingle();
        if(!cur)return J({error:'no profile'},404);
        if(cur.referred_by){ already=true; np=cur; return J({ok:true}); }
        const w=await casUpdate(sb,uid,cur.updated_at,{cores:(cur.cores||0)+REFEREE_CORES,referred_by:inv.id},'*');
        if(!w)return CONFLICT; np=w; return J({ok:true});
      });
      if(!np) return r1;
      if(already) return J({ok:false,reason:'already',profile:pubProfile(np)});
      // inviter: one atomic statement (cap + balance), so it can't lose a race or run out of retries
      // one call, no retry: the credit is additive, so retrying after a lost response could pay twice
      const {error:ie}=await sb.rpc('rng_credit_inviter',{p_id:inv.id,p_cores:INVITER_CORES,p_cap:INVITER_CAP});
      if(ie) console.error('inviter credit failed', ie);
      return J({ok:true,granted:REFEREE_CORES,inviter:cleanName(inv.handle)||'A RNGER',profile:pubProfile(np)});
    }

    if(action==='save'){
      const upd:any={updated_at:new Date().toISOString()};
      const handle = (typeof body.handle==='string') ? cleanName(body.handle,14) : (p.handle||'');
      if(handle) upd.handle=handle;
      const L=(body.loadout&&typeof body.loadout==='object')?body.loadout:(p.loadout||{});
      const clean:any=cleanSlots(L,p);
      clean.train=TRAINS.includes(L.train)?L.train:'agg';
      clean.name=handle||cleanName(p.loadout?.name,14)||'';
      if(['preset','custom'].includes(L.skinMode))clean.skinMode=L.skinMode;
      // custom paint: only colours this player has unlocked (base, stock schemes, House at 3 parts, earned by wins)
      const okc=allowedColors(p);
      if(Array.isArray(L.skinCustom)&&L.skinCustom.length===2&&L.skinCustom.every((c:any)=>typeof c==='string'&&/^#[0-9a-f]{6}$/i.test(c)&&okc.has(c.toLowerCase())))
        clean.skinCustom=L.skinCustom.map((c:string)=>c.toLowerCase());
      else if(clean.skinMode==='custom') clean.skinMode='preset';
      if(typeof L.finish==='string'&&finishOk(p,L.finish)) clean.finish=L.finish;
      upd.loadout=clean;
      if(Number.isInteger(body.skin)&&body.skin>=0&&body.skin<=9){
        upd.skin=body.skin;
        const owned=Array.isArray(p.skins)?p.skins:[0,1,2]; if(!owned.includes(body.skin)) upd.skins=[...owned,body.skin];
      }
      // only cosmetic/loadout columns are written, so a plain update can't clobber a balance
      const {data,error}=await sb.from('rng_players').update(upd).eq('id',uid).select('*').single();
      if(error) return fail(error);
      p=data;
    }

    if(action==='buy_skin'){            // stock schemes are free now: equip, nothing is charged
      const idx=body.idx|0; if(idx<0||idx>9)return J({error:'bad skin'},400);
      let out:any=null;
      const r=await withRetry(async()=>{
        const {data:cur}=await sb.from('rng_players').select('*').eq('id',uid).maybeSingle();
        if(!cur)return J({error:'no profile'},404);
        const owned=Array.isArray(cur.skins)?[...cur.skins]:[0,1,2];
        if(!owned.includes(idx))owned.push(idx);
        const w=await casUpdate(sb,uid,cur.updated_at,{skins:owned,skin:idx},'*');
        if(!w)return CONFLICT; out=w; return J({ok:true});
      });
      if(!out) return r;
      p=out;
    }

    if(action==='buy_finish'){          // Carbon / Hazard: 3 cores, or free once the milestone is reached
      const fi=FINISH_IDS.indexOf(String(body.finish||'')); const d=fi>=0?FINISHES[fi]:null;
      if(!d||!d.cores)return J({error:'not for sale'},400);
      let out:any=null;
      const r=await withRetry(async()=>{
        const {data:cur}=await sb.from('rng_players').select('*').eq('id',uid).maybeSingle();
        if(!cur)return J({error:'no profile'},404);
        if(finishOk(cur,d.id))return J({error:'already unlocked'},409);
        if((cur.cores||0)<d.cores)return J({error:'not enough cores'},402);
        const owned=Array.isArray(cur.skins)?[...cur.skins]:[0,1,2]; owned.push(FINISH_SKIN_BASE+fi);
        const lo=(cur.loadout&&typeof cur.loadout==='object')?{...cur.loadout,finish:d.id}:{finish:d.id};
        const w=await casUpdate(sb,uid,cur.updated_at,{cores:cur.cores-d.cores,skins:owned,loadout:lo},'*');
        if(!w)return CONFLICT; out=w; return J({ok:true});
      });
      if(!out) return r;
      p=out;
    }

    if(action==='set_defense'){
      const b=(body.bot&&typeof body.bot==='object')?body.bot:{};
      const def:any={name:cleanName(p.handle,14)||'RIG', ...cleanSlots(b,p)};
      def.train=TRAINS.includes(b.train)?b.train:'agg';
      def.lvl=p.level; def.lv={};
      for(const sl of SLOTS){ if(def[sl]) def.lv[def[sl]]=Math.max(1,Math.min(MAX_PART_LVL,(p.owned[def[sl]].level|0)||1)); }
      const {data,error}=await sb.from('rng_players').update({defense:def,updated_at:new Date().toISOString()}).eq('id',uid).select('*').single();
      if(error) return fail(error);
      p=data;
    }

    if(action==='crew_create'){
      if(p.crew_id)return J({error:'leave your crew first'},409);
      if(!(await rateOk(sb,'crewc:'+uid,5,86400))) return J({error:'too many crews today'},429);
      const name=cleanName(body.name,16)||'CREW';
      let id='';
      for(let t=0;t<6;t++){ const c=crewCode(); const {data:ex}=await sb.from('rng_crews').select('id').eq('id',c).maybeSingle(); if(!ex){id=c;break;} }
      if(!id) return J({error:'busy, try again'},409);
      const {error:ie}=await sb.from('rng_crews').insert({id,name,owner:uid});
      if(ie) return fail(ie);
      const {data}=await sb.from('rng_players').update({crew_id:id,updated_at:new Date().toISOString()}).eq('id',uid).is('crew_id',null).select('*').maybeSingle();
      if(!data) return J({error:'leave your crew first'},409);
      return J({ok:true,crew:{id,name},profile:pubProfile(data)});
    }
    if(action==='crew_join'){
      if(p.crew_id)return J({error:'leave your crew first'},409);
      // SECURITY: 5-char codes are guessable by brute force without a limit
      if(!(await rateOk(sb,'crewj:'+uid,20,3600)) || !(await rateOk(sb,'crewj:'+ip,60,3600))) return J({error:'crew not found'},404);
      const id=(body.code||'').toString().toUpperCase().replace(/[^A-Z0-9]/g,'').slice(0,8);
      if(!id) return J({error:'crew not found'},404);
      const {data:c}=await sb.from('rng_crews').select('id,name').eq('id',id).maybeSingle();
      if(!c)return J({error:'crew not found'},404);
      const {data}=await sb.from('rng_players').update({crew_id:id,updated_at:new Date().toISOString()}).eq('id',uid).is('crew_id',null).select('*').maybeSingle();
      if(!data) return J({error:'leave your crew first'},409);
      return J({ok:true,crew:{id:c.id,name:cleanName(c.name,16)},profile:pubProfile(data)});
    }
    if(action==='crew_leave'){
      const {data,error}=await sb.from('rng_players').update({crew_id:null,updated_at:new Date().toISOString()}).eq('id',uid).select('*').single();
      if(error) return fail(error);
      return J({ok:true,profile:pubProfile(data)});
    }

    if(action==='recovery_issue'){
      if(!(await rateOk(sb,'reci:'+uid,10,3600))) return J({error:'too many codes, try later'},429);
      const c=code();
      await sb.from('rng_players').update({recovery_hash:await sha256(c),updated_at:new Date().toISOString()}).eq('id',uid);
      return J({ok:true, code:c});
    }

    if(action==='recovery_redeem'){
      // SECURITY: online guessing limit (per IP and per device) — 40-bit codes, no limit before.
      if(!(await rateOk(sb,'recr:'+ip,10,3600)) || !(await rateOk(sb,'recr:'+uid,10,3600))) return J({error:'invalid code'},404);
      const c=(body.code||'').toString().trim().toUpperCase().slice(0,32);
      if(!/^RNG-[A-Z0-9]{4}-[A-Z0-9]{4}$/.test(c)) return J({error:'invalid code'},404);
      const h=await sha256(c);
      // A moved account is not a new player: mark the first-crate gift as used on this device BEFORE the move,
      // so recovering onto fresh devices can't re-earn it (rng-crate keeps the mark in rng_rate, never purged).
      // Only when the code is real, so a bad guess never costs a new player the gift. Fails closed.
      const {data:src}=await sb.from('rng_players').select('id').eq('recovery_hash',h).maybeSingle();
      if(!src) return J({error:'invalid code'},404);
      if(src.id!==uid){ const {error:me}=await sb.rpc('rng_rate_hit',{p_key:'first-crate:'+uid,p_max:1,p_window:2000000000}); if(me) return J({error:'busy, try again'},409); }
      // One database transaction (sql 005, rng_recover) locks both rows, claims the code, copies the account
      // (timers keep the later value) and resets the source. A code issued mid-transfer waits on the lock
      // and lands on the already-reset rig, so the account can't be cloned.
      const {data:res,error:re}=await sb.rpc('rng_recover',{p_dst:uid,p_hash:h,p_seed_owned:SEED_OWNED,p_seed_load:SEED_LOAD});
      if(re) return fail(re);
      if(res==='self') return J({error:'that code belongs to this device'},409);
      if(res!=='ok') return J({error:'invalid code'},404);
      const {data,error}=await sb.from('rng_players').select('*').eq('id',uid).single();
      if(error) return fail(error);
      return J({ok:true, profile:pubProfile(data)});
    }

    let crew=null;
    if(p.crew_id){ const {data:c}=await sb.from('rng_crews').select('id,name').eq('id',p.crew_id).maybeSingle(); if(c)crew={id:c.id,name:cleanName(c.name,16)}; }
    return J({profile:pubProfile(p), crew});
  }catch(e){return fail(e);}
});
