import assert from 'node:assert/strict';
import test from 'node:test';
import {checkedDirect,directNumbers,directOutcome,directTerms,setupDirect} from './direct.mjs';
import {searchGuide} from './guide.mjs';

const now=1_900_000_000_000_000_000n;
const assets=['ckUSDC','ckBTC','ckETH','ICP','ckSOL'].map((symbol,asset)=>{
  const decimals=[6,8,18,8,9][asset];
  return {symbol,asset,decimals,free:String(250n*10n**BigInt(decimals)),held:'99999999999999999999999'};
});
const scope=market=>({user:'Alice',market,current:{
  user:'Alice',principal:'alice-id',exchange:'venue',book:{asset:market},wallet:{assets},
}});
const fail=n=>'Refusal '+n,date=ns=>new Date(Number(BigInt(ns)/1000000n)).toISOString();
const draft={side:0,mode:'exact',seconds:60,input:'100.1',minimum:'0.4',limit:'100'};

function example(asset=4,side=0,exact=true){
  const quote=directTerms({...draft,side,mode:exact?'exact':'partial',
    input:side?'1':'100.1',limit:side?'95':'100',minimum:side?'40':'0.4'},scope(asset),now);
  const item={...quote,type:'direct',key:'9007199254740993'};
  const unit=10n**BigInt(assets[asset].decimals),base=exact?unit:unit/2n;
  // Actual fill improves the limit on either side.
  const gross=(side?100_000_000n:95_000_000n)/(exact?1n:2n),fee=gross/1000n;
  const spent=side?base:gross+fee;
  const receipt={code:0,key:item.key,asset,side,exact,input:item.input,limit:item.limit,minimum:item.minimum,
    deadline_ns:item.deadline,created_ns:String(now),status:2,reason:0,
    base:String(base),gross:String(gross),fee:String(fee),target:String(exact||side?unit:0n),
    spent:String(spent),received:String(side?gross-fee:base),remaining:String(BigInt(item.input)-spent),
    first_fill:'12',last_fill:'13'};
  const plan=(side?[105n,95n]:[90n,100n]).map(p=>{
    const gross=p*(exact?500_000n:250_000n);
    return {amount:String(base/2n),price:String(p*100_000_000n),gross:String(gross),fee:String(gross/1000n)};
  });
  const prediction={...receipt,free_input:assets[side?asset:0].free,free_output:assets[side?0:asset].free,key:'0',first_fill:'0',last_fill:'0',plan};
  return {quote,item,receipt,prediction};
}

test('direct previews use the native input and output scales in both directions on every book',()=>{
  for(const asset of [1,2,3,4])for(const side of [0,1])for(const exact of [true,false]){
    const {item,quote,receipt,prediction}=example(asset,side,exact);
    assert.ok(!('key' in quote),'no authorization key in a preview');
    assert.equal(quote.deadline,String(now+60_000_000_000n));
    assert.equal(quote.limit,side?'9500000000':'10000000000');
    assert.equal(quote.input,side?String(10n**BigInt(assets[asset].decimals)):'100100000');
    assert.equal(checkedDirect(prediction,quote,assets),prediction);
    assert.equal(checkedDirect(receipt,item,assets),receipt);
    assert.equal(checkedDirect(receipt,{type:'directStatus',key:item.key},assets),receipt);
    const pairs=Object.fromEntries(directNumbers(prediction,assets,date,true));
    const symbol=assets[asset].symbol;
    assert.equal(pairs['Expected free ckUSDC'],(side?exact?'349.9':'299.95':exact?'154.905':'202.4525')+' ckUSDC');
    assert.equal(pairs['Expected free '+symbol],(side?exact?'249':'249.5':exact?'251':'250.5')+' '+symbol);
    assert.equal(pairs['Exact target'],exact?'1 '+symbol:undefined);
    assert.ok(pairs['Planned fill 1'].startsWith((exact?'0.5 ':'0.25 ')+symbol+' at '+(side?'105':'90')+' ckUSDC'));
    assert.ok(pairs['Planned fill 2'].includes(side?'at 95 ckUSDC':'at 100 ckUSDC'));
  }
  const sale=directTerms({...draft,side:1,input:'1.000000000000000001'},scope(2),now);
  assert.equal(sale.input,'1000000000000000001');
  const buy=directTerms({...draft,minimum:'0.000000000000000001'},scope(2),now);
  assert.equal(buy.minimum,'1');
});

