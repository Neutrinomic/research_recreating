import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {writeFile} from 'node:fs/promises';
import {IDL} from '@icp-sdk/core/candid';
import {Principal} from '@icp-sdk/core/principal';
import {setup, UNIT} from './harness.mjs';
import {key} from './launch.mjs';
import {checkClosedHistories} from './cert/history.mjs';
export {args} from './harness.mjs';

// Read as the current controller only at the two endpoints. Management
// updates drive rounds and would erase the intermediate observations.
async function image(pic, app, sender) {
  const reply = await pic.client.updateCall({
    canisterId: Principal.managementCanister(), effectivePrincipal: {canisterId: app},
    sender, method: 'canister_status',
    payload: new Uint8Array(IDL.encode([IDL.Record({canister_id: IDL.Principal})], [{canister_id: app}])),
  });
  const [result] = IDL.decode([IDL.Record({
    module_hash: IDL.Opt(IDL.Vec(IDL.Nat8)),
    settings: IDL.Record({
      compute_allocation: IDL.Nat, memory_allocation: IDL.Nat, freezing_threshold: IDL.Nat,
      reserved_cycles_limit: IDL.Nat, wasm_memory_limit: IDL.Nat,
    }),
  })], reply.body);
  return {hash: Array.from(result.module_hash[0]), settings: result.settings};
}

export async function seed(ctx) {
  const env = await setup(ctx, {count: 4});
  const {pic, config: c, buyers: [buyer], sender, outsider, app, call, transfer, balance, wasm} = env;
  const root = (...a) => call('root', outsider, ...a);
  const swap = (...a) => call('swap', outsider, ...a);
  const custody = async () => (await root('app_custody', app)).some;
  const controllers = async () => (await pic.getControllers(app)).map(key);
  const hash = Array.from(createHash('sha256').update(wasm).digest());
  const origins = (await root('custody_origins')).some;
  assert.equal(origins.length, 1);
  assert.equal(key(origins[0].app), key(app));
  assert.deepEqual(origins[0].wasm_hash, hash);
  const owners = origins[0].controllers.map(key);
  assert.deepEqual(owners, [key(sender)]);
  assert.notEqual(key(c.root), key(sender));
  const secured = await custody();
  assert.equal(secured.status, 'Secured');
  assert.equal(secured.execution, null);
  assert.equal(typeof secured.original_changes.some, 'bigint');
  assert.deepEqual(await controllers(), [key(c.root)]);
  const before = await image(pic, app, c.root);
  assert.deepEqual(before.hash, hash);

  const id = Buffer.from(app.toUint8Array()).readBigUInt64BE();
  const events = [[8,id,0], [9,id,0], [10,0n,0], [14,id,1], [15,id,-1]];
  async function history(length) {
    const {written,reserved} = (await root('history_capacity', 5)).some;
    const page = await root('history_page', 5, 0n, 16);
    assert.equal(written, BigInt(length));
    assert.equal(page.log_length, written);
    const rows = page.blocks.map(({block}) => {
      const body = Buffer.from(block.disclosure.value.payload);
      assert.equal(body[4], 5);
      return [body[5], body.readBigUInt64BE(6), body.readInt32BE(14)];
    });
    assert.deepEqual(rows, events.slice(0, length));
    return {records: Number(written), reserved: Number(reserved),
      started: rows.some(([tag]) => tag === 14), finished: rows.some(([tag]) => tag === 15)};
  }

  await swap('open_sale');
  const funds = await balance(c.icp, buyer);
  const sub = await swap('deposit_subaccount', buyer);
  await transfer(c.icp, buyer, c.swap, sub, UNIT);
  assert.equal(await call('swap', buyer, 'confirm_bid'), UNIT);
  await assert.rejects(root('resume_return', app), /resume_return refused/);
  assert.deepEqual(await custody(), secured);
  assert.deepEqual(await controllers(), [key(c.root)]);
  await history(2);

  // Drive the actual timer and read only public facts during the return.
  // The graph maps these facts to one compatible path. There is no API
  // exposing in-flight handler calls or the private Inspect decision.
  const checkpoints = [];
  let execution;
  await pic.setTime(Number(c.closes) * 1000);
  for (let tick = 0; tick < 240; tick++) {
    if (tick && tick % 60 === 0) await pic.advanceTime(61_000);
    await pic.tick();
    const row = await custody();
    const actual = await controllers();
    assert.equal(key(row.app), key(app));
    assert.deepEqual(row.original_changes, secured.original_changes);
    if (row.status === 'Secured') {
      assert.deepEqual(row, secured);
      assert.deepEqual(actual, [key(c.root)]);
      continue;
    }
    assert.ok(['Returning', 'Returned'].includes(row.status), row.status);
    execution ??= row.execution.some;
    assert.equal(typeof execution, 'bigint');
    assert.equal(row.execution.some, execution);
    const rootHeld = actual.length === 1 && actual[0] === key(c.root);
    if (!rootHeld) assert.deepEqual(actual, owners);
    const returned = row.status === 'Returned';
    const step = returned ? 'Returned' : rootHeld ? 'Reserved' : 'Transferred';
    if (checkpoints.at(-1)?.step === step) continue;
    const log = await history(returned ? 5 : 4);
    assert.equal(log.reserved, returned ? 0 : 1);
    assert.equal(log.finished, returned);
    const aborted = (await swap('sale')).phase === 'Aborted';
    assert.ok(aborted);
    const count = await env.counter();
    assert.equal(count, 7);
    checkpoints.push({step, execution: String(execution), aborted, rootHeld,
      restored: actual.length === 1 && actual[0] === owners[0], returned, count, ...log});
    if (returned) break;
  }
  assert.deepEqual(checkpoints.map(o => o.step), ['Reserved', 'Transferred', 'Returned']);
  assert.deepEqual(await controllers(), owners);
  assert.deepEqual(await image(pic, app, sender), before);
  const final = await custody();
  await root('resume_return', app);
  assert.deepEqual(await custody(), final);
  assert.deepEqual((await root('custody_origins')).some, origins);
  await pic.tick(40);
  assert.deepEqual(await controllers(), owners);
  assert.equal((await history(5)).reserved, 0);
  assert.equal(await balance(c.icp, buyer), funds - 2n * c.icp_fee);
  assert.equal(await balance(c.icp, c.swap, sub), 0n);
  assert.equal(await balance(c.icp, c.governance), 0n);
  await checkClosedHistories(env, ctx.baseline, [['root',5], ['swap',2], ['swap',3]]);
  if (process.env.CDK_RSX_OBSERVATIONS) {
    await writeFile(process.env.CDK_RSX_OBSERVATIONS, JSON.stringify({
      workflow: 'civic.return_app', version: 1, execution: String(execution), checkpoints,
    }), {flag: 'wx'});
  }
  return {execution};
}
