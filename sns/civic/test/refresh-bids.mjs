// Fresh sessions read cumulative ICP escrow balances. A repeat observation
// adds only the previously unaccepted amount and never creates a second rank.
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {lebEncode} from '@icp-sdk/core/candid';
import {setup, UNIT} from './harness.mjs';
import {key, subaccount, submitBatch, reachManualClose, waitForSettlements} from './launch.mjs';
import {checkClosedHistories} from './cert/history.mjs';
export {args} from './harness.mjs';

const half = UNIT/2n;
const tenth = UNIT/10n;

async function fixture(ctx, count) {
  const env = await setup(ctx, {count});
  const {config:c, call, pic, balance, transfer, outsider} = env;
  const swap = (...args) => call('swap',outsider,...args);
  const gov = (...args) => call('governance',outsider,...args);
  const confirm = who => call('swap',who,'confirm_bid');
  const held = who => balance(c.icp,c.swap,subaccount('swap',who));
  const buyer = who => swap('buyer',who);
  const history = async () => (await swap('history_capacity',2)).some;
  const deposit = (who,amount) => transfer(c.icp,who,c.swap,subaccount('swap',who),amount);
  async function first(bids) {
    await swap('open_sale');
    for (const [i,amount] of bids.entries()) {
      const who = env.buyers[i];
      await deposit(who,amount);
      assert.equal(await confirm(who),amount);
    }
    const before = await history();
    assert.equal(before.written, 1n + BigInt(bids.length));
    assert.equal(before.reserved, 1n + 4n*BigInt(bids.length));
    return before;
  }
  async function race(owners) {
    const m = ctx.baseline.wire.confirm_bid;
    const replies = await submitBatch(pic,owners.map(sender=>({
      canisterId:c.swap,sender,method:m.methodName,payload:m.encodeRequest([]),
    })));
    return replies.map(bytes=>{
      const reply=m.decodeResponse(bytes);
      assert.ok('ok' in reply, reply.err);
      return reply.ok;
    });
  }
  async function settle(accepted) {
    assert.equal(await swap('close_sale'),'Committed');
    assert.equal((await swap('sale')).epoch,5n);
    const runs=[];
    for (const owner of env.buyers) runs.push(await swap('settle_buyer',owner));
    await waitForSettlements(pic,swap,env.buyers,runs);
    const total = accepted.reduce((x,y)=>x+y,0n);
    assert.equal(await balance(c.icp,c.governance),total-c.icp_fee*BigInt(count));
    const neurons = new Set(), blocks = new Set();
    for (const [i,who] of env.buyers.entries()) {
      const row = await buyer(who);
      assert.equal(row.accepted,accepted[i]);
      assert.equal(row.swept,true);
      assert.equal(row.stake,c.pool*accepted[i]/total-c.token_fee);
      assert.equal((await gov('member',who)).some.stake,row.stake);
      assert.equal(await balance(c.token,c.governance,subaccount('stake',who)),row.stake);
      const sweep = (await swap('payment',row.sweep_operation.some)).some;
      assert.equal(key(sweep.ledger),key(c.icp));
      assert.equal(key(sweep.from),key(subaccount('swap',who)));
      assert.equal(key(sweep.to),key(c.governance));
      assert.equal(sweep.gross,accepted[i]);
      assert.equal(sweep.fee,c.icp_fee);
      blocks.add(sweep.block.some);
      neurons.add(row.neuron);
    }
    assert.equal(blocks.size,count);
    assert.equal(neurons.size,count);
    assert.equal(await swap('launch'),null);
    assert.equal((await swap('sale')).phase,'Live');
    assert.equal((await swap('sale')).epoch,6n);
    assert.equal((await gov('stats')).neurons,BigInt(count));
  }
  async function refund(who,gross) {
    assert.equal(await held(who), gross);
    const wallet = await balance(c.icp,who);
    const run = await call('swap',who,'refund');
    for (let i=0; i<100; i++) {
      if ((await swap('payment_status',run)).some.status !== 'Pending') break;
      await pic.tick(2);
    }
    const status = (await swap('payment_status',run)).some;
    assert.equal(status.status,'Confirmed');
    const p = (await swap('payment',status.operation_id)).some;
    assert.equal(p.gross,gross);
    assert.equal(key(p.to),key(who));
    assert.equal(key(p.from),key(subaccount('swap',who)));
    assert.equal(p.block.some,status.block.some);
    assert.equal(await held(who),0n);
    assert.equal(await balance(c.icp,who),wallet+gross-c.icp_fee);
    assert.equal((await buyer(who)).refund_generation,1n);
    await assert.rejects(call('swap',who,'refund'),/empty|above fee/);
  }
  const done = () => checkClosedHistories(env,ctx.baseline,[['swap',2],['swap',3]]);
  return {...env, swap, gov, buyer, confirm, history, held, deposit, first, race, settle, refund, done};
}

