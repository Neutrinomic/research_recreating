// Occupy every slot twice in succession with the same 128 holds. A private
// limit becomes a public bid, then expires on its original clock. Profile all
// intervening update messages, including the publication and timer work.
import assert from 'node:assert/strict';
import {alice, bo, checkReceipt, identity, installLedgers} from '../exchange/test/ledgers.mjs';

export const args = () => [null];
const count = 128, pageSize = 32, market = 1, epoch = 1n, round = 1n;
const lot = 1_000_000n, price = 101n*100_000_000n, mark = 93n*100_000_000n;
const cash = 300_000_000n, hold = 1_011_010n, total = BigInt(count)*hold;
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

// Each capture contains at most one user operation followed by complete
// Reactor self-dispatches. No other sends, replies or callbacks are expected.
function checkWindow(label,method,rows) {
  const path = rows.map(r => [r.entry,r.sent,r.outcome]);
  if (method) assert.deepEqual(path.shift(),['canister_'+method,0,'reply'],label);
  if (label==='release' || label==='expire') assert.ok(path.length>=3,label);
  while (path.length) {
    assert.deepEqual(path.shift(),['canister_global_timer',1,'no_response'],label);
    assert.deepEqual(path.shift(),['canister_update <cdk-rsx internal> timer_executor',0,'reply'],label);
    const [entry,sent,outcome] = path.shift();
    assert.match(entry,/^callback /);
    assert.deepEqual([sent,outcome],[0,'no_response']);
  }
}

