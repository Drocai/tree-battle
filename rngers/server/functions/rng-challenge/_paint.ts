// _paint.ts — paint economy (mirror of the PAINT block in index.html). Copied into each function that uses it.
// Base colours are free. House colours unlock once you own 3 different parts of that House.
// Earned colours come from career wins. Finishes come from milestones (carbon + hazard can also be bought).
import { PARTS } from "./_shared.ts";

export const SKINS:string[][]=[['#c8521f','#7a2e0e'],['#c9f73a','#6b8a1a'],['#4ec3ff','#1a5a82'],['#c97aff','#5a2a7a'],['#ffb13a','#7a5212'],['#ff3b3b','#7a1a1a'],['#3affc0','#1a7a5e'],['#ff7ad6','#7a2e63'],['#9d7aff','#3a2e7a'],['#e8e2d0','#8b8470']];
export const PAINT_BASE=['#ff3b3b','#ff7a1f','#ffb13a','#ffe14a','#c9f73a','#5fe08a','#3affc0','#4ec3ff','#5a7bff','#9d7aff','#c97aff','#ff7ad6','#ffffff','#cdd6cf','#5a6b60','#14181a'];
export const PAINT_HOUSE:Record<string,string[]>={rust:['#c08552','#6e4526'],volt:['#4ec3ff','#1e5f86'],void:['#c97aff','#5d2f82'],apex:['#c9f73a','#5f7a12']};
export const HOUSE_UNLOCK=3;
export const PAINT_EARNED:{c:string,w:number}[]=[{c:'#b0703a',w:10},{c:'#a9bccb',w:40},{c:'#ffd25a',w:100},{c:'#b3122e',w:250}];
export const FINISHES:{id:string,wins?:number,lvl?:number,exp?:number,cores?:number}[]=[
  {id:'carbon',wins:25,cores:3},{id:'hazard',lvl:10,cores:3},{id:'molten',exp:6},{id:'chrome',wins:100},{id:'holo',lvl:25}];
export const FINISH_IDS=FINISHES.map(f=>f.id);
export const FINISH_SKIN_BASE=100;          // a bought finish is stored in skins[] as 100+its index

const HEX=/^#[0-9a-f]{6}$/i;
function houseCount(p:any,house:string){
  const o=(p&&p.owned&&typeof p.owned==='object')?p.owned:{}; let n=0;
  for(const id of Object.keys(o)){ if(Object.prototype.hasOwnProperty.call(PARTS,id)&&PARTS[id].set===house)n++; }
  return n;
}
export function allowedColors(p:any):Set<string>{
  const s=new Set(PAINT_BASE.map(c=>c.toLowerCase()));
  for(const pr of SKINS) pr.forEach(c=>s.add(c));          // stock schemes are free, so their colours are too
  for(const h of Object.keys(PAINT_HOUSE)) if(houseCount(p,h)>=HOUSE_UNLOCK) PAINT_HOUSE[h].forEach(c=>s.add(c));
  const w=(p&&p.wins)|0; for(const e of PAINT_EARNED) if(w>=e.w) s.add(e.c);
  return s;
}
export function finishOk(p:any,f:string):boolean{
  const i=FINISH_IDS.indexOf(f); if(i<0)return false; const d=FINISHES[i];
  if(d.wins&&((p&&p.wins)|0)>=d.wins)return true;
  if(d.lvl&&((p&&p.level)|0)>=d.lvl)return true;
  if(d.exp&&((p&&p.exp_best)|0)>=d.exp)return true;
  return Array.isArray(p&&p.skins)&&p.skins.includes(FINISH_SKIN_BASE+i);
}
// public paint for a rig other players see (arena, raids, challenges, live rooms)
export function paintOf(row:any){
  const L=(row&&row.loadout&&typeof row.loadout==='object')?row.loadout:{};
  let c:string[]|null=null;
  if(L.skinMode==='custom'&&Array.isArray(L.skinCustom)&&L.skinCustom.length===2&&L.skinCustom.every((x:any)=>typeof x==='string'&&HEX.test(x)))
    c=L.skinCustom.map((x:string)=>x.toLowerCase());
  else { const si=Number.isInteger(row&&row.skin)?row.skin:0; c=SKINS[si]||SKINS[0]; }
  const f=(typeof L.finish==='string'&&FINISH_IDS.includes(L.finish))?L.finish:null;
  const a=(Number.isInteger(row&&row.aura)&&row.aura>=0&&row.aura<=7)?row.aura:0;
  return {c,f,a};
}
// a paint object sent back by a client in a live room: keep only the safe shape
export function cleanPaint(x:any){
  if(!x||typeof x!=='object'||!Array.isArray(x.c)||x.c.length!==2||!x.c.every((v:any)=>typeof v==='string'&&HEX.test(v)))return null;
  return {c:x.c.map((v:string)=>v.toLowerCase()),f:FINISH_IDS.includes(x.f)?x.f:null,a:(Number.isInteger(x.a)&&x.a>=0&&x.a<=7)?x.a:0};
}
