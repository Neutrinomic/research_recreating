import test from 'node:test';
import assert from 'node:assert/strict';
import {exitTicket,exitEvidence} from './stage-exit-proof.mjs';

const user='Alice', principal='alice-id', exchange='venue', ledger='ckUSDC-id';
const item={type:'withdraw',user,key:'5481234567890123456',token:0,amount:'4999000',expires:'2010000000000'};
const record={item,stage:{type:'stageReplace',principal,exchange,user,key:'55'},ledger,fee:'1000'};
const request={type:'status',user,key:item.key};
const tx={key:item.key,asset:0,amount:item.amount,kind:2,created:'1500000000000',expires:item.expires,
  attempts:1,fee:record.fee,status:4,block:'1234567890123456789'};
const result={request,principal,exchange,code:0,tx};
const current={user,principal,exchange,ledgers:[ledger],history:[tx]};

test('a later session can recover a paid withdrawal even after the inbox and gateway evict it',()=>{
  assert.deepEqual(exitEvidence(record,request,result,{...current,history:[]}),{tx});
  assert.deepEqual(exitEvidence(record,item,{...result,request:item},current),{tx});
  for(const type of ['retryTransfer','recover','cancelTransfer','reconcile']){
    const action={type,user,key:item.key,...(type==='reconcile'?{block:tx.block}:{})};
    assert.deepEqual(exitEvidence(record,action,{...result,request:action},current),{tx});
  }
});

test('wrong owner, altered request, wrong amount, block or phase keep both warnings',()=>{
  for(const patch of [{request:undefined},{request:{...request,user:'Bo'}},{exchange:'other'},
    {principal:'other'},{code:10},{entry:{item:{...item,token:2}}},{tx:null}])
    assert.throws(()=>exitEvidence(record,request,{...result,...patch},current),/Withdrawal unconfirmed/);
  for(const patch of [{user:'Bo'},{principal:'other'},{ledgers:['other']},{exchange:'other'}])
    assert.throws(()=>exitEvidence(record,request,result,{...current,...patch}));
  for(const patch of [{key:'55'},{kind:1},{asset:1},{attempts:0},{attempts:3},{status:6},{status:1},
    {amount:'4998999'},{created:item.expires},{created:'1'},{expires:'1'},{fee:'0'},
    {block:'0'},{block:0},{block:String(1n<<64n)}])
    assert.throws(()=>exitEvidence(record,request,{...result,tx:{...tx,...patch}},current));
  for(const [status,attempts] of [[1,0],[2,1],[3,2],[5,1],[6,0],[7,2]]){
    const row={...tx,status,attempts,block:'0'};
    assert.equal(exitTicket(record,row),row);
    assert.throws(()=>exitTicket(record,{...row,block:'27'}));
  }
});

test('empty withdrawal lookup alone never clears either warning',()=>{
  const scope={...current,history:[]};
  const empty={...result,tx:{status:0,asset:0,amount:'0',kind:0,key:'0',created:'0',expires:'0',
    fee:'0',block:'0',attempts:0}};
  const entry={stage:'returned',item,result:{code:6}};
  assert.throws(()=>exitEvidence(record,request,empty,scope));
  assert.deepEqual(exitEvidence(record,request,{...empty,entry},scope),{refusal:6});
  assert.throws(()=>exitEvidence(record,request,{...empty,entry,tx:{...empty.tx,key:item.key}},scope));
  assert.deepEqual(exitEvidence(record,item,{request:item,exchange,principal,code:19},scope),{refusal:19});
  for(const patch of [{stage:'unknown'},{item:{...item,expires:'4'}},{result:{code:16}},{result:{code:6,tx}}])
    assert.throws(()=>exitEvidence(record,request,{...empty,entry:{...entry,...patch}},scope));
  assert.throws(()=>exitEvidence(record,request,{...empty,entry},current));
});
