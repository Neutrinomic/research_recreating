// J19. Use the same registered fixture for fresh C15 and populated C14 KEEP.
// LP fees are real wallet payouts. Protocol collection is internal credit.
import {Assert} from 'node:assert';
import {Principal} from '@icp-sdk/core/principal';
import {deadline, intent, named, waitFor} from '../../test/rehearse.mjs';
import {active} from '../registry/test/rehearse.mjs';
import {bytes, client, digest} from '../registry/test/wallet.mjs';
import {pull} from '../upgrade14/fixture.mjs';
import {pocket} from '../upgrades/pocket.mjs';
export {args} from '../../test/chunked.mjs';

const assert = new Assert({strict:true, skipPrototype:true});
const V6 = 'd90e2bcbb9c16f2ffca3b0e804c12c5b4afe6afeb6794cf965751296f1832cf2';
const LEDGER = 'cfbd117cbf8df4f5df9920288ba699c1c5e4a548bb8318a3c59e03270f0eb49b';
const WEEK = 604800000000000n, Q128 = 1n << 128n;
const pair = (row, key) => [row[key+'0'], row[key+'1']];
const limbs = words => words.reduceRight((n,w) => (n << 64n) + w, 0n);
const height = async token => (await token.admin.icrc3_get_blocks([])).log_length;

async function terms(m) {
  return {fee0:m.tokens[0].fee, fee1:m.tokens[1].fee, expires:await deadline(m.pic)};
}

function instruction(fees, id, op, position, fields) {
  return {...fees, id, op, position, lower:0, upper:0, desired0:0n, desired1:0n, liquidity:[],
    minimum0:0n, minimum1:0n, other:bytes(Principal.anonymous()), limit:0, order:0n,
    subaccount:[], ...fields};
}

// Only these three accounts are ever funded. Gross LP income and protocol
// counters are already part of inventory until explicitly discharged.
async function snapshot(m, wire) {
  const {tokens, id, as} = m;
  const admin = as(m.gov, wire), beneficiary = as(m.receiver, wire);
  const meta = await admin('metadata'), policy = await beneficiary('pool_terms');
  assert.deepEqual([policy.registry, policy.creation, policy.receiver],
    [bytes(m.registry), m.creation, bytes(m.receiver)]);
  const receiver = await beneficiary('balances');
  const lp = await as(m.lp, wire)('balances'), trader = await as(m.trader, wire)('balances');
  const caller = await as(m.trigger, wire)('balances');
  assert.deepEqual(caller, {high:0n, available0:0n, available1:0n, reserved0:0n, reserved1:0n});
  const ledgers = [];
  for (const [i, token] of tokens.entries()) {
    const vault = await token.balance(id);
    const credit = [lp, trader, receiver].reduce((n, account) => {
      assert.equal(account['reserved'+i], 0n);
      return n + account['available'+i];
    }, 0n);
    assert.equal(vault, meta['inventory'+i]+credit, 'pool inventory and claims must match the ICRC vault');
    ledgers.push({vault, height:await height(token), receiver:await token.balance(m.receiver),
      lp:await token.balance(m.lp), trader:await token.balance(m.trader)});
  }
  const health = await admin('operator_health');
  assert.deepEqual([health.pending_operations, health.logical_calls, health.physical_calls,
    health.workflow_pending], [0, 0, 0, 0]);
  return {meta, terms:policy, lp, trader, receiver, caller, ledgers,
    position:await admin('position', 1n), admissions:health.admissions, users:health.users};
}

async function refused(m, wire, before) {
  assert.equal(await m.as(m.trigger, wire)('collect_protocol'), false);
  assert.deepEqual(await snapshot(m, wire), before, 'refusal must not credit, debit or record');
}

