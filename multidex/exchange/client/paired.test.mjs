import assert from 'node:assert/strict';
import test from 'node:test';
import {checkedPartial,partialNumbers,partialOutcome,partialTerms,setupPartial} from './paired.mjs';
import {searchGuide} from './guide.mjs';

const now=1_900_000_000_000_000_000n;
const assets=['ckUSDC','ckBTC','ckETH','ICP','ckSOL'].map((symbol,asset)=>({
  asset,symbol,decimals:[6,8,18,8,9][asset],free:'1',held:'5000000000',locked:'2000000000',
}));
const scope=market=>({user:'Alice',market,current:{
  user:'Alice',book:{asset:market},wallet:{assets},principal:'alice-id',exchange:'venue'}});
const draft={target:4,requested:'2',floor:'100.10',cap:'99.90',absolute:'0.9',full:'2',seconds:60};
const date=n=>new Date(Number(BigInt(n)/1_000_000n)).toISOString(),fail=n=>'Refusal '+n;
const unit=index=>10n**BigInt(assets[index].decimals);

// One source at 100.10 nets 99.9999. One target at 99.90 costs 99.9999.
// Neither earlier cash nor a spare source atom is needed to fund the pair.
function sample(source=3,target=4,multiplier=1n){
  // Add one cash atom to both gross amounts at 9 or 18 decimals.
  // At exactly 100.10 their last token atom falls on a fee plateau.
  const shift=assets[source].decimals>8?1n:0n;
  const prices=shift?{floor:'100.100001',cap:'99.900001'}:{};
  const quote=partialTerms({...draft,...prices,target,requested:String(2n*multiplier),full:String(2n*multiplier)},
    scope(source),now);
  const item={...quote,type:'partial',key:'9007199254740993',buyKey:'9007199254740994'};
  const sold=unit(source)*multiplier,received=unit(target)*multiplier;
  const receipt={code:0,sell_key:item.key,buy_key:item.buyKey,source,target,requested:quote.requested,
    floor:quote.floor,cap:quote.cap,absolute:quote.absolute,full:quote.full,
    deadline_ns:item.deadline,created_ns:String(now),status:2,reason:0,sold:String(sold),received:String(received),
    sale_gross:String(100_100_000n*multiplier+shift),sale_fee:String(100_100n*multiplier),
    buy_gross:String(99_900_000n*multiplier+shift),buy_fee:String(99_900n*multiplier),residual:'0',
    first_fill:'10',last_sale:'10',last_fill:'11',free_source:'0',free_target:'0',free_quote:'0',
    sale_plan:[],buy_plan:[]};
  const preview={...receipt,sell_key:'0',buy_key:'0',first_fill:'0',last_sale:'0',last_fill:'0',
    free_source:String(3n*sold),free_target:String(4n*received),free_quote:'25000000',
    sale_plan:[{amount:receipt.sold,price:quote.floor,gross:receipt.sale_gross,fee:receipt.sale_fee}],
    buy_plan:[{amount:receipt.received,price:quote.cap,gross:receipt.buy_gross,fee:receipt.buy_fee}]};
  return {quote,item,receipt,preview};
}

test('all twelve directed markets retain exact sale and output units, project free balances only from the quote',()=>{
  for(const a of [1,2,3,4])for(const b of [1,2,3,4]){
    if(a===b)continue;
    const {quote,item,preview,receipt}=sample(a,b);
    const shifted=assets[a].decimals>8;
    assert.deepEqual(quote,{type:'partialQuote',user:'Alice',source:a,target:b,requested:String(unit(a)*2n),
      floor:shifted?'10010000100':'10010000000',cap:shifted?'9990000100':'9990000000',absolute:String(unit(b)*9n/10n),full:String(unit(b)*2n),
      deadline:String(now+60_000_000_000n)});
    assert.equal(checkedPartial(preview,quote,assets),preview);
    assert.equal(checkedPartial(receipt,item,assets),receipt);
    assert.equal(checkedPartial(receipt,{type:'partialStatus',key:item.key},assets),receipt);
    const pairs=Object.fromEntries(partialNumbers(preview,assets,date,true));
    const s=assets[a].symbol,t=assets[b].symbol;
    assert.equal(pairs['Expected free '+s],'2 '+s);
    assert.equal(pairs['Expected free '+t],'5 '+t);
    assert.equal(pairs['Expected free ckUSDC'],'25 ckUSDC');
    const sale=shifted?'100.100001':'100.1',buy=shifted?'99.900001':'99.9';
    assert.equal(pairs['Planned sale 1'],'1 '+s+' at '+sale+' ckUSDC · Gross '+sale+' ckUSDC · Fee 0.1001 ckUSDC');
    assert.equal(pairs['Planned purchase 1'],'1 '+t+' at '+buy+' ckUSDC · Gross '+buy+' ckUSDC · Fee 0.0999 ckUSDC');
    assert.equal(pairs['Purchase cost'],pairs['Net sale proceeds']);
  }
  assert.equal(partialTerms({...draft,target:2,absolute:'0.000000000000000001'},scope(4),now).absolute,'1');
});

