// Fixed locks, active countdowns and expired seats have distinct SNS behavior.
import assert from 'node:assert/strict';
import {setup, DAY, UNIT} from './harness.mjs';
import {waitForSettlements,submitBatch} from './launch.mjs';
import {checkClosedHistories} from './cert/history.mjs';
export {args} from './harness.mjs';

const YEAR = 365n*DAY + DAY/4n;
const U32_MAX = (1n<<32n) - 1n;
const U64_MAX = (1n<<64n) - 1n;
const rewards = {
  round_duration_seconds: DAY,
  reward_rate_transition_duration_seconds: 0n,
  initial_reward_rate_basis_points: 500n,
  final_reward_rate_basis_points: 500n,
};

export async function seed(ctx) {
  return lockScenario(ctx,false);
}

export async function lockScenario(ctx,relative) {
  const fee = 10_000n;
  const env = await setup(ctx, {count:4, min_bid:3n*UNIT, pool:4n*(100n*UNIT+fee), rewards});
  const {pic, config:c, buyers, outsider:signer, call, transfer, balance} = env;
  const [owner, proposer, voter, legacy] = buyers;
  const swap = (...args) => call('swap',signer,...args);
  const as = (who,...args) => call('governance',who,...args);
  const read = (...args) => as(signer,...args);
  const act = (...args) => as(owner,...args);
  const seat = async id => (await read('get_neuron',id)).some;
  const power = id => read('voting_power',id);
  const member = async who => (await read('member',who)).some;
  const history = async () => (await read('history_capacity',1)).some;
  const set = (id,target) => act('set_dissolve_timestamp',id,target);
  const now = async () => BigInt(Math.floor(await pic.getTime()/1000));
  async function at(seconds) {
    assert.ok(await now() <= seconds);
    await pic.setTime(Number(seconds)*1000);
    await pic.tick(40);
    assert.equal(await now(),seconds);
  }

  await swap('open_sale');
  for (const who of buyers) {
    await transfer(c.icp,who,c.swap,await swap('deposit_subaccount',who),c.max_bid);
    assert.equal(await call('swap',who,'confirm_bid'),c.max_bid);
  }
  assert.equal(await swap('close_sale'),'Committed');
  const ids = [];
  for (const who of buyers) ids.push(await swap('settle_buyer',who));
  await waitForSettlements(pic,swap,buyers,ids);
  await swap('launch');

  const parent = (await member(owner)).id, memo = 0x7a11n;
  await act('split_neuron',parent,20n*UNIT,memo);
  await pic.tick(40);
  const made = (await read('split_status',owner,memo)).some;
  assert.equal(made.status,'Confirmed');
  const child = made.child;
  const maturity = async () => (await act('maturity',child)).some;
  const exit = () => act('disburse_neuron',child,null,0n,null);
  const birth = await seat(child);
  assert.equal(birth.delay,YEAR);
  await act('set_neuron_motion_key',child,0n,{some:signer});
  const start = await now();
  const prior = await history();
  for (const who of [signer,proposer])
    await assert.rejects(as(who,'set_dissolve_timestamp',child,start+2n*YEAR),/not the neuron owner/);
  for (const target of [start-1n,start,start+YEAR-1n,start+YEAR,start+YEAR+U32_MAX+1n,U64_MAX])
    await assert.rejects(set(child,target),/set_dissolve_timestamp refused/);
  assert.deepEqual(await history(),prior);
  assert.deepEqual(await seat(child),birth);

  // The pending election keeps both preimages even though the owner
  // extends both positions before the scan reaches either of them.
  const before = [await power(parent),await power(child)];
  const poll = await as(proposer,'propose','Keep old lock weights',{tag:'Motion',value:null});
  const next = await history();
  await set(child,start+2n*YEAR);
  const block = (await read('history_page',1,next.written,1)).blocks[0];
  const payload = Buffer.from(block.block.disclosure.value.payload);
  assert.equal(payload[5],13);
  assert.equal(payload.readBigUInt64BE(6),child);
  assert.equal(payload.readInt32BE(14),0);
  assert.deepEqual({...await seat(child)},{...birth,delay:2n*YEAR});
  assert.equal((await seat(parent)).delay,YEAR);
  await set(parent,start+YEAR+U32_MAX);
  assert.equal((await seat(parent)).delay,8n*YEAR);
  assert.ok(await power(parent)>before[0]);
  assert.ok(await power(child)>before[1]);
  assert.equal(await read('continue_roll',poll,0n),5n);
  const ballots = await read('ballots',poll,0n,128);
  assert.deepEqual([parent,child].map(id=>ballots.find(b=>b.id===id).power),before);
  await act('vote_neuron',poll,child,true);
  await as(voter,'vote',poll,true);
  const adopted = (await read('proposal',poll)).some;
  assert.equal(adopted.status,'Adopted');
  await act('set_neuron_motion_key',child,1n,null);
  await at(adopted.deadline);
  for (let i=0;i<16 && (await maturity()).free===0n;i++) await read('settle_rewards');
  const earned = await maturity();
  assert.ok(earned.free>0n);
  await act('stake_maturity',child,100,earned.revision);
  const staked = await maturity();
  assert.equal(staked.staked,earned.free);

  // The older relative API keeps its original post-expiry countdown.
  await as(legacy,'start_dissolving');
  await act('start_dissolving_neuron',child);
  const end = (await seat(child)).unlock;
  await at(end-1n);
  await as(legacy,'extend_delay',YEAR);
  const old = await member(legacy);
  assert.equal(old.unlock,end-1n+YEAR);
  assert.equal(old.delay,0n);
  await assert.rejects(set(child,end),/delay must increase/);
  if(relative){
    const row=await seat(child);
    await act('increase_dissolve_delay',child,1,row.delay,row.unlock,row.since,false);
  } else await set(child,end+1n);
  const running = await seat(child);
  assert.deepEqual([running.delay,running.unlock,running.since],[0n,end+1n,0n]);
  await at(end);
  assert.equal((await maturity()).staked,earned.free);
  await assert.rejects(exit(),/stake locked or empty/);

  // At the exact unlock second, release maturity once and relock as a
  // fixed one-second, non-voting seat. Nothing may restart the old clock.
  await at(end+1n);
  await assert.rejects(set(child,end+1n),/delay must increase/);
  if(relative) {
    const {delay,unlock,since}=running;
    const terms=[child,1,delay,unlock,since];
    const prior=await history();
    await assert.rejects(act('increase_dissolve_delay',...terms,false),/relock/);
    await assert.rejects(as(signer,'increase_dissolve_delay',...terms,true),/owner/);
    assert.deepEqual(await history(),prior);
    const method=ctx.baseline.wire.increase_dissolve_delay;
    const requests=[0,1].map(()=>({canisterId:c.governance,sender:owner,method:method.methodName,
      payload:method.encodeRequest([...terms,true])}));
    const replies=(await submitBatch(pic,requests)).map(data=>method.decodeResponse(data));
    assert.equal(replies.filter(x=>Object.hasOwn(x,'ok')).length,1);
    assert.equal(replies.filter(x=>x.err && /review/.test(x.err)).length,1);
    assert.equal((await history()).written,prior.written+1n);
  } else await set(child,end+2n);
  const relocked = await seat(child);
  assert.deepEqual([relocked.delay,relocked.unlock,relocked.since],[1n,0n,end+1n]);
  assert.equal(await power(child),0n);
  const released = await maturity();
  assert.deepEqual([released.free,released.staked,released.revision],
    [earned.free,0n,staked.revision+1n]);
  await assert.rejects(exit(),/stake locked or empty/);
  await at(end+3n);
  assert.deepEqual(await seat(child),relocked);
  await act('start_dissolving_neuron',child);
  await at(end+4n);
  const payment = await exit();
  await pic.tick(40);
  assert.equal((await read('payment_status',payment)).some.status,'Confirmed');
  assert.equal((await seat(child)).stake,0n);
  assert.equal(await balance(c.token,owner),20n*UNIT-2n*fee);
  assert.equal((await member(owner)).stake,80n*UNIT);
  assert.deepEqual(await maturity(),released);
  await assert.rejects(set(child,end+DAY),/stake unavailable/);
  await checkClosedHistories(env,ctx.baseline,[['governance',1],['governance',3]]);
  console.log('Dissolve timestamp verified',JSON.stringify({
    parent:String(parent),child:String(child),released:String(released.free),
    payout:String(20n*UNIT-2n*fee),frozenWeights:2,
  }));
  return {frozenWeights:2, settledExits:1};
}
