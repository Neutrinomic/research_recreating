import test from 'node:test';
import assert from 'node:assert/strict';
import {IDL} from '@icp-sdk/core/candid';
import {Principal} from '@icp-sdk/core/principal';
import {CANDIDATE9,emergencyPause} from './pause.mjs';

const [pool,registry,controller,other]=[1,2,3,4].map(n=>Principal.fromUint8Array(Uint8Array.of(n,1)));
const enrollment={pool:pool.toText(),registry:registry.toText(),controller:controller.toText(),
  creation:7n,wasm:CANDIDATE9};
const untrusted=new Uint8Array(32);
const hash=()=>Buffer.from(CANDIDATE9,'hex');
const bytes=p=>p.toUint8Array();
const status=IDL.Record({version:IDL.Nat64,module_hash:IDL.Opt(IDL.Vec(IDL.Nat8)),
  settings:IDL.Record({controllers:IDL.Vec(IDL.Principal)})});
const methods=(...names)=>Object.fromEntries(names.map(name=>[name,{
  methodName:name,mode:name==='set_mode'?'update':'query',encodeRequest:x=>x,decodeResponse:x=>x,
}]));

function fixture() {
  const s={time:0,version:5n,mode:0,epoch:1n,modes:1,dispatch:false,who:controller,
    config:{governance:bytes(controller),changes:1},batches:[],
    entry:{id:bytes(pool),creation:7n,phase:3,hash:hash()},terms:{registry:bytes(registry),creation:7n,retired:false},
    controllers:[controller,registry],hash:hash(),sends:0,reads:0,accepted:true};
  const io={
    identity:()=>s.who,
    async query({canisterId,method,arg}) {
      s.beforeQuery?.(method);
      if (canisterId.toText()===registry.toText()) {
        switch(method) {
          case 'metadata':return {...s.config};
          case 'pool_by_creation':assert.deepEqual(arg,[7n]);return {some:s.entry};
          case 'batch_status':return s.batches[Number(arg[0])-1]??null;
          default:assert.fail('unexpected registry request');
        }
      }
      assert.equal(canisterId.toText(),pool.toText());
      switch(method) {
        case 'pool_terms':return {...s.terms,epoch:s.epoch};
        case 'operator_limits':return {version:s.version,mode:s.mode,modes:s.modes,max_modes:255,can_restore_mode:true};
        case 'operator_health':return {retired:false,mode:s.mode,epoch:s.epoch,dispatch_paused:s.dispatch,
          version:s.version,pending_operations:2};
        default:assert.fail('unexpected pool query');
      }
    },
    async update({canisterId,effectiveCanisterId,method,arg}) {
      if(method==='canister_status') {
        s.reads++;
        assert.equal(canisterId.toText(),'aaaaa-aa');
        assert.equal(effectiveCanisterId.toText(),pool.toText());
        const [request]=IDL.decode([IDL.Record({canister_id:IDL.Principal})],arg);
        assert.equal(request.canister_id.toText(),pool.toText());
        return IDL.encode([status],[{version:s.version,module_hash:[s.hash],settings:{controllers:s.controllers}}]);
      }
      assert.equal(method,'set_mode');
      assert.equal(canisterId.toText(),pool.toText());
      assert.deepEqual(arg,[2]);
      s.sends++;
      if(s.accepted) {s.mode=2;s.epoch++;s.modes++;s.version++;}
      s.afterSend?.();
      if(s.lost) throw new Error('dropped');
      return s.accepted;
    },
  };
  const make=(opts={})=>emergencyPause({enrollment,poolWire:methods('set_mode','operator_limits',
    'operator_health','pool_terms'),registryWire:methods('metadata','pool_by_creation','batch_status'),
    io,now:()=>s.time,...opts});
  return {s,make,op:make()};
}

test('invalid enrollment and invalid approval window fail closed',()=>{
  const {make}=fixture();
  for(const delta of [{controller:'2vxsx-fae'},{pool:'aaaaa-aa'},{registry:pool.toText()},
    {pool:pool.toText().toUpperCase()},{creation:0n},{creation:1n<<64n},{wasm:'0'.repeat(64)}]) {
    assert.throws(()=>make({enrollment:{...enrollment,...delta}}));
  }
  for(const approvalMs of [0,-1,Infinity,NaN]) assert.throws(()=>make({approvalMs}));
});

test('missing, declined or non-boolean approval consumes review without a send',async()=>{
  for(const approve of [undefined,()=>false,()=>1,()=>null]) {
    const {op,s}=fixture(), review=await op.prepare();
    assert.ok(Object.isFrozen(review));
    await assert.rejects(op.execute({...review},()=>true),/invalid/);
    await assert.rejects(op.execute(review,approve),/not approved/);
    await assert.rejects(op.execute(review,()=>true),/consumed/);
    assert.equal(s.sends,0);
  }
});

