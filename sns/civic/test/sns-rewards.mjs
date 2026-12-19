// A real local sale with fixed issuance, then a second sale with a dedicated
// CIV issuer. Only governance is restored in the lost mint reply experiment.
import assert from 'node:assert/strict';
import {IDL} from '@icp-sdk/core/candid';
import {Principal} from '@icp-sdk/core/principal';
import {setup, DAY, UNIT} from './harness.mjs';
import {key, waitForSettlements} from './launch.mjs';
import {readNat} from './ledgers.mjs';
import {checkClosedHistories} from './cert/history.mjs';
export {args} from './harness.mjs';

const motion = {tag:'Motion', value:null};
const parameters = {
  round_duration_seconds: DAY,
  reward_rate_transition_duration_seconds: 0n,
  initial_reward_rate_basis_points: 500n,
  final_reward_rate_basis_points: 500n,
};
// Supply after five settlement fees is 73.05 CIV. At 5% over a 365.25-day
// year this yields exactly 1,000,000 atomic units of maturity per day.
const daily = 1_000_000n;
const initialSupply = 7_305_000_000n;
const recipient = (owner, subaccount = null) => ({some:{owner, subaccount}});
const accountBytes = Uint8Array.from({length:32}, (_,i) => i+1);
const blob = IDL.Vec(IDL.Nat8);
const value = IDL.Rec();
value.fill(IDL.Variant({
  Text:IDL.Text, Nat:IDL.Nat, Int:IDL.Int, Blob:blob,
  Array:IDL.Vec(value), Map:IDL.Vec(IDL.Tuple(IDL.Text,value)),
}));

async function launch(ctx, options) {
  const env = await setup(ctx, options);
  const {config:c, pic, sender, buyers, outsider, call, transfer} = env;
  assert.equal(new Set([sender, ...buyers, outsider].map(p=>p.toText())).size, buyers.length+2);
  const as = (who,...args) => call('governance', who, ...args);
  const read = (...args) => as(outsider, ...args);
  const swap = (...args) => call('swap', outsider, ...args);
  const supply = () => readNat(pic, c.token, 'icrc1_total_supply');
  const proposal = async id => (await read('proposal',id)).some;
  const seats = new Map();
  const id = user => seats.get(user);
  const maturity = async user => (await as(user,'maturity',id(user))).some;

  await swap('open_sale');
  for (const owner of buyers) {
    await transfer(c.icp, owner, c.swap, await swap('deposit_subaccount',owner), c.max_bid);
    assert.equal(await call('swap',owner,'confirm_bid'), c.max_bid);
  }
  assert.equal(await swap('close_sale'), 'Committed');
  const ids = [];
  for (const owner of buyers) ids.push(await swap('settle_buyer',owner));
  await waitForSettlements(pic, swap, buyers, ids);
  await swap('launch');
  assert.equal((await read('stats')).live,true);
  for (const owner of buyers) seats.set(owner,(await read('member',owner)).some.id);
  assert.equal(new Set(seats.values()).size,buyers.length);
  assert.equal(await supply(),c.pool+c.reserve-BigInt(buyers.length)*c.token_fee);

  async function publish(owner) {
    const poll = await as(owner,'propose','Local participation',motion);
    assert.equal(await read('continue_roll',poll,0n),BigInt(buyers.length));
    assert.equal((await proposal(poll)).status,'Open');
    return poll;
  }
  return {...env,as,read,supply,id,maturity,proposal,publish};
}

async function fixedSupply(ctx) {
  const {buyers,as,read,publish,proposal,supply,advance,id} = await launch(ctx,{count:4});
  const [a,b,c,d] = buyers;
  const initial = await supply();
  assert.equal((await read('reward_parameters')).initial_reward_rate_basis_points,0n);
  assert.equal((await read('reward_status')).enabled,false);
  const poll = await publish(a);
  await as(b,'vote',poll,true);
  await as(c,'vote',poll,true);
  assert.equal((await proposal(poll)).status,'Adopted');
  assert.equal(await read('reward_vote_deadline',poll),null);
  await assert.rejects(as(d,'vote',poll,false),/not open|deadline/);
  await advance(5n*DAY);
  await assert.rejects(read('settle_rewards'),/disabled/);
  await assert.rejects(as(a,'disburse_maturity',id(a),100,0n,null),/disabled|inactive/);
  assert.equal((await read('reward_status')).total_distributed,0n);
  assert.equal(await supply(),initial);
}