async function minimum(ctx) {
  const {pic, config:c, swap, buyers, first, race, deposit, confirm, history, settle, done} =
    await fixture(ctx,3);
  const [a] = buyers;
  const before = await first([half,half,half]);
  await deposit(a,2n*UNIT);
  const cumulative = 5n*half;
  assert.deepEqual(await race([a,a]),[cumulative,cumulative], 'the extra 2 ICP must count once');
  const after = await history();
  assert.equal(after.written,before.written+1n);
  assert.equal(after.reserved,before.reserved);
  const sale = await swap('sale');
  assert.equal(sale.epoch,4n);
  assert.equal(sale.raised,7n*half);
  assert.equal(sale.buyers,3n);
  assert.deepEqual((await swap('buyers_page',0n,8)).map(row=>key(row.owner)),buyers.map(key));
  const [{block}] = (await swap('history_page',2,before.written,1)).blocks;
  const payload = Buffer.from(block.disclosure.value.payload);
  assert.equal(payload[5],14);
  assert.equal(payload.readBigUInt64BE(6),0n);
  assert.equal(payload.readInt32BE(14),0);
  const owner=a.toUint8Array(), now=block.header.context.committed_at_ns/1_000_000_000n;
  const bytes = Buffer.concat([Uint8Array.of(13),lebEncode(BigInt(owner.length)),owner,
    lebEncode(4n),lebEncode(now),lebEncode(cumulative)]);
  const digest = createHash('sha256').update('civic/action/v1\0')
    .update(payload.subarray(4,18)).update(bytes).digest();
  assert.deepEqual(payload.subarray(18),digest);
  assert.equal(await confirm(a),cumulative);
  assert.deepEqual(await history(),after);
  await reachManualClose(pic,c,swap);
  await assert.rejects(confirm(a),/not open/);
  assert.deepEqual(await history(),after);
  await settle([cumulative,half,half]);
  await done();
}

async function capped(ctx) {
  const {config:c, swap, buyers, first, race, deposit, confirm, history, settle, refund, done} =
    await fixture(ctx,5);
  const [a,b] = buyers;
  const others = [3n*UNIT,3n*UNIT,24n*tenth];
  const before = await first([half,half,...others]);
  for (const who of [a,b]) await deposit(who,4n*UNIT);
  // 2.6 ICP remains. The winner reaches the individual maximum. Only
  // 0.1 ICP remains for the other existing buyer, below the joining minimum.
  const results = await race([a,b]);
  assert.deepEqual([...results].sort((x,y)=>Number(x-y)),[6n*tenth,c.max_bid]);
  const sale = await swap('sale');
  assert.equal(sale.raised,c.cap);
  assert.equal(sale.buyers,5n);
  const after = await history();
  assert.equal(after.written,before.written+2n);
  assert.equal(after.reserved,before.reserved);
  assert.equal(await confirm(a),results[0]);
  assert.equal(await confirm(b),results[1]);
  assert.deepEqual(await history(),after);
  await settle([...results,...others]);
  for (const [i,who] of [a,b].entries()) await refund(who,9n*half-results[i]);
  await done();
}

async function aborted(ctx) {
  const {pic, config:c, swap, gov, sender, buyers, first, deposit, confirm, history, refund, balance, done} =
    await fixture(ctx,3);
  const [a,b,d] = buyers;
  const before = await first([half,half,half]);
  await deposit(a,tenth);
  await pic.stopCanister({canisterId:c.icp,sender});
  try {
    await assert.rejects(confirm(a),/ledger call unavailable/);
  } finally {
    await pic.startCanister({canisterId:c.icp,sender});
  }
  assert.deepEqual(await history(),before);
  assert.equal(await confirm(a),half+tenth);
  await deposit(b,2n*UNIT); // The balance alone cannot credit the sale.
  await reachManualClose(pic,c,swap);
  await assert.rejects(confirm(b),/not open/);
  assert.equal(await swap('close_sale'),'Aborted');
  const sale = await swap('sale');
  assert.equal(sale.raised,3n*half+tenth);
  assert.equal(sale.epoch,5n);
  assert.equal((await history()).reserved,0n);
  await refund(a,half+tenth);
  await refund(b,5n*half);
  await refund(d,half);
  assert.equal(await balance(c.icp,c.governance),0n);
  assert.equal((await gov('stats')).live,false);
  await done();
}

export async function seed(ctx) {
  await minimum(ctx);
  await capped(ctx);
  await aborted(ctx);
  console.log('Bid refresh verified across 3 sales, 2 races, 8 settled buyers and 5 refunds.');
}
