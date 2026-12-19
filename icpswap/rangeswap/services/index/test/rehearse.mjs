// The catalog runs alongside an actual installed pool and two ICRC ledger fixtures.
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {readFile} from 'node:fs/promises';
import {resolve} from 'node:path';
import {fileURLToPath,pathToFileURL} from 'node:url';
import {Principal} from '@icp-sdk/core/principal';
import {alice, bob, setup, waitFor, intent} from '../../../test/rehearse.mjs';
export {args} from '../../../test/chunked.mjs';

const bytes = p => p.toUint8Array();
const guest = Principal.anonymous(), nobody = bytes(guest);
const hash = data => createHash('sha256').update(data).digest('hex');
const optional = some => ({some});
const owner = bytes(alice), recipient = bytes(bob);
const MAX = (1n << 64n) - 1n;

export async function image(name,path,fallback) {
  const dir = path ? pathToFileURL(resolve(path) + '/') : new URL('../../../target/'+fallback+'/', import.meta.url);
  const file = suffix => new URL(name+'.'+suffix, dir);
  const manifest = JSON.parse(await readFile(file('manifest.json'),'utf8'));
  async function checked(suffix) {
    const data = await readFile(file(suffix));
    const saved = manifest.outputs.find(o=>o.path===fileURLToPath(file(suffix)));
    assert.equal(saved?.sha256,hash(data),'unmatched peer '+suffix);
    assert.equal(saved.bytes,data.length);
    return data;
  }
  const wasm = await checked('wasm');
  assert.equal(hash(wasm),manifest.wasmSha256);
  const descriptor = JSON.parse(await checked('wire.json'));
  for (const suffix of ['wire.ts','wire.runtime.mjs','wire.codec.mjs']) await checked(suffix);
  const wire = await import(file('wire.ts'));
  const {createPayloadCodec} = await import(file('wire.runtime.mjs'));
  const init = descriptor.constructor;
  const constructor = createPayloadCodec({schema:init.request,bytes:init.requestBytes,nodes:init.requestNodes,
    depth:init.requestDepth,allocation:init.requestAllocation},descriptor.types);
  const ledger = await readFile(new URL('../../../target/ledger/wasm32-unknown-unknown/release/rangeswap_ledger.wasm',import.meta.url));
  console.log('CATALOG_PEERS',JSON.stringify({[name]:hash(wasm),ledger:hash(ledger)}));
  return {wasm,constructor,wire};
}
async function fund(f,id,zero_for_one) {
  const token = zero_for_one ? f.token0 : f.token1;
  await token.mint(alice,16000n+2n*token.fee);
  await token.approve(alice,16000n+token.fee);
  assert.equal(await f.desk('submit',intent(id,4,16000n,{expires:f.expires,zero_for_one})),0);
  assert.equal((await waitFor(f.pic,f.desk,id)).decision,5);
}
export async function liquidity(f,id,op,overrides) {
  const request = {id,op,position:0n,lower:0,upper:0,desired0:0n,desired1:0n,liquidity:[],
    minimum0:0n,minimum1:0n,other:nobody,limit:0,order:0n,fee0:2n,fee1:3n,
    expires:f.expires,subaccount:[],...overrides};
  assert.equal(await f.desk('liquidity',request),0);
  await waitFor(f.pic,f.desk,id);
}
async function fill(f,id,amount,zero_for_one,partial) {
  const {desk,expires,pic} = f;
  const q = await desk('quote',zero_for_one,amount);
  assert.equal(await desk('submit',intent(id,0,amount,{expires,zero_for_one,minimum:q.gross,partial})),0);
  const op = await waitFor(pic,desk,id);
  assert.equal(op.decision,2);
  assert.equal(op.used,q.used);
  return Object.assign(Object.create(null),{zero_for_one,requested:amount,effective:q.used,minimum:q.gross,swap_fee:q.fee,residual:amount-q.used,gross:q.gross});
}

