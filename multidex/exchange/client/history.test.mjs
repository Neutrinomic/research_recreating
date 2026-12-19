import test from 'node:test';
import assert from 'node:assert/strict';
import {timeline,balanceChanges,filterActivity,activityCSV,resolveOrder} from './history.mjs';
import {accountSnapshot,orderReceipt} from '../test/snapshots.mjs';

const key='18446744073709551615';
const stamp='1620328630000000032';
const fixture=()=>{
  const assets=['ckUSDC','ckBTC','ckETH','ICP','ckSOL'].map((symbol,asset)=>({
    asset,symbol,ledger:'ledger-'+asset,frozen:false,decimals:[6,8,18,8,9][asset],free:'0',held:'0',locked:'0'}));
  const caller={principal:'Alice',exchange:'test',wallet:{assets},ledgers:assets.map(a=>a.ledger)};
  const markets=assets.slice(1).map(({asset,symbol})=>({asset,symbol,orders:[],fills:[]}));
  const fill={id:'2',price:'900000000',amount:'1000000000000000001',gross:'9000000',
    fee:'9000',side:0,maker:false,at_ns:stamp,key};
  markets[1].fills.push(fill,{...fill,id:'10',side:1,maker:true,fee:'4500'});
  const request={asset:0,kind:2,key:'34',status:4,amount:'999000',fee:'1000',block:'0',
    created:String(BigInt(stamp)+1n)};
  const data={schema:'multidex-icrc-desk/v1',exchange:caller.exchange,principal:caller.principal,
    revision:'100',as_of_ns:String(BigInt(stamp)+3n),markets,assets:structuredClone(assets),
    transfers:[{...request,key:'19',status:3},{...request,kind:3,key:'22',status:1}],
    retired:[request,{...request,key:'99',status:6,created:String(BigInt(stamp)-1n)}]};
  return {caller,data};
};

test('balance changes include held and locked atoms without counting a reservation as a loss',()=>{
  const {data}=fixture();
  const usd={...data.assets[0],free:'2980000',held:'10010000',locked:'1000000'};
  const eth={...data.assets[2],free:'1000000000000000001',frozen:true};
  assert.deepEqual(balanceChanges([usd,eth],[13990000n,1000000000000000000n]),[
    ['ckUSDC','2.98','10.01','1','13.99','0'],
    ['ckETH · Frozen','1.000000000000000001','0','0','1.000000000000000001','+0.000000000000000001']]);
  assert.equal(balanceChanges([usd],[25000000n])[0][5],'-11.01');
});

test('same-millisecond fills and receipts retain exact amounts, identity, status and fee basis',()=>{
  const {data,caller}=fixture();
  const rows=timeline(data,caller);
  assert.deepEqual(rows.map(r=>r.key),['19','22','34',key,key,'99']);
  assert.deepEqual(rows.map(r=>r.fee_state),['Quoted','Quoted','Charged','Charged','Charged','Not charged']);
  assert.deepEqual(rows.map(r=>r.fee),['0.001','0.001','0.001','0.0045','0.009','0']);
  assert.equal(rows[2].block,'0');
  assert.equal(rows[0].block,'');
  assert.deepEqual(rows.filter(r=>r.type==='fill').map(r=>r.trade_id),['10','2']);
  const [fill]=filterActivity(rows,{symbol:'ckETH',kind:'fill',search:'  MAKER '});
  assert.deepEqual([fill.amount,fill.market,fill.price,fill.gross,fill.fee_asset],
    ['1.000000000000000001','ckETH-ckUSDC','9','9','ckUSDC']);
  assert.equal(filterActivity(rows,{search:key}).length,2);
  assert.equal(filterActivity(rows,{search:'retired',kind:'withdrawal',symbol:'ckUSDC'}).length,2);
  assert.equal(filterActivity(rows,{search:'deposit',kind:'withdrawal'}).length,0);
  assert.equal(filterActivity(rows,{kind:'deposit'})[0].detail,'Direct deposit');
  assert.ok(!JSON.stringify(rows).includes(caller.principal));
});

