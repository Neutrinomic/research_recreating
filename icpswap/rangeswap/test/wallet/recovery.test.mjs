import test from 'node:test';
import assert from 'node:assert/strict';
import {Principal} from '@icp-sdk/core/principal';
import {recoveryWallet} from './recovery.mjs';

const [owner,pool,a,b,foreign,other] = [1,2,3,4,5,6].map(i => Principal.fromUint8Array(Uint8Array.of(i,1)));
const bytes = p => p.toUint8Array();
const none = {state:0,gross:0n,fee:0n,block:null,execution:null};
const pending = {code:0,state:2,id:4n,gross:100n,fee:2n,expires:1000n,block:null};
const paid = {...pending, state:3, block:{some:0n}};

function fixture() {
  const x = {
    updates:[], reads:[], now:10n,
    parties:{owner:bytes(owner), pool:bytes(pool), ledger0:bytes(a), ledger1:bytes(b)},
    sub:[2,1,1,...Array(29).fill(0)],
    terms:{creation:1n,epoch:1n,retired:true,can_exit:true},
    previous:{code:0,id:0n,state:0,gross:0n,fee:0n,expires:0n,block:null},
    funds:{code:0,balance:100n,fee:2n},
    leg:{state:3,gross:90n,fee:2n,block:null,execution:{some:0n}},
    agreed:false,
  };
  const call = async (method, ...args) => {
    switch (method) {
      case 'operation_page': {
        if (x.wait) await x.wait;
        const row = {op:0, position:0n, order:0n, automatic:false, other:null, limit:null, created:1n,
          status:{id:7n, route:5, decision:6, funding:none, output:x.leg, refund:none, settled:false,
            zero_for_one:false, requested:90n, subaccount:Array(32).fill(7)}};
        return {...x.parties, high:7n, next:null, rows:args[0] < 7n ? [row] : []};
      }
      case 'staging_subaccount': return x.sub;
      case 'pool_terms': return x.terms;
      case 'mistransfer_status': case 'staged_return_status': return x.previous;
      case 'mistransfer_balance': case 'staged_return_balance':
        x.reads.push([method,...args]);
        if (x.switchDuringRead) x.parties.pool = bytes(other);
        return x.funds;
      case 'withdraw_mistransfer': case 'return_staged':
        x.updates.push([method,...args]);
        x.previous = pending;
        if (x.loseReply) throw new Error('Lost wallet response');
        return pending;
      case 'reconcile_at': case 'reconcile': case 'verify_receipt':
      case 'reconcile_staged_return_at': case 'reconcile_mistransfer_at':
      case 'reconcile_mistransfer': case 'verify_mistransfer_receipt':
        x.updates.push([method,...args]);
        return x.agreed;
      default: throw new Error(method);
    }
  };
  x.w = recoveryWallet({owner, pool, call, now:() => x.now});
  return x;
}

test('return plans pin both token choices, caller, original pool, gross, fee and net', async () => {
  for (const token of [a,b,foreign]) {
    const {w,updates} = fixture();
    const p = await w.reviewReturn(token, 4n, 1000n);
    assert.deepEqual([p.retired, p.destination, p.pool, p.gross, p.fee, p.net],
      [true,owner.toText(),pool.toText(),100n,2n,98n]);
    assert.throws(() => { p.staging[0] = 0; }, TypeError);
    await assert.rejects(w.confirmReturn({...p}), /Stale/);
    await assert.rejects(w.confirmEvidence(p), /Stale/);
    const first = w.confirmReturn(p);
    await assert.rejects(w.confirmReturn(p), /Stale/);
    assert.equal((await first).status.state, 'unknown');
    assert.deepEqual(updates, [[token === foreign ? 'withdraw_mistransfer' : 'return_staged',
      bytes(token), 4n, 100n, 2n, 1000n]]);
  }
});

test('reject wallet, pool, policy, balance, fee, deadline and history changes before sending', async () => {
  for (const change of [
    x => { x.parties.owner = bytes(other); }, x => { x.parties.pool = bytes(other); },
    x => { x.parties.ledger0 = bytes(other); }, x => { x.sub[0] = 0; },
    x => { x.terms.epoch++; }, x => { x.terms.creation++; }, x => { x.terms.can_exit = false; },
    x => { x.funds.balance++; }, x => { x.funds.fee++; }, x => { x.funds.code = 3; },
    x => { x.previous = pending; }, x => { x.now = 1000n; }, x => { x.switchDuringRead = true; },
  ]) {
    const x = fixture();
    const plan = await x.w.reviewReturn(a, 4n, 1000n);
    change(x);
    await assert.rejects(x.w.confirmReturn(plan));
    assert.deepEqual(x.updates, []);
  }
});