test('reject invalid routes, precision, missing minima, expired selections and overflow',()=>{
  for(const bad of [{target:3},{target:0},{target:5},{seconds:0},{seconds:61},{absolute:'0'},{full:''},
    {requested:'0'},{floor:'1.000000001'},{cap:'-1'},{absolute:'0.0000000001'},{full:'10000000000000000001'}])
    assert.throws(()=>partialTerms({...draft,...bad},scope(3),now));
  assert.throws(()=>partialTerms(draft,scope(3),1n<<64n));
  assert.throws(()=>partialTerms(draft,{...scope(3),user:'Bo'},now));
  assert.throws(()=>partialTerms(draft,{...scope(3),market:2},now));
});

test('both minimums are independent and proportional products beyond u128 do not round down',()=>{
  const {preview,quote}=sample(3,2,100_000_000n);
  assert.ok(BigInt(preview.received)*BigInt(preview.requested)>1n<<128n);
  assert.equal(checkedPartial(preview,quote,assets),preview);
  const absolute=String(BigInt(preview.received)+1n),full=String(BigInt(preview.full)+1n);
  for(const bad of [{absolute},{full},{absolute,full}])
    assert.throws(()=>checkedPartial({...preview,...bad},{...quote,...bad},assets),/mismatched/);
});

test('reject free cash subsidies, excess sale atoms, unreviewed maker metadata and stale or malformed totals',()=>{
  const {preview:p,quote}=sample(2,4);
  const sale_plan=[{...p.sale_plan[0],amount:String(BigInt(p.sold)+1n)}];
  const over={...p,full:'1',sold:sale_plan[0].amount,sale_plan};
  assert.throws(()=>checkedPartial(over,{...quote,full:'1'},assets),/mismatched/);
  const bad=[
    {free_source:p.sold},{free_target:String((1n<<128n)-1n)},{sale_plan:[]},{buy_plan:[]},
    {sale_plan:[{...p.sale_plan[0],maker:'other'}]},{first_fill:'1'},{sell_key:'1'},{buy_key:'2'},
    {buy_plan:[{...p.buy_plan[0],fee:'99999'}]},{sale_plan:[{...p.sale_plan[0],gross:'1'}]},
    {buy_gross:'99900002',buy_plan:[{...p.buy_plan[0],gross:'99900002'}]},{residual:'1'},
    {sale_fee:'100099',residual:'1'},{free_quote:String(1n<<128n)},
  ];
  for(const values of bad)assert.throws(()=>checkedPartial({...p,...values},quote,assets),/mismatched/);
  // One extra purchase atom costs one atom of cash. Even a free quote
  // balance of 25 ckUSDC cannot fund it.
  const extra={amount:'1000000000',price:'9990000200',gross:'99900002',fee:'99900'};
  const subsidy={...p,cap:extra.price,buy_plan:[extra],buy_gross:extra.gross};
  assert.throws(()=>checkedPartial(subsidy,{...quote,cap:extra.price},assets),/mismatched/);
});

test('check both price-time walks and taker fees per slice even when aggregate amounts match',()=>{
  const {preview,quote}=sample();
  const sale_plan=[{amount:'50000000',price:'10015000000',gross:'50075000',fee:'50075'},
    {amount:'50000000',price:'10005000000',gross:'50025000',fee:'50025'}];
  const buy_plan=[{amount:'500000000',price:'9980000000',gross:'49900000',fee:'49900'},
    {amount:'500000000',price:'10000000000',gross:'50000000',fee:'50000'}];
  const terms={floor:'10000000000',cap:'10000000000'};
  const mixed={...preview,...terms,sale_plan,buy_plan};
  const check=(patch={},bounds=terms)=>checkedPartial({...mixed,...patch,...bounds},{...quote,...bounds},assets);
  assert.deepEqual(check(),mixed);
  for(const bad of [{sale_plan:sale_plan.toReversed()},{buy_plan:buy_plan.toReversed()},
    {sale_plan:[{...sale_plan[0],fee:'50076'},{...sale_plan[1],fee:'50024'}]}])
    assert.throws(()=>check(bad),/mismatched/);
  assert.throws(()=>check({},{...terms,cap:quote.cap}),/mismatched/);
  assert.throws(()=>check({},{...terms,floor:quote.floor}),/mismatched/);
});

