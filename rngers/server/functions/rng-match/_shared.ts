// ============================================================
//  RNGERS — canonical game data + helpers shared by edge functions.
//  KEEP IN SYNC with the client tables in index.html (PARTS, MOVES,
//  statsOf, RANKS, CRATES). Any balance change must touch both.
//  Same file is copied beside rng-profile, rng-move, rng-boss, rng-match.
// ============================================================
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";

export const PARTS: Record<string, any> = {
  p1:{name:'Crusher Skull',  slot:'head',   rar:'c', set:'rust', atk:2,  def:5,  hp:12, cost:30},
  p2:{name:'Optic Halo',     slot:'head',   rar:'r', set:'volt', atk:5,  def:2,  hp:8,  cost:80},
  p3:{name:'Tank Frame',     slot:'chassis',rar:'c', set:'rust', atk:0,  def:10, hp:30, cost:50},
  p4:{name:'Raptor Frame',   slot:'chassis',rar:'e', set:'apex', atk:6,  def:3,  hp:18, cost:120},
  p5:{name:'Rust Saber',     slot:'weapon', rar:'c', set:'rust', atk:9,  def:0,  hp:0,  cost:40},
  p6:{name:'Arc Cannon',     slot:'weapon', rar:'e', set:'volt', atk:15, def:0,  hp:0,  cost:130},
  p7:{name:'Plasma Core',    slot:'core',   rar:'r', set:'volt', atk:4,  def:4,  hp:10, cost:90},
  p8:{name:'Singularity Core',slot:'core',  rar:'l', set:'void', atk:10, def:8,  hp:20, cost:220},
  p9:{name:'Volt Mod',       slot:'mod',    rar:'r', set:'volt', atk:6,  def:1,  hp:4,  cost:60},
  p10:{name:'Aegis Mod',     slot:'mod',    rar:'r', set:'rust', atk:1,  def:8,  hp:6,  cost:70},
  p11:{name:'Void Visor',    slot:'head',   rar:'e', set:'void', atk:7,  def:4,  hp:14, cost:140},
  p12:{name:'Apex Skull',    slot:'head',   rar:'l', set:'apex', atk:9,  def:6,  hp:18, cost:210},
  p13:{name:'Bastion Frame', slot:'chassis',rar:'r', set:'rust', atk:2,  def:8,  hp:26, cost:95},
  p14:{name:'Void Reaver',   slot:'weapon', rar:'l', set:'void', atk:18, def:2,  hp:0,  cost:230},
  p15:{name:'Surge Core',    slot:'core',   rar:'e', set:'volt', atk:7,  def:5,  hp:14, cost:135},
  p16:{name:'Apex Mod',      slot:'mod',    rar:'e', set:'apex', atk:8,  def:5,  hp:8,  cost:125},
  p17:{name:'Buzz Claw',     slot:'weapon', rar:'c', set:'rust', atk:7,  def:1,  hp:2,  cost:45},
  p18:{name:'Plasma Hammer', slot:'weapon', rar:'r', set:'volt', atk:12, def:3,  hp:6,  cost:110},
  p19:{name:'Flame Jet',     slot:'weapon', rar:'e', set:'apex', atk:14, def:0,  hp:3,  cost:140},
  p20:{name:'Rail Driver',   slot:'weapon', rar:'l', set:'void', atk:20, def:1,  hp:0,  cost:250},
  p21:{name:'Bastion Hull',  slot:'chassis',rar:'e', set:'rust', atk:1,  def:12, hp:36, cost:160},
  p22:{name:'Titan Frame',   slot:'chassis',rar:'l', set:'apex', atk:4,  def:12, hp:44, cost:250},
  p23:{name:'Phase Visor',   slot:'head',   rar:'e', set:'void', atk:6,  def:5,  hp:16, cost:150},
  p24:{name:'Fission Core',  slot:'core',   rar:'e', set:'apex', atk:8,  def:6,  hp:16, cost:150},
  p25:{name:'Overclock Mod', slot:'mod',    rar:'l', set:'volt', atk:11, def:2,  hp:6,  cost:190},
  p26:{name:'Spike Rig',     slot:'mod',    rar:'e', set:'rust', atk:7,  def:6,  hp:10, cost:130},
};
export const SLOTS=['head','chassis','weapon','core','mod'];
export const TRAINS=['agg','def','crit','rgn'];
export function setCounts(bot:any){const c:Record<string,number>={};for(const sl of SLOTS){const id=bot?.[sl];const s=id&&PARTS[id]&&PARTS[id].set;if(s)c[s]=(c[s]||0)+1;}return c;}
export function setBonus(bot:any){const counts=setCounts(bot);let mAtk=0,mDef=0,mHp=0;for(const s in counts){const c=counts[s];if(c>=4){mAtk+=0.15;mDef+=0.15;mHp+=0.10;}else if(c>=2){mAtk+=0.08;mDef+=0.08;}}return {atk:mAtk,def:mDef,hp:mHp};}
// House-set signature abilities — mirrors the client houseAbility(): 3+ pieces of one House unlocks a
// passive, 5+ strengthens it. Must stay in lockstep with the client resolver for PvP fairness.
export function houseAbility(bot:any):any{const c=setCounts(bot);let hs:string|null=null,pc=0;for(const s in c){if(c[s]>=3&&c[s]>pc){hs=s;pc=c[s];}}if(!hs)return null;const t5=pc>=5;const A:Record<string,any>={rust:{dmgReduce:t5?0.18:0.12},volt:{chargeBoost:t5?0.6:0.4},void:{siphon:t5?0.35:0.25},apex:{execute:t5?0.8:0.5}}[hs];return A?{house:hs,pc,...A}:null;}
export const MOVES: Record<string,any> = {
  strike:{mult:1,acc:.95,crit:.1}, heavy:{mult:1.7,acc:.7,crit:.15},
  overload:{mult:1.2,acc:.85,crit:.4}, guard:{mult:0,acc:1,crit:0,guard:true},
  overdrive:{mult:2.4,acc:1,crit:0,pierce:true},
};
export const CHARGE_GAIN=34, CHARGE_MAX=100;
export const RANKS = ['SCRAPLING','GRINDER','RECLAIMER','WARLORD','APEX RNGER'];
export const RARITIES = ['c','r','e','l'];
export const PARTS_BY_RAR: Record<string,string[]> = (()=>{const m:Record<string,string[]>={c:[],r:[],e:[],l:[]};for(const id in PARTS) m[PARTS[id].rar].push(id);return m;})();
export const CRATES: Record<string,any> = {
  scrap:    {cur:'scrap', cost:60, weights:{c:74,r:22,e:3, l:1}},
  volatile: {cur:'cores', cost:1,  weights:{c:35,r:43,e:19,l:3}},
  blackbox: {cur:'cores', cost:4,  weights:{c:0, r:60,e:33,l:7}},
};
export function statsOf(bot:any){
  let atk=6,def=4,hp=60; const lv=(bot&&bot.lv)||{};
  for(const sl of SLOTS){
    const id=bot?.[sl]; if(id&&PARTS[id]){const m=1+0.06*(((lv[id]||1))-1);
      atk+=PARTS[id].atk*m; def+=PARTS[id].def*m; hp+=PARTS[id].hp*m;}
  }
  const lm=1+(((bot?.lvl||1)-1)*0.12);
  atk=Math.round(atk*lm);def=Math.round(def*lm);hp=Math.round(hp*lm);
  if(bot?.train==='agg'){atk=Math.round(atk*1.3);def=Math.round(def*.9);}
  if(bot?.train==='def'){def=Math.round(def*1.25);atk=Math.round(atk*.9);}
  const sb=setBonus(bot);
  atk=Math.round(atk*(1+sb.atk)); def=Math.round(def*(1+sb.def)); hp=Math.round(hp*(1+sb.hp));
  return {atk,def,maxhp:hp};
}
export function rollDamage(atkStat:number,defStat:number,mv:any,train:string){
  if(mv.guard)return{d:0,crit:false,miss:false};
  if(Math.random()>mv.acc)return{d:0,crit:false,miss:true};
  const cc=mv.crit+(train==='crit'?mv.crit:0);
  const crit=Math.random()<cc;
  let base=(atkStat*mv.mult)-(defStat*(mv.pierce?0.15:0.5));
  base=Math.max(2,base)*(0.85+Math.random()*0.3);
  if(crit)base*=1.8;   // Aggression's +30% is already in statsOf (atk x1.3); it was applied twice
  return{d:Math.round(base),crit,miss:false};
}
export function rankFor(wins:number){return RANKS[Math.min(RANKS.length-1,Math.floor(wins/3))];}
export function xpForLvl(l:number){return l*100;}
export const QUEST_POOL=[
  {type:'win',     goal:3, label:'Win 3 battles',        reward:{scrap:60}},
  {type:'win',     goal:1, label:'Win a battle',         reward:{scrap:25}},
  {type:'crate',   goal:5, label:'Open 5 crates',        reward:{cores:1}},
  {type:'crate',   goal:2, label:'Open 2 crates',        reward:{scrap:50}},
  {type:'scavenge',goal:4, label:'Scavenge 4 times',     reward:{scrap:40}},
  {type:'pvp',     goal:1, label:'Win a PvP/ghost match',reward:{cores:1}},
];
export function rollQuests(){const pool=[...QUEST_POOL];const out:any[]=[];for(let i=0;i<3&&pool.length;i++){const idx=Math.floor(Math.random()*pool.length);const q=pool.splice(idx,1)[0];out.push({id:'q'+i,type:q.type,goal:q.goal,label:q.label,reward:q.reward,prog:0,claimed:false});}return out;}
export function bumpQuests(quests:any[], type:string, amount=1){(quests||[]).forEach(q=>{if(!q.claimed&&q.type===type)q.prog=Math.min(q.goal,(q.prog||0)+amount);});return quests;}
export function eloDelta(myR:number,oppR:number,won:boolean){const exp=1/(1+Math.pow(10,((oppR||1000)-(myR||1000))/400));return Math.round(32*((won?1:0)-exp));}
export function rollRarity(weights:Record<string,number>, pity:number){if(pity>=9) return Math.random()<0.5?'e':'l';let total=0; for(const k in weights)total+=weights[k];let r=Math.random()*total;for(const k of RARITIES){ if(weights[k]){ r-=weights[k]; if(r<=0)return k; } }return 'c';}
export function grantPart(owned:Record<string,any>, id:string){const isNew=!owned[id];if(isNew) owned[id]={count:1,level:1};else owned[id].count++;return {isNew, level:owned[id].level};}
export const MAX_PART_LVL=10;
export function maxLvlFor(rar:string){return rar==='l'?10:rar==='e'?8:rar==='r'?5:3;}
export function upgradeCost(level:number){ return {shards:level+1, scrap:50*level}; }

