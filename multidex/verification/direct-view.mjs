// D-21. Exercise the installed desk with real maker orders in PocketIC.
// No server is started. All quoted terms and receipts cross the desk route.
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {createRequire} from 'node:module';
import {connect,route} from '../exchange/test/desk.mjs';
import {alice,bo,checkReceipt} from '../exchange/test/ledgers.mjs';

export const args=()=>[null];
const base=n=>decimal(n,9),cash=n=>decimal(n,6);
function decimal(n,d){
  const s=String(n).padStart(d+1,'0');
  return (s.slice(0,-d)+'.'+s.slice(-d)).replace(/0+$/,'').replace(/\.$/,'');
}
const buy={asset:4,side:0,exact:true,input:'10010000',limit:'1000000000',minimum:'1000000000'};
const partial={...buy,exact:false,minimum:'500000000'};
const sell={asset:4,side:1,exact:true,input:'500000000',limit:'1000000000',minimum:'4995000'};
const stricter={...sell,minimum:'4995001'};
const one={base:'1000000000',target:'1000000000',spent:'8008000',received:'1000000000',
  gross:'8000000',fee:'8000',remaining:'2002000'};
const half={base:'500000000',target:'0',spent:'5005000',received:'500000000',
  gross:'5000000',fee:'5000',remaining:'5005000'};
const sale={base:'500000000',target:'500000000',spent:'500000000',received:'4995000',
  gross:'5000000',fee:'5000',remaining:'0'};
const better={...sale,gross:'5500000',fee:'5500',received:'5494500'};
const killed={base:'0',target:'500000000',spent:'0',received:'0',gross:'0',fee:'0',remaining:'500000000'};
const reasons=['','Insufficient depth within the price limit','Minimum output missed'];
const utc=ns=>new Date(Number(BigInt(ns)/1_000_000n)).toISOString().replace('T',' ').replace('Z',' UTC');

function verifyReceipt(reply,request,outcome,reason,fillId){
  const {type,user,deadline,key='0',...terms}=request;
  const r=reply.receipt;
  assert.equal(reply.code,0);
  assert.ok(r);
  const {base:amount,gross,fee}=outcome;
  const plan=key==='0'?[{amount,price:String(BigInt(gross)*100_000_000_000n/BigInt(amount)),gross,fee}]:[];
  assert.deepEqual(r,{code:0,key,...terms,deadline_ns:deadline,created_ns:r.created_ns,
    free_input:key==='0'?r.free_input:'0',free_output:key==='0'?r.free_output:'0',
    status:reason?5:2,reason,...outcome,plan,first_fill:String(fillId),last_fill:String(fillId)});
  assert.match(r.created_ns,/^\d+$/);
  assert.ok(BigInt(r.created_ns)>0n&&BigInt(r.created_ns)<BigInt(deadline));
  return r;
}

// Check each visible label against its own value. A number in a different
// row (for example the gross instead of the net) cannot satisfy the check.
async function numbers(page,id,r,preview) {
  const rows=await page.locator('#'+id+' dt').evaluateAll(nodes=>
    Object.fromEntries(nodes.map(n=>[n.textContent,n.nextElementSibling.textContent])));
  const input=n=>r.side?base(n)+' ckSOL':cash(n)+' ckUSDC';
  const output=n=>r.side?cash(n)+' ckUSDC':base(n)+' ckSOL';
  const expected={
    'Execution':(r.side?'Sell':'Buy')+' · '+(r.exact?'Exact':'Partial allowed'),
    [r.side?'Sell up to':'Maximum debit']:input(r.input),
    [r.side?'Minimum price':'Maximum price']:decimal(r.limit,8)+' ckUSDC',
    'Minimum output':output(r.minimum),
    [preview?'Expected spend':'Spent']:input(r.spent),
    [preview?'Expected receipt':'Received']:output(r.received),
    'Gross':cash(r.gross)+' ckUSDC','Taker fee':cash(r.fee)+' ckUSDC',
    'Unused input':input(r.remaining),'Expiry':utc(r.deadline_ns)};
  if(r.exact)expected['Exact target']=base(r.target)+' ckSOL';
  if(preview)expected['Planned fill 1']=base(r.base)+' ckSOL at '+decimal(r.plan[0].price,8)+
    ' ckUSDC · Gross '+cash(r.gross)+' ckUSDC · Fee '+cash(r.fee)+' ckUSDC';
  if(!preview)expected['Request key']=r.key;
  for(const [label,value] of Object.entries(expected))assert.equal(rows[label],value,id+' '+label);
}