test('inclusive browser-local dates cover both sides of daylight saving boundaries',()=>{
  const tz=process.env.TZ;
  try {
    process.env.TZ='America/New_York';
    for (const [day,start,end] of [
      ['2026-03-08','2026-03-08T05:00:00Z','2026-03-09T04:00:00Z'],
      ['2026-11-01','2026-11-01T04:00:00Z','2026-11-02T05:00:00Z']]) {
      const ms=Date.parse(start), next=Date.parse(end);
      const rows=[ms-1,ms,next-1,next].map(t=>({time:new Date(t).toISOString()}));
      assert.deepEqual(filterActivity(rows,{from:day,to:day}),rows.slice(1,3));
    }
  } finally {
    if(tz===undefined)delete process.env.TZ;
    else process.env.TZ=tz;
  }
});

test('activity refuses mixed profiles, unscoped pages and duplicate receipt or fill identities',()=>{
  for (const change of [
    d=>{d.principal='Bo';}, d=>{d.exchange='other';}, d=>{d.revision=100;},
    d=>{d.assets[4].ledger='other';}, d=>{d.markets[1].asset=4;},
    d=>{d.retired[1].key=d.transfers[0].key;}, d=>{d.retired[1].status=3;},
    d=>{d.markets[0].fills.push(d.markets[1].fills[0]);}, d=>{d.transfers[0].key=Number(key);},
    d=>{delete d.retired;}
  ]) {
    const {caller,data}=fixture();
    change(data);
    assert.throws(()=>timeline(data,caller),/Inconsistent/);
  }
});

test('filtered CSV keeps original decimal strings and quotes formula-like free text',()=>{
  const {caller,data}=fixture();
  const rows=filterActivity(timeline(data,caller),{kind:'fill'});
  const csv=activityCSV(rows);
  assert.equal(csv.trim().split('\r\n').length,3);
  assert.ok(csv.includes('"'+key+'"'));
  assert.ok(csv.includes('"1.000000000000000001"'));
  assert.ok(!csv.includes('Retired'));
  const detail='a,"z"';
  assert.ok(activityCSV([{...rows[0],detail}]).includes('"a,""z"""'));
  for(const s of ['=1+1','+1','-1','@name','\tref','\rref','\nref','   =x']) {
    assert.ok(activityCSV([{...rows[0],detail:s}]).includes('"\''+s+'"'));
  }
});

const principal={toUint8Array:()=>new Uint8Array([5])};
const wire=data=>JSON.parse(JSON.stringify(data,(_,v)=>typeof v==='bigint'?String(v):v));
const execution=(id,key=7n)=>({asset:1,fill:{id,key,side:0,amount:1n,price:200_000_000n,
  at_ns:BigInt(stamp)+id,maker:true,gross:2n,fee:0n}});
const ticket=(id,key,filled,status=3)=>({asset:1,order:{id,key,filled,status,amount:200n,side:0,kind:0,
  gross:2n*filled,fee:0n,held:status===1?10n:0n,price:200_000_000n,route_peer:0n,deadline_ns:0n}});
function splitAccount(){
  const {caller,data}=fixture();
  const {markets}=data;
  for(const m of markets)m.fills=[];
  markets[0].orders.push(ticket(1n,7n,130n,1).order,ticket(201n,14n,0n).order);
  markets[0].fills.push(execution(301n).fill);
  const owner=[5],revision=901n;
  const head={owner,revision,wallet:{wallet:{member:true}},markets,inbox:[],retired:[],has_more:false};
  const pages=[0,64,128].map(offset=>({owner,revision,code:0,has_more:offset<128,
    orders:offset===0?[ticket(4n,9n,0n)]:[],
    fills:Array.from({length:offset===128?1:64},(_,i)=>execution(BigInt(offset+i+1)*2n))}));
  const calls=[];
  const read=()=>accountSnapshot(async(method,...args)=>{
    calls.push([method,...args]);
    return method==='account_snapshot'?head:pages.shift();
  },principal);
  return {caller,data,pages,read,calls,head};
}

test('one-revision account export joins surviving makers with earlier executions and closed orders',async()=>{
  const {caller,data,calls,read,head}=splitAccount();
  const {markets}=await read();
  assert.deepEqual(calls,[['account_snapshot'],['account_archive',901n,0n,0n],
    ['account_archive',901n,4n,128n],['account_archive',901n,4n,256n]]);
  assert.equal(head.markets[0].fills.length,1);
  assert.deepEqual(markets[0].orders.map(o=>o.id),[1n,4n,201n]);
  assert.equal(markets[0].orders[1].archived,true);
  assert.equal(markets[0].fills.length,130);
  const rows=filterActivity(timeline({...data,markets:wire(markets)},caller),{kind:'fill'});
  assert.equal(rows[0].source,'Current');
  assert.equal(filterActivity(rows,{search:'Archived'}).length,129);
  assert.equal(rows.at(-1).trade_id,'2');
  assert.equal(activityCSV(rows).trim().split('\r\n').length,131);
});