test('invalidation during recheck and an older late review cannot restore consent', async () => {
  const x = fixture(), {w} = x;
  const gate = Promise.withResolvers();
  const plan = await w.reviewReturn(a, 4n, 1000n);
  x.wait = gate.promise;
  const pendingAction = w.confirmReturn(plan);
  await new Promise(resolve => setImmediate(resolve));
  w.invalidate();
  gate.resolve();
  await assert.rejects(pendingAction, /Stale/);
  const old = w.reviewReturn(a, 4n, 1000n);
  const fresh = w.reviewReturn(b, 4n, 1000n);
  await assert.rejects(old, /Stale/);
  assert.equal((await fresh).ledger, b.toText());
  assert.deepEqual(x.updates, []);
});

test('a lost wallet response consumes consent and leaves status available without a second send', async () => {
  const x = fixture(), {w} = x;
  x.loseReply = true;
  const p = await w.reviewReturn(foreign, 4n, 1000n);
  await assert.rejects(w.confirmReturn(p), /Lost wallet/);
  await assert.rejects(w.confirmReturn(p), /Stale/);
  await assert.rejects(w.reviewReturn(foreign, 5n, 1000n), /previous/);
  assert.equal((await w.returnStatus(foreign)).state, 'unknown');
  assert.equal(x.updates.length, 1);
});

test('zero is an index, a missing hint uses only supported lookups, paid receipts only verify', async () => {
  const x = fixture(), {w} = x;
  x.previous = pending;
  await assert.rejects(w.reviewReturnEvidence(a, 4n), /index/);
  await assert.rejects(w.reviewReturnEvidence(a, 5n, 0n), /matching/);
  await assert.rejects(w.reviewReturnEvidence(a, 4n, -1n), RangeError);
  await assert.rejects(w.reviewReturnEvidence(a, 4n, 1n << 64n), RangeError);
  for (const [token,hint] of [[a,0n],[foreign,0n],[foreign,undefined]]) {
    const p = await w.reviewReturnEvidence(token, 4n, hint);
    const result = await w.confirmEvidence(p);
    assert.equal(result.accepted, false);
    assert.equal(result.status.confirmedNet, 0n);
    await assert.rejects(w.confirmEvidence(p), /Stale/);
  }
  x.previous = paid;
  await assert.rejects(w.reviewReturnEvidence(a, 4n, 0n), /already paid/);
  await assert.rejects(w.reviewReturnEvidence(foreign, 4n, 1n), /Wrong paid/);
  await w.confirmEvidence(await w.reviewReturnEvidence(foreign, 4n));
  assert.deepEqual(x.updates, [
    ['reconcile_staged_return_at',bytes(a),4n,0n],
    ['reconcile_mistransfer_at',bytes(foreign),4n,0n],
    ['reconcile_mistransfer',bytes(foreign),4n],
    ['verify_mistransfer_receipt',bytes(foreign),4n,0n],
  ]);
});

test('an accepted ordinary hint stays pending until the queried leg reports a paid block', async () => {
  const x = fixture(), {w} = x;
  x.agreed = true;
  assert.equal(await w.legStatus(6n, 1), null);
  await assert.rejects(w.reviewLegEvidence(7n, 0), /matching/);
  await assert.rejects(w.reviewLegEvidence(7n, 3), RangeError);
  const p = await w.reviewLegEvidence(7n, 1, 0n);
  assert.equal(p.ledger, b.toText());
  assert.deepEqual(p.subaccount, Array(32).fill(7));
  const result = await w.confirmEvidence(p);
  assert.equal(result.accepted, true);
  assert.equal(result.status.confirmedNet, 0n);
  const stale = await w.reviewLegEvidence(7n, 1, 0n);
  x.leg = {...x.leg,state:4,block:{some:0n}};
  await assert.rejects(w.confirmEvidence(stale), /changed/);
  assert.equal((await w.legStatus(7n, 1)).confirmedNet, 88n);
  await w.confirmEvidence(await w.reviewLegEvidence(7n, 1, 0n));
  assert.deepEqual(x.updates, [['reconcile_at',7n,1,0n], ['verify_receipt',7n,1,0n]]);
});

test('dust, unsupported ledgers and absent or invalid consent fail without a send', async () => {
  const x = fixture(), {w} = x;
  await assert.rejects(w.reviewReturn(pool, 4n, 1000n), /Invalid ledger/);
  await assert.rejects(w.reviewReturn(Principal.anonymous(), 4n, 1000n), /principal/);
  await assert.rejects(w.reviewReturn(foreign, 4n, 3_600_000_000_011n), /hour/);
  x.funds.balance = 2n;
  await assert.rejects(w.reviewReturn(foreign, 4n, 1000n), /fee/);
  x.funds.code = 4;
  await assert.rejects(w.reviewReturn(foreign, 4n, 1000n), e => e.code === 4);
  assert.deepEqual(x.updates, []);
});
