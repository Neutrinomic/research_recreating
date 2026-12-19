// Grow a real launch using only disbursed CIV and signed-in member methods.
// No controller seed, governance impersonation, balance overrides or snapshots.
import {grantsAtCapacity} from './journey-scale.mjs';
import assert from 'node:assert/strict';
import {Principal} from '@icp-sdk/core/principal';
import {DAY, UNIT} from './harness.mjs';
import {key, runLaunch, subaccount, submitBatch, transferBatch} from './launch.mjs';
export {args} from './harness.mjs';

const YEAR = 365n * DAY + DAY / 4n;
const STAKE = 10n * UNIT;
const SIZE = 10_000;
const PAGE = 128;
const sponsors = 100;
const perSponsor = 91;
const newOwner = i => Principal.selfAuthenticating(
  new TextEncoder().encode('civic-local-growth-' + i));

function client(ctx, env) {
  const {config: c, pic, buyers, call} = env;
  const read = (...args) => call('governance', buyers[0], ...args);
  async function send(name, owners, params = () => []) {
    const m = ctx.baseline.wire[name];
    const replies = await submitBatch(pic, owners.map((sender, i) => ({
      canisterId: c.governance, sender, method: m.methodName,
      payload: m.encodeRequest(params(i)),
    })));
    return replies.map(bytes => {
      const result = m.decodeResponse(bytes);
      assert.ok('ok' in result, name + ' refused: ' + result.err);
      return result.ok;
    });
  }
  async function capacity(chain = 1) {
    return (await read('history_capacity', chain)).some;
  }
  return {...env, read, send, capacity};
}

// Each original stake pays its own direct exit fee. Keep the buyer, Takt
// execution, journal ID and ledger block separate throughout.
async function disburse(env, blocks) {
  const {config: c, pic, buyers, balance, advance, send, read, capacity} = env;
  const owners = buyers.slice(0, sponsors);
  const gross = 1000n * UNIT - c.token_fee;
  await send('start_dissolving', owners);
  await assert.rejects(read('disburse'), /locked/);
  await advance(YEAR);
  const ids = await send('disburse', owners);
  assert.equal(new Set(ids).size, owners.length);
  const operations = new Set();
  for (const [i, owner] of owners.entries()) {
    let status;
    for (let round = 0; round < 300; round++) {
      status = (await read('payment_status', ids[i])).some;
      if (status.status !== 'Pending') break;
      await pic.tick(4);
    }
    assert.equal(status.status, 'Confirmed');
    assert.equal(status.id, ids[i]);
    const exit = (await read('stake_exit', owner)).some;
    assert.equal(exit.execution, status.id);
    assert.equal(exit.stage, 'Disburse');
    assert.equal(exit.operation_id, status.operation_id);
    assert.equal(exit.failed, false);
    assert.equal(exit.block.some, status.block.some);
    const p = (await read('payment', exit.operation_id)).some;
    assert.equal(p.id, exit.operation_id);
    assert.equal(p.block.some, exit.block.some);
    assert.equal(p.failed, false);
    assert.equal(p.attempts, 1);
    assert.equal(p.gross, gross);
    assert.equal(p.fee, c.token_fee);
    assert.equal(key(p.ledger), key(c.token));
    assert.equal(key(p.sender), key(c.governance));
    assert.equal(key(p.from), key(subaccount('stake', owner)));
    assert.equal(key(p.to), key(owner));
    assert.equal(p.sub.length, 0);
    assert.equal(await read('reconcile_payment', p.id, p.block.some), p.block.some);
    operations.add(p.id);
    blocks.add(p.block.some);
    assert.equal((await read('member', owner)).some.stake, 0n);
    assert.equal(await balance(c.token, c.governance, p.from), 0n);
    assert.equal(await balance(c.token, owner), gross - c.token_fee);
  }
  assert.equal(blocks.size, sponsors);
  assert.equal(operations.size, sponsors);
  assert.equal((await capacity(3)).written, 2n * BigInt(sponsors));
  assert.equal((await capacity(3)).reserved, 0n);
  assert.equal((await capacity()).reserved, 0n);
  return gross - c.token_fee;
}