test('unfunded guest skips the private archive, invalid account pages abort the entire export',async()=>{
  const {head,read,calls}=splitAccount();
  head.wallet.wallet.member=false;
  head.markets[0]={asset:1,orders:[],fills:[]};
  await read();
  assert.deepEqual(calls,[['account_snapshot']]);
  for(const change of [
    p=>{p[1].owner=[2];},p=>{p[1].revision+=1n;},p=>{p[1].code=10;},p=>{p[1].fills=[];},
    p=>{p[2].fills=[];},p=>{p[2].fills[0].fill.id=256n;},p=>{p[2].fills[0].fill.id=301n;},
    p=>{p[2].fills[0].fill.key=9n;},p=>{p[2].fills[0].asset=2;},
    p=>{p[1].fills[0].fill.fee=1n;},p=>{p[0].orders[0].order.held=1n;},
    p=>{p[0].orders[0].order.id=201n;},p=>{p[0].orders[0].order.key=7n;},
  ]){
    const {pages,read}=splitAccount();
    change(pages);
    await assert.rejects(read());
  }
});

test('bounded receipt lookup pins global watermarks, skips unrelated trades and ignores later fills',async()=>{
  const order=ticket(82n,7n,2n,1);
  const first=Array.from({length:200},(_,i)=>execution(2n*BigInt(i+1),i?12n:7n));
  const calls=[];
  const call=async(method,...args)=>{
    calls.push([method,...args]);
    if(method==='order_status')return [{some:order}];
    return {code:0,gap:false,high_water:580n,has_more:!args[0],next_after:args[0]?502n:400n,
      fills:args[0]?[execution(450n),execution(502n)]:first};
  };
  const result=await orderReceipt(call,1,7n);
  assert.deepEqual(result.fills.map(f=>f.id),[2n,450n]);
  assert.deepEqual(calls,[['order_status',[7n]],['my_fill_page',0n,0n,200],['my_fill_page',400n,580n,200]]);
  for(const invalid of [{gap:true},{high_water:589n},{next_after:504n},{fills:[execution(399n)]},
    {fills:[execution(502n,8n)]},{code:2}]) {
    await assert.rejects(orderReceipt(async(method,...args)=>{
      const page=await call(method,...args);
      return args[0]===400n?{...page,...invalid}:page;
    },1,7n));
  }
  const long=await orderReceipt(async(method,after)=>method==='order_status'?[{some:order}]:
    {code:0,gap:false,high_water:900n,has_more:true,next_after:after+200n,
      fills:Array.from({length:200},(_,i)=>execution(after+BigInt(i+1),12n))},1,7n);
  assert.deepEqual(long,{order:order.order,fills:[]});
});

test('browser recovery checks the owner and reviewed key before using earlier order slices',async()=>{
  const order=wire(ticket(12n,7n,2n).order);
  const fills=wire([execution(44n).fill,execution(201n).fill]);
  const active={user:'Alice',principal:'a',exchange:'dex',book:{asset:1,orders:[order],fills}};
  const item={type:'cancel',user:'Alice',token:1,key:'7',generation:'first'};
  const response={principal:'a',exchange:'dex',code:0,market:1,order,fills};
  const calls=[];
  const post=async query=>{calls.push(query);return response;};
  assert.equal((await resolveOrder(active,item,post)).order.id,'12');
  assert.deepEqual(calls,[]);
  active.book.fills=fills.slice(1);
  assert.deepEqual((await resolveOrder(active,item,post)).fills,fills);
  active.book={asset:1,orders:[],fills:[]};
  assert.equal((await resolveOrder(active,item,post)).order.status,3);
  assert.deepEqual(calls,Array(2).fill({type:'status',key:'7',user:'Alice',market:1}));
  for(const change of [{principal:'b'},{exchange:'other'},{market:2},{order:{...order,key:'8'}},
    {fills:fills.slice(1)},{fills:[fills[0],fills[0]]}])
    await assert.rejects(resolveOrder(active,item,async()=>({...response,...change})));
  const reviewed={...item,type:'replace',amount:order.amount,price:order.price,deadline:'0'};
  await assert.rejects(resolveOrder(active,{...reviewed,amount:'1'},post));
  assert.equal((await resolveOrder(active,reviewed,post)).order.id,'12');
  const swap={...reviewed,type:'swap',buyKey:'32',target:2,buyAmount:'9',buyPrice:'25'};
  const paired=async()=>({...response,fills:[],order:{...order,status:2,kind:2,side:1,route_peer:'32',filled:'200'},
    related:{asset:2,order:{...order,key:'32',route_peer:'7',kind:2,status:2,amount:'9',filled:'9',price:'25'}}});
  assert.equal((await resolveOrder(active,swap,paired)).order.route_peer,'32');
  await assert.rejects(resolveOrder(active,{...swap,buyKey:'31'},paired));
  await assert.rejects(resolveOrder(active,{...swap,target:4},paired));
  await assert.rejects(resolveOrder(active,{...swap,buyAmount:'10'},paired));
});

