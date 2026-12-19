import test from 'node:test';
import assert from 'node:assert/strict';
import {alice,bo,identity} from './ledgers.mjs';
import {poolGateway,route} from './desk.mjs';
import {supportsPools} from './pool-gateway.mjs';
import {poolResponse} from '../client/pools.mjs';

const origin='http://127.0.0.1:4174', exchange=identity(42).toText();
const owner={user:'Alice',principal:alice.toText(),exchange};
const other={user:'Bo',principal:bo.toText(),exchange};
const key=18_446_744_073_709_551_615n, name='Markets', token=4;
const position={pool_id:7n,name,isolated:false,cash:0n,revision:12n};
const account={code:0,revision:13n,free:250_000_000n,held:4_004_000n,locked:501_000n,cash:0n,pools:[position]};
const view={type:'poolAccount',...owner};
const fund={type:'fundPool',...owner,key:String(key),token,pool_id:'7',name,isolated:false,amount:'50000000',confirm:true};
const status={type:'poolReceipt',...owner,key:String(key)};
const paid={code:0,key,op:2,pool_id:7n,name,isolated:false,amount:50_000_000n,
  wallet_after:200_000_000n,cash_after:50_000_000n,revision:14n,when_ns:1234567890123456789n};
const missing={code:0,key,op:0,pool_id:0n,name:'',isolated:false,amount:0n,
  wallet_after:0n,cash_after:0n,revision:0n,when_ns:0n};
const wire={pool_account:{},pool_receipt:{},create_pool:{},fund_pool:{},return_pool_cash:{}};

function harness({enabled=true,poolClosure=true,records=new Map(),unknownMaker=()=>false}={}) {
  const calls=[];
  const h={calls,account,receipt:missing,write:()=>paid};
  const api=async(who,method,...args)=>{
    calls.push([who.toText(),method,...args]);
    if(method==='pool_account')return h.account;
    if(method==='pool_receipt')return h.receipt;
    return h.write(method,...args);
  };
  h.run=poolGateway({api,records,exchange,enabled,poolClosure,unknownMaker});
  h.desk={session:'local',pools:enabled,poolClosure:enabled&&poolClosure,run:h.run};
  h.post=(item,session='local')=>route(h.desk,origin,{method:'POST',url:'/api',
    headers:{origin,'content-type':'application/json','x-desk-session':session},body:JSON.stringify(item)});
  h.review=async(item=fund)=>({...item,generation:(await h.run(view)).generation});
  return h;
}

test('pool gateway requires all five Wire methods and a current private session',async()=>{
  assert.equal(supportsPools(wire),true);
  for(const name of Object.keys(wire))assert.equal(supportsPools({...wire,[name]:undefined}),false);
  for(const enabled of [false,true]){
    const h=harness({enabled,poolClosure:false});
    const result=await route(h.desk,origin,{method:'GET',url:'/session',headers:{}});
    assert.deepEqual(JSON.parse(result.body),enabled?{session:'local',pools:true}:{session:'local'});
    if(!enabled)for(const item of [view,status,fund])assert.equal((await h.post(item)).status,400);
    for(const bad of [{...view,user:'Bo'},{...view,principal:other.principal},{...view,exchange:'other'},
      {...status,user:'Cy'},{...status,key:33},{...status,key:'0'},{...status,amount:'1'}]){
      assert.equal((await h.post(bad)).status,400);
    }
    assert.equal((await h.post(view,'stale')).status,409);
    assert.deepEqual(h.calls,[]);
  }
});

test('one reviewed pool movement uses one update and exact replay reads only the original receipt',async()=>{
  const h=harness(), item=await h.review();
  const result=await h.post(item);
  assert.equal(result.status,200);
  const body=JSON.parse(result.body);
  assert.deepEqual([body.principal,body.exchange,body.generation,body.token,body.attempt],
    [owner.principal,exchange,item.generation,token,item]);
  assert.deepEqual([body.receipt.key,body.receipt.when_ns,body.receipt.amount,body.receipt.wallet_after],
    [String(key),String(paid.when_ns),'50000000','200000000']);
  h.receipt=paid;
  assert.deepEqual((await h.run(item)).receipt,paid);
  assert.deepEqual((await h.run(status)).receipt,paid);
  for(const changed of [{amount:'50000001'},{pool_id:'8'},{token:1},{isolated:true},{name:'Other'},
    {type:'returnPoolCash'},{generation:'01234567-0123-4567-89ab-0123456789ab'}]){
    assert.equal((await h.run({...item,...changed})).receipt.code,10);
  }
  assert.equal((await h.run({...item,key:'77'})).receipt.code,10);
  assert.deepEqual(h.calls,[[owner.principal,'pool_account'],[owner.principal,'fund_pool',key,7n,50_000_000n],
    [owner.principal,'pool_receipt',key],[owner.principal,'pool_receipt',key]]);
});

