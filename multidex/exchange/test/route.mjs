// T-08 on pinned local ledgers. Every order and both legs use native atoms.
import assert from 'node:assert/strict';
import {alice, bo, installLedgers, nowNs} from './ledgers.mjs';

export function args() { return [null]; }

export async function seed(ctx) {
  const {baseline, pic} = ctx;
  const as = (who, ...args) => ctx.callAs(who, baseline, ...args);
  const admin = (...args) => ctx.call(baseline, ...args);
  const [usd, , , icp, sol] = await installLedgers(ctx);
  const peers = [usd, icp, sol];
  for (const p of peers) {
    assert.equal(await admin('configure', p.asset, p.canisterId.toUint8Array()), 0);
  }
  const fund = async (who, p, amount, key) => {
    const expires = await nowNs(pic) + 600_000_000_000n;
    assert.equal(await as(who, 'prepare_pull', p.asset, amount, key, expires), 0);
    await p.approve(who, amount, key, expires);
    assert.equal(await as(who, 'execute_transfer', key), 0);
    for (let n = 0; n < 50; n++) {
      const t = await as(who, 'transfer_status', key);
      if (t.status === 4) return assert.equal(t.amount, amount);
      assert.equal(t.status, 2);
      await pic.tick(2);
    }
    assert.fail('Funding timeout for ' + p.symbol);
  };
  await fund(alice, sol, 2n * sol.unit, 900n);
  await fund(alice, usd, 25n * usd.unit, 901n);
  await fund(bo, usd, 250n * usd.unit, 902n);
  await fund(bo, icp, 2n * icp.unit, 903n);
  const lengths = () => Promise.all(peers.map(async p => (await p.blocks()).length));
  const before = await lengths();
  const P = 100_000_000n;
  const offer = (p, key, side, price) => as(bo, 'order', p.asset, key, side, 2n*p.unit, price, 0, 0n);
  assert.equal(await offer(sol, 1n, 0, 1001n*P/10n), 0);
  assert.equal(await offer(icp, 2n, 1, 100n*P), 0);
  assert.equal(await as(alice, 'order', icp.asset, 90n, 0, 2n*icp.unit, 10n*P, 0, 0n), 0);
  const charges = async () => (await as(alice, 'wallet')).assets.map(x => [x.free, x.held, x.locked]);
  const start = await charges();
  assert.deepEqual(start[0], [4_980_000n, 20_020_000n, 0n]);
  const deadline = await nowNs(pic) + 90_000_000_000n;
  const route = (sell, buy) => as(alice, 'cross_swap', sol.asset, icp.asset, sell, buy,
    2n*sol.unit, 100n*P, 2n*icp.unit, 105n*P, deadline);
  const ticket = async (p,key) => (await as(alice, 'book', p.asset)).orders.find(o => o.key === key);
  // 199.9998 after fees cannot pay 200.20. Both sides are terminally killed.
  assert.equal(await route(900n, 42n), 10);
  assert.equal(await route(41n, 901n), 10);
  assert.equal(await route(41n, 42n), 0);
  for (const [p,key,other] of [[sol,41n,42n],[icp,42n,41n]]) {
    const t = await ticket(p,key);
    assert.deepEqual([t.route_peer,t.status,t.filled,t.held,t.fee], [other,5,0n,0n,0n]);
  }
  assert.deepEqual(await charges(), start);
  assert.equal(await as(bo, 'cancel', 2n), 0);
  assert.equal(await offer(icp, 3n, 1, 999n*P/10n), 0);
  assert.equal(await route(41n, 42n), 0);
  assert.equal(await route(41n, 44n), 10);
  assert.equal(await as(alice,'order',sol.asset,41n,1,2n*sol.unit,100n*P,2,deadline),10);
  assert.deepEqual(await charges(), start);
  // At 99.90 the actual buy costs exactly the freshly credited proceeds.
  assert.equal(await route(43n, 44n), 0);
  assert.equal(await route(43n, 44n), 0);
  const sale = await ticket(sol,43n), buy = await ticket(icp,44n);
  assert.deepEqual([sale.status,buy.status,sale.route_peer,buy.route_peer],[2,2,44n,43n]);
  assert.equal(sale.gross-sale.fee,199_999_800n);
  assert.equal(buy.gross+buy.fee,sale.gross-sale.fee);
  const end = await charges();
  assert.deepEqual(end[0],start[0]);
  assert.deepEqual(end[icp.asset],[2n*icp.unit,0n,0n]);
  assert.deepEqual(end[sol.asset],[0n,0n,0n]);
  assert.deepEqual(await lengths(), before);
  for (const p of peers) {
    const r = await admin('reserves', p.asset);
    assert.deepEqual([r.valid,r.exact,r.actual,r.liabilities,r.fees],
      [true,true,await p.reserve(),await p.reserve(),p === usd ? 600_000n : 0n]);
  }
  return {killed:1, filled:1, quoteFeeAtoms:600_000};
}
