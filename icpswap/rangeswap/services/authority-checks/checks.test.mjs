import assert from 'node:assert/strict';
import test from 'node:test';
import {IDL} from '@icp-sdk/core/candid';
import {Principal} from '@icp-sdk/core/principal';
import {absent,batches,versions,directArg,assertDiscovery,exactPair,assertReserved,assertDelivered} from './checks.mjs';

const [a,b,third,gov,registry]=[1,2,3,4,5].map(n=>Principal.fromUint8Array(Uint8Array.of(n,1)));

test('source-compatible argument order and Candid types for both pool IDs',()=>{
  const rows=batches([a,b],third,gov,registry);
  assert.deepEqual(rows.map(([method])=>method),['batchSetPoolIcrc28TrustedOrigins','batchAddPoolControllers',
    'batchRemovePoolControllers','batchRemovePoolControllers']);
  const list=IDL.Vec(IDL.Principal), orig=IDL.Vec(IDL.Text);
  for(const [i,[,arg]] of rows.entries()) {
    const [targets,values]=IDL.decode([list,i?list:orig],arg);
    assert.deepEqual(targets.map(p=>p.toText()),[a.toText(),b.toText()]);
    if (i===0) assert.deepEqual(values,['https://review.invalid']);
    else assert.deepEqual(values.map(p=>p.toText()),[[third,registry,gov][i-1].toText()]);
  }
  assert.deepEqual(IDL.decode([orig],directArg()),[['https://review.invalid']]);
  assert.throws(()=>batches([a,a],third,gov,registry));
  assert.throws(()=>batches([a,b],a,gov,registry));
});

test('a generic rejection, unrelated absent method or wrong call kind cannot pass',()=>{
  const method='batchRemovePoolControllers';
  const refused=msg=>absent(new Error(msg),method,'updateCall');
  assert.equal(refused('Canister x has no update method '+method),true);
  for (const msg of ['canister not found','no update method other','no query method '+method,
    'access denied '+method,'unsupported payload '+method,'stopped','deadline exceeded']) {
    assert.equal(refused(msg),false);
  }
  assert.equal(absent(null,method,'queryCall'),false);
});

test('catch delegation discovery and a partial controller edit',()=>{
  const current=['ICRC-10','ICRC-21'].map(name=>({name,url:'https://github.com/dfinity/'+name}));
  assertDiscovery(current);
  assert.throws(()=>assertDiscovery([...current,{name:'ICRC-28',url:'https://github.com/dfinity/ICRC-28'}]));
  const expected=['registry','governance'];
  const status={controllers:[...expected].sort(),version:1n,running:true,wasm:versions.pool};
  const check=values=>values.forEach(s=>exactPair(s,expected));
  check([status,status]);
  for(const bad of [{controllers:['governance']},{controllers:['registry']},
    {controllers:['governance','registry','third']},{running:false},{wasm:versions.v3},{version:0n}]) {
    assert.throws(()=>check([{...status,...bad},status]));
    assert.throws(()=>check([status,{...status,...bad}]));
  }
});

test('reject a spent promise, a second ledger payment, a wrong receipt and missing credit',()=>{
  assertReserved({available0:0n,reserved0:100n,high:2n},100n);
  assert.throws(()=>assertReserved({available0:100n,reserved0:100n,high:2n},100n));
  const result={balances:{available0:0n,reserved0:0n,high:2n},net:97n,fee:3n,vault:0n,height:3n,prior:2n,
    receipt:{settled:true,output:{state:4,gross:100n,fee:3n,block:{some:2n}}}};
  assertDelivered(result,100n);
  for(const bad of [{height:4n},{net:0n},{vault:100n},{receipt:{settled:false}},
    {receipt:{...result.receipt,output:{...result.receipt.output,block:{some:1n}}}}]) {
    assert.throws(()=>assertDelivered({...result,...bad},100n));
  }
});