async function history(page,receipts) {
  const field=id=>page.locator('#'+id);
  await page.locator('#accountHistory > summary').click();
  await page.waitForFunction(()=>document.querySelector('#historyNotice')?.textContent.includes('Revision '));
  const balances=await page.locator('#balanceChanges .datarow:not(.head)').evaluateAll(rows=>
    rows.map(row=>Array.from(row.children,cell=>{
      const copy=cell.cloneNode(true);
      copy.querySelector('.mobileCaption')?.remove();
      return copy.textContent.trim();
    })));
  assert.deepEqual(balances[0],['ckUSDC','91.982','0','0','91.982','-8.018']);
  assert.deepEqual(balances[4],['ckSOL','1','0','0','1','+1']);
  const rows=page.locator('#accountTimeline .datarow:not(.head)');
  async function filtered(kind,count) {
    await field('historyKind').selectOption(kind);
    assert.equal(await rows.count(),count);
    const [download]=await Promise.all([page.waitForEvent('download'),field('historyJSON').click()]);
    try {
      const entries=JSON.parse(await readFile(await download.path(),'utf8'));
      assert.equal(entries.length,count);
      return entries;
    }finally{await download.delete();}
  }
  const summaries=await filtered('direct',5);
  for(const r of receipts){
    const row=summaries.find(i=>i.key===r.key);
    const input=r.side?base:cash,output=r.side?cash:base;
    assert.ok(row);
    assert.deepEqual([row.reason,row.deadline_ns,row.target,row.limit,row.input_asset,row.output_asset,
      row.gross,row.fee],[reasons[r.reason],r.deadline_ns,base(r.target),decimal(r.limit,8),
      r.side?'ckSOL':'ckUSDC',r.side?'ckUSDC':'ckSOL','','']);
    assert.deepEqual([row.type,row.status,row.mode,row.side,row.amount,row.amount_asset,
      row.input,row.spent,row.remaining,row.received,row.minimum,row.direct_gross,row.direct_fee,
      row.first_fill,row.last_fill],['direct',r.status===2?'Settled':'Killed',r.exact?'Exact':'Partial allowed',
      r.side?'Sell':'Buy',base(r.base),'ckSOL',input(r.input),input(r.spent),input(r.remaining),
      output(r.received),output(r.minimum),cash(r.gross),cash(r.fee),r.first_fill,r.last_fill]);
    const shown=rows.filter({hasText:'Key '+r.key});
    assert.equal(await shown.count(),1);
    assert.ok((await shown.innerText()).includes(row.status));
  }
  const fills=await filtered('fill',3);
  for(const r of receipts.filter(r=>r.status===2)){
    const row=fills.find(i=>i.key===r.key);
    assert.ok(row.detail.startsWith('Direct swap · '+(r.side?'Sell':'Buy')));
    assert.deepEqual([row.trade_id,row.amount,row.gross,row.fee,row.fee_asset],
      [r.first_fill,base(r.base),cash(r.gross),cash(r.fee),'ckUSDC']);
  }
  await page.locator('#accountHistory > summary').click();
  return {directRows:summaries.length,fills:fills.length};
}