export function svc(){return createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!);}
export function pidOf(body:any){const p=(body?.playerId||'').toString().trim();return /^pl_[a-z0-9]{6,40}$/i.test(p)?p:null;}
export const CORS={'Access-Control-Allow-Origin':'*','Access-Control-Allow-Headers':'authorization, x-client-info, apikey, content-type','Access-Control-Allow-Methods':'POST, OPTIONS'};
export function J(o:any,s=200){return new Response(JSON.stringify(o),{status:s,headers:{...CORS,'Content-Type':'application/json'}});}
// ref_code/ref_count are the caller's OWN invite code + count (rng-profile shows them on the invite screen).
const SAFE=['id','handle','scrap','cores','level','xp','rank','rating','season_points',
  'wins','losses','streak','last_login','last_scavenge','owned','loadout','daily_quests','pity',
  'skin','skins','defense','raids','pass_premium','pass_claimed','last_drop','bundle_bought','crew_id',
  'aura','auras','title','titles','ref_code','ref_count'];
export function pubProfile(p:any){const o:any={};for(const k of SAFE)o[k]=p[k];return o;}

// ---------------------------------------------------------------------------------------------
// SECURITY HELPERS (security pass). Game data above is unchanged except SLOTS/TRAINS constants.
// own / CONFLICT / nextStamp / casUpdate / withRetry / fail match the helpers used by the other
// rewritten functions (rng-crate, rng-daily, ...) so behaviour is identical across the repo.
// ---------------------------------------------------------------------------------------------

