// Isolated PocketIC only. The runtime verifies each installed module hash.
// The two ledger peers are unseeded and local. No browser, external network,
// real credentials or hosted data store are used.
import assert from 'node:assert/strict';
import {createHash,randomBytes} from 'node:crypto';
import {mkdtempSync,realpathSync,rmSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {bob,named} from '../../test/rehearse.mjs';
import {flow} from '../../test/transactions/matrix-flow.mjs';
import {transactionReceiver} from './receiver.mjs';
export {args} from '../../test/chunked.mjs';

const size=107;
const replacement=named('local-archive-replacement');
const ack='delete_synced_data';
const some=some=>({some});

export async function populate(ctx) {
  const f=await flow(ctx);
  // Fill a maximum page without another ledger payment. Each approval has
  // its own immutable ID and version even when the approved party recurs.
  const template=f.admitted.find(r=>r.request.op===5).request;
  let id=(await f.desk('balances')).high;
  for(let i=f.admitted.length;i<size;i++) {
    const other=i%2?bob.toUint8Array():template.other;
    const cmd={...template,id:++id,position:4n,other};
    assert.equal(await f.desk('liquidity',cmd),0);
    assert.equal((await f.desk('operation',cmd.id)).settled,true);
  }
  assert.equal((await f.admin('operator_health')).admissions,size);
  return f;
}

export async function exercise(ctx,f,legacy) {
  const {pic,sender,canisterId}=ctx;
  const image=legacy?ctx.current:ctx.baseline;
  const admin=(...args)=>ctx.call(image,...args);
  const network=createHash('sha256')
    .update(new Uint8Array(await pic.getPubKey(await pic.getCanisterSubnetId(canisterId))))
    .digest('hex');
  const wasm=image.wasmSha256;
  const held=mkdtempSync(join(realpathSync(tmpdir()),'local-archive-'));
  const commits=[],sessions=[];
  const measurements=[];
  let lose=true;
  const key=randomBytes(32);
  function open(controller,create=false) {
    const path=join(held,controller.toText()+'.sqlite');
    const identity={network,wasm,pool:canisterId,controller,creation:f.creation,ledgers:f.ledgers.map(l=>l.id)};
    const actor={network,wasm,principal:controller,canisterId,wire:image.wire,async update(method,arg) {
      const before=await pic.getCyclesBalance(canisterId);
      const reply=await pic.updateCall({sender:controller,canisterId,method,arg});
      const after=await pic.getCyclesBalance(canisterId);
      assert.ok(Number.isSafeInteger(before) && Number.isSafeInteger(after));
      const codec=image.wire[method],args=codec.decodeRequest(arg);
      const count=method===ack?args[2].length:method==='read_transactions'
        ?codec.decodeResponse(reply).rows.length:args[0];
      measurements.push({method,count,cycles:before-after,request:arg.byteLength,reply:reply.byteLength});
      if(method===ack) {
        assert.equal(image.wire[ack].decodeResponse(reply),true);
        commits.push(Buffer.from(arg));
        if(lose) {
          lose=false;
          throw Error('simulated lost ACK reply');
        }
      }
      return reply;
    }};
    const s=transactionReceiver({identity,actor,path,key,create});
    sessions.push(s);
    return s;
  }
  const audit=async()=>({
    ledgers:await Promise.all(f.ledgers.map(l=>l.history())),
    owner:await f.desk('balances'),market:await f.desk('metadata'),
    position:await f.desk('position',4n),
  });
  const state=()=>admin('get_swap_record_state');
  const snapshot=await audit();
  try {
    let s=open(sender,true);
    const start=await state();
    assert.equal(start.completed,size);
    assert.equal(start.pending,size);
    assert.equal(start.legacy_end,legacy?size:0);
    if(legacy) {
      // The SDK clears its old dispatch pause on successful KEEP.
      assert.equal(start.paused,false);
      assert.equal(start.scanned,0);
      assert.equal((await admin('set_dispatch_paused',true)).paused,true);
      assert.equal((await s.prepare()).unscanned,size,'must not index during pause');
      assert.equal((await s.sync()).outcome,'paused');
      await admin('set_dispatch_paused',false);
      assert.equal((await s.sync()).outcome,'prepare');
      assert.equal((await s.prepare(99)).unscanned,8);
      assert.equal((await state()).visible,99);
      assert.equal((await s.prepare()).unscanned,0);
    }
    assert.equal((await s.prepare()).visible,size);
    // Pause permits private read-only history. Saving rows locally is safe,
    // but no ACK is issued until the original stream is re-read unpaused.
    await admin('set_dispatch_paused',true);
    assert.equal((await s.sync()).outcome,'paused');
    assert.deepEqual(s.status(),{saved:100,confirmed:0});
    assert.equal(commits.length,0);
    assert.equal((await state()).pending,size);
    s.close();
    await admin('set_dispatch_paused',false);
    s=open(sender);
    await assert.rejects(s.sync(1),/lost ACK/);
    assert.deepEqual(s.status(),{saved:100,confirmed:0});
    assert.equal((await state()).pending,size-100);
    s.close();

    s=open(sender);
    assert.equal((await s.sync()).confirmed,100);
    assert.equal(commits.length,2);
    assert.deepEqual(commits[1],commits[0]);
    assert.equal(image.wire[ack].decodeRequest(commits[0])[2].length,100);
    assert.equal((await state()).pending,size-100);
    assert.equal((await s.sync()).confirmed,size);
    assert.equal((await s.sync()).outcome,'caught_up');
    assert.equal((await state()).pending,0);
    const read=async n=>(await admin('read_transactions',some(n),some(100))).rows;
    const records=[...s.page(),...s.page(100)];
    assert.equal(records.length,size);
    assert.deepEqual(records,[...await read(0),...await read(100)]);
    assert.equal(s.lookup(1).record.funding.block.some,0n);
    assert.equal(s.lookup(3).sequence,legacy?3:7);
    assert.ok(records.some(r=>r.record.liquidity?.some.automatic));
    assert.ok(records.some(r=>r.record.output.kept>0n));
    assert.ok(records.some(r=>r.record.refund.state===6));
    assert.ok(records.every(r=>(r.record.market===null)===legacy));
    assert.equal((await admin('get_pending_sync_data',null)).rows.length,0);

    // Management controller rotation is confined to this local fixture.
    // The old consumer cannot issue another authenticated read. A new copy
    // starts from the first record even after all pending flags have cleared.
    await pic.updateCanisterSettings({canisterId,sender,controllers:[replacement]});
    try {
      await assert.rejects(s.sync());
      assert.equal(s.status().confirmed,size);
      const next=open(replacement,true);
      assert.equal((await next.sync()).confirmed,100);
      assert.equal((await next.sync()).confirmed,size);
      assert.deepEqual([...next.page(),...next.page(100)],records);
    } finally {
      await pic.updateCanisterSettings({canisterId,sender:replacement,controllers:[sender]});
    }
    assert.equal((await state()).acknowledged,size);
    assert.deepEqual(await audit(),snapshot);
    // Aggregate timings and sizes only. The first 100-row ACK is accepted
    // before its reply is lost. Subsequent 100-row ACKs are duplicates.
    console.log(JSON.stringify({fixture:legacy?'KEEP':'fresh',measurements}));
    return '107 durable transaction records, identical repeated 100-row ACK, empty-pending replacement, unchanged financial and ledger state.';
  } finally {
    sessions.forEach(s=>s.close());
    key.fill(0);
    rmSync(held,{recursive:true});
  }
}

export async function seed(ctx) {
  return exercise(ctx,await populate(ctx),false);
}
