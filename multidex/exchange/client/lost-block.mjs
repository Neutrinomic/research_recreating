// The wallet has a real payment receipt, but the desk has no record of
// dispatch. Verification must use the owner's ticket without paying again.
import assert from 'node:assert/strict';
import {account, alice, bo, cy, checkReceipt, memo, nowNs} from '../test/ledgers.mjs';

export async function verifyLostBlock({ctx, desk, page, click, fill, select, read, confirm, ready}) {
  const {baseline, canisterId, pic} = ctx;
  const [usd, btc] = desk.peers;
  const funded = async p => await p.balance(cy) >= p.unit / 100n + 1n + p.fee;
  const peer = await funded(btc) ? btc : await funded(usd) ? usd : undefined;
  const [owner, user, ledger] = peer ? [cy, 'Cy', peer] : [alice, 'Alice', btc];
  const {asset, fee} = ledger;
  const amount = ledger.unit / 100n + 1n;
  const key = 9_007_199_254_740_993n; // Preserve every digit across the browser boundary.
  const id = String(key);
  const as = (who, ...args) => ctx.callAs(who, baseline, ...args);
  const status = () => as(owner, 'transfer_status', key);
  const balance = async who => (await as(who, 'wallet')).assets[asset];
  const before = await balance(owner), outsider = await balance(bo);
  const external = await ledger.balance(owner), reserve = await ledger.reserve();
  const supply = await ledger.actor.icrc1_total_supply();
  assert.ok(external >= amount + fee);
  assert.equal((await status()).status, 0);
  const expires = await nowNs(pic) + 60_000_000_000n;
  assert.equal(await as(owner, 'prepare_push', asset, amount, key, expires), 0);
  const ticket = await status();
  assert.deepEqual([ticket.kind, ticket.status, ticket.amount, ticket.asset], [3, 1, amount, asset]);
  const payment = await ledger.as(owner).icrc1_transfer({
    from_subaccount: [], to: account(canisterId), amount, fee: [fee],
    memo: [memo(key)], created_at_time: [ticket.created],
  });
  assert.ok('Ok' in payment);
  const block = payment.Ok;
  assert.ok(block > 0n);
  await checkReceipt(ledger, block, {from: owner, to: canisterId, amount, key, created: ticket.created});
  const history = await ledger.blocks();
  assert.equal((await desk.run({type: 'status', user, key: id})).entry, undefined);

  async function checkFunds(credit) {
    const row = await balance(owner);
    assert.deepEqual([row.free, row.held, row.locked], [before.free + credit, before.held, before.locked]);
    assert.deepEqual(await balance(bo), outsider);
    assert.equal(await ledger.balance(owner), external - amount - fee);
    assert.equal(await ledger.reserve(), reserve + amount);
    assert.equal(await ledger.actor.icrc1_total_supply(), supply - fee);
    assert.deepEqual(await ledger.blocks(), history);
  }
  async function lookup() {
    await fill('requestKey', id);
    await click('findReceipt');
    await ready();
  }
  async function verify(index, code) {
    assert.ok(await page.locator('#abort').isHidden());
    assert.ok(await page.locator('#recover').isHidden());
    assert.ok(await page.locator('#reviewTransfer').isDisabled());
    assert.equal(await read('reconcile'), 'Verify ledger block');
    await click('reconcile');
    assert.ok(await page.locator('#block').isEditable());
    assert.ok((await read('terms')).includes(id));
    await fill('block', String(index));
    const [response] = await Promise.all([
      page.waitForResponse(r => r.request().method() === 'POST' &&
        r.request().postDataJSON()?.type === 'reconcile'),
      confirm(),
    ]);
    assert.deepEqual(response.request().postDataJSON(), {
      type: 'reconcile', user, key: id, block: String(index),
    });
    assert.equal((await response.json()).code, code);
  }

  await select('user', user);
  await select('token', String(asset));
  await lookup();
  assert.ok((await read('pending')).includes(id));
  await verify(0n, 15); // A real mint block, unrelated to this payment.
  assert.doesNotMatch(await read('status'), /Deposit confirmed/);
  assert.deepEqual(await status(), ticket);
  await checkFunds(0n);

  // Changing identity must clear the pending view. Knowledge of the key
  // and correct block grants no access to the owner's credit.
  await select('user', 'Bo');
  await lookup();
  assert.match(await read('status'), /No matching receipt/);
  assert.ok(await page.locator('#recovery').isHidden());
  assert.ok(!(await read('receipts')).includes(id));
  assert.equal(await as(bo, 'claim_push', asset, amount, key, block), 15);
  assert.deepEqual(await status(), ticket);
  await pic.advanceTime(61_000);
  await pic.tick();
  assert.ok(await nowNs(pic) > expires);
  await select('user', user);
  await lookup();
  await verify(block, 0);
  assert.match(await read('status'), /Deposit confirmed/);
  assert.ok((await read('status')).includes('Ledger block ' + block));
  assert.ok(await page.locator('#recovery').isHidden());
  assert.deepEqual({...await status()}, {...ticket, status: 4, block});
  await checkFunds(amount);

  const replay = await desk.run({type: 'reconcile', user, key: id, block: String(block)});
  assert.deepEqual([replay.code, replay.tx.status, replay.tx.block], [0, 4, block]);
  await lookup();
  assert.match(await read('status'), /Deposit confirmed/);
  assert.ok(await page.locator('#recovery').isHidden());
  await checkFunds(amount);
}