export async function seed(ctx) {
  const wire=[],ledgerCalls=[];
  const desk=await connect({...ctx,callAs:(who,api,method,...args)=>{
    if(method.startsWith('direct_'))wire.push(method);
    return ctx.callAs(who,api,method,...args);
  }});
  const [usd,,,,sol]=desk.peers;
  const as=(who,...args)=>ctx.callAs(who,ctx.baseline,...args);
  const post=async(key,side,amount,price)=>{
    assert.equal(await as(bo,'order',4,key,side,amount,price*100_000_000n,0,0n),0);
  };
  const cancel=async key=>assert.equal(await as(bo,'cancel',key),0);
  const funds=async who=>{
    const {assets}=await as(who,'wallet');
    return [assets[0],assets[4]].map(a=>[a.free,a.held,a.locked]);
  };
  const wallet=async(quote,coins)=>{
    assert.deepEqual(await funds(alice),[[quote,0n,0n],[coins,0n,0n]]);
  };
  const blocks=()=>Promise.all(desk.peers.map(p=>p.blocks()));
  for(const [who,ledger,amount] of [[alice,usd,100n*usd.unit],[bo,sol,2n*sol.unit]]){
    const key=91n,block=await ledger.push(who,amount,key);
    assert.equal(await as(who,'claim_push',ledger.asset,amount,key,block),0);
    await checkReceipt(ledger,block,{from:who,to:ctx.canisterId,amount,key,pull:false});
  }
  const initial=await blocks();
  await post(101n,1,sol.unit,8n);
  const chromium=createRequire(import.meta.url)(process.env.PLAYWRIGHT_PATH||'playwright-core').chromium;
  const browser=await chromium.launch({executablePath:process.env.CHROMIUM_PATH,
    args:['--disable-dev-shm-usage','--disable-background-networking']});
  const page=await browser.newPage({viewport:{width:320,height:568}});
  page.setDefaultTimeout(12_000);
  const origin='http://127.0.0.1:4174',calls=[],errors=[],replies=[],receipts=[],widths=[];
  const field=id=>page.locator('#'+id),click=id=>field(id).click(),text=id=>field(id).innerText();
  const ready=()=>page.waitForFunction(()=>!document.querySelector('#refresh').disabled&&!document.querySelector('#desk').hidden);
  const identify=async user=>{await field('user').selectOption(user);await ready();};
  const action=async id=>{await click(id);await ready();};
  const requests=type=>calls.filter(i=>i.type===type);
  const last=type=>replies.findLast(r=>r.item.type===type);
  let lose=false,lost=0,observe=false;
  page.on('pageerror',e=>errors.push(e.message));
  await page.route('**/*',async interception=>{
    const req=interception.request(),url=new URL(req.url());
    if(url.origin!==origin)return interception.abort();
    const item=req.postDataJSON();
    if(item)calls.push(item);
    const response=await route(desk,origin,{method:req.method(),headers:req.headers(),url:req.url(),body:req.postData()});
    if(response.status!==200&&url.pathname!=='/favicon.ico')errors.push(url.pathname+' '+response.status);
    if(item?.type.startsWith('direct'))replies.push({item,data:JSON.parse(response.body)});
    if(lose&&item?.type==='direct'){lose=false;lost++;return interception.abort();}
    await interception.fulfill(response);
  });
  async function layout(width,height){
    await page.setViewportSize({width,height});
    assert.ok(await page.evaluate(()=>{
      const details=document.querySelector('#review .reviewDetails');
      const rect=document.querySelector('#confirm').getBoundingClientRect();
      return document.documentElement.scrollWidth<=innerWidth&&details.scrollWidth<=details.clientWidth&&
        rect.left>=0&&rect.top>=0&&rect.right<=innerWidth&&rect.bottom<=innerHeight;
    }),'Direct review must fit '+width+'px');
    widths.push(width);
  }
  async function quote(terms,expected){
    if(!await field('directDetail').evaluate(n=>n.open))await page.locator('#directDetail > summary').click();
    await field('directSide').selectOption(String(terms.side));
    await field('directMode').selectOption(terms.exact?'exact':'partial');
    await field('directInput').fill((terms.side?base:cash)(terms.input));
    await field('directLimit').fill('10');
    await field('directMinimum').fill((terms.side?cash:base)(terms.minimum));
    await field('directExpiry').selectOption('120');
    assert.ok(await field('reviewDirect').isDisabled());
    await click('directQuote');
    await page.waitForFunction(()=>!document.querySelector('#reviewDirect').disabled);
    const {item,data}=last('directQuote');
    assert.deepEqual(item,{type:'directQuote',user:'Alice',...terms,deadline:item.deadline});
    assert.match(item.deadline,/^[1-9]\d+$/);
    assert.ok(await field('directEstimate').isVisible());
    await numbers(page,'directEstimate',verifyReceipt(data,item,expected,0,0),true);
    return item;
  }
  async function review(item){
    await click('reviewDirect');
    const terms=await text('terms');
    await numbers(page,'terms',last('directQuote').data.receipt,true);
    assert.ok(terms.includes(alice.toText())&&terms.includes(ctx.canisterId.toText()));
    assert.match(terms+' '+await text('explain'),/self|your own/i);
    const key=await page.locator('#terms dd').last().textContent();
    assert.match(key,/^[1-9]\d*$/);
    return {...item,type:'direct',key};
  }
  async function commit(command,outcome,reason,fillId,drop=false){
    lose=drop;
    await action('confirm');
    assert.equal(requests('direct').length,receipts.length+1);
    const {item,data}=last('direct');
    assert.deepEqual(item,command);
    const r=verifyReceipt(data,command,outcome,reason,fillId);
    receipts.push(r);
    if(drop){
      assert.match(await text('status'),/Direct swap unconfirmed/);
      assert.ok((await text('pending')).includes(command.key));
      for(const id of ['reviewOrder','reviewSwap','reviewTransfer','reviewDirect'])assert.ok(await field(id).isDisabled());
      await action('check');
      assert.deepEqual(last('directStatus'),{item:{type:'directStatus',user:'Alice',key:command.key},data});
      assert.equal(requests('direct').length,receipts.length);
    }
    assert.ok(await field('recovery').isHidden());
    const message=reason?'Direct swap killed':'Direct swap settled';
    assert.ok((await text('status')).includes(message));
    const details=await text('directResult');
    assert.ok(details.includes(command.key)&&details.includes(message));
    if(reason)assert.ok(details.includes(reasons[reason]));
    await numbers(page,'directReceipt',r,false);
  }
  try{
    // The first external wallet read per local identity belongs to sign-in.
    // Instrument every wallet bridge helper after both cache entries exist.
    await page.goto(origin+'/#markets/ckSOL-ckUSDC');await identify('Bo');await identify('Alice');
    for(const peer of desk.peers){
      for(const [name,fn] of Object.entries(peer))if(typeof fn==='function'){
        peer[name]=(...args)=>{if(observe)ledgerCalls.push([peer.asset,name]);return fn(...args);};
      }
      const actor=peer.actor;
      Object.defineProperty(peer,'actor',{get(){if(observe)ledgerCalls.push([peer.asset,'actor']);return actor;}});
    }
    observe=true;
    // A second tab takes a hold after the desk's wallet refresh. Preview and
    // confirmation must use this exact quote's free balances in both assets.
    assert.equal(await as(alice,'order',4,190n,0,sol.unit,100_000_000n,0,0n),0);
    const initialQuote=await quote({...buy,minimum:'900000000'},one);
    const discarded=await review(initialQuote);
    const projectedCash=()=>page.locator('#terms dt').evaluateAll(nodes=>
      nodes.find(n=>n.textContent==='Expected free ckUSDC')?.nextElementSibling?.textContent);
    assert.equal(last('directQuote').data.receipt.free_input,'98999000');
    assert.equal(await projectedCash(),'90.991 ckUSDC');
    await layout(320,568);
    await click('back');
    const renewed=await review(initialQuote);
    assert.notEqual(renewed.key,discarded.key);
    await click('back');
    await field('directMinimum').fill('1');
    assert.ok(await field('reviewDirect').isDisabled());
    assert.equal(requests('direct').length,0);
    assert.equal(await as(alice,'cancel',190n),0);
    await wallet(100_000_000n,0n);
    const accepted=await review(await quote(buy,one));
    assert.equal(await projectedCash(),'91.992 ckUSDC');
    assert.ok(![discarded.key,renewed.key].includes(accepted.key));
    await layout(1280,940);
    await commit(accepted,one,0,1,true);
    await wallet(91_992_000n,sol.unit);

    // Partial authorization consumes only the displayed half-unit maker.
    await post(102n,1,sol.unit/2n,10n);
    await commit(await review(await quote(partial,half)),half,0,2);
    await wallet(86_987_000n,1_500_000_000n);

    // A formerly executable quote loses all depth before confirmation.
    await post(103n,0,sol.unit/2n,10n);
    const thin=await review(await quote(sell,sale));
    await cancel(103n);
    await commit(thin,killed,1,0);
    await wallet(86_987_000n,1_500_000_000n);

    // A replacement bid still meets the price floor. Its proceeds miss
    // the approved net minimum by one ckUSDC atom, so it must stay intact.
    await post(104n,0,sol.unit/2n,11n);
    const short=await review(await quote(stricter,better));
    await cancel(104n);await post(105n,0,sol.unit/2n,10n);
    const bid=async()=>(await as(bo,'book',4)).orders.find(o=>o.key===105n);
    const untouched=await bid();
    assert.equal(untouched.held,5_005_000n);
    await commit(short,killed,2,0);
    assert.deepEqual(await bid(),untouched);
    await wallet(86_987_000n,1_500_000_000n);
    await commit(await review(await quote(sell,sale)),sale,0,3);
    await wallet(91_982_000n,sol.unit);
    assert.deepEqual(await funds(bo),[[7_991_000n,0n,0n],[sol.unit,0n,0n]]);
    assert.equal((await bid()).held,0n);
    const counts=await history(page,receipts);

    const lookup=async(user,r)=>{
      await field('directKey').fill(r.key);await action('directLookup');
      const {item,data}=last('directStatus');
      assert.deepEqual(item,{type:'directStatus',user,key:r.key});
      return data;
    };
    await identify('Bo');
    const foreign=await page.locator('body').textContent();
    for(const r of receipts)assert.ok(!foreign.includes(r.key));
    assert.deepEqual(await lookup('Bo',receipts[0]),{code:8,receipt:null});
    assert.match(await text('directResult'),/No direct swap receipt/);
    await identify('Alice');
    assert.deepEqual(await lookup('Alice',receipts[0]),{code:0,receipt:receipts[0]});
    assert.deepEqual(await lookup('Alice',receipts[3]),{code:0,receipt:receipts[3]});
    assert.match(await text('directResult'),/Direct swap killed/);
    observe=false;
    assert.deepEqual(ledgerCalls,[]);
    assert.equal(requests('directQuote').length,6);
    assert.equal(requests('direct').length,5);
    assert.equal(new Set(receipts.map(r=>r.key)).size,5);
    assert.equal(wire.filter(m=>m==='direct_quote').length,6);
    assert.equal(wire.filter(m=>m==='direct_swap').length,5);
    assert.equal(requests('directStatus').length,4);
    assert.equal(wire.filter(m=>m==='direct_status').length,9);
    assert.deepEqual(errors,[]);
    assert.deepEqual(await blocks(),initial);
    const quoteAudit=await ctx.call(ctx.baseline,'reserves',0);
    assert.deepEqual([quoteAudit.valid,quoteAudit.exact,quoteAudit.actual,quoteAudit.liabilities,quoteAudit.fees],
      [true,true,100_000_000n,100_000_000n,27_000n]);
    assert.equal(await sol.reserve(),2n*sol.unit);
    const [[cashRow],[baseRow]]=await funds(alice);
    const summary={journey:'D-21',concurrentHold:true,widths,quotes:requests('directQuote').length,submissions:requests('direct').length,
      statuses:receipts.map(r=>r.status),reasons:receipts.map(r=>r.reason),lostReplies:lost,
      freshConsent:true,ownerIsolation:true,...counts,ledgerCalls:ledgerCalls.length,
      unchangedLedgers:initial.length,cash:String(cashRow),base:String(baseRow),fees:String(quoteAudit.fees)};
    console.log(JSON.stringify(summary));
    return summary;
  } finally {await browser.close();}
}