async function at(pic, seconds) {
  assert.ok(BigInt(Math.floor(await pic.getTime()/1000)) <= seconds, 'clock must not go backwards');
  await pic.setTime(Number(seconds)*1000);
  await pic.tick(40);
  assert.equal(BigInt(Math.floor(await pic.getTime()/1000)),seconds);
}

async function settle(env, round) {
  for (let i=0;i<32;i++) {
    const s = await env.read('settle_rewards');
    if (s.round === round && s.phase === 'Idle') return s;
    await env.pic.tick(4);
  }
  assert.fail('reward processing stalled before round ' + round);
}

async function earn(env) {
  const {as,read,buyers:[a,b,c,d,e],proposal,publish,pic,id,maturity,supply} = env;
  const initial = await read('reward_status');
  assert.equal(initial.enabled,true);
  assert.equal(initial.round,0n);
  assert.equal(await supply(),initialSupply);
  for (const role of ['governance','swap','root'])
    assert.deepEqual({...await env.call(role,a,'reward_parameters')},parameters);
  await as(c,'follow',id(b));
  const bRevision = (await maturity(b)).revision;
  await as(b,'set_auto_stake_maturity',id(b),true,bRevision);
  assert.equal((await maturity(b)).auto_stake,true);
  const poll = await publish(a);
  await as(b,'vote',poll,true); // C follows B. Three of five ballots decide.
  const decision = await proposal(poll);
  assert.equal(decision.status,'Adopted');
  assert.equal(decision.deadline,initial.genesis + 4n*DAY);
  assert.equal((await read('reward_vote_deadline',poll)).some,decision.deadline);
  assert.equal((await read('stats')).open,0n);
  assert.equal((await read('member',a)).some.held,0n);
  await at(pic,decision.deadline-1n);
  const empty = await settle(env,3n);
  assert.equal(empty.carried,3n*daily);
  assert.equal(empty.total_distributed,0n);
  await as(d,'vote_neuron',poll,id(d),false);
  await assert.rejects(as(d,'vote',poll,true),/already voted/);
  const after = await proposal(poll);
  for (const field of ['status','decided','deadline','yes','fee'])
    assert.equal(after[field],decision[field]);
  const frozen = await read('ballots',poll,0n,128);
  const slot = owner => frozen.find(row=>row.id===id(owner));
  assert.equal(frozen.length,5);
  assert.equal(new Set(frozen.map(row=>row.power)).size,1);
  assert.deepEqual(env.buyers.map(x=>slot(x).vote),[1,1,1,2,0]);
  assert.equal(slot(c).copied,true);
  assert.equal(after.no,slot(d).power);
  await at(pic,decision.deadline);
  assert.equal(await read('reward_vote_deadline',poll),null);
  await assert.rejects(as(e,'vote',poll,true),/not open|deadline/);
  assert.equal(await read('finalize',poll),'Adopted');
  const earned = await settle(env,4n);
  assert.equal(earned.last_proposals,1n);
  assert.equal(earned.last_budget,4n*daily);
  assert.equal(earned.last_distributed,4n*daily);
  assert.equal(earned.carried,0n);
  assert.equal(earned.supply,initialSupply);
  assert.equal(earned.total_distributed,4n*daily);
  for (const user of env.buyers) {
    const row=await maturity(user);
    assert.equal(row.free,user===b || user===e ? 0n : daily);
    assert.equal(row.staked,user===b ? daily : 0n);
    assert.deepEqual(row.pending,[]);
  }
  assert.equal((await read('settle_rewards')).total_distributed,4n*daily);
  assert.equal((await maturity(d)).free,daily);
  assert.equal(await supply(),initialSupply);
  const prior = await read('voting_power',id(c));
  const version=(await maturity(c)).revision;
  await as(c,'stake_maturity',id(c),50,version);
  await assert.rejects(as(c,'stake_maturity',id(c),50,version),/stale/);
  assert.equal((await maturity(c)).staked,daily/2n);
  assert.equal((await maturity(c)).free,daily/2n);
  assert.ok(await read('voting_power',id(c)) > prior);
  assert.deepEqual(await read('ballots',poll,0n,128),frozen);
  return decision.deadline;
}

