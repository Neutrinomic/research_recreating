// Controller-side extraction from the complete verified inventory, obligations
// and return indexes. Only one owner's aggregates survive across chunks.
import {randomBytes} from 'node:crypto';
import {reviewChunk} from '../../retirement-stream/stream.mjs';
import {id,pair,token} from '../../retirement-stream/book.mjs';
import {pin,check,text} from '../inventory.mjs';

export async function inspectOwner(input,controller,owner,{maxPages=256,progress}={}) {
  const scope=structuredClone(input),name=text(owner),match=token(name);
  const key=randomBytes(32);
  let account,checkpoint=null;
  const counts={operations:0,unsettled:0,positions:0,orders:0,returns:0};
  const selected=row=>id(row.owner)===match;
  const reader={
    get principal(){return controller.principal;},
    get canisterId(){return controller.canisterId;},
    get network(){return controller.network;},
    get wasm(){return controller.wasm;},
    status:()=>controller.status(),
    async query(method,...args) {
      const result=await controller.query(method,...args);
      if(method==='retirement_inventory' && result.value?.some) {
        const p=result.value.some;
        for(const row of p.owners) if(selected(row)) {
          check(!account,'Duplicate account');
          account={high:row.high,canExit:row.can_exit,funding:row.pending_funding,
            available:pair(row,'available'),reserved:pair(row,'reserved')};
        }
        for(const row of p.operations) if(selected(row)) {
          ++counts.operations;
          if(!row.settled) ++counts.unsettled;
        }
        for(const row of p.positions) if(selected(row)) {
          ++counts.positions;
          if(row.order) ++counts.orders;
        }
      }
      if(method==='recovery_obligations') {
        for(const row of result.value.open) if(selected(row)) ++counts.returns;
      }
      return result;
    },
  };
  try {
    for(;;) {
      const result=await reviewChunk(scope,reader,{key,checkpoint,maxPages});
      if(result.state==='paused') {
        // No public checkpoint. A restarted scan cannot accidentally resume
        // without the owner-specific observations collected before this chunk.
        checkpoint=result.checkpoint;
        if(progress) await progress(structuredClone(result.progress));
        continue;
      }
      check(result.state==='complete' && result.canClear===false && account,'No complete original owner account');
      const held=!account.canExit || Boolean(account.funding || counts.unsettled || counts.positions ||
        counts.returns || account.reserved.some(Boolean));
      return {...pin(scope),network:scope.network,wasm:scope.wasm,owner:name,revision:scope.revision,
        version:scope.version,complete:true,canClear:false,fees:result.fees,...account,...counts,held,
        dust:account.available.map((v,i)=>v<=result.fees[i]?v:0n),
        pages:result.progress.pages,consumed:result.progress.consumed};
    }
  } finally { key.fill(0); }
}
