// Standalone regression gate: node tests/revamp-battle.cjs
// Reads the shipped single-file source, with no browser or dependencies required.
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const html = fs.readFileSync(path.resolve(__dirname, '../public/index.html'), 'utf8');
function between(a,b){const i=html.indexOf(a),j=html.indexOf(b,i);assert(i>=0&&j>i,'missing source anchors');return html.slice(i,j);}
let scripts=0;
for(const m of html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/gi)){
  if(/\bsrc=|type=["'](?:application\/json|application\/ld\+json|module)/i.test(m[1]))continue;
  new Function(m[2]); scripts++;
}
const rules=between('const SIZE = 8, LETTERS','/* HOLIDAY:BEGIN */');
const moves=between('const key = (r, c)','// A snowball aimed at an empty spot');
const moods=between('  const FROSTY = {','  const HIDES = {');
const trail=between('  const rnd = () => Math.random();','  // Frasty\'s hidden tree for a level');
const test=new Function('assert', 'Math',rules+'\n'+moves+'\n'+moods+'\n'+
  "const G = n => ({SIZE,key,PIECES,cpuHuntHits,cpuMove,TURN_AMMO})[n];\n"+trail+`
  assert.equal(cpuHuntHits([{k:'1,1',hit:true,t:'orn'}]).size,0);
  assert.equal(cpuHuntHits([{k:'1,1',hit:true,t:'lig'}]).size,1);
  assert.equal(cpuHuntHits(['1,1','1,2','1,3'].map(k=>({k,hit:true,t:'lig'}))).size,0);
  let battles=0,throws=0;
  for(const mood of ['normal','cozy','drowsy','awake','bold','sharp','master']){
    for(let i=0;i<64;i++){
      const pieces=autoPieces(), board=boardMap(pieces);
      assert(validPieces(pieces));
      let m=newMatch('test','A','B');m.a_ready=m.b_ready=true;m.turn='B';
      for(let j=0;j<110&&!m.over;j++){
        // Neither selector is given the hidden board. Only the rules engine resolves the hit.
        const mv=mood==='normal'?cpuMove(m):frostyMove(m,mood);
        assert(mv.k&&mv.action);
        m=applyTurn(m,'B',board,mv.k,mv.action);
        assert.equal(new Set(m.b_shots.map(x=>x.k)).size,m.b_shots.length);
        if(!m.over&&m.turn==='A')m=applyTurn(m,'A',board,'0,0','endturn');
        throws++;
      }
      assert.equal(m.over?.winner,'B',mood+' did not finish');battles++;
    }
  }
  return {battles,throws};
`);
// Seed the exact Math.random used by the extracted game, for reproducible failures.
let seed=0x54425245;
const seededMath=Object.create(Math);
seededMath.random=()=>{seed=(Math.imul(seed,1664525)+1013904223)>>>0;return seed/4294967296;};
const results=test(assert,seededMath);
assert(!trail.includes('mine.has('),'Trail AI must not inspect hidden cells');
assert(html.includes("frostyMove(this.match, mood);"));
assert(html.includes("game === owner && screen === 'battle'"));
assert(html.includes('function battleCanopy(seed = 7)'));
console.log(JSON.stringify({scripts,...results,assertions:'passed'}));
