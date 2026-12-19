// Prove the catalog can observe the real registry lifecycle and preserve recovery access.
import assert from 'node:assert/strict';
import {fileURLToPath} from 'node:url';
import {install} from '../../../test/rehearse.mjs';
import {active} from '../../registry/test/rehearse.mjs';
import {image} from './rehearse.mjs';
export {args} from '../../../test/chunked.mjs';

export async function seed(ctx) {
  process.env.RANGESWAP_POOL_DIR ??= fileURLToPath(new URL('../../../target/expanded7/',import.meta.url));
  const baseline = await image('registry',process.env.RANGESWAP_REGISTRY_DIR,'index/lookup-peer/build');
  const canisterId = await install(ctx,baseline.wasm,baseline.constructor.encode([null]));
  const {found,id,creation,retire} = await active({...ctx,baseline,canisterId});
  const read = (method,...args) => ctx.call(ctx.baseline,method,...args);
  const registry = canisterId.toUint8Array(), pool = id.toUint8Array();
  const lookup = () => read('get_pool',found.ledger1,found.ledger0,found.tier);
  assert.equal(await lookup(),null);
  assert.equal(await read('register',pool,found.ledger0),false);
  assert.equal(await read('register',pool,registry),true);
  assert.equal(await read('refresh',pool,1),true);
  const activePool = (await lookup()).some;
  assert.deepEqual(activePool.registry,registry);
  assert.deepEqual(activePool.pool,pool);
  assert.deepEqual(activePool.creator,found.creator);
  assert.deepEqual(activePool.token0.id,found.ledger0);
  assert.deepEqual(activePool.token1.id,found.ledger1);
  assert.deepEqual(activePool.active,[0n,0n]);
  assert.equal(activePool.creation,creation);
  assert.equal(activePool.retired,false);
  assert.equal(activePool.mode,1);
  await retire();
  assert.equal(await read('refresh',pool,1),true);
  assert.equal(await lookup(),null);
  const archived = (await read('metadata',pool)).some;
  assert.equal(archived.retired,true);
  assert.equal(archived.creation,creation);
  assert.equal(await read('register',pool,registry),false);
  assert.deepEqual(await read('pools',null,1),[pool]);
}
