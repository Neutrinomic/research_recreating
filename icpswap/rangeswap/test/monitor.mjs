import assert from 'node:assert/strict';
import {alice, bob, intent, setup, waitFor} from './rehearse.mjs';
export {args} from './chunked.mjs';

export async function seed(ctx) {
  const {pic,desk,admin,as,token0,token1,expires} = await setup(ctx);
  const poll = () => admin('operator_health');
  const page = (cursor=0) => admin('open_obligations',cursor,16);
  const drive = (cursor=0) => admin('drive_payments',cursor,16);
  for (const [name,args] of [['operator_health',[]],['open_obligations',[0,1]],
    ['observe_vault',[]],['drive_payments',[0,1]]]) {
    await assert.rejects(desk(name,...args),/controller required/);
  }
  const start = await poll();
  assert.equal(start.dispatch_paused,false);
  assert.equal(start.pending_operations,0);
  assert.deepEqual(start.totals,[]);
  assert.ok(start.cycles.length > 0);
  const initial = (await admin('observe_vault')).some;
  assert.deepEqual([initial.vault0.some,initial.vault1.some],[2996n,2996n]);
  await token0.mint(alice,4004n);
  await token0.approve(alice,4002n);
  await token1.fault(2);
  assert.equal(await desk('submit',intent(1,2,4000,{expires,partial:true})),0);
  await waitFor(pic,desk,1n,s=>s.output.state===3&&s.refund.state===4);
  const health=await poll();
  assert.equal(health.unconfirmed_fills,1n);
  assert.equal(health.pending_operations,1);
  assert.equal(health.totals.length,1);
  const [{funding,asset,state,count,gross,oldest_created}] = health.totals;
  // Totals use custody state. The live Takt phase is shown in the detail.
  assert.deepEqual([funding,asset,state,count,gross],[false,1,2,1,2995n]);
  const [unresolved]=await page();
  assert.equal(unresolved.created,oldest_created);
  assert.equal(unresolved.output.state,3);
  assert.equal(unresolved.refund.state,4);
  assert.deepEqual(await page(unresolved.cursor),[]);
  assert.equal((await drive()).started,0);
  await token1.mint(bob,1006n);
  await token1.approve(bob,1003n);
  await token1.fault(2);
  const other=as(bob);
  assert.equal(await other('submit',intent(1,2,1000,{expires,zero_for_one:false})),0);
  await waitFor(pic,other,1n,s=>s.funding.state===3);
  assert.equal((await poll()).pending_operations,2);
  assert.equal(await admin('set_mode',2),true);
  assert.equal(await other('reconcile',1n,0),true);
  await waitFor(pic,other,1n,s=>s.refund.state===1);
  assert.equal((await drive()).started,0);
  assert.equal((await admin('set_dispatch_paused',true)).paused,true);
  assert.equal((await poll()).dispatch_paused,true);
  assert.equal((await drive()).started,0);
  assert.equal(await admin('observe_vault'),null);
  await admin('set_dispatch_paused',false);
  assert.equal(await admin('set_mode',1),true);
  const item=(await page(unresolved.cursor))[0];
  assert.deepEqual([item.cursor,item.refund.gross],[2,1000n]);
  assert.equal((await drive(unresolved.cursor)).started,1);
  await waitFor(pic,other,1n);
  assert.equal((await drive()).started,0);
  assert.equal((await poll()).pending_operations,1);
  assert.equal(await desk('reconcile_at',1n,1,0n),true);
  await waitFor(pic,desk,1n);
  const end=await poll();
  assert.equal(end.pending_operations,0);
  assert.deepEqual(end.totals,[]);
  assert.deepEqual(await page(),[]);
  const vault=(await admin('observe_vault')).some;
  assert.deepEqual([vault.vault0.some,vault.vault1.some],[6011n,1n]);
  assert.equal(vault.before,vault.after);
  assert.equal(await token1.balance(alice),2992n);
  assert.equal(await token1.balance(bob),997n);
  return 'Paged two obligations, drove one unsent refund past a blocked output and confirmed the independent ledger balances.';
}
