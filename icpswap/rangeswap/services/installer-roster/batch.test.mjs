import assert from 'node:assert/strict';
import test from 'node:test';
import {createHash} from 'node:crypto';
import {serialize,deserialize} from 'node:v8';
import {Principal} from '@icp-sdk/core/principal';
import {installerBatch} from './batch.mjs';

const READ='read_installer_roster', HISTORY='read_installer_rotation', SET='set_installer_admins';
const named=s=>Principal.selfAuthenticating(Buffer.from(s)).toText();
const bytes=p=>Principal.fromText(p).toUint8Array();
const hash=s=>createHash('sha256').update(s).digest('hex');
const approver=named('approver'),signer=named('controller'),registry=named('registry');
const a=named('a'),b=named('b'),c=named('c'),d=named('d');
const id=n=>named('service'+n);
const network=hash('network'),wasm=hash('build');
const max=(1n<<64n)-1n;

function fixture(length=2) {
  const time={now:1},routes=[],targets=[],next=[];
  for(let i=0;i<length;i++) {
    const service=id(i);
    const state={service:bytes(service),registry:bytes(registry),approver:bytes(approver),
      revision:0,first:bytes(a),second:bytes(b),high:max,version:15n,limit:65536,paused:false,
      blocked:false,staged:{some:{uploader:bytes(a),session:max,hash:new Uint8Array(32).fill(i+1),
        size:4194304,received:4194304,sealed:true}}};
    const wire=Object.fromEntries([READ,HISTORY,SET].map(methodName=>[methodName,
      {methodName,mode:'update',encodeRequest:serialize,decodeResponse:deserialize}]));
    const row={service,state,reads:0,receipts:new Map(),writes:0,sets:[]};
    routes.push(row);
    async function update(method,payload) {
      const [input]=deserialize(payload);
      if(method===READ) {
        row.reads++;
        if(row.onRead) await row.onRead(row.reads);
        return serialize({some:state});
      }
      if(method===HISTORY) return serialize(row.receipts.get(input)??null);
      assert.equal(method,SET);
      row.sets.push(payload);
      if(row.before) await row.before();
      if(row.reply!==undefined) return serialize(row.reply);
      if(state.revision!==input.revision || state.high!==input.high ||
          state.staged?.some?.received!==input.staged?.some?.received) return serialize(2);
      assert.deepEqual(input.service,state.service);
      state.revision++;
      state.first=input.next_first;
      state.second=input.next_second;
      state.blocked=!!state.staged && ![state.first,state.second].some(p=>
        Buffer.from(p).equals(state.staged.some.uploader));
      row.writes++;
      row.receipts.set(state.revision,{some:{revision:state.revision,by:bytes(signer),change:input}});
      if(row.after) await row.after();
      return serialize(0);
    }
    const actor={network,wasm,registry,approver,role:2,canisterId:service,principal:signer,wire,update};
    targets.push({service,wasm,approver,role:2,actor});
    next.push({service,uploaders:[c,b]});
  }
  const opts={network,registry,signer,targets,clock:()=>time.now};
  const build=()=>installerBatch(opts);
  const review=async()=>Object.values(await build().review(next,999));
  return {targets,routes,next,time,opts,build,review,writes:()=>routes.map(r=>r.writes)};
}

test('complete 16-service page, exact u64 and manifest, last available slot and receipt resume',async()=>{
  const f=fixture(16);
  f.routes[15].state.revision=65535;
  const [snapshot,digest]=await f.review();
  const plan=JSON.parse(snapshot);
  assert.equal(plan.tasks.length,16);
  assert.equal(plan.tasks[15].prior.staged.session,String(max));
  assert.equal(plan.tasks[0].staging,'approver must clear');
  assert.equal((await f.build().inspect(snapshot,digest)).outcome,'ready');
  assert.deepEqual(f.writes(),Array(16).fill(0));
  const result=await f.build().apply(snapshot,digest);
  assert.equal(result.outcome,'complete');
  assert.equal(result.rows[15].receipt.revision,65536);
  assert.ok(result.rows.every(r=>r.blocked && r.receipt.by===signer && r.receipt.changeSha256.length===64));
  assert.equal((await f.build().apply(snapshot,digest)).confirmed,16);
  assert.deepEqual(f.routes.map(r=>r.sets.length),Array(16).fill(1));
});

test('reject invalid actor scopes, duplicate or unbounded targets, factory and query readers',()=>{
  for(const n of [0,17]) assert.throws(fixture(n).build,/batch size/);
  for(const edit of [
    f=>{f.targets[1]=f.targets[0];},f=>{f.targets[0].role=1;},f=>{f.targets[0].actor.role=1;},
    f=>{f.opts.signer='2vxsx-fae';},f=>{f.opts.registry='aaaaa-aa';},
    f=>{f.targets[1].actor.wire[HISTORY].mode='query';},f=>{f.targets[0].actor.network=hash('another');},
  ]) {const f=fixture();edit(f);assert.throws(f.build);}
});

