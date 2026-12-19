// Populate the supported receiver through paid V4 activations in local PocketIC.
// No direct state writes or manually registered routes.
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {IDL} from '@icp-sdk/core/candid';
import {init} from '../../../peers/ledger/idl.mjs';
import {bytes,client,digest,install} from '../../registry/test/wallet.mjs';
import {loadPool} from '../../registry/test/rehearse.mjs';
import {activeMarket} from './registry.mjs';
export {args} from '../../../test/chunked.mjs';

// Start at one active pool and prepay the next 32. Each additional pool
// pairs the bank with a different installed ledger and costs three atoms.
export async function createMarket(ctx) {
  const {pic,sender,call,baseline}=ctx;
  const market=await activeMarket(ctx);
  const {govern,gov,bank,token,registry,registryWire}=market;
  const user=client(pic,registry,registryWire,sender);
  assert.equal(await call(baseline,'configure',bytes(bank.id),bytes(token.id),bytes(gov)),true);
  assert.equal(await call(baseline,'bind_registry',bytes(registry)),true);
  const ledger=await readFile(new URL('../../../target/ledger/wasm32-unknown-unknown/release/rangeswap_ledger.wasm',import.meta.url));
  assert.equal(digest(ledger),bank.hash);
  const {wire,wasm,arg}=await loadPool();
  assert.equal(digest(wasm),Buffer.from(market.found.hash).toString('hex'));
  const expires=(BigInt(Math.floor(await pic.getTime()))+600000n)*1000000n;
  await bank.mint(sender,100n);
  await bank.approve(sender,98n);
  assert.equal((await user('move_funds',1n,2,96n,2n,expires)).state,2);
  let nonce=2n;
  async function create() {
    const peer=await install(ctx,ledger,IDL.encode(init({IDL}),[3n]));
    assert.equal(await govern('set_token',bytes(peer),3n,true),0);
    const id=await install(ctx,wasm,arg);
    assert.equal(await client(pic,id,wire,sender)('authorize_registry',bytes(registry)),true);
    await pic.updateCanisterSettings({canisterId:id,sender,controllers:[gov,registry]});
    assert.equal(await govern('queue_pool',bytes(id)),0);
    const pass=await user('issue',nonce++,bytes(bank.id),bytes(peer),3000,3n,expires);
    assert.equal(pass.state,4);
    const made=await user('create_pool',nonce++,pass.ticket,[0n,1n<<32n,0n],expires);
    assert.equal(made.state,2);
    return made.creation;
  }
  return {...market,create};
}

// Cancel before claim dispatch so each read tests one complete discovery.
async function sync(fees,rows) {
  assert.equal(await fees('start',false),true);
  assert.equal(await fees('advance'),true);
  const s=await fees('status');
  assert.equal(s.phase,1);
  assert.equal(await fees('recover_worker',s.generation,1,0n,true),true);
  const cap=await fees('route_capacity');
  assert.deepEqual([cap.limit,cap.used,cap.listed,cap.remaining,cap.ready,cap.failed,cap.last_sync_code.some],
    [32,rows.length,rows.length,32-rows.length,true,false,0]);
  const routes=await fees('routes');
  assert.deepEqual(routes.map(r=>[r.pool,r.token0,r.token1,r.fee_ppm,r.listed,r.active]),
    rows.map(r=>[r.id,r.ledger0,r.ledger1,r.tier,true,true]));
  return {cap,routes};
}

