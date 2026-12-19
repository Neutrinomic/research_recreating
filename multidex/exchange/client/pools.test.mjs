import test from 'node:test';
import assert from 'node:assert/strict';
import {poolAction,validatePoolIntent,checkedPoolAccount,poolAmount,poolResponse,matchPool,poolClosureRequest} from './pools.mjs';
import {pending,claim,acknowledge,poolBinding,finishPool,claimPoolClosure} from './consent.mjs';

const scope={principal:'alice-id',exchange:'install-1'};
const generation=crypto.randomUUID();
const cash={symbol:'ckUSDC',decimals:6,free:'200000000',held:'4004000',locked:'501000'};
const current={user:'Alice',...scope,wallet:{assets:[cash]}};
const pool={pool_id:'7',name:'Markets',isolated:false};
const fund={...scope,user:current.user,type:'fundPool',key:'32',token:4,generation,confirm:true,...pool,amount:'50000000'};
const receipt={key:fund.key,code:0,op:2,...pool,amount:fund.amount,wallet_after:cash.free,
  cash_after:fund.amount,revision:'4',when_ns:'1000'};
const row={...pool,cash:fund.amount,revision:receipt.revision};
const account={code:0,revision:'4',free:cash.free,held:cash.held,locked:cash.locked,cash:fund.amount,pools:[row]};
const response={...scope,token:fund.token,generation,receipt,attempt:fund};
const absent={code:0,key:fund.key,op:0,pool_id:'0',name:'',isolated:false,amount:'0',wallet_after:'0',cash_after:'0',
  revision:'0',when_ns:'0'};
const read=a=>checkedPoolAccount({...scope,generation,account:{...account,...a}},current);

test('fund at least ten or exactly all free cash, and return a final atom without a fee',()=>{
  const move=(input,free='250000000')=>poolAmount('fundPool',input,free,'0');
  assert.equal(move('10'),10_000_000n);
  assert.equal(move('9','9000000'),9_000_000n);
  assert.equal(move('0.000001','1'),1n);
  assert.throws(()=>move('9.999999'),/at least 10/);
  assert.throws(()=>move('8.999999','9000000'),/at least 10/);
  assert.throws(()=>move('250.000001'),/free exchange/);
  for(const s of ['0','5.0000000','1e1','-10','10x','01'])assert.throws(()=>move(s));
  assert.equal(poolAmount('returnPoolCash','0.000001','0','1'),1n);
  assert.throws(()=>poolAmount('returnPoolCash','0.000002','0','1'),/at most/);
  const max=10n**28n-1n;
  assert.equal(poolAmount('fundPool','9999999999999999999999.999999',String(max),'0'),max);
});
test('pool names preserve 64 Unicode scalars and reject controls and formula prefixes',()=>{
  for(const name of ['','🛶'.repeat(64),'a=b','ckBTC-ckETH'])validatePoolIntent({...fund,name},current);
  for(const name of ['-x','@x','=x','+1','a\u007f','a\u009f','a\nb','b\ud800','🛶'.repeat(65)])
    assert.throws(()=>validatePoolIntent({...fund,name},current));
});
test('a pool list binds owner, installation, free balance, holds, payout locks, IDs and aggregate cash',()=>{
  assert.deepEqual(read(),account);
  for(const key of ['principal','exchange','generation'])
    assert.throws(()=>checkedPoolAccount({...scope,generation,account,[key]:'elsewhere'},current));
  for(const bad of [{code:7},{free:'250000000'},{locked:'0'},{held:'0'},{cash:'50000001'},
      {pools:[],cash:'0',revision:'0'},
      {pools:[{...row,cash:'050000000'}]},{pools:[{...row,revision:'5'}]},
      {pools:[row,{...row,cash:'0'}]},{pools:[row,{...row,pool_id:'2',cash:'0'}]},
      {pools:[{...row,pool_id:'18446744073709551616'}]},{pools:[]}])assert.throws(()=>read(bad));
  matchPool(receipt,read());
  for(const bad of [{pools:[{...row,pool_id:'8'}]},{pools:[{...row,revision:'3'}]},
    {pools:[{...row,isolated:true}]},{pools:[{...row,cash:'1'}]},{free:'1'}])
    assert.throws(()=>matchPool(receipt,{...account,...bad}));
  // A later withdrawal may change the wallet and pool without changing the prior receipt.
  matchPool(receipt,{...account,free:'250000000',revision:'5',cash:'0',pools:[{...row,revision:'5',cash:'0'}]});
});
test('a receipt must match the exact pool, amount, mode, owner and operation even after a lost reply',()=>{
  assert.equal(poolResponse(response,fund),receipt);
  assert.throws(()=>poolResponse({...response,attempt:undefined},fund));
  assert.equal(poolResponse({...scope,receipt},fund,true),receipt);
  const different={principal:'bob-id',exchange:'install-2',token:1,generation:crypto.randomUUID()};
  for(const [k,v] of Object.entries(different)){
    assert.throws(()=>poolResponse({...response,[k]:v},fund));
    assert.throws(()=>poolResponse({...scope,receipt,attempt:{...fund,[k]:v}},fund,true));
  }
  for(const bad of [{key:'30'},{code:5},{op:3},{pool_id:'6'},{name:'Markets '},{isolated:true},{amount:'50000001'},
    {revision:'04'},{when_ns:'0'},{wallet_after:'-1'},{cash_after:'49999999'}])
    assert.throws(()=>poolResponse({...scope,receipt:{...receipt,...bad}},fund,true));
  const created={...fund,type:'createPool',pool_id:'0',amount:'0'};
  const create={...receipt,op:1,amount:'0',cash_after:'0'};
  assert.equal(poolResponse({...scope,receipt:create},created,true),create);
  assert.throws(()=>poolResponse({...scope,receipt:{...create,cash_after:'1'}},created,true));
  const returned={...fund,type:'returnPoolCash'};
  const exit={...receipt,op:3,cash_after:'0',wallet_after:'250000000'};
  assert.equal(poolResponse({...scope,receipt:exit},returned,true),exit);
  assert.throws(()=>poolResponse({...scope,receipt:{...exit,wallet_after:'1'}},returned,true));
});
test('a missing pool outcome, key collision or refusal from another generation cannot release the marker',()=>{
  for(const code of [0,10,16,251])assert.throws(()=>poolResponse({...response,receipt:{...absent,code}},fund,true));
  for(const code of [3,5,6,7,8,9]){
    const r={...absent,code};
    assert.throws(()=>poolResponse({...scope,receipt:r},fund,true));
    assert.equal(poolResponse({...response,receipt:r},fund,true),r);
    assert.throws(()=>poolResponse({...response,receipt:r,attempt:{...fund,key:'2'}},fund,true));
  }
});

