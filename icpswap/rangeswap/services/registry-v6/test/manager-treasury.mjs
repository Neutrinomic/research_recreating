// J15, J16 and J18 under a real registry V5 -> V6 KEEP. The old
// governance client can still resolve a missing transfer response.
import {Assert} from 'node:assert';
import {Principal} from '@icp-sdk/core/principal';
import {bytes,client} from '../../registry/test/wallet.mjs';
import {active} from '../../registry/test/rehearse.mjs';
import {scan} from './manager-pages.mjs';
export {args} from '../../registry/test/wallet.mjs';

const assert = new Assert({strict:true, skipPrototype:true});
const named = key=>Principal.selfAuthenticating(new TextEncoder().encode('log/'+key));
const admin = named('admin'), validator = named('validator'), recipient = named('treasury');
const some = value => ({some:value});
const prior = 'be4306c828c30fd7aeef59d6646357be0408ce09dd78074e139d04ffc4abe6bf';
const market = 'ab4d593bed33302774386b249e35f2175e1c48edf7acfa6cee01a4c9c1b81369';
const ledger = 'cfbd117cbf8df4f5df9920288ba699c1c5e4a548bb8318a3c59e03270f0eb49b';
const height = async bank => (await bank.admin.icrc3_get_blocks([])).log_length;

export async function seed(ctx) {
  const {baseline,pic,canisterId,sender} = ctx;
  assert.equal(baseline.wasmSha256,prior);
  assert.equal(baseline.wire.manager_log,undefined);
  const {govern,gov,found,bank,token} = await active(ctx);
  assert.deepEqual([bank.hash,token.hash,Buffer.from(found.hash).toString('hex')],[ledger,ledger,market]);
  assert.equal(await govern('set_admins',[bytes(admin)],[bytes(validator)]),0);
  const revenue = (await govern('revenue')).some;
  assert.deepEqual([revenue.free,revenue.earned,revenue.refundable,revenue.paid],[13n,3n,0n,0n]);
  const payout = [1n,bytes(recipient),3n,2n];
  assert.equal(await govern('transfer_validate',...payout),0);
  const block = await height(bank);
  await bank.admin.set_fault(2);
  assert.equal(await govern('transfer_surplus',...payout),10);
  assert.equal(await govern('transfer_surplus',...payout),9);
  assert.equal(await height(bank),block+1n);
  assert.equal(await bank.balance(recipient),1n);
  assert.equal(await bank.balance(canisterId),13n);
  const before = (await govern('revenue')).some;
  assert.deepEqual([before.paid,before.pending],[0n,true]);
  const records = (await govern('growth_capacity')).records;
  const paused = await client(pic,canisterId,baseline.wire,sender)('set_dispatch_paused',true);
  assert.deepEqual([paused.paused,paused.pending_call_callbacks,paused.pending_timer_callbacks],[true,0n,0]);
  return {gov,found,bank,records,before,payout,block};
}

