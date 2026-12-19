import test from 'node:test';
import assert from 'node:assert/strict';
import {stageFunding,stageReview,stageOutcome,checkedStage,checkedStagePage,setupStaging} from './staging.mjs';
import {timeline,activityCSV} from './history.mjs';

const SECOND=1_000_000_000n,start=1_900_000_000_000_000_000n;
const ns=seconds=>String(start+BigInt(seconds)*SECOND);
const date=n=>new Date(Number(BigInt(n)/1_000_000n)).toISOString();
const assets=['ckUSDC','ckBTC','ckETH','ICP','ckSOL'].map((symbol,asset)=>{
  const decimals=[6,8,18,8,9][asset];
  return {asset,symbol,decimals,free:String(100n*10n**BigInt(decimals)),held:'0',locked:'0',
    ledger:'ledger-'+asset,frozen:false};
});
const scope=(market=1)=>({market,user:'Alice',current:{user:'Alice',book:{asset:market},wallet:{assets},
  principal:'alice',exchange:'venue',ledgers:assets.map(a=>a.ledger)}});
const draft={side:0,amount:'0.2',limit:'100',seconds:15};
const mark={asset:1,code:0,now_ns:ns(0),epoch:'1'};
const key='9007199254740993';
const {item}=stageReview(draft,scope(),mark,key,date);
const held={code:0,key,asset:1,side:0,status:1,source:0,amount:'20000000',price:'10000000000',
  epoch:'1',reserved:'20020000',ordinal:'1',sequence:'2',created_ns:ns(1),deadline_ns:ns(15),
  final_ns:'0',gross:'0',fee:'0',order_id:'0',round:'0',mark:'0',dispatch_ns:'0',observed_ns:'0',applied_ns:'0'};
const released={...held,status:2,source:1,mark:'12000000000',round:'2',order_id:'2',gross:'19000000',fee:'19000',
  dispatch_ns:ns(3),observed_ns:ns(4),applied_ns:ns(5),final_ns:ns(6)};
const status=(r,request=item,code=0)=>stageOutcome({code,receipt:r},request,assets,date,n=>'Refused '+n);

test('staged FOK review pins both sides, native quantities, conservative fees and pricing epoch',()=>{
  const {pairs}=stageReview(draft,scope(),mark,key,date);
  assert.deepEqual(item,{type:'stage',user:'Alice',asset:1,key,side:0,price:'10000000000',amount:'20000000',
    epoch:'1',deadline:ns(15)});
  const labels=Object.fromEntries(pairs);
  assert.equal(labels.Reserved,'20.02 ckUSDC');
  assert.equal(labels['Free after reservation'],'79.98 ckUSDC');
  assert.equal(labels['Maximum fee'],'0.02 ckUSDC');
  for(const market of [1,2,3,4]){
    const a=assets[market];
    const sell=stageReview({...draft,side:1,amount:'0.1'},{...scope(market)},{...mark,asset:market},key,date);
    assert.equal(sell.item.amount,String(10n**BigInt(a.decimals-1)));
    assert.equal(Object.fromEntries(sell.pairs).Reserved,'0.1 '+a.symbol);
    assert.match(Object.fromEntries(sell.pairs)['Maximum fee'],/0.10%/);
  }
  const odd=stageFunding({...draft,amount:'0.00000001',limit:'100.00000001'},scope());
  assert.equal(odd.quote.gross,1n);
  assert.equal(odd.reserved,3n);
  for(const bad of [{side:2},{amount:'1'},{amount:'0'},{limit:'0'},{seconds:16},{limit:'1.000000001'}])
    assert.throws(()=>stageFunding({...draft,...bad},scope()));
  for(const bad of [{asset:2},{epoch:'0'},{now_ns:'0'},{now_ns:String(1n<<64n)}])
    assert.throws(()=>stageReview(draft,scope(),{...mark,...bad},key,date));
});

