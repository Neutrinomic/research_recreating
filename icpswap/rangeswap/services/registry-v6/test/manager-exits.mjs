// The V5 fixture leaves two definitive ledger effects with missing replies.
// The original verifier settles the ordinary one through the old client.
import {Assert} from 'node:assert';
import {verify as settle} from '../../registry/test/exit-keep.mjs';
import {MAX, as, height} from '../../registry/test/exit.mjs';
import {bytes} from '../../registry/test/wallet.mjs';
import {scan} from './manager-pages.mjs';
export {args, seed, rollback} from '../../registry/test/exit-keep.mjs';

const assert = new Assert({strict:true, skipPrototype:true});
const tags = [null,'stage','pull','withdraw','issue','return'];
const pending = 1, paid = 2, refused = 3;

function events(log,tag,owner,id,ticket,state,block) {
  const rows = log.entries.filter(e=>e.tag===tag && e.ticket?.some===ticket);
  const replied = tag!=='issue' && tag!=='return' && state!==pending;
  assert.equal(rows.length,replied ? 2 : 1);
  for (const [i,row] of rows.entries()) {
    assert.deepEqual([row.owner.some,row.request.some,row.state_at_revision.some],
      [bytes(owner),id,state]);
    assert.deepEqual(row.reply,i ? {some:state===paid} : null);
    assert.deepEqual(row.ledger_block,i ? block : null);
    if (tag==='exit' || tag==='withdraw') {
      assert.deepEqual([row.amount.some,row.fee.some],[8n,2n]);
    }
  }
}

export async function verify(ctx) {
  const {gov,bank,alice,bob,before,terminal,uncertain,recovery} = ctx.state;
  const govern = as(ctx,ctx.current,gov);
  assert.equal(ctx.baseline.wire.manager_log,undefined);
  const first = (await govern('manager_log',null,null,1)).ok;
  assert.ok(first.next);
  const start = await scan(govern,null,3);
  assert.deepEqual([start.registry,start.ledger,start.revision],
    [bytes(ctx.canisterId),bytes(bank.id),before.cap.records]);
  // Alice and Bob both ended at MAX. Bob's ordinary payment was refused.
  // His supplemental attempts have their own ordinal and owner sequence.
  assert.deepEqual([terminal.row.id,terminal.row.state,uncertain.row.id,uncertain.row.state],
    [MAX,refused,MAX,pending]);
  assert.notEqual(terminal.row.ticket,uncertain.row.ticket);
  for (const [owner,receipts] of [[alice,before.a],[bob,before.b]]) {
    for (const r of receipts) events(start,tags[r.kind],owner,r.id,r.ticket,r.state,r.block);
    assert.equal((await as(ctx,ctx.current,owner)('manager_log',null,first.next,1)).err.tag,'Unauthorized');
  }
  events(start,'exit',bob,1n,1n,refused,null);
  events(start,'exit',bob,2n,2n,pending,null);
  const open = start.entries.filter(e=>e.state_at_revision?.some===pending);
  assert.deepEqual(open.map(e=>[e.tag,e.request.some]),[['withdraw',MAX],['exit',2n]]);
  assert.equal(await height(bank),before.ledger);

  const result = await settle(ctx);
  assert.equal((await govern('manager_log',null,first.next,1)).err.tag,'Stale');
  const end = await scan(govern,null,8);
  assert.equal(end.revision,start.revision+2n);
  assert.deepEqual(end.entries.slice(0,start.entries.length),start.entries.map(e=>
    open.includes(e) ? {...e,state_at_revision:{some:paid}} : e));
  events(end,'withdraw',bob,MAX,terminal.row.ticket,refused,null);
  events(end,'withdraw',alice,MAX,uncertain.row.ticket,paid,{some:uncertain.initial});
  events(end,'exit',bob,1n,1n,refused,null);
  events(end,'exit',bob,2n,2n,paid,{some:recovery.index});
  const replies = end.entries.slice(-2);
  assert.deepEqual(replies.map(e=>e.tag),['withdraw','exit']);
  assert.equal(await height(bank),before.ledger);
  assert.deepEqual(await scan(govern,2,1).then(page=>page.entries),replies);
  console.log('MANAGER_EXITS '+JSON.stringify({
    revision:[start.revision,end.revision], ordinary:before.active.admissions,
    maxRequest:MAX, tickets:[terminal.row.ticket,uncertain.row.ticket],
    pending:open.map(e=>e.tag), blocks:replies.map(e=>e.ledger_block.some),
    unchangedHeight:before.ledger, stale:true,
  },(_,v)=>typeof v==='bigint'?String(v):v));
  return result;
}