class Storage extends Map {
  getItem(key){return this.get(key)??null;}
  setItem(key,value){this.set(key,String(value));}
  removeItem(key){this.delete(key);}
}
test('concurrent pool reviews permit one send and only the original session can acknowledge it',async()=>{
  for(const kind of ['localStorage','sessionStorage'])Object.defineProperty(globalThis,kind,{configurable:true,value:new Storage()});
  const slot='pools.install-1.Alice',ok=()=>true,other={...fund,generation:crypto.randomUUID()};
  const flags=await Promise.all([claim(slot,fund,ok,current),claim(slot,other,ok,current)]);
  assert.equal(flags.filter(Boolean).length,1);
  const winner=flags[0]?fund:other;
  assert.equal(poolAction(pending(slot,'Alice')),true);
  poolBinding(slot,winner,current);
  await acknowledge(slot,'Alice',winner.key);
  assert.deepEqual(pending(slot,'Alice'),winner);
  await assert.rejects(finishPool(slot,winner,current,()=>false));
  for(const bad of [{generation:crypto.randomUUID()},{pool_id:'8'},{token:1},{name:'different'},{confirm:false}]){
    const changed={...winner,...bad};
    localStorage.setItem(slot,JSON.stringify(changed));
    assert.throws(()=>poolBinding(slot,changed,current));
    await assert.rejects(finishPool(slot,winner,current,ok));
  }
  localStorage.setItem(slot,JSON.stringify(winner));
  await assert.rejects(finishPool(slot,winner,{...current,principal:'other'},ok));
  await assert.rejects(finishPool('other',winner,current,ok));
  await finishPool(slot,winner,current,ok);
  assert.equal(pending(slot,'Alice'),null);
  assert.equal(localStorage.size,0);
});

