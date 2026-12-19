// J-09. Run with the temporary layout in verification/paths.sh and Chromium.
// The browser never reaches a server. Drop the reply only after the installed
// exchange has resolved the cancellation, including when a later fill won.
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {connect,route} from '../exchange/test/desk.mjs';
import {alice,bo,checkReceipt} from '../exchange/test/ledgers.mjs';

export const args=()=>[null];
const price=100_000_000n;
const json=value=>JSON.stringify(value,(_,v)=>typeof v==='bigint'?String(v):v);

export async function seed(ctx) {
  const desk=await connect(ctx);
  const [usd,,,,sol]=desk.peers;
  const as=(who,...args)=>ctx.callAs(who,ctx.baseline,...args);
  const book=who=>as(who,'book',sol.asset);
  const balances=async who=>{
    const {assets}=await as(who,'wallet');
    return [assets[0],assets[sol.asset]].map(a=>[a.free,a.held,a.locked]);
  };
  const funding=[[alice,usd,250n*usd.unit],[bo,sol,2n*sol.unit]];
  for(const [who,ledger,amount] of funding){
    const key=91n,block=await ledger.push(who,amount,key);
    assert.equal(await as(who,'claim_push',ledger.asset,amount,key,block),0);
    await checkReceipt(ledger,block,{from:who,to:ctx.canisterId,amount,key,pull:false});
  }
  const history=async()=>Promise.all([usd.blocks(),sol.blocks()]);
  const initial=await history();
  const chromium=createRequire(import.meta.url)(process.env.PLAYWRIGHT_PATH||'playwright-core').chromium;
  const browser=await chromium.launch({executablePath:process.env.CHROMIUM_PATH,
    args:['--disable-dev-shm-usage','--disable-background-networking']});
  const page=await browser.newPage({viewport:{width:1280,height:940}});
  page.setDefaultTimeout(12000);
  const origin='http://127.0.0.1:4174',calls=[],errors=[],replies=[],observations=[],gaps=[];
  const sends=()=>calls.filter(i=>!['read','public','status','depth','tape','profile','preferences'].includes(i.type));
  const field=id=>page.locator('#'+id);
  const text=id=>field(id).innerText();
  const click=id=>field(id).click();
  const ready=()=>page.waitForFunction(()=>!document.querySelector('#refresh').disabled&&!document.querySelector('#desk').hidden);
  const select=async(id,value)=>{await field(id).selectOption(value);await ready();};
  const confirm=async()=>{await click('confirm');await ready();};
  const byKey=key=>page.locator('#rows .datarow').filter({hasText:'Key '+key});
  const ask=async(key,amount)=>assert.equal(await as(bo,'order',sol.asset,key,1,amount,100n*price,0,0n),0);
  page.on('pageerror',e=>errors.push(e.message));
  await page.route('**/*',async interception=>{
    const req=interception.request(),url=new URL(req.url());
    if(url.origin!==origin)return interception.abort();
    const item=req.postDataJSON();
    if(item)calls.push(item);
    const response=await route(desk,origin,{method:req.method(),headers:req.headers(),url:req.url(),body:req.postData()});
    if(response.status!==200&&url.pathname!=='/favicon.ico')errors.push(url.pathname+' '+response.status);
    if(item?.type==='cancel'){
      replies.push({key:item.key,code:JSON.parse(response.body).code});
      return interception.abort();
    }
    await interception.fulfill(response);
  });

  async function run(race){
    const path=race?'fill wins':'cancel wins';
    const lot=race?sol.unit/2n:sol.unit;
    const held=race?50_550_500n:101_101_000n;
    const start=sends().length;
    await ask(race?102n:101n,lot);
    await click('refresh');await ready();
    await click('buy');await field('quantity').fill(race?'1':'2');await field('price').fill('101');
    await click('reviewOrder');
    assert.ok((await text('terms')).includes(race?'101.101 ckUSDC':'202.202 ckUSDC'));
    const key=await page.locator('#terms dd').last().textContent();
    await confirm();
    const order={type:'order',user:'Alice',key,token:4,amount:String(2n*lot),price:String(101n*price),side:0,kind:0,deadline:'0'};
    const cancel={type:'cancel',user:'Alice',key};
    assert.deepEqual(sends().slice(start),[order]);
    const target=async()=> (await book(alice)).orders.find(o=>o.key===BigInt(key));
    const partial=await target();
    assert.deepEqual([partial.status,partial.amount,partial.filled,partial.remaining,partial.held,
      partial.gross,partial.fee],[1,2n*lot,lot,lot,held,race?50_000_000n:100_000_000n,race?50_000n:100_000n]);
    assert.deepEqual(await balances(alice),[[race?49_299_500n:48_799_000n,held,0n],[race?3n*lot:lot,0n,0n]]);

    // A newer, non-crossing IOC leaves a closed row at the top. Neither
    // cancellation nor recovery may choose an order by position or status.
    const extraKey=race?202n:201n;
    assert.equal(await as(alice,'order',4,extraKey,0,sol.unit,price,1,0n),0);
    const decoy=(await book(alice)).orders.at(-1);
    assert.deepEqual([decoy.key,decoy.status,decoy.filled,decoy.held],[extraKey,3,0n,0n]);
    await click('refresh');await ready();
    const row=byKey(key);
    assert.equal(await row.count(),1);
    assert.match(await row.innerText(),/Resting/);
    const cancelButton=row.getByRole('button',{name:'Cancel',exact:true});
    await cancelButton.click();
    assert.equal(await text('heading'),'Cancel order #'+partial.id+'?');
    assert.match(await text('explain'),/Fills that settle first are final/);
    const terms=await page.locator('#terms dd').allTextContents();
    for(const value of [key,race?'0.5 ckSOL':'1 ckSOL',race?'50.5505 ckUSDC':'101.101 ckUSDC',alice.toText()])
      assert.ok(terms.includes(value),'Missing cancellation term '+value);
    await click('back');
    assert.deepEqual(await target(),partial);
    assert.deepEqual(sends().slice(start),[order]);
    await cancelButton.click();
    if(race)await ask(103n,lot);
    await field('confirm').evaluate(button=>{button.click();button.click();});
    await ready();
    assert.deepEqual(sends().slice(start),[order,cancel]);
    assert.deepEqual(replies.at(-1),{key,code:race?13:0});
    assert.ok(await row.isVisible());
    assert.ok(await field('check').isVisible());
    assert.equal(await text('check'),'Check status');
    for(const id of ['reviewOrder','reviewSwap','reviewTransfer'])assert.ok(await field(id).isDisabled());
    const pending=await text('pending'),notice=await text('status'),unconfirmedRow=await row.innerText();
    assert.ok(pending.includes(key));
    const actionable=await row.locator('button:enabled').count();
    // Collect presentation failures for both races before failing the test.
    if(!/Cancellation unconfirmed/i.test([pending,notice,unconfirmedRow].join(' ')))
      gaps.push(path+' lacked an explicit cancellation-unconfirmed notice');
    if(actionable)gaps.push(path+' left the pending order action enabled');

    const terminal=await target();
    const buyerFee=race?75_250n:100_000n;
    assert.deepEqual([terminal.id,terminal.status,terminal.amount,terminal.filled,terminal.remaining,terminal.held,
      terminal.gross,terminal.fee],[partial.id,race?2:3,2n*lot,sol.unit,race?0n:sol.unit,0n,
        race?100_500_000n:100_000_000n,buyerFee]);
    // Clear tab memory and enter another market under a different owner.
    // Status must restore the original pair and find only the reviewed key.
    await page.evaluate(()=>sessionStorage.clear());
    await page.reload();await select('user','Bo');await select('market','1');
    assert.ok(!(await page.locator('body').textContent()).includes(key));
    assert.ok(await field('recovery').isHidden());
    await select('user','Alice');
    assert.equal(await field('market').inputValue(),'1');
    assert.ok((await text('pending')).includes(key));
    await click('check');await ready();
    assert.equal(await field('market').inputValue(),'4');
    assert.match(page.url(),/#markets\/ckSOL-ckUSDC$/);
    assert.equal(await text('pair'),'ckSOL');
    assert.ok(await field('recovery').isHidden());
    assert.ok(await field('reviewOrder').isEnabled());
    const result=await text('status');
    assert.ok(result.includes('Order #'+partial.id));
    assert.ok(result.includes(race?'Filled':'Cancelled'));
    assert.ok(result.includes('1 ckSOL filled'));
    assert.ok(result.includes(race?'0.07525 ckUSDC':'0.1 ckUSDC'));
    if(!race&&(!result.includes('1 ckSOL filled at 100')||!result.includes('1 ckSOL cancelled')))
      gaps.push('Recovered summary did not distinguish the execution price and cancelled quantity');
    assert.match(await row.innerText(),race?/Filled/:/Cancelled/);
    assert.equal(await row.locator('button').count(),0);
    const current=await book(alice);
    assert.deepEqual(current.orders.at(-1),decoy);
    assert.deepEqual(current.bids,[]);assert.deepEqual(current.asks,[]);
    const fills=current.fills.filter(f=>f.key===BigInt(key));
    const expected=race?[[false,lot,100n,50_000_000n,50_000n],[true,lot,101n,50_500_000n,25_250n]]:
      [[false,lot,100n,100_000_000n,100_000n]];
    assert.deepEqual(fills.map(f=>[f.maker,f.amount,f.price/price,f.gross,f.fee]),expected);
    for(const [i,f] of fills.entries()){
      assert.equal(f.price,expected[i][2]*price);
      const shown=page.locator('#fills .datarow').filter({hasText:'#'+f.id+' '});
      const cells=await shown.getByRole('cell').allInnerTexts();
      assert.match(cells[0],f.maker?/Maker.*Buy/:/Taker.*Buy/);
      assert.deepEqual(cells.slice(1),race?(i?['101','0.5','50.5','0.02525']:['100','0.5','50','0.05']):['100','1','100','0.1']);
    }
    await click('refresh');await ready();
    assert.deepEqual(await target(),terminal);
    assert.deepEqual(sends().slice(start),[order,cancel]);
    const buyer=await balances(alice),seller=await balances(bo);
    assert.deepEqual(buyer,[[race?49_324_750n:149_900_000n,0n,0n],[race?2n*sol.unit:sol.unit,0n,0n]]);
    assert.deepEqual(seller,[[race?200_374_500n:99_950_000n,0n,0n],[race?0n:sol.unit,0n,0n]]);
    const fees=race?300_750n:150_000n;
    const reserve=await ctx.call(ctx.baseline,'reserves',0);
    assert.deepEqual([reserve.valid,reserve.exact,reserve.actual,reserve.liabilities,reserve.fees],
      [true,true,250n*usd.unit,250n*usd.unit,fees]);
    assert.equal(buyer[0][0]+seller[0][0]+fees,250n*usd.unit);
    assert.deepEqual(await history(),initial);
    observations.push({path,order:partial.id,key,held,notice,pending,unconfirmedRow,actionable,result,
      status:terminal.status,filled:terminal.filled,cancelled:terminal.remaining,fee:terminal.fee,
      buyerCash:buyer[0][0],sellerCash:seller[0][0],totalFees:fees,prices:fills.map(f=>f.price)});
  }

  try {
    await page.goto(origin+'/#markets/ckSOL-ckUSDC');await select('user','Alice');
    await run(false);await run(true);
    assert.deepEqual(errors,[]);
    assert.equal(replies.length,2);
    const summary={journey:'J-09',replies,observations,orders:2,cancellations:2,unchangedLedgers:true,gaps};
    console.log(json(summary));
    assert.deepEqual(gaps,[],'J-09 cancellation presentation');
    return JSON.parse(json(summary));
  } finally {await browser.close();}
}
