// Disposable PocketIC only. The controller seeds synthetic positions. The
// sale remains unfunded. Actual local ICRC calls supply and mint rewards.
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {readLargeTrace} from './trace-reader.mjs';
import {IDL} from '@icp-sdk/core/candid';
import {Principal} from '@icp-sdk/core/principal';
import {args as installArgs, setup, DAY, UNIT} from './harness.mjs';
import {installLedgers, balance, readNat} from './ledgers.mjs';
import {submitBatch} from './launch.mjs';

const year = 31_557_600n;
const period = 5n * DAY;
const stake = 1_000n * UNIT;
const terms = {
  round_duration_seconds: period, reward_rate_transition_duration_seconds: 0n,
  initial_reward_rate_basis_points: 500n, final_reward_rate_basis_points: 500n,
};
const dir = process.env.CIVIC_SNS_SCALE_DIR;
const count = Number(process.env.CIVIC_SNS_COUNT ?? 1000);
const page = 128;
const pages = Math.ceil(count / page);
const polls = 16;
const motion = {tag:'Motion', value:null};
const json = (v, indent) => JSON.stringify(v, (_,x) => typeof x === 'bigint' ? String(x) : x, indent);
const clock = () => performance.now();
const sum = a => a.reduce((x,y) => x+y, 0n);
const award = (supply, power, total) => supply * period * 500n * power / (year * 10_000n * total);
const weight = (amount, delay, age) => {
  const withDelay = amount + amount * delay / (year * 8n);
  return withDelay + withDelay * age / (year * 16n);
};
function times(values) {
  const v = [...values].sort((a,b) => a-b);
  assert.ok(v.length);
  const percentile = p => v[Math.ceil(p * v.length) - 1];
  return {samples:v.length, p50:percentile(.5), p95:percentile(.95), max:v.at(-1),
          total:v.reduce((x,y) => x+y,0)};
}

export function args(ctx) {
  assert.ok([1000,10000].includes(count));
  assert.ok(ctx.baseline.wire.seed_neurons, 'requires the load-test image');
  return installArgs(ctx, terms);
}

async function resources({pic, sender, canisterId}) {
  const reply = await pic.client.updateCall({
    canisterId:Principal.managementCanister(), effectivePrincipal:{canisterId}, sender,
    method:'canister_status',
    payload:IDL.encode([IDL.Record({canister_id:IDL.Principal})],[{canister_id:canisterId}]),
  });
  const [s] = IDL.decode([IDL.Record({
    module_hash:IDL.Opt(IDL.Vec(IDL.Nat8)), cycles:IDL.Nat,
    memory_metrics:IDL.Record({wasm_memory_size:IDL.Nat, stable_memory_size:IDL.Nat}),
  })], reply.body);
  return {wasm:Buffer.from(s.module_hash[0]).toString('hex'), cycles:s.cycles,
          heap:s.memory_metrics.wasm_memory_size, stable:s.memory_metrics.stable_memory_size};
}

// Measure the full burst from first submission through decode of the last
// reply. Each latency sample represents one batch of up to 100 updates.
async function voteBursts(env, wire, ids) {
  const method = wire.vote_neuron;
  const votes = [];
  for (const id of ids.slice(1)) {
    votes.push([id,count, id%2n===0n], [id,count-3,false]);
  }
  // The proposer, one abstainer, the last voter and their follower sit
  // out this burst. The follower's copied vote arrives one second early.
  for (let seat=2; seat<=count-3; seat++) votes.push([ids[0],seat,seat%7!==0]);
  const start = clock(), ms = [];
  for (let i=0; i<votes.length; i+=100) {
    const at = clock();
    const requests = votes.slice(i,i+100).map(([id,seat,yes]) => ({
      sender:env.buyers[seat-1], canisterId:env.canisterId, method:method.methodName,
      payload:method.encodeRequest([id, BigInt(seat), yes]),
    }));
    for (const bytes of await submitBatch(env.pic,requests)) {
      const reply = method.decodeResponse(bytes);
      assert.ok('ok' in reply, reply.err);
    }
    ms.push(clock()-at);
  }
  const elapsed = clock()-start;
  return {completed:votes.length, batchMs:times(ms), elapsedMs:elapsed,
          completionsPerSecond:votes.length * 1000 / elapsed, unexpectedRefusals:0, timeouts:0};
}