async function distribute(env, settlements, net, blocks) {
  const {config: c, pic, buyers, send, read, balance, capacity} = env;
  const original = buyers.length;
  const owners = [...buyers];
  const seats = new Map(owners.map(p => [key(p), settlements.get(key(p)).neuron]));
  const deposits = [];
  for (const sponsor of buyers.slice(0, sponsors)) {
    for (let i = 0; i < perSponsor; i++) {
      const owner = i === 0 ? sponsor : newOwner(owners.length);
      if (i !== 0) owners.push(owner);
      deposits.push({sponsor, owner});
    }
  }
  assert.equal(owners.length, SIZE);
  assert.equal(new Set(owners.map(key)).size, SIZE);
  const before = await capacity();
  for (let first = 0; first < deposits.length; first += 64) {
    const batch = deposits.slice(first, first + 64);
    const receipts = await transferBatch(pic, batch.map(({sponsor, owner}) =>
      [c.token, sponsor, c.governance, subaccount('stake', owner), STAKE, c.token_fee]));
    for (const block of receipts) blocks.add(block);
    const ids = await send('claim', batch.map(x => x.owner), () => [YEAR]);
    for (const [i, {owner}] of batch.entries()) {
      if (seats.has(key(owner))) assert.equal(ids[i], seats.get(key(owner)));
      else {
        assert.ok(ids[i] > BigInt(original) && ids[i] <= BigInt(SIZE));
        seats.set(key(owner), ids[i]);
      }
    }
  }
  assert.equal(blocks.size, sponsors + deposits.length);
  assert.equal(seats.size, SIZE);
  assert.equal(new Set(seats.values()).size, SIZE);
  const remaining = net - BigInt(perSponsor) * (STAKE + c.token_fee);
  assert.ok(remaining > 0n);
  for (const sponsor of buyers.slice(0, sponsors)) {
    assert.equal(await balance(c.token, sponsor), remaining);
    assert.equal(await read('stake_exit', sponsor), null);
  }
  const grown = await capacity();
  assert.equal(grown.written - before.written, 2n * BigInt(deposits.length));
  assert.equal(grown.reserved, 0n);
  assert.equal((await read('stats')).neurons, BigInt(SIZE));
  await assert.rejects(env.call('governance', env.outsider, 'claim', YEAR), /capacity/);
  assert.deepEqual(await capacity(), grown);
  return {owners, seats, remaining};
}

// Verify every live neuron against an independently queried ICRC-1 balance.
// Registration and claim callbacks may finish in any order.
async function checkStake(env, owners, seats, remaining) {
  const {config: c, buyers, read, balance} = env;
  const original = new Set(buyers.slice(sponsors).map(key));
  const stake = new Map();
  let total = 0n;
  for (let first = 0; first < SIZE; first += PAGE) {
    const rows = await read('neurons', BigInt(first), PAGE);
    assert.equal(rows.length, Math.min(PAGE, SIZE - first));
    for (const [i, n] of rows.entries()) {
      const owner = key(n.owner);
      assert.equal(n.id, BigInt(first + i + 1));
      assert.equal(n.id, seats.get(owner));
      assert.equal(n.stake, original.has(owner) ? 1000n * UNIT - c.token_fee : STAKE);
      assert.equal(n.delay, YEAR);
      assert.equal(n.unlock, 0n);
      assert.equal(n.held + n.fees, 0n);
      assert.equal(n.withdrawing, false);
      stake.set(owner, n);
      total += n.stake;
    }
  }
  assert.equal(stake.size, SIZE);
  for (let first = 0; first < SIZE; first += 64) {
    await Promise.all(owners.slice(first, first + 64).map(async owner => {
      const actual = await balance(c.token, c.governance, subaccount('stake', owner));
      assert.equal(actual, stake.get(key(owner)).stake);
    }));
  }
  const fees = BigInt(buyers.length + sponsors + sponsors * perSponsor) * c.token_fee;
  assert.equal(total + fees + BigInt(sponsors) * remaining, c.pool);
  assert.equal(await balance(c.token, c.governance), c.reserve);
  assert.equal(await balance(c.token, c.swap), 0n);
  assert.equal(await balance(c.icp, c.governance), BigInt(buyers.length) * (UNIT - c.icp_fee));
  return {stake, total, fees};
}

