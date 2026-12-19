// T-08/T-09. Two Chromium tabs share only the local desk's test identity.
// Drop each paired response after the installed exchange has decided both legs.
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {createRequire} from 'node:module';
import {connect,route} from '../exchange/test/desk.mjs';
import {alice,bo,checkReceipt} from '../exchange/test/ledgers.mjs';

export const args=()=>[null];
const sale={amount:'16700034',price:'30000000000',gross:'50100102',fee:'50100'};
const purchase={amount:'500000000',price:'10000000000',gross:'50000000',fee:'50000'};
const terms={source:3,target:4,requested:'100000000',floor:sale.price,cap:purchase.price,
  absolute:'500000000',full:'2900000000'};
const labels={'Sell up to':'1 ICP','Minimum sale price':'300 ckUSDC','Maximum purchase price':'100 ckUSDC',
  'Absolute minimum':'0.5 ckSOL','Minimum for full sale':'2.9 ckSOL','Existing ckUSDC at risk':'0 ckUSDC'};
const settled={'Sale gross':'50.100102 ckUSDC','Sale fee':'0.0501 ckUSDC','Net sale proceeds':'50.050002 ckUSDC',
  'Purchase gross':'50 ckUSDC','Purchase fee':'0.05 ckUSDC','Purchase cost':'50.05 ckUSDC',
  'Unused source':'0.83299966 ICP','Surplus':'0.000002 ckUSDC'};
const preview={'Expected sale':'0.16700034 ICP','Expected receipt':'0.5 ckSOL',
  'Planned sale 1':'0.16700034 ICP at 300 ckUSDC · Gross 50.100102 ckUSDC · Fee 0.0501 ckUSDC',
  'Planned purchase 1':'0.5 ckSOL at 100 ckUSDC · Gross 50 ckUSDC · Fee 0.05 ckUSDC'};
const field=(tab,id)=>tab.locator('#'+id);
const click=(tab,id)=>field(tab,id).click();
const fill=(tab,id,text)=>field(tab,id).fill(text);
const read=(tab,id)=>field(tab,id).innerText();
const utc=ns=>new Date(Number(BigInt(ns)/1_000_000n)).toISOString().replace('T',' ').replace('Z',' UTC');
const ready=tab=>tab.waitForFunction(()=>!document.querySelector('#refresh').disabled&&!document.querySelector('#desk').hidden);
const pairs=(tab,id)=>tab.locator('#'+id+' dt').evaluateAll(nodes=>
  Object.fromEntries(nodes.map(n=>[n.textContent,n.nextElementSibling.textContent])));
const select=async(tab,user)=>{await field(tab,'user').selectOption(user);await ready(tab);};
const keyed=rows=>({key:rows['Request key'],buyKey:rows['Buy request key']});
function includes(actual,expected){
  for(const [name,value] of Object.entries(expected))assert.equal(actual[name],value,name);
}
async function expand(tab,id){
  if(!await field(tab,id).evaluate(n=>n.open))await tab.locator('#'+id+' > summary').click();
}

// The ICP sale at 300 yields three cash atoms per ICP atom. 16,700,033
// atoms net 50,049,999, one short of the purchase. One more leaves two.
function checkReceiptPair({item,data},reason,second=false){
  const {type,user,deadline,key='0',buyKey='0',...authorized}=item;
  const quote=type==='partialQuote',r=data.receipt;
  assert.equal(data.code,0);
  assert.ok(r&&BigInt(r.created_ns)>0n&&BigInt(r.created_ns)<BigInt(deadline));
  includes(r,{...authorized,code:0,sell_key:key,buy_key:buyKey,deadline_ns:deadline,status:reason?5:2,reason,
    sold:reason?'0':sale.amount,received:reason?'0':purchase.amount,
    sale_gross:reason?'0':sale.gross,sale_fee:reason?'0':sale.fee,
    buy_gross:reason?'0':purchase.gross,buy_fee:reason?'0':purchase.fee,residual:reason?'0':'2',
    first_fill:quote||reason?'0':'1',last_sale:quote||reason?'0':'1',last_fill:quote||reason?'0':'2',
    free_source:quote?(second?'183299966':'200000000'):'0',
    free_target:quote&&second?'500000000':'0',free_quote:quote?(second?'10000002':'10000000'):'0'});
  assert.deepEqual(r.sale_plan,quote&&!reason?[sale]:[]);
  assert.deepEqual(r.buy_plan,quote&&!reason?[purchase]:[]);
  return r;
}

