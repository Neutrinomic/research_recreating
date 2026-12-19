// P-01, P-02 and P-04. Explicit public reads of installed local data.
// Browser requests stay inside the local desk route. Test principals publish
// the observations directly, with no external market or currency service.
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {connect,route} from '../exchange/test/desk.mjs';
import {alice,bo,identity,checkReceipt} from '../exchange/test/ledgers.mjs';

export const args=()=>[null];
const P=100_000_000n;
const sources=['Coinbase','OKX','KuCoin','CoinGecko','HTX','Crypto.com','Binance','Kraken'];
const group=i=>i===0||i===3?'USD':'USDT';
const publishers=Array.from({length:9},(_,i)=>identity(20+i));
const utc=ns=>new Date(Number(BigInt(ns)/1_000_000n)).toISOString().replace('T',' ').replace('Z',' UTC');
function age(mark){
  const delta=BigInt(mark.now_ns)-BigInt(mark.observed_ns);
  const fraction=String(delta%1_000_000_000n).padStart(9,'0').replace(/0+$/,'');
  return String(delta/1_000_000_000n)+(fraction?'.'+fraction:'')+' s old at snapshot'+
    (delta>60_000_000_000n?' · Aging':'');
}
const textRows=locator=>locator.evaluateAll(rows=>rows.map(row=>Array.from(row.children,field=>{
  const copy=field.cloneNode(true);
  copy.querySelector('.mobileCaption')?.remove();
  return copy.textContent.trim();
})));
const pairs=(page,id)=>page.locator('#'+id+' dt').evaluateAll(nodes=>
  Object.fromEntries(nodes.map(n=>[n.textContent,n.nextElementSibling.textContent])));
function includes(actual,expected){
  for(const [name,value] of Object.entries(expected))assert.equal(actual[name],value,name);
}

