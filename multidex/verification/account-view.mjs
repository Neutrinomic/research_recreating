// D-04 and H-01, local spot and transfer scope. Real ledger receipts flow
// through the installed exchange to Chromium. All browser routes are in memory.
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {createRequire} from 'node:module';
import {connect,route} from '../exchange/test/desk.mjs';
import {alice,bo,checkReceipt,nowNs} from '../exchange/test/ledgers.mjs';

export const args=()=>[null];

export async function seed(ctx) {
  const {baseline,pic,canisterId}=ctx;
  const desk=await connect(ctx),[usd,,,,sol]=desk.peers;
  const as=owner=>(...args)=>ctx.callAs(owner,baseline,...args);
  const a=as(alice),b=as(bo);
  const audit=asset=>ctx.call(baseline,'reserve_status',asset);
  const deposit=25n*usd.unit,lot=sol.unit,net=usd.unit-usd.fee;
  const privateKey=9_007_199_254_740_993n,retired=privateKey+10n,locked=retired+1n;
  const step=86_400_000;
  // At UTC 13:00 the browser is already on the next local calendar day.
  const day=(Math.floor(await pic.getTime()/step)+1)*step+13*3_600_000;
  await pic.setTime(day);await pic.tick();
  const localDay=i=>new Date(day+(i+1)*step).toISOString().slice(0,10);
  const solBlock=await sol.push(bo,lot,privateKey);
  assert.equal(await b('claim_push',sol.asset,lot,privateKey,solBlock),0);
  await checkReceipt(sol,solBlock,{from:bo,to:canisterId,key:privateKey,amount:lot,pull:false});
  assert.equal(await b('order',sol.asset,privateKey+1n,1,lot,1_000_000_000n,0,0n),0);

  const chromium=createRequire(import.meta.url)(process.env.PLAYWRIGHT_PATH||'playwright-core').chromium;
  const browser=await chromium.launch({executablePath:process.env.CHROMIUM_PATH,
    args:['--disable-dev-shm-usage','--disable-background-networking']});
  const page=await browser.newPage({viewport:{width:1280,height:940},timezoneId:'Pacific/Kiritimati'});
  page.setDefaultTimeout(12_000);
  await page.clock.install({time:new Date(day)});
  const origin='http://127.0.0.1:4174',calls=[],errors=[],snapshots=[];
  const field=id=>page.locator('#'+id),click=id=>field(id).click(),text=id=>field(id).innerText();
  const timeline=page.locator('#accountTimeline .datarow:not(.head)');
  const ready=()=>page.waitForFunction(()=>!document.querySelector('#refresh').disabled&&!document.querySelector('#desk').hidden);
  const identify=async user=>{await field('user').selectOption(user);await ready();};
  const confirm=async()=>{await click('confirm');await ready();};
  const open=async()=>{
    if(!await field('accountHistory').evaluate(e=>e.open)){
      const heading=page.locator('#accountHistory > summary');
      await heading.focus();await page.keyboard.press('Enter');
    }
    await loaded();
  };
  const close=async()=>{
    await page.locator('#accountHistory > summary').click();
    await page.waitForFunction(()=>!document.querySelector('#accountHistory').open&&
      !document.querySelector('#historyNotice').textContent);
    assert.ok(await field('historyJSON').isDisabled());
  };
  const loaded=async()=>{
    await page.waitForFunction(()=>document.querySelector('#historyNotice')?.textContent.includes('Revision ')&&
      document.querySelectorAll('#accountTimeline .datarow:not(.head)').length>0);
  };
  const rows=async()=>timeline.allInnerTexts();
  const balances=()=>page.locator('#balanceChanges .datarow:not(.head)').evaluateAll(rows=>
    rows.map(row=>Array.from(row.children,cell=>{
      const copy=cell.cloneNode(true);
      copy.querySelector('.mobileCaption')?.remove();
      return copy.textContent.trim();
    })));
  const cash=async()=> (await balances()).find(r=>r[0]==='ckUSDC');
  const download=async id=>{
    const [file]=await Promise.all([page.waitForEvent('download'),click(id)]);
    const contents=await readFile(await file.path(),'utf8');
    await file.delete();
    for(const hidden of [desk.session,bo.toText(),String(privateKey)])assert.ok(!contents.includes(hidden));
    return contents;
  };
  const json=async()=>JSON.parse(await download('historyJSON'));
  const checkWidths=async()=>{
    for(const width of [320,375,720,1280]){
      await page.setViewportSize({width,height:780});
      assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),
        'Account history overflow at '+width);
    }
  };
  const activeKey=async()=>page.locator('#terms dd').last().textContent();
  // These perturb the delivery of reads only, never the state of the exchange.
  let inject,held;
  page.on('pageerror',error=>errors.push(error.message));
  await page.route('**/*',async interception=>{
    const req=interception.request(),url=new URL(req.url());
    if(url.origin!==origin)return interception.abort();
    const item=req.postDataJSON();
    if(item)calls.push(item);
    const response=await route(desk,origin,{method:req.method(),headers:req.headers(),
      url:req.url(),body:req.postData()});
    if(response.status!==200&&url.pathname!=='/favicon.ico')errors.push(url.pathname+' '+response.status);
    if(item?.type==='history'){
      assert.equal(response.status,200);
      const data=JSON.parse(response.body);
      snapshots.push(data);
      const fault=inject;
      inject=undefined;
      if(fault==='drop')return interception.abort();
      if(fault==='foreign'){
        const foreign=await desk.run({type:'history',user:'Bo'});
        assert.equal(foreign.principal,bo.toText());
        response.body=JSON.stringify(foreign,(_,v)=>typeof v==='bigint'?String(v):v);
      }
      if(fault==='hold'){
        held.captured.resolve(data);
        await held.release.promise;
        try {await interception.fulfill(response);}
        finally {held.finished.resolve();}
        return;
      }
    }
    await interception.fulfill(response);
  });
  try {
    await page.goto(origin+'/#markets/ckSOL-ckUSDC');
    await identify('Alice');
    assert.equal(await field('token').inputValue(),'0');
    assert.equal(await field('method').inputValue(),'pull');
    await field('amount').fill('25');await click('reviewTransfer');
    assert.match(await text('terms'),/25\.002 ckUSDC/);
    const paidKey=await activeKey();
    await confirm();
    const funded=await a('transfer_status',BigInt(paidKey));
    assert.deepEqual([funded.status,funded.attempts,funded.amount],[4,1,deposit]);
    await checkReceipt(usd,funded.block,{from:alice,to:canisterId,pull:true,key:funded.key,amount:deposit,created:funded.created});

    await click('buy');await field('quantity').fill('2');await field('price').fill('10');
    await click('reviewOrder');assert.match(await text('terms'),/20\.02 ckUSDC/);
    const orderKey=await activeKey();
    await confirm();
    const book=await a('book',sol.asset);
    assert.deepEqual(book.orders.map(o=>[o.key,o.filled,o.held,o.fee]),[[BigInt(orderKey),lot,10_010_000n,10_000n]]);
    assert.equal(book.fills.length,1);
    const [fill]=book.fills;

    // Two deposits already occupy ordinary rows. Use cancelled requests to
    // fill the remaining 46, then retire a genuine paid withdrawal.
    await pic.advanceTime(step);await pic.tick();
    const expires=await nowNs(pic)+600_000_000_000n;
    const reserve=key=>a('prepare_withdraw',usd.asset,net,key,expires);
    const cancelled=Array.from({length:46},(_,i)=>BigInt(100+i));
    for(const key of cancelled){
      assert.equal(await reserve(key),0);
      assert.equal(await a('cancel_transfer',key),0);
    }
    assert.equal(await reserve(retired),0);
    assert.equal(await a('execute_transfer',retired),0);
    let payout=await a('transfer_status',retired);
    for(let i=0;i<50&&payout.status===2;i++){
      await pic.tick(2);
      payout=await a('transfer_status',retired);
    }
    assert.deepEqual([payout.status,payout.attempts,payout.amount],[4,1,net]);
    await checkReceipt(usd,payout.block,{from:canisterId,to:alice,key:retired,amount:net,created:payout.created});
    assert.equal(await reserve(locked),0);
    assert.deepEqual(await a('my_retired_transfers',0n,64),[payout]);
    assert.deepEqual(await b('my_retired_transfers',0n,64),[]);
    assert.equal(snapshots.length,0,'A closed timeline must not load retired pages');
    const before=await usd.blocks();
    await open();
    const initial=snapshots.at(-1);
    assert.equal(initial.principal,alice.toText());
    assert.match(initial.revision,/^\d+$/);
    assert.equal(initial.transfers.length,48);
    assert.deepEqual(initial.retired.map(row=>row.key),[String(retired)]);
    assert.deepEqual(await cash(),['ckUSDC','2.98','10.01','1','13.99','+13.99']);
    assert.deepEqual((await balances()).find(r=>r[0]==='ckSOL'),['ckSOL','1','0','0','1','+1']);
    await checkWidths();
    const filterStart=calls.length;
    const expected=[...cancelled.map(String),paidKey,orderKey,String(retired),String(locked)].sort();
    const listed=[];
    for(const count of [12,12,12,12,2]){
      if(listed.length)await click('historyNext');
      const visible=await rows();
      assert.equal(visible.length,count);
      for(const row of visible){
        const id=/Key\s+(\d+)/.exec(row);
        assert.ok(id,'Each displayed activity must identify its request');
        listed.push(id[1]);
      }
    }
    assert.ok(await field('historyNext').isDisabled());
    assert.deepEqual(listed.sort(),expected);
    await click('historyPrevious');
    assert.equal(await timeline.count(),12);
    await click('historyReset');
    const all=await json();
    assert.deepEqual(all.map(r=>r.key).sort(),expected);
    assert.ok(all.every((r,i)=>!i||BigInt(r.time_ns)<=BigInt(all[i-1].time_ns)));
    for(const row of all.filter(r=>cancelled.includes(BigInt(r.key)))){
      assert.deepEqual([row.status,row.fee,row.fee_state,row.source],['Cancelled','0','Not charged','Current']);
    }
    const prepared=all.find(r=>r.key===String(locked));
    assert.deepEqual([prepared.status,prepared.fee_state,prepared.block],['Prepared','Quoted','']);
    assert.equal(all.find(r=>r.key===paidKey).block,String(funded.block));
    await field('historyFrom').fill(localDay(0));
    await field('historyTo').fill(localDay(0));
    assert.deepEqual((await json()).map(r=>r.key).sort(),[paidKey,orderKey].sort());
    await field('historyMarket').selectOption('4');
    await field('historyKind').selectOption('fill');
    const executions=await json();
    assert.equal(executions.length,1);
    const [trade]=executions;
    assert.deepEqual([trade.type,trade.key,trade.market,trade.trade_id,trade.time_ns,trade.price,
      trade.amount,trade.amount_asset,trade.gross,trade.fee,trade.fee_asset],
      ['fill',orderKey,'ckSOL-ckUSDC',String(fill.id),String(fill.at_ns),'10','1','ckSOL','10','0.01','ckUSDC']);
    await click('historyReset');
    await field('historyKind').selectOption('withdrawal');
    await field('historyMarket').selectOption('0');
    await field('historySearch').focus();
    await page.keyboard.type(String(retired));
    assert.equal(await field('historySearch').evaluate(e=>document.activeElement===e),true);
    assert.equal(await timeline.count(),1);
    assert.match(await timeline.first().innerText(),/Retired/);
    await checkWidths();
    const filtered=await json();
    assert.equal(filtered.length,1);
    const [entry]=filtered;
    assert.deepEqual([entry.type,entry.key,entry.source,entry.amount,entry.amount_asset,
      entry.fee,entry.fee_asset,entry.fee_state,entry.block],
      ['withdrawal',String(retired),'Retired','0.999','ckUSDC','0.001','ckUSDC','Charged',String(payout.block)]);
    const csv=(await download('historyCSV')).trim().split(/\r?\n/);
    assert.equal(csv.length,2);
    assert.match(csv[0],/trade_id/);
    for(const s of ['Retired',String(retired),'0.999','0.001','ckUSDC'])assert.ok(csv[1].includes(s));
    assert.ok(!csv[1].includes(orderKey));
    await field('historySearch').fill('Missing transfer');
    assert.equal(await timeline.count(),0);
    assert.ok(await field('historyCSV').isDisabled());
    assert.ok(await field('historyJSON').isDisabled());
    await field('historySearch').fill(String(retired));
    assert.equal(await timeline.count(),1);
    assert.deepEqual(calls.slice(filterStart),[],'Filters, paging and scoped downloads must stay local');

    // The full private export remains distinct even while filters are active.
    const full=JSON.parse(await download('export'));await ready();
    assert.equal(full.revision,initial.revision);
    assert.deepEqual(full.retired,initial.retired);
    assert.deepEqual(full.transfers,initial.transfers);
    assert.deepEqual(full.markets,initial.markets);
    assert.equal(full.principal,alice.toText());
    assert.equal(full.exchange,canisterId.toText());
    await click('historyReset');
    for(const fault of ['foreign','drop']){
      inject=fault;
      await click('historyRefresh');
      await page.waitForFunction(()=>/unavailable/i.test(document.querySelector('#historyNotice').textContent));
      assert.equal(await timeline.count(),0);
      assert.equal((await balances()).length,0);
      assert.ok(await field('historyJSON').isDisabled());
      assert.ok(await field('historyCSV').isDisabled());
      assert.ok(!(await text('accountViews')).includes(String(privateKey)));
      await click('historyRefresh');await loaded();
      assert.deepEqual(await cash(),['ckUSDC','2.98','10.01','1','13.99','+13.99']);
    }
    // Move the browser clock only. The first close must not reset the
    // comparison on a quick return or while that reopened panel stays open.
    await close();await page.clock.fastForward(10_000);await open();
    await page.clock.fastForward(22_000);await click('historyRefresh');await loaded();
    assert.match(await text('historyBaseline'),/since sign-in/i);
    assert.deepEqual(await cash(),['ckUSDC','2.98','10.01','1','13.99','+13.99']);
    await close();await page.clock.fastForward(31_000);await open();
    assert.match(await text('historyBaseline'),/since last look/i);
    assert.deepEqual(await cash(),['ckUSDC','2.98','10.01','1','13.99','0']);
    // Hold a real Alice result. Change the ledger-backed venue state, then
    // sign in as Bo and as Alice again. The earlier reply must be inert.
    held={captured:Promise.withResolvers(),release:Promise.withResolvers(),finished:Promise.withResolvers()};
    inject='hold';
    const captured=page.waitForResponse(r=>r.url()===origin+'/api'&&r.request().postDataJSON()?.type==='history'&&
      r.request().postDataJSON()?.user==='Bo');
    await click('historyRefresh');
    const old=await held.captured.promise;
    assert.equal(old.revision,initial.revision);
    assert.equal(await a('cancel_transfer',locked),0);
    await identify('Bo');await open();await captured;
    assert.equal(snapshots.at(-1).principal,bo.toText());
    assert.equal(await timeline.count(),2);
    assert.match(await text('historyBaseline'),/since sign-in/i);
    assert.deepEqual(await cash(),['ckUSDC','9.995','0','0','9.995','0']);
    const other=await text('accountViews');
    assert.ok(other.includes(String(privateKey)));
    for(const id of [paidKey,orderKey,String(retired),String(locked)])assert.ok(!other.includes(id));
    await identify('Alice');await open();
    const newer=snapshots.at(-1);
    assert.equal(newer.principal,alice.toText());
    assert.ok(BigInt(newer.revision)>BigInt(old.revision));
    assert.match(await text('historyBaseline'),/since sign-in/i);
    assert.deepEqual(await cash(),['ckUSDC','3.98','10.01','0','13.99','0']);
    const current=await text('accountViews');
    held.release.resolve();await held.finished.promise;
    await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(()=>resolve()))));
    assert.equal(await text('accountViews'),current);
    const final=await json();
    assert.deepEqual(final.map(r=>r.key).sort(),expected);
    assert.equal(final.find(r=>r.key===String(locked)).status,'Cancelled');
    assert.deepEqual(await usd.blocks(),before);
    assert.equal(await usd.balance(alice),usd.initial-deposit-2n*usd.fee+net);
    assert.equal(await usd.reserve(),deposit-usd.unit);
    assert.equal(await sol.reserve(),lot);
    const accepted=await audit(usd.asset);
    assert.deepEqual([accepted.valid,accepted.exact,accepted.actual,accepted.liabilities,accepted.fees],
      [true,true,24_000_000n,24_000_000n,15_000n]);
    assert.deepEqual(calls.filter(r=>!['read','public','history','tape','depth','status','profile','preferences'].includes(r.type))
      .map(r=>r.type),['deposit','order']);
    assert.deepEqual(errors,[]);
    const result={journey:'D-04',rows:final.length,pages:5,retiredPaid:filtered.length,
      filteredFills:executions.length,localFilterReads:0,rejectedReads:2,ignoredLateReply:true,
      formats:['csv','json'],widths:[320,375,720,1280],held:'10010000',finalFree:'3980000',
      retainedPayout:String(net),totalFees:String(accepted.fees)};
    console.log(JSON.stringify(result));
    return result;
  } finally {held?.release.resolve();await browser.close();}
}