async function activity(page,paid,killed,direct){
  await expand(page,'accountHistory');
  await page.waitForFunction(()=>document.querySelector('#historyNotice')?.textContent.includes('Revision '));
  async function download(kind,count){
    await field(page,'historyKind').selectOption(kind);
    assert.equal(await page.locator('#accountTimeline .datarow:not(.head)').count(),count);
    const [file]=await Promise.all([page.waitForEvent('download'),click(page,'historyJSON')]);
    try{
      const data=JSON.parse(await readFile(await file.path(),'utf8'));
      assert.equal(data.length,count);
      return data;
    }finally{await file.delete();}
  }
  const summaries=await download('partial',2);
  for(const r of [paid,killed]){
    const row=summaries.find(t=>t.key===r.sell_key),ok=r.status===2;
    assert.ok(row);
    includes(row,{type:'partial',status:ok?'Settled':'Killed',sell_key:r.sell_key,buy_key:r.buy_key,
      input_asset:'ICP',output_asset:'ckSOL',requested:'1',sold:ok?'0.16700034':'0',remaining:ok?'0.83299966':'1',
      received:ok?'0.5':'0',floor:'300',cap:'100',absolute:'0.5',full:'2.9',
      sale_gross:ok?'50.100102':'0',sale_fee:ok?'0.0501':'0',buy_gross:ok?'50':'0',buy_fee:ok?'0.05':'0',
      residual:ok?'0.000002':'0',first_fill:r.first_fill,last_sale:r.last_sale,last_fill:r.last_fill,
      deadline_ns:r.deadline_ns,fee:'',gross:'',reason:ok?'':'Insufficient depth or sale proceeds'});
    const shown=page.locator('#accountTimeline .datarow:not(.head)').filter({hasText:r.sell_key});
    assert.equal(await shown.count(),1);
    assert.ok((await shown.innerText()).includes(row.status));
  }
  const fills=await download('fill',3);
  for(const [key,id,label,amount,gross,fee] of [
    [paid.sell_key,'1','Partial swap · Sell','0.16700034','50.100102','0.0501'],
    [paid.buy_key,'2','Partial swap · Buy','0.5','50','0.05'],
    [direct.key,'3','Direct swap · Sell','0.1','30','0.03']]){
    const row=fills.find(t=>t.key===key);
    assert.ok(row?.detail.startsWith(label));
    includes(row,{trade_id:id,amount,gross,fee,fee_asset:'ckUSDC'});
  }
  return {pairedRows:summaries.length,fills:fills.length};
}

