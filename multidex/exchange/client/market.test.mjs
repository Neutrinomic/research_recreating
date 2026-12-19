import test from 'node:test';
import assert from 'node:assert/strict';
import {group,steps} from './depth.mjs';
import {checkedMarket,checkedOlder,change} from './market.mjs';
import {marketSnapshot,olderTrades,accountSnapshot} from '../test/snapshots.mjs';

const level=(price,amount)=>({price:String(price),amount:String(amount)});
test('outward price groups preserve real bounds, touch and full precision',()=>{
  const units=1000000000000000001n;
  const asks=[level(100n,1n),level(101n,units),level(109n,units),level(110n,2n)];
  assert.deepEqual(group(asks,true,10n),[
    {edge:100n,best:100n,worst:100n,size:1n,total:1n},
    {edge:110n,best:101n,worst:110n,size:units*2n+2n,total:units*2n+3n}]);
  const bids=group([level(101,2),level(100,3),level(1,1)],false,10n);
  assert.deepEqual(bids[0],{edge:100n,best:101n,worst:100n,size:5n,total:5n});
  assert.equal(bids[1].best,1n);
  assert.equal(group(asks,true,0n).length,4);
  assert.throws(()=>group(asks,false,10n));
  assert.deepEqual(steps({bids:[],asks:[]}),[]);
  assert.deepEqual(steps({bids:[],asks:[level(10000000000n,1)]}),['0.01','0.1','0.5','1','5']);
});

const scope={asset:2,decimals:18,seconds:60};
const t={id:'2',price:'100000099',amount:'1000000000000000000',at_ns:'1'};
const bar={start_ns:'0',open:t.price,low:t.price,high:t.price,close:t.price,volume:'2000000000000000000'};
const source={asset:2,interval_secs:60,high_water:'4',now_ns:'1',last:t.price,open_24h:t.price,
  volume_24h:'2000000',candles:[bar],trades:[{...t,id:'4'},t]};

test('matching duplicates collapse, gaps in global IDs are valid and quote dust floors per slice',()=>{
  const duplicate={...source,trades:[...source.trades,t]};
  assert.deepEqual(checkedMarket(duplicate,scope),source);
  for(const delta of [{trades:[...source.trades,{...t,price:'1'}]},
      {volume_24h:'2000001'},{trades:[t]},{high_water:'5'},{asset:4},{interval_secs:300},
      {candles:[{...bar,volume:'1'}]},{candles:[]},{trades:[...source.trades].reverse()}])
    assert.throws(()=>checkedMarket({...source,...delta},scope));
  assert.equal(change('102','100'),'+2.00%');
  assert.equal(change('98','100'),'-2.00%');
  assert.equal(change('100','0'),'unavailable');
  assert.equal(change('100000001','100000000'),'up <0.01%');
  const stale={...source,now_ns:'86400000000002',open_24h:'0',volume_24h:'0'};
  assert.equal(checkedMarket(stale,scope).last,t.price);
});

const json=value=>JSON.parse(JSON.stringify(value,(_,v)=>typeof v==='bigint'?String(v):v));
const amount=BigInt(t.amount),price=BigInt(t.price);
const trade=i=>({id:BigInt(i)*2n,at_ns:1n,amount,price});
const prints=(start,n,step=1)=>Array.from({length:n},(_,i)=>trade(start+i*step));
function snapshot(n){
  return {code:0,asset:2,interval_secs:60,high_water:BigInt(n)*2n,now_ns:1n,
    volume_24h:1_000_000n*BigInt(n),last:price,open_24h:price,has_more:n>100,
    next_after:BigInt(Math.min(n,100))*2n,trades:prints(1,Math.min(n,100)),
    candles:[{start_ns:0n,open:price,high:price,low:price,close:price,volume:amount*BigInt(n)}]};
}
function recent(n,cursor=n){
  const trades=prints(cursor,Math.min(100,cursor),-1);
  return {code:0,asset:2,interval_secs:0,high_water:BigInt(n)*2n,now_ns:86_400_000_000_002n,
    last:0n,open_24h:0n,volume_24h:0n,candles:[],next_after:trades.at(-1).id,has_more:cursor>100,trades};
}

test('a short public tape needs one read, with no second query on an empty market',async()=>{
  for(const n of [0,1,100]){
    let reads=0;
    const first=n?snapshot(n):{...snapshot(0),candles:[],last:0n,open_24h:0n};
    const data=await marketSnapshot(async()=>{reads++;return first;},2,60);
    assert.equal(reads,1);
    assert.equal(data.has_more,false);
    assert.equal(checkedMarket(json(data),scope).trades.length,n);
  }
});

