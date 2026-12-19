import assert from 'node:assert/strict';
import {Principal} from '@icp-sdk/core/principal';
import {alice,intent,waitFor} from '../../test/rehearse.mjs';
import {withPool} from './scenario.mjs';
export {args} from '../../test/chunked.mjs';

// The small fixture alone can cross the cutoff in exactly five operations.
// Leave both a wallet deposit and an owned position outstanding at that cut.
export async function seed(ctx) {
  await withPool(ctx,async({pic,pool,wallet,terms,req,left,factory})=>{
    const {desk,flow,balances,withdraw}=wallet(alice);
    const capacity=()=>desk('admission_capacity');
    assert.equal((await capacity()).max_ordinary,5);
    const account=owner=>({owner,subaccount:[]});
    const deposit=async(id,gross,lose=false)=>{
      await left.admin.mint(account(alice),gross+2n*left.fee);
      const approved=await left.actor(alice).icrc2_approve({spender:account(pool),amount:gross+left.fee,
        expected_allowance:[0n],expires_at:[terms.expires],fee:[left.fee],from_subaccount:[],memo:[],created_at_time:[]});
      assert.equal(approved.Err,undefined);
      if(lose) await left.admin.set_fault(2);
      const block=await left.length();
      assert.equal(await desk('submit',intent(id,4,gross,terms)),0);
      await waitFor(pic,desk,id,r=>r.funding.state===(lose?3:4));
      return block;
    };
    await deposit(1n,4000n);
    const lp={...terms,position:0n,lower:0,upper:0,desired0:0n,desired1:0n,minimum0:0n,
      minimum1:0n,liquidity:[],limit:0,order:0n,other:Principal.anonymous().toUint8Array(),subaccount:[]};
    assert.equal(await desk('liquidity',{...lp,id:2n,op:1,lower:60,upper:180,desired0:3000n}),0);
    const position=await desk('position',1n);
    assert.ok(position.principal0>left.fee);
    await balances(1000n,0n);
    const missing=await deposit(3n,100n,true);
    await balances(1000n,0n);
    await withdraw(4n,100n);
    await withdraw(5n,100n);
    assert.equal(await factory('retire_pool',1n),true);
    assert.equal((await capacity()).pending,1);
    for(let id=6n;id<=12n;id++) {
      const refused=await withdraw(id,800n,1,5);
      assert.equal(refused.pending,1);
      await balances(800n,0n);
    }
    async function blocked(gross,reason) {
      await assert.rejects(flow.review(req(13n,gross)),reason);
      assert.equal(await desk('submit',intent(13n,5,gross,terms)),4);
      assert.equal((await capacity()).exit_attempts0,1);
      assert.equal((await desk('balances')).high,12n);
    }
    await blocked(800n,/funding/);
    assert.equal(await desk('reconcile_at',3n,0,missing),true);
    await waitFor(pic,desk,3n);
    await balances(900n,0n);
    assert.equal((await capacity()).pending,0);
    await blocked(900n,/closed positions/);
    assert.equal(await desk('liquidity',{...lp,id:13n,op:4,position:1n,liquidity:position.liquidity,
      minimum0:position.principal0}),0);
    await waitFor(pic,desk,13n);
    await balances(900n,0n);
    const last=await withdraw(14n,900n);
    assert.equal(last.lastAttempt,true);
    assert.equal((await capacity()).exit_attempts0,0);
    await balances(0n,0n);
    assert.equal(await left.balance(alice),1100n+position.principal0-4n*left.fee);
    assert.equal(await left.balance(pool),3000n-position.principal0);
    console.log('Final attempt blocked on unresolved funding and open position, paid after both cleared');
  });
}
