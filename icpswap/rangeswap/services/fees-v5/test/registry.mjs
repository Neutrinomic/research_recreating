import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {join,resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
import {Principal} from '@icp-sdk/core/principal';
import {active} from '../../registry/test/rehearse.mjs';
import {bytes,install,digest} from '../../registry/test/wallet.mjs';
export {args} from '../../../test/chunked.mjs';

export async function installPeer(ctx,name,dir) {
  assert.ok(dir,'Specify a verified '+name+' build directory');
  const file=ext=>resolve(join(dir,name+'.'+ext));
  const manifest=JSON.parse(await readFile(file('manifest.json'),'utf8'));
  async function checked(ext) {
    const data=await readFile(file(ext));
    const entry=manifest.outputs.find(o=>o.path===file(ext));
    assert.equal(digest(data),entry?.sha256);
    assert.equal(data.length,entry.bytes);
    return data;
  }
  const wasm=await checked('wasm');
  assert.equal(digest(wasm),manifest.wasmSha256);
  const desc=JSON.parse(await checked('wire.json'));
  for(const name of ['wire.runtime.mjs','wire.codec.mjs','wire.ts']) await checked(name);
  const {createPayloadCodec}=await import(pathToFileURL(file('wire.runtime.mjs')));
  const wire=await import(pathToFileURL(file('wire.ts')));
  const first=desc.constructor;
  const codec=createPayloadCodec({schema:first.request,bytes:first.requestBytes,
    allocation:first.requestAllocation,depth:first.requestDepth,nodes:first.requestNodes},desc.types);
  const id=await install(ctx,wasm,codec.encode([null]));
  return {id,wire,hash:digest(wasm)};
}

export async function activeMarket(ctx) {
  const {id:registry,wire,hash}=await installPeer(ctx,'registry',process.env.RANGESWAP_REGISTRY_DIR);
  const live=await active({...ctx,canisterId:registry,baseline:{wire}});
  console.log('FEE_RECEIVER_PEERS',JSON.stringify({pool:Buffer.from(live.found.hash).toString('hex'),
    registry:hash,ledger:live.bank.hash,localFixtures:!!live.wire.configure}));
  assert.equal(live.bank.hash,live.token.hash);
  return {...live,registry,registryHash:hash,registryWire:wire};
}

export async function seed(ctx) {
  const {call,baseline,pic}=ctx;
  const {found,retire,gov,registry,registryHash}=await activeMarket(ctx);
  const invoke=(name,...args)=>call(baseline,name,...args);
  const ics=Principal.selfAuthenticating(Uint8Array.of(42));
  assert.equal(await invoke('configure',found.ledger1,bytes(ics),bytes(gov)),true);
  assert.equal(await invoke('bind_registry',bytes(registry)),true);
  const init=(await invoke('init_args')).some;
  assert.deepEqual([...init.registry.some],[...bytes(registry)]);
  assert.deepEqual([...init.icp],[...found.ledger1]);
  assert.equal(init.legacy_binding,false);
  assert.equal(await invoke('start',true),true);
  assert.equal(await invoke('advance'),true);
  assert.equal((await invoke('status')).sync_failed,false);
  const entry=await invoke('route',0);
  assert.equal(entry.listed,true);
  assert.equal(entry.fee_ppm,3000);
  assert.deepEqual([...entry.pool],[...found.id]);
  assert.deepEqual([...entry.token0],[...found.ledger0]);
  assert.deepEqual([...entry.token1],[...found.ledger1]);
  for(let i=0;i<3;i++) await invoke('advance');
  assert.equal((await invoke('status')).phase,2);
  // Retire while a still-fresh reference exists. The old route cannot
  // authorize funding after the wait, even before the next sync.
  await retire();
  await pic.advanceTime(1801000);
  await invoke('advance');
  await invoke('advance');
  assert.equal((await invoke('status')).phase,0);
  assert.equal((await invoke('logs',2n,1))[0].code,2);
  assert.equal(await invoke('start',true),true);
  assert.equal(await invoke('advance'),true);
  assert.equal((await invoke('route',0)).listed,false);
  const page=await invoke('debug_log',0n,32);
  assert.equal(page.filter(e=>e.event===7 && e.code===0).length,2);
  assert.ok(page.some(e=>e.event===14 && e.kind===2 && e.code===2));
  await assert.rejects(ctx.callAs(gov,baseline,'debug_log',0n,32),/controller required/);
  assert.deepEqual((await invoke('init_args')).some,init);
  console.log('Verified registry discovery, eligibility, retirement and removal.',registryHash);
}
