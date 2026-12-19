// Competing fresh consent for one sequence, with the original reply held
// after the fixture's real ledger debit. Drive all rounds from this script.
import assert from 'node:assert/strict';
import {bytes} from './wallet.mjs';
import {advance, checkBlock, checkReceipt, exhaust, height, ordinary, pair,
  records, status, withdrawal} from './exit.mjs';
export {args} from './wallet.mjs';

export async function seed(ctx) {
  const {pic,canisterId,baseline} = ctx;
  const team = await pair(ctx);
  const {b,bob,a,alice,bank,govern,controller} = team;
  const prior = await exhaust(team,b);
  const peer = await exhaust(team,a);
  await advance(pic,61);
  const tx = withdrawal(await status(b));
  const terms = [tx,tx.with(8,tx[8]-1n)];
  const method = baseline.wire.withdraw_exit;
  const effective = {CanisterId:Buffer.from(bytes(canisterId)).toString('base64')};
  const poll = ticket => pic.client.ingressStatus({
    messageId:{effective_principal:effective,message_id:ticket.messageId},
  });
  const result = async ticket => {
    for (let round=0; round<180; round++) {
      const reply = await poll(ticket);
      if (reply) return method.decodeResponse(new Uint8Array(reply.body));
      await pic.tick(1);
    }
    assert.fail('Timed out waiting for the delayed recovery callback');
  };
  const submit = (request,sender) => pic.client.submitCall({
    canisterId,sender,method:method.methodName,payload:method.encodeRequest(request.slice(1)),
  });

  const base = await height(bank), start = await records(b);
  await bank.admin.set_delay(255);
  const ingress = [await submit(terms[0],bob),await submit(terms[1],bob)];
  for (let i=0; i<10 && await height(bank)===base; i++) await pic.tick(1);
  assert.equal(await height(bank),base+1n);
  const pending = await b('exit_receipt',1);
  const admitted = terms.findIndex(t=>t[8]===pending.expires);
  assert.notEqual(admitted,-1);
  checkReceipt(pending,terms[admitted],1);
  const winner = ingress[admitted], loser = ingress[1-admitted];
  assert.equal((await result(loser)).code,2);
  assert.equal(await poll(winner),null);
  assert.equal(await records(b),start+1n);
  assert.equal((await b('wallet')).available,0n);
  assert.equal((await govern('revenue')).some.pending,true);
  await checkBlock(ctx,bank,bob,pending,base,1n);

  // Verify original evidence while the reply is still outstanding.
  assert.equal(await b('reconcile_exit',1,{some:base}),true);
  assert.equal(await poll(winner),null,'ledger callback must still be outstanding');
  const settled = await b('exit_receipt',1);
  checkReceipt(settled,terms[admitted],2);
  assert.equal(settled.block.some,base);
  assert.equal(await records(b),start+2n);

  // The original success arrives last. It cannot append a third action.
  assert.deepEqual(await result(winner),settled);
  assert.deepEqual(await b(...terms[admitted]),settled);
  assert.equal((await b(...terms[1-admitted])).code,2);
  assert.equal(await b('reconcile_exit',1,{some:base}),false);
  assert.equal(await records(b),start+2n);
  assert.equal(await height(bank),base+1n);
  assert.deepEqual([await bank.balance(bob),await bank.balance(canisterId)],[6n,8n]);
  assert.deepEqual(await ordinary(b),prior.history);
  const revenue = (await govern('revenue')).some;
  assert.deepEqual([revenue.free,revenue.pending],[8n,false]);
  // Pause a different payment after the ledger has accepted it. The
  // controller sees the outstanding callback. New evidence cannot start,
  // but the original reply must drain while dispatch remains paused.
  const second = withdrawal(await status(a));
  await bank.admin.set_delay(255);
  const late = await submit(second,alice);
  for (let i=0; i<10 && await height(bank)===base+1n; i++) await pic.tick(1);
  assert.equal(await height(bank),base+2n);
  const waiting = await a('exit_receipt',1);
  checkReceipt(waiting,second,1);
  await checkBlock(ctx,bank,alice,waiting,base+1n,2n);
  assert.equal(await records(a),start+3n);
  const paused = await controller('set_dispatch_paused',true);
  assert.ok(paused.paused && paused.pending_call_callbacks>0n);
  assert.deepEqual(await a(...second),waiting);
  assert.equal(await a('reconcile_exit',1,{some:base+1n}),false);
  const paid = await result(late);
  checkReceipt(paid,second,2);
  assert.equal(paid.block.some,base+1n);
  assert.deepEqual(await a('exit_receipt',1),paid);
  assert.equal((await status(a)).code,6);
  assert.equal(await govern('set_policy',3n,false,false,(await govern('metadata')).operator),6);
  const resumed = await controller('set_dispatch_paused',false);
  assert.equal(resumed.paused,false);
  assert.equal(resumed.pending_call_callbacks,0n);
  assert.equal(await records(a),start+4n);
  assert.equal(await height(bank),base+2n);
  assert.deepEqual([await bank.balance(alice),await bank.balance(canisterId)],[12n,0n]);
  assert.deepEqual(await ordinary(a),peer.history);
  const final = (await govern('revenue')).some;
  assert.deepEqual([final.free,final.pending],[0n,false]);
  console.log('Two owners paid once each. Early evidence beat a delayed callback. A separate payment drained during pause. Both retained two journal entries.');
}
