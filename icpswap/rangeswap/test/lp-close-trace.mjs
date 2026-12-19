import assert from 'node:assert/strict';
import {alice, bob, setup} from './rehearse.mjs';
import {MINT, REDUCE, change, deposit, instruction, recover, trade, units} from './position-payout.mjs';
export {args} from './chunked.mjs';

// The seed and LP have equal liquidity on adjacent sides of tick 60.
// Verify gross, signed net and active liquidity on both sides of the crossing.
export async function seed(ctx) {
  const f = await setup(ctx);
  const {desk, token0} = f;
  await deposit(f, alice, 0, 6000n);
  await change(f, 2, MINT, {lower: 60, upper: 180, desired0: 6000n});
  assert.equal(units((await desk('position', 1n)).liquidity), 1006066n);
  const partial = await change(f, 3, REDUCE, {liquidity: [6066n]});
  assert.equal(partial.output.gross, 36n);
  const joined = async () => {
    const ticks = await desk('ticks', -887273, 32);
    assert.deepEqual(ticks.map(t => [t.id, units(t.gross), units(t.net) * (t.negative ? -1n : 1n)]),
      [[-60, 1000000n, 1000000n], [60, 2000000n, 0n], [180, 1000000n, -1000000n]]);
    assert.equal(units((await desk('position', 1n)).liquidity), 1000000n);
    assert.equal(units((await desk('pool_terms')).active), 1000000n);
  };
  await joined();
  await deposit(f, bob, 1, 3015n);
  await trade(f, 2, false, 3015n, 2995n, 60);
  await joined();
  const close = instruction(f, 4, REDUCE, {liquidity: [1000000n], minimum0: 5963n});
  assert.notEqual(await f.as(bob)('liquidity', close), 0);
  assert.notEqual(await desk('liquidity', {...close, minimum0: 5964n}), 0);
  await joined();
  await token0.fault(2);
  assert.equal(await desk('liquidity', close), 0);
  await recover(f, {
    asset: 0, id: close.id, slot: 5, block: 3n, gross: 5963n, wallet: 5995, vault: 2997, dust: 0,
  }, async () => {
    assert.equal(await desk('liquidity', close), 0);
    assert.equal(await desk('liquidity', {...close, minimum0: 0n}), 2);
    assert.notEqual(await desk('liquidity', {...close, id: 5n}), 0);
  });
}
