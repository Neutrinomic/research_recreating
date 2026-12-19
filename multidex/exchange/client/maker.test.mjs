import assert from 'node:assert/strict';
import test from 'node:test';
import {timerSeconds,makerAction,setupMaker} from './maker.mjs';

test('review clamps the timer and keeps zero distinct from turning it off',()=>{
  for(const [text,expected] of [['0',5],['4',5],['5',5],[' 61 ',61],['86400',86400],
    ['86401',86400],['4294967295',86400]])assert.equal(timerSeconds(text),expected);
  for(const text of ['','01','-1','1.2','1e3','Off','99999999999'])assert.throws(()=>timerSeconds(text));
});

test('lost maker responses use local command receipts without dispatching a transfer',()=>{
  for(const type of ['cancelAfter','cancelOrders','replace'])assert.equal(makerAction({type}),true);
  for(const type of ['withdraw','order','swap','cancel','retryTransfer'])assert.equal(makerAction({type}),false);
});

const guard={code:0,rule:2,asset:1,side:0,price:'1000000000',epoch:'4',round:'11',
  mark:'1000000000',touch:'1000000000',observed_ns:'1000000000',applied_ns:'1000000000',
  source:1,now_ns:'2000000000',conversion:1};

function form(t,post,enabled=true){
  const fields={original:{value:'4'},newPrice:{value:'10'},newQuantity:{value:'1'},
    newDuration:{value:'0'},reviewReplace:{}};
  fields.replace={elements:Object.values(fields)};
  globalThis.document={getElementById:id=>fields[id]??={}};
  t.after(()=>delete globalThis.document);
  const state={user:'Alice',principal:'alice-id',exchange:'venue',maker:{seconds:0,through:'4'},
    wallet:{assets:[{symbol:'ckUSDC',decimals:6,free:'11000000'},{symbol:'ckBTC',decimals:8}]},
    book:{asset:1,orders:[{key:'4',id:'17',status:1,held:'1001000',remaining:'100000000',side:0,price:'100000000'}]}};
  if(enabled)state.guard={rule:2};
  const reviews=[],errors=[];
  let current=state;
  const maker=setupMaker({snapshot:()=>current,supportsReplacement:()=>true,guardEnabled:()=>enabled,post,
    describe:(item,heading,explain,pairs,label)=>reviews.push({item:Object.freeze(item),heading,explain,pairs,label}),
    feedback:msg=>errors.push(msg),clock:()=>2_000_000_000n,key:()=>'9',date:String,qty:String,orderWarnings:()=>[]});
  maker.controls(false);
  return {maker,reviews,errors,fields,state,submit:()=>fields.replace.onsubmit({preventDefault(){}}),
    changeWallet:()=>{current={...state,user:'Bo',principal:'bo-id'};}};
}

test('the immediate form binds reviewed terms to the original owner, draft and selected ticket',async t=>{
  const calls=[];
  const f=form(t,async request=>{calls.push(request);return guard;});
  await f.submit();
  assert.deepEqual(calls,[{type:'priceGuard',user:'Alice',asset:1,side:0,price:guard.price}]);
  assert.deepEqual(f.errors,[]);
  const {item,pairs,label}=f.reviews[0];
  assert.equal(label,'Cancel and replace');
  for(const k of ['rule','conversion','epoch','round','mark','touch'])assert.equal(item[k],guard[k]);
  assert.match(JSON.stringify(pairs),/Round 11/);
  assert.ok(f.maker.validReplacement(item));
  assert.ok(!f.maker.validReplacement({...item}));
  f.maker.controls(true); // The wallet lock is busy during the final check.
  assert.ok(f.maker.validReplacement(item));
  f.fields.newQuantity.value='2';
  assert.ok(!f.maker.validReplacement(item));
  f.fields.newQuantity.value='1';
  f.fields.original.value='7';
  assert.ok(!f.maker.validReplacement(item));
  f.fields.original.value='4';
  f.changeWallet();
  assert.ok(!f.maker.validReplacement(item));
});

test('a predicted price refusal explains the final cancellation and omits fill estimates',async t=>{
  const f=form(t,async()=>({...guard,code:26,mark:'900000000'}));
  await f.submit();
  const {item,heading,explain,pairs,label}=f.reviews[0];
  assert.match(heading,/without a replacement/);
  assert.match(explain,/no successor/);
  assert.equal(label,'Submit replacement');
  assert.match(JSON.stringify(pairs),/5%/);
  assert.doesNotMatch(JSON.stringify(pairs),/Fee per fill/);
  assert.equal(item.mark,'900000000');
});

test('the immediate form drops expired previews, stale accounts and attempts to downgrade to rule 1',async t=>{
  let answer;
  const f=form(t,()=>answer);
  for(answer of [null,{...guard,code:22},{...guard,rule:0,conversion:0,epoch:'0',round:'0',mark:'0',
    touch:'0',source:0,observed_ns:'0',applied_ns:'0'}]){
    await f.submit();
    assert.equal(f.reviews.length,0);
    assert.equal(f.fields.reviewReplace.disabled,false);
  }
  const now=t.mock.method(performance,'now',()=>5);
  answer=guard;
  await f.submit();
  const {item}=f.reviews[0];
  assert.ok(f.maker.validReplacement(item));
  now.mock.mockImplementation(()=>179_005);
  assert.ok(!f.maker.validReplacement(item));
  const delay=Promise.withResolvers();
  answer=delay.promise;
  const pending=f.submit();
  assert.equal(f.fields.reviewReplace.disabled,true);
  f.changeWallet();
  delay.resolve(guard);
  await pending;
  assert.equal(f.reviews.length,1);
});

test('legacy installations still review and recover the original immediate terms',async t=>{
  const f=form(t,()=>assert.fail('unexpected price query'),false);
  await f.submit();
  assert.deepEqual(f.errors,[]);
  const {item,label}=f.reviews[0];
  assert.equal(label,'Cancel and replace');
  assert.ok(f.maker.validReplacement(item));
  assert.deepEqual(item,{type:'replace',user:'Alice',key:'9',token:1,oldKey:'4',amount:'100000000',
    price:'1000000000',deadline:'0',principal:'alice-id',exchange:'venue',oldId:'17',side:0});
  const inactive={...guard,rule:0,conversion:0,epoch:'0',round:'0',mark:'0',
    touch:'0',source:0,observed_ns:'0',applied_ns:'0'};
  const unconverted=form(t,()=>inactive);
  unconverted.state.guard=inactive;
  await unconverted.submit();
  assert.deepEqual(unconverted.reviews[0],f.reviews[0]);
});
