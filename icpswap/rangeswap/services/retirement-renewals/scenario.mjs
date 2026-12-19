// Fresh PocketIC only. Reuse the canonical populated candidate11 KEEP seed.
// Setup, owner actions and controller reconciliation are separate from the
// strictly query-only inventory client and management status observation.
import assert from 'node:assert/strict';
import {randomBytes} from 'node:crypto';
import {alice,bob,named} from '../../test/rehearse.mjs';
import {pocket,sha} from '../upgrades/pocket.mjs';
import {reviewChunk} from './stream.mjs';
export {args,seed} from '../../test/renewal/terminal.mjs';

export async function verify(ctx) {
  const {sender,canisterId,pic,current,state}=ctx;
  const island=pocket(ctx);
  const admin=(method,...args)=>ctx.call(current,method,...args);
  const wallet=(method,...args)=>ctx.callAs(alice,current,method,...args);
  const registry=named('continued-factory');
  const controller=sender.toText(),pool=canisterId.toText();
  const network=sha(new Uint8Array(await pic.getPubKey(await pic.getCanisterSubnetId(canisterId))));
  const client={network,principal:controller,canisterId:pool,wasm:current.wasmSha256,
    async status() {
      const row=await island.status(pool);
      return {pool,version:BigInt(row.version),running:row.state==='running',wasm:row.digest,
        controllers:row.controllers};
    },
    async query(method,...args) {
      assert.equal(current.wire[method].mode,'query');
      return {pool,value:await admin(method,...args)};
    }};
  const scope=async()=>{
    const h=await admin('operator_health');
    return {controller,controllers:[controller],network,pool,registry:registry.toText(),
      creator:alice.toText(),focus:alice.toText(),creation:1n,ledgers:state.ledgers.map(x=>x.id.toText()),
      wasm:current.wasmSha256,tier:3000,spacing:60,version:h.version,revision:h.records};
  };
  const key=randomBytes(32);
  const review=(pin,checkpoint=null,maxPages=4096)=>reviewChunk(pin,client,{key,checkpoint,maxPages});
  await assert.rejects(review(await scope()),/Original retired/);
  assert.equal(await admin('set_mode',1),true);
  assert.equal(await ctx.callAs(registry,current,'retire_pool',1n),true);
  await assert.rejects(wallet('retirement_inventory',1n,0n,0n,16),/controller required/);
  const gross=4000n;
  async function submit(asset,id,target) {
    const zero=asset===0;
    const q=await wallet('renewal_capacity',zero);
    assert.deepEqual([q.reason,q.available,q.reserved,q.attempts,q.next],['ready',gross,0n,0,id]);
    const expires=BigInt(Math.floor(await pic.getTime()))*1000000n+180000000000n;
    const args={id,zero_for_one:zero,ledger:q.ledger,amount:q.available,fee0:q.fee0,fee1:q.fee1,epoch:q.epoch,expires};
    const result=await wallet('renew_withdrawal',args);
    assert.equal(result.code,0,result.reason);
    for(let i=0;i<80;i++) {
      const row=await wallet('renewal_status',zero,id);
      if(row.output.state===target) {
        assert.deepEqual([row.route,row.id,row.output.gross,row.settled],[7,id,gross,target!==3]);
        return row;
      }
      await pic.tick(2);
    }
    assert.fail('Renewal state did not settle');
  }

  // The same owner has an ordinary deposit #1 and renewal #1 on each
  // ledger. A real BadFee frees one gross. The other reply is malformed
  // after delivery, so its full gross must stay independently reserved.
  await state.actors[1].set_fee(state.ledgers[1].fee+1n);
  await submit(1,1n,5);
  await state.actors[0].set_fault(2);
  await submit(0,1n,3);
  assert.equal((await wallet('operation',1n)).route,4);
  await pic.tick(8);
  const first=await scope();
  const paused=await review(first,null,2051);
  assert.equal(paused.state,'paused');
  assert.equal(paused.canClear,false);
  assert.ok(!('ownerSlip' in paused));
  const held=await review(first,paused.checkpoint);
  assert.equal(held.state,'complete');
  assert.equal(held.canClear,false);
  assert.deepEqual([held.owners,held.positions,held.operations,held.pending],[32,32,32786,1]);
  assert.deepEqual(held.renewal,{ordinary:32784,protected:2,shared:0,paid:[0n,0n],
    released:[0n,gross],pending:[gross,0n],count:[1,1]});
  assert.deepEqual(held.available,[0n,gross]);
  assert.deepEqual(held.reserved,[gross,0n]);
  assert.deepEqual(held.releasedPayoutHistory,[32000n,36000n]);
  const slip=held.ownerSlip;
  assert.equal(slip.high,(1n<<64n)-1n);
  assert.equal(slip.ordinaryIdExhausted,true);
  assert.equal(slip.held,true);
  assert.deepEqual(slip.renewalHigh,[1n,1n]);
  assert.deepEqual(slip.latest.map(x=>[x.asset,x.ledger,x.id,x.cursor,x.state]),
    [[0,first.ledgers[0],1n,32786,2],[1,first.ledgers[1],1n,32785,5]]);
  assert.deepEqual(held.obligations,{rows:[{cursor:32786,owner:alice.toText(),id:1n,route:7,legs:[slip.latest[0]]}],next:null});
  const chain=await state.ledgers[0].history();
  assert.equal(chain.log_length,3n);
  assert.equal(await state.ledgers[0].balance(alice),gross-state.ledgers[0].fee);
  assert.equal(await state.ledgers[1].balance(alice),0n);
  assert.equal((await state.ledgers[1].history()).log_length,2n);
  console.log('After KEEP and retirement',held.progress,held.renewal,held.obligations);

  const assist=(owner,zero,block)=>admin('assist_reconcile_renewal_at',owner.toUint8Array(),zero,1n,block);
  assert.equal(await assist(bob,true,2n),false);
  assert.equal(await assist(alice,false,2n),false);
  assert.equal(await assist(alice,true,1n),false);
  assert.equal(await assist(alice,true,2n),true);
  assert.equal(await assist(alice,true,2n),false);
  assert.deepEqual(await state.ledgers[0].history(),chain);
  assert.equal(await admin('refresh_fees'),true);
  await pic.advanceTime(901000);
  await pic.tick(2);
  const paid=await submit(1,2n,4);
  assert.equal(paid.output.block.some,2n);
  await pic.tick(8);
  const final=await scope();
  assert.ok(final.revision>first.revision);
  await assert.rejects(review(first,paused.checkpoint),/changed/);
  await assert.rejects(review(final,paused.checkpoint),/another review/);
  const done=await review(final);
  assert.equal(done.state,'complete');
  assert.equal(done.canClear,false);
  assert.equal(done.pending,0);
  assert.deepEqual(done.obligations,{rows:[],next:null});
  assert.deepEqual(done.available,[0n,0n]);
  assert.deepEqual(done.reserved,[0n,0n]);
  assert.deepEqual(done.netFunding,[100000n,100000n]);
  assert.deepEqual(done.grossPaid,[gross,gross]);
  assert.deepEqual(done.renewal.paid,done.grossPaid);
  assert.deepEqual(done.ownerSlip.renewalHigh,[1n,2n]);
  assert.deepEqual(done.ownerSlip.latest.map(x=>x.block),[2n,2n]);
  assert.equal(done.ownerSlip.held,false);
  assert.equal(done.ownerSlip.high,slip.high);
  for(const [i,t] of state.ledgers.entries()) {
    assert.equal((await t.history()).log_length,3n);
    assert.equal(await t.balance(alice),gross-done.fees[i]);
    assert.equal(await t.balance(canisterId),done.inventory[i]);
  }
  console.log('Final retirement review',done.progress,done.renewal);
  return 'Retired after KEEP with 32,784 ordinary requests at u64::MAX. Matched two independent renewal #1s '
    +'to a BadFee release and a lost reply. Rejected wrong owner, side, block and stale resume. '
    +'Controller reconciliation and renewed #2 produced exactly one paid gross per ledger. No clearance.';
}
