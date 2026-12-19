// Real, immutable RSX images only. Read and verify the configured pool's
// generated client before loading it. This scenario always tests creation.
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {resolve, join} from 'node:path';
import {pathToFileURL} from 'node:url';
import {Principal} from '@icp-sdk/core/principal';
import {seed as wallet, bytes, client, digest, install} from './wallet.mjs';
export {args} from './wallet.mjs';

export async function loadPool(dir=process.env.RANGESWAP_POOL_DIR) {
  assert.ok(dir, 'Set RANGESWAP_POOL_DIR to the verified pool artifact directory');
  const file=ext=>resolve(join(dir, 'rangeswap.'+ext));
  const manifest=JSON.parse(await readFile(file('manifest.json'),'utf8'));
  const verified=async ext=>{
    const data=await readFile(file(ext));
    const entry=manifest.outputs.find(o=>o.path===file(ext));
    assert.equal(entry?.sha256,digest(data),ext+' digest');
    assert.equal(entry.bytes,data.length);
    return data;
  };
  const wasm=await verified('wasm');
  assert.equal(digest(wasm),manifest.wasmSha256);
  const desc=JSON.parse(await verified('wire.json'));
  for(const name of ['wire.runtime.mjs','wire.codec.mjs','wire.ts']) await verified(name);
  const {createPayloadCodec}=await import(pathToFileURL(file('wire.runtime.mjs')));
  const wire=await import(pathToFileURL(file('wire.ts')));
  const init=desc.constructor;
  const codec=createPayloadCodec({schema:init.request,bytes:init.requestBytes,
    allocation:init.requestAllocation,depth:init.requestDepth,nodes:init.requestNodes},desc.types);
  assert.ok(wire.authorize_registry && wire.activate_pool && wire.retire_pool);
  return {wasm,arg:codec.encode([null]),wire,hash:[...Buffer.from(digest(wasm),'hex')]};
}

