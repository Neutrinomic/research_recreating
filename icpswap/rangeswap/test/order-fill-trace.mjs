import assert from 'node:assert/strict';
import {setup} from './rehearse.mjs';
import {CANCEL, instruction, place, recover, select, trade} from './position-payout.mjs';
export {args} from './chunked.mjs';

// Below the lower boundary, two workers race for the same converted ID.
// Only the current generation can burn and publish the payment.
export async function seed(ctx) {
  const f = await setup(ctx);
  const {admin, desk, token0} = f;
  await place(f, false);
  await trade(f, 2, true, 6062n, 5994n, -181);
  const first = await select(f);
  assert.equal(await admin('begin_order'), 0n);
  await f.pic.advanceTime(13_000);
  const second = await admin('begin_order');
  assert.ok(second > first);
  assert.equal(await admin('execute_order', first), false);
  assert.equal((await desk('position', 1n)).state, 5);
  await token0.fault(2);
  assert.equal(await admin('execute_order', second), true);
  const exit = await desk('order_result', 1n);
  assert.deepEqual([exit.state, exit.position, exit.request], [3, 1n, 4n]);
  await recover(f, {
    asset: 0, id: exit.request, slot: 5, block: 2n, gross: 3044n, wallet: 3042, vault: 6014, dust: 0,
  }, async () => {
    assert.equal(await admin('execute_order', first), false);
    assert.equal(await admin('execute_order', second), false);
    assert.notEqual(await desk('liquidity', instruction(f, 5, CANCEL, {order: 1n})), 0);
    assert.deepEqual(await desk('order_result', 1n), exit);
  });
}
