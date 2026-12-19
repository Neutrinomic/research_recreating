// Full launch on separate governance, swap, root, ICP and CIV installations.
// All users fund their own escrows through ordinary ICRC-1 ledger calls.
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {encodeAwaitCanisterCallRequest} from '@dfinity/pic/dist/pocket-ic-client-types.js';
import {setup, DAY, UNIT} from './harness.mjs';
import {transfer} from './ledgers.mjs';
export {args} from './harness.mjs';

const count = 1000;
const batch = 40;
const bytes = p => Buffer.from(p.toUint8Array?.() ?? p);
export const key = p => bytes(p).toString('hex');
export const subaccount = (domain, owner) => createHash('sha256')
  .update('civic/' + domain + '/v1\0').update(bytes(owner)).digest();

// Queue the entire batch before advancing the replica. Share one clock
// driver across all outstanding calls and keep each receipt with its caller.
export async function submitBatch(pic, requests) {
  const pending = new Map(), replies = [];
  for (const [index, req] of requests.entries()) {
    const ticket = await pic.client.submitCall(req);
    pending.set(encodeAwaitCanisterCallRequest(ticket), index);
  }
  assert.equal(pending.size, requests.length);
  for (let round = 0; pending.size && round < 100; round++) {
    await pic.tick();
    for (const [messageId, index] of pending) {
      const result = await pic.client.ingressStatus({messageId});
      if (!result) continue;
      replies[index] = new Uint8Array(result.body);
      pending.delete(messageId);
    }
  }
  assert.equal(pending.size, 0, 'batch did not drain within 100 rounds');
  assert.equal(replies.length, requests.length);
  return replies;
}

// Admission and completion are separate. One clock drives the whole batch.
// Probe one outstanding execution and read its peers together once it advances.
export async function waitForSettlements(pic, swap, owners, executions, stage = 'Done') {
  assert.equal(executions.length, owners.length);
  assert.equal(new Set(executions).size, owners.length);
  const expected = stage === 'Done' ? 'Settled' : 'Blocked';
  const results = [];
  const pending = new Set(executions.keys());
  async function check(i) {
    const id = executions[i];
    const row = (await swap('settlement_status', id))?.some;
    assert.ok(row, 'missing admitted settlement ' + id);
    assert.equal(row.id, id);
    assert.equal(key(row.owner), key(owners[i]));
    results[i] = row;
    if (row.status === 'Pending') return;
    assert.equal(row.status, expected, `settlement ${id} is ${row.status} at ${row.stage}`);
    assert.equal(row.stage, stage);
    if (stage === 'Done') assert.ok(row.neuron > 0n);
    pending.delete(i);
  }
  for (let round = 0; pending.size && round < 120; round++) {
    await pic.tick(4);
    const probe = pending.values().next().value;
    await check(probe);
    if (!pending.has(probe)) await Promise.all([...pending].map(check));
  }
  if (pending.size) {
    const row = results[pending.values().next().value];
    assert.fail(`settlement ${row.id} remained at ${row.stage} after 480 ticks waiting for ${stage}`);
  }
  return results;
}

export async function transferBatch(pic, transfers) {
  // Retain the Candid codec and transfer checks from the shared ledger driver.
  const calls = [], receipts = transfers.map(args => transfer({
    updateCall: ({sender, canisterId, method, arg}) => {
      const response = Promise.withResolvers();
      calls.push({request:{sender, canisterId, method, payload:arg}, response});
      return response.promise;
    },
  }, ...args));
  assert.equal(calls.length, transfers.length);
  const bytes = await submitBatch(pic, calls.map(c => c.request));
  calls.forEach(({response}, i) => response.resolve(bytes[i]));
  const blocks = await Promise.all(receipts);
  assert.equal(new Set(blocks).size, transfers.length);
  return blocks;
}

async function depositBatch({pic, config: c}, owners) {
  await transferBatch(pic, owners.map(owner =>
    [c.icp, owner, c.swap, subaccount('swap', owner), UNIT, c.icp_fee]));
}

// Exercise the real manual path without an already-due timer racing it.
// The wake one second before expiry rearms the timer for the next minute.
// Neither the deadline nor the canister's scheduler is changed.
export async function reachManualClose(pic, c, swap) {
  await pic.setTime(Number(c.closes - 1n) * 1000);
  await pic.tick(6);
  assert.equal((await swap('sale')).phase, 'Open');
  await pic.setTime(Number(c.closes) * 1000);
  await pic.tick(6);
  assert.equal((await swap('sale')).phase, 'Open');
}