export async function active(ctx, image) {
  const {wire,wasm,arg,hash}=image ?? await loadPool();
  const {pic,sender,canisterId,baseline}=ctx;
  const {govern,staff,a,b,alice,bob,gov,bank,token,x,y,expires}=await wallet(ctx);
  const id=await install(ctx,wasm,arg), address=bytes(id);
  const pool=client(pic,id,wire,sender);
  assert.equal(await pool('authorize_registry',bytes(canisterId)),true);
  assert.equal(await a('approve_hash',hash),3);
  assert.equal(await govern('approve_hash',hash),0);
  assert.equal(await govern('queue_pool',address),4); // registry cannot read status yet
  await pic.updateCanisterSettings({sender,canisterId:id,controllers:[sender,gov,canisterId]});
  assert.equal(await govern('queue_pool',address),4); // extra controller
  await pic.updateCanisterSettings({sender,canisterId:id,controllers:[gov,canisterId]});
  const wrongHash=hash.map((b,i)=>i===0?b^1:b);
  assert.equal(await govern('approve_hash',wrongHash),0);
  assert.equal(await govern('queue_pool',address),4);
  assert.equal(await govern('approve_hash',hash),0);
  assert.equal(await govern('queue_pool',address),0);
  assert.equal((await govern('metadata')).available,1);

  await bank.mint(alice,12n);
  await bank.approve(alice,10n);
  assert.equal((await a('move_funds',6n,2,8n,2n,expires)).state,2);
  const ca=await a('issue',7n,x,y,3000,3n,expires);
  const cb=await b('issue',2n,y,x,3000,3n,expires);
  assert.equal(ca.state,4);
  assert.equal(cb.state,4);
  const creators=[
    {as:a,owner:alice,issue:7n,create:8n,ticket:ca.ticket},
    {as:b,owner:bob,issue:2n,create:3n,ticket:cb.ticket},
  ];
  const sqrt=[0n,1n<<32n,0n];
  assert.equal((await b('create_pool',3n,ca.ticket,sqrt,expires)).code,8);
  assert.equal((await a('create_pool',8n,ca.ticket,[0n,0n,0n],expires)).code,1);
  assert.equal(await govern('approve_hash',wrongHash),0);
  assert.equal((await a('create_pool',8n,ca.ticket,sqrt,expires)).code,4);
  assert.equal((await a('operation',7n)).state,4);
  assert.equal(await govern('approve_hash',hash),0);

  const m=baseline.wire.create_pool;
  const pending=[];
  for(const trader of creators) {
    const payload=m.encodeRequest([trader.create,trader.ticket,sqrt,expires]);
    pending.push(await pic.client.submitCall({canisterId,sender:trader.owner,method:m.methodName,payload}));
  }
  const responses=[];
  for(const ticket of pending) {
    const r=await pic.client.awaitCall(ticket);
    responses.push(m.decodeResponse(new Uint8Array(r.body)));
  }
  const winner=responses.findIndex(r=>r.code===0 && r.state===2);
  assert.ok(winner>=0,'one activation must succeed '+JSON.stringify(responses,(_,v)=>typeof v==='bigint'?String(v):v));
  const won=creators[winner], other=creators[1-winner], creation=responses[winner].creation;
  const loser=responses[1-winner];
  assert.ok(loser.code===6 || (loser.code===0 && loser.state===8));
  assert.deepEqual(await won.as('create_pool',won.create,won.ticket,sqrt,expires),responses[winner]);
  const existing=await other.as('create_pool',other.create,other.ticket,sqrt,expires);
  assert.equal(existing.state,8);
  assert.equal(existing.creation,creation);
  assert.equal((await won.as('operation',won.issue)).state,6);
  assert.equal((await won.as('return_code',won.create+1n,won.ticket,expires)).code,7);
  assert.equal((await other.as('return_code',other.create+1n,other.ticket,expires)).state,2);
  assert.equal((await won.as('wallet')).available,5n);
  assert.equal((await other.as('wallet')).available,8n);
  assert.equal(await bank.balance(canisterId),16n);
  const found=(await a('get_pool',y,x,3000)).some;
  assert.deepEqual(await b('pools',3,0n,32),[found]);
  assert.deepEqual(await b('pools',3,creation,32),[]);
  assert.equal(found.creation,creation);
  assert.equal(found.spacing,60);
  assert.deepEqual([...found.id],[...address]);
  assert.deepEqual([...found.hash],hash);
  assert.deepEqual([...found.creator],[...bytes(won.owner)]);
  const sorted=[bank.id.toText(),token.id.toText()].sort();
  const meta=await pool('metadata');
  assert.equal(Principal.fromUint8Array(meta.ledger0).toText(),sorted[0]);
  assert.equal(Principal.fromUint8Array(meta.ledger1).toText(),sorted[1]);
  assert.deepEqual([meta.inventory0,meta.inventory1,meta.tick,meta.mode],[0n,0n,0,1]);
  assert.equal((await pool('quote',true,1_000n)).gross,0n);
  assert.equal(await pool('registry_status',creation),0);
  assert.equal(await pool('retire_pool',creation),false);
  async function retire() {
    assert.equal(await staff('retire',creation),false);
    assert.equal(await govern('retire',creation+100n),false);
    assert.equal(await govern('retire',creation),true);
    assert.equal(await govern('retire',creation),false);
    assert.deepEqual(await a('pools',3,0n,32),[]);
    const [removed]=await a('pools',5,0n,32);
    assert.equal(removed.creation,creation);
    assert.deepEqual([...removed.id],[...address]);
    assert.deepEqual((await b('get_pool',x,y,3000)).some,removed);
    // Key reuse is tested separately after the exact exit fence is visible.
    assert.deepEqual([await bank.balance(id),await token.balance(id)],[0n,0n]);
    console.log('Activation, competing callers, registry, authority, and retirement verified.',digest(wasm));
  }
  return {found,pool,govern,creation,retire,wire,id,gov,bank,token};
}

export async function seed(ctx) {
  const {retire}=await active(ctx);
  await retire();
}
