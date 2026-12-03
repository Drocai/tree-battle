// rng-arena — picks the opponent for every non-live fight and issues a one-use FIGHT TICKET.
// SECURITY PASS + REMATCH: rng-bank only pays a ghost/pve result that carries a fresh ticket from here,
// and takes the mode, the foe and the foe's level from the ticket, never from the client.
//
// POST {playerId}                                   -> quickmatch (old clients; same as action:'quickmatch')
// POST {playerId, action:'quickmatch'}              -> ghost of a rig near your rating
// POST {playerId, action:'rematch'}                 -> ghost of the last rig you fought ("Fight again")
// POST {playerId, action:'target', code}            -> ghost of a rig by its public share code (Revenge, ?vs= links)
// POST {playerId, action:'pve', foeLevel}           -> a scrapyard bot (level clamped to your level + 3)
// Response: {ok, ticket, opponent:{handle,loadout,level,rating}|null, myRating, rival?}
// Player ids never leave the server: rivals are keyed by id inside the caller's own (private) row.
import { svc, pidOf, CORS, J, sanitizeBot, randCode, fail, clientIp, rateOk, casUpdate, withRetry, CONFLICT, cleanName } from "./_shared.ts";
import { paintOf } from "./_paint.ts";
import { rivalView } from "./_rival.ts";

const TICKET_ALPHA='abcdefghijklmnopqrstuvwxyz234567';
const num=(v:any,d=0)=>{ const n=Number(v); return Number.isFinite(n)?n:d; };
const FOE_COLS='id,handle,loadout,defense,level,rating,owned,skin,aura';

function toOpponent(row:any){
  // rebuild the defender's rig from what they own (a tampered defense can't field parts they lack)
  const bot=sanitizeBot(row.defense||row.loadout||{}, row);
  bot.paint=paintOf(row);                      // v0.25: rivals show their own paint, finish and aura
  return {handle:cleanName(row.handle,14)||'A RIG', loadout:bot, level:bot.lvl, rating:Math.round(num(row.rating,1000))};
}

Deno.serve(async (req)=>{
  if(req.method==='OPTIONS')return new Response('ok',{headers:CORS});
  try{
    const body=await req.json().catch(()=>({}));
    const uid=pidOf(body); if(!uid)return J({error:'bad player id'},401);
    const sb=svc();
    // a real fight takes far longer than a second; this only stops scripts
    if(!(await rateOk(sb,'arena:'+uid,240,3600)) || !(await rateOk(sb,'arena:'+clientIp(req),600,3600)))
      return J({error:'slow down'},429);
    const action=['quickmatch','rematch','target','pve'].includes(body.action)?body.action:'quickmatch';

    return await withRetry(async ()=>{
      const {data:me,error:me_e}=await sb.from('rng_players').select('id,level,rating,rivals,ref_code,updated_at').eq('id',uid).maybeSingle();
      if(me_e) return fail(me_e);
      if(!me) return J({error:'no profile'},404);
      const myR=Math.round(num(me.rating,1000));
      const rivals=(me.rivals&&typeof me.rivals==='object')?me.rivals:{};
      const now=Date.now();
      const ticket=randCode(16,TICKET_ALPHA);

      if(action==='pve'){
        const fl=Math.max(1,Math.min((me.level|0||1)+3, Math.round(num(body.foeLevel,1))));
        const ok=await casUpdate(sb,uid,me.updated_at,{pending:{tid:ticket,kind:'pve',fl,ts:now}});
        if(!ok) return CONFLICT;
        return J({ok:true,ticket,opponent:null,foeLevel:fl,myRating:myR});
      }

      let row:any=null;
      if(action==='rematch' && typeof rivals._last==='string'){
        const {data}=await sb.from('rng_players').select(FOE_COLS).eq('id',rivals._last).maybeSingle();
        if(data&&data.handle) row=data;
      } else if(action==='target'){
        const code=String(body.code??'').toUpperCase().replace(/[^A-Z0-9]/g,'').slice(0,16);
        if(!code) return J({error:'not found'},404);
        if(code===String(me.ref_code||'').toUpperCase()) return J({error:'that is your own rig'},409);
        const {data}=await sb.from('rng_players').select(FOE_COLS).eq('ref_code',code).neq('id',uid).limit(1);
        row=data&&data[0];
        if(!row||!row.handle) return J({error:'not found'},404);
      }
      if(!row){ // quickmatch, or a rematch whose rig is gone
        const {data:pool}=await sb.from('rng_players').select(FOE_COLS).neq('id',uid).not('handle','is',null).limit(60);
        if(!pool||!pool.length){
          const ok=await casUpdate(sb,uid,me.updated_at,{pending:null});
          if(!ok) return CONFLICT;
          return J({ok:true,ticket:null,opponent:null,myRating:myR});
        }
        pool.sort((a:any,b:any)=>Math.abs(num(a.rating,1000)-myR)-Math.abs(num(b.rating,1000)-myR));
        const top=pool.slice(0,Math.min(8,pool.length));
        row=top[Math.floor(Math.random()*top.length)];
      }
      const opponent=toOpponent(row);
      const pending={tid:ticket,kind:'ghost',id:row.id,rating:opponent.rating,handle:opponent.handle,fl:opponent.level,ts:now};
      const ok=await casUpdate(sb,uid,me.updated_at,{pending});
      if(!ok) return CONFLICT;
      return J({ok:true,ticket,opponent,myRating:myR,rival:{handle:opponent.handle,...rivalView(rivals[row.id],now)}});
    });
  }catch(e){ return fail(e); }
});
