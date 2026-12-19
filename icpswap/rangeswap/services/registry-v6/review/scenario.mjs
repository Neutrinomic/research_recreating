// J18 after a populated KEEP. The original fixture alone resolves the two
// payments. The review transport never receives an update binding.
import {Assert} from 'node:assert';
import {verify as settle} from '../test/manager-exits.mjs';
import {reviewLog} from './reader.mjs';
export {args,seed,rollback} from '../test/manager-exits.mjs';

const assert = new Assert({strict:true,skipPrototype:true});
const bytes = p => p.toUint8Array();
const max = (1n << 64n) - 1n;

function discarded(result,status) {
  assert.equal(result.status,status);
  assert.equal(typeof result.message,'string');
  assert.ok(result.message.length);
  assert.ok(!('entries' in result));
}

export async function verify(ctx) {
  const {gov,bank,alice,bob,before,terminal,uncertain,recovery} = ctx.state;
  const {manager_log:method} = ctx.current.wire;
  assert.equal(method.mode,'query');
  assert.equal(method.methodName,'manager_log');
  const scope = {
    registry:bytes(ctx.canisterId), ledger:bytes(bank.id),
    governance:bytes(gov), signer:async()=>bytes(gov),
  };
  const queries = {};
  function transport(label,sender=gov) {
    queries[label] = 0;
    return async (name,...args) => {
      assert.equal(name,method.methodName);
      queries[label]++;
      const reply = await ctx.pic.queryCall({
        canisterId:ctx.canisterId, sender, method:name, arg:method.encodeRequest(args),
      });
      return method.decodeResponse(reply);
    };
  }
  async function complete(label,records) {
    const view = await reviewLog({...scope,call:transport(label),limit:8});
    assert.equal(view.status,'ready',view.message);
    assert.deepEqual([view.revision,view.window,view.complete,view.entries.length],
      [records,Number(records),true,Number(records)]);
    assert.equal(queries[label],Math.ceil(Number(records)/8));
    for (const [i,e] of view.entries.entries()) {
      assert.equal(e.index,BigInt(i));
      assert.ok(typeof e.message==='string' && e.message.length>0);
      if (e.phase!=='confirmed') assert.equal(e.ledgerBlock,null);
    }
    return view.entries;
  }

  const revision = before.cap.records;
  const initial = await complete('before',revision);
  const pending = initial.filter(e=>e.state==='pending');
  assert.deepEqual(pending.map(e=>[e.tag,e.owner,e.request,e.ticket,e.amount,e.fee,e.phase,e.ledgerBlock]),[
    ['withdraw',bytes(alice),max,uncertain.row.ticket,8n,2n,'admission',null],
    ['exit',bytes(bob),2n,2n,8n,2n,'admission',null],
  ]);
  const refused = initial.filter(e=>e.tag==='withdraw' && e.ticket===terminal.row.ticket);
  assert.deepEqual(refused.map(e=>[e.owner,e.request,e.phase,e.state,e.ledgerBlock]),[
    [bytes(bob),max,'admission','refused',null],[bytes(bob),max,'refused','refused',null],
  ]);

  // An owner cannot read the governance view even when a caller adapter
  // claims to have selected governance. Also reject an actual signer switch.
  const denied = await reviewLog({...scope,call:transport('owner',alice)});
  discarded(denied,'unauthorized');
  let signer = gov;
  const changedCall = transport('switch');
  const switched = await reviewLog({...scope,signer:async()=>bytes(signer),call:async(...args)=>{
    const page = await changedCall(...args);
    signer = bob;
    return page;
  }});
  discarded(switched,'changed');
  assert.deepEqual([queries.owner,queries.switch],[1,1]);

  // Settle after a real first page, before the next query sees its cursor.
  // Wait for the original verifier even if the review rejects the response.
  let settled, first;
  const scan = transport('interrupted');
  const interrupted = await reviewLog({...scope,limit:3,call:async(name,count,cursor,limit)=>{
    if (cursor!==null) {
      assert.ok(first);
      assert.deepEqual(cursor,first);
      assert.equal(settled,undefined);
      settled = settle(ctx);
      await settled;
    }
    const page = await scan(name,count,cursor,limit);
    if (cursor===null) first = page.ok.next;
    else assert.equal(page.err.tag,'Stale');
    return page;
  }});
  discarded(interrupted,'stale');
  assert.equal(queries.interrupted,2);
  assert.ok(settled);
  const result = await settled;

  const final = await complete('after',revision+2n);
  assert.equal(final.filter(e=>e.state==='pending').length,0);
  // Only the current state may advance on the original admissions.
  const facts = e => [e.index,e.tag,e.owner,e.request,e.ticket,e.link,e.amount,e.fee,
    e.recipient,e.phase,e.ledgerBlock,e.state];
  assert.deepEqual(final.slice(0,initial.length).map(facts),initial.map(e=>
    facts(e.state==='pending'?{...e,state:'done'}:e)));
  const paid = final.slice(-2);
  assert.deepEqual(paid.map(e=>[e.tag,e.owner,e.request,e.ticket,e.phase,e.state,e.ledgerBlock]),[
    ['withdraw',bytes(alice),max,uncertain.row.ticket,'confirmed','done',uncertain.initial],
    ['exit',bytes(bob),2n,2n,'confirmed','done',recovery.index],
  ]);
  const tail = await reviewLog({...scope,call:transport('tail'),count:2,limit:1});
  assert.deepEqual([tail.status,tail.revision,tail.window,tail.complete],['ready',revision+2n,2,false]);
  assert.deepEqual(tail.entries.map(facts),paid.map(facts));
  assert.equal(queries.tail,2);
  const height = (await bank.admin.icrc3_get_blocks([])).log_length;
  assert.equal(height,before.ledger);
  console.log('MANAGER_REVIEW '+JSON.stringify({
    revision:[revision,tail.revision], queries,
    pending:pending.map(e=>e.tag), paid:paid.map(e=>e.tag), blocks:paid.map(e=>e.ledgerBlock),
    refused:refused.at(-1).state, owner:denied.status, signer:switched.status,
    interrupted:interrupted.status, partial:'entries' in interrupted, tailComplete:tail.complete,
    unchangedHeight:height,
  },(_,v)=>typeof v==='bigint'?String(v):v));
  return result;
}
