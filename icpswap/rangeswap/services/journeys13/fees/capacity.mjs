// Exercise the registry page boundary with 33 paid activations, no mock rows.
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {IDL} from '@icp-sdk/core/candid';
import {init} from '../../../peers/ledger/idl.mjs';
import {bytes,client,digest,install} from '../../registry/test/wallet.mjs';
import {loadPool} from '../../registry/test/rehearse.mjs';
import {activeMarket} from '../../fees/test/registry.mjs';
export {args} from '../../../test/chunked.mjs';

export async function seed(ctx) {
  const {pic,sender,call,baseline}=ctx;
  const {govern,gov,bank,token,registry,registryWire}=await activeMarket(ctx);
  const fees=(method,...args)=>call(baseline,method,...args);
  const user=client(pic,registry,registryWire,sender);
  assert.equal(await fees('configure',bytes(bank.id),bytes(token.id),bytes(gov)),true);
  assert.equal(await fees('bind_registry',bytes(registry)),true);
  const ledger=await readFile(new URL('../../../target/ledger/wasm32-unknown-unknown/release/rangeswap_ledger.wasm',import.meta.url));
  assert.equal(digest(ledger),bank.hash);
  const {wire,wasm,arg}=await loadPool();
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
  async function snapshot(n) {
    const first=await govern('pools',3,0n,32);
    const second=await govern('pools',3,first.at(-1).creation,32);
    assert.equal(first.length,Math.min(n,32));
    assert.equal(second.length,Math.max(0,n-32));
    assert.ok([...first,...second].every(r=>r.phase===3 && r.spacing>0 && r.hash.length===32 &&
      ![r.id,r.ledger0,r.ledger1].some(p=>Buffer.from(p).equals(bytes(ctx.canisterId)))));
    assert.equal(await fees('start',false),true);
    const synced=await fees('advance');
    const page=await fees('route_capacity');
    console.log('snapshot',n,synced,page.used,page.last_sync_code.some,registryWire.pools.encodeResponse(first).length);
    if (synced) {
      const s=await fees('status');
      assert.equal(await fees('recover_worker',s.generation,1,0n,true),true);
    }
    return page;
  }
  let threshold=0;
  let previous;
  const ids=[];
  for(let n=1;n<=33;n++) {
    if(n>1) ids.push(await create());
    const page=await snapshot(n);
    if(page.ready) {
      threshold=n;
      previous=await fees('routes');
    } else {
      assert.deepEqual(await fees('routes'),previous);
      assert.equal((await fees('status')).phase,0);
      assert.equal(await fees('request',1n,2,0,0,0n,2,0n,bytes(gov)),false);
    }
  }
  for(let n=33;n>threshold;n--) assert.equal(await govern('retire',ids.pop()),true);
  const restored=await snapshot(threshold);
  assert.deepEqual([restored.ready,restored.failed,restored.listed,restored.last_sync_code.some],[true,false,threshold,0]);
  assert.deepEqual(await fees('routes'),previous);
  const revenue=(await govern('revenue')).some;
  assert.deepEqual([revenue.earned,revenue.free,revenue.refundable,await bank.balance(registry)],[99n,13n,0n,112n]);
  console.log('J19_CAPACITY',JSON.stringify({attempted:33,threshold,restored:restored.listed,earned:String(revenue.earned)}));
}
