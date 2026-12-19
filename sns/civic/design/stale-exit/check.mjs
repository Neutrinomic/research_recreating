// Rehearse delayed finalization and exits with existing installed Civic and two real local ledgers.
import assert from 'node:assert/strict';
import {setup, DAY, UNIT} from '../../test/harness.mjs';
import {key, waitForSettlements} from '../../test/launch.mjs';
export {args} from '../../test/harness.mjs';

const motion = {tag: 'Motion', value: null};

export async function seed(ctx) {
  const {pic, config: c, buyers, outsider: small, sender, call, transfer, balance} =
    await setup(ctx, {count: 4});
  const [first, large] = buyers;
  assert.equal(new Set([sender, ...buyers, small].map(p => p.toText())).size, 6);
  const swap = (...args) => call('swap', small, ...args);
  const as = (who, ...args) => call('governance', who, ...args);
  const read = (...args) => as(first, ...args);
  const member = async who => (await read('member', who)).some;
  const wallet = who => balance(c.token, who);
  const vault = async who => balance(c.token, c.governance, await read('staking_account', who));
  const now = async () => BigInt(Math.floor(await pic.getTime() / 1000));
  const proposal = async id => (await read('proposal', id)).some;
  const disburse = who => as(who, 'disburse');
  const history = async domain => (await read('history_capacity', domain)).some;
  const blocks = new Set();

  async function wait(id, expected) {
    for (let round = 0; round < 120; round++) {
      const row = (await read('payment_status', id)).some;
      assert.equal(row.id, id);
      if (row.status === expected) return row;
      assert.equal(row.status, 'Pending');
      await pic.tick(4);
    }
    assert.fail('payment ' + id + ' did not reach ' + expected);
  }

  async function receipt(who, id, stage, generation, gross) {
    const row = await wait(id, 'Confirmed');
    const exit = (await read('stake_exit', who)).some;
    const payment = (await read('payment', row.operation_id)).some;
    assert.equal(exit.execution, id);
    assert.equal(exit.operation_id, row.operation_id);
    assert.equal(exit.stage, stage);
    assert.equal(exit.generation, generation);
    assert.deepEqual(exit.block, row.block);
    assert.deepEqual(payment.block, row.block);
    assert.equal(typeof row.block.some, 'bigint');
    assert.ok(!blocks.has(row.block.some), 'each exit leg has its own CIV receipt');
    blocks.add(row.block.some);
    assert.equal(key(payment.to), key(stage === 'Fees' ? c.governance : who));
    assert.equal(key(payment.from), key(await read('staking_account', who)));
    assert.equal(key(payment.ledger), key(c.token));
    assert.equal(payment.gross, gross);
    assert.equal(payment.fee, c.token_fee);
    return payment;
  }

  async function publish(who, title, action = motion) {
    const id = await as(who, 'propose', title, action);
    const p = await proposal(id);
    if (p.status === 'Building') await read('continue_roll', id, p.cursor);
    assert.equal((await proposal(id)).status, 'Open');
    return id;
  }

  await swap('open_sale');
  for (const who of buyers) {
    await transfer(c.icp, who, c.swap, await swap('deposit_subaccount', who), 3n * UNIT);
    assert.equal(await call('swap', who, 'confirm_bid'), 3n * UNIT);
  }
  assert.equal(await swap('close_sale'), 'Committed');
  const ids = [];
  for (const who of buyers) ids.push(await swap('settle_buyer', who));
  await waitForSettlements(pic, swap, buyers, ids);
  assert.equal(await swap('launch'), null);
  const allocation = c.pool / 4n - c.token_fee;
  assert.equal((await member(large)).stake, allocation);
  assert.equal(await vault(large), allocation);

  // Four decision records, one of which still needs its first page.
  const feeChange = {tag:'ChangeFee',value:{revision:0n,fee:2n*UNIT}};
  const groups = [];
  for (let i=0;i<4;i++) {
    const owner=buyers[i];
    const id = i===3 ? await as(owner,'propose','Not yet paged',feeChange)
                     : await publish(owner,'Lock test '+i,feeChange);
    if(i===1) await as(first,'vote',id,true);
    await as(owner,'start_dissolving');
    const n=await member(owner);
    assert.equal(n.held,UNIT);
    assert.equal(n.fees,0n);
    assert.ok(n.unlock>await now()+180n*DAY);
    groups.push({owner,id,unlock:n.unlock});
  }
  assert.equal((await proposal(groups[3].id)).status,'Building');
  const end=groups.map(g=>g.unlock).reduce((a,b)=>a>b?a:b);
  // A single jump to unlock, no intermediate timer wakes. The governance
  // timer retires at most one expired open proposal during this turn.
  await pic.setTime(Number(end+1n)*1000);
  await pic.tick(40);
  const backlog = [];
  for(const g of groups) {
    const {owner,id}=g;
    const p=await proposal(id);
    backlog.push(p.status);
    if(p.status==='Open'||p.status==='Building'){
      assert.ok(await now()>=g.unlock);
      const n=await member(owner);
      assert.equal(n.held,UNIT);
      await assert.rejects(disburse(owner),/pending proposal fee or withdrawal/);
      assert.deepEqual(await member(owner),n);
      assert.equal(await vault(owner),allocation);
      assert.equal(await wallet(owner),0n);
      assert.equal(await read('stake_exit',owner),null);
    }
  }
  assert.deepEqual(backlog,['Rejected','Open','Open','Building']);
  const target=['Rejected','Adopted','Rejected','Cancelled'];
  for(const [i,{owner,id}] of groups.entries()){
    if(i===3) {
      await assert.rejects(read('continue_roll',id,0n),/roll cancelled at timeout/);
      assert.equal((await proposal(id)).status,'Cancelled');
    }
    assert.equal(await read('finalize',id),target[i]);
    assert.equal(await read('finalize',id),target[i]);
    const n=await member(owner);
    assert.equal(n.held,0n);
    const charge=target[i]==='Rejected'?UNIT:0n;
    assert.equal(n.fees,charge);
    if(charge) await receipt(owner,await disburse(owner),'Fees',1n,charge);
    const effect=await disburse(owner);
    await receipt(owner,effect,'Disburse',charge?2n:1n,allocation-charge);
    assert.equal(await disburse(owner),effect);
    assert.equal(await wallet(owner),allocation-charge-c.token_fee);
    assert.equal(await vault(owner),0n);
    assert.equal((await member(owner)).stake,0n);
    assert.equal((await member(owner)).fees,0n);
  }
  assert.equal((await read('stats')).open,0n);
  assert.equal((await history(3)).reserved,0n);
  assert.equal(blocks.size,6);
  assert.equal(await wallet(c.governance),c.reserve+2n*(UNIT-c.token_fee));
  // All four vaults have been emptied. Even when all the voters leave,
  // the existing approval must remain executable until its natural expiry.
  assert.equal((await history(1)).reserved,1n);
  const approved=groups[1].id;
  await assert.rejects(read('execute_fee',approved),/timelock/);
  const when=(await proposal(approved)).decided+DAY;
  await pic.setTime(Number(when)*1000);
  await pic.tick(5);
  await read('execute_fee',approved);
  assert.equal((await read('stats')).fee,2n*UNIT);
  assert.equal((await proposal(approved)).status,'Executed');
  await assert.rejects(read('execute_fee',approved),/already executed/);
  assert.equal((await history(1)).reserved,0n);
  assert.equal((await history(3)).reserved,0n);
  for(const g of groups) assert.equal(await vault(g.owner),0n);
  console.log('Delayed finalization verified',JSON.stringify({wasm:ctx.baseline.wasmSha256,
      backlog,target,withdrawals:4,charges:2,uniqueBlocks:blocks.size,executedAfterExit:true,
      historyHeld:String((await history(1)).reserved),
      treasury:String(await wallet(c.governance))}));
  return {withdrawals:4,charges:2,receipts:blocks.size};
}
