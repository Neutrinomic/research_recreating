// D-06. Lose two real capacity refusals before the local gateway can
// cache them. One close wins and one loses to a separately delivered bid.
// The browser never has authority to submit either bid again.
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {connect,route} from '../exchange/test/desk.mjs';
import {alice,bo,checkReceipt} from '../exchange/test/ledgers.mjs';

export const args=()=>[null];
const origin='http://127.0.0.1:4174';
const BTC=1,price=1_000_000_000n,hold=10_010_000n;
const funding=2_000_000_000n,net=99_999_000n,fee=1_000n;

export async function seed(ctx){
  const {baseline,canisterId}=ctx;
  const as=(who,...args)=>ctx.callAs(who,baseline,...args);
  const a=(...args)=>as(alice,...args),b=(...args)=>as(bo,...args);
  const principal=alice.toText(),exchange=canisterId.toText();
  const ingress=[],calls=[],lost=[],errors=[];
  let independent;
  const desk=await connect({...ctx,async callAs(who,image,method,...args){
    // Exercise both serial orders after an empty read. For the second,
    // a different authenticated submission enters the freed slot first.
    if(method==='close_unused_order'&&lost.includes('close_unused_order')){
      const initial=ingress.filter(e=>e.method==='order')[1];
      assert.deepEqual(args,initial.args);
      assert.equal(independent,undefined);
      assert.equal(await a('order',...initial.args),0);
      independent=(await a('order_status',[initial.args[1]]))[0].some.order;
    }
    const result=await ctx.callAs(who,image,method,...args);
    if(['order','close_unused_order','cancel','cancel_released','cancel_orders',
      'replace_order','prepare_withdraw','execute_transfer','cancel_transfer'].includes(method))
      ingress.push({who:who.toText(),method,args,result});
    if(method==='order'||method==='close_unused_order'&&!lost.includes(method)){
      lost.push(method);
      throw Error('D-06 simulated lost reply for '+method);
    }
    return result;
  }});
  const [usd,btc]=desk.peers;
  assert.equal(usd.fee,fee);
  const histories=()=>Promise.all(desk.peers.map(p=>p.blocks()));
  for(const from of [alice,bo]){
    const key=901n,block=await usd.push(from,funding,key);
    await checkReceipt(usd,block,{from,to:canisterId,amount:funding,key,pull:false});
    assert.equal(await as(from,'claim_push',0,funding,key,block),0);
  }
  const blocks=await histories();
  assert.equal(blocks.length,5);
  const bid=key=>({key,asset:BTC,side:0,amount:btc.unit,price,post_only:true,deadline_ns:0n});
  for(let i=1;i<=128;i+=32)
    assert.deepEqual([...await b('maker_batch',Array.from({length:32},(_,j)=>bid(BigInt(i+j))))],Array(32).fill(0));
  const audit=async(boCount,aliceHeld=0n,paid=0n)=>{
    const total=2n*funding-paid;
    const reserve=await ctx.call(baseline,'reserve_status',0);
    assert.deepEqual([reserve.valid,reserve.exact,reserve.actual,reserve.liabilities,reserve.locked,
      reserve.unresolved,reserve.fees,reserve.frozen],[true,true,total,total,0n,0,0n,false]);
    assert.equal(await usd.reserve(),total);
    for(const [who,free,held] of [[a,funding-aliceHeld-paid,aliceHeld],[b,funding-boCount*hold,boCount*hold]]){
      const {assets}=await who('wallet');
      assert.deepEqual(assets.map(r=>[r.free,r.held,r.locked]),
        [[free,held,0n],...desk.peers.slice(1).map(()=>[0n,0n,0n])]);
    }
    const book=await a('book',BTC);
    assert.deepEqual(book.bids.map(r=>[r.price,r.amount]),[[price,(boCount+aliceHeld/hold)*btc.unit]]);
    assert.deepEqual([book.asks,book.fills],[[],[]]);
    return reserve.revision;
  };
  const full=await audit(128n);
  const chromium=createRequire(import.meta.url)(process.env.PLAYWRIGHT_PATH||'playwright-core').chromium;
  const slot='icrc-desk.'+desk.session+'.Alice';
  let browser,page,substitute=false,altered=0;
  const field=id=>page.locator('#'+id),click=id=>field(id).click(),text=id=>field(id).innerText();
  const ready=()=>page.waitForFunction(()=>!document.querySelector('#refresh').disabled&&!document.querySelector('#desk').hidden);
  const action=async id=>{await click(id);await ready();};
  const select=async name=>{await field('user').selectOption(name);await ready();};
  const marker=()=>page.evaluate(k=>JSON.parse(localStorage.getItem(k)),slot);
  const terms=()=>page.locator('#terms dt').evaluateAll(nodes=>
    Object.fromEntries(nodes.map(el=>[el.textContent,el.nextElementSibling.textContent])));
  const posted=type=>calls.filter(c=>c.item.type===type);
  const sent=method=>ingress.filter(c=>c.method===method);
  async function open(storageState){
    browser=await chromium.launch({executablePath:process.env.CHROMIUM_PATH,
      args:['--disable-dev-shm-usage','--disable-background-networking']});
    page=await browser.newPage({storageState,viewport:{width:320,height:640}});
    page.setDefaultTimeout(15_000);
    page.on('pageerror',e=>errors.push(e.message));
    await page.addInitScript(start=>{
      const original=crypto.getRandomValues.bind(crypto);
      let next=BigInt(start);
      crypto.getRandomValues=b=>b instanceof BigUint64Array&&b.length===1?b.fill(next++):original(b);
    },storageState?'9007199254741993':'9007199254740993');
    await page.route('**/*',async r=>{
      const req=r.request(),url=new URL(req.url());
      if(url.origin!==origin)return r.abort();
      const item=req.postDataJSON();
      const reply=await route(desk,origin,{method:req.method(),headers:req.headers(),url:req.url(),body:req.postData()});
      const dropped=item?.type==='order'||item?.type==='closeUnusedOrder'&&posted('closeUnusedOrder').length===0;
      if(reply.status!==(dropped?503:200)&&url.pathname!=='/favicon.ico')errors.push([url.pathname,reply.status]);
      if(item){
        const data=JSON.parse(reply.body);
        calls.push({item,data});
        if(substitute&&item.type==='orderRecovery'&&data.receipt?.state===1){
          // A genuine seal with a substituted price must not release
          // this tab's original authorization for a different order.
          const wrong=structuredClone(data);
          wrong.receipt.price=String(price+1n);
          reply.body=JSON.stringify(wrong);
          substitute=false;
          ++altered;
        }
      }
      await r.fulfill(reply);
    });
    await page.goto(origin+'/#markets/ckBTC-ckUSDC');
    await page.waitForFunction(()=>!document.querySelector('#public').hidden&&!document.querySelector('#user').value);
  }
  async function confirm(){
    await page.waitForFunction(()=>document.activeElement?.id==='back');
    await page.keyboard.press('Tab');
    await page.waitForFunction(()=>document.activeElement?.id==='confirm');
    await page.keyboard.press('Enter');
    await field('review').waitFor({state:'hidden'});
    await ready();
  }
  async function pending(saved){
    assert.deepEqual(await marker(),saved);
    assert.ok(await field('recovery').isVisible());
    assert.ok((await text('pending')).includes(saved.key));
    for(const id of ['reviewOrder','reviewSwap','reviewTransfer','reviewBulk'])
      assert.ok(await field(id).isDisabled(),id);
  }
  async function released(){
    assert.equal(await marker(),null);
    assert.ok(await field('recovery').isHidden());
    assert.ok(await field('reviewTransfer').isEnabled());
    assert.ok(await field('reviewOrder').isEnabled());
  }
  const argsFor=order=>[BTC,BigInt(order.key),0,btc.unit,price,0,0n];
  const request=(order,write)=>({type:write?'closeUnusedOrder':'orderRecovery',user:'Alice',
    principal,exchange,order,...(write?{confirm:true}:{})});
  async function loseBid(index){
    await click('buy');
    await field('quantity').fill('1');
    await field('price').fill('10');
    await click('reviewOrder');
    const key=(await terms())['Request key'];
    assert.ok(BigInt(key)>BigInt(Number.MAX_SAFE_INTEGER));
    const order={type:'order',user:'Alice',key,token:BTC,amount:String(btc.unit),
      price:String(price),side:0,kind:0,deadline:'0'};
    await confirm();
    assert.deepEqual(sent('order')[index],{who:principal,method:'order',args:argsFor(order),result:7});
    assert.deepEqual(posted('order')[index].item,order);
    await pending(order);
    assert.ok(await field('reviewCloseOrder').isHidden());
    await action('check');
    await pending(order);
    assert.ok(await field('reviewCloseOrder').isVisible());
    assert.deepEqual(await a('order_status',[BigInt(key)]),[null]);
    return order;
  }
  async function review(order){
    const count=ingress.length;
    await click('reviewCloseOrder');
    await field('review').waitFor({state:'visible'});
    assert.equal(await text('heading'),'Close unused order key?');
    assert.equal(await text('confirm'),'Close unused key');
    assert.match(await text('explain'),/Never close a key used as a wallet payment memo/);
    const rows=await terms();
    assert.deepEqual([rows['Account · Alice'],rows.Exchange,rows['Request key']],[principal,exchange,order.key]);
    for(const [label,value] of Object.entries({Market:'ckBTC / ckUSDC','Original order':'Buy · Limit',
      Quantity:'1 ckBTC','Limit price':'10 ckUSDC',Expiry:'Until cancelled',
      'Original reservation':'10.01 ckUSDC','Ledger fee':'None'}))
      assert.equal(rows[label],value,label);
    const latest=posted('orderRecovery').at(-1);
    assert.deepEqual(latest.item,request(order,false));
    assert.deepEqual([latest.data.receipt.code,latest.data.receipt.state],[0,0]);
    assert.equal(ingress.length,count);
    assert.deepEqual(await marker(),order);
  }
  try{
    await open();
    await select('Alice');
    const first=await loseBid(0);
    await review(first);
    await click('back');
    await field('review').waitFor({state:'hidden'});
    await pending(first);
    assert.equal(sent('close_unused_order').length,0);
    assert.equal(await audit(128n),full);
    // Let a second review expire in this tab. The gateway and canister
    // clocks stay untouched. Old consent cannot authorize the closure.
    await action('check');
    await review(first);
    await page.evaluate(()=>{
      const stale=performance.now()+90_001;
      Object.defineProperty(performance,'now',{configurable:true,value:()=>stale});
    });
    await confirm();
    await page.evaluate(()=>{delete performance.now;});
    assert.match(await text('status'),/Review expired/i);
    await pending(first);
    assert.equal(posted('closeUnusedOrder').length,0);
    assert.equal(await audit(128n),full);
    // Capacity returns before a new lookup and explicit confirmation.
    assert.equal(await b('cancel',1n),0);
    await action('check');
    await review(first);
    await confirm();
    const [closed]=sent('close_unused_order');
    assert.deepEqual(posted('closeUnusedOrder')[0].item,request(first,true));
    assert.deepEqual([closed.who,closed.args,closed.result.code,closed.result.state,closed.result.order],
      [principal,argsFor(first),0,1,null]);
    assert.match(await text('status'),/Closure unconfirmed/i);
    const saved=await marker();
    assert.ok(saved.generation);
    assert.deepEqual(saved,{type:'closeUnusedOrder',user:'Alice',key:first.key,principal,exchange,
      order:first,generation:saved.generation});
    await pending(saved);
    assert.equal(await audit(127n),full+2n);
    assert.equal(await a('order',...argsFor(first)),10);
    assert.deepEqual(await a('order_status',[BigInt(first.key)]),[null]);
    assert.equal((await a('order_recovery',...argsFor(first))).state,1);
    assert.equal((await b('order_recovery',...argsFor(first))).state,0);
    const changed=argsFor(first);changed[4]+=1n;
    assert.equal((await a('order_recovery',...changed)).code,10);
    const storageState=await page.context().storageState();
    await browser.close();
    await open(storageState);
    await select('Bo');
    assert.ok(await field('recovery').isHidden());
    assert.ok(!(await page.locator('body').innerText()).includes(first.key));
    await select('Alice');await pending(saved);
    substitute=true;
    await action('check');await pending(saved);
    assert.equal(altered,1);
    assert.match(await text('status'),/Mismatched recovery receipt/i);
    await action('check');
    assert.match(await text('status'),/Unused order key closed/i);
    await released();
    assert.equal(sent('close_unused_order').length,1);
    assert.equal(await audit(127n),full+2n);
    assert.deepEqual(await histories(),blocks);

    // Check an actual payout after recovering from the lost seal reply.
    await field('token').selectOption('0');await ready();await click('withdraw');
    await field('amount').fill('99.999');
    await click('reviewTransfer');
    const withdrawal=await terms();
    assert.deepEqual([withdrawal.Receive,withdrawal['Total debit'],withdrawal['Transfer fee']],
      ['99.999 ckUSDC','100 ckUSDC','0.001 ckUSDC']);
    await confirm();
    assert.match(await text('status'),/Withdrawal confirmed/);
    await released();
    const [payment]=posted('withdraw');
    assert.equal(payment.item.amount,String(net));
    const payout=await a('transfer_status',BigInt(payment.item.key));
    assert.deepEqual([payout.kind,payout.status,payout.asset,payout.amount,payout.fee,payout.attempts],
      [2,4,0,net,fee,1]);
    await checkReceipt(usd,payout.block,{from:canisterId,to:alice,key:payout.key,
      amount:net,created:payout.created,pull:false});
    assert.equal(await usd.balance(alice),usd.initial-funding-fee+net);
    await audit(127n,0n,net+fee);

    // Refill the book. This time a matching ticket commits after
    // confirmation but immediately before the close reaches the venue.
    assert.deepEqual([...await b('maker_batch',[bid(129n)])],[0]);
    const before=await audit(128n,0n,net+fee);
    const second=await loseBid(1);
    assert.notEqual(first.key,second.key);
    await review(second);
    assert.equal(await b('cancel',2n),0);
    await confirm();
    assert.match(await text('status'),/Order already accepted/i);
    await released();
    assert.deepEqual(posted('closeUnusedOrder')[1].item,request(second,true));
    const winner=sent('close_unused_order')[1];
    assert.deepEqual([winner.who,winner.args,winner.result.code,winner.result.state,winner.result.order.some],
      [principal,argsFor(second),0,2,independent]);
    assert.deepEqual([independent.key,independent.status,independent.held,independent.filled],
      [BigInt(second.key),1,hold,0n]);
    assert.deepEqual((await a('order_status',[independent.key]))[0].some.order,independent);
    assert.ok(await page.locator('#rows button[data-order="'+second.key+'"]').isEnabled());
    assert.equal(await audit(127n,hold,net+fee),before+2n);
    const after=await histories();
    assert.deepEqual(after.slice(1),blocks.slice(1));
    assert.deepEqual(after[0].slice(0,-1),blocks[0]);
    assert.equal(after[0].length,blocks[0].length+1);
    assert.deepEqual(ingress.map(e=>e.method),['order','close_unused_order','prepare_withdraw',
      'execute_transfer','order','close_unused_order']);
    assert.deepEqual(lost,['order','close_unused_order','order']);
    assert.deepEqual(errors,[]);
    const summary={journey:'D-06',live:128,browserRestarts:1,
      orderSubmissions:posted('order').length,lostOrderReplies:lost.filter(m=>m==='order').length,
      closeSubmissions:posted('closeUnusedOrder').length,lostCloseReplies:lost.filter(m=>m==='close_unused_order').length,
      sealed:closed.result.state,existing:sent('close_unused_order').filter(e=>e.result.state===2).length,
      withdrawals:posted('withdraw').length,net:String(payout.amount),winnerHeld:String(independent.held),
      unchangedLedgers:after.length-1};
    console.log(JSON.stringify(summary));
    return summary;
  }finally{await browser?.close();}
}
