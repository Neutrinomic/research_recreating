import test from 'node:test';
import assert from 'node:assert/strict';
import {stagedReplacementReview} from './stage-replace-form.mjs';
import {acknowledge,claim,pending,finishReplacement} from './consent.mjs';
import {replacementSlot} from './replacement.mjs';

const user='Alice',owner={user,principal:'alice-id',exchange:'venue'};
const ns=s=>String(1_900_000_000_000_000_000n+BigInt(s)*1_000_000_000n);
const now={code:0,asset:1,epoch:'11',now_ns:ns(5)};
const fields={amount:'1',limit:'11',seconds:15};
const assets=[{symbol:'ckUSDC',decimals:6,free:'4990000',locked:'501000',pooled:'15000000'},
  {symbol:'ckBTC',decimals:8,free:'0'},{symbol:'ckETH',decimals:18,free:'0'}];
const waiting={code:0,key:'111',status:1,ordinal:'9',sequence:'451',epoch:'11',asset:1,side:0,
  created_ns:ns(0),final_ns:'0',deadline_ns:ns(15),order_id:'0',amount:'100000000',price:'1000000000',
  reserved:'10010000',gross:'0',fee:'0',source:0,round:'0',mark:'0',dispatch_ns:'0',observed_ns:'0',applied_ns:'0'};
const resting={key:'222',id:'9007199254740993',status:1,side:1,price:'1000000000',deadline_ns:'0',
  amount:'1200000000000000000',remaining:'1000000000000000001',held:'1000000000000000001'};
const scope=(market=1)=>({user,market,current:{...owner,book:{asset:market,orders:[resting]},wallet:{assets}}});
const waitingReview=(overrides={},row=waiting,market=1,mark=now,key='999')=>stagedReplacementReview(
  {row,waiting:true},{...fields,...overrides},scope(market),mark,key,String);

test('waiting FOK approval shows full replacement cost and uses only the original reserve and free cash',()=>{
  const {item,pairs}=waitingReview();
  assert.deepEqual(item,{...owner,type:'stageReplace',oldKey:'111',parentId:'451',waiting:true,asset:1,
    side:0,amount:'100000000',price:'1100000000',epoch:'11',key:'999',deadline:ns(20),extended:false});
  const terms=Object.fromEntries(pairs);
  assert.match(terms.Original,/Waiting.*FOK.*451/);
  assert.equal(terms['Original hold'],'10.01 ckUSDC');
  assert.equal(terms['Full new quantity'],'1 ckBTC');
  assert.equal(terms['Maximum fee'],'0.011 ckUSDC');
  assert.equal(terms.Reserved,'11.011 ckUSDC');
  assert.equal(terms['Estimated free after reservation'],'3.989 ckUSDC');
  assert.equal(assets[0].free,'4990000');
  assert.throws(()=>waitingReview({limit:'22'}),/Only 15 ckUSDC estimated after cancellation.*shortfall of 7.022 ckUSDC/);
  assert.throws(()=>waitingReview({seconds:0}),/Choose a deadline/);
  assert.throws(()=>waitingReview({},waiting,1,{...now,now_ns:ns(15)}),/deadline/);
  assert.throws(()=>waitingReview({},waiting,2),/selected market/);
  assert.throws(()=>waitingReview({},waiting,1,now,waiting.key),/changed/);
  assert.throws(()=>waitingReview({},{...waiting,status:4,final_ns:ns(4)}),/waiting order/);
});

test('a submitted resting ID is separate from the key and a long window always requires stall consent',()=>{
  const draft={...fields,amount:'1.000000000000000001',seconds:30};
  const review=(row=resting,inputs=draft)=>stagedReplacementReview({row,waiting:false},inputs,
    scope(2),{...now,asset:2},'1000',String);
  const {item,pairs}=review();
  assert.equal(item.parentId,resting.id);
  assert.equal(item.oldKey,resting.key);
  assert.equal(item.waiting,false);
  assert.equal(item.extended,true);
  assert.equal(item.deadline,ns(35));
  assert.equal(item.amount,resting.remaining);
  assert.equal(item.side,1);
  const terms=Object.fromEntries(pairs);
  assert.match(terms['Deadline from review'],/30 seconds.*Stall/);
  assert.match(terms['At 15 seconds'],/98%/);
  assert.equal(terms['Original hold'],'1.000000000000000001 ckETH');
  assert.throws(()=>review({...resting,id:'44'}),/changed/);
  assert.throws(()=>review(resting,{...draft,amount:'1.000000000000000002'}),/Only/);
  for(const seconds of [5,10,15]){
    const short=review(resting,{...draft,seconds});
    assert.equal(short.item.deadline,ns(5+seconds));
    assert.equal(short.item.extended,false);
    assert.ok(!Object.hasOwn(Object.fromEntries(short.pairs),'At 15 seconds'));
  }
});

