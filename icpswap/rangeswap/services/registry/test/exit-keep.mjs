// Two upgrade paths. A V2 owner starts recovery after KEEP. A V3 owner
// retains a terminal reservation even if the transfer has already settled
// on the ledger. The original client can still settle an ordinary request.
import assert from 'node:assert/strict';
import {adapter} from './consent.mjs';
import {as, advance, checkBlock, checkReceipt, exhaust, height, MAX, ordinary,
  pair, records, refused, status, withdrawal} from './exit.mjs';
export {args} from './wallet.mjs';

async function snapshot(ctx,image,{alice,bob,gov,bank}) {
  const govern = as(ctx,image,gov), a = as(ctx,image,alice), b = as(ctx,image,bob);
  return {
    active:await govern('metadata'), revenue:await govern('revenue'),
    balances:await govern('balances'), cap:await b('growth_capacity'),
    a:await ordinary(a), b:await ordinary(b),
    owner:await b('wallet'), peer:await a('wallet'),
    ledger:await height(bank), vault:await bank.balance(ctx.canisterId),
    alice:await bank.balance(alice), bob:await bank.balance(bob),
  };
}

async function startRecovery(ctx,image,s) {
  const {bob,bank} = s;
  const b = as(ctx,image,bob);
  const old = await status(b);
  assert.deepEqual([old.code,old.anchor,old.high,old.remaining,old.allowance,old.next_sequence],
    [0,s.terminal.row.created,MAX,0,5616,1]);
  const first = await refused(ctx,{bank,b},1);
  const tx = withdrawal(await status(b));
  const consent = adapter({...ctx,baseline:image});
  assert.equal((await consent.fields(bob,tx))['Recovery sequence'],'2');
  const index = await height(bank), history = await records(b);
  await bank.admin.set_fault(2);
  const pending = await b(...tx);
  checkReceipt(pending,tx,1);
  assert.equal(await records(b),history+1n);
  assert.equal(await height(bank),index+1n);
  assert.equal(await bank.balance(ctx.canisterId),0n);
  assert.equal(await bank.balance(bob),6n);
  assert.equal((await b('wallet')).available,0n);
  await checkBlock(ctx,bank,bob,pending,index,2n);
  return {first,tx,pending,index};
}

export async function seed(ctx) {
  const team = await pair(ctx);
  const {a,b,alice,bob,gov,bank,controller} = team;
  const terminal = await exhaust(team,b);
  const uncertain = await exhaust(team,a,{lost:true});
  assert.equal(await bank.balance(alice),12n);
  assert.equal(await bank.balance(ctx.canisterId),8n);
  assert.equal(await bank.balance(bob),0n);
  await advance(ctx.pic,61);
  const state = {alice,bob,gov,bank,terminal,uncertain};
  if (ctx.baseline.wire.withdraw_exit) {
    state.recovery = await startRecovery(ctx,ctx.baseline,state);
  }
  const paused = await controller('set_dispatch_paused',true);
  assert.deepEqual([paused.paused,paused.pending_call_callbacks,paused.pending_timer_callbacks],[true,0n,0]);
  const before = await snapshot(ctx,ctx.baseline,state);
  assert.equal(before.active.admissions,19);
  assert.equal(before.revenue.some.revision,19+(state.recovery ? 2 : 0));
  assert.equal(before.revenue.some.pending,true);
  assert.equal(before.owner.high,MAX);
  assert.equal(before.peer.high,MAX);
  return {...state,before};
}

async function ordinaryPayment(ctx,image) {
  const {state:{alice,bob,bank,uncertain,terminal}} = ctx;
  const a = as(ctx,image,alice), b = as(ctx,image,bob);
  const start = await height(bank), history = await records(a);
  assert.deepEqual(await a(...uncertain.draw),uncertain.row);
  assert.deepEqual(await b(...terminal.draw),terminal.row);
  assert.equal(await b('reconcile_at',MAX,uncertain.initial),false);
  assert.equal(await a('reconcile_at',MAX,uncertain.initial),true);
  assert.equal(await a('reconcile_at',MAX,uncertain.initial),false);
  const paid = await a(...uncertain.draw);
  assert.deepEqual([paid.state,paid.block],[2,{some:uncertain.initial}]);
  assert.deepEqual(await ordinary(a),uncertain.history.with(-1,paid));
  assert.deepEqual(await ordinary(b),terminal.history);
  assert.equal(await records(a),history+1n);
  assert.equal(await height(bank),start);
  assert.equal(await bank.balance(alice),12n);
}

