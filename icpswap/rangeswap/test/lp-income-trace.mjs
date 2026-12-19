import assert from 'node:assert/strict';
import {alice, bob, named, setup, waitFor} from './rehearse.mjs';
import {MINT, CLAIM, change, deposit, instruction, recover, trade} from './position-payout.mjs';
export {args} from './chunked.mjs';

// A transfer grants the entire position and its uncollected fees. A delegate
// may transfer but cannot collect. The original owner keeps the increase dust.
export async function seed(ctx) {
  const f = await setup(ctx);
  const {as, desk, token0} = f;
  const INCREASE = 2, APPROVE = 5, TRANSFER = 6;
  const delegate = named('delegate'), recipient = named('recipient');
  const current = as(recipient);
  await deposit(f, alice, 0, 3000n);
  await deposit(f, alice, 1, 3003n, 2);
  await change(f, 3, MINT, {lower: -60, upper: 60, desired0: 1500n, desired1: 1500n});
  const increase = await change(f, 4, INCREASE, {desired0: 1500n, desired1: 1503n, liquidity: [500775n]});
  assert.deepEqual([increase.refund.state, increase.refund.gross], [6, 3n]);
  await deposit(f, bob, 0, 7000n);
  await trade(f, 2, true, 6033n, 5995n, -61);
  const owed = await desk('position', 1n);
  assert.equal(owed.income0, 8n);
  await change(f, 5, APPROVE, {other: delegate.toUint8Array()});
  const version = (await desk('position', 1n)).approval_version;
  const move = instruction(f, 1, TRANSFER, {other: recipient.toUint8Array(), order: version});
  const claim = instruction(f, 1, CLAIM, {minimum0: 8n});
  assert.notEqual(await as(delegate)('liquidity', claim), 0);
  assert.equal(await as(delegate)('liquidity', move), 0);
  const transferred = await current('position', 1n);
  assert.deepEqual(transferred.owner, recipient.toUint8Array());
  assert.equal(transferred.income0, owed.income0);
  assert.notEqual(await desk('liquidity', {...claim, id: 6n}), 0);
  await token0.fault(2);
  assert.equal(await current('liquidity', claim), 0);
  await recover({...f, desk: current}, {
    asset: 0, id: claim.id, slot: 8, block: 4n, gross: 8n, wallet: 6, vault: 12988, dust: 0,
    owner: recipient, remains: true,
  }, async () => {
    assert.equal(await current('liquidity', claim), 0);
    assert.equal((await current('pool_terms')).protocol0, 1n);
    assert.equal((await desk('balances')).available1, 3n);
    assert.equal(await token0.balance(alice), 0n);
    assert.equal(await token0.balance(delegate), 0n);
  });
  assert.equal(await current('liquidity', instruction(f, 2, CLAIM, {})), 0);
  const again = await waitFor(f.pic, current, 2n);
  assert.equal(again.output.gross, 0n);
  assert.equal((await token0.history()).log_length, 5n);
  assert.equal((await current('pool_terms')).protocol0, 1n);
}
