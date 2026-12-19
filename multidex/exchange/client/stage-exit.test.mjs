import test from 'node:test';
import assert from 'node:assert/strict';
import {acknowledge,claim,claimCancel,claimExit,exitSlot,finishExit,finishReplacement,
  pending,pendingBehindExit,readExit} from './consent.mjs';
import {replacementSlot} from './replacement.mjs';

class Store extends Map {
  getItem(key){return this.get(key)??null;}
  setItem(key,value){this.set(key,String(value));}
  removeItem(key){this.delete(key);}
}
const first='icrc-desk.aaa.Alice',second='icrc-desk.bbb.Alice';
const owner={user:'Alice',principal:'alice-id',exchange:'venue'};
const stage={...owner,type:'stageReplace',oldKey:'20',key:'21',waiting:true,parentId:'10',
  asset:1,side:0,amount:'100000000',price:'1100000000',epoch:'1',deadline:'1900000015000000000',extended:false};
const payout={type:'withdraw',user:owner.user,key:'22',token:0,amount:'4490',expires:'1900000600000000000'};
const valid=()=>true;
function setup(){
  for(const name of ['localStorage','sessionStorage'])
    Object.defineProperty(globalThis,name,{value:new Store(),configurable:true});
  const assets=[0,1,2,3,4].map(asset=>({asset,fee:'10',free:'4990',held:'10010',locked:'501',frozen:false}));
  return {...owner,wallet:{assets,paused:true},ledgers:assets.map(a=>'ledger-'+a.asset),history:[]};
}

test('withdrawal and replacement resolve independently across desk sessions in either order',async()=>{
  for(const payoutFirst of [true,false]){
    const current=setup();
    assert.ok(await claim(first,stage,valid,current));
    const saved=localStorage.getItem(replacementSlot(current));
    assert.ok(await claimExit(second,payout,stage,current,valid));
    const record=readExit(current);
    assert.deepEqual(record,{item:payout,stage,fee:'10',ledger:'ledger-0'});
    assert.equal(exitSlot(current),replacementSlot(current)+'.withdrawal');
    assert.equal(localStorage.getItem(replacementSlot(current)),saved);
    assert.equal(localStorage.getItem(first),JSON.stringify(stage));
    await acknowledge(first,owner.user,payout.key);
    assert.deepEqual(pending(first,owner.user,current),payout);
    assert.deepEqual(pending(second,owner.user,current),payout);
    assert.deepEqual(pendingBehindExit(second,owner.user,current),stage);
    assert.equal(await claim(second,{...stage,key:'23'},valid,current),false);
    current.wallet.assets[0].free='490';
    current.history=[{...payout,asset:0,kind:2,status:4,fee:'10'}];
    if(payoutFirst){
      await finishExit(first,record,current);
      assert.deepEqual(pending(second,owner.user,current),stage);
      await finishReplacement(second,stage,current);
    }else{
      await finishReplacement(second,stage,current);
      assert.deepEqual(pending(first,owner.user,current),payout);
      assert.equal(pendingBehindExit(first,owner.user,current),null);
      await finishExit(second,record,current);
    }
    assert.equal(localStorage.size,0);
    assert.equal(pending(first,owner.user,current),null);
  }
});

test('a session-only status marker permits one separate payout and preserves the original read',async()=>{
  const current=setup();
  sessionStorage.setItem(second,JSON.stringify(stage));
  assert.ok(await claimExit(second,payout,stage,current,valid));
  const saved=readExit(current);
  assert.deepEqual(pendingBehindExit(second,owner.user,current),stage);
  sessionStorage.clear();
  assert.deepEqual(pendingBehindExit(first,owner.user,current),stage);
  assert.deepEqual(pending(first,owner.user,current),payout);
  assert.equal(await claimExit(second,{...payout,key:'29'},stage,current,valid),false);
  await finishExit(first,saved,current);
  assert.deepEqual(pending(second,owner.user,current),stage);
  await finishReplacement(second,stage,current);
  assert.equal(pending(second,owner.user,current),null);
});