// Collect a separate diagnostic on the second event. Record one full
// count page and one full credit page in detail, plus all other pages as
// lightweight traces. The first event's wall-clock sample is untraced.
async function diagnostic(env, method, step) {
  const post = (path, fields = {}) => env.pic.client.post(path, {
    canister_id:Buffer.from(env.canisterId.toUint8Array()).toString('base64'), ...fields,
  });
  const start = () => post('/update/start_instruction_profiling',
    {max_executions:1, read_mask:false, write_mask:false});
  const result = await step();
  assert.equal(result.phase,'Counting');
  await start();
  try {
    for (const phase of ['Counting','Crediting']) {
      if (phase==='Crediting') await start();
      for (let i=1;i<=pages;i++) {
        const s = await step();
        const next = phase==='Counting' ? 'Crediting' : 'Idle';
        assert.equal(s.phase,i===pages ? next : phase);
      }
    }
  } finally {
    await post('/update/stop_memory_access_tracing');
  }
  const file = count+'-trace.json.gz';
  const trace = await readLargeTrace(env,join(dir,file));
  const coverage = {
    truncated:trace.truncated, originTruncated:Object.values(trace.modules).some(m=>m.origin_map_truncated),
    dropped:Number(trace.dropped_executions), droppedInstructions:Number(trace.dropped_instructions),
    partial:trace.executions.filter(e=>e.detail_truncated||!e.attempt?.instructions_available).length,
    profiles:trace.executions.filter(e=>e.instruction_profile).length,
  };
  assert.ok(!coverage.truncated && !coverage.originTruncated && !coverage.dropped &&
    !coverage.droppedInstructions && !coverage.partial && coverage.profiles===2, json(coverage));
  const charges = trace.executions.filter(e=>e.function.endsWith(' '+method.methodName))
    .map(e=>Number(e.instructions));
  assert.equal(charges.length,pages*2);
  return {file, profilerHash:trace.server_binary_hash, coverage,
    countPageInstructions:times(charges.slice(0,pages)), creditPageInstructions:times(charges.slice(pages))};
}