test('stage recovery validates held, filled, killed and refunded decisions with the original terms',()=>{
  assert.equal(status(held).final,true);
  const settled=Object.fromEntries(status(released).pairs);
  assert.equal(settled.Received,'0.2 ckBTC');
  assert.equal(settled.Spent,'19.019 ckUSDC');
  assert.equal(settled['Released reserve'],'1.001 ckUSDC');
  assert.equal(settled['Test indication'],'120 USD');
  assert.equal(settled['Order ID'],'#2');
  const killed={...released,status:3,gross:'0',fee:'0'};
  assert.match(status(killed).message,/killed/);
  for(const code of [4,5,6,7,8,9]){
    const r={...(code===9?killed:held),order_id:'0',status:code,final_ns:ns(code===5?15:8)};
    const row=Object.fromEntries(status(r).pairs);
    assert.equal(row['Released reserve'],'20.02 ckUSDC');
    assert.equal(row['Order ID'],'—');
  }
  const cancellation={...item,type:'stageCancel'};
  assert.ok(!status(held,cancellation).final);
  assert.match(status(held,cancellation,14).message,/blocked/);
  assert.ok(status(held,cancellation,14).final);
  assert.match(status(released,cancellation,13).message,/filled/);
  for(const code of [8,16])assert.ok(!status(null,item,code).final);
  assert.ok(status(null,item,10).final);
  for(const bad of [{amount:'1'},{side:1},{epoch:'2'},{reserved:'0'},{deadline_ns:ns(14)},
    {key:'1'},{asset:2},{sequence:'0'},{order_id:'0'},{mark:'0'},{dispatch_ns:ns(1)},
    {observed_ns:ns(2)},{applied_ns:ns(7)},{final_ns:ns(15)},{gross:'20000001'},{fee:'19001'}])
    assert.throws(()=>checkedStage({...released,...bad},item,assets));
  const anchor={...released,source:2,observed_ns:ns(-174)};
  assert.equal(checkedStage(anchor,item,assets),anchor);
  assert.throws(()=>checkedStage({...anchor,observed_ns:ns(-175)},item,assets));
  assert.throws(()=>status({...held,final_ns:ns(2)}));
  assert.throws(()=>status({...held,status:5,final_ns:ns(12)}));
});

test('staged receipt pagination pins owner order and revision',()=>{
  const rows=Array.from({length:33},(_,i)=>({...held,key:String(50-i),ordinal:String(33-i),sequence:String(500-i)}));
  const first={code:0,revision:'500',rows:rows.slice(0,32),next:'2',now_ns:ns(2)};
  const page=checkedStagePage(first,assets);
  const second={...first,rows:rows.slice(32),next:'0'};
  assert.deepEqual(checkedStagePage(second,assets,page).rows,rows);
  for(const bad of [{revision:'501'},{next:'1'},{now_ns:ns(0)},{rows:[]},{rows:[rows[0]]},
    {rows:[{...rows[32],key:rows[1].key}]},{rows:[{...rows[32],sequence:'500'}]}])
    assert.throws(()=>checkedStagePage({...second,...bad},assets,page));
  assert.throws(()=>checkedStagePage({...first,next:'0'},assets));
});

test('staged reviews reject stale market, identity, epoch and expiry without sending',async t=>{
  const original=globalThis.document,fields=new Map();
  const field=id=>{
    if(!fields.has(id))fields.set(id,{value:'',querySelectorAll:()=>[],replaceChildren(){}});
    return fields.get(id);
  };
  globalThis.document={getElementById:field};
  t.after(()=>{if(original)globalThis.document=original;else delete globalThis.document;});
  let current=scope(),next=0,epoch='1';
  const calls=[],reviews=[];
  const data=()=>({sample:null,mark:{...mark,epoch,publishers:['hnquv-oag','jrthu-lqh','3tmwp-pyi','vppfo-kij',
    'gllqn-eyk','ixidm-bil','3o2kh-jqm','vszzg-man','gw5mf-cqo'],latest:'0',active:[],published:'0',price:'0',
    source:0,dispatch_ns:'0',observed_ns:'0',applied_ns:'0',accepted:'0',fallbacks:'0',pending:'0',
    first_ns:'0',latest_ns:'0',anchor:'0',anchor_ns:'0',sequence:'0',warning_bps:'0',warning_ns:'0'}});
  const view=setupStaging({snapshot:()=>current,key:()=>String(++next),date,table(){},lines(){},
    post(item){calls.push(item);return item.type==='prices'?data():{code:0,revision:'1',rows:[],next:'0',now_ns:ns(0)};},
    refresh(){},describe:item=>reviews.push(item)});
  view.clear();view.controls(false,false);
  field('stageAmount').value='0.2';field('stageLimit').value='100';
  const submit=()=>field('stageForm').onsubmit({preventDefault(){}});
  await field('stageRefresh').onclick();
  await submit();
  assert.ok(view.valid(reviews[0]));
  assert.equal(field('stagePolicy').value,'fok');
  field('stagePolicy').value='limit';
  assert.ok(!view.valid(reviews[0]));
  field('stagePolicy').value='fok';
  field('stageLimit').value='99';
  assert.ok(!view.valid(reviews[0]));
  const late=submit();current=scope(2);await late;
  assert.equal(reviews.length,1);
  current=scope();epoch='2';await submit();
  assert.equal(reviews.length,1);
  assert.match(field('stageNotice').textContent,/epoch changed/);
  await field('stageRefresh').onclick();
  const stale=submit();view.clear();current={...scope(),user:'Bo'};await stale;
  assert.equal(reviews.length,1);
  assert.ok(calls.every(r=>['stagePage','prices'].includes(r.type)));
  assert.throws(()=>stageFunding(draft,current));
});

