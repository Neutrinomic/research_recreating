// Optional long run. A single owner uses every shared slot after 16 protected
// attempts. Only PocketIC time advances. All ledger failures come from the
// existing one-transfer refusal fixture, with no change to registry storage.
import assert from 'node:assert/strict';
import {IDL} from '@icp-sdk/core/candid';
import {Principal} from '@icp-sdk/core/principal';
import {advance, checkBlock, checkReceipt, exhaust, height, ordinary, pair,
  records, refused, status, withdrawal} from './exit.mjs';
export {args} from './wallet.mjs';

const SHARED = 5600, INDIVIDUAL = 16, DAY = 86400;
const DAY_NS = BigInt(DAY) * 1_000_000_000n;

async function usage({pic,sender,canisterId,baseline}) {
  const request = IDL.Record({canister_id:IDL.Principal});
  const response = IDL.Record({
    cycles:IDL.Nat, module_hash:IDL.Opt(IDL.Vec(IDL.Nat8)),
    memory_metrics:IDL.Record({wasm_memory_size:IDL.Nat,stable_memory_size:IDL.Nat}),
  });
  const result = await pic.updateCall({canisterId:Principal.managementCanister(),sender,
    method:'canister_status',targetSubnetId:await pic.getCanisterSubnetId(canisterId),
    arg:IDL.encode([request],[{canister_id:canisterId}])});
  const [{cycles,memory_metrics:m,module_hash:[hash]}] = IDL.decode([response],result);
  const wasm = Buffer.from(hash).toString('hex');
  assert.equal(wasm,baseline.wasmSha256);
  return {cycles,heap:m.wasm_memory_size,stable:m.stable_memory_size,wasm};
}

export async function seed(ctx) {
  const team = await pair(ctx);
  const {a,b,alice,bob,bank,govern} = team;
  const firstOwner = await exhaust(team,b);
  const secondOwner = await exhaust(team,a);
  const start = await records(b), ledger = await height(bank);
  const admissions = (await govern('metadata')).admissions;
  const initial = await usage(ctx);
  const wall = performance.now();
  const report = async (step,n) => {
    const current = await usage(ctx);
    const data = {step,sharedUsed:n,seconds:(performance.now()-wall)/1000,
      simulatedDays:(BigInt(Math.floor(await ctx.pic.getTime()))-launch)/86400000n,
      records:await records(b),admissions,revision:(await govern('revenue')).some.revision,
      registryCycles:initial.cycles-current.cycles,...current};
    console.log('EXIT_QUOTA '+JSON.stringify(data,(_,v)=>typeof v==='bigint'?String(v):v));
  };
  const launch = BigInt(Math.floor(await ctx.pic.getTime()));
  await advance(ctx.pic,61);
  const examples = [];
  for (let n=1; n<=INDIVIDUAL; n++) examples.push(await refused(ctx,team,n));
  assert.equal((await status(b)).protected,0);
  await report('protected',0);
  let anchor = examples.at(-1).row.resolved;
  for (let n=1; n<=SHARED; n++) {
    const s = await status(b), tx = withdrawal(s);
    assert.deepEqual([s.code,s.next_sequence,s.available,s.protected,s.shared,s.anchor,s.retry_after],
      [0,INDIVIDUAL+n,8n,0,SHARED+1-n,anchor,anchor+DAY_NS]);
    await bank.admin.set_fault(1);
    const row = await b(...tx);
    checkReceipt(row,tx,3);
    anchor = row.resolved;
    if (n === 1 || n % 500 === 0 || n === SHARED) {
      examples.push({tx,row});
      assert.equal(await records(b),start+2n*BigInt(INDIVIDUAL+n));
      assert.equal(await height(bank),ledger);
      assert.equal(await bank.balance(ctx.canisterId),16n);
      const peer = await status(a);
      assert.deepEqual([peer.code,peer.protected,peer.shared,peer.available],[0,16,SHARED-n,8n]);
      assert.equal((await govern('revenue')).some.revision,admissions+INDIVIDUAL+n);
      await report('shared',n);
    }
    await advance(ctx.pic,DAY+1);
  }
  const cap = await status(b);
  assert.deepEqual([cap.code,cap.available,cap.allowance,cap.shared,cap.next_sequence],
    [12,8n,0,0,SHARED+INDIVIDUAL+1]);
  assert.equal((await b(...withdrawal(cap))).code,12);
  for (const {tx,row} of examples) {
    assert.deepEqual(await b(...tx),row);
    assert.deepEqual(await b('exit_receipt',row.sequence),row);
  }
  assert.equal(await records(b),start+2n*BigInt(SHARED+INDIVIDUAL));
  assert.equal(await height(bank),ledger);
  const release = withdrawal(await status(a));
  const paid = await a(...release);
  checkReceipt(paid,release,2);
  assert.equal(paid.block.some,ledger);
  await checkBlock(ctx,bank,alice,paid,ledger,BigInt(SHARED+INDIVIDUAL+1));
  assert.deepEqual(await a(...release),paid);
  assert.deepEqual(await ordinary(b),firstOwner.history);
  assert.deepEqual(await ordinary(a),secondOwner.history);
  assert.equal((await govern('metadata')).admissions,admissions);
  const revenue = (await govern('revenue')).some;
  assert.deepEqual([revenue.free,revenue.revision,revenue.pending],[8n,admissions+SHARED+INDIVIDUAL+1,false]);
  assert.equal(await height(bank),ledger+1n);
  assert.equal(await records(b),start+2n*BigInt(SHARED+INDIVIDUAL+1));
  assert.deepEqual([await bank.balance(ctx.canisterId),await bank.balance(alice),await bank.balance(bob)],
    [8n,12n,0n]);
  await report('exhausted',SHARED);
}