// Check both legs of every settled buyer against the paged payment journal.
// The two ledgers have separate block spaces and may share block numbers.
async function checkReceipts(swap, c, settlements) {
  const receipts = new Map(), blocks = new Set();
  for (let start = 1; start <= 2 * count; start += 64) {
    const page = await swap('payments', BigInt(start), 64);
    assert.equal(page.length, Math.min(64, 2 * count - start + 1));
    for (const [i, p] of page.entries()) {
      assert.equal(p.id, BigInt(start + i));
      assert.equal(p.attempts, 1);
      assert.equal(p.failed, false);
      assert.equal(key(p.sender), key(c.swap));
      assert.equal(key(p.to), key(c.governance));
      assert.equal(typeof p.block.some, 'bigint');
      blocks.add(key(p.ledger) + '/' + p.block.some);
      receipts.set(p.id, p);
    }
  }
  assert.equal(blocks.size, 2 * count);
  for (let start = 0; start < count; start += 128) {
    const page = await swap('buyers_page', BigInt(start), 128);
    assert.equal(page.length, Math.min(128, count - start));
    for (const buyer of page) {
      const state = settlements.get(key(buyer.owner));
      assert.equal(buyer.execution.some, state.id);
      assert.equal(buyer.neuron, state.neuron);
      assert.equal(buyer.sweep_operation.some, state.operation_id.some);
      assert.equal(buyer.swept, true);
      assert.equal(buyer.accepted, UNIT);
      assert.equal(buyer.stake, 1000n * UNIT - c.token_fee);
      const fund = receipts.get(buyer.funding_operation.some);
      const sweep = receipts.get(buyer.sweep_operation.some);
      assert.equal(key(fund.ledger), key(c.token));
      assert.equal(fund.from.length, 0);
      assert.equal(key(fund.sub), key(subaccount('stake', buyer.owner)));
      assert.equal(fund.gross, buyer.stake + c.token_fee);
      assert.equal(fund.fee, c.token_fee);
      assert.equal(key(sweep.ledger), key(c.icp));
      assert.equal(key(sweep.from), key(subaccount('swap', buyer.owner)));
      assert.equal(sweep.sub.length, 0);
      assert.equal(sweep.gross, buyer.accepted);
      assert.equal(sweep.fee, c.icp_fee);
      receipts.delete(fund.id);
      receipts.delete(sweep.id);
    }
  }
  assert.equal(receipts.size, 0);
}