test('public continuation preserves first-page metrics even across the 24h boundary',async()=>{
  const first=snapshot(101),second=recent(101);
  const args=[];
  const data=await marketSnapshot(async(...input)=>{args.push(input);return args.length===1?first:second;},2,60);
  assert.deepEqual(args,[['market_data',2,0n,0n,100,60],['market_recent',2,0n,202n,100]]);
  assert.equal(data.trades.length,100);
  assert.equal(data.volume_24h,101_000_000n);
  const view=checkedMarket(json(data),scope);
  const older=await olderTrades(async(...input)=>{
    assert.deepEqual(input,['market_recent',2,4n,202n,100]);
    return recent(101,1);
  },2,4n,202n);
  const prev=view.trades.at(-1),end=checkedOlder(json(older),view,prev);
  assert.deepEqual(end,{trades:[t],has_more:false});
  for(const delta of [{high_water:204n},{asset:1},{interval_secs:300},{has_more:false},
    {trades:[trade(100)]},{next_after:101n},
    {trades:[second.trades[0],{...trade(100),price:1n},...second.trades.slice(2)]}]){
    let n=0;
    await assert.rejects(marketSnapshot(async()=>n++?{...second,...delta}:first,2,60));
  }
});

test('long sparse retained tapes stay at two refresh queries and one per older page',async()=>{
  const n=64_511,first=snapshot(n),tail=recent(n),args=[];
  const read=async(...input)=>{
    args.push(input);
    if(args.length===1)return first;
    return args.length===2?tail:recent(n,n-100);
  };
  const view=checkedMarket(json(await marketSnapshot(read,2,60)),scope);
  const prev=view.trades.at(-1);
  const older=json(await olderTrades(read,2,BigInt(prev.id),first.high_water));
  assert.deepEqual(args,[['market_data',2,0n,0n,100,60],['market_recent',2,0n,129022n,100],
    ['market_recent',2,128824n,129022n,100]]);
  const page=checkedOlder(older,view,prev);
  assert.deepEqual(page.trades,json(prints(n-100,100,-1)));
  assert.ok(page.has_more);
  for(const delta of [{asset:1},{high_water:'129024'},{before:'42'},{has_more:false},
    {trades:[prev,...page.trades.slice(1)]},{trades:page.trades.slice(1)},
    {trades:[{...page.trades[0],at_ns:'2'},...page.trades.slice(1)]}]){
    assert.throws(()=>checkedOlder({...older,...delta},view,prev));
  }
  for(const delta of [{high_water:129024n},{asset:1},{code:5},{trades:[]},{next_after:1n},
    {trades:tail.trades}]){
    await assert.rejects(olderTrades(async()=>({...recent(n,n-100),...delta}),2,128824n,129022n));
  }
});

test('an older execution may extend only the oldest loaded candle and visible rolling window',async()=>{
  const first=snapshot(301),tail=recent(301),minute=60_000_000_000n;
  first.now_ns=tail.trades[0].at_ns=minute;
  first.open_24h=first.candles[0].open=first.candles[0].high=price+100n;
  first.volume_24h+=1n;
  first.candles[0].volume-=amount;
  first.candles.push({start_ns:minute,open:price,high:price,low:price,close:price,volume:amount});
  const source=json(await marketSnapshot(async name=>name==='market_data'?first:tail,2,60));
  const [partial,full]=source.candles;
  assert.equal(checkedMarket(source,scope).open_24h,String(price+100n));
  for(const delta of [{volume_24h:'100000000'},{open_24h:'0'},
    {candles:[partial,{...full,volume:String(amount+1n)}]},
    {candles:[{...partial,close:partial.open},full]},
    {candles:[{...partial,volume:String(98n*amount)},full]},
    {candles:[full]},{now_ns:'86460000000001'}]){
    assert.throws(()=>checkedMarket({...source,...delta},scope));
  }
  const stale={...source,now_ns:'86460000000001',volume_24h:'0',open_24h:'0'};
  assert.equal(checkedMarket(stale,scope).volume_24h,'0');
});

test('an incomplete private export cannot mix a new revision, caller, or duplicate transfer',async()=>{
  const principal={toUint8Array:()=>new Uint8Array([1])};
  const row=key=>({key,kind:2,status:4});
  const first={owner:[1],revision:99n,wallet:{wallet:{member:true}},
    markets:[1,2,3,4].map(asset=>({asset,orders:[],fills:[]})),
    inbox:[{receipt:{key:67n}}],retired:Array.from({length:64},(_,i)=>row(BigInt(i+1))),has_more:true};
  const second={owner:[1],revision:99n,code:0,retired:[row(66n)],has_more:false};
  const read=last=>accountSnapshot(async(method,...args)=>{
    if(method==='account_snapshot')return first;
    if(method==='account_archive')return {owner:[1],revision:99n,code:0,orders:[],fills:[],has_more:false};
    assert.equal(method,'account_retired');
    assert.deepEqual(args,[99n,64n]);
    return last;
  },principal);
  const all=await read(second);
  assert.equal(all.retired.length,65);
  for(const change of [{owner:[2]},{revision:100n},{code:10},{retired:[row(67n)]},
    {retired:[row(1n)]},{retired:[]},{retired:[{...row(65n),status:2}]},{has_more:true}])
    await assert.rejects(read({...second,...change}));
});