async function finishRecovery(ctx,image,{first,tx,pending,index}) {
  const {state:{bank,bob,alice,terminal,gov}} = ctx;
  const a = as(ctx,image,alice), b = as(ctx,image,bob), govern = as(ctx,image,gov);
  const before = await height(bank), history = await records(b);
  assert.equal((await govern('revenue')).some.pending,true);
  assert.deepEqual(await b('exit_receipt',1),first.row);
  assert.deepEqual(await b('exit_receipt',2),pending);
  assert.deepEqual(await b(...first.tx),first.row);
  assert.deepEqual(await b(...tx),pending);
  const uncertain = await status(b);
  assert.deepEqual([uncertain.pending,uncertain.high,uncertain.available,uncertain.protected],
    [1,MAX,0n,14]);
  assert.notEqual((await b(...withdrawal(uncertain).with(4,8n))).code,0);
  assert.equal(await a('reconcile_exit',2,{some:index}),false);
  assert.equal(await b('reconcile_exit',2,{some:index-1n}),false);
  const peer = adapter({...ctx,baseline:image});
  const lookup = ['reconcile_exit',2,null];
  assert.equal((await peer.fields(bob,lookup))['Recovery sequence'],'2');
  assert.equal(await b(...lookup),true);
  assert.equal(await b(...lookup),false);
  const paid = await b(...tx);
  checkReceipt(paid,tx,2);
  assert.equal(paid.block.some,index);
  assert.equal(paid.created,pending.created);
  assert.deepEqual(await ordinary(b),terminal.history);
  assert.equal(await records(b),history+1n);
  assert.equal(await height(bank),before);
  assert.equal(await bank.balance(bob),6n);
  assert.equal(await bank.balance(ctx.canisterId),0n);
  assert.equal((await govern('metadata')).admissions,19);
  const final = (await govern('revenue')).some;
  assert.deepEqual([final.free,final.pending,final.revision],[0n,false,21]);
}

export async function verify(ctx) {
  const {state,baseline,current} = ctx;
  for (const image of [baseline,current]) {
    assert.deepEqual(await snapshot(ctx,image,state),state.before);
  }
  // Old method and old client remain usable, including after deadline.
  await ordinaryPayment(ctx,baseline);
  const recovery = state.recovery ?? await startRecovery(ctx,current,state);
  await advance(ctx.pic,901);
  await finishRecovery(ctx,current,recovery);
  assert.deepEqual(await snapshot(ctx,current,state),await snapshot(ctx,baseline,state));
  return state.recovery
    ? 'KEEP retained both pending transfers and a refused recovery. Both original ledger payments resolved once without another send.'
    : 'KEEP restored withdrawal after four refusals at the final ordinary request. The old client still resolved its own prior payment.';
}

export async function rollback(ctx) {
  const {state,baseline,sender} = ctx;
  assert.ok(ctx.expectedRejection);
  assert.deepEqual(await snapshot(ctx,baseline,state),state.before);
  const gov = as(ctx,baseline,state.gov);
  const policy = ['set_policy',3n,false,false,state.before.active.operator];
  assert.equal(await gov(...policy),6);
  assert.deepEqual(await snapshot(ctx,baseline,state),state.before);
  const control = as(ctx,baseline,sender);
  assert.equal((await control('set_dispatch_paused',false)).paused,false);
  await ordinaryPayment(ctx,baseline);
  if (state.recovery) await finishRecovery(ctx,baseline,state.recovery);
  assert.equal(await gov(...policy),0);
  assert.equal((await gov('metadata')).enabled,false);
  return 'Rejected KEEP left the original registry paused and preserved all receipts. The controller resumed and the owner reconciled without a duplicate transfer.';
}