function directAccount(size=4) {
  const {head,caller,data}=splitAccount();
  for(const m of head.markets){m.orders=[];m.fills=[];}
  const market=head.markets[3],asset=4,owner=head.owner,revision=head.revision;
  const archive={owner,revision,code:0,orders:[],fills:[],has_more:false};
  const direct=[],calls=[];
  for(let i=1;i<=size;i++){
    const sale=i===1,exact=sale||i===3,settled=i<=2,side=sale?1:0,status=settled?2:5;
    const amount=1_000_000_000n,input=sale?amount:i===2?12_000_000n:10_010_000n;
    const id=BigInt(i),request=i===size?BigInt(key):id;
    const limit=1_000_000_000n,created_ns=BigInt(stamp)+id,deadline_ns=created_ns+90_000_000_000n;
    const base=settled?amount:0n,gross=settled?10_000_000n:0n,fee=gross/1_000n;
    const target=exact?amount:0n,spent=sale?base:gross+fee;
    const order={id,key:request,route_peer:0n,kind:exact?5:4,side,price:limit,
      amount:exact?target:base,filled:base,gross,fee,status,created_ns,deadline_ns,held:0n};
    const item={code:0,key:request,asset,side,exact,input,limit,minimum:sale?9_900_000n:amount,
      created_ns,deadline_ns,status,reason:settled?0:exact?1:2,base,gross,fee,target,spent,
      received:sale?gross-fee:base,remaining:input-spent,first_fill:settled?id:0n,last_fill:sale?1n:settled?3n:0n};
    direct.push(item);
    if(sale)archive.orders.push({asset,order});
    else market.orders.push(order);
    if(settled)for(let f=id;f<=item.last_fill;f++){
      const n=sale?1n:2n;
      const fill={id:f,key:request,side,maker:false,amount:base/n,price:limit,gross:gross/n,fee:fee/n,at_ns:created_ns};
      if(sale)archive.fills.push({asset,fill});
      else market.fills.push(fill);
    }
  }
  const pages=[{owner,revision,items:direct.slice(0,64),more:size>64}];
  if(size>64)pages.push({owner,revision,items:direct.slice(64),more:false});
  const read=async()=>{
    const snap=await accountSnapshot(async(method,...args)=>{
      if(method==='account_snapshot')return head;
      if(method==='account_archive')return archive;
      calls.push([method,...args]);
      return pages.shift();
    },principal);
    return wire({...data,revision:snap.revision,markets:snap.markets,direct:snap.direct,transfers:[],retired:[]});
  };
  return {caller,read,calls,pages,archive};
}