export async function seed(ctx) {
  const env = await setup(ctx,{count, profile:true, rewards:terms, pool:BigInt(count)*stake});
  const {pic,sender,config,buyers,outsider,call} = env;
  await installLedgers(pic,sender,config,[outsider],{rewards:terms});
  const supply = () => readNat(pic,config.token,'icrc1_total_supply');
  const initialSupply = await supply();
  assert.equal(initialSupply,config.pool+config.reserve);
  const member = (seat,...args) => call('governance',buyers[seat-1],...args);
  const read = (...args) => call('governance',outsider,...args);
  const poll = async id => (await read('proposal',id)).some;
  const cell = async (id,seat) => (await read('ballots',id,BigInt(seat-1),1))[0];
  const maturity = async seat => (await member(seat,'maturity',BigInt(seat))).some;
  const reserved = async domain => (await read('history_capacity',domain)).some.reserved;
  const status = () => read('reward_status');
  const step = () => read('settle_rewards');
  const at = async seconds => {
    await pic.setTime(Number(seconds)*1000);
    await pic.tick(12);
    assert.equal(BigInt(Math.floor(await pic.getTime()/1000)),seconds);
  };
  const publish = async seat => {
    const id = await member(seat,'propose_neuron',BigInt(seat),'Seat '+seat,motion);
    let cursor = 0n;
    for (let i=1;i<=pages;i++) {
      cursor = await read('continue_roll',id,cursor);
      assert.equal(cursor,BigInt(Math.min(count,i*page)));
    }
    return id;
  };
  const initial = await resources(env);
  assert.equal(initial.wasm,ctx.baseline.wasmSha256);
  assert.deepEqual({...await read('reward_parameters')},terms);
  const {genesis,enabled,phase} = await status();
  assert.ok(enabled && genesis>0n);
  assert.equal(phase,'Idle');
  const last = BigInt(count);
  const follower = count-2;
  const abstainer = count-1;
  await member(follower,'follow_neuron',BigInt(follower),last);
  await member(count,'set_auto_stake_maturity',last,true,(await maturity(count)).revision);
  const ids = [], publication = [];
  for (let i=1;i<=polls;i++) {
    const start = clock();
    ids.push(await publish(i));
    publication.push(clock()-start);
    if (i===1) await member(count,'extend_neuron_delay',last,2n*year);
  }
  assert.equal((await read('stats')).open,BigInt(polls));
  await assert.rejects(publish(polls+1),/proposal limit/);
  const voteRun = await voteBursts(env,ctx.baseline.wire,ids);
  const [first] = ids;
  const decision = await poll(first);
  assert.equal(decision.status,'Adopted');
  assert.equal((await read('stats')).open,BigInt(polls-1));
  assert.equal(decision.deadline,genesis+4n*DAY);
  assert.equal((await read('reward_vote_deadline',first)).some,decision.deadline);
  assert.equal((await cell(first,count)).vote,0);
  await at(decision.deadline-1n);
  await member(count,'vote_neuron',first,last,true);
  const old = await cell(first,count);
  assert.equal(old.power,weight(stake,year,0n));
  assert.equal(old.vote,1);
  assert.equal((await cell(first,follower)).copied,true);
  assert.equal((await poll(first)).decided,decision.decided);
  await assert.rejects(member(count,'vote_neuron',first,last,false),/already voted/);
  await at(decision.deadline);
  await assert.rejects(member(abstainer,'vote_neuron',first,BigInt(abstainer),true),/deadline/);
  assert.equal((await cell(first,abstainer)).vote,0);
  assert.equal(await read('reward_vote_deadline',first),null);
  for (const id of ids) {
    assert.equal(await read('finalize',id),id===first?'Adopted':'Rejected');
    assert.equal((await poll(id)).deadline,decision.deadline);
  }
  assert.equal((await read('stats')).open,0n);

  // Independent expected shares. Each proposer was eligible before their
  // own fee hold. No other previous proposer participates after motion 1.
  const base = weight(stake,year,0n);
  const shares = Array(count).fill(base);
  shares[abstainer-1]=0n;
  for (let i=1;i<polls;i++) {
    shares[i]+=base;
    shares[count-4]+=base;
    shares[follower-1]+=base;
    shares[count-1]+=weight(stake,2n*year,0n);
  }
  const total = sum(shares);
  const expected = shares.map(power=>award(initialSupply,power,total));
  const numerator = sum(expected);
  const totals = await Promise.all(ids.map(poll));
  assert.equal(sum(totals.map(p=>p.yes+p.no)),total);
  assert.ok(totals.every(p=>p.no>0n && p.yes>0n));
  // Rearm the timer just before the boundary to measure every help call,
  // including the authenticated supply lookup, without timer competition.
  const due = genesis + period;
  await at(due-1n);
  assert.equal((await status()).queued,BigInt(polls));
  assert.equal((await status()).total_distributed,0n);
  assert.equal(await reserved(1),BigInt(polls*(1+2*pages)));
  await at(due);
  const before = await resources(env), ms = {Idle:[], Counting:[], Crediting:[]};
  const started = clock();
  let current = await step();
  ms.Idle.push(clock()-started);
  assert.equal(current.phase,'Counting');
  assert.equal(current.target_round,1n);
  assert.equal(current.queued,0n);
  for (const stage of ['Counting','Crediting']) {
    const length = pages * (stage==='Counting'?polls:1);
    for(let i=0;i<length;i++){
      assert.equal(current.phase,stage);
      const tick = clock();
      current = await step();
      ms[stage].push(clock()-tick);
    }
  }
  const wall = clock()-started;
  const after = await resources(env);
  assert.equal(current.phase,'Idle');
  assert.equal(current.round,1n);
  assert.equal(current.supply,initialSupply);
  assert.equal(current.last_budget,award(initialSupply,1n,1n));
  assert.equal(current.last_proposals,BigInt(polls));
  assert.equal(current.last_distributed,numerator);
  assert.equal(current.total_distributed,numerator);
  assert.equal(current.carried,0n);
  assert.equal(await reserved(1),0n);
  assert.deepEqual(await step(),current);
  assert.equal(await supply(),initialSupply);

  // Check every account, including all page boundaries, copied votes and
  // the single abstainer. Query times exclude settlement and voting.
  const queryMs = [];
  for (let from=0;from<count;from+=8) {
    await Promise.all(expected.slice(from,from+8).map(async (amount,i) => {
      const seat = from+i+1;
      const start = clock();
      const b = await maturity(seat);
      queryMs.push(clock()-start);
      assert.equal(b.free,seat===count?0n:amount,'free maturity of seat '+seat);
      assert.equal(b.staked,seat===count?amount:0n,'staked maturity of seat '+seat);
      assert.equal(b.auto_stake,seat===count);
      assert.equal(b.pending.length,0);
    }));
  }
  assert.deepEqual(await cell(first,count),old);
  const fresh = weight(stake+expected.at(-1),2n*year,period);
  assert.equal(await read('voting_power',last),fresh);

  // Delay two claims each for 16 users while another round runs. Neither
  // payout may absorb maturity earned later or draw on the swap pool.
  const payees = Array.from({length:16},(_,i)=>i+32);
  for (const seat of payees) {
    for (const percentage of [50,100]) {
      const b = await maturity(seat);
      await member(seat,'disburse_maturity',BigInt(seat),percentage,b.revision,null);
    }
    const b = await maturity(seat);
    assert.equal(b.pending.length,2);
    assert.equal(b.free,0n);
    assert.equal(sum(b.pending.map(p=>p.amount)),expected[seat-1]);
    assert.ok(b.pending.every(p=>p.due===due+7n*DAY));
  }
  const next = await publish(1);
  assert.equal((await cell(next,count)).power,fresh);
  for (let i=2;i<=128;i++) await member(i,'vote_neuron',next,BigInt(i),true);
  await member(count,'vote_neuron',next,last,true);
  await at(due+period-1n);
  await read('finalize',next);
  const lastPoll = await poll(next);
  assert.ok(['Adopted','Rejected'].includes(lastPoll.status));
  assert.equal((await status()).queued,1n);
  await at(due+period);
  let profile;
  if (dir) profile=await diagnostic(env,ctx.baseline.wire.settle_rewards,step);
  else for(let i=0;i<=pages*2;i++) await step();
  const final = await status();
  assert.equal(final.phase,'Idle');
  assert.equal(final.round,2n);
  assert.equal(final.last_proposals,1n);
  assert.equal((await maturity(count)).staked,
    expected.at(-1)+award(initialSupply,fresh,lastPoll.yes));
  assert.deepEqual(await cell(first,count),old);

  await at(due+7n*DAY-1n);
  assert.equal(await supply(),initialSupply);
  const pending = [payees.length*2];
  for(let wake=1;wake<=8 && pending.at(-1)>0;wake++) {
    await at(due+7n*DAY-1n+BigInt(wake)*61n);
    await pic.tick(100);
    const claims = await Promise.all(payees.map(maturity));
    const remaining = claims.reduce((n,b)=>n+b.pending.length,0);
    assert.ok(remaining<pending.at(-1),'maturity timer made no progress');
    pending.push(remaining);
  }
  assert.equal(pending.at(-1),0);
  const blocks = new Set();
  for(const seat of payees){
    const b = await maturity(seat);
    const power = (await cell(next,seat)).power;
    assert.equal(b.free,award(initialSupply,power,lastPoll.yes));
    assert.equal(await balance(pic,config.token,buyers[seat-1]),expected[seat-1]);
    blocks.add(b.latest.some.block);
  }
  assert.equal(blocks.size,payees.length);
  assert.equal(await supply(),initialSupply+sum(payees.map(i=>expected[i-1])));
  assert.equal(await balance(pic,config.token,config.governance),config.reserve);
  assert.equal(await balance(pic,config.token,config.swap),config.pool);
  for(const domain of [1,3]) assert.equal(await reserved(domain),0n);

  // The stake is synthetic in this profile. Compare the exact increment
  // with the independent ledger, including a seat near the end of the roll.
  const beforeMerges=await supply();
  const merges=[];
  for(const seat of [payees[0],128,count-2]) {
    const id=BigInt(seat);
    const sub=(await read('neuron_account',id)).some;
    const vault=()=>balance(pic,config.token,config.governance,sub);
    const old=await vault();
    const b=await maturity(seat);
    const amount=b.free/2n;
    assert.ok(amount>config.token_fee);
    const execution=await member(seat,'merge_maturity',id,50,b.revision,stake);
    await pic.tick(40);
    const receipt=(await member(seat,'maturity_merge',id)).some;
    assert.equal(receipt.execution,execution);
    assert.equal(receipt.new_stake_e8s.some,stake+amount);
    assert.equal((await maturity(seat)).free,b.free-amount);
    assert.equal((await read('get_neuron',id)).some.stake,stake+amount);
    assert.equal(await vault(),old+amount);
    merges.push({seat,amount,block:receipt.block.some});
  }
  assert.equal(new Set(merges.map(r=>r.block)).size,merges.length);
  assert.equal(await supply(),beforeMerges+sum(merges.map(r=>r.amount)));
  for(const domain of [1,3]) assert.equal(await reserved(domain),0n);

  const result = {
    merges, mode:'load-test', count, canister:env.canisterId.toText(), wasm:initial.wasm,
    seedHash:createHash('sha256').update(buyers.map(p=>p.toText()).join(',')).digest('hex'),
    simultaneous:polls, publicationMs:times(publication), voteRun, verifiedAccounts:count,
    firstEvent:{budget:current.last_budget, distributed:numerator, startMs:ms.Idle[0],
      countingPageMs:times(ms.Counting), creditPageMs:times(ms.Crediting), elapsedMs:wall,
      creditsPerSecond:(count-1)*1000/wall, heapGrowth:after.heap-before.heap,
      stableGrowth:after.stable-before.stable, governanceCycleDebit:before.cycles-after.cycles,
      unexpectedRefusals:0, timeouts:0, remaining:current.queued},
    ownerQueryMs:times(queryMs), secondEventProfile:profile, pendingAfterEachWake:pending,
    completedPayouts:payees.length*2, blockedAtLimit:true, lateVoteCounted:true, cutoffEnforced:true,
  };
  if (dir) await writeFile(join(dir,count+'-summary.json'),json(result,2));
  console.log('Civic reward scale',json(result));
  return result;
}