// SECURITY: own-key lookup — PARTS['__proto__'] / MOVES['constructor'] are truthy on a plain object.
export function own<T=any>(map:Record<string,T>|null|undefined, k:unknown):T|undefined{
  if(!map||typeof k!=='string'||k.length>40)return undefined;
  return Object.prototype.hasOwnProperty.call(map,k)?map[k]:undefined;
}

// SECURITY: optimistic concurrency on rng_players.updated_at (read -> compute -> blind write let two
// parallel requests both spend/earn from the same starting balance).
export const CONFLICT = Symbol('conflict');
export function nextStamp(prev:unknown){
  const old=prev?new Date(String(prev)).getTime():0;
  return new Date(Math.max(Date.now(), (Number.isFinite(old)?old:0)+1)).toISOString();
}
export async function casUpdate(sb:any, uid:string, prevUpdatedAt:unknown, patch:Record<string,unknown>, select='id'){
  if(prevUpdatedAt==null)throw new Error('casUpdate: row was read without updated_at');
  const {data,error}=await sb.from('rng_players')
    .update({...patch, updated_at:nextStamp(prevUpdatedAt)})
    .eq('id',uid).eq('updated_at',prevUpdatedAt)
    .select(select).maybeSingle();
  if(error)throw error;
  return data; // null => another request changed the row first
}
export async function withRetry(fn:()=>Promise<Response|typeof CONFLICT>, tries=4):Promise<Response>{
  for(let i=0;i<tries;i++){
    const r=await fn();
    if(r!==CONFLICT)return r;
    await new Promise(res=>setTimeout(res, 20+Math.floor(Math.random()*60)));
  }
  return J({error:'busy, try again'},409);
}
// SECURITY: don't echo raw exception text (table/column names, PostgREST internals) to the client.
export function fail(e:unknown){ console.error(e); return J({error:'server error'},500); }

