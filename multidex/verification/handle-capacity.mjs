// T-03. Both customers reuse the same 64 keys across all four books. A
// single cancellation in the middle must preserve every other order while
// making room for the next order. The old ID must survive slot reuse.
import assert from 'node:assert/strict';
import {alice, bo, checkReceipt, identity, installLedgers} from '../exchange/test/ledgers.mjs';

export const args = () => [null];
const owners = [alice,bo], capacity = 128, pageSize = 32, epoch = 1n;
const prices = [10_100_000_000n,10_200_000_000n], mark = 9_300_000_000n;
const cash = 300_000_000n, bid = 1_011_010n; // 0.01 * 101 plus maximum fee
const reporters = Array.from({length:9},(_,i) => identity(40+i));

function number(value) {
  const n = Number(value);
  assert.ok(Number.isSafeInteger(n) && n>=0);
  return n;
}

function pages(ranges) {
  return ranges.reduce((sum,[a,b]) => {
    assert.ok(number(b)>=number(a));
    return sum+number(b)-number(a);
  },0);
}

function row(x,wasm) {
  const p = x.instruction_profile;
  assert.equal(x.module_hash,wasm);
  assert.equal(x.attempt.status,'completed');
  assert.ok(p.ledger.reconciled && !x.detail_truncated && !p.page_details_truncated);
  assert.equal(p.ledger.unexplained_instructions,'0');
  assert.equal(p.ledger.reported_instructions,x.instructions);
  const api = name => number(p.api_calls.find(c => c.api===name)?.calls ?? '0');
  const sent = api('call_perform');
  assert.equal(api('call_new'),sent);
  const instructions = number(x.instructions), pageInstructions = number(x.page_access_instructions);
  assert.ok(instructions>0 && instructions>=pageInstructions);
  return {entry:x.function,instructions,sent,outcome:x.outcome,pageInstructions,
    heapPages:number(x.wasm_memory_size),stablePages:number(x.stable_memory_size),
    heapTouched:pages(x.accessed_pages),heapDirty:pages(x.dirty_pages),
    stableTouched:pages(x.stable_accessed_pages),stableDirty:pages(x.stable_dirty_pages)};
}

// Each capture contains one user operation and any complete Reactor
// self-dispatches. No other sends, replies or callbacks are expected.
function checkWindow(label,method,rows) {
  const path = rows.map(r => [r.entry,r.sent,r.outcome]);
  let observed = 0;
  while (path.length) {
    if (path[0][0]==='canister_'+method) {
      assert.deepEqual(path.shift(),['canister_'+method,0,'reply'],label);
      observed++;
      continue;
    }
    // At the second publication a wake can batch two self-dispatches.
    // Count each executor and its matching callback before accepting a send.
    const n = path[0][1];
    assert.ok(n===1 || (label==='publish' && method==='update begin_prices' && n===2),label);
    assert.deepEqual(path.shift(),['canister_global_timer',n,'no_response'],label);
    for(let i=0;i<n;i++)
      assert.deepEqual(path.shift(),['canister_update <cdk-rsx internal> timer_executor',0,'reply'],label);
    for(let i=0;i<n;i++) {
      const [entry,sent,outcome] = path.shift();
      assert.match(entry,/^callback /);
      assert.deepEqual([sent,outcome],[0,'no_response']);
    }
  }
  assert.equal(observed,1,label);
  if (label==='release') assert.ok(rows.length>=4,label);
}

