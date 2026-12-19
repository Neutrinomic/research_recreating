// Installed, local, funded FOK profile. Include Reactor callbacks in the
// measured cost of a new hold, its release and its eventual refund.
import assert from 'node:assert/strict';
import {alice, bo, checkReceipt, identity, installLedgers, nowNs} from '../exchange/test/ledgers.mjs';

export const args = () => [null];
const SECOND = 1_000_000_000n, P = 100_000_000n;
const publishers = Array.from({length:9},(_,i) => identity(40+i));
const slots = publishers.map(who => who.toUint8Array());
const asNumber = value => {
  const n = Number(value);
  assert.ok(Number.isSafeInteger(n) && n>=0);
  return n;
};
const pages = ranges => ranges.reduce((sum,[a,b]) => {
  assert.ok(asNumber(b)>=asNumber(a));
  return sum+asNumber(b)-asNumber(a);
},0);

function row(x,wasm) {
  const p = x.instruction_profile;
  assert.equal(x.module_hash,wasm);
  assert.equal(x.attempt.status,'completed');
  assert.ok(p.ledger.reconciled && !x.detail_truncated && !p.page_details_truncated);
  assert.equal(p.ledger.unexplained_instructions,'0');
  assert.equal(p.ledger.reported_instructions,x.instructions);
  const api = name => asNumber(p.api_calls.find(c => c.api===name)?.calls ?? '0');
  const sent = api('call_perform');
  assert.equal(api('call_new'),sent);
  const instructions = asNumber(x.instructions), pageInstructions = asNumber(x.page_access_instructions);
  assert.ok(instructions>0 && instructions>=pageInstructions);
  return {entry:x.function,instructions,sent,outcome:x.outcome,pageInstructions,
    heapPages:asNumber(x.wasm_memory_size),stablePages:asNumber(x.stable_memory_size),
    heapTouched:pages(x.accessed_pages),heapDirty:pages(x.dirty_pages),
    stableTouched:pages(x.stable_accessed_pages),stableDirty:pages(x.stable_dirty_pages)};
}

// An ordinary method cannot send a message. The only permitted call is a
// global timer dispatch to the local executor, followed by its callback.
function verifyTrace(label,method,rows) {
  const path = rows.map(r => [r.entry,r.sent,r.outcome]);
  const ordinary = () => assert.deepEqual(path.shift(),['canister_'+method,0,'reply'],label);
  const timer = () => {
    assert.deepEqual(path.shift(),['canister_global_timer',1,'no_response'],label);
    assert.deepEqual(path.shift(),['canister_update <cdk-rsx internal> timer_executor',0,'reply'],label);
    const [entry,sent,outcome] = path.shift();
    assert.match(entry,/^callback /);
    assert.deepEqual([sent,outcome],[0,'no_response']);
  };
  if (label==='expire') timer();
  else {
    if (label==='stale' && path.length>1) timer();
    ordinary();
    if (['park','expiryPark','cancel','batchPark'].includes(label) &&
        path[0]?.[0]==='canister_global_timer') timer();
    if (label==='batchPark') for (let n=1;n<8;n++) {
      ordinary();
      // At this IC cadence the fourth update crosses Rechain's adaptive
      // tip publication threshold (certification.rs, Publisher::recorded).
      // Charge that maintenance wake to the batch at its observed position.
      if (n===3 && path[0]?.[0]==='canister_global_timer') timer();
    }
    if (label==='release') {
      // The scheduler may coalesce multiple FIFO steps into one timer.
      assert.ok(path.length>=3 && path.length<=8*3,'bounded staged continuation');
      while (path.length) timer();
    }
  }
  assert.deepEqual(path,[],label+' unexpected extra executions');
}