async function vote(env, owners, stake) {
  const {read, send, capacity, advance} = env;
  const before = await capacity();
  const id = await read('propose', 'Review the rejection fee',
    {tag: 'ChangeFee', value: {revision: 0n, fee: 2n * UNIT}});
  const proposal = async () => (await read('proposal', id)).some;
  const pages = Math.ceil(SIZE / PAGE);
  assert.equal((await capacity()).reserved, BigInt(SIZE + pages + 1));
  let cursor = 0n;
  for (let i = 0; i < pages; i++) cursor = await read('continue_roll', id, cursor);
  assert.equal(cursor, BigInt(SIZE));
  assert.equal((await capacity()).reserved, BigInt(SIZE + 1));
  const poll = await proposal();
  assert.equal(poll.proposer, stake.get(key(owners[0])).id);
  // Seven in ten from each of the restaked, original and new groups.
  const support = new Set(owners.filter((_, i) => i % 10 < 7).map(key));
  for (let first = 1; first < SIZE; first += 100) {
    const batch = owners.slice(first, first + 100);
    await send('vote', batch, i => [id, support.has(key(batch[i]))]);
    assert.equal((await capacity()).reserved, BigInt(SIZE - first - batch.length + 2));
  }
  let yes = 0n, no = 0n;
  for (let first = 0; first < SIZE; first += PAGE) {
    const ballots = await read('ballots', id, BigInt(first), PAGE);
    assert.equal(ballots.length, Math.min(PAGE, SIZE - first));
    for (const [i, ballot] of ballots.entries()) {
      const owner = key(ballot.owner);
      const n = stake.get(owner);
      assert.equal(ballot.id, BigInt(first + i + 1));
      assert.equal(ballot.id, n.id);
      assert.equal(ballot.vote, support.has(owner) ? 1 : 2);
      assert.equal(ballot.copied, false);
      const base = n.stake + n.stake * n.delay / (8n * YEAR);
      const age = poll.created - n.since;
      assert.ok(age >= 0n && age <= 4n * YEAR);
      const power = base + base * age / (16n * YEAR);
      assert.equal(ballot.power, power);
      if (support.has(owner)) yes += power;
      else no += power;
    }
  }
  const voted = await proposal();
  assert.equal(voted.status, 'Open');
  assert.equal(voted.yes, yes);
  assert.equal(voted.no, no);
  assert.equal(voted.total, yes + no);
  assert.equal(voted.supporters, 7000n);
  assert.ok(yes * 100n > 67n * voted.total);
  await assert.rejects(read('vote', id, false), /already voted/);
  assert.equal((await capacity()).reserved, 2n);
  await advance(6n * DAY);
  assert.equal(await read('finalize', id), 'Adopted');
  const closed = await capacity();
  assert.equal(closed.reserved, 1n);
  assert.equal(closed.written - before.written, 10080n);
  await assert.rejects(read('execute_fee', id), /timelock/);
  await advance(DAY);
  await read('execute_fee', id);
  await assert.rejects(read('execute_fee', id), /already executed/);
  const stats = await read('stats');
  assert.equal(stats.fee, 2n * UNIT);
  assert.equal(stats.revision, 1n);
  assert.equal(stats.builder + stats.open, 0n);
  assert.equal((await proposal()).status, 'Executed');
  assert.equal((await read('member', owners[0])).some.held, 0n);
  return {pages, yes: support.size, no: SIZE - support.size, yesPower: String(yes),
    noPower: String(no), decision: 'Executed', revision: String(stats.revision)};
}

export async function seed(ctx) {
  const {env, settlements, summary} = await runLaunch(ctx);
  const app = client(ctx, env);
  console.log('Growth launch complete', summary.neurons);
  const blocks = new Set();
  const net = await disburse(app, blocks);
  console.log('Growth exits confirmed', blocks.size);
  const {owners, seats, remaining} = await distribute(app, settlements, net, blocks);
  console.log('Growth stake claims confirmed', owners.length);
  const {stake, total, fees} = await checkStake(app, owners, seats, remaining);
  const election = await vote(app, owners, stake);
  for (const [role, chain] of [['swap', 2], ['swap', 3], ['governance', 1], ['governance', 3]]) {
    const quota = (await app.call(role, app.outsider, 'history_capacity', chain)).some;
    assert.equal(quota.reserved, 0n);
  }
  const council = await app.capacity();
  assert.equal(council.written + council.remaining, 2100000n);
  const ordinaryFree = council.remaining - 50000n;
  // At full turnout the submission, roll, direct votes and close use 10,080 slots.
  // Ignore execution and all other business to obtain an upper bound.
  const fullVotesLeft = ordinaryFree / 10080n;
  assert.equal(fullVotesLeft, 200n);
  const ballots = await app.read('ballot_capacity');
  assert.equal(ballots.limit,5_000_000n);
  assert.equal(ballots.submitted,10_000n);
  assert.equal(ballots.remaining,4_990_000n);
  const report = {wasm: ctx.baseline.wasmSha256, launch: summary.neurons, exits: sponsors,
    councilRecords: Number(council.written), ordinaryFree: Number(ordinaryFree),
    furtherFullVotesAtMost: Number(fullVotesLeft),
    restaked: sponsors, claims: sponsors * perSponsor, members: owners.length,
    postLaunchCivReceipts: blocks.size, stakedE8s: String(total), civFeesE8s: String(fees),
    walletE8sPerSponsor: String(remaining), ...election, remainingHolds: 0};
  console.log('Growth verified', JSON.stringify(report));
  return {...report, pressure: await pressure(app, owners),
    grants: await grantsAtCapacity(ctx, app, owners)};
}