export async function seed(ctx) {
  const {baseline,canisterId,pic} = ctx;
  const target = {canister_id:Buffer.from(canisterId.toUint8Array()).toString('base64')};
  const handleCalls = {}, instructions = {};
  const post = (path,args=target) => pic.client.post(path,args);
  async function measure(label,method,action) {
    const max = 32;
    await post('/update/start_instruction_profiling',{...target,max_executions:max});
    let result;
    try {
      result = await action();
      await pic.tick(label==='release'?32:4);
    } finally {
      await post('/update/stop_memory_access_tracing');
    }
    const trace = await post('/read/get_memory_access_trace');
    assert.deepEqual([trace.truncated,number(trace.dropped_executions),number(trace.dropped_instructions),
      trace.dropped_instructions_incomplete,number(trace.wasm_page_size)],[false,0,0,false,65536]);
    assert.ok(trace.executions.length && trace.executions.length<max,label);
    const rows = trace.executions.map(x=>row(x,baseline.wasmSha256));
    checkWindow(label,method,rows);
    await post('/update/clear_memory_access_trace',{
      ...target,expected_server_generation:trace.server_generation,
      expected_trace_generation:trace.trace_generation,
      expected_last_sequence_number:trace.executions.at(-1).sequence_number,
      expected_last_runtime_cost_sequence_number:trace.last_runtime_cost_sequence_number,
    });
    (handleCalls[label] ??= []).push(...rows);
    instructions[label] = rows.reduce((n,r)=>n+r.instructions,instructions[label]??0);
    return result;
  }

  const call = (who,...input) => ctx.callAs(who,baseline,...input);
  const admin = (...input) => ctx.call(baseline,...input);
  const peers = await installLedgers(ctx), bases = peers.slice(1);
  const claims = peers.map(p=>p.asset===0 ? cash : p.unit);
  for (const p of peers) {
    assert.equal(await admin('configure',p.asset,p.canisterId.toUint8Array()),0);
    const from = p.asset===0 ? alice : bo;
    const amount = claims[p.asset], key = BigInt(1000+p.asset);
    const block = await p.push(from,amount,key);
    await checkReceipt(p,block,{from,to:canisterId,amount,key,pull:false});
    assert.equal(await call(from,'claim_push',p.asset,amount,key,block),0);
  }
  assert.equal(await admin('configure_prices',epoch,reporters.map(p=>p.toUint8Array())),0);
  const histories = () => Promise.all(peers.map(p=>p.blocks()));
  const blocks = await histories();
  const start = (Math.floor(await pic.getTime()/1000)+182)*1000;
  const at = ms => pic.setTime(start+ms);
  const end = BigInt(start+15_000)*1_000_000n;
  await at(0);
  await pic.tick(8);
  const first = (await call(alice,'stage_page',0n,1)).revision;

  // Markets release in the same order as admission. Expected IDs come
  // from that schedule, independently of the exchange's receipt links.
  const entries = [], counts = {full:0,foreign:0,future:0,replay:0};
  let head = 0, closed = 0;
  const revision = () => first+BigInt(entries.length+head+closed);
  async function park(asset,side,key,full=false) {
    const who = owners[side], amount = peers[asset].unit/100n;
    const terms = [asset,key,side,amount,prices[side],epoch,end];
    const code = await measure(full?'full':'park','update stage_limit',
      ()=>call(who,'stage_limit',...terms));
    if (full) {
      assert.equal(code,7);
      assert.equal((await call(who,'stage_status',key)).code,8);
      counts.full++;
      return;
    }
    assert.equal(code,0);
    const ordinal = 1+entries.filter(e=>e.side===side).length;
    entries.push({asset,side,terms,amount,ordinal:BigInt(ordinal),id:entries.length+1,
      reserved:side===0?bid:amount,round:0n,closed:false});
  }

  async function publish(asset,round) {
    assert.equal(await measure('publish','update begin_prices',
      ()=>admin('begin_prices',asset,epoch,round)),0);
    for (let i=0;i<5;i++) {
      const report = () => call(reporters[i],'report_price',asset,epoch,round,i,mark);
      assert.equal(await measure(i===4?'release':'publish','update report_price',report),0);
    }
    for (const e of entries) {
      if (e.asset!==asset || e.round!==0n) continue;
      assert.equal(e.id,++head);
      e.round = round;
    }
    assert.equal((await call(alice,'maker_state')).through,BigInt(head));
  }

  async function close(label,who,id,code=0) {
    assert.equal(await measure(label,'update cancel_released',
      ()=>call(who,'cancel_released',BigInt(id))),code);
    if (code!==0 || label==='replay') {
      counts[label]++;
      return;
    }
    const e = entries[id-1];
    assert.ok(e.round && !e.closed && owners[e.side]===who);
    e.closed = true;
    closed++;
  }

  // Check every joined ticket, including archived decisions, against
  // customer balances and both public sides at one journal revision.
  async function snapshot(profilePage=false) {
    for (const [side,who] of owners.entries()) {
      const mine = entries.filter(e=>e.side===side);
      const held = peers.map(()=>0n);
      for (const e of mine) if (!e.closed) held[side===0 ? 0 : e.asset] += e.reserved;
      const wallet = await call(who,'wallet');
      assert.deepEqual(wallet.assets.map(a=>[a.free,a.held,a.locked]),held.map((h,i)=>{
        const credit = (i===0 ? 0 : 1)===side ? claims[i] : 0n;
        return [credit-h,h,0n];
      }));
      assert.equal((await call(who,'maker_state')).through,BigInt(head));
      const rows = [];
      let before = 0n;
      while (rows.length<mine.length) {
        const list = () => call(who,'stage_list',before,pageSize);
        const p = profilePage && side===0 && before===0n
          ? await measure('page','query stage_list',list) : await list();
        const size = Math.min(pageSize,mine.length-rows.length);
        const remaining = mine.length-rows.length-size;
        before = remaining===0 ? 0n : BigInt(remaining+1);
        assert.deepEqual([p.code,p.revision,p.rows.length,p.next],[0,revision(),size,before]);
        rows.push(...p.rows);
      }
      rows.reverse();
      for (const [i,e] of mine.entries()) {
        const {receipt:r,order} = rows[i];
        assert.deepEqual([r.asset,r.key,r.side,r.amount,r.price,r.epoch,r.deadline_ns],e.terms);
        assert.deepEqual([r.code,r.status,r.sequence,r.ordinal,r.reserved,r.order_id,r.gross,r.fee],
          [0,e.round?18:17,BigInt(e.id),e.ordinal,e.reserved,e.round?BigInt(e.id):0n,0n,0n]);
        if (e.created!==undefined) assert.equal(r.created_ns,e.created);
        e.created = r.created_ns;
        if (!e.round) {
          assert.deepEqual([r.final_ns,r.round,r.source,order],[0n,0n,0,null]);
          continue;
        }
        assert.deepEqual([r.round,r.mark,r.source],[e.round,mark,1]);
        assert.ok(r.created_ns<r.dispatch_ns && r.dispatch_ns<=r.applied_ns &&
          r.applied_ns<=r.final_ns && r.final_ns<end);
        if (e.receipt) assert.deepEqual(r,e.receipt);
        e.receipt = r;
        const t = order.some;
        assert.deepEqual([t.id,t.key,t.kind,t.route_peer,t.side,t.price,t.amount,t.status,
          t.filled,t.remaining,t.held,t.gross,t.fee,t.created_ns,t.deadline_ns],
          [BigInt(e.id),r.key,0,0n,side,prices[side],e.amount,e.closed?3:1,
           0n,e.amount,e.closed?0n:e.reserved,0n,0n,r.final_ns,end]);
      }
      for (const {asset} of bases) {
        const book = await call(who,'book',asset);
        const depth = direction => {
          const amount = entries.filter(e=>e.asset===asset && e.side===direction && e.round && !e.closed)
            .reduce((n,e)=>n+e.amount,0n);
          return amount ? [[prices[direction],amount]] : [];
        };
        assert.deepEqual(book.bids.map(r=>[r.price,r.amount]),depth(0));
        assert.deepEqual(book.asks.map(r=>[r.price,r.amount]),depth(1));
        assert.deepEqual(book.fills,[]);
        // The physical book omits ID 64 only once ID 129 has displaced
        // it. Its complete ticket is still in the owner's joined page.
        const tickets = rows.filter(({receipt:r})=>r.asset===asset && r.order_id &&
          !(head===129 && r.order_id===64n)).map(({order})=>order.some);
        assert.deepEqual(book.orders,tickets);
      }
    }
  }

  for (let i=0;i<capacity;i++) {
    await park(1+Math.floor(i/32),i%2,BigInt(64-Math.floor(i/2)));
  }
  await park(2,1,65n,true);
  await close('future',bo,64,8);
  await snapshot();
  const waiting = entries.length;
  await at(1_000);
  for (const {asset} of bases) await publish(asset,1n);
  await park(2,1,65n,true);
  // Both customers own key 64. Only Bo owns order 64, under key 33.
  await close('foreign',alice,64,8);
  await snapshot(true);
  const resting = head;
  await close('close',bo,64);
  await close('replay',bo,64);
  await snapshot();

  // With 127 public orders and one pending, admission is full again.
  // An early cancellation must never attach to a future order.
  await park(2,1,65n);
  await park(2,1,66n,true);
  await close('future',bo,129,8);
  await snapshot();
  await at(3_000);
  await publish(2,2n);
  await park(2,1,66n,true);
  await close('replay',bo,64);
  await close('foreign',bo,65,8);
  await snapshot();
  // ID 65 is now in slot 64. Key 65 belongs to the new ask at ID 129.
  await close('moved',alice,65);
  await close('replay',alice,65);
  await snapshot();

  // Close the other original orders one by one. The very last working
  // slot is the new ask. No expiry or bulk cancellation can mask a miss.
  for (const e of entries.slice(0,capacity)) {
    if (e.closed) continue;
    const who = owners[e.side];
    await close('drain',who,e.id);
    // Check the specific ID before any later cancellation could mask a
    // swapped target. The aggregate close count alone would miss this.
    const detail = await call(who,'stage_detail',e.receipt.key);
    assert.deepEqual(detail.receipt,e.receipt);
    const t = detail.order.some;
    assert.deepEqual([t.id,t.status,t.held,t.remaining],[BigInt(e.id),3,0n,e.amount]);
  }
  assert.equal(closed,128);
  await snapshot();
  await close('last',bo,129);
  await close('replay',bo,129);
  await snapshot();
  assert.equal(closed,129);

  // The five explicit reserve audits are outside every trading window.
  for (const p of peers) {
    const expected = claims[p.asset];
    const r = await admin('reserves',p.asset);
    assert.deepEqual([r.valid,r.exact,r.actual,r.liabilities,r.fees,r.locked,r.unresolved],
      [true,true,expected,expected,0n,0n,0]);
    assert.equal(await p.reserve(),expected);
    assert.equal(await p.actor.icrc1_total_supply(),expected+await p.balance(alice)+await p.balance(bo));
  }
  assert.deepEqual(await histories(),blocks);
  const result = {waiting,resting,markets:bases.length,owners:owners.length,fullRefusals:counts.full,
    foreignRefusals:counts.foreign,futureRefusals:counts.future,cancelled:closed,replayed:counts.replay,
    archivedId:String(entries[63].receipt.order_id),movedId:String(entries[64].receipt.order_id),
    lastId:String(head),bidHold:String(64n*bid),releasedAskAtoms:String(entries[63].reserved),
    revisionDelta:number(revision()-first),unchangedLedgers:peers.length,pageBytes:65536,
    instructions,handleCalls};
  console.log(JSON.stringify(result));
  return result;
}
