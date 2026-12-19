// One isolated PocketIC instance, two funded seats and a simulated controller.
import assert from 'node:assert/strict';

export async function swap({call,query,advance,users:{alice,bo,admin}}) {
  const U=100_000_000n, S=1_000_000_000n;
  const CASH=0, SOL=1, ICP=2;
  const state=(user=alice)=>query(user,'swap_state');
  const get=async (key,user=alice)=>(await state(user)).receipts.find(r=>r.key===key);
  const tick=async price=>{
    await advance(1);
    assert.equal(await call(admin,'tick_market',0,0n,price),0);
  };
  const publish=async price=>{
    await advance(1);
    assert.equal(await call(admin,'set_swap_mark',ICP,price),0);
  };

  const amount=100n*U+U/10n;
  const preview=await query(alice,'quote_swap',CASH,SOL,amount);
  assert.equal(preview.code,0);
  assert.equal(preview.received,U);
  assert.equal(preview.consumed,amount);
  assert.equal(preview.buy_fee,U/10n);
  assert.equal(preview.available,250n*U);
  assert.equal(preview.exhausted,false);
  assert.equal((await query(alice,'quote_swap',SOL,SOL,U)).code,5);
  const draft=['prepare_swap',CASH,SOL,amount,U,false,1n];
  assert.equal(await call(alice,...draft),0);
  assert.equal((await get(1n)).status,1);
  assert.equal((await state()).available[0],250n*U);
  assert.equal((await state(bo)).receipts.length,0);
  const end=(await state()).now_ns+60n*S;
  const confirm=['confirm_swap',1n,U,5,end];
  assert.equal(await call(bo,...confirm),8);
  assert.equal(await call(alice,...confirm),0);
  assert.equal(await call(alice,...confirm),0);
  assert.equal(await call(alice,'confirm_swap',1n,U,6,end),10);
  assert.equal((await state()).escrow[0],amount);
  assert.equal((await query(alice,'state',0)).score,0n);
  assert.equal((await query(alice,'quote_swap',CASH,SOL,200n*U)).clamped,true);
  await tick(100n*U);
  let fill=await get(1n);
  assert.equal(fill.status,3);
  assert.equal(fill.revision,3);
  assert.equal(fill.received,U);
  assert.equal(fill.buy_fee,U/10n);
  assert.equal(await call(alice,...draft),0);
  assert.equal(await call(alice,...confirm),0);
  assert.equal(await call(alice,'cancel_swap',1n),16);
  assert.deepEqual((await state()).balances.slice(0,2),[250n*U-amount,U]);

  // Both prices are inside individual 5% limits, but together they would
  // breach the accepted proportional minimum of 9.5 ICP per SOL.
  const cross=['prepare_swap',SOL,ICP,U,1n,true,2n];
  assert.equal(await call(alice,...cross),0);
  assert.equal(await call(alice,'confirm_swap',2n,95n*U/10n,5,end),0);
  assert.equal((await state()).escrow[SOL],U);
  assert.equal(await call(alice,'withdraw',0,0n,SOL,1n,14n),6);
  await tick(95n*U);
  assert.equal((await get(2n)).status,2,'wait for both post-confirmation prices');
  await publish(105n*U/10n);
  await tick(95n*U);
  fill=await get(2n);
  assert.equal(fill.status,7);
  assert.equal(fill.reason,2);
  assert.equal(fill.sell_fee+fill.buy_fee,0n);
  assert.deepEqual((await state()).balances.slice(0,3),[250n*U-amount,U,0n]);

  await publish(10n*U);
  await tick(100n*U);
  const q=await query(alice,'quote_swap',SOL,ICP,U);
  assert.equal(await call(alice,'prepare_swap',SOL,ICP,U,95n*U/10n,false,3n),0);
  assert.equal(await call(alice,'confirm_swap',3n,95n*U/10n,5,end),0);
  await publish(10n*U);
  await tick(100n*U);
  fill=await get(3n);
  assert.equal(fill.status,3);
  assert.equal(fill.consumed,U);
  assert.equal(fill.received,q.received);
  assert.equal(fill.sell_fee,U/10n);
  assert.equal(fill.residual_cash+fill.received*10n+fill.buy_fee,100n*U-fill.sell_fee);
  assert.deepEqual((await state()).balances.slice(0,3),
    [250n*U-amount+fill.residual_cash,0n,fill.received]);
  assert.equal((await query(alice,'state',0)).score,-(preview.buy_fee+fill.sell_fee+fill.buy_fee));

  // Same request key belongs to a different owner. A cancellation refunds
  // that owner's staged amount exactly once, including after deadline expiry.
  assert.equal(await call(bo,...draft),0);
  const expiry=(await state(bo)).now_ns+5n*S;
  assert.equal(await call(bo,'confirm_swap',1n,U,5,expiry),0);
  await advance(5);
  await tick(100n*U);
  assert.equal((await get(1n,bo)).status,6);
  assert.equal(await call(bo,'cancel_swap',1n),0);
  assert.equal((await state(bo)).balances[CASH],250n*U);
  assert.equal((await get(1n)).status,3);
}