test('direct swaps preserve authorization, unused input and exact targets without duplicating fill charges',async()=>{
  const {caller,read,calls}=directAccount();
  const data=await read();
  assert.deepEqual(calls,[['direct_page',0n,64]]);
  const rows=timeline(data,caller),summaries=filterActivity(rows,{kind:'direct',symbol:'ckSOL'});
  assert.equal(rows.length,7);
  assert.deepEqual(summaries.map(r=>[r.status,r.mode,r.side,r.source]),[
    ['Killed','Partial allowed','Buy','Current'],['Killed','Exact','Buy','Current'],
    ['Settled','Partial allowed','Buy','Current'],['Settled','Exact','Sell','Archived']]);
  const [killed,exact,buy,sell]=summaries;
  assert.deepEqual([killed.key,killed.amount,killed.remaining,killed.direct_fee,killed.fee_state],
    [key,'0','10.01','0','Not charged']);
  assert.ok(killed.reason&&exact.reason&&killed.reason!==exact.reason);
  assert.deepEqual([exact.target,exact.spent,exact.received,exact.limit],['1','0','0','10']);
  assert.deepEqual([buy.spent,buy.input,buy.remaining,buy.received,buy.direct_fee,buy.first_fill,buy.last_fill],
    ['10.01','12','1.99','1','0.01','2','3']);
  assert.deepEqual([sell.input,sell.input_asset,sell.minimum,sell.received,sell.output_asset,sell.direct_gross],
    ['1','ckSOL','9.9','9.99','ckUSDC','10']);
  assert.ok(summaries.every(r=>r.gross===''&&r.fee===''));
  assert.deepEqual(filterActivity(rows,{search:'Direct swap · Buy',kind:'fill'}).map(r=>r.fee),['0.005','0.005']);
  const csv=activityCSV(rows).trim().split('\r\n');
  assert.ok(csv[0].includes('"direct_fee"')&&csv[0].includes('"deadline_ns"'));
  assert.ok(csv[1].includes('"'+key+'"')&&!csv.join('').includes('undefined'));
  for(const change of [
    x=>{x.direct.pop();},x=>{x.direct.push(x.direct[0]);},x=>{x.direct[0].asset=1;},
    x=>{x.direct[0].received='10000000';},x=>{x.direct[1].remaining='0';},
    x=>{x.direct[2].status=2;},x=>{x.direct[3].reason=0;},x=>{x.direct[1].exact=true;},
  ]){
    const changed=structuredClone(data);
    change(changed);
    assert.throws(()=>timeline(changed,caller),/Inconsistent/);
  }
});

test('direct receipt pages stop at the ticket count and require a matching revision and caller projection',async()=>{
  const {caller,read,calls}=directAccount(65);
  const data=await read();
  assert.equal(filterActivity(timeline(data,caller),{kind:'direct'}).length,65);
  assert.deepEqual(calls,[['direct_page',0n,64],['direct_page',64n,64]]);
  for(const change of [
    p=>{p[0].more=false;},p=>{p[1].more=true;},p=>{p[1].revision++;},
    p=>{p[0].owner=[];},p=>{p[1].owner=[];},
    p=>{p[1].items=[];},p=>{p[1].items[0].key=64n;},p=>{p[1].items[0].key=65n;},
    p=>{p[0].items.reverse();},p=>{p[0].items[0].first_fill=0n;},p=>{p[0].items[1].last_fill=2n;},
    p=>{p[0].items[1].asset=1;},p=>{p[0].items[1].limit++;},p=>{p[0].items[1].deadline_ns++;},
    (_,a)=>{a.fills[0].fill.maker=true;},(_,a)=>{a.fills[0].fill.price--;},
  ]){
    const {pages,archive,read}=directAccount(65);
    change(pages,archive);
    await assert.rejects(read());
  }
});

test('a partial sale leaves base unspent and a dust-sized exact buy has a zero target',async()=>{
  const {caller,read,pages,archive}=directAccount();
  const sell=pages[0].items[0],ticket=archive.orders[0].order;
  Object.assign(sell,{exact:false,target:2_000_000_000n,input:2_000_000_000n,remaining:1_000_000_000n});
  Object.assign(ticket,{kind:4,amount:sell.input});
  const data=await read();
  const dust=data.direct[2];
  Object.assign(dust,{input:'1',remaining:'1',target:'0',reason:4});
  data.markets[3].orders.find(o=>o.key===dust.key).amount='0';
  const rows=filterActivity(timeline(data,caller),{kind:'direct'});
  const partial=rows.find(r=>r.side==='Sell'),killed=rows.find(r=>r.key===dust.key);
  assert.deepEqual([partial.mode,partial.input,partial.spent,partial.remaining,partial.input_asset],
    ['Partial allowed','2','1','1','ckSOL']);
  assert.deepEqual([killed.mode,killed.status,killed.target,killed.remaining],['Exact','Killed','0','0.000001']);
});

