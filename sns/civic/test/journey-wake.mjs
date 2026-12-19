// Run through journey-wake.sh. The fault exists only in the copied image.
// This control may rescue the sale manually after observing the stall. The
// recovery case uses timers only, from cap through both motion decisions.
import assert from 'node:assert/strict';
import {setup, DAY, UNIT} from './harness.mjs';
import {subaccount, waitForSettlements} from './launch.mjs';
export {args} from './harness.mjs';

export async function seed(ctx) {
  const mode = process.env.CIVIC_WAKE_MODE;
  assert.ok(['lost', 'recover'].includes(mode), 'run via test/journey-wake.sh');
  const lost = mode === 'lost';
  const {config:c, pic, buyers, outsider, call, transfer, balance} = await setup(ctx, {count:4});
  const swap = (...args) => call('swap', outsider, ...args);
  const read = (...args) => call('governance', outsider, ...args);
  const sale = () => swap('sale');
  const stats = () => read('stats');
  const member = async owner => (await read('member', owner)).some;
  const proposal = async id => (await read('proposal', id)).some;
  const history = async () => (await read('history_capacity', 1)).some;
  async function at(offset) {
    await pic.setTime(Number(c.opens + offset) * 1000);
    await pic.tick(40);
    assert.equal(BigInt(Math.floor(await pic.getTime()/1000)), c.opens + offset);
  }

  await swap('open_sale');
  for (const owner of buyers) {
    await transfer(c.icp, owner, c.swap, subaccount('swap', owner), c.max_bid);
    assert.equal(await call('swap', owner, 'confirm_bid'), c.max_bid);
  }
  const capped = await sale();
  assert.equal(capped.raised, c.cap);
  assert.equal(capped.phase, 'Open');
  async function idleSwap() {
    assert.deepEqual(await sale(), capped);
    assert.equal((await stats()).neurons, 0n);
    assert.equal((await stats()).live, false);
    assert.deepEqual(await swap('payments', 1n, 16), []);
    for (const owner of buyers) assert.equal((await swap('buyer', owner)).execution, null);
  }

  await at(61n); // One synchronous trap before the swap's first close.
  await idleSwap();
  await at(122n);
  if (lost) {
    await idleSwap();
    await at(183n);
    await idleSwap();
    console.log('Control sale still Open with no payments after two further minutes.');
    // Isolate the independent governance experiment on the broken image.
    assert.equal(await swap('close_sale'), 'Committed');
    const ids = [];
    for (const owner of buyers) ids.push(await swap('settle_buyer', owner));
    await waitForSettlements(pic, swap, buyers, ids);
    await swap('launch');
  } else {
    assert.equal((await sale()).phase, 'Committed');
    const ids = [];
    for (const owner of buyers) ids.push((await swap('buyer', owner)).execution.some);
    await waitForSettlements(pic, swap, buyers, ids);
    assert.equal((await sale()).settled, 4n);
    assert.equal((await stats()).live, false);
    await at(183n);
    console.log('Sale committed on the next wake and activated on the following wake.');
  }
  assert.equal((await sale()).phase, 'Live');
  assert.equal((await stats()).live, true);
  assert.equal((await stats()).neurons, 4n);
  assert.equal(await balance(c.icp, c.governance), c.cap - 4n*c.icp_fee);
  for (const owner of buyers) {
    const stake = c.pool/4n - c.token_fee;
    assert.equal((await member(owner)).stake, stake);
    assert.equal(await balance(c.token, c.governance, subaccount('stake', owner)), stake);
  }
  const receipts = await swap('payments', 1n, 16);
  assert.equal(receipts.length, 8);

  const propose = who => call('governance', who, 'propose', 'Keep the meeting open',
    {tag:'Motion', value:null});
  const [a,b] = buyers;
  const first = await propose(a);
  const building = await proposal(first);
  const held = await history();
  assert.equal(building.status, 'Building');
  assert.equal(building.created, c.opens + 183n);
  assert.equal(held.reserved, 5n);
  async function idleCouncil() {
    assert.deepEqual(await proposal(first), building);
    assert.deepEqual(await history(), held);
    assert.equal((await stats()).builder, first);
    assert.equal((await member(a)).held, UNIT);
  }
  await at(244n); // One synchronous trap before the first roll scan.
  await idleCouncil();
  await at(305n);
  const jump = 366n + 6n*DAY;
  if (lost) {
    await idleCouncil();
    await at(jump);
    await idleCouncil();
    console.log('Control motion still Building with fee held after a six-day jump.');
  } else {
    const opened = await proposal(first);
    assert.equal(opened.status, 'Open');
    assert.equal(opened.opened, c.opens + 305n);
    assert.equal(opened.supporters, 1n);
    assert.equal((await stats()).builder, 0n);
    const second = await propose(b);
    await at(366n);
    const waiting = await proposal(second);
    assert.equal(waiting.status, 'Open');
    assert.equal((await stats()).open, 2n);
    assert.equal((await history()).reserved, 8n);

    // Both are due. A late wake may close one, without replaying all
    // missed minutes. The next minute starts at the actual wake time.
    await at(jump);
    const closed = await proposal(first);
    assert.equal(closed.status, 'Adopted');
    assert.equal(closed.decided, c.opens + jump);
    assert.equal((await member(a)).held, 0n);
    async function oneLeft() {
      assert.deepEqual(await proposal(second), waiting);
      assert.equal((await stats()).open, 1n);
      assert.equal((await member(b)).held, UNIT);
      assert.equal((await history()).reserved, 4n);
    }
    await oneLeft();
    await at(jump + 59n);
    await oneLeft();
    await at(jump + 61n);
    const last = await proposal(second);
    assert.equal(last.status, 'Adopted');
    assert.equal(last.decided, c.opens + jump + 61n);
    assert.equal((await member(b)).held, 0n);
    assert.equal((await stats()).open, 0n);
    assert.equal((await history()).reserved, 0n);
    assert.equal((await history()).written, held.written + 5n);
    console.log('First roll published on retry. One closure per wake after a six-day jump.');
  }
  assert.deepEqual(await swap('payments', 1n, 16), receipts);
  return {mode, first, phase:(await sale()).phase, status:(await proposal(first)).status};
}
