// An admission for the same payment remains an admission after its resolution.
// Only the original fixture can reconcile. This reader receives only queries.
import assert from 'node:assert/strict';
import {verify as settle} from '../test/manager-treasury.mjs';
import {reviewLog} from './reader.mjs';
export {args,seed} from '../test/manager-treasury.mjs';

export async function verify(ctx) {
  const {gov,bank,payout,block}=ctx.state;
  const wire=ctx.current.wire.manager_log;
  const who=gov.toUint8Array();
  const registry=ctx.canisterId.toUint8Array();
  const ledger=bank.id.toUint8Array();
  let calls=0;
  async function call(method,...args) {
    assert.equal(method,'manager_log');
    assert.equal(wire.mode,'query');
    calls++;
    const response=await ctx.pic.queryCall({
      canisterId:ctx.canisterId,sender:gov,method,arg:wire.encodeRequest(args),
    });
    return wire.decodeResponse(response);
  }
  async function review() {
    const view=await reviewLog({call,registry,ledger,governance:who,signer:async()=>who,limit:4});
    assert.equal(view.status,'ready',view.message);
    assert.equal(view.complete,true);
    const creates=view.entries.filter(e=>e.tag==='create');
    assert.equal(creates.length,3);
    assert.equal(creates.filter(e=>e.state==='exists').length,1);
    assert.equal(creates.filter(e=>e.phase==='confirmed').length,1);
    for(const e of creates) assert.equal(e.ledgerBlock,null);
    const transfers=view.entries.filter(e=>e.tag==='treasury');
    for (const e of transfers) {
      assert.deepEqual([e.request,e.recipient,e.amount,e.fee],payout);
      assert.deepEqual(e.owner,who);
    }
    return transfers.map(e=>[e.phase,e.state,e.ledgerBlock]);
  }
  const before=await review();
  assert.deepEqual(before,[['admission','pending',null]]);
  const result=await settle(ctx);
  const after=await review();
  assert.deepEqual(after,[['admission','done',null],['confirmed','done',block]]);
  const balance=await bank.balance(ctx.canisterId);
  assert.equal(balance,13n);
  console.log('MANAGER_SPEND '+JSON.stringify({calls,before,after,balance},
    (_,n)=>typeof n==='bigint'?String(n):n));
  return result;
}