test('recovery requires the original pair and terms, and only a definitive outcome releases pending consent',()=>{
  const {receipt,item}=sample();
  const outcome=(code,r=null)=>partialOutcome({code,receipt:r},item,assets,date,fail);
  for(const code of [8,16])assert.ok(!outcome(code).final);
  for(const code of [6,10,12]){
    assert.ok(outcome(code).final&&outcome(code).issue);
    assert.match(outcome(code).message,/refused/);
  }
  assert.match(outcome(0,receipt).message,/settled/);
  for(const bad of [{sell_key:item.buyKey},{buy_key:item.key},{buy_key:'7'},{source:1},{target:2},
    {full:'4'},{absolute:'1'},{requested:'1'},{floor:'1'},{cap:'1'},{deadline_ns:'1'},
    {created_ns:item.deadline},{free_quote:'1'},{sale_plan:[{}]},{last_sale:'11'},{first_fill:'0'},
    {last_fill:'12',sale_fee:'0'},{status:4},{reason:9},{residual:'1'},{sold:'0'}])
    assert.throws(()=>outcome(0,{...receipt,...bad}),/mismatched/);
  assert.throws(()=>outcome(0,null),/mismatched/);
  assert.throws(()=>outcome(10,receipt),/unavailable/);
  assert.throws(()=>outcome(500),/unavailable/);
  const killed={...receipt,status:5,sold:'0',received:'0',sale_gross:'0',sale_fee:'0',buy_gross:'0',
    buy_fee:'0',first_fill:'0',last_sale:'0',last_fill:'0'};
  for(const [reason,pattern] of [[1,/depth/],[2,/Absolute minimum/],[3,/Proportional minimum/],[4,/own order/],[5,/small/]]){
    const status=outcome(0,{...killed,reason});
    assert.ok(status.final&&status.issue);
    assert.match(status.message,pattern);
    assert.equal(Object.fromEntries(status.pairs)['Unused source'],'2 ICP');
  }
  for(const bad of [{reason:0},{residual:'1'},{sold:'1'},{buy_fee:'1'},{last_fill:'1'}])
    assert.throws(()=>outcome(0,{...killed,reason:1,...bad}),/mismatched/);
});

test('late quotes, account changes, edits, expiry and separate sale cannot authorize either leg',async t=>{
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
  let current=scope(3),next=0,timestamp=now,sales=0;
  const requests=[],reviews=[];
  const view=setupPartial({
    post:item=>{const task=Promise.withResolvers();requests.push({item,...task});return task.promise;},
    snapshot:()=>current,key:()=>String(++next),clock:()=>timestamp,date,fail,
    describe:item=>reviews.push(item),lines(){},sale:()=>sales++,
  });
  for(const [name,value] of Object.entries({Target:'4',Expiry:'60',Requested:'2',Floor:'100.10',Cap:'99.90',Absolute:'0.9',Full:'2'}))
    field('partial'+name).value=value;
  view.controls(false);
  const preview=()=>field('partialSwap').onsubmit({preventDefault(){}});
  const reply=()=>requests.at(-1).resolve({code:0,receipt:sample().preview});
  const review=()=>field('reviewPartial').onclick();
  const first=preview();
  field('partialSwap').oninput({target:field('partialRequested')});
  reply();await first;review();
  assert.equal(reviews.length,0);
  const second=preview();
  current=scope(3);
  reply();await second;review();
  assert.equal(reviews.length,0);
  const third=preview();
  reply();await third;
  review();review();
  assert.deepEqual(reviews.map(r=>[r.key,r.buyKey]),[['1','2'],['3','4']]);
  assert.ok(reviews.every(r=>r.type==='partial'&&r.deadline===sample().quote.deadline));
  field('partialSale').onclick();
  assert.equal(sales,1);
  review();
  assert.equal(reviews.length,2);
  const fourth=preview();reply();await fourth;
  timestamp+=60_000_000_000n;
  review();
  assert.ok(field('reviewPartial').disabled);
  assert.match(field('partialNotice').textContent,/expired/);
  const late=preview();
  current={...current,user:'Bo'};
  view.clear();
  reply();await late;review();
  assert.equal(reviews.length,2);
  assert.ok(field('reviewPartial').disabled);
  assert.ok(requests.every(r=>r.item.type==='partialQuote'&&!('key' in r.item)&&!('buyKey' in r.item)));
  assert.ok(searchGuide('partial swap receipts').some(t=>t.slug==='swap'));
});
