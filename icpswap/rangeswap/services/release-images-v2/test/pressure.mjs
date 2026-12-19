// Sequential replacement pressure on an isolated local PocketIC installer.
import {Assert} from 'node:assert';
import {Principal} from '@icp-sdk/core/principal';
import {IDL} from '@icp-sdk/core/candid';

const assert=new Assert({strict:true,skipPrototype:true});
const id=i=>Principal.selfAuthenticating(Uint8Array.of(i));
const bytes=p=>p.toUint8Array();
const [registry,alice,bob,carol,approver]=[id(1),id(2),id(3),id(4),id(5)].map(bytes);
const budget=65536;
const count=Number(process.env.ROSTER_REVISIONS??budget);
assert.ok([1024,8192,budget].includes(count));
export const args=()=>[null];

async function info({pic,sender,canisterId}) {
  const request=IDL.encode([IDL.Record({canister_id:IDL.Principal})],[{canister_id:canisterId}]);
  const reply=await pic.updateCall({sender,canisterId:Principal.managementCanister(),
    method:'canister_status',targetSubnetId:await pic.getCanisterSubnetId(canisterId),arg:request});
  const metrics=IDL.Record({wasm_memory_size:IDL.Nat,stable_memory_size:IDL.Nat});
  const [s]=IDL.decode([IDL.Record({cycles:IDL.Nat,memory_metrics:metrics,
    module_hash:IDL.Opt(IDL.Vec(IDL.Nat8))})],reply);
  return {heap:Number(s.memory_metrics.wasm_memory_size),cycles:Number(s.cycles),
    module:Buffer.from(s.module_hash[0]).toString('hex')};
}

export async function seed(ctx) {
  const admin=(...args)=>ctx.callAs(ctx.sender,ctx.baseline,...args);
  assert.equal(await admin('configure',registry,2,alice,bob,approver),0);
  const old=await info(ctx);
  assert.equal(old.module,ctx.baseline.wasmSha256);
  const change=i=>({
    service:bytes(ctx.canisterId),registry,approver,revision:i,
    first:i%2?carol:alice,second:bob,high:0n,version:0n,staged:null,
    next_first:i%2?alice:carol,next_second:bob,
  });
  const start=performance.now();
  let block=start,elapsed=[],prev=old;
  const samples=[];
  for(let i=0;i<count;i++){
    const q=change(i);
    const before=performance.now();
    assert.equal(await admin('set_installer_admins',q),0);
    elapsed.push(performance.now()-before);
    if([1023,8191,32767,65535].includes(i)) {
      const now=performance.now();
      const next=await info(ctx);
      assert.equal(next.module,old.module);
      elapsed.sort((a,b)=>a-b);
      const n=elapsed.length;
      const row={n,revision:i+1,p50:elapsed[Math.ceil(n*0.50)-1],p95:elapsed[Math.ceil(n*0.95)-1],
        perSecond:1000*n/(now-block),heap:next.heap,cyclesPerChange:(prev.cycles-next.cycles)/n};
      samples.push(row);
      console.log('ROSTER',JSON.stringify(row));
      prev=next;block=performance.now();elapsed=[];
    }
  }
  for(const n of [1,2,count/2,count]) {
    const record=await admin('read_installer_rotation',n);
    assert.deepEqual(record.some,{revision:n,by:bytes(ctx.sender),change:change(n-1)});
    assert.equal(await admin('set_installer_admins',change(n-1)),8);
  }
  if(count===budget) {
    assert.equal(await admin('set_installer_admins',change(count)),6);
    assert.equal((await admin('set_dispatch_paused',true)).paused,true);
    assert.equal(await admin('set_installer_admins',change(0)),7);
  }
  const end=(await admin('read_installer_roster')).some;
  assert.equal(end.revision,count);
  assert.equal(end.paused,count===budget);
  assert.equal(end.limit,budget);
  assert.equal(end.blocked,false);
  assert.deepEqual([end.first,end.second],[alice,bob]);
  console.log('ROSTER_SUMMARY',JSON.stringify({count,module:old.module,samples}));
}
