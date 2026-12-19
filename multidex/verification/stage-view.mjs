// P-03. A real, funded staged FOK in a fresh local desk. The two price
// rounds publish the same indication. Only the later dispatch can release it.
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {connect,route} from '../exchange/test/desk.mjs';
import {alice,bo,identity,checkReceipt} from '../exchange/test/ledgers.mjs';

export const args=()=>[null];
const SECOND=1_000_000_000n,P=100_000_000n;
const utc=ns=>new Date(Number(BigInt(ns)/1_000_000n)).toISOString().replace('T',' ').replace('Z',' UTC');
const plain=row=>JSON.parse(JSON.stringify(row,(_,v)=>typeof v==='bigint'?String(v):v));
function includes(actual,expected){
  for(const [name,value] of Object.entries(expected))assert.equal(actual[name],value,name);
}
const cells=rows=>rows.evaluateAll(nodes=>nodes.map(row=>Array.from(row.children,field=>{
  const copy=field.cloneNode(true);
  copy.querySelector('.mobileCaption')?.remove();
  return copy.textContent.trim();
})));

export async function seed(ctx){
  const wire=[];
  const desk=await connect({...ctx,callAs:(who,api,method,...args)=>{
    wire.push(method);
    return ctx.callAs(who,api,method,...args);
  }});
  const [usd,btc]=desk.peers;
  const call=(who,...args)=>ctx.callAs(who,ctx.baseline,...args);
  const admin=(...args)=>ctx.call(ctx.baseline,...args);
  const advance=async ms=>{await ctx.pic.advanceTime(ms);await ctx.pic.tick(3);};
  const blocks=()=>Promise.all(desk.peers.map(p=>p.blocks()));
  const book=who=>call(who,'book',1);
  const receipt=key=>call(alice,'stage_status',BigInt(key));
  const settle=async()=>assert.equal(await call(bo,'settle_stages'),0);
  const mark=()=>call(bo,'market_mark',1);
  const reporters=Array.from({length:9},(_,i)=>identity(40+i));
  const begin=async round=>assert.equal(await admin('begin_prices',1,1n,round),0);
  async function publish(round){
    for(let i=0;i<5;i++)
      assert.equal(await call(reporters[i],'report_price',1,1n,round,i,120n*P),0);
    const m=await mark();
    assert.deepEqual([m.published,m.source,m.price],[round,1,120n*P]);
    await settle();
    return m;
  }
  for(const [who,p,amount] of [[alice,usd,100n*usd.unit],[bo,btc,2n*btc.unit]]){
    const key=91n,block=await p.push(who,amount,key);
    await checkReceipt(p,block,{from:who,to:ctx.canisterId,amount,key,pull:false});
    assert.equal(await call(who,'claim_push',p.asset,amount,key,block),0);
  }
  assert.equal(await admin('configure_prices',1n,reporters.map(p=>p.toUint8Array())),0);
  assert.equal(await call(bo,'order',1,101n,1,btc.unit,95n*P,0,0n),0);
  const initial=await blocks();
  async function balances(filled,held){
    const buyer=await call(alice,'wallet'),seller=await call(bo,'wallet');
    const assets=w=>w.assets.map(a=>[a.free,a.held,a.locked]);
    const empty=Array(3).fill([0n,0n,0n]);
    assert.deepEqual(assets(buyer),[[(filled?80_981_000n:100_000_000n)-held,held,0n],
      [filled?20_000_000n:0n,0n,0n],...empty]);
    assert.deepEqual(assets(seller),[[filled?18_990_500n:0n,0n,0n],
      [btc.unit,filled?80_000_000n:btc.unit,0n],...empty]);
    const market=await book(alice);
    assert.deepEqual(market.asks.map(r=>[r.price,r.amount]),[[95n*P,filled?80_000_000n:btc.unit]]);
    assert.deepEqual([market.bids.length,market.orders.length,market.fills.length],filled?[0,1,1]:[0,0,0]);
    return buyer.assets;
  }
  await balances(false,0n);

  const chromium=createRequire(import.meta.url)(process.env.PLAYWRIGHT_PATH||'playwright-core').chromium;
  const browser=await chromium.launch({executablePath:process.env.CHROMIUM_PATH,
    args:['--disable-dev-shm-usage','--disable-background-networking']});
  const page=await browser.newPage({viewport:{width:320,height:568}});
  await page.clock.install();
  page.setDefaultTimeout(12_000);
  const origin='http://127.0.0.1:4174',calls=[],replies=[],errors=[],widths=[],cancelCodes=[],keys=new Set();
  const field=id=>page.locator('#'+id),click=id=>field(id).click(),text=id=>field(id).innerText();
  const terms=id=>page.locator('#'+id+' dt').evaluateAll(nodes=>
    Object.fromEntries(nodes.map(n=>[n.textContent,n.nextElementSibling.textContent])));
  const requests=type=>calls.filter(i=>i.type===type);
  const last=type=>replies.findLast(r=>r.item.type===type);
  const ready=()=>page.waitForFunction(()=>!document.querySelector('#refresh').disabled&&!document.querySelector('#desk').hidden);
  const guest=()=>page.waitForFunction(()=>!document.querySelector('#public').hidden&&!document.querySelector('#user').value);
  const action=async id=>{await click(id);await ready();};
  const identify=async user=>{await field('user').selectOption(user);await ready();};
  const open=async()=>{
    if(!await field('stageDetail').evaluate(n=>n.open))await page.locator('#stageDetail > summary').click();
  };
  let lose=false,lost=0;
  page.on('pageerror',error=>errors.push(error.message));
  await page.route('**/*',async interception=>{
    const req=interception.request(),url=new URL(req.url());
    if(url.origin!==origin)return interception.abort();
    const item=req.postDataJSON();
    if(item)calls.push(item);
    const reply=await route(desk,origin,{method:req.method(),headers:req.headers(),url:req.url(),body:req.postData()});
    if(reply.status!==200&&url.pathname!=='/favicon.ico')errors.push(url.pathname+' '+reply.status);
    if(item?.type.startsWith('stage')||item?.type==='prices')replies.push({item,data:JSON.parse(reply.body)});
    if(lose&&item?.type==='stage'){
      lose=false;lost++;
      return interception.abort();
    }
    await interception.fulfill(reply);
  });
  async function refresh(){
    await open();
    const n=requests('stagePage').length;
    await click('stageRefresh');
    await page.waitForFunction(()=>!document.querySelector('#stageRefresh').disabled);
    assert.equal(requests('stagePage').length,n+1);
    const {item,data}=last('stagePage');
    assert.deepEqual(item,{type:'stagePage',user:'Alice',before:'0'});
    assert.deepEqual([data.code,data.next],[0,'0']);
    assert.equal(last('prices').data.mark.epoch,'1');
    return data.rows;
  }
  async function review(amount,duration,after){
    await open();
    await field('stageSide').selectOption('0');
    await field('stageAmount').fill(amount);
    await field('stageLimit').fill('100');
    await field('stageDuration').selectOption(String(duration));
    const prior=requests('prices').length;
    await click('reviewStage');
    await field('review').waitFor();
    assert.equal(requests('prices').length,prior+1);
    const snapshot=last('prices').data.mark;
    const deadline=String(BigInt(snapshot.now_ns)+BigInt(duration)*SECOND);
    const rows=await terms('terms'),key=rows['Request key'],large=amount==='0.2';
    assert.match(key,/^[1-9]\d*$/);
    assert.ok(!keys.has(key));keys.add(key);
    includes(rows,{Market:'ckBTC / ckUSDC',Execution:'Buy · Staged FOK','Exact quantity':amount+' ckBTC',
      'Base atoms':large?'20000000':'10000000','Deadline in IC nanoseconds':deadline,
      'Maximum price':'100 ckUSDC',Reserved:(large?'20.02':'10.01')+' ckUSDC',
      'Maximum fee':(large?'0.02':'0.01')+' ckUSDC','Free after reservation':after+' ckUSDC',
      'Pricing epoch':'1',Expiry:utc(deadline),'Account · Alice':alice.toText(),Exchange:ctx.canisterId.toText()});
    const explanation=(await text('explain'))+' '+(await text('terms'));
    for(const pattern of [/test USD report controls timing only/i,/round must start after acceptance/i,
      /3 seconds|three seconds/i,/active|in flight/i,/live ckUSDC book within your limit/i,
      /No conversion or guaranteed fill/i,/deadline stops execution/i,/keep funds reserved longer/i])
      assert.match(explanation,pattern);
    const width=page.viewportSize().width;
    assert.ok(await page.evaluate(()=>{
      const body=document.querySelector('#review .reviewDetails');
      const rect=document.querySelector('#confirm').getBoundingClientRect();
      return document.documentElement.scrollWidth<=innerWidth&&body.scrollWidth<=body.clientWidth&&
        rect.left>=0&&rect.top>=0&&rect.right<=innerWidth&&rect.bottom<=innerHeight;
    }),'Review must fit '+width+'px');
    if(!widths.includes(width))widths.push(width);
    return {type:'stage',user:'Alice',key,asset:1,side:0,amount:large?'20000000':'10000000',
      price:'10000000000',epoch:'1',deadline};
  }
  async function submit(command,drop){
    const prior=requests('stage').length;
    lose=drop;
    await action('confirm');
    assert.equal(requests('stage').length,prior+1);
    const {item,data}=last('stage');
    assert.deepEqual(item,command);
    assert.equal(data.code,0);
    const r=data.receipt;
    includes(r,{code:0,key:item.key,asset:1,side:0,epoch:item.epoch,deadline_ns:item.deadline,price:item.price,
      amount:item.amount,status:1,order_id:'0',final_ns:'0',gross:'0',fee:'0',
      reserved:item.amount==='20000000'?'20020000':'10010000'});
    assert.deepEqual(plain(await receipt(item.key)),r);
    if(drop){
      assert.match(await text('status'),/Staged order unconfirmed/);
      assert.ok((await text('pending')).includes(item.key));
      for(const id of ['reviewStage','reviewOrder','reviewTransfer'])assert.ok(await field(id).isDisabled());
    }else assert.match(await text('status'),/Staged order held/);
    return r;
  }
  async function lookup(r,status,recover=false){
    const prior=requests('stage').length;
    if(recover){
      assert.ok((await text('pending')).includes(r.key));
      await action('check');
    }else{
      await open();
      await field('stageKey').fill(r.key);await action('stageLookup');
    }
    assert.equal(requests('stage').length,prior);
    const {item,data}=last('stageStatus');
    assert.deepEqual(item,{type:'stageStatus',user:'Alice',key:r.key});
    assert.deepEqual(data,{code:0,receipt:r,replacement:false});
    assert.ok(await field('recovery').isHidden());
    assert.match(await text('status'),new RegExp('Staged order '+status.toLowerCase()));
    const rows=await terms('stageReceipt');
    includes(rows,{Status:status,'Pricing epoch':'1','Request key':r.key,Expiry:utc(r.deadline_ns),
      Reserved:r.reserved==='20020000'?'20.02 ckUSDC':'10.01 ckUSDC',
      'Still held':r.status===1?'20.02 ckUSDC':'0 ckUSDC',
      'Released reserve':r.status===1?'0 ckUSDC':r.status===2?'1.001 ckUSDC':'10.01 ckUSDC',
      Spent:r.status===2?'19.019 ckUSDC':'0 ckUSDC',Received:r.status===2?'0.2 ckBTC':'0 ckBTC',
      'Order ID':r.order_id==='0'?'—':'#'+r.order_id,Gross:r.status===2?'19 ckUSDC':'0 ckUSDC',
      'Taker fee':r.status===2?'0.019 ckUSDC':'0 ckUSDC'});
    if(r.status===1)assert.equal(rows['Earliest cancellation'],utc(BigInt(r.created_ns)+3n*SECOND));
    const balances=await cells(page.locator('#positions .datarow:not(.head)'));
    assert.deepEqual(balances[0],['ckUSDC',r.status===1?'79.98':'80.981',r.status===1?'20.02':'0','0']);
    assert.deepEqual(balances[1],['ckBTC',r.status===1?'0':'0.2','0','0']);
    return rows;
  }
  async function cancel(key,code){
    await open();await click('stageCancel');
    const prior=await receipt(key);
    includes(await terms('terms'),{'Request key':key,Market:'ckBTC / ckUSDC',Expiry:utc(prior.deadline_ns),
      Reserved:prior.reserved===20_020_000n?'20.02 ckUSDC':'10.01 ckUSDC',
      'Earliest cancellation':utc(prior.created_ns+3n*SECOND)});
    await action('confirm');
    const {item,data}=last('stageCancel');
    assert.deepEqual(item,{type:'stageCancel',user:'Alice',key});
    assert.equal(data.code,code);
    assert.equal(data.receipt.key,key);
    cancelCodes.push(data.code);
    assert.match(await text('status'),code?/Cancellation blocked/:/Staged order cancelled/);
    return data.receipt;
  }
  try{
    await page.goto(origin+'/#markets/ckBTC-ckUSDC');
    await identify('Alice');
    assert.deepEqual(await refresh(),[]);
    // Only the browser clock moves here. Stale consent must stop locally.
    const stale=await review('0.2',5,'79.98');
    await page.clock.fastForward(6000);await action('confirm');
    assert.match(await text('status'),/Review expired/);
    assert.deepEqual(requests('stage'),[]);
    assert.equal((await receipt(stale.key)).code,8);
    await balances(false,0n);
    await action('refresh');await refresh();

    // Dispatch while the review is open. Application occurs after parking.
    const first=await review('0.2',15,'79.98');
    await begin(1n);
    const held=await submit(first,true);
    const early=await call(alice,'cancel_stage',BigInt(first.key));
    assert.equal(early,14);cancelCodes.push(early);
    const old=await publish(1n);
    assert.ok(old.dispatch_ns<BigInt(held.created_ns)&&BigInt(held.created_ns)<old.applied_ns);
    assert.ok(old.applied_ns<BigInt(held.created_ns)+3n*SECOND);
    assert.deepEqual(plain(await receipt(first.key)),held);
    await balances(false,20_020_000n);

    await page.reload();await guest();
    assert.ok(!(await page.locator('body').textContent()).includes(first.key));
    await identify('Alice');
    await lookup(held,'Held',true);
    await balances(false,20_020_000n);
    assert.deepEqual(await refresh(),[held]);
    assert.ok((await text('stageRows')).includes(first.key));

    // The commitment has elapsed but this strictly later round is active.
    await advance(3100);await begin(2n);
    const active=await mark();
    assert.deepEqual([...active.active],[2n]);
    assert.ok(active.now_ns>=BigInt(held.created_ns)+3n*SECOND&&active.now_ns<BigInt(first.deadline));
    assert.deepEqual(await cancel(first.key,14),held);
    await balances(false,20_020_000n);
    const fresh=await publish(2n);
    const paid=plain(await receipt(first.key));
    includes(paid,{status:2,key:first.key,created_ns:held.created_ns,deadline_ns:first.deadline,
      order_id:'2',reserved:held.reserved,amount:first.amount,price:first.price,gross:'19000000',fee:'19000',
      source:1,mark:'12000000000',round:'2',dispatch_ns:String(fresh.dispatch_ns),
      observed_ns:String(fresh.observed_ns),applied_ns:String(fresh.applied_ns)});
    assert.ok(BigInt(paid.created_ns)<fresh.dispatch_ns&&fresh.dispatch_ns<=fresh.applied_ns&&
      fresh.applied_ns<=BigInt(paid.final_ns)&&BigInt(paid.final_ns)<BigInt(first.deadline));
    const details=await lookup(paid,'Filled');
    includes(details,{Round:'#2',Source:'Primary','Test indication':'120 USD',Dispatched:utc(paid.dispatch_ns),
      Observed:utc(paid.observed_ns),Applied:utc(paid.applied_ns),Finalized:utc(paid.final_ns)});
    const {orders:[ticket],fills:[fill]}=await book(alice);
    assert.deepEqual([ticket.id,ticket.key,ticket.status,ticket.kind,ticket.price,ticket.held],
      [2n,BigInt(first.key),2,2,100n*P,0n]);
    assert.deepEqual([fill.key,fill.amount,fill.price,fill.gross,fill.fee,fill.at_ns],
      [ticket.key,20_000_000n,95n*P,19_000_000n,19_000n,BigInt(paid.final_ns)]);
    await balances(true,0n);
    await click('account');await click('signOut');await guest();
    const publicText=await page.locator('body').textContent();
    for(const secret of [alice.toText(),first.key])assert.ok(!publicText.includes(secret));
    await identify('Bo');await open();
    assert.ok(!(await page.locator('body').textContent()).includes(first.key));
    await field('stageKey').fill(first.key);await action('stageLookup');
    assert.deepEqual(last('stageStatus'),{item:{type:'stageStatus',user:'Bo',key:first.key},data:{code:8,receipt:null}});

    await page.setViewportSize({width:1280,height:940});
    await identify('Alice');
    assert.deepEqual(await refresh(),[paid]);
    const second=await review('0.1',15,'70.971');
    await submit(second,false);
    await balances(true,10_010_000n);
    await advance(3100);
    const cancelled=await cancel(second.key,0);
    includes(cancelled,{status:4,reserved:'10010000',gross:'0',fee:'0',order_id:'0'});
    await lookup(cancelled,'Cancelled');
    await balances(true,0n);

    // Lost reply followed by expiry. Reconnection cannot submit the order
    // again, release it twice, or substitute an immediate trade.
    await refresh();
    const third=await review('0.1',5,'70.971');
    const expiring=await submit(third,true);
    await balances(true,10_010_000n);
    await advance(5500);await settle();
    const expired=plain(await receipt(third.key));
    includes(expired,{status:5,key:third.key,reserved:expiring.reserved,deadline_ns:third.deadline,
      gross:'0',fee:'0',order_id:'0',round:'0',mark:'0'});
    assert.ok(BigInt(expired.final_ns)>=BigInt(expired.deadline_ns));
    await page.reload();await guest();await identify('Alice');
    await lookup(expired,'Expired',true);
    assert.deepEqual(await refresh(),[expired,cancelled,paid]);
    const rows=await cells(page.locator('#stageRows .datarow:not(.head)'));
    assert.deepEqual(rows.map(row=>[row[0],row[4]]),[[third.key,'Expired'],[second.key,'Cancelled'],[first.key,'Filled']]);
    await settle();
    assert.deepEqual(plain(await receipt(first.key)),paid);
    const positions=await balances(true,0n);
    const audit=await admin('reserves',0);
    assert.deepEqual([audit.valid,audit.exact,audit.actual,audit.liabilities,audit.fees],
      [true,true,100_000_000n,100_000_000n,28_500n]);
    assert.deepEqual(requests('stage'),[first,second,third]);
    assert.deepEqual(wire.filter(m=>['stage_fok','cancel_stage','order','settle_stages'].includes(m)),
      ['stage_fok','cancel_stage','stage_fok','cancel_stage','stage_fok']);
    assert.deepEqual(await blocks(),initial);
    assert.deepEqual(errors,[]);
    const result={journey:'P-03',widths,staleBlocked:true,ownerIsolation:true,lostReplies:lost,
      submissions:requests('stage').length,cancelCodes,statuses:[paid.status,cancelled.status,expired.status],
      ignoredRound:String(old.published),releaseRound:paid.round,mark:paid.mark,reserved:held.reserved,
      expiryRefund:expired.reserved,gross:paid.gross,fee:paid.fee,cash:String(positions[0].free),
      base:String(positions[1].free),unchangedLedgers:initial.length};
    console.log(JSON.stringify(result));
    return result;
  }finally{await browser.close();}
}
