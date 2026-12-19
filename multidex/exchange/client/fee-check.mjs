// Simulate a changed or unavailable fee quote at the wallet bridge. Only the
// JavaScript getter is replaced. The installed ledger keeps its original fee.
import assert from 'node:assert/strict';
import {alice} from '../test/ledgers.mjs';

export async function verifyFee({ctx, desk, page, click, fill, select, read, confirm, ready, calls}) {
  const [usd] = desk.peers;
  const {asset, unit, fee, actor} = usd;
  const user = (...args) => ctx.callAs(alice, ctx.baseline, ...args);
  const cash = async () => (await user('wallet')).assets[asset];
  const before = await cash(), history = await user('my_transfers');
  const external = await usd.balance(alice), reserve = await usd.reserve();
  const supply = await actor.icrc1_total_supply(), blocks = await usd.blocks();
  assert.ok(before.free >= unit + fee && external >= unit + 2n * fee);
  assert.equal(await actor.icrc1_fee(), fee);
  await select('user', 'Alice');
  await select('token', String(asset));
  await click('refresh');
  await ready();

  async function reject(type, fault) {
    await click(type === 'withdraw' ? 'withdraw' : 'deposit');
    if (type !== 'withdraw') await select('method', type === 'push' ? 'push' : 'pull');
    await fill('amount', '1');
    await click('reviewTransfer');
    assert.ok(await page.locator('#review').isVisible());
    const start = calls.length;
    const originalFee = actor.icrc1_fee, originalBalance = usd.balance;
    const ownFee = Object.hasOwn(actor, 'icrc1_fee');
    let quotes = 0, balances = 0, result;
    actor.icrc1_fee = async () => {
      quotes++;
      if (fault === 'unavailable') throw Error('Simulated unavailable wallet quote');
      if (fault === 'drift') return fee + 1n;
      return originalFee.call(actor);
    };
    usd.balance = async who => {
      // The wallet can change after review. Leave just one atom too little
      // to cover the principal plus every fee. The next read is genuine.
      balances++;
      if (fault === 'short' && balances === 1) {
        return unit + (type === 'deposit' ? 2n * fee : fee) - 1n;
      }
      return originalBalance(who);
    };
    try {
      const [reply] = await Promise.all([
        page.waitForResponse(r => r.request().method() === 'POST' &&
          r.request().postDataJSON().type === type),
        confirm(),
      ]);
      result = await reply.json();
    } finally {
      if (ownFee) actor.icrc1_fee = originalFee;
      else delete actor.icrc1_fee;
      usd.balance = originalBalance;
    }

    assert.equal(quotes, 1);
    assert.ok(balances >= (fault === 'short' ? 2 : 1), 'Rejected request must invalidate the wallet cache');

    assert.match(await read('status'), fault === 'short' ? /insufficient/i : /fee/i);
    assert.ok(await page.locator('#recovery').isHidden());
    assert.ok(await page.locator('#reviewTransfer').isEnabled());
    const attempts = calls.slice(start).filter(item => item.type === type);
    assert.equal(attempts.length, 1);
    // Withdrawal recovery binds even a refused preparation to the
    // installation and caller. A refusal must echo the reviewed request.
    const expected = {code: fault === 'short' ? 6 : 19};
    if (type === 'withdraw' && desk.stageReplacement)
      Object.assign(expected, {request: attempts[0], exchange: ctx.canisterId.toText(), principal: alice.toText()});
    assert.deepEqual(result, expected);
    const key = BigInt(attempts[0].key);
    assert.equal((await user('transfer_status', key)).status, 0);
    assert.deepEqual(await user('my_transfers'), history);
    assert.deepEqual(await cash(), before);
    assert.equal(await actor.icrc1_fee(), fee);
    assert.equal((await usd.allowance(alice, key)).allowance, 0n);
    assert.equal(await usd.balance(alice), external);
    assert.equal(await usd.reserve(), reserve);
    assert.equal(await actor.icrc1_total_supply(), supply);
    assert.deepEqual(await usd.blocks(), blocks);
  }

  for (const type of ['deposit', 'push', 'withdraw']) await reject(type, 'drift');
  await reject('deposit', 'unavailable');
  for (const type of ['push', 'deposit']) await reject(type, 'short');
}
