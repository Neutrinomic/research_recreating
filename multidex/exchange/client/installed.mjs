import {verifyTabs} from './tabs-check.mjs';
import {verifyGuide} from './guide-check.mjs';
import {verifyGuest,verifySession} from './session-check.mjs';
import {verifySwapChange} from './swap-change.mjs';
import {verifyFee} from './fee-check.mjs';
import {verifyMaker} from './maker-check.mjs';
import {verifyA11y} from './accessibility.mjs';
import {verifyRetry} from './retry-check.mjs';
import {verifyAllowance} from './allowance-check.mjs';
// Each request uses the actual desk handler over an in-memory browser route.
// The ledger and exchange canisters all run on the same fresh PocketIC instance.
import {verifyLostBlock} from './lost-block.mjs';
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {readFile} from 'node:fs/promises';
import {account, alice, bo, cy, checkReceipt} from '../test/ledgers.mjs';

export async function exercise(ctx,desk,route) {
  const {chromium}=createRequire(new URL('../test/package.json',import.meta.url))(process.env.PLAYWRIGHT_PATH||'playwright-core');
  const browser=await chromium.launch({executablePath:process.env.CHROMIUM_PATH,
    args:['--disable-dev-shm-usage','--disable-background-networking']});
  const context=await browser.newContext({viewport:{width:1280,height:940}});
  const page=await context.newPage();
  const errorLog=[],calls=[],origin='http://127.0.0.1:4174';
  let lose='', stopped;
  page.setDefaultTimeout(12000);
  page.on('pageerror',e=>errorLog.push(e.message));
  await page.route('**/*',async r=>{
    const req=r.request(),url=new URL(req.url());
    if(url.origin!==origin)return r.abort();
    const item=req.postDataJSON();
    if(item)calls.push(item);
    const response=await route(desk, origin,{method:req.method(),headers:req.headers(),url:url.href,body:req.postData()});
    if(stopped&&['push','withdraw'].includes(item?.type)){
      await ctx.pic.startCanister(stopped);stopped=null;
    }
    if(response.status!==200&&url.pathname!=='/favicon.ico')errorLog.push(url.pathname+' '+response.status+' '+response.body);
    if(lose&&item?.type===lose){lose='';return r.abort();}
    await r.fulfill(response);
  });
  const interruptNext=async args=>{
    desk.testHooks.beforeDispatch=async ({type})=>{
      assert.equal(type,'withdraw');
      delete desk.testHooks.beforeDispatch;
      stopped=args;
      await ctx.pic.stopCanister(stopped);
    };
  };
  const click=id=>page.locator('#'+id).click();
  const fill=(id,text)=>page.locator('#'+id).fill(text);
  const read=id=>page.locator('#'+id).innerText();
  const ready=()=>page.waitForFunction(()=>!document.getElementById('refresh').disabled&&!document.getElementById('desk').hidden);
  const select=async(id,value)=>{await page.locator('#'+id).selectOption(value);await ready();};
  const confirm=async()=>{await click('confirm');await ready();};
  const wallet=who=>ctx.callAs(who,ctx.baseline,'wallet');
  const book=who=>ctx.callAs(who,ctx.baseline,'book',1);
  const download=async()=>{
    const [file]=await Promise.all([page.waitForEvent('download'),click('export')]);
    await ready();
    const data=JSON.parse(await readFile(await file.path(),'utf8'));
    await file.delete();
    assert.equal(data.markets.length,4);
    assert.equal(data.assets.length,5);
    assert.equal(data.exchange,ctx.canisterId.toText());
    assert.match(data.scope,/retired withdrawals/);
    assert.deepEqual(data.retired,[]);
    assert.ok(!JSON.stringify(data).includes(desk.session));
    return data;
  };
  const widths=[320,375,720,1024,1366];
  const sized=async()=> {
    for(const width of widths) {
      await page.setViewportSize({width,height:920});
      assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),'layout overflow at '+width);
    }
  };
  try {
    const guest=await verifyGuest({page,origin,desk,click,fill,read,calls});
    await verifyGuide({page,click,fill,read,calls});
    await select('user','Alice');
    assert.match(await read('cash'),/50000 ckUSDC/);
    await sized();
    const [usd,btc,eth]=desk.peers;
    // Opening and abandoning review cannot dispatch a transfer or grant an allowance.
    await fill('amount','250');await click('reviewTransfer');
    assert.match(await read('terms'),/250\.002 ckUSDC/);
    await click('back');
    assert.equal(calls.filter(i=>i.type==='deposit').length,0);
    // A customer who left the review open needs to review again before
    // either fees or allowance can move. Only the browser clock is advanced.
    await click('reviewTransfer');
    await page.evaluate(()=>{
      const sample=performance.now.bind(performance);
      Object.defineProperty(performance,'now',{configurable:true,value:()=>sample()+90_000});
    });
    try {await confirm();}
    finally {await page.evaluate(()=>{delete performance.now;});}
    assert.match(await read('status'),/Review expired/);
    assert.equal(calls.filter(i=>i.type==='deposit').length,0);
    assert.equal(await usd.balance(alice),usd.initial);
    // Drop the reply after ledger and exchange effects, reload, then recover by key.
    lose='deposit';await click('reviewTransfer');await confirm();
    assert.equal(await usd.balance(alice),usd.initial-250_002_000n);
    await page.reload();await select('user','Alice');await click('check');await ready();
    assert.match(await read('status'),/Deposit confirmed/);
    const paid=calls.filter(i=>i.type==='deposit');
    assert.equal(paid.length,1);
    assert.equal((await desk.run(paid[0])).tx.status,4);
    await assert.rejects(desk.run({...paid[0],amount:'250000001'}));
    assert.equal(await usd.balance(alice),usd.initial-250_002_000n);
    const [deposit]=await ctx.callAs(alice,ctx.baseline,'my_transfers');
    assert.equal(deposit.status,4);
    await checkReceipt(usd,deposit.block,{from:alice,to:ctx.canisterId,amount:250_000_000n,
      key:deposit.key,pull:true,created:deposit.created});
    // A caller change invalidates all private views and the previous receipt.
    await select('user','Bo');
    assert.doesNotMatch(await read('receipts'),/Confirmed/);
    await select('token','1');await fill('amount','1');await click('reviewTransfer');await confirm();
    assert.match(await read('status'),/Deposit confirmed/);
    assert.equal(await btc.balance(bo),btc.initial-btc.unit-btc.fee*2n);
    // Changing an order or the book must not query an external token balance.
    let externalReads=0;
    const balance=btc.balance;
    btc.balance=who=>{externalReads++;return balance(who);};
    await click('sell');await fill('price','100');await fill('quantity','1');
    await click('reviewOrder');await confirm();
    assert.match(await read('status'),/Resting/);
    assert.equal((await wallet(bo)).assets[1].held,btc.unit);
    assert.equal(externalReads,0);
    await select('user','Alice');await click('buy');await fill('price','101');await fill('quantity','2');
    await verifyA11y({page,click,fill,select,read,confirm,ready});
    await fill('price','110');await click('reviewOrder');
    assert.match(await read('terms'),/Price warning.*|5% through/);
    assert.match(await read('terms'),/Immediate fills pay the taker fee/);
    await click('back');await click('sell');
    assert.equal(await page.locator('#price').inputValue(),'');
    assert.equal(await page.locator('#quantity').inputValue(),'');
    await click('buy');await fill('price','101');await fill('quantity','2');
    await click('reviewOrder');assert.match(await read('terms'),/202\.202 ckUSDC/);await confirm();
    assert.match(await read('status'),/1 ckBTC filled/);
    const after=await wallet(alice);
    assert.deepEqual([after.assets[0].free,after.assets[0].held,after.assets[1].free],[48_799_000n,101_101_000n,btc.unit]);
    assert.equal((await wallet(bo)).assets[0].free,99_950_000n);
    assert.equal(externalReads,1); // The only read is Alice's first ckBTC wallet view.
    btc.balance=balance;
    // The local exchange remains reachable when the wallet ledger is down.
    // Previously a failed read prevented even order cancellation.
    const unavailable={sender:ctx.sender,canisterId:btc.canisterId};
    await ctx.pic.stopCanister(unavailable);
    try {
      await click('refresh');await ready();
      assert.match(await read('cash'),/Unavailable/);
      assert.doesNotMatch(await read('cash'),/3 ckBTC/);
      assert.ok(await page.locator('#reviewTransfer').isDisabled());
      assert.ok(await page.locator('#ledgerIssue').isVisible());
      await page.locator('#rows button').click();await confirm();
      assert.equal((await book(alice)).orders[0].status,3);
      assert.equal((await wallet(alice)).assets[0].free,149_900_000n);
    } finally {await ctx.pic.startCanister(unavailable);}
    await click('refresh');await ready();
    assert.match(await read('cash'),/3 ckBTC/);
    assert.ok(await page.locator('#ledgerIssue').isHidden());
    await click('withdraw');await click('maximum');
    assert.equal(await page.locator('#amount').inputValue(),'0.9999999');
    await click('reviewTransfer');
    assert.match(await read('terms'),/Remaining exchange balance\s*0 ckBTC/);
    await confirm();
    assert.match(await read('status'),/Withdrawal confirmed/);
    assert.equal(await btc.balance(alice),btc.initial+btc.unit-btc.fee);
    assert.equal((await wallet(alice)).assets[1].free,0n);
    const [withdrawal]=await ctx.callAs(alice,ctx.baseline,'my_transfers');
    await checkReceipt(btc,withdrawal.block,{from:ctx.canisterId,to:alice,amount:btc.unit-btc.fee,
      key:withdrawal.key,pull:false,created:withdrawal.created});
    await select('token','2');await click('deposit');await fill('amount','0.123456789012345678');
    await click('reviewTransfer');assert.match(await read('terms'),/0\.123460789012345678 ckETH/);await confirm();
    assert.equal(await eth.balance(alice),eth.initial-123460789012345678n);
    const sol=desk.peers[4];
    await select('token','4');await select('method','push');await fill('amount','0.125');
    await click('reviewTransfer');assert.match(await read('terms'),/0\.125005 ckSOL/);
    // Stop the actual ledger after payment but before the exchange can
    // verify it. Drop the browser reply and recover after intent expiry.
    const actorFor=sol.as;
    sol.as=who=>({icrc1_transfer:async args=>{
      const response=await actorFor(who).icrc1_transfer(args);
      stopped={sender:ctx.sender,canisterId:sol.canisterId};
      await ctx.pic.stopCanister(stopped);
      return response;
    }});
    try {
      lose='push';await confirm();
    } finally {
      sol.as=actorFor;
      if(stopped) await ctx.pic.startCanister(stopped);
    }
    assert.equal((await wallet(alice)).assets[4].free,0n);
    assert.equal(await sol.reserve(),125000000n);
    await ctx.pic.advanceTime(601_000);await ctx.pic.tick();
    await click('check');await ready();
    assert.match(await read('status'),/original ledger block/);
    assert.equal(await page.locator('#abort').isVisible(),false);
    await click('reconcile');
    assert.equal(await page.locator('#block').getAttribute('readonly'),'');
    await confirm();
    assert.match(await read('status'),/Deposit confirmed/);
    assert.equal((await wallet(alice)).assets[4].free,125000000n);
    assert.equal(calls.filter(i=>i.type==='push').length,1);
    assert.equal(await sol.balance(alice),sol.initial-125005000n);
    const [direct]=await ctx.callAs(alice,ctx.baseline,'my_transfers');
    assert.equal(direct.kind,3);
    const replay=await desk.run(calls.find(i=>i.type==='push'));
    assert.equal(replay.tx.status,4);
    assert.equal(await sol.reserve(),125000000n);
    await checkReceipt(sol,direct.block,{from:alice,to:ctx.canisterId,amount:125000000n,
      key:direct.key,pull:false,created:direct.created});
    assert.equal(calls.filter(i=>i.type==='tape').length,0);
    await page.locator('#activity summary').click();
    await page.locator('#trades .datarow:not(.head)').waitFor();
    assert.match(await read('marketSummary'),/100 ckUSDC.*100 ckUSDC/);
    await sized();
    if(process.env.DESK_SCREENSHOT)await page.screenshot({path:process.env.DESK_SCREENSHOT,fullPage:true});
    await page.locator('#activity summary').click();
    const active=await download();
    assert.equal(active.principal,alice.toText());
    assert.equal(active.assets[2].free,'123456789012345678');
    assert.equal(active.markets[0].orders.length,1);
    assert.equal(active.markets[0].orders[0].side,0);
    assert.equal(active.markets[0].fills[0].fee,'100000');
    assert.equal(active.transfers.length,4);
    assert.ok(!JSON.stringify(active).includes(bo.toText()));
    for(const m of ['2','3','4','1'])await select('market',m);
    // Swap two exact quantities without authorizing the quote wallet.
    const swap=async()=>{
      await select('target','4');
      await fill('sellAmount','0.1');await fill('floor','100');
      await fill('buyAmount','0.05');await fill('ceiling','100');
      await page.waitForFunction(()=>document.querySelector('#targetDepth').textContent.includes('ckSOL ask'));
      assert.match(await read('swapEstimate'),/Surplus .4\.985 ckUSDC/);
      assert.match(await read('targetDepth'),calls.some(c=>c.type==='swap')?/Best observed ckSOL ask/:/No ckSOL asks/);
      await click('reviewSwap');
      assert.match(await read('terms'),/Estimated surplus 4\.985 ckUSDC/);
      assert.match(await read('terms'),/0\.015 ckUSDC/);
      await confirm();
    };
    await select('market','2');
    await page.locator('#swapDetail summary').click();
    const before=(await wallet(alice)).assets;
    await swap();
    assert.match(await read('status'),/Neither leg filled/);
    assert.deepEqual((await wallet(alice)).assets,before);
    await select('user','Bo');
    await select('method','pull');await fill('amount','0.1');await click('reviewTransfer');await confirm();
    assert.match(await read('status'),/Deposit confirmed/);
    await click('buy');await fill('quantity','0.1');await fill('price','100');
    await click('reviewOrder');await confirm();
    await select('market','4');await click('sell');await fill('quantity','0.1');await fill('price','100');
    await click('reviewOrder');await confirm();
    await select('user','Alice');await select('market','2');
    lose='swap';await swap();
    await click('check');await ready();
    assert.match(await read('status'),/Swap filled/);
    const sent=calls.filter(i=>i.type==='swap');
    assert.equal(sent.length,2);
    const swapped=(await wallet(alice)).assets;
    assert.equal(swapped[0].free,before[0].free+4_985_000n);
    assert.equal(swapped[2].free,before[2].free-100_000_000_000_000_000n);
    assert.equal(swapped[4].free,before[4].free+50_000_000n);
    await desk.run(sent[1]);
    assert.deepEqual((await wallet(alice)).assets,swapped);
    await sized();
    await select('user','Cy');assert.doesNotMatch(await read('rows'),/Cancelled/);
    const empty=await download();
    assert.equal(empty.principal,cy.toText());
    assert.deepEqual(empty.transfers,[]);
    assert.ok(empty.markets.every(m=>!m.orders.length&&!m.fills.length));
    assert.ok(empty.assets.every(a=>a.free==='0'&&a.held==='0'&&a.locked==='0'));

    // Interrupt a real payout. The ledger never receives the transfer,
    // but that fact must be established by the exchange, never by the UI.
    await select('user','Alice');await select('token','0');await click('withdraw');
    const external=await usd.balance(alice),reserve=await usd.reserve();
    const cash=async()=> (await wallet(alice)).assets[0];
    const initial=await cash();
    await fill('amount','1');await click('reviewTransfer');
    await interruptNext({sender:ctx.sender,canisterId:usd.canisterId});
    try {await confirm();}
    finally {if(stopped)await ctx.pic.startCanister(stopped);}
    const request=calls.findLast(i=>i.type==='withdraw');
    const status=()=>ctx.callAs(alice,ctx.baseline,'transfer_status',BigInt(request.key));
    const held=await cash();
    assert.ok([2,3].includes((await status()).status));
    assert.equal(held.locked-initial.locked,1_001_000n);
    assert.equal(initial.free-held.free,1_001_000n);
    assert.match(await read('scanInfo'),/available after/);
    assert.ok(await page.locator('#recover').isHidden());
    assert.ok(await page.locator('#reconcile').isVisible());
    assert.ok(await page.locator('#abort').isHidden());
    await select('user','Bo');
    await fill('requestKey',request.key);await click('findReceipt');await ready();
    assert.match(await read('status'),/No matching receipt/);
    assert.ok(await page.locator('#recovery').isHidden());
    await select('user','Alice');
    // Ensure an actual prefix longer than two full pages. Only Bo and
    // Cy participate in the unrelated transfers.
    const other=usd.as(bo);
    const extra=async()=>{
      const row=await other.icrc1_transfer({from_subaccount:[],to:account(cy),amount:1n,
        fee:[usd.fee],memo:[],created_at_time:[]});
      assert.ok('Ok' in row);
    };
    for(let i=(await usd.blocks()).length;i<18;i++)await extra();
    await ctx.pic.advanceTime(86_400_000);await ctx.pic.tick();
    await click('refresh');await ready();
    assert.ok(await page.locator('#recover').isHidden());
    assert.deepEqual(await cash(),held);
    await ctx.pic.advanceTime(301_000);await ctx.pic.tick();
    await click('refresh');await ready();
    const scanPage=async()=>{
      await click('recover');assert.match(await read('explain'),/No transfer or approval/);
      await confirm();
    };
    lose='recover';await scanPage();
    await page.reload();await select('user','Alice');await click('check');await ready();
    const info=await read('scanInfo');
    assert.match(info,/\d+ of 18 ledger blocks checked/);
    assert.deepEqual(await cash(),held);
    await extra();
    const partial=await download();
    const pending=partial.transfers.find(t=>t.key===request.key);
    assert.equal(pending.recovery.tip,'18');
    assert.equal(pending.recovery.retry,false);
    assert.equal(pending.recovery.posting,0);
    assert.equal(BigInt(pending.recovery.cutoff),BigInt(pending.created)+86_700_000_000_000n);
    assert.ok(BigInt(pending.recovery.next)<18n);
    for(let step=0;step<4 && (await status()).status!==7;step++){
      assert.deepEqual(await cash(),held);
      await scanPage();
    }
    assert.equal((await status()).status,7);
    assert.match(await read('status'),/Payout proven absent.*1\.001 ckUSDC/);
    assert.ok(await page.locator('#recovery').isHidden());
    assert.deepEqual(await cash(),initial);
    assert.equal(await usd.balance(alice),external);
    assert.equal(await usd.reserve(),reserve);
    assert.equal(calls.filter(i=>i.type==='withdraw'&&i.key===request.key).length,1);
    await fill('requestKey',request.key);await click('findReceipt');await ready();
    assert.match(await read('status'),/Payout proven absent/);
    assert.deepEqual(await cash(),initial);
    assert.equal((await route(desk,origin,{method:'POST',url:'/api',headers:{origin,'x-desk-session':'stale'}})).status,409);
    await verifyLostBlock({ctx,desk,page,click,fill,select,read,confirm,ready});
    await verifyRetry({ctx,desk,page,click,fill,select,read,confirm,ready,calls,
      stop:interruptNext});
    await verifyAllowance({ctx,desk,page,click,fill,select,read,confirm,ready});
    await verifyFee({ctx,desk,page,click,fill,select,read,confirm,ready,calls});
    await verifyMaker({ctx,desk,page,click,fill,select,read,confirm,ready,calls,sized,loseNext:type=>{lose=type;}});
    await verifySwapChange({ctx,desk,page,click,fill,select,read,confirm,ready,calls,loseNext:type=>{lose=type;}});
    await verifyTabs({ctx,desk,page,click,fill,select,read,confirm,ready,calls,route,origin});
    const session=await verifySession({ctx,desk,page,route,origin,click,fill,select,read,ready,calls,loseNext:type=>{lose=type;}});
    assert.deepEqual(errorLog,[]);
    const details={journey:'Local ICRC desk',widths,requests:calls.length,confirmedDeposits:6,offlineCancellation:true,exactMaximum:true,feeDriftPreflight:true,swapEstimate:true,reviewedRetry:true,allowanceRevoked:true,keyboardReview:true,manualBlockRecovery:true,atomicSwap:true,directBlock:String(direct.block),
      withdrawalBlock:String(withdrawal.block),onePartialFill:true,recoveredByKey:true,delayedDirectCredit:true,privateExports:3,
      recoveryPages:calls.filter(i=>i.type==='recover').length,absentPayoutUnlocked:true,
      guest,session,concurrentApproval:true,keyboardTrade:true,guideTopics:20,signedOut:true,lateSnapshotIgnored:true,interruptedConsent:true,lostThinSwap:true,rollingCancellation:true,boundedBulkCancel:true,reviewedReplacement:true};
    console.log(JSON.stringify(details));return details;
  } catch(e) {
    console.error('Browser result',await read('status'),await read('terms'),errorLog,calls.slice(-4));
    throw e;
  } finally {await browser.close();}
}