test('reject no-op, reordering, wrong signer, repeated uploader, noncanonical roles and abandoned owner',async()=>{
  for(const pair of [[a,b],[b,a],[c,c],[signer,c],[registry,c],[approver,c],[id(1),c],
      ['aaaaa-aa',c],['2vxsx-fae',c],[a.toUpperCase(),c]]) {
    const f=fixture();
    f.next[0].uploaders=pair;
    await assert.rejects(f.review);
    assert.deepEqual(f.writes(),[0,0]);
  }
  const f=fixture(),{state}=f.routes[0];
  state.first=bytes(d);state.blocked=true;
  f.next[0].uploaders=[a,b];
  await assert.rejects(f.review,/clear abandoned/);
  f.next[0].uploaders=[c,b];
  assert.equal(JSON.parse((await f.review())[0]).tasks[0].staging,'approver must clear');
});

test('untrusted roster metadata cannot authorize a plan',async()=>{
  for(const edit of [
    r=>{r.high=0n;},r=>{r.version=16n;},r=>{r.first=r.second;},r=>{r.blocked=true;},
    r=>{r.staged.some.received--;},r=>{r.staged.some.hash.fill(0);},r=>{r.paused=true;},
    r=>{r.revision=65536;},r=>{r.service=bytes(id(1));},r=>{r.approver=bytes(c);},
  ]) {const f=fixture();edit(f.routes[0].state);await assert.rejects(f.review);}
});

test('approval binds the full order, exact plan bytes and actor',async()=>{
  const f=fixture(),[s,h]=await f.review();
  const plan=JSON.parse(s);
  for(const bad of [s+' ',s.replace(c,d),s.replace('staged','hidden'),s.replace('6553','7653')+'\n']) {
    await assert.rejects(f.build().apply(bad,h),/approval/);
  }
  const extra=JSON.stringify({...plan,other:true});
  await assert.rejects(f.build().apply(extra,hash(extra)),/review binding/);
  f.targets.reverse();
  await assert.rejects(f.build().apply(s,h),/review binding/);
  assert.deepEqual(f.writes(),[0,0]);
});

test('known conflict on the last target prevents all writes, stale stage at execution stops a suffix',async()=>{
  const f=fixture(),args=await f.review();
  f.routes[1].state.staged.some.sealed=false;
  assert.equal((await f.build().apply(...args)).rows[1].status,'stale');
  assert.deepEqual(f.writes(),[0,0]);
  f.routes[1].state.staged.some.sealed=true;
  f.routes[0].after=()=>{f.routes[1].state.staged=null;};
  const r=await f.build().apply(...args);
  assert.deepEqual(r.rows.map(x=>x.status),['confirmed','stale']);
  assert.deepEqual(f.writes(),[1,0]);
});

test('stale at commit, refusals, malformed status and blind success code never advance',async()=>{
  for(const [code,status] of [[1,'invalid'],[2,'stale'],[3,'policy'],[6,'full'],[7,'paused'],
      [4,'unconfirmed'],[8,'unconfirmed'],[0,'unconfirmed'],['0','unconfirmed']]) {
    const f=fixture(),args=await f.review();
    f.routes[0].reply=code;
    const r=await f.build().apply(...args);
    assert.equal(r.rows[0].status,status);
    assert.equal(r.outcome,'stopped');
    assert.deepEqual(f.writes(),[0,0]);
  }
  const f=fixture(),args=await f.review();
  f.routes[0].before=()=>{f.routes[0].state.staged=null;};
  assert.equal((await f.build().apply(...args)).rows[0].status,'stale');
  assert.deepEqual(f.writes(),[0,0]);
});

test('restart after first commit and lost response proves a receipt before resuming',async()=>{
  const f=fixture(),args=await f.review();
  f.routes[0].after=()=>{throw Error('dropped');};
  const r=await f.build().apply(...args);
  assert.equal(r.rows[0].status,'unconfirmed');
  assert.deepEqual(f.writes(),[1,0]);
  const seen=await f.build().inspect(...args);
  assert.deepEqual(seen.rows.map(x=>x.status),['confirmed','ready']);
  assert.deepEqual(f.writes(),[1,0]);
  const done=await f.build().apply(...args);
  assert.equal(done.outcome,'complete');
  assert.equal(f.routes[0].sets.length,1);
  assert.deepEqual(f.writes(),[1,1]);
});

test('swapped, changed, missing and foreign-signer receipts fail closed',async()=>{
  for(const edit of [
    r=>{r.change.service=bytes(id(1));},r=>{r.by=bytes(a);},
    r=>{r.change.staged.some.hash[3]++;},r=>{r.revision++;},r=>{r.change.first=bytes(c);},
    (_,f)=>{f.routes[0].receipts.clear();},
  ]) {
    const f=fixture(),args=await f.review();
    f.routes[0].after=()=>edit(f.routes[0].receipts.get(1).some,f);
    assert.equal((await f.build().apply(...args)).outcome,'stopped');
    assert.equal((await f.build().apply(...args)).outcome,'stopped');
    assert.deepEqual(f.writes(),[1,0]);
  }
});

