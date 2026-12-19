// C-05. The two "ICP" peers are independent local ICRC fixtures. The
// operator, mock top-up recipient and exchange are three different accounts.
// This test makes real local transfers. Notifications are simulated.
import assert from 'node:assert/strict';
import {account, alice, bo, identity, installLedgers, nowNs} from '../exchange/test/ledgers.mjs';
import {ICP, FEE, WINDOW, start, plan, transfer, prove, notified} from '../operations/fuel.mjs';

export const args = () => [null];
const operator = identity(88), sink = identity(89);
const text = p => p.toText();
const hex = data => Buffer.from(data).toString('hex');
const owner = principal => hex(principal.toUint8Array());

function destination(canister) {
  const sub = Buffer.alloc(32), id = canister.toUint8Array();
  sub[0] = id.length;
  sub.set(id,1);
  return {owner:sink, subaccount:[new Uint8Array(sub)]};
}

async function evidence(peer, block, expected) {
  // Read the originally selected ledger. Check every account component,
  // including the absence of a spender and non-default source subaccount.
  const row = (await peer.blocks()).find(b => b.id === block);
  assert.ok(row);
  const tx = new Map(new Map(row.block.Map).get('tx').Map);
  const blobs = key => tx.get(key).Array.map(a => hex(a.Blob));
  assert.equal(tx.get('op').Text,'xfer');
  assert.equal(tx.has('spender'),false);
  assert.deepEqual(blobs('from'),[owner(operator)]);
  assert.deepEqual(blobs('to'),[owner(sink), expected.subaccount]);
  assert.equal(hex(tx.get('memo').Blob),'54505550');
  const proof = {ledger:text(peer.canisterId), from:text(operator), to:text(sink),
    subaccount:blobs('to')[1], amount:tx.get('amt').Nat, fee:tx.get('fee').Nat,
    memo:'TPUP', created:tx.get('ts').Nat, block:row.id};
  assert.deepEqual({kind:'transfer',...proof},{...expected,block});
  return proof;
}

