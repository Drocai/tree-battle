// rng-push — Web Push: store subscriptions + send re-engagement nudges.
// Actions: subscribe / unsubscribe / test / sweep. VAPID keys live in the
// service-role-only rng_config table (off the client, out of git). The sweep
// is cron-driven and gated by a shared token. Request/response shape unchanged.
//
// SECURITY PASS (vs v1):
//  * Ownership was already fine: every row is keyed by the caller's own pid (no cross-player overwrite).
//  * subscribe stored any JSON with an `endpoint`, and `test`/`sweep` then made the server POST to that URL
//    (server-side request to an arbitrary host, plus unbounded jsonb). The subscription is now rebuilt from
//    validated fields only: https endpoint on a known browser push service, base64url keys, size-capped.
//  * test is rate-limited (it triggers an outbound request per call); subscribe/unsubscribe lightly limited.
//  * sweep token compared in constant time; generic errors (no exception text).
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";
import webpush from "npm:web-push@3.6.7";

const CORS={
  'Access-Control-Allow-Origin':'*',
  'Access-Control-Allow-Headers':'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods':'POST, OPTIONS',
};
const J=(o:any,s=200)=>new Response(JSON.stringify(o),{status:s,headers:{...CORS,'Content-Type':'application/json'}});
const pidOf=(b:any)=>{ const p=(b?.playerId||'').toString().trim(); return /^pl_[a-z0-9]{6,40}$/i.test(p)?p:null; };
const svc=()=>createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!);
const clientIp=(req:Request)=>{ const xf=req.headers.get('x-forwarded-for')||''; return ((xf.split(',')[0]||'').trim()||req.headers.get('cf-connecting-ip')||'unknown').slice(0,64); };
async function rateOk(sb:any,key:string,max:number,windowSecs:number){
  try{ const {data,error}=await sb.rpc('rng_rate_hit',{p_key:key.slice(0,120),p_max:max,p_window:windowSecs}); if(error)return true; return data!==false; }
  catch(_){ return true; }   // fail open until sql/001_security.sql is applied
}
function safeEq(a:string,b:string){
  const ea=new TextEncoder().encode(a), eb=new TextEncoder().encode(b);
  let diff=ea.length^eb.length;
  for(let i=0;i<ea.length;i++) diff|=ea[i]^(eb[i]??0);
  return diff===0;
}
// Browser push services (Chrome/Edge/Opera via FCM, Firefox, Safari, Windows/WNS).
const PUSH_HOSTS=[/^fcm\.googleapis\.com$/,/^android\.googleapis\.com$/,/^updates\.push\.services\.mozilla\.com$/,
  /^([a-z0-9-]+\.)*push\.apple\.com$/,/^([a-z0-9-]+\.)*notify\.windows\.com$/];
const B64URL=/^[A-Za-z0-9_\-]+={0,2}$/;
function cleanSub(raw:any){
  if(!raw||typeof raw!=='object') return null;
  let u:URL; try{ u=new URL(String(raw.endpoint||'')); }catch(_){ return null; }
  if(u.protocol!=='https:'||u.port||u.username||u.password) return null;
  if(!PUSH_HOSTS.some(rx=>rx.test(u.hostname))) return null;
  const ep=u.toString(); if(ep.length>1024) return null;
  const k=raw.keys||{}; const p256dh=String(k.p256dh||''), auth=String(k.auth||'');
  if(!B64URL.test(p256dh)||p256dh.length>200||!B64URL.test(auth)||auth.length>64) return null;
  const exp=raw.expirationTime; const expirationTime=(typeof exp==='number'&&Number.isFinite(exp))?exp:null;
  return {endpoint:ep,expirationTime,keys:{p256dh,auth}};
}

let _cfg:Record<string,string>|null=null;
async function cfg(sb:any){ if(_cfg)return _cfg; const {data}=await sb.from('rng_config').select('k,v');
  _cfg={}; (data||[]).forEach((r:any)=>_cfg![r.k]=r.v); return _cfg; }
async function vapid(sb:any){ const c=await cfg(sb);
  webpush.setVapidDetails(c.vapid_subject||'mailto:admin@rngers.app', c.vapid_public, c.vapid_private); }