test('stage history reconciles the permanent FOK ticket, keeps initial reserves and does not double count fees',()=>{
  const markets=assets.slice(1).map(({asset,symbol})=>({asset,symbol,orders:[],fills:[]}));
  const order={...released,id:'2',kind:2,created_ns:released.final_ns,filled:released.amount,held:'0'};
  markets[0].orders.push(order);
  markets[0].fills.push({id:'1',key,at_ns:released.final_ns,price:'9500000000',side:0,
    amount:released.amount,gross:released.gross,fee:released.fee,maker:false});
  const data={schema:'multidex-icrc-desk/v1',exchange:'venue',principal:'alice',as_of_ns:ns(10),
    revision:'9',assets,markets,transfers:[],retired:[],stages:[released]};
  const rows=timeline(data,scope().current);
  assert.equal(rows.length,2);
  assert.equal(rows.find(r=>r.type==='stage').fee,'');
  assert.equal(rows.find(r=>r.type==='stage').reserved,'20.02');
  assert.match(activityCSV(rows),/test_usd/);
  order.fee='0';
  assert.throws(()=>timeline(data,scope().current));
});

const authorization={...item,policy:'limit'};
const pending={...held,status:17};
const resting={key,id:'2',kind:0,route_peer:'0',side:0,price:item.price,amount:item.amount,status:1,
  filled:'10000000',remaining:'10000000',held:'10010000',gross:'9500000',fee:'9500',
  created_ns:released.final_ns,deadline_ns:item.deadline};
const part={...released,status:18,gross:resting.gross,fee:resting.fee,order:resting};
const complete={...part,order:{...resting,status:2,filled:item.amount,remaining:'0',held:'0',
  gross:'19500000',fee:'14500'}};
const details=(r,request=authorization)=>Object.fromEntries(status(r,request).pairs);

test('a staged limit needs separate consent, including on recovery and cancellation',()=>{
  const review=stageReview({...draft,policy:'limit'},scope(),mark,key,date);
  assert.deepEqual(review.item,authorization);
  const terms=Object.fromEntries(review.pairs);
  assert.equal(terms['Partial fills'],'Allowed');
  assert.equal(terms.Reserved,'20.02 ckUSDC');
  assert.match(terms['Maker fee'],/0.05%/);
  assert.throws(()=>stageReview({...draft,policy:'unknown'},scope(),mark,key,date));
  assert.equal(details(pending).Status,'Held');
  for(const [wrong,request] of [[pending,item],[held,authorization],[part,item],[released,authorization]]){
    for(const type of ['stage','stageCancel'])assert.throws(()=>status(wrong,{...request,type}));
  }
  for(const code of [20,21,22,23,24,25]){
    const r={...(code===25?released:pending),status:code,gross:'0',fee:'0',order_id:'0',final_ns:ns(code===21?15:7)};
    assert.equal(details(r)['Released reserve'],'20.02 ckUSDC');
  }
});