export async function runLaunch(ctx, {timer = false} = {}) {
  const env = await setup(ctx, {count, min_raise:1000n*UNIT, cap:2000n*UNIT,
    min_buyers:100n, max_bid:10n*UNIT});
  const {config:c, call, pic, buyers, outsider, balance} = env;
  const swap = (...args) => call('swap', outsider, ...args);
  const gov = (...args) => call('governance', outsider, ...args);
  const send = async (name, owners, params) => {
    const m = ctx.baseline.wire[name];
    const replies = await submitBatch(pic, owners.map(sender => ({
      canisterId:c.swap, sender, method:m.methodName, payload:m.encodeRequest(params(sender)),
    })));
    return replies.map(bytes => {
      const result = m.decodeResponse(bytes);
      assert.ok('ok' in result, name + ' refused: ' + result.err);
      return result.ok;
    });
  };
  assert.equal(c.closes - c.opens, 7n * DAY);
  await swap('open_sale');
  assert.equal(key(await swap('deposit_subaccount', buyers[0])), key(subaccount('swap', buyers[0])));
  for (let i=0; i<count; i+=batch) {
    const group = buyers.slice(i,i+batch);
    await depositBatch(env, group);
    for (const gross of await send('confirm_bid', group, () => [])) assert.equal(gross, UNIT);
  }
  const open = await swap('sale');
  assert.equal(open.buyers, 1000n);
  assert.equal(open.raised, c.min_raise);
  assert.equal(open.phase, 'Open');
  await assert.rejects(swap('close_sale'), /still accepting/);
  if (timer) {
    await pic.setTime(Number(c.closes) * 1000);
    await pic.tick(6);
    assert.equal((await swap('sale')).phase, 'Committed');
  } else {
    await reachManualClose(pic, c, swap);
    await assert.rejects(swap('confirm_bid'), /not open/);
    assert.equal(await swap('close_sale'), 'Committed');
    await assert.rejects(swap('launch'), /incomplete/);
  }
  await assert.rejects(swap('confirm_bid'), /not open/);
  assert.equal((await gov('stats')).live, false);
  const settlements = new Map(), executions = new Set();
  const width = timer ? 16 : batch;
  const byKey = new Map(buyers.map(p => [key(p), p]));
  for (let i=0; i<count; i+=width) {
    const group = buyers.slice(i,i+width);
    let result;
    if (timer) {
      // The deadline wake closed the sale and admitted the first batch.
      if (i !== 0) {
        await env.advance(60n);
        await pic.tick(4);
      }
      const page = await swap('buyers_page', BigInt(i), width + 1);
      assert.equal(page.length, Math.min(count-i, width+1));
      if (page.length > width) assert.equal(page.at(-1).execution, null);
      // Confirmations can be reordered. Use the actual booked rank.
      result = page.slice(0,width).map((b,j) => {
        group[j] = byKey.get(key(b.owner));
        assert.ok(group[j]);
        assert.ok(b.execution, 'missing timer admission at rank ' + (i+j+1));
        return b.execution.some;
      });
    } else {
      result = await send('settle_buyer', group, p => [p.toUint8Array()]);
    }
    const settled = await waitForSettlements(pic, swap, group, result);
    for (const row of settled) {
      executions.add(row.id);
      settlements.set(key(row.owner),row);
    }
  }
  assert.equal(executions.size, count);
  assert.equal(new Set([...settlements.values()].map(row => row.neuron)).size, count);
  await checkReceipts(swap, c, settlements);
  assert.equal((await gov('stats')).live, false);
  if (timer) {
    await env.advance(60n);
    for (let turn = 0; turn < 100; turn++) {
      if ((await swap('sale')).phase === 'Live') break;
      await pic.tick(2);
    }
    // Neither repeated endpoint below may rescue a missed timer activation.
    assert.equal((await swap('sale')).phase, 'Live');
    assert.equal((await gov('stats')).live, true);
    assert.equal(await swap('close_sale'), 'Live');
  }
  assert.equal(await swap('launch'), null);
  const sale = await swap('sale'), stats = await gov('stats');
  assert.equal(sale.phase, 'Live');
  assert.equal(sale.settled, 1000n);
  assert.equal(sale.allocated, c.pool);
  assert.equal(stats.live, true);
  assert.equal(stats.neurons, 1000n);
  assert.equal((await gov('history_capacity', 1)).some.written, 1001n);
  for (const chain of [2, 3]) assert.equal((await swap('history_capacity', chain)).some.reserved, 0n);
  const proceeds = 1000n * (UNIT-c.icp_fee);
  assert.equal(stats.icp_treasury, proceeds);
  assert.equal(await balance(c.icp, c.governance), proceeds);
  assert.equal(await balance(c.token, c.swap), 0n);
  assert.equal(await balance(c.token, c.governance), c.reserve);
  const stake = 1000n * UNIT - c.token_fee;
  const owners = new Set();
  for (let i=0; i<count; i+=128) {
    const rows = await gov('neurons', BigInt(i),128);
    assert.equal(rows.length, Math.min(128,count-i));
    for (const [j,row] of rows.entries()) {
      assert.equal(row.id, BigInt(i+j+1));
      assert.equal(row.id, settlements.get(key(row.owner)).neuron);
      assert.equal(row.stake, stake);
      assert.equal(row.unlock, 0n);
      assert.equal(row.delay, 365n*DAY + DAY/4n);
      owners.add(key(row.owner));
    }
  }
  assert.equal(owners.size,count);
  for (let i=0; i<count; i+=batch) {
    await Promise.all(buyers.slice(i,i+batch).map(async owner => {
      assert.equal(await balance(c.token,c.governance,subaccount('stake',owner)),stake);
      assert.equal(await balance(c.icp,c.swap,subaccount('swap',owner)),0n);
    }));
  }
  const summary = {buyers:count, neurons:count, phase:sale.phase, batch:width, timer,
    raisedE8s:String(sale.raised), netIcpE8s:String(proceeds), stakePerBuyerE8s:String(stake)};
  return {env, settlements, summary};
}

export async function seed(ctx) {
  return (await runLaunch(ctx)).summary;
}
