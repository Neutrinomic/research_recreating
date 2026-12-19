import test from 'node:test';
import assert from 'node:assert/strict';
import {priceSnapshot,route,seedTestPrices} from '../test/desk.mjs';
import {identity} from '../test/ledgers.mjs';

const origin='http://127.0.0.1:4174';
const publishers=Array.from({length:9},(_,i)=>identity(81+i));
const now=1_900_000_000_000_000_000n, epoch=9_007_199_254_740_993n, latest=epoch+90n;
const price=98_765_432_100_000_000_001n;
const mark={code:0,asset:2,epoch,now_ns:now,latest,price,active:[latest],
  publishers:publishers.map(p=>p.toUint8Array())};
const sample={code:0,asset:2,epoch,round:latest,dispatch_ns:now-119_999_999_999n,closed_ns:0n,
  prices:Array(8).fill(price),arrivals:Array(8).fill(now-1n),mask:255,decision_mask:31,
  current:{quality:true,survivors:5,gap_bps:123n,dispersion_bps:45n}};

function fixture(summary=mark,diagnostics=sample){
  const calls=[];
  const api=async(who,method,...args)=>{
    calls.push([who.toText(),method,...args]);
    if(method==='market_mark')return summary;
    if(diagnostics instanceof Error)throw diagnostics;
    return diagnostics;
  };
  const desk={session:'local-test',run:item=>priceSnapshot(api,item)};
  const read=async(item={type:'prices',market:2})=>{
    const reply=await route(desk,origin,{method:'POST',url:'/api',
      headers:{origin,'content-type':'application/json','x-desk-session':desk.session},
      body:JSON.stringify(item)});
    return {status:reply.status,...JSON.parse(reply.body)};
  };
  return {calls,read};
}

test('the public read uses only the selected round and preserves exact Wire numbers',async()=>{
  const {calls,read}=fixture();
  const data=await read();
  assert.equal(data.status,200);
  assert.deepEqual(calls,[
    ['2vxsx-fae','market_mark',2],['2vxsx-fae','price_sample',2,epoch,latest],
  ]);
  assert.deepEqual(data.mark.publishers,publishers.map(p=>p.toText()));
  assert.deepEqual(data.mark.active,[String(latest)]);
  assert.equal(data.mark.price,String(price));
  assert.equal(data.mark.now_ns,String(now));
  assert.equal(data.sample.round,String(latest));
  assert.equal(data.sample.prices[0],String(price));
  assert.equal(data.sample.arrivals[7],String(now-1n));
  assert.equal(data.sample.mask,255);
  assert.deepEqual(data.sample.current,{quality:true,survivors:5,gap_bps:'123',dispersion_bps:'45'});
});

test('unconfigured or empty markets stop after one anonymous query',async()=>{
  for(const current of [{...mark,epoch:0n,latest:0n,publishers:[]},{...mark,latest:0n}]){
    const {calls,read}=fixture(current);
    const data=await read();
    assert.equal(data.status,200);
    assert.equal(data.sample,null);
    assert.deepEqual(calls,[['2vxsx-fae','market_mark',2]]);
  }
});

test('a replaced, unavailable or expired round cannot contaminate the mark',async()=>{
  for(const other of [{code:8},{code:10},{...sample,asset:1},{...sample,epoch:epoch+1n},
    {...sample,round:latest-1n},{...sample,dispatch_ns:now-120_000_000_000n},
    {...sample,dispatch_ns:now+1n},{...sample,closed_ns:now+1n},
    {...sample,closed_ns:now}, // a different step can commit at the same clock reading
    {...sample,arrivals:[...sample.arrivals.slice(0,7),now+1n]},new Error('sample unavailable')]){
    const {calls,read}=fixture(mark,other);
    const data=await read();
    assert.equal(data.status,200);
    assert.equal(data.mark.price,String(price));
    assert.equal(data.sample,null);
    assert.equal(calls.length,2);
  }
});

test('the browser cannot select a price, publisher, epoch or update method',async()=>{
  const {calls,read}=fixture();
  for(const changes of [{market:0},{market:5},{market:'2'},{epoch:'1'},{round:'1'},
    {user:'Alice'},{publisher:0},{price:'45'},{type:'configure_prices'},{type:'report_price'},
    {type:'report_anchor'},{type:'begin_prices'},{type:'finish_prices'}]){
    assert.equal((await read({type:'prices',market:2,...changes})).status,400);
  }
  assert.deepEqual(calls,[]);
});

test('one optional local seed uses controller setup and separate publisher identities',async()=>{
  const setup=[],reports=[];
  await seedTestPrices({
    baseline:'local',
    call:async(...args)=>{setup.push(args);return 0;},
    callAs:async(who,...args)=>{reports.push([who.toText(),...args]);return 0;},
  });
  assert.deepEqual(setup.shift(),['local','configure_prices',1n,publishers.map(p=>p.toUint8Array())]);
  assert.equal(reports.length,36);
  for(let market=1;market<=4;market++){
    assert.deepEqual(setup.shift(),['local','begin_prices',market,1n,1n]);
    const [anchor,...rows]=reports.filter(r=>r[3]===market);
    assert.deepEqual(anchor.slice(0,6),[publishers[8].toText(),'local','report_anchor',market,1n,1n]);
    assert.deepEqual(anchor.slice(-2),[8,0n]);
    assert.ok(anchor[6]>0n);
    assert.equal(rows.length,8);
    for(const [slot,row] of rows.entries()){
      assert.deepEqual(row.slice(0,7),[publishers[slot].toText(),'local','report_price',market,1n,1n,slot]);
      assert.ok(row[7]>=0n && row[7]<10n**23n);
    }
    assert.equal(rows.every(r=>r[7]===0n),market===3);
    if(market===4)assert.ok(anchor[6]*103n<rows[0][7]*100n);
  }
  assert.deepEqual(setup,[]);
});
