// Lose the last registration reply after the fifth pool KEEP. Recovery
// creates fresh clients and has no access to the ingress ticket or reply.
import {Assert} from 'node:assert';
import {IDL} from '@icp-sdk/core/candid';
import {Principal} from '@icp-sdk/core/principal';
import {prepare} from '../test/rotation14.mjs';
import {continuity,lp} from '../test/continuity14.mjs';
import {complete} from '../../registry/test/rotation11.mjs';
import {bytes,client,digest} from '../../registry/test/wallet.mjs';
export {args} from '../test/rotation14.mjs';

const assert = new Assert({strict:true,skipPrototype:true});
const V5 = 'be4306c828c30fd7aeef59d6646357be0408ce09dd78074e139d04ffc4abe6bf';
const governance = (ctx,wire) => client(ctx.pic,ctx.canisterId,wire,ctx.state.f.gov);
const CONFLICT = 2;

export async function seed(ctx) {
  const state = await prepare(ctx,'chain',true);
  assert.equal(state.count,64);
  return state;
}

// Each replicated registry_status read consumes one pool version. A further
// deployment would add another version even if it used the same module.
async function version({pic,canisterId,state:{f:{id,gov},next}}) {
  const response = await pic.updateCall({
    canisterId:Principal.managementCanister(), sender:gov, method:'canister_status',
    targetSubnetId:await pic.getCanisterSubnetId(id),
    arg:IDL.encode([IDL.Record({canister_id:IDL.Principal})],[{canister_id:id}]),
  });
  const [s] = IDL.decode([IDL.Record({
    version:IDL.Nat64, module_hash:IDL.Opt(IDL.Vec(IDL.Nat8)),
    settings:IDL.Record({controllers:IDL.Vec(IDL.Principal)}),
  })],response);
  assert.deepEqual([...s.module_hash[0]],next.hash);
  const ids = list => list.map(p=>p.toText()).sort();
  assert.deepEqual(ids(s.settings.controllers),ids([gov,canisterId]));
  return s.version;
}

async function funds({canisterId,state}) {
  const {f,ledgers} = state, creator = Principal.fromUint8Array(f.found.creator);
  const snapshot = [];
  for (const token of ledgers) {
    const history = await token.admin.icrc3_get_blocks([{start:0n,length:1n}]);
    snapshot.push({
      pool:await token.balance(f.id), lp:await token.balance(lp(state)),
      registry:await token.balance(canisterId), creator:await token.balance(creator),
      blocks:history.log_length,
    });
  }
  return snapshot;
}

async function registered(ctx,meta,at) {
  const {state:{f:{id,creation},pin,next}} = ctx;
  const expected = {...pin,hash:next.hash};
  for (const image of [ctx.baseline,ctx.current]) {
    const call = governance(ctx,image.wire);
    const entry = (await call('pool_by_creation',creation)).some;
    assert.deepEqual(entry,expected);
    assert.deepEqual((await call('get_pool',pin.ledger1,pin.ledger0,pin.tier)).some,entry);
    assert.deepEqual(await call('pools',3,0n,32),[entry]);
    assert.deepEqual(await call('metadata'),{...meta,changes:meta.changes+1});
    const profile = (await call('pool_profile',creation)).some;
    assert.ok(profile.cycles>0n);
    assert.deepEqual([profile.pool,profile.creation,profile.hash,profile.version],
      [bytes(id),creation,next.hash,at]);
  }
  assert.equal(await version(ctx),at);
}

export async function verify(ctx) {
  const {baseline,current,state,pic,canisterId} = ctx;
  assert.equal(current.wasmSha256,V5);
  const {f,revision,pin,method,previous,next} = state;
  const {gov,creation,id} = f;
  const call = governance(ctx,current.wire);
  const meta = await call('metadata');
  assert.equal(meta.changes,revision);
  const initial = await version(ctx), balances = await funds(ctx);
  assert.deepEqual(balances.map(t=>[t.pool,t.lp]),[[195000n,0n],[195000n,0n]]);
  const absent = async () => {
    assert.deepEqual((await call('pool_by_creation',creation)).some,pin);
    assert.deepEqual(await call('metadata'),meta);
    assert.equal(await call('pool_profile',creation),null);
    assert.deepEqual(await funds(ctx),balances);
  };
  await absent();
  const m = current.wire.record_pool_upgrade;
  const payload = m.encodeRequest([...method.slice(1),revision]);
  const submit = () => pic.client.submitCall({canisterId,sender:gov,method:m.methodName,payload});

  // Both attempts overlap the pool version checks. Retry only after both
  // results are known conflicts and the original pin is still present.
  const tickets = [await submit(),await submit()];
  const replies = [];
  for (const ticket of tickets) {
    const result = await pic.client.awaitCall(ticket);
    replies.push(m.decodeResponse(new Uint8Array(result.body)));
  }
  assert.deepEqual(replies,[CONFLICT,CONFLICT]);
  await absent();
  const contested = await version(ctx);
  assert.equal(contested,initial+2n);

  await submit(); // No awaitCall, ingress status lookup, or decoded response.
  await pic.tick(12);
  const active = contested+1n;
  await registered(ctx,meta,active);
  assert.deepEqual(await funds(ctx),balances);
  await continuity(ctx,state,call,false);

  // Deliberate negative controls only after both readers established success.
  for (const wire of [baseline.wire,current.wire]) {
    const retry = governance(ctx,wire);
    for (const stamp of [revision,revision+1]) assert.equal(await retry(...method,stamp),CONFLICT);
  }
  await registered(ctx,meta,active);
  assert.deepEqual(await funds(ctx),balances);
  await continuity(ctx,state,call,false);

  await complete(pic,{...state,f:{...f,govern:call}},next,previous);
  await continuity(ctx,state,call,true);
  const settled = await funds(ctx);
  const close = await client(pic,id,previous.wire,lp(state))('operation',68n);
  for (const [i,token] of state.ledgers.entries()) {
    const before = balances[i], leg = i===0 ? close.output : close.refund;
    assert.deepEqual([leg.state,leg.gross,leg.block.some],[4,2999n,before.blocks]);
    assert.deepEqual(settled[i],{...before,pool:before.pool-2999n,lp:2999n-token.fee,blocks:before.blocks+1n});
  }
  for (const wire of [baseline.wire,current.wire]) {
    const read = governance(ctx,wire);
    assert.deepEqual((await read('pool_by_creation',creation)).some,{...pin,phase:5,hash:next.hash});
    assert.equal(await read('pool_profile',creation),null);
    assert.deepEqual(await read('pools',3,0n,32),[]);
  }
  console.log('REGISTRY14_RECONNECT',JSON.stringify({
    registry:current.wasmSha256,from:digest(previous.wasm),to:digest(next.wasm),pool:id.toText(),
    creation,replies,versions:[initial,contested,active],changes:[revision,revision+1],balances,settled,
  },(_,v)=>typeof v==='bigint'?String(v):v));
  return 'Recovered the fifth registration without its reply. Both clients confirmed one revision and one paid exit.';
}