test('a lost pool update never retries and an empty or changed read cannot supply a decision',async()=>{
  const h=harness(), item=await h.review();
  h.write=()=>{throw Error('delivery uncertain');};
  await assert.rejects(h.run(item),/delivery uncertain/);
  const first=await h.run(item);
  assert.deepEqual(first.receipt,missing);
  assert.deepEqual(first.attempt,item);
  item.amount='1'; // no mutable alias to the recorded instruction
  assert.equal((await h.run(status)).attempt.amount,'50000000');
  for(const changed of [{...missing,code:3},{...paid,name:'Retargeted'},{...paid,amount:1n},
    {...paid,key:1n},{...paid,pool_id:12n},{...paid,isolated:true},{...paid,op:3}]){
    h.receipt=changed;
    await assert.rejects(h.run(status));
  }
  h.receipt=paid;
  assert.deepEqual((await h.run(status)).receipt,paid);
  h.receipt={...paid,wallet_after:250_000_000n};
  await assert.rejects(h.run(status),/changed immutable/);
  const fresh=harness();
  fresh.receipt=paid;
  const recovery=await fresh.run(status);
  assert.deepEqual(recovery,{principal:owner.principal,exchange,receipt:paid});
  assert.deepEqual(fresh.calls,[[owner.principal,'pool_receipt',key]]);
  assert.equal(h.calls.filter(([,method])=>method==='fund_pool').length,1);
});

test('pool refusal recovery binds the original generation without accepting another instruction',async()=>{
  const h=harness(), item=await h.review();
  h.write=()=>({...missing,code:3});
  assert.equal((await h.run(item)).receipt.code,3);
  assert.deepEqual(await h.run(status),{principal:owner.principal,exchange,receipt:{...missing,code:3},attempt:item});
  assert.equal((await h.run(await h.review())).receipt.code,10);
  h.receipt={...missing,code:10};
  assert.equal((await h.run(status)).receipt.code,10);
  assert.equal(h.calls.filter(([,method])=>method==='fund_pool').length,1);
});

test('pool intent requires a fresh owner view, explicit consent and canonical native units',async()=>{
  for(const changed of [{confirm:false},{other:0},{generation:'not a generation'},{token:0},{token:5},
    {name:'@untrusted'},{name:'=1'},{name:'+1'},{name:'-1'},{name:'a\u007fb'},{name:'a\u0085b'},
    {name:'a\u0000'},{name:'\ud800'},{name:'💰'.repeat(65)},{isolated:'false'},{pool_id:'0'},
    {pool_id:'01'},{key:'1e2'},{key:String(key+1n)},{amount:'01'},{amount:'0'},{amount:1},
    {amount:'1.0'},{amount:String(10n**28n+1n)},{type:'createPool'},{principal:other.principal},
    {exchange:other.principal}]){
    const h=harness();
    assert.equal((await h.post({...await h.review(),...changed})).status,400);
    assert.deepEqual(h.calls,[[owner.principal,'pool_account']]);
  }
  for(const changed of [{pool_id:'8'},{name:'Old pool'},{isolated:true}]){
    const h=harness();
    assert.equal((await h.run({...await h.review(),...changed})).receipt.code,9);
    assert.deepEqual(h.calls,[[owner.principal,'pool_account']]);
  }
  const h=harness();
  assert.equal((await h.run({...await h.review(),...other})).receipt.code,10);
  assert.deepEqual(h.calls,[[owner.principal,'pool_account']]);
  h.calls.length=0;
  assert.equal((await h.run(await h.review({...fund,amount:'9999999'}))).receipt.code,5);
  assert.deepEqual(h.calls,[[owner.principal,'pool_account']]);
  const full=harness();
  full.account={...account,free:9_000_000n};
  full.write=()=>({...paid,amount:9_000_000n,wallet_after:0n,cash_after:9_000_000n});
  assert.equal((await full.run(await full.review({...fund,amount:'9000000'}))).receipt.op,2);
});