export async function seed(ctx) {
  const {baseline,call,callAs} = ctx;
  // Direct pool initialization is restricted to the local-fixtures build.
  // Registry activation and consent scenarios run on the production candidate.
  const fixture = process.env.RANGESWAP_FIXTURE_POOL_DIR || process.env.RANGESWAP_POOL_DIR;
  const f = await setup({...ctx,baseline:await image('rangeswap',fixture,'expanded7')},{fresh:true});
  const pool = bytes(f.canisterId), a = bytes(f.token0.id), b = bytes(f.token1.id);
  const invoke = (name,...args) => call(baseline,name,...args);
  const as = (who,name,...args) => callAs(who,baseline,name,...args);
  const meta = async () => (await invoke('metadata',pool)).some;
  const user = who => invoke('get_user_pools',who);
  const refresh = async limit => assert.equal(await invoke('refresh',pool,limit),true);
  const page = async (who,rev,after=0n,limit=32) => (await invoke('positions',pool,who,rev,after,limit)).some;
  const totals = async () => (await invoke('totals',pool)).some;

  // Distinct requests enter before either controller callback can commit.
  // The pending replies must agree that exactly one used the original cursor.
  async function race(name) {
    const m = baseline.wire[name], requests = [];
    for (const limit of [3,8]) {
      const payload = m.encodeRequest([pool,limit]);
      requests.push(await f.pic.client.submitCall({canisterId:ctx.canisterId,sender:ctx.sender,method:m.methodName,payload}));
    }
    const replies = [];
    for (const ticket of requests) {
      const r = await f.pic.client.awaitCall(ticket);
      replies.push(m.decodeResponse(new Uint8Array(r.body)));
    }
    assert.deepEqual(replies.sort(),[false,true],name+' must commit one page');
  }

  for (const [method,arg] of [['register',nobody],['refresh',1],['ingest',1],['acknowledge',1n]]) {
    await assert.rejects(as(alice,method,pool,arg),/controller required/);
  }
  assert.equal(await invoke('metadata',pool),null);
  assert.equal(await invoke('register',a,nobody),false);
  assert.equal(await invoke('register',pool,a),false);
  assert.equal(await invoke('register',pool,nobody),true);
  assert.equal(await invoke('register',pool,nobody),false);
  assert.equal(await invoke('refresh',pool,0),false);
  assert.equal(await invoke('refresh',pool,9),false);
  assert.equal(await invoke('ingest',pool,0),false);
  assert.equal(await invoke('ingest',a,1),false);
  assert.equal(await invoke('ingest',pool,1),true);
  assert.equal((await totals()).count,0n);
  assert.deepEqual(await invoke('pools',null,64),[pool]);
  assert.deepEqual(await invoke('pools',optional(pool),64),[]);
  assert.equal(await invoke('get_pool',a,b,500),null);
  assert.equal(await invoke('get_pool',a,a,3000),null);
  const listing = await meta();
  assert.equal(listing.dirty,true);
  assert.equal(listing.published,null);
  assert.deepEqual((await invoke('get_pool',b,a,3000)).some,listing);
  assert.deepEqual({...listing.token0},{id:a,name:'RangeSwap test token',symbol:'TEST',decimals:8});
  assert.deepEqual({...listing.token1},{...listing.token0,id:b});
  assert.deepEqual(listing.active,[1000000n,0n]);
  assert.deepEqual([listing.fee0,listing.fee1,listing.tick,listing.fee_ppm,listing.spacing],[2n,3n,0,3000,60]);
  assert.equal(await as(guest,'follow',pool,true),false);
  assert.equal(await as(alice,'follow',a,true),false);
  assert.equal(await as(bob,'follow',pool,true),true);
  assert.deepEqual(await user(recipient),[pool]);
  assert.equal(await as(bob,'remove_if_empty',pool),true);
  assert.deepEqual(await user(recipient),[]);
  await refresh(1);
  assert.equal((await meta()).dirty,false);

  await fund(f,1n,true);
  await fund(f,2n,false);
  for (const id of [3n,4n]) {
    await liquidity(f,id,1,{lower:-60,upper:60,desired0:1500n,desired1:1500n});
  }
  await race('refresh');
  const earlier = (await meta()).published.some;
  const before = await page(owner,earlier);
  assert.deepEqual(before.map(p=>p.id),[1n,2n]);
  assert.deepEqual(await page(owner,earlier,0n,1),[before[0]]);
  assert.deepEqual(await page(owner,earlier,1n),[before[1]]);
  assert.deepEqual(await page(owner,earlier,MAX),[]);
  assert.deepEqual(await user(owner),[pool]);
  assert.equal(await as(alice,'remove_if_empty',pool),false);
  assert.equal(await as(alice,'follow',pool,false),true);
  assert.deepEqual(await user(owner),[]);
  assert.deepEqual(await page(owner,earlier),before);
  assert.deepEqual((await f.desk('position',1n)).owner,owner);
  assert.equal(await as(alice,'follow',pool,true),true);

  // The staged first row names Alice. The transfer invalidates it.
  await refresh(1);
  assert.equal((await meta()).cursor,1n);
  await liquidity(f,5n,6,{position:1n,other:recipient});
  await refresh(1);
  const restarted = await meta();
  assert.equal(restarted.cursor,1n);
  assert.ok(restarted.records>earlier);
  assert.equal(restarted.dirty,true);
  assert.deepEqual(await page(owner,earlier),before);
  assert.deepEqual(await user(recipient),[]);
  await refresh(1);
  assert.equal((await meta()).cursor,2n);
  assert.deepEqual(await user(recipient),[]);
  await refresh(1);
  const revision = (await meta()).published.some;
  assert.equal(revision,restarted.records);
  assert.equal(await invoke('positions',pool,owner,earlier,0n,1),null);
  assert.deepEqual((await page(owner,revision)).map(p=>p.id),[2n]);
  assert.deepEqual((await page(recipient,revision)).map(p=>p.id),[1n]);
  assert.deepEqual(await user(recipient),[pool]);
  assert.deepEqual(await user(owner),[pool]);

  // A partial direct fill, then a smaller fill in the other direction.
  const x = await fill(f,6n,12000n,true,true);
  assert.ok(x.residual>0n);
  const y = await fill(f,7n,100n,false,false);
  const original = [await f.desk('balances'),await f.desk('metadata'),await f.desk('activity_status')];
  const expected = [{sequence:1n,fill:x},{sequence:2n,fill:y}].map(item=>Object.assign(Object.create(null),item));
  assert.equal(await invoke('ingest',pool,1),true);
  const behind = await meta();
  assert.equal(behind.dirty,true);
  assert.equal(behind.high_water,original[1].records);
  assert.equal(behind.published.some,revision);
  let t = await totals();
  assert.deepEqual([t.count,t.observed_count,t.saved],[1n,2n,0n]);
  assert.deepEqual(await invoke('pending',pool,null),expected.slice(0,1));
  assert.equal(await invoke('acknowledge',pool,2n),false);
  await race('ingest');
  assert.equal(await invoke('ingest',pool,8),true);
  t = await totals();
  assert.deepEqual([t.count,t.observed_count,t.saved],[2n,2n,0n]);
  assert.deepEqual([t.input0,t.input1,t.output0,t.output1,t.fees0,t.fees1],
    [x.effective,y.effective,y.gross,x.gross,x.swap_fee,y.swap_fee].map(v=>[v,0n]));
  assert.deepEqual(await invoke('pending',pool,optional(0)),[]);
  assert.deepEqual(await invoke('pending',pool,optional(255)),expected);
  assert.deepEqual(await invoke('activity',pool,MAX,100),[]);
  assert.equal(await invoke('acknowledge',pool,0n),false);
  assert.equal(await invoke('acknowledge',pool,2n),false);
  assert.equal(await invoke('acknowledge',pool,1n),true);
  assert.equal(await invoke('acknowledge',pool,1n),true);
  assert.deepEqual(await invoke('pending',pool,null),expected.slice(1));
  assert.deepEqual(await invoke('activity',pool,0n,100),expected);
  assert.deepEqual([await f.desk('balances'),await f.desk('metadata'),await f.desk('activity_status')],original);

  // Keep the new first position staged, the old complete snapshot visible,
  // and a second immutable fill pending across a same-image upgrade.
  await refresh(1);
  assert.equal(await as(bob,'follow',pool,false),true);
  const checkpoint = await meta();
  assert.equal(checkpoint.cursor,1n);
  assert.equal(checkpoint.dirty,true);
  return {pool,checkpoint,expected,totals:await totals()};
}

export async function verify({state:{pool,checkpoint,expected,totals},baseline,current,call}) {
  assert.deepEqual((await call(baseline,'metadata',pool)).some,checkpoint);
  assert.deepEqual((await call(current,'totals',pool)).some,totals);
  assert.deepEqual(await call(current,'get_user_pools',recipient),[]);
  assert.deepEqual(await call(current,'pending',pool,null),expected.slice(1));
  assert.equal(await call(current,'acknowledge',pool,1n),true);
  assert.equal(await call(current,'acknowledge',pool,2n),true);
  assert.equal(await call(current,'ingest',pool,1),true);
  assert.deepEqual(await call(current,'pending',pool,null),[]);
  assert.deepEqual(await call(current,'activity',pool,0n,100),expected);
  assert.equal(await call(current,'refresh',pool,8),true);
  const display = (await call(current,'metadata',pool)).some;
  assert.equal(display.dirty,false);
  assert.equal(display.positions,2n);
  assert.equal(display.published.some,checkpoint.records);
  const rows = (await call(current,'positions',pool,recipient,display.records,0n,1)).some;
  assert.deepEqual(rows.map(row=>row.id),[1n]);
  return 'The staged cursor, complete snapshot, visibility and fill receipts survived KEEP.';
}