export async function setup(ctx, images, reviewedRegistry = V6) {
  pocket(ctx);
  const {pic, canisterId:registry, baseline, sender} = ctx;
  assert.equal(digest(baseline.wasm), reviewedRegistry);
  const {source, destination = source} = images;
  assert.equal(source.wire.configure, undefined);
  const hash = [...source.hash], next = [...destination.hash];
  assert.equal(digest(source.wasm), Buffer.from(hash).toString('hex'));
  const {wire, id, creation, gov, govern, found:entry, bank, token} = await active(ctx, {...source, hash});
  const tokens = [bank, token].sort((a,b) => a.id.toText() < b.id.toText() ? -1 : 1);
  assert.deepEqual(tokens.map(t => t.hash), [LEDGER, LEDGER]);
  assert.deepEqual([entry.ledger0, entry.ledger1, entry.tier, entry.hash],
    [bytes(tokens[0].id), bytes(tokens[1].id), 3000, hash]);
  const prior = await govern('metadata');
  const upgrade = !Buffer.from(hash).equals(Buffer.from(next));
  if (upgrade) assert.equal(await govern('approve_hash', next), 0);
  const revision = prior.changes + Number(upgrade);
  assert.deepEqual(await govern('metadata'), {...prior, hash:next, changes:revision});
  assert.deepEqual((await govern('pool_by_creation', creation)).some, entry);

  const as = (who, binding = wire) => client(pic, id, binding, who);
  const admin = as(gov);
  const [lp, trader, receiver, trigger] = ['lp','trader','receiver','trigger'].map(k => named('claims/'+k));
  const roles = [lp, trader, receiver, trigger, gov, sender, id, registry, ...tokens.map(t => t.id)];
  assert.equal(new Set(roles.map(p => p.toText())).size, roles.length);
  const m = {pic, images, id, creation, gov, govern, revision, entry, registry, tokens,
    lp, trader, receiver, trigger, as, admin, rounds:[]};
  assert.equal(await admin('set_mode', 0), true);
  await assert.rejects(as(trigger)('set_fee_receiver', bytes(trigger)), /controller required/);
  assert.equal(await admin('set_fee_receiver', bytes(receiver)), true);
  assert.equal(await admin('set_fee_receiver', bytes(trigger)), false);
  const fees = await terms(m);
  for (const [i, t] of tokens.entries()) {
    await pull(pic, wire, id, lp, t, fees, i, BigInt(i+1), 200000n);
    await pull(pic, wire, id, trader, t, fees, i, BigInt(i+1), 200000n);
  }
  const mint = instruction(fees, 3n, 1, 0n, {lower:-60, upper:60, desired0:200000n, desired1:200000n});
  const maker = as(lp);
  assert.equal(await maker('liquidity', mint), 0);
  await waitFor(pic, maker, mint.id);
  await pic.tick(12);
  const initial = await snapshot(m, wire);
  assert.deepEqual(initial.position.owner, bytes(lp));
  assert.ok(limbs(initial.position.liquidity) > 0n);
  assert.deepEqual([pair(initial.terms, 'protocol'), pair(initial.receiver, 'available'),
    pair(initial.position, 'income')], [[0n,0n], [0n,0n], [0n,0n]]);
  await refused(m, wire, initial);
  return m;
}

// With one LP and no initialized tick crossed, the change in global Q128
// growth belongs to this position. A step at the bitmap word edge (tick
// zero) can round down the per-step sum by one unit of scaled growth.
async function earn(m, wire, sides) {
  const {pic, as, tokens} = m;
  const trader = as(m.trader, wire), maker = as(m.lp, wire);
  const fees = await terms(m);
  const start = await snapshot(m, wire);
  assert.deepEqual(pair(start.terms, 'protocol'), [0n, 0n]);
  assert.deepEqual(pair(start.position, 'income'), [0n, 0n]);
  const liquidity = limbs(start.position.liquidity);
  assert.equal(limbs(start.terms.active), liquidity);
  const available = pair(start.trader, 'available');
  const growth = pair(start.meta, 'growth').map(limbs);
  let request = start.trader.high;
  for (const i of sides) {
    const zero = i === 0, amount = zero ? 20000n : 18000n;
    const before = await trader('metadata');
    const quote = await trader('quote', zero, amount);
    assert.ok(quote.used === amount && quote.gross > 0n && quote.tick > -60 && quote.tick < 60);
    const order = intent(++request, 0, amount, {...fees, zero_for_one:zero, minimum:quote.gross});
    assert.equal(await trader('submit', order), 0);
    const fill = await waitFor(pic, trader, request);
    assert.deepEqual([fill.decision, fill.used, fill.gross, fill.fee], [2, amount, quote.gross, quote.fee]);
    available[i] -= amount;
    available[1-i] += fill.gross;
    const after = await trader('metadata');
    const crossed = zero && before.tick >= 0 && after.tick < 0;
    const expected = amount * 3000n / 1000000n;
    assert.ok(fill.fee === expected || (crossed && fill.fee === expected + 1n));
    const delta = limbs(after['growth'+i]) - growth[i];
    const scaled = fill.fee * Q128 / liquidity;
    assert.ok(delta === scaled || (crossed && delta === scaled-1n));
  }
  const traded = await snapshot(m, wire);
  assert.deepEqual(pair(traded.trader, 'available'), available);
  assert.deepEqual(traded.ledgers, start.ledgers);
  assert.deepEqual(pair(traded.terms, 'protocol'), [0n, 0n], 'unrealized growth is not collectible');
  const gross = pair(traded.meta, 'growth').map((words, i) => (limbs(words)-growth[i])*liquidity/Q128);
  const protocol = gross.map(x => x/5n), income = gross.map((x,i) => x-protocol[i]);
  for (const [i, token] of tokens.entries()) {
    if (sides.includes(i)) assert.ok(protocol[i] > 0n && income[i] > token.fee);
    else assert.deepEqual([protocol[i], income[i]], [0n, 0n]);
  }
  assert.deepEqual(pair(traded.position, 'income'), income);
  const claim = instruction(fees, traded.lp.high+1n, 3, 1n, {minimum0:income[0], minimum1:income[1]});
  assert.equal(await maker('liquidity', claim), 0);
  const paid = await waitFor(pic, maker, claim.id);
  await pic.tick(12);
  const accrued = await snapshot(m, wire);
  assert.deepEqual(pair(accrued.terms, 'protocol'), protocol);
  assert.deepEqual(accrued.position, {...traded.position, income0:0n, income1:0n});
  assert.deepEqual(accrued.receiver, start.receiver);
  assert.deepEqual(accrued.trader, traded.trader);
  for (const [i, leg] of [paid.output, paid.refund].entries()) {
    const sent = income[i] !== 0n, before = traded.ledgers[i], fee = sent ? tokens[i].fee : 0n;
    assert.deepEqual([leg.gross, leg.fee, leg.state, leg.block],
      [income[i], fee, sent ? 4 : 0, sent ? {some:before.height} : null]);
    if (sent) assert.equal(await maker('verify_receipt', claim.id, i+1, before.height), true);
    assert.deepEqual(accrued.ledgers[i], {...before, height:before.height+BigInt(sent),
      vault:before.vault-income[i], lp:before.lp+income[i]-fee});
    assert.equal(accrued.meta['inventory'+i], traded.meta['inventory'+i]-income[i]);
  }
  return accrued;
}