test('pool creation preserves Unicode and cash return works at ordinary gateway capacity',async()=>{
  const records=new Map(Array.from({length:512},(_,n)=>['Alice/'+n,{}]));
  const h=harness({records}), label='𓃰'.repeat(64);
  const create={...fund,type:'createPool',name:label,pool_id:'0',isolated:true,amount:'0'};
  h.write=()=>({...paid,op:1,name:label,isolated:true,cash_after:0n,amount:0n});
  assert.equal((await h.run(await h.review(create))).receipt.op,1);
  h.account={...account,cash:1n,pools:[{...position,name:label,isolated:true,cash:1n}]};
  const exit={...fund,type:'returnPoolCash',key:'777',name:label,isolated:true,amount:'1'};
  h.write=()=>({...paid,op:3,key:777n,name:label,isolated:true,cash_after:0n,amount:1n});
  assert.equal((await h.run(await h.review(exit))).receipt.op,3);
  assert.equal((await h.run(await h.review({...exit,key:'20'}))).receipt.code,10);
  assert.deepEqual(h.calls.filter(([,method])=>method!=='pool_account'),[
    [owner.principal,'create_pool',key,label,true],[owner.principal,'return_pool_cash',777n,7n,1n]]);
  assert.equal(records.size,512);
});

test('pool gateway refuses inconsistent ownership indexes, liabilities and transaction shapes',async()=>{
  const h=harness();
  for(const bad of [{revision:0n},{cash:1n},{pools:[position,position]},
    {pools:[{...position,revision:14n}]},{pools:[{...position,name:'-formula'}]},
    {pools:[{...position,pool_id:0n}]},{held:10n**28n},{locked:1}]){
    h.account={...account,...bad};
    await assert.rejects(h.run(view));
  }
  for(const bad of [{...missing,amount:5n},{...paid,op:0},{...paid,code:6},{...paid,cash_after:1n},
    {...paid,amount:0n},{...paid,when_ns:0n},{...paid,revision:key+1n},{...paid,amount:1n},
    {...paid,op:3,wallet_after:500n},{...paid,op:1},{...paid,op:4}]){
    h.receipt=bad;
    await assert.rejects(h.run(status));
  }
  h.account=account;
  h.write=()=>missing;
  await assert.rejects(h.run(await h.review()),/missing updated/);
});

test('parallel pool reviews are owner-specific and expired views grant no funding authority',async()=>{
  const h=harness(), oldest=await h.review();
  for(let i=0;i<8;i++)await h.run(view);
  const b=await h.run({...view,...other});
  const a=await h.review({...fund,key:'99'});
  assert.equal((await h.run(oldest)).receipt.code,10);
  h.write=(method,key)=>({...paid,key});
  assert.equal((await h.run({...fund,...other,generation:b.generation})).receipt.op,2);
  assert.equal((await h.run(a)).receipt.op,2);
  assert.deepEqual(h.calls.filter(([,method])=>method==='fund_pool').map(r=>r[0]),
    [bo.toText(),alice.toText()]);
});

test('evicting a pool decision cannot turn a committed top-up into an ordinary refusal or a second write',async()=>{
  const h=harness(), original=await h.review();
  await h.run(original);
  h.write=(method,key)=>({...paid,key});
  for(let i=1;i<=32;i++)await h.run(await h.review({...fund,key:String(i)}));
  h.receipt=paid;
  assert.equal((await h.run(original)).receipt.code,10);
  assert.deepEqual((await h.run(status)).receipt,paid);
  assert.equal(h.calls.filter(([,method])=>method==='fund_pool').length,33);
  const restarted=harness();
  assert.equal((await restarted.run(original)).receipt.code,10);
  assert.deepEqual(restarted.calls,[]);
});

