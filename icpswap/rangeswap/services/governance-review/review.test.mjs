import assert from 'node:assert/strict';
import test from 'node:test';
import {Principal} from '@icp-sdk/core/principal';
import {review,REGISTRY,POOL,MAX_TARGETS,MAX_AGE_MS} from './review.mts';

const name=n=>Principal.fromUint8Array(Uint8Array.of(n,1)).toText();
const bytes=id=>Principal.fromText(id).toUint8Array();
const [gov,registry,owner,other,creator,first,second]=[1,2,3,4,5,6,7].map(name);
const network='5'.repeat(64), assets=[first,second].sort().map(bytes);
const hash=[...Buffer.from(POOL,'hex')];
const pins={network,registry,registryVersion:77n,revision:9,issuedMs:1000,expiresMs:1000+MAX_AGE_MS};
function setup(n=2) {
  const values=Array.from({length:n},(_,i)=>({id:name(20+i),version:BigInt(i+3),creation:BigInt(i+2),phase:3}));
  const idle=Array.from({length:n},(_,i)=>({id:name(40+i),version:BigInt(i+1),weight:5+i}));
  const live=values.map(t=>({...t,id:bytes(t.id),creator:bytes(creator),hash,ledger0:assets[0],ledger1:assets[1],tier:3000,spacing:60}));
  const queue=idle.map((t,slot)=>({id:bytes(t.id),weight:t.weight,slot,hash,approved:true}));
  const state={who:gov,time:1000,live,queue,calls:0};
  const source=(id,value)=>{++state.calls;return {source:id,network,at:state.time,value};};
  const reader={
    anchor:{registry,governance:gov,registryControllers:[owner],network},
    clock:async()=>state.time,
    caller:async()=>state.who,
    async status(id) {
      if (id===registry) return source(id,{running:true,version:77n,wasm:REGISTRY,controllers:[owner]});
      const t=[...values,...idle].find(t=>t.id===id);
      return source(id,{version:t.version,wasm:POOL,running:true,controllers:[registry,gov]});
    },
    async registry(id,key,arg) {
      assert.equal(id,registry);
      const send=v=>source(id,v);
      switch(key) {
        case 'service_info':return send({ic_version:77n,registry:bytes(registry)});
        case 'metadata':return send({changes:9,governance:bytes(gov),hash,available:state.queue.length,ledger:assets[0]});
        case 'pool_by_creation':{
          const some=state.live.find(e=>e.creation===arg);
          return send(some?{some}:null);
        }
        case 'candidates':return send(state.queue);
        case 'pools':return send(state.live.filter(t=>t.phase===arg));
        case 'token_fee':return send(null);
        default:throw Error('unexpected read');
      }
    },
    async pool(id,key) {
      if(key==='metadata')return source(id,{ledger0:assets[0],ledger1:assets[1]});
      assert.equal(key,'pool_terms');
      const t=values.find(e=>e.id===id);
      return source(id,{registry:bytes(registry),creation:t?.creation??0n,epoch:t?1n:0n,
        retired:t?.phase===5,creator:bytes(creator),fee_ppm:3000,spacing:60});
    }
  };
  return {state,reader,values,idle,
    add:{...pins,method:'batchAddPoolControllersValidate',targets:values,controllers:[gov,registry]},
    revoke:{...pins,method:'batchRemovePoolControllersValidate',targets:values,controllers:[other]},
    staff:{...pins,method:'batchSetInstallerAdminsValidate',targets:idle,admins:[other]},
    grant:{...pins,method:'batchAddInstallerControllersValidate',targets:idle,controllers:[other]},
    enroll:{...pins,method:'addPoolInstallersValidate',targets:idle},
    drop:{...pins,method:'removePoolInstallerValidate',targets:[idle[0]]}};
}
async function deny(plan,read,reason,index) {
  const r=await review(plan,read);
  assert.equal(r.state,'denied');
  assert.equal(r.reason,reason);
  assert.equal(r.executable,false);
  assert.deepEqual(r.rows,[]);
  assert.equal(r.proposal,undefined);
  if(index!==undefined) assert.equal(r.atIndex,index);
}
async function done(plan,read,reason) {
  const r=await review(plan,read);
  assert.equal(r.reason,reason);
  assert.equal(r.state,reason==='matches'?'already-satisfied':'blocked');
  assert.deepEqual(r.proposal,plan);
  assert.deepEqual(r.rows,plan.targets);
  assert.equal(r.executable,false);
}

test('the 8-target ceiling is inclusive and governance is distinct from a controller',async()=>{
  const {reader,state,add,revoke,grant,staff,enroll,drop}=setup(MAX_TARGETS);
  for (const plan of [add,revoke,grant,staff,enroll,drop]) {
    state.who=other;
    await deny(plan,reader,'authority');
  }
  state.who=owner;
  for (const plan of [add,revoke,grant,staff]) await deny(plan,reader,'authority');
  assert.equal(state.calls,0);
  await done(drop,reader,'candidate-only');
  state.who=gov;
  await done(add,reader,'matches');
  await done(revoke,reader,'matches');
  await done(grant,reader,'installer-roles');
  await done(staff,reader,'installer-roles');
  await done(drop,reader,'candidate-only');
  state.queue=[];
  await done(enroll,reader,'candidate-only');
  const over=setup(MAX_TARGETS+1);
  await deny(over.add,over.reader,'invalid-plan');
});