export async function seed(ctx) {
  const {baseline,canisterId,pic} = ctx;
  const {client} = pic;
  const target = {canister_id:Buffer.from(canisterId.toUint8Array()).toString('base64')};
  const stageCalls = {}, instructions = {};
  async function capture(label,action) {
    const limit = 32;
    await client.post('/update/start_instruction_profiling',{...target,max_executions:limit});
    let result;
    try {
      result = await action();
      await pic.tick(label==='release'?32:4);
    } finally {
      await client.post('/update/stop_memory_access_tracing',target);
    }
    const trace = await client.post('/read/get_memory_access_trace',target);
    assert.deepEqual([trace.truncated,asNumber(trace.dropped_executions),asNumber(trace.dropped_instructions),
      trace.dropped_instructions_incomplete,asNumber(trace.wasm_page_size)],[false,0,0,false,65536]);
    assert.ok(trace.executions.length && trace.executions.length<limit);
    const rows = trace.executions.map(x=>row(x,baseline.wasmSha256));
    await client.post('/update/clear_memory_access_trace',{
      ...target,expected_server_generation:trace.server_generation,
      expected_trace_generation:trace.trace_generation,
      expected_last_sequence_number:trace.executions.at(-1).sequence_number,
      expected_last_runtime_cost_sequence_number:trace.last_runtime_cost_sequence_number,
    });
    return {result,rows};
  }
  async function measure(label,method,action) {
    // Limit the trace export size by capturing each batch ingress with
    // all its timer work, then checking every execution in sequence.
    const windows = Array.isArray(action) ? action : [action];
    const rows = [];
    let result;
    for (const step of windows) {
      const window = await capture(label,step);
      result = window.result;
      rows.push(...window.rows);
    }
    verifyTrace(label,method,rows);
    stageCalls[label] = rows;
    instructions[label] = rows.reduce((total,x) => total+x.instructions,0);
    return result;
  }

  const call = (who,...input) => ctx.callAs(who,baseline,...input);
  const read = (...input) => call(alice,...input);
  const admin = (...input) => ctx.call(baseline,...input);
  const [usd,,,icp] = await installLedgers(ctx), peers = [usd,icp];
  const histories = () => Promise.all(peers.map(p => p.blocks()));
  const market = icp.asset, lot = icp.unit/10n, makerPrice = 100n*P, cap = 101n*P;
  const reserved = 10_110_100n, lock = 5n*usd.unit, depth = 72_000_000n;
  const price = 150n*P; // Timing signal only. Never the execution price.
  for (const p of peers) assert.equal(await admin('configure',p.asset,p.canisterId.toUint8Array()),0);
  assert.equal(await admin('configure_prices',1n,slots),0);
  for (const [from,p,amount] of [[alice,usd,250n*usd.unit],[alice,icp,icp.unit],[bo,icp,2n*icp.unit]]) {
    const key = 900n+BigInt(p.asset);
    const block = await p.push(from,amount,key);
    await checkReceipt(p,block,{from,to:canisterId,amount,key,pull:false});
    assert.equal(await call(from,'claim_push',p.asset,amount,key,block),0);
  }
  assert.equal(await read('prepare_withdraw',usd.asset,lock-usd.fee,10n,await nowNs(pic)+600n*SECOND),0);
  const payment = await read('transfer_status',10n);
  assert.equal(payment.status,1);
  // One maker can satisfy seven orders but has only 0.02 ICP for the next.
  // Its tail must remain funded after both unsuccessful FOK decisions.
  assert.equal(await call(bo,'order',market,1n,1,depth,makerPrice,0,0n),0);
  const blocks = await histories();
  // Clear lingering maintenance from setup, before starting the profiles.
  const start = (Math.floor(await pic.getTime()/1000)+182)*1000;
  const at = seconds => pic.setTime(start+seconds*1000);
  const time = seconds => BigInt(start+seconds*1000)*1_000_000n;
  await at(0);
  await pic.tick(8);
  const stage = (key,side,end) => [market,key,side,lot,side ? 98n*P : cap,1n,time(end)];
  const park = (label,args) => measure(label,'update stage_fok',()=>read('stage_fok',...args));
  const status = key => read('stage_status',key);
  const page = () => read('stage_page',0n,32);
  const head = async () => (await read('account_snapshot')).revision;
  const balances = async (filled,heldBuy=0n,heldSell=0n) => {
    const n = BigInt(filled);
    const expected = [
      [250_000_000n-lock-heldBuy-n*10_010_000n,heldBuy,lock,icp.unit+n*lot-heldSell,heldSell,0n],
      [n*9_995_000n,0n,0n,2n*icp.unit-depth,depth-n*lot,0n],
    ];
    for (const [i,who] of [alice,bo].entries()) {
      const {assets} = await call(who,'wallet');
      assert.deepEqual(peers.flatMap(({asset}) => {
        const a = assets[asset];
        return [a.free,a.held,a.locked];
      }),expected[i]);
    }
    const book = await read('book',market);
    assert.deepEqual(book.asks.map(level=>({...level})),[{price:makerPrice,amount:depth-n*lot}]);
    assert.deepEqual(book.bids,[]);
    assert.equal(book.fills.length,filled);
    assert.deepEqual(await read('transfer_status',10n),payment);
  };
  function receipt(row,terms,ordinal,state) {
    const [asset,key,side,amount,limit,epoch,deadline] = terms;
    assert.deepEqual([row.code,row.asset,row.key,row.side,row.amount,row.price,row.epoch,row.deadline_ns,
      row.ordinal,row.sequence,row.status,row.reserved],
      [0,asset,key,side,amount,limit,epoch,deadline,ordinal,ordinal,state,side ? amount : reserved]);
    assert.ok(row.created_ns>0n && row.created_ns<deadline);
    if (state===1) assert.equal(row.final_ns,0n);
    else assert.ok(row.final_ns>=row.created_ns);
    if (state===5) assert.ok(row.final_ns>=deadline);
    if (state===2 || state===3) {
      assert.ok(row.created_ns<row.dispatch_ns && row.dispatch_ns<=row.applied_ns &&
        row.applied_ns<=row.final_ns && row.final_ns<deadline);
      assert.deepEqual([row.source,row.mark,row.round,row.order_id],
        [1,price,ordinal===3n?1n:2n,ordinal-1n]);
    } else assert.equal(row.order_id,0n);
    assert.deepEqual([row.gross,row.fee],state===2 ? [10_000_000n,10_000n] : [0n,0n]);
  }
  async function publish(id,profile) {
    assert.equal(await admin('begin_prices',market,1n,id),0);
    const send = i => call(publishers[i],'report_price',market,1n,id,i,price);
    for (let i=0;i<4;i++) assert.equal(await send(i),0);
    await pic.tick(6);
    assert.equal(profile ? await measure('release','update report_price',()=>send(4)) : await send(4),0);
    const mark = await read('market_mark',market);
    assert.deepEqual([mark.published,mark.price,mark.source],[id,price,1]);
  }

  // A repeated submission cannot extend the commitment or take a second hold.
  await balances(0);
  const seller = stage(101n,1,12);
  assert.equal(await park('park',seller),0);
  const original = await measure('status','query stage_status',()=>status(101n));
  receipt(original,seller,1n,1);
  const parked = await head();
  assert.equal(await park('heldReplay',seller),0);
  assert.equal(await measure('early','update cancel_stage',()=>read('cancel_stage',101n)),14);
  assert.equal(await head(),parked);
  assert.deepEqual(await status(101n),original);
  await balances(0,0n,lot);
  await at(4);
  assert.equal(await measure('cancel','update cancel_stage',()=>read('cancel_stage',101n)),0);
  const cancelled = await status(101n);
  receipt(cancelled,seller,1n,4);
  await balances(0);

  // The earlier deadline replaces the cancelled stage's possible stale alarm.
  await at(5);
  const expiring = stage(102n,0,8);
  assert.equal(await park('expiryPark',expiring),0);
  await balances(0,reserved);
  await measure('expire',null,async () => {
    await at(9);
    await pic.tick(8);
  });
  const expired = await status(102n);
  receipt(expired,expiring,2n,5);
  await balances(0);
  await at(20);
  await pic.tick(8);

  // Pause automatic dispatch only to isolate a permissionless manual turn.
  let stop = await admin('set_dispatch_paused',true);
  for (let i=0;i<10 && stop.pending_timer_callbacks;i++) {
    await pic.tick(3);
    stop = await admin('set_dispatch_paused',true);
  }
  assert.deepEqual([stop.paused,stop.pending_call_callbacks,stop.pending_timer_callbacks],[true,0n,0]);
  const first = stage(103n,0,33);
  assert.equal(await park('manualPark',first),0);
  await at(22);
  await publish(1n,false);
  receipt(await status(103n),first,3n,1);
  await balances(0,reserved);
  assert.equal(await measure('manual','update settle_stages',()=>call(bo,'settle_stages')),0);
  const manual = await status(103n);
  receipt(manual,first,3n,2);
  await balances(1);
  assert.equal((await admin('set_dispatch_paused',false)).paused,false);
  await pic.tick(8);
  await at(40);
  await pic.tick(8);

  // Descending keys distinguish acceptance order from key order. All eight
  // holds fit and all eight depend on the same future publication.
  const batch = Array.from({length:8},(_,i)=>stage(208n-BigInt(i),0,54));
  const batchHeld = BigInt(batch.length)*reserved;
  await measure('batchPark','update stage_fok',batch.map(args=>async () => {
    assert.equal(await read('stage_fok',...args),0);
  }));
  await balances(1,batchHeld);
  for (const [i,args] of batch.entries()) receipt(await status(args[1]),args,BigInt(i+4),1);
  await at(42);
  await publish(2n,true);
  await balances(7);
  const resultPage = await measure('page','query stage_page',page);
  const rows = [...resultPage.rows].reverse();
  assert.deepEqual([resultPage.code,resultPage.next,rows.length],[0,0n,11]);
  assert.deepEqual(rows.slice(0,3),[cancelled,expired,manual]);
  for (const [i,args] of batch.entries()) receipt(rows[i+3],args,BigInt(i+4),i<6 ? 2 : 3);
  assert.deepEqual((await call(bo,'stage_page',0n,32)).rows,[]);
  const final = await head();
  assert.equal(await park('replay',batch[0]),0);
  assert.equal(await measure('idle','update settle_stages',()=>read('settle_stages')),0);
  const after = await measure('stale','query stage_status',async () => {
    await at(60);
    await pic.tick(8);
    return status(batch[0][1]);
  });
  assert.deepEqual(after,rows[3]);
  assert.equal(await head(),final);
  const replayed = await page();
  assert.deepEqual([replayed.revision,replayed.rows],[resultPage.revision,resultPage.rows]);
  await balances(7);
  const fees = [0n,0n];
  for (const [i,who] of [alice,bo].entries()) {
    const fills = await call(who,'my_fills',0n,16);
    assert.equal(fills.length,7);
    for (const [j,{asset,fill}] of fills.entries()) {
      const r = rows[j+2];
      assert.deepEqual([asset,fill.id,fill.key,fill.maker,fill.side,fill.price,fill.amount,fill.gross,fill.fee,fill.at_ns],
        [market,BigInt(j+1),i ? 1n : r.key,!!i,i,makerPrice,lot,10_000_000n,i ? 5000n : 10_000n,r.final_ns]);
      fees[i] += fill.fee;
    }
  }
  const feeAtoms = fees[0]+fees[1];
  assert.equal(feeAtoms,105_000n);
  for (const p of peers) {
    const audit = await admin('reserves',p.asset), expected = p===usd ? 250n*usd.unit : 3n*icp.unit;
    assert.deepEqual([audit.valid,audit.exact,audit.actual,audit.liabilities,audit.fees,audit.locked],
      [true,true,expected,expected,p===usd ? feeAtoms : 0n,p===usd ? lock : 0n]);
    assert.equal(await p.reserve(),expected);
  }
  assert.deepEqual(await histories(),blocks);
  const result = {stageCalls,instructions,pageBytes:65536,batchSize:batch.length,
    filled:rows.filter(r=>r.status===2).length,killed:rows.filter(r=>r.status===3).length,
    cancelled:rows.filter(r=>r.status===4).length,expired:rows.filter(r=>r.status===5).length,
    receipts:rows.length,feeAtoms:String(feeAtoms),batchHeld:String(batchHeld),unchangedLedgers:peers.length};
  console.log(JSON.stringify(result));
  return result;
}
