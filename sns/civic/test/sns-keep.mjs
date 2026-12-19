// Same-image KEEP on all three roles with a real CIV issuer. Custody,
// counted rewards, an early decision and two payout orders span the upgrade.
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {setup, launchArgs, DAY, UNIT} from './harness.mjs';
import {key, waitForSettlements} from './launch.mjs';
import {readNat} from './ledgers.mjs';
import {keepImage} from './chunks.mjs';
import {checkClosedHistories} from './cert/history.mjs';
export {args} from './harness.mjs';

const rewards = {
  round_duration_seconds: DAY,
  reward_rate_transition_duration_seconds: 730n*DAY,
  initial_reward_rate_basis_points: 500n,
  final_reward_rate_basis_points: 200n,
};
const some = value => ({some:value});

export async function seed(ctx) {
  const fee = 10_000n;
  const env = await setup(ctx, {count:4, min_bid:3n*UNIT, pool:4n*(100n*UNIT+fee), rewards});
  const {pic, config:c, buyers, outsider, sender, call, transfer, balance} = env;
  const [owner,b,d,late] = buyers;
  const swap = (...args) => call('swap', outsider, ...args);
  const root = (...args) => call('root', outsider, ...args);
  const roles = ['governance','swap','root'];
  const as = (who,...args) => call('governance',who,...args);
  const read = (...args) => as(outsider,...args);
  const act = (...args) => as(owner,...args);
  const wallet = (who,sub) => balance(c.token,who,sub);
  const supply = () => readNat(pic,c.token,'icrc1_total_supply');
  const status = () => read('reward_status');
  async function at(seconds) {
    assert.ok(BigInt(Math.floor(await pic.getTime()/1000)) <= seconds);
    await pic.setTime(Number(seconds)*1000);
    await pic.tick(40);
    assert.equal(BigInt(Math.floor(await pic.getTime()/1000)),seconds);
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
  const {genesis} = await status();
  const seats = await Promise.all(buyers.map(async who => (await read('member',who)).some.id));
  const parent = seats[0];
  const maturity = async (index=0) => (await as(buyers[index],'maturity',seats[index])).some;
  const memo = 0x517n;
  const split = await act('split_neuron',parent,20n*UNIT,memo);
  await pic.tick(40);
  const made = (await read('split_status',owner,memo)).some;
  assert.equal(made.status,'Confirmed');
  assert.equal(made.execution,split);
  const child = made.child;
  const account = async id => (await read('neuron_account',id)).some;
  const source = await account(parent), target = await account(child);
  const exit = async () => (await read('neuron_exit',child)).some;
  await act('start_dissolving_neuron',child);
  await at(genesis+366n*DAY);
  const partial = await act('disburse_neuron',child,some(5n*UNIT),0n,null);
  await pic.tick(40);
  assert.equal((await read('payment_status',partial)).some.status,'Confirmed');
  assert.equal((await exit()).generation,1n);
  assert.equal(await wallet(owner),5n*UNIT-fee);
  const retainedSupply = c.pool+c.reserve-6n*fee;
  assert.equal(await supply(),retainedSupply);

  async function adopt(title) {
    const poll = await act('propose',title,{tag:'Motion',value:null});
    assert.equal(await read('continue_roll',poll,0n),5n);
    for (const voter of [b,d]) await as(voter,'vote',poll,true);
    const decision = (await read('proposal',poll)).some;
    assert.equal(decision.status,'Adopted');
    assert.equal((await read('reward_vote_deadline',poll)).some,decision.deadline);
    return decision;
  }
  async function reach(phase,round) {
    for (let i=0;i<16;i++) {
      const current = await status();
      if (current.phase===phase && current.target_round===round) return current;
      await read('settle_rewards');
    }
    assert.fail('reward processing stalled before '+phase+' at round '+round);
  }

  const first = await adopt('Earn before the upgrade');
  await at(first.deadline);
  const earned = await reach('Idle',370n);
  assert.equal(earned.last_proposals,1n);
  const original = await maturity();
  const sub = new Uint8Array(32).fill(0x71);
  const to = some({owner:outsider,subaccount:some(sub)});
  const firstRequest = await act('disburse_maturity',parent,40,original.revision,to);
  const secondRequest = await act('disburse_maturity',parent,100,(await maturity()).revision,null);
  const queued = await maturity();
  const due = first.deadline+7n*DAY;
  const portion = original.free*40n/100n;
  assert.equal(queued.free,0n);
  assert.deepEqual(queued.pending.map(q=>[q.request,q.amount,key(q.to),key(q.sub),q.due,q.execution]),[
    [firstRequest,portion,key(outsider),key(sub),due,null],
    [secondRequest,original.free-portion,key(owner),'',due,null],
  ]);

  const second = await adopt('Resume counted votes');
  await at(first.deadline+DAY);
  const carried = await reach('Idle',371n);
  const third = await adopt('Keep the late ballot window');
  await at(second.deadline);
  const event = await reach('Crediting',374n);
  assert.equal(event.active_distributed,0n);
  assert.ok(event.active_budget>0n);
  assert.equal(event.total_distributed,earned.total_distributed);
  const hash = createHash('sha256').update(env.wasm).digest('hex');
  async function custody() {
    for (const role of roles) {
      const {some:origins} = await call(role,outsider,'custody_origins');
      assert.deepEqual(origins.map(o=>[key(o.app),key(o.wasm_hash),o.controllers.map(key)]),
        [[key(env.app),hash,[key(sender)]]]);
      assert.deepEqual({...await call(role,outsider,'reward_parameters')},rewards);
    }
    assert.deepEqual((await pic.getControllers(env.app)).map(key),[key(c.root)]);
    const record = (await root('app_custody',env.app)).some;
    assert.equal(record.status,'Secured');
    assert.equal(record.execution,null);
    const history = await root('history_page',5,0n,16);
    assert.deepEqual(history.blocks.map(({block})=>block.disclosure.value.payload[5]),[8,9,11]);
    return {record,history,sale:await swap('sale')};
  }
  const snapshot = async () => ({
    custody:await custody(),
    terms:await read('reward_parameters'), event:await status(),
    voters:await Promise.all(buyers.map((_,i)=>maturity(i))),
    neurons:await act('my_neurons',0n,8n), split:await read('split_status',owner,memo),
    accounts:[await account(parent),await account(child)], exit:await exit(),
    counted:await read('ballots',second.id,0n,128),
    proposal:await read('proposal',third.id), ballots:await read('ballots',third.id,0n,128),
    deadline:await read('reward_vote_deadline',third.id),
    capacity:[await read('history_capacity',1),await read('history_capacity',3)],
    payments:await read('payments',1n,16), supply:await supply(),
    balances:[await wallet(c.governance,source),await wallet(c.governance,target),
              await wallet(owner),await wallet(outsider,sub),await wallet(c.governance)],
  });
  for (const role of roles) {
    const paused = await call(role,sender,'set_dispatch_paused',true);
    assert.deepEqual({...paused},{paused:true,pending_call_callbacks:0n,pending_timer_callbacks:0});
  }
  const before = await snapshot();
  assert.deepEqual({...before.terms},rewards);
  assert.deepEqual(before.balances,[80n*UNIT,15n*UNIT-fee,5n*UNIT-fee,0n,c.reserve]);
  assert.deepEqual(before.voters[0],queued);
  assert.deepEqual(before.neurons.map(n=>[n.id,n.stake]),[[parent,80n*UNIT],[child,15n*UNIT-fee]]);
  // Neither a new launch schedule nor an alternate app recipient may take
  // effect on a KEEP. Vary each input independently to check the encoding.
  const image = ctx.baseline;
  const altered = {...rewards,initial_reward_rate_basis_points:900n,final_reward_rate_basis_points:800n};
  const alternate = env.origins.map(o=>({...o,controllers:[outsider]}));
  const arg = image.constructor.encode(launchArgs(image,c,altered,alternate));
  assert.notDeepEqual(arg,image.constructor.encode(launchArgs(image,c,rewards,alternate)));
  assert.notDeepEqual(arg,image.constructor.encode(launchArgs(image,c,altered)));
  for (const role of roles) await keepImage(pic,sender,c[role],image,arg);
  assert.deepEqual(await snapshot(),before);
  assert.equal(await act('split_neuron',parent,20n*UNIT,memo),split);
  await assert.rejects(act('disburse_neuron',child,some(5n*UNIT),0n,to),/stale/);
  await assert.rejects(act('disburse_maturity',parent,40,original.revision,null),/stale/);
  assert.equal(await read('maturity',parent),null);

  // The counted shares must move into the right balances once. A late
  // ballot belongs only to the next event and cannot reopen the motion.
  const resumed = await reach('Idle',374n);
  assert.equal(resumed.last_proposals,1n);
  assert.equal(resumed.last_budget,event.active_budget);
  assert.ok(resumed.last_distributed>0n);
  assert.equal(resumed.total_distributed,earned.total_distributed+resumed.last_distributed);
  // Independently sum the three daily rates plus the carried whole units.
  // Keep the fractional budget until each frozen share is rounded down.
  const dayRate = day => 200n*730n**2n+300n*(730n-day)**2n;
  const scale = 730n**2n*10_000n*1461n;
  const budget = carried.carried*scale+retainedSupply*4n*(dayRate(372n)+dayRate(373n)+dayRate(374n));
  assert.equal(event.active_budget,budget/scale);
  let credited = 0n;
  for (const [i,prior] of before.voters.entries()) {
    const delta = (await maturity(i)).free-prior.free;
    const ballot = before.counted.find(row=>row.id===seats[i]);
    assert.equal(ballot.vote,i===3 ? 0 : 1);
    assert.equal(delta,i===3 ? 0n : budget*ballot.power/(scale*second.yes));
    credited += delta;
  }
  assert.equal(credited,resumed.last_distributed);
  assert.deepEqual(await read('settle_rewards'),resumed);
  await as(late,'vote',third.id,false);
  const closed = (await read('proposal',third.id)).some;
  for (const name of ['status','decided','yes','deadline']) assert.equal(closed[name],third[name]);
  assert.ok(closed.no>0n);
  await at(third.deadline);
  const finished = await reach('Idle',375n);
  assert.equal(finished.last_proposals,1n);
  assert.ok((await maturity(3)).free>0n);
  // One new day at the ORIGINAL declining rate, no carried rounds.
  const finalBudget = retainedSupply*dayRate(375n)*4n;
  assert.equal(finished.last_budget,finalBudget/scale);
  assert.equal((await maturity(3)).free,finalBudget*closed.no/(scale*(closed.yes+closed.no)));

  await at(due-1n);
  await assert.rejects(read('finalize_maturity',parent),/not due/);
  assert.deepEqual((await maturity()).pending,queued.pending);
  assert.equal(await wallet(outsider,sub),0n);
  assert.equal(await wallet(owner),5n*UNIT-fee);
  assert.equal(await supply(),retainedSupply);
  // Give the restarted timer a turn for each queued order, then an extra
  // turn. No helper is needed, and no retry can create a third issuance.
  for (const offset of [61n,122n,183n]) await at(due+offset);
  const paid = await maturity();
  assert.deepEqual(paid.pending,[]);
  assert.equal(paid.latest.some.request,secondRequest);
  await assert.rejects(read('finalize_maturity',parent),/no pending/);
  assert.equal(await wallet(outsider,sub),portion);
  assert.equal(await wallet(outsider),0n);
  assert.equal(await wallet(owner),5n*UNIT-fee+original.free-portion);
  assert.equal(await supply(),retainedSupply+original.free);
  const payments = await read('payments',1n,16);
  assert.equal(payments.length,4);
  assert.equal(new Set(payments.map(p=>p.block.some)).size,4);
  const mints = payments.filter(p=>p.fee===0n).sort((a,b)=>Number(a.block.some-b.block.some));
  assert.equal(mints.length,2);
  for (const [i,p] of mints.entries()) {
    const q = queued.pending[i];
    assert.deepEqual([p.gross,key(p.to),key(p.sub)],[q.amount,key(q.to),key(q.sub)]);
    assert.ok(p.created_at_time>=due*1_000_000_000n);
    assert.equal(await read('reconcile_payment',p.id,p.block.some),p.block.some);
  }
  assert.equal(paid.latest.some.block,mints[1].block.some);
  // The owner can still drain the child's remaining principal at generation one.
  const rest = await act('disburse_neuron',child,null,1n,null);
  await pic.tick(40);
  assert.equal((await read('payment_status',rest)).some.status,'Confirmed');
  assert.equal((await exit()).generation,2n);
  assert.equal(await wallet(c.governance,target),0n);
  assert.equal(await wallet(c.governance,source),80n*UNIT);
  assert.equal(await wallet(owner),20n*UNIT-3n*fee+original.free-portion);
  assert.equal(await supply(),retainedSupply+original.free-fee);
  assert.deepEqual(await custody(),before.custody);
  await checkClosedHistories(env,image,[['governance',1],['governance',3],['root',5]]);
  console.log('Three-role KEEP verified with custody, counted votes, late ballot, two mints and child exit');
  return {credited, minted:original.free, payouts:2, generation:2};
}