function pairedAccount(size=2){
  const {head,caller,data}=splitAccount();
  for(const m of head.markets){m.orders=[];m.fills=[];}
  head.wallet.wallet.assets=data.assets;
  const {owner,revision}=head,calls=[],items=[];
  const archive={owner,revision,code:0,orders:[],fills:[],has_more:false};
  for(let i=1;i<=size;i++){
    const settled=i===1,status=settled?2:5,sell_key=BigInt(i),buy_key=BigInt(key)-sell_key;
    const created_ns=BigInt(stamp)+sell_key,deadline_ns=created_ns+60_000_000_000n;
    const r={code:0,sell_key,buy_key,source:1,target:4,requested:10_000_000n,floor:20_000_000_000n,
      cap:1_100_000_000n,absolute:1_000_000_000n,full:2_000_000_000n,created_ns,deadline_ns,status,
      reason:settled?0:3,free_source:0n,free_quote:0n,free_target:0n,sale_plan:[],buy_plan:[],
      sold:0n,received:0n,sale_gross:0n,sale_fee:0n,buy_gross:0n,buy_fee:0n,residual:0n,
      first_fill:0n,last_sale:0n,last_fill:0n};
    // Two equal bids plus one ask. Selling one atom less loses two net
    // quote atoms at this fee boundary. One quote atom remains unused.
    if(settled)Object.assign(r,{sold:5_000_000n,received:1_000_000_000n,sale_gross:10_030_000n,
      sale_fee:10_030n,buy_gross:10_009_960n,buy_fee:10_009n,residual:1n,first_fill:5n,last_sale:6n,last_fill:7n});
    items.push(r);
    for(const side of [1,0]){
      const asset=side?r.source:r.target;
      const order={id:2n*sell_key-BigInt(side),key:side?sell_key:buy_key,route_peer:side?buy_key:sell_key,
        kind:6,side,price:side?r.floor:r.cap,amount:side?r.requested:r.received,held:0n,
        filled:side?r.sold:r.received,gross:side?r.sale_gross:r.buy_gross,fee:side?r.sale_fee:r.buy_fee,
        status,created_ns,deadline_ns};
      if(!settled){head.markets[asset-1].orders.push(order);continue;}
      archive.orders.push({asset,order});
      const count=side?2n:1n;
      for(let j=0n;j<count;j++)archive.fills.push({asset,fill:{id:(side?5n:7n)+j,key:order.key,
        side,maker:false,amount:order.filled/count,price:side?20_060_000_000n:1_000_996_000n,
        gross:order.gross/count,fee:order.fee/count,at_ns:created_ns}});
    }
  }
  const pages=[{owner,revision,items:items.slice(0,64),more:size>64}];
  if(size>64)pages.push({owner,revision,items:items.slice(64),more:false});
  const read=async()=>{
    const snap=await accountSnapshot(async(method,...args)=>{
      if(method==='account_snapshot')return head;
      if(method==='account_archive')return archive;
      calls.push([method,...args]);
      return pages.shift();
    },principal);
    return wire({...data,revision:snap.revision,markets:snap.markets,direct:snap.direct,partial:snap.partial,
      transfers:[],retired:[]});
  };
  return {caller,read,calls,pages,archive,head,items};
}

