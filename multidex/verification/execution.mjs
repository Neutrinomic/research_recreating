// Fresh installation using the local ICRC fixtures, as in verification/paths.sh.
// T-02, T-03 and J-13 cover the installed continuous book. There is no staged
// oracle fetch, reborn ID or AMM fallback in this execution path.
import assert from 'node:assert/strict';
import {account, alice, bo, cy, checkReceipt, identity, installLedgers} from '../exchange/test/ledgers.mjs';

export const args = () => [null];
const BUY = 0, SELL = 1, LIMIT = 0, IOC = 1, FOK = 2, POST = 3;
const OPEN = 1, FILLED = 2, CANCELLED = 3, EXPIRED = 4, KILLED = 5;
const E8 = 100_000_000n, SECOND = 1_000_000_000n;

export async function seed(ctx) {
  const {baseline, canisterId, pic} = ctx;
  const as = (who, ...args) => ctx.callAs(who, baseline, ...args);
  const admin = (...args) => ctx.call(baseline, ...args);
  const [usd, btc] = await installLedgers(ctx);
  const peers = [usd, btc];
  assert.deepEqual(peers.map(p => [p.symbol, p.unit]), [['ckUSDC', 1_000_000n], ['ckBTC', E8]]);
  for (const p of peers) assert.equal(await admin('configure', p.asset, p.canisterId.toUint8Array()), 0);

  // The disposable ledger seeds Bo with 3 BTC. Its own minting account adds
  // another 20 to Bo's external account for the exact 20 + 1 atom example.
  const first = 20n * btc.unit, supply = 21n * btc.unit, cash = 100n * usd.unit;
  const mint = await btc.as(identity(99)).icrc1_transfer({
    from_subaccount: [], to: account(bo), amount: first, fee: [], memo: [], created_at_time: [],
  });
  assert.ok('Ok' in mint);
  assert.equal(await btc.balance(bo), btc.initial + first);
  for (const [who, p, amount] of [[alice, usd, cash], [bo, btc, supply]]) {
    const key = 901n, block = await p.push(who, amount, key);
    await checkReceipt(p, block, {from: who, to: canisterId, amount, key, pull: false});
    assert.equal(await as(who, 'claim_push', p.asset, amount, key, block), 0);
    assert.equal(await p.reserve(), amount);
  }
  const histories = () => Promise.all(peers.map(p => p.blocks()));
  const initialBlocks = await histories();
  const book = who => as(who, 'book', btc.asset);
  const ticket = async (who, key) => (await book(who)).orders.find(o => o.key === key);
  const order = (key, side, amount, price, kind = LIMIT, until = 0n) =>
    ['order', btc.asset, key, side, amount, price, kind, until];
  const commands=[];
  const send = async (who, command, code = 0) => {
    const actual=await as(who,...command);
    assert.deepEqual(actual,code,command.join(' '));
    commands.push({caller:who.toText(),command,expected:code,actual});
  };
  const wallet = async who => (await as(who, 'wallet')).assets
    .slice(0, 2).map(a => [a.free, a.held, a.locked]);
  const wallets = () => Promise.all([alice, bo].map(wallet));
  async function views() {
    return Promise.all([alice, bo].map(async who => {
      const {now_ns, ...rest} = await book(who);
      return rest;
    }));
  }
  async function unchanged(who, command, code = 0) {
    const state = async () => [await views(), await wallets(), await admin('reserves', usd.asset)];
    const before = await state();
    await send(who, command, code);
    assert.deepEqual(await state(), before, 'a refusal or replay changed the book, balances or revision');
  }
  const outcome = o => [o.status, o.filled, o.remaining, o.held, o.gross, o.fee];
  async function killed(command) {
    const before = await views(), balances = await wallets();
    const {fees} = await admin('reserves', usd.asset);
    await send(alice, command);
    const after = await views(), row = after[0].orders.pop();
    assert.deepEqual([row.key, row.kind, ...outcome(row)],
      [command[2], command[6], KILLED, 0n, command[4], 0n, 0n, 0n]);
    assert.deepEqual(after, before, 'a killed ticket touched a maker, fill or depth level');
    assert.deepEqual(await wallets(), balances);
    assert.equal((await admin('reserves', usd.asset)).fees, fees);
    await unchanged(alice, command);
  }

  // Independent accounting from expected executions, in native ledger atoms.
  // Alice buys from Bo throughout. Check every participant's private fee and
  // receipt, all free and reserved funds, and both controller audits.
  const trades = [];
  async function check(askHeld = 0n, bidHeld = 0n, ownAsk = 0n) {
    let bought = 0n, paid = 0n, received = 0n;
    const [buyer, seller] = await views();
    assert.deepEqual([buyer.fills.length, seller.fills.length], [trades.length, trades.length]);
    for (const [i, [makerKey, takerKey, amount, price]] of trades.entries()) {
      const gross = amount * price * usd.unit / (btc.unit * E8);
      const makerFee = gross / 2_000n, takerFee = gross / 1_000n;
      bought += amount;
      paid += gross + takerFee;
      received += gross - makerFee;
      for (const [side, view, key, fee] of [[BUY, buyer, takerKey, takerFee], [SELL, seller, makerKey, makerFee]]) {
        const f = view.fills[i], o = view.orders.find(t => t.key === key);
        assert.deepEqual([f.id, f.key, f.side, f.maker, f.amount, f.price, f.gross, f.fee],
          [BigInt(i + 1), key, side, side === SELL, amount, price, gross, fee]);
        assert.ok(f.at_ns >= o.created_ns && (!o.deadline_ns || f.at_ns < o.deadline_ns));
      }
      assert.equal(buyer.fills[i].at_ns, seller.fills[i].at_ns);
    }
    assert.deepEqual(await wallets(), [
      [[cash - paid - bidHeld, bidHeld, 0n], [bought - ownAsk, ownAsk, 0n]],
      [[received, 0n, 0n], [supply - bought - askHeld, askHeld, 0n]],
    ]);
    for (const [p, total, fees] of [[usd, cash, paid - received], [btc, supply, 0n]]) {
      const a = await admin('reserves', p.asset);
      assert.deepEqual([a.valid, a.exact, a.actual, a.liabilities, a.fees, a.locked, a.unresolved],
        [true, true, total, total, fees, 0n, 0]);
    }
  }

  // T-02. Both makers are independently payable. One additional satoshi
  // against the second maker at 0.51 rounds down to zero ckUSDC atoms.
  const initial={at:(await book(alice)).now_ns,wallets:await wallets()};
  const low = E8 / 2n, cap = 51n * E8 / 100n, request = first + 1n;
  await send(bo, order(10n, SELL, first, low, POST));
  await send(bo, order(11n, SELL, btc.unit, cap));
  await check(supply);
  const depth = await book(cy);
  assert.deepEqual(depth.asks.map(a => [a.price, a.amount]), [[low, first], [cap, btc.unit]]);
  assert.deepEqual([depth.orders, depth.fills, depth.bids], [[], [], []]);
  const quote = (amount, price) => as(alice, 'spot_quote', btc.asset, BUY, amount, price);
  assert.equal((await quote(1n, cap)).code, 5);
  const q = await quote(request, cap);
  assert.deepEqual([q.code, q.gross, q.held], [0, 10_200_000n, 10_210_202n]);
  await unchanged(alice, order(12n, BUY, request, cap, LIMIT, 1n), 12);
  await unchanged(alice, ['cancel', 10n], 8);
  await unchanged(bo, ['cancel', 999n], 8);
  await killed(order(13n, BUY, first, low, POST));
  await killed(order(14n, BUY, request, low, FOK)); // One atom short at this cap.
  await killed(order(15n, BUY, request, cap, FOK)); // Nominal depth, unpayable tail.
  await unchanged(alice, order(15n, BUY, request, cap), 10);
  const partial = order(16n, BUY, request, cap);
  await send(alice, partial);
  trades.push([10n, 16n, first, low]);
  assert.deepEqual(outcome(await ticket(alice, 16n)), [CANCELLED, first, 1n, 0n, 10_000_000n, 10_000n]);
  assert.deepEqual(outcome(await ticket(bo, 10n)), [FILLED, first, 0n, 0n, 10_000_000n, 5_000n]);
  assert.deepEqual(outcome(await ticket(bo, 11n)), [OPEN, 0n, btc.unit, btc.unit, 0n, 0n]);
  await check(btc.unit);
  await unchanged(alice, partial);
  await unchanged(alice, ['cancel', 16n]);
  await unchanged(bo, ['cancel', 10n], 13);
  await send(bo, ['cancel', 11n]);
  await unchanged(bo, ['cancel', 11n]);

  // At 100 USD per BTC one satoshi costs one quote atom. The protocol
  // collects 5 fee atoms for the four FIFO fills, versus 7 if pooled.
  const parity = 100n * E8;
  const slices = [999n, 1_000n, 1_999n, 2_000n];
  for (const [i, size] of slices.entries()) {
    await send(bo, order(20n + BigInt(i), SELL, size, parity));
  }
  const all = slices.reduce((a, b) => a + b);
  const full = await quote(all, parity);
  assert.deepEqual([full.held, full.maker_fee, full.taker_fee], [6_004n, 2n, 5n]);
  await killed(order(24n, BUY, all + 1n, parity, FOK));
  await check(all);
  await send(alice, order(25n, BUY, all, parity, FOK));
  for (const [i, size] of slices.entries()) trades.push([20n + BigInt(i), 25n, size, parity]);
  assert.deepEqual(outcome(await ticket(alice, 25n)), [FILLED, all, 0n, 0n, all, 4n]);
  await check();

  // T-03. A killed self-cross preserves the old ask. An ordinary cross
  // cancels the ask, rests only the new bid and charges no trade fee.
  const start = (Math.floor(await pic.getTime() / 1000) + 2) * 1000;
  await pic.setTime(start);
  const lot = 2_000n;
  await send(alice, order(30n, SELL, lot, parity));
  const anchor = (await ticket(alice, 30n)).created_ns;
  await killed(order(31n, BUY, lot, parity, FOK));
  await check(0n, 0n, lot);
  await send(alice, order(32n, BUY, lot, parity));
  assert.deepEqual(outcome(await ticket(alice, 30n)), [CANCELLED, 0n, lot, 0n, 0n, 0n]);
  assert.deepEqual(outcome(await ticket(alice, 32n)), [OPEN, 0n, lot, 2_002n, 0n, 0n]);
  await check(0n, 2_002n);
  await send(alice, ['cancel', 32n]);
  await unchanged(alice, ['cancel', 32n]);

  // J-13. Calibrate whole-second PocketIC inputs against the recorded IC
  // timestamp. The maker chooses exactly five seconds from its own creation.
  const at = seconds => pic.setTime(start + 1000 * (1 + seconds));
  const began = anchor + SECOND, cutoff = began + 5n * SECOND;
  const offer = order(40n, SELL, 2n * lot, parity, LIMIT, cutoff);
  await at(0);
  await send(bo, offer);
  assert.equal((await ticket(bo, 40n)).created_ns, began);
  await at(1);
  // These rows share a single IC timestamp. The second post-only receipt
  // witnesses equality for the expired crossing limit, which has no receipt.
  const crossing = {key: 41n, asset: btc.asset, side: BUY, amount: lot, price: parity,
    deadline_ns: began + SECOND, post_only: false};
  const witness = {...crossing, key: 42n, deadline_ns: 0n, post_only: true};
  const batch=[...await as(alice, 'maker_batch', [crossing, witness])];
  assert.deepEqual(batch,[12,0]);
  commands.push({caller:alice.toText(),command:['maker_batch',[crossing,witness]],expected:[12,0],actual:batch});
  assert.equal(await ticket(alice, 41n), undefined);
  const stamp = await ticket(alice, 42n);
  assert.deepEqual([stamp.created_ns, stamp.status, stamp.held], [crossing.deadline_ns, KILLED, 0n]);
  await check(2n * lot);
  await at(3);
  await unchanged(alice, ['cancel', 40n], 8);
  await unchanged(bo, offer);
  await unchanged(bo, order(40n, SELL, 2n * lot, parity, LIMIT, cutoff + SECOND), 10);
  await at(4);
  const take = order(43n, BUY, lot, parity, IOC, cutoff);
  await send(alice, take);
  trades.push([40n, 43n, lot, parity]);
  const earlier = await ticket(bo, 40n);
  assert.deepEqual(outcome(earlier), [OPEN, lot, lot, lot, lot, 1n]);
  assert.equal((await book(bo)).fills.at(-1).at_ns, cutoff - SECOND);
  await check(lot);
  await at(5);
  await send(alice, order(44n, BUY, lot, parity, IOC));
  const miss = await ticket(alice, 44n), expired = await ticket(bo, 40n);
  assert.equal(miss.created_ns, cutoff);
  assert.deepEqual(outcome(miss), [CANCELLED, 0n, lot, 0n, 0n, 0n]);
  assert.equal(expired.deadline_ns, cutoff);
  assert.deepEqual(outcome(expired), [EXPIRED, lot, lot, 0n, lot, 1n]);
  await unchanged(bo, offer);
  await unchanged(alice, take);
  await unchanged(bo, ['cancel', 40n]);
  await unchanged(bo, ['cancel', 40n]);
  await check();
  const final = await book(cy);
  assert.deepEqual([final.bids, final.asks, final.orders, final.fills], [[], [], [], []]);
  const fees = (await admin('reserves', usd.asset)).fees;
  assert.equal(fees, 15_008n);
  assert.deepEqual(await histories(), initialBlocks, 'internal executions must not move ledger funds');
  const auditTrail={customers:[alice.toText(),bo.toText()],assets:peers.map(p=>p.symbol),
    balances:['free','held','locked'],initial,commands,expectedTrades:trades,
    terminal:{at:final.now_ns,wallets:await wallets(),receipts:(await views()).map(({orders,fills})=>({orders,fills}))}};
  const result = {auditTrail:JSON.parse(JSON.stringify(auditTrail,(_,n)=>typeof n==='bigint'?String(n):n)),
    fills: trades.length, quoteFeeAtoms: String(fees), cutoffNs: String(cutoff),
    lastFillNs: String((await book(bo)).fills.at(-1).at_ns), expiredAttemptNs: String(miss.created_ns)};
  console.log(JSON.stringify(result));
  return result;
}
