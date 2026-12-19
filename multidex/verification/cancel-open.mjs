// J-09. The funding reply is lost after commitment. In the same browser,
// lose an order cancellation before it reaches the bridge. Only a fresh
// review of the still-resting order may release its reservation.
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {connect,route} from '../exchange/test/desk.mjs';
import {alice,checkReceipt} from '../exchange/test/ledgers.mjs';

export const args=()=>[null];

export async function seed(ctx) {
  const desk=await connect(ctx);
  const [usd,,,,sol]=desk.peers;
  const asAlice=(...args)=>ctx.callAs(alice,ctx.baseline,...args);
  const book=()=>asAlice('book',sol.asset);
  const balance=async()=>{
    const {assets}=await asAlice('wallet');
    assert.deepEqual([assets[4].free,assets[4].held,assets[4].locked],[0n,0n,0n]);
    const {free,held,locked}=assets[0];
    return {free,held,locked};
  };
  const initial=100n*usd.unit,hold=10_010_000n;
  const seedKey=901n,block=await usd.push(alice,initial,seedKey);
  assert.equal(await asAlice('claim_push',usd.asset,initial,seedKey,block),0);
  await checkReceipt(usd,block,{from:alice,to:ctx.canisterId,amount:initial,key:seedKey,pull:false});
  assert.deepEqual(await balance(),{free:initial,held:0n,locked:0n});
  const external=await usd.balance(alice),supply=await usd.actor.icrc1_total_supply();
  const first=(await usd.blocks()).length;
  const chromium=createRequire(import.meta.url)(process.env.PLAYWRIGHT_PATH||'playwright-core').chromium;
  const browser=await chromium.launch({executablePath:process.env.CHROMIUM_PATH,
    args:['--disable-dev-shm-usage','--disable-background-networking']});
  const page=await browser.newPage({viewport:{width:1280,height:940}});
  page.setDefaultTimeout(12000);
  const origin='http://127.0.0.1:4174',calls=[],delivered=[],errors=[];
  const writes=rows=>rows.filter(i=>!['public','read','depth','status','tape','profile','preferences'].includes(i.type));
  const field=id=>page.locator('#'+id);
  const text=id=>field(id).innerText();
  const click=id=>field(id).click();
  const ready=()=>page.waitForFunction(()=>!document.querySelector('#refresh').disabled&&!document.querySelector('#desk').hidden);
  const confirm=async()=>{await click('confirm');await ready();};
  let lostPayment,missedCancel;
  page.on('pageerror',error=>errors.push(error.message));
  await page.route('**/*',async interception=>{
    const req=interception.request(),url=new URL(req.url());
    if(url.origin!==origin)return interception.abort();
    const item=req.postDataJSON();
    if(item)calls.push(item);
    if(item?.type==='cancel'&&!missedCancel){
      missedCancel=item;
      return interception.abort();
    }
    if(item)delivered.push(item);
    const response=await route(desk,origin,{method:req.method(),headers:req.headers(),url:req.url(),body:req.postData()});
    if(response.status!==200&&url.pathname!=='/favicon.ico')errors.push(url.pathname+' '+response.status);
    if(item?.type==='deposit'&&!lostPayment){
      lostPayment=JSON.parse(response.body);
      return interception.abort();
    }
    await interception.fulfill(response);
  });
  try {
    await page.goto(origin+'/#markets/ckSOL-ckUSDC');
    await field('user').selectOption('Alice');await ready();
    await click('buy');await field('quantity').fill('1');await field('price').fill('10');
    await click('reviewOrder');
    assert.match(await text('terms'),/10\.01 ckUSDC/);
    const key=await page.locator('#terms dd').last().textContent();
    await confirm();
    const bid={type:'order',user:'Alice',key,token:4,amount:String(sol.unit),price:'1000000000',side:0,kind:0,deadline:'0'};
    const cancel={type:'cancel',user:'Alice',key};
    assert.deepEqual(writes(delivered),[bid]);
    const [order]=(await book()).orders;
    assert.deepEqual([order.key,order.status,order.amount,order.held,order.filled,order.fee],
      [BigInt(key),1,sol.unit,hold,0n,0n]);
    assert.deepEqual(await balance(),{free:initial-hold,held:hold,locked:0n});
    const row=page.locator('#rows .datarow').filter({hasText:'Key '+key});
    assert.equal(await row.count(),1);

    assert.equal(await field('token').inputValue(),'0');
    assert.equal(await field('method').inputValue(),'pull');
    await field('amount').fill('1');await click('reviewTransfer');
    assert.match(await text('terms'),/1\.002 ckUSDC/);
    const paymentKey=await page.locator('#terms dd').last().textContent();
    assert.notEqual(paymentKey,key);
    await confirm();
    const funding=writes(delivered)[1];
    assert.deepEqual(funding,{type:'deposit',user:'Alice',key:paymentKey,token:0,amount:String(usd.unit),expires:funding.expires});
    assert.deepEqual([lostPayment.code,lostPayment.tx.key,lostPayment.tx.status],[0,paymentKey,4]);
    const receipt=()=>asAlice('transfer_status',BigInt(paymentKey));
    const paid=await receipt();
    assert.deepEqual([paid.kind,paid.asset,paid.status,paid.attempts,paid.amount,paid.fee,paid.expires],
      [1,0,4,1,usd.unit,usd.fee,BigInt(funding.expires)]);
    const afterCredit={free:initial+usd.unit-hold,held:hold,locked:0n};
    const ledger=await usd.blocks();
    assert.equal(ledger.length,first+2);
    const approval=new Map(new Map(ledger[first].block.Map).get('tx').Map);
    assert.deepEqual([approval.get('op').Text,approval.get('fee').Nat],['approve',usd.fee]);
    assert.equal(ledger.at(-1).id,paid.block);
    await checkReceipt(usd,paid.block,{from:alice,to:ctx.canisterId,amount:usd.unit,
      key:paid.key,pull:true,created:paid.created});
    const fundingPending=async()=>{
      assert.ok(await field('recovery').isVisible());
      assert.ok((await text('pending')).includes(paymentKey));
      assert.ok(await field('check').isEnabled());
      for(const id of ['reviewTransfer','reviewOrder','reviewSwap'])assert.ok(await field(id).isDisabled(),id);
      assert.deepEqual(await receipt(),paid);
    };
    const consent=async label=>{
      await row.getByRole('button',{name:label,exact:true}).click();
      assert.equal(await text('heading'),'Cancel order #'+order.id+'?');
      assert.match(await text('explain'),/Fills that settle first are final/);
      const terms=await page.locator('#terms dd').allTextContents();
      for(const value of [key,'1 ckSOL','10.01 ckUSDC',alice.toText(),ctx.canisterId.toText()])
        assert.ok(terms.includes(value),'Missing cancellation term '+value);
      assert.ok(!terms.includes(paymentKey));
    };
    const live=async()=>{
      await fundingPending();
      const state=await book();
      assert.deepEqual(state.orders,[order]);
      assert.deepEqual(state.fills,[]);
      assert.deepEqual(await balance(),afterCredit);
      assert.deepEqual(writes(delivered),[bid,funding]);
    };
    await live();
    await consent('Cancel');await confirm();
    assert.deepEqual(missedCancel,cancel);
    assert.deepEqual(writes(calls),[bid,funding,cancel]);
    await live();
    const separate=field('otherCancellations');
    assert.ok(await separate.isVisible());
    const warning=await separate.innerText();
    assert.match(warning,/Cancellation unconfirmed/i);
    assert.ok(warning.includes(key));
    assert.ok(!warning.includes(paymentKey));
    assert.equal(await row.locator('button:enabled').count(),0);
    const cursor=calls.length;
    await separate.getByRole('button',{name:'Check cancellation',exact:true}).click();
    await ready();
    assert.ok(calls.slice(cursor).some(i=>i.type==='read'&&i.user==='Alice'&&i.market===4));
    assert.deepEqual(writes(calls),[bid,funding,cancel]);
    await live();
    const checkResult=await text('status');
    assert.ok(checkResult.includes('Order #'+order.id));
    assert.match(checkResult,/Resting.*Cancellation unconfirmed/i);
    await consent('Review cancellation');
    assert.deepEqual(writes(calls),[bid,funding,cancel]);
    await live();
    await confirm();
    assert.match(await row.innerText(),/Cancelled/);
    assert.equal(await row.locator('button').count(),0);
    assert.ok(await separate.getByRole('button',{name:'Check cancellation'}).isHidden());
    await fundingPending();
    const terminal=await book();
    assert.deepEqual(terminal.orders.map(o=>({...o})),[{...order,status:3,held:0n}]);
    assert.deepEqual(terminal.fills,[]);
    const final={free:initial+usd.unit,held:0n,locked:0n};
    assert.deepEqual(await balance(),final);

    // Check the original payment only after the explicit cancellation.
    // No status read can dispatch another cancellation, grant or payment.
    const checkAt=calls.length;
    await click('check');await ready();
    assert.match(await text('status'),/Deposit confirmed.*1 ckUSDC/);
    assert.ok(calls.slice(checkAt).some(i=>i.type==='status'&&i.user==='Alice'&&i.key===paymentKey));
    assert.ok(await field('recovery').isHidden());
    assert.ok(await field('reviewTransfer').isEnabled());
    assert.deepEqual(writes(calls),[bid,funding,cancel,cancel]);
    assert.deepEqual(writes(delivered),[bid,funding,cancel]);
    assert.deepEqual((await book()).orders,terminal.orders);
    assert.deepEqual(await receipt(),paid);
    assert.deepEqual(await balance(),final);
    assert.deepEqual(await usd.blocks(),ledger);
    assert.equal(await usd.balance(alice),external-usd.unit-2n*usd.fee);
    assert.equal(await usd.reserve(),initial+usd.unit);
    assert.equal(await usd.actor.icrc1_total_supply(),supply-2n*usd.fee);
    assert.equal((await usd.allowance(alice,paid.key)).allowance,0n);
    const audit=await ctx.call(ctx.baseline,'reserves',usd.asset);
    assert.deepEqual([audit.valid,audit.exact,audit.actual,audit.liabilities,audit.fees],
      [true,true,initial+usd.unit,initial+usd.unit,0n]);
    assert.deepEqual(errors,[]);
    const summary={journey:'J-09',key,paymentKey,warning,checkResult,
      cancellationsAttempted:writes(calls).filter(i=>i.type==='cancel').length,
      cancellationsDelivered:writes(delivered).filter(i=>i.type==='cancel').length,
      paymentAttempts:paid.attempts,ledgerBlocksAdded:ledger.length-first,
      heldBeforeReview:String(afterCredit.held),freeAfterCancel:String(final.free),
      orderStatus:terminal.orders[0].status,paymentStatus:paid.status};
    console.log(JSON.stringify(summary));
    return summary;
  } finally {await browser.close();}
}
