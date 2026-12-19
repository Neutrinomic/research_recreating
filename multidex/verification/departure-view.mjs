// J-13 on the installed continuous book. No staged oracle fetch or associated
// cancellation refusal exists here. Lose one owner cancellation before dispatch.
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {connect,route} from '../exchange/test/desk.mjs';
import {alice,bo,checkReceipt} from '../exchange/test/ledgers.mjs';

export const args=()=>[null];
const SECOND=1_000_000_000n,lot=10_000_000n,price=10_000_000_000n,hold=10_010_000n;
const utc=ns=>new Date(Number(ns/1_000_000n)).toISOString().replace('T',' ').replace('Z',' UTC');
const decimal=n=>String(Number(n)/1_000_000);
const cells=row=>row.locator('[role="cell"]').evaluateAll(fields=>Object.fromEntries(fields.map(field=>{
  const copy=field.cloneNode(true),caption=copy.querySelector('.mobileCaption');
  caption.remove();
  return [caption.textContent,copy.textContent.trim()];
})));

// The desk deadline is in nanoseconds. PocketIC serializes setTime through
// a JS millisecond number. Stop below the boundary then use 1 ns replica
// ticks, including one for an update. Calibrate from the actual actor clock.
async function until(pic,book,target,update){
  let ms=Number(target)/1_000_000;
  const encoded=()=>BigInt(String(ms*1_000_000));
  while(encoded()>=target)ms-=0.00025;
  await pic.setTime(ms);
  await pic.tick();
  const ticks=Number(target-(await book(alice)).now_ns)-Number(update);
  assert.ok(ticks>=0&&ticks<=1024);
  if(ticks)await pic.tick(ticks);
}