test('previews require complete price-priority plans inside the limit even when the average fits',()=>{
  for(const side of [0,1]){
    const {quote,prediction,receipt,item}=example(4,side);
    const [a,b]=prediction.plan;
    const check=plan=>checkedDirect({...prediction,plan},quote,assets);
    // Both changes leave the total consideration and fees unchanged.
    const outside=(side?[106n,94n]:[89n,101n]).map(p=>({
      amount:a.amount,price:String(p*100_000_000n),gross:String(p*500_000n),fee:String(p*500n)}));
    for(const plan of [undefined,null,{},[],[null],[a],[a,b,b],[b,a],outside]){
      assert.throws(()=>check(plan),/mismatched direct swap preview/);
    }
    for(const bad of [{amount:'0'},{amount:'01'},{price:0},{price:'0'},{price:'-1'},{gross:'1'},
      {fee:0},{fee:'1'},{fee:undefined},{maker:'private'}]){
      assert.throws(()=>check([{...a,...bad},b]),/mismatched/);
    }
    // Redistributing a single atom across slices must also fail.
    for(const field of ['gross','fee'])assert.throws(()=>check([
      {...a,[field]:String(BigInt(a[field])+1n)},{...b,[field]:String(BigInt(b[field])-1n)}]),/mismatched/);
    assert.throws(()=>checkedDirect({...receipt,plan:[a,b]},item,assets),/mismatched/);
    for(const plan of [undefined,[]]){
      const historical={...receipt,plan};
      assert.equal(checkedDirect(historical,{type:'directStatus',key:item.key},assets),historical);
      assert.ok(!directNumbers(historical,assets,date).some(([k])=>k.startsWith('Planned fill')));
    }
  }
});

test('equal prices preserve separate fee floors and positive gross is required per slice',()=>{
  const {quote,prediction}=example();
  const slice={amount:'500000000',price:'9500100000',gross:'47500500',fee:'47500'};
  const tied={...prediction,plan:[slice,slice],gross:'95001000',fee:'95000',spent:'95096000',remaining:'5004000'};
  assert.equal(checkedDirect(tied,quote,assets),tied);
  assert.throws(()=>checkedDirect({...tied,fee:'95001',spent:'95096001',remaining:'5003999'},quote,assets),/mismatched/);
  const dust={amount:'1',price:'1',gross:'0',fee:'0'};
  const tiny={amount:'20',price:'9500000000',gross:'1',fee:'0'};
  const rest={amount:'999999980',price:tiny.price,gross:'94999998',fee:'94999'};
  const split={...prediction,plan:[tiny,rest],gross:'94999999',fee:'94999',spent:'95094998',remaining:'5005002'};
  assert.equal(checkedDirect(split,quote,assets),split);
  assert.throws(()=>checkedDirect({...split,plan:[dust,{...tiny,amount:'19'},rest]},quote,assets),/mismatched/);
});

test('reject zero, excess precision, held funds, expired options and stale account or book',()=>{
  for(const bad of [{side:2},{mode:'other'},{seconds:0},{seconds:3600},{input:'0'},{limit:'-1'},
    {limit:'1.000000001'},{input:'0.0000001'},{minimum:'0'},{minimum:'0.000000001'}]){
    assert.throws(()=>directTerms({...draft,...bad},scope(1),now));
  }
  assert.throws(()=>directTerms({...draft,input:'250.000001'},scope(1),now),/250 ckUSDC is free/);
  assert.throws(()=>directTerms({...draft,side:1,input:'251'},scope(4),now),/250 ckSOL is free/);
  assert.throws(()=>directTerms({...draft,minimum:'10000000001'},scope(2),now),/exchange limit/);
  assert.throws(()=>directTerms(draft,{...scope(1),user:'Bo'},now),/Refresh/);
  assert.throws(()=>directTerms(draft,{...scope(1),market:2},now),/Refresh/);
});

