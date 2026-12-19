import assert from 'node:assert/strict';
import {mkdtempSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {Principal} from '@icp-sdk/core/principal';
import {idlFactory} from '../../peers/ledger/idl.mjs';
import {alice, setup, waitFor} from '../rehearse.mjs';
import {route} from './accounting.mjs';
import {formatAmount} from './prices.mjs';
import {fundingWallet, openFundingJournal} from './funding.mjs';
export {args} from '../chunked.mjs';

export async function seed(ctx) {
  const {pic, token0, token1, canisterId: pool, desk, expires} = await setup(ctx);
  const network = 'local-pocketic';
  const dir = mkdtempSync(join(tmpdir(), 'rangeswap-funding-'));
  const path = join(dir, 'wallet.db');
  const observer = openFundingJournal(path, {create: true});
  const now = async () => BigInt(Math.floor(await pic.getTime())) * 1_000_000n;
  const actor = id => {
    const a = pic.createActor(idlFactory, id);
    a.setPrincipal(alice);
    return a;
  };
  // Only for the local fixture. A live implementation must authenticate
  // history and archive provenance before returning the requested block.
  async function readVerifiedBlock(ledger, index) {
    const a = actor(Principal.fromText(ledger));
    const reply = await a.icrc3_get_blocks([{start: index, length: 1n}]);
    return {network, ledger, ...reply.blocks[0]};
  }
  const params = {network, owner: alice, pool, call: desk, ledger: actor, now, readVerifiedBlock};
  const monitor = fundingWallet({...params, journal: observer});
  let sends = 0;
  function droppingActor(id) {
    const a = actor(id);
    for (const method of ['icrc1_transfer', 'icrc2_approve']) {
      const submit = a[method].bind(a);
      a[method] = async arg => {
        assert.equal(monitor.pendingFunding().ledger, id.toText());
        sends++;
        const reply = await submit(arg);
        assert.deepEqual(reply, {Ok: 0n});
        throw new Error('Dropped the first successful wallet reply');
      };
    }
    return a;
  }
  async function interrupt(id, token, method, amount) {
    const terms = {id, input: token.id, amount: formatAmount(amount, 8), route: method, expires};
    const before = await token.balance(alice);
    const journal = openFundingJournal(path);
    const first = fundingWallet({...params, journal, ledger: droppingActor});
    try {
      const plan = await first.preview(terms);
      await pic.advanceTime(30_000);
      await assert.rejects(first.fund(plan), /Dropped the first successful wallet reply/);
    } finally {
      journal.close();
    }
    const reloaded = openFundingJournal(path);
    const w = fundingWallet({...params, journal: reloaded});
    try {
      const row = w.pendingFunding();
      assert.ok(row.createdAt >= row.quotedAt + 30_000_000_000n && row.createdAt < expires);
      assert.deepEqual([row.id, row.state, row.block, row.fee], [id, 'uncertain', null, token.fee]);
      assert.equal(await token.balance(alice), before - row.walletDebit);
      assert.equal((await token.history()).log_length, 1n);
      assert.equal(await w.status(id), null);
      await assert.rejects(w.preview(terms), /pending/);
      await assert.rejects(monitor.preview({...terms, id: id + 1n}), /pending/);
      await assert.rejects(w.reconcileFunding(id, 1n), /source or index/);
      assert.equal(w.pendingFunding().id, id);
      const resolved = await w.reconcileFunding(id, 0n);
      assert.deepEqual([resolved.state, resolved.block, resolved.source], ['confirmed', 0n, 'receipt']);
      assert.deepEqual(await monitor.reconcileFunding(id, 0n), resolved);
      assert.equal(monitor.pendingFunding(), null);
      assert.equal((await token.history()).log_length, 1n);
      const consent = await w.preview(terms);
      assert.equal(consent.budget.action, null);
      assert.equal(await w.submit(consent), 0);
      return await waitFor(pic, desk, id);
    } finally {
      reloaded.close();
    }
  }
  try {
    await token0.mint(alice, 2000n);
    await token1.mint(alice, 2000n);
    const deposit = await interrupt(1n, token0, route.stagedDeposit, 100n);
    assert.deepEqual([deposit.decision, deposit.funding.block.some], [5, 1n]);
    assert.equal((await desk('balances')).available0, 98n);
    assert.equal(await token0.balance(alice), 1898n);
    const swap = await interrupt(2n, token1, route.pullSwap, 1000n);
    assert.deepEqual([swap.decision, swap.funding.block.some, swap.gross], [2, 1n, 996n]);
    assert.equal(await token1.balance(alice), 994n);
    assert.equal((await token1.allowance(alice)).allowance, 0n);
    assert.equal(await token0.balance(alice), 1898n + 994n);
    assert.equal(sends, 2);
    assert.deepEqual(monitor.fundingHistory().map(r => [r.id, r.action, r.block, r.walletDebit]),
      [[1n, 'stage', 0n, 102n], [2n, 'approve', 0n, 3n]]);
  } finally {
    observer.close();
    rmSync(dir, {recursive: true, force: true});
  }
}