class Store extends Map {
  getItem(key){return this.get(key)??null;}
  setItem(key,value){this.set(key,String(value));}
  removeItem(key){this.delete(key);}
}
function reset(){
  for(const name of ['localStorage','sessionStorage'])
    Object.defineProperty(globalThis,name,{value:new Store(),configurable:true});
}
const first='icrc-desk.aaa.Alice',second='icrc-desk.bbb.Alice';
test('a lost staged replacement blocks immediate and staged reviews until an exact owner check',async()=>{
  reset();
  const {item}=waitingReview(),scope=owner;
  assert.ok(await claim(first,item,()=>true,scope));
  await acknowledge(first,user,item.key);
  assert.deepEqual(pending(second,user,scope),item);
  assert.equal(pending(second,user,{...owner,principal:'other'}),null);
  for(const next of [{...item,key:'345'},{...owner,type:'replace',oldKey:'111',oldId:'1',token:1,side:0,
    amount:'100000000',price:'1100000000',deadline:'0',key:'345'}])
    assert.equal(await claim(second,next,()=>true,scope),false);
  for(const change of [{waiting:false},{extended:true},{deadline:'2'},{oldKey:'22'},{parentId:'13'},
    {type:'stageReplaceStatus'},{principal:'other'}]){
    await assert.rejects(finishReplacement(second,{...item,...change},scope));
    assert.deepEqual(pending(first,user,scope),item);
  }
  await finishReplacement(second,item,scope);
  assert.equal(localStorage.size,0);
  assert.equal(pending(first,user,scope),null);
});

test('a changed or missing approval copy stays blocked, while a server-discovered operation is read-only',async()=>{
  const {item}=waitingReview(),slot=replacementSlot(owner);
  for(const corrupt of [()=>localStorage.removeItem(first),()=>localStorage.removeItem(slot),
    ()=>localStorage.setItem(first,JSON.stringify({...item,side:1})),
    ()=>localStorage.setItem(slot,JSON.stringify({slot:first,item:{...item,price:'88'}}))]){
    reset();
    await claim(first,item,()=>true,owner);
    corrupt();
    assert.deepEqual(pending(first,user,owner),{unreadable:true});
    await assert.rejects(finishReplacement(first,item,owner));
    assert.ok(localStorage.size>0);
  }
  reset();
  sessionStorage.setItem(second,JSON.stringify(item));
  assert.deepEqual(pending(second,user,owner),item);
  assert.equal(await claim(second,item,()=>true,owner),false);
  await finishReplacement(second,item,owner);
  assert.equal(sessionStorage.size,0);
});

test('staged warnings use the current book and cover a potential self-cross at release',()=>{
  const view=scope(1);
  view.current.book.asks=[{price:'1000000000'}];
  const terms=limit=>Object.fromEntries(stagedReplacementReview({row:waiting,waiting:true},
    {...fields,limit},view,now,'999',String).pairs);
  assert.match(terms('10.5')['Price warning'],/5%/);
  assert.match(terms('10.5')['Self-trade prevention'],/at release/);
  assert.match(terms('10.49')['Book at review'],/before release/);
  assert.equal(terms('10.49')['Price warning'],undefined);
  assert.equal(terms('9.9')['Self-trade prevention'],undefined);
});

test('guarded replacement pins one publication and suppresses a misleading reserve on price refusal',()=>{
  const publication={...now,published:'3',price:'1000000000',observed_ns:ns(0),applied_ns:ns(1),source:1};
  const guard={rule:2,conversion:1,code:26,asset:1,side:0,epoch:now.epoch,round:'3',price:'1100000000',
    mark:publication.price,touch:'1100000000',observed_ns:ns(0),applied_ns:ns(1),now_ns:ns(5),source:1};
  const review=(patch={},quote=guard)=>stagedReplacementReview({row:waiting,waiting:true},
    fields,scope(),{...publication,...patch},'999',String,quote);
  const {item,pairs,expires,refusal}=review();
  assert.ok(refusal);
  assert.equal(expires,175_000);
  assert.deepEqual(item,{...waitingReview().item,rule:2,conversion:1,round:'3',mark:guard.mark,touch:guard.touch});
  assert.match(Object.fromEntries(pairs)['Guard result'],/5%/);
  assert.equal(Object.fromEntries(pairs).Reserved,undefined);
  const valid=review({},{...guard,code:0,touch:'0'});
  assert.equal(valid.refusal,false);
  assert.equal(Object.fromEntries(valid.pairs).Reserved,'11.011 ckUSDC');
  for(const patch of [{observed_ns:ns(1)},{applied_ns:ns(2)},{price:'11'},{source:2},{published:'4'},{epoch:'12'}])
    assert.throws(()=>review(patch),/review changed/);
});

test('recovery cannot clear a guarded approval with a legacy marker or a different touch',async()=>{
  reset();
  const item={...waitingReview().item,rule:2,conversion:1,round:'3',mark:'1000000000',touch:'0'};
  assert.ok(await claim(first,item,()=>true,owner));
  for(const other of [waitingReview().item,{...item,touch:'1'},{...item,round:'4'}]){
    await assert.rejects(finishReplacement(second,other,owner));
    assert.deepEqual(pending(second,user,owner),item);
  }
  await finishReplacement(second,item,owner);
  assert.equal(pending(first,user,owner),null);
});
