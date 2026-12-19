// Exercise a real motion-only signer, the original direct-vote client,
// revocation under concurrent votes, and a fresh stake in the same slot.
import assert from 'node:assert/strict';
import {Principal} from '@icp-sdk/core/principal';
import {setup, DAY, UNIT} from './harness.mjs';
import {key, submitBatch, waitForSettlements} from './launch.mjs';
import {checkClosedHistories} from './cert/history.mjs';
import {originalClient} from './original-client.mjs';
export {args} from './harness.mjs';

const motion = {tag:'Motion', value:null};
const year = 365n * DAY + DAY / 4n;

export async function seed(ctx) {
  const env = await setup(ctx, {count:8});
  const {pic, config:c, buyers, outsider:signer, call, sender, transfer, advance} = env;
  const [proposer, owner, follower, second, independent, a, b] = buyers;
  const swap = (...args) => call('swap', signer, ...args);
  const as = (who, ...args) => call('governance', who, ...args);
  const read = (...args) => as(signer, ...args);
  const capacity = async () => (await read('history_capacity', 1)).some;
  const member = async who => (await read('member', who)).some;
  const old = await originalClient(env);
  const amount = c.cap / BigInt(buyers.length);
  await swap('open_sale');
  for (const who of buyers) {
    await transfer(c.icp, who, c.swap, await swap('deposit_subaccount', who), amount);
    assert.equal(await call('swap', who, 'confirm_bid'), amount);
  }
  assert.equal(await swap('close_sale'), 'Committed');
  const executions = [];
  for (const who of buyers) executions.push(await swap('settle_buyer', who));
  await waitForSettlements(pic, swap, buyers, executions);
  assert.equal(await swap('launch'), null);
  const {id, stake} = await member(owner);
  const auth = async () => (await read('motion_key', id)).some;
  const set = (rev, who) => as(owner, 'set_motion_key', rev, who ? {some:who} : null);
  const delegated = (p, rev) => read('vote_motion', p, id, rev, true);
  const rows = p => read('ballots', p, 0n, 128);
  const proposal = async p => (await read('proposal', p)).some;
  async function open(who, action = motion) {
    const p = await as(who, 'propose', 'Motion key exercise', action);
    assert.equal(await read('continue_roll', p, 0n), 8n);
    assert.equal((await proposal(p)).status, 'Open');
    return p;
  }
  assert.equal(await read('motion_key', 0n), null);
  assert.equal((await auth()).revision, 0n);
  assert.equal((await auth()).principal, null);
  await as(follower, 'follow', id);
  await as(second, 'follow', (await member(follower)).id);
  await as(independent, 'follow', id);
  const p = await open(proposer);
  await as(follower, 'follow', 0n);
  await as(independent, 'vote', p, false);
  const before = await capacity();
  for (const invalid of [owner, Principal.anonymous(), Principal.managementCanister()]) {
    await assert.rejects(set(0n, invalid), /invalid motion key/);
  }
  await assert.rejects(as(Principal.anonymous(), 'set_motion_key', 0n, {some:signer}),
    /authentication required/);
  await assert.rejects(swap('set_motion_key', 0n, {some:signer}), /wrong role/);
  assert.deepEqual(await capacity(), before);
  assert.equal(await set(0n, signer), 1n);
  assert.equal(key((await auth()).principal.some), key(signer));
  const granted = await capacity();
  assert.equal(granted.reserved, before.reserved + 1n);
  await assert.rejects(set(0n, null), /stale motion key revision/);
  await assert.rejects(read('set_motion_key', 1n, {some:sender}), /unknown neuron/);
  await assert.rejects(read('propose', 'Without a neuron', motion), /no neuron/);
  await assert.rejects(read('follow', id), /unknown neuron/);
  await assert.rejects(read('start_dissolving'), /unknown neuron/);
  await assert.rejects(read('top_up', stake, UNIT), /unknown neuron/);
  await assert.rejects(read('disburse'), /no neuron/);
  await assert.rejects(read('vote_motion', p, (await member(a)).id, 1n, true), /not authorized/);
  assert.deepEqual(await capacity(), granted);
  assert.equal(await set(1n, sender), 2n);
  await assert.rejects(delegated(p, 2n), /not authorized/);
  assert.equal((await capacity()).reserved, granted.reserved);
  assert.equal(await set(2n, null), 3n);
  await assert.rejects(as(sender, 'vote_motion', p, id, 2n, true), /not authorized/);
  assert.equal((await capacity()).reserved, before.reserved);
  assert.equal(await set(3n, signer), 4n);
  await assert.rejects(delegated(p, 1n), /not authorized/);
  await delegated(p, 4n);
  const ballots = await rows(p);
  assert.deepEqual(await old.send(owner, 'ballots', p, 0n, 128), ballots);
  const vote = who => ballots.find(row => key(row.owner) === key(who));
  for (const [who, choice, copied] of [
    [owner,1,false], [follower,1,true], [second,0,false], [independent,2,false],
  ]) {
    assert.equal(vote(who).vote, choice);
    assert.equal(vote(who).copied, copied);
  }
  assert.equal((await proposal(p)).supporters, 2n);
  await assert.rejects(as(owner, 'vote', p, false), /already voted/);
  await assert.rejects(delegated(p, 4n), /already voted/);
  for (const who of [a, b]) await as(who, 'vote', p, true);
  assert.equal((await proposal(p)).status, 'Adopted');

  // Race the same motion slot in opposite directions, with one winner.
  const contested = await open(proposer);
  const pair = [[owner, 'vote', [contested, false]], [signer, 'vote_motion', [contested, id, 4n, true]]];
  const frames = pair.map(([who, name, args]) => {
    const m = ctx.baseline.wire[name];
    return {sender:who, canisterId:c.governance, method:m.methodName, payload:m.encodeRequest(args)};
  });
  const result = (await submitBatch(pic, frames)).map((bytes,i) =>
    ctx.baseline.wire[pair[i][1]].decodeResponse(bytes));
  assert.equal(result.filter(r => 'ok' in r).length, 1);
  assert.match(result.find(r => 'err' in r).err, /already voted/);
  const winner = 'ok' in result[0] ? 2 : 1;
  assert.equal((await rows(contested)).find(row => row.id === id).vote, winner);

  const critical = await open(a, {tag:'ChangeFee', value:{fee:2n*UNIT, revision:0n}});
  const held = await capacity();
  await assert.rejects(delegated(critical, 4n), /cannot vote on critical proposals/);
  assert.deepEqual(await capacity(), held);
  assert.ok('ok' in await old.send(owner, 'vote', critical, true));
  assert.equal((await proposal(critical)).supporters, 2n);
  await as(owner, 'start_dissolving');
  await advance(366n * DAY);
  await read('finalize', critical);
  await read('finalize', contested);
  assert.equal((await capacity()).reserved, 2n);
  const payment = await as(owner, 'disburse');
  for (let i=0; i<100 && (await member(owner)).stake !== 0n; i++) await pic.tick(2);
  assert.equal((await read('payment_status', payment)).some.status, 'Confirmed');
  assert.equal((await member(owner)).stake, 0n);
  assert.equal((await capacity()).reserved, 1n);
  await advance(DAY);
  await read("execute_fee",critical);
  assert.equal((await capacity()).reserved,0n);
  assert.equal((await auth()).revision, 5n);
  assert.equal((await auth()).principal, null);
  assert.equal((await auth()).last_old_proposal, critical);
  await assert.rejects(set(5n, signer), /stake unavailable/);

  await transfer(c.token, owner, c.governance, await read('staking_account', owner), 100n * UNIT);
  assert.equal(await as(owner, 'claim', year), id);
  await assert.rejects(set(4n, signer), /stale motion key revision/);
  const renewed = await open(proposer);
  await assert.rejects(delegated(renewed, 4n), /not authorized/);
  assert.equal(await set(5n, signer), 6n);
  await delegated(renewed, 6n);
  assert.equal((await rows(renewed)).find(row => row.id === id).vote, 1);
  assert.equal(await set(6n, null), 7n);
  await advance(7n * DAY);
  await read('finalize', renewed);
  await checkClosedHistories(env, ctx.baseline, [['governance',1], ['governance',3]]);
  const blocks = await old.checkCouncil();
  const events = [];
  for (let i=0; i<blocks; i+=16) {
    for (const {block} of (await read('history_page', 1, BigInt(i), 16)).blocks) {
      const row = Buffer.from(block.disclosure.value.payload);
      events.push([row[5], row.readInt32BE(14)]);
    }
  }
  assert.deepEqual(events.filter(([tag]) => tag === 12).map(([,delta]) => delta), [1,0,-1,1,1,-1]);
  assert.deepEqual(events.filter(([tag]) => tag === 84), [[84,-2]]);
  assert.equal(events.filter(([tag]) => tag === 24).length, winner === 1 ? 3 : 2);
  return {blocks, voter:id, raceWinner:winner === 1 ? 'signer' : 'owner', revision:7};
}