export async function claimRound(m, {sides = [0,1], wire = m.images.source.wire,
  retire = false, observe = async () => {}} = {}) {
  const {pic, as, gov, receiver, trigger, rounds} = m;
  assert.ok(Array.isArray(sides) && sides.length && new Set(sides).size === sides.length &&
    sides.every(i => i === 0 || i === 1));
  const last = rounds.at(-1), admin = as(gov, wire);
  const accrued = await earn(m, wire, sides);
  await observe('accrued', m, accrued);
  if (last) {
    if (!retire) {
      // Check just before maturity with actual, nonzero realized counters.
      const target = Number((last.committed_at_ns+WEEK)/1000000n);
      const delay = target - Math.floor(await pic.getTime()) - 1000;
      assert.ok(delay > 0, 'expected a live seven-day gate');
      await pic.advanceTime(delay);
      await pic.tick(2);
    }
    await refused(m, wire, accrued);
    await observe('tooEarly', m, accrued);
    if (!retire) {
      await pic.advanceTime(1001);
      await pic.tick(2);
    }
  }
  if (retire) {
    assert.ok(last, 'exercise a retirement waiver only after a prior discharge');
    assert.equal(await m.govern('retire', m.creation), true);
    assert.equal(await admin('set_access', bytes(receiver), 1), true);
    const denied = await snapshot(m, wire);
    assert.deepEqual([denied.terms.retired, denied.terms.can_exit], [true, false]);
    await refused(m, wire, denied);
    assert.equal(await admin('set_access', bytes(receiver), 0), true);
  }
  const before = await snapshot(m, wire);
  assert.deepEqual([before.terms.retired, before.terms.can_exit], [retire, true]);
  assert.deepEqual(pair(before.terms, 'protocol'), pair(accrued.terms, 'protocol'));
  const [amount0, amount1] = pair(before.terms, 'protocol');
  const index = before.meta.records;
  assert.equal(await as(trigger, wire)('collect_protocol'), true);
  const after = await snapshot(m, wire);
  assert.deepEqual(after, {...before,
    meta:{...before.meta, records:index+1n, inventory0:before.meta.inventory0-amount0,
      inventory1:before.meta.inventory1-amount1},
    terms:{...before.terms, protocol0:0n, protocol1:0n},
    receiver:{...before.receiver, available0:before.receiver.available0+amount0,
      available1:before.receiver.available1+amount1}});
  const tail = (await admin('debug_log', {some:1}, null, 1)).ok;
  const [{tag, index:actual, committed_at_ns, hash}] = tail.entries;
  assert.deepEqual([tag, actual, tail.revision, tail.tip.some], ['protocol_collection', index, index+1n, hash]);
  if (last) {
    assert.ok(committed_at_ns >= last.committed_at_ns);
    assert.equal(committed_at_ns-last.committed_at_ns < WEEK, retire);
  }
  const row = {index, committed_at_ns, hash, receiver:bytes(receiver), amount0, amount1, before, after};
  rounds.push(row);
  await observe('collected', m, after);
  await refused(m, wire, after);
  await observe('empty', m, after);
  return row;
}
