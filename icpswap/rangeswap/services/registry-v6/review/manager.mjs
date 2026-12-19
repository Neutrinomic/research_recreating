// Compare the 13 PasscodeManager paths on one disposable C14 market.
// Reconstruct this complete, settled history independently from the wallet.
import {Assert} from 'node:assert';
import {Principal} from '@icp-sdk/core/principal';
import {bytes,client} from '../../registry/test/wallet.mjs';
import {active} from '../../registry/test/rehearse.mjs';
import {reviewLog} from './reader.mjs';
export {args} from '../../registry/test/wallet.mjs';

const assert=new Assert({strict:true,skipPrototype:true});
const account=owner=>Principal.fromUint8Array(owner).toText();
const recipient=Principal.selfAuthenticating(new TextEncoder().encode('manager review'));

async function compare(ctx,history,govern,bank) {
  const view=await history();
  assert.equal(view.status,'ready',view.message);
  assert.equal(view.complete,true);
  const balances=new Map(),paidBlocks=new Set();
  const confirms={stage:0,pull:0,withdraw:0,treasury:0};
  let earned=0n,paid=0n,refunds=0n,refusals=0;
  for (const e of view.entries) {
    if (e.phase==='administrative') continue;
    assert.notEqual(e.state,'pending');
    const who=account(e.owner);
    let delta=0n;
    if (e.phase==='confirmed' && e.tag!=='create') {
      assert.equal(typeof e.ledgerBlock,'bigint');
      assert.ok(!paidBlocks.has(e.ledgerBlock));
      paidBlocks.add(e.ledgerBlock);
      confirms[e.tag]++;
      switch (e.tag) {
        case 'stage': delta=e.amount-e.fee; break;
        case 'pull': delta=e.amount; break;
        case 'withdraw': delta=-e.amount; break;
        case 'treasury': paid+=e.amount; break;
        default: assert.fail('unexpected monetary event');
      }
    } else if (e.phase==='refused') {
      assert.equal(e.ledgerBlock,null);
      refusals++;
    } else if (e.tag==='issue') {
      delta=-e.amount;
      if (e.state==='spent') earned+=e.amount;
    } else if (e.tag==='return') {
      delta=e.amount;
      refunds+=e.amount;
    }
    if (delta) {
      balances.set(who,(balances.get(who)??0n)+delta);
      assert.ok(balances.get(who)>=0n);
    }
  }
  assert.deepEqual(confirms,{stage:1,pull:2,withdraw:1,treasury:1});
  assert.equal(refusals,1);
  assert.equal(balances.size,2);
  const holdings=await govern('balances');
  assert.equal(holdings.length,balances.size);
  let free=0n;
  const observed=new Set();
  for (const h of holdings) {
    const id=account(h.owner);
    assert.ok(!observed.has(id));
    observed.add(id);
    const owner=client(ctx.pic,ctx.canisterId,ctx.baseline.wire,Principal.fromUint8Array(h.owner));
    const own=await owner('wallet');
    assert.equal(h.free,balances.get(id));
    assert.deepEqual([h.free,h.high],[own.available,own.high]);
    assert.deepEqual(await owner('balances'),[]);
    assert.equal((await owner('manager_log',null,null,8)).err.tag,'Unauthorized');
    for (const e of view.entries.filter(r=>r.phase==='admission' && account(r.owner)===id)) {
      const row=await owner('operation',e.request);
      assert.equal(row.ticket,e.ticket);
      assert.equal(row.amount,e.amount);
      const reply=view.entries.find(r=>r.ticket===e.ticket && r.phase==='confirmed');
      assert.deepEqual(row.block,reply?.ledgerBlock===undefined||reply.ledgerBlock===null
        ? null : {some:reply.ledgerBlock});
    }
    free+=h.free;
  }
  const revenue=(await govern('revenue')).some;
  assert.deepEqual([revenue.free,revenue.earned,revenue.refundable,revenue.paid,revenue.pending],
    [free,earned,0n,paid,false]);
  const backing=await bank.balance(ctx.canisterId);
  assert.equal(backing,free+earned-paid);
  assert.deepEqual([free,backing,refunds,earned,paid],[13n,13n,9n,3n,3n]);
  return {revision:view.revision,owners:balances.size,blocks:[...paidBlocks],confirms,
    refusals,free,backing,refunds,earned,paid};
}

export async function seed(ctx) {
  // active() covers staging, allowance funding, refusal, lost withdrawal
  // reply, return at the old price, and two competing creators.
  const {bank,token,gov,govern,found}=await active(ctx);
  const {canisterId,baseline,pic}=ctx;
  const creator=client(pic,canisterId,baseline.wire,Principal.fromUint8Array(found.creator));
  const service=await creator('service_info');
  const config=await creator('metadata');
  assert.deepEqual([config.ledger,service.registry,config.price,config.governance],
    [bytes(bank.id),bytes(canisterId),3n,bytes(gov)]);
  assert.equal(service.version,'0.1.0');
  assert.ok(service.ic_version>0n && service.cycles>service.create_cost && service.create_cost>0n);
  const history=()=>reviewLog({call:govern,registry:bytes(canisterId),ledger:bytes(bank.id),
    signer:async()=>bytes(gov),governance:bytes(gov),count:131072});
  const first=(await creator('wallet')).high+1n;
  const expires=(BigInt(Math.floor(await pic.getTime()))+600000n)*1000000n;
  const grant=await creator('issue',first,bytes(bank.id),bytes(token.id),500,3n,expires);
  assert.equal(grant.state,4);
  const payout=[1n,bytes(recipient),3n,2n];
  const before=await history();
  assert.equal(before.status,'ready',before.message);
  const latest=before.entries.at(-1);
  assert.deepEqual([latest.tag,latest.ticket,latest.state],['issue',grant.ticket,'ready']);
  assert.equal((await govern('revenue')).some.refundable,3n);
  assert.equal(await creator('transfer_validate',...payout),3);
  assert.equal(await govern('transfer_validate',1n,bytes(recipient),4n,2n),5);
  assert.equal(await govern('transfer_validate',...payout),0);
  assert.deepEqual(await history(),before);
  await bank.admin.set_fault(2);
  assert.equal(await govern('transfer_surplus',...payout),10);
  assert.equal(await govern('transfer_surplus',...payout),9);
  const hold=await history();
  assert.equal(hold.status,'ready',hold.message);
  assert.equal(hold.entries.at(-1).state,'pending');
  assert.equal(hold.entries.at(-1).ledgerBlock,null);
  assert.equal(await bank.balance(recipient),1n);
  const returned=await creator('return_code',first+1n,grant.ticket,expires);
  assert.deepEqual([returned.amount,returned.state],[3n,2]);
  assert.deepEqual(await creator('return_code',first+1n,grant.ticket,expires),returned);
  assert.equal((await creator('wallet')).available,5n);
  const tip=(await bank.admin.icrc3_get_blocks([])).log_length;
  assert.equal(await govern('reconcile_surplus',1n,{some:tip-1n}),true);
  assert.equal(await govern('reconcile_surplus',1n,{some:tip-1n}),false);
  const result=await compare(ctx,history,govern,bank);
  assert.equal((await bank.admin.icrc3_get_blocks([])).log_length,tip);
  assert.equal(await bank.balance(recipient),1n);
  console.log('MANAGER_COMPARE '+JSON.stringify({...result,tip,net:1n},
    (_,n)=>typeof n==='bigint'?String(n):n));
}