test('receipt totals respect price bounds and per-fill fee rounding',()=>{
  const buy=example(4,0,false);
  const aboveCap={...buy.receipt,gross:'50000001',fee:'50000',spent:'50050001',remaining:'50049999'};
  assert.throws(()=>checkedDirect(aboveCap,buy.item,assets),/mismatched/);
  const sell=example(4,1,false);
  const rounded={...sell.receipt,gross:'47499999',fee:'47499',received:'47452500'};
  assert.equal(checkedDirect(rounded,sell.item,assets),rounded);
  for(const bad of [{last_fill:rounded.first_fill},{gross:'47499998',received:'47452499'},
                    {fee:'47498',received:'47452501'}]){
    assert.throws(()=>checkedDirect({...rounded,...bad},sell.item,assets),/mismatched/);
  }
});

test('all killed receipts are terminal, keep the full input, incur no fee and print no fill',()=>{
  const {item,receipt,quote,prediction}=example();
  for(const [reason,text] of [[1,/depth/],[2,/minimum/i],[3,/self-cross/i],[4,/small/i]]){
    const killed={...receipt,reason,status:5,base:'0',spent:'0',received:'0',remaining:item.input,
      gross:'0',fee:'0',first_fill:'0',last_fill:'0'};
    const outcome=directOutcome({code:0,receipt:killed},item,assets,date,fail);
    assert.ok(outcome.final&&outcome.issue);
    assert.match(outcome.message,text);
    assert.equal(Object.fromEntries(outcome.pairs)['Unused input'],'100.1 ckUSDC');
    const preview={...killed,key:'0',plan:[],free_input:prediction.free_input,free_output:prediction.free_output};
    assert.equal(checkedDirect(preview,quote,assets),preview);
    assert.ok(!directNumbers(preview,assets,date,true).some(([k])=>k.startsWith('Planned fill')));
    assert.throws(()=>checkedDirect({...preview,plan:prediction.plan},quote,assets),/mismatched/);
    for(const bad of [{spent:'1'},{fee:'1'},{last_fill:'1'},{reason:0}]){
      assert.throws(()=>checkedDirect({...killed,...bad},item,assets),/mismatched/);
    }
  }
});

test('unknown lookups remain pending, refusal and settlement are distinct outcomes',()=>{
  const {item,receipt}=example();
  const status=reply=>directOutcome(reply,item,assets,date,fail);
  for(const code of [8,16])assert.ok(!status({code,receipt:null}).final);
  const refused=status({code:6,receipt:null});
  assert.ok(refused.final&&refused.issue);
  assert.match(refused.message,/refused/);
  const settled=status({code:0,receipt});
  assert.ok(settled.final&&!settled.issue);
  assert.match(settled.message,/settled.*95.095 ckUSDC.*1 ckSOL.*0.095 ckUSDC.*5.005 ckUSDC/);
  for(const bad of [{key:'1'},{asset:1},{side:1},{minimum:'1'},{limit:'1'},{exact:false},{deadline_ns:'1'},
    {status:1},{reason:1},{target:'0'},{spent:'1'},{base:'2'},{received:'0'},{fee:'0'},{remaining:'0'},
    {first_fill:'0'},{last_fill:'11'},{input:'1'},{created_ns:item.deadline}]){
    assert.throws(()=>status({code:0,receipt:{...receipt,...bad}}),/mismatched/);
  }
  assert.throws(()=>status({code:0,receipt:null}),/mismatched/);
  assert.throws(()=>status({code:500,receipt:null}),/unavailable/);
  assert.throws(()=>status({code:10,receipt}),/unavailable/);
  assert.ok(searchGuide('direct swap receipts').some(t=>t.slug==='swap'));
});