export async function seed(ctx){
  const wire=[];
  const desk=await connect({...ctx,callAs:(who,api,method,...args)=>{
    wire.push(method);
    return ctx.callAs(who,api,method,...args);
  }});
  const [usd,,,icp,sol]=desk.peers;
  const call=(who,...args)=>ctx.callAs(who,ctx.baseline,...args);
  const order=async key=>(await call(bo,'order_status',[key]))[0].some.order;
  const blocks=()=>Promise.all(desk.peers.map(p=>p.blocks()));
  const ask=async key=>assert.equal(await call(bo,'order',4,key,1,sol.unit/2n,10_000_000_000n,0,0n),0);
  const wallet=async(cash,source,target)=>{
    const {assets}=await call(alice,'wallet');
    assert.deepEqual(assets.map(a=>[a.free,a.held,a.locked]),
      [cash,0n,0n,source,target].map(n=>[n,0n,0n]));
  };
  for(const [who,p,amount] of [[alice,icp,2n*icp.unit],[alice,usd,10n*usd.unit],
      [bo,usd,1000n*usd.unit],[bo,sol,2n*sol.unit]]){
    const key=90n+BigInt(p.asset),block=await p.push(who,amount,key);
    await checkReceipt(p,block,{from:who,to:ctx.canisterId,amount,key,pull:false});
    assert.equal(await call(who,'claim_push',p.asset,amount,key,block),0);
  }
  const initial=await blocks();
  assert.equal(await call(bo,'order',3,101n,0,2n*icp.unit,30_000_000_000n,0,0n),0);
  await ask(102n);
  await wallet(10_000_000n,200_000_000n,0n);

  const chromium=createRequire(import.meta.url)(process.env.PLAYWRIGHT_PATH||'playwright-core').chromium;
  const browser=await chromium.launch({executablePath:process.env.CHROMIUM_PATH,
    args:['--disable-dev-shm-usage','--disable-background-networking']});
  const context=await browser.newContext(),origin='http://127.0.0.1:4174';
  const calls=[],errors=[],replies=[],lost=[],widths=[],keys=new Set();
  const requests=type=>calls.filter(i=>i.type===type);
  const last=type=>replies.findLast(r=>r.item.type===type);
  const count=method=>wire.filter(m=>m===method).length;
  const saved=tab=>tab.evaluate(slot=>JSON.parse(localStorage.getItem(slot)),'icrc-desk.'+desk.session+'.Alice');
  function fresh(key){
    assert.match(key,/^[1-9]\d*$/);
    assert.ok(!keys.has(key),'Review must mint a fresh key');
    keys.add(key);
  }
  await context.route('**/*',async interception=>{
    const req=interception.request(),url=new URL(req.url());
    if(url.origin!==origin)return interception.abort();
    const item=req.postDataJSON();
    if(item)calls.push(item);
    const response=await route(desk,origin,{method:req.method(),headers:req.headers(),url:req.url(),body:req.postData()});
    if(response.status!==200&&url.pathname!=='/favicon.ico')errors.push(url.pathname+' '+response.status);
    if(item?.type.startsWith('partial')||item?.type.startsWith('direct')){
      const result={item,data:JSON.parse(response.body)};
      replies.push(result);
      if(item.type==='partial'){
        lost.push(result);
        return interception.abort();
      }
    }
    await interception.fulfill(response);
  });
  async function open(width){
    const tab=await context.newPage();
    tab.on('pageerror',error=>errors.push(error.message));
    tab.setDefaultTimeout(12_000);
    await tab.setViewportSize({width,height:width===320?568:940});
    await tab.goto(origin+'/#markets/ICP-ckUSDC');
    await select(tab,'Alice');
    return tab;
  }
  async function quote(tab,reason=0,second=false){
    await expand(tab,'partialDetail');
    await field(tab,'partialTarget').selectOption('4');
    for(const [id,value] of Object.entries({Requested:'1',Floor:'300',Cap:'100',
        Absolute:reason===2?'0.500000001':'0.5',Full:reason===3?'3':'2.9'}))
      await fill(tab,'partial'+id,value);
    await field(tab,'partialExpiry').selectOption('120');
    assert.ok(await field(tab,'reviewPartial').isDisabled());
    await click(tab,'partialQuote');
    await tab.waitForFunction(()=>!document.querySelector('#reviewPartial').disabled);
    const response=last('partialQuote'),{item}=response;
    assert.deepEqual(item,{type:'partialQuote',user:'Alice',...terms,deadline:item.deadline,
      absolute:reason===2?'500000001':terms.absolute,full:reason===3?'3000000000':terms.full});
    checkReceiptPair(response,reason,second);
    if(reason){
      assert.ok((await read(tab,'partialNotice')).includes(reason===2?'Absolute minimum missed':'Proportional minimum missed'));
    }else{
      const rows=await pairs(tab,'partialEstimate');
      includes(rows,{...labels,...settled,...preview,'Expected free ICP':second?'1.66599932 ICP':'1.83299966 ICP',
        'Expected free ckSOL':second?'1 ckSOL':'0.5 ckSOL',
        'Expected free ckUSDC':second?'10.000004 ckUSDC':'10.000002 ckUSDC'});
    }
    return item;
  }
  async function review(tab,item){
    await click(tab,'reviewPartial');
    const rows=await pairs(tab,'terms');
    includes(rows,{...await pairs(tab,'partialEstimate'),...labels,...settled,...preview,Expiry:utc(item.deadline),
      'Account · Alice':alice.toText(),Exchange:ctx.canisterId.toText()});
    const warning=await read(tab,'explain');
    for(const pattern of [/no existing ckUSDC/i,/no search for a smaller swap/i,/no sale alone/i])assert.match(warning,pattern);
    const {key,buyKey}=keyed(rows);
    fresh(key);fresh(buyKey);
    const width=await tab.evaluate(()=>{
      const body=document.querySelector('#review .reviewDetails');
      const rect=document.querySelector('#confirm').getBoundingClientRect();
      return document.documentElement.scrollWidth<=innerWidth&&body.scrollWidth<=body.clientWidth&&
        rect.left>=0&&rect.top>=0&&rect.right<=innerWidth&&rect.bottom<=innerHeight?innerWidth:0;
    });
    assert.equal(width,tab.viewportSize().width);
    if(!widths.includes(width))widths.push(width);
    return {...item,type:'partial',key,buyKey};
  }
  async function pending(tab,command){
    await tab.waitForFunction(key=>!document.querySelector('#review').open&&!document.querySelector('#recovery').hidden&&
      document.querySelector('#pending').textContent.includes(key),command.key);
    assert.deepEqual(await saved(tab),command);
    for(const id of ['reviewSwap','reviewPartial','reviewDirect','reviewTransfer','reviewOrder'])
      assert.ok(await field(tab,id).isDisabled(),id+' while a paired instruction is unresolved');
  }
  async function lose(tab,command,reason){
    const before=lost.length;
    await click(tab,'confirm');await ready(tab);
    assert.equal(lost.length,before+1);
    assert.deepEqual(lost.at(-1).item,command);
    assert.match(await read(tab,'status'),/Partial swap unconfirmed/);
    await pending(tab,command);
    return checkReceiptPair(lost.at(-1),reason);
  }
  async function recover(tab,r){
    const before=count('partial_swap');
    await click(tab,'check');await ready(tab);
    assert.deepEqual(last('partialStatus'),{item:{type:'partialStatus',user:'Alice',key:r.sell_key},
      data:{code:0,receipt:r}});
    assert.equal(count('partial_swap'),before);
    assert.ok(await field(tab,'recovery').isHidden());
    assert.equal(await saved(tab),null);
    const rows=await pairs(tab,'partialReceipt'),ok=r.status===2;
    includes(rows,{...labels,Expiry:utc(r.deadline_ns),'Request key':r.sell_key,'Buy request key':r.buy_key,
      ...(ok?{...settled,Sold:'0.16700034 ICP',Received:'0.5 ckSOL','Sale fill IDs':'#1','Purchase fill IDs':'#2'}:
        {Sold:'0 ICP',Received:'0 ckSOL','Unused source':'1 ICP',Surplus:'0 ckUSDC',
          'Sale fee':'0 ckUSDC','Purchase fee':'0 ckUSDC'})});
    assert.match(await read(tab,'status'),ok?/Partial swap settled/:/Partial swap killed/);
    if(!ok)assert.match(await read(tab,'partialResult'),/Insufficient depth or sale proceeds/);
  }
  try{
    const page=await open(320),other=await open(1280);
    // Exact consent keeps its original quantities, two keys and atomic promise.
    assert.ok(!await field(page,'partialDetail').evaluate(n=>n.open));
    await expand(page,'swapDetail');
    await field(page,'target').selectOption('4');
    for(const [id,value] of Object.entries({sellAmount:'0.1',floor:'300',buyAmount:'0.1',ceiling:'100'}))
      await fill(page,id,value);
    await click(page,'reviewSwap');
    const exact=await pairs(page,'terms');
    includes(exact,{'Sell exactly':'0.1 ICP','Buy exactly':'0.1 ckSOL','Existing ckUSDC at risk':'0 ckUSDC'});
    assert.match(await read(page,'explain'),/fill-or-kill/i);
    fresh(exact['Request key']);fresh(exact['Buy request key']);
    await click(page,'back');
    await click(page,'swapHeading');

    await quote(page,2);await quote(page,3);
    const input=await quote(page);
    await review(page,input);await click(page,'back');
    const accepted=await review(page,input);
    const competitor=await review(other,await quote(other));
    assert.equal(requests('partial').length,0);
    await wallet(10_000_000n,200_000_000n,0n);
    const paid=await lose(page,accepted,0);
    await pending(other,accepted);
    // A delayed click on the second tab's dismissed review must do nothing.
    await field(other,'confirm').evaluate(button=>button.click());
    assert.deepEqual(requests('partial'),[accepted]);
    assert.equal((await call(alice,'partial_status',BigInt(competitor.key))).code,8);
    await wallet(10_000_002n,183_299_966n,500_000_000n);
    await select(other,'Bo');
    const privateText=await other.locator('body').textContent();
    for(const secret of [alice.toText(),accepted.key,accepted.buyKey,competitor.key,competitor.buyKey])
      assert.ok(!privateText.includes(secret),'Alice details survived an identity switch');
    assert.ok(await field(other,'recovery').isHidden());
    await fill(other,'partialKey',accepted.key);await click(other,'partialLookup');await ready(other);
    assert.deepEqual(last('partialStatus'),{item:{type:'partialStatus',user:'Bo',key:accepted.key},
      data:{code:8,receipt:null}});
    assert.match(await read(other,'status'),/No partial swap receipt yet/);
    await recover(page,paid);
    await wallet(10_000_002n,183_299_966n,500_000_000n);

    // Replenish the ask for review, cancel it before execution, and restore
    // it after the lost reply. Recovery must read the old killed decision.
    await ask(103n);
    const stale=await review(page,await quote(page,0,true));
    const bid=await order(101n);
    assert.equal(await call(bo,'cancel',103n),0);
    const killed=await lose(page,stale,1);
    assert.deepEqual(await order(101n),bid);
    await wallet(10_000_002n,183_299_966n,500_000_000n);
    await ask(104n);
    const restored=await order(104n);
    await page.reload();
    await page.waitForFunction(()=>!document.querySelector('#public').hidden&&!document.querySelector('#user').value);
    await select(page,'Alice');
    await pending(page,stale);
    await recover(page,killed);
    assert.deepEqual(requests('partial'),[accepted,stale]);
    assert.deepEqual(await order(101n),bid);
    assert.deepEqual(await order(104n),restored);
    await wallet(10_000_002n,183_299_966n,500_000_000n);
    assert.equal(requests('direct').length,0);
    assert.equal(requests('directQuote').length,0);

    // A sale to cash is a separate choice. No amount, minimum or key from
    // either leg may silently authorize it, even with live liquidity again.
    await expand(page,'partialDetail');
    await click(page,'partialSale');
    assert.ok(await field(page,'directDetail').evaluate(n=>n.open));
    assert.equal(await field(page,'directSide').inputValue(),'1');
    assert.equal(await field(page,'directMode').inputValue(),'exact');
    for(const id of ['directInput','directMinimum'])assert.equal(await field(page,id).inputValue(),'');
    assert.ok(await field(page,'reviewDirect').isDisabled());
    assert.equal(requests('directQuote').length,0);
    await fill(page,'directInput','0.1');await fill(page,'directLimit','300');await fill(page,'directMinimum','29.97');
    await click(page,'directQuote');
    await page.waitForFunction(()=>!document.querySelector('#reviewDirect').disabled);
    await click(page,'reviewDirect');
    const rows=await pairs(page,'terms'),key=rows['Request key'];
    fresh(key);
    includes(rows,{Execution:'Sell · Exact','Sell up to':'0.1 ICP','Minimum output':'29.97 ckUSDC',
      'Expected receipt':'29.97 ckUSDC','Taker fee':'0.03 ckUSDC','Account · Alice':alice.toText()});
    const quoteSale=last('directQuote').item;
    assert.deepEqual(quoteSale,{type:'directQuote',user:'Alice',asset:3,side:1,exact:true,
      input:'10000000',limit:sale.price,minimum:'29970000',deadline:quoteSale.deadline});
    assert.equal(requests('direct').length,0);
    await click(page,'confirm');await ready(page);
    const direct=last('direct').data.receipt;
    assert.deepEqual(requests('direct'),[{...quoteSale,type:'direct',key}]);
    includes(direct,{status:2,key,spent:'10000000',received:'29970000',fee:'30000',first_fill:'3',last_fill:'3'});
    await wallet(39_970_002n,173_299_966n,500_000_000n);
    assert.deepEqual(await order(104n),restored);
    const counts=await activity(page,paid,killed,direct);
    const audit=await ctx.call(ctx.baseline,'reserves',0);
    assert.deepEqual([audit.valid,audit.exact,audit.actual,audit.liabilities,audit.fees],
      [true,true,1_010_000_000n,1_010_000_000n,195_150n]);
    assert.deepEqual(await blocks(),initial);
    assert.deepEqual(errors,[]);
    assert.deepEqual([requests('swap').length,requests('partial').length,requests('partialStatus').length,
      requests('directQuote').length,requests('direct').length],[0,2,3,1,1]);
    assert.deepEqual(['cross_swap','partial_quote','partial_swap','partial_status','direct_swap'].map(count),[0,5,2,5,1]);
    const result={journey:'T-09',widths,tabs:context.pages().length,exactReview:true,
      quoteReasons:replies.filter(r=>r.item.type==='partialQuote').map(r=>r.data.receipt.reason),
      statuses:lost.map(r=>r.data.receipt.status),reasons:lost.map(r=>r.data.receipt.reason),
      lostReplies:lost.length,pairedSends:count('partial_swap'),ownerIsolation:true,sold:paid.sold,
      received:paid.received,unused:String(BigInt(paid.requested)-BigInt(paid.sold)),surplus:paid.residual,
      standaloneSales:count('direct_swap'),...counts,fees:String(audit.fees),unchangedLedgers:initial.length};
    console.log(JSON.stringify(result));
    return result;
  }finally{await browser.close();}
}
