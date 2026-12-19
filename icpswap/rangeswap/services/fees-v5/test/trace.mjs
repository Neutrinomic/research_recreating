// Count only successful replies on the installed receiver's generated client.
// A decoded domain refusal counts as a call. A rejected message does not.
import assert from 'node:assert/strict';
import {Principal} from '@icp-sdk/core/principal';
import {seed as operations} from './operations.mjs';
export {args} from '../../../test/chunked.mjs';

export async function seed(ctx) {
  const {baseline,call,callAs}=ctx;
  const seen=new Set();
  const guest=Principal.selfAuthenticating(Uint8Array.of(99));
  const invoke=async (name,...args)=>{
    const value=await call(baseline,name,...args);
    seen.add(name);
    return value;
  };
  let paused=false;
  async function observed(artifact,method,...args) {
    assert.equal(artifact,baseline);
    if (method==='confirm_transfer' && !paused) {
      // The first confirmation includes a wrong index. Freeze dispatch with
      // the wallet payment still unresolved, then resume the usual test.
      const snapshot=await invoke('status');
      assert.equal(snapshot.active.stage,2);
      await assert.rejects(callAs(guest,baseline,'set_dispatch_paused',true),/controller required/);
      assert.equal((await invoke('set_dispatch_paused',true)).paused,true);
      assert.equal((await invoke('info')).paused,true);
      assert.equal(await invoke('advance'),false);
      assert.equal(await invoke('base_balances'),null);
      assert.equal(await invoke('confirm_transfer',...args),false);
      assert.deepEqual(await invoke('status'),snapshot);
      assert.equal((await invoke('set_dispatch_paused',false)).paused,false);
      paused=true;
    }
    return invoke(method,...args);
  }
  await operations({...ctx,call:observed});
  assert.equal(paused,true);
  assert.equal(await invoke('version'),'0.1.0');
  assert.ok((await invoke('cycle_info')).balance_low>0n);
  assert.ok((await invoke('debug_log',0n,1)).length);
  assert.equal(await invoke('route_cursor'),0);
  const routes=await invoke('route_capacity');
  assert.deepEqual([routes.used,routes.remaining],[128,0]);
  // The actual live registry path runs in the separate settlement case.
  // This last local binding is an inert label. No sync is started.
  const label=guest.toUint8Array();
  assert.equal(await invoke('bind_registry',label),true);
  assert.deepEqual([...(await invoke('init_args')).some.registry.some],[...label]);
  assert.equal((await invoke('route_capacity')).listed,0);
  console.log('J19_METHODS',JSON.stringify([...seen].sort()));
}