test('expired or reversed monotonic clock, including after final reads',async()=>{
  for(const value of [30_000,-1,Infinity,NaN]) {
    const {op,s}=fixture(),review=await op.prepare();
    s.beforeQuery=method=>{if(method==='operator_health') s.time=value;};
    await assert.rejects(op.execute(review,()=>true),/expired/);
    assert.equal(s.sends,0);
  }
});

test('already paused, dispatch paused or insufficient budget',async()=>{
  for(const change of [{mode:2},{dispatch:true},{modes:254},{modes:255}]) {
    const {op,s}=fixture();
    Object.assign(s,change);
    await assert.rejects(op.prepare(),/paused|unavailable/);
    assert.equal(s.sends,0);
  }
});

const drift={
  'wrong caller':s=>{s.who=other;},
  'extra controller':s=>{s.controllers.push(other);},
  'incorrect registry controller':s=>{s.controllers=[controller,other];},
  'incorrect governor':s=>{s.config.governance=bytes(other);},
  'incorrect registry id':s=>{s.terms.registry=bytes(other);},
  'incorrect pool':s=>{s.entry.id=bytes(other);},
  'inactive registration':s=>{s.entry.phase=4;},
  'incorrect creation':s=>{s.entry.creation=8n;},
  'incorrect pool generation':s=>{s.terms.creation=8n;},
  'retirement':s=>{s.terms.retired=true;},
  'registered digest':s=>{s.entry.hash=untrusted;},
  'installed digest':s=>{s.hash=untrusted;},
  'policy revision':s=>{s.config.changes++;},
  'mid-read registry revision':s=>{s.beforeQuery=name=>{if(name==='operator_limits')s.config.changes++;};},
  'caller after status':s=>{s.beforeQuery=name=>{if(name==='operator_health')s.who=other;};},
  'stale version':s=>{s.version--;},
  'epoch':s=>{s.epoch++;},
  'mode':s=>{s.mode=1;},
  'mode count':s=>{s.modes++;},
  'dispatch':s=>{s.dispatch=true;},
  'waiting batch':s=>{s.batches=[{some:{id:1n,targets:[7n],states:[1]}}];},
  'unresolved final batch':s=>{
    s.batches=Array.from({length:16},(_,i)=>({some:{id:BigInt(i+1),targets:[7n],states:[i===15?2:3]}}));
  },
  'duplicate batch targets':s=>{s.batches=[{some:{id:1n,targets:[7n,7n],states:[3,2]}}];},
  'read error':s=>{s.beforeQuery=()=>{throw new Error('read unavailable');};},
};
for(const [name,mutate] of Object.entries(drift)) {
  test('preflight refuses '+name,async()=>{
    const {op,s}=fixture(),review=await op.prepare();
    await assert.rejects(op.execute(review,()=>{mutate(s);return true;}));
    assert.equal(s.sends,0);
  });
  test('cannot confirm after '+name,async()=>{
    const {op,s}=fixture(),review=await op.prepare();
    s.lost=true;
    s.afterSend=()=>mutate(s);
    const result=await op.execute(review,()=>true);
    assert.deepEqual([result.state,result.reply,s.sends],['unconfirmed','unknown',1]);
  });
}

test('concurrent approvals and ordinary trades permit exactly one call',async()=>{
  const {op,s}=fixture();
  s.mode=1;
  s.batches=[{some:{id:1n,targets:[8n,7n],states:[2,5]}}];
  const review=await op.prepare();
  const first=op.execute(review,async proposal=>{
    assert.equal(proposal,review);
    assert.equal(proposal.value,2);
    s.version+=100n;
    await assert.rejects(op.execute(review,()=>true),/consumed/);
    return true;
  });
  const result=await first;
  assert.deepEqual([result.state,result.reply,s.sends,s.reads],['paused-observed','accepted',1,3]);
  await assert.rejects(op.prepare(),/consumed/);
});

test('denial or ambiguity never causes a retry, observation cannot attribute a write',async()=>{
  for(const accepted of [true,false]) for(const lost of [true,false]) {
    const {op,s}=fixture(),review=await op.prepare();
    Object.assign(s,{accepted,lost});
    const result=await op.execute(review,()=>true);
    assert.equal(result.reply,lost?'unknown':accepted?'accepted':'refused');
    assert.equal(result.state,accepted?'paused-observed':'unconfirmed');
    await assert.rejects(op.execute(review,()=>true),/consumed/);
    assert.deepEqual([s.sends,s.reads],[1,3]);
  }
});
