import assert from 'node:assert/strict';
import test from 'node:test';
import {checkedPrices,priceView,setupMarks} from './marks.mjs';

const SECOND=1_000_000_000n;
const ns=n=>String(BigInt(n)*SECOND);
const date=n=>new Date(Number(BigInt(n)/1_000_000n)).toISOString();
const publishers=['hnquv-oag','jrthu-lqh','3tmwp-pyi','vppfo-kij','gllqn-eyk','ixidm-bil','3o2kh-jqm','vszzg-man','gw5mf-cqo'];
const stats=()=>({price:'0',survivors:0,survivor_mask:0,dispersion_bps:'0',quality:false,
  usd_count:0,usdt_count:0,gap_bps:'0'});
const base=()=>({code:0,asset:1,epoch:'1',now_ns:ns(108),latest:'1',active:[],published:'0',price:'0',
  source:0,dispatch_ns:'0',observed_ns:'0',applied_ns:'0',accepted:'0',fallbacks:'0',pending:'0',
  first_ns:'0',latest_ns:'0',anchor:'0',anchor_ns:'0',sequence:'0',warning_bps:'0',warning_ns:'0',
  publishers:[...publishers]});
function primary(){
  const price='10000000000',closed=ns(106),observed=ns(101);
  const mark={...base(),source:1,published:'1',accepted:'1',price,dispatch_ns:ns(100),
    observed_ns:observed,applied_ns:closed,anchor:'9000000000',anchor_ns:ns(99),sequence:'1',
    warning_bps:'1112',warning_ns:closed};
  const sealed={price,survivors:5,survivor_mask:182,quality:true,dispersion_bps:'0',
    usd_count:1,usdt_count:5,gap_bps:'204'};
  const sample={code:0,asset:1,epoch:'1',round:'1',dispatch_ns:ns(100),closed_ns:closed,
    reason:1,outcome:1,mask:255,decision_mask:247,observed_ns:observed,candidate:price,
    candidate_ns:observed,prices:['9800000000',price,price,'9800000000',price,price,'0',price],
    arrivals:[101,102,103,107,104,105,100,106].map(ns),current:{...sealed,usd_count:2},sealed};
  return {mark,sample};
}
function open(){
  const mark={...base(),active:['1']};
  const sample={code:0,asset:1,epoch:'1',round:'1',dispatch_ns:ns(100),closed_ns:'0',
    reason:0,outcome:0,mask:0,decision_mask:0,observed_ns:'0',candidate:'0',candidate_ns:'0',
    prices:Array(8).fill('0'),arrivals:Array(8).fill('0'),current:stats(),sealed:stats()};
  return {mark,sample};
}
function fallback(){
  const {mark,sample}=open();
  const price='2500000000',anchor=ns(90);
  Object.assign(mark,{asset:2,active:[],source:2,price,anchor:price,sequence:'1',anchor_ns:anchor,
    observed_ns:anchor,dispatch_ns:sample.dispatch_ns,applied_ns:ns(107),accepted:'1',fallbacks:'1',published:'1'});
  Object.assign(sample,{asset:2,reason:2,outcome:2,mask:255,decision_mask:255,candidate:price,
    candidate_ns:anchor,observed_ns:ns(107),closed_ns:ns(107),arrivals:Array(8).fill(ns(107))});
  return {mark,sample};
}

test('published USD, original decision and late diagnostics are separate, including failed and trimmed sources',()=>{
  const data=primary();
  const view=priceView(data,1,date);
  assert.equal(view.value,'100 USD');
  assert.equal(view.source,'Primary');
  assert.equal(view.age,'7 s old at snapshot');
  assert.match(view.warning,/1112 bps/);
  const decision=Object.fromEntries(view.decision);
  assert.equal(decision['Decision USD / USDT'],'1 / 5');
  assert.equal(decision['Latest USD / USDT'],'2 / 5');
  assert.equal(decision['Decision gap'],'204 bps');
  for(const label of ['Decision','Latest'])assert.match(decision[label+' divergence'],/more than 100 bps/);
  assert.equal(decision['Late replies'],'1');
  assert.equal(view.rows[0][4],'Trimmed');
  assert.deepEqual(view.rows[3].slice(4),['Late','Trimmed']);
  assert.deepEqual(view.rows[6].slice(4),['Failed','Failed']);
  assert.equal(view.rows[7][1],'USDT');
  assert.equal(view.publishers[8][0],'Anchor');
  // The oldest eligible price was trimmed. Its timestamp still governs age.
  data.sample.observed_ns=ns(102);
  assert.throws(()=>checkedPrices(data,1));
});

