// Fresh factory instances retain their original roster behavior.
import assert from 'node:assert/strict';
import {Principal} from '@icp-sdk/core/principal';
import {actor,alice,approver,bob,bytes,hashOf,initialize,stage} from './fixtures.mjs';
export {args} from './fixtures.mjs';

export async function seed(ctx) {
  const admin=actor(ctx,ctx.sender);
  const registry=Principal.selfAuthenticating(Uint8Array.of(10));
  const other=Principal.selfAuthenticating(Uint8Array.of(11));
  const q={service:bytes(ctx.canisterId),registry:bytes(registry),approver:bytes(approver),
    revision:0,first:bytes(alice),second:bytes(bob),high:0n,version:0n,staged:null,
    next_first:bytes(other),next_second:bytes(bob)};
  const refuses=async()=>{
    for(const n of ['installer_roster','read_installer_roster']) assert.equal(await admin(n),null);
    for(const n of ['installer_rotation','read_installer_rotation']) assert.equal(await admin(n,1),null);
    assert.equal(await admin('set_installer_admins',q),3);
  };
  await refuses();
  const {a,reviewer}=await initialize(ctx,registry,1);
  await refuses();
  const bytesOfImage=Uint8Array.of(0,97,115,109,1,0,0,0);
  await stage(a,1n,bytesOfImage);
  assert.equal(await reviewer('activate_wasm',1n,hashOf(bytesOfImage),q.registry,1,1n),0);
  await refuses();
  assert.equal((await admin('release_state')).some.version,1n);
}
