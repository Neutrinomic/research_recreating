import assert from 'node:assert/strict';
import {alice,bob} from '../../test/rehearse.mjs';
import {pocket} from '../upgrades/pocket.mjs';
import {localOwner} from './interop.mjs';
export {args,seed} from '../../test/renewal/terminal.mjs';

export async function verify(ctx) {
  const {pic,current,canisterId,state:{ledgers,actors,saved}}=ctx;
  const [a,b]=ledgers.map(t=>t.id);
  const admin=(...args)=>ctx.call(current,...args);
  const island=pocket(ctx);
  assert.equal((await island.status(canisterId.toText())).digest,current.wasmSha256);
  assert.equal(current.wire.configure,undefined);
  assert.equal(ctx.baseline.wire.renew_withdrawal,undefined);
  const {open,control,signed,query,now,actor}=await localOwner(ctx);
  let w=open(true);
  const expires=async()=>await now()+180_000_000_000n;
  async function poll(input,id,state) {
    for(let i=0;i<80;i++) {
      const row=await w.inspect(input,id);
      if(row.state===state) return row;
      await pic.tick(2);
    }
    assert.fail('Renewal did not reach '+state);
  }
  async function sign(plan) {
    const result=await w.sign(plan,displayed=>{assert.deepEqual(displayed,plan);return true;});
    assert.deepEqual(signed.at(-1),{method:plan.method,argumentHex:plan.argumentHex});
    await assert.rejects(w.sign(plan,()=>true),/Stale/);
    return result;
  }
  async function display(plan,parts) {
    const text=await w.consent(plan);
    for(const field of [canisterId.toText(),alice.toText(),plan.ledger,'default account',...parts])
      assert.ok(text.includes(field),field);
  }
  try {
    assert.equal((await w.preflight(a)).reason,'policy_denied');
    assert.equal(await admin('set_mode',1),true);
    if(await island.dispatchPaused(canisterId.toText(),true))
      assert.ok(await island.pause(canisterId.toText(),false));
    actor.principal=bob;
    await assert.rejects(w.preflight(a),/Wallet/);
    actor.principal=alice;
    const initial=await w.preflight(a);
    assert.deepEqual([initial.reason,initial.id,initial.ordinaryHigh,initial.remaining,initial.gross],
      ['ready',1n,(1n<<64n)-1n,8,4000n]);
    await assert.rejects(w.review(a,await now()+360_000_000_000n),/300 seconds/);
    const rejected=await w.review(a,await expires());
    await assert.rejects(w.sign(rejected,p=>{p.argumentHex=''; return true;}),/altered/);
    assert.equal(signed.length,0);

    const first=await w.review(a,await expires());
    await display(first,['4000 atoms','900 seconds','300 seconds']);
    control.before=async method=>{
      assert.equal(method,'renew_withdrawal');
      await actors[0].set_fee(first.fee+1n);
    };
    assert.equal((await sign(first)).state,'admitted');
    delete control.before;
    const denied=await poll(a,1n,'released');
    assert.equal(denied.fee,first.fee);
    assert.equal(await ledgers[0].balance(alice),0n);
    const cooling=await w.preflight(a);
    assert.deepEqual([cooling.reason,cooling.id,cooling.remaining],['cooldown',2n,7]);
    await assert.rejects(w.review(a,await expires()),/Wait/);

    // Independent asset, independent counter, and two separate uncertainties
    // (a lost ingress reply and a committed ledger payment with no receipt).
    const second=await w.review(b,await expires());
    assert.equal(second.id,1n);
    await display(second,['4000 atoms']);
    await actors[1].set_fault(2);
    control.lose='renew_withdrawal';
    assert.equal((await sign(second)).state,'uncertain');
    delete control.lose;
    w.close();
    w=open();
    assert.equal((await w.preflight(b)).reason,'inspect');
    await assert.rejects(w.review(b,await expires()),/Inspect/);
    await poll(b,1n,'unknown');
    assert.equal(await ledgers[1].balance(alice),second.net);
    const length=async i=>(await ledgers[i].history()).log_length;
    assert.equal(await length(1),3n);
    const wrong=await w.reviewRecovery(b,1n,'verify',1n);
    assert.equal((await sign(wrong)).accepted,false);
    assert.equal((await w.inspect(b)).state,'unknown');
    const proof=await w.reviewRecovery(b,1n,'verify',2n);
    await display(proof,['Payment leg','Ledger block to check']);
    assert.equal((await sign(proof)).accepted,true);
    assert.equal((await w.inspect(b)).state,'unknown');
    const settle=await w.reviewRecovery(b,1n,'reconcile',2n);
    await display(settle,['Payment leg','Ledger block to check']);
    assert.equal((await sign(settle)).accepted,true);
    const paid=await poll(b,1n,'paid');
    assert.deepEqual([paid.block,paid.net],[2n,second.net]);
    assert.equal(await length(1),3n);
    await pic.advanceTime(901_000);
    await pic.tick(2);
    const refresh=await w.review(a);
    assert.deepEqual([refresh.method,refresh.liveFee],['request_asset_fee_refresh',first.fee+1n]);
    assert.equal((await sign(refresh)).accepted,true);
    assert.equal(await length(0),2n);
    const retry=await w.review(a,await expires());
    assert.deepEqual([retry.id,retry.fee,retry.remaining],[2n,first.fee+1n,7]);
    await display(retry,['4000 atoms','Number 2']);
    assert.equal((await sign(retry)).state,'admitted');
    assert.equal((await poll(a,2n,'paid')).block,2n);
    assert.equal(await ledgers[0].balance(alice),retry.net);
    assert.equal(await length(0),3n);
    const end=await query('balances');
    assert.deepEqual([end.available0,end.available1,end.reserved0,end.reserved1,end.high],
      [0n,0n,0n,0n,saved.book.high]);
    assert.deepEqual((await query('operation_page',end.high-16n,16)).rows,saved.history.rows);
    assert.deepEqual(w.history().last.map(x=>x.state),['paid','paid']);
    assert.equal(signed.filter(x=>x.method==='renew_withdrawal').length,3);
    return 'Wallet used three signed withdrawals and two ledger payments. Both renewal counters started at one. Verified ICRC-21 and exactly recovered a lost reply. Ordinary high and the last sixteen route-5 rows stayed intact.';
  } finally {w.close();}
}
