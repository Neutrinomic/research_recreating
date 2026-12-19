import assert from 'node:assert/strict';
import {alice} from './rehearse.mjs';
import {market, pulse, started} from './automation.mjs';
import {CANCEL, recover} from './position-payout.mjs';
export {args} from './chunked.mjs';

// Activated pools use Reactor. Lose one scheduled delivery, then recover
// the resulting payment separately when the ledger reply is unreadable.
export async function seed(ctx) {
  const f = await market(ctx, false);
  const {admin, desk, pic, pool, left, right, taker} = f;
  const first = await started(f);
  await admin('set_dispatch_paused', true);
  await pulse(pic, 13_000);
  assert.equal(await desk('active_worker'), first);
  assert.equal((await desk('order_result', 1n)).request, 0n);
  assert.equal(await right.balance(alice), 0n);
  await admin('set_dispatch_paused', false);
  await pic.tick(8);
  const second = await desk('active_worker');
  assert.ok(second > first);
  assert.equal(await desk('execute_order', first), false);
  assert.equal(await admin('execute_order', second), false);
  await right.fault(2);
  await pulse(pic);
  const exit = await desk('order_result', 1n);
  assert.deepEqual([exit.state, exit.position, exit.request], [3, 1n, 4n]);
  await recover({...f, canisterId: pool, token0: left, token1: right}, {
    asset: 1, id: exit.request, slot: 5, block: 2n, gross: 3044n, unseeded: true,
    wallet: Number(3044n - right.fee), vault: 3002, dust: 0,
  }, async () => {
    assert.equal(await desk('execute_order', first), false);
    assert.equal(await desk('execute_order', second), false);
    assert.notEqual(await desk('liquidity', f.command(5, CANCEL, {order: 1n})), 0);
    assert.deepEqual(await desk('order_result', 1n), exit);
    assert.equal((await taker('balances')).available1, 3n);
  });
  await pulse(pic, 90_000);
  assert.equal(await right.balance(alice), 3044n - right.fee);
  assert.equal((await right.history()).log_length, 3n);
  assert.equal((await desk('balances')).high, 4n);
  assert.equal(await desk('active_worker'), 0n);
}