test('late quote cannot reopen review after edits or an identity switch, Back requires a fresh key',async t=>{
  const original=globalThis.document,fields=new Map();
  const field=id=>{
    if(!fields.has(id))fields.set(id,{value:'',classList:{toggle(){}},replaceChildren(){}});
    return fields.get(id);
  };
  globalThis.document={getElementById:field};
  t.after(()=>{
    view.clear();
    if(original)globalThis.document=original;else delete globalThis.document;
  });
  let current=scope(4),next=0,timestamp=now;
  const requests=[],reviews=[],shown=[],consent=[];
  const view=setupDirect({
    post:item=>{const task=Promise.withResolvers();requests.push({item,...task});return task.promise;},
    snapshot:()=>current,key:()=>String(++next),clock:()=>timestamp,date,fail,
    describe:(item,heading,detail,pairs)=>{reviews.push(item);consent.push(pairs);},
    lines:(id,pairs)=>{if(id==='directEstimate')shown.push(pairs);},
  });
  for(const [name,value] of Object.entries({Side:'0',Mode:'exact',Expiry:'60',Input:'100.1',Minimum:'0.4',Limit:'100'}))
    field('direct'+name).value=value;
  view.controls(false);
  const preview=()=>field('directSwap').onsubmit({preventDefault(){}});
  const reply=()=>requests.at(-1).resolve({code:0,receipt:example().prediction});
  const review=()=>field('reviewDirect').onclick();
  const first=preview();
  field('directSwap').oninput({target:field('directInput')});
  reply();await first;review();
  assert.equal(reviews.length,0);
  const second=preview();
  current=scope(4); // Same identity, newer private snapshot.
  reply();await second;review();
  assert.equal(reviews.length,0);
  const invalid=preview();
  requests.at(-1).resolve({code:0,receipt:{...example().prediction,plan:[]}});
  await invalid;review();
  assert.equal(reviews.length,0);
  assert.ok(field('reviewDirect').disabled&&field('directEstimate').hidden);
  assert.match(field('directNotice').textContent,/fresh preview/);
  const third=preview();
  reply();await third;
  review();review();
  assert.deepEqual(reviews.map(r=>r.key),['1','2']);
  assert.ok(reviews.every(r=>r.type==='direct'&&r.deadline===example().quote.deadline));
  assert.deepEqual(requests.map(r=>r.item.type),Array(4).fill('directQuote'));
  assert.equal(shown.length,1);
  assert.deepEqual(shown[0].filter(([k])=>k.startsWith('Planned fill')),[
    ['Planned fill 1','0.5 ckSOL at 90 ckUSDC · Gross 45 ckUSDC · Fee 0.045 ckUSDC'],
    ['Planned fill 2','0.5 ckSOL at 100 ckUSDC · Gross 50 ckUSDC · Fee 0.05 ckUSDC'],
  ]);
  assert.deepEqual(consent,[shown[0],shown[0]]);
  assert.ok(reviews.every(item=>!('plan' in item)));
  timestamp+=60_000_000_000n;
  review();
  assert.equal(reviews.length,2);
  assert.ok(field('reviewDirect').disabled);
  assert.match(field('directNotice').textContent,/expired/);
});

test('expected balances use the projected quote and never mix in an older wallet refresh',()=>{
  const {quote,prediction}=example();
  const live={...prediction,free_input:'100100000',free_output:'2000000000'};
  const pairs=Object.fromEntries(directNumbers(checkedDirect(live,quote,assets),assets,date,true));
  assert.equal(pairs['Expected free ckUSDC'],'5.005 ckUSDC');
  assert.equal(pairs['Expected free ckSOL'],'3 ckSOL');
  for(const changed of [{free_input:'100099999'},{free_input:undefined},{free_output:null}]){
    assert.throws(()=>checkedDirect({...live,...changed},quote,assets),/mismatched/);
  }
});