test('ID recovery matches both exact handles and the reviewed terms before resolving the warning',()=>{
  const orderId=String((1n<<64n)-1n);
  const open={...part,order_id:orderId,order:{...resting,id:orderId}};
  const close={...open,order:{...open.order,status:3,held:'0'}};
  const request={...authorization,type:'cancelReleased',orderId,remaining:resting.remaining,held:resting.held};
  assert.equal(status(open,request).final,false);
  assert.equal(status(close,request).final,true);
  const row=details(close,request);
  assert.equal(row['Order ID'],'#'+orderId);
  assert.equal(row['Request key'],key);
  assert.equal(row['Returned on close'],'10.01 ckUSDC');
  assert.equal(row['Released reserve'],'10.5105 ckUSDC');
  for(const patch of [{orderId:key},{orderId:String(BigInt(orderId)-1n)},{key:orderId},
    {asset:2},{side:1},{epoch:'2'},{deadline:ns(14)},{remaining:'9999999'},{held:'10009999'}]){
    assert.throws(()=>status(open,{...request,...patch}),/mismatched staged order/);
  }
  assert.throws(()=>status(pending,request),/mismatched staged order/);
  for(const [receipt,code] of [[null,0],[null,8],[null,16],[open,251]]){
    const outcome=status(receipt,request,code);
    assert.ok(outcome.issue&&!outcome.final);
    assert.deepEqual(outcome.pairs,[['Order ID','#'+orderId],['Request key',key]]);
  }
});

test('expiry, a later maker fill and complete execution use the actual unspent remainder',()=>{
  const request={...authorization,type:'cancelReleased',orderId:'2',remaining:resting.remaining,held:resting.held};
  const later={...resting,filled:'15000000',remaining:'5000000',gross:'14500000',fee:'12000',held:'5005000'};
  const due={...part,order:{...later,status:4}};
  assert.ok(!status(due,request).final);
  assert.equal(details(due,request)['Returned on close'],undefined);
  for(const status of [3,4]){
    const row=details({...part,order:{...later,status,held:'0'}},request);
    assert.equal(row['Returned on close'],'5.005 ckUSDC');
    assert.equal(row['Total fee'],'0.012 ckUSDC');
    assert.equal(row.Filled,'0.15 ckBTC');
  }
  const filled=status(complete,request,13);
  assert.ok(filled.final);
  assert.match(filled.message,/filled before cancellation/);
  assert.equal(Object.fromEntries(filled.pairs)['Returned on close'],undefined);
  assert.throws(()=>status(part,request,13));
});