test('a fresh pool view after gateway restart cannot classify a prior generation as refused',async()=>{
  const first=harness(), original=await first.review();
  const decision=await first.run(original);
  assert.deepEqual(decision.receipt,paid);
  for (const reads of [1,9]) {
    const restarted=harness();
    restarted.receipt=paid;
    for(let i=0;i<reads;i++)await restarted.run(view);
    const replay=JSON.parse((await restarted.post(original)).body);
    assert.equal(replay.receipt.code,10);
    assert.throws(()=>poolResponse(replay,original),/conflict/);
    // Neither an unknown generation nor a temporarily empty owner read
    // grants permission to clear or resubmit. The accepted effect survives.
    restarted.receipt=missing;
    const inconclusive=JSON.parse((await restarted.post(status)).body);
    assert.throws(()=>poolResponse(inconclusive,original,true),/No matching/);
    restarted.receipt=paid;
    const restored=JSON.parse((await restarted.post(status)).body);
    assert.equal(poolResponse(restored,original,true).cash_after,'50000000');
    assert.equal(restarted.calls.filter(([,method])=>method==='fund_pool').length,0);
  }
});

test('a pool review cannot spend held cash, withdrawal locks or more than was in the selected pool',async()=>{
  const h=harness();
  assert.equal((await h.run(await h.review({...fund,amount:'250000001'}))).receipt.code,6);
  assert.equal((await h.run(await h.review({...fund,type:'returnPoolCash',key:'8',amount:'1'}))).receipt.code,6);
  assert.deepEqual(h.calls,[[owner.principal,'pool_account'],[owner.principal,'pool_account']]);
});

const closed={...missing,op:4,revision:15n,when_ns:paid.when_ns};
const review=original=>({type:'reviewPoolClosure',...owner,original});
const confirm=(original,closureGeneration)=>({type:'closeUnusedPoolKey',...owner,original,closureGeneration,confirm:true});
async function undelivered(h){
  const item=await h.review();
  h.write=()=>{throw Error('missing dispatch result');};
  await assert.rejects(h.run(item),/missing dispatch/);
  return item;
}

test('pool closure is optional on older images and requires a fresh owner lookup',async()=>{
  for(const supported of [false,true]){
    const h=harness({poolClosure:supported});
    const info=await route(h.desk,origin,{method:'GET',url:'/session',headers:{}});
    assert.equal(JSON.parse(info.body).poolClosure,supported||undefined);
    const original=await h.review();
    assert.equal((await h.post(confirm(original,original.generation))).status,400);
    if(!supported){
      assert.equal((await h.post(review(original))).status,400);
      h.receipt=closed;
      await assert.rejects(h.run(status));
    }
    assert.ok(h.calls.every(([,method])=>method==='pool_account'||method==='pool_receipt'));
  }
});

test('owner closure consumes one exact confirmation and does not renew funding consent',async()=>{
  const h=harness(), original=await undelivered(h);
  for(const change of [{amount:'1'},{token:1},{isolated:true},{name:'Other'},{pool_id:'8'},
    {generation:'01234567-0123-4567-89ab-0123456789ab'},{type:'returnPoolCash'},other]){
    const grant=(await h.run(review(original))).closureGeneration;
    assert.equal((await h.post(confirm({...original,...change},grant))).status,400);
  }
  const first=(await h.run(review(original))).closureGeneration;
  const second=(await h.run(review(original))).closureGeneration;
  assert.notEqual(first,second);
  assert.equal((await h.post(confirm(original,first))).status,400);
  assert.equal((await h.post({...confirm(original,second),confirm:false})).status,400);
  assert.equal((await h.post(confirm(original,second))).status,400);
  const latest=await h.run(review(original));
  assert.deepEqual(latest.attempt,original);
  assert.deepEqual(latest.receipt,missing);
  const request=confirm(original,latest.closureGeneration);
  h.write=()=>closed;
  const reply=JSON.parse((await h.post(request)).body);
  const marker={...original,closureGeneration:latest.closureGeneration};
  assert.equal(poolResponse(reply,marker,true,'submit').op,4);
  assert.equal((await h.post(request)).status,400);
  h.receipt=closed;
  assert.deepEqual((await h.run(original)).receipt,closed);
  assert.equal((await h.run(review(original))).closureGeneration,undefined);
  assert.deepEqual(h.calls.filter(([,method])=>!method.startsWith('pool_')),[
    [owner.principal,'fund_pool',key,7n,50_000_000n],[owner.principal,'close_unused_pool_key',key]]);
});