export async function seed(ctx){
  const wire=[];
  const desk=await connect({...ctx,callAs:(who,api,method,...args)=>{
    if(method==='market_mark'||method==='price_sample')wire.push({caller:who.toText(),method});
    return ctx.callAs(who,api,method,...args);
  }});
  const [usd,btc]=desk.peers;
  const call=(who,...args)=>ctx.callAs(who,ctx.baseline,...args);
  const admin=(...args)=>ctx.call(ctx.baseline,...args);
  const blocks=()=>Promise.all(desk.peers.map(p=>p.blocks()));
  async function economic(){
    return Promise.all([alice,bo].map(async who=>{
      const {now,...wallet}=await call(who,'wallet');
      const {now_ns,...book}=await call(who,'book',1);
      return {wallet,book};
    }));
  }
  for(const [who,p,amount] of [[alice,usd,200n*usd.unit],[bo,btc,2n*btc.unit]]){
    const key=90n,block=await p.push(who,amount,key);
    await checkReceipt(p,block,{from:who,to:ctx.canisterId,amount,key,pull:false});
    assert.equal(await call(who,'claim_push',p.asset,amount,key,block),0);
  }
  const order=async(who,key,n,price)=>assert.equal(await call(who,'order',1,key,who===bo?1:0,n,price*P,0,0n),0);
  await order(bo,101n,btc.unit/10n,95n);
  await order(alice,102n,btc.unit/10n,95n);
  await order(bo,103n,btc.unit/2n,112n);
  await order(alice,104n,btc.unit/10n,91n);
  const before=await economic(),initial=await blocks();
  const {wallet,book}=before[0];
  assert.deepEqual([book.bids[0].price,book.asks[0].price,book.fills[0].price],[91n*P,112n*P,95n*P]);
  assert.deepEqual([wallet.assets[0].free,wallet.assets[0].held],[181_381_400n,9_109_100n]);
  const anchor=async(asset,value)=>
    assert.equal(await call(publishers[8],'report_anchor',asset,1n,1n,value*P,8,0n),0);
  async function round(asset,id,readings){
    assert.equal(await admin('begin_prices',asset,1n,id),0);
    for(const [slot,price] of readings)
      assert.equal(await call(publishers[slot],'report_price',asset,1n,id,slot,BigInt(price)*P),0);
  }

  const chromium=createRequire(import.meta.url)(process.env.PLAYWRIGHT_PATH||'playwright-core').chromium;
  const browser=await chromium.launch({executablePath:process.env.CHROMIUM_PATH,
    args:['--disable-dev-shm-usage','--disable-background-networking']});
  const page=await browser.newPage({viewport:{width:320,height:568}});
  page.setDefaultTimeout(12_000);
  const origin='http://127.0.0.1:4174',calls=[],reads=[],errors=[],widths=[];
  const field=id=>page.locator('#'+id),click=id=>field(id).click(),text=id=>field(id).innerText();
  const ready=()=>page.waitForFunction(()=>!document.querySelector('#refresh').disabled&&!document.querySelector('#marketTools').hidden);
  const loaded=()=>page.waitForFunction(()=>!document.querySelector('#priceRead').disabled);
  const frame=()=>page.evaluate(()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r))));
  const rows=page.locator('#priceSources .datarow:not(.head)');
  const delayed=Promise.withResolvers(),release=Promise.withResolvers(),delivered=Promise.withResolvers();
  let hold=false,fail=false,failures=0;
  page.on('pageerror',error=>errors.push(error.message));
  await page.route('**/*',async interception=>{
    const req=interception.request(),url=new URL(req.url());
    if(url.origin!==origin)return interception.abort();
    const item=req.postDataJSON();
    if(item)calls.push(item);
    const reply=await route(desk,origin,{method:req.method(),headers:req.headers(),url:req.url(),body:req.postData()});
    if(reply.status!==200&&url.pathname!=='/favicon.ico')errors.push(url.pathname+' '+reply.status);
    if(item?.type==='prices'){
      const data=JSON.parse(reply.body);
      reads.push({item,data});
      if(hold){
        hold=false;delayed.resolve(data);
        await release.promise;
        try{
          await interception.fulfill(reply);
          await (await req.response())?.finished();
          delivered.resolve();
        }catch(error){delivered.reject(error);}
        return;
      }
      if(fail){fail=false;failures++;return interception.abort();}
    }
    await interception.fulfill(reply);
  });
  async function read(market){
    const n=reads.length;
    await click('priceRead');await loaded();
    assert.equal(reads.length,n+1);
    const {item,data}=reads[n];
    assert.deepEqual(item,{type:'prices',market});
    assert.equal(data.mark.asset,market);
    return data;
  }
  const draft=guest=>page.evaluate(guest=>{
    const ids=guest?['publicPrice','publicQuantity','publicEstimate','publicDepth','guestSpread']:
      ['price','quantity','estimate','bids','asks','spread','rows','fills','positions'];
    return [...ids,'marketSummary','trades','chart'].map(id=>{
      const field=document.getElementById(id);
      return field.value??field.textContent;
    });
  },guest);
  async function layout(){
    const width=page.viewportSize().width;
    assert.ok(await page.evaluate(()=>{
      const panel=document.querySelector('#pricePanel');
      const button=document.querySelector('#priceRead').getBoundingClientRect();
      return document.documentElement.scrollWidth<=innerWidth&&panel.scrollWidth<=panel.clientWidth&&
        button.left>=0&&button.right<=innerWidth;
    }),'USD reference overflow at '+width+'px');
    widths.push(width);
  }
  async function primaryView({mark,sample}){
    includes(mark,{code:0,epoch:'1',latest:'1',source:1,published:'1',price:'10000000000',anchor:'9000000000',
      accepted:'1',fallbacks:'0',pending:'0',warning_bps:'1112'});
    assert.deepEqual(mark.publishers,publishers.map(p=>p.toText()));
    includes(sample,{round:'1',decision_mask:247,mask:255,reason:1,outcome:1});
    for(const [stats,usdCount] of [[sample.sealed,1],[sample.current,2]]){
      includes(stats,{survivor_mask:182,survivors:5,price:mark.price,quality:true,dispersion_bps:'0',
        usd_count:usdCount,usdt_count:5,gap_bps:'204'});
    }
    assert.equal(await text('priceValue'),'100 USD');
    assert.equal(await text('priceSource'),'Primary');
    assert.match(await text('priceWarning'),/Anchor warning · 1112 bps/);
    assert.ok(await field('pricePending').isHidden());
    assert.equal(await text('priceAge'),age(mark));
    assert.match(await text('priceNote'),/Kraken.*\bUSD\b.*\bUSDT\b/i);
    assert.match(await text('priceLimits'),/Local test data.*USD is an indication only.*Orders execute in ckUSDC.*No conversion is implied/i);
    includes(await pairs(page,'priceSummary'),{'Published round':'#1','Latest round':'#1',Accepted:'1',Fallbacks:'0',
      Observed:utc(mark.observed_ns),Dispatched:utc(mark.dispatch_ns),Applied:utc(mark.applied_ns)});
    includes(await pairs(page,'priceDecision'),{'Closed by':'Quorum',Outcome:'Primary accepted','Decision survivors':'5',
      'Decision dispersion':'0 bps','Decision quality':'Pass','Latest survivors':'5','Latest dispersion':'0 bps',
      'Decision USD / USDT':'1 / 5','Latest USD / USDT':'2 / 5','Decision gap':'204 bps','Latest gap':'204 bps','Late replies':'1',
      'Decision divergence':'USD and USDT medians differ by more than 100 bps.',
      'Latest divergence':'USD and USDT medians differ by more than 100 bps.'});
    const slots=await textRows(rows);
    assert.equal(slots.length,8);
    for(const [i,[name,currency,value,arrival,decision,current]] of slots.entries()){
      const status=i===6?'Failed':i===0||i===3?'Trimmed':'Included';
      assert.deepEqual([name,currency,value,decision,current],[sources[i],group(i),i===6?'Failed':group(i)==='USD'?'98':'100',
        i===3?'Late':status,status]);
      assert.equal(arrival,utc(sample.arrivals[i]));
    }
    await page.locator('#priceIdentities > summary').click();
    assert.deepEqual(await pairs(page,'pricePublishers'),
      Object.fromEntries(publishers.map((p,i)=>[sources[i]||'Anchor',p.toText()])));
    return slots;
  }
  async function fallbackView({mark,sample}){
    includes(mark,{asset:2,source:2,price:'2500000000',anchor:'2500000000',pending:'0',published:'1',fallbacks:'1'});
    includes(sample,{mask:255,decision_mask:255,reason:2,outcome:2});
    assert.equal(mark.observed_ns,mark.anchor_ns);
    assert.equal(await text('priceAge'),age(mark));
    assert.equal(await text('priceValue'),'25 USD');
    assert.equal(await text('priceSource'),'Anchor fallback');
    assert.ok(await field('pricePending').isHidden()&&await field('priceWarning').isHidden());
    includes(await pairs(page,'priceDecision'),{Outcome:'Anchor fallback accepted','Decision quality':'Weak',
      'Decision gap':'Unavailable','Latest gap':'Unavailable'});
    const slots=await textRows(rows);
    assert.equal(slots.length,8);
    for(const [, ,value,,decision,current] of slots)assert.deepEqual([value,decision,current],['Failed','Failed','Failed']);
  }
  try{
    await page.goto(origin+'/#markets/ckBTC-ckUSDC');
    await field('public').waitFor();await ready();
    assert.equal(reads.length,0);
    await field('publicPrice').fill('96.25');
    await field('publicQuantity').fill('0.05');
    await click('tradesHeading');
    await page.waitForFunction(()=>document.querySelector('#marketSummary').textContent.includes('Last 95 ckUSDC'));
    const guest=await draft(true);
    const empty=await read(1);
    assert.deepEqual([empty.mark.epoch,empty.mark.price,empty.sample],['0','0',null]);
    assert.match(await text('priceNotice'),/not configured/i);
    assert.ok(await field('priceData').isHidden());

    // The quorum is reached on Kraken. The late CoinGecko observation
    // changes diagnostics only. Binance returns an explicit failure.
    assert.equal(await admin('configure_prices',1n,publishers.map(p=>p.toUint8Array())),0);
    await anchor(1,90n);
    await round(1,1n,[[6,0],[0,98],[1,100],[2,100],[4,100],[5,100],[7,100],[3,98]]);
    const primary=await read(1);
    const slots=await primaryView(primary);
    await layout();
    assert.deepEqual(await draft(true),guest);

    await page.setViewportSize({width:1280,height:940});
    await field('user').selectOption('Alice');await ready();
    await page.waitForFunction(()=>document.querySelector('#marketSummary').textContent.includes('Last 95 ckUSDC'));
    assert.equal(reads.length,2);
    assert.ok(await field('priceData').isHidden());
    await field('price').fill('96.25');await field('quantity').fill('0.05');
    const owner=await draft(false);
    await primaryView(await read(1));
    await layout();
    assert.deepEqual(await draft(false),owner);

    await ctx.pic.advanceTime(2000);await ctx.pic.tick(2);
    await round(1,2n,Array.from({length:5},(_,i)=>[i,120]));
    const jump=await read(1);
    includes(jump.mark,{price:primary.mark.price,published:'1',latest:'2',pending:'12000000000',accepted:'1'});
    includes(jump.sample,{outcome:3,reason:1,mask:31,decision_mask:31,candidate:'12000000000'});
    assert.equal(await text('priceValue'),'100 USD');
    assert.match(await text('pricePending'),/Pending jump · 120 USD/);
    includes(await pairs(page,'priceDecision'),{Outcome:'Pending jump'});
    assert.deepEqual((await textRows(rows)).slice(5).map(r=>r[2]),['Absent','Absent','Absent']);
    assert.deepEqual(await draft(false),owner);
    await click('reviewOrder');
    includes(await pairs(page,'terms'),{'Limit price':'96.25 ckUSDC','Account · Alice':alice.toText()});
    await click('back');
    assert.deepEqual(await economic(),before);

    // Hold only the completed HTTP response. Other reads still reach the
    // same local exchange and can select ETH while the BTC response is late.
    await anchor(2,25n);
    await round(2,1n,Array.from({length:8},(_,i)=>[i,0]));
    hold=true;
    await click('priceRead');
    let timer;
    const stale=await Promise.race([delayed.promise,new Promise((_,reject)=>{
      timer=setTimeout(()=>reject(Error('No delayed BTC diagnostics request')),12_000);
    })]).finally(()=>clearTimeout(timer));
    assert.equal(stale.mark.pending,jump.mark.pending);
    assert.ok(await field('priceRead').isDisabled());
    await field('market').selectOption('2');await ready();await loaded();
    assert.ok(await field('priceData').isHidden());
    assert.equal(reads.length,5);
    const fallback=await read(2);
    await fallbackView(fallback);
    const eth=await text('pricePanel');
    release.resolve();
    await delivered.promise;await frame();
    assert.equal(await text('pricePanel'),eth);
    assert.equal(await field('market').inputValue(),'2');
    assert.equal(await text('pair'),'ckETH');

    fail=true;
    await read(2);
    assert.match(await text('priceNotice'),/unavailable/i);
    assert.ok(await field('priceData').isHidden());
    await click('account');await click('signOut');await field('public').waitFor();await ready();
    assert.equal(await field('user').inputValue(),'');
    assert.equal(reads.length,7);
    await fallbackView(await read(2));
    assert.ok(!(await field('pricePanel').textContent()).includes(alice.toText()));

    assert.deepEqual(reads.map(r=>r.item),[1,1,1,1,1,2,2,2].map(market=>({type:'prices',market})));
    assert.ok(wire.every(c=>c.caller==='2vxsx-fae'));
    assert.deepEqual(wire.map(c=>c.method),['market_mark',...Array(7).fill(['market_mark','price_sample']).flat()]);
    assert.ok(!calls.some(i=>['order','cancel','swap','direct','partial','deposit','withdraw','push'].includes(i.type)));
    assert.deepEqual(await economic(),before);
    assert.deepEqual(await blocks(),initial);
    assert.deepEqual(errors,[]);
    const result={journey:'P-01',widths,markets:reads.map(r=>r.item.market),primary:primary.mark.price,
      anchor:fallback.mark.anchor,pending:jump.mark.pending,warningBps:primary.mark.warning_bps,
      gapBps:primary.sample.sealed.gap_bps,slots:slots.length,late:slots.filter(r=>r[4]==='Late').length,
      failureSlot:slots.findIndex(r=>r[2]==='Failed'),krakenMismatch:true,ignoredLateReply:true,
      signedOutRead:true,readFailures:failures,held:String(wallet.assets[0].held),unchangedLedgers:initial.length};
    console.log(JSON.stringify(result));
    return result;
  }finally{release.resolve();await browser.close();}
}
