// The first payout loses its ledger call. Recover the exchange's own
// instruction after losing all browser state and explicitly retry it once.
import assert from 'node:assert/strict';
import {alice, checkReceipt} from '../test/ledgers.mjs';
import {display} from './amounts.mjs';

export async function verifyRetry({ctx, desk, page, click, fill, select, read, confirm, ready, calls, stop}) {
  const [usd] = desk.peers;
  const {asset, unit, fee, decimals, symbol} = usd;
  const user = 'Alice';
  const asAlice = (...args) => ctx.callAs(alice, ctx.baseline, ...args);
  const cash = async () => (await asAlice('wallet')).assets[asset];
  const text = n => display(n, decimals) + ' ' + symbol;
  const before = await cash(), external = await usd.balance(alice);
  const reserve = await usd.reserve(), supply = await usd.actor.icrc1_total_supply();
  const firstBlock = (await usd.blocks()).length;
  const debit = unit + fee;
  const start = calls.length;
  const requests = type => calls.slice(start).filter(item => item.type === type);

  await select('user', user);
  await select('token', String(asset));
  await click('withdraw');
  await fill('amount', '1');
  await click('reviewTransfer');
  await stop({sender: ctx.sender, canisterId: usd.canisterId});
  await confirm(); // The installed harness restarts the ledger after this response.
  assert.equal(requests('withdraw').length, 1);
  const [request] = requests('withdraw');
  const key = BigInt(request.key);
  const status = () => asAlice('transfer_status', key);
  const ticket = await status();
  assert.deepEqual([ticket.kind, ticket.asset, ticket.status, ticket.attempts], [2, asset, 3, 1]);
  assert.deepEqual([ticket.key, ticket.amount, ticket.fee, ticket.expires],
    [key, unit, fee, BigInt(request.expires)]);
  const held = await cash();
  assert.deepEqual([held.free, held.held, held.locked],
    [before.free - debit, before.held, before.locked + debit]);

  // Simulate loss of both browser stores. Recover from the authenticated history
  // without typing it in, and make sure another customer cannot see it.
  await page.evaluate(() => {sessionStorage.clear();localStorage.clear();});
  await page.reload();
  await select('user','Alice');
  await select('user', 'Bo');
  assert.ok(await page.locator('#retryTransfer').isHidden());
  assert.ok(!(await read('receipts')).includes(request.key));
  await select('user', user);
  assert.equal(await page.locator('#requestKey').inputValue(), '');
  assert.ok((await read('pending')).includes(request.key));
  assert.ok(await page.locator('#retryTransfer').isVisible());
  assert.ok(await page.locator('#reviewTransfer').isDisabled());

  await click('retryTransfer');
  const values = await page.locator('#terms dd').allTextContents();
  for (const value of [request.key, alice.toText(), usd.canisterId.toText(),
    ctx.canisterId.toText(), text(ticket.amount), text(ticket.fee)]) {
    assert.ok(values.includes(value), 'Missing original payout term ' + value);
  }
  for (const ns of [ticket.created, ticket.expires]) {
    const iso = new Date(Number(ns / 1_000_000n)).toISOString();
    assert.ok(values.includes(iso) || values.includes(iso.replace('T', ' ').replace('Z', ' UTC')),
      'Missing original payout time ' + iso);
  }
  await click('back');
  assert.equal(requests('retryTransfer').length, 0);
  assert.deepEqual(await status(), ticket);
  assert.deepEqual(await cash(), held);
  assert.equal(await usd.balance(alice), external);
  assert.equal(await usd.reserve(), reserve);
  assert.equal((await usd.blocks()).length, firstBlock);

  await click('retryTransfer');
  await confirm();
  assert.deepEqual(requests('retryTransfer'), [{type: 'retryTransfer', user, key: request.key}]);
  assert.equal(requests('withdraw').length, 1);
  assert.match(await read('status'), /Withdrawal confirmed/);
  assert.ok(await page.locator('#retryTransfer').isHidden());
  const paid = await status();
  assert.deepEqual([paid.status, paid.attempts, paid.key, paid.created, paid.expires],
    [4, 2, key, ticket.created, ticket.expires]);
  assert.deepEqual([paid.kind, paid.asset, paid.amount, paid.fee], [2, asset, unit, fee]);
  const after = await cash();
  assert.deepEqual([after.free, after.held, after.locked],
    [before.free - debit, before.held, before.locked]);
  assert.equal(await usd.balance(alice), external + unit);
  assert.equal(await usd.reserve(), reserve - debit);
  assert.equal(await usd.actor.icrc1_total_supply(), supply - fee);
  // Exactly one new ledger block, independently decoded as a transfer.
  // An extra approval would add a second block and charge another fee.
  const appended = (await usd.blocks()).slice(firstBlock);
  assert.deepEqual(appended.map(row => row.id), [paid.block]);
  await checkReceipt(usd, paid.block, {
    from: ctx.canisterId, to: alice, amount: unit, key, pull: false, created: ticket.created,
  });
}