test('a missing currency group has no gap and divergence starts strictly above 100 bps',()=>{
  const data=open(),s=data.sample;
  const report=()=>Object.fromEntries(priceView(data,1,date).decision);
  for(const slot of [0,1]){
    s.mask=1<<slot;
    s.prices.fill('0');s.prices[slot]='100000000';
    s.arrivals.fill('0');s.arrivals[slot]=ns(101);
    s.current={...stats(),survivors:1,survivor_mask:s.mask,price:'100000000',usd_count:1-slot,usdt_count:slot};
    assert.equal(report()['Latest gap'],'Unavailable');
    assert.equal(report()['Decision gap'],'Unavailable');
    assert.equal(report()['Latest divergence'],undefined);
  }
  s.mask=3;s.arrivals[0]=ns(101);
  s.prices.splice(0,2,'100000000','101000000');
  s.current={...stats(),survivors:2,survivor_mask:3,price:'100500000',usd_count:1,usdt_count:1,
    gap_bps:'100',dispersion_bps:'70'};
  assert.equal(report()['Latest gap'],'100 bps');
  assert.equal(report()['Latest divergence'],undefined);
  s.prices[1]='101010000';
  Object.assign(s.current,{gap_bps:'101',price:'100505000',dispersion_bps:'71'});
  assert.match(report()['Latest divergence'],/more than 100 bps/);
  assert.equal(report()['Decision divergence'],undefined);
});

test('open, overdue, abandoned and absent rounds show no invented decision or active quote',()=>{
  const data=open();
  let view=priceView(data,1,date);
  assert.equal(view.value,'No published price');
  assert.equal(Object.fromEntries(view.decision)['Decision quality'],'Unsealed');
  assert.match(view.note,/deadline/);
  assert.ok(view.rows.every(row=>row[2]==='Absent'));
  data.mark.active=[];
  data.mark.now_ns=ns(116);
  Object.assign(data.sample,{reason:4,outcome:6,observed_ns:ns(116),closed_ns:ns(116)});
  assert.match(priceView(data,1,date).note,/Abandoned/);
  data.sample=null;
  view=priceView(data,1,date);
  assert.deepEqual(view.rows,[]);
  assert.match(view.note,/unavailable/);
  data.mark={...base(),latest:'0',epoch:'0',publishers:[]};
  assert.equal(checkedPrices(data,1),data);
});

test('display floor cannot turn a dispersion just above fifty bps into passing quality',()=>{
  const data=open(),s=data.sample;
  s.mask=7;
  s.prices.splice(0,3,'1990000000','2000000000','2010000000');
  s.arrivals.splice(0,3,ns(100),ns(101),ns(102));
  s.current={price:'2000000000',survivors:3,survivor_mask:7,quality:true,dispersion_bps:'50',
    usd_count:1,usdt_count:2,gap_bps:'75'};
  assert.equal(checkedPrices(data,1),data);
  s.prices[2]='2010000001';
  assert.throws(()=>checkedPrices(data,1));
  s.current.quality=false;
  assert.equal(checkedPrices(data,1),data);
  Object.assign(s,{mask:3,prices:['1','2',...Array(6).fill('0')],arrivals:[ns(100),ns(101),...Array(6).fill('0')],
    current:{...stats(),price:'1',survivors:2,survivor_mask:3,dispersion_bps:'4714',usd_count:1,usdt_count:1,gap_bps:'10000'}});
  assert.equal(checkedPrices(data,1),data);
});