test('pool closure never overwrites a winning movement or accepts changed terms',async()=>{
  const h=harness(), original=await undelivered(h);
  h.write=()=>paid;
  const {closureGeneration}=await h.run(review(original));
  assert.deepEqual((await h.run(confirm(original,closureGeneration))).receipt,paid);
  h.receipt=paid;
  assert.equal((await h.run(review(original))).closureGeneration,undefined);
  assert.equal((await h.run(status)).receipt.wallet_after,200_000_000n);
  const fresh=harness();
  fresh.receipt=paid;
  await assert.rejects(fresh.run(review({...original,pool_id:'1'})));
  assert.equal((await fresh.run(review(original))).closureGeneration,undefined);
  assert.equal(fresh.calls.every(([,method])=>method==='pool_receipt'),true);
});

test('unknown pool funding blocks new risk but cannot strand an independently reviewed return',async()=>{
  const records=new Map(Array.from({length:512},(_,n)=>['Bo/'+n,{}]));
  const h=harness({records});
  h.account={...account,cash:50_000_000n,pools:[{...position,cash:50_000_000n}]};
  const original=await undelivered(h);
  const rejected=await h.review({...fund,key:'22'});
  assert.equal((await h.run(rejected)).receipt.code,9);
  const exit=await h.review({...fund,type:'returnPoolCash',key:'23'});
  h.write=()=>({...paid,key:23n,op:3,cash_after:0n,wallet_after:300_000_000n});
  assert.equal((await h.run(exit)).receipt.op,3);
  assert.deepEqual((await h.run(status)).attempt,original);
  assert.equal((await h.run(await h.review({...fund,key:'24'}))).receipt.code,9);
  h.receipt=closed;
  assert.equal((await h.run(status)).receipt.op,4);
  h.write=()=>({...paid,key:25n});
  assert.equal((await h.run(await h.review({...fund,key:'25'}))).receipt.op,2);
  assert.deepEqual(h.calls.filter(([,method])=>!method.startsWith('pool_')).map(row=>row[1]),
    ['fund_pool','return_pool_cash','fund_pool']);
  assert.equal(records.size,512);
});

test('pool closure refusal and reply loss preserve the original marker until owner evidence',async()=>{
  const h=harness(), original=await undelivered(h);
  for(const code of [7,8,10]){
    const {closureGeneration}=await h.run(review(original));
    h.write=()=>({...missing,code});
    const request=confirm(original,closureGeneration);
    const response=JSON.parse((await h.post(request)).body);
    assert.throws(()=>poolResponse(response,{...original,closureGeneration},true,'submit'));
    assert.equal((await h.post(request)).status,400);
    assert.deepEqual((await h.run(status)).receipt,missing);
  }
  const {closureGeneration}=await h.run(review(original));
  const request=confirm(original,closureGeneration);
  h.write=()=>{h.receipt=closed;throw Error('lost closure');};
  await assert.rejects(h.run(request),/lost closure/);
  assert.equal((await h.post(request)).status,400);
  const restored=JSON.parse((await h.post(status)).body);
  assert.equal(poolResponse(restored,{...original,closureGeneration},true,'check').op,4);
  assert.equal(h.calls.filter(([,method])=>method==='fund_pool').length,1);
});

test('a pool closure receipt carries no movement, cash, pool name or pool ID',async()=>{
  const h=harness(), original=await undelivered(h);
  for(const changed of [{amount:1n},{wallet_after:1n},{cash_after:1n},{pool_id:7n},
    {isolated:true},{name:'Other'},{revision:0n},{when_ns:0n},{key:1n},{code:7}]){
    h.receipt={...closed,...changed};
    await assert.rejects(h.run(status));
  }
  h.receipt=missing;
  const {closureGeneration}=await h.run(review(original));
  h.write=()=>missing;
  await assert.rejects(h.run(confirm(original,closureGeneration)));
  assert.deepEqual((await h.run(status)).receipt,missing);
});