test('empty pool lookups require a fresh closure review with the original terms',()=>{
  const closureGeneration=crypto.randomUUID(),marker={...fund,closureGeneration};
  const query={...scope,receipt:absent};
  assert.throws(()=>poolResponse(query,fund,true));
  assert.equal(poolResponse(query,fund,true,'check'),absent);
  assert.throws(()=>poolResponse(query,fund,true,'review'));
  const grant={...query,attempt:fund,closureGeneration};
  assert.equal(poolResponse(grant,fund,true,'review'),absent);
  for(const bad of [{closureGeneration:generation},{closureGeneration:''},{attempt:{...fund,isolated:true}},
    {attempt:{...fund,token:1}},{attempt:{...fund,pool_id:'5'}},{attempt:{...fund,generation:crypto.randomUUID()}}])
    assert.throws(()=>poolResponse({...grant,...bad},fund,true,'review'));
  assert.throws(()=>poolResponse(grant,marker,true,'review'));
  assert.throws(()=>poolClosureRequest(fund,true));
  assert.deepEqual(poolClosureRequest(marker),{...scope,user:fund.user,type:'reviewPoolClosure',original:fund});
  assert.deepEqual(poolClosureRequest(marker,true),{...scope,user:fund.user,type:'closeUnusedPoolKey',
    original:fund,closureGeneration,confirm:true});
});

test('a closure receipt cannot hide cash movement or substitute a different pool request',()=>{
  const closureGeneration=crypto.randomUUID(),marker={...fund,closureGeneration};
  const closed={...absent,op:4,revision:'4',when_ns:'1000'};
  const answer={...scope,attempt:fund,closureGeneration,receipt:closed};
  assert.equal(poolResponse(answer,marker,true,'submit'),closed);
  assert.equal(poolResponse({...scope,receipt:closed},marker,true,'check'),closed);
  assert.equal(poolResponse({...answer,receipt},marker,true,'submit'),receipt);
  assert.throws(()=>poolResponse({...answer,receipt:{...receipt,pool_id:'8'}},marker,true,'submit'));
  assert.throws(()=>poolResponse({...answer,closureGeneration:crypto.randomUUID()},marker,true,'submit'));
  assert.throws(()=>poolResponse(answer,fund,true,'submit'));
  for(const bad of [{key:'1'},{op:2},{code:7},{pool_id:'7'},{name:'Markets'},{isolated:true},
    {amount:'1'},{wallet_after:'1'},{cash_after:'1'},{when_ns:'0'},{revision:'0'}])
    assert.throws(()=>poolResponse({...scope,receipt:{...closed,...bad}},marker,true,'check'));
  matchPool(closed,account);
  assert.throws(()=>matchPool(closed,{...account,revision:'3'}));
  for(const code of [1,3,5,6,7,8,9,10,251]){
    const rejected={...answer,receipt:{...absent,code}};
    assert.throws(()=>poolResponse(rejected,marker,true,'submit'));
    assert.throws(()=>poolResponse(rejected,marker,true,'check'));
    if(code===7)assert.throws(()=>poolResponse(rejected,marker,true,'submit'),/capacity/);
  }
  assert.throws(()=>poolResponse({...answer,receipt:absent},marker,true,'submit'));
});

test('two closure confirmations compete for one pool marker and late acknowledgements cannot clear it',async()=>{
  for(const kind of ['localStorage','sessionStorage'])Object.defineProperty(globalThis,kind,{configurable:true,value:new Storage()});
  const slot='pool.close.Alice',ok=()=>true;
  const close=(previous,g=crypto.randomUUID(),valid=ok)=>claimPoolClosure(slot,previous,g,current,valid);
  await claim(slot,fund,ok,current);
  assert.equal(await close(fund,crypto.randomUUID(),()=>false),undefined);
  await assert.rejects(close(fund,generation));
  await assert.rejects(close({...fund,amount:'1'}));
  const attempts=await Promise.allSettled([close(fund),close(fund)]);
  assert.equal(attempts.filter(x=>x.status==='fulfilled').length,1);
  const marker=pending(slot,'Alice');
  assert.ok(marker.closureGeneration);
  assert.deepEqual(JSON.parse(localStorage.getItem(slot+'.poolOwner')),fund);
  assert.equal(await close(marker,marker.closureGeneration),undefined);
  await assert.rejects(finishPool(slot,fund,current,ok));
  await assert.rejects(finishPool(slot,marker,{...current,principal:'other'},ok));
  const next=await close(marker);
  await assert.rejects(finishPool(slot,marker,current,ok));
  assert.deepEqual(pending(slot,'Alice'),next);
  assert.deepEqual(poolClosureRequest(next).original,fund);
  await finishPool(slot,next,current,ok);
  assert.equal(localStorage.size,0);
});
