import assert from 'node:assert/strict';
import {Principal} from '@icp-sdk/core/principal';
export {args} from '../../../test/chunked.mjs';
const actor=i=>Principal.selfAuthenticating(Uint8Array.of(9,i));
const bytes=p=>p.toUint8Array();
const ids=[actor(1),actor(2),actor(3)].map(bytes);
const guest=actor(4);

export async function seed(ctx) {
  const {baseline,call,callAs,pic,sender,canisterId}=ctx;
  const invoke=(method,...args)=>call(baseline,method,...args);
  const recent=(before=0n,count=32)=>invoke('debug_log',before,count);
  assert.equal(await invoke('init_args'),null);
  assert.deepEqual(await recent(),[]);
  const version=await callAs(guest,baseline,'version');
  assert.equal(version,'0.1.0');
  const cycles=await invoke('cycle_info');
  assert.ok(cycles.balance_high>0n || cycles.balance_low>0n);
  assert.deepEqual([cycles.available_high,cycles.available_low],[0n,0n]);
  assert.equal(await invoke('configure',...ids),true);
  assert.equal(await invoke('configure',...ids),false);
  const init=(await invoke('init_args')).some;
  assert.equal(init.registry,null);
  assert.equal(init.legacy_binding,false);
  assert.deepEqual([init.icp,init.ics,init.governance].map(p=>[...p]),ids.map(p=>[...p]));
  assert.equal(await invoke('bind_registry',bytes(actor(5))),true);
  const first=(await invoke('init_args')).some;
  assert.deepEqual([...first.registry.some],[...bytes(actor(5))]);
  assert.equal(await invoke('bind_registry',bytes(actor(6))),true);
  assert.deepEqual([...(await invoke('status')).registry],[...bytes(actor(6))]);
  assert.deepEqual((await callAs(guest,baseline,'init_args')).some,first);
  const start=await recent();
  assert.deepEqual(start.map(x=>[x.seq,x.event,x.code]),[[1n,2,0],[2n,2,4],[3n,3,0],[4n,3,0]]);
  for(const caller of [guest,Principal.anonymous()]) {
    await assert.rejects(callAs(caller,baseline,'debug_log',0n,1),/controller required/);
  }
  // Controller status is sampled independently for every page.
  await pic.updateCanisterSettings({sender,canisterId,controllers:[sender,guest]});
  assert.deepEqual(await callAs(guest,baseline,'debug_log',0n,2),start.slice(-2));
  await pic.updateCanisterSettings({sender,canisterId,controllers:[sender]});
  await assert.rejects(callAs(guest,baseline,'debug_log',3n,2),/controller required/);
  const policy=(await invoke('status')).policy;
  for(let i=0;i<36;i++) {
    assert.equal(await invoke('set_policy',{...policy,slippage:200+i}),true);
  }
  const last=await recent(0n,255);
  assert.equal(last.length,32);
  assert.deepEqual(last.map(x=>x.seq),Array.from({length:32},(_,i)=>BigInt(9+i)));
  const prev=await recent(last[0].seq);
  assert.equal(prev.length,8);
  assert.deepEqual(prev.slice(0,4),start);
  assert.deepEqual(await recent(1n,32),[]);
  assert.deepEqual(await recent(0n,0),[]);
  assert.deepEqual(await recent((1n<<64n)-1n,1),last.slice(-1));
  for (const row of [...prev,...last]) {
    assert.deepEqual(Object.keys(row).sort(),['at','code','event','kind','phase','seq','stage']);
    assert.ok(row.at>0n);
  }
  console.log('Version, first binding, cycles, redacted audit, pagination and revocation verified.',version);
  return {first,last,policy};
}

export async function rollback({baseline,call,state:{first,last,policy}}) {
  assert.deepEqual((await call(baseline,'init_args')).some,first);
  assert.deepEqual(await call(baseline,'debug_log',0n,32),last);
  assert.equal(await call(baseline,'set_policy',policy),true);
  assert.equal((await call(baseline,'debug_log',0n,1))[0].seq,41n);
  return 'Rejected predecessor preserved the journal, first registry ID and subsequent policy update.';
}
