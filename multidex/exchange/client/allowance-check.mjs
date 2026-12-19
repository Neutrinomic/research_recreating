// Installed browser regression. Alice's independent wallet changes a grant
// while the desk is showing the old confirmation.
import assert from 'node:assert/strict';
import {alice, bo, memo, nowNs, spender} from '../test/ledgers.mjs';
import {display} from './amounts.mjs';

export async function verifyAllowance({ctx, desk, page, click, fill, select, read, confirm, ready}) {
  const {baseline, canisterId, pic} = ctx;
  const [usd] = desk.peers;
  const {asset, unit, fee, decimals, symbol} = usd;
  const key = 9_007_199_254_741_015n, id = String(key);
  const amount = unit + 1n, grant = amount + fee;
  const expires = await nowNs(pic) + 600_000_000_000n;
  const user = (...args) => ctx.callAs(alice, baseline, ...args);
  const status = () => user('transfer_status', key);
  const wallet = async () => (await user('wallet')).assets[asset];
  const live = () => usd.allowance(alice, key);
  const initial = await wallet(), external = await usd.balance(alice);
  const reserve = await usd.reserve(), supply = await usd.actor.icrc1_total_supply();
  const first = (await usd.blocks()).length;
  const text = n => display(n, decimals) + ' ' + symbol;
  const lookup = async () => {
    await fill('requestKey', id);
    await click('findReceipt');
    await ready();
  };
  const inspect = async () => {
    await click('checkAllowance');
    await ready();
    assert.ok((await read('allowanceInfo')).includes(text(grant)));
    assert.ok(await page.locator('#revokeAllowance').isVisible());
  };
  const review = async () => {
    await click('revokeAllowance');
    const terms = await read('terms');
    for (const value of [id, alice.toText(), canisterId.toText(), usd.canisterId.toText(),
      key.toString(16).padStart(64, '0'), text(grant), text(fee)]) {
      assert.ok(terms.includes(value), 'Missing revocation term ' + value);
    }
  };
  const submit = async () => {
    const [reply] = await Promise.all([
      page.waitForResponse(r => {
        if (r.request().method() !== 'POST') return false;
        const request = r.request().postDataJSON();
        return request.key === id && request.expected === String(grant);
      }),
      confirm(),
    ]);
    assert.equal(reply.request().postDataJSON().user, 'Alice');
    return {item: reply.request().postDataJSON(), result: await reply.json()};
  };

  assert.equal((await status()).status, 0);
  assert.equal(await user('prepare_pull', asset, amount, key, expires), 0);
  await usd.approve(alice, amount, key, expires);
  assert.equal(await user('cancel_transfer', key), 0);
  const cancelled = await status();
  assert.deepEqual([cancelled.kind, cancelled.status, cancelled.attempts], [1, 6, 0]);
  const unchanged = async (count, allowance) => {
    assert.deepEqual(await status(), cancelled);
    assert.deepEqual(await wallet(), initial);
    assert.equal(await usd.reserve(), reserve);
    assert.equal(await usd.balance(alice), external - BigInt(count) * fee);
    assert.equal(await usd.actor.icrc1_total_supply(), supply - BigInt(count) * fee);
    assert.equal((await live()).allowance, allowance);
    assert.equal((await usd.allowance(bo, key)).allowance, 0n);
    const blocks = (await usd.blocks()).slice(first);
    assert.equal(blocks.length, count);
    for (const {block} of blocks) {
      const tx = new Map(new Map(block.Map).get('tx').Map);
      assert.equal(tx.get('op').Text, 'approve');
      assert.equal(tx.get('fee').Nat, fee);
    }
  };

  await select('user', 'Alice');
  await select('token', String(asset));
  await lookup();
  await inspect();
  await review();
  await click('back');
  await unchanged(1, grant);
  await select('user', 'Bo');
  await lookup();
  assert.match(await read('status'), /No matching receipt/);
  assert.ok(await page.locator('#checkAllowance').isHidden());
  assert.ok(await page.locator('#revokeAllowance').isHidden());
  await select('user', 'Alice');
  await lookup();
  await inspect();
  await review();

  const payer = usd.as(alice);
  const change = async (from, to, nonce) => {
    const reply = await payer.icrc2_approve({
      from_subaccount: [], spender: spender(canisterId, key), fee: [fee],
      amount: to, expected_allowance: [from], expires_at: [expires],
      created_at_time: [await nowNs(pic)], memo: [memo(nonce)],
    });
    assert.ok('Ok' in reply);
  };
  // Only the two independent wallet edits should be charged before Alice
  // reviews the restored grant. The stale confirmation must cost nothing.
  await change(grant, grant - 1n, key + 1n);
  const stale = await submit();
  assert.equal(stale.result.code, 10);
  await unchanged(2, grant - 1n);
  await change(grant - 1n, grant, key + 2n);
  await lookup();
  await inspect();
  await review();
  await unchanged(3, grant);

  const {item, result} = await submit();
  assert.equal(result.code, 0);
  assert.equal(result.allowance, '0');
  await unchanged(4, 0n);
  // Replaying the desk request against zero cannot charge another fee.
  await desk.run(item);
  await lookup();
  await click('checkAllowance');
  await ready();
  const revoke = page.locator('#revokeAllowance');
  assert.ok(await revoke.isHidden() || await revoke.isDisabled());
  await unchanged(4, 0n);
}
