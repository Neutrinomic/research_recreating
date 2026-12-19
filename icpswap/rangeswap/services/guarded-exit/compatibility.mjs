import assert from 'node:assert/strict';
import {Principal} from '@icp-sdk/core/principal';
import {alice,intent,waitFor} from '../../test/rehearse.mjs';
import {withPool} from '../exit-capacity/scenario.mjs';
import {capacityExit} from './client.mjs';
export {args} from '../../test/chunked.mjs';

// The same application must pick exactly one method from each installed ABI.
export async function seed(ctx) {
  await withPool(ctx,async({pic,pool,wallet,terms,req,left,wire})=>{
    const {desk,balances}=wallet(alice);
    const registry=Principal.fromUint8Array((await desk('pool_terms')).registry);
    const account=owner=>({owner,subaccount:[]});
    await left.admin.mint(account(alice),1000n+2n*left.fee);
    const approval=await left.actor(alice).icrc2_approve({spender:account(pool),amount:1000n+left.fee,
      expected_allowance:[0n],expires_at:[terms.expires],fee:[left.fee],from_subaccount:[],memo:[],created_at_time:[]});
    assert.equal(approval.Err,undefined);
    assert.equal(await desk('submit',intent(1,4,1000,terms)),0);
    await waitFor(pic,desk,1n);
    await balances(1000n,0n);
    const sent=[];
    const flow=capacityExit({owner:alice,pool,registry,creation:1n,input:left.id,wire,
      now:async()=>BigInt(Math.floor(await pic.getTime()))*1_000_000n,
      ledger:id=>{assert.equal(id.toText(),left.id.toText());return left.actor(alice);},
      call(name,...args) {
        if(wire[name].mode==='update') sent.push(name);
        return desk(name,...args);
      }});
    assert.equal(flow.guarded,Boolean(wire.withdraw_guarded));
    const plan=await flow.review(req(2n,1000n));
    assert.equal((await flow.confirm(plan)).code,0);
    await assert.rejects(flow.confirm(plan),/Stale/);
    await waitFor(pic,desk,2n);
    await balances(0n,0n);
    assert.deepEqual(sent,[wire.withdraw_guarded?'withdraw_guarded':'submit_detailed']);
    assert.equal(await left.balance(alice),1000n-left.fee);
    assert.equal(await left.balance(pool),0n);
    console.log('Verified selected owner dispatch',flow.kind,sent[0]);
  });
}
