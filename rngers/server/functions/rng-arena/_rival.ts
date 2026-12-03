// _rival.ts — rival / rematch rules shared by rng-arena and rng-bank. KEEP BOTH COPIES IDENTICAL.
// Unlimited "Fight Again" on the same rig; the first PAID_RUN wins pay full rewards, then that rig pays
// nothing for RIVAL_CD_MS (like the scavenge cooldown). Streak tiers fire at 3, 5, 10, then every 5.
export const PAID_RUN = 10;                 // paid wins in a row-window on one rig before it cools down
export const RIVAL_CD_MS = 20 * 60 * 1000;  // cooldown before the same rig pays again
export const MAX_RIVALS = 40;               // rivals kept per player
export const TICKET_MIN_MS = 6000;          // no real fight is shorter than this
export const TICKET_MAX_MS = 30 * 60 * 1000;
export const DAILY_PAID_WINS = 200;         // top real player's best day was 131 wins

export type Rival = {h?:string, streak:number, best:number, paid:number, cdUntil:number, last:number, w:number, l:number};

export function rivalStep(prev:any, won:boolean, now:number){
  const rv:Rival = Object.assign({streak:0,best:0,paid:0,cdUntil:0,last:0,w:0,l:0}, prev||{});
  if(rv.last && now - rv.last > RIVAL_CD_MS && rv.cdUntil <= now) rv.paid = 0;   // natural break resets the run
  const onCd = rv.cdUntil > now;
  let paid = false, tier = 0;
  if(won){
    rv.w++; rv.streak++; rv.best = Math.max(rv.best, rv.streak);
    if(!onCd){ paid = true; rv.paid++; if(rv.paid >= PAID_RUN){ rv.cdUntil = now + RIVAL_CD_MS; rv.paid = 0; } }
    if(rv.streak===3 || rv.streak===5 || rv.streak===10 || (rv.streak>10 && rv.streak%5===0)) tier = rv.streak;
  } else {
    rv.l++; rv.streak = 0; paid = !onCd;
  }
  rv.last = now;
  const cooling = rv.cdUntil > now;
  return { rv, paid, tier, onCd: cooling, paidLeft: cooling ? 0 : PAID_RUN - rv.paid };
}

// read-only view for the pre-fight screen
export function rivalView(prev:any, now:number){
  const rv:Rival = Object.assign({streak:0,best:0,paid:0,cdUntil:0,last:0,w:0,l:0}, prev||{});
  if(rv.last && now - rv.last > RIVAL_CD_MS && rv.cdUntil <= now) rv.paid = 0;
  const cooling = rv.cdUntil > now;
  return { streak:rv.streak, best:rv.best, w:rv.w, l:rv.l, paidLeft: cooling?0:PAID_RUN-rv.paid, cdUntil: cooling?rv.cdUntil:0 };
}

// keep the newest MAX_RIVALS entries; '_last' (last rig fought) is kept as-is
export function pruneRivals(rivals:Record<string,any>){
  const out:Record<string,any> = {};
  const keys = Object.keys(rivals||{}).filter(k=>k!=='_last' && rivals[k] && typeof rivals[k]==='object');
  keys.sort((a,b)=>(rivals[b].last||0)-(rivals[a].last||0));
  for(const k of keys.slice(0,MAX_RIVALS)) out[k]=rivals[k];
  if(typeof rivals?._last==='string') out._last = rivals._last;
  return out;
}
