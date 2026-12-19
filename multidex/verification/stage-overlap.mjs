// J-08. Two independent staged approvals before a single qualifying dispatch.
// Delay only the browser replies, never the underlying installed exchange.
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {connect,route} from '../exchange/test/desk.mjs';
import {alice,bo,identity,checkReceipt} from '../exchange/test/ledgers.mjs';

export const args=()=>[null];
const price=1_025_000_000n;
export async function seed(ctx){
  const {baseline,canisterId}=ctx;
  const as=(who,...args)=>ctx.callAs(who,baseline,...args);
  const admin=(...args)=>ctx.call(baseline,...args);
  const ingress=[],requests=[],errors=[];
  const desk=await connect({...ctx,callAs(who,image,method,...args){
    if(['stage_fok','order','cancel_stage','settle_stages'].includes(method))
      ingress.push([method,who.toText(),...args]);
    return ctx.callAs(who,image,method,...args);
  }});
  const [usd,,,,sol]=desk.peers;
  const publishers=Array.from({length:9},(_,i)=>identity(40+i));
  assert.equal(await admin('configure_prices',1n,publishers.map(p=>p.toUint8Array())),0);
  for(const [from,p,amount] of [[alice,usd,100n*usd.unit],[bo,sol,2n*sol.unit]]){
    const key=901n,block=await p.push(from,amount,key);
    await checkReceipt(p,block,{from,to:canisterId,amount,key,pull:false});
    assert.equal(await as(from,'claim_push',p.asset,amount,key,block),0);
  }
  const ledgers=()=>Promise.all(desk.peers.map(p=>p.blocks()));
  const before=await ledgers();
  const ask=async(key,n,limit)=>assert.equal(await as(bo,'order',4,key,1,n,limit,0,0n),0);
  const account=async()=>{
    const {revision,markets,wallet}=await as(alice,'account_snapshot');
    const {orders,fills}=markets.find(m=>m.asset===4);
    const {free,held,locked}=wallet.wallet.assets[0];
    const page=await as(alice,'stage_page',0n,32);
    assert.deepEqual([page.code,page.revision,page.next],[0,revision,0n]);
    return {revision,orders,fills,free,held,locked,base:wallet.wallet.assets[4].free,stages:page.rows.reverse()};
  };
  await ask(1n,sol.unit,1_020_000_000n);
  const chromium=createRequire(import.meta.url)(process.env.PLAYWRIGHT_PATH||'playwright-core').chromium;
  const browser=await chromium.launch({executablePath:process.env.CHROMIUM_PATH,
    args:['--disable-dev-shm-usage','--disable-background-networking']});
  const page=await browser.newPage({viewport:{width:1280,height:940}});
  const origin='http://127.0.0.1:4174';
  page.setDefaultTimeout(12_000);
  const field=id=>page.locator('#'+id),press=key=>page.keyboard.press(key);
  const ready=()=>page.waitForFunction(()=>!document.querySelector('#desk').hidden&&!document.querySelector('#refresh').disabled);
  const focus=id=>page.waitForFunction(id=>document.activeElement.id===id,id);
  const levels=()=>page.locator('#asks .levelPrice').allTextContents();
  const pending=()=>page.evaluate(session=>JSON.parse(localStorage.getItem('icrc-desk.'+session+'.Alice')),desk.session);
  const list=async()=>{
    await field('stageRefresh').click();
    await page.waitForFunction(()=>!document.querySelector('#stageRefresh').disabled);
    await ready();
  };
  let gate;
  function delay(type){
    const reply=Promise.withResolvers(),release=Promise.withResolvers();
    const timeout=setTimeout(()=>reply.reject(Error('No '+type+' reply')),12_000);
    gate={type,reply,release,timeout};
    return {captured:reply.promise,deliver:release.resolve};
  }
  page.on('pageerror',e=>errors.push(e.message));
  await page.route('**/*',async r=>{
    const req=r.request(),url=new URL(req.url());
    if(url.origin!==origin)return r.abort();
    const item=req.postDataJSON();
    if(item?.type==='stage')requests.push(item);
    const held=item&&gate?.type===item.type?gate:null;
    if(held)held.type=null;
    const response=await route(desk,origin,{url:req.url(),method:req.method(),headers:req.headers(),body:req.postData()});
    if(response.status!==200&&url.pathname!=='/favicon.ico')errors.push(url.pathname+' '+response.status);
    if(held){
      clearTimeout(held.timeout);
      held.reply.resolve(JSON.parse(response.body));
      await held.release.promise;
    }
    await r.fulfill(response);
  });
  const review=async amount=>{
    await press('Enter');await focus('back');
    const terms=await page.locator('#terms dt').evaluateAll(nodes=>
      Object.fromEntries(nodes.map(el=>[el.textContent,el.nextElementSibling.textContent])));
    assert.deepEqual([terms.Execution,terms['Base atoms'],terms['Maximum price'],terms['Pricing epoch']],
      ['Buy · Staged FOK',String(amount),'10.25 ckUSDC','1']);
    await press('Tab');await focus('confirm');
    return {type:'stage',user:'Alice',key:terms['Request key'],asset:4,side:0,amount:String(amount),
      price:String(price),epoch:'1',deadline:terms['Deadline in IC nanoseconds']};
  };
  const wire=item=>['stage_fok',alice.toText(),4,BigInt(item.key),0,BigInt(item.amount),price,1n,BigInt(item.deadline)];
  try{
    await page.goto(origin+'/#markets/ckSOL-ckUSDC');
    await field('user').selectOption('Alice');await ready();
    await page.locator('#stageDetail > summary').click();await list();
    const initial=await levels();
    assert.deepEqual(initial,['10.2']);
    await field('stageAmount').fill('0.5');
    await field('stageLimit').fill('10.20');
    await ask(2n,sol.unit/2n,1_000_000_000n);
    const start=await account();
    assert.deepEqual(start.stages,[]);
    const refresh=delay('read');
    await field('refresh').evaluate(b=>b.click());
    const snapshot=await refresh.captured;
    assert.deepEqual(snapshot.book.asks.map(r=>r.price),['1000000000','1020000000']);
    await focus('stageLimit');
    await press('End');await press('Backspace');await page.keyboard.type('5');
    await field('stageLimit').evaluate(i=>i.setSelectionRange(3,5));
    const draft=()=>page.evaluate(()=>{
      const i=document.querySelector('#stageLimit');
      return [document.activeElement.id,i.value,document.querySelector('#stageAmount').value,
        i.selectionStart,i.selectionEnd];
    });
    const editing=await draft();
    assert.deepEqual(editing,['stageLimit','10.25','0.5',3,5]);
    refresh.deliver();await ready();
    const refreshed=await levels();
    assert.deepEqual(refreshed,['10.2','10']);
    assert.deepEqual(await draft(),editing);

    // Implicit Enter opens a review with Back focused. Repeated Enter
    // cannot authorize that review unless the customer selects Confirm.
    await press('Enter');await focus('back');await press('Enter');
    await field('review').waitFor({state:'hidden'});
    assert.deepEqual([requests.length,ingress.length,await pending()],[0,0,null]);
    assert.deepEqual(await account(),start);
    const first=await review(sol.unit/2n);
    const response=delay('stage');
    await press('Enter');await press('Enter');
    const accepted=await response.captured;
    assert.deepEqual([accepted.code,accepted.receipt.key,accepted.receipt.status],[0,first.key,1]);
    assert.deepEqual(requests,[first]);assert.deepEqual(ingress,[wire(first)]);
    assert.deepEqual(await pending(),first);
    assert.ok(await field('reviewStage').isDisabled());
    const one=await account();
    assert.deepEqual([one.stages.length,one.orders.length,one.free,one.held,one.fills],
      [1,0,94_869_875n,5_130_125n,[]]);
    response.deliver();await ready();
    assert.equal(await pending(),null);
    assert.match(await field('status').innerText(),/Staged order held/);
    assert.ok(await field('reviewStage').isEnabled());
    assert.deepEqual(await account(),one);

    // Acknowledgement permits another authorization. Neither instruction
    // has been released yet, even though the book can fill both right now.
    await field('stageAmount').fill('1');await field('stageLimit').fill('10.25');
    const second=await review(sol.unit);
    assert.notEqual(first.key,second.key);
    await press('Enter');await ready();
    assert.deepEqual(requests,[first,second]);
    assert.deepEqual(ingress,[wire(first),wire(second)]);
    assert.equal(await pending(),null);
    const both=await account();
    assert.deepEqual([both.free,both.held,both.locked,both.orders,both.fills],[84_609_625n,15_390_375n,0n,[],[]]);
    assert.deepEqual(both.stages[0],one.stages[0]);
    assert.deepEqual(both.stages.map(r=>[String(r.key),r.status,r.sequence,r.order_id]),
      [[first.key,1,1n,0n],[second.key,1,2n,0n]]);
    await list();
    assert.equal(await page.locator('#stageRows .datarow:not(.head)').filter({hasText:'Held'}).count(),2);
    assert.deepEqual(await levels(),refreshed);

    assert.equal(await admin('begin_prices',4,1n,1n),0);
    for(let i=0;i<5;i++)assert.equal(await as(publishers[i],'report_price',4,1n,1n,i,1_200_000_000n),0);
    assert.equal(await as(bo,'settle_stages'),0);
    await ctx.pic.tick(6);
    await list();
    const final=await account();
    assert.deepEqual(final.stages.map(r=>[String(r.key),r.status,r.order_id,r.round]),
      [[first.key,2,3n,1n],[second.key,2,4n,1n]]);
    for(const r of final.stages)assert.ok(r.created_ns<r.dispatch_ns&&r.applied_ns<=r.final_ns&&r.final_ns<r.deadline_ns);
    assert.deepEqual(final.orders.map(o=>[String(o.key),o.status,o.held]),[[first.key,2,0n],[second.key,2,0n]]);
    assert.deepEqual(final.fills.map(f=>[String(f.key),f.id,f.amount,f.price,f.fee]),[
      [first.key,1n,sol.unit/2n,1_000_000_000n,5_000n],[second.key,2n,sol.unit,1_020_000_000n,10_200n]]);
    assert.deepEqual([final.free,final.held,final.locked,final.base],[84_784_800n,0n,0n,1_500_000_000n]);
    assert.deepEqual(await levels(),[]);
    for(const item of [first,second]){
      const row=page.locator('#stageRows .datarow:not(.head)').filter({hasText:item.key});
      assert.equal(await row.count(),1);
      assert.match(await row.innerText(),/Filled/);
    }
    assert.equal(await as(bo,'settle_stages'),0);
    assert.deepEqual(await account(),final);
    assert.deepEqual([requests.length,ingress.length],[2,2]);
    const audit=await admin('reserves',0);
    assert.deepEqual([audit.valid,audit.exact,audit.fees],[true,true,22_800n]);
    assert.deepEqual(await ledgers(),before);
    assert.deepEqual(errors,[]);
    const result={journey:'J-08',depthLevels:[initial.length,refreshed.length],selection:editing.slice(3),
      unconfirmedSends:0,firstConfirmSends:1,submissions:ingress.length,distinctKeys:new Set(requests.map(r=>r.key)).size,
      heldStages:both.stages.length,held:String(both.held),statuses:final.stages.map(r=>r.status),
      fillIds:final.fills.map(f=>String(f.id)),cash:String(final.free),base:String(final.base),
      fees:String(audit.fees),unchangedLedgers:before.length};
    console.log(JSON.stringify(result));
    return result;
  }finally{clearTimeout(gate?.timeout);gate?.release.resolve();await browser.close();}
}
