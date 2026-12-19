// D-08 / P-05. All trades and prices come from the installed exchange.
// Chromium talks only to an in-memory handler in this PocketIC scenario.
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {Principal} from '@icp-sdk/core/principal';
import {connect,route} from '../exchange/test/desk.mjs';
import {alice,bo,checkReceipt} from '../exchange/test/ledgers.mjs';

export const args=()=>[null];
const PRICE=100_000_000n, MINUTE=60_000_000_000n;
const BUY=0, SELL=1, LIMIT=0, FOK=2;
const ids=rows=>rows.map(r=>String(r.id));
const parts=bars=>bars.map(b=>[b.open,b.high,b.low,b.close,b.volume]);

async function fixture(ctx){
  const desk=await connect(ctx), {pic,baseline}=ctx;
  const [usd,btc,eth]=desk.peers;
  const as=(who,...args)=>ctx.callAs(who,baseline,...args);
  const book=ledger=>as(bo,'book',ledger.asset);
  const tape=(ledger,seconds,after=0n,end=0n,limit=100)=>
    as(Principal.anonymous(),'market_data',ledger.asset,after,end,limit,seconds);
  const blocks=()=>Promise.all(desk.peers.map(p=>p.blocks()));
  for(const [who,ledger,amount] of [[alice,usd,500n*usd.unit],[bo,btc,2n*btc.unit],[bo,eth,eth.unit]]){
    const key=90n+BigInt(ledger.asset), block=await ledger.push(who,amount,key);
    assert.equal(await as(who,'claim_push',ledger.asset,amount,key,block),0);
    await checkReceipt(ledger,block,{from:who,to:ctx.canisterId,amount,key,pull:false});
  }
  const initial=await blocks();
  const order=async(ledger,key,side,n,price,kind=LIMIT)=>{
    assert.equal(await as(side===BUY?alice:bo,'order',ledger.asset,key,side,n,price,kind,0n),0);
  };
  const advance=async ms=>{await pic.advanceTime(ms);await pic.tick(2);};
  // Place the trades away from hour boundaries. Only advance simulated time.
  await advance(3_600_000-(await pic.getTime())%3_600_000+70_000);
  const u=btc.unit/100n;
  // Ten identical price/size/time prints have different global IDs. The
  // next maker is partially filled. A client must deduplicate only by ID.
  for(let i=1n;i<=10n;i++)await order(btc,i,SELL,u,98n*PRICE);
  await order(btc,11n,SELL,40n*u,99n*PRICE);
  await order(btc,12n,BUY,30n*u,99n*PRICE,FOK);
  const maker=(await book(btc)).orders.at(-1);
  assert.deepEqual([maker.status,maker.filled,maker.remaining,maker.held],[1,20n*u,20n*u,20n*u]);
  const first=await tape(btc,60,0n,0n,3);
  assert.deepEqual([first.high_water,first.next_after,first.has_more],[11n,3n,true]);
  const v=eth.unit/10n+1n;
  await order(eth,13n,SELL,v,20n*PRICE);
  await order(eth,14n,SELL,4n*v,22n*PRICE);
  await order(eth,15n,BUY,3n*v,22n*PRICE,FOK);
  const ether=await tape(eth,60);
  assert.deepEqual(ids(ether.trades),['12','13']);
  assert.equal(ether.trades[0].at_ns,ether.trades[1].at_ns);
  assert.deepEqual(parts(ether.candles),[[20n*PRICE,22n*PRICE,20n*PRICE,22n*PRICE,3n*v]]);
  assert.equal(ether.volume_24h,6_400_000n);
  assert.equal((await book(eth)).orders.at(-1).remaining,2n*v);

  await advance(180_000);
  await order(btc,16n,SELL,10n*u,100n*PRICE);
  await order(btc,17n,BUY,30n*u,100n*PRICE,FOK);
  // Pin to the original high-water mark despite the new trades in both pairs.
  const tail=await tape(btc,60,first.next_after,first.high_water);
  assert.deepEqual(tail.candles,first.candles);
  assert.deepEqual([tail.high_water,tail.next_after,tail.has_more],[11n,11n,false]);
  const bitcoin=await tape(btc,60);
  const initialIds=Array.from({length:11},(_,i)=>String(i+1));
  assert.deepEqual(ids(first.trades.concat(tail.trades)),initialIds);
  assert.deepEqual(ids(bitcoin.trades),[...initialIds,'14','15']);
  assert.equal(new Set(bitcoin.trades.slice(0,11).map(t=>t.at_ns)).size,1);
  assert.deepEqual(parts(bitcoin.candles),[
    [98n*PRICE,99n*PRICE,98n*PRICE,99n*PRICE,30n*u],
    [99n*PRICE,100n*PRICE,99n*PRICE,100n*PRICE,30n*u]]);
  assert.equal(bitcoin.candles[1].start_ns-bitcoin.candles[0].start_ns,3n*MINUTE);
  assert.equal(bitcoin.volume_24h,59_400_000n);
  assert.deepEqual(parts((await tape(btc,3600)).candles),[[98n*PRICE,100n*PRICE,98n*PRICE,100n*PRICE,60n*u]]);
  // Best ask 101.2, best bid 99.8. Each consecutive pair shares a 1-unit
  // bucket. No actual order rests at any of the four rounded boundaries.
  for(const [i,tenths] of [1012,1016,1022,1025,998,994,988,985].entries()){
    const n=[1n,2n,4n,8n,11n,12n,13n,14n][i];
    await order(btc,20n+BigInt(i),i<4?SELL:BUY,n*u,BigInt(tenths)*PRICE/10n);
  }
  const append=async()=>{
    await order(btc,31n,SELL,5n*u,100n*PRICE);
    await order(btc,32n,BUY,5n*u,100n*PRICE,FOK);
    const fresh=await tape(btc,60);
    assert.deepEqual([fresh.high_water,fresh.volume_24h,fresh.candles.length],[16n,64_400_000n,3]);
    return fresh;
  };
  return {desk,bitcoin,ether,advance,append,initial,blocks,btc,
    cancelFar:()=>as(bo,'cancel',23n),tape};
}