test('a later revision cannot substitute for or erase an earlier confirmed change',async()=>{
  const f=fixture(),args=await f.review();
  f.routes[0].after=()=>{
    f.routes[0].state.revision++;
    f.routes[0].state.first=bytes(d);
  };
  const r=await f.build().apply(...args);
  assert.equal(r.rows[0].status,'superseded');
  assert.equal(r.rows[0].receipt.revision,1);
  assert.equal((await f.build().apply(...args)).outcome,'stopped');
  assert.deepEqual(f.writes(),[1,0]);
});

test('access or signer switch during a batch stops later updates',async()=>{
  for(const edit of [
    a=>{a.wasm=hash('replacement');},a=>{a.principal=d;},a=>{a.registry=d;},a=>{a.role=1;},
    a=>{a.update=async()=>{};},a=>{a.wire[SET].encodeRequest=()=>{};},
    a=>{a.canisterId=id(0);},a=>{a.network=hash('other network');},
  ]) {
    const f=fixture(),args=await f.review();
    f.routes[0].after=()=>edit(f.targets[1].actor);
    const r=await f.build().apply(...args);
    assert.equal(r.outcome,'stopped');
    assert.equal(r.rows[0].reason,'binding');
    assert.deepEqual(f.writes(),[1,0]);
  }
  const f=fixture(),args=await f.review();
  f.routes[1].onRead=n=>{if(n===3) throw Error('revoked');};
  assert.equal((await f.build().apply(...args)).rows[1].status,'unavailable');
  assert.deepEqual(f.writes(),[1,0]);
});

test('expired approval may collect an earlier receipt but cannot start another write',async()=>{
  const f=fixture(),args=await f.review();
  f.routes[0].after=()=>{f.time.now=999;};
  const r=await f.build().apply(...args);
  assert.deepEqual(r.rows.map(x=>x.status),['confirmed','expired']);
  assert.deepEqual(f.writes(),[1,0]);
  assert.equal((await f.build().inspect(...args)).rows[0].receipt.by,signer);
  f.time.now=0;
  await assert.rejects(f.build().apply(...args),/clock/);
});

test('timeout after commit releases the client, disallows overlap and permits exact recovery',async()=>{
  const f=fixture(),args=await f.review();
  f.opts.timeoutMs=50;
  f.routes[0].after=()=>new Promise(()=>{});
  const b=f.build(),p=b.apply(...args);
  await assert.rejects(b.apply(...args),/already/);
  const result=await p;
  assert.equal(result.rows[0].reason,'timeout');
  assert.equal((await b.apply(...args)).outcome,'complete');
  assert.deepEqual(f.writes(),[1,1]);
});

test('delayed original request arrives after a successful retry and cannot apply twice',async()=>{
  const f=fixture(),args=await f.review();
  f.opts.timeoutMs=50;
  let send;
  f.routes[0].before=()=>new Promise(resolve=>{send=resolve;});
  const first=await f.build().apply(...args);
  assert.equal(first.rows[0].status,'unconfirmed');
  delete f.routes[0].before;
  assert.equal((await f.build().apply(...args)).outcome,'complete');
  send();
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(f.routes[0].sets.length,2);
  assert.deepEqual(...f.routes[0].sets);
  assert.deepEqual(f.writes(),[1,1]);
});

test('confirmation view displays exact stage, warning, service order and digest',async()=>{
  const f=fixture();
  f.routes[1].state.staged=null;
  const [snapshot,digest]=await f.review();
  const description=f.build().describe(snapshot);
  const expected=[signer,registry,wasm,approver,id(0),id(1),a,b,c,String(max),
    '01'.repeat(32),'4194304 of 4194304','freezes','No staged upload.',digest];
  assert.ok(description.split('\n').length>=20);
  for(const item of expected) assert.ok(description.includes(item),item);
  assert.ok(description.indexOf(id(0))<description.indexOf(id(1)));
  assert.throws(()=>f.build().describe(snapshot+' '),/review binding/);
});

test('expiry while validating the last binding prevents the handoff',async()=>{
  const f=fixture(),args=await f.review();
  let encoded=false;
  f.targets[0].actor.wire[SET].encodeRequest=values=>{
    encoded=true;
    return serialize(values);
  };
  Object.defineProperty(f.targets[1].actor,'wasm',{get(){
    if(encoded) f.time.now=999;
    return wasm;
  }});
  const result=await f.build().apply(...args);
  assert.equal(result.rows[0].status,'expired');
  assert.deepEqual(f.writes(),[0,0]);
});
