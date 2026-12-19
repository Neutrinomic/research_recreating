// Exercise a single member's largest pending-payout list on ordinary Wasm.
// This uses funded PocketIC accounts and a full sale. No stake seeding.
import assert from 'node:assert/strict';
import {args as installArgs, setup, DAY} from './harness.mjs';
import {key, waitForSettlements} from './launch.mjs';
import {readNat} from './ledgers.mjs';
import {checkClosedHistories} from './cert/history.mjs';

const rewards = {
  round_duration_seconds: DAY,
  reward_rate_transition_duration_seconds: 0n,
  initial_reward_rate_basis_points: 500n,
  final_reward_rate_basis_points: 500n,
};
export const args = ctx => installArgs(ctx, rewards);

export async function seed(ctx) {
  const env = await setup(ctx, {count:4, rewards});
  const {config:c, pic, buyers, outsider, call, transfer, balance} = env;
  const [owner] = buyers;
  const swap = (...args) => call('swap',outsider,...args);
  const as = (who,...args) => call('governance',who,...args);
  const read = (...args) => as(outsider,...args);
  const own = (...args) => as(owner,...args);
  const supply = () => readNat(pic,c.token,'icrc1_total_supply');
  const account = sub => balance(c.token,outsider,sub);
  const journals = () => Promise.all([1,3].map(async domain =>
    (await read('history_capacity',domain)).some));
  async function at(when) {
    assert.ok(BigInt(Math.floor(await pic.getTime()/1000)) <= when);
    await pic.setTime(Number(when)*1000);
    await pic.tick(40);
    assert.equal(BigInt(Math.floor(await pic.getTime()/1000)),when);
  }

  await swap('open_sale');
  for (const buyer of buyers) {
    await transfer(c.icp,buyer,c.swap,await swap('deposit_subaccount',buyer),c.max_bid);
    assert.equal(await call('swap',buyer,'confirm_bid'),c.max_bid);
  }
  assert.equal(await swap('close_sale'),'Committed');
  const ids = [];
  for (const buyer of buyers) ids.push(await swap('settle_buyer',buyer));
  await waitForSettlements(pic,swap,buyers,ids);
  await swap('launch');
  const initial = c.pool + c.reserve - 4n*c.token_fee;
  assert.equal(await supply(),initial);
  const id = (await read('member',owner)).some.id;
  const maturity = async () => (await own('maturity',id)).some;
  const poll = await own('propose','Voting rewards for all four',{tag:'Motion',value:null});
  assert.equal(await read('continue_roll',poll,0n),4n);
  for (const voter of buyers.slice(1)) await as(voter,'vote',poll,true);
  const decision = (await read('proposal',poll)).some;
  assert.equal(decision.status,'Adopted');
  const {genesis} = await read('reward_status');
  assert.equal(decision.deadline,genesis+4n*DAY);
  await at(decision.deadline);
  for (let i=0;i<16;i++) {
    const status = await read('settle_rewards');
    if (status.round===4n && status.phase==='Idle') break;
  }
  const earned = initial * 500n * DAY / (10_000n * 31_557_600n);
  const original = await maturity();
  assert.equal(original.free,earned);
  assert.deepEqual(original.pending,[]);
  assert.deepEqual((await journals()).map(x=>x.reserved),[0n,0n]);

  const due = decision.deadline + 7n*DAY;
  const orders = [];
  let free = earned;
  // Each request uses a fresh revision. None can start until all sixteen
  // are present. All 32 bytes of every payout subaccount are populated.
  const submit = (revision,sub) => own('disburse_maturity',id,5,revision,
    {some:{owner:outsider,subaccount:{some:sub}}});
  for (let i=0;i<16;i++) {
    const sub = new Uint8Array(32).fill(0xff-i);
    const prev = await maturity();
    assert.equal(prev.free,free);
    const amount = free*5n/100n;
    const request = await submit(prev.revision,sub);
    assert.equal(request,prev.revision+1n);
    orders.push({request,sub,amount});
    free -= amount;
    assert.equal(await account(sub),0n);
  }

  // Inspect the actual bytes from PocketIC before decoding the full list
  // with the generated client. Use the published per-method response cap.
  const method = ctx.baseline.wire.maturity;
  const {responseBytes} = ctx.baseline.descriptor.methods.find(m=>m.name==='maturity');
  const reply = await pic.queryCall({canisterId:c.governance,sender:owner,
    method:method.methodName,arg:method.encodeRequest([id])});
  assert.ok(reply.byteLength>0 && reply.byteLength<=responseBytes);
  const full = method.decodeResponse(reply).some;
  assert.deepEqual(full,await maturity());
  assert.equal(await read('maturity',id),null);
  assert.equal(full.pending.length,16);
  assert.equal(full.free,free);
  for (const [i,q] of full.pending.entries()) {
    const {amount,sub,request} = orders[i];
    assert.deepEqual([q.request,q.amount,key(q.to),key(q.sub),q.due],
      [request,amount,key(outsider),key(sub),due]);
    assert.deepEqual([q.operation_id,q.execution],[null,null]);
  }
  const booked = await journals();
  assert.deepEqual(booked.map(x=>x.reserved),[32n,32n]);
  const seventeenth = new Uint8Array(32).fill(0xaa);
  assert.ok((free*5n/100n)*95n/100n>=c.token_fee);
  await assert.rejects(submit(full.revision,seventeenth),/maturity queue full/);
  assert.deepEqual(await maturity(),full);
  assert.deepEqual(await journals(),booked);
  await at(due-1n);
  await assert.rejects(read('finalize_maturity',id),/not due/);
  assert.deepEqual(await maturity(),full);
  assert.equal(await supply(),initial);

  // One timer wake per due head. Verify order and supply after every wake
  // without manually progressing the queue.
  let minted = 0n;
  const blocks = [];
  for (const [i,order] of orders.entries()) {
    await at(due + 61n*BigInt(i+1));
    const paid = await maturity();
    assert.equal(paid.latest.some.request,order.request);
    blocks.push(paid.latest.some.block);
    assert.deepEqual(paid.pending,full.pending.slice(i+1));
    assert.equal(paid.free,free);
    assert.equal(await account(order.sub),order.amount);
    minted += order.amount;
    assert.equal(await supply(),initial+minted);
  }
  assert.equal(minted,earned-free);
  assert.equal(new Set(blocks).size,16);
  await at(due+DAY);
  await assert.rejects(read('finalize_maturity',id),/no pending/);
  const payments = await read('payments',1n,64);
  assert.equal(payments.length,16);
  assert.equal(new Set(payments.map(p=>key(p.memo))).size,16);
  for (const [i,block] of blocks.entries()) {
    const p = payments.find(x=>x.block?.some===block);
    assert.deepEqual([p.gross,p.fee,p.failed,key(p.to),key(p.sub)],
      [orders[i].amount,0n,false,key(outsider),key(orders[i].sub)]);
    assert.ok(p.created_at_time>=due*1_000_000_000n);
    assert.equal(await read('reconcile_payment',p.id,block),block);
    assert.equal(await account(orders[i].sub),orders[i].amount);
  }
  assert.equal(await account(),0n);
  assert.equal(await account(seventeenth),0n);
  assert.equal(await supply(),initial+minted);
  assert.deepEqual((await journals()).map(x=>x.reserved),[0n,0n]);
  await checkClosedHistories(env,ctx.baseline,[['governance',1],['governance',3]]);
  const result = {queue:16,refused:17,wireBytes:reply.byteLength,responseBytes,
    before:initial,earned,free,minted,after:await supply(),blocks};
  console.log('Single-neuron payout queue verified',JSON.stringify(result,
    (_,value)=>typeof value==='bigint'?String(value):value));
  return result;
}
