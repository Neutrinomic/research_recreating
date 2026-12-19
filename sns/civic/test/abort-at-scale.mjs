// No owner or operator has to return for the automatic refund. The timer
// closes a sale one atomic unit below its minimum and handles eight accepted
// buyers per wake. All amounts are local PocketIC balances.
import assert from 'node:assert/strict';
import {setup, UNIT} from './harness.mjs';
import {key, subaccount, submitBatch, transferBatch} from './launch.mjs';
export {args} from './harness.mjs';

export async function seed(ctx) {
  const count = 1000;
  const raised = BigInt(count) * UNIT;
  const {config:c, call, pic, buyers, outsider, balance, advance} = await setup(ctx,
    {count, min_raise:raised + 1n, cap:2n * raised, min_buyers:100n, max_bid:10n * UNIT});
  const read = (...args) => call('swap', outsider, ...args);
  const escrow = owner => subaccount('swap', owner);
  const batches = [];
  for (let i=0; i<count; i+=40) batches.push(buyers.slice(i,i+40));
  async function send(name, group) {
    const m = ctx.baseline.wire[name];
    const replies = await submitBatch(pic, group.map(sender => ({
      canisterId:c.swap, sender, method:m.methodName, payload:m.encodeRequest([]),
    })));
    return replies.map(bytes => {
      const row = m.decodeResponse(bytes);
      assert.ok('ok' in row, name + ' refused: ' + row.err);
      return row.ok;
    });
  }
  await read('open_sale');
  const credits = new Set(), debits = new Set(), executions = new Set(), operations = new Set();
  for (const group of batches) {
    const posts = await transferBatch(pic, group.map(owner =>
      [c.icp, owner, c.swap, escrow(owner), UNIT, c.icp_fee]));
    for (const block of posts) credits.add(block);
    for (const amount of await send('confirm_bid', group)) assert.equal(amount,UNIT);
  }
  assert.equal(credits.size,count);
  const open = await read('sale');
  assert.equal(open.buyers,BigInt(count));
  assert.equal(open.raised,c.min_raise-1n);
  const byKey = new Map(buyers.map(p => [key(p), p]));
  const width = 8;
  await pic.setTime(Number(c.closes)*1000);
  await pic.tick(6);
  assert.equal((await read('sale')).phase,'Aborted');
  for (let first = 0; first < count; first += width) {
    if (first !== 0) await advance(60n);
    // The timer selects booked rank. Confirmation order within each
    // ingress batch is independent of the test's principal order.
    let rows;
    for (let round = 0; round < 120; round++) {
      rows = await read('buyers_page', BigInt(first), width + 1);
      assert.equal(rows.length, Math.min(count - first, width + 1));
      if (rows.slice(0,width).every(r => r.refund_generation === 1n)) break;
      await pic.tick(4);
    }
    const group = rows.slice(0,width).map(row => {
      assert.equal(row.refund_generation,1n);
      assert.equal(row.accepted,UNIT);
      assert.equal(row.execution,null);
      const owner = byKey.get(key(row.owner));
      assert.ok(owner);
      assert.ok(byKey.delete(key(row.owner)));
      return owner;
    });
    const ids = await Promise.all(group.map(async owner =>
      (await read('refund_execution', owner)).some));
    for (const [i, id] of ids.entries()) {
      const owner = group[i];
      let row;
      for (let round=0; round<150; round++) {
        row = (await read('payment_status',id)).some;
        if (row.status!=='Pending') break;
        await pic.tick(4);
      }
      assert.equal(row.status,'Confirmed');
      assert.equal(row.id,id);
      const buyer = await read('buyer',owner);
      const receipt = (await read('payment',row.operation_id)).some;
      assert.equal(receipt.id,buyer.refund_operation.some);
      assert.equal(receipt.id,row.operation_id);
      assert.equal(receipt.gross,UNIT);
      assert.equal(receipt.fee,c.icp_fee);
      assert.equal(receipt.attempts,1);
      assert.equal(receipt.failed,false);
      assert.equal(receipt.block.some,row.block.some);
      assert.equal(key(receipt.ledger),key(c.icp));
      assert.equal(key(receipt.sender),key(c.swap));
      assert.equal(key(receipt.from),key(escrow(owner)));
      assert.equal(key(receipt.to),key(owner));
      assert.equal(receipt.sub.length,0);
      assert.equal(buyer.refund_pending,0n);
      assert.equal(buyer.last_refund,UNIT-c.icp_fee);
      assert.equal(buyer.refund_generation,1n);
      assert.equal(await balance(c.icp,c.swap,escrow(owner)),0n);
      assert.equal(await balance(c.icp,owner),50n*UNIT-2n*c.icp_fee);
      assert.ok(!credits.has(row.block.some));
      debits.add(row.block.some);
      executions.add(id);
      operations.add(row.operation_id);
    }
    if (first + width < count) {
      const next = byKey.get(key(rows[width].owner));
      assert.equal((await read('buyer', next)).refund_generation, 0n);
      assert.equal(await read('refund_execution', next), null);
      assert.equal(await balance(c.icp, c.swap, escrow(next)), UNIT);
    }
  }
  assert.equal(byKey.size, 0);
  assert.equal(await read('close_sale'),'Aborted');
  for (const group of batches) {
    await assert.rejects(call('swap',group[0],'refund'),/above fee|empty/);
  }
  await advance(60n);
  await pic.tick(6);
  for (const unique of [debits,executions,operations]) assert.equal(unique.size,count);
  for (const chain of [2,3]) assert.equal((await read('history_capacity',chain)).some.reserved,0n);
  assert.equal((await read('history_capacity',2)).some.written, 3n * BigInt(count) + 2n);
  assert.equal((await read('history_capacity',3)).some.written, 2n * BigInt(count));
  const final = await read('sale');
  const stats = await call('governance',outsider,'stats');
  assert.equal(final.phase,'Aborted');
  assert.equal(final.settled,0n);
  assert.equal(stats.live,false);
  assert.equal(stats.neurons,0n);
  assert.equal(await balance(c.icp,c.governance),0n);
  assert.equal(await balance(c.token,c.swap),c.pool);
  assert.equal(await balance(c.token,c.governance),c.reserve);
  const summary = {wasm:ctx.baseline.wasmSha256, phase:final.phase, accepted:count,
    shortfallE8s:String(c.min_raise-open.raised), refunds:debits.size, timerTurns:Math.ceil(count/width),
    returnedE8s:String(raised-BigInt(count)*c.icp_fee), refundFeesE8s:String(BigInt(count)*c.icp_fee),
    emptyEscrows:count, duplicateRequestsRefused:batches.length, live:stats.live};
  console.log('Abort verified', JSON.stringify(summary));
  return summary;
}
