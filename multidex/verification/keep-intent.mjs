// R-07. Run with the same Session image for both sides of KEEP, using the
// temporary layout in paths.sh. The first ingress reply stays unread until
// Alice has already recovered the decision with a separate ingress message.
import assert from 'node:assert/strict';
import {alice, bo, cy, checkReceipt, installLedgers} from '../exchange/test/ledgers.mjs';

export const args = () => [null];
const USD = 0, BTC = 1, BUY = 0, SELL = 1, LIMIT = 0;
const OPEN = 1, FILLED = 2, CANCELLED = 3;
const owners = [alice, bo], key = 7n, fundingKey = 901n;
const cash = 250_000_000n, lot = 100_000_000n, price = 100n * 100_000_000n;
const gross = 100_000_000n, makerFee = 50_000n, takerFee = 100_000n;
const perLot = gross + takerFee;
const order = (side, quantity, deadline, id = key) =>
  ['order', BTC, id, side, quantity, price, LIMIT, deadline];

function client(ctx, image, ledgers) {
  const as = (who, ...args) => ctx.callAs(who, image, ...args);
  const admin = (...args) => ctx.call(image, ...args);
  const book = who => as(who, 'book', BTC);
  const histories = () => Promise.all(ledgers.map(p => p.blocks()));
  const submit = args => ctx.pic.client.submitCall({
    canisterId:ctx.canisterId, sender:alice, method:image.wire.order.methodName,
    payload:image.wire.order.encodeRequest(args.slice(1)),
  });
  return {as, admin, book, histories, submit, ledgers};
}

// Orders expose their final fields and the controller observes the venue
// revision. This API has no separate per-order revision or staging record.
async function check(app, state, phase) {
  const {as, admin, ledgers} = app;
  const matched = phase >= 2, cancelled = phase === 3;
  const remaining = matched ? lot : 2n * lot;
  const held = cancelled ? 0n : matched ? perLot : 2n * perLot;
  const bids = cancelled ? [] : [{amount:remaining, price}];
  const aliceFree = cash - held - (matched ? gross + makerFee : 0n);
  const positions = [
    [[aliceFree, held], [matched ? lot : 0n, 0n]],
    [[matched ? gross - takerFee : 0n, 0n], [matched ? 0n : lot, 0n]],
  ];
  const rows = [];
  for (const [i, who] of [...owners, cy].entries()) {
    const {now_ns, ...book} = await app.book(who);
    const {wallet:{now, ...wallet}, frozen} = await as(who, 'wallet_status');
    assert.deepEqual([book.asset, book.bids.map(b => ({...b})), book.asks], [BTC, bids, []]);
    assert.deepEqual([wallet.paused, wallet.member, frozen], [false, i < 2, ledgers.map(() => false)]);
    assert.deepEqual(wallet.assets.map(a => [a.free, a.held, a.locked]), ledgers.map(p =>
      [...(positions[i]?.[p.asset] ?? [0n, 0n]), 0n]));
    const placed = i === 0 || (i === 1 && matched);
    const orderRow = placed ? {
      id:BigInt(i + 1), route_peer:0n, key, side:i, kind:LIMIT, price,
      amount:i ? lot : 2n * lot, filled:matched ? lot : 0n, remaining:i ? 0n : remaining,
      gross:matched ? gross : 0n, fee:matched ? (i ? takerFee : makerFee) : 0n,
      held:i ? 0n : held, status:i ? FILLED : cancelled ? CANCELLED : OPEN,
      created_ns:i ? state.fillTime : state.placementTime, deadline_ns:state.deadline,
    } : undefined;
    assert.deepEqual(book.orders.map(o => ({...o})), placed ? [orderRow] : []);
    const [found, missing] = await as(who, 'order_status', [key, 8n]);
    assert.equal(missing, null);
    if (placed) assert.deepEqual([found.some.asset, found.some.order], [BTC, book.orders[0]]);
    else assert.equal(found, null);
    const fills = matched && placed ? [{
      id:1n, key, side:i, maker:i === 0, amount:lot, price, gross,
      fee:i ? takerFee : makerFee, at_ns:state.fillTime,
    }] : [];
    assert.deepEqual(book.fills.map(f => ({...f})), fills);
    const page = await as(who, 'my_fills', 0n, 200);
    assert.deepEqual(page.map(f => [f.asset, f.fill]), book.fills.map(f => [BTC, f]));
    assert.deepEqual(await as(who, 'my_fills', 1n, 200), []);
    const transfers = await as(who, 'my_transfers');
    assert.deepEqual(transfers, i < 2 ? [state.funding[i]] : []);
    assert.equal((await as(who, 'transfer_status', key)).status, 0);
    rows.push({wallet, frozen, book, transfers});
  }
  const revision = state.startRevision + BigInt(phase);
  for (const p of ledgers) {
    const k = p.asset, reserve = [cash, lot][k] ?? 0n;
    const fees = matched && k === USD ? makerFee + takerFee : 0n;
    const total = rows.reduce((n, r) => {
      const {free, held, locked} = r.wallet.assets[k];
      return n + free + held + locked;
    }, fees);
    assert.equal(total, reserve);
    const audit = await admin('reserve_status', k);
    assert.deepEqual([audit.valid, audit.exact, audit.revision, audit.paused, audit.frozen,
      audit.actual, audit.liabilities, audit.floor, audit.fees, audit.locked,
      audit.unresolved, audit.in_flight_debit, audit.pending_pushes],
      [true, true, revision, false, false, reserve, reserve, reserve, fees, 0n, 0, 0n, 0]);
    const outside = await Promise.all(owners.map(who => p.balance(who)));
    assert.deepEqual(outside, owners.map((_, i) => p.initial - (i === k ? reserve + p.fee : 0n)));
    assert.equal(await p.reserve(), reserve);
    assert.equal(outside[0] + outside[1] + reserve, await p.actor.icrc1_total_supply());
  }
  assert.deepEqual(await app.histories(), state.blocks);
  return {rows, revision};
}