export async function seed(ctx){
  const {pic,baseline,canisterId}=ctx;
  const desk=await connect(ctx),[usd,btc]=desk.peers;
  const as=(who,...args)=>ctx.callAs(who,baseline,...args);
  const admin=(...args)=>ctx.call(baseline,...args);
  const book=who=>as(who,'book',btc.asset);
  const ticket=async(who,key)=>(await book(who)).orders.find(o=>o.key===key);
  const blocks=()=>Promise.all(desk.peers.map(p=>p.blocks()));
  for(const [who,p,amount] of [[alice,usd,100n*usd.unit],[bo,btc,2n*btc.unit]]){
    const key=91n,block=await p.push(who,amount,key);
    await checkReceipt(p,block,{from:who,to:canisterId,amount,key,pull:false});
    assert.equal(await as(who,'claim_push',p.asset,amount,key,block),0);
  }
  const initial=await blocks();
  const free=(n,reserved)=>100_000_000n-BigInt(n)*10_005_000n-reserved;
  async function balances(n,reserved){
    const fills=BigInt(n);
    const wallet=async who=>(await as(who,'wallet')).assets.map(a=>[a.free,a.held,a.locked]);
    const empty=Array(3).fill([0n,0n,0n]);
    assert.deepEqual(await wallet(alice),[[free(n,reserved),reserved,0n],[fills*lot,0n,0n],...empty]);
    assert.deepEqual(await wallet(bo),[[fills*9_990_000n,0n,0n],[2n*btc.unit-fills*lot,0n,0n],...empty]);
  }
  async function pause(){
    let result=await admin('set_dispatch_paused',true);
    for(let i=0;i<10&&result.pending_timer_callbacks;i++){
      await pic.tick(2);
      result=await admin('set_dispatch_paused',true);
    }
    assert.deepEqual([result.paused,result.pending_call_callbacks,result.pending_timer_callbacks],[true,0n,0]);
  }
  async function resume(){
    assert.equal((await admin('set_dispatch_paused',false)).paused,false);
    await pic.tick(8);
  }
  async function cross(key,at,expected){
    if(at)await until(pic,book,at,true);
    assert.equal(await as(bo,'order',1,key,1,lot,price,1,0n),0);
    const row=await ticket(bo,key);
    if(at)assert.equal(row.created_ns,at);
    assert.deepEqual([row.status,row.filled,row.remaining,row.held,row.fee],
      expected?[2,lot,0n,0n,10_000n]:[3,0n,lot,0n,0n]);
    return row;
  }

  const chromium=createRequire(import.meta.url)(process.env.PLAYWRIGHT_PATH||'playwright-core').chromium;
  const browser=await chromium.launch({executablePath:process.env.CHROMIUM_PATH,
    args:['--disable-dev-shm-usage','--disable-background-networking']});
  const page=await browser.newPage({viewport:{width:1280,height:940}});
  page.setDefaultTimeout(12_000);
  const origin='http://127.0.0.1:4174',calls=[],errors=[],early=[],late=[];
  const field=id=>page.locator('#'+id),click=id=>field(id).click(),text=id=>field(id).innerText();
  const ready=()=>page.waitForFunction(()=>!document.querySelector('#refresh').disabled&&!document.querySelector('#desk').hidden);
  const action=async id=>{await click(id);await ready();};
  const signin=async()=>{
    await field('user').selectOption('Alice');await ready();
    await page.waitForFunction(()=>document.querySelector('#profileName').textContent.length>0);
    assert.equal(await field('market').inputValue(),'1');
  };
  const requests=type=>calls.filter(i=>i.type===type);
  const orderRow=key=>page.locator('#rows .datarow').filter({hasText:'Key '+key});
  const cashRow=page.locator('#positions .datarow').filter({hasText:'ckUSDC'});
  const coinRow=page.locator('#positions .datarow').filter({hasText:'ckBTC'});
  let dropped;
  page.on('pageerror',error=>errors.push(error.message));
  await page.route('**/*',async interception=>{
    const req=interception.request(),url=new URL(req.url());
    if(url.origin!==origin)return interception.abort();
    const item=req.postDataJSON();
    if(item)calls.push(item);
    if(item?.type==='cancel'&&!dropped){dropped=item;return interception.abort();}
    const reply=await route(desk,origin,{method:req.method(),headers:req.headers(),url:req.url(),body:req.postData()});
    if(reply.status!==200&&url.pathname!=='/favicon.ico')errors.push(url.pathname+' '+reply.status);
    await interception.fulfill(reply);
  });
  async function submit(n){
    await click('buy');await field('quantity').fill('0.2');await field('price').fill('100');
    await field('duration').selectOption('5');
    await click('reviewOrder');
    const terms=await page.locator('#terms dt').evaluateAll(nodes=>
      Object.fromEntries(nodes.map(el=>[el.textContent,el.nextElementSibling.textContent])));
    assert.deepEqual([terms.Execution,terms['Funds required'],terms['Account · Alice'],terms.Exchange],
      ['Limit','20.02 ckUSDC',alice.toText(),canisterId.toText()]);
    const key=BigInt(terms['Request key']);
    await action('confirm');
    const sent=requests('order').at(-1),cutoff=BigInt(sent.deadline);
    assert.deepEqual(sent,{type:'order',user:'Alice',key:String(key),token:1,amount:String(2n*lot),side:0,
      kind:0,price:String(price),deadline:String(cutoff)});
    assert.equal(terms.Expiry,utc(cutoff));
    const row=await ticket(alice,key);
    assert.deepEqual([row.status,row.held,row.deadline_ns],[1,2n*hold,cutoff]);
    assert.ok(cutoff>row.created_ns&&cutoff-row.created_ns<=5n*SECOND+2_000_000n);
    await balances(n-1,2n*hold);
    if(n===1){
      await orderRow(key).getByRole('button',{name:'Cancel',exact:true}).click();
      await action('confirm');
      assert.deepEqual(dropped,{type:'cancel',user:'Alice',key:String(key)});
      assert.match(await text('status'),/Cancellation unconfirmed/);
      assert.deepEqual(await ticket(alice,key),row);
    }
    await click('account');
    assert.match(await text('accountNotice'),/Signing out leaves open orders/);
    await click('signOut');
    await page.waitForFunction(()=>!document.querySelector('#public').hidden&&!document.querySelector('#user').value);
    assert.ok(await field('desk').isHidden());
    const body=await page.locator('body').textContent();
    assert.ok(!body.includes(String(key))&&!body.includes(alice.toText()));
    await page.waitForLoadState('networkidle');
    assert.deepEqual(await ticket(alice,key),row);
    return {key,cutoff};
  }
  async function verifyRow(key,cutoff,n,reserved){
    const row=await cells(orderRow(key));
    assert.ok(row.Order.includes('Until '+utc(cutoff)));
    assert.deepEqual([row.Filled,row.Remaining,row.Reserved,row.Result],
      ['0.1','0.1',decimal(reserved)+' ckUSDC','Expired']);
    const cash=await cells(cashRow);
    assert.deepEqual([cash.Spendable,cash['Order holds'],cash.Withdrawals],
      [decimal(free(n,reserved)),decimal(reserved),'0']);
    assert.equal((await cells(coinRow)).Spendable,String(n/10));
    if(reserved)assert.ok(await orderRow(key).getByRole('button',{name:'Release',exact:true}).isEnabled());
    else assert.equal(await orderRow(key).locator('button').count(),0);
    const order=await ticket(alice,key);
    assert.deepEqual([order.status,order.deadline_ns,order.filled,order.remaining,order.held,order.fee],
      [4,cutoff,lot,lot,reserved,5_000n]);
    const market=await book(alice);
    assert.deepEqual(market.bids,[]);
    const fill=market.fills.find(f=>f.key===key);
    assert.deepEqual([fill.at_ns,fill.amount,fill.gross,fill.fee,fill.maker],
      [cutoff-SECOND,lot,10_000_000n,5_000n,true]);
    assert.equal(market.fills.length,n);
    const printed=await cells(page.locator('#fills .datarow').filter({hasText:'#'+fill.id+' Maker'}));
    assert.deepEqual([printed.Price,printed.Quantity,printed['Gross ckUSDC'],printed['Fee ckUSDC']],
      ['100','0.1','10','0.005']);
    assert.equal((await book(bo)).fills.length,n);
    await balances(n,reserved);
  }
  try{
    await page.goto(origin+'/#markets/ckBTC-ckUSDC');
    await signin();
    for(const n of [1,2]){
      const {key,cutoff}=await submit(n);
      const competing=BigInt(100+2*n);
      const fill=await cross(competing,cutoff-SECOND,true);
      early.push(String(fill.created_ns-cutoff));
      await balances(n,hold);
      await pause();
      if(n===1){
        // A live ingress arrives at equality while timer delivery is paused.
        const missed=await cross(competing+1n,cutoff,false);
        assert.equal(missed.created_ns,cutoff);
        late.push('at');
        await resume();
        await signin();
        assert.ok((await text('pending')).includes(String(key)));
        await action('check');
        assert.match(await text('status'),/Expired.*0\.1 ckBTC filled.*0\.005 ckUSDC/);
        assert.ok(await field('recovery').isHidden());
      }else{
        // Queries already exclude the order at expiry. No write has yet
        // performed the independent collateral release.
        await until(pic,book,cutoff,false);
        const expired=await book(alice);
        assert.equal(expired.now_ns,cutoff);
        assert.deepEqual(expired.bids,[]);
        await signin();
        await verifyRow(key,cutoff,n,hold);
        await action('refresh');
        await verifyRow(key,cutoff,n,hold);
        await resume();
        await action('refresh');
        await verifyRow(key,cutoff,n,0n);
        const missed=await cross(competing+1n,null,false);
        assert.ok(missed.created_ns>cutoff);
        late.push('after');
      }
      await action('refresh');
      await verifyRow(key,cutoff,n,0n);
    }
    assert.equal(requests('order').length,2);
    assert.deepEqual(requests('cancel'),[dropped]);
    const buyer=(await as(alice,'wallet')).assets;
    await field('user').selectOption('Bo');await ready();
    const dealer=(await as(bo,'wallet')).assets;
    for(const [row,expected] of [[cashRow,'19.98'],[coinRow,'1.8']]){
      const position=await cells(row);
      assert.deepEqual([position.Spendable,position['Order holds'],position.Withdrawals],[expected,'0','0']);
    }
    assert.equal(await page.locator('#fills .datarow:not(.head)').count(),2);
    assert.equal(await page.locator('#orders').getByRole('button',{name:'Release',exact:true}).count(),0);
    assert.deepEqual(errors,[]);
    assert.deepEqual(await blocks(),initial);
    const audit=await admin('reserves',0);
    assert.deepEqual([audit.valid,audit.exact,audit.actual,audit.liabilities,audit.fees],
      [true,true,100_000_000n,100_000_000n,30_000n]);
    const result={journey:'J-13',deadlineSeconds:5,logouts:2,droppedBeforeDispatch:1,legacyFetch:false,
      legacyCancelRefusal:false,earlyOffsetsNs:early,crossings:late,lateFills:0,
      retainedFills:2,delayedHold:String(hold),releasedHold:String(buyer[0].held),buyerFree:String(buyer[0].free),
      dealerFree:String(dealer[0].free),buyerBase:String(buyer[1].free),dealerBase:String(dealer[1].free),fees:String(audit.fees),
      unchangedLedgers:initial.length};
    console.log(JSON.stringify(result));
    return result;
  }finally{await browser.close();}
}