async function reserve(env, day0) {
  const {buyers:[,,c,d],outsider,config:g,as,id,maturity,pic,supply,read} = env;
  const target = recipient(outsider,{some:accountBytes});
  const original = await maturity(d);
  assert.equal(await as(outsider,'maturity',id(d)),null);
  for (const [who,pct,to] of [
    [outsider,100,target], [d,0,null], [d,101,null],
    [d,1,null], // 1% of one million fails the 95% >= fee check.
    [d,100,recipient(g.root)], [d,100,recipient(g.swap,{some:accountBytes})],
    [d,100,recipient(g.governance)], [d,100,recipient(outsider,{some:[7]})],
  ]) {
    await assert.rejects(as(who,'disburse_maturity',id(d),pct,original.revision,to),
      /disburse_maturity refused:/);
    assert.deepEqual(await maturity(d),original);
  }

  // Match ic/rs/sns/governance/tests/governance.rs multiple operations.
  // Reserve 50%, 50%, 100% of the remaining free maturity on one day.
  const directs = [target,null,target], requests=[];
  for (const [i,pct] of [50,50,100].entries()) {
    const prior=await maturity(d);
    const q=prior.free * BigInt(pct) / 100n;
    const request=await as(d,'disburse_maturity',id(d),pct,prior.revision,directs[i]);
    const current=await maturity(d);
    requests.push(request);
    assert.equal(current.free,prior.free-q);
    assert.equal(current.pending.length,i+1);
    const queued=current.pending[i];
    assert.equal(queued.request,request);
    assert.equal(queued.amount,q);
    assert.equal(queued.due,day0+7n*DAY);
    assert.equal(key(queued.to),key(directs[i] ? outsider : d));
    assert.equal(key(queued.sub),key(directs[i] ? accountBytes : []));
    assert.equal(queued.operation_id,null);
    assert.equal(queued.execution,null);
    await assert.rejects(as(d,'disburse_maturity',id(d),pct,prior.revision,null),/stale/);
    assert.deepEqual(await maturity(d),current);
  }
  const state=await maturity(d);
  assert.equal(state.free,0n);
  assert.equal(new Set(requests).size,3);
  assert.deepEqual(state.pending.map(x=>x.amount),[500_000n,250_000n,250_000n]);
  await at(pic,day0+2n*DAY);
  await as(c,'disburse_maturity',id(c),100,(await maturity(c)).revision,null);
  assert.equal((await maturity(c)).pending[0].due,day0+9n*DAY);
  await at(pic,day0+7n*DAY-1n);
  await assert.rejects(read('finalize_maturity',id(d)),/not due/);
  assert.deepEqual(await maturity(d),state);
  assert.equal(await supply(),initialSupply);
  return state.pending;
}

// Independent observation of ledger mints and the complete ICRC-3 transaction.
async function logPage({pic,config}, start=0n, length=0n) {
  const range=IDL.Record({start:IDL.Nat,length:IDL.Nat});
  const page=IDL.Record({log_length:IDL.Nat,blocks:IDL.Vec(IDL.Record({id:IDL.Nat,block:value}))});
  const reply=await pic.queryCall({
    canisterId:config.token,method:'icrc3_get_blocks',
    arg:IDL.encode([IDL.Vec(range)], [length ? [{start,length}] : []]),
  });
  return IDL.decode([page],reply)[0];
}