export async function seed(ctx) {
  const {pic, canisterId, baseline} = ctx;
  const peers = [(await installLedgers(ctx))[3], (await installLedgers(ctx))[3]];
  const first = peers[0], target = destination(canisterId);
  const admin = (...args) => ctx.call(baseline, ...args);
  const customer = (...args) => ctx.callAs(alice, baseline, ...args);
  assert.equal(new Set([canisterId,operator,sink,alice,bo,...peers.map(p => p.canisterId)].map(text)).size,7);
  assert.equal(await admin('configure', first.asset, first.canisterId.toUint8Array()),0);
  const deposit = await first.push(alice,ICP,1n);
  assert.equal(await customer('claim_push',first.asset,ICP,1n,deposit),0);
  // Align the second ledger's next index without funding the exchange there.
  const align = await peers[1].as(alice).icrc1_transfer({
    from_subaccount:[], to:account(bo), amount:ICP, fee:[FEE], memo:[], created_at_time:[]});
  assert.equal(align.Ok,deposit);
  const routes = [];
  for (const p of peers) {
    assert.equal(p.fee,FEE);
    const setup = await p.as(bo).icrc1_transfer({from_subaccount:[], to:account(operator),
      amount:2n*ICP, fee:[FEE], memo:[], created_at_time:[]});
    assert.equal(setup.Ok,deposit+1n);
    assert.equal(await p.balance(operator),2n*ICP);
    routes.push({ledger:text(p.canisterId), from:text(operator), to:text(sink),
      subaccount:hex(target.subaccount[0]), balance:await p.balance(operator)});
  }
  async function isolation() {
    const audit = await admin('reserve_status',first.asset);
    const wallet = (await customer('wallet')).assets[first.asset];
    assert.deepEqual([audit.valid,audit.exact,audit.actual,audit.liabilities,audit.fees],
      [true,true,ICP,ICP,0n]);
    assert.deepEqual([wallet.free,wallet.held,wallet.locked],[ICP,0n,0n]);
    assert.equal(await first.reserve(),ICP);
    assert.equal(await peers[1].reserve(),0n);
  }
  await isolation();
  const controller = text(operator);
  let s = start(routes,controller,await nowNs(pic));
  let oldSuccess, previous;
  let sends = 0, notices = 0;
  for (const [i,p] of peers.entries()) {
    await pic.advanceTime(1000);
    await pic.tick();
    const ledger = text(p.canisterId), created = await nowNs(pic);
    const manual = {kind:'manual', amount:ICP, caller:controller, ledger, now:created};
    const dispatch = plan(s,manual);
    s = dispatch.state;
    const intent = dispatch.action;
    assert.equal(intent.kind,'transfer');
    assert.equal(intent.amount,ICP-FEE);
    assert.equal(s.routes[i].balance,ICP);
    assert.equal(plan(s,manual).state,s);
    const result = await p.as(operator).icrc1_transfer({from_subaccount:[], to:target,
      amount:intent.amount, fee:[intent.fee], memo:[Buffer.from(intent.memo)], created_at_time:[created]});
    ++sends;
    assert.equal(result.Ok,deposit+2n);
    const now = await nowNs(pic);
    const outcome = i === 0 ? {kind:'accepted',block:result.Ok} : {kind:'unknown'};
    s = transfer(s,{...outcome,ledger,created,now});
    const receipt = await evidence(p,result.Ok,intent);
    if (i === 1) {
      assert.equal(s.active.phase,'ambiguous');
      assert.equal(plan(s,{...manual,now:now+1n}).state,s);
      assert.equal(plan(s,{kind:'tick',ledger,enabled:true,now:now+WINDOW,
        cycles:1n, freezing:10n, dailyBurn:0n}).state,s);
      assert.equal(transfer(s,{kind:'refused',ledger,created,now}),s);
      assert.equal(prove(s,previous,now),s);
      assert.equal(prove(s,{...receipt,ledger:previous.ledger},now),s);
      s = prove(s,receipt,now);
      assert.equal(notified(s,oldSuccess),s);
    }
    assert.equal(s.active.phase,'pending');
    assert.equal(s.spent,BigInt(i+1)*ICP);
    assert.equal(plan(s,manual).state,s);
    const notify = () => {
      const n = plan(s,{...manual,kind:'retry',now});
      assert.deepEqual(n.action,{kind:'notify',ledger,block:result.Ok,alert:false});
      ++notices;
      return n.action;
    };
    const seen = await p.blocks();
    assert.equal(notified(s,{...notify(),kind:'lost'}),s);
    const cycles = i === 0 ? 11n : 17n;
    const a = {...notify(),kind:'minted',cycles}, b = {...notify(),kind:'minted',cycles};
    s = notified(s,b);
    assert.equal(notified(s,a),s);
    previous = receipt;
    oldSuccess = a;
    assert.equal(s.active,null);
    assert.equal(s.gross,s.spent);
    assert.equal(s.cycles,i === 0 ? 11n : 28n);
    assert.equal(await p.balance(operator),ICP);
    assert.equal(await p.actor.icrc1_balance_of(target),ICP-FEE);
    assert.equal(await p.balance(sink),0n);
    assert.deepEqual(await p.blocks(),seen);
    assert.equal(await p.actor.icrc1_total_supply(),2n*p.initial-3n*FEE);
    await isolation();
  }
  assert.equal(s.counted.length,2);
  assert.equal(s.counted[0].block,s.counted[1].block);
  assert.notEqual(s.counted[0].ledger,s.counted[1].ledger);
  console.log(JSON.stringify({sends,notices,ledgerIds:routes.map(r=>r.ledger),
    matchingBlock:String(s.counted[0].block), confirmed:s.counted.length, gross:String(s.gross),
    simulatedCycles:String(s.cycles), customerReserve:String(await first.reserve())}));
}
