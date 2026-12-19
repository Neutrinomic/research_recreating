// Lazy, decoded test DTOs. This is a pressure/fault generator, not a claim
// about which histories a deployed market can reach.
import {Principal} from '@icp-sdk/core/principal';
import {generated} from '../retirement-stream/fixture.mjs';
export const U64=(1n<<64n)-1n;
const absent=asset=>({asset,state:0,gross:0n,fee:0n,block:null});
const who=i=>Uint8Array.of((i+1)>>8,(i+1)&255,1);
const fee=i=>i?3n:2n;
const open=x=>[1,2,8].includes(x);

export function sample({owners=1,positions=0,members=owners,attempts=1,before=32768,outcomes=[2,5]}={}) {
  const ordinary=before+members*16, width=2*members;
  const operations=ordinary+width*attempts;
  const f=generated({owners,operations,positions,pending:0});
  f.scope.focus=Principal.fromUint8Array(who(0)).toText();
  const totals=[],pending=[];
  for(const i of [0,1]) {
    f.header['inventory'+i]=f.meta['inventory'+i]=BigInt(owners*8);
    if(open(outcomes[i])) {
      const cursor=operations-width+i*members+1;
      const r=withdrawal(cursor-1);
      const project=({state,gross,fee})=>({state:state===2?3:state,gross,fee,block:null});
      pending.push({cursor,id:r.id,owner:r.owner,created:7n,decision:6,
        funding:project(r.funding),output:project(r.output),refund:project(r.refund)});
      totals.push({asset:i,funding:false,state:outcomes[i],count:1,gross:8n});
    }
  }
  f.health.max_records=4_524_288n;
  f.health.pending_operations=pending.length;
  f.health.totals=totals;
  f.sources.open_obligations=(after,limit)=>structuredClone(pending.filter(r=>r.cursor>after).slice(0,limit));
  function withdrawal(index) {
    const renewed=index>=ordinary,start=renewed?ordinary:before;
    const k=index-start,asset=Math.floor(k/members)%2,owner=k%members;
    const seq=Math.floor(k/width)+1;
    const state=renewed && seq===attempts && owner===0?outcomes[asset]:5;
    const id=renewed?BigInt(seq):U64-15n+BigInt(Math.floor(k/members));
    return {owner:who(owner),id,position:0n,order:0n,route:renewed?7:5,decision:6,settled:!open(state),
      funding:absent(asset),refund:absent(asset),output:{asset,state,gross:8n,fee:fee(asset),
        block:state===4||state===8?{some:112n}:null}};
  }
  const source=f.sources.retirement_inventory;
  f.sources.retirement_inventory=(creation,revision,start,limit)=>{
    const {some:p}=source(creation,revision,start,limit);
    const offset=Number(start);
    for(const [j,row] of p.owners.entries()) {
      const k=offset+j;
      row.high=k<members?U64:BigInt(Math.ceil((before-k)/owners));
      for(const i of [0,1]) {
        const state=k===0?outcomes[i]:5;
        row['available'+i]=state===5?8n:0n;
        row['reserved'+i]=open(state)?8n:0n;
      }
    }
    const first=offset+p.owners.length-owners;
    for(const [j,r] of p.operations.entries()) {
      const index=first+j;
      if(index>=before) p.operations[j]=withdrawal(index);
      else if(index>=owners && index<2*owners) {
        p.operations[j]={...r,route:4,decision:5,position:0n,
          funding:{asset:1,state:4,gross:19n,fee:3n,block:{some:BigInt(index)}},
          output:absent(0),refund:absent(1)};
      }
    }
    for(const row of p.positions) row.owner=who(owners-1);
    return {some:p};
  };
  return {...f,operations,ordinary};
}
