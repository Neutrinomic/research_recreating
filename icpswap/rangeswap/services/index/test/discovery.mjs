// Local fixtures use updates to create two generations and concurrent transfers.
// The actual discovery adapter receives only a query transport and public IDs.
import assert from 'node:assert/strict';
import {fileURLToPath} from 'node:url';
import {Principal} from '@icp-sdk/core/principal';
import {alice,bob,deadline,install,intent,named,waitFor} from '../../../test/rehearse.mjs';
import {active,loadPool} from '../../registry/test/rehearse.mjs';
import {bytes,client} from '../../registry/test/wallet.mjs';
import {createDiscovery} from '../discovery.mjs';
import {image,liquidity} from './rehearse.mjs';
export {args} from '../../../test/chunked.mjs';

async function positions(ctx,f) {
  const {bank,token,wire,id,gov,pool} = f;
  const {pic} = ctx;
  assert.equal(await client(pic,id,wire,gov)('set_mode',0),true);
  const desk = client(pic,id,wire,alice);
  const {ledger0,fee0,fee1} = await pool('metadata');
  const first = Principal.fromUint8Array(ledger0).toText() === bank.id.toText();
  const expires = await deadline(pic);
  for (const [i,t] of (first ? [bank,token] : [token,bank]).entries()) {
    await t.mint(alice,3000n+2n*t.fee);
    const approved = await t.as(alice).icrc2_approve({spender:{owner:id,subaccount:[]},
      amount:3000n+t.fee,expected_allowance:[0n],expires_at:[],from_subaccount:[],
      fee:[t.fee],memo:[],created_at_time:[]});
    assert.ok('Ok' in approved);
    const req = intent(i+1,4,3000n,{zero_for_one:i===0,fee0,fee1,expires});
    assert.equal(await desk('submit',req),0);
    assert.equal((await waitFor(pic,desk,req.id)).decision,5);
  }
  for (const nonce of [3n,4n]) {
    await liquidity({desk,pic,expires},nonce,1,{fee0,fee1,lower:-60,upper:60,desired0:1500n,desired1:1500n});
  }
  return () => liquidity({desk,pic,expires},5n,6,{fee0,fee1,position:1n,other:bytes(bob)});
}

async function replacement(ctx,f) {
  const {pic,sender,baseline,canisterId} = ctx;
  const {bank,token,gov,govern,creation} = f;
  const {wire,wasm,arg} = await loadPool();
  const id = await install(ctx,wasm,arg);
  assert.equal(await client(pic,id,wire,sender)('authorize_registry',bytes(canisterId)),true);
  await pic.updateCanisterSettings({canisterId:id,sender,controllers:[gov,canisterId]});
  assert.equal(await govern('queue_pool',bytes(id)),0);
  const user = named('fresh-registry-creator'), account = client(pic,canisterId,baseline.wire,user);
  const expires = await deadline(pic);
  await bank.mint(user,12n);
  await bank.approve(user,10n);
  assert.equal((await account('move_funds',1n,2,8n,2n,expires)).state,2);
  const grant = await account('issue',2n,bytes(bank.id),bytes(token.id),3000,3n,expires);
  assert.equal(grant.state,4);
  const receipt = await account('create_pool',3n,grant.ticket,[0n,1n<<32n,0n],expires);
  assert.equal(receipt.state,2);
  assert.ok(receipt.creation > creation);
  return {id,creation:receipt.creation};
}