export async function seed(ctx) {
  const {baseline,canisterId,pic} = ctx;
  const target = {canister_id:Buffer.from(canisterId.toUint8Array()).toString('base64')};
  const limitCalls = {}, instructions = {};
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
    (limitCalls[label] ??= []).push(...rows);
    instructions[label] = rows.reduce((n,r)=>n+r.instructions,instructions[label]??0);
    return result;
  }

  const call = (who,...input) => ctx.callAs(who,baseline,...input);
  const read = (...input) => call(alice,...input);
  const admin = (...input) => ctx.call(baseline,...input);
  const peers = await installLedgers(ctx), [usd] = peers;
  for (const p of peers) assert.equal(await admin('configure',p.asset,p.canisterId.toUint8Array()),0);
  assert.equal(await admin('configure_prices',epoch,reporters.map(p=>p.toUint8Array())),0);
  const block = await usd.push(alice,cash,9n);
  await checkReceipt(usd,block,{from:alice,to:canisterId,amount:cash,key:9n,pull:false});
  assert.equal(await read('claim_push',usd.asset,cash,9n,block),0);
  const histories = () => Promise.all(peers.map(p=>p.blocks()));
  const blocks = await histories();
  // Flush setup maintenance. The IC clock stays fixed across the admission
  // burst and moves again only for the report and the original deadline.
  const start = (Math.floor(await pic.getTime()/1000)+182)*1000;
  const at = ms => pic.setTime(start+ms);
  const end = BigInt(start+15_000)*1_000_000n;
  await at(0);
  await pic.tick(8);
  const first = (await read('stage_page',0n,1)).revision;
  const terms = i => [market,1000n-BigInt(i),0,lot,price,epoch,end];
  const park = (label,i) => measure(label,'update stage_limit',()=>read('stage_limit',...terms(i)));

  async function snapshot(state,revision,prior) {
    const waiting = state==='waiting', resting = state==='resting';
    const held = state==='expired' ? 0n : total;
    const wallet = (await read('wallet')).assets.map(a=>[a.free,a.held,a.locked]);
    assert.deepEqual(wallet,[[cash-held,held,0n],...peers.slice(1).map(()=>[0n,0n,0n])]);
    const head = waiting ? 0n : BigInt(count);
    assert.equal((await read('maker_state')).through,head);
    const book = await read('book',market);
    assert.deepEqual(book.bids.map(r=>[r.price,r.amount]),resting?[[price,BigInt(count)*lot]]:[]);
    assert.deepEqual([book.orders.length,book.asks.length,book.fills.length],[Number(head),0,0]);
    const rows = [];
    let before = 0n;
    for (let n=0;n<count;n+=pageSize) {
      const list = () => read('stage_list',before,pageSize);
      const p = resting && n===0 ? await measure('page','query stage_list',list) : await list();
      before = n+pageSize===count ? 0n : BigInt(count-n-pageSize+1);
      assert.deepEqual([p.code,p.revision,p.rows.length,p.next],[0,revision,pageSize,before]);
      rows.push(...p.rows);
    }
    rows.reverse();
    for (const [i,{receipt:r,order}] of rows.entries()) {
      const id = BigInt(i+1);
      assert.deepEqual([r.asset,r.key,r.side,r.amount,r.price,r.epoch,r.deadline_ns],terms(i));
      assert.deepEqual([r.code,r.status,r.sequence,r.ordinal,r.reserved,r.order_id,r.gross,r.fee],
        [0,waiting?17:18,id,id,hold,waiting?0n:id,0n,0n]);
      if (waiting) {
        assert.deepEqual([r.final_ns,r.round,r.source,order],[0n,0n,0,null]);
        continue;
      }
      assert.equal(r.created_ns,prior[i].receipt.created_ns);
      assert.deepEqual([r.round,r.mark,r.source],[round,mark,1]);
      assert.ok(r.created_ns<r.dispatch_ns && r.dispatch_ns<=r.applied_ns &&
        r.applied_ns<=r.final_ns && r.final_ns<end);
      if (i) assert.ok(rows[i-1].receipt.final_ns<=r.final_ns);
      const o = order.some;
      assert.deepEqual(o,book.orders[i]);
      assert.deepEqual([o.id,o.key,o.kind,o.side,o.price,o.amount,o.status,o.filled,o.remaining,
        o.held,o.gross,o.fee,o.created_ns,o.deadline_ns],
        [id,r.key,0,0,price,lot,resting?1:4,0n,lot,resting?hold:0n,0n,0n,r.final_ns,end]);
      if (!resting) assert.deepEqual(r,prior[i].receipt);
    }
    return rows;
  }

  // Descending keys and one common timestamp distinguish submission order
  // from key ordering. The extra customer instruction must leave no receipt.
  for (let i=0;i<count;i++) assert.equal(await park('park',i),0);
  assert.equal(await park('full',count),7);
  assert.equal((await read('stage_status',terms(count)[1])).code,8);
  const heldAt = first+BigInt(count), releasedAt = heldAt+BigInt(count);
  const waiting = await snapshot('waiting',heldAt);
  await at(1_000);
  assert.equal(await measure('publish','update begin_prices',()=>admin('begin_prices',market,epoch,round)),0);
  for (let i=0;i<5;i++) {
    const report = () => call(reporters[i],'report_price',market,epoch,round,i,mark);
    assert.equal(await measure(i===4?'release':'publish','update report_price',report),0);
  }
  const resting = await snapshot('resting',releasedAt,waiting);
  assert.deepEqual((await call(bo,'stage_list',0n,pageSize)).rows,[]);
  await at(14_999);
  await pic.tick(4);
  assert.equal((await read('wallet')).assets[0].held,total);
  assert.deepEqual((await read('book',market)).orders.map(o=>o.status),Array(count).fill(1));
  // A single expiry sweep must close every bid. The customer never calls
  // settle_stages or submits another order to make the money available.
  await measure('expire',null,()=>at(15_000));
  const expired = await snapshot('expired',releasedAt+1n,resting);
  for (const i of [0,count-1]) assert.equal(await park('replay',i),0);
  assert.deepEqual(await snapshot('expired',releasedAt+1n,resting),expired);

  // These explicit reserve audits call ledgers outside all trading windows.
  for (const p of peers) {
    const expected = p===usd?cash:0n;
    const r = await admin('reserves',p.asset);
    assert.deepEqual([r.valid,r.exact,r.actual,r.liabilities,r.fees,r.locked,r.unresolved],
      [true,true,expected,expected,0n,0n,0]);
    assert.equal(await p.reserve(),expected);
    assert.equal(await p.actor.icrc1_total_supply(),expected+await p.balance(alice)+await p.balance(bo));
  }
  assert.deepEqual(await histories(),blocks);
  const result = {waiting:waiting.length,resting:resting.length,expired:expired.length,replayed:2,
    heldAtoms:String(total),unchangedLedgers:peers.length,pageBytes:65536,instructions,limitCalls};
  console.log(JSON.stringify(result));
  return result;
}
