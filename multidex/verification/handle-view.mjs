// T-03. ID 3 belongs to a released limit. Key 3 belongs to an earlier
// open bid. A withdrawal, a missed cancellation and a committed cancellation
// each lose a different reply while two tabs share one installation.
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {connect,route} from '../exchange/test/desk.mjs';
import {alice,bo,identity,checkReceipt} from '../exchange/test/ledgers.mjs';

export const args=()=>[null];
const key=9_007_199_254_740_993n,orderId=3n,P=100_000_000n;
const cancel={type:'cancelReleased',user:'Alice',key:String(key),orderId:String(orderId)};
const read={type:'stageStatus',user:'Alice',key:String(key)};
const utc=ns=>new Date(Number(ns/1_000_000n)).toISOString().replace('T',' ').replace('Z',' UTC');
function expect(row,fields){
  for(const [name,value] of Object.entries(fields))assert.deepEqual(row[name],value,name);
}

export async function seed(ctx){
  const {baseline,canisterId,pic}=ctx;
  const as=(who,...args)=>ctx.callAs(who,baseline,...args);
  const admin=(...args)=>ctx.call(baseline,...args);
  const ingress=[],calls=[],errors=[],missed=[],delivered=[];
  const desk=await connect({...ctx,callAs(who,api,method,...args){
    if(['cancel','cancel_order','cancel_stage','cancel_orders','cancel_released','prepare_withdraw','execute_transfer'].includes(method))
      ingress.push([who.toText(),method,...args]);
    return ctx.callAs(who,api,method,...args);
  }});
  const [usd,btc]=desk.peers;
  const blocks=()=>Promise.all(desk.peers.map(p=>p.blocks()));
  const report=Array.from({length:9},(_,i)=>identity(40+i));
  assert.equal(await admin('configure_prices',1n,report.map(who=>who.toUint8Array())),0);
  // The extra 2.002 covers the unrelated bid and the single withdrawal.
  for(const [who,p,amount] of [[alice,usd,252_002_000n],[bo,btc,2n*btc.unit]]){
    const k=91n,block=await p.push(who,amount,k);
    await checkReceipt(p,block,{from:who,to:canisterId,amount,key:k,pull:false});
    assert.equal(await as(who,'claim_push',p.asset,amount,k,block),0);
  }
  const book=()=>as(alice,'book',1);
  const assets=async(who,cash,hold,base)=>{
    const wallet=await as(who,'wallet');
    assert.deepEqual(wallet.assets.map(a=>[a.free,a.held,a.locked]),
      [[cash,hold,0n],[base,0n,0n],...desk.peers.slice(2).map(()=>[0n,0n,0n])]);
  };
  assert.equal(await as(alice,'order',1,orderId,0,P,P,0,0n),0);
  const [decoy]=(await book()).orders;
  expect(decoy,{id:1n,key:orderId,held:1_001_000n,status:1});
  assert.equal(await as(bo,'order',1,key,1,P,100n*P,0,0n),0);
  const deadline=(await as(alice,'wallet')).now+15_000_000_000n;
  assert.equal(await as(alice,'stage_limit',1,key,0,2n*P,101n*P,1n,deadline),0);
  const original=await blocks(),outside=await usd.balance(alice);
  const chromium=createRequire(import.meta.url)(process.env.PLAYWRIGHT_PATH||'playwright-core').chromium;
  const browser=await chromium.launch({executablePath:process.env.CHROMIUM_PATH,
    args:['--disable-dev-shm-usage','--disable-background-networking']});
  const origin='http://127.0.0.1:4174';
  const slot='icrc-desk.'+desk.session+'.Alice';
  const context=await browser.newContext({viewport:{width:1280,height:940}});
  context.setDefaultTimeout(12_000);
  let withdrawal,wrongId=false,mismatches=0;
  // All browser traffic terminates in this process. Drop the first
  // cancellation before dispatch and the second only after the IC response.
  await context.route('**/*',async r=>{
    const req=r.request(),url=new URL(req.url());
    if(url.origin!==origin)return r.abort();
    const item=req.postDataJSON();
    if(item)calls.push(item);
    if(item?.type==='cancelReleased'&&!missed.length){
      missed.push(item);
      return r.abort();
    }
    const reply=await route(desk,origin,{method:req.method(),headers:req.headers(),url:req.url(),body:req.postData()});
    if(reply.status!==200&&url.pathname!=='/favicon.ico')errors.push(url.pathname+' '+reply.status);
    if(item?.type==='withdraw'){
      withdrawal={item,data:JSON.parse(reply.body)};
      return r.abort();
    }
    if(item?.type==='cancelReleased'){
      delivered.push({item,data:JSON.parse(reply.body)});
      return r.abort();
    }
    if(item?.type==='stageStatus'&&wrongId){
      // Both IDs on this stale receipt agree with one another. Only the
      // original confirmation proves that neither is the reviewed ID.
      const data=JSON.parse(reply.body);
      data.receipt.order_id=data.receipt.order.id='4';
      reply.body=JSON.stringify(data);
      wrongId=false;mismatches++;
    }
    await r.fulfill(reply);
  });
  async function tab(){
    const page=await context.newPage();
    page.on('pageerror',e=>errors.push(e.message));
    const field=id=>page.locator('#'+id),click=id=>field(id).click(),text=id=>field(id).innerText();
    const ready=()=>page.waitForFunction(()=>!document.querySelector('#desk').hidden&&!document.querySelector('#refresh').disabled);
    const select=async user=>{await field('user').selectOption(user);await ready();};
    const terms=id=>page.locator('#'+id+' dt').evaluateAll(nodes=>
      Object.fromEntries(nodes.map(el=>[el.textContent,el.nextElementSibling.textContent])));
    const marker=()=>page.evaluate(k=>JSON.parse(localStorage.getItem(k+'.cancellations')),slot);
    async function lookup(){
      if(!await field('stageDetail').evaluate(el=>el.open))await page.locator('#stageDetail > summary').click();
      await field('stageKey').fill(String(key));
      await click('stageLookup');await ready();
      assert.deepEqual(calls.findLast(x=>x.type==='stageStatus'),read);
    }
    async function review(){
      await click('stageCancelReleased');
      expect(await terms('terms'),{'Order ID':'#3','Request key':String(key),Market:'ckBTC / ckUSDC',
        Side:'Buy',Limit:'101 ckUSDC',Filled:'1 ckBTC',Remaining:'1 ckBTC',Reserved:'101.101 ckUSDC',
        Expiry:utc(deadline),'Deadline in IC nanoseconds':String(deadline),
        'Account · Alice':alice.toText(),Exchange:canisterId.toText()});
      assert.equal(await text('confirm'),'Cancel remainder by ID');
      assert.match(await text('explain'),/earlier fills are final/i);
      assert.match(await text('explain'),/only the displayed order ID/i);
      assert.ok(await field('review').isVisible());
    }
    async function confirm(){
      await field('confirm').evaluate(button=>{button.click();button.click();});
      await field('review').waitFor({state:'hidden'});await ready();
    }
    async function paymentPending(){
      assert.ok((await text('pending')).includes(withdrawal.item.key));
      assert.deepEqual(await page.evaluate(k=>JSON.parse(localStorage.getItem(k)),slot),withdrawal.item);
      assert.ok(await field('reviewTransfer').isDisabled());
    }
    async function checkCancellation(){
      await paymentPending();
      const extra=field('otherCancellations');
      assert.ok((await extra.innerText()).includes('#3'));
      assert.ok((await extra.innerText()).includes(String(key)));
      const start=calls.length,before=ingress.length;
      await extra.getByRole('button',{name:'Check cancellation',exact:true}).click();
      await ready();
      assert.deepEqual(calls.slice(start).filter(x=>x.type==='stageStatus'),[read]);
      assert.equal(ingress.length,before);
      await paymentPending();
    }
    await page.goto(origin+'/#markets/ckBTC-ckUSDC');
    await select('Alice');
    return {page,field,click,text,ready,select,terms,marker,lookup,review,confirm,paymentPending,checkCancellation};
  }

  try{
    const a=await tab();
    await a.lookup();
    expect(await a.terms('stageReceipt'),{Status:'Held','Order ID':'—','Request key':String(key)});
    assert.ok(await a.field('stageCancelReleased').isHidden());
    await pic.advanceTime(1000);await pic.tick();
    assert.equal(await admin('begin_prices',1,1n,1n),0);
    for(let i=0;i<5;i++)assert.equal(await as(report[i],'report_price',1,1n,1n,i,93n*P),0);
    assert.equal(await as(bo,'settle_stages'),0);
    const released=await as(alice,'stage_status',key);
    expect(released,{status:18,order_id:orderId,key,gross:100_000_000n,fee:100_000n,deadline_ns:deadline});
    await a.lookup();
    expect(await a.terms('stageReceipt'),{Status:'Partially filled','Order ID':'#3','Still held':'101.101 ckUSDC'});
    assert.ok(await a.field('stageCancel').isVisible());
    await a.review();
    // Account navigation during an open review invalidates stale activation.
    await a.field('user').evaluate(select=>{
      select.value='Bo';select.dispatchEvent(new Event('change'));
      document.querySelector('#confirm').click();
    });
    await a.ready();
    assert.ok(await a.field('review').isHidden());
    assert.equal(await a.field('user').inputValue(),'Bo');
    assert.equal(await a.field('stageKey').inputValue(),'');
    assert.ok(await a.field('stageCancelReleased').isHidden());
    assert.equal(await a.marker(),null);
    assert.deepEqual(ingress,[]);
    await a.select('Alice');
    await a.click('withdraw');
    await a.field('amount').fill('1');await a.click('reviewTransfer');
    expect(await a.terms('terms'),{Receive:'1 ckUSDC','Total debit':'1.001 ckUSDC'});
    await a.confirm();
    expect(withdrawal.item,{type:'withdraw',user:'Alice',amount:'1000000',token:0});
    const paymentKey=BigInt(withdrawal.item.key);
    assert.notEqual(paymentKey,key);
    const payout=await as(alice,'transfer_status',paymentKey);
    expect(payout,{key:paymentKey,kind:2,status:4,attempts:1,amount:usd.unit,fee:usd.fee});
    await checkReceipt(usd,payout.block,{from:canisterId,to:alice,amount:usd.unit,key:paymentKey,pull:false,created:payout.created});
    const afterPayment=await blocks();
    assert.deepEqual(afterPayment.slice(1),original.slice(1));
    assert.equal(afterPayment[0].length,original[0].length+1);
    await assets(alice,48_799_000n,102_102_000n,P);
    await a.paymentPending();

    const b=await tab();
    await b.paymentPending();
    await a.lookup();await b.lookup();
    await b.review();await a.review();await a.confirm();
    assert.deepEqual(missed,[cancel]);
    assert.deepEqual(delivered,[]);
    assert.match(await a.text('status'),/cancellation unconfirmed/i);
    await b.field('review').waitFor({state:'hidden'});
    await b.field('confirm').evaluate(button=>button.click());
    const [missedMarker]=await a.marker();
    expect(missedMarker,cancel);
    assert.ok(await a.field('stageCancelReleased').isDisabled());
    await b.checkCancellation();
    assert.deepEqual(await b.marker(),[missedMarker]);
    expect(await b.terms('stageReceipt'),{Status:'Partially filled','Still held':'101.101 ckUSDC'});
    const live=(await book()).orders.find(o=>o.id===orderId);
    expect(live,{key,status:1,held:101_101_000n,filled:P});
    assert.deepEqual(ingress.map(r=>r[1]),['prepare_withdraw','execute_transfer']);

    // Fresh consent permits cancelling the remainder. A competing maker
    // fill commits first, so only 50.5505 of the reviewed 101.101 returns.
    await b.review();
    assert.equal(await as(bo,'order',1,93n,1,P/2n,101n*P,0,0n),0);
    const later=(await book()).orders.find(o=>o.id===orderId);
    expect(later,{key,status:1,held:50_550_500n,filled:150_000_000n,fee:125_250n});
    await b.confirm();
    assert.equal(delivered.length,1);
    assert.deepEqual(delivered[0].item,cancel);
    assert.equal(delivered[0].data.code,0);
    assert.match(await b.text('status'),/cancellation unconfirmed/i);
    const [finalMarker]=await b.marker();
    expect(finalMarker,cancel);
    assert.notEqual(finalMarker.generation,missedMarker.generation);
    await b.paymentPending();
    await a.page.reload();await a.select('Bo');
    assert.ok(await a.field('otherCancellations').isHidden());
    assert.ok(await a.field('recovery').isHidden());
    await a.select('Alice');
    wrongId=true;
    await a.checkCancellation();
    assert.match(await a.text('status'),/mismatched staged order/i);
    assert.deepEqual(await a.marker(),[finalMarker]);
    await a.checkCancellation();
    assert.equal(await a.marker(),null);
    expect(await a.terms('stageReceipt'),{Status:'Cancelled','Order ID':'#3','Request key':String(key),
      Filled:'1.5 ckBTC',Remaining:'0.5 ckBTC','Still held':'0 ckUSDC','Returned on close':'50.5505 ckUSDC',
      'Released reserve':'51.57675 ckUSDC',Spent:'150.62525 ckUSDC',Received:'1.5 ckBTC','Total fee':'0.12525 ckUSDC'});
    for(const id of ['stageCancel','stageCancelReleased','otherCancellations'])assert.ok(await a.field(id).isHidden());
    await a.click('check');await a.ready();
    assert.match(await a.text('status'),/Withdrawal confirmed.*1 ckUSDC/);
    assert.ok(await a.field('recovery').isHidden());
    assert.deepEqual(await as(alice,'transfer_status',paymentKey),payout);
    assert.deepEqual(calls.filter(i=>i.type==='cancelReleased'),[cancel,cancel]);
    assert.deepEqual(ingress,[[alice.toText(),'prepare_withdraw',0,usd.unit,paymentKey,BigInt(withdrawal.item.expires)],
      [alice.toText(),'execute_transfer',paymentKey],[alice.toText(),'cancel_released',orderId]]);
    assert.equal(mismatches,1);
    assert.deepEqual(await as(alice,'stage_status',key),released);
    const state=await book();
    assert.deepEqual(state.orders.find(o=>o.id===decoy.id),decoy);
    assert.deepEqual({...state.orders.find(o=>o.id===orderId)},{...later,status:3,held:0n});
    assert.deepEqual(state.fills.map(f=>[f.key,f.maker,f.price,f.amount,f.fee]),
      [[key,false,100n*P,P,100_000n],[key,true,101n*P,P/2n,25_250n]]);
    await assets(alice,99_374_750n,decoy.held,150_000_000n);
    await assets(bo,150_399_500n,0n,50_000_000n);
    const audit=await admin('reserves',0);
    expect(audit,{valid:true,exact:true,actual:251_001_000n,liabilities:251_001_000n,fees:225_750n});
    assert.equal(await usd.balance(alice),outside+usd.unit);
    assert.deepEqual(await blocks(),afterPayment);
    assert.deepEqual(errors,[]);
    const result={journey:'T-03',key:String(key),orderId:String(orderId),decoyKey:String(decoy.key),tabs:2,
      staleReviews:2,cancellationsAttempted:missed.length+delivered.length,cancellationsDelivered:delivered.length,
      mismatchedReceipts:mismatches,payoutAttempts:payout.attempts,heldAtReview:String(live.held),
      returnedOnClose:String(later.held),decoyHeld:String(decoy.held),cash:'99374750',base:'150000000',
      fees:String(audit.fees),unchangedLedgers:afterPayment.length};
    console.log(JSON.stringify(result));
    return result;
  }finally{await browser.close();}
}
