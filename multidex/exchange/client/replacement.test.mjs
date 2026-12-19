import test from 'node:test';
import assert from 'node:assert/strict';
import {replacementResponse,replacementDecision,replacementSlot,replacementTerms} from './replacement.mjs';
import {acknowledge,claim,finishReplacement,pending} from './consent.mjs';

const scope={user:'Alice',principal:'alice-id',exchange:'venue'};
const item={...scope,type:'replace',oldId:'100',oldKey:'95',token:2,side:1,
  key:'18446744073709551615',price:'9007199254740993',amount:'1200000000000000000',deadline:'0'};
const parent={asset:2,order:{id:'100',key:'95',side:1,status:3,held:'0'}};
const child={key:item.key,id:'101',kind:0,route_peer:'0',side:1,price:item.price,amount:item.amount,deadline_ns:'0'};
function reply(code){
  const receipt={key:item.key,old_key:'95',asset:2,side:1,rule:1,code,cancelled:true,placed:code===0,
    amount:item.amount,price:item.price,deadline_ns:'0',revision:'501',when_ns:'2000000000000000000'};
  return structuredClone({...scope,market:2,code:0,receipt,related:parent,order:code?null:child,fills:[]});
}

test('replacement decision distinguishes cancelled-only from a placed successor without replay',()=>{
  for(const code of [0,3,5,6,7,12]){
    assert.deepEqual(replacementDecision(item,scope,reply(code)),{code,cancelled:true,placed:code===0});
  }
});

test('both outcomes require the reviewed parent, caller, exchange and exact decimal terms',()=>{
  for(const code of [0,6]){
    const response=reply(code);
    function rejects(change){assert.throws(()=>replacementDecision(item,scope,{...response,...change}));}
    for(const change of [{code:1},{exchange:'other'},{principal:'bo'},{market:3},{receipt:undefined},
      {related:null},{related:{...parent,asset:3}},{order:code?child:null}])rejects(change);
    for(const [field,value] of Object.entries({key:'42',old_key:'94',side:0,asset:1,price:'9007199254740992',
      amount:'1200000000000000001',deadline_ns:'1',cancelled:false,placed:!!code,rule:0,revision:'0',
      when_ns:'0',code:10}))rejects({receipt:{...response.receipt,[field]:value}});
    for(const [field,value] of Object.entries({status:1,held:'5',side:0,key:'93',id:'99'}))
      rejects({related:{asset:2,order:{...parent.order,[field]:value}}});
    if(!code)for(const [field,value] of Object.entries({id:'100',side:0,key:'93',price:'0',amount:'1',kind:1,route_peer:'4'}))
      rejects({order:{...child,[field]:value}});
  }
  for(const change of [{principal:'bo'},{exchange:null},{oldId:100},{key:'18446744073709551616'},
    {amount:'00'},{price:null},{deadline:'-1'},{key:item.oldKey}])
    assert.throws(()=>replacementTerms({...item,...change},scope));
});

class Store extends Map {
  getItem(key){return this.get(key)??null;}
  setItem(key,value){this.set(key,String(value));}
  removeItem(key){this.delete(key);}
}
const first='icrc-desk.aaa.Alice',second='icrc-desk.bbb.Alice';
function reset(){
  for(const name of ['localStorage','sessionStorage'])
    Object.defineProperty(globalThis,name,{value:new Store(),configurable:true});
}
test('a fresh desk session recovers only the original account and cannot replace pending consent',async()=>{
  reset();
  assert.ok(await claim(first,item,()=>true,scope));
  await acknowledge(first,item.user,item.key);
  assert.deepEqual(pending(first,item.user,scope),item);
  assert.equal(pending(second,item.user,{...scope,exchange:'other'}),null);
  assert.equal(pending(second,item.user,{...scope,principal:'bo'}),null);
  assert.deepEqual(pending(second,item.user,scope),item);
  assert.equal(await claim(second,{...item,key:'99'},()=>true,scope),false);
  await assert.rejects(finishReplacement(second,{...item,deadline:'88'},scope));
  await assert.rejects(finishReplacement(second,item,{...scope,principal:'bo'}));
  assert.deepEqual(pending(second,item.user,scope),item);
  await finishReplacement(second,item,scope);
  assert.equal(localStorage.size,0);
});
test('a stale response cannot clear either a changed marker or a later same-key approval',async()=>{
  for(const key of [first,replacementSlot(scope)]){
    reset();
    await claim(first,item,()=>true,scope);
    const changed={...item,side:0};
    localStorage.setItem(key,JSON.stringify(key===first?changed:{slot:first,item:changed}));
    await assert.rejects(finishReplacement(second,item,scope));
    assert.equal(localStorage.size,2);
  }
  reset();
  const save=localStorage.setItem.bind(localStorage);
  localStorage.setItem=(key,value)=>{if(key===first)throw Error('quota');save(key,value);};
  await assert.rejects(claim(first,item,()=>true,scope));
  assert.equal(localStorage.size,0);
});