export async function verify({state,pic,canisterId,sender,baseline,current}) {
  const {gov,found,bank,records,before,payout,block} = state;
  const as = who => client(pic,canisterId,current.wire,who);
  const govern = as(gov), old = client(pic,canisterId,baseline.wire,gov);
  assert.equal(current.wire.manager_log.mode,'query');
  const log = (...args) => govern('manager_log',...args);
  const denied = [Principal.anonymous(),recipient,sender,admin,validator,
    Principal.fromUint8Array(found.creator),Principal.fromUint8Array((await old('metadata')).operator)];
  const first = (await log(null,null,1)).ok;
  assert.ok(first.next);
  for (const who of denied) {
    for (const args of [[null,null,1],[null,first.next,8],[some(131073),null,0]]) {
      const r = await as(who)('manager_log',...args);
      assert.equal(r.err.tag,'Unauthorized');
      assert.equal(r.ok,undefined);
    }
  }
  for (const limit of [0,9,255]) assert.equal((await log(null,null,limit)).err.tag,'InvalidPage');
  assert.equal((await log(some(131073),null,1)).err.tag,'InvalidPage');
  const flip = words=>words.map((b,i)=>i===0?b^1:b);
  const c = first.next.some;
  for (const [k,v,error] of [
    ['registry',bytes(recipient),'Stale'],['tip',flip(c.tip),'Stale'],['revision',c.revision+1n,'Stale'],
    ['window',0,'InvalidPage'],['offset',0,'InvalidPage'],['offset',c.window,'InvalidPage'],
    ['previous',flip(c.previous),'Unavailable'],
  ]) assert.equal((await log(null,some({...c,[k]:v}),8)).err.tag,error,k);
  assert.equal((await log(some(1),first.next,1)).err.tag,'InvalidPage');
  const all = await scan(govern);
  assert.deepEqual([all.revision,all.entries.length,all.registry,all.ledger],
    [records,Number(records),bytes(canisterId),bytes(bank.id)]);
  assert.deepEqual(await scan(govern,131072,1),all);
  for (const n of [0,1,7,8,9,11]) {
    const suffix = await scan(govern,n,3);
    assert.deepEqual(suffix.entries,all.entries.slice(all.entries.length-n));
  }
  const created = all.entries.filter(e=>e.tag==='create');
  const activated = created.filter(e=>e.reply?.some);
  const exists = created.filter(e=>e.state_at_revision.some===8);
  assert.deepEqual([created.length,activated.length,exists.length],[3,1,1]);
  for (const e of created) {
    assert.equal(e.ledger_block,null);
    assert.deepEqual([e.creation.some,e.pool.some,e.amount.some,e.ledger0.some,e.ledger1.some,e.tier.some],
      [found.creation,found.id,3n,found.ledger0,found.ledger1,3000]);
    const issue=all.entries.find(r=>r.tag==='issue' && r.ticket.some===e.link.some);
    assert.deepEqual(issue.owner,e.owner);
    assert.equal(issue.state_at_revision.some,e.state_at_revision.some===8?7:6);
  }
  const [submitted] = all.entries.filter(e=>e.tag==='treasury');
  assert.deepEqual([submitted.owner.some,submitted.recipient.some,submitted.amount.some,submitted.fee.some,
    submitted.request.some,submitted.ticket,submitted.reply,submitted.ledger_block,submitted.state_at_revision.some],
    [bytes(gov),bytes(recipient),3n,2n,1n,null,null,null,1]);
  assert.deepEqual((await old('revenue')).some,before);
  assert.equal(await govern('reconcile_surplus',1n,some(0n)),false);
  assert.equal(await as(admin)('reconcile_surplus',1n,null),false);
  assert.equal(await old('transfer_surplus',...payout),9);
  assert.deepEqual(await scan(govern),all);
  assert.equal(await old('reconcile_surplus',1n,null),true);
  assert.equal(await govern('reconcile_surplus',1n,null),false);
  assert.equal((await log(null,first.next,1)).err.tag,'Stale');
  const final = await scan(govern);
  assert.equal(final.revision,records+1n);
  const [sent,paid] = final.entries.filter(e=>e.tag==='treasury');
  assert.deepEqual(sent,{...submitted,state_at_revision:some(2)});
  assert.deepEqual([paid.request,paid.reply,paid.ledger_block,paid.recipient,paid.state_at_revision],
    [some(1n),some(true),some(block),some(bytes(recipient)),some(2)]);
  assert.deepEqual(final.entries.slice(0,-1).map(r=>r.hash),all.entries.map(r=>r.hash));
  assert.deepEqual(await old('revenue'),await govern('revenue'));
  const revenue = (await govern('revenue')).some;
  assert.deepEqual([revenue.free,revenue.paid,revenue.pending],[13n,3n,false]);
  assert.equal(await height(bank),block+1n);
  assert.equal(await bank.balance(recipient),1n);
  assert.equal(await bank.balance(canisterId),13n);
  console.log('MANAGER_TREASURY '+JSON.stringify({
    prior,current:current.wasmSha256,market,ledger,denied:denied.length,
    before:records,after:final.revision,created:created.length,existing:exists.length,
    gross:paid.amount.some,block:paid.ledger_block.some,credit:revenue.free,net:await bank.balance(recipient),
  },(_,v)=>typeof v==='bigint'?String(v):v));
  return 'Governance alone read the journal. Both clients observed the original paid transfer without a second debit.';
}
