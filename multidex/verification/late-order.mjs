// R-08. One real browser request is admitted late, after its owner has
// already seen an empty lookup. Keep old read responses outside the bridge
// so later reads and the cancellation can finish in their true IC order.
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {connect,route} from '../exchange/test/desk.mjs';
import {alice,bo,checkReceipt} from '../exchange/test/ledgers.mjs';

export const args=()=>[null];
const json=data=>JSON.stringify(data,(_,v)=>typeof v==='bigint'?String(v):v);
const plain=data=>JSON.parse(json(data));

async function bounded(promise,label) {
  let timer;
  try {
    return await Promise.race([promise,new Promise((_,reject)=>{
      timer=setTimeout(()=>reject(Error('Timed out waiting for '+label)),12_000);
    })]);
  } finally {clearTimeout(timer);}
}

export async function seed(ctx) {
  const desk=await connect(ctx),[usd,,,,sol]=desk.peers;
  const as=(who,...args)=>ctx.callAs(who,ctx.baseline,...args);
  const book=who=>as(who,'book',sol.asset);
  const cash=async who=>{
    const {assets}=await as(who,'wallet');
    assert.deepEqual([assets[4].free,assets[4].held,assets[4].locked],[0n,0n,0n]);
    const {free,held,locked}=assets[0];
    return {free,held,locked};
  };
  const funding=25n*usd.unit,seedKey=701n;
  const block=await usd.push(alice,funding,seedKey);
  assert.equal(await as(alice,'claim_push',usd.asset,funding,seedKey,block),0);
  await checkReceipt(usd,block,{from:alice,to:ctx.canisterId,amount:funding,key:seedKey,pull:false});
  const ledgers=()=>Promise.all(desk.peers.map(peer=>peer.blocks()));
  const initialBlocks=await ledgers(),initial=await cash(alice),outsider=await cash(bo);
  assert.deepEqual(initial,{free:funding,held:0n,locked:0n});
  const chromium=createRequire(import.meta.url)(process.env.PLAYWRIGHT_PATH||'playwright-core').chromium;
  const browser=await chromium.launch({executablePath:process.env.CHROMIUM_PATH,
    args:['--disable-dev-shm-usage','--disable-background-networking']});
  const page=await browser.newPage({viewport:{width:1280,height:940}});
  page.setDefaultTimeout(12_000);
  const origin='http://127.0.0.1:4174',calls=[],errors=[],lookups=[],delayed=[];
  const writes=()=>calls.filter(i=>!['public','read','depth','status','orderRecovery','history','tape','older','profile','preferences'].includes(i.type));
  const field=id=>page.locator('#'+id),click=id=>field(id).click(),text=id=>field(id).innerText();
  const ready=()=>page.waitForFunction(()=>!document.querySelector('#refresh').disabled&&!document.querySelector('#desk').hidden);
  const select=async(id,value)=>{await field(id).selectOption(value);await ready();};
  const action=async id=>{await click(id);await ready();};
  const view=()=>page.evaluate(()=>['user','market','status','rows','positions','cash','recovery'].map(id=>{
    const node=document.getElementById(id);
    return [id,node.hidden,node.value??node.innerText];
  }));
  let queued,nextRead,cancelReply,denyOrigin=false;
  page.on('pageerror',error=>errors.push(error.message));
  await page.route('**/*',async interception=>{
    const req=interception.request(),url=new URL(req.url());
    if(url.origin!==origin)return interception.abort();
    const item=req.postDataJSON();
    if(item)calls.push(item);
    const request={method:req.method(),headers:req.headers(),url:req.url(),body:req.postData()};
    if(item?.type==='order'){
      // Lose the browser connection now. Retain the original bytes and
      // headers for one delayed dispatch, never a reconstructed order.
      if(queued)errors.push('duplicate order submission');
      else queued=request;
      return interception.abort();
    }
    const hold=item?.type==='read'&&item.refresh&&nextRead;
    if(hold)nextRead=undefined;
    const response=await route(desk,origin,request);
    if(response.status!==200&&url.pathname!=='/favicon.ico')errors.push(url.pathname+' '+response.status);
    if(item?.type==='status')lookups.push({item,result:JSON.parse(response.body)});
    if(item?.type==='orderRecovery'&&denyOrigin){
      // Keep the genuine matching book row but withhold confirmation
      // that this key denotes an ordinary placement.
      const owner=JSON.parse(response.body);
      assert.equal(owner.receipt.state,2);
      denyOrigin=false;
      return interception.fulfill({...response,body:JSON.stringify({...owner,
        receipt:{...owner.receipt,code:10,state:0,order:null}})});
    }
    if(item?.type==='cancel'){
      cancelReply=JSON.parse(response.body);
      return interception.abort();
    }
    if(hold){
      hold.request=req;
      hold.captured.resolve(JSON.parse(response.body));
      await hold.release.promise;
      await interception.fulfill(response);
      return;
    }
    return interception.fulfill(response);
  });
  const previous=[];
  async function round(){
    await select('user','Alice');
    await click('buy');await field('quantity').fill('2');await field('price').fill('10');
    await click('reviewOrder');
    assert.match(await text('terms'),/20\.02 ckUSDC/);
    const key=await page.locator('#terms dd').last().textContent();
    const order={type:'order',user:'Alice',key,token:4,amount:String(2n*sol.unit),
      price:'1000000000',side:0,kind:0,deadline:'0'};
    const cancel={type:'cancel',user:'Alice',key};
    const row=page.locator('#rows .datarow').filter({hasText:'Key '+key});
    const pending=async()=>{
      assert.ok(await field('recovery').isVisible());
      assert.ok((await text('pending')).includes(key));
      for(const id of ['reviewOrder','reviewSwap','reviewTransfer'])assert.ok(await field(id).isDisabled());
    };
    await action('confirm');await pending();
    assert.deepEqual(JSON.parse(queued.body),order);
    await action('check');await pending();
    assert.match(await text('status'),/No order receipt/);
    assert.deepEqual(writes(),[order]);
    assert.deepEqual(lookups,[{item:{type:'status',key,user:'Alice',market:4},
      result:{code:0,principal:alice.toText(),exchange:ctx.canisterId.toText(),market:4,order:null,fills:[]}}]);
    assert.equal(await row.count(),0);
    assert.deepEqual((await book(alice)).orders.map(o=>({...o})),previous);
    assert.deepEqual(await cash(alice),initial);

    const accepted=await route(desk,origin,queued);
    assert.equal(accepted.status,200);
    assert.deepEqual(JSON.parse(accepted.body),{code:0});
    denyOrigin=true;
    await action('check');
    assert.equal(denyOrigin,false);
    assert.match(await text('status'),/Order identity unconfirmed/);
    assert.ok(await field('recovery').isVisible());
    assert.deepEqual(writes(),[order]);
    await action('check');
    assert.match(await text('status'),/Resting/);
    assert.ok(await field('recovery').isHidden());
    assert.deepEqual(writes(),[order]);
    const active=await book(alice),resting=await cash(alice);
    assert.deepEqual(active.orders.slice(0,-1).map(o=>({...o})),previous);
    const ticket=active.orders.at(-1);
    assert.equal(ticket.id,BigInt(previous.length+1));
    assert.deepEqual([ticket.key,ticket.status,ticket.amount,ticket.price,ticket.filled,ticket.held,ticket.fee],
      [BigInt(key),1,2n*sol.unit,1_000_000_000n,0n,20_020_000n,0n]);
    assert.deepEqual(resting,{free:4_980_000n,held:20_020_000n,locked:0n});

    // Keep three actual in-flight refreshes. Navigating away and back
    // starts a newer read without waiting on the old HTTP response.
    for(const phase of ['same session','other principal','owner returned']){
      const gate={phase,captured:Promise.withResolvers(),release:Promise.withResolvers()};
      delayed.push(gate);nextRead=gate;
      await click('refresh');
      const snapshot=await bounded(gate.captured.promise,phase+' snapshot');
      assert.equal(snapshot.principal,alice.toText());
      assert.deepEqual(snapshot.book.orders,plain([...previous,ticket]));
      assert.equal(snapshot.wallet.assets[0].held,String(resting.held));
      await select('market','1');await select('market','4');
      assert.match(await row.innerText(),/Resting/);
    }
    await row.getByRole('button',{name:'Cancel',exact:true}).click();
    assert.equal(await text('heading'),'Cancel order #'+ticket.id+'?');
    assert.equal(await page.locator('#terms dd').last().textContent(),key);
    await action('confirm');await pending();
    assert.match(await text('pending'),/Cancellation unconfirmed/i);
    assert.deepEqual(cancelReply,{code:0});
    assert.deepEqual(writes(),[order,cancel]);
    assert.deepEqual(await cash(alice),initial);
    await action('check');
    const result=await text('status');
    assert.ok(result.includes('Order #'+ticket.id));
    assert.match(result,/Cancelled.*0 ckSOL filled.*2 ckSOL cancelled.*0 ckUSDC in fees/);
    const terminal={...ticket,status:3,held:0n};
    const verifyFinal=async()=>{
      const current=await book(alice);
      assert.deepEqual(current.orders.map(o=>({...o})),[...previous,terminal]);
      assert.deepEqual([current.bids,current.asks,current.fills],[[],[],[]]);
      assert.deepEqual(await cash(alice),initial);
      assert.deepEqual(writes(),[order,cancel]);
    };
    const displayed=async()=>{
      assert.equal(await row.count(),1);
      assert.match(await row.innerText(),/Cancelled/);
      assert.equal(await row.locator('button').count(),0);
      assert.ok(await field('recovery').isHidden());
      assert.ok(await field('reviewOrder').isEnabled());
      const quote=page.locator('#positions .datarow').filter({hasText:'ckUSDC'});
      assert.deepEqual(await quote.getByRole('cell').allInnerTexts(),['ckUSDC','25','0','0']);
    };
    await verifyFinal();await displayed();

    // Catch even a short-lived rerender of an old resting row.
    await page.evaluate(key=>{
      window.reopened=[];
      new MutationObserver(changes=>{
        for(const change of changes)for(const node of change.addedNodes){
          const value=node.textContent;
          if(value.includes(key)&&value.includes('Resting'))window.reopened.push(value);
        }
      }).observe(document.querySelector('#rows'),{childList:true,subtree:true});
    },key);
    const deliver=async gate=>{
      const before=await view();
      const response=page.waitForResponse(r=>r.request()===gate.request);
      gate.release.resolve();
      await bounded((await response).finished(),gate.phase+' delivery');
      await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(()=>resolve()))));
      assert.deepEqual(await view(),before,gate.phase+' stale response changed the screen');
      assert.deepEqual(await page.evaluate(()=>window.reopened),[]);
      await verifyFinal();
    };
    await deliver(delayed[0]);await displayed();
    await click('account');await click('signOut');
    await page.waitForFunction(()=>!document.querySelector('#public').hidden&&!document.querySelector('#user').value);
    const privateViewCleared=async()=>{
      const body=await page.locator('body').textContent();
      assert.ok(!body.includes(key)&&!body.includes(alice.toText()));
      assert.ok(await field('recovery').isHidden());
    };
    await privateViewCleared();
    await select('user','Bo');await privateViewCleared();
    await deliver(delayed[1]);await privateViewCleared();
    assert.deepEqual(await cash(bo),outsider);
    assert.deepEqual((await book(bo)).orders,[]);
    await select('user','Alice');await displayed();
    await deliver(delayed[2]);await displayed();
    await action('refresh');await displayed();await verifyFinal();
    assert.deepEqual(await ledgers(),initialBlocks);
    assert.equal(await usd.balance(alice),usd.initial-funding-usd.fee);
    const audit=await ctx.call(ctx.baseline,'reserves',usd.asset);
    assert.deepEqual([audit.valid,audit.exact,audit.actual,audit.liabilities,audit.fees],
      [true,true,funding,funding,0n]);
    assert.deepEqual(errors,[]);
    const summary=plain({journey:'R-08',key,commands:writes(),emptyLookup:lookups[0].result,
      initial,resting,terminal:await cash(alice),receipt:terminal,result,
      staleReads:delayed.map(gate=>gate.phase),unchangedLedgers:initialBlocks.length,
      reopened:await page.evaluate(()=>window.reopened.length)});
    previous.push(terminal);
    return summary;
  }
  try {
    await page.goto(origin+'/#markets/ckSOL-ckUSDC');
    const first=await round();
    await click('account');await click('signOut');
    await page.waitForFunction(()=>!document.querySelector('#public').hidden&&!document.querySelector('#user').value);
    await page.reload();
    await page.waitForFunction(()=>!document.querySelector('#public').hidden&&!document.querySelector('#user').value);
    assert.ok(!(await page.locator('body').textContent()).includes(first.key));
    // The local principal selector stands in for signing in again.
    queued=cancelReply=undefined;
    calls.length=lookups.length=delayed.length=0;
    const second=await round();
    assert.notEqual(first.key,second.key);
    const summary={rounds:[first,second],identity:'local selector'};
    console.log(JSON.stringify(summary));
    return summary;
  } finally {
    for(const gate of delayed)gate.release.resolve();
    await browser.close();
  }
}
