// D-21. Fresh local install, touch input, real holds and competing orders.
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {connect,route} from '../exchange/test/desk.mjs';
import {alice,bo,checkReceipt} from '../exchange/test/ledgers.mjs';

export const args=()=>[null];
const price=100_000_000n;
const buy={side:0,exact:true,input:'10010000',limit:'1000000000',minimum:'100000000'};
const sell={side:1,exact:false,input:'100000000',limit:'900000000',minimum:'2497501'};
const lower={...sell,minimum:'2497500'};

export async function seed(ctx) {
  const desk=await connect(ctx),[usd,btc,,icp]=desk.peers;
  const call=(who,...args)=>ctx.callAs(who,ctx.baseline,...args);
  const snapshot=()=>Promise.all(desk.peers.map(p=>p.blocks()));
  const order=async(who,key)=>(await call(who,'order_status',[key]))[0].some.order;
  const post=async(who,asset,key,side,n,p)=>
    assert.equal(await call(who,'order',asset,key,side,n,p*price,0,0n),0);
  const wallet=async(who,cash,held,base)=>{
    const {assets}=await call(who,'wallet');
    assert.deepEqual(assets.map(a=>[a.free,a.held,a.locked]),
      [[cash,held,0n],[0n,0n,0n],[0n,0n,0n],[base,0n,0n],[0n,0n,0n]]);
  };
  for(const [who,p,amount] of [[alice,usd,20_020_000n],[bo,icp,2n*icp.unit]]){
    const key=91n,block=await p.push(who,amount,key);
    await checkReceipt(p,block,{from:who,to:ctx.canisterId,amount,key,pull:false});
    assert.equal(await call(who,'claim_push',p.asset,amount,key,block),0);
  }
  const blocks=await snapshot();
  await post(alice,btc.asset,101n,0,btc.unit,10n);
  await post(bo,icp.asset,201n,1,icp.unit,10n);
  const hold=await order(alice,101n);
  assert.deepEqual([hold.status,hold.held],[1,10_010_000n]);
  await wallet(alice,10_010_000n,hold.held,0n);

  const chromium=createRequire(import.meta.url)(process.env.PLAYWRIGHT_PATH||'playwright-core').chromium;
  const browser=await chromium.launch({executablePath:process.env.CHROMIUM_PATH,
    args:['--disable-dev-shm-usage','--disable-background-networking']});
  const width=360,origin='http://127.0.0.1:4174';
  const page=await browser.newPage({viewport:{width,height:740},isMobile:true,hasTouch:true});
  page.setDefaultTimeout(12_000);
  const field=id=>page.locator('#'+id),tap=id=>field(id).tap();
  const ready=()=>page.waitForFunction(()=>!document.querySelector('#refresh').disabled&&!document.querySelector('#desk').hidden);
  const calls=[],quotes=[],sent=[],errors=[];
  page.on('pageerror',e=>errors.push(e.message));
  await page.route('**/*',async interception=>{
    const req=interception.request(),url=new URL(req.url());
    if(url.origin!==origin)return interception.abort();
    const item=req.postDataJSON();
    if(item?.type.startsWith('direct'))calls.push(item.type);
    const reply=await route(desk,origin,{method:req.method(),headers:req.headers(),url:req.url(),body:req.postData()});
    if(reply.status!==200&&url.pathname!=='/favicon.ico')errors.push(url.pathname+' '+reply.status);
    if(item?.type==='directQuote'||item?.type==='direct'){
      (item.type==='directQuote'?quotes:sent).push({item,data:JSON.parse(reply.body)});
    }
    await interception.fulfill(reply);
  });
  const terms=id=>page.locator('#'+id+' dt').evaluateAll(nodes=>
    Object.fromEntries(nodes.map(n=>[n.textContent,n.nextElementSibling.textContent])));
  async function review(request,expected){
    assert.ok(await field('reviewDirect').isDisabled());
    await tap('directQuote');
    await page.waitForFunction(()=>!document.querySelector('#reviewDirect').disabled);
    const {item,data}=quotes.at(-1);
    assert.deepEqual(item,{type:'directQuote',user:'Alice',asset:3,...request,deadline:item.deadline});
    assert.deepEqual([data.code,data.receipt.key,data.receipt.status],[0,'0',2]);
    const preview=await terms('directEstimate');
    await tap('reviewDirect');
    const rows=await terms('terms');
    for(const [label,value] of Object.entries(preview))assert.equal(rows[label],value,label);
    for(const [label,value] of Object.entries(expected))assert.equal(rows[label],value,label);
    assert.equal(rows['Account · Alice'],alice.toText());
    assert.equal(rows.Exchange,ctx.canisterId.toText());
    assert.match(rows['Request key'],/^[1-9]\d*$/);
    assert.ok(await page.evaluate(()=>{
      const details=document.querySelector('#review .reviewDetails');
      const rect=document.querySelector('#confirm').getBoundingClientRect();
      return navigator.maxTouchPoints>0&&innerWidth===360&&document.documentElement.scrollWidth<=innerWidth&&
        details.scrollWidth<=details.clientWidth&&rect.left>=0&&rect.top>=0&&rect.right<=innerWidth&&rect.bottom<=innerHeight;
    }));
    return {...item,type:'direct',key:rows['Request key']};
  }
  async function commit(command,status,reason,spent,received,left,fee,fill){
    const count=sent.length;
    await tap('confirm');await ready();
    assert.equal(sent.length,count+1);
    const {item,data}=sent.at(-1);
    assert.deepEqual(item,command);
    const r=data.receipt;
    assert.deepEqual([data.code,r.code,r.key,r.asset,r.side,r.exact,r.input,r.limit,r.minimum,r.deadline_ns],
      [0,0,item.key,3,item.side,item.exact,item.input,item.limit,item.minimum,item.deadline]);
    assert.deepEqual([r.status,r.reason,r.spent,r.received,r.remaining,r.fee,r.first_fill,r.last_fill],
      [status,reason,spent,received,left,fee,fill,fill]);
    const stored=await call(alice,'direct_status',BigInt(item.key));
    assert.deepEqual(JSON.parse(JSON.stringify(stored,(_,v)=>typeof v==='bigint'?String(v):v)),r);
    const message=await field('directMessage').innerText();
    assert.ok(message.includes(reason?'Direct swap killed. Minimum output missed. No trade.':'Direct swap settled.'));
    assert.equal((await terms('directReceipt'))['Request key'],item.key);
    assert.ok(await field('reviewDirect').isDisabled());
  }
  async function sale(minimum){
    await field('directSide').selectOption('1');
    await field('directMode').selectOption('partial');
    await field('directInput').fill('1');
    await field('directLimit').fill('9');
    await field('directMinimum').fill(minimum);
  }
  try{
    await page.goto(origin+'/#markets/ICP-ckUSDC');
    await field('user').selectOption('Alice');await ready();
    await tap('directHeading');
    assert.equal(await field('directAvailable').innerText(),'Free · 10.01 ckUSDC');
    await field('directInput').fill('10.01');
    await field('directLimit').fill('10');
    await field('directMinimum').fill('1');
    const purchase={'Execution':'Buy · Exact','Maximum debit':'10.01 ckUSDC','Exact target':'1 ICP',
      'Expected receipt':'1 ICP','Expected free ckUSDC':'0 ckUSDC','Taker fee':'0.01 ckUSDC'};
    const discarded=await review(buy,purchase);
    await tap('back');

    // One atom over free would still fit the total balance. The desk must
    // reject it locally and invalidate the preceding review.
    await field('directInput').fill('10.010001');
    await tap('directQuote');
    assert.match(await field('directNotice').innerText(),/Only 10\.01 ckUSDC is free/);
    assert.ok(await field('reviewDirect').isDisabled()&&await field('directEstimate').isHidden());
    assert.deepEqual(calls,['directQuote']);
    await wallet(alice,10_010_000n,hold.held,0n);
    assert.equal((await call(alice,'direct_status',BigInt(discarded.key))).code,8);
    await field('directInput').fill('10.01');
    const smaller=await review(buy,purchase);
    assert.notEqual(smaller.key,discarded.key);
    await commit(smaller,2,0,'10010000','100000000','0','10000','1');
    await wallet(alice,0n,hold.held,icp.unit);

    // The preview takes two bids. Removing the second takes the proceeds
    // one atom below the approved minimum, even with partial fills allowed.
    await post(bo,3,202n,0,icp.unit/4n,10n);
    await post(bo,3,203n,0,icp.unit/2n,9n);
    const first=await order(bo,202n);
    const saleTerms={'Execution':'Sell · Partial allowed','Sell up to':'1 ICP','Minimum price':'9 ckUSDC'};
    await sale('2.497501');
    const stale=await review(sell,{...saleTerms,'Minimum output':'2.497501 ckUSDC','Expected spend':'0.75 ICP',
      'Expected receipt':'6.993 ckUSDC','Taker fee':'0.007 ckUSDC','Unused input':'0.25 ICP'});
    assert.equal(await call(bo,'cancel',203n),0);
    await commit(stale,5,2,'0','0','100000000','0','0');
    assert.deepEqual(await order(bo,202n),first);
    await wallet(alice,0n,hold.held,icp.unit);
    await wallet(bo,7_492_500n,2_502_500n,icp.unit);

    await sale('2.4975');
    const revised=await review(lower,{...saleTerms,'Minimum output':'2.4975 ckUSDC','Expected spend':'0.25 ICP',
      'Expected receipt':'2.4975 ckUSDC','Taker fee':'0.0025 ckUSDC','Unused input':'0.75 ICP'});
    assert.notEqual(revised.key,stale.key);
    await commit(revised,2,0,'25000000','2497500','75000000','2500','2');
    const final=await terms('directReceipt');
    assert.deepEqual([final.Spent,final.Received,final['Unused input']],['0.25 ICP','2.4975 ckUSDC','0.75 ICP']);
    assert.equal(await page.locator('#rowsHeading .marketName').innerText(),'ICP / ckUSDC');
    const sold=page.locator('#rows .datarow').filter({hasText:'Key '+revised.key});
    assert.ok(await sold.isVisible());
    const cells=await sold.locator('[role="cell"]').evaluateAll(fields=>Object.fromEntries(fields.map(field=>{
      const copy=field.cloneNode(true),caption=copy.querySelector('.mobileCaption');
      caption.remove();
      return [caption.textContent,copy.textContent.trim()];
    })));
    assert.deepEqual([cells.Filled,cells.Remaining,cells.Reserved,cells.Result],
      ['0.25','0.75','0 ICP','Partially sold · remainder free']);
    await wallet(alice,2_497_500n,hold.held,75_000_000n);
    await wallet(bo,7_493_750n,0n,125_000_000n);
    assert.deepEqual(await order(alice,101n),hold);
    const book=await call(alice,'book',3);
    assert.deepEqual([book.bids.length,book.asks.length,book.fills.length],[0,0,2]);
    const audit=await ctx.call(ctx.baseline,'reserves',0);
    assert.deepEqual([audit.valid,audit.exact,audit.actual,audit.liabilities,audit.fees],
      [true,true,20_020_000n,20_020_000n,18_750n]);
    assert.deepEqual(await snapshot(),blocks);
    assert.deepEqual(calls,['directQuote','directQuote','direct','directQuote','direct','directQuote','direct']);
    assert.deepEqual(errors,[]);
    const rows=sent.map(s=>s.data.receipt),partial=rows.at(-1);
    const result={journey:'D-21',width,blockedBeforeQuote:true,quotes:quotes.length,submissions:sent.length,
      statuses:rows.map(r=>r.status),reasons:rows.map(r=>r.reason),held:String(hold.held),
      partialSpent:partial.spent,unused:partial.remaining,net:partial.received,fees:String(audit.fees),
      unchangedLedgers:blocks.length};
    console.log(JSON.stringify(result));
    return result;
  }finally{await browser.close();}
}
