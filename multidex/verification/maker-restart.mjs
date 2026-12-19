// D-06. An unadmitted order has no durable ticket. Lose its actual
// capacity refusal before the gateway receives it. Opening a slot later
// must never turn a browser restart or a status read into a fresh bid.
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {connect,route} from '../exchange/test/desk.mjs';
import {alice,bo,checkReceipt} from '../exchange/test/ledgers.mjs';

export const args=()=>[null];
const BTC=1,price=1_000_000_000n,hold=10_010_000n;
const origin='http://127.0.0.1:4174';

export async function seed(ctx) {
  const {baseline,canisterId,sender}=ctx;
  assert.equal(new Set([alice,bo,sender].map(x=>x.toText())).size,3);
  const as=(who,...args)=>ctx.callAs(who,baseline,...args);
  const sent=[],calls=[],lookups=[],errors=[];
  const desk=await connect({...ctx,async callAs(who,image,method,...args){
    const result=await ctx.callAs(who,image,method,...args);
    if(method==='order'){
      sent.push({principal:who.toText(),args,result});
      if(sent.length===1)throw Error('D-06 deliberately lost the first order reply');
    }
    return result;
  }});
  const [usd,btc]=desk.peers;
  const funding=2_000n*usd.unit;
  for(const from of [alice,bo]){
    const key=901n,block=await usd.push(from,funding,key);
    await checkReceipt(usd,block,{from,to:canisterId,amount:funding,key,pull:false});
    assert.equal(await as(from,'claim_push',0,funding,key,block),0);
  }
  const histories=()=>Promise.all(desk.peers.map(p=>p.blocks()));
  const blocks=await histories();
  async function audit() {
    const r=await ctx.call(baseline,'reserve_status',0);
    assert.deepEqual([r.valid,r.exact,r.actual,r.liabilities,r.fees,r.locked],
      [true,true,2n*funding,2n*funding,0n,0n]);
    return r.revision;
  }
  async function checkBook(orders,through) {
    assert.equal((await as(bo,'maker_state')).through,through);
    for(const who of [alice,bo]){
      const {assets}=await as(who,'wallet');
      const held=who===alice?0n:BigInt(orders)*hold;
      assert.deepEqual(assets.map(a=>[a.free,a.held,a.locked]),
        [[funding-held,held,0n],...desk.peers.slice(1).map(()=>[0n,0n,0n])]);
      const book=await as(who,'book',BTC);
      assert.deepEqual(book.bids.map(b=>[b.price,b.amount]),orders?[[price,BigInt(orders)*btc.unit]]:[]);
      assert.deepEqual([book.asks,book.fills], [[],[]]);
      assert.equal(book.orders.filter(o=>o.status===1).length,who===alice?0:orders);
    }
  }
  const bid=key=>({key,asset:BTC,side:0,amount:btc.unit,price,post_only:true,deadline_ns:0n});
  const keys=Array.from({length:128},(_,i)=>BigInt(i+1));
  for(let i=0;i<keys.length;i+=32)
    assert.deepEqual([...await as(bo,'maker_batch',keys.slice(i,i+32).map(bid))],Array(32).fill(0));
  await checkBook(128,128n);
  const fullRevision=await audit();
  // Recycle each position once. Every replacement starts and ends with
  // 128 active orders. The closed predecessor must stay addressable.
  for(const old of keys){
    assert.deepEqual({...await as(bo,'replace_order',old,old+128n,btc.unit,price,0n)},
      {code:0,cancelled:true,placed:true});
    if(old%32n===0n)await checkBook(128,128n+old);
  }
  for(const offset of [0n,128n]){
    const rows=await as(bo,'order_status',keys.map(k=>k+offset));
    assert.deepEqual(rows.map(({some:{order:o}})=>[o.id,o.key,o.status,o.held]),
      keys.map(k=>[k+offset,k+offset,offset?1:3,offset?hold:0n]));
  }
  const before=await audit();
  // v12 commits both substeps in one revision per approved replacement.
  assert.equal(before,fullRevision+128n);
  const chromium=createRequire(import.meta.url)(process.env.PLAYWRIGHT_PATH||'playwright-core').chromium;
  const launch=()=>chromium.launch({executablePath:process.env.CHROMIUM_PATH,
    args:['--disable-dev-shm-usage','--disable-background-networking']});
  const slot='icrc-desk.'+desk.session+'.Alice';
  let browser,page;
  const field=id=>page.locator('#'+id),click=id=>field(id).click();
  const ready=()=>page.waitForFunction(()=>!document.querySelector('#refresh').disabled&&!document.querySelector('#desk').hidden);
  const select=async name=>{await field('user').selectOption(name);await ready();};
  const action=async id=>{await click(id);await ready();};
  const stored=()=>page.evaluate(k=>JSON.parse(localStorage.getItem(k)),slot);
  async function open(storageState) {
    browser=await launch();
    page=await browser.newPage({storageState,viewport:{width:1280,height:940}});
    page.setDefaultTimeout(12_000);
    page.on('pageerror',error=>errors.push(error.message));
    await page.route('**/*',async r=>{
      const req=r.request(),url=new URL(req.url());
      if(url.origin!==origin)return r.abort();
      const item=req.postDataJSON();
      if(item)calls.push(item);
      const reply=await route(desk,origin,{method:req.method(),headers:req.headers(),url:req.url(),body:req.postData()});
      if(reply.status!==(item?.type==='order'?503:200)&&url.pathname!=='/favicon.ico')
        errors.push([url.pathname,reply.status]);
      if(item?.type==='status')lookups.push({item,result:JSON.parse(reply.body)});
      return r.fulfill(reply);
    });
    await page.goto(origin+'/#markets/ckBTC-ckUSDC');
    await page.waitForFunction(()=>!document.querySelector('#public').hidden&&!document.querySelector('#user').value);
  }
  try{
    await open();
    await select('Alice');
    await click('buy');await field('quantity').fill('1');await field('price').fill('10');
    await click('reviewOrder');
    const key=await page.locator('#terms dd').last().textContent();
    const order={type:'order',user:'Alice',key,token:BTC,amount:String(btc.unit),
      price:String(price),side:0,kind:0,deadline:'0'};
    const expected=[{principal:alice.toText(),args:[BTC,BigInt(key),0,btc.unit,price,0,0n],result:7}];
    async function pending(){
      assert.deepEqual(await stored(),order);
      assert.ok(await field('recovery').isVisible());
      assert.ok((await field('pending').innerText()).includes(key));
      for(const id of ['reviewOrder','reviewSwap','reviewTransfer','reviewBulk'])
        assert.ok(await field(id).isDisabled(),id);
      assert.deepEqual(sent,expected);
      assert.deepEqual(await as(alice,'order_status',[BigInt(key)]),[null]);
    }
    await action('confirm');await pending();
    assert.match(await field('status').innerText(),/No result received/);
    assert.equal(await audit(),before);
    await checkBook(128,256n);
    const storageState=await page.context().storageState();
    await browser.close();
    // The same terms would now fit. No page from the first browser
    // survives and no sessionStorage is restored in the new process.
    assert.equal(await as(bo,'cancel',129n),0);
    await checkBook(127,256n);
    await open(storageState);
    assert.equal(await page.evaluate(k=>sessionStorage.getItem(k),slot),null);
    await select('Bo');
    assert.ok(await field('recovery').isHidden());
    assert.ok(!(await page.locator('body').innerText()).includes(key));
    await select('Alice');await pending();
    for(let i=0;i<2;++i){
      await action('check');await pending();
      assert.match(await field('status').innerText(),/No order receipt yet. Do not send a new order/);
      assert.equal(lookups.length,i+1);
      const {item,result}=lookups[i];
      assert.deepEqual(item,{type:'status',key,user:'Alice',market:BTC});
      assert.deepEqual(result,{code:0,principal:alice.toText(),exchange:canisterId.toText(),market:BTC,
        entry:{user:'Alice',item:order,stage:'unknown'},order:null,fills:[]});
    }
    assert.deepEqual(calls.filter(i=>!['public','read','depth','status','profile','preferences','tape'].includes(i.type)),[order]);
    await checkBook(127,256n);
    assert.equal(await audit(),before+1n);
    // Independently prove the released slot can be reused by its maker.
    assert.deepEqual([...await as(bo,'maker_batch',[bid(257n),bid(258n)])],[0,7]);
    await checkBook(128,257n);
    assert.deepEqual({...await as(bo,'cancel_orders',BTC,256n)},{code:0,count:127});
    await checkBook(1,257n);
    assert.equal(await as(bo,'cancel',257n),0);
    await checkBook(0,257n);
    assert.equal(await audit(),before+4n);
    await pending();
    assert.deepEqual(await histories(),blocks);
    assert.deepEqual(errors,[]);
    const summary={journey:'D-06',live:128,replacements:128,through:257,
      refusal:sent[0].result,browserRestarts:1,orderSubmissions:sent.length,
      statusChecks:lookups.length,capacityReturned:true,pending:true,
      finalHeld:'0',unchangedLedgers:blocks.length};
    console.log(JSON.stringify(summary));
    return summary;
  } finally {await browser?.close();}
}