// Keep the previous workload fixed. At 39,984 written and 160,016 reserved
// the previous release could no longer accept ordinary lock edits. Extend it
// by one, withdraw a matured stake and close all sixteen concurrent polls.
async function pressure(app, owners) {
  const {config:c, call, pic, balance, send, read, capacity, advance} = app;
  const as = (who,...args) => call('governance',who,...args);
  const leaving = owners.at(-1), waiting = owners.at(-2);
  assert.equal(await balance(c.token,leaving),0n);
  await as(leaving,'start_dissolving');
  await advance(YEAR+1n);
  const ids = [];
  for (const proposer of owners.slice(0,16)) {
    const id = await as(proposer,'propose','Review the next fee',
      {tag:'ChangeFee', value:{revision:1n,fee:UNIT}});
    let cursor = 0n;
    for (let i=0; i<79; i++) cursor = await read('continue_roll',id,cursor);
    assert.equal(cursor,10000n);
    assert.equal((await read('proposal',id)).some.status,'Open');
    ids.push(id);
  }
  assert.equal((await read('stats')).open,16n);
  const prior = await capacity();
  assert.equal(prior.reserved,160016n);
  const edits = Number(200000n-prior.written-prior.reserved);
  assert.ok(edits>0 && edits<owners.length-20);
  console.log('Reserved all 16 rolls, filling', edits, 'slots up to the previous watermark');
  const editors=owners.slice(16,16+edits);
  for (let i=0;i<edits;i+=100)
    await send('extend_delay',editors.slice(i,i+100),()=>[2n*YEAR]);
  const full = await capacity();
  assert.equal(full.remaining,1900000n);
  assert.equal(full.written,39984n);
  assert.equal((await read('ballot_capacity')).submitted,170000n);
  await as(waiting,'extend_delay',2n*YEAR);
  assert.equal((await read('member',waiting)).some.delay,2n*YEAR);
  assert.equal((await capacity()).written,full.written+1n);
  // Dissolution and payout still work before any roll closes.
  await as(waiting,'start_dissolving');
  const execution = await as(leaving,'disburse');
  let status;
  for(let i=0;i<120;i++){
    status=(await read('payment_status',execution)).some;
    if(status.status!=='Pending') break;
    await pic.tick(4);
  }
  assert.equal(status.status,'Confirmed');
  const receipt=(await read('payment',status.operation_id)).some;
  assert.equal(receipt.block.some,status.block.some);
  assert.equal(receipt.gross,STAKE);
  assert.equal(receipt.attempts,1);
  assert.equal(key(receipt.to),key(leaving));
  assert.equal(await balance(c.token,leaving),STAKE-c.token_fee);
  assert.equal(await balance(c.token,c.governance,subaccount('stake',leaving)),0n);
  assert.equal((await read('member',leaving)).some.stake,0n);
  const protectedRoom = await capacity();
  assert.equal(protectedRoom.remaining,1899996n);
  assert.equal(protectedRoom.reserved,160016n);
  for(const id of ids) await as(waiting,'vote',id,false);
  const votes = await capacity();
  assert.equal(votes.reserved,160000n);
  assert.equal(votes.remaining,protectedRoom.remaining);
  await advance(7n*DAY);
  for (const id of ids) assert.equal(await read('finalize',id),'Rejected');
  assert.equal((await read('stats')).open,0n);
  const drained=await capacity();
  assert.equal(drained.reserved,0n);
  assert.equal((await capacity(3)).reserved,0n);
  const fresh=owners.at(-3);
  await as(fresh,'extend_delay',2n*YEAR);
  assert.equal((await read('member',fresh)).some.delay,2n*YEAR);
  assert.equal((await capacity()).written,drained.written+1n);
  const summary={open:ids.length, edits, written:Number(full.written), reserved:Number(full.reserved),
    remaining:Number(full.remaining), afterExit:Number(protectedRoom.remaining),
    withdrawalBlock:String(receipt.block.some), paidE8s:String(STAKE-c.token_fee),
    directVotes:ids.length, closed:ids.length, finalReserved:Number(drained.reserved), crossedPreviousLimit:true};
  console.log('Pressure verified',JSON.stringify(summary));
  return summary;
}