test('fallback preserves anchor observation, stale sample never replaces the mark, and warning ages out after 600 seconds',()=>{
  const data=fallback();
  const view=priceView(data,2,date);
  assert.equal(view.source,'Anchor fallback');
  assert.equal(view.age,'18 s old at snapshot');
  assert.ok(view.rows.every(row=>row[2]==='Failed'));
  data.mark.latest='2';
  Object.assign(data.sample,{round:'2',outcome:5,candidate:'0',candidate_ns:'0'});
  assert.match(priceView(data,2,date).note,/Stale/);
  const {mark}=primary();
  mark.now_ns=ns(706);
  const old=()=>priceView({mark,sample:null},1,date);
  assert.match(old().warning,/600 s old/);
  assert.equal(old().age,'605 s old at snapshot · Aging');
  assert.match(Object.fromEntries(old().summary).Anchor,/Stale/);
  mark.now_ns=String(BigInt(mark.now_ns)+1n);
  assert.equal(old().warning,'');
  assert.equal(old().value,'100 USD');
  Object.assign(mark,{pending:'12000000000',first_ns:ns(120),latest_ns:ns(135),latest:'2'});
  assert.match(old().pending,/Pending jump · 120 USD/);
  assert.equal(old().value,'100 USD');
});

test('wrong market, future data, mismatched publisher or mask, out of range values and bad seals fail closed',()=>{
  for(const patch of [{asset:2},{code:8},{now_ns:ns(105)},{active:['1']},{accepted:'2'},
    {anchor_ns:ns(110)},{warning_ns:ns(115)},{price:100},{price:'010'},{price:String(1n<<128n)},
    {publishers:Array(9).fill(publishers[0])},{publishers:[...publishers.slice(0,8),'2vxsx-fae']},
    {epoch:'0'},{pending:'1'},{first_ns:'1'},{source:0},{observed_ns:'0'},{epoch:String(1n<<64n)}]){
    const data=primary();
    Object.assign(data.mark,patch);
    assert.throws(()=>checkedPrices(data,1));
  }
  for(const patch of [{asset:2},{code:8},{epoch:'2'},{round:'2'},{mask:247},{decision_mask:255},
    {closed_ns:ns(109)},{prices:[]},{arrivals:Array(8).fill('0')},{prices:Array(8).fill(String(10n**23n))},
    {reason:0},{outcome:2},{candidate:'0'},{candidate_ns:'0'},{current:stats()},{sealed:stats()}]){
    const data=primary();
    Object.assign(data.sample,patch);
    assert.throws(()=>checkedPrices(data,1));
  }
});

test('only an explicit click reads prices, stale replies and failed refreshes leave no visible old data',async t=>{
  const original=globalThis.document,fields=new Map(),calls=[];
  const field=id=>{
    if(!fields.has(id))fields.set(id,{textContent:'',replaceChildren(){this.textContent='';},focus(){}});
    return fields.get(id);
  };
  globalThis.document={getElementById:field};
  let scope={market:1,user:''};
  const panel=setupMarks({scope:()=>scope,date,lines(){},table(){},
    post(item){const task=Promise.withResolvers();calls.push({item,...task});return task.promise;}});
  t.after(()=>{
    panel.clear();
    if(original)globalThis.document=original;else delete globalThis.document;
  });
  const click=()=>field('priceRead').onclick();
  panel.clear();
  assert.equal(calls.length,0);
  const first=click();await click();
  assert.equal(calls.length,1);
  scope={market:2,user:'Alice'};
  panel.clear();
  const next=click();calls[1].resolve(fallback());await next;
  calls[0].resolve(primary());await first;
  assert.equal(field('priceValue').textContent,'25 USD');
  assert.deepEqual(calls.map(c=>c.item),[{type:'prices',market:1},{type:'prices',market:2}]);
  const invalid=click();calls.at(-1).resolve(primary());await invalid;
  assert.ok(field('priceData').hidden);
  assert.match(field('priceNotice').textContent,/unavailable/);
  assert.equal(field('priceValue').textContent,'');
  const late=click();scope={market:2,user:'Bo'};panel.clear();
  calls.at(-1).resolve(fallback());await late;
  assert.equal(field('priceValue').textContent,'');
  const failed=click();calls.at(-1).reject(Error('lost'));await failed;
  assert.ok(field('priceData').hidden);
  assert.ok(!field('priceRead').disabled);
  assert.equal(calls.length,5);
});
