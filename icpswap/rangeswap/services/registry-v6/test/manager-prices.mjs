// V5 changes both the passcode price and the manager ledger fee before
// KEEP. The original owner clients retain their original terms afterward.
import {Assert} from 'node:assert';
import {Principal} from '@icp-sdk/core/principal';
import {verify as settle} from '../../registry/test/consent-keep.mjs';
import {bytes,client} from '../../registry/test/wallet.mjs';
import {scan} from './manager-pages.mjs';
export {args, seed} from '../../registry/test/consent-keep.mjs';

const assert = new Assert({strict:true, skipPrototype:true});
const height = async bank => (await bank.admin.icrc3_get_blocks([])).log_length;

function right(e,owner,grant) {
  assert.deepEqual([e.owner.some,e.amount.some,e.ledger0.some,e.ledger1.some,e.tier.some],
    [bytes(owner),3n,grant.ledger0,grant.ledger1,grant.tier]);
  assert.equal(e.reply,null);
  assert.equal(e.ledger_block,null);
}

export async function verify(ctx) {
  const {pic,canisterId,baseline,current,state} = ctx;
  const {alice,bob,grant,pending,bank} = state;
  const caller = who => client(pic,canisterId,current.wire,who);
  const config = await client(pic,canisterId,baseline.wire,bob)('metadata');
  const govern = caller(Principal.fromUint8Array(config.governance));
  assert.equal(baseline.wire.manager_log,undefined);
  assert.deepEqual([config.price,config.fee],[5n,3n]);
  const first = (await govern('manager_log',null,null,1)).ok;
  assert.ok(first.next);
  const start = await scan(govern,null,2);
  const count = await height(bank);
  assert.deepEqual([start.registry,start.ledger],[bytes(canisterId),bytes(bank.id)]);
  assert.equal((await caller(bob)('manager_log',null,first.next,1)).err.tag,'Unauthorized');
  const issued = start.entries.filter(e=>e.tag==='issue' && e.request.some===2n);
  // Both owners used request 2. Alice had already returned her code.
  assert.deepEqual(issued.map(e=>[e.owner.some,e.state_at_revision.some]),
    [[bytes(alice),7],[bytes(bob),4]]);
  const code = issued[1];
  right(code,bob,grant);
  assert.equal(code.ticket.some,grant.ticket);
  assert.notEqual(issued[0].ticket.some,grant.ticket);
  const waiting = start.entries.filter(e=>e.state_at_revision?.some===1);
  assert.equal(waiting.length,1);
  const pull = waiting[0];
  assert.deepEqual([pull.tag,pull.owner.some,pull.ticket.some,pull.request.some,
    pull.amount.some,pull.fee.some,pull.reply,pull.ledger_block],
    ['pull',bytes(alice),pending.ticket,6n,8n,2n,null,null]);

  const result = await settle(ctx);
  assert.equal((await govern('manager_log',null,first.next,1)).err.tag,'Stale');
  const end = await scan(govern,null,7);
  assert.equal(end.revision,start.revision+2n);
  const prefix = start.entries.map(e=>{
    if (e===code) return {...e,state_at_revision:{some:7}};
    if (e===pull) return {...e,state_at_revision:{some:2}};
    return e;
  });
  assert.deepEqual(end.entries.slice(0,prefix.length),prefix);
  const [returned,paid] = end.entries.slice(-2);
  right(returned,bob,grant);
  const refund = await caller(bob)('operation',3n);
  assert.deepEqual([returned.tag,returned.request.some,returned.ticket.some,
    returned.link.some,returned.state_at_revision.some],['return',3n,refund.ticket,grant.ticket,2]);
  const receipt = await caller(alice)('operation',6n);
  assert.deepEqual(receipt.block,{some:count-1n});
  assert.deepEqual([paid.tag,paid.owner.some,paid.request.some,paid.ticket.some,
    paid.amount.some,paid.fee.some,paid.reply.some,paid.ledger_block,paid.state_at_revision.some],
    ['pull',bytes(alice),6n,pending.ticket,8n,2n,true,receipt.block,2]);
  assert.equal(await height(bank),count);
  assert.deepEqual(await scan(govern,2,1).then(page=>page.entries),[returned,paid]);
  console.log('MANAGER_PRICES '+JSON.stringify({
    revision:[start.revision,end.revision], price:[returned.amount.some,config.price],
    fee:[paid.fee.some,config.fee], issuedTickets:issued.map(e=>e.ticket.some),
    returnedLink:returned.link.some, credited:paid.amount.some, block:paid.ledger_block.some,
    unchangedHeight:count, stale:true,
  },(_,v)=>typeof v==='bigint'?String(v):v));
  return result;
}