test('only an exact stage and a fresh withdrawal from free funds plus the fee can be admitted',async()=>{
  const current=setup();
  const submit=(patch={},source=stage)=>claimExit(second,{...payout,...patch},source,current,valid);
  assert.equal(await submit(),false);
  await claim(first,stage,valid,current);
  assert.equal(await claimExit(first,payout,stage,current,()=>false),false);
  for(const patch of [{type:'deposit'},{type:'retryTransfer'},{user:'Bo'},{key:'20'},{key:'21'},
    {key:'0'},{key:String(1n<<64n)},{amount:'4981'},{amount:'0'},{amount:'01'},{amount:1},
    {token:5},{token:'0'},{expires:'0'},{expires:String(1n<<64n)},{destination:'other'}])
    assert.equal(await submit(patch),false,JSON.stringify(patch));
  for(const patch of [{waiting:false},{extended:true},{epoch:'2'},{type:'stageReplaceStatus'},
    {exchange:'other'},{principal:'other'},{parentId:'1'},{side:1},{amount:'2'},{extra:'1'}])
    assert.equal(await submit({},{...stage,...patch}),false);
  for(const tx of [{key:'9',status:1},{key:'8',status:2},{key:'23',status:3},{key:'22',status:4}]){
    current.history=[tx];
    assert.equal(await submit(),false);
  }
  current.history=[];
  current.wallet.assets[0].frozen=true;
  assert.equal(await submit(),false);
  current.wallet.assets[0].frozen=false;
  current.wallet.assets[0].free='3989';
  assert.equal(await submit(),false);
  assert.equal(readExit(current),null);
  assert.ok(await submit({amount:'3979'}));
});

test('a concurrent review cannot overwrite an exit or clear a different withdrawal',async()=>{
  const current=setup();
  await claim(first,stage,valid,current);
  const next={...payout,key:'23',token:2};
  const won=await Promise.all([claimExit(first,payout,stage,current,valid),
    claimExit(second,next,stage,current,valid)]);
  assert.equal(won.filter(Boolean).length,1);
  const saved=readExit(current);
  assert.deepEqual(saved.item,won[0]?payout:next);
  await assert.rejects(finishExit(first,{...saved,item:{...saved.item,amount:'2'}},current));
  await assert.rejects(finishExit(second,{...saved,stage:{...stage,waiting:false}},current));
  await assert.rejects(finishExit(second,saved,{...current,principal:'other'}));
  assert.deepEqual(readExit(current),saved);
  await finishExit(second,saved,current);
  assert.ok(await claimExit(second,won[0]?next:payout,stage,current,valid));
  await assert.rejects(finishExit(first,saved,current));
  assert.deepEqual(pending(first,owner.user,current),won[0]?next:payout);
});

test('corrupt local evidence and a changed owner, ledger or fee block resolution',async()=>{
  const current=setup();
  await claim(first,stage,valid,current);
  await claimExit(first,payout,stage,current,valid);
  const saved=readExit(current),slot=exitSlot(current);
  assert.equal(readExit(null),null);
  assert.equal(readExit({...current,exchange:'other'}),null);
  assert.throws(()=>readExit({...current,user:'Bo'}));
  for(const patch of [{fee:'11'},{ledger:'ledger-1'},{extra:true},{item:{...payout,token:1}},
    {item:{...payout,key:stage.oldKey}},{item:{...payout,key:stage.key}},{item:{...payout,extra:true}},
    {stage:{...stage,user:'Bo'}},{stage:{...stage,exchange:'other'}},{stage:{...stage,principal:'bo'}},
    {stage:{...stage,type:'stageReplaceStatus'}},{stage:{...stage,extra:true}}]){
    localStorage.setItem(slot,JSON.stringify({...saved,...patch}));
    assert.throws(()=>readExit(current));
    assert.deepEqual(pending(second,owner.user,current),{unreadable:true});
    await assert.rejects(finishExit(first,saved,current));
  }
  for(const invalid of ['null','{}','[','']){
    localStorage.setItem(slot,invalid);
    assert.throws(()=>readExit(current));
  }
  localStorage.setItem(slot,JSON.stringify(saved));
  current.ledgers[0]='other';
  assert.throws(()=>readExit(current));
  current.ledgers[0]=saved.ledger;
  current.wallet.assets[0].fee='11';
  assert.throws(()=>readExit(current));
});

test('cancellation in either session, mismatched markers and a failed save preserve the original approval',async()=>{
  for(const slot of [first,second]){
    const current=setup();
    await claim(first,stage,valid,current);
    await claimCancel(slot,{type:'cancel',user:owner.user,key:'7',token:1,generation:'g1'},valid);
    assert.equal(await claimExit(second,payout,stage,current,valid),false);
    assert.deepEqual(pending(first,owner.user,current),stage);
  }
  const current=setup();
  await claim(first,stage,valid,current);
  localStorage.setItem(first,JSON.stringify({...stage,side:1}));
  assert.equal(await claimExit(second,payout,stage,current,valid),false);
  localStorage.setItem(first,JSON.stringify(stage));
  localStorage.setItem=()=>{throw Error('quota');};
  await assert.rejects(claimExit(second,payout,stage,current,valid),/quota/);
  assert.deepEqual(pending(second,owner.user,current),stage);
  assert.equal(readExit(current),null);
});