export async function seed(ctx){
  const {desk,bitcoin,ether,advance,append,initial,blocks,btc,cancelFar,tape}=await fixture(ctx);
  const chromium=createRequire(import.meta.url)(process.env.PLAYWRIGHT_PATH||'playwright-core').chromium;
  const browser=await chromium.launch({executablePath:process.env.CHROMIUM_PATH,
    args:['--disable-dev-shm-usage','--disable-background-networking']});
  const page=await browser.newPage({viewport:{width:1280,height:940}});
  page.setDefaultTimeout(12_000);
  const origin='http://127.0.0.1:4174',calls=[],errors=[],replies=[];
  const field=id=>page.locator('#'+id),text=id=>field(id).innerText(),input=id=>field(id).inputValue();
  const click=id=>field(id).click(),refresh=()=>click('refresh');
  const select=(id,v)=>field(id).selectOption(String(v));
  const trades=page.locator('#trades .datarow:not(.head)'),bars=page.locator('#chart [data-candle]');
  const frame=()=>page.evaluate(()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r))));
  const ready=()=>page.waitForFunction(()=>!document.getElementById('refresh').disabled);
  const hasRoom=async()=>{
    assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),'horizontal page overflow');
  };
  let next;
  page.on('pageerror',e=>errors.push(e.message));
  await page.route('**/*',async r=>{
    const req=r.request(),url=new URL(req.url());
    if(url.origin!==origin)return r.abort();
    const item=req.postDataJSON();
    if(item)calls.push(item);
    const response=await route(desk,origin,{method:req.method(),headers:req.headers(),url:req.url(),body:req.postData()});
    if(response.status!==200&&url.pathname!=='/favicon.ico')errors.push(url.pathname+' '+response.status);
    if(item?.type==='tape'){
      const data=JSON.parse(response.body);
      replies.push({item,data});
      if(next){
        const {received,release,delivered}=next;
        next=null;
        received.resolve({item,data});
        const action=await release.promise;
        try{
          if(action==='offline')await r.abort();
          else{
            if(action==='identical'||action==='conflict'){
              const copy={...data.trades[0]};
              if(action==='conflict')copy.amount=String(BigInt(copy.amount)+1n);
              data.trades.splice(1,0,copy);
              response.body=JSON.stringify(data);
            }
            await r.fulfill(response);
            await (await req.response())?.finished();
          }
          delivered.resolve();
        }catch(e){delivered.reject(e);}
        return;
      }
    }
    await r.fulfill(response);
  });
  // Hold a completed response at the browser boundary. The actor is free
  // to accept a refresh, a different interval or a different pair.
  async function capture(action,market,seconds){
    assert.ok(!next);
    const gate=next={received:Promise.withResolvers(),release:Promise.withResolvers(),delivered:Promise.withResolvers()};
    await action();
    let timer;
    const timeout=new Promise((_,reject)=>{
      timer=setTimeout(()=>reject(Error('Missing tape '+market+'/'+seconds+' after '+
        JSON.stringify(calls.slice(-4))+' · '+errors.join(' '))),12_000);
    });
    const {item,data}=await Promise.race([gate.received.promise,timeout]).finally(()=>clearTimeout(timer));
    assert.deepEqual(item,{type:'tape',market,seconds});
    assert.deepEqual([data.asset,data.interval_secs],[market,seconds]);
    for(const t of data.trades)assert.deepEqual(Object.keys(t).sort(),['amount','at_ns','id','price']);
    for(const who of [alice,bo])assert.ok(!JSON.stringify(data).includes(who.toText()));
    return async fault=>{
      gate.release.resolve(fault);
      await gate.delivered.promise;
      await frame();
    };
  }
  const load=async(action,market,seconds,fault)=>{
    const done=await capture(action,market,seconds);
    await done(fault);await ready();
  };
  async function checkTape(snapshot){
    const expected=ids(snapshot.trades).reverse(),shown=()=>trades.evaluateAll(rows=>rows.map(r=>r.dataset.tradeId));
    assert.deepEqual(await shown(),expected.slice(0,12));
    if(expected.length>12){
      const count=calls.length;
      await click('olderTrades');
      assert.deepEqual(await shown(),expected);
      assert.equal(calls.length,count,'older trades were already pinned');
    }
    assert.deepEqual(await bars.evaluateAll(rows=>rows.map(r=>[r.dataset.candle,r.dataset.volume])),
      snapshot.candles.map(b=>[String(b.start_ns),String(b.volume)]));
  }
  const ohlcv=async expected=>{
    const values=await page.locator('#chart [data-ohlcv]').evaluate(root=>
      ['open','high','low','close','volume'].map(k=>root.querySelector('[data-value="'+k+'"]').textContent));
    assert.deepEqual(values,expected);
  };
  const unavailable=async()=>{
    await field('marketSummary').filter({hasText:/unavailable/i}).waitFor();
    assert.equal(await trades.count(),0);
    assert.equal(await bars.count(),0);
    assert.equal(await page.locator('#chart [data-ohlcv]').count(),0);
  };
  const state=async()=>[await input('market'),await input('interval'),await text('marketSummary'),
    await text('trades'),await text('chart')];
  try{
    await page.goto(origin+'/#markets/ckBTC-ckUSDC');
    await field('public').waitFor();await ready();
    assert.deepEqual(calls,[{type:'public',market:1}]);
    assert.equal(await input('groupDepth'),'0');
    assert.ok(await field('cumulative').isChecked());
    await select('groupDepth','1');
    const guestAsk=page.locator('#publicDepth .depth').filter({hasText:'101.2'});
    await guestAsk.locator('.levelPrice').click();
    assert.equal(await input('publicPrice'),'101.2');
    await guestAsk.locator('.levelSize').click();
    assert.deepEqual([await input('publicPrice'),await input('publicQuantity')],['101.6','0.03']);
    assert.equal(calls.length,1);
    await load(()=>click('tradesHeading'),1,3600);
    await checkTape(await tape(btc,3600));
    await ohlcv(['98','100','98','100','0.6']);
    assert.match(await text('marketSummary'),/100 ckUSDC.*59\.4 ckUSDC.*\+2\.04%/);
    await load(()=>select('interval',60),1,60);
    await checkTape(bitcoin);
    const slider=page.locator('#chart svg[role=slider]');
    await ohlcv(['99','100','99','100','0.3']);
    await slider.press('Home');await ohlcv(['98','99','98','99','0.3']);
    await slider.press('End');await ohlcv(['99','100','99','100','0.3']);
    const zoomCount=calls.length;
    await field('chart').getByRole('button',{name:'Zoom in'}).click();
    assert.equal(await bars.count(),1);
    await slider.press('ArrowLeft');
    assert.equal(await bars.first().getAttribute('data-candle'),String(bitcoin.candles[0].start_ns));
    await ohlcv(['98','99','98','99','0.3']);
    await field('chart').getByRole('button',{name:'Fit all'}).click();
    assert.equal(await bars.count(),2);
    assert.equal(await slider.getAttribute('aria-valuenow'),'2');
    assert.equal(calls.length,zoomCount);
    await page.setViewportSize({width:320,height:680});await hasRoom();
    await page.setViewportSize({width:1280,height:940});

    await advance(180_000);
    await load(refresh,1,60,'identical');
    await checkTape(bitcoin);
    assert.equal(await bars.count(),2,'a quiet interval is not a trade');
    await load(refresh,1,60,'conflict');await unavailable();
    await load(refresh,1,60);await checkTape(bitcoin);

    const earlier=await capture(()=>select('interval',300),1,300);
    await load(()=>select('interval',60),1,60);
    const minute=await state();
    await earlier();
    assert.deepEqual(await state(),minute,'late interval response replaced newer data');

    // BTC → ETH → BTC. The first BTC result loses a real fill to the newer
    // snapshot. An asset-only comparison cannot distinguish these reads.
    const delayed=await capture(refresh,1,60);
    await load(()=>select('market',2),2,60);await checkTape(ether);
    await ohlcv(['20','22','20','22','0.300000000000000003']);
    assert.equal(await input('groupDepth'),'0');
    const fresh=await append();
    await load(()=>select('market',1),1,60);await checkTape(fresh);
    const after=await state();
    await delayed();
    assert.deepEqual(await state(),after,'late same-market snapshot erased a newer trade');
    assert.equal(await input('groupDepth'),'1');
    await load(()=>select('market',4),4,60);
    assert.match(await text('trades'),/No trades in this market/i);
    assert.equal(await bars.count(),0);
    await load(()=>select('market',1),1,60);await checkTape(fresh);
    assert.ok(calls.every(c=>['public','tape'].includes(c.type)),'guest attempted wallet access');

    const oldGuest=await capture(refresh,1,60);
    await load(()=>select('user','Alice'),1,60);
    await checkTape(fresh);
    const signed=await state();
    await oldGuest('offline');
    assert.deepEqual(await state(),signed,'a late guest failure hid the signed-in snapshot');
    await load(refresh,1,60,'offline');await unavailable();
    await load(refresh,1,60);await checkTape(fresh);

    const asks=page.locator('#asks .depth'),bids=page.locator('#bids .depth');
    const copy=async(rows,which,part)=>rows.nth(which).locator('.level'+part).click();
    const ticket=async()=>[await input('price'),await input('quantity')];
    const before=calls.length;
    await select('groupDepth','0');
    assert.deepEqual([await asks.count(),await bids.count()],[4,4]);
    await select('groupDepth','1');await field('cumulative').check();
    assert.deepEqual([await asks.count(),await bids.count()],[2,2]);
    assert.match(await text('spread'),/1\.4 ckUSDC/);
    await field('quantity').fill('0.07');
    await copy(asks,1,'Price');assert.deepEqual(await ticket(),['101.2','0.07']);
    await copy(asks,0,'Size');assert.deepEqual(await ticket(),['102.5','0.15']);
    await field('cumulative').uncheck();
    await copy(asks,0,'Size');assert.deepEqual(await ticket(),['102.5','0.12']);
    await click('sell');
    await copy(bids,0,'Price');assert.deepEqual(await ticket(),['99.8','']);
    await copy(bids,1,'Size');assert.deepEqual(await ticket(),['98.5','0.27']);
    await field('cumulative').check();
    await copy(bids,1,'Size');assert.deepEqual(await ticket(),['98.5','0.5']);
    assert.equal(calls.length,before,'local depth controls must not submit or refetch');
    assert.ok(await field('review').isHidden());
    await page.setViewportSize({width:320,height:680});await hasRoom();
    await page.setViewportSize({width:1280,height:940});

    // Invalidate all displayed levels, then replace them with a fresh book.
    // The highest ask is cancelled while disconnected and cannot reappear.
    await page.route('**/api',r=>r.abort(),{times:1});
    await refresh();await ready();
    assert.ok(await field('desk').isHidden());
    assert.match(await text('status'),/unavailable/i);
    assert.deepEqual([await asks.count(),await bids.count(),await trades.count(),await bars.count()],
      [0,0,0,0],'disconnected desk retained a stale book or activity view');
    assert.equal(await cancelFar(),0);
    await load(refresh,1,60);await checkTape(fresh);
    assert.doesNotMatch(await text('asks'),/102\.5/);
    await select('groupDepth','0');assert.equal(await asks.count(),3);
    await select('groupDepth','1');
    await copy(asks,0,'Size');assert.deepEqual(await ticket(),['102.2','0.07']);
    for(const seconds of [300,900,3600,14400,86400,604800]){
      await load(()=>select('interval',seconds),1,seconds);
      await checkTape(await tape(btc,seconds));
    }
    await advance(86_401_000);
    await load(refresh,1,604800);
    assert.match(await text('marketSummary'),/100 ckUSDC/);
    assert.match(await text('marketSummary'),/\b0 ckUSDC/);
    assert.match(await text('marketSummary'),/unavailable/i);
    await checkTape(await tape(btc,604800));
    assert.deepEqual(await blocks(),initial);
    assert.deepEqual(errors,[]);
    assert.ok(calls.every(c=>['public','read','tape','profile','preferences'].includes(c.type)));
    const intervals=[...new Set(replies.map(r=>r.item.seconds))].sort((a,b)=>a-b);
    assert.deepEqual(intervals,[60,300,900,3600,14400,86400,604800]);
    assert.equal(replies.length,24,'unexpected public tape fetch');
    const summary={case:'P-05',initialTrades:13,freshTrades:14,etherTrades:2,equalTimeSlices:11,
      pinnedThrough:'11',freshHighWater:String(fresh.high_water),quietCandles:2,intervals:7,
      duplicateIgnored:true,conflictingIdRejected:true,staleResponsesIgnored:3,
      restoredAsks:3,unchangedLedgers:true,publicTapeReads:replies.length};
    console.log(JSON.stringify(summary));
    return summary;
  }finally{await browser.close();}
}
