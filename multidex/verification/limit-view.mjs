// T-01. Use the same key for two local customers. Alice consents to a
// resting remainder. Bo keeps the default FOK policy. Lose Alice's browser
// replies only after each corresponding update has returned from PocketIC.
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {createRequire} from 'node:module';
import {connect,route} from '../exchange/test/desk.mjs';
import {alice,bo,identity,checkReceipt} from '../exchange/test/ledgers.mjs';

export const args=()=>[null];
const key=9_007_199_254_740_993n,id=String(key),P=100_000_000n;
const utc=ns=>new Date(Number(BigInt(ns)/1_000_000n)).toISOString().replace('T',' ').replace('Z',' UTC');
const plain=value=>JSON.parse(JSON.stringify(value,(_,v)=>typeof v==='bigint'?String(v):v));
function expect(row,fields){
  for(const [name,value] of Object.entries(fields))assert.deepEqual(row[name],value,name);
}

export async function seed(ctx){
  const {baseline,canisterId,sender,pic}=ctx;
  const as=(who,...args)=>ctx.callAs(who,baseline,...args);
  const admin=(...args)=>ctx.call(baseline,...args);
  const ingress=[],calls=[],errors=[],lost=[],exports=[];
  const desk=await connect({...ctx,callAs(who,api,method,...args){
    if(['stage_limit','stage_fok','order','cancel_stage','cancel_order','settle_stages'].includes(method))
      ingress.push([who.toText(),method,...args]);
    return ctx.callAs(who,api,method,...args);
  }});
  const [usd,btc]=desk.peers;
  const blocks=()=>Promise.all(desk.peers.map(p=>p.blocks()));
  const mark=()=>as(bo,'market_mark',1);
  const publishers=Array.from({length:9},(_,i)=>identity(40+i));
  assert.equal(new Set([alice,bo,sender,...publishers].map(w=>w.toText())).size,12);
  assert.equal(await admin('configure_prices',1n,publishers.map(w=>w.toUint8Array())),0);
  for(const [from,p,amount] of [[alice,usd,250n*usd.unit],[bo,btc,2n*btc.unit]]){
    const key=91n,block=await p.push(from,amount,key);
    await checkReceipt(p,block,{from,to:canisterId,amount,key,pull:false});
    assert.equal(await as(from,'claim_push',p.asset,amount,key,block),0);
  }
  assert.equal(await as(bo,'order',1,92n,1,btc.unit,100n*P,0,0n),0);
  const initial=await blocks();
  const receipt=who=>as(who,'stage_status',key);
  const account=who=>as(who,'account_snapshot');
  const assets=async(who,cash,hold,base,reserved=0n)=>{
    const wallet=await as(who,'wallet');
    assert.deepEqual(wallet.assets.map(a=>[a.free,a.held,a.locked]),
      [[cash,hold,0n],[base,reserved,0n],...desk.peers.slice(2).map(()=>[0n,0n,0n])]);
  };
  const chromium=createRequire(import.meta.url)(process.env.PLAYWRIGHT_PATH||'playwright-core').chromium;
  const browser=await chromium.launch({executablePath:process.env.CHROMIUM_PATH,
    args:['--disable-dev-shm-usage','--disable-background-networking']});
  const page=await browser.newPage({viewport:{width:320,height:568}});
  page.setDefaultTimeout(12_000);
  const origin='http://127.0.0.1:4174';
  const field=name=>page.locator('#'+name),click=name=>field(name).click(),text=name=>field(name).innerText();
  const press=k=>page.keyboard.press(k);
  const focus=name=>page.waitForFunction(n=>document.activeElement?.id===n,name);
  const ready=()=>page.waitForFunction(()=>!document.querySelector('#desk').hidden&&!document.querySelector('#refresh').disabled);
  const action=async name=>{await click(name);await ready();};
  const identify=async user=>{await field('user').selectOption(user);await ready();};
  const terms=name=>page.locator('#'+name+' dt').evaluateAll(nodes=>
    Object.fromEntries(nodes.map(el=>[el.textContent,el.nextElementSibling.textContent])));
  const last=type=>calls.findLast(r=>r.item.type===type);
  const pending=user=>page.evaluate(k=>JSON.parse(localStorage.getItem(k)),'icrc-desk.'+desk.session+'.'+user);
  const reload=async()=>{
    await page.reload();
    await page.waitForFunction(()=>!document.querySelector('#public').hidden&&!document.querySelector('#user').value);
    assert.ok(!(await page.locator('body').textContent()).includes(id));
  };
  // Start each document's request sequence above the JS safe integer range.
  // Reload before Bo's review to repeat Alice's key in his account only.
  await page.addInitScript(id=>{
    const random=crypto.getRandomValues.bind(crypto);
    let next=BigInt(id);
    crypto.getRandomValues=buf=>buf instanceof BigUint64Array&&buf.length===1?buf.fill(next++):random(buf);
  },id);
  let staleReceipt;
  page.on('pageerror',e=>errors.push(e.message));
  await page.route('**/*',async r=>{
    const req=r.request(),url=new URL(req.url());
    if(url.origin!==origin)return r.abort();
    const item=req.postDataJSON();
    const reply=await route(desk,origin,{method:req.method(),headers:req.headers(),url:req.url(),body:req.postData()});
    if(reply.status!==200&&url.pathname!=='/favicon.ico')errors.push(url.pathname+' '+reply.status);
    if(item&&reply.status===200){
      calls.push({item,data:JSON.parse(reply.body)});
      // Simulate a delayed result from the previously selected account.
      if(staleReceipt&&item.type==='stageStatus'){
        reply.body=JSON.stringify(staleReceipt);
        staleReceipt=null;
      }
      if(item.user==='Alice'&&['stage','stageCancel'].includes(item.type)){
        lost.push(item.type);
        return r.abort();
      }
    }
    await r.fulfill(reply);
  });
  async function list(){
    if(!await field('stageDetail').evaluate(el=>el.open))await page.locator('#stageDetail > summary').click();
    await click('stageRefresh');
    await page.waitForFunction(()=>!document.querySelector('#stageRefresh').disabled);
    assert.equal(await text('stageNotice'),'');
    return last('stagePage').data.rows;
  }
  async function confirm(){
    await focus('back');await press('Tab');await focus('confirm');await press('Enter');
    await field('review').waitFor({state:'hidden'});await ready();
  }
  async function submit(buy){
    const who=buy?alice:bo,user=buy?'Alice':'Bo',side=buy?0:1,price=buy?101n:102n,amount=buy?2n:1n;
    assert.deepEqual(await list(),[]);
    assert.equal(await field('stagePolicy').inputValue(),'fok');
    await field('stageSide').selectOption(String(side));
    if(buy)await field('stagePolicy').selectOption('limit');
    await field('stageDuration').selectOption('15');
    await field('stageAmount').fill(String(amount));await field('stageLimit').fill(String(price));
    await press('Enter');await focus('back');
    const review=await terms('terms');
    const deadline=String(BigInt(last('prices').data.mark.now_ns)+15_000_000_000n);
    expect(review,{'Request key':id,['Account · '+user]:who.toText(),Exchange:canisterId.toText(),
      'Pricing epoch':'1','Deadline in IC nanoseconds':deadline,Expiry:utc(deadline),
      Market:'ckBTC / ckUSDC','Base atoms':String(amount*P)});
    if(buy){
      expect(review,{Execution:'Buy · Staged limit','Maximum quantity':'2 ckBTC','Maximum price':'101 ckUSDC',
        Reserved:'202.202 ckUSDC','Maximum fee':'0.202 ckUSDC','Free after reservation':'47.798 ckUSDC',
        'Partial fills':'Allowed','Maker fee':'0.05% of gross, rounded down per fill'});
      const notice=await text('explain');
      for(const rule of [/partial/i,/maker/i,/deadline/i,/3 seconds|three seconds/i])assert.match(notice,rule);
      assert.equal(await text('confirm'),'Confirm staged limit');
    }else expect(review,{Execution:'Sell · Staged FOK','Exact quantity':'1 ckBTC','Minimum price':'102 ckUSDC',
      Reserved:'1 ckBTC','Free after reservation':'0 ckBTC'});
    assert.ok(await page.evaluate(()=>{
      const detail=document.querySelector('#review .reviewDetails');
      const r=document.querySelector('#confirm').getBoundingClientRect();
      return detail.scrollWidth<=detail.clientWidth&&document.documentElement.scrollWidth<=innerWidth&&
        r.top>=0&&r.left>=0&&r.right<=innerWidth&&r.bottom<=innerHeight;
    }));
    assert.equal(ingress.length,buy?0:1);
    await confirm();
    const {item,data}=last('stage');
    assert.deepEqual(item,{type:'stage',user,key:id,asset:1,side,amount:String(amount*P),
      price:String(price*P),epoch:'1',deadline,...(buy?{policy:'limit'}:{})});
    assert.deepEqual(ingress.at(-1),[who.toText(),buy?'stage_limit':'stage_fok',1,key,side,amount*P,price*P,1n,BigInt(deadline)]);
    const held=await receipt(who);
    assert.deepEqual(data,{code:0,receipt:plain(held)});
    expect(held,{status:buy?17:1,side,key,reserved:buy?202_202_000n:P,order_id:0n});
    if(buy){
      assert.match(await text('status'),/Staged order unconfirmed/);
      assert.deepEqual(await pending(user),item);
      for(const name of ['reviewStage','reviewOrder','reviewTransfer'])assert.ok(await field(name).isDisabled());
    }else assert.equal(await pending(user),null);
    return held;
  }

  async function recover(type){
    const before=ingress.length;
    expect(await pending('Alice'),{type,user:'Alice',key:id,policy:'limit'});
    assert.ok((await text('pending')).includes(id));
    await action('check');
    assert.equal(await pending('Alice'),null);
    assert.ok(await field('recovery').isHidden());
    assert.deepEqual(last('stageStatus').item,{type:'stageStatus',user:'Alice',key:id});
    assert.equal(ingress.length,before);
  }
  async function history(who,status,balances){
    await page.locator('#accountHistory > summary').click();
    await page.waitForFunction(()=>document.querySelector('#historyNotice')?.textContent.startsWith('Revision '));
    const {data}=last('history'),snap=await account(who);
    assert.deepEqual([data.principal,data.revision,data.stages.length],[who.toText(),String(snap.revision),1]);
    const stage=data.stages[0],ticket=await receipt(who);
    expect(stage,plain(ticket));
    const rows=await page.locator('#balanceChanges .datarow:not(.head)').evaluateAll(rows=>
      rows.map(row=>Array.from(row.children,cell=>{
        const copy=cell.cloneNode(true);
        copy.querySelector('.mobileCaption')?.remove();
        return copy.textContent.trim();
      })));
    assert.deepEqual(rows.slice(0,2).map(r=>r.slice(0,5)),balances);
    const [download]=await Promise.all([page.waitForEvent('download'),click('historyJSON')]);
    const exported=JSON.parse(await readFile(await download.path(),'utf8'));
    await download.delete();
    const stages=exported.filter(r=>r.type==='stage');
    assert.equal(stages.length,1);
    expect(stages[0],{key:id,detail:who===alice?'Staged limit · Buy':'Staged FOK · Sell',status,
      order_id:String(ticket.order_id),deadline_ns:String(ticket.deadline_ns),fee:'',gross:'',
      fee_state:ticket.status===18?'See fills':'Not charged',reserved:who===alice?'202.202':'1',
      still_held:balances[who===alice?0:1][2],reserve_asset:who===alice?'ckUSDC':'ckBTC'});
    const fills=exported.filter(r=>r.type==='fill').reverse();
    assert.equal(fills.length,snap.markets[0].fills.length);
    for(const [i,row] of fills.entries()){
      const f=snap.markets[0].fills[i];
      expect(row,{time_ns:String(f.at_ns),price:i?'101':'100',trade_id:String(i+1),key:String(f.key),
        amount:i?'0.5':'1',gross:i?'50.5':'100',status:'Filled',fee_state:'Charged',
        fee:(who===alice?['0.1','0.02525']:['0.05','0.0505'])[i]});
      if(who===alice)assert.ok(row.detail.startsWith('Staged limit · Buy · '+(i?'Maker':'Taker')));
    }
    if(who===alice&&ticket.order_id){
      const {archived,...order}=data.markets[0].orders[0];
      assert.deepEqual(stage.order,order);
      expect(stage,{gross:'100000000',fee:'100000'});
      expect(stages[0],{filled:fills.length===1?'1':'1.5',remaining:fills.length===1?'1':'0.5'});
    }
    exports.push([status,fills.length]);
    await page.locator('#accountHistory > summary').click();
    await page.waitForFunction(()=>!document.querySelector('#historyNotice').textContent);
  }

  try{
    await page.goto(origin+'/#markets/ckBTC-ckUSDC');
    await identify('Alice');
    const first=await submit(true);
    // Removing the partial-fill permission cannot turn a lost reply into
    // a separately authorized FOK, even at otherwise identical terms.
    const {policy,...otherPolicy}=last('stage').item;
    assert.equal(policy,'limit');
    assert.deepEqual(await desk.run(otherPolicy),{code:10,receipt:null});
    assert.deepEqual(await receipt(alice),first);
    await assets(alice,47_798_000n,202_202_000n,0n);
    await reload();
    await identify('Bo');
    assert.ok(!(await page.locator('body').textContent()).includes(id));
    const second=await submit(false);
    assert.ok(first.sequence<second.sequence);
    await assets(bo,0n,0n,0n,2n*P);
    await identify('Alice');
    staleReceipt={...last('stage').data,replacement:false};
    await action('check');
    assert.equal(staleReceipt,null);
    assert.match(await text('status'),/mismatched staged order/i);
    assert.ok(await field('reviewStage').isDisabled());
    await recover('stage');
    assert.deepEqual(last('stageStatus').data,{code:0,receipt:plain(first),replacement:false});
    expect(await terms('stageReceipt'),{Status:'Held',Execution:'Buy · Staged limit','Still held':'202.202 ckUSDC'});
    await history(alice,'Held',[['ckUSDC','47.798','202.202','0','250'],['ckBTC','0','0','0','0']]);

    await pic.advanceTime(1000);await pic.tick();
    assert.equal(await admin('begin_prices',1,1n,1n),0);
    for(let i=0;i<5;i++)assert.equal(await as(publishers[i],'report_price',1,1n,1n,i,93n*P),0);
    for(let i=0;i<2;i++)assert.equal(await as(bo,'settle_stages'),0);
    const applied=await mark(),released=await receipt(alice);
    expect(applied,{source:1,published:1n,price:93n*P});
    assert.ok(second.created_ns<applied.dispatch_ns&&applied.applied_ns<=released.final_ns);
    expect(released,{status:18,key,order_id:2n,mark:93n*P,gross:100_000_000n,fee:100_000n,
      created_ns:first.created_ns,deadline_ns:first.deadline_ns});
    expect(await receipt(bo),{status:3,key,order_id:3n,amount:P,fee:0n,gross:0n});
    await assets(alice,48_799_000n,101_101_000n,P);
    await assets(bo,99_950_000n,0n,P);
    const [live]=await list();
    expect(live,plain(released));
    expect(live.order,{id:'2',kind:0,key:id,status:1,filled:String(P),remaining:String(P),held:'101101000',
      deadline_ns:String(first.deadline_ns),created_ns:String(released.final_ns)});
    expect(await terms('stageReceipt'),{'Order ID':'#2',Status:'Partially filled',Filled:'1 ckBTC',
      Remaining:'1 ckBTC','Still held':'101.101 ckUSDC','Released reserve':'1.001 ckUSDC',
      Spent:'100.1 ckUSDC',Received:'1 ckBTC','Total fee':'0.1 ckUSDC',
      'Taker fee':'0.1 ckUSDC','Maker fee':'0 ckUSDC','Released to book':utc(released.final_ns)});
    await history(alice,'Partially filled',[['ckUSDC','48.799','101.101','0','149.9'],['ckBTC','1','0','0','1']]);

    // Same private release status, different executable remainder. A list
    // refresh must also refresh the displayed ticket and cancellation terms.
    await page.setViewportSize({width:1280,height:940});
    await pic.advanceTime(1000);await pic.tick();
    assert.equal(await as(bo,'order',1,93n,1,P/2n,101n*P,0,0n),0);
    const [later]=await list();
    expect(later,plain(released));
    expect(later.order,{status:1,key:id,id:'2',filled:'150000000',remaining:'50000000',gross:'150500000',
      fee:'125250',held:'50550500',deadline_ns:String(first.deadline_ns)});
    expect(await terms('stageReceipt'),{Status:'Partially filled',Filled:'1.5 ckBTC',Remaining:'0.5 ckBTC',
      'Still held':'50.5505 ckUSDC','Released reserve':'1.02625 ckUSDC',Spent:'150.62525 ckUSDC',
      Received:'1.5 ckBTC','Total fee':'0.12525 ckUSDC',Gross:'150.5 ckUSDC',
      'Taker fee':'0.1 ckUSDC','Maker fee':'0.02525 ckUSDC'});
    await assets(alice,48_824_250n,50_550_500n,150_000_000n);
    await history(alice,'Partially filled',[['ckUSDC','48.82425','50.5505','0','99.37475'],['ckBTC','1.5','0','0','1.5']]);
    await click('stageCancel');
    expect(await terms('terms'),{'Order ID':'#2','Request key':id,Reserved:'50.5505 ckUSDC',Expiry:utc(first.deadline_ns),
      Filled:'1.5 ckBTC',Remaining:'0.5 ckBTC'});
    assert.match(await text('explain'),/earlier fills are final/i);
    assert.equal(await text('confirm'),'Cancel remainder');
    await confirm();
    assert.deepEqual(last('stageCancel').item,{type:'stageCancel',user:'Alice',key:id});
    assert.equal(last('stageCancel').data.code,0);
    assert.match(await text('status'),/Staged cancellation unconfirmed/);
    await reload();await identify('Alice');await recover('stageCancel');
    const ended=last('stageStatus').data.receipt;
    expect(ended,plain(released));
    expect(ended.order,{...later.order,status:3,held:'0'});
    expect(await terms('stageReceipt'),{Status:'Cancelled','Still held':'0 ckUSDC','Released reserve':'51.57675 ckUSDC',
      Spent:'150.62525 ckUSDC',Received:'1.5 ckBTC','Total fee':'0.12525 ckUSDC'});
    assert.ok(await field('stageCancel').isHidden());
    await history(alice,'Cancelled',[['ckUSDC','99.37475','0','0','99.37475'],['ckBTC','1.5','0','0','1.5']]);
    await identify('Bo');
    assert.deepEqual(await list(),[plain(await receipt(bo))]);
    await history(bo,'Killed',[['ckUSDC','150.3995','0','0','150.3995'],['ckBTC','0.5','0','0','0.5']]);
    await assets(alice,99_374_750n,0n,150_000_000n);
    await assets(bo,150_399_500n,0n,50_000_000n);
    const audit=await admin('reserves',0);
    expect(audit,{valid:true,exact:true,actual:250_000_000n,liabilities:250_000_000n,fees:225_750n});
    assert.deepEqual(await blocks(),initial);
    assert.deepEqual(lost,['stage','stageCancel']);
    assert.deepEqual(ingress.map(r=>r[1]),['stage_limit','stage_fok','cancel_stage']);
    assert.deepEqual(ingress.at(-1),[alice.toText(),'cancel_stage',key]);
    assert.deepEqual(calls.map(r=>r.item.type).filter(t=>t==='stage'||t==='stageCancel'),['stage','stage','stageCancel']);
    assert.deepEqual(exports.map(row=>row[1]),[0,1,2,2,2]);
    assert.deepEqual(errors,[]);
    const result={journey:'T-01',policies:['limit','fok'],sharedKey:id,lostReplies:lost.length,
      submissions:2,cancellations:1,fills:exports[3][1],holdAfterRelease:live.order.held,holdAfterSale:later.order.held,
      cash:'99374750',base:'150000000',fees:String(audit.fees),unchangedLedgers:initial.length,
      historyFills:exports.map(row=>row[1]),orderId:ended.order.id,finalStatus:ended.order.status};
    console.log(JSON.stringify(result));
    return result;
  }finally{await browser.close();}
}
