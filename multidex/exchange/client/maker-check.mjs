import assert from 'node:assert/strict';
import {alice,bo} from '../test/ledgers.mjs';

// The independent orders model a second Alice session writing between
// review and confirmation. All desk changes go through its review dialog.
export async function verifyMaker({ctx,desk,page,click,fill,select,read,confirm,ready,calls,loseNext,sized}) {
  const asAlice=(...args)=>ctx.callAs(alice,ctx.baseline,...args);
  const state=()=>asAlice('maker_state');
  const orders=async(token=1)=>(await asAlice('book',token)).orders;
  const resting=async token=>(await orders(token)).filter(row=>row.status===1);
  const cash=async()=>(await asAlice('wallet')).assets[0];
  const before=await cash();
  const updates=type=>calls.filter(i=>i.type===type);
  const open=()=>page.locator('#maker summary').click();
  const advance=async ms=>{await ctx.pic.advanceTime(ms);await ctx.pic.tick(4);};
  const buy=async price=>{
    await click('buy');await fill('quantity','1');await fill('price',price);
    await click('reviewOrder');assert.match(await read('terms'),/restarts the .*timer/);
    await confirm();assert.match(await read('status'),/Resting/);
  };
  const anotherBid=async(key,price)=>{
    assert.equal(await asAlice('order',1,key,0,desk.peers[1].unit,price*100_000_000n,0,0n),0);
  };
  await select('user','Alice');await select('market','1');await open();
  const initial=await state();
  await fill('seconds','90000');await click('arm');
  assert.match(await read('heading'),/86400 seconds/);
  assert.match(await read('terms'),/Refresh and status checks never restart/);
  await click('back');
  assert.equal(updates('cancelAfter').length,0);
  assert.equal((await state()).generation,initial.generation);

  loseNext('cancelAfter');await click('arm');await confirm();
  const armed=await state();
  assert.equal(armed.seconds,86400);
  assert.equal(armed.generation,initial.generation+1n);
  assert.equal(updates('cancelAfter')[0].generation,String(initial.generation));
  await page.reload();await select('user','Alice');
  for(const id of ['arm','disarm','reviewBulk','reviewOrder','reviewSwap','reviewTransfer'])
    assert.ok(await page.locator('#'+id).isDisabled(),id+' while delivery uncertain');
  await select('user','Bo');
  assert.ok(await page.locator('#recovery').isHidden());
  assert.equal((await ctx.callAs(bo,ctx.baseline,'maker_state')).seconds,0);
  await select('user','Alice');
  await click('check');await ready();await click('refresh');await ready();
  assert.ok(await page.locator('#recovery').isHidden());
  assert.equal((await state()).cutoff_ns,armed.cutoff_ns);
  assert.equal(updates('cancelAfter').length,1);
  await open();await advance(1500);await buy('10');
  const renewed=await state();
  assert.equal(renewed.generation,armed.generation);
  assert.ok(renewed.cutoff_ns>armed.cutoff_ns);
  await sized();

  const [old]=await resting();
  await fill('newQuantity','1');await fill('newPrice','11');await click('reviewReplace');
  await page.locator('#review').waitFor({state:'visible'});
  assert.match(await read('explain'),/final even if placement fails/);
  assert.ok((await read('terms')).includes(String(old.key)));
  await click('back');assert.equal(updates('replace').length,0);
  await click('reviewReplace');await confirm();
  assert.match(await read('status'),/Original cancelled.*Resting/);
  assert.equal((await orders()).find(r=>r.key===old.key).status,3);
  const [next]=await resting();
  assert.equal(next.key,BigInt(updates('replace')[0].key));
  assert.equal(next.price,1_100_000_000n);

  // The competing bid consumes enough funds to make placement fail.
  // The cancelled original must never reappear or remain reserved.
  await fill('newQuantity','1');await fill('newPrice',String(before.free/1_000_000n-1n));
  await click('reviewReplace');
  await page.locator('#review').waitFor({state:'visible'});
  const other=9_007_199_254_741_128n;
  await anotherBid(other,3n);
  await confirm();
  assert.match(await read('status'),/Original cancelled.*Replacement failed.*Insufficient/);
  assert.equal((await orders()).find(r=>r.key===next.key).status,3);
  assert.deepEqual((await resting()).map(r=>r.key),[other]);

  await select('market','3');await buy('7');
  await select('market','1');
  const fence=(await state()).through;
  await click('reviewBulk');
  assert.ok((await read('terms')).includes('#'+fence));
  assert.match(await read('terms'),/ckBTC \/ ckUSDC/);
  await anotherBid(other+1n,2n);
  loseNext('cancelOrders');await confirm();
  assert.ok(await page.locator('#reviewReplace').isDisabled());
  await click('check');await ready();
  assert.match(await read('status'),/cancelled · 1 through/);
  assert.equal(updates('cancelOrders').length,1);
  assert.equal(updates('cancelOrders')[0].through,String(fence));
  assert.deepEqual((await resting()).map(r=>r.key),[other+1n]);
  assert.equal((await resting(3)).length,1);
  await select('scopeMarket','all');await click('reviewBulk');
  assert.match(await read('terms'),/All markets/);
  await confirm();
  assert.equal(updates('cancelOrders')[1].token,0);
  assert.match(await read('status'),/cancelled · 2 through/);
  assert.deepEqual(await cash(),before);

  await click('disarm');await confirm();
  assert.equal(updates('cancelAfter').at(-1).seconds,null);
  assert.equal((await state()).seconds,0);
  await fill('seconds','0');await click('arm');
  assert.match(await read('heading'),/after 5 seconds/);
  await confirm();await buy('4');
  const active=await state();
  await click('disarm');await advance(6_000);await confirm();
  const fired=await state();
  assert.match(await read('status'),/Timer changed since review/);
  assert.equal(fired.generation,active.generation+1n);
  assert.ok(fired.fired_ns>=active.cutoff_ns);
  assert.equal((await resting()).length,0);
  assert.deepEqual(await cash(),before);
}
