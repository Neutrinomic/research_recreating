// run.mjs stages this beside the isolated creator/candidate9/entry13.mjs.
// The same caller wins activation and seeds the first range in restricted mode.
import assert from 'node:assert/strict';
import {mkdir} from 'node:fs/promises';
import {fileURLToPath} from 'node:url';
import {Principal} from '@icp-sdk/core/principal';
import {idlFactory} from '../../../peers/ledger/idl.mjs';
import {deadline, waitFor} from '../../../test/rehearse.mjs';
import {bytes, client} from '../../registry/test/wallet.mjs';
import {loadPool} from '../../registry/test/rehearse.mjs';
import {liquidityClient} from '../../liquidity-client/client.mjs';
import {fileStore} from '../../liquidity-client/scenario.mjs';
import {seed as authorize} from './entry13.mjs';
export {args} from './entry13.mjs';

const named = name => Principal.selfAuthenticating(new TextEncoder().encode('creator-9/' + name));
const account = owner => ({owner, subaccount: []});

export async function seed(ctx) {
  await authorize(ctx);
  const {pic, canisterId: registry, sender, baseline} = ctx;
  const owner = named('pull'), other = named('observer');
  const rows = await client(pic, registry, baseline.wire, owner)('pools', 3, 0n, 32);
  assert.equal(rows.length, 1);
  const [found] = rows, pool = Principal.fromUint8Array(found.id);
  const {wire, hash} = await loadPool();
  assert.deepEqual([...found.hash], hash);
  assert.deepEqual([...found.creator], [...bytes(owner)]);
  const desk = client(pic, pool, wire, owner), guest = client(pic, pool, wire, other);
  const meta = await desk('metadata');
  assert.deepEqual([meta.mode, meta.inventory0, meta.inventory1], [1, 0n, 0n]);
  assert.equal((await guest('pool_terms')).can_deposit, false);
  const tokens = [meta.ledger0, meta.ledger1].map(id => Principal.fromUint8Array(id));
  const as = (id, caller) => {
    const actor = pic.createActor(idlFactory, id);
    actor.setPrincipal(caller);
    return actor;
  };
  const banks = tokens.map(id => as(id, sender));
  for (const bank of banks) {
    assert.equal(await bank.icrc1_balance_of(account(owner)), 0n);
    for (const who of [owner, other]) await bank.mint(account(who), 20000n);
  }
  const path = fileURLToPath(new URL('./handoff-journal/', import.meta.url));
  await mkdir(path);
  const wallet = who => liquidityClient({
    owner: who, registry, registryWire: baseline.wire, poolWire: wire,
    registryCall: client(pic, registry, baseline.wire, who),
    poolCall(id) {
      assert.equal(id.toText(), pool.toText());
      return client(pic, id, wire, who);
    },
    ledger: id => as(id, who), connected: () => who, journal: fileStore(path),
    now: async () => BigInt(Math.floor(await pic.getTime())) * 1000000n,
  });
  // The consent test uses an illustrative 8/6 display. These fixture ledgers
  // both report 8 decimals. Show the mismatch blocking entry before any debit.
  const illustrative = {
    base: {ledger: tokens[1], decimals: 8, desired: 12000n, via: 'pull'},
    quote: {ledger: tokens[0], decimals: 6, desired: 3000n, via: 'stage'},
    low: '24.8', high: '25.2', feePpm: 3000, expires: await deadline(pic),
  };
  await assert.rejects(wallet(owner).start('wrong-scale', illustrative), /Token decimals changed/);
  assert.deepEqual(await Promise.all(banks.map(t => t.icrc1_decimals())), [8, 8]);
  // The same reviewed Q96 price is 0.25 in the reversed 8/8 display.
  const options = {...illustrative, quote: {...illustrative.quote, decimals: 8}, low: '0.248', high: '0.252'};
  await assert.rejects(wallet(other).start('first', options), /Deposits disabled/);
  assert.equal((await guest('balances')).high, 0n);
  const lp = wallet(owner);
  const plan = await lp.start('first', options);
  assert.deepEqual([plan.pool, plan.creation, plan.operator, plan.beneficiary],
    [pool.toText(), found.creation, owner.toText(), owner.toText()]);
  assert.deepEqual(plan.sqrt, [0n, 2n << 32n, 0n]);
  assert.deepEqual(plan.active, [0n, 0n]);
  const sign = async action => {
    const review = await lp.review('first');
    assert.equal(review.action, action, review.reason);
    return lp.confirm(review);
  };
  for (const i of [0, 1]) {
    assert.ok('Ok' in await sign(i ? 'approve' : 'stage'));
    assert.equal(await sign('deposit'), 0);
    const op = await waitFor(pic, desk, plan.legs[i].id);
    assert.equal(op.decision, 5);
  }
  assert.equal(await sign('mint'), 0);
  await waitFor(pic, desk, plan.mint);
  const receipt = await wallet(owner).review('first');
  assert.deepEqual([receipt.action, receipt.position], ['complete', 1n]);
  const p = await desk('position', receipt.position);
  assert.deepEqual([...p.owner], [...bytes(owner)]);
  assert.deepEqual(p.liquidity, [plan.minimum, 0n]);
  assert.ok(plan.minimum > 0n);
  assert.deepEqual((await desk('pool_terms')).active, p.liquidity);
  const after = await desk('metadata'), funds = await desk('balances');
  assert.equal(after.mode, 1);
  assert.deepEqual([after.inventory0, after.inventory1], plan.debit);
  assert.deepEqual([funds.high, funds.reserved0, funds.reserved1], [3n, 0n, 0n]);
  assert.deepEqual([funds.available0, funds.available1], plan.legs.map(t => t.excess.available));
  for (const i of [0, 1]) {
    const t = plan.legs[i], bank = banks[i];
    assert.equal(await bank.icrc1_balance_of(account(pool)), plan.debit[i] + t.excess.available);
    assert.equal(await bank.icrc1_balance_of(account(owner)), 20000n - t.desired - 2n*t.fee + t.excess.wallet);
    assert.equal(await bank.icrc1_balance_of(account(other)), 20000n);
  }
  console.log('Wallet handoff verified', JSON.stringify({
    poolWasm: Buffer.from(hash).toString('hex'), pool: plan.pool, creator: owner.toText(),
    creation: String(plan.creation), mode: after.mode, position: String(receipt.position),
    liquidity: String(p.liquidity[0]), debit: plan.debit.map(String),
  }));
}
