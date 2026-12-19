// The first 128 owners fit one page. A real 129th buyer keeps it partial.
// The timer and public continuation share the scan reducer. Either can win
// at a sampled second. The accepted action and release must occur once.
import assert from 'node:assert/strict';
import {originalClient} from './original-client.mjs';
import {setup, DAY, UNIT} from './harness.mjs';
import {waitForSettlements} from './launch.mjs';
import {checkClosedHistories} from './cert/history.mjs';
export {args} from './harness.mjs';

export async function seed(ctx) {
  const count = 129n;
  const env = await setup(ctx, {count: Number(count), cap: count * UNIT, max_bid: UNIT});
  const {pic, config: c, buyers, outsider, call, transfer} = env;
  const swap = (...args) => call('swap', outsider, ...args);
  const as = (owner, ...args) => call('governance', owner, ...args);
  const read = (...args) => as(outsider, ...args);
  await swap('open_sale');
  for (const owner of buyers) {
    await transfer(c.icp, owner, c.swap, await swap('deposit_subaccount', owner), UNIT);
    assert.equal(await call('swap', owner, 'confirm_bid'), UNIT);
  }
  assert.equal(await swap('close_sale'), 'Committed');
  for (let i = 0; i < buyers.length; i += 40) {
    const group = buyers.slice(i, i + 40);
    const ids = [];
    for (const owner of group) ids.push(await swap('settle_buyer', owner));
    await waitForSettlements(pic, swap, group, ids);
  }
  assert.equal(await swap('launch'), null);
  const prior = await originalClient(env);
  const [proposer, voter] = buyers;
  const member = async () => (await read('member', proposer)).some;
  const proposal = async id => (await read('proposal', id)).some;
  const capacity = async () => (await read('history_capacity', 1)).some;
  const first = await capacity();
  const original = await member();
  assert.equal(first.reserved, 0n);
  assert.equal(first.written, count + 1n);
  const scan = (id, cursor) => read('continue_roll', id, cursor);
  const held = async (records, reserved, builder, fee) => {
    const current = await capacity();
    assert.equal(current.written, first.written + BigInt(records));
    assert.equal(current.reserved, reserved);
    assert.equal((await read('history_stats', 1)).some.next_index, current.written);
    const stats = await read('stats');
    assert.equal(stats.builder, builder);
    assert.equal(stats.open, fee === 0n ? 0n : 1n);
    assert.deepEqual({...await member()}, {...original, held: fee});
  };
  const hidden = async id => {
    assert.deepEqual(await read('ballots', id, 0n, 128), []);
    assert.deepEqual(await read('ballots', id, 128n, 1), []);
    await assert.rejects(as(voter, 'vote', id, true), /not open/);
  };
  async function partial(n) {
    const id = await as(proposer, 'propose', 'Publish two pages', {tag:'Motion', value:null});
    assert.equal(id, BigInt(n));
    await held(3 * n - 2, count + 2n, id, UNIT);
    assert.equal(await scan(id, 0n), 128n);
    const p = await proposal(id);
    assert.equal(p.status, 'Building');
    assert.equal(p.cursor, 128n);
    assert.equal(p.high, count);
    assert.equal(p.fee, UNIT);
    assert.ok(p.total > 0n);
    assert.equal(p.yes, 0n);
    await hidden(id);
    await assert.rejects(scan(id, 0n), /stale cursor/);
    await held(3 * n - 1, count + 1n, id, UNIT);
    assert.deepEqual(await proposal(id), p);
    return p;
  }

  const a = await partial(1);
  await pic.setTime(Number(a.created + DAY) * 1000);
  // A cancellation commits a record even when the update returns an error.
  await assert.rejects(scan(a.id, a.cursor), /roll cancelled at timeout|stale roll or cursor/);
  const stopped = await proposal(a.id);
  assert.deepEqual({...stopped}, {...a, status: 'Cancelled', decided: a.created + DAY});
  await hidden(a.id);
  await assert.rejects(scan(a.id, a.cursor), /stale roll or cursor/);
  await held(3, 0n, 0n, 0n);

  const b = await partial(2);
  // The replacement has exactly the same cursor and proposer.
  await assert.rejects(scan(a.id, b.cursor), /stale roll or cursor/);
  assert.deepEqual(await proposal(b.id), b);
  assert.deepEqual(await proposal(a.id), stopped);
  await held(5, count + 1n, b.id, UNIT);
  const last = b.created + DAY - 1n;
  await pic.setTime(Number(last) * 1000);
  try {
    assert.equal(await scan(b.id, b.cursor), count);
  } catch (error) {
    assert.match(error.message, /stale cursor/); // Timer already published.
  }
  const published = await proposal(b.id);
  assert.equal(published.status, 'Open');
  assert.equal(published.opened, last);
  assert.equal(published.deadline, last + 4n * DAY);
  assert.equal(published.cursor, count);
  assert.equal(published.supporters, 1n);
  const head = await read('ballots', b.id, 0n, 128);
  const tail = await read('ballots', b.id, 128n, 128);
  assert.equal(head.length, 128);
  assert.equal(tail.length, 1);
  const seats = [...head, ...tail];
  for (const [i, seat] of seats.entries()) {
    assert.equal(seat.id, BigInt(i + 1));
    assert.equal(seat.vote, seat.id === original.id ? 1 : 0);
    assert.equal(seat.copied, false);
  }
  assert.equal(published.total, seats.reduce((sum, seat) => sum + seat.power, 0n));
  assert.equal(published.yes, seats.find(seat => seat.id === original.id).power);
  await hidden(a.id);
  await held(6, count, 0n, UNIT);

  // The model stops at publication. Exercise a real decision too. Four
  // equal seats exceed the 3% quorum, while three would fall short.
  assert.deepEqual(await prior.send(outsider, 'ballots', b.id, 0n, 128), head);
  assert.deepEqual(await prior.send(outsider, 'neurons', 0n, 128), await read('neurons', 0n, 128));
  assert.ok('ok' in await prior.send(voter, 'vote', b.id, true));
  for (const owner of buyers.slice(2, 4)) await as(owner, 'vote', b.id, true);
  await held(9, count - 3n, 0n, UNIT);
  assert.equal((await proposal(b.id)).supporters, 4n);
  await pic.setTime(Number(published.deadline) * 1000);
  assert.equal(await read('finalize', b.id), 'Adopted');
  assert.equal((await proposal(b.id)).decided, published.deadline);
  assert.deepEqual(await proposal(a.id), stopped);
  await held(10, 0n, 0n, 0n);
  await checkClosedHistories(env, ctx.baseline, [['governance', 1]]);
  const page = await read('history_page', 1, first.written, 16);
  assert.deepEqual(page.blocks.map(({block}) => {
    const payload = Buffer.from(block.disclosure.value.payload);
    return [payload[5], payload.readBigUInt64BE(6), payload.readInt32BE(14)];
  }), [
    // New motions have a dedicated action while a V7 builder retains kind 20.
    [28, a.id, 131], [21, a.id, -1], [21, a.id, -130],
    [28, b.id, 131], [21, b.id, -1], [21, b.id, -1],
    [22, b.id, -1], [22, b.id, -1], [22, b.id, -1], [23, b.id, -126],
  ]);
  // Ballot pages advance by physical seat, even when every member in
  // a page is ineligible. Arrange a genuine zero-power first page, then
  // change a member before the builder visits that page. Its saved zero
  // must survive publication. Older rolls must also remain readable.
  const ownerAt = seat => buyers.find(b =>
    Buffer.from(b.toUint8Array()).equals(Buffer.from(seats[seat - 1].owner)));
  for (let seat = 1; seat <= 128; seat++) await as(ownerAt(seat), 'start_dissolving');
  await env.advance(190n * DAY);
  const sparse = await as(ownerAt(129), 'propose', 'Only the last seat remains eligible',
    {tag: 'Motion', value: null});
  await as(ownerAt(128), 'extend_delay', 730n * DAY);
  assert.ok(await read('voting_power', 128n) > 0n);
  assert.equal(await scan(sparse, 0n), 128n);
  assert.equal(await scan(sparse, 128n), count);
  assert.deepEqual(await read('ballots', sparse, 0n, 128), []);
  const finalPage = await read('ballots', sparse, 128n, 128);
  assert.equal(finalPage.length, 1);
  assert.equal(finalPage[0].id, 129n);
  assert.equal(finalPage[0].vote, 1);
  const decided = await proposal(sparse);
  assert.equal(decided.status, 'Adopted');
  assert.equal(decided.total, finalPage[0].power);
  assert.equal(decided.yes, decided.total);
  assert.equal((await capacity()).reserved, 0n);
  assert.deepEqual((await read('ballots', b.id, 0n, 128)).map(b => b.power),
    head.map(b => b.power));
  assert.deepEqual(await read('ballots', b.id, 128n, 128), tail);
  await checkClosedHistories(env, ctx.baseline, [['governance', 1]]);
  assert.deepEqual(await prior.send(outsider, 'ballots', sparse, 128n, 128), finalPage);
  const originalClientRecords = await prior.checkCouncil();
  return {originalClientRecords, eligibleAfterEmptyPage: finalPage.length, seats: seats.length, cancellationAge: Number(stopped.decided - a.created),
    publicationAge: Number(published.opened - b.created), pollRecords: page.blocks.length};
}