// SECURITY: unbiased CSPRNG codes. Every alphabet used here has 32 symbols, so byte % 32 is uniform.
// (Math.random() is not a CSPRNG and its output is predictable from other outputs.)
export const CODE_ALPHA='ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
export function randCode(n:number, alpha=CODE_ALPHA){
  if(256%alpha.length!==0)throw new Error('randCode: alphabet length must divide 256');
  const b=new Uint8Array(n); crypto.getRandomValues(b);
  let s=''; for(let i=0;i<n;i++)s+=alpha[b[i]%alpha.length]; return s;
}

// SECURITY: every name that reaches another player's screen is rendered with innerHTML by the client
// (battle log, crew ladder, profile). Restrict to the same charset handles already use.
export function cleanName(s:unknown, max=14){
  return String(s??'').toUpperCase().replace(/[^A-Z0-9 \-]/g,'').replace(/\s+/g,' ').trim().slice(0,max);
}

// SECURITY: rebuild a bot from untrusted jsonb (client loadout, rng_matches row, defense) against what
// the player actually owns: part id must exist, be owned, and sit in ITS OWN slot (previously one owned
// weapon could be equipped in head+weapon+mod and counted three times); tiers are capped at the owned
// level; bot level is capped at the profile level; name comes from the server-side handle.
export function sanitizeBot(raw:any, p:any){
  const src=(raw&&typeof raw==='object')?raw:{};
  const owned=(p&&p.owned&&typeof p.owned==='object')?p.owned:{};
  const bot:any={name:cleanName(p?.handle||src.name||'RIG',14)||'RIG'};
  const lv:Record<string,number>={};
  for(const sl of SLOTS){
    const id=src[sl];
    const part=own(PARTS,id); const o=own(owned,id) as any;
    if(part && part.slot===sl && o){
      bot[sl]=id;
      const ownedLvl=Math.max(1,Math.min(MAX_PART_LVL,(o.level|0)||1));
      const asked=Number(src.lv&&own(src.lv,id));
      lv[id]=Number.isInteger(asked)&&asked>=1?Math.min(asked,ownedLvl):ownedLvl;
    } else bot[sl]=null;
  }
  bot.lv=lv;
  const plv=Math.max(1,(p?.level|0)||1);
  const askedLvl=Number(src.lvl);
  bot.lvl=Number.isInteger(askedLvl)&&askedLvl>=1?Math.min(askedLvl,plv):plv;
  bot.train=TRAINS.includes(src.train)?src.train:'agg';
  bot.rating=Number.isFinite(Number(p?.rating))?Math.round(Number(p.rating)):1000;
  return bot;
}

// SECURITY: shared fixed-window rate limiter backed by public.rng_rate_hit (see sql/001_security.sql).
// Fails OPEN if the SQL has not been applied yet, so deploying the functions first never locks players out.
export function clientIp(req:Request){
  const xf=req.headers.get('x-forwarded-for')||'';
  return ((xf.split(',')[0]||'').trim()||req.headers.get('cf-connecting-ip')||'unknown').slice(0,64);
}
export async function rateOk(sb:any, key:string, max:number, windowSecs:number){
  try{
    const {data,error}=await sb.rpc('rng_rate_hit',{p_key:key.slice(0,120),p_max:max,p_window:windowSecs});
    if(error)return true;
    return data!==false;
  }catch(_){ return true; }
}