test('a blank receipt needs an exact returned preflight rejection, even if a matching order exists',()=>{
  const entry={item,user:'Alice',stage:'returned',result:{code:13,cancelled:false,placed:false}};
  const blank={...scope,code:0,market:2,entry,receipt:{rule:0,key:item.key,old_key:'0',asset:0,side:0,revision:'0',
    when_ns:'0',amount:'0',price:'0',deadline_ns:'0',code:0,placed:false,cancelled:false}};
  assert.deepEqual(replacementResponse(item,scope,blank),entry.result);
  for(const change of [{entry:null},{entry:{...entry,stage:'unknown'}},{entry:{...entry,item:{...item,price:'1'}}},
    {entry:{...entry,result:{code:6,placed:false,cancelled:true}}},
    {receipt:{...blank.receipt,old_key:item.oldKey}},{exchange:'other'}])
    assert.throws(()=>replacementResponse(item,scope,{...blank,...change}));
  assert.throws(()=>replacementResponse(item,scope,reply(0),entry.result));
  assert.throws(()=>replacementResponse(item,scope,reply(6),{code:7,cancelled:true,placed:false}));
});

test('two sessions racing the same exchange cannot both submit replacements',async()=>{
  reset();
  const next={...item,key:'99'};
  const flags=await Promise.all([claim(first,item,()=>true,scope),claim(second,next,()=>true,scope)]);
  assert.equal(flags.filter(Boolean).length,1);
  const winner=flags[0]?item:next;
  assert.deepEqual(pending(first,item.user,scope),winner);
  assert.deepEqual(pending(second,item.user,scope),winner);
});

function guarded(code){
  const price=BigInt(item.price);
  const mark=code===24?price/100n:code===25?100n*price+1n:code===26?2n*price:price;
  const terms={rule:2,conversion:1,epoch:'11',round:'194',mark:String(mark),touch:code===26?item.price:'0'};
  const response=reply(code);
  response.receipt.rule=2;
  response.evidence={...terms,asset:item.token,side:item.side,price:item.price,code:code>=24?code:0,
    source:1,observed_ns:'1999999999000000000',applied_ns:'1999999999000000010',now_ns:response.receipt.when_ns};
  return {request:{...item,...terms},response};
}

test('guarded immediate receipts require the original review and decision-time reference',()=>{
  for(const code of [0,6,24,25,26]){
    const {request,response}=guarded(code);
    const expected={code,cancelled:true,placed:code===0};
    assert.deepEqual(replacementResponse(request,scope,response,expected),expected);
    assert.throws(()=>replacementDecision(item,scope,response));
    assert.throws(()=>replacementDecision(request,scope,reply(code)));
    assert.throws(()=>replacementDecision(request,scope,{...response,evidence:null}));
    for(const [key,value] of Object.entries({rule:1,conversion:2,epoch:'12',round:'193',
      mark:String(BigInt(request.mark)-1n),touch:'100',asset:1,side:0,price:'1',source:0,
      observed_ns:'2000000000000000001',now_ns:'2000000000000000002',code:code>=24?0:26})){
      const evidence={...response.evidence,[key]:value};
      assert.throws(()=>replacementDecision(request,scope,{...response,evidence}),key);
    }
    for(const k of ['rule','conversion','epoch','round','mark','touch']){
      const partial={...request};delete partial[k];
      assert.throws(()=>replacementTerms(partial,scope));
    }
  }
  assert.throws(()=>replacementTerms({...item,epoch:'1'},scope));
  assert.throws(()=>replacementTerms({...item,asset:1},scope));
  assert.throws(()=>replacementDecision(item,scope,reply(26)));
  assert.throws(()=>replacementDecision(item,scope,{...reply(0),evidence:guarded(0).response.evidence}));
});

test('a stale mark or new opposing quote needs a returned refusal matching the reviewed immediate terms',()=>{
  const {request}=guarded(0);
  for(const code of [22,23]){
    const result={code,cancelled:false,placed:false};
    const entry={user:item.user,item:request,stage:'returned',result};
    const blank={...scope,code:0,market:2,entry,receipt:{rule:0,key:item.key,old_key:'0',asset:0,side:0,revision:'0',
      when_ns:'0',amount:'0',price:'0',deadline_ns:'0',code:0,placed:false,cancelled:false}};
    assert.deepEqual(replacementResponse(request,scope,blank,result),result);
    assert.throws(()=>replacementResponse(request,scope,{...blank,entry:{...entry,item}}));
    assert.throws(()=>replacementResponse(request,scope,{...blank,entry:{...entry,item:{...request,touch:'1'}}}));
    assert.throws(()=>replacementResponse(request,scope,{...blank,entry:{...entry,result:{...result,code:26}}}));
    assert.throws(()=>replacementResponse(request,scope,{...blank,evidence:guarded(0).response.evidence}));
  }
});

test('the owner can recover a guarded immediate replacement across sessions with the original terms only',async()=>{
  const {request,response}=guarded(26);
  reset();
  assert.ok(await claim(first,request,()=>true,scope));
  assert.deepEqual(pending(second,item.user,scope),request);
  for(const other of [item,{...request,mark:item.price},{...request,touch:'0'}]){
    await assert.rejects(finishReplacement(second,other,scope));
    assert.deepEqual(pending(second,item.user,scope),request);
  }
  assert.equal(replacementDecision(request,scope,response).code,26);
  await finishReplacement(second,request,scope);
  assert.equal(localStorage.size,0);
});
