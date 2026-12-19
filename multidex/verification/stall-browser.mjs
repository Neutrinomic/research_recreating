// T-03. No valid reference, a FOK with sufficient depth, then a limit at
// 12. A prior 10 reference permits 10.15 but excludes the next ask at 10.21.
// The customer recovers the first fill and closes the 10.20 remainder by ID.
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {createRequire} from 'node:module';
import {connect,route} from '../exchange/test/desk.mjs';
import {alice,bo,identity,checkReceipt} from '../exchange/test/ledgers.mjs';

export const args=()=>[null];
const P=100_000_000n,submitted=12n*P,effective=1_020_000_000n;
const prices={'Submitted limit':'12 ckUSDC','Effective limit':'10.2 ckUSDC'};
function expect(row,fields){
  for(const [name,value] of Object.entries(fields))assert.deepEqual(row[name],value,name);
}

export async function seed(ctx){
  const {baseline,canisterId,pic}=ctx;
  const as=(who,...args)=>ctx.callAs(who,baseline,...args);
  const admin=(...args)=>ctx.call(baseline,...args);
  const calls=[],ingress=[],lost=[],errors=[];
  const desk=await connect({...ctx,callAs(who,api,method,...args){
    if(['stage_stall_limit','stage_stall_fok','stage_limit','stage_fok','settle_stages',
      'order','cancel','cancel_order','cancel_stage','cancel_orders','cancel_released'].includes(method))
      ingress.push([who.toText(),method,...args]);
    return ctx.callAs(who,api,method,...args);
  }});
  const [usd,btc]=desk.peers;
  const blocks=()=>Promise.all(desk.peers.map(p=>p.blocks()));
  const publishers=Array.from({length:9},(_,i)=>identity(40+i));
  assert.equal(await admin('configure_prices',1n,publishers.map(w=>w.toUint8Array())),0);
  for(const [from,p,amount] of [[alice,usd,250n*usd.unit],[bo,btc,2n*btc.unit]]){
    const key=91n,block=await p.push(from,amount,key);
    await checkReceipt(p,block,{from,to:canisterId,amount,key,pull:false});
    assert.equal(await as(from,'claim_push',p.asset,amount,key,block),0);
  }
  assert.equal(await as(bo,'order',1,92n,1,P,1_015_000_000n,0,0n),0);
  assert.equal(await as(bo,'order',1,93n,1,P,1_021_000_000n,0,0n),0);
  const original=await blocks();
  const assets=async(who,cash,hold,base,reserved=0n)=>{
    const wallet=await as(who,'wallet');
    assert.deepEqual(wallet.assets.map(a=>[a.free,a.held,a.locked]),
      [[cash,hold,0n],[base,reserved,0n],...desk.peers.slice(2).map(()=>[0n,0n,0n])]);
  };
  const receipt=item=>as(alice,'stage_status',BigInt(item.key));
  async function stall(count){
    await pic.advanceTime(15_001);await pic.tick();
    for(let i=0;i<count;i++)assert.equal(await as(bo,'settle_stages'),0);
  }
  const chromium=createRequire(import.meta.url)(process.env.PLAYWRIGHT_PATH||'playwright-core').chromium;
  const browser=await chromium.launch({executablePath:process.env.CHROMIUM_PATH,
    args:['--disable-dev-shm-usage','--disable-background-networking']});
  const page=await browser.newPage({viewport:{width:320,height:568}});
  const origin='http://127.0.0.1:4174',slot='icrc-desk.'+desk.session+'.Alice';
  page.setDefaultTimeout(12_000);
  page.on('pageerror',e=>errors.push(e.message));
  await page.addInitScript(()=>{
    // Keep request keys distinct from public IDs and above MAX_SAFE_INTEGER.
    const original=crypto.getRandomValues.bind(crypto);
    let key=9_007_199_254_740_993n;
    crypto.getRandomValues=buf=>buf instanceof BigUint64Array&&buf.length===1?buf.fill(key++):original(buf);
  });
  let substitute=false,mismatches=0;
  await page.route('**/*',async r=>{
    const req=r.request(),url=new URL(req.url());
    if(url.origin!==origin)return r.abort();
    const item=req.postDataJSON();
    const reply=await route(desk,origin,{method:req.method(),headers:req.headers(),url:req.url(),body:req.postData()});
    if(reply.status!==200&&url.pathname!=='/favicon.ico')errors.push(url.pathname+' '+reply.status);
    if(item&&reply.status===200){
      const data=JSON.parse(reply.body);
      calls.push({item,data});
      if((item.type==='stage'&&item.amount===String(2n*P))||item.type==='cancelReleased'){
        // Only the reply is lost. Both writes have returned from PocketIC.
        lost.push(item.type);
        return r.abort();
      }
      if(item.type==='stageStatus'&&substitute){
        // The returned mark and ticket are consistent with one another
        // but do not match the reviewed, now closed, 10.20 order.
        const altered=structuredClone(data);
        altered.receipt.mark='1100000000';
        altered.receipt.order.price='1122000000';
        reply.body=JSON.stringify(altered);
        substitute=false;mismatches++;
      }
    }
    await r.fulfill(reply);
  });
  const field=id=>page.locator('#'+id),click=id=>field(id).click(),text=id=>field(id).innerText();
  const terms=id=>page.locator('#'+id+' dt').evaluateAll(nodes=>
    Object.fromEntries(nodes.map(el=>[el.textContent,el.nextElementSibling.textContent])));
  const ready=()=>page.waitForFunction(()=>!document.querySelector('#desk').hidden&&!document.querySelector('#refresh').disabled);
  const action=async id=>{await click(id);await ready();};
  const last=type=>calls.findLast(r=>r.item.type===type);
  const pending=(suffix='')=>page.evaluate(k=>JSON.parse(localStorage.getItem(k)),slot+suffix);
  async function select(){
    await field('user').selectOption('Alice');await ready();
  }
  async function reload(){
    await page.reload();await select();
    assert.ok(await field('recovery').isVisible());
  }
  async function refresh(){
    if(!await field('stageDetail').evaluate(el=>el.open))await page.locator('#stageDetail > summary').click();
    await click('stageRefresh');
    await page.waitForFunction(()=>!document.querySelector('#stageRefresh').disabled);
    assert.equal(await text('stageNotice'),'');
  }
  async function confirm(){
    await page.waitForFunction(()=>document.activeElement?.id==='back');
    await page.keyboard.press('Tab');
    await page.waitForFunction(()=>document.activeElement?.id==='confirm');
    await page.keyboard.press('Enter');
    await field('review').waitFor({state:'hidden'});await ready();
  }
  async function submit(policy,quantity){
    await refresh();
    assert.equal(await field('stageDuration').inputValue(),'15');
    assert.equal(await field('stagePolicy').inputValue(),'fok');
    const limit=policy==='limit',before=ingress.length;
    await field('stagePolicy').selectOption(policy);
    await field('stageAmount').fill(String(quantity));
    await field('stageLimit').fill('12');
    if(!before){
      // Backing out of a legacy review grants no extended authorization.
      await click('reviewStage');
      await field('review').waitFor({state:'visible'});
      assert.equal((await terms('terms'))['At 15 seconds'],undefined);
      await click('back');
      await field('review').waitFor({state:'hidden'});
      assert.equal(await pending(),null);
    }
    await field('stageDuration').selectOption('30');
    await click('reviewStage');await field('review').waitFor({state:'visible'});
    const review=await terms('terms'),key=review['Request key'];
    const deadline=String(BigInt(last('prices').data.mark.now_ns)+30_000_000_000n);
    assert.ok(BigInt(key)>BigInt(Number.MAX_SAFE_INTEGER));
    expect(review,{'Account · Alice':alice.toText(),Exchange:canisterId.toText(),
      'Pricing epoch':'1','Deadline in IC nanoseconds':deadline,Market:'ckBTC / ckUSDC',
      'Maximum price':'12 ckUSDC',Reserved:quantity===1?'12.012 ckUSDC':'24.024 ckUSDC'});
    assert.match(review['At 15 seconds'],limit?/customer orders only.*102%.*180 seconds.*refund/i:/kill.*return.*without trading/i);
    assert.equal(await text('heading'),'Allow this order to use the stall policy?');
    assert.equal(await text('confirm'),limit?'Confirm staged limit':'Confirm staged FOK');
    assert.ok(await page.evaluate(()=>{
      const details=document.querySelector('#review .reviewDetails');
      const r=document.querySelector('#confirm').getBoundingClientRect();
      return details.scrollWidth<=details.clientWidth&&document.documentElement.scrollWidth<=innerWidth&&
        r.top>=0&&r.left>=0&&r.right<=innerWidth&&r.bottom<=innerHeight;
    }));
    assert.equal(ingress.length,before);
    await confirm();
    const {item,data}=last('stage'),amount=BigInt(quantity)*P;
    assert.deepEqual(item,{type:'stage',user:'Alice',asset:1,side:0,key,amount:String(amount),
      price:String(submitted),epoch:'1',deadline,stall:true,...(limit?{policy:'limit'}:{})});
    assert.equal(ingress.length,before+1);
    assert.deepEqual(ingress.at(-1),[alice.toText(),limit?'stage_stall_limit':'stage_stall_fok',
      1,BigInt(key),0,amount,submitted,1n,BigInt(deadline)]);
    assert.equal(data.code,0);
    expect(data.receipt,{status:limit?49:33,key,price:String(submitted),order_id:'0',deadline_ns:deadline});
    expect(await receipt(item),{status:limit?49:33,key:BigInt(key),order_id:0n,reserved:BigInt(quantity)*12_012_000n});
    if(quantity===2){
      assert.match(await text('status'),/Staged order unconfirmed/);
      assert.deepEqual(await pending(),item);
      assert.ok(await field('reviewStage').isDisabled());
    }else{
      assert.equal(await pending(),null);
      assert.equal(await field('stageDuration').inputValue(),'15');
    }
    return item;
  }
  async function refund(item,status,label){
    const r=await receipt(item);
    expect(r,{source:5,status,order_id:0n,mark:0n,round:0n,fee:0n,gross:0n,reserved:12_012_000n});
    assert.ok(r.created_ns+15_000_000_000n<=r.final_ns&&r.final_ns<r.deadline_ns);
    await field('stageKey').fill(item.key);
    await action('stageLookup');
    expect(await terms('stageReceipt'),{Status:label,'Request key':item.key,'Order ID':'—',
      Source:'Stall · No trade',Spent:'0 ckUSDC','Still held':'0 ckUSDC','Released reserve':'12.012 ckUSDC'});
    for(const id of ['stageCancel','stageCancelReleased'])assert.ok(await field(id).isHidden());
    return r.status;
  }
  async function history(noMark,fok,bid){
    await page.locator('#accountHistory > summary').click();
    await page.waitForFunction(()=>document.querySelector('#historyNotice')?.textContent.startsWith('Revision '));
    const [download]=await Promise.all([page.waitForEvent('download'),click('historyJSON')]);
    const exported=JSON.parse(await readFile(await download.path(),'utf8'));
    await download.delete();
    const stages=exported.filter(row=>row.type==='stage');
    assert.equal(stages.length,3);
    for(const [item,status] of [[noMark,'No valid reference'],[fok,'Killed'],[bid,'Cancelled']]){
      const row=stages.find(r=>r.key===item.key);
      expect(row,{stage_policy:'Stall allowed',status,price:'12',deadline_ns:item.deadline,still_held:'0',
        decision_source:item===bid?'Stall · Prior primary':'Stall · No trade',
        effective_limit:item===bid?'10.2':'',reserved:item===bid?'24.024':'12.012',
        order_id:item===bid?'3':'0',fee_state:item===bid?'See fills':'Not charged'});
    }
    const fills=exported.filter(row=>row.type==='fill');
    assert.equal(fills.length,1);
    expect(fills[0],{key:bid.key,amount:'1',price:'10.15',gross:'10.15',fee:'0.01015',status:'Filled'});
  }
  try{
    await page.goto(origin+'/#markets/ckBTC-ckUSDC');
    await select();
    const noMark=await submit('limit',1);
    await assets(alice,237_988_000n,12_012_000n,0n);
    await stall(1);
    const refundStatuses=[await refund(noMark,57,'No valid reference')];
    await assets(alice,250_000_000n,0n,0n);
    await assets(bo,0n,0n,0n,2n*P);
    assert.equal(await admin('begin_prices',1,1n,1n),0);
    for(let i=0;i<5;i++)assert.equal(await as(publishers[i],'report_price',1,1n,1n,i,10n*P),0);
    const mark=await as(bo,'market_mark',1);
    expect(mark,{source:1,published:1n,price:10n*P});
    await pic.advanceTime(1000);await pic.tick();
    const fok=await submit('fok',1);
    await page.setViewportSize({width:1280,height:940});
    const bid=await submit('limit',2);
    assert.equal(new Set([noMark.key,fok.key,bid.key]).size,3);
    const held=await receipt(bid);
    assert.ok(mark.dispatch_ns<(await receipt(fok)).created_ns&&mark.dispatch_ns<held.created_ns);
    await assets(alice,213_964_000n,36_036_000n,0n);
    // Neither a retry nor a changed policy may trigger a second submit.
    const {stall:permission,...legacy}=bid;
    assert.equal(permission,true);
    assert.deepEqual(await desk.run(legacy),{code:10,receipt:null});
    assert.equal((await desk.run(bid)).receipt.status,49);
    assert.deepEqual(await receipt(bid),held);
    await stall(2);
    await reload();
    assert.deepEqual(await pending(),bid);
    await action('check');
    assert.deepEqual(last('stageStatus').item,{type:'stageStatus',user:'Alice',key:bid.key});
    assert.equal(await pending(),null);
    assert.ok(await field('recovery').isHidden());
    const decision=await receipt(bid);
    expect(decision,{status:50,order_id:3n,source:3,price:submitted,amount:2n*P,
      round:1n,mark:mark.price,dispatch_ns:mark.dispatch_ns,observed_ns:mark.observed_ns,applied_ns:mark.applied_ns,
      created_ns:held.created_ns,deadline_ns:held.deadline_ns,reserved:24_024_000n,gross:10_150_000n,fee:10_150n});
    assert.ok(held.created_ns+15_000_000_000n<=decision.final_ns&&decision.final_ns<held.deadline_ns);
    const live=last('stageStatus').data.receipt.order;
    expect(live,{key:bid.key,id:'3',price:String(effective),filled:String(P),remaining:String(P),
      status:1,held:'10210200',gross:'10150000',fee:'10150',deadline_ns:bid.deadline});
    expect(await terms('stageReceipt'),{...prices,Status:'Partially filled',Source:'Stall · Prior primary',
      'Order ID':'#3','Request key':bid.key,'Still held':'10.2102 ckUSDC','Released reserve':'3.65365 ckUSDC',
      Spent:'10.16015 ckUSDC',Received:'1 ckBTC','Total fee':'0.01015 ckUSDC'});
    await assets(alice,229_629_650n,10_210_200n,P);
    await assets(bo,10_144_925n,0n,0n,P);
    await click('stageCancelReleased');
    expect(await terms('terms'),{...prices,'Order ID':'#3','Request key':bid.key,Reserved:'10.2102 ckUSDC',
      Filled:'1 ckBTC',Remaining:'1 ckBTC','Deadline in IC nanoseconds':bid.deadline});
    assert.equal(await text('confirm'),'Cancel remainder by ID');
    assert.equal(ingress.length,3);
    await confirm();
    const cancel={type:'cancelReleased',user:'Alice',key:bid.key,orderId:'3'};
    assert.deepEqual(last('cancelReleased').item,cancel);
    assert.equal(last('cancelReleased').data.code,0);
    assert.match(await text('status'),/cancellation unconfirmed/i);
    const [marker]=await pending('.cancellations');
    expect(marker,{...cancel,stall:true,effective:String(effective),price:String(submitted),
      remaining:String(P),held:live.held,deadline:bid.deadline});
    await reload();
    substitute=true;
    await action('check');
    assert.equal(mismatches,1);
    assert.match(await text('status'),/mismatched staged order/i);
    assert.deepEqual(await pending('.cancellations'),[marker]);
    await action('check');
    assert.equal(await pending('.cancellations'),null);
    expect(await terms('stageReceipt'),{...prices,Status:'Cancelled','Order ID':'#3',
      'Still held':'0 ckUSDC','Returned on close':'10.2102 ckUSDC','Released reserve':'13.86385 ckUSDC',
      Spent:'10.16015 ckUSDC',Received:'1 ckBTC','Total fee':'0.01015 ckUSDC'});
    assert.deepEqual(last('stageStatus').data.receipt.order,{...live,status:3,held:'0'});
    assert.deepEqual(await receipt(bid),decision);
    refundStatuses.push(await refund(fok,35,'Killed'));
    await history(noMark,fok,bid);

    await assets(alice,239_839_850n,0n,P);
    await assets(bo,10_144_925n,0n,0n,P);
    const state=await as(bo,'book',1);
    assert.equal(state.fills.length,1);
    expect(state.orders.find(o=>o.key===93n),{id:2n,status:1,filled:0n,price:1_021_000_000n,held:P});
    const audit=await admin('reserves',0);
    expect(audit,{valid:true,exact:true,actual:250_000_000n,liabilities:250_000_000n,fees:15_225n});
    assert.equal(original.length,5);
    assert.deepEqual(await blocks(),original);
    assert.deepEqual(lost,['stage','cancelReleased']);
    assert.deepEqual(ingress.map(r=>r[1]),['stage_stall_limit','stage_stall_fok','stage_stall_limit','cancel_released']);
    assert.deepEqual(ingress.at(-1),[alice.toText(),'cancel_released',3n]);
    assert.deepEqual(errors,[]);
    const result={journey:'T-03',submissions:ingress.length-1,lostReplies:lost.length,
      mismatchedReceipts:mismatches,cancellations:ingress.filter(r=>r[1]==='cancel_released').length,
      refundStatuses,submitted:String(decision.price),effective:live.price,held:live.held,
      cash:'239839850',base:String(P),fees:String(audit.fees),unchangedLedgers:original.length};
    console.log(JSON.stringify(result));
    return result;
  }finally{await browser.close();}
}