async function push(sb:any, pid:string, sub:any, payload:any){
  const s=cleanSub(sub); if(!s){ await sb.from('rng_push').delete().eq('pid',pid); return false; }   // legacy junk row
  try{ await webpush.sendNotification(s, JSON.stringify(payload), {timeout:5000}); return true; }
  catch(e:any){ const sc=e&&e.statusCode;
    if(sc===404||sc===410){ await sb.from('rng_push').delete().eq('pid',pid); }
    return false; }
}

Deno.serve(async (req)=>{
  if(req.method==='OPTIONS')return new Response('ok',{headers:CORS});
  try{
    const body=await req.json().catch(()=>({}));
    const action=body.action||'subscribe';
    const sb=svc();

    if(action==='sweep'){
      const c=await cfg(sb);
      if(!c.sweep_token || typeof body.token!=='string' || !safeEq(body.token,c.sweep_token)) return J({error:'forbidden'},403);
      await vapid(sb);
      const now=Date.now();
      const {data:subs}=await sb.from('rng_push').select('*').limit(1000);
      if(!subs||!subs.length) return J({ok:true,sent:0});
      const pids=subs.map((s:any)=>s.pid);
      const {data:players}=await sb.from('rng_players').select('id,last_explore,boss_cycle,boss_dmg').in('id',pids);
      const pmap:Record<string,any>={}; (players||[]).forEach((p:any)=>pmap[p.id]=p);
      const {data:boss}=await sb.from('rng_boss').select('*').eq('id','current').maybeSingle();
      const bossDying = boss && !boss.defeated && Number(boss.hp)>0 && Number(boss.hp) < Number(boss.max_hp)*0.12;
      let sent=0;
      for(const row of subs){
        const p=pmap[row.pid]; if(!p) continue;
        const last=p.last_explore?new Date(p.last_explore).getTime():0;
        const ready = last && (now-last>=10*60*1000);
        const expNotified = row.notified_exp?new Date(row.notified_exp).getTime():0;
        if(ready && expNotified < last){
          if(await push(sb,row.pid,row.sub,{title:'⛏ Expedition ready',body:'Your Junkyard Expedition has cooled down — roll out for fresh salvage.',url:'/'})){
            await sb.from('rng_push').update({notified_exp:new Date().toISOString()}).eq('pid',row.pid); sent++;
          }
        }
        if(bossDying && p.boss_cycle===boss.cycle && Number(p.boss_dmg)>0){
          const bn=row.notified_boss?new Date(row.notified_boss).getTime():0;
          if(now-bn > 3*3600*1000){
            if(await push(sb,row.pid,row.sub,{title:'💥 World Boss is almost down!',body:(boss.name||'The boss')+' is on its last legs — land the finisher for a legendary.',url:'/'})){
              await sb.from('rng_push').update({notified_boss:new Date().toISOString()}).eq('pid',row.pid); sent++;
            }
          }
        }
      }
      return J({ok:true,sent});
    }

    const uid=pidOf(body); if(!uid)return J({error:'bad player id'},401);
    if(!(await rateOk(sb,'push:'+clientIp(req),60,3600))) return J({error:'slow down'},429);
    if(action==='unsubscribe'){ await sb.from('rng_push').delete().eq('pid',uid); return J({ok:true}); }

    if(action==='subscribe'){
      const sub=cleanSub(body.sub);
      if(!sub) return J({error:'bad subscription'},400);
      // keyed by the caller's own pid — a player can only ever replace their own subscription
      await sb.from('rng_push').upsert({pid:uid,sub,updated_at:new Date().toISOString()});
      return J({ok:true});
    }

    if(action==='test'){
      if(!(await rateOk(sb,'pusht:'+uid,5,3600))) return J({error:'slow down'},429);
      await vapid(sb);
      const {data:row}=await sb.from('rng_push').select('sub').eq('pid',uid).maybeSingle();
      if(!row) return J({error:'not subscribed'},404);
      const ok=await push(sb,uid,row.sub,{title:'🤖 RNGERS',body:'Alerts are on. We\'ll ping you when your rig has something to do.',url:'/'});
      return J({ok});
    }
    return J({error:'bad action'},400);
  }catch(e){ console.error(e); return J({ok:false,error:'server error'},200); }
});
