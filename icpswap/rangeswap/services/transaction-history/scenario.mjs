// Local PocketIC. All data is synthetic. The host drives the verified
// receiver, while the history helper receives only three local methods.
import assert from 'node:assert/strict';
import {createHash, randomBytes} from 'node:crypto';
import {mkdtempSync, realpathSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {inspect} from 'node:util';
import {transactionReceiver} from '../transaction-receiver/receiver.mjs';
import {flow} from '../../test/transactions/matrix-flow.mjs';
import {alice} from '../../test/rehearse.mjs';
import {transactionHistory} from './history.mjs';
export {args} from '../../test/chunked.mjs';

export async function exercise(ctx, f, legacy) {
  const {pic, canisterId, sender} = ctx;
  const image = legacy ? ctx.current : ctx.baseline;
  const network = createHash('sha256')
    .update(new Uint8Array(await pic.getPubKey(await pic.getCanisterSubnetId(canisterId))))
    .digest('hex');
  const wasm = image.wasmSha256;
  const identity = {network, wasm, controller: sender, pool: canisterId, creation: f.creation,
    ledgers: f.ledgers.map(l => l.id)};
  let lose = true, calls = 0;
  const actor = {network, wasm, principal: sender, canisterId, wire: image.wire,
    async update(method, arg) {
      calls++;
      const reply = await pic.updateCall({sender, canisterId, method, arg});
      if (lose && method === 'delete_synced_data') {
        assert.equal(image.wire[method].decodeResponse(reply), true);
        lose = false;
        throw Error('Simulated lost acknowledgement');
      }
      return reply;
    }};
  const held = mkdtempSync(join(realpathSync(tmpdir()), 'local-history-'));
  const key = randomBytes(32);
  const connect = create => transactionReceiver({path: join(held, 'rows.db'), key, create, identity, actor});
  const readOnly = ({status, page, lookup}) => transactionHistory({status, page, lookup});
  let receiver;
  try {
    receiver = connect(true);
    let view = readOnly(receiver);
    assert.equal(view.progress().code, 'local');
    assert.equal(calls, 0);
    if (legacy) {
      assert.equal(view.progress(await receiver.sync()).code, 'prepare');
      assert.equal((await receiver.prepare()).unscanned, 0);
    }
    await ctx.call(image, 'set_dispatch_paused', true);
    const paused = view.progress(await receiver.sync(8));
    assert.equal(paused.code, 'paused');
    assert.equal(paused.local.awaitingConfirmation, 8);
    await ctx.call(image, 'set_dispatch_paused', false);
    await assert.rejects(receiver.sync(), /Simulated lost acknowledgement/);
    receiver.close();
    receiver = connect(false);
    view = readOnly(receiver);
    assert.equal(view.progress().code, 'reconcile');
    assert.equal(view.lookup(1).row.payments[0].block, 0n);
    assert.equal(view.lookup(1).row.acknowledgement, 'Saved, awaiting confirmation');
    const resumed = view.progress(await receiver.sync());
    assert.equal(resumed.code, 'copying');
    assert.equal(resumed.local.confirmed, 8);
    assert.equal(resumed.source.acknowledged, 8);
    const complete = view.progress(await receiver.sync());
    assert.equal(complete.code, 'poll');
    assert.equal(complete.local.confirmed, f.completed.length);
    assert.ok(complete.source.pending > 0);
    const last = await receiver.sync();
    const before = calls;
    const caught = view.progress(last);
    assert.equal(caught.code, 'caught_up');
    assert.equal(caught.source.pending, 0);

    const full = view.page({limit: 100});
    assert.equal(full.rows.length, f.completed.length);
    assert.equal(view.lookup(3).row.sequence, legacy ? 3 : 7);
    assert.ok(full.rows.every(r => (r.marketTick === null) === legacy));
    assert.ok(full.rows.every(r => r.acknowledgement === 'Confirmed by this receiver'));
    const payments = full.rows.flatMap(r => r.payments);
    assert.ok(payments.some(l => l.status === 'Funding refused' && !l.kept));
    assert.ok(payments.some(l => l.status === 'Kept in pool' && l.kept === l.quotedFee));
    assert.ok(payments.some(l => l.status === 'Kept in pool' && l.kept > l.quotedFee));
    assert.ok(payments.some(l => l.feeRefusals && l.status === 'Paid'));
    assert.ok(full.rows.some(r => r.operation === 'Automatic order exit' && r.position.order.status === 'Filled'));
    assert.ok(full.rows.some(r => r.swap?.delivery === 'Pool balance' && !r.payments.length));
    const lp = view.page({position: 1n, limit: 100});
    const transfer = lp.rows.find(r => r.operation === 'Transfer position');
    assert.ok(transfer && transfer.position.recipient && transfer.actor !== transfer.position.recipient);
    assert.equal(transfer.ownerAtDecision, legacy ? null : alice.toText());
    assert.equal(transfer.position.detail === null, legacy);
    const owner = view.page({owner: alice, position: 1n, limit: 100});
    assert.equal(owner.rows.some(r => r.transaction === transfer.transaction), !legacy);
    assert.equal(owner.unknownOwners > 0, legacy);
    assert.equal(inspect(full), '[Private RangeSwap history]');
    assert.equal(JSON.stringify(transfer.position), '"[Private RangeSwap history]"');
    assert.equal(view.lookup(999).code, 'missing');
    assert.equal(calls, before);
    return 'Verified private, local progress and history for ' + full.rows.length + ' records.';
  } finally {
    receiver?.close();
    key.fill(0);
    rmSync(held, {recursive: true});
  }
}

export async function seed(ctx) {
  return exercise(ctx, await flow(ctx), false);
}
