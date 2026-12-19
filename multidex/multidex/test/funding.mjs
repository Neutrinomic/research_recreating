// Installed open-play simulator. Cy starts with an empty wallet and no grant.
import assert from 'node:assert/strict';
import {Principal} from '@icp-sdk/core/principal';

const UNIT = 100_000_000n;
const CAP = 100_000n * UNIT;
const CASH = 0, SOL = 1;

export async function funding({call, query, advance, users: {alice, bo, cy, admin}}) {
  const cyCall = (...args) => call(cy, ...args);
  const deposits = (who = cy) => query(who, 'funding_status');
  const wallet = () => query(cy, 'state', 0);
  const tick = async price => {
    await advance(1);
    assert.equal(await call(admin, 'tick_market', 0, 0n, price), 0);
  };

  // J-02 and J-11. A request can be cancelled before the controller accepts it.
  const before = await deposits();
  assert.equal(before.registered, false);
  assert.equal(before.verified, false);
  assert.equal(before.allowance, CAP);
  assert.equal(await call(Principal.anonymous(), 'request_verification', 1n), 1);
  assert.equal(await cyCall('simulate_deposit', CASH, 7n * UNIT, 4n), 14);
  assert.equal(await cyCall('request_verification', 1n), 0);
  const first = (await deposits()).ticket;
  assert.ok(first > 0n);
  assert.equal(await call(bo, 'cancel_verification', first), 14);
  assert.equal(await cyCall('cancel_verification', first), 0);
  assert.equal(await cyCall('cancel_verification', first), 0);
  assert.equal(await call(admin, 'attest_simulated', first, 33n), 14);
  assert.equal((await deposits()).cancelled, true);

  assert.equal(await cyCall('request_verification', 2n), 0);
  const ticket = (await deposits()).ticket;
  assert.notEqual(ticket, first);
  await assert.rejects(cyCall('attest_simulated', ticket, 33n), /controller required/);
  await assert.rejects(query(bo, 'verification_owner', ticket), /controller required/);
  assert.deepEqual([...await query(admin, 'verification_owner', ticket)], [...cy.toUint8Array()]);
  assert.equal(await call(admin, 'attest_simulated', ticket, 33n), 0);
  assert.equal(await call(admin, 'attest_simulated', ticket, 33n), 0);
  assert.equal(await call(admin, 'attest_simulated', ticket, 44n), 10);
  assert.equal(await cyCall('cancel_verification', ticket), 14);
  assert.equal((await deposits()).verified, true);
  assert.equal((await deposits()).registered, false);

  // F-01. The controller cannot assign a previously bound simulator ID again.
  assert.equal(await call(alice, 'request_verification', 2n), 0);
  const aliceTicket = (await deposits(alice)).ticket;
  assert.equal(await call(admin, 'attest_simulated', aliceTicket, 33n), 14);
  assert.equal((await deposits(alice)).verified, false);
  assert.equal(await call(admin, 'attest_simulated', aliceTicket, 11n), 0);
  assert.equal((await deposits(alice)).used, 250n * UNIT);

  // F-03. Retry after acknowledgement loss with new pending and confirmed units.
  assert.equal(await cyCall('simulate_deposit', CASH, 7n * UNIT, 4n), 0);
  assert.equal(await cyCall('simulate_deposit', CASH, 7n * UNIT, 4n), 0);
  assert.equal(await cyCall('simulate_deposit', CASH, 8n * UNIT, 4n), 10);
  assert.equal(await cyCall('claim_deposit', CASH, 6n), 13);
  assert.equal((await deposits()).reserved, 7n * UNIT);
  assert.equal((await wallet()).cash, 0n);
  assert.equal((await wallet()).member, false);
  assert.equal(await cyCall('deposit', CASH, UNIT, 99n), 4);
  assert.equal(await cyCall('claim_open'), 0n);
  assert.equal(await cyCall('confirm_deposits', 5n), 0);
  assert.equal((await deposits()).assets[CASH].claimable, 7n * UNIT);
  assert.equal((await wallet()).cash, 0n);
  assert.equal(await cyCall('claim_deposit', CASH, 6n), 0);
  assert.equal((await wallet()).member, true);
  assert.equal((await wallet()).cash, 7n * UNIT);
  assert.equal(await cyCall('simulate_deposit', CASH, 3n * UNIT, 7n), 0);
  assert.equal(await cyCall('confirm_deposits', 8n), 0);
  assert.equal(await cyCall('simulate_deposit', CASH, 2n * UNIT, 9n), 0);
  assert.equal(await cyCall('confirm_deposits', 8n), 0);
  assert.equal(await cyCall('claim_deposit', CASH, 6n), 0);
  assert.equal((await wallet()).cash, 7n * UNIT);
  assert.equal(await cyCall('claim_deposit', CASH, 10n), 0);
  assert.equal(await cyCall('claim_deposit', CASH, 10n), 0);
  const result = await deposits();
  assert.equal(result.receipts.length, 3);
  assert.equal(result.receipts[0].wallet_after, 7n * UNIT);
  assert.equal(result.receipts[1].wallet_after, 10n * UNIT);
  assert.equal(result.receipts[2].confirm_key, 0n);
  const second = result.claims.find(claim => claim.key === 10n);
  assert.deepEqual([second.acknowledged, second.credited, second.wallet_after],
    [10n * UNIT, 3n * UNIT, 10n * UNIT]);
  assert.equal(result.assets[CASH].claimed, 10n * UNIT);
  assert.equal(result.assets[CASH].pending, 2n * UNIT);
  assert.equal(result.reserved, 2n * UNIT);
  assert.equal(result.allowance, CAP - 12n * UNIT);
  assert.equal((await wallet()).cash, 10n * UNIT);
  assert.equal((await deposits(bo)).receipts.length, 0);

  // F-02. Two assets compete for one allowance. A price change after reserve
  // cannot increase the charge. Freshness gates admission only.
  await tick(100n * UNIT);
  assert.equal(await cyCall('simulate_deposit', SOL, 600n * UNIT, 11n), 0);
  assert.equal(await cyCall('simulate_deposit', CASH, 60_000n * UNIT, 12n), 12);
  await advance(1);
  assert.equal(await call(admin, 'oracle_begin', 1n, 1n), 0);
  for (let source = 0; source < 5; source++) {
    assert.equal(await call(admin, 'oracle_report', 1n, 1n, source, 103n * UNIT), 0);
  }
  assert.equal(await cyCall('simulate_deposit', SOL, UNIT, 12n), 17, 'jump pending');
  assert.equal(await cyCall('simulate_deposit', SOL, 600n * UNIT, 11n), 0, 'old decision');
  await tick(150n * UNIT);
  await advance(301);
  assert.equal(await cyCall('simulate_deposit', SOL, UNIT, 12n), 17);
  assert.equal(await cyCall('simulate_deposit', SOL, 600n * UNIT, 11n), 0);
  assert.equal(await cyCall('confirm_deposits', 13n), 0);
  assert.equal(await cyCall('claim_deposit', SOL, 14n), 0);
  assert.equal((await wallet()).sol, 600n * UNIT);
  assert.equal((await deposits()).used, 60_012n * UNIT);
  assert.equal((await deposits()).reserved, 2n * UNIT);
  assert.equal(await cyCall('claim_deposit', CASH, 15n), 0);
  assert.equal((await wallet()).score, 0n);
  assert.equal((await deposits()).reserved, 0n);
  assert.equal(await cyCall('withdraw', 0, 0n, CASH, 12n * UNIT, 16n), 0);
  assert.equal((await deposits()).allowance, 39_988n * UNIT);
  assert.equal(await cyCall('simulate_deposit', CASH, 39_988n * UNIT, 17n), 0);
  assert.equal((await deposits()).allowance, 0n);
  assert.equal(await cyCall('simulate_deposit', CASH, 1n, 18n), 12);
  assert.equal(await cyCall('confirm_deposits', 19n), 0);
  assert.equal(await cyCall('claim_deposit', CASH, 20n), 0);
  assert.equal((await wallet()).cash, 39_988n * UNIT);
  assert.equal((await wallet()).allowance, 0n);
  assert.equal((await wallet()).score, 0n);

  // Alice already registered by grant. All five assets share that allowance.
  const asAlice = (...args) => call(alice, ...args);
  for (const [asset, price] of [[2, 10n], [3, 3000n], [4, 60000n]]) {
    const key = BigInt(asset + 20);
    assert.equal(await asAlice('simulate_deposit', asset, UNIT, key), 17);
    assert.equal(await call(admin, 'set_swap_mark', asset, price * UNIT), 0);
    assert.equal(await asAlice('simulate_deposit', asset, UNIT, key), 0);
  }
  assert.equal((await deposits(alice)).reserved, 63_010n * UNIT);
  assert.equal((await deposits(alice)).used, 63_260n * UNIT);
  assert.equal(await asAlice('confirm_deposits', 25n), 0);
  await advance(301);
  for (const asset of [2, 3, 4]) {
    const key = BigInt(asset + 30);
    assert.equal(await asAlice('claim_deposit', asset, key), 0);
    assert.equal(await asAlice('claim_deposit', asset, key), 0);
    assert.equal((await query(alice, 'swap_state')).balances[asset], UNIT);
  }
  assert.equal((await query(alice, 'state', 0)).score, 0n);
  for (let key = 1n; key <= 10n; key++) {
    assert.equal(await asAlice('withdraw_asset', 2, UNIT / 10n, key), 0);
  }
  assert.equal(await asAlice('withdraw_asset', 2, UNIT / 10n, 10n), 0);
  assert.equal(await asAlice('withdraw_asset', 2, UNIT / 10n, 1n), 13);
  assert.equal(await asAlice('withdraw_asset', 3, UNIT / 10n, 10n), 10);
  const exited = await deposits(alice);
  assert.equal(exited.next_withdrawal, 11n);
  assert.equal(exited.withdrawals.length, 8);
  assert.equal(exited.withdrawals.at(-1).wallet_after, 0n);
  assert.equal(exited.allowance, 36_740n * UNIT);
  assert.equal(await call(admin, 'set_swap_mark', 2, 19n * UNIT), 0);
  assert.equal(await call(admin, 'set_swap_mark', 3, 100n * UNIT), 0);
  assert.equal((await query(alice, 'state', 0)).score, 0n);
  assert.equal((await deposits(cy)).withdrawals.length, 0);
}
