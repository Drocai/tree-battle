// rng-log — fire-and-forget product telemetry ingest. Accepts a small batch of
// events {ev, props, ts?} and writes them to rng_events (service role). pid is
// optional (pre-identity boot events are allowed). Bounded + sanitized so it
// can't be used as a write amplifier. Never blocks the client: best-effort.
// Request/response shape unchanged: {playerId?, events:[{ev,props}]} | {ev,props} -> {ok,n}.
//
// SECURITY PASS (vs v1):
//  * No rate limit: 25 events x 2 KB per request, unlimited requests -> unbounded table growth. Now capped
//    per IP (and per pid) with the shared rng_rate_hit limiter; over-limit batches are dropped silently
//    with {ok:true,n:0} so the client never retries or errors.
//  * Raw body is size-capped (64 KB) before JSON.parse; props capped at 2 KB and 40 keys; event names
//    restricted to [A-Za-z0-9_.:-].
//  * pid is still self-reported (telemetry only — it is never used for game state). Events tagged with
//    someone else's pid can skew analytics but cannot touch that player; rng_dau/rng_funnel are no longer
//    readable by anon (sql/001_security.sql).
//  * Error text is not echoed back.
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";

const CORS={
  'Access-Control-Allow-Origin':'*',
  'Access-Control-Allow-Headers':'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods':'POST, OPTIONS',
};
const J=(o:any,s=200)=>new Response(JSON.stringify(o),{status:s,headers:{...CORS,'Content-Type':'application/json'}});
const pidOk=(p:any)=> typeof p==='string' && /^pl_[a-z0-9]{6,40}$/i.test(p) ? p : null;
const clientIp=(req:Request)=>{ const xf=req.headers.get('x-forwarded-for')||''; return ((xf.split(',')[0]||'').trim()||req.headers.get('cf-connecting-ip')||'unknown').slice(0,64); };
async function rateOk(sb:any,key:string,max:number,windowSecs:number){
  try{ const {data,error}=await sb.rpc('rng_rate_hit',{p_key:key.slice(0,120),p_max:max,p_window:windowSecs}); if(error)return true; return data!==false; }
  catch(_){ return true; }   // fail open until sql/001_security.sql is applied
}
const MAX_BODY=64*1024, MAX_PROPS=2000, MAX_KEYS=40;

Deno.serve(async (req)=>{
  if(req.method==='OPTIONS')return new Response('ok',{headers:CORS});
  try{
    const len=Number(req.headers.get('content-length')||0);
    if(len>MAX_BODY) return J({ok:true,n:0});
    const raw=await req.text(); if(raw.length>MAX_BODY) return J({ok:true,n:0});
    let body:any={}; try{ body=JSON.parse(raw); }catch(_){ body={}; }
    const pid=pidOk(body?.playerId);
    let evs=Array.isArray(body?.events)?body.events:(body?.ev?[{ev:body.ev,props:body.props}]:[]);
    if(!evs.length)return J({ok:true,n:0});
    evs=evs.slice(0,25);  // cap batch
    const rows=evs.map((e:any)=>{
      let props=e&&typeof e.props==='object'&&e.props&&!Array.isArray(e.props)?e.props:{};
      try{ if(JSON.stringify(props).length>MAX_PROPS || Object.keys(props).length>MAX_KEYS) props={_truncated:true}; }catch{ props={}; }
      const ev=String(e?.ev||'').replace(/[^A-Za-z0-9_.:\-]/g,'').slice(0,48);
      return { pid, ev, props };
    }).filter((r:any)=>r.ev);
    if(!rows.length) return J({ok:true,n:0});
    const sb=createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!);
    // ~120 batches/10 min per IP, 60 per pid: far above a normal session, far below a flood.
    if(!(await rateOk(sb,'log:'+clientIp(req),120,600)) || (pid && !(await rateOk(sb,'log:'+pid,60,600)))) return J({ok:true,n:0});
    const {error}=await sb.from('rng_events').insert(rows);
    if(error){ console.error(error); return J({ok:false,error:'insert failed'},200); }
    return J({ok:true,n:rows.length});
  }catch(e){ console.error(e); return J({ok:false,error:'server error'},200); }
});