test('paired activity joins both legs by permanent key and retains the original authorizations',async()=>{
  const {caller,read,calls}=pairedAccount();
  const data=await read(),rows=timeline(data,caller);
  assert.deepEqual(calls,[['partial_page',0n,64]]);
  assert.deepEqual(data.direct,[]);
  assert.equal(rows.length,5);
  const summaries=filterActivity(rows,{kind:'partial',symbol:'ckSOL'});
  const [killed,settled]=summaries;
  assert.deepEqual(filterActivity(rows,{kind:'partial',symbol:'ckBTC'}),summaries);
  assert.deepEqual([killed.status,killed.source,killed.sold,killed.received,killed.remaining,killed.fee_state],
    ['Killed','Current','0','0','0.1','Not charged']);
  assert.match(killed.reason,/proportional/i);
  assert.deepEqual([settled.status,settled.source,settled.requested,settled.sold,settled.remaining,settled.input_asset,
    settled.received,settled.output_asset,settled.residual],['Settled','Archived','0.1','0.05','0.05','ckBTC','1','ckSOL','0.000001']);
  assert.deepEqual([settled.absolute,settled.full,settled.floor,settled.cap,settled.sale_fee,settled.buy_fee,
    settled.first_fill,settled.last_sale,settled.last_fill],['1','2','200','11','0.01003','0.010009','5','6','7']);
  assert.ok(summaries.every(r=>r.fee===''&&r.gross===''));
  const fills=filterActivity(rows,{kind:'fill',search:settled.buy_key});
  assert.deepEqual(fills.map(r=>[r.trade_id,r.fee]),[['7','0.010009'],['6','0.005015'],['5','0.005015']]);
  assert.ok(fills.every(r=>r.sell_key===settled.key&&r.buy_key===settled.buy_key));
  assert.match(fills[0].detail,/^Partial swap · Buy/);
  assert.match(fills[1].detail,/^Partial swap · Sell/);
  const csv=activityCSV(rows).trim().split('\r\n');
  assert.equal(csv.length,6);
  for(const name of ['sell_key','buy_key','residual','absolute','full','last_sale'])assert.ok(csv[0].includes('"'+name+'"'));
  const mixed=activityCSV([...summaries,{...settled,type:'direct'}]).split('\r\n')[0].split(',');
  assert.equal(new Set(mixed).size,mixed.length);
  for(const change of [
    x=>{x.partial.pop();},x=>{x.partial.push(x.partial[0]);},x=>{x.partial[0].source=2;},
    x=>{x.partial[0].residual='0';},x=>{x.partial[0].absolute='1000000001';},x=>{x.partial[0].full='2000000001';},
    x=>{x.markets[3].orders[0].route_peer='2';},x=>{x.markets[0].orders[1].amount='0';},
    x=>{x.markets[3].fills=[];},x=>{x.markets[0].fills[1].fee='0';},x=>{x.markets[0].fills[0].id='1';},
  ]){
    const changed=structuredClone(data);
    change(changed);
    assert.throws(()=>timeline(changed,caller),/Inconsistent/);
  }
});

test('paired page revision, owner, linked tickets, ordered fills and net proceeds must all agree',async()=>{
  const {caller,read,calls}=pairedAccount(65);
  assert.equal(filterActivity(timeline(await read(),caller),{kind:'partial'}).length,65);
  assert.deepEqual(calls,[['partial_page',0n,64],['partial_page',64n,64]]);
  for(const change of [
    ({pages:p})=>{p[1].owner=[2];},({pages:p})=>{p[1].revision++;},({pages:p})=>{p[1].items=[];},
    ({pages:p})=>{p[0].more=false;},({pages:p})=>{p[0].items.reverse();},({pages:p})=>{p[1].items[0].sell_key=64n;},
  ]){
    const sample=pairedAccount(65);
    change(sample);
    await assert.rejects(sample.read());
  }
  for(const change of [
    (r,a)=>{a.orders.pop();},(r,a)=>{a.orders[0].order.route_peer=4n;},(r,a)=>{a.orders[1].order.kind=2;},
    (r,a)=>{a.fills[0].fill.maker=true;},(r,a)=>{a.fills[0].fill.id=3n;},(r,a)=>{a.fills[2].fill.price+=100n;},
    (r,a)=>{a.fills[2].fill.id=8n;r.last_fill=8n;},(r,a)=>{a.fills[1].fill.at_ns++;},
    r=>{r.buy_key--;},r=>{r.target=3;},r=>{r.last_sale++;},r=>{r.residual--;},r=>{r.sale_fee++;},
    r=>{r.floor++;},r=>{r.absolute++;},r=>{r.full++;},r=>{r.deadline_ns++;},r=>{r.free_quote=1n;},
    (r,a,killed)=>{killed.reason=0;},(r,a,killed)=>{killed.first_fill=8n;},
    (r,a)=>{
      // Consistent totals but an unnecessarily large sale.
      r.full=1_000_000_000n;r.sold++;r.sale_gross+=2n;r.residual+=2n;
      a.orders[0].order.filled++;a.orders[0].order.gross+=2n;
      a.fills[1].fill.amount++;a.fills[1].fill.gross+=2n;
    },
  ]){
    const {items,read,archive}=pairedAccount();
    change(items[0],archive,items[1]);
    await assert.rejects(read(),String(change));
  }
});