async function checkMints(env, start, orders) {
  const {read,config:g} = env;
  const {log_length,blocks}=await logPage(env,start,BigInt(orders.length));
  assert.equal(log_length,start+BigInt(orders.length));
  assert.equal(blocks.length,orders.length);
  const entries = await read('payments',1n,64);
  assert.equal(entries.length,orders.length);
  assert.equal(new Set(entries.map(p=>key(p.memo))).size,orders.length);
  for (const [i,{id,block}] of blocks.entries()) {
    const {amount,to,sub,due}=orders[i];
    assert.equal(id,start+BigInt(i));
    const payment=entries.find(p=>p.block?.some===id);
    assert.equal(payment.failed,false);
    assert.equal(key(payment.ledger),key(g.token));
    assert.equal(key(payment.sender),key(g.governance));
    assert.equal(key(payment.from),key(new Uint8Array(32).fill(0x52)));
    assert.equal(key(payment.to),key(to));
    assert.equal(key(payment.sub),key(sub));
    assert.equal(payment.gross,amount);
    assert.equal(payment.fee,0n);
    assert.ok(payment.created_at_time >= due*1_000_000_000n);
    const body=Object.fromEntries(block.Map);
    assert.ok(!('fee' in body || 'btype' in body));
    assert.equal(body.tx.Map.length,5);
    const tx=Object.fromEntries(body.tx.Map);
    assert.equal(tx.op.Text,'mint');
    assert.equal(tx.amt.Nat,amount);
    assert.equal(key(tx.memo.Blob),key(payment.memo));
    assert.equal(tx.ts.Nat,payment.created_at_time);
    assert.deepEqual(tx.to.Array.map(part=>key(part.Blob)),sub.length ? [key(to),key(sub)] : [key(to)]);
    assert.equal(await read('reconcile_payment',payment.id,id),id);
  }
}

// Snapshot governance only. The replicated CIV ledger retains its actual mint.
async function snapshot({pic,sender,config:{governance}}, method, id) {
  const type=IDL.Record({canister_id:IDL.Principal,...(id?{snapshot_id:blob}:{})});
  return pic.updateCall({
    sender,canisterId:Principal.managementCanister(),method,
    targetSubnetId:await pic.getCanisterSubnetId(governance),
    arg:IDL.encode([type],[{canister_id:governance,snapshot_id:id}]),
  });
}

async function recover(env, queue) {
  const {pic,sender,config:g,buyers:[,,c,d],outsider,read,id,maturity,balance,supply} = env;
  const gov=g.governance, token=g.token;
  const start = canisterId=>pic.startCanister({canisterId,sender});
  const stop = canisterId=>pic.stopCanister({canisterId,sender});
  const wallet = (owner,sub=[])=>balance(token,owner,sub);
  const wait = async (execution,status) => {
    for(let i=0;i<120;i++) {
      const row=(await read('payment_status',execution)).some;
      if(row.status===status) return row;
      assert.equal(row.status,'Pending');
      await pic.tick(4);
    }
    assert.fail('payment did not become '+status);
  };
  const sibling=(await maturity(c)).pending[0];
  const first=(await logPage(env)).log_length;
  await stop(token);
  await at(pic,queue[0].due);
  const execution=await read('finalize_maturity',id(d));
  const blocked=await wait(execution,'Blocked');
  assert.equal(blocked.stage,'Transfer');
  const op=blocked.operation_id;
  const held=await maturity(d);
  assert.equal(held.pending[0].execution.some,execution);
  assert.equal(held.pending[0].operation_id.some,op);
  assert.equal(held.free,0n);
  await stop(gov);
  const saved=await snapshot(env,'take_canister_snapshot');
  const [{id:point}]=IDL.decode([IDL.Record({id:blob})],saved);
  await start(token);
  await start(gov);
  await at(pic,queue[0].due+360n);
  await read('resume_payment',execution);
  assert.equal((await wait(execution,'Confirmed')).block.some,first);
  assert.equal(await wallet(outsider,accountBytes),500_000n);
  assert.equal(await supply(),initialSupply+500_000n);
  await stop(gov);
  await snapshot(env,'load_canister_snapshot',point);
  await snapshot(env,'delete_canister_snapshot',point);
  await start(gov);
  assert.deepEqual(await maturity(d),held);
  assert.equal(await wallet(outsider,accountBytes),500_000n);

  // D's first result is unknown. A later payment by C must still proceed.
  await at(pic,sibling.due-1n);
  await assert.rejects(read('finalize_maturity',id(c)),/not due/);
  await assert.rejects(read('resume_payment',execution),/retry expired/);
  assert.equal(await supply(),initialSupply+500_000n);
  await at(pic,sibling.due+61n);
  assert.equal((await maturity(c)).pending.length,0);
  assert.equal(await wallet(c),500_000n);
  assert.equal(await supply(),initialSupply+1_000_000n);
  assert.deepEqual(await maturity(d),held);
  // A real 500,000-unit mint for a different recipient must never qualify.
  await assert.rejects(read('reconcile_payment',op,first+1n),/does not match/);
  assert.deepEqual(await maturity(d),held);
  assert.equal(await read('reconcile_payment',op,first),first);
  assert.equal((await wait(execution,'Confirmed')).block.some,first);
  assert.equal((await maturity(d)).pending.length,2);
  assert.equal((await maturity(d)).latest.some.request,queue[0].request);
  assert.equal(await read('reconcile_payment',op,first),first);
  for (const [i,item] of queue.entries()) {
    if (i===0) continue;
    const next=await read('finalize_maturity',id(d));
    assert.equal((await wait(next,'Confirmed')).block.some,first+1n+BigInt(i));
    const updated=await maturity(d);
    assert.equal(updated.latest.some.request,item.request);
    assert.equal(updated.pending.length,2-i);
  }
  await assert.rejects(read('finalize_maturity',id(d)),/no pending/);
  await checkMints(env,first,[queue[0],sibling,...queue.slice(1)]);
  assert.equal(await wallet(outsider,accountBytes),750_000n);
  assert.equal(await wallet(outsider),0n);
  assert.equal(await wallet(d),250_000n);
  assert.equal(await wallet(gov),g.reserve);
  assert.equal(await supply(),initialSupply+1_500_000n);
  for (const voter of env.buyers) {
    const sub=await read('staking_account',voter);
    assert.equal(await wallet(gov,sub),g.pool/5n-g.token_fee);
  }
  return first;
}