export async function seed(ctx) {
  process.env.RANGESWAP_POOL_DIR ??= fileURLToPath(new URL('../../../target/expanded7/',import.meta.url));
  const baseline = await image('registry',process.env.RANGESWAP_REGISTRY_DIR,'index/lookup-peer/build');
  const canisterId = await install(ctx,baseline.wasm,baseline.constructor.encode([null]));
  const registry = {...ctx,baseline,canisterId};
  const f = await active(registry);
  const {found,id,creation,govern,wire} = f;
  console.log('DISCOVERY_POOL_SHA256',Buffer.from(found.hash).toString('hex'));
  const read = (method,...args) => ctx.call(ctx.baseline,method,...args);
  const key = {a:found.ledger1,b:found.ledger0,tier:found.tier}, old = {creation};
  const owner = bytes(alice), recipient = bytes(bob);
  const allowed = new Set(['get_pool','pool_by_creation','pools','metadata','pool_terms','positions','position']);
  const calls = [];
  let sideEffect, offline = false;
  const settings = {registry:bytes(canisterId),registryWire:baseline.wire,poolWire:wire,
    catalog:bytes(ctx.canisterId),catalogWire:ctx.baseline.wire,
    async query(peer,method,arg) {
      assert.ok(allowed.has(method));
      const target = Principal.fromUint8Array(peer);
      calls.push([target.toText(),method]);
      if (offline && target.toText() === ctx.canisterId.toText()) throw Error('catalog unavailable');
      const reply = await ctx.pic.queryCall({sender:Principal.anonymous(),canisterId:target,method,arg});
      if (sideEffect && method === 'positions') {
        const action = sideEffect;
        sideEffect = undefined;
        await action();
      }
      return reply;
    }};
  const d = createDiscovery(settings);
  assert.equal(await d.lookup({...key,tier:500}),null);
  assert.equal((await d.lookup(key)).cacheStatus,'missing');
  assert.equal(await read('register',bytes(id),bytes(canisterId)),true);
  const transfer = await positions(ctx,f);
  assert.equal(await read('refresh',bytes(id),8),true);
  const first = await d.holdings(key,owner,{limit:1});
  assert.equal(first.cacheStatus,'aligned');
  assert.deepEqual(first.positions.map(p=>p.id),[1n]);
  assert.equal(first.next.after,1n);
  assert.deepEqual((await d.holdings(key,owner,{cursor:first.next})).positions.map(p=>p.id),[2n]);
  await assert.rejects(d.holdings(key,recipient,{cursor:first.next}),/cursor or owner/);
  await assert.rejects(d.holdings(key,owner,{cursor:{...first.next}}),/cursor or owner/);
  await assert.rejects(d.holdings(key,bytes(Principal.anonymous())),/principal/);
  await assert.rejects(d.holdings(key,owner,{limit:9}),/limit/);

  // The original owner loses the first ID between positions and position(id).
  sideEffect = transfer;
  await assert.rejects(d.holdings(key,owner),/Restart/);
  await assert.rejects(d.holdings(key,owner,{cursor:first.next}),/Restart/);
  assert.deepEqual((await d.holdings(key,owner)).positions.map(p=>p.id),[2n]);
  assert.deepEqual(await read('get_user_pools',recipient),[]);
  assert.equal((await read('metadata',bytes(id))).some.dirty,false);
  const acquired = await d.holdings(key,recipient);
  assert.equal(acquired.cacheStatus,'stale');
  assert.deepEqual(acquired.positions.map(p=>p.id),[1n]);
  assert.deepEqual((await d.ownerPools(recipient)).rows.map(p=>p.entry.creation),[creation]);
  offline = true;
  const noCache = await d.holdings(old,recipient);
  assert.equal(noCache.cacheStatus,'unavailable');
  assert.deepEqual(noCache.positions.map(p=>p.id),[1n]);
  offline = false;

  // The registry retires the first pool with both LPs still present.
  assert.equal(await govern('retire',creation),true);
  const retired = await d.lookup(key);
  assert.equal(retired.phase,'retired');
  assert.equal(retired.recovery,true);
  assert.equal(retired.cacheStatus,'stale');
  assert.deepEqual((await d.ownerPools(owner)).rows,[]);
  assert.deepEqual((await d.ownerPools(owner,{phase:'retired'})).rows.map(p=>p.first),[2n]);
  const next = await replacement(registry,f);
  assert.equal((await read('get_pool',key.a,key.b,key.tier)).some.creation,creation);
  const current = await d.holdings(key,recipient);
  assert.equal(current.phase,'active');
  assert.equal(current.entry.creation,next.creation);
  assert.equal(current.cacheStatus,'stale');
  assert.deepEqual(current.positions,[]);
  const recovered = await d.holdings(old,recipient);
  assert.equal(recovered.entry.creation,creation);
  assert.equal(recovered.recovery,true);
  assert.deepEqual(recovered.positions.map(p=>p.id),[1n]);
  assert.equal(await d.lookup({creation:next.creation+500n}),null);
  // A legacy registry's phase pages can locate an exact historical ID, too.
  const legacy = createDiscovery({...settings,registryWire:{...baseline.wire,pool_by_creation:undefined}});
  assert.equal((await legacy.holdings(old,recipient)).positions[0].id,1n);
  assert.equal(await govern('retire',next.creation),true);
  const archived = await d.ownerPools(recipient,{phase:'retired',limit:1});
  assert.equal(archived.next.after,creation);
  await assert.rejects(d.ownerPools(owner,{phase:'retired',cursor:archived.next}),/registry cursor/);
  await assert.rejects(d.ownerPools(recipient,{phase:'active',cursor:archived.next}),/registry cursor/);
  assert.equal(archived.rows[0].first,1n);
  const tail = await d.ownerPools(recipient,{phase:'retired',limit:1,cursor:archived.next});
  assert.equal(tail.examined,1);
  assert.equal(tail.next,null);
  assert.deepEqual(tail.rows,[]);
  assert.equal((await d.lookup(key)).entry.creation,next.creation);
  assert.equal((await read('metadata',bytes(id))).some.published.some,first.revision);
  assert.ok(calls.some(([target,m])=>target===id.toText() && m==='position'));
  assert.ok(calls.some(([target,m])=>target===next.id.toText() && m==='metadata'));
  console.log('Verified recovery from missing, stale and offline indexes, failed torn pages and replacement on the same pair.');
}