export async function seed(ctx) {
  const {pic, canisterId} = ctx;
  const ledgers = await installLedgers(ctx), app = client(ctx, ctx.baseline, ledgers);
  const {as, admin} = app, funding = [];
  for (const p of ledgers) assert.equal(await admin('configure', p.asset, p.canisterId.toUint8Array()), 0);
  for (const [i, who] of owners.entries()) {
    const p = ledgers[i], amount = i ? lot : cash;
    const block = await p.push(who, amount, fundingKey);
    await checkReceipt(p, block, {from:who, to:canisterId, amount, key:fundingKey, pull:false});
    assert.equal(await as(who, 'claim_push', p.asset, amount, fundingKey, block), 0);
    const t = await as(who, 'transfer_status', fundingKey);
    assert.deepEqual([t.kind, t.asset, t.amount, t.fee, t.status, t.block], [3, i, amount, p.fee, 4, block]);
    funding.push(t);
  }
  const startRevision = (await admin('reserve_status', USD)).revision;
  const blocks = await app.histories();
  // Calibrate the simulator's nanosecond tick using the exchange clock.
  const start = (Math.floor(await pic.getTime() / 1000) + 2) * 1000;
  await pic.setTime(start);
  await pic.tick(2);
  const deadline = (await app.book(alice)).now_ns + 60_000_000_000n;
  const bid = order(BUY, 2n * lot, deadline), ask = order(SELL, lot, deadline);
  const lost = await app.submit(bid);
  await pic.tick();
  const placementTime = (await app.book(alice)).now_ns;
  const state = {ledgers, blocks, funding, startRevision, deadline, start, placementTime, lost, bid, ask};
  await check(app, state, 1);
  assert.equal(await as(bo, ...ask), 0);
  state.fillTime = (await app.book(bo)).now_ns;
  assert.ok(placementTime < state.fillTime && state.fillTime < deadline);
  await check(app, state, 2);
  // Bo's key 7 resolves to his filled sell. Only Alice can release her bid.
  assert.equal(await as(bo, 'cancel', key), 13);
  assert.equal(await as(alice, 'cancel', key), 0);
  state.saved = await check(app, state, 3);
  const drain = await admin('set_dispatch_paused', true);
  assert.deepEqual([drain.paused, drain.pending_call_callbacks, drain.pending_timer_callbacks], [true, 0n, 0]);
  return state;
}

export async function verify(ctx) {
  const {state:s, current, previous, pic} = ctx;
  assert.equal(ctx.step, 1);
  assert.equal(current.wasmSha256, previous.wasmSha256);
  const app = client(ctx, current, s.ledgers), old = client(ctx, previous, s.ledgers);
  assert.deepEqual(await check(app, s, 3), s.saved);
  assert.deepEqual(await check(old, s, 3), s.saved);

  await pic.setTime(s.start + 60_000);
  await pic.tick();
  assert.equal((await app.book(alice)).now_ns, s.deadline - 1n);
  const retry = await app.submit(s.bid);
  assert.notDeepEqual(retry.messageId, s.lost.messageId);
  await pic.tick();
  assert.equal((await app.book(alice)).now_ns, s.deadline);
  const reply = new Uint8Array((await pic.client.awaitCall(retry)).body);
  assert.equal(current.wire.order.decodeResponse(reply), 0);
  // The harness can now compare the exact original bytes. Alice recovered
  // using only her original request, without consulting the lost reply.
  const original = new Uint8Array((await pic.client.awaitCall(s.lost)).body);
  assert.deepEqual(reply, original);
  assert.equal(previous.wire.order.decodeResponse(original), 0);
  assert.deepEqual(await check(app, s, 3), s.saved);

  assert.equal(await app.as(alice, ...order(BUY, lot, s.deadline)), 10);
  assert.equal(await app.as(alice, ...order(BUY, lot, s.deadline, 8n)), 12);
  assert.equal(await old.as(bo, ...s.ask), 0);
  assert.equal(await old.as(bo, ...order(SELL, 2n * lot, s.deadline)), 10);
  assert.equal(await old.as(alice, 'cancel', key), 0);
  assert.equal(await app.as(bo, 'cancel', key), 13);
  await pic.tick(8);
  assert.deepEqual(await check(old, s, 3), s.saved);
  assert.deepEqual(await check(app, s, 3), s.saved);
  return 'R-07 KEEP recovered the original key 7 acknowledgement at exact expiry. Both owners retained one fill, the cancelled remainder held zero, and changed quantities conflicted. Three venue revisions, 150000 quote fee atoms and all five ledger histories stayed fixed across restart and retries.';
}
