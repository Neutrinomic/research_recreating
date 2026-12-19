// Isolated KEEP rehearsal with either a pinned original release pair or
// a test-only predecessor containing an inert Wasm custom section.
import assert from 'node:assert/strict';
import {Principal} from '@icp-sdk/core/principal';
import {active, loadPool} from './rehearse.mjs';
import {bytes, client, digest} from './wallet.mjs';
export {args} from './wallet.mjs';

export async function seed(ctx) {
  await exercise(ctx, false);
}

export async function exercise(ctx, drift) {
  const {pic, canisterId, baseline, sender} = ctx;
  const target = await loadPool();
  // A predecessor is paired with exactly one reviewed target. Neither
  // an arbitrary image nor the other target's predecessor is a fixture.
  const predecessors=new Map([
    ['0fc2f50b10f9c48eb95a6cff455ff9c3757e4869046077b1df93739899bdab4b',
     '28e00e83086b518b7ea3f7908a73ff07c29c48a5a9578c66efa80e955030c58c'],
    ['b4104e864987658adf6e81c0fc3d064ceb98a5aad47c6dfc1b52448d0241dd9b',
     '2d267e92b28b46c9e20e5d5e1f5068791c04c8fc7825af5d1023a7e373aa524e'],
  ]);
  const release=digest(target.wasm)==='e0a9d6906b1bbfb2eee933cb521e9a79104e649c06ed81ff571329e0b70b0b2f';
  const expected=release
    ? '0fc2f50b10f9c48eb95a6cff455ff9c3757e4869046077b1df93739899bdab4b'
    : predecessors.get(digest(target.wasm));
  assert.ok(expected,'unreviewed rotation target');
  let original;
  if (release) {
    assert.ok(process.env.RANGESWAP_POOL_BASELINE_DIR,'set the original candidate8 artifact directory');
    original=await loadPool(process.env.RANGESWAP_POOL_BASELINE_DIR);
  } else {
    const wasm=Buffer.concat([target.wasm, Buffer.from([0,10,9]), Buffer.from('pin-trial')]);
    original={...target, wasm, hash:[...Buffer.from(digest(wasm),'hex')]};
  }
  assert.equal(digest(original.wasm),expected,'unexpected predecessor');
  const old=original.hash, next=target.hash;
  const {govern, creation, gov, id, found, retire} = await active(ctx, original);
  const owner = client(pic, canisterId, baseline.wire, Principal.fromUint8Array(found.creator));
  const ctl = client(pic, canisterId, baseline.wire, sender);
  const before = client(pic, id, original.wire, gov);
  const admin = client(pic, id, target.wire, gov);
  const operator=Principal.selfAuthenticating(new TextEncoder().encode('retained/pool/operator'));
  if (release) {
    assert.equal(await before('set_access',bytes(operator),3),true);
    assert.equal(await before('set_mode',2),true);
    assert.equal((await before('metadata')).mode,2);
  }
  const pin = async () => (await govern('pool_by_creation', creation)).some;
  const revision = async () => (await govern('metadata')).changes;
  const method = 'record_pool_upgrade', request = [creation, bytes(id), old, next];
  assert.ok((await govern('pool_profile', creation)).some);
  assert.equal(await govern(method, ...request, await revision()), 4, 'target not approved');
  assert.equal(await govern('approve_hash', next), 0);
  const rev = await revision();
  assert.equal(await owner(method, ...request, rev), 3);
  assert.equal(await govern(method, ...request, rev), 4, 'target not installed');
  assert.deepEqual(await pin(), found);

  await pic.tick(10);
  const held = await before('set_dispatch_paused', true);
  assert.equal(held.paused, true);
  assert.equal(held.pending_call_callbacks, 0n);
  assert.equal(held.pending_timer_callbacks, 0);
  await pic.upgradeCanister({
    canisterId:id, sender:gov, wasm:target.wasm, arg:target.arg,
    upgradeModeOptions:{skip_pre_upgrade:[], wasm_memory_persistence:[{keep:null}]},
  });
  if (release) {
    for (const {wire} of [original,target]) {
      const delegate=client(pic,id,wire,operator);
      assert.equal((await delegate('pool_terms')).role,3);
      assert.equal(await delegate('set_operator_mode',0),false);
      assert.equal(await delegate('set_operator_mode',1),false);
      assert.equal((await delegate('metadata')).mode,2);
    }
    console.log('Original candidate8 KEEP retained the pool role and freeze. Both clients refused delegated release.');
  }
  if (drift) {
    await pic.updateCanisterSettings({sender:gov, canisterId:id, controllers:[gov, canisterId, sender]});
    assert.equal(await govern(method, ...request, rev), 4, 'unexpected controller');
    await pic.updateCanisterSettings({sender:gov, canisterId:id, controllers:[gov, canisterId]});
    assert.equal(await govern(method, ...request, rev), 4, 'intervening controller history');
    assert.deepEqual(await pin(), found);
    assert.equal(await revision(), rev);
    assert.equal(await govern('retire', creation), false);
    console.log('Intervening controller drift refused even after settings restoration.', expected, digest(target.wasm));
    return;
  }
  assert.equal(await govern('pool_profile', creation), null);
  assert.equal(await govern('retire', creation), false);
  assert.equal(await govern(method, ...request, rev - 1), 2);
  assert.equal(await govern(method, creation, bytes(id), old.slice(1), next, rev), 1);
  assert.equal(await govern(method, creation, bytes(id), old, next.slice(1), rev), 1);
  assert.equal(await govern(method, creation, bytes(id), old, old, rev), 1);
  const wrong = old.map((b,i) => i ? b : b ^ 1);
  assert.equal(await govern(method, creation, bytes(id), wrong, next, rev), release ? 4 : 2);
  assert.equal(await govern(method, creation, bytes(id), old, wrong, rev), 4);
  assert.equal(await govern(method, creation, bytes(canisterId), old, next, rev), 2);
  assert.equal(await govern(method, creation + 100n, bytes(id), old, next, rev), 8);
  assert.equal((await ctl('set_dispatch_paused', true)).paused, true);
  assert.equal(await govern(method, ...request, rev), 6);
  assert.equal((await ctl('set_dispatch_paused', false)).paused, false);
  assert.equal(await revision(), rev);
  assert.deepEqual(await pin(), found);
  // Race the asynchronous evidence with a legitimate approval revision.
  const submit = (name, args) => {
    const m = baseline.wire[name];
    return pic.client.submitCall({canisterId, sender:gov, method:m.methodName,
      payload:m.encodeRequest(args)});
  };
  const pending = await submit(method, [...request, rev]);
  const replacement = await submit('approve_hash', [next]);
  const result = async (name,ticket) => baseline.wire[name].decodeResponse(
    new Uint8Array((await pic.client.awaitCall(ticket)).body));
  assert.equal(await result('approve_hash', replacement), 0);
  assert.equal(await result(method, pending), 2);
  assert.deepEqual(await pin(), found);
  const stamp = await revision();
  assert.equal(stamp, rev + 1);
  assert.equal(await govern(method, ...request, stamp), 0);
  const changed = await pin();
  assert.deepEqual([...changed.hash], next);
  assert.deepEqual({...changed, hash:found.hash}, {...found});
  assert.equal(await govern(method, ...request, stamp), 2, 'lost reply replay');
  assert.equal(await govern(method, ...request, stamp + 1), 2, 'stale old digest');
  assert.equal(await revision(), stamp + 1);
  const profile = (await govern('pool_profile', creation)).some;
  assert.deepEqual([...profile.hash], next);
  assert.equal(await govern('execute_batch', 1n, stamp + 1, 2, 0,
    bytes(Principal.anonymous()), [creation], [profile.version]), 0);
  const observed = (await govern('batch_observation', 1n, 0)).some;
  assert.ok(observed.floor > 0n);
  assert.equal(observed.observed.some, observed.floor);
  assert.equal((await admin('metadata')).mode, 0);
  await retire();
  assert.equal(await govern(method, ...request, stamp + 1), 2);
  assert.deepEqual([...(await pin()).hash], next);
  console.log('Verified local KEEP, post-upgrade digest, control and retirement.', release?'supported pair':'inert predecessor', expected, digest(target.wasm));
}
