import assert from 'node:assert/strict';
import {bob, setup} from './rehearse.mjs';
import {CANCEL, CLAIM, change, instruction, place, recover, select, trade, units} from './position-payout.mjs';
export {args} from './chunked.mjs';

// Selection alone cannot burn a position. A reversal restores the resting
// order. Cancellation pays token1 while one atom of token0 remains available.
export async function seed(ctx) {
  const f = await setup(ctx);
  const {admin, desk, token1} = f;
  await place(f, true);
  await trade(f, 2, false, 4540n, 4501n, 120);
  assert.equal((await desk('position', 1n)).state, 1);
  assert.equal(await admin('begin_order'), 0n);
  const claim = await change(f, 4, CLAIM, {});
  assert.equal(claim.refund.gross, 4n);
  await trade(f, 3, false, 1522n, 1493n, 180);
  const worker = await select(f);
  await trade(f, 4, true, 3n, 2n, 179);
  assert.equal(await admin('execute_order', worker), true);
  const p = await desk('position', 1n);
  assert.deepEqual([p.state, p.order, units(p.liquidity), p.principal0, p.principal1, p.income1],
    [1, 1n, 503033n, 1n, 3034n, 4n]);
  assert.equal((await desk('order_result', 1n)).request, 0n);
  const cancel = instruction(f, 5, CANCEL, {order: 1n, minimum1: 3038n});
  assert.notEqual(await f.as(bob)('liquidity', cancel), 0);
  assert.notEqual(await desk('liquidity', {...cancel, minimum1: 3039n}), 0);
  await token1.fault(2);
  assert.equal(await desk('liquidity', cancel), 0);
  const exit = await desk('order_result', 1n);
  assert.deepEqual([exit.state, exit.position, exit.request], [4, 1n, 5n]);
  await recover(f, {
    asset: 1, id: exit.request, slot: 8, block: 3n, gross: 3038n, wallet: 3036, vault: 6016, dust: 1,
  }, async () => {
    assert.equal(await admin('execute_order', worker), false);
    assert.equal(await desk('liquidity', cancel), 0);
    assert.notEqual(await desk('liquidity', {...cancel, id: 6n}), 0);
    assert.deepEqual(await desk('order_result', 1n), exit);
  });
}