export async function seed(ctx) {
  await fixedSupply(ctx);
  const env=await launch(ctx,{
    count:5, min_bid:3n*UNIT, cap:15n*UNIT, pool:60n*UNIT,
    reserve:initialSupply+5n*10_000n-60n*UNIT,rewards:parameters,
  });
  const day0=await earn(env);
  const queue=await reserve(env,day0);
  const first=await recover(env,queue);
  const {pic,buyers:[,b],as,id,read,maturity,supply}=env;
  const genesis=(await read('reward_status')).genesis;
  // A subsequent empty event must observe the newly issued supply. Staked
  // maturity becomes available at unlock without a second ledger effect.
  await at(pic,genesis+14n*DAY);
  assert.equal((await settle(env,14n)).supply,initialSupply+1_500_000n);
  await as(b,'start_dissolving');
  const unlock=(await read('member',b)).some.unlock;
  await at(pic,unlock);
  assert.equal((await maturity(b)).staked,0n);
  assert.equal((await maturity(b)).free,daily);
  assert.equal(await read('voting_power',id(b)),0n);
  assert.equal(await supply(),initialSupply+1_500_000n);

  // A full exit cannot erase the unlocked award. The original owner can
  // still request, and the timer can still deliver, that separate mint.
  const {config:g,balance}=env;
  const payout=await as(b,'disburse');
  await pic.tick(40);
  assert.equal((await read('payment_status',payout)).some.status,'Confirmed');
  assert.equal((await read('member',b)).some.stake,0n);
  const principal=g.pool/5n-2n*g.token_fee;
  assert.equal(await balance(g.token,b),principal);
  const exited=await maturity(b);
  assert.equal(exited.free,daily);
  const request=await as(b,'disburse_maturity',id(b),100,exited.revision,null);
  const due=(await maturity(b)).pending[0].due;
  await at(pic,due);
  const paid=await maturity(b);
  assert.equal(paid.pending.length,0);
  assert.equal(paid.latest.some.request,request);
  assert.equal(await balance(g.token,b),principal+daily);
  assert.equal(await supply(),initialSupply+2_500_000n-g.token_fee);
  await checkClosedHistories(env,ctx.baseline,[['governance',1],['governance',3]]);
  console.log('SNS rewards verified', JSON.stringify({
    voters:4, earned:'4000000', queued:['500000','250000','250000'], mints:5,
    recoveredBlock:String(first), supply:String(await supply()),
  }));
  return {voters:4, mints:5, recovered:first};
}

// Reuse the sale, clock and independent ledger decoder for merge and KEEP.
export {launch, parameters, at, settle, snapshot, logPage, checkMints};
