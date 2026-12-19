// Match the last buyer's Takt refund on two fully installed sale histories.
// Every observed amount is a query result or a difference of ledger balances.
import assert from 'node:assert/strict';
import {writeFile} from 'node:fs/promises';
import {setup, UNIT} from './harness.mjs';
import {reachManualClose, waitForSettlements} from './launch.mjs';
export {args} from './harness.mjs';
export const seed = ctx => runSale(ctx, false);

const LOT = UNIT / 2n;
const CIV = 1000n * UNIT;
const FEE = 10000n;
function units(amount, scale) {
  assert.equal(amount % scale, 0n, 'the trace must preserve every atomic unit');
  assert.ok(amount >= 0n && amount / scale <= 2147483647n);
  return Number(amount / scale);
}
const key = p => Buffer.from(p.toUint8Array?.() ?? p).toString('hex');

export async function runSale(ctx, abort) {
  const {config:c, call, pic, buyers, outsider, transfer, balance} = await setup(ctx, {count:5});
  const swap = (...a) => call('swap', outsider, ...a);
  const gov = (...a) => call('governance', outsider, ...a);
  const refund = user => call('swap', user, 'refund');
  const confirm = user => call('swap', user, 'confirm_bid');
  const buyer = user => swap('buyer', user);
  const status = async id => (await swap('payment_status', id)).some;
  const payment = async id => (await swap('payment', id)).some;
  const escrow = await Promise.all(buyers.map(p => swap('deposit_subaccount', p)));
  const stake = await Promise.all(buyers.map(p => gov('staking_account', p)));
  const held = i => balance(c.icp, c.swap, escrow[i]);
  const wallet = i => balance(c.icp, buyers[i]);
  const pool = () => balance(c.token, c.swap);
  const treasury = () => balance(c.icp, c.governance);
  const deposits = [], bids = [], wallets = [];
  const profile = abort ? [1,1,1,1,1] : [8,6,6,3,5];
  assert.deepEqual([c.cap,c.max_bid,c.min_raise,c.min_buyers,c.pool,c.icp_fee,c.token_fee],
                   [24n*LOT,6n*LOT,6n*LOT,3n,1000n*CIV,FEE,FEE]);
  await swap('open_sale');
  let raised = 0n;
  for (const [i,p] of buyers.entries()) {
    await transfer(c.icp, p, c.swap, escrow[i], BigInt(profile[i])*LOT);
    deposits[i] = await held(i);
    wallets[i] = await wallet(i);
    const expected = [deposits[i], c.max_bid, c.cap-raised].reduce((x,y) => x<y ? x : y);
    assert.ok(expected >= c.min_bid);
    assert.equal(await confirm(p), expected);
    bids[i] = (await buyer(p)).accepted;
    assert.equal(bids[i],expected);
    raised += bids[i];
    assert.equal((await swap('sale')).raised, raised);
  }
  await assert.rejects(refund(buyers[4]), /pending sale/);
  if (abort) {
    assert.ok(raised < c.min_raise);
    await assert.rejects(swap('close_sale'), /accepting/);
    // Keep the five manual refunds sequential. The trace requires four
    // completed receipts before the fifth reaches its Transfer checkpoint.
    await reachManualClose(pic, c, swap);
    await assert.rejects(confirm(buyers[0]), /not open/);
  }
  assert.equal(await swap('close_sale'), abort ? 'Aborted' : 'Committed');
  await assert.rejects(swap('launch'), /commit|incomplete/);
  if (abort) {
    await assert.rejects(swap('settle_buyer',buyers[4]), /committed/);
    for (const owner of buyers) assert.equal((await buyer(owner)).refund_generation, 0n);
  } else {
    await assert.rejects(refund(buyers[4]), /swept/);
    const ids = [];
    for (const p of buyers) ids.push(await swap('settle_buyer',p));
    const completed = await waitForSettlements(pic,swap,buyers,ids);
    assert.equal(new Set(completed.map(r=>r.neuron)).size,buyers.length);
    assert.equal((await gov('stats')).live,false);
    assert.equal((await swap('sale')).settled,5n);
    assert.equal(await treasury(), raised - 5n*FEE);
    for (const [i,p] of buyers.entries()) {
      const row = await buyer(p);
      const n = (await gov('member',p)).some;
      const fund = await payment(row.funding_operation.some);
      const sweep = await payment(row.sweep_operation.some);
      assert.equal(row.execution.some,ids[i]);
      assert.equal(completed[i].operation_id.some,sweep.id);
      assert.equal(n.id,row.neuron);
      assert.equal(n.id,completed[i].neuron);
      assert.equal(key(n.owner),key(p));
      assert.equal(row.stake,n.stake);
      assert.equal(n.stake,c.pool*bids[i]/raised-FEE);
      assert.equal(await balance(c.token,c.governance,stake[i]),n.stake);
      assert.equal(await held(i),deposits[i]-bids[i]);
      for (const [entry,ledger,from,sub,gross] of [
        [fund,c.token,[],stake[i],n.stake+FEE], [sweep,c.icp,escrow[i],[],bids[i]],
      ]) {
        assert.equal(key(entry.ledger),key(ledger));
        assert.equal(key(entry.sender),key(c.swap));
        assert.equal(key(entry.to),key(c.governance));
        assert.equal(key(entry.from),key(from));
        assert.equal(key(entry.sub),key(sub));
        assert.equal(entry.gross,gross);
        assert.equal(entry.fee,FEE);
        assert.equal(typeof entry.block.some,'bigint');
      }
    }
    assert.equal(await swap('launch'),null);
    assert.equal(await swap('launch'),null);
  }

  async function wait(id,stage) {
    for (let round=0; round<150; round++) {
      const p = await status(id);
      assert.equal(p.id,id);
      if (p.stage===stage) return p;
      assert.equal(p.status,'Pending',JSON.stringify(p,(_,v)=>typeof v==='bigint'?String(v):v));
      await pic.tick();
    }
    assert.fail('refund did not reach '+stage);
  }

  const checkpoints = [];
  async function observe(id,stage) {
    const current = await wait(id,stage);
    const [sale,stats,entry] = await Promise.all([swap('sale'),gov('stats'),payment(current.operation_id)]);
    const net = await treasury();
    assert.equal(net,stats.icp_treasury);
    assert.equal(net,abort?0n:raised-5n*FEE);
    assert.equal(await pool(),c.pool-sale.allocated);
    assert.equal(await balance(c.token,c.governance),c.reserve);
    assert.equal(stats.live,!abort);
    assert.equal(sale.phase,abort?'Aborted':'Live');
    const checkpoint = {
      step:current.stage, execution:String(current.id), status:current.status,
      confirmed:current.block!==null, sale:sale.phase, live:stats.live,
      raised:units(sale.raised,LOT), buyers:Number(sale.buyers),
      allocated:units(sale.allocated,CIV), settled:Number(sale.settled),
      neurons:Number(stats.neurons), treasury:units(net,FEE),
      gross:units(entry.gross,FEE), held:units((await buyer(buyers[4])).refund_pending,FEE),
      escrow:units(await held(4),FEE), credit:units(await wallet(4)-wallets[4],FEE),
    };
    for (const [i,p] of buyers.entries()) {
      const row = await buyer(p);
      const n = (await gov('member',p))?.some;
      assert.equal(await balance(c.token,c.governance,stake[i]),n?.stake??0n);
      assert.equal(row.stake,n?.stake??0n);
      assert.equal(row.neuron,n?.id??0n);
      const sweep = row.swept ? await payment(row.sweep_operation.some) : null;
      const paid = row.last_refund ? row.last_refund+FEE : 0n;
      // A ledger debit may already be visible while the callback is pending.
      // Compare physical funds separately from the retained accounting receipt.
      const credit = await wallet(i)-wallets[i];
      if (i===4 && stage==='Transfer') {
        assert.equal(row.last_refund,0n);
        assert.equal(row.refund_pending,entry.gross);
        assert.ok(credit===0n || credit===entry.gross-FEE);
      } else {
        assert.equal(credit,row.last_refund);
      }
      const debited = credit>0n ? credit+FEE : 0n;
      assert.equal((await held(i))+debited+(sweep?.gross??0n),deposits[i]);
      checkpoint['d'+(i+1)] = units(deposits[i],LOT);
      checkpoint['b'+(i+1)] = units(row.accepted,LOT);
      checkpoint['n'+(i+1)] = units(n ? n.stake+FEE : 0n,CIV);
      checkpoint['s'+(i+1)] = units(sweep?.gross??0n,LOT);
      checkpoint['r'+(i+1)] = units(paid,FEE);
    }
    checkpoints.push(checkpoint);
  }

  const receipts = new Set();
  for (const [i,p] of buyers.entries()) {
    const gross = deposits[i]-(abort ? 0n : bids[i]);
    if (gross===0n) {
      await assert.rejects(refund(p), /above fee|empty/);
      continue;
    }
    const id = await refund(p);
    if (i===4) await observe(id,'Transfer');
    const done = await wait(id,'Done');
    assert.equal(done.status,'Confirmed');
    if (i===4) await observe(id,'Done');
    const receipt = await payment(done.operation_id);
    assert.equal(receipt.id,(await buyer(p)).refund_operation.some);
    assert.equal(receipt.block.some,done.block.some);
    assert.equal(receipt.gross,gross);
    assert.equal(receipt.fee,FEE);
    assert.equal(key(receipt.ledger),key(c.icp));
    assert.equal(key(receipt.sender),key(c.swap));
    assert.equal(key(receipt.to),key(p));
    assert.equal(key(receipt.from),key(escrow[i]));
    assert.equal(receipt.sub.length,0);
    assert.equal(await wallet(i),wallets[i]+gross-FEE);
    assert.equal(await held(i),0n);
    assert.ok(!receipts.has(done.block.some));
    receipts.add(done.block.some);
    await assert.rejects(refund(p), /above fee|empty/);
  }
  assert.equal(receipts.size,abort ? 5 : 2);
  assert.equal(await treasury(),abort?0n:raised-5n*FEE);
  if (process.env.CDK_RSX_OBSERVATIONS) {
    await writeFile(process.env.CDK_RSX_OBSERVATIONS,JSON.stringify({
      workflow:'civic.payment', version:1, execution:checkpoints[0].execution, checkpoints,
    }),{flag:'wx'});
  }
  return {sale:checkpoints[1].sale, refunds:receipts.size};
}
