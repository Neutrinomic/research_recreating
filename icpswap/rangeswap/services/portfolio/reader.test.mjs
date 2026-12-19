import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createPortfolio} from './reader.mjs';

const id = n => Uint8Array.of(n,1);
const owner = id(7);
const bindings = (...names) => Object.fromEntries(names.map(methodName=>[methodName,
  {mode:'query',methodName,encodeRequest:x=>x,decodeResponse:x=>x}]));
function fixture(change=()=>{},count=10) {
  const calls = [];
  const all = Array.from({length:count},(_,i)=>({
    id:id(i+20), creation:BigInt(i+1), phase:i<count-2?3:i===count-2?4:5,
    hash:new Uint8Array(32).fill(1),creator:id(5),ledger0:id(3),ledger1:id(4),tier:3000,spacing:60
  }));
  const options = {registry:id(1),registryWire:bindings('pools','growth_capacity'),
    poolWire:bindings('metadata','pool_terms','positions','position'),
    async query(peer,name,args) {
      calls.push(name);
      const e = all[peer[0]-20];
      const result = () => {
        switch(name) {
          case 'growth_capacity': assert.equal(peer[0],1); return {records:5n,pool_limit:128};
          case 'pools': assert.equal(peer[0],1);
            return all.filter(r=>r.phase===args[0] && r.creation>args[1]).slice(0,args[2]);
          case 'metadata': return {ledger0:e.ledger0,ledger1:e.ledger1,records:10n};
          case 'pool_terms': return {registry:id(1),creator:e.creator,creation:e.creation,
            fee_ppm:3000,spacing:60,retired:e.phase===5};
          case 'positions': return args[0][0]===7 && e.creation>4n ? [2n] : [];
          case 'position': return {id:2n,owner,lower:-60,upper:60,liquidity:[1n,0n]};
          default: assert.fail(name);
        }
      };
      return structuredClone(await (change({peer,name,calls,args,e,result,all}) ?? result()));
    }};
  return {options,calls,wallet:createPortfolio(options)};
}

test('continues past an empty page, joins all three phases and makes two revision reads',async()=>{
  const {wallet,options,calls}=fixture();
  const who = id(7), progress=[];
  const request = wallet.scan(who,{onProgress:x=>progress.push(x)});
  options.registry.fill(0);
  who.fill(0);
  const r = await request;
  assert.deepEqual(r.owner,owner);
  assert.deepEqual(r.registry,id(1));
  assert.deepEqual([r.records,r.examined,r.rows.length],[5n,10,6]);
  assert.deepEqual(r.rows.map(x=>x.entry.creation),[5n,6n,7n,8n,9n,10n]);
  assert.deepEqual(r.rows.map(x=>x.recovery),[false,false,false,false,true,true]);
  assert.deepEqual(progress.map(p=>[p.phase,p.examined]),[['active',4],['active',8],['retiring',9],['retired',10]]);
  assert.ok(progress.every(p=>!('rows' in p)));
  assert.equal(calls.filter(n=>n==='growth_capacity').length,2);
  assert.equal(calls.at(-1),'growth_capacity');
});
test('a complete empty result differs from a missing peer or a failed final read',async()=>{
  const none=await fixture().wallet.scan(id(9));
  assert.deepEqual([none.examined,none.rows],[10,[]]);
  for (const fail of ['metadata','positions','pool_terms','pools','position','growth_capacity']) {
    const {wallet}=fixture(({name,calls})=>{
      if (fail===name && (name!=='growth_capacity'||calls.length>1)) throw Error('offline');
    });
    await assert.rejects(wallet.scan(owner),{code:'incomplete'});
  }
});
test('never publishes mixed membership, an unsupported peer or duplicate identities',async()=>{
  for (const records of [4n,6n]) {
    const {wallet}=fixture(({name,calls})=>{
      if(name==='growth_capacity' && calls.length>1) return {records,pool_limit:128};
    });
    await assert.rejects(wallet.scan(owner),{code:'changed'});
  }
  for(const [pool_limit,records] of [[32,5n],[128,0n],[128,1n<<64n],[128,3]]) {
    const {wallet}=fixture(({name})=>name==='growth_capacity'?{pool_limit,records}:undefined);
    await assert.rejects(wallet.scan(owner),{code:'registry'});
  }
  const {wallet}=fixture(({name,all})=>{
    if(name==='growth_capacity') all.at(-1).creation=5n;
  });
  await assert.rejects(wallet.scan(owner),{code:'changed'});
  await assert.rejects(fixture(undefined,129).wallet.scan(owner),{code:'changed'});
});
test('cancellation and wallet changes invalidate earlier work even during a hanging read',async()=>{
  let hold=true;
  const {wallet,calls}=fixture(({name})=>name==='growth_capacity'&&hold?new Promise(()=>{}):undefined);
  const first=wallet.scan(owner);
  wallet.cancel();
  await assert.rejects(first,{code:'cancelled'});
  const second=wallet.scan(owner);
  hold=false;
  const next=wallet.scan(id(8));
  await assert.rejects(second,{code:'cancelled'});
  assert.deepEqual((await next).rows,[]);
  const before=calls.length;
  await assert.rejects(wallet.scan(owner,{onProgress:()=>wallet.cancel()}),{code:'cancelled'});
  assert.equal(calls.slice(before).filter(n=>n==='pools').length,2);
});
test('refuses updates or anonymous identity before the first read',async()=>{
  const {wallet,calls,options}=fixture();
  await assert.rejects(wallet.scan(Uint8Array.of(4)),/non-anonymous/);
  options.registryWire.growth_capacity.mode='update';
  assert.throws(()=>createPortfolio(options),/query/);
  assert.deepEqual(calls,[]);
});