export async function seed(ctx) {
  const {baseline,call}=ctx;
  const fees=(method,...args)=>call(baseline,method,...args);
  const market=await createMarket(ctx);
  const {govern,gov,create,registryWire}=market;
  for(let n=1;n<18;n++) await create();
  const first=await govern('pools',3,0n,32);
  assert.equal(first.length,18);
  const initial=await sync(fees,first);
  await create();
  const offered=await govern('pools',3,0n,32);
  assert.equal(offered.length,19);
  assert.deepEqual(offered.slice(0,18),first);
  assert.equal(await fees('start',false),true);
  assert.equal(await fees('advance'),false);
  const cap=await fees('route_capacity');
  assert.deepEqual([cap.used,cap.listed,cap.ready,cap.failed,cap.last_sync_code.some,cap.last_success],
    [18,18,false,true,4,initial.cap.last_success]);
  assert.deepEqual(await fees('routes'),initial.routes);
  assert.deepEqual(await fees('tokens'),[]);
  assert.equal(await fees('request',1n,2,0,0,0n,2,0n,bytes(gov)),false);

  const pause=await fees('set_dispatch_paused',true);
  assert.deepEqual([pause.paused,pause.pending_call_callbacks,pause.pending_timer_callbacks],[true,0n,0]);
  assert.equal((await fees('info')).paused,true);
  const status=await fees('status');
  assert.equal(status.phase,0);
  const [prior]=await fees('debug_log',0n,1);
  console.log('J19_KEEP_BASELINE',JSON.stringify({retained:cap.used,offered:offered.length,
    bytes:registryWire.pools.encodeResponse(offered).length,code:cap.last_sync_code.some,paused:pause.paused}));
  return {market,offered,cap,routes:initial.routes,status,prior,initArgs:await fees('init_args')};
}

export async function verify({state,call,baseline,current}) {
  const {market,offered,cap,routes,status,prior,initArgs}=state;
  const {govern,gov,create,bank,registry,registryWire}=market;
  const old=(method,...args)=>call(baseline,method,...args);
  const next=(method,...args)=>call(current,method,...args);
  for (const fees of [old,next]) {
    assert.equal((await fees('info')).paused,false);
    assert.deepEqual(await fees('init_args'),initArgs);
    assert.deepEqual(await fees('status'),status);
    assert.deepEqual(await fees('route_capacity'),cap);
    assert.deepEqual(await fees('routes'),routes);
    assert.deepEqual(await fees('tokens'),[]);
    const audit=await fees('debug_log',0n,2);
    assert.deepEqual(audit[0],prior);
    assert.deepEqual([audit[1].event,audit[1].seq],[1,prior.seq+1n]);
  }
  assert.equal(await next('request',1n,2,0,0,0n,2,0n,bytes(gov)),false);
  assert.deepEqual(await govern('pools',3,0n,32),offered);
  // Retry the same peer reply through the old client on the new image.
  const recovered=await sync(old,offered);
  assert.deepEqual(recovered.routes.slice(0,18),routes);
  assert.deepEqual(await next('routes'),recovered.routes);
  for(let n=19;n<32;n++) await create();
  const page=await govern('pools',3,0n,32);
  assert.equal(page.length,32);
  assert.deepEqual(page.slice(0,19),offered);
  assert.deepEqual(await govern('pools',3,page.at(-1).creation,1),[]);
  const full=await sync(next,page);
  assert.deepEqual(await old('routes'),full.routes);
  assert.deepEqual(await old('route_capacity'),full.cap);
  const extra=await create();
  assert.deepEqual((await govern('pools',3,page.at(-1).creation,1)).map(r=>r.creation),[extra]);
  assert.equal(await next('start',false),true);
  assert.equal(await next('advance'),false);
  const refused=await old('route_capacity');
  assert.deepEqual([refused.failed,refused.ready,refused.last_sync_code.some,refused.last_success],
    [true,false,7,full.cap.last_success]);
  assert.deepEqual(await old('routes'),full.routes);
  assert.deepEqual(await next('tokens'),[]);
  assert.equal(await govern('retire',extra),true);
  assert.deepEqual(await govern('pools',3,0n,32),page);
  assert.deepEqual(await govern('pools',3,page.at(-1).creation,1),[]);
  const restored=await sync(next,page);
  assert.deepEqual(restored.routes,full.routes);
  assert.deepEqual(await old('route_capacity'),restored.cap);
  const revenue=(await govern('revenue')).some;
  assert.deepEqual([revenue.earned,revenue.free,revenue.refundable,await bank.balance(registry)],[99n,13n,0n,112n]);
  console.log('J19_KEEP_CANDIDATE',JSON.stringify({recovered:recovered.cap.used,full:full.cap.used,
    bytes:registryWire.pools.encodeResponse(page).length,overflow:refused.last_sync_code.some,restored:restored.cap.used}));
  return 'KEEP preserved 18 routes and a failed sync. Both clients read the recovered 19 and full 32. Route 33 was refused atomically and retirement restored discovery.';
}
