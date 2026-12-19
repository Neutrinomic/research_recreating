// Additional stress checks on the controller-seeded profiling image.
import assert from 'node:assert/strict';
import {setup, DAY} from './harness.mjs';
export {args} from './harness.mjs';
export async function seed(ctx) {
  const {call, buyers, outsider, sender, advance} = await setup(ctx, {count:10000, profile:true});
  const as = (who,...args)=>call('governance',who,...args);
  const read = (...args)=>as(outsider,...args);
  const history = async () => (await read('history_capacity', 1)).some;
  const reserved = async () => (await history()).reserved;
  const checkSeats = async proposals => {
    const {limit, submitted, remaining} = await read('ballot_capacity');
    assert.equal(limit, 5_000_000n);
    assert.equal(submitted, proposals * 10_000n);
    assert.equal(remaining, limit - submitted);
  };
  const seedHistory = await history();
  assert.equal(seedHistory.written + seedHistory.reserved + seedHistory.remaining, 2_100_000n);
  await checkSeats(0n);
  assert.equal(await reserved(), 0n);
  const motion = {tag:'Motion',value:null};
  await assert.rejects(as(outsider,'seed_neurons',[outsider]), /controller/);
  await assert.rejects(as(sender,'seed_neurons',[outsider]), /capacity/);
  assert.equal((await read('stats')).neurons, 10_000n);
  for (const owner of buyers.slice(1,65)) await as(owner,'follow',1n);
  await assert.rejects(as(buyers[65],'follow',1n), /capacity/);
  assert.equal((await read('get_neuron',1n)).some.followers.length,64);
  const propose = who=>as(who,'propose','Review ballot limits',motion);
  const cancel = async (id, cursor) => {
    await advance(DAY+1n);
    if ((await read('stats')).builder!==0n) {
      await assert.rejects(read('continue_roll',id,cursor), /cancelled/);
    }
    assert.equal((await read('proposal',id)).some.status,'Cancelled');
  };
  const cancelled=await propose(buyers[0]);
  await checkSeats(1n);
  assert.equal(await reserved(), 10079n);
  assert.equal(await read('continue_roll',cancelled,0n),128n);
  assert.deepEqual(await read('ballots',cancelled,0n,128),[]);
  await cancel(cancelled,128n);
  await checkSeats(1n);
  assert.equal((await read('member',buyers[0])).some.held,0n);
  assert.equal(await reserved(), 0n);
  const ids = [];
  for (const who of [buyers[0],...buyers.slice(65,80)]) {
    const id=await propose(who);
    ids.push(id);
    let cursor=0n;
    for(let i=0;i<79;i++) cursor=await read('continue_roll',id,cursor);
    assert.equal(cursor,10000n);
  }
  assert.equal((await read('stats')).open,16n);
  assert.equal(await reserved(), 160000n);
  await assert.rejects(propose(buyers[81]),/proposal limit/);
  assert.equal(await reserved(), 160000n);
  await checkSeats(17n);
  const page=await read('ballots',ids[0],0n,5000);
  assert.equal(page.length,128);
  assert.equal(page.filter(b=>b.vote===1 && b.copied).length,64);
  assert.equal(page.filter(b=>b.vote===1 && !b.copied).length,1);
  assert.equal((await read('ballots',ids[0],9984n,128)).length,16);
  await advance(5n*DAY);
  for (const id of ids) await read('finalize',id);
  assert.equal((await read('stats')).open,0n);
  assert.equal(await reserved(), 0n);
  await checkSeats(17n);

  // Reach the admission ceiling with timed-out rolls. This measures
  // submitted seats. The retention workload separately populates cells.
  for (let id=18n; id<500n; id++) {
    assert.equal(await propose(buyers[82]),id);
    await cancel(id,0n);
  }
  await checkSeats(499n);
  const last = await propose(buyers[82]);
  assert.equal(last,500n);
  await checkSeats(last);
  let cursor=0n;
  for(let i=0;i<79;i++) cursor=await read('continue_roll',last,cursor);
  assert.equal(cursor,10_000n);
  const before = await history();
  const member = await read('member',buyers[83]);
  await assert.rejects(propose(buyers[83]),/retained ballot capacity reached/);
  assert.deepEqual(await history(),before);
  assert.deepEqual(await read('member',buyers[83]),member);
  assert.equal((await read('stats')).proposals,last);
  await checkSeats(last);
  await as(buyers[83],'vote',last,true);
  assert.equal((await read('proposal',last)).some.supporters,2n);
  await advance(7n*DAY);
  assert.equal(await read('finalize',last),'Rejected');
  assert.equal(await reserved(),0n);
  await checkSeats(last);
  assert.deepEqual(await read('ballots',ids[0],0n,128),page);
  console.log('Seat limit checked at 500 submissions, 483 cancellations and 17 published rolls.');
  return {cancelled, ids};
}