test('classify protected rights, including a mixed batch, with no executable result',async()=>{
  const {reader,add,revoke}=setup();
  for(const [p,reason] of [[gov,'keep-governance'],[registry,'keep-registry']]) {
    await done({...add,controllers:[p]},reader,'matches');
    await done({...revoke,controllers:[other,p]},reader,reason);
  }
  await done({...add,controllers:[registry,other]},reader,'extra-controller');
});

test('reject malformed principals, duplicate or unbounded targets, stale pins and unknown fields',async()=>{
  const {reader,add,staff,drop,idle,values,state}=setup();
  for(const controllers of [[],[other,other],['aaaaa-aa'],['2vxsx-fae'],['not-principal'],[other.toUpperCase()],
    Array(1),[[1]],Array.from({length:9},(_,i)=>name(50+i))]) await deny({...add,controllers},reader,'invalid-plan');
  for(const bad of [{targets:[]},{targets:[values[0],values[0]]},{targets:[values[0],{...values[1],creation:2n}]},
    {registryVersion:0n},{expiresMs:1000+MAX_AGE_MS+1},{expiresMs:NaN},{caller:gov},{method:'unrecognized'}]) {
    await deny({...add,...bad},reader,'invalid-plan');
  }
  await deny({...drop,targets:idle},reader,'invalid-plan');
  await deny({...drop,targets:[{...idle[0],subnet:'unsupported'}]},reader,'invalid-plan');
  await deny({...drop,targets:[{...idle[0],weight:2**32}]},reader,'invalid-plan');
  for(const admins of [[owner],[],[gov],['2vxsx-fae']]) await deny({...staff,admins},reader,'invalid-plan');
  assert.equal(state.calls,0);
});

test('preserve the distinction between active and retired generations',async()=>{
  const {reader,values,state,add,revoke}=setup();
  values[1].phase=state.live[1].phase=5;
  await done(add,reader,'matches');
  await deny(revoke,reader,'not-active');
  state.live[1].phase=4;
  await deny(add,reader,'target-changed',1);
  state.live[1].id=bytes(name(111));
  await deny(add,reader,'unknown-creation',1);
  state.live.pop();
  await deny(add,reader,'unknown-creation',1);
});

test('wrong code, mismatched activation or extra controller invalidates all targets',async()=>{
  const {reader,state,values,add}=setup();
  const original=reader.status;
  const change=patch=>({...reader,status:async id=>{
    const o=await original(id);
    return id===values[1].id?{...o,value:{...o.value,...patch}}:o;
  }});
  await deny(add,change({wasm:REGISTRY}),'module',1);
  await deny(add,change({version:55n}),'target-changed',1);
  await deny(add,change({running:false}),'target-changed',1);
  for(const controllers of [[registry,registry],[registry,gov,owner],[gov],[registry]]) {
    await deny(add,change({controllers}),'controllers',1);
  }
  state.live[1].ledger0=bytes(name(77));
  await deny(add,reader,'target-changed',1);
  state.live[1].hash=[];
  await deny(add,reader,'module',1);
});

test('require the complete eligible candidate queue, exact weights and unique slots',async()=>{
  const {reader,state,grant,drop,idle,enroll}=setup();
  await deny({...grant,targets:[idle[0]]},reader,'inventory');
  await deny(enroll,reader,'already-listed',0);
  state.queue[1].weight++;
  await deny(grant,reader,'inventory',1);
  state.queue[1].slot=0;
  await deny(grant,reader,'inventory');
  state.queue.pop();
  state.queue[0].approved=false;
  await deny(drop,reader,'inventory');
  state.queue=[];
  await deny(drop,reader,'not-idle');
  const substituted={...reader,registry:async(...args)=>{
    const o=await reader.registry(...args);
    if(args[1]==='token_fee')o.value={some:0n};
    return o;
  }};
  await deny(enroll,substituted,'already-listed',0);
  await deny(enroll,{...reader,registry:async()=>{throw Error('absent');}},'missing-evidence');
});

test('reject crossed networks and canisters, authority change, stale data and clock rollback',async()=>{
  const {reader,add,values,state}=setup();
  await deny({...add,network:'c'.repeat(64)},reader,'wrong-source');
  for(const patch of [{network:'d'.repeat(64)},{source:values[0].id},{at:999},{at:1001}]) {
    await deny(add,{...reader,status:async id=>({...await reader.status(id),...patch})},'at' in patch?'expired':'wrong-source');
  }
  state.time=add.expiresMs;
  await deny(add,reader,'expired');
  state.time=1100;
  await deny(add,{...reader,clock:async()=>state.time--},'expired');
  state.time=1200;
  await deny(add,{...reader,status:async id=>{
    if(id===values[1].id) state.who=other;
    return reader.status(id);
  }},'authority');
});

test('copy proposal before awaiting, check prior target and registry again before reporting',async()=>{
  const {reader,add,state,values}=setup();
  const plan=structuredClone(add);
  const started=review(plan,reader);
  plan.targets.length=0;
  plan.controllers=[other];
  const result=await started;
  assert.equal(result.reason,'matches');
  assert.deepEqual(result.proposal,add);
  await deny(add,{...reader,status:async id=>{
    if(id===values[1].id)state.live[0].creator=bytes(other);
    return reader.status(id);
  }},'target-changed',0);
  state.live[0].creator=bytes(creator);
  let count=0;
  await deny(add,{...reader,registry:async(...args)=>{
    const o=await reader.registry(...args);
    if(args[1]==='service_info' && ++count===2) o.value.ic_version++;
    return o;
  }},'registry-changed');
});
