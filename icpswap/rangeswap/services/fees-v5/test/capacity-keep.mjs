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