test('a released order review pins account, selection, market and both handles across pending payment recovery',t=>{
  const original=globalThis.document,fields=new Map();
  const field=id=>{
    if(!fields.has(id))fields.set(id,{value:'',querySelectorAll:()=>[],replaceChildren(){}});
    return fields.get(id);
  };
  globalThis.document={getElementById:field};
  t.after(()=>{if(original)globalThis.document=original;else delete globalThis.document;});
  let state=scope(),access={};
  const reviews=[],view=setupStaging({snapshot:()=>state,releaseAccess:()=>access,
    lines(){},date,describe:(...args)=>reviews.push(args)});
  const byId=field('stageCancelReleased'),byKey=field('stageCancel');
  view.clear();view.controls(false,false);
  view.result(status(part,authorization),key);
  assert.ok(byId.hidden&&byId.disabled&&!byKey.disabled);
  access={supported:true,enabled:true};
  view.result(status(pending,authorization),key);
  assert.ok(byId.hidden);
  view.result(status(part,authorization),key);
  view.controls(false,true);
  assert.ok(!byId.hidden&&!byId.disabled&&byKey.disabled);
  byId.onclick();
  const [target,heading,notice,pairs]=reviews[0],terms=Object.fromEntries(pairs);
  assert.equal(target.type,'cancelReleased');
  assert.equal(target.key,key);
  assert.equal(target.orderId,'2');
  assert.equal(target.principal,'alice');
  assert.equal(target.exchange,'venue');
  assert.equal(target.token,1);
  assert.ok(view.valid(target));
  assert.match(heading,/order #2/);
  assert.match(notice,/reduce the amount returned/);
  assert.deepEqual([terms.Limit,terms.Remaining,terms.Reserved,terms['Deadline in IC nanoseconds']],
    ['100 ckUSDC','0.1 ckBTC','10.01 ckUSDC',ns(15)]);
  const originalScope=state;
  for(const changed of [{market:2},{user:'Bo'},{current:scope().current}]){
    state={...originalScope,...changed};
    assert.ok(!view.valid(target));
  }
  state=originalScope;
  access.previous='another-review';
  assert.ok(!view.valid(target));
  delete access.previous;
  field('stageKey').value='2';field('stageKey').oninput();
  assert.ok(byId.disabled&&!view.valid(target));
  field('stageKey').value=key;field('stageKey').oninput();
  assert.ok(!view.valid(target));
  byId.onclick();
  assert.ok(view.valid(reviews[1][0]));
  view.result(status(complete,authorization),key);
  assert.ok(byId.hidden&&!view.valid(reviews[1][0]));
});

test('staged limits retain price savings while later fills, expiry and cancellation use the remaining hold',()=>{
  const first=details(part);
  assert.equal(first.Status,'Partially filled');
  assert.equal(first['Still held'],'10.01 ckUSDC');
  assert.equal(first['Released reserve'],'0.5005 ckUSDC');
  const final=details(complete);
  assert.equal(final.Status,'Filled');
  assert.equal(final.Spent,'19.5145 ckUSDC');
  assert.equal(final['Released reserve'],'0.5055 ckUSDC');
  assert.equal(final['Taker fee'],'0.0095 ckUSDC');
  assert.equal(final['Maker fee'],'0.005 ckUSDC');
  const due={...part,order:{...resting,status:4}};
  assert.equal(details(due)['Still held'],'10.01 ckUSDC');
  assert.match(status(due,authorization).message,/still held/);
  for(const state of [3,4]){
    const row=details({...part,order:{...resting,status:state,held:'0'}},{...authorization,type:'stageCancel'});
    assert.equal(row['Released reserve'],'10.5105 ckUSDC');
    assert.equal(row.Filled,'0.1 ckBTC');
  }
  const empty={...part,gross:'0',fee:'0',order:{...resting,filled:'0',remaining:item.amount,
    gross:'0',fee:'0',held:pending.reserved}};
  assert.equal(details(empty).Status,'Resting');
  for(const bad of [{id:'3'},{key:'5'},{kind:2},{created_ns:ns(3)},{deadline_ns:ns(16)},
    {status:2},{status:3},{held:'10009999'},{gross:'9400000'},{fee:'9499'},{remaining:'9999999'},
    {gross:'10000001'},{fee:'9600'},{route_peer:'1'}])assert.throws(()=>details({...part,order:{...resting,...bad}}));
  assert.throws(()=>details({...part,order:null}));
  assert.throws(()=>details({...pending,order:resting}));
});

test('sell limits hold base atoms and pay both maker and taker fees from proceeds across every native scale',()=>{
  for(const asset of [1,2,3,4]){
    const {item:sale}=stageReview({...draft,side:1,policy:'limit'},scope(asset),{...mark,asset},key,date);
    const half=String(BigInt(sale.amount)/2n);
    const order={...resting,side:1,amount:sale.amount,filled:half,remaining:half,held:half,
      gross:'11000000',fee:'11000'};
    const first={...part,asset,side:1,amount:sale.amount,reserved:sale.amount,gross:order.gross,fee:order.fee,order};
    assert.equal(details(first,sale)['Still held'],'0.1 '+assets[asset].symbol);
    const last=details({...first,order:{...order,status:2,remaining:'0',held:'0',filled:sale.amount,
      gross:'21000000',fee:'16000'}},sale);
    assert.equal(last.Received,'20.984 ckUSDC');
    assert.equal(last['Released reserve'],'0 '+assets[asset].symbol);
  }
});

test('account history links a packed staged limit, charging each fee at the execution time once',()=>{
  const markets=assets.slice(1).map(({asset,symbol})=>({asset,symbol,orders:[],fills:[]}));
  markets[0].orders.push({...complete.order,archived:true});
  const first={id:'1',key,at_ns:released.final_ns,price:'9500000000',side:0,
    amount:resting.filled,gross:part.gross,fee:part.fee,maker:false,archived:true};
  markets[0].fills.push(first,{...first,id:'2',at_ns:ns(8),price:item.price,maker:true,
    gross:'10000000',fee:'5000'});
  const data={schema:'multidex-icrc-desk/v1',exchange:'venue',principal:'alice',as_of_ns:ns(10),
    revision:'9',assets,markets,transfers:[],retired:[],stages:[complete]};
  const [maker,taker,stage]=timeline(data,scope().current);
  assert.deepEqual([maker.time_ns,taker.time_ns],[ns(8),ns(6)]);
  assert.deepEqual([maker.fee,taker.fee,stage.fee],['0.005','0.0095','']);
  assert.equal(stage.still_held,'0');
  assert.equal(stage.status,'Filled');
  assert.match(activityCSV([maker,taker,stage]),/still_held/);
  for(const patch of [{at_ns:ns(5)},{at_ns:item.deadline},{fee:'10000'},{price:'10000000001'},{maker:false}]){
    const invalid=structuredClone(data);
    Object.assign(invalid.markets[0].fills[1],patch);
    assert.throws(()=>timeline(invalid,scope().current));
  }
  const stale=structuredClone(data);
  stale.markets[0].orders[0].held='1';
  assert.throws(()=>timeline(stale,scope().current));
  markets[0].fills.shift();
  assert.throws(()=>timeline(data,scope().current));
});

const longer={...authorization,stall:true,deadline:ns(30)};
const longerFok={...item,stall:true,deadline:ns(30)};
const stallWait={...pending,status:49,deadline_ns:ns(30)};
const timeout={...part,status:50,deadline_ns:ns(30),source:3,mark:'9500000000',
  dispatch_ns:ns(0),observed_ns:ns(0),applied_ns:ns(1),final_ns:ns(16),
  order:{...resting,price:'9690000000',held:'9699690',created_ns:ns(16),deadline_ns:ns(30)}};

test('stall reviews pin the policy and keep fresh releases distinct from timeout refunds',()=>{
  for(const [policy,expected,heldCode] of [['limit',longer,49],['fok',longerFok,33]]){
    const review=stageReview({...draft,policy,seconds:30},scope(),mark,key,date);
    assert.deepEqual(review.item,expected);
    assert.match(Object.fromEntries(review.pairs)['At 15 seconds'],policy==='limit'?/102%/:/without trading/);
    const open={...stallWait,status:heldCode};
    assert.equal(details(open,expected).Status,'Held');
    assert.throws(()=>status(open,{...expected,stall:undefined}));
    assert.throws(()=>status({...open,status:heldCode-32},expected));
    const max={...expected,deadline:ns(61)};
    assert.equal(details({...open,deadline_ns:max.deadline},max).Status,'Held');
    for(const bad of [ns(16),String(BigInt(ns(61))+1n)])
      assert.throws(()=>status({...open,deadline_ns:bad},{...expected,deadline:bad}));
    for(const [base,at] of [[4,16],[5,30],[6,9],[7,10],[8,11]]){
      const ended={...open,status:heldCode+base-1,final_ns:ns(at)};
      assert.equal(details(ended,expected)['Released reserve'],'20.02 ckUSDC');
    }
    const refund={...open,status:policy==='limit'?57:35,source:5,final_ns:ns(16)};
    const row=details(refund,expected);
    assert.equal(row.Source,'Stall · No trade');
    assert.equal(row.Status,policy==='limit'?'No valid reference':'Killed');
    assert.equal(row['Released reserve'],'20.02 ckUSDC');
    for(const patch of [{final_ns:ns(30)},{final_ns:String(BigInt(ns(16))-1n)},{round:'2'},
      {order_id:'2'},{source:0},{gross:'1'},{status:heldCode+1}])
      assert.throws(()=>status({...refund,...patch},expected));
  }
  const fresh={...released,status:34,final_ns:ns(17),deadline_ns:ns(30)};
  assert.equal(details(fresh,longerFok).Source,'Primary');
  assert.equal(details(fresh,longerFok).Received,'0.2 ckBTC');
  const killed={...fresh,status:35,gross:'0',fee:'0'};
  assert.equal(details(killed,longerFok)['Order ID'],'#2');
  assert.throws(()=>details({...killed,source:3,dispatch_ns:ns(1)},longerFok));
  const later={...part,status:50,final_ns:ns(17),deadline_ns:ns(30),
    order:{...resting,created_ns:ns(17),deadline_ns:ns(30)}};
  assert.equal(details(later,longer)['Effective limit'],'100 ckUSDC');
});

test('stall receipts validate the original reserve and effective limit through release and closure',()=>{
  const row=details(timeout,longer);
  assert.equal(row.Status,'Partially filled');
  assert.equal(row['Submitted limit'],'100 ckUSDC');
  assert.equal(row['Effective limit'],'96.9 ckUSDC');
  assert.equal(row.Source,'Stall · Prior primary');
  assert.equal(row['Still held'],'9.69969 ckUSDC');
  assert.equal(row['Released reserve'],'0.81081 ckUSDC');
  const anchor={...timeout,source:4,observed_ns:ns(-164)};
  assert.equal(details(anchor,longer).Source,'Stall · Prior anchor');
  assert.throws(()=>details({...anchor,observed_ns:String(BigInt(ns(-164))-1n)},longer));
  const rejected={...timeout,status:57,order_id:'0',order:undefined,fee:'0',gross:'0'};
  assert.equal(details(rejected,longer)['Released reserve'],'20.02 ckUSDC');
  for(const bad of [{mark:'0'},{mark:String((1n<<128n)-1n)},{final_ns:ns(15)},{order:resting},{source:1},{source:5},
    {dispatch_ns:ns(2)},{reserved:'19399380'},{observed_ns:ns(-1)},
    {order:{...timeout.order,price:'9690000001'}},{order:{...timeout.order,held:'10010000'}}])
    assert.throws(()=>details({...timeout,...bad},longer));
  const closed={...timeout,order:{...timeout.order,status:3,held:'0'}};
  const request={...longer,type:'cancelReleased',effective:timeout.order.price,orderId:'2',
    remaining:timeout.order.remaining,held:timeout.order.held};
  assert.equal(details(closed,request)['Returned on close'],'9.69969 ckUSDC');
  assert.equal(details(closed,request)['Released reserve'],'10.5105 ckUSDC');
  assert.throws(()=>details(closed,{...request,effective:longer.price}));
  const sale={...longer,side:1};
  const sold={...timeout,side:1,mark:'12000000001',reserved:sale.amount,
    order:{...timeout.order,side:1,price:'11760000001',held:'10000000',gross:'12000000',fee:'12000'},
    gross:'12000000',fee:'12000'};
  assert.equal(details(sold,sale)['Effective limit'],'117.60000001 ckUSDC');
  assert.throws(()=>details({...sold,order:{...sold.order,price:'11760000000'}},sale));
  const tighter={...sold,mark:'10000000000',order:{...sold.order,price:sale.price}};
  assert.equal(details(tighter,sale)['Effective limit'],'100 ckUSDC');
  const odd={...timeout,mark:'9500000001',order:{...timeout.order,price:'9690000001',held:'9699692'}};
  assert.equal(details(odd,longer)['Effective limit'],'96.90000001 ckUSDC');
});

test('stall history verifies maker and taker fills against the effective price',()=>{
  const done={...timeout,order:{...timeout.order,status:2,filled:item.amount,remaining:'0',held:'0',
    gross:'19190000',fee:'14345'}};
  const markets=assets.slice(1).map(({asset,symbol})=>({asset,symbol,orders:[],fills:[]}));
  markets[0].orders.push({...done.order,archived:true});
  const first={id:'1',key,at_ns:timeout.final_ns,price:'9500000000',side:0,
    amount:resting.filled,gross:part.gross,fee:part.fee,maker:false,archived:true};
  markets[0].fills.push(first,{...first,id:'2',at_ns:ns(21),price:timeout.order.price,maker:true,
    gross:'9690000',fee:'4845'});
  const data={schema:'multidex-icrc-desk/v1',exchange:'venue',principal:'alice',as_of_ns:ns(25),
    revision:'9',assets,markets,transfers:[],retired:[],stages:[done]};
  const rows=timeline(data,scope().current),stage=rows.find(r=>r.type==='stage');
  assert.deepEqual([stage.price,stage.effective_limit,stage.stage_policy,stage.decision_source],
    ['100','96.9','Stall allowed','Stall · Prior primary']);
  assert.match(activityCSV(rows),/"stage_policy","decision_source","effective_limit"/);
  for(const target of ['maker','taker','order']){
    const bad=structuredClone(data);
    const {orders,fills}=bad.markets[0];
    // Move by one E8 tick without changing gross or fee. Only the limit check can catch it.
    if(target==='order')orders[0].price=item.price;
    else if(target==='maker')fills[1].price='9690000001';
    else {
      Object.assign(fills[0],{price:'9690000001',gross:'9690000',fee:'9690'});
      Object.assign(bad.stages[0],{gross:'9690000',fee:'9690'});
      for(const ticket of [orders[0],bad.stages[0].order])Object.assign(ticket,{gross:'19380000',fee:'14535'});
    }
    assert.throws(()=>timeline(bad,scope().current));
  }
});

// Both releases trade at 9.8 ckUSDC per ckBTC. Only the stall policy
// tightens a submitted floor of 8 using the prior indication of 10.
function sellGrant(stall,takers=[],makers=[]){
  const base=stall?timeout:part,amount='200000000',effective='980000000';
  const sale={...(stall?longer:authorization),side:1,amount,price:stall?'800000000':effective};
  let filled=0n,gross=0n,fee=0n;
  function apply(slices,divisor){
    for(const quantity of slices){
      const proceeds=quantity*BigInt(effective)/10_000_000_000n;
      filled+=quantity;
      gross+=proceeds;
      fee+=proceeds/divisor;
    }
  }
  apply(takers,1000n);
  const receipt={...base,side:1,amount,reserved:amount,price:sale.price,mark:'1000000000',
    gross:String(gross),fee:String(fee)};
  apply(makers,2000n);
  const remaining=String(BigInt(amount)-filled);
  receipt.order={...base.order,side:1,amount,price:effective,filled:String(filled),remaining,held:remaining,
    gross:String(gross),fee:String(fee)};
  return {receipt,sale};
}

test('legacy and stall sell receipts reject proceeds below the effective floor during recovery',()=>{
  for(const stall of [false,true]){
    const {receipt,sale}=sellGrant(stall,[100000000n]);
    assert.equal(details(receipt,sale).Received,'9.7902 ckUSDC');
    // 1 ckUSDC for 1 ckBTC, or 8 ckUSDC satisfying only the looser submitted limit.
    for(const gross of ['1000000','8000000']){
      const fee=String(BigInt(gross)/1000n);
      const bad={...receipt,gross,fee,order:{...receipt.order,gross,fee}};
      for(const request of [sale,{type:'stageStatus',key}])
        assert.throws(()=>checkedStage(bad,request,assets),/mismatched staged order/);
    }
  }
});

test('sell limits allow zero fills and per-fill rounding across release and 256 later maker fills',()=>{
  const makers=Array(256).fill(20418n);
  // Each maker sale earns floor(2000.964) atoms. Aggregating before rounding overstates proceeds.
  assert.equal(256n*20418n*49n/500n-256n*2000n,246n);
  for(const stall of [false,true]){
    const empty=sellGrant(stall);
    assert.equal(details(empty.receipt,empty.sale).Status,'Resting');
    for(const takers of [[],[10214n,10214n,10214n]]){
      const {receipt,sale}=sellGrant(stall,takers,makers);
      const row=details(receipt,sale);
      assert.equal(row.Status,'Partially filled');
      assert.equal(row['Taker fee'],takers.length?'0.000003 ckUSDC':'0 ckUSDC');
      assert.equal(row['Maker fee'],'0.000256 ckUSDC');
      assert.equal(row.Received,takers.length?'0.514741 ckUSDC':'0.511744 ckUSDC');
    }
  }
});

test('sell receipt rounding allows only the loss supported by taker and maker fees',()=>{
  for(const stall of [false,true]){
    for(const [takers,makers] of [[[10214n],[]],[[],[20418n]],[[10214n],[20418n]]]){
      // Gross and fees permit at most one fill in each nonempty phase.
      // One extra base atom crosses a quote atom boundary in every case.
      const {receipt,sale}=sellGrant(stall,takers,makers);
      assert.equal(checkedStage(receipt,sale,assets),receipt);
      const o=receipt.order,remaining=String(BigInt(o.remaining)-1n);
      const bad={...receipt,order:{...o,filled:String(BigInt(o.filled)+1n),remaining,held:remaining}};
      assert.throws(()=>checkedStage(bad,sale,assets),/mismatched staged order/);
    }
  }
});

test('the 127-counterparty release limit bounds taker rounding but leaves later maker fills available',()=>{
  // Each 51-atom slice pays 4.998 quote atoms before rounding.
  for(const stall of [false,true]){
    const takers=Array(127).fill(51n);
    for(const makers of [[],[51n]]){
      const {receipt,sale}=sellGrant(stall,takers,makers);
      assert.equal(checkedStage(receipt,sale,assets),receipt);
    }
    const {receipt,sale}=sellGrant(stall,[...takers,51n]);
    assert.throws(()=>checkedStage(receipt,sale,assets),/mismatched staged order/);
  }
});

test('price admission refusals clear only a fresh staged instruction',()=>{
  for(const code of [22,23,24,25,26]){
    const denied=status(null,item,code);
    assert.ok(denied.final&&denied.issue);
    assert.match(denied.message,new RegExp('Refused '+code));
    assert.equal(status(null,{...item,type:'stageCancel'},code).final,false);
  }
});
